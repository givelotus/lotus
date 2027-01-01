/**
 * Canonical TypeScript P03 VM for Lotus (XPI), aligned with
 * `tools/lotus-v2-reference/lotus_v2_reference/vm.py`, `deferred.py`,
 * `output_template.py`, `vm_context.py`, and `signing.py`.
 *
 * Pure and browser-safe (zero `node:*` imports). Supports all 247 assigned
 * P03 opcodes, OP_SUCCESS / EXT2 scanning, ENFORCEOUTPUT + C12a deferred
 * checks (state authorization and exact Edmonds-Karp joint output claims),
 * BIP-340 CHECKSIG/CHECKMULTISIG, 7-algorithm CHECKDATASIG (ML-DSA through an
 * installed verifier, setMlDsaVerifier), full transaction
 * decoding & sighash derivation, and simulation-mode EMITLOG capture.
 */
import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { sha512 } from '@noble/hashes/sha512';
import { blake3 } from '@noble/hashes/blake3';
import { keccak_256, sha3_256 } from '@noble/hashes/sha3';
import { bytes, concat, cs, hex, tagged, uint, unhex } from './compiler.js';
import { MAX_ARGUMENTS, MAX_SCRIPT_BYTES, MAX_STACK_ITEMS, MAX_VM_BYTES, MAX_MONEY, outputPolicyLimits } from './limits.js';
import { staticInvocationCu, type FieldSizes } from './vm-cost.js';
import { P03_OPCODES } from './opcodes.js';
import { evalTweakMerkle, evalWotsPk } from './pq-hash.js';
import { BlsError, BLS_MSM_MAX_TERMS, BLS_PAIRING_MAX_PAIRS, blsG1Msm, blsPairingCheck } from './bls12-381.js';
import { SHRINCS_PUBKEY_SIZE, verifyShrincs } from './shrincs.js';
import { lex, Parser } from './parser.js';
import { DiagnosticBag, SourceManager } from './diagnostics.js';
import type { ArtifactTypeDescriptor } from './ast.js';
import {
  bytesBound,
  isMerkleMapType,
  isStringType,
  parseSmallMapType,
  stringBound,
} from './types-2026-4.js';

export const MIN_NUMERIC_BYTES = 16;
export const MAX_NUMERIC_BYTES = 1024;
export const MAX_MUL_BYTES = 2048;
export const MAX_ELEMENT_BYTES = 8192;
export { MAX_ARGUMENTS, MAX_SCRIPT_BYTES, MAX_STACK_ITEMS, MAX_VM_BYTES };
export const MAX_ALTSTACK_ITEMS = 1000;
const MAX_STEPS = 1_000_000;
export const MAX_AST_DEPTH = 64;
export const MAX_LOOP_NESTING = 2;
export const MAX_LOOP_BOUND = 256;
export const MAX_STATEHASH_ITEMS = 64;
export const MAX_CHECKMULTISIG_KEYS = 64;
export const MAX_EMITLOG_ITEMS = 64;
export const MAX_TX_CLAIM_PAIRS = 4096;
export const MAX_INPUTS = 65535;
export const MAX_OUTPUTS = 65535;
export const MAX_OUTPUT_BRANCHES = 4;
export const MAX_OUTPUT_PATHS = 6;
export const MAX_OUTPUT_BYTES = 227;
export const MAX_BRANCH_PROOF_DEPTH = 64;
export const DEFAULT_MAX_INVOCATION_COST = 1_000_000n;

const EMITLOG_OP = 0x6c;
const EXT2_OP = 0xff;
const ZERO32 = new Uint8Array(32);

const ASSIGNED_RANGES: readonly (readonly [number, number])[] = [
  [0x00, 0x5d],
  [0x60, 0x66],
  [0x69, 0x6d],
  [0x70, 0x81],
  [0x83, 0x86],
  [0x88, 0x97],
  [0x98, 0xb4],
  [0xb5, 0xc7],
  [0xc8, 0xdf],
  [0xe0, 0xef],
  [0xf0, 0xfa],
  [0xfd, 0xff],
];

const ASSIGNED_SET = new Set<number>();
for (const [lo, hi] of ASSIGNED_RANGES) {
  for (let op = lo; op <= hi; op++) ASSIGNED_SET.add(op);
}

const OPCODE_NAMES = new Map<number, string>();
for (const [name, spec] of Object.entries(P03_OPCODES)) {
  OPCODE_NAMES.set(spec.byte, name);
}

export function isAssignedOpcode(op: number): boolean {
  return ASSIGNED_SET.has(op);
}

export function opcodeNameForByte(op: number): string {
  if (op === 0x00) return 'ZERO';
  if (op >= 0x01 && op <= 0x4b) return `PUSH(${op})`;
  if (op === 0x4c) return 'PUSHDATA';
  if (op === 0x4d) return '1NEGATE';
  if (op >= 0x4e && op <= 0x5d) return `${op - 0x4d}`;
  return OPCODE_NAMES.get(op) ?? `0x${op.toString(16).padStart(2, '0')}`;
}

export class VMError extends Error {
  readonly byteOffset?: number;
  readonly opcode?: number;
  readonly opcodeName?: string;
  constructor(message: string, details?: { byteOffset?: number; opcode?: number }) {
    super(message);
    this.name = 'VMError';
    if (details?.byteOffset !== undefined) this.byteOffset = details.byteOffset;
    if (details?.opcode !== undefined) {
      this.opcode = details.opcode;
      this.opcodeName = opcodeNameForByte(details.opcode);
    }
  }
}

export class UnsupportedFeature extends VMError {
  constructor(message: string, details?: { byteOffset?: number; opcode?: number }) {
    super(message, details);
    this.name = 'UnsupportedFeature';
  }
}

export class TemplateError extends VMError {
  constructor(message: string) {
    super(message);
    this.name = 'TemplateError';
  }
}

export class DeferredCheckError extends VMError {
  constructor(message: string) {
    super(message);
    this.name = 'DeferredCheckError';
  }
}

// ---------------------------------------------------------------------------
// Data types
// ---------------------------------------------------------------------------

export type VmOutput = {
  flags: number;
  value: bigint;
  tokenId?: Uint8Array;
  stateRoot?: Uint8Array;
  branches: readonly Uint8Array[];
  paths: readonly (readonly number[])[];
};

export type VmWitness = {
  script: Uint8Array;
  siblings: readonly Uint8Array[];
  arguments: readonly Uint8Array[];
};

export type VmInput = {
  prevTxid: Uint8Array;
  prevIndex: number;
  sequence: number;
  flags: 1 | 2 | 3 | 4;
  pathIndex?: number;
  witnesses?: readonly VmWitness[];
  coinbaseData?: Uint8Array | null;
};

/**
 * A read input (flags 05): a coin the transaction reads without spending it.
 * On the wire it is 41 bytes, prev_txid || prev_index u32 || sequence
 * ffffffff || 05, after every other input. Only TXREADCOUNT and READCOIN see it.
 */
export type VmReadInput = {
  prevTxid: Uint8Array;
  prevIndex: number;
};

export const READ_INPUT_FLAGS = 5;
export const READ_INPUT_BYTES = 41;

export type VmTransaction = {
  lock: bigint;
  inputs: readonly VmInput[];
  outputs: readonly VmOutput[];
  /** Read inputs in wire order, after all of `inputs`. Absent or empty: none. */
  reads?: readonly VmReadInput[];
};

export type VmInputView = {
  flags: 1 | 2 | 3 | 4;
  coin?: VmOutput;
  mintTokenId?: Uint8Array;
};

export type InvocationContext = {
  inputs: readonly VmInputView[];
  outputs: readonly VmOutput[];
  invocationKind: 'spend' | 'mint';
  inputIndex: number;
  branchRoot: Uint8Array;
  selectedPathIndex?: number;
  selectedBranchIndex?: number;
  mintDelta?: bigint;
  transaction?: VmTransaction;
  chainId?: Uint8Array;
  txid?: Uint8Array;
  /**
   * The coins of the transaction's read inputs, in order, as they stand in the
   * coin set. Only READCOIN reads them; absent, READCOIN cannot run.
   */
  reads?: readonly VmOutput[];
};

export type SigningContext = {
  selectedLeafHash: Uint8Array;
  messages: Readonly<Partial<Record<0 | 1 | 2, Uint8Array>>>;
  invocationKind: 'spend' | 'mint';
  inputIndex: number;
  outputCount: number;
};

export type OutputClaim = {
  kind: 'claim';
  amount: bigint;
  matches: readonly number[];
};

export type StateAuthorization = {
  kind: 'state-auth';
  outputs: readonly number[];
};

export type DeferredRecord = OutputClaim | StateAuthorization;

export type EmitLogEntry = {
  offset: number;
  items: Uint8Array[];
  topic?: Uint8Array;
};

export type VMResult = {
  success: boolean;
  automatic: boolean;
  chargedCost: bigint;
  stack: Uint8Array[] | null;
  records: DeferredRecord[];
  logs: EmitLogEntry[];
  /** Captured STATEHASH preimage tuples keyed by lowercase 32-byte hex digest. */
  stateHashPreimages: Record<string, Uint8Array[]>;
  /** Output indices authorized by ENFORCEOUTPUT (state_mode != 0) mapped to lowercase stateRoot hex. */
  authorizedOutputStates: Record<number, string>;
};

export type EvaluateOptions = {
  inputCount?: number;
  outputCount?: number;
  signing?: SigningContext;
  invocation?: InvocationContext;
  allowEmitLog?: boolean;
  maxInvocationCost?: bigint;
  maxArguments?: number;
  skipStaticCost?: boolean;
  fieldSizes?: FieldSizes;
  /** Used for this run instead of the installed ML-DSA verifier. */
  mlDsaVerifier?: MlDsaVerifier;
};

// ---------------------------------------------------------------------------
// Numeric & byte helpers
// ---------------------------------------------------------------------------

function bitLength(value: bigint): number {
  return value === 0n ? 0 : value.toString(2).length;
}

function minimalSignedWidth(value: bigint): number {
  if (value === 0n) return 1;
  return Math.floor(bitLength(value > 0n ? value : -value - 1n) / 8) + 1;
}

function signedBytes(value: bigint, width: number, error: string): Uint8Array {
  const bits = BigInt(8 * width);
  const limit = 1n << (bits - 1n);
  if (value < -limit || value >= limit) throw new VMError(error);
  let raw = value < 0n ? value + (1n << bits) : value;
  const out = new Uint8Array(width);
  for (let i = 0; i < width; i++) {
    out[i] = Number(raw & 255n);
    raw >>= 8n;
  }
  return out;
}

function unsignedBytes(value: bigint, width: number): Uint8Array {
  if (value < 0n || value >= (1n << BigInt(8 * width))) throw new VMError('unsigned width');
  const out = new Uint8Array(width);
  let v = value;
  for (let i = 0; i < width; i++) {
    out[i] = Number(v & 255n);
    v >>= 8n;
  }
  return out;
}

function fromSigned(data: Uint8Array): bigint {
  let n = 0n;
  for (let i = data.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(data[i]!);
  return data.length && (data[data.length - 1]! & 0x80)
    ? n - (1n << BigInt(8 * data.length))
    : n;
}

function littleEndian(data: Uint8Array): bigint {
  let n = 0n;
  for (let i = data.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(data[i]!);
  return n;
}

function fromBigEndian(data: Uint8Array): bigint {
  let n = 0n;
  for (let i = 0; i < data.length; i++) n = (n << 8n) | BigInt(data[i]!);
  return n;
}

function fromUnsigned(data: Uint8Array): bigint {
  if (data.length > MAX_NUMERIC_BYTES) throw new VMError('operand is not U');
  return littleEndian(data);
}

/**
 * MULMOD (0x83), MODEXP (0xf9) and MODINV (0xfa) over signed operands: the
 * result is the residue in [0, m). Returns an error message instead of
 * throwing so both VMs can raise their own error class.
 */
export function modular(op: number, a: bigint, m: bigint, top = 0n): bigint | string {
  if (m <= 0n) return 'modulus must be positive';
  const mod = (x: bigint) => ((x % m) + m) % m;
  if (op === 0x83) return mod(a * top);
  if (op === 0xf9) {
    if (top < 0n) return 'negative exponent';
    let result = 1n % m, base = mod(a), e = top;
    while (e > 0n) {
      if (e & 1n) result = (result * base) % m;
      base = (base * base) % m;
      e >>= 1n;
    }
    return result;
  }
  let [r, nextR, t, nextT] = [m, mod(a), 0n, 1n];
  while (nextR !== 0n) {
    const q = r / nextR;
    [r, nextR] = [nextR, r - q * nextR];
    [t, nextT] = [nextT, t - q * nextT];
  }
  if (r !== 1n) return 'no modular inverse';
  return mod(t);
}

/** Number of set bits in a byte string (POPCOUNT, 0x97). */
export function popcount(data: Uint8Array): number {
  let count = 0;
  for (let byte of data) {
    while (byte) { count += byte & 1; byte >>= 1; }
  }
  return count;
}

export function vmNumber(value: bigint, width = MIN_NUMERIC_BYTES): Uint8Array {
  if (width < MIN_NUMERIC_BYTES) throw new VMError('int128 overflow');
  return signedBytes(value, width, 'int128 overflow');
}

export function vmNumeric(data: Uint8Array): bigint {
  if (data.length < MIN_NUMERIC_BYTES || data.length > MAX_NUMERIC_BYTES) {
    throw new VMError('numeric operand is not N');
  }
  return fromSigned(data);
}

export function vmBoolean(data: Uint8Array): boolean {
  const value = vmNumeric(data);
  if (data.length !== MIN_NUMERIC_BYTES || (value !== 0n && value !== 1n)) {
    throw new VMError('noncanonical Boolean');
  }
  return value === 1n;
}

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function isZero32(b: Uint8Array): boolean {
  return b.length === 32 && equalBytes(b, ZERO32);
}

function lessLittleEndian32(left: Uint8Array, right: Uint8Array): boolean {
  for (let i = 31; i >= 0; i--) {
    if (left[i] !== right[i]) return left[i]! < right[i]!;
  }
  return false;
}

function isqrt(n: bigint): bigint {
  if (n < 2n) return n;
  let x = n;
  let y = (x + 1n) >> 1n;
  while (y < x) {
    x = y;
    y = (x + n / x) >> 1n;
  }
  return x;
}

function log2Q64(x: bigint): bigint {
  if (x <= 0n) throw new VMError('LOG requires x>0');
  const e = BigInt(bitLength(x) - 1);
  const k = e > 127n ? e : 127n;
  let z = x << (k - e);
  let fraction = 0n;
  for (let i = 0; i < 64; i++) {
    const t = (z * z) >> k;
    const bit = t >= (1n << (k + 1n)) ? 1n : 0n;
    z = bit ? t >> 1n : t;
    fraction = (fraction << 1n) | bit;
  }
  return (e << 64n) | fraction;
}

// ---------------------------------------------------------------------------
// Hashing & Merkle primitives
// ---------------------------------------------------------------------------

export function branchLeafHash(script: Uint8Array): Uint8Array {
  return tagged('branch', concat(Uint8Array.of(0), cs(script.length), script));
}

export function branchNodeHash(left: Uint8Array, right: Uint8Array): Uint8Array {
  if (left.length !== 32 || right.length !== 32) {
    throw new VMError('node children must be h32');
  }
  const [low, high] = lessLittleEndian32(left, right) ? [left, right] : [right, left];
  return tagged('branch', concat(Uint8Array.of(1), low, high));
}

export function branchRootHash(leaf: Uint8Array, siblings: readonly Uint8Array[]): Uint8Array {
  let root = leaf;
  for (const sibling of siblings) root = branchNodeHash(root, sibling);
  return root;
}

export function stateHash(items: readonly Uint8Array[]): Uint8Array {
  if (items.length > MAX_STATEHASH_ITEMS) throw new VMError('STATEHASH item count');
  return tagged(
    'contractstate',
    concat(cs(items.length), ...items.map((item) => concat(cs(item.length), item))),
  );
}

export function smtNodeHash(level: number, left: Uint8Array, right: Uint8Array): Uint8Array {
  if (level < 0 || level > 255 || !Number.isInteger(level)) {
    throw new VMError('SMT_ROOT level out of range');
  }
  if (left.length !== 32 || right.length !== 32) {
    throw new VMError('SMT node children must be 32 bytes');
  }
  const payload = new Uint8Array(66);
  payload[0] = 0x01;
  payload[1] = level;
  payload.set(left, 2);
  payload.set(right, 34);
  return tagged('smt-node', payload);
}

export function smtKeyHash(payload: Uint8Array): Uint8Array {
  return tagged('smt-key', payload);
}

export function smtLeafHash(payload: Uint8Array): Uint8Array {
  return tagged('smt-leaf', payload);
}

export const EMPTY_SMT_NODE: readonly Uint8Array[] = (() => {
  const table: Uint8Array[] = [new Uint8Array(32)];
  for (let s = 0; s < 255; s++) {
    table.push(smtNodeHash(s, table[s]!, table[s]!));
  }
  return table;
})();

export const EMPTY_SMT_ROOT: Uint8Array = smtNodeHash(255, EMPTY_SMT_NODE[255]!, EMPTY_SMT_NODE[255]!);

export function smtRoot(
  leaf: Uint8Array,
  key: Uint8Array,
  mask: Uint8Array,
  siblings: Uint8Array,
): Uint8Array {
  if (leaf.length !== 32 || key.length !== 32 || mask.length !== 32) {
    throw new VMError('invalid SMT_ROOT operands');
  }
  let popcount = 0;
  for (let i = 0; i < 32; i++) {
    let b = mask[i]!;
    while (b) {
      b &= b - 1;
      popcount++;
    }
  }
  if (siblings.length !== 32 * popcount) {
    throw new VMError('SMT_ROOT siblings length mismatch');
  }
  let acc = leaf;
  let sibOffset = 0;
  for (let s = 0; s < 256; s++) {
    const byteIdx = s >> 3;
    const bitIdx = s & 7;
    const maskBit = (mask[byteIdx]! >> bitIdx) & 1;
    let sibling: Uint8Array;
    if (maskBit) {
      sibling = siblings.subarray(sibOffset, sibOffset + 32);
      sibOffset += 32;
      if (equalBytes(sibling, EMPTY_SMT_NODE[s]!)) {
        throw new VMError('SMT_ROOT non-canonical empty sibling');
      }
    } else {
      sibling = EMPTY_SMT_NODE[s]!;
    }
    const keyBit = (key[byteIdx]! >> bitIdx) & 1;
    acc = keyBit ? smtNodeHash(s, sibling, acc) : smtNodeHash(s, acc, sibling);
  }
  return acc;
}

function indexedRoot(leaves: readonly Uint8Array[]): Uint8Array {
  if (!leaves.length) return tagged('merkleidx', Uint8Array.of(2));
  if (leaves.length === 1) return leaves[0]!;
  let nodes = [...leaves];
  let level = 0;
  while (nodes.length > 1) {
    if (nodes.length & 1) nodes.push(ZERO32);
    const next: Uint8Array[] = [];
    for (let i = 0; i < nodes.length; i += 2) {
      next.push(
        tagged('merkleidx', concat(Uint8Array.of(1), uint(BigInt(level), 2), nodes[i]!, nodes[i + 1]!)),
      );
    }
    nodes = next;
    level++;
  }
  return nodes[0]!;
}

// ---------------------------------------------------------------------------
// Cryptographic verifiers (BIP-340, P-256 ECDSA, strict Ed25519, secp256k1 ECDSA)
// ---------------------------------------------------------------------------

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n;
  let b = ((base % mod) + mod) % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return result;
}

function modInv(a: bigint, mod: bigint): bigint {
  // Extended Euclidean algorithm
  let t = 0n;
  let newT = 1n;
  let r = mod;
  let newR = ((a % mod) + mod) % mod;
  while (newR !== 0n) {
    const q = r / newR;
    [t, newT] = [newT, t - q * newT];
    [r, newR] = [newR, r - q * newR];
  }
  if (r !== 1n) throw new VMError('modular inverse does not exist');
  return t < 0n ? t + mod : t;
}

function assertValidBip340Key(publicKey: Uint8Array, errorMsg: string): void {
  if (publicKey.length !== 32) throw new VMError(errorMsg);
  const x = fromBigEndian(publicKey);
  try {
    schnorr.utils.lift_x(x);
  } catch {
    throw new VMError(errorMsg);
  }
}

function verifyChecksig(
  signature: Uint8Array,
  publicKey: Uint8Array,
  signing?: SigningContext,
): boolean {
  if (!signing) {
    throw new UnsupportedFeature('CHECKSIG requires an authenticated signing context');
  }
  assertValidBip340Key(publicKey, 'CHECKSIG key encoding');
  let mode: 0 | 1 | 2;
  if (signature.length === 64) {
    mode = 0;
  } else if (signature.length === 65 && (signature[64] === 1 || signature[64] === 2)) {
    mode = signature[64] as 1 | 2;
  } else {
    return false;
  }
  if (mode !== 0 && signing.invocationKind !== 'spend') return false;
  if (mode === 2 && signing.inputIndex >= signing.outputCount) return false;
  const message = signing.messages[mode];
  if (!message) {
    throw new UnsupportedFeature(`signing message for mode 0${mode} is unavailable`);
  }
  try {
    return schnorr.verify(signature.subarray(0, 64), message, publicKey);
  } catch {
    return false;
  }
}

// Strict prime-subgroup Ed25519 (Algorithm 2), matching vm.py exactly
const ED_P = (1n << 255n) - 19n;
const ED_L = (1n << 252n) + 27742317777372353535851937790883648493n;
const ED_D = (((-121665n * modInv(121666n, ED_P)) % ED_P) + ED_P) % ED_P;
const ED_I = modPow(2n, (ED_P - 1n) / 4n, ED_P);

function edSqrtRatio(u: bigint, v: bigint): bigint | null {
  const uMod = ((u % ED_P) + ED_P) % ED_P;
  const vMod = ((v % ED_P) + ED_P) % ED_P;
  const root = modPow((uMod * modPow(vMod, ED_P - 2n, ED_P)) % ED_P, (ED_P + 3n) / 8n, ED_P);
  const squared = (vMod * root * root) % ED_P;
  if (squared === uMod) return root;
  if (squared === ((ED_P - uMod) % ED_P)) return (root * ED_I) % ED_P;
  return null;
}

type AffinePoint = readonly [bigint, bigint];

function edDecode(encoded: Uint8Array): AffinePoint | null {
  if (encoded.length !== 32) return null;
  const raw = littleEndian(encoded);
  const sign = raw >> 255n;
  const y = raw & ((1n << 255n) - 1n);
  if (y >= ED_P) return null;
  let x = edSqrtRatio((y * y - 1n) % ED_P, (ED_D * y * y + 1n) % ED_P);
  if (x === null || (x === 0n && sign === 1n)) return null;
  if ((x & 1n) !== sign) x = ED_P - x;
  return [x, y];
}

function edAdd(p1: AffinePoint, p2: AffinePoint): AffinePoint {
  const [x1, y1] = p1;
  const [x2, y2] = p2;
  const product = (ED_D * x1 * x2 * y1 * y2) % ED_P;
  const x3 = (((x1 * y2 + y1 * x2) % ED_P) * modInv((1n + product) % ED_P, ED_P)) % ED_P;
  const y3 = (((y1 * y2 + x1 * x2) % ED_P) * modInv(((1n - product) % ED_P + ED_P) % ED_P, ED_P)) % ED_P;
  return [(x3 + ED_P) % ED_P, (y3 + ED_P) % ED_P];
}

function edMul(scalar: bigint, point: AffinePoint): AffinePoint {
  let result: AffinePoint = [0n, 1n];
  let acc = point;
  let k = scalar;
  while (k > 0n) {
    if (k & 1n) result = edAdd(result, acc);
    acc = edAdd(acc, acc);
    k >>= 1n;
  }
  return result;
}

const ED_B = edDecode(
  unhex('5866666666666666666666666666666666666666666666666666666666666666'),
)!;

function edPrimeNonIdentity(point: AffinePoint): boolean {
  if (point[0] === 0n && point[1] === 1n) return false;
  const check = edMul(ED_L, point);
  return check[0] === 0n && check[1] === 1n;
}

function verifyEd25519(signature: Uint8Array, publicKey: Uint8Array, message: Uint8Array): boolean {
  const decodedKey = edDecode(publicKey);
  const commitment = edDecode(signature.subarray(0, 32));
  const scalar = littleEndian(signature.subarray(32));
  if (
    !decodedKey ||
    !commitment ||
    scalar >= ED_L ||
    !edPrimeNonIdentity(decodedKey) ||
    !edPrimeNonIdentity(commitment)
  ) {
    return false;
  }
  const challenge = littleEndian(sha512(concat(signature.subarray(0, 32), publicKey, message))) % ED_L;
  const lhs = edMul(scalar, ED_B);
  const rhs = edAdd(commitment, edMul(challenge, decodedKey));
  return lhs[0] === rhs[0] && lhs[1] === rhs[1];
}

// Short Weierstrass curve for P-256 (alg 1) and secp256k1 (alg 3) ECDSA low-S
class ShortWeierstrassCurve {
  readonly p: bigint;
  readonly a: bigint;
  readonly b: bigint;
  readonly n: bigint;
  readonly g: AffinePoint;

  constructor(p: bigint, a: bigint, b: bigint, gx: bigint, gy: bigint, order: bigint) {
    this.p = p;
    this.a = ((a % p) + p) % p;
    this.b = ((b % p) + p) % p;
    this.n = order;
    this.g = [gx, gy];
  }

  private lift(x: bigint): bigint | null {
    const rhs = (x * x * x + this.a * x + this.b) % this.p;
    const y = modPow(rhs, (this.p + 1n) / 4n, this.p);
    return (y * y) % this.p === rhs ? y : null;
  }

  private add(p1: AffinePoint | null, p2: AffinePoint | null): AffinePoint | null {
    if (!p1) return p2;
    if (!p2) return p1;
    const [x1, y1] = p1;
    const [x2, y2] = p2;
    if (x1 === x2 && (y1 + y2) % this.p === 0n) return null;
    const slope =
      x1 === x2 && y1 === y2
        ? (((3n * x1 * x1 + this.a) % this.p) * modInv((2n * y1) % this.p, this.p)) % this.p
        : ((((y2 - y1) % this.p + this.p) % this.p) * modInv(((x2 - x1) % this.p + this.p) % this.p, this.p)) %
          this.p;
    const x3 = ((slope * slope - x1 - x2) % this.p + this.p) % this.p;
    const y3 = ((slope * (x1 - x3) - y1) % this.p + this.p) % this.p;
    return [x3, y3];
  }

  private mul(scalar: bigint, point: AffinePoint): AffinePoint | null {
    let result: AffinePoint | null = null;
    let acc: AffinePoint | null = point;
    let k = scalar;
    while (k > 0n) {
      if (k & 1n) result = this.add(result, acc);
      acc = this.add(acc, acc);
      k >>= 1n;
    }
    return result;
  }

  liftKey(key: Uint8Array): AffinePoint | null {
    if (key.length !== 33 || (key[0] !== 2 && key[0] !== 3)) return null;
    const x = fromBigEndian(key.subarray(1));
    if (x >= this.p) return null;
    let y = this.lift(x);
    if (y === null) return null;
    if (Number(y & 1n) !== (key[0]! & 1)) y = this.p - y;
    return [x, y];
  }

  verifyDigest(key: Uint8Array, signature: Uint8Array, message: Uint8Array): boolean {
    const pointQ = this.liftKey(key);
    if (!pointQ) return false;
    const r = fromBigEndian(signature.subarray(0, 32));
    const s = fromBigEndian(signature.subarray(32));
    if (r < 1n || r >= this.n || s < 1n || s > this.n / 2n) return false;
    const e = fromBigEndian(message);
    const w = modInv(s, this.n);
    const pt = this.add(this.mul((e * w) % this.n, this.g), this.mul((r * w) % this.n, pointQ));
    return pt !== null && pt[0] % this.n === r;
  }
}

const P256_CURVE = new ShortWeierstrassCurve(
  (1n << 256n) - (1n << 224n) + (1n << 192n) + (1n << 96n) - 1n,
  (1n << 256n) - (1n << 224n) + (1n << 192n) + (1n << 96n) - 4n,
  0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn,
  0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296n,
  0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5n,
  0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n,
);

const SECP256K1_CURVE = new ShortWeierstrassCurve(
  (1n << 256n) - (1n << 32n) - 977n,
  0n,
  7n,
  0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n,
  0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n,
  0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n,
);

/** An ML-DSA parameter set of CHECKDATASIG (profiles 4, 5 and 6). */
export type MlDsaParameterSet = 'ML-DSA-44' | 'ML-DSA-65' | 'ML-DSA-87';

/** CHECKDATASIG profiles 4, 5 and 6: parameter set, key and signature bytes. */
export const MLDSA_PROFILES: Readonly<Record<string, { name: MlDsaParameterSet; keyBytes: number; signatureBytes: number }>> = {
  '4': { name: 'ML-DSA-44', keyBytes: 1312, signatureBytes: 2420 },
  '5': { name: 'ML-DSA-65', keyBytes: 1952, signatureBytes: 3309 },
  '6': { name: 'ML-DSA-87', keyBytes: 2592, signatureBytes: 4627 },
};

/**
 * FIPS 204 ML-DSA.Verify, pure, with the empty context, over the 32-byte
 * message. This VM carries no lattice code: a caller that needs profiles 4
 * to 6 installs a verifier (the tests delegate to the Python reference
 * model's pinned fips204.py). Without one, a right-sized signature under a
 * right-sized key is UnsupportedFeature rather than a guess.
 */
export type MlDsaVerifier = (
  parameterSet: MlDsaParameterSet,
  publicKey: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
) => boolean;
let mlDsaVerifier: MlDsaVerifier | undefined;
export function setMlDsaVerifier(verifier: MlDsaVerifier | undefined): void {
  mlDsaVerifier = verifier;
}

function verifyDatasig(
  signature: Uint8Array,
  message: Uint8Array,
  publicKey: Uint8Array,
  algorithm: bigint,
  verifyMlDsa = mlDsaVerifier,
): boolean {
  if (algorithm < 0n || algorithm > 9n) {
    throw new VMError('CHECKDATASIG algorithm');
  }
  if (algorithm >= 7n) {
    if (publicKey.length !== SHRINCS_PUBKEY_SIZE) throw new VMError('CHECKDATASIG SHRINCS key width');
    return verifyShrincs(message, signature, new Uint8Array(0), publicKey, Number(algorithm - 7n));
  }
  if (message.length !== 32) {
    throw new VMError('CHECKDATASIG message width');
  }
  const mldsa = MLDSA_PROFILES[algorithm.toString()];
  if (mldsa) {
    // Every key of the set's size decodes, so the key check is its size.
    if (publicKey.length !== mldsa.keyBytes) throw new VMError('CHECKDATASIG ML-DSA key encoding');
    if (signature.length !== mldsa.signatureBytes) return false;
    if (!verifyMlDsa) {
      throw new UnsupportedFeature(`CHECKDATASIG ${mldsa.name} verification needs an installed verifier (setMlDsaVerifier)`);
    }
    return verifyMlDsa(mldsa.name, publicKey, message, signature);
  }
  if (algorithm === 0n) {
    assertValidBip340Key(publicKey, 'CHECKDATASIG x-only key encoding');
  } else if (algorithm === 2n) {
    if (publicKey.length !== 32 || edDecode(publicKey) === null) {
      throw new VMError('CHECKDATASIG Ed25519 key encoding');
    }
  } else {
    const curve = algorithm === 1n ? P256_CURVE : SECP256K1_CURVE;
    if (curve.liftKey(publicKey) === null) {
      throw new VMError('CHECKDATASIG key encoding');
    }
  }
  if (signature.length !== 64) return false;
  if (algorithm === 0n) {
    try {
      return schnorr.verify(signature, message, publicKey);
    } catch {
      return false;
    }
  }
  if (algorithm === 2n) return verifyEd25519(signature, publicKey, message);
  const curve = algorithm === 1n ? P256_CURVE : SECP256K1_CURVE;
  return curve.verifyDigest(publicKey, signature, message);
}

/** CHECKDATASIG's key size for each profile, the only check CHECKDATAMULTISIG makes of an unselected key. */
const DATA_KEY_BYTES = [32, 33, 32, 33, 1312, 1952, 2592, 48, 48, 48] as const;

// ---------------------------------------------------------------------------
// Wire reader, Output encoding, OutputTemplate, and Deferred Checks (C12a)
// ---------------------------------------------------------------------------

class WireReader {
  offset = 0;
  constructor(readonly buf: Uint8Array) {}
  get remaining(): number {
    return this.buf.length - this.offset;
  }
  take(n: number): Uint8Array {
    if (n < 0 || this.offset + n > this.buf.length) throw new VMError('unexpected end of wire data');
    const slice = this.buf.slice(this.offset, this.offset + n);
    this.offset += n;
    return slice;
  }
  u8(): number {
    if (this.offset + 1 > this.buf.length) throw new VMError('unexpected end of wire data');
    return this.buf[this.offset++]!;
  }
  u16(): number {
    const b = this.take(2);
    return b[0]! | (b[1]! << 8);
  }
  u32(): number {
    const b = this.take(4);
    return (b[0]! | (b[1]! << 8) | (b[2]! << 16) | (b[3]! << 24)) >>> 0;
  }
  u64(): bigint {
    return littleEndian(this.take(8));
  }
  compactSize(maxValue = MAX_ELEMENT_BYTES): number {
    const first = this.u8();
    let val = first;
    if (first === 0xfd) {
      val = this.u16();
      if (val < 0xfd) throw new VMError('noncanonical CompactSize');
    } else if (first === 0xfe) {
      val = this.u32();
      if (val < 0x10000) throw new VMError('noncanonical CompactSize');
    } else if (first === 0xff) {
      const big = this.u64();
      if (big < 0x100000000n) throw new VMError('noncanonical CompactSize');
      if (big > BigInt(maxValue)) throw new VMError('declared length exceeds cap');
      return Number(big);
    }
    if (val > maxValue) throw new VMError('declared length exceeds cap');
    return val;
  }
  bytesField(maxLength: number): Uint8Array {
    const len = this.compactSize(maxLength);
    return this.take(len);
  }
  finish(): void {
    if (this.remaining !== 0) throw new VMError('trailing bytes');
  }
}

function comparePaths(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return a[i]! - b[i]!;
  }
  return a.length - b.length;
}

export function encodeVmOutput(o: VmOutput): Uint8Array {
  const limits = outputPolicyLimits('reset');
  if (!Number.isInteger(o.flags) || o.flags < 0 || o.flags > 7) {
    throw new VMError('output flags');
  }
  if (o.value < 0n || o.value > MAX_MONEY) {
    throw new VMError('output value outside MoneyRange');
  }
  const hasToken = (o.flags & 1) !== 0;
  const isBurn = (o.flags & 2) !== 0;
  const hasState = (o.flags & 4) !== 0;
  if (isBurn && hasState) throw new VMError('burn output cannot have state');
  if (hasToken) {
    if (!o.tokenId || o.tokenId.length !== 32 || isZero32(o.tokenId)) {
      throw new VMError('token ID required');
    }
  } else if (o.tokenId !== undefined) {
    throw new VMError('native output has token ID');
  }
  if (hasState) {
    if (!o.stateRoot || o.stateRoot.length !== 32 || isZero32(o.stateRoot)) {
      throw new VMError('state root required');
    }
  } else if (o.stateRoot !== undefined) {
    throw new VMError('stateless output has state root');
  }
  if (o.branches.length < 1 || o.branches.length > limits.branches) {
    throw new VMError('output branch count');
  }
  const branchHexSet = new Set<string>();
  for (const b of o.branches) {
    if (b.length !== 32) throw new VMError('output branch width');
    const h = hex(b);
    if (branchHexSet.has(h)) throw new VMError('duplicate output branch');
    branchHexSet.add(h);
  }
  if (isBurn ? o.paths.length !== 0 : o.paths.length < 1 || o.paths.length > limits.paths) {
    throw new VMError('output path count');
  }
  let prev: readonly number[] | undefined;
  for (const p of o.paths) {
    if (p.length < 1 || p.length > limits.branches) throw new VMError('invalid output path');
    for (let i = 0; i < p.length; i++) {
      const idx = p[i]!;
      if (!Number.isInteger(idx) || idx < 0 || idx >= o.branches.length || (i > 0 && idx <= p[i - 1]!)) {
        throw new VMError('invalid output path');
      }
    }
    if (prev && comparePaths(prev, p) >= 0) throw new VMError('output path order');
    prev = p;
  }
  const wire = concat(
    Uint8Array.of(o.flags),
    uint(o.value, 8),
    ...(hasToken ? [o.tokenId!] : []),
    ...(hasState ? [o.stateRoot!] : []),
    cs(o.branches.length),
    ...o.branches,
    cs(o.paths.length),
    ...o.paths.map((p) => concat(cs(p.length), ...p.map(cs))),
  );
  if (wire.length > limits.bytes) throw new VMError('output exceeds maximum wire size');
  return wire;
}

export function decodeVmOutput(wire: Uint8Array): VmOutput {
  const reader = new WireReader(wire);
  const flags = reader.u8();
  if (flags > 7) throw new VMError('invalid output flags');
  const value = reader.u64();
  const tokenId = (flags & 1) !== 0 ? reader.take(32) : undefined;
  const stateRoot = (flags & 4) !== 0 ? reader.take(32) : undefined;
  const branchCount = reader.compactSize(MAX_OUTPUT_BRANCHES);
  const branches: Uint8Array[] = [];
  for (let b = 0; b < branchCount; b++) branches.push(reader.take(32));
  const pathCount = reader.compactSize(MAX_OUTPUT_PATHS);
  const paths: number[][] = [];
  for (let p = 0; p < pathCount; p++) {
    const pLen = reader.compactSize(MAX_OUTPUT_BRANCHES);
    const path: number[] = [];
    for (let k = 0; k < pLen; k++) path.push(reader.compactSize(MAX_OUTPUT_BRANCHES - 1));
    paths.push(path);
  }
  reader.finish();
  const out: VmOutput = { flags, value, tokenId, stateRoot, branches, paths };
  encodeVmOutput(out);
  return out;
}

export function requiresBranch(output: VmOutput, root: Uint8Array): boolean {
  if (root.length !== 32 || (output.flags & 2) !== 0 || output.paths.length === 0) {
    return false;
  }
  const branchIndex = output.branches.findIndex((b) => equalBytes(b, root));
  if (branchIndex < 0) return false;
  return output.paths.every((path) => path.includes(branchIndex));
}

// OutputTemplate modes
export const VALUE_ANY = 0;
export const VALUE_EXACT = 1;
export const VALUE_MIN = 2;
export const VALUE_FROM_STACK = 3;

export const TOKEN_ANY = 0;
export const TOKEN_NATIVE = 1;
export const TOKEN_EXACT = 2;
export const TOKEN_SELF = 3;

export const PATHS_OMIT = 0;
export const PATHS_EXPLICIT = 1;
export const PATHS_INHERIT = 2;

export const STATE_NONE = 0;
export const STATE_TEMPLATE = 1;
export const STATE_STACK = 2;

export const OUTPUT_ANY = 0;
export const OUTPUT_TEMPLATE = 1;
export const OUTPUT_STACK = 2;

export type OutputTemplate = {
  valueMode: number;
  tokenMode: number;
  pathsMode: number;
  burn: boolean;
  wildcard: boolean;
  value: bigint;
  tokenId: Uint8Array;
  branchCount: number;
  branchMask: number;
  branchStackMask: number;
  stateMode: number;
  outputMode: number;
  stateRoot: Uint8Array;
  outputIndex: number;
  branches: Uint8Array[];
  paths: number[][];
};

function popcount16(mask: number): number {
  let c = 0;
  for (let i = 0; i < 16; i++) if ((mask >> i) & 1) c++;
  return c;
}

export function parseOutputTemplate(data: Uint8Array): OutputTemplate {
  const reader = new WireReader(data);
  let valueMode: number;
  let tokenMode: number;
  let pathsMode: number;
  let burn: boolean;
  let wildcard: boolean;
  let value: bigint;
  let tokenId: Uint8Array;
  let count: number;
  let mask: number;
  let stackMask: number;
  let stateMode: number;
  let outputMode: number;
  let stateRoot: Uint8Array;
  let outputIndex: number;
  let branches: Uint8Array[];
  const paths: number[][] = [];
  try {
    const flags = reader.u8();
    valueMode = flags & 3;
    tokenMode = (flags >> 2) & 3;
    pathsMode = (flags >> 4) & 3;
    burn = (flags & 0x40) !== 0;
    wildcard = (flags & 0x80) !== 0;
    if (pathsMode === 3) throw new TemplateError('template paths mode');
    value = valueMode === VALUE_EXACT || valueMode === VALUE_MIN ? reader.u64() : 0n;
    tokenId = tokenMode === TOKEN_EXACT ? reader.take(32) : ZERO32;
    count = reader.u8();
    mask = reader.u16();
    stackMask = reader.u16();
    stateMode = reader.u8();
    outputMode = reader.u8();
    if (count > MAX_OUTPUT_BRANCHES) throw new TemplateError('template branch count');
    if (stateMode > 2) throw new TemplateError('template state mode');
    if (outputMode > 2) throw new TemplateError('template output mode');
    if ((mask & stackMask) !== 0) throw new TemplateError('template mask overlap');
    if (count > 0 && ((mask | stackMask) >> count) !== 0) {
      throw new TemplateError('template mask beyond branch count');
    }
    stateRoot = ZERO32;
    if (stateMode === STATE_TEMPLATE) {
      stateRoot = reader.take(32);
      if (isZero32(stateRoot)) throw new TemplateError('template zero state root');
    }
    outputIndex = outputMode === OUTPUT_TEMPLATE ? reader.u16() : 0;
    branches = [];
    const nBranches = popcount16(mask);
    for (let i = 0; i < nBranches; i++) branches.push(reader.take(32));
    if (pathsMode === PATHS_EXPLICIT) {
      const pathCount = reader.compactSize(MAX_OUTPUT_PATHS);
      for (let i = 0; i < pathCount; i++) {
        const pathLen = reader.compactSize(MAX_OUTPUT_BRANCHES);
        const path: number[] = [];
        for (let j = 0; j < pathLen; j++) {
          path.push(reader.compactSize(MAX_OUTPUT_BRANCHES - 1));
        }
        paths.push(path);
      }
    }
    if (reader.remaining !== 0) throw new TemplateError('template trailing bytes');
  } catch (err) {
    if (err instanceof TemplateError) throw err;
    throw new TemplateError(`template truncated or malformed: ${(err as Error).message}`);
  }
  if (burn && pathsMode === PATHS_INHERIT) throw new TemplateError('template burn inherits paths');
  if (burn && pathsMode === PATHS_EXPLICIT && paths.length > 0) {
    throw new TemplateError('template burn with paths');
  }
  return {
    valueMode,
    tokenMode,
    pathsMode,
    burn,
    wildcard,
    value,
    tokenId,
    branchCount: count,
    branchMask: mask,
    branchStackMask: stackMask,
    stateMode,
    outputMode,
    stateRoot,
    outputIndex,
    branches,
    paths,
  };
}

function staticPins(template: OutputTemplate): [number, Uint8Array][] {
  const pins: [number, Uint8Array][] = [];
  let bi = 0;
  for (let slot = 0; slot < 16; slot++) {
    if ((template.branchMask >> slot) & 1) {
      pins.push([slot, template.branches[bi++]!]);
    }
  }
  return pins;
}

function pathsEqual(a: readonly (readonly number[])[], b: readonly (readonly number[])[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const pa = a[i]!;
    const pb = b[i]!;
    if (pa.length !== pb.length) return false;
    for (let j = 0; j < pa.length; j++) {
      if (pa[j] !== pb[j]) return false;
    }
  }
  return true;
}

export function outputMatches(
  template: OutputTemplate,
  output: VmOutput,
  opts: {
    expectedValue: bigint;
    expectedState: Uint8Array;
    pins: readonly [number, Uint8Array][];
    selfRoot: Uint8Array;
    coin?: VmOutput;
  },
): boolean {
  const hasToken = (output.flags & 1) !== 0;
  const isBurn = (output.flags & 2) !== 0;
  const hasState = (output.flags & 4) !== 0;
  if (isBurn !== template.burn) return false;
  if (
    (template.valueMode === VALUE_EXACT || template.valueMode === VALUE_FROM_STACK) &&
    output.value !== opts.expectedValue
  ) {
    return false;
  }
  if (template.valueMode === VALUE_MIN && output.value < opts.expectedValue) return false;
  if (template.tokenMode === TOKEN_NATIVE && hasToken) return false;
  if (template.tokenMode === TOKEN_EXACT) {
    if (isZero32(template.tokenId)) {
      if (hasToken) return false;
    } else if (!hasToken || !output.tokenId || !equalBytes(output.tokenId, template.tokenId)) {
      return false;
    }
  }
  if (
    template.tokenMode === TOKEN_SELF &&
    (!hasToken || !output.tokenId || !equalBytes(output.tokenId, opts.selfRoot))
  ) {
    return false;
  }
  if (template.branchCount > 0 && output.branches.length !== template.branchCount) return false;
  for (const [slot, root] of opts.pins) {
    if (slot >= output.branches.length || !equalBytes(output.branches[slot]!, root)) return false;
  }
  if (template.pathsMode === PATHS_OMIT) {
    if (!template.burn && !opts.pins.every(([, root]) => requiresBranch(output, root))) {
      return false;
    }
  } else if (template.pathsMode === PATHS_EXPLICIT) {
    if (!pathsEqual(output.paths, template.paths)) return false;
  } else {
    // PATHS_INHERIT
    const coin = opts.coin;
    if (!coin) return false;
    if (!pathsEqual(output.paths, coin.paths) || output.branches.length !== coin.branches.length) {
      return false;
    }
    if (!template.wildcard) {
      const pinned = new Set(opts.pins.map(([slot]) => slot));
      for (let i = 0; i < output.branches.length; i++) {
        if (!pinned.has(i) && !equalBytes(output.branches[i]!, coin.branches[i]!)) return false;
      }
    }
  }
  if (template.stateMode === STATE_NONE) return !hasState;
  return hasState && !!output.stateRoot && equalBytes(output.stateRoot, opts.expectedState);
}

/** Exact integer maximum flow (Edmonds-Karp) for C12a joint output claims. */
export function maxClaimFlow(claims: readonly OutputClaim[], values: readonly bigint[]): bigint {
  const nClaims = claims.length;
  const nOutputs = values.length;
  const source = 0;
  const sink = nClaims + nOutputs + 1;
  const size = sink + 1;
  const graph: number[][] = Array.from({ length: size }, () => []);
  const to: number[] = [];
  const cap: bigint[] = [];

  const connect = (a: number, b: number, c: bigint): void => {
    graph[a]!.push(to.length);
    to.push(b);
    cap.push(c);
    graph[b]!.push(to.length);
    to.push(a);
    cap.push(0n);
  };

  for (let c = 0; c < nClaims; c++) {
    const claim = claims[c]!;
    connect(source, 1 + c, claim.amount);
    for (const j of claim.matches) {
      connect(1 + c, 1 + nClaims + j, claim.amount);
    }
  }
  for (let j = 0; j < nOutputs; j++) {
    connect(1 + nClaims + j, sink, values[j]!);
  }

  let flow = 0n;
  while (true) {
    const parentEdge = new Int32Array(size).fill(-1);
    parentEdge[source] = -2;
    const queue: number[] = [source];
    let qHead = 0;
    while (qHead < queue.length && parentEdge[sink] === -1) {
      const node = queue[qHead++]!;
      for (const edge of graph[node]!) {
        if (cap[edge]! > 0n && parentEdge[to[edge]!] === -1) {
          parentEdge[to[edge]!] = edge;
          queue.push(to[edge]!);
        }
      }
    }
    if (parentEdge[sink] === -1) return flow;
    let bottleneck = cap[parentEdge[sink]!]!;
    let node = sink;
    while (node !== source) {
      const edge = parentEdge[node]!;
      if (cap[edge]! < bottleneck) bottleneck = cap[edge]!;
      node = to[edge ^ 1]!;
    }
    node = sink;
    while (node !== source) {
      const edge = parentEdge[node]!;
      cap[edge] = cap[edge]! - bottleneck;
      cap[edge ^ 1] = cap[edge ^ 1]! + bottleneck;
      node = to[edge ^ 1]!;
    }
    flow += bottleneck;
  }
}

/** Apply C12a transaction-wide deferred checks; throws DeferredCheckError on rejection. */
export function checkDeferred(records: readonly DeferredRecord[], outputs: readonly VmOutput[]): void {
  const claims: OutputClaim[] = [];
  const authorized = new Set<number>();
  let pairs = 0;
  for (const record of records) {
    if (record.kind === 'claim') {
      if (
        record.amount < 0n ||
        record.amount >= (1n << 64n) ||
        record.matches.length === 0 ||
        record.matches.some((j) => !Number.isInteger(j) || j < 0 || j >= outputs.length)
      ) {
        throw new VMError('malformed claim record');
      }
      pairs += record.matches.length;
      if (pairs > MAX_TX_CLAIM_PAIRS) throw new DeferredCheckError('claim-pairs-exceeded');
      claims.push(record);
    } else if (record.kind === 'state-auth') {
      if (record.outputs.some((j) => !Number.isInteger(j) || j < 0 || j >= outputs.length)) {
        throw new VMError('malformed state authorization record');
      }
      for (const j of record.outputs) authorized.add(j);
    }
  }
  for (let j = 0; j < outputs.length; j++) {
    if ((outputs[j]!.flags & 4) !== 0 && !authorized.has(j)) {
      throw new DeferredCheckError('state-output-unauthorized');
    }
  }
  let claimed = 0n;
  for (const c of claims) claimed += c.amount;
  if (maxClaimFlow(claims, outputs.map((o) => o.value)) !== claimed) {
    throw new DeferredCheckError('output-overclaimed');
  }
}

// ---------------------------------------------------------------------------
// Script scanning and AST decoding
// ---------------------------------------------------------------------------

export type VmInstruction = {
  kind: 'ins';
  opcode: number;
  data?: Uint8Array;
  start: number;
  end: number;
};

export type VmConditional = {
  kind: 'cond';
  opcode: 0x61 | 0x62;
  thenArm: VmNode[];
  elseArm: VmNode[];
  hasElse: boolean;
  start: number;
};

export type VmLoop = {
  kind: 'loop';
  opcode: 0x69;
  body: VmNode[];
  start: number;
};

export type VmNode = VmInstruction | VmConditional | VmLoop;

function readInstruction(script: Uint8Array, pos: number): [VmInstruction, number] {
  const start = pos;
  const opcode = script[pos++]!;
  if (opcode >= 1 && opcode <= 75) {
    const end = pos + opcode;
    if (end > script.length || opcode > MAX_ELEMENT_BYTES) {
      throw new VMError('truncated or oversized fixed push', { byteOffset: start, opcode });
    }
    return [{ kind: 'ins', opcode, data: script.slice(pos, end), start, end }, end];
  }
  if (opcode === 0x4c) {
    const reader = new WireReader(script.subarray(pos));
    let length: number;
    try {
      length = reader.compactSize(MAX_ELEMENT_BYTES);
    } catch (err) {
      throw new VMError((err as Error).message, { byteOffset: start, opcode });
    }
    if (length >= 1 && length <= 75) {
      throw new VMError('noncanonical PUSHDATA length', { byteOffset: start, opcode });
    }
    const dataStart = pos + reader.offset;
    const end = dataStart + length;
    if (end > script.length) {
      throw new VMError('truncated PUSHDATA', { byteOffset: start, opcode });
    }
    return [{ kind: 'ins', opcode, data: script.slice(dataStart, end), start, end }, end];
  }
  return [{ kind: 'ins', opcode, start, end: pos }, pos];
}

export function successScan(script: Uint8Array, opts?: { allowEmitLog?: boolean }): boolean {
  if (script.length > MAX_SCRIPT_BYTES) throw new VMError('script exceeds explicit bound');
  const allowEmitLog = opts?.allowEmitLog ?? false;
  let pos = 0;
  while (pos < script.length) {
    const op = script[pos]!;
    if (op === EMITLOG_OP && !allowEmitLog) {
      throw new VMError('EMITLOG is invalid on-chain', { byteOffset: pos, opcode: op });
    }
    if (op === EXT2_OP) {
      if (pos + 1 === script.length) {
        throw new VMError('truncated EXT2 selector', { byteOffset: pos, opcode: op });
      }
      return true;
    }
    if (!ASSIGNED_SET.has(op)) return true;
    [, pos] = readInstruction(script, pos);
  }
  return false;
}

export function decodeScriptAst(script: Uint8Array, opts?: { allowEmitLog?: boolean }): VmNode[] {
  if (successScan(script, opts)) {
    throw new VMError('automatic-success script has no ordinary AST');
  }
  const instructions: VmInstruction[] = [];
  let pos = 0;
  while (pos < script.length) {
    const [ins, next] = readInstruction(script, pos);
    instructions.push(ins);
    pos = next;
  }
  let cursor = 0;
  const sequence = (
    depth: number,
    loopDepth: number,
    terminators: readonly number[],
  ): [VmNode[], number | undefined] => {
    if (depth > MAX_AST_DEPTH) throw new VMError('AST depth exceeded');
    const nodes: VmNode[] = [];
    while (cursor < instructions.length) {
      const ins = instructions[cursor++]!;
      const op = ins.opcode;
      if (op === 0x63 || op === 0x64 || op === 0x6a) {
        if (!terminators.includes(op)) {
          throw new VMError('unmatched or crossing structure delimiter', {
            byteOffset: ins.start,
            opcode: op,
          });
        }
        return [nodes, op];
      }
      if (op === 0x61 || op === 0x62) {
        const [thenArm, end] = sequence(depth + 1, loopDepth, [0x63, 0x64]);
        let elseArm: VmNode[] = [];
        let close = end;
        const hasElse = end === 0x63;
        if (hasElse) [elseArm, close] = sequence(depth + 1, loopDepth, [0x64]);
        if (close !== 0x64) throw new VMError('unclosed IF', { byteOffset: ins.start, opcode: op });
        nodes.push({ kind: 'cond', opcode: op, thenArm, elseArm, hasElse, start: ins.start });
      } else if (op === 0x69) {
        if (loopDepth >= MAX_LOOP_NESTING) {
          throw new VMError('loop nesting exceeds two', { byteOffset: ins.start, opcode: op });
        }
        const [body, end] = sequence(depth + 1, loopDepth + 1, [0x6a]);
        if (end !== 0x6a) {
          throw new VMError('unclosed ENUMERATE', { byteOffset: ins.start, opcode: op });
        }
        nodes.push({ kind: 'loop', opcode: 0x69, body, start: ins.start });
      } else {
        nodes.push(ins);
      }
    }
    return [nodes, undefined];
  };
  const [ast] = sequence(0, 0, []);
  return ast;
}

// ---------------------------------------------------------------------------
// Transaction decoding, identity digests, and sighash
// ---------------------------------------------------------------------------

function encodeWitnessWire(w: VmWitness, core: boolean): Uint8Array {
  const base = concat(bytes(w.script), cs(w.siblings.length), ...w.siblings);
  if (core) return base;
  return concat(base, cs(w.arguments.length), ...w.arguments.map((a) => bytes(a)));
}

function encodeInputWire(inp: VmInput, core: boolean): Uint8Array {
  const prefix = concat(
    inp.prevTxid,
    uint(BigInt(inp.prevIndex), 4),
    uint(BigInt(inp.sequence), 4),
    Uint8Array.of(inp.flags),
  );
  if (inp.flags === 1) {
    const wits = inp.witnesses ?? [];
    return concat(
      prefix,
      cs(inp.pathIndex ?? 0),
      cs(wits.length),
      ...wits.map((w) => encodeWitnessWire(w, core)),
    );
  }
  if (inp.flags === 2) {
    if (!inp.coinbaseData) return concat(prefix, cs(0));
    return concat(prefix, cs(1), bytes(inp.coinbaseData));
  }
  if (inp.flags === 4) return prefix;
  // flags === 3 (mint)
  const w = inp.witnesses?.[0];
  if (!w) throw new VMError('mint input missing witness');
  return concat(prefix, encodeWitnessWire(w, core));
}

/** The 41 wire bytes of a read input, which are also its core. */
export function encodeReadInput(read: VmReadInput): Uint8Array {
  if (read.prevTxid.length !== 32) throw new VMError('read input txid must be 32 bytes');
  return concat(
    read.prevTxid,
    uint(BigInt(read.prevIndex), 4),
    uint(0xffffffffn, 4),
    Uint8Array.of(READ_INPUT_FLAGS),
  );
}

function txReads(tx: VmTransaction): readonly VmReadInput[] {
  return tx.reads ?? [];
}

function encodeTxHeader(tx: VmTransaction): Uint8Array {
  return concat(
    uint(7n, 4),
    uint(tx.lock, 8),
    uint(BigInt(tx.inputs.length + txReads(tx).length), 2),
    uint(BigInt(tx.outputs.length), 2),
  );
}

/**
 * The transaction's wire bytes: header, inputs, read inputs, outputs. A
 * transaction without reads has the bytes it had before read inputs existed.
 */
export function encodeTransaction(tx: VmTransaction): Uint8Array {
  const reads = txReads(tx);
  if (tx.inputs.length === 0) throw new VMError('empty transaction inputs');
  if (tx.inputs.length + reads.length > 0xffff || tx.outputs.length > 0xffff) {
    throw new VMError('transaction header');
  }
  const seen = new Set<string>();
  for (const item of [...tx.inputs, ...reads]) {
    const key = `${hex(item.prevTxid)}:${item.prevIndex}`;
    if (seen.has(key)) throw new VMError('repeated outpoint');
    seen.add(key);
  }
  if (reads.length && tx.inputs.some((inp) => inp.flags === 2)) {
    throw new VMError('a coinbase has no read inputs');
  }
  return concat(
    encodeTxHeader(tx),
    ...tx.inputs.map((inp) => encodeInputWire(inp, false)),
    ...reads.map(encodeReadInput),
    ...tx.outputs.map((o) => encodeVmOutput(o)),
  );
}

export function decodeTransaction(
  wire: Uint8Array,
  opts?: { maxArguments?: number },
): VmTransaction {
  const maxArguments = opts?.maxArguments ?? MAX_ARGUMENTS;
  const reader = new WireReader(wire);
  const version = reader.u32();
  if (version !== 7) throw new VMError(`unsupported tx version ${version}`);
  const lock = reader.u64();
  const lockKind = Number(lock & 255n);
  if (lockKind > 2 || (lockKind === 0 && lock !== 0n)) throw new VMError('invalid tx lock');
  const inputCount = reader.u16();
  const outputCount = reader.u16();
  if (inputCount === 0) throw new VMError('empty transaction inputs');

  const readWitness = (): VmWitness => {
    const script = reader.bytesField(MAX_SCRIPT_BYTES);
    const sibCount = reader.compactSize(MAX_BRANCH_PROOF_DEPTH);
    const siblings: Uint8Array[] = [];
    for (let i = 0; i < sibCount; i++) siblings.push(reader.take(32));
    const argCount = reader.compactSize(maxArguments);
    const args: Uint8Array[] = [];
    for (let i = 0; i < argCount; i++) args.push(reader.bytesField(MAX_ELEMENT_BYTES));
    return { script, siblings, arguments: args };
  };

  const inputs: VmInput[] = [];
  const reads: VmReadInput[] = [];
  for (let i = 0; i < inputCount; i++) {
    const prevTxid = reader.take(32);
    const prevIndex = reader.u32();
    const sequence = reader.u32();
    const flags = reader.u8();
    if (flags === READ_INPUT_FLAGS) {
      // Nothing follows the flags byte of a read input.
      if (sequence !== 0xffffffff) throw new VMError('read input sequence');
      reads.push({ prevTxid, prevIndex });
      continue;
    }
    // Every read input follows every other input.
    if (reads.length) throw new VMError('read input order');
    if (flags === 1) {
      const pathIndex = reader.compactSize(MAX_OUTPUT_PATHS - 1);
      const witCount = reader.compactSize(MAX_OUTPUT_BRANCHES);
      const witnesses: VmWitness[] = [];
      for (let w = 0; w < witCount; w++) witnesses.push(readWitness());
      inputs.push({ prevTxid, prevIndex, sequence, flags: 1, pathIndex, witnesses });
    } else if (flags === 2) {
      const count = reader.compactSize(1);
      const coinbaseData = count === 1 ? reader.bytesField(MAX_ELEMENT_BYTES) : null;
      inputs.push({ prevTxid, prevIndex, sequence, flags: 2, coinbaseData });
    } else if (flags === 3) {
      inputs.push({ prevTxid, prevIndex, sequence, flags: 3, witnesses: [readWitness()] });
    } else if (flags === 4) {
      inputs.push({ prevTxid, prevIndex, sequence, flags: 4 });
    } else {
      throw new VMError(`invalid input flags ${flags}`);
    }
  }

  const outputs: VmOutput[] = [];
  for (let i = 0; i < outputCount; i++) {
    const flags = reader.u8();
    if (flags > 7) throw new VMError('invalid output flags');
    const value = reader.u64();
    const tokenId = (flags & 1) !== 0 ? reader.take(32) : undefined;
    const stateRoot = (flags & 4) !== 0 ? reader.take(32) : undefined;
    const branchCount = reader.compactSize(MAX_OUTPUT_BRANCHES);
    const branches: Uint8Array[] = [];
    for (let b = 0; b < branchCount; b++) branches.push(reader.take(32));
    const pathCount = reader.compactSize(MAX_OUTPUT_PATHS);
    const paths: number[][] = [];
    for (let p = 0; p < pathCount; p++) {
      const pLen = reader.compactSize(MAX_OUTPUT_BRANCHES);
      const path: number[] = [];
      for (let k = 0; k < pLen; k++) path.push(reader.compactSize(MAX_OUTPUT_BRANCHES - 1));
      paths.push(path);
    }
    const out: VmOutput = { flags, value, tokenId, stateRoot, branches, paths };
    encodeVmOutput(out);
    outputs.push(out);
  }
  reader.finish();
  const seen = new Set<string>();
  for (const item of [...inputs, ...reads]) {
    const key = `${hex(item.prevTxid)}:${item.prevIndex}`;
    if (seen.has(key)) throw new VMError('repeated outpoint');
    seen.add(key);
  }
  if (!outputCount && inputs.some((inp) => inp.flags === 2)) throw new VMError('coinbase shape');
  if (reads.length && inputs.some((inp) => inp.flags === 2)) {
    throw new VMError('a coinbase has no read inputs');
  }
  if (inputs.length === 0) throw new VMError('a transaction needs a consuming input');
  return reads.length ? { lock, inputs, outputs, reads } : { lock, inputs, outputs };
}

export type TxIdentityDigests = {
  txid: Uint8Array;
  txhash: Uint8Array;
  inputsRoot: Uint8Array;
  fullInputsRoot: Uint8Array;
  outputsRoot: Uint8Array;
  outputLeaves: Uint8Array[];
  /** IndexedTreeRoot of the read inputs' core leaves; only when the transaction reads. */
  readsRoot?: Uint8Array;
};

export function identityDigests(tx: VmTransaction, chainId: Uint8Array): TxIdentityDigests {
  if (chainId.length !== 32) throw new VMError('chainId must be 32 bytes');
  // A read input has no witness: its core and full encodings are its 41 bytes,
  // and its leaves follow the other inputs' leaves in wire order.
  const readWires = txReads(tx).map(encodeReadInput);
  const cores = [...tx.inputs.map((inp) => encodeInputWire(inp, true)), ...readWires];
  const fulls = [...tx.inputs.map((inp) => encodeInputWire(inp, false)), ...readWires];
  const outputWires = tx.outputs.map((o) => encodeVmOutput(o));
  const outputLeaves = outputWires.map((w) => tagged('output', bytes(w)));
  const inputsRoot = indexedRoot(cores.map((c) => tagged('inputcore', c)));
  const fullInputsRoot = indexedRoot(fulls.map((f) => tagged('inputfull', f)));
  const outputsRoot = indexedRoot(outputLeaves);
  const header = encodeTxHeader(tx);
  const txid = tagged('txid', concat(chainId, header, inputsRoot, outputsRoot));
  const txhash = tagged('txhash', concat(chainId, header, fullInputsRoot, outputsRoot));
  const ids: TxIdentityDigests = { txid, txhash, inputsRoot, fullInputsRoot, outputsRoot, outputLeaves };
  if (readWires.length) ids.readsRoot = readsRoot(tx);
  return ids;
}

/** ReadsRoot: IndexedTreeRoot of InputCoreLeaf(read_j); defined when the transaction reads. */
export function readsRoot(tx: VmTransaction): Uint8Array {
  const reads = txReads(tx);
  if (!reads.length) throw new VMError('transaction has no read inputs');
  return indexedRoot(reads.map((read) => tagged('inputcore', encodeReadInput(read))));
}

/**
 * The resolved coins list the inputs' coins, then (when the transaction reads)
 * the read coins: the wire order of its inputs. Split them.
 */
export function splitResolvedCoins(
  tx: VmTransaction,
  resolved: readonly (VmOutput | null)[],
): { inputs: readonly (VmOutput | null)[]; reads?: readonly VmOutput[] } {
  const n = tx.inputs.length;
  const reads = txReads(tx);
  if (resolved.length === n) return { inputs: resolved };
  if (reads.length && resolved.length === n + reads.length) {
    const readCoins = resolved.slice(n);
    if (readCoins.some((coin) => !coin)) throw new VMError('missing resolved coin for read input');
    return { inputs: resolved.slice(0, n), reads: readCoins as VmOutput[] };
  }
  throw new VMError('resolved coin count mismatch');
}

/** CoinsRoot covers only the consuming inputs' coins; read coins are not in it. */
export function coinsRoot(tx: VmTransaction, resolvedAll: readonly (VmOutput | null)[]): Uint8Array {
  const resolved = splitResolvedCoins(tx, resolvedAll).inputs;
  const leaves = tx.inputs.map((inp, i) => {
    if (inp.flags === 3) return tagged('coinentry', bytes(new Uint8Array(0)));
    const coin = resolved[i];
    if (!coin) throw new VMError(`missing resolved coin for input ${i}`);
    return tagged('coinentry', bytes(encodeVmOutput(coin)));
  });
  return indexedRoot(leaves);
}

export function signingMessage(
  tx: VmTransaction,
  chainId: Uint8Array,
  resolved: readonly (VmOutput | null)[],
  inputIndex: number,
  witnessIndex: number,
  mode: 0 | 1 | 2,
  positiveDelta?: Uint8Array,
): Uint8Array {
  const ids = identityDigests(tx, chainId);
  const cRoot = coinsRoot(tx, resolved);
  const inp = tx.inputs[inputIndex];
  if (!inp) throw new VMError('input index out of range');
  const witnesses = inp.witnesses ?? [];
  const witness = witnesses[witnessIndex];
  if (!witness) throw new VMError('witness index out of range');
  const leaf = branchLeafHash(witness.script);

  if (inp.flags === 1) {
    const coin = resolved[inputIndex];
    if (!coin) throw new VMError('missing resolved coin for spend');
    const path = coin.paths[inp.pathIndex ?? 0];
    if (!path || witnessIndex >= path.length) throw new VMError('invalid spend path/witness index');
    const branchIndex = path[witnessIndex]!;
    const expectedRoot = coin.branches[branchIndex];
    if (!expectedRoot || !equalBytes(branchRootHash(leaf, witness.siblings), expectedRoot)) {
      throw new VMError('branch membership proof failed');
    }
    const selector = concat(
      Uint8Array.of(1),
      uint(BigInt(inputIndex), 4),
      uint(BigInt(branchIndex), 4),
      leaf,
    );
    if (mode === 0) {
      return tagged('sighash', concat(chainId, Uint8Array.of(0), ids.txid, cRoot, selector));
    }
    if (mode === 2 && inputIndex >= ids.outputLeaves.length) {
      throw new VMError('partial mode 02 unavailable');
    }
    const core = encodeInputWire(inp, true);
    const coinWire = encodeVmOutput(coin);
    const ownHash = tagged('owninput', concat(core, cs(coinWire.length), coinWire));
    const commitment = mode === 1 ? ids.outputsRoot : ids.outputLeaves[inputIndex]!;
    // Modes 01 and 02 commit to the read inputs when there are any, so that
    // nobody can add, remove or swap a read after a partial signature.
    const reads = ids.readsRoot ?? new Uint8Array(0);
    return tagged(
      'sighash',
      concat(chainId, Uint8Array.of(mode), uint(7n, 4), uint(tx.lock, 8), ownHash, commitment, reads, selector),
    );
  }
  if (inp.flags === 3) {
    if (mode !== 0 || !positiveDelta || positiveDelta.length !== 16) {
      throw new VMError('mint signing requires mode 0 and 16-byte positive delta');
    }
    if (!equalBytes(branchRootHash(leaf, witness.siblings), inp.prevTxid)) {
      throw new VMError('mint branch membership proof failed');
    }
    const selector = concat(Uint8Array.of(3), inp.prevTxid, positiveDelta, leaf);
    return tagged('sighash', concat(chainId, Uint8Array.of(0), ids.txid, cRoot, selector));
  }
  throw new VMError('input kind is not signed');
}

export function authenticatedContext(
  tx: VmTransaction,
  chainId: Uint8Array,
  resolvedAll: readonly (VmOutput | null)[],
  inputIndex: number,
  witnessIndex: number,
): { invocation: InvocationContext; signing: SigningContext } {
  const split = splitResolvedCoins(tx, resolvedAll);
  const resolved = split.inputs;
  const inp = tx.inputs[inputIndex];
  if (!inp) throw new VMError('invocation input index out of range');
  const witnesses = inp.witnesses ?? [];
  const witness = witnesses[witnessIndex];
  if (!witness) throw new VMError('invocation witness index out of range');
  const isMint = inp.flags === 3;
  let mintDelta: bigint | undefined;
  if (isMint) {
    const token = inp.prevTxid;
    let incoming = 0n;
    for (const c of resolved) {
      if (c && c.tokenId && equalBytes(c.tokenId, token)) incoming += c.value;
    }
    let outgoing = 0n;
    for (const o of tx.outputs) {
      if (o.tokenId && equalBytes(o.tokenId, token)) outgoing += o.value;
    }
    mintDelta = outgoing - incoming;
    if (mintDelta <= 0n || mintDelta >= (1n << 127n)) {
      throw new VMError('mint delta must be positive N');
    }
  }
  const coin = resolved[inputIndex];
  let selectedBranchIndex: number | undefined;
  let selectedPathIndex: number | undefined;
  let branchRoot: Uint8Array;
  if (isMint) {
    branchRoot = inp.prevTxid;
  } else {
    if (!coin) throw new VMError('missing resolved coin for spend');
    selectedPathIndex = inp.pathIndex ?? 0;
    const path = coin.paths[selectedPathIndex];
    if (!path || witnessIndex >= path.length) throw new VMError('selected path/witness out of range');
    selectedBranchIndex = path[witnessIndex]!;
    branchRoot = coin.branches[selectedBranchIndex]!;
    if (!branchRoot) throw new VMError('selected branch index out of range');
  }

  const inputViews: VmInputView[] = tx.inputs.map((item, idx) => ({
    flags: item.flags,
    coin: resolved[idx] ?? undefined,
    mintTokenId: item.flags === 3 ? item.prevTxid : undefined,
  }));
  const ids = identityDigests(tx, chainId);
  const invocation: InvocationContext = {
    inputs: inputViews,
    outputs: tx.outputs,
    invocationKind: isMint ? 'mint' : 'spend',
    inputIndex,
    branchRoot,
    selectedPathIndex,
    selectedBranchIndex,
    mintDelta,
    transaction: tx,
    chainId,
    txid: ids.txid,
    ...(split.reads ? { reads: split.reads } : {}),
  };
  const modes: (0 | 1 | 2)[] = isMint ? [0] : inputIndex < tx.outputs.length ? [0, 1, 2] : [0, 1];
  const deltaBytes = mintDelta !== undefined ? unsignedBytes(mintDelta, 16) : undefined;
  const messages: Partial<Record<0 | 1 | 2, Uint8Array>> = {};
  for (const m of modes) {
    messages[m] = signingMessage(tx, chainId, resolvedAll, inputIndex, witnessIndex, m, deltaBytes);
  }
  const signing: SigningContext = {
    selectedLeafHash: branchLeafHash(witness.script),
    messages,
    invocationKind: invocation.invocationKind,
    inputIndex,
    outputCount: tx.outputs.length,
  };
  return { invocation, signing };
}

// ---------------------------------------------------------------------------
// Core VM evaluator
// ---------------------------------------------------------------------------

function outputFieldSizes(outputs: readonly VmOutput[], hints: FieldSizes = {}): FieldSizes {
  const records = outputs.map(output => encodeVmOutput(output).length);
  const paths: number[] = [];
  for (const output of outputs) {
    output.paths.forEach((path, slot) => {
      // Valid paths have a one-byte count and one byte per branch index.
      paths[slot] = Math.max(paths[slot] ?? 0, 1 + path.length);
    });
  }

  const fields = { ...hints };
  for (const op of [0xe6, 0xe7] as const) {
    const actual = op === 0xe6 ? paths : records;
    const sizes = hints[op];
    if (!sizes?.length) {
      fields[op] = actual;
      continue;
    }
    if (op === 0xe7 && sizes.length !== records.length) throw new VMError('field-size hint count');
    // For an unlisted path slot the estimator uses the widest supplied bound.
    let widest = 0;
    for (const size of sizes) {
      if (!Number.isInteger(size) || size < 0 || size > MAX_ELEMENT_BYTES) {
        throw new VMError('invalid field-size bound');
      }
      widest = Math.max(widest, size);
    }
    if (actual.some((size, i) => (sizes[i] ?? widest) < size)) {
      throw new VMError('field-size hint below authenticated field');
    }
  }
  return fields;
}

export function evaluateScript(
  script: Uint8Array,
  args: readonly Uint8Array[],
  options: EvaluateOptions = {},
): VMResult {
  const invocation = options.invocation;
  const signing = options.signing;
  const allowEmitLog = options.allowEmitLog ?? false;
  const maxCost = options.maxInvocationCost ?? DEFAULT_MAX_INVOCATION_COST;
  const fieldSizes = invocation ? outputFieldSizes(invocation.outputs, options.fieldSizes) : options.fieldSizes;

  let inputCount: number;
  let outputCount: number;
  if (invocation) {
    if (options.inputCount !== undefined && options.inputCount !== invocation.inputs.length) {
      throw new VMError('input count disagrees with invocation context');
    }
    if (options.outputCount !== undefined && options.outputCount !== invocation.outputs.length) {
      throw new VMError('output count disagrees with invocation context');
    }
    inputCount = invocation.inputs.length;
    outputCount = invocation.outputs.length;
  } else {
    inputCount = options.inputCount ?? 0;
    outputCount = options.outputCount ?? 0;
  }

  if (script.length > MAX_SCRIPT_BYTES) throw new VMError('script exceeds explicit bound');
  if (inputCount < 0 || inputCount > MAX_INPUTS || outputCount < 0 || outputCount > MAX_OUTPUTS) {
    throw new VMError('invalid transaction counts');
  }
  const maxArguments = options.maxArguments ?? MAX_ARGUMENTS;
  if (args.length > maxArguments || args.some((a) => a.length > MAX_ELEMENT_BYTES)) {
    throw new VMError('argument framing exceeds bounds');
  }
  if (
    signing &&
    invocation &&
    (signing.invocationKind !== invocation.invocationKind ||
      signing.inputIndex !== invocation.inputIndex ||
      signing.outputCount !== invocation.outputs.length)
  ) {
    throw new VMError('signing and invocation identities disagree');
  }
  const mint = invocation?.invocationKind === 'mint';
  const initialBytes = args.reduce((sum, arg) => sum + arg.length, mint ? MIN_NUMERIC_BYTES : 0);
  if (args.length + Number(mint) > MAX_STACK_ITEMS || initialBytes > MAX_VM_BYTES) {
    throw new VMError('initial stack exceeds bounds');
  }
  const initial: Uint8Array[] = args.map((a) => Uint8Array.from(a));
  if (mint) {
    if (invocation.mintDelta === undefined || invocation.mintDelta <= 0n) {
      throw new VMError('mint delta must be positive N');
    }
    initial.push(vmNumber(invocation.mintDelta));
  }
  if (signing && (signing.outputCount !== outputCount || signing.inputIndex >= inputCount)) {
    throw new VMError('signing context indices disagree with invocation counts');
  }
  if (signing && !equalBytes(branchLeafHash(script), signing.selectedLeafHash)) {
    throw new VMError('selected leaf does not match script');
  }

  if (successScan(script, { allowEmitLog })) {
    const charge = BigInt(script.length);
    if (charge > maxCost) throw new VMError('static cost exceeds bound');
    return {
      success: true,
      automatic: true,
      chargedCost: charge,
      stack: null,
      records: [],
      logs: [],
      stateHashPreimages: {},
      authorizedOutputStates: {},
    };
  }

  const ast = decodeScriptAst(script, { allowEmitLog });

  let chargedCost = BigInt(script.length);
  if (!options.skipStaticCost && !allowEmitLog) {
    chargedCost = staticInvocationCu(
      script,
      initial.map((x) => x.length),
      inputCount,
      outputCount,
      fieldSizes,
    );
    if (chargedCost > maxCost) throw new VMError('static cost exceeds bound');
  }

  const stack: Uint8Array[] = initial;
  const alt: Uint8Array[] = [];
  const records: DeferredRecord[] = [];
  const logs: EmitLogEntry[] = [];
  const stateHashPreimages: Record<string, Uint8Array[]> = {};
  const authorizedOutputStates: Record<number, string> = {};

  let currentOffset: number | undefined;
  let currentOpcode: number | undefined;

  const fail = (msg: string): never => {
    throw new VMError(msg, { byteOffset: currentOffset, opcode: currentOpcode });
  };

  const pop = (): Uint8Array => {
    const v = stack.pop();
    if (!v) fail('stack underflow');
    return v!;
  };

  const push = (value: Uint8Array, alternate = false): void => {
    const target = alternate ? alt : stack;
    const cap = alternate ? MAX_ALTSTACK_ITEMS : MAX_STACK_ITEMS;
    if (value.length > MAX_ELEMENT_BYTES || target.length >= cap) {
      fail('VM stack bound exceeded');
    }
    let totalBytes = value.length;
    for (const item of stack) totalBytes += item.length;
    for (const item of alt) totalBytes += item.length;
    if (totalBytes > MAX_VM_BYTES) fail('VM stack bound exceeded');
    target.push(value);
  };

  const requireStack = (n: number): void => {
    if (stack.length < n) fail('stack underflow');
  };

  const ctx = (): InvocationContext => {
    if (!invocation) {
      throw new UnsupportedFeature('introspection requires resolved invocation context', {
        byteOffset: currentOffset,
        opcode: currentOpcode,
      });
    }
    return invocation;
  };

  const inputView = (index: bigint): VmInputView => {
    const c = ctx();
    if (index < 0n || index >= BigInt(c.inputs.length)) fail('input index out of range');
    return c.inputs[Number(index)]!;
  };

  const coinView = (index: bigint): VmOutput => {
    const item = inputView(index);
    if ((item.flags !== 1 && item.flags !== 4) || !item.coin) {
      fail('UTXO read at mint or coinbase input');
    }
    return item.coin!;
  };

  // READCOIN: field `field` of read coin `index` (lotusd ReadCoinField).
  const readCoinField = (index: bigint, field: bigint): Uint8Array => {
    const c = ctx();
    const reads = c.transaction?.reads ?? [];
    if (index < 0n || index >= BigInt(reads.length)) fail('read index out of range');
    const j = Number(index);
    const coin = c.reads?.length === reads.length ? c.reads[j] : undefined;
    if (!coin) {
      throw new UnsupportedFeature('read coin unavailable', {
        byteOffset: currentOffset,
        opcode: currentOpcode,
      });
    }
    const read = reads[j]!;
    switch (field) {
      case 0n: return vmNumber(BigInt(coin.flags));
      case 1n: return vmNumber(coin.value);
      case 2n: return (coin.flags & 1) !== 0 && coin.tokenId ? coin.tokenId : ZERO32;
      case 3n: return (coin.flags & 4) !== 0 && coin.stateRoot ? coin.stateRoot : ZERO32;
      case 4n: return vmNumber(BigInt(coin.branches.length));
      case 5n: case 6n: case 7n: case 8n: {
        const k = Number(field - 5n);
        if (k >= coin.branches.length) fail('read coin branch out of range');
        return coin.branches[k]!;
      }
      case 9n: return vmNumber(BigInt(coin.paths.length));
      case 10n: return encodeVmOutput(coin);
      case 11n: return read.prevTxid;
      case 12n: return vmNumber(BigInt(read.prevIndex));
      default: return fail('read coin field');
    }
  };

  const outputView = (index: bigint): VmOutput => {
    const c = ctx();
    if (index < 0n || index >= BigInt(c.outputs.length)) fail('output index out of range');
    return c.outputs[Number(index)]!;
  };

  const enforceOutput = (): void => {
    const claim = vmNumeric(pop());
    const templateBytes = pop();
    const c = ctx();
    if (claim < 0n || claim >= (1n << 64n)) fail('ENFORCEOUTPUT claim range');
    const template = parseOutputTemplate(templateBytes);
    const isMint = c.invocationKind === 'mint';
    if (isMint && template.pathsMode === PATHS_INHERIT) fail('template inherit in mint');
    let expectedValue = template.value;
    if (template.valueMode === VALUE_FROM_STACK) {
      expectedValue = vmNumeric(pop());
      if (expectedValue < 0n || expectedValue >= (1n << 64n)) fail('ENFORCEOUTPUT value range');
    }
    const pins = staticPins(template);
    for (let slot = 15; slot >= 0; slot--) {
      if ((template.branchStackMask >> slot) & 1) {
        const root = pop();
        if (root.length !== 32) fail('ENFORCEOUTPUT root width');
        pins.push([slot, root]);
      }
    }
    let expectedState = template.stateRoot;
    if (template.stateMode === STATE_STACK) {
      expectedState = pop();
      if (expectedState.length !== 32) fail('ENFORCEOUTPUT state width');
      if (isZero32(expectedState)) fail('ENFORCEOUTPUT zero state');
    }
    let startIdx = 0;
    let endIdx = c.outputs.length;
    if (template.outputMode !== OUTPUT_ANY) {
      const idx =
        template.outputMode === OUTPUT_TEMPLATE ? BigInt(template.outputIndex) : vmNumeric(pop());
      if (idx < 0n || idx >= BigInt(c.outputs.length)) fail('introspection index out of range');
      startIdx = Number(idx);
      endIdx = startIdx + 1;
    }
    const coin = isMint ? undefined : coinView(BigInt(c.inputIndex));
    const matched: number[] = [];
    for (let j = startIdx; j < endIdx; j++) {
      if (
        outputMatches(template, c.outputs[j]!, {
          expectedValue,
          expectedState,
          pins,
          selfRoot: c.branchRoot,
          coin,
        })
      ) {
        matched.push(j);
      }
    }
    if (matched.length === 0) fail('ENFORCEOUTPUT no matching output');
    if (template.stateMode !== STATE_NONE) {
      records.push({ kind: 'state-auth', outputs: matched });
      const stateHex = hex(expectedState);
      for (const j of matched) {
        authorizedOutputStates[j] = stateHex;
      }
    }
    records.push({ kind: 'claim', amount: claim, matches: matched });
  };

  let steps = 0;
  const tick = () => {
    if (++steps > MAX_STEPS) fail('step bound exceeded');
  };
  const execute = (nodes: readonly VmNode[], activeLoops: number): number => {
    for (const node of nodes) {
      currentOffset = node.start;
      currentOpcode = node.opcode;
      try {
        tick();
        if (node.kind === 'cond') {
          let condition = vmBoolean(pop());
          if (node.opcode === 0x62) condition = !condition;
          const signal = execute(condition ? node.thenArm : node.elseArm, activeLoops);
          if (signal !== 0) return signal;
          continue;
        }
        if (node.kind === 'loop') {
          const bound = vmNumeric(pop());
          if (bound < 0n || bound > BigInt(MAX_LOOP_BOUND)) fail('loop bound outside 0..256');
          const count = Number(bound);
          for (let i = 0; i < count; i++) {
            tick();
            push(vmNumber(BigInt(i)));
            const signal = execute(node.body, activeLoops + 1);
            if (signal !== 0) {
              if (signal > 1) return signal - 1;
              break;
            }
          }
          continue;
        }

        const op = node.opcode;
        if (node.data !== undefined) {
          push(node.data);
        } else if (op === 0x00) {
          push(vmNumber(0n));
        } else if (op >= 0x4d && op <= 0x5d) {
          push(vmNumber(op === 0x4d ? -1n : BigInt(op - 0x4d)));
        } else if (op === 0x60) {
          // NOP
        } else if (op === 0x65) {
          if (!vmBoolean(pop())) fail('VERIFY failed');
        } else if (op === 0x66) {
          fail('RETURN executed');
        } else if (op === 0x6b) {
          const depth = vmNumeric(pop());
          if (depth < 1n || depth > BigInt(activeLoops)) fail('BREAK depth outside active loops');
          return Number(depth);
        } else if (op === 0x6c) {
          const k = vmNumeric(pop());
          if (k < 0n || k > BigInt(MAX_EMITLOG_ITEMS)) fail('EMITLOG item count');
          if (k > BigInt(stack.length)) fail('stack underflow');
          const items = stack.splice(stack.length - Number(k));
          logs.push({
            offset: node.start,
            items,
            topic: items.length > 0 ? items[items.length - 1] : undefined,
          });
        } else if (op === 0x6d) {
          const depth = vmNumeric(pop());
          if (depth < 1n || depth > BigInt(activeLoops)) {
            fail('COND_BREAK depth outside active loops');
          }
          if (vmBoolean(pop())) return Number(depth);
        } else if (op === 0x70) {
          push(pop(), true);
        } else if (op === 0x71) {
          const v = alt.pop();
          if (!v) fail('alternate stack underflow');
          push(v!);
        } else if (op >= 0x72 && op <= 0x77) {
          const needed = op === 0x72 || op === 0x73 ? 2 : op === 0x74 ? 3 : op === 0x76 ? 6 : 4;
          requireStack(needed);
          if (op === 0x72) stack.splice(-2);
          else if (op === 0x73) for (const v of stack.slice(-2)) push(v);
          else if (op === 0x74) for (const v of stack.slice(-3)) push(v);
          else if (op === 0x75) for (const v of stack.slice(-4, -2)) push(v);
          else if (op === 0x76) stack.splice(-6, 6, ...stack.slice(-4), ...stack.slice(-6, -4));
          else stack.splice(-4, 4, ...stack.slice(-2), ...stack.slice(-4, -2));
        } else if (op === 0x78) {
          push(vmNumber(BigInt(stack.length)));
        } else if (op === 0x79) {
          pop();
        } else if (op === 0x7a) {
          requireStack(1);
          push(stack[stack.length - 1]!);
        } else if (op === 0x7b) {
          requireStack(2);
          stack.splice(-2, 1);
        } else if (op === 0x7c) {
          requireStack(2);
          push(stack[stack.length - 2]!);
        } else if (op === 0x7d || op === 0x7e) {
          const index = vmNumeric(pop());
          if (index < 0n || index >= BigInt(stack.length)) fail('PICK/ROLL index out of range');
          const at = stack.length - 1 - Number(index);
          if (op === 0x7d) push(stack[at]!);
          else {
            const [v] = stack.splice(at, 1);
            push(v!);
          }
        } else if (op === 0x7f) {
          requireStack(3);
          stack.splice(-3, 3, ...stack.slice(-2), stack[stack.length - 3]!);
        } else if (op === 0x80) {
          requireStack(2);
          stack.splice(-2, 2, stack[stack.length - 1]!, stack[stack.length - 2]!);
        } else if (op === 0x81) {
          requireStack(2);
          const top = stack[stack.length - 1]!;
          const second = stack[stack.length - 2]!;
          push(top);
          stack.splice(-3, 3, top, second, top);
        } else if (op === 0x88) {
          const b = pop();
          const a = pop();
          push(concat(a, b));
        } else if (op === 0x89) {
          const index = vmNumeric(pop());
          const data = pop();
          if (index < 0n || index > BigInt(data.length)) fail('SPLIT index out of range');
          const idx = Number(index);
          push(data.slice(0, idx));
          push(data.slice(idx));
        } else if (op === 0x8a) {
          const width = vmNumeric(pop());
          const value = vmNumeric(pop());
          if (width < 0n || width > BigInt(MAX_ELEMENT_BYTES)) fail('NUM2BIN width');
          if (width === 0n) {
            if (value !== 0n) fail('NUM2BIN overflow');
            push(new Uint8Array(0));
          } else {
            push(signedBytes(value, Number(width), 'NUM2BIN overflow'));
          }
        } else if (op === 0x8b) {
          const value = pop();
          if (value.length > MAX_NUMERIC_BYTES) fail('BIN2NUM width');
          const n = fromSigned(value);
          push(vmNumber(n, Math.max(MIN_NUMERIC_BYTES, minimalSignedWidth(n))));
        } else if (op === 0x8c) {
          requireStack(1);
          push(vmNumber(BigInt(stack[stack.length - 1]!.length)));
        } else if (op >= 0x8d && op <= 0x90) {
          const right = pop();
          if (op === 0x8d) {
            push(right.map((b) => b ^ 255));
          } else {
            const left = pop();
            const width = Math.max(left.length, right.length);
            const out = new Uint8Array(width);
            for (let i = 0; i < width; i++) {
              const a = left[i] ?? 0;
              const b = right[i] ?? 0;
              out[i] = op === 0x8e ? a & b : op === 0x8f ? a | b : a ^ b;
            }
            push(out);
          }
        } else if (op === 0x91 || op === 0x92) {
          const b = pop();
          const a = pop();
          const same = equalBytes(a, b);
          if (op === 0x92) {
            if (!same) fail('EQUALVERIFY failed');
          } else {
            push(vmNumber(same ? 1n : 0n));
          }
        } else if (op === 0x93) {
          const right = pop();
          const left = pop();
          const lv = littleEndian(left);
          const rv = littleEndian(right);
          const leftFirst = lv < rv || (lv === rv && left.length <= right.length);
          push(leftFirst ? left : right);
          push(leftFirst ? right : left);
        } else if (op === 0x94) {
          const shift = vmNumeric(pop());
          const data = pop();
          const width = BigInt(8 * data.length);
          let value = littleEndian(data);
          if (!(-width < shift && shift < width)) value = 0n;
          else if (shift >= 0n) value = (value << shift) & ((1n << width) - 1n);
          else value >>= -shift;
          push(unsignedBytes(value, data.length));
        } else if (op === 0x83 || op === 0xf9 || op === 0xfa) {
          // a b m (MULMOD), base m e (MODEXP), a m (MODINV); the result has m's width.
          let rawM: Uint8Array, top = 0n;
          if (op === 0xfa) rawM = pop();
          else if (op === 0x83) { rawM = pop(); top = vmNumeric(pop()); }
          else { top = vmNumeric(pop()); rawM = pop(); }
          const m = vmNumeric(rawM), a = vmNumeric(pop());
          const r = modular(op, a, m, top);
          if (typeof r === 'string') fail(r);
          push(vmNumber(r as bigint, rawM.length));
        } else if (op === 0x97) {
          push(vmNumber(BigInt(popcount(pop()))));
        } else if (op === 0x95) {
          const len = vmNumeric(pop());
          const off = vmNumeric(pop());
          const data = pop();
          if (off < 0n || len < 0n || off + len > BigInt(data.length)) {
            fail('SLICE range out of bounds');
          }
          const start = Number(off);
          push(data.slice(start, start + Number(len)));
        } else if (op === 0x96) {
          const len = vmNumeric(pop());
          const off = vmNumeric(pop());
          const repl = pop();
          const data = pop();
          if (off < 0n || len < 0n || off + len > BigInt(data.length)) {
            fail('SPLICE range out of bounds');
          }
          const outLen = BigInt(data.length) - len + BigInt(repl.length);
          if (outLen > BigInt(MAX_ELEMENT_BYTES)) {
            fail('SPLICE result exceeds MAX_ELEMENT_BYTES');
          }
          const start = Number(off);
          const count = Number(len);
          push(concat(data.subarray(0, start), repl, data.subarray(start + count)));
        } else if (op >= 0x98 && op <= 0x9d) {
          const raw = pop();
          if (op === 0x9c) {
            push(vmNumber(vmBoolean(raw) ? 0n : 1n));
          } else {
            const a = vmNumeric(raw);
            if (op === 0x9d) push(vmNumber(a !== 0n ? 1n : 0n));
            else {
              const res =
                op === 0x98 ? a + 1n : op === 0x99 ? a - 1n : op === 0x9a ? -a : a < 0n ? -a : a;
              push(vmNumber(res, raw.length));
            }
          }
        } else if (op === 0xa3) {
          const rawK = pop();
          const rawA = pop();
          const k = vmNumeric(rawK);
          const a = vmNumeric(rawA);
          const maxBits = BigInt(8 * rawA.length);
          let result: bigint;
          if (k >= maxBits) {
            if (a !== 0n) fail('MULPOW2 overflow');
            result = 0n;
          } else if (k >= 0n) {
            result = a << k;
          } else if (k <= -maxBits) {
            result = 0n;
          } else {
            result = (a < 0n ? -a : a) >> -k;
            if (a < 0n) result = -result;
          }
          push(signedBytes(result, rawA.length, 'MULPOW2 overflow'));
        } else if ((op >= 0x9e && op <= 0xa2) || (op >= 0xa4 && op <= 0xae)) {
          const rawB = pop();
          const rawA = pop();
          if (op === 0xa4 || op === 0xa5) {
            const b = vmBoolean(rawB);
            const a = vmBoolean(rawA);
            push(vmNumber((op === 0xa4 ? a && b : a || b) ? 1n : 0n));
          } else {
            const b = vmNumeric(rawB);
            const a = vmNumeric(rawA);
            const width = Math.max(rawA.length, rawB.length);
            if (op === 0xa1 || op === 0xa2) {
              if (b === 0n) fail('invalid division');
              const q = a / b;
              if (minimalSignedWidth(q) > width) fail('invalid division');
              push(vmNumber(op === 0xa1 ? q : a - q * b, width));
            } else if (op === 0xa0) {
              const product = a * b;
              const outWidth = Math.max(width, minimalSignedWidth(product));
              if (outWidth > MAX_MUL_BYTES) fail('int128 overflow');
              push(vmNumber(product, outWidth));
            } else if (op === 0x9e || op === 0x9f || op === 0xad || op === 0xae) {
              const res =
                op === 0x9e
                  ? a + b
                  : op === 0x9f
                    ? a - b
                    : op === 0xad
                      ? a < b
                        ? a
                        : b
                      : a > b
                        ? a
                        : b;
              push(vmNumber(res, width));
            } else {
              const res =
                op === 0xa6 || op === 0xa7
                  ? a === b
                  : op === 0xa8
                    ? a !== b
                    : op === 0xa9
                      ? a < b
                      : op === 0xaa
                        ? a > b
                        : op === 0xab
                          ? a <= b
                          : a >= b;
              if (op === 0xa7) {
                if (!res) fail('NUMEQUALVERIFY failed');
              } else {
                push(vmNumber(res ? 1n : 0n));
              }
            }
          }
        } else if (op === 0xaf) {
          const hi = vmNumeric(pop());
          const lo = vmNumeric(pop());
          const x = vmNumeric(pop());
          push(vmNumber(lo <= x && x < hi ? 1n : 0n));
        } else if (op === 0xb0 || op === 0xb1) {
          const rawC = pop();
          const carry = vmNumeric(rawC);
          const rawB = pop();
          const rawA = pop();
          const b = fromUnsigned(rawB);
          const a = fromUnsigned(rawA);
          if (rawC.length !== MIN_NUMERIC_BYTES || (carry !== 0n && carry !== 1n)) {
            fail('carry is not N(0)/N(1)');
          }
          const width = Math.max(MIN_NUMERIC_BYTES, rawA.length, rawB.length);
          const modulus = 1n << BigInt(8 * width);
          if (op === 0xb0) {
            const total = a + b + carry;
            push(unsignedBytes(total & (modulus - 1n), width));
            push(vmNumber(total >> BigInt(8 * width)));
          } else {
            push(unsignedBytes((((a - b - carry) % modulus) + modulus) % modulus, width));
            push(vmNumber(a < b + carry ? 1n : 0n));
          }
        } else if (op === 0xb2) {
          const rawB = pop();
          const rawA = pop();
          const b = fromUnsigned(rawB);
          const a = fromUnsigned(rawA);
          const width = Math.max(MIN_NUMERIC_BYTES, rawA.length, rawB.length);
          const product = a * b;
          const shift = BigInt(8 * width);
          push(unsignedBytes(product >> shift, width));
          push(unsignedBytes(product & ((1n << shift) - 1n), width));
        } else if (op === 0xb3) {
          push(vmNumber(log2Q64(vmNumeric(pop()))));
        } else if (op === 0xb4) {
          const raw = pop();
          const value = vmNumeric(raw);
          if (value < 0n) fail('SQRT requires x>=0');
          push(vmNumber(isqrt(value), raw.length));
        } else if (op === 0xb5) {
          const params = vmNumeric(pop());
          const adrsBase = pop();
          const pkSeed = pop();
          const msg = pop();
          const sig = pop();
          push(evalWotsPk(sig, msg, pkSeed, adrsBase, params, fail));
        } else if (op === 0xb6) {
          const params = vmNumeric(pop());
          const adrsBase = pop();
          const pkSeed = pop();
          const authPath = pop();
          const leaf = pop();
          push(evalTweakMerkle(leaf, authPath, pkSeed, adrsBase, params, fail));
        } else if (op === 0x84) {
          push(sha3_256(pop()));
        } else if (op === 0xb7) {
          push(keccak_256(pop()));
        } else if (op === 0xb8) {
          push(sha256(pop()));
        } else if (op === 0xb9) {
          push(sha256(sha256(pop())));
        } else if (op === 0xba) {
          push(blake3(pop()));
        } else if (op === 0xbb || op === 0xbc) {
          const pubkey = pop();
          const sig = pop();
          const ok = verifyChecksig(sig, pubkey, signing);
          if (op === 0xbc) {
            if (!ok) fail('CHECKSIGVERIFY false');
          } else {
            push(vmNumber(ok ? 1n : 0n));
          }
        } else if (op === 0xbd || op === 0xc6) {
          const algorithm = vmNumeric(pop());
          const pubkey = pop();
          const message = pop();
          const sig = pop();
          const ok = verifyDatasig(sig, message, pubkey, algorithm, options.mlDsaVerifier);
          if (op === 0xc6) {
            if (!ok) fail('CHECKDATASIGVERIFY false');
          } else {
            push(vmNumber(ok ? 1n : 0n));
          }
        } else if (op === 0xc7) {
          const siblings = pop();
          const mask = pop();
          const key = pop();
          const leaf = pop();
          push(smtRoot(leaf, key, mask, siblings));
        } else if (op === 0xbe) {
          push(branchLeafHash(pop()));
        } else if (op === 0xbf) {
          const right = pop();
          const left = pop();
          push(branchNodeHash(left, right));
        } else if (op === 0xc0 || op === 0xc1) {
          const algorithm = vmNumeric(pop());
          const proof = pop();
          const key = op === 0xc1 ? pop() : undefined;
          let acc = pop();
          if (
            algorithm < 0n ||
            algorithm > 3n ||
            acc.length !== 32 ||
            proof.length % 32 !== 0
          ) {
            fail('invalid Merkle operands');
          }
          const steps = proof.length / 32;
          if (
            (op === 0xc0 && steps > 64) ||
            (op === 0xc1 && (!key || key.length < 1 || key.length > 32 || steps > 8 * key.length))
          ) {
            fail('Merkle depth/key bound');
          }
          for (let step = 0; step < steps; step++) {
            const sibling = proof.subarray(32 * step, 32 * (step + 1));
            let left: Uint8Array;
            let right: Uint8Array;
            if (op === 0xc0) {
              [left, right] = lessLittleEndian32(acc, sibling) ? [acc, sibling] : [sibling, acc];
            } else {
              const bit = (key![Math.floor(step / 8)]! >> (step % 8)) & 1;
              [left, right] = bit ? [sibling, acc] : [acc, sibling];
            }
            const pair = concat(left, right);
            if (algorithm === 0n) {
              acc =
                op === 0xc0
                  ? tagged('branch', concat(Uint8Array.of(1), pair))
                  : tagged('merkleidx', concat(Uint8Array.of(1), uint(BigInt(step), 2), pair));
            } else if (algorithm === 1n) {
              acc = blake3(pair);
            } else if (algorithm === 2n) {
              acc = sha256(pair);
            } else {
              acc = sha256(sha256(pair));
            }
          }
          push(acc);
        } else if (op === 0xc2) {
          const mode = vmNumeric(pop());
          if (!signing) {
            throw new UnsupportedFeature('SIGHASH requires authenticated context', {
              byteOffset: currentOffset,
              opcode: currentOpcode,
            });
          }
          if (
            (mode !== 0n && mode !== 1n && mode !== 2n) ||
            (mode !== 0n && signing.invocationKind !== 'spend') ||
            (mode === 2n && signing.inputIndex >= signing.outputCount)
          ) {
            fail('invalid signing mode');
          }
          const msg = signing.messages[Number(mode) as 0 | 1 | 2];
          if (!msg) {
            throw new UnsupportedFeature('signing mode message unavailable', {
              byteOffset: currentOffset,
              opcode: currentOpcode,
            });
          }
          push(msg);
        } else if (op === 0xc3) {
          const k = vmNumeric(pop());
          if (k < 0n || k > BigInt(MAX_STATEHASH_ITEMS)) fail('STATEHASH item count');
          if (k > BigInt(stack.length)) fail('stack underflow');
          const items = stack.splice(stack.length - Number(k));
          const digest = stateHash(items);
          stateHashPreimages[hex(digest)] = items.map((item) => Uint8Array.from(item));
          push(digest);
        } else if (op === 0xf7 || op === 0xf8) {
          // BLS_G1_MSM: p_1 s_1 .. p_k s_k N(k) -> G1 point.
          // BLS_PAIRING_CHECK: g1_1 g2_1 .. g1_k g2_k N(k) -> Boolean.
          const name = op === 0xf7 ? 'BLS_G1_MSM' : 'BLS_PAIRING_CHECK';
          const cap = op === 0xf7 ? BLS_MSM_MAX_TERMS : BLS_PAIRING_MAX_PAIRS;
          const k = vmNumeric(pop());
          if (k < 1n || k > BigInt(cap)) fail(`${name} count`);
          requireStack(2 * Number(k));
          const items = stack.splice(stack.length - 2 * Number(k));
          const terms = Array.from({ length: Number(k) }, (_, j) => [items[2 * j]!, items[2 * j + 1]!] as const);
          try {
            push(op === 0xf7 ? blsG1Msm(terms) : vmNumber(blsPairingCheck(terms) ? 1n : 0n));
          } catch (error) {
            if (error instanceof BlsError) fail(error.message);
            throw error;
          }
        } else if (op === 0xc4 || op === 0xc5) {
          const nBig = vmNumeric(pop());
          const mBig = vmNumeric(pop());
          if (nBig < 1n || nBig > BigInt(MAX_CHECKMULTISIG_KEYS) || mBig < 1n || mBig > nBig) {
            fail('CHECKMULTISIG counts');
          }
          const n = Number(nBig);
          const m = Number(mBig);
          requireStack(n + m + 1);
          const keys: Uint8Array[] = [];
          for (let i = 0; i < n; i++) keys.push(pop());
          keys.reverse();
          const sigs: Uint8Array[] = [];
          for (let i = 0; i < m; i++) sigs.push(pop());
          sigs.reverse();
          const bitfield = pop();
          if (keys.some((k) => k.length !== 32)) fail('CHECKMULTISIG key width');
          if (bitfield.length !== Math.ceil(n / 8)) fail('CHECKMULTISIG bitfield width');
          const selected: number[] = [];
          for (let i = 0; i < 8 * bitfield.length; i++) {
            if ((bitfield[Math.floor(i / 8)]! >> (i % 8)) & 1) selected.push(i);
          }
          if (selected.some((i) => i >= n)) fail('CHECKMULTISIG bitfield range');
          if (selected.length !== m) fail('CHECKMULTISIG bitfield count');
          let outcome = true;
          for (let i = 0; i < m; i++) {
            if (!verifyChecksig(sigs[i]!, keys[selected[i]!]!, signing)) outcome = false;
          }
          if (op === 0xc5) {
            if (!outcome) fail('CHECKMULTISIGVERIFY false');
          } else {
            push(vmNumber(outcome ? 1n : 0n));
          }
        } else if (op === 0xfd || op === 0xfe) {
          // CHECKDATAMULTISIG(VERIFY): bitfield sig_1..sig_m message
          // key_1..key_n N(m) N(n) N(algorithm). CHECKMULTISIG's selection
          // over one CHECKDATASIG profile; unselected keys are only sized.
          const algorithm = vmNumeric(pop());
          const nBig = vmNumeric(pop());
          const mBig = vmNumeric(pop());
          if (algorithm < 0n || algorithm > 9n) fail('CHECKDATAMULTISIG algorithm');
          if (nBig < 1n || nBig > BigInt(MAX_CHECKMULTISIG_KEYS) || mBig < 1n || mBig > nBig) {
            fail('CHECKDATAMULTISIG counts');
          }
          const n = Number(nBig);
          const m = Number(mBig);
          requireStack(n + m + 2);
          const keys: Uint8Array[] = [];
          for (let i = 0; i < n; i++) keys.push(pop());
          keys.reverse();
          const message = pop();
          const sigs: Uint8Array[] = [];
          for (let i = 0; i < m; i++) sigs.push(pop());
          sigs.reverse();
          const bitfield = pop();
          if (algorithm <= 6n && message.length !== 32) fail('CHECKDATAMULTISIG message width');
          const keyBytes = DATA_KEY_BYTES[Number(algorithm)]!;
          if (keys.some((k) => k.length !== keyBytes)) fail('CHECKDATAMULTISIG key width');
          if (bitfield.length !== Math.ceil(n / 8)) fail('CHECKDATAMULTISIG bitfield width');
          const selected: number[] = [];
          for (let i = 0; i < 8 * bitfield.length; i++) {
            if ((bitfield[Math.floor(i / 8)]! >> (i % 8)) & 1) selected.push(i);
          }
          if (selected.some((i) => i >= n)) fail('CHECKDATAMULTISIG bitfield range');
          if (selected.length !== m) fail('CHECKDATAMULTISIG bitfield count');
          // Every selected pair goes through CHECKDATASIG's checks, so a
          // malformed selected key fails even after a false signature.
          let outcome = true;
          for (let i = 0; i < m; i++) {
            if (!verifyDatasig(sigs[i]!, message, keys[selected[i]!]!, algorithm, options.mlDsaVerifier)) outcome = false;
          }
          if (op === 0xfe) {
            if (!outcome) fail('CHECKDATAMULTISIGVERIFY false');
          } else {
            push(vmNumber(outcome ? 1n : 0n));
          }
        } else if (op === 0xc8) {
          ctx();
          push(vmNumber(7n));
        } else if (op === 0xc9) {
          push(vmNumber(BigInt(inputCount)));
        } else if (op === 0xca) {
          push(vmNumber(BigInt(outputCount)));
        } else if (op === 0xcb) {
          const c = ctx();
          const mints = c.inputs.filter((x) => x.flags === 3).length;
          push(vmNumber(BigInt(mints)));
        } else if (op === 0xcc || op === 0xcd || op === 0xce || op === 0xcf) {
          const c = ctx();
          if (!c.transaction) {
            throw new UnsupportedFeature('exact transaction context required', {
              byteOffset: currentOffset,
              opcode: currentOpcode,
            });
          }
          if (op === 0xcc) push(vmNumber(c.transaction.lock >> 8n));
          else if (op === 0xcd) push(vmNumber(c.transaction.lock & 255n));
          else if (op === 0xce) {
            if (!c.txid) fail('txid unavailable');
            push(c.txid!);
          } else {
            if (!c.chainId) fail('chainId unavailable');
            push(c.chainId!);
          }
        } else if (op === 0x85) {
          const c = ctx();
          push(vmNumber(BigInt((c.transaction?.reads ?? []).length)));
        } else if (op === 0x86) {
          const field = vmNumeric(pop());
          const index = vmNumeric(pop());
          push(readCoinField(index, field));
        } else if (op === 0xd0) {
          push(vmNumber(BigInt(ctx().inputIndex)));
        } else if (op === 0xd1) {
          push(vmNumber(BigInt(inputView(vmNumeric(pop())).flags)));
        } else if (op >= 0xd2 && op <= 0xd5) {
          const idx = vmNumeric(pop());
          inputView(idx);
          const c = ctx();
          if (!c.transaction) {
            throw new UnsupportedFeature('exact input context required', {
              byteOffset: currentOffset,
              opcode: currentOpcode,
            });
          }
          const item = c.transaction.inputs[Number(idx)]!;
          if (op === 0xd5 && item.flags !== 1) fail('path index at nonspend input');
          if (op === 0xd2) push(item.prevTxid);
          else if (op === 0xd3) push(vmNumber(BigInt(item.prevIndex)));
          else if (op === 0xd4) push(vmNumber(BigInt(item.sequence)));
          else push(vmNumber(BigInt(item.pathIndex ?? 0)));
        } else if (op === 0xd6) {
          push(vmNumber(coinView(vmNumeric(pop())).value));
        } else if (op === 0xd7) {
          const coin = coinView(vmNumeric(pop()));
          push(coin.tokenId ?? ZERO32);
        } else if (op === 0xd8 || op === 0xda || op === 0xe3 || op === 0xe5) {
          const item = op < 0xe0 ? coinView(vmNumeric(pop())) : outputView(vmNumeric(pop()));
          push(vmNumber(BigInt(op === 0xd8 || op === 0xe3 ? item.branches.length : item.paths.length)));
        } else if (op === 0xd9 || op === 0xdb || op === 0xe4 || op === 0xe6) {
          const subIdx = vmNumeric(pop());
          const idx = vmNumeric(pop());
          const item = op < 0xe0 ? coinView(idx) : outputView(idx);
          if (op === 0xd9 || op === 0xe4) {
            if (subIdx < 0n || subIdx >= BigInt(item.branches.length)) fail('field index out of range');
            push(item.branches[Number(subIdx)]!);
          } else {
            if (subIdx < 0n || subIdx >= BigInt(item.paths.length)) fail('field index out of range');
            const path = item.paths[Number(subIdx)]!;
            push(concat(cs(path.length), ...path.map(cs)));
          }
        } else if (op === 0xdc || op === 0xe7) {
          const item = op === 0xdc ? coinView(vmNumeric(pop())) : outputView(vmNumeric(pop()));
          push(encodeVmOutput(item));
        } else if (op === 0xdd) {
          const root = pop();
          const coin = coinView(vmNumeric(pop()));
          push(vmNumber(requiresBranch(coin, root) ? 1n : 0n));
        } else if (op === 0xde) {
          push(vmNumber(BigInt(coinView(vmNumeric(pop())).flags)));
        } else if (op === 0xdf) {
          const argIdx = vmNumeric(pop());
          const witIdx = vmNumeric(pop());
          const inpIdx = vmNumeric(pop());
          inputView(inpIdx);
          const c = ctx();
          if (!c.transaction) {
            throw new UnsupportedFeature('exact transaction context required', {
              byteOffset: currentOffset,
              opcode: currentOpcode,
            });
          }
          const wits = c.transaction.inputs[Number(inpIdx)]!.witnesses ?? [];
          if (witIdx < 0n || witIdx >= BigInt(wits.length)) fail('witness index out of range');
          const witArgs = wits[Number(witIdx)]!.arguments;
          if (argIdx < 0n || argIdx >= BigInt(witArgs.length)) {
            fail('witness argument index out of range');
          }
          push(witArgs[Number(argIdx)]!);
        } else if (op === 0xe0) {
          push(vmNumber(BigInt(outputView(vmNumeric(pop())).flags)));
        } else if (op === 0xe1) {
          push(vmNumber(outputView(vmNumeric(pop())).value));
        } else if (op === 0xe2) {
          const out = outputView(vmNumeric(pop()));
          push(out.tokenId ?? ZERO32);
        } else if (op === 0xe8) {
          const root = pop();
          const out = outputView(vmNumeric(pop()));
          push(vmNumber(requiresBranch(out, root) ? 1n : 0n));
        } else if (op === 0xe9) {
          const root = pop();
          const idx = vmNumeric(pop());
          if (root.length !== 32) fail('exclusive root width');
          const out = outputView(idx);
          const exclusive =
            requiresBranch(out, root) &&
            out.paths.some((p) => p.length === 1 && equalBytes(out.branches[p[0]!]!, root));
          push(vmNumber(exclusive ? 1n : 0n));
        } else if (op === 0xea) {
          const root = pop();
          const idx = vmNumeric(pop());
          const c = ctx();
          if (root.length !== 32 || c.invocationKind !== 'spend') {
            fail('continuation requires spend and h32');
          }
          const coin = coinView(BigInt(c.inputIndex));
          const out = outputView(idx);
          const expectedBranches = [...coin.branches];
          expectedBranches[c.selectedBranchIndex!] = root;
          const uniqueBranches = new Set(expectedBranches.map(hex)).size === expectedBranches.length;
          const continues =
            (out.flags & 2) === 0 &&
            uniqueBranches &&
            pathsEqual(out.paths, coin.paths) &&
            out.branches.length === expectedBranches.length &&
            out.branches.every((b, i) => equalBytes(b, expectedBranches[i]!));
          push(vmNumber(continues ? 1n : 0n));
        } else if (op === 0xeb) {
          enforceOutput();
        } else if (op === 0xec) {
          const asset = pop();
          if (asset.length !== 32) fail('TXTOKENBALANCE asset must be 32 bytes');
          const c = ctx();
          const isNative = isZero32(asset);
          let sumIn = 0n;
          for (const item of c.inputs) {
            if (!item.coin) continue;
            if (isNative ? !item.coin.tokenId : !!item.coin.tokenId && equalBytes(item.coin.tokenId, asset)) {
              sumIn += item.coin.value;
            }
          }
          let sumOut = 0n;
          for (const o of c.outputs) {
            if (isNative ? !o.tokenId : !!o.tokenId && equalBytes(o.tokenId, asset)) {
              sumOut += o.value;
            }
          }
          push(vmNumber(sumIn));
          push(vmNumber(sumOut));
        } else if (op === 0xed) {
          const root = pop();
          const c = ctx();
          if (c.invocationKind !== 'spend') fail('STATEVERIFY requires a spend invocation');
          if (root.length !== 32) fail('STATEVERIFY root must be 32 bytes');
          const coin = coinView(BigInt(c.inputIndex));
          if ((coin.flags & 4) === 0) fail('STATEVERIFY coin lacks HAS_STATE');
          if (!coin.stateRoot || !equalBytes(root, coin.stateRoot)) fail('STATEVERIFY mismatch');
        } else if (op === 0xee || op === 0xef) {
          const item = op === 0xee ? coinView(vmNumeric(pop())) : outputView(vmNumeric(pop()));
          push((item.flags & 4) !== 0 && item.stateRoot ? item.stateRoot : ZERO32);
        } else if (op === 0xf0) {
          ctx();
          push(script);
        } else if (op === 0xf1) {
          push(vmNumber(ctx().invocationKind === 'spend' ? 1n : 3n));
        } else if (op === 0xf2) {
          push(ctx().branchRoot);
        } else if (op === 0xf3 || op === 0xf4) {
          const bound = vmNumeric(pop());
          const kind = vmNumeric(pop());
          const c = ctx();
          if (!c.transaction) {
            throw new UnsupportedFeature('exact transaction context required', {
              byteOffset: currentOffset,
              opcode: currentOpcode,
            });
          }
          if (op === 0xf3) {
            const lock = c.transaction.lock;
            if (
              (kind !== 1n && kind !== 2n) ||
              bound < 0n ||
              bound >= (1n << 56n) ||
              (lock & 255n) !== kind ||
              (lock >> 8n) < bound
            ) {
              fail('absolute lock unsatisfied');
            }
          } else {
            const item = c.transaction.inputs[c.inputIndex]!;
            const isTime = (item.sequence & (1 << 22)) !== 0;
            if (
              item.flags !== 1 ||
              (kind !== 1n && kind !== 2n) ||
              bound < 0n ||
              bound > 65535n ||
              item.sequence === 0xffffffff ||
              isTime !== (kind === 2n) ||
              BigInt(item.sequence & 65535) < bound
            ) {
              fail('relative lock unsatisfied');
            }
          }
        } else if (op === 0xf5) {
          const c = ctx();
          push(vmNumber(c.invocationKind === 'mint' ? -1n : BigInt(c.selectedBranchIndex!)));
        } else if (op === 0xf6) {
          const c = ctx();
          if (c.invocationKind === 'mint') {
            push(vmNumber(0n));
          } else {
            const path = coinView(BigInt(c.inputIndex)).paths[c.selectedPathIndex!]!;
            push(vmNumber(BigInt(path.indexOf(c.selectedBranchIndex!))));
          }
        } else {
          throw new UnsupportedFeature(
            `assigned opcode ${op.toString(16).padStart(2, '0')} is outside this VM slice`,
            { byteOffset: currentOffset, opcode: currentOpcode },
          );
        }
      } catch (err) {
        if (err instanceof VMError) {
          if (err.byteOffset === undefined && currentOffset !== undefined) {
            // Keep the subclass: an unsupported feature is not a failed script.
            const Ctor = err instanceof UnsupportedFeature ? UnsupportedFeature : VMError;
            throw new Ctor(err.message, { byteOffset: currentOffset, opcode: currentOpcode });
          }
          throw err;
        }
        throw err;
      }
    }
    return 0;
  };

  if (execute(ast, 0) !== 0) {
    throw new VMError('BREAK escaped top level');
  }
  if (stack.length !== 1 || !equalBytes(stack[0]!, vmNumber(1n)) || alt.length !== 0) {
    throw new VMError('unclean final stacks');
  }
  return {
    success: true,
    automatic: false,
    chargedCost,
    stack,
    records,
    logs,
    stateHashPreimages,
    authorizedOutputStates,
  };
}

// ---------------------------------------------------------------------------
// Full transaction evaluation (all invocations + C12a deferred checks)
// ---------------------------------------------------------------------------

export type InvocationTrace = {
  inputIndex: number;
  witnessIndex: number;
  scriptHex: string;
  result: VMResult;
};

export type OutputStateAuthorization = {
  inputIndex: number;
  witnessIndex: number;
  branchIndex: number;
  authorizerRootHex: string;
  stateRootHex: string;
};

export type TransactionEvalResult = {
  success: true;
  txid: Uint8Array;
  txhash: Uint8Array;
  totalCost: bigint;
  invocations: InvocationTrace[];
  records: DeferredRecord[];
  logs: (EmitLogEntry & { inputIndex: number; witnessIndex: number })[];
  /** Transaction-wide STATEHASH preimage tuples keyed by lowercase 32-byte hex digest. */
  statePreimages: Map<string, Uint8Array[]>;
  /** Transaction-wide ENFORCEOUTPUT state authorizations keyed by output index. */
  stateAuthorizations: Map<number, OutputStateAuthorization[]>;
  stateHashPreimages: Record<string, Uint8Array[]>;
  authorizedOutputStates: Record<number, string>;
};

export class TransactionInvocationError extends VMError {
  readonly inputIndex: number;
  readonly witnessIndex: number;
  readonly scriptHex: string;
  constructor(
    message: string,
    info: {
      inputIndex: number;
      witnessIndex: number;
      scriptHex: string;
      byteOffset?: number;
      opcode?: number;
    },
  ) {
    super(message, { byteOffset: info.byteOffset, opcode: info.opcode });
    this.name = 'TransactionInvocationError';
    this.inputIndex = info.inputIndex;
    this.witnessIndex = info.witnessIndex;
    this.scriptHex = info.scriptHex;
  }
}

export function evaluateTransaction(
  tx: VmTransaction,
  chainId: Uint8Array,
  resolved: readonly (VmOutput | null)[],
  options: {
    allowEmitLog?: boolean;
    maxInvocationCost?: bigint;
    maxArguments?: number;
    skipStaticCost?: boolean;
  } = {},
): TransactionEvalResult {
  const ids = identityDigests(tx, chainId);
  const invocations: InvocationTrace[] = [];
  const allRecords: DeferredRecord[] = [];
  const allLogs: (EmitLogEntry & { inputIndex: number; witnessIndex: number })[] = [];
  const statePreimages = new Map<string, Uint8Array[]>();
  const stateAuthorizations = new Map<number, OutputStateAuthorization[]>();
  const stateHashPreimages: Record<string, Uint8Array[]> = {};
  const authorizedOutputStates: Record<number, string> = {};
  let totalCost = 0n;

  for (let inputIndex = 0; inputIndex < tx.inputs.length; inputIndex++) {
    const inp = tx.inputs[inputIndex]!;
    if (inp.flags === 2 || inp.flags === 4) continue;
    const wits = inp.witnesses ?? [];
    if (inp.flags === 1) {
      const coin = resolved[inputIndex];
      if (!coin) throw new VMError(`missing resolved coin for spend input ${inputIndex}`);
      if ((coin.flags & 2) !== 0) {
        throw new VMError('burn output cannot be a spend input');
      }
      const pathIndex = inp.pathIndex ?? 0;
      const path = coin.paths[pathIndex];
      if (!path) throw new VMError(`spend input ${inputIndex} path index ${pathIndex} out of range`);
      if (wits.length !== path.length) {
        throw new VMError(
          `spend input ${inputIndex} witness count ${wits.length} does not match path length ${path.length}`,
        );
      }
    } else if (inp.flags === 3) {
      if (wits.length !== 1) {
        throw new VMError(`mint input ${inputIndex} must carry exactly 1 witness, got ${wits.length}`);
      }
    } else {
      throw new VMError(`invalid input flags ${inp.flags}`);
    }
    for (let witnessIndex = 0; witnessIndex < wits.length; witnessIndex++) {
      const witness = wits[witnessIndex]!;
      const { invocation, signing } = authenticatedContext(
        tx,
        chainId,
        resolved,
        inputIndex,
        witnessIndex,
      );
      try {
        const result = evaluateScript(witness.script, witness.arguments, {
          invocation,
          signing,
          allowEmitLog: options.allowEmitLog,
          maxInvocationCost: options.maxInvocationCost,
          maxArguments: options.maxArguments,
          skipStaticCost: options.skipStaticCost,
        });
        totalCost += result.chargedCost;
        invocations.push({
          inputIndex,
          witnessIndex,
          scriptHex: hex(witness.script),
          result,
        });
        allRecords.push(...result.records);
        for (const [k, v] of Object.entries(result.stateHashPreimages)) {
          stateHashPreimages[k] = v;
          statePreimages.set(k, v);
        }
        const branchIndex =
          invocation.invocationKind === 'mint' ? -1 : (invocation.selectedBranchIndex ?? 0);
        const authorizerRootHex = hex(invocation.branchRoot);
        for (const [k, v] of Object.entries(result.authorizedOutputStates)) {
          const outIdx = Number(k);
          authorizedOutputStates[outIdx] = v;
          const list = stateAuthorizations.get(outIdx) ?? [];
          list.push({ inputIndex, witnessIndex, branchIndex, authorizerRootHex, stateRootHex: v });
          stateAuthorizations.set(outIdx, list);
        }
        for (const entry of result.logs) {
          allLogs.push({ ...entry, inputIndex, witnessIndex });
        }
      } catch (err) {
        if (err instanceof UnsupportedFeature) throw err;
        if (err instanceof VMError) {
          throw new TransactionInvocationError(err.message, {
            inputIndex,
            witnessIndex,
            scriptHex: hex(witness.script),
            byteOffset: err.byteOffset,
            opcode: err.opcode,
          });
        }
        throw err;
      }
    }
  }

  checkDeferred(allRecords, tx.outputs);

  return {
    success: true,
    txid: ids.txid,
    txhash: ids.txhash,
    totalCost,
    invocations,
    records: allRecords,
    logs: allLogs,
    statePreimages,
    stateAuthorizations,
    stateHashPreimages,
    authorizedOutputStates,
  };
}

// ---------------------------------------------------------------------------
// Generic trustless state recovery from prevTx execution (STATEHASH + ENFORCEOUTPUT)
// ---------------------------------------------------------------------------

export type StateFieldSchema = {
  name: string;
  type: string;
};

export type ArtifactStateSchema = {
  name: string;
  fields: readonly StateFieldSchema[];
};

export type StateRecoverableArtifact = {
  state?: { name?: string; fields: readonly StateFieldSchema[] };
  types?: Record<string, ArtifactTypeDescriptor>;
  source?:
    | { text: string; file?: string }
    | { program: { states?: readonly { name: string; fields: readonly StateFieldSchema[] }[] } };
};

export type DecodedStringValue = {
  text: string;
  raw: Uint8Array;
  validUtf8: boolean;
};

export type DecodedEnumValue = {
  tag: number;
  variant: string;
};

export type DecodedSmallMapEntry = {
  key: DecodedStateValue;
  value: DecodedStateValue;
  rawKey: Uint8Array;
  rawValue: Uint8Array;
};

export type DecodedSmallMapValue = {
  kind: 'small_map';
  entries: DecodedSmallMapEntry[];
};

export type DecodedMerkleMapValue = {
  kind: 'merkle_map';
  root: Uint8Array;
  rootHex: string;
};

export interface DecodedStructValue {
  [field: string]: DecodedStateValue;
}

export type DecodedStateValue =
  | Uint8Array
  | bigint
  | boolean
  | DecodedStringValue
  | DecodedEnumValue
  | DecodedSmallMapValue
  | DecodedMerkleMapValue
  | DecodedStructValue;

export type RecoveredOutputState =
  | {
      kind: 'recovered';
      outputIndex: number;
      stateRoot: string;
      rawItems: Uint8Array[];
      fields: Record<string, DecodedStateValue>;
      state: Record<string, DecodedStateValue>;
      stateName?: string;
      authorizedBy: OutputStateAuthorization[];
    }
  | {
      kind: 'opaque_root';
      outputIndex: number;
      stateRoot: string;
      authorizedBy: OutputStateAuthorization[];
    };

const utf8TextEncoder = new TextEncoder();
const utf8StrictDecoder = new TextDecoder('utf-8', { fatal: true });
const utf8LossyDecoder = new TextDecoder('utf-8', { fatal: false });

/** Non-fatal UTF-8 decoding for `String(N)` preserving raw bytes and validity flag. */
export function decodeUtf8NonFatal(raw: Uint8Array): DecodedStringValue {
  const copy = Uint8Array.from(raw);
  try {
    return { text: utf8StrictDecoder.decode(copy), raw: copy, validUtf8: true };
  } catch {
    return { text: utf8LossyDecoder.decode(copy), raw: copy, validUtf8: false };
  }
}

/** Exact unsigned-LE ordering matching VM `LESSSWAP` (0x93). */
export function compareSmallMapKeys(a: Uint8Array, b: Uint8Array): number {
  const len = Math.max(a.length, b.length);
  for (let i = len - 1; i >= 0; i--) {
    const av = i < a.length ? a[i]! : 0;
    const bv = i < b.length ? b[i]! : 0;
    if (av !== bv) return av - bv;
  }
  return a.length - b.length;
}

function encodeU16LE(n: number): Uint8Array {
  if (!Number.isInteger(n) || n < 0 || n > 0xffff) throw new VMError(`u16 out of range: ${n}`);
  return Uint8Array.of(n & 0xff, (n >> 8) & 0xff);
}

function decodeU16LE(raw: Uint8Array, offset: number): number {
  if (offset + 2 > raw.length) throw new VMError('truncated u16 length prefix');
  return raw[offset]! | (raw[offset + 1]! << 8);
}

function encodePackedFieldValue(
  type: string,
  val: unknown,
  types?: Readonly<Record<string, ArtifactTypeDescriptor>>,
): { fixed: boolean; bytes: Uint8Array } {
  if (type === 'Bool') {
    if (typeof val !== 'boolean') throw new VMError(`expected boolean for Bool`);
    return { fixed: true, bytes: Uint8Array.of(val ? 1 : 0) };
  }
  const desc = types?.[type];
  if (desc?.kind === 'enum') {
    let tag: number;
    if (typeof val === 'number') tag = val;
    else if (typeof val === 'bigint') tag = Number(val);
    else if (typeof val === 'string') tag = desc.variants.indexOf(val);
    else if (val && typeof val === 'object' && 'tag' in val && typeof (val as { tag: unknown }).tag === 'number') tag = (val as { tag: number }).tag;
    else tag = -1;
    if (!Number.isInteger(tag) || tag < 0 || tag >= desc.variants.length) {
      throw new VMError(`invalid enum value for ${type}`);
    }
    return { fixed: true, bytes: Uint8Array.of(tag) };
  }
  if (type === 'Int' || type === 'Amount') {
    const n = typeof val === 'bigint' ? val : typeof val === 'number' ? BigInt(val) : undefined;
    if (n === undefined) throw new VMError(`expected bigint for ${type}`);
    return { fixed: true, bytes: vmNumber(n, 16) };
  }
  if (isMerkleMapType(type)) {
    const b = typeof val === 'string'
      ? unhex(val, 32)
      : val instanceof Uint8Array
        ? val
        : val && typeof val === 'object' && 'root' in val && (val as { root: unknown }).root instanceof Uint8Array
          ? (val as { root: Uint8Array }).root
          : undefined;
    if (!b || b.length !== 32) throw new VMError(`expected 32-byte root for ${type}`);
    return { fixed: true, bytes: Uint8Array.from(b) };
  }
  const sb = stringBound(type);
  if (sb !== undefined) {
    const b = typeof val === 'string'
      ? utf8TextEncoder.encode(val)
      : val instanceof Uint8Array
        ? val
        : val && typeof val === 'object' && 'raw' in val && (val as { raw: unknown }).raw instanceof Uint8Array
          ? (val as { raw: Uint8Array }).raw
          : undefined;
    if (!b) throw new VMError(`expected string or Uint8Array for ${type}`);
    if (b.length > sb) throw new VMError(`${type} exceeds ${sb} bytes`);
    return { fixed: false, bytes: Uint8Array.from(b) };
  }
  const bb = bytesBound(type);
  if (bb !== undefined) {
    const b = typeof val === 'string' ? unhex(val) : val instanceof Uint8Array ? val : undefined;
    if (!b) throw new VMError(`expected Uint8Array or hex for ${type}`);
    if (b.length > bb) throw new VMError(`${type} exceeds ${bb} bytes`);
    return { fixed: false, bytes: Uint8Array.from(b) };
  }
  const sm = parseSmallMapType(type);
  if (sm) {
    const b = val instanceof Uint8Array
      ? val
      : typeof val === 'string'
        ? unhex(val)
        : encodeSmallMap(type, Array.isArray(val) ? val : [], types);
    return { fixed: false, bytes: b };
  }
  if (desc?.kind === 'struct') {
    const b = val instanceof Uint8Array
      ? val
      : encodePackedStruct(type, val as Record<string, unknown>, types!);
    const isFixed = desc.fields.every(f => f.section === 'fixed');
    return { fixed: isFixed, bytes: b };
  }
  // 8B / 32B / 64B fixed byte types
  const exactLen = type === 'Signature' ? 64 : type === 'Bytes8' ? 8 : 32;
  const b = typeof val === 'string' ? unhex(val, exactLen) : val instanceof Uint8Array ? val : undefined;
  if (!b || b.length !== exactLen) throw new VMError(`expected ${exactLen}-byte value for ${type}`);
  return { fixed: true, bytes: Uint8Array.from(b) };
}

function decodePackedFieldValue(
  type: string,
  raw: Uint8Array,
  types?: Readonly<Record<string, ArtifactTypeDescriptor>>,
): DecodedStateValue {
  if (type === 'Bool') {
    if (raw.length !== 1 || raw[0]! >= 2) throw new VMError(`invalid packed Bool byte`);
    return raw[0] === 1;
  }
  const desc = types?.[type];
  if (desc?.kind === 'enum') {
    if (raw.length !== 1 || raw[0]! >= desc.variants.length) throw new VMError(`invalid packed enum tag for ${type}`);
    return { tag: raw[0]!, variant: desc.variants[raw[0]!]! };
  }
  if (type === 'Int' || type === 'Amount') {
    if (raw.length !== 16) throw new VMError(`invalid packed ${type} width ${raw.length}`);
    return vmNumeric(raw);
  }
  const sb = stringBound(type);
  if (sb !== undefined) {
    if (raw.length > sb) throw new VMError(`${type} exceeds ${sb} bytes`);
    return decodeUtf8NonFatal(raw);
  }
  const bb = bytesBound(type);
  if (bb !== undefined) {
    if (raw.length > bb) throw new VMError(`${type} exceeds ${bb} bytes`);
    return Uint8Array.from(raw);
  }
  if (isMerkleMapType(type)) {
    if (raw.length !== 32) throw new VMError(`invalid MerkleMap root width ${raw.length}`);
    return { kind: 'merkle_map', root: Uint8Array.from(raw), rootHex: hex(raw) };
  }
  if (parseSmallMapType(type)) {
    return decodeSmallMap(type, raw, types);
  }
  if (desc?.kind === 'struct') {
    return decodePackedStruct(type, raw, types!);
  }
  return Uint8Array.from(raw);
}

/** Encode a struct value into canonical Edition 2026.4 packed wire bytes `[fixed_fields] || [var_fields]`. */
export function encodePackedStruct(
  structName: string,
  values: Readonly<Record<string, unknown>>,
  types: Readonly<Record<string, ArtifactTypeDescriptor>>,
): Uint8Array {
  const desc = types[structName];
  if (!desc || desc.kind !== 'struct') throw new VMError(`unknown struct descriptor "${structName}"`);
  const fixedParts: Uint8Array[] = [];
  const varParts: Uint8Array[] = [];
  for (const field of desc.fields) {
    if (!Object.hasOwn(values, field.name)) throw new VMError(`missing struct field "${structName}.${field.name}"`);
    const enc = encodePackedFieldValue(field.type, values[field.name], types);
    if (field.section === 'fixed') {
      if (enc.bytes.length !== field.size) throw new VMError(`struct field "${structName}.${field.name}" width mismatch`);
      fixedParts.push(enc.bytes);
    } else {
      if (enc.bytes.length > field.maxSize) throw new VMError(`struct field "${structName}.${field.name}" exceeds ${field.maxSize} bytes`);
      varParts.push(encodeU16LE(enc.bytes.length), enc.bytes);
    }
  }
  return concat(...fixedParts, ...varParts);
}

/** Decode canonical Edition 2026.4 packed struct bytes, enforcing all width, enum/Bool, and trailing-byte checks. */
export function decodePackedStruct(
  structName: string,
  raw: Uint8Array,
  types: Readonly<Record<string, ArtifactTypeDescriptor>>,
): DecodedStructValue {
  const desc = types[structName];
  if (!desc || desc.kind !== 'struct') throw new VMError(`unknown struct descriptor "${structName}"`);
  const hasVar = desc.fields.some(f => f.section === 'var');
  if (hasVar ? raw.length < desc.fixedSize : raw.length !== desc.fixedSize) {
    throw new VMError(`packed struct "${structName}" length ${raw.length} invalid (expected ${hasVar ? `>= ${desc.fixedSize}` : desc.fixedSize})`);
  }
  const out: DecodedStructValue = {};
  let varOff = desc.fixedSize;
  for (const field of desc.fields) {
    if (field.section === 'fixed') {
      const slice = raw.subarray(field.offset, field.offset + field.size);
      out[field.name] = decodePackedFieldValue(field.type, slice, types);
    } else {
      const len = decodeU16LE(raw, varOff);
      varOff += 2;
      if (len > field.maxSize || varOff + len > raw.length) {
        throw new VMError(`packed struct "${structName}.${field.name}" length ${len} out of bounds`);
      }
      const slice = raw.subarray(varOff, varOff + len);
      varOff += len;
      out[field.name] = decodePackedFieldValue(field.type, slice, types);
    }
  }
  if (varOff !== raw.length) {
    throw new VMError(`packed struct "${structName}" has ${raw.length - varOff} trailing byte(s)`);
  }
  return out;
}

/** Encode entries into a canonical Edition 2026.4 `SmallMap<K, V, MAX_N>` blob (sorted ascending by `LESSSWAP` order). */
export function encodeSmallMap(
  mapType: string,
  entries: readonly { key: unknown; value: unknown }[],
  types?: Readonly<Record<string, ArtifactTypeDescriptor>>,
): Uint8Array {
  const sm = parseSmallMapType(mapType);
  if (!sm) throw new VMError(`invalid SmallMap type "${mapType}"`);
  if (entries.length > sm.maxEntries) {
    throw new VMError(`SmallMap entry count ${entries.length} exceeds maxEntries ${sm.maxEntries}`);
  }
  const encoded = entries.map(({ key, value }) => {
    const kEnc = encodePackedFieldValue(sm.keyType, key, types);
    const vEnc = encodePackedFieldValue(sm.valueType, value, types);
    return { kEnc, vEnc };
  });
  encoded.sort((a, b) => compareSmallMapKeys(a.kEnc.bytes, b.kEnc.bytes));
  const parts: Uint8Array[] = [Uint8Array.of(encoded.length)];
  for (let i = 0; i < encoded.length; i++) {
    const { kEnc, vEnc } = encoded[i]!;
    if (i > 0 && compareSmallMapKeys(encoded[i - 1]!.kEnc.bytes, kEnc.bytes) === 0) {
      throw new VMError('SmallMap contains duplicate key');
    }
    if (!kEnc.fixed) parts.push(encodeU16LE(kEnc.bytes.length));
    parts.push(kEnc.bytes);
    if (!vEnc.fixed) parts.push(encodeU16LE(vEnc.bytes.length));
    parts.push(vEnc.bytes);
  }
  const blob = concat(...parts);
  if (blob.length > MAX_ELEMENT_BYTES) throw new VMError(`SmallMap exceeds ${MAX_ELEMENT_BYTES} bytes`);
  return blob;
}

function fixedFieldWidthForSmallMap(
  type: string,
  types?: Readonly<Record<string, ArtifactTypeDescriptor>>,
): number | undefined {
  if (type === 'Bool') return 1;
  const desc = types?.[type];
  if (desc?.kind === 'enum') return 1;
  if (type === 'Int' || type === 'Amount') return 16;
  if (type === 'Signature') return 64;
  if (isStringType(type) || bytesBound(type) !== undefined || parseSmallMapType(type)) return undefined;
  if (desc?.kind === 'struct') {
    return desc.fields.every(f => f.section === 'fixed') ? desc.fixedSize : undefined;
  }
  return 32;
}

/** Decode and strictly validate a canonical Edition 2026.4 `SmallMap<K, V, MAX_N>` blob. */
export function decodeSmallMap(
  mapType: string,
  raw: Uint8Array,
  types?: Readonly<Record<string, ArtifactTypeDescriptor>>,
): DecodedSmallMapValue {
  const sm = parseSmallMapType(mapType);
  if (!sm) throw new VMError(`invalid SmallMap type "${mapType}"`);
  if (raw.length < 1) throw new VMError('SmallMap blob is empty');
  const count = raw[0]!;
  if (count > sm.maxEntries) throw new VMError(`SmallMap count ${count} exceeds maxEntries ${sm.maxEntries}`);
  const kFixed = fixedFieldWidthForSmallMap(sm.keyType, types);
  const vFixed = fixedFieldWidthForSmallMap(sm.valueType, types);
  const entries: DecodedSmallMapEntry[] = [];
  let off = 1;
  let prevKey: Uint8Array | undefined;
  for (let i = 0; i < count; i++) {
    let rawKey: Uint8Array;
    if (kFixed !== undefined) {
      if (off + kFixed > raw.length) throw new VMError('SmallMap truncated fixed key');
      rawKey = raw.slice(off, off + kFixed);
      off += kFixed;
    } else {
      const kLen = decodeU16LE(raw, off);
      off += 2;
      if (off + kLen > raw.length) throw new VMError('SmallMap truncated variable key');
      rawKey = raw.slice(off, off + kLen);
      off += kLen;
    }
    if (prevKey !== undefined && compareSmallMapKeys(prevKey, rawKey) >= 0) {
      throw new VMError('SmallMap keys are not in strictly ascending LESSSWAP order');
    }
    prevKey = rawKey;
    let rawValue: Uint8Array;
    if (vFixed !== undefined) {
      if (off + vFixed > raw.length) throw new VMError('SmallMap truncated fixed value');
      rawValue = raw.slice(off, off + vFixed);
      off += vFixed;
    } else {
      const vLen = decodeU16LE(raw, off);
      off += 2;
      if (off + vLen > raw.length) throw new VMError('SmallMap truncated variable value');
      rawValue = raw.slice(off, off + vLen);
      off += vLen;
    }
    entries.push({
      key: decodePackedFieldValue(sm.keyType, rawKey, types),
      value: decodePackedFieldValue(sm.valueType, rawValue, types),
      rawKey,
      rawValue,
    });
  }
  if (off !== raw.length) {
    throw new VMError(`SmallMap has ${raw.length - off} trailing byte(s)`);
  }
  return { kind: 'small_map', entries };
}

export type SmtProof = {
  root: Uint8Array;
  rootHex: string;
  mask: Uint8Array;
  siblings: Uint8Array;
  leafHash: Uint8Array;
  present: boolean;
};

/**
 * Build a canonical 256-level SMT inclusion or non-inclusion proof (`mask`, `siblings`, `root`)
 * for `targetKeyHash` over a set of present `(keyHash, leafHash)` pairs.
 */
export function buildSmtProof(
  entries: readonly { keyHash: Uint8Array; leafHash: Uint8Array }[],
  targetKeyHash: Uint8Array,
): SmtProof {
  if (targetKeyHash.length !== 32) throw new VMError('SMT targetKeyHash must be 32 bytes');
  // Map of active nodes at current level s: bit-prefix string -> 32-byte hash.
  // Level 0 = leaves (256-bit key paths, LSB-first: bit s is `(key[s >> 3] >> (s & 7)) & 1`).
  // At level s, a node is addressed by its top (256 - s) bits (bits s..255).
  const keyBits = (k: Uint8Array): number[] => {
    const bits = new Array<number>(256);
    for (let s = 0; s < 256; s++) bits[s] = (k[s >> 3]! >> (s & 7)) & 1;
    return bits;
  };
  const targetBits = keyBits(targetKeyHash);
  const pathFrom = (bits: readonly number[], fromLevel: number): string => {
    let out = '';
    for (let s = fromLevel; s < 256; s++) out += bits[s] === 1 ? '1' : '0';
    return out;
  };

  let levelNodes = new Map<string, Uint8Array>();
  for (const e of entries) {
    if (e.keyHash.length !== 32 || e.leafHash.length !== 32) {
      throw new VMError('SMT entry keyHash and leafHash must be 32 bytes');
    }
    if (equalBytes(e.leafHash, ZERO32)) continue;
    levelNodes.set(pathFrom(keyBits(e.keyHash), 0), e.leafHash);
  }

  const targetLeafKey = pathFrom(targetBits, 0);
  const existingLeaf = levelNodes.get(targetLeafKey);
  const leafHash = existingLeaf ?? ZERO32;
  const present = existingLeaf !== undefined;

  const mask = new Uint8Array(32);
  const siblingList: Uint8Array[] = [];

  for (let s = 0; s < 256; s++) {
    const parentTargetPath = pathFrom(targetBits, s + 1);
    const sibBit = targetBits[s]! ^ 1;
    const sibPath = (sibBit === 1 ? '1' : '0') + parentTargetPath;
    const sibHash = levelNodes.get(sibPath);
    if (sibHash && !equalBytes(sibHash, EMPTY_SMT_NODE[s]!)) {
      mask[s >> 3] = mask[s >> 3]! | (1 << (s & 7));
      siblingList.push(sibHash);
    }

    // Compute parent level s + 1
    const nextLevel = new Map<string, Uint8Array>();
    const parents = new Set<string>();
    for (const p of levelNodes.keys()) parents.add(p.slice(1));
    for (const parent of parents) {
      const left = levelNodes.get('0' + parent) ?? EMPTY_SMT_NODE[s]!;
      const right = levelNodes.get('1' + parent) ?? EMPTY_SMT_NODE[s]!;
      const h = smtNodeHash(s, left, right);
      if (s < 255 && equalBytes(h, EMPTY_SMT_NODE[s + 1]!)) continue;
      nextLevel.set(parent, h);
    }
    levelNodes = nextLevel;
  }

  const root = levelNodes.get('') ?? EMPTY_SMT_ROOT;
  return {
    root,
    rootHex: hex(root),
    mask,
    siblings: concat(...siblingList),
    leafHash,
    present,
  };
}

export type ReconstructedMerkleMap = {
  root: Uint8Array;
  rootHex: string;
  entries: { key: Uint8Array; value: Uint8Array; keyHash: Uint8Array; leafHash: Uint8Array }[];
  getProof: (key: Uint8Array) => SmtProof;
};

/**
 * Reconstruct a `MerkleMap<K, V>` off-chain from raw `(key, value)` entries,
 * optionally verifying the resulting 32-byte SMT root against `expectedRoot`,
 * and returning an object with `getProof(key)` for inclusion/non-inclusion/mutation proofs.
 */
export function reconstructMerkleMap(
  entries: readonly { key: Uint8Array; value: Uint8Array }[],
  expectedRoot?: Uint8Array | string,
): ReconstructedMerkleMap {
  const hashed = entries.map(({ key, value }) => ({
    key: Uint8Array.from(key),
    value: Uint8Array.from(value),
    keyHash: smtKeyHash(key),
    leafHash: smtLeafHash(value),
  }));
  const probe = buildSmtProof(hashed, ZERO32);
  if (expectedRoot !== undefined) {
    const exp = typeof expectedRoot === 'string' ? unhex(expectedRoot, 32) : expectedRoot;
    if (!equalBytes(probe.root, exp)) {
      throw new VMError(`reconstructMerkleMap root mismatch: expected ${hex(exp)}, got ${probe.rootHex}`);
    }
  }
  return {
    root: probe.root,
    rootHex: probe.rootHex,
    entries: hashed,
    getProof: (key: Uint8Array) => buildSmtProof(hashed, smtKeyHash(key)),
  };
}

export function decodeStateFieldValue(
  type: string,
  raw: Uint8Array,
  types?: Readonly<Record<string, ArtifactTypeDescriptor>>,
): DecodedStateValue {
  if (type === 'Int' || type === 'Amount') return vmNumeric(raw);
  if (type === 'Bool') return vmBoolean(raw);
  if (type === 'Bytes8') {
    if (raw.length !== 8) throw new VMError(`Bytes8 state field must be 8 bytes, got ${raw.length}`);
    return Uint8Array.from(raw);
  }
  if (isStringType(type)) return decodeUtf8NonFatal(raw);
  if (isMerkleMapType(type)) {
    if (raw.length !== 32) throw new VMError(`MerkleMap state field must be 32 bytes, got ${raw.length}`);
    return { kind: 'merkle_map', root: Uint8Array.from(raw), rootHex: hex(raw) };
  }
  if (parseSmallMapType(type)) {
    return decodeSmallMap(type, raw, types);
  }
  const desc = types?.[type];
  if (desc?.kind === 'enum') {
    const tag = Number(vmNumeric(raw));
    if (!Number.isInteger(tag) || tag < 0 || tag >= desc.variants.length) {
      throw new VMError(`enum state field ${type} tag ${tag} out of range`);
    }
    return { tag, variant: desc.variants[tag]! };
  }
  if (desc?.kind === 'struct') {
    return decodePackedStruct(type, raw, types!);
  }
  return Uint8Array.from(raw);
}

export function extractArtifactStateSchemas(artifact: StateRecoverableArtifact): ArtifactStateSchema[] {
  if (artifact.state?.fields) {
    return [{ name: artifact.state.name ?? 'State', fields: artifact.state.fields }];
  }
  const src = artifact.source;
  if (!src) return [];
  if ('program' in src && src.program?.states) {
    return src.program.states.map((s) => ({
      name: s.name,
      fields: s.fields.map((f) => ({ name: f.name, type: f.type })),
    }));
  }
  if ('text' in src && typeof src.text === 'string') {
    const file = src.file ?? '<source>';
    const sources = new SourceManager();
    sources.add(file, src.text);
    const bag = new DiagnosticBag(sources, file);
    const tokens = lex(src.text, file, bag);
    const program = new Parser(tokens, bag).parse();
    if (program.states && program.states.size > 0) {
      return [...program.states.values()].map((s) => ({
        name: s.name,
        fields: s.fields.map((f) => ({ name: f.name, type: f.type })),
      }));
    }
  }
  return [];
}

/**
 * Trustlessly recover the typed state fields of `prevTx.outputs[outputIndex]`
 * by re-executing `prevTx`, matching the `ENFORCEOUTPUT`-authorized `stateRoot`,
 * looking up the captured `STATEHASH` preimage tuple, verifying
 * `STATEHASH(items) === output.stateRoot`, and decoding against the contract's
 * state schema. A token output with value 0 is refused: consensus lets anyone create one for any
 * token id with any state, so it says nothing about the real coin.
 */
export function recoverOutputState(
  artifact: StateRecoverableArtifact,
  prevTx: VmTransaction | Uint8Array,
  chainId: Uint8Array | string,
  resolvedPrevCoins: readonly (VmOutput | null)[],
  outputIndex: number,
  opts?: {
    stateName?: string;
    stateFields?: readonly StateFieldSchema[];
    /**
     * When given, one of these branch/token roots must have authorized the state via `ENFORCEOUTPUT`.
     * Without it any contract may have: a `StatefulToken` coin's state is always stamped by another
     * input, because its rules only check it. `authorizedBy` in the result says who did.
     */
    authorizerRoots?: readonly string[];
    allowEmitLog?: boolean;
    maxArguments?: number;
  },
): RecoveredOutputState {
  const tx = prevTx instanceof Uint8Array
    ? decodeTransaction(prevTx, { maxArguments: opts?.maxArguments })
    : prevTx;
  const chainIdBytes = typeof chainId === 'string' ? unhex(chainId, 32) : chainId;
  const output = tx.outputs[outputIndex];
  if (!output) throw new VMError(`output index ${outputIndex} out of range`);
  if ((output.flags & 4) === 0 || !output.stateRoot) {
    throw new VMError(`output ${outputIndex} does not have HAS_STATE`);
  }
  if ((output.flags & 1) !== 0 && output.value === 0n) {
    throw new VMError(
      `output ${outputIndex} is a 0-value copy of a token coin: anyone can make one with any state, without the token's mint`,
    );
  }
  const expectedStateHex = hex(output.stateRoot);

  const evalRes = evaluateTransaction(tx, chainIdBytes, resolvedPrevCoins, {
    allowEmitLog: opts?.allowEmitLog,
    maxArguments: opts?.maxArguments,
  });

  const authorizedBy = evalRes.stateAuthorizations.get(outputIndex) ?? [];
  if (authorizedBy.length === 0) {
    throw new VMError(
      `output ${outputIndex} stateRoot ${expectedStateHex} was not authorized by ENFORCEOUTPUT`,
    );
  }
  const allowed = opts?.authorizerRoots?.map((r) => r.toLowerCase());
  if (allowed && !authorizedBy.some((auth) => allowed.includes(auth.authorizerRootHex))) {
    throw new VMError(
      `output ${outputIndex} stateRoot ${expectedStateHex} was not authorized by expected contract (${allowed.join(', ')})`,
    );
  }
  for (const auth of authorizedBy) {
    if (auth.stateRootHex !== expectedStateHex) {
      throw new VMError(
        `authorizing input ${auth.inputIndex} (branch ${auth.branchIndex}) disagreed on output ${outputIndex} stateRoot: expected ${expectedStateHex}, got ${auth.stateRootHex}`,
      );
    }
  }

  const rawItems = evalRes.statePreimages.get(expectedStateHex);
  if (!rawItems) {
    return {
      kind: 'opaque_root',
      outputIndex,
      stateRoot: expectedStateHex,
      authorizedBy,
    };
  }
  if (!equalBytes(stateHash(rawItems), output.stateRoot)) {
    throw new VMError('recovered STATEHASH preimage does not match output stateRoot');
  }

  let chosenSchema: ArtifactStateSchema | undefined;
  if (opts?.stateFields) {
    chosenSchema = { name: opts.stateName ?? 'State', fields: opts.stateFields };
  } else {
    const schemas = extractArtifactStateSchemas(artifact);
    if (opts?.stateName) {
      chosenSchema = schemas.find((s) => s.name === opts.stateName);
    } else {
      chosenSchema = schemas.find((s) => s.fields.length === rawItems.length) ?? schemas[0];
    }
  }
  if (!chosenSchema) {
    throw new VMError('no state schema found on artifact; pass opts.stateFields or compile with source');
  }
  if (chosenSchema.fields.length !== rawItems.length) {
    throw new VMError(
      `state schema "${chosenSchema.name}" has ${chosenSchema.fields.length} fields, but STATEHASH popped ${rawItems.length} items`,
    );
  }

  const fields: Record<string, DecodedStateValue> = {};
  for (let i = 0; i < chosenSchema.fields.length; i++) {
    const spec = chosenSchema.fields[i]!;
    fields[spec.name] = decodeStateFieldValue(spec.type, rawItems[i]!, artifact.types);
  }

  return {
    kind: 'recovered',
    outputIndex,
    stateRoot: expectedStateHex,
    rawItems: rawItems.map((x) => Uint8Array.from(x)),
    fields,
    state: fields,
    stateName: chosenSchema.name,
    authorizedBy,
  };
}
