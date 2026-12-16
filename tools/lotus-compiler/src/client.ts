/**
 * Browser-safe typed contract client, schema-driven `stateRoot` hashing,
 * static-CU fee estimation, and `MessagePort`-safe intent builders for
 * `@givelotus/compiler` (`@givelotus/compiler/client`).
 *
 * Contains zero `node:*` imports and zero `Buffer` dependencies.
 */
import { blake3 } from '@noble/hashes/blake3';
import { bytes, concat, cs, hex, tagged, uint } from './compiler.js';
import type { ArtifactTypeDescriptor } from './ast.js';
import {
  READ_INPUT_WIRE_BYTES,
  feeRequirement,
  staticInvocationCu,
  type FeeParameters,
} from './fees.js';
export { READ_INPUT_WIRE_BYTES };
import { isMerkleMapType, isStringType, parseSmallMapType, stringBound, bytesBound } from './types-2026-4.js';
import {
  encodePackedStruct,
  encodeSmallMap,
  extractArtifactStateSchemas,
  stateHash,
  type StateFieldSchema,
  type StateRecoverableArtifact,
} from './vm.js';

const utf8Encoder = new TextEncoder();

const INT128_MIN = -(1n << 127n);
const INT128_MAX = (1n << 127n) - 1n;
const U32_MAX = 0xffffffff;
const U64_MAX = (1n << 64n) - 1n;
const MAX_ELEMENT_BYTES = 8192;
const MAX_STATEHASH_ITEMS = 64;

const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z_0-9]*$/;
const CANONICAL_INT_RE = /^(?:0|-?[1-9][0-9]*)$/;
const HEX_EVEN_RE = /^(?:[0-9a-fA-F]{2})*$/;
const HEX_32_RE = /^[0-9a-fA-F]{64}$/;
const HEX_64_RE = /^[0-9a-fA-F]{128}$/;
const FORBIDDEN_LABEL_RE = /[\r\n\0]/;

const FIXED_32_TYPES = new Set([
  'PublicKey',
  'Bytes32',
  'TokenId',
  'TxId',
  'StateRoot',
  'ChainId',
  'SigHash',
  'BranchRoot',
  'MethodLeafHash',
  'ContractRootHash',
]);

/** Default Lotus relay/floor fee parameters (10,000 atoms/kCU = 10 atoms/CU). */
export const DEFAULT_CLIENT_FEE_PARAMETERS: FeeParameters = Object.freeze({
  relayAtomsPerKcu: 10_000n,
  floorAtomsPerKcu: 10_000n,
  dustLimitAtoms: 546n,
});

/** Default safety margin in basis points (20,000 bps = 2.0x estimated CU fee). */
export const DEFAULT_SAFETY_MARGIN_BPS = 20_000n;

/** Default minimum `maxFeeAtoms` floor (10,000 atoms = 0.01 XPI). */
export const DEFAULT_MIN_MAX_FEE_ATOMS = 10_000n;

/** Dummy 37-byte P03 Type-1 keyhash program (`DUP BLAKE3 PUSH32(0) EQUALVERIFY CHECKSIG`). */
const DUMMY_KEYHASH_PROGRAM = new Uint8Array([
  0x7a, 0xba, 0x20, ...new Uint8Array(32), 0x92, 0xbb,
]);

const ADDRESS_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const POLYMOD_GENERATORS: readonly bigint[] = [
  0x98f2bc8e61n,
  0x79b76d99e2n,
  0xf33e5fb3c4n,
  0xae2eabe2a8n,
  0x1e4f43e470n,
];
const ADDRESS_PREFIX_CHECKSUMS: Readonly<Record<string, bigint>> = Object.freeze({
  xpi: 0xb70061479en,
  txpi: 0xadda0f1635n,
  rxpi: 0x8172b45d63n,
});

export type ClientCommitmentProfile = 'reset' | 'historical';

export type ClientStateSchema = {
  readonly name: string;
  readonly fields: readonly StateFieldSchema[];
};

/**
 * A method argument as the artifact declares it. `encoding` is set when the
 * argument flows straight into a builtin operand that reads it (see
 * `ARG_ENCODING_LENGTHS`); `signs` when it is a signature the script checks
 * over `sighash(signs.sighash)` of the spending input, against the
 * constructor parameter `signs.key` when it is one.
 */
export type ClientMethodArg = {
  readonly name: string;
  readonly type: string;
  readonly encoding?: string;
  readonly signs?: {
    readonly sighash: number;
    readonly key?: string;
    /** A multisig signature: the constructor parameters holding the n keys. */
    readonly keys?: readonly string[];
    /** A multisig signature: the method argument holding the bitfield. */
    readonly bitfield?: string;
    /** A multisig signature: its place among the m, answering the index-th selected key. */
    readonly index?: number;
  };
};

/**
 * The argument encodings the compiler can declare, with their exact byte
 * lengths (`lotus-number` is a Lotus signed number of at most 1,024 bytes; a
 * `shrincs-signature` is 548 to 4,615 bytes on the stateful path, 5,777 on
 * the stateless one, checked by `checkShrincsFraming`).
 */
export const ARG_ENCODING_LENGTHS: Readonly<Record<string, number | undefined>> = Object.freeze({
  'bls12-381-g1': 48,
  'bls12-381-g2': 96,
  'bls12-381-scalar': 32,
  'ml-dsa-44-public-key': 1312,
  'ml-dsa-65-public-key': 1952,
  'ml-dsa-87-public-key': 2592,
  'ml-dsa-44-signature': 2420,
  'ml-dsa-65-signature': 3309,
  'ml-dsa-87-signature': 4627,
  'bip340-public-key': 32,
  'bip340-signature': 64,
  'p256-public-key': 33,
  'p256-signature': 64,
  'ed25519-public-key': 32,
  'ed25519-signature': 64,
  'secp256k1-public-key': 33,
  'secp256k1-ecdsa-signature': 64,
  'shrincs-public-key': 48,
  'shrincs-signature': undefined,
  'lotus-number': undefined,
});
/** The longest BIP 363 signature: the stateless path's. */
const SHRINCS_MAX_SIGNATURE = 5777;

/**
 * BIP 363's framing of a SHRINCS signature, which `shrincs_verify` checks
 * before any hashing: indicator 0xff and 5,777 bytes for the stateless path;
 * otherwise leaf depth 255 - indicator, a big-endian leaf index of
 * ceil(min(depth, 32) / 8) bytes at offset 17 that is below 2^depth, and
 * 1 + 16 + that width + 2 + 512 + 16 * depth bytes in all. A signature that
 * fails it can never verify.
 */
export function checkShrincsFraming(raw: Uint8Array, label: string): void {
  if (raw.length === 0) throw new Error(`${label} (shrincs-signature) is empty.`);
  if (raw[0] === 0xff) {
    if (raw.length !== SHRINCS_MAX_SIGNATURE) throw new Error(`${label} (shrincs-signature) is stateless and must be exactly 5777 bytes (received ${raw.length}).`);
    return;
  }
  const depth = 255 - raw[0]!, width = Math.ceil(Math.min(depth, 32) / 8);
  const expected = 1 + 16 + width + 2 + 512 + 16 * depth;
  if (raw.length !== expected) throw new Error(`${label} (shrincs-signature) at depth ${depth} must be exactly ${expected} bytes (received ${raw.length}).`);
  let index = 0;
  for (let i = 0; i < width; i++) index = index * 256 + raw[17 + i]!;
  if (depth < 32 && index >= 2 ** depth) throw new Error(`${label} (shrincs-signature) has leaf index ${index}, not below 2^${depth}.`);
}
/** The widest operand the modular opcodes accept (VM_MAX_NUMERIC_BYTES). */
const MAX_NUMERIC_BYTES = 1024;
const BLS_P = 0x1a0111ea397fe69a4b1ba7b6434bacd764774b84f38512bf6730d2a0f6b0f6241eabfffeb153ffffb9feffffffffaaabn;
const BLS_R = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001n;

function bigFromBytes(raw: Uint8Array, littleEndian: boolean): bigint {
  let n = 0n;
  for (let i = 0; i < raw.length; i++) n = (n << 8n) | BigInt(raw[littleEndian ? raw.length - 1 - i : i]!);
  return n;
}

/**
 * Check a compressed BLS12-381 point's form: its length, the compression
 * flag, the single encoding of the point at infinity, and each coordinate
 * below p. Whether the point is on the curve and in the subgroup is left to
 * the VM, which decodes it in full; this needs no curve arithmetic, so the
 * client stays free of a curve library.
 */
function checkBlsPoint(raw: Uint8Array, length: 48 | 96, label: string): void {
  const flags = raw[0]! & 0xe0;
  if ((flags & 0x80) === 0) throw new Error(`${label} must be a compressed point (flag 0x80 unset).`);
  if (flags & 0x40) {
    if (flags !== 0xc0 || (raw[0]! & 0x1f) !== 0 || raw.subarray(1).some((b) => b !== 0)) {
      throw new Error(`${label} is not the canonical encoding of the point at infinity (c0 then zeros).`);
    }
    return;
  }
  const first = Uint8Array.from(raw.subarray(0, 48));
  first[0]! &= 0x1f;
  const coords = length === 48 ? [first] : [first, raw.subarray(48)];
  for (const c of coords) {
    if (bigFromBytes(c, false) >= BLS_P) throw new Error(`${label} has a coordinate that is not below the field modulus.`);
  }
}

/** Check an argument's bytes against the encoding its artifact declares; fails closed. */
export function checkArgEncoding(encoding: string, raw: Uint8Array, label: string): void {
  if (!Object.prototype.hasOwnProperty.call(ARG_ENCODING_LENGTHS, encoding)) {
    throw new Error(`${label} declares an argument encoding "${encoding}" this client does not know.`);
  }
  const exact = ARG_ENCODING_LENGTHS[encoding];
  if (exact !== undefined && raw.length !== exact) {
    throw new Error(`${label} (${encoding}) must be exactly ${exact} bytes (received ${raw.length}).`);
  }
  if (encoding === 'lotus-number' && raw.length > MAX_NUMERIC_BYTES) {
    throw new Error(`${label} (lotus-number) exceeds ${MAX_NUMERIC_BYTES} bytes (received ${raw.length}).`);
  }
  if (encoding === 'bls12-381-g1' || encoding === 'bls12-381-g2') checkBlsPoint(raw, exact as 48 | 96, `${label} (${encoding})`);
  if (encoding === 'bls12-381-scalar' && bigFromBytes(raw, true) >= BLS_R) {
    throw new Error(`${label} (bls12-381-scalar) must be below the group order r.`);
  }
  // SEC1 compressed keys start 02 or 03; whether x is a point's is left to
  // the VM, which checks the key in full.
  if ((encoding === 'p256-public-key' || encoding === 'secp256k1-public-key') && raw[0] !== 2 && raw[0] !== 3) {
    throw new Error(`${label} (${encoding}) must be a SEC1 compressed key (02 or 03 prefix).`);
  }
  if (encoding === 'shrincs-signature') checkShrincsFraming(raw, label);
}

export type ClientArtifactMethod = {
  readonly name: string;
  readonly invocation?: 'spend' | 'mint';
  readonly mintAmountParam?: string;
  readonly args: readonly ClientMethodArg[];
  readonly scriptHex: string;
  readonly leaf?: string;
  readonly proof: readonly string[];
  readonly root?: string;
  readonly staticResources?: {
    readonly scriptBytes?: number;
    readonly opcodes?: number;
    readonly maxStackItems?: number;
  };
};

export type ClientArtifactLike = StateRecoverableArtifact & {
  readonly schema: 'lotus/contract-artifact/2';
  readonly target?: string;
  readonly contract: string;
  readonly kind?: 'contract' | 'token';
  readonly commitmentProfile?: ClientCommitmentProfile;
  readonly methods: readonly ClientArtifactMethod[];
  readonly policy: {
    readonly branches?: readonly string[];
    readonly paths?: readonly (readonly number[])[];
    readonly root: string;
    readonly treeRecipe?: string;
  };
  readonly semantics?: {
    readonly state?: { readonly name?: string; readonly fields: readonly StateFieldSchema[] } | readonly StateFieldSchema[];
    readonly [key: string]: unknown;
  };
  readonly types?: Readonly<Record<string, ArtifactTypeDescriptor>>;
  readonly [key: string]: unknown;
};

export type StateHashOptions = {
  readonly commitmentProfile?: ClientCommitmentProfile;
  readonly stateName?: string;
};

export type EstimateMaxFeeOptions = {
  /** Fee rate in atoms per 1,000 CU (default `10_000n`). */
  readonly feeRateAtomsPerKCu?: bigint | number | string;
  /** Floor fee rate in atoms per 1,000 CU (defaults to `feeRateAtomsPerKCu`). */
  readonly floorAtomsPerKCu?: bigint | number | string;
  /** Dust limit in atoms (default `546n`). */
  readonly dustLimitAtoms?: bigint | number | string;
  /** Safety margin in basis points (`>= 10_000`, default `20_000` = 2.0x). */
  readonly safetyMarginBps?: bigint | number;
  /** Minimum returned `maxFeeAtoms` floor (default `10_000n`). */
  readonly minMaxFeeAtoms?: bigint | number | string;
  /** Number of wallet co-funding inputs to budget for (default `2`). */
  readonly extraInputs?: number;
  /** Number of read-only inputs (input kind 05) to budget for (default `0`). */
  readonly readCount?: number;
  /** Number of transaction outputs including change to budget for (default `3`). */
  readonly outputCount?: number;
  /** Number of token outputs to budget for (default `0`). */
  readonly tokenOutputCount?: number;
};

export type ContractFeeEstimate = {
  readonly method: string;
  readonly scriptCu: bigint;
  readonly transactionCostCu: bigint;
  readonly wireBytes: number;
  readonly baseFeeAtoms: bigint;
  readonly maxFeeAtoms: bigint;
};

export type ContractCallArgInput =
  | bigint
  | number
  | boolean
  | string
  | Uint8Array
  | Record<string, unknown>
  | readonly { readonly key: unknown; readonly value: unknown }[]
  | null;

export type ContractCallWireArgValue =
  | bigint
  | boolean
  | number
  | string
  | Uint8Array
  | null;

export type ContractCallOutputInput =
  | {
      readonly continue: true;
      readonly value: bigint | number | string;
      readonly state?: Record<string, unknown>;
      readonly stateRoot?: string | Uint8Array;
      readonly asset?: string;
      readonly tokenId?: string;
    }
  | {
      readonly payToRoot: string | Uint8Array;
      readonly value: bigint | number | string;
      readonly asset?: string;
      readonly tokenId?: string;
    }
  | {
      readonly payToAddress: string;
      readonly value: bigint | number | string;
      readonly asset?: string;
      readonly tokenId?: string;
    }
  | {
      readonly value: bigint | number | string;
      readonly branches?: readonly (string | Uint8Array)[];
      readonly paths?: readonly (readonly number[])[];
      readonly recipient?: string;
      readonly state?: Record<string, unknown>;
      readonly stateRoot?: string | Uint8Array;
      readonly burn?: boolean;
      readonly asset?: string;
      readonly tokenId?: string;
    };

export type ContractCallWireOutput = {
  readonly value: bigint;
  readonly branches?: string[];
  readonly paths?: number[][];
  readonly recipient?: string;
  readonly asset?: string;
  readonly stateRoot?: string;
  readonly burn?: boolean;
};

export type ContractCallSingleInput = {
  readonly prevTxid: string | Uint8Array;
  readonly prevIndex: number;
  readonly value?: bigint | number | string;
  readonly sequence?: number;
  readonly state?: Record<string, unknown>;
  readonly stateRoot?: string | Uint8Array;
  readonly coin?: {
    readonly value: bigint | number | string;
    readonly branches?: readonly (string | Uint8Array)[];
    readonly paths?: readonly (readonly number[])[];
    readonly state?: Record<string, unknown>;
    readonly stateRoot?: string | Uint8Array;
    readonly asset?: string;
    readonly tokenId?: string;
    readonly burn?: boolean;
  };
};

export type ContractCallWireInput = {
  readonly prevTxid: string;
  readonly prevIndex: number;
  readonly sequence: number;
  readonly coin: ContractCallWireOutput;
};

export type ContractCallReadInput = {
  readonly prevTxid: string | Uint8Array;
  readonly prevIndex: number;
};

export type ContractCallWireRead = {
  readonly prevTxid: string;
  readonly prevIndex: number;
};

export type ContractCallIntent = {
  readonly kind: 'contractCall';
  readonly caip2?: string;
  readonly artifact: Record<string, unknown>;
  readonly method: string;
  readonly args: Record<string, ContractCallWireArgValue>;
  readonly contractInputs: ContractCallWireInput[];
  readonly reads?: ContractCallWireRead[];
  readonly outputs: ContractCallWireOutput[];
  readonly lock?: bigint;
  readonly maxFeeAtoms: bigint;
  readonly memo?: string;
  readonly orderId?: string;
  readonly expiresAt?: number;
  readonly broadcast: boolean;
};

export type ContractClientOptions = EstimateMaxFeeOptions & {
  readonly caip2?: string;
  readonly commitmentProfile?: ClientCommitmentProfile;
  readonly stateName?: string;
  readonly decodeAddress?: (address: string) => string | Uint8Array;
};

export type ContractFundOptions = {
  readonly value: bigint | number | string;
  readonly state?: Record<string, unknown>;
  readonly stateRoot?: string | Uint8Array;
  readonly outputs?: readonly ContractCallOutputInput[];
  readonly method?: string;
  readonly maxFeeAtoms?: bigint | number | string;
  readonly caip2?: string;
  readonly lock?: bigint | number | string;
  readonly memo?: string;
  readonly orderId?: string;
  readonly expiresAt?: number;
  readonly broadcast?: boolean;
  readonly asset?: string;
  readonly tokenId?: string;
};

export type ContractCallBuildOptions = EstimateMaxFeeOptions & {
  /**
   * Argument encodings of signatures the wallet produces itself, so that
   * `null` may stand for them (for example `ml-dsa-44-signature`). A
   * `Signature` argument (BIP340) always accepts `null`.
   */
  readonly walletSignatureEncodings?: readonly string[];
  readonly caip2?: string;
  readonly commitmentProfile?: ClientCommitmentProfile;
  readonly stateName?: string;
  readonly decodeAddress?: (address: string) => string | Uint8Array;
  readonly input?: ContractCallSingleInput;
  readonly inputs?: readonly ContractCallSingleInput[];
  readonly reads?: readonly ContractCallReadInput[];
  readonly args?: Readonly<Record<string, ContractCallArgInput>>;
  readonly nextState?: Record<string, unknown>;
  readonly value?: bigint | number | string;
  readonly outputs?: readonly ContractCallOutputInput[];
  readonly sequence?: number;
  readonly lock?: bigint | number | string;
  readonly maxFeeAtoms?: bigint | number | string;
  readonly memo?: string;
  readonly orderId?: string;
  readonly expiresAt?: number;
  readonly broadcast?: boolean;
};

export type ContractAllowanceOptions = {
  readonly methods: readonly string[];
  readonly maxEntries?: number | bigint;
  readonly entryValueAtoms?: bigint | number | string;
  readonly maxPerTxAtoms?: bigint | number | string;
  readonly maxTotalAtoms?: bigint | number | string;
  readonly label?: string;
  readonly feeMultiplier?: number | bigint;
  readonly caip2?: string;
  readonly expiresAt?: number;
};

export type ContractAllowancePayload = {
  readonly caip2?: string;
  readonly allowedKinds: ['contractCall'];
  readonly allowedBranchRoots: [string];
  readonly allowedMethods: string[];
  readonly maxPerTxAtoms: bigint;
  readonly maxTotalAtoms: bigint;
  readonly label?: string;
  readonly expiresAt?: number;
};

export type ContractClient = {
  readonly contract: string;
  readonly branchRoot: string;
  readonly commitmentProfile: ClientCommitmentProfile;
  readonly artifact: Record<string, unknown>;
  readonly stateSchema: ClientStateSchema | undefined;
  encodeState(stateObj: Record<string, unknown>, options?: StateHashOptions): Uint8Array[];
  hashState(stateObj: Record<string, unknown>, options?: StateHashOptions): string;
  estimateMaxFee(method: string, options?: EstimateMaxFeeOptions): ContractFeeEstimate;
  fund(options: ContractFundOptions): ContractCallIntent;
  call(method: string, options?: Omit<ContractCallBuildOptions, 'commitmentProfile' | 'decodeAddress'>): ContractCallIntent;
  allowance(options: ContractAllowanceOptions): ContractAllowancePayload;
};

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function resolveProfile(
  explicit?: ClientCommitmentProfile,
  artifactProfile?: unknown,
): ClientCommitmentProfile {
  const chosen = explicit ?? artifactProfile ?? 'reset';
  if (chosen !== 'reset' && chosen !== 'historical') {
    throw new Error(`Unsupported commitment profile "${String(chosen)}"; expected "reset" or "historical".`);
  }
  return chosen;
}

function taggedForProfile(profile: ClientCommitmentProfile, name: string, payload: Uint8Array): Uint8Array {
  if (profile === 'reset') {
    return tagged(name, payload);
  }
  return blake3(concat(utf8Encoder.encode(`Lotus/v2/${name}\0`), payload));
}

function parseStrictInt(value: unknown, label: string): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new Error(`${label} must be a safe integer (received ${String(value)}).`);
    }
    return BigInt(value);
  }
  if (typeof value === 'string') {
    if (!CANONICAL_INT_RE.test(value)) {
      throw new Error(`${label} must be a canonical base-10 integer string (received ${JSON.stringify(value)}).`);
    }
    return BigInt(value);
  }
  throw new Error(`${label} must be a bigint, safe integer number, or canonical decimal string.`);
}

function parseInt128(value: unknown, label: string, nonNegative = false): bigint {
  const n = parseStrictInt(value, label);
  if (nonNegative && n < 0n) {
    throw new Error(`${label} cannot be negative (received ${n}).`);
  }
  if (n < INT128_MIN || n > INT128_MAX) {
    throw new Error(`${label} out of signed int128 range.`);
  }
  return n;
}

function encodeInt128LE(n: bigint): Uint8Array {
  if (n < INT128_MIN || n > INT128_MAX) {
    throw new Error('Value out of signed int128 range.');
  }
  return uint(n < 0n ? (1n << 128n) + n : n, 16);
}

function parsePositiveAtoms(value: unknown, label: string): bigint {
  const n = parseStrictInt(value, label);
  if (n <= 0n) {
    throw new Error(`${label} must be greater than zero (received ${n}).`);
  }
  if (n > U64_MAX) {
    throw new Error(`${label} exceeds uint64 range.`);
  }
  return n;
}

function parseNonNegativeAtoms(value: unknown, label: string): bigint {
  const n = parseStrictInt(value, label);
  if (n < 0n) {
    throw new Error(`${label} cannot be negative (received ${n}).`);
  }
  if (n > U64_MAX) {
    throw new Error(`${label} exceeds uint64 range.`);
  }
  return n;
}

function parseU32(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > U32_MAX) {
    throw new Error(`${label} must be a 32-bit unsigned integer.`);
  }
  return value;
}

/**
 * Validate a P01 input sequence number against relative-locktime encoding rules
 * (`sequence === 0xffffffff` for disabled, or `(sequence & ~0x40ffff) === 0`).
 */
export function assertValidP01Sequence(sequence: number, label = 'sequence'): number {
  const seq = parseU32(sequence, label);
  if (seq !== U32_MAX && (seq & ~0x40ffff) !== 0) {
    throw new Error(
      `Invalid P01 ${label} (0x${seq.toString(16)}): only bits 0..15 (lock value) and bit 22 (time flag 0x400000) or 0xffffffff are permitted.`,
    );
  }
  return seq;
}

function parseHexBytes(value: unknown, label: string, exactLength?: number, maxLength?: number): Uint8Array {
  if (value instanceof Uint8Array) {
    const copy = Uint8Array.from(value);
    if (exactLength !== undefined && copy.length !== exactLength) {
      throw new Error(`${label} must be exactly ${exactLength} bytes (received ${copy.length}).`);
    }
    if (maxLength !== undefined && copy.length > maxLength) {
      throw new Error(`${label} exceeds maximum length of ${maxLength} bytes (received ${copy.length}).`);
    }
    return copy;
  }
  if (typeof value === 'string') {
    if (!HEX_EVEN_RE.test(value)) {
      throw new Error(`${label} must be an even-length hexadecimal string without prefix or whitespace.`);
    }
    const byteLen = value.length / 2;
    if (exactLength !== undefined && byteLen !== exactLength) {
      throw new Error(`${label} must be exactly ${exactLength} bytes (${exactLength * 2} hex chars, received ${byteLen} bytes).`);
    }
    if (maxLength !== undefined && byteLen > maxLength) {
      throw new Error(`${label} exceeds maximum length of ${maxLength} bytes (received ${byteLen}).`);
    }
    const out = new Uint8Array(byteLen);
    for (let i = 0; i < byteLen; i++) {
      out[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
  }
  throw new Error(`${label} must be a Uint8Array or hexadecimal string.`);
}

function normalizeHex32(value: unknown, label: string): string {
  if (value instanceof Uint8Array) {
    const copy = Uint8Array.from(value);
    if (copy.length !== 32) {
      throw new Error(`${label} must be exactly 32 bytes (received ${copy.length}).`);
    }
    return hex(copy);
  }
  if (typeof value === 'string') {
    if (!HEX_32_RE.test(value)) {
      throw new Error(`${label} must be a 64-character hex string (32 bytes).`);
    }
    return value.toLowerCase();
  }
  throw new Error(`${label} must be a 32-byte Uint8Array or 64-character hex string.`);
}

function assertRecordObject(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || ArrayBuffer.isView(value)) {
    throw new Error(`${label} must be a plain object.`);
  }
  return value as Record<string, unknown>;
}

function ceilDiv(a: bigint, b: bigint): bigint {
  return (a + b - 1n) / b;
}

// ---------------------------------------------------------------------------
// Deep MessagePort / structuredClone sanitization
// ---------------------------------------------------------------------------

/**
 * Recursively convert any value (including Vue `reactive`/`ref` Proxies,
 * MobX observables, or exotic wrappers) into a plain `structuredClone`-safe
 * value (`Uint8Array`, `bigint`, primitives, plain arrays, plain objects)
 * so `MessagePort.postMessage` never throws `DataCloneError`.
 */
export function sanitizeForMessagePort<T>(value: T, seen = new WeakSet<object>()): T {
  if (
    value === null ||
    value === undefined ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return value;
  }
  if (typeof value === 'function' || typeof value === 'symbol') {
    throw new TypeError(`Cannot serialize ${typeof value} for MessagePort.`);
  }
  if (value instanceof Uint8Array) {
    return Uint8Array.from(value) as unknown as T;
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)) as unknown as T;
  }
  if (value instanceof ArrayBuffer) {
    return value.slice(0) as unknown as T;
  }
  if (typeof value === 'object') {
    if (seen.has(value)) {
      throw new TypeError('Circular reference detected while sanitizing payload for MessagePort.');
    }
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        return Array.from(value, (item) => sanitizeForMessagePort(item, seen)) as unknown as T;
      }
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(value as Record<string, unknown>)) {
        if (key === '__proto__' || key === 'prototype') {
          throw new Error(`Forbidden prototype key "${key}" in MessagePort payload.`);
        }
        const rawProp = (value as Record<string, unknown>)[key];
        if (rawProp === undefined) continue;
        Object.defineProperty(out, key, {
          value: sanitizeForMessagePort(rawProp, seen),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      return out as T;
    } finally {
      seen.delete(value);
    }
  }
  throw new TypeError(`Unsupported value type "${typeof value}" for MessagePort.`);
}

// ---------------------------------------------------------------------------
// Canonical Lotus Bech32m Address Decoder (Type 0 & Type 1)
// ---------------------------------------------------------------------------

function polymod40(values: readonly number[]): bigint {
  let checksum = 1n;
  for (const value of values) {
    const top = checksum >> 35n;
    checksum = ((checksum & 0x07ffffffffn) << 5n) ^ BigInt(value);
    for (let i = 0; i < POLYMOD_GENERATORS.length; i++) {
      if (((top >> BigInt(i)) & 1n) === 1n) {
        checksum ^= POLYMOD_GENERATORS[i]!;
      }
    }
  }
  return checksum;
}

/**
 * Decode a canonical Lotus Bech32m address (`xpi1...`, `txpi1...`, `rxpi1...`)
 * into its 32-byte P02 locking branch root (64-char lowercase hex).
 *
 * - Type 0: returns the embedded 32-byte branch root directly.
 * - Type 1: expands the 32-byte keyhash to the 37-byte keyhash program and
 *   hashes its P02 branch leaf under `commitmentProfile`.
 * - Type 2 (payment codes) and unknown versions are rejected.
 */
export function decodeLotusAddressToBranchRoot(
  address: string,
  commitmentProfile: ClientCommitmentProfile = 'reset',
): string {
  if (typeof address !== 'string' || address.length === 0) {
    throw new Error('Lotus address must be a non-empty string.');
  }
  const trimmed = address.trim();
  if (trimmed !== trimmed.toLowerCase() && trimmed !== trimmed.toUpperCase()) {
    throw new Error(`Invalid Lotus address "${trimmed}": mixed case is not allowed.`);
  }
  const lower = trimmed.toLowerCase();
  const sep = lower.indexOf('1');
  if (sep <= 0) {
    throw new Error(`Invalid Lotus address "${trimmed}": missing separator.`);
  }
  const hrp = lower.slice(0, sep);
  const checksumConst = ADDRESS_PREFIX_CHECKSUMS[hrp];
  if (checksumConst === undefined) {
    throw new Error(`Unsupported Lotus address prefix "${hrp}".`);
  }
  const body = lower.slice(sep + 1);
  if (body.length !== 61) {
    throw new Error(`Invalid Lotus address length for "${trimmed}" (expected 61 body symbols, got ${body.length}).`);
  }
  const symbols: number[] = new Array(body.length);
  for (let i = 0; i < body.length; i++) {
    const idx = ADDRESS_CHARSET.indexOf(body[i]!);
    if (idx < 0) {
      throw new Error(`Invalid character "${body[i]}" in Lotus address "${trimmed}".`);
    }
    symbols[i] = idx;
  }
  if (polymod40(symbols) !== checksumConst) {
    throw new Error(`Invalid Lotus address checksum for "${trimmed}".`);
  }
  const type = symbols[0]!;
  if (type !== 0 && type !== 1) {
    throw new Error(`Unsupported Lotus address version ${type} (only Type-0 and Type-1 spendable addresses are supported).`);
  }
  let p = 0n;
  for (let i = 1; i < 53; i++) {
    p = (p << 5n) | BigInt(symbols[i]!);
  }
  if ((p & 0xfn) !== 0n) {
    throw new Error(`Invalid Lotus address "${trimmed}": non-zero padding bits.`);
  }
  p >>= 4n;
  const payload = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) {
    payload[i] = Number(p & 0xffn);
    p >>= 8n;
  }
  if (type === 0) {
    return hex(payload);
  }
  // Type 1: DUP BLAKE3 PUSH32(keyhash) EQUALVERIFY CHECKSIG
  const program = concat(Uint8Array.of(0x7a, 0xba, 0x20), payload, Uint8Array.of(0x92, 0xbb));
  const leaf = taggedForProfile(commitmentProfile, 'branch', concat(Uint8Array.of(0), bytes(program)));
  return hex(leaf);
}

// ---------------------------------------------------------------------------
// Artifact validation & schema resolution
// ---------------------------------------------------------------------------

function assertArtifactBasics(rawArtifact: unknown): {
  artifact: ClientArtifactLike;
  branchRoot: string;
} {
  if (!rawArtifact || typeof rawArtifact !== 'object' || Array.isArray(rawArtifact)) {
    throw new Error('Contract artifact must be an object.');
  }
  const a = rawArtifact as ClientArtifactLike;
  if (a.schema !== 'lotus/contract-artifact/2') {
    throw new Error(`Unsupported artifact schema "${String(a.schema)}"; expected "lotus/contract-artifact/2".`);
  }
  if (typeof a.contract !== 'string' || !IDENTIFIER_RE.test(a.contract)) {
    throw new Error('Contract artifact has an invalid contract name.');
  }
  if (!Array.isArray(a.methods) || a.methods.length === 0) {
    throw new Error(`Contract artifact "${a.contract}" must declare at least one method.`);
  }
  if (!a.policy || typeof a.policy !== 'object') {
    throw new Error(`Contract artifact "${a.contract}" is missing policy metadata.`);
  }
  const branchRoot = normalizeHex32(a.policy.root, 'artifact.policy.root');
  return { artifact: a, branchRoot };
}

function normalizeFieldList(rawFields: unknown, context: string): StateFieldSchema[] {
  if (!Array.isArray(rawFields) || rawFields.length === 0) {
    throw new Error(`${context} must declare at least one state field.`);
  }
  const seen = new Set<string>();
  const fields: StateFieldSchema[] = [];
  for (const entry of rawFields) {
    if (!entry || typeof entry !== 'object') {
      throw new Error(`${context} contains a malformed state field descriptor.`);
    }
    const f = entry as { name?: unknown; type?: unknown };
    if (typeof f.name !== 'string' || !IDENTIFIER_RE.test(f.name)) {
      throw new Error(`${context} contains an invalid state field name "${String(f.name)}".`);
    }
    if (typeof f.type !== 'string' || f.type.length === 0) {
      throw new Error(`${context}.${f.name} is missing a type.`);
    }
    if (seen.has(f.name)) {
      throw new Error(`Duplicate state field "${f.name}" in ${context}.`);
    }
    seen.add(f.name);
    fields.push({ name: f.name, type: f.type });
  }
  return fields;
}

/**
 * Extract declared inline state schemas from an artifact.
 * Checks `artifact.semantics.state`, `artifact.state`, and `artifact.source`
 * (via `extractArtifactStateSchemas`).
 */
export function resolveArtifactStateSchemas(artifact: ClientArtifactLike): ClientStateSchema[] {
  const semState = artifact.semantics?.state;
  if (semState !== undefined) {
    if (Array.isArray(semState)) {
      return [{ name: 'State', fields: normalizeFieldList(semState, 'artifact.semantics.state') }];
    }
    if (semState && typeof semState === 'object' && 'fields' in semState) {
      const s = semState as { name?: unknown; fields: unknown };
      return [
        {
          name: typeof s.name === 'string' && s.name.length > 0 ? s.name : 'State',
          fields: normalizeFieldList(s.fields, 'artifact.semantics.state.fields'),
        },
      ];
    }
  }

  if (artifact.state?.fields) {
    return [
      {
        name: artifact.state.name ?? 'State',
        fields: normalizeFieldList(artifact.state.fields, 'artifact.state.fields'),
      },
    ];
  }

  // Filter out non-inline states when source.program.states carries mode metadata.
  const src = artifact.source as
    | { program?: { states?: readonly { name: string; mode?: string; fields: readonly { name: string; type: string }[] }[] } }
    | { text?: string; file?: string }
    | undefined;
  if (src && 'program' in src && Array.isArray(src.program?.states)) {
    return src.program.states
      .filter((s) => s.mode === undefined || s.mode === 'inline')
      .map((s) => ({
        name: s.name,
        fields: normalizeFieldList(s.fields, `state ${s.name}`),
      }));
  }

  // Fallback to vm.ts parser extraction for source.text artifacts.
  const extracted = extractArtifactStateSchemas(artifact);
  return extracted.map((s) => ({
    name: s.name,
    fields: normalizeFieldList(s.fields, `state ${s.name}`),
  }));
}

function selectStateSchema(artifact: ClientArtifactLike, stateName?: string): ClientStateSchema {
  const schemas = resolveArtifactStateSchemas(artifact);
  if (schemas.length === 0) {
    throw new Error(`Contract "${artifact.contract}" does not declare an inline state schema.`);
  }
  if (stateName !== undefined) {
    const found = schemas.find((s) => s.name === stateName);
    if (!found) {
      throw new Error(
        `Contract "${artifact.contract}" has no inline state "${stateName}" (available: ${schemas.map((s) => s.name).join(', ')}).`,
      );
    }
    return found;
  }
  if (schemas.length > 1) {
    throw new Error(
      `Contract "${artifact.contract}" declares multiple state schemas (${schemas.map((s) => s.name).join(', ')}); pass options.stateName to disambiguate.`,
    );
  }
  return schemas[0]!;
}

// ---------------------------------------------------------------------------
// Schema-driven value encoding & stateRoot computation
// ---------------------------------------------------------------------------

function encodeTypedValueBytes(
  type: string,
  value: unknown,
  label: string,
  types?: Readonly<Record<string, ArtifactTypeDescriptor>>,
): Uint8Array {
  if (value === undefined || value === null) {
    throw new Error(`${label} (${type}) cannot be null or undefined.`);
  }

  if (type === 'Int') {
    return encodeInt128LE(parseInt128(value, label, false));
  }
  if (type === 'Amount') {
    return encodeInt128LE(parseInt128(value, label, true));
  }
  if (type === 'Bool') {
    if (typeof value !== 'boolean') {
      throw new Error(`${label} (Bool) must be a boolean.`);
    }
    return encodeInt128LE(value ? 1n : 0n);
  }
  if (type === 'Bytes8') {
    return parseHexBytes(value, `${label} (Bytes8)`, 8);
  }
  if (FIXED_32_TYPES.has(type)) {
    return parseHexBytes(value, `${label} (${type})`, 32);
  }
  if (type === 'Signature') {
    return parseHexBytes(value, `${label} (Signature)`, 64);
  }
  const bb = bytesBound(type);
  if (bb !== undefined) {
    return parseHexBytes(value, `${label} (${type})`, undefined, bb);
  }
  const sb = stringBound(type);
  if (sb !== undefined) {
    let raw: Uint8Array;
    if (typeof value === 'string') {
      raw = utf8Encoder.encode(value);
    } else if (value instanceof Uint8Array) {
      raw = Uint8Array.from(value);
    } else {
      throw new Error(`${label} (${type}) must be a UTF-8 string or Uint8Array.`);
    }
    if (raw.length > sb) {
      throw new Error(`${label} (${type}) exceeds ${sb} UTF-8 bytes (received ${raw.length}).`);
    }
    return raw;
  }
  if (isMerkleMapType(type)) {
    const rawRoot =
      typeof value === 'object' && value !== null && 'root' in value
        ? (value as { root: unknown }).root
        : value;
    return parseHexBytes(rawRoot, `${label} (${type})`, 32);
  }
  if (parseSmallMapType(type) !== undefined) {
    if (value instanceof Uint8Array) {
      if (value.length > MAX_ELEMENT_BYTES) {
        throw new Error(`${label} (${type}) exceeds ${MAX_ELEMENT_BYTES} bytes.`);
      }
      return Uint8Array.from(value);
    }
    if (Array.isArray(value)) {
      return encodeSmallMap(type, value, types);
    }
    throw new Error(`${label} (${type}) must be a Uint8Array or entries array.`);
  }
  const desc = types?.[type];
  if (desc?.kind === 'enum') {
    let tag: number;
    if (typeof value === 'string') {
      tag = desc.variants.indexOf(value);
    } else if (typeof value === 'number' || typeof value === 'bigint') {
      const n = parseStrictInt(value, `${label} (${type})`);
      tag = Number(n);
      if (BigInt(tag) !== n) tag = -1;
    } else if (typeof value === 'object' && value !== null && 'tag' in value && typeof (value as { tag: unknown }).tag === 'number') {
      tag = (value as { tag: number }).tag;
    } else {
      tag = -1;
    }
    if (!Number.isInteger(tag) || tag < 0 || tag >= desc.variants.length) {
      throw new Error(`Invalid enum value for ${label} (${type}).`);
    }
    return encodeInt128LE(BigInt(tag));
  }
  if (desc?.kind === 'struct') {
    if (value instanceof Uint8Array) {
      if (value.length > desc.maxSize) {
        throw new Error(`${label} (${type}) exceeds maximum packed size ${desc.maxSize}.`);
      }
      return Uint8Array.from(value);
    }
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      return encodePackedStruct(type, value as Record<string, unknown>, types!);
    }
    throw new Error(`${label} (${type}) must be a packed Uint8Array or struct object.`);
  }
  throw new Error(`Unsupported Lotus type "${type}" for ${label}.`);
}

/**
 * Validate and encode an inline contract state object into its exact ordered
 * `STATEHASH` field byte items using the artifact's declared state schema.
 *
 * Fails closed on missing fields, unknown extra fields, wrong byte lengths,
 * invalid hex, negative `Amount`, out-of-range `Int`, non-integer numbers,
 * non-canonical decimal strings, or stateless artifacts.
 */
export function encodeContractStateFields(
  artifact: ClientArtifactLike,
  stateObj: Readonly<Record<string, unknown>>,
  options?: Pick<StateHashOptions, 'stateName'>,
): Uint8Array[] {
  const { artifact: checked } = assertArtifactBasics(artifact);
  const schema = selectStateSchema(checked, options?.stateName);
  assertRecordObject(stateObj, `State "${schema.name}"`);
  const record = sanitizeForMessagePort(stateObj) as Record<string, unknown>;

  const allowedNames = new Set(schema.fields.map((f) => f.name));
  for (const key of Object.keys(record)) {
    if (!allowedNames.has(key)) {
      throw new Error(`Unknown extra field "${key}" in state "${schema.name}".`);
    }
  }

  const encoded: Uint8Array[] = [];
  for (const field of schema.fields) {
    if (!Object.prototype.hasOwnProperty.call(record, field.name) || record[field.name] === undefined) {
      throw new Error(`Missing required field "${field.name}" (${field.type}) in state "${schema.name}".`);
    }
    encoded.push(
      encodeTypedValueBytes(
        field.type,
        record[field.name],
        `${schema.name}.${field.name}`,
        checked.types,
      ),
    );
  }
  return encoded;
}

/**
 * Compute the exact 32-byte `STATEHASH` (`StateRoot` lowercase 64-char hex)
 * for a contract state object, byte-for-byte identical to `@givelotus/compiler/vm`'s
 * `stateHash(...)` for both `reset` (`Lotus/contractstate`) and `historical`
 * (`Lotus/v2/contractstate`) commitment profiles.
 */
export function hashContractState(
  artifact: ClientArtifactLike,
  stateObj: Readonly<Record<string, unknown>>,
  options?: StateHashOptions,
): string {
  const { artifact: checked } = assertArtifactBasics(artifact);
  const profile = resolveProfile(options?.commitmentProfile, checked.commitmentProfile);
  const items = encodeContractStateFields(checked, stateObj, { stateName: options?.stateName });
  if (items.length > MAX_STATEHASH_ITEMS) {
    throw new Error(`State field count (${items.length}) exceeds MAX_STATEHASH_ITEMS (${MAX_STATEHASH_ITEMS}).`);
  }
  if (profile === 'reset') {
    return hex(stateHash(items));
  }
  const payload = concat(
    cs(items.length),
    ...items.map((item) => concat(cs(item.length), item)),
  );
  return hex(taggedForProfile('historical', 'contractstate', payload));
}

// ---------------------------------------------------------------------------
// Static-CU maxFeeAtoms estimation
// ---------------------------------------------------------------------------

function argMaxBytesForCost(type: string, types?: Readonly<Record<string, ArtifactTypeDescriptor>>): number {
  if (type === 'Signature') return 64;
  if (type === 'Bytes8') return 8;
  if (FIXED_32_TYPES.has(type) || isMerkleMapType(type)) return 32;
  if (type === 'Int' || type === 'Amount' || type === 'Bool') return 16;
  const bb = bytesBound(type);
  if (bb !== undefined) return bb;
  const sb = stringBound(type);
  if (sb !== undefined) return sb;
  const desc = types?.[type];
  if (desc?.kind === 'enum') return 16;
  if (desc?.kind === 'struct') return desc.maxSize;
  if (desc?.kind === 'small_map') return desc.maxSize;
  return 32;
}

/**
 * Estimate a safe `maxFeeAtoms` budget for invoking `method` on `artifact`
 * using `@givelotus/compiler/fees` (`staticInvocationCu` + `feeRequirement`),
 * modeling contract script CU, proof/witness/tx wire overhead, co-funding
 * wallet inputs, and configurable `feeRateAtomsPerKCu` + `safetyMarginBps`.
 */
export function estimateContractCallMaxFee(
  artifact: ClientArtifactLike,
  method: string,
  options: EstimateMaxFeeOptions = {},
): ContractFeeEstimate {
  const { artifact: checked } = assertArtifactBasics(artifact);
  const methodSpec = checked.methods.find((m) => m.name === method);
  if (!methodSpec) {
    throw new Error(`Contract "${checked.contract}" has no method "${method}".`);
  }

  const relayAtomsPerKcu =
    options.feeRateAtomsPerKCu !== undefined
      ? parsePositiveAtoms(options.feeRateAtomsPerKCu, 'feeRateAtomsPerKCu')
      : DEFAULT_CLIENT_FEE_PARAMETERS.relayAtomsPerKcu;
  const floorAtomsPerKcu =
    options.floorAtomsPerKCu !== undefined
      ? parsePositiveAtoms(options.floorAtomsPerKCu, 'floorAtomsPerKCu')
      : relayAtomsPerKcu;
  const dustLimitAtoms =
    options.dustLimitAtoms !== undefined
      ? parsePositiveAtoms(options.dustLimitAtoms, 'dustLimitAtoms')
      : DEFAULT_CLIENT_FEE_PARAMETERS.dustLimitAtoms;
  const safetyMarginBps =
    options.safetyMarginBps !== undefined
      ? parseStrictInt(options.safetyMarginBps, 'safetyMarginBps')
      : DEFAULT_SAFETY_MARGIN_BPS;
  if (safetyMarginBps < 10_000n) {
    throw new Error(`safetyMarginBps must be at least 10000 (1.0x), received ${safetyMarginBps}.`);
  }
  const minMaxFeeAtoms =
    options.minMaxFeeAtoms !== undefined
      ? parsePositiveAtoms(options.minMaxFeeAtoms, 'minMaxFeeAtoms')
      : DEFAULT_MIN_MAX_FEE_ATOMS;

  const extraInputs = options.extraInputs ?? 2;
  if (!Number.isSafeInteger(extraInputs) || extraInputs < 0 || extraInputs > 64) {
    throw new Error('extraInputs must be an integer between 0 and 64.');
  }
  const readCount = options.readCount ?? 0;
  if (!Number.isSafeInteger(readCount) || readCount < 0) {
    throw new Error('readCount must be a non-negative safe integer.');
  }
  const outputCount = options.outputCount ?? 3;
  if (!Number.isSafeInteger(outputCount) || outputCount < 1 || outputCount > 256) {
    throw new Error('outputCount must be an integer between 1 and 256.');
  }
  const tokenOutputCount = options.tokenOutputCount ?? 0;
  if (!Number.isSafeInteger(tokenOutputCount) || tokenOutputCount < 0 || tokenOutputCount > outputCount) {
    throw new Error('tokenOutputCount must be an integer between 0 and outputCount.');
  }

  const scriptBytes = parseHexBytes(methodSpec.scriptHex, `method ${method}.scriptHex`);
  // An argument of a declared encoding is priced at its exact length (a
  // modular operand at most the VM's numeric limit): normalizeMethodArgs
  // refuses any other, so these remain upper bounds for every call it builds.
  const argSizes = methodSpec.args.map((arg) => {
    const max = argMaxBytesForCost(arg.type, checked.types);
    if (arg.encoding === undefined) return max;
    if (arg.encoding === 'lotus-number') return Math.min(max, MAX_NUMERIC_BYTES);
    if (arg.encoding === 'shrincs-signature') return Math.min(max, SHRINCS_MAX_SIGNATURE);
    return ARG_ENCODING_LENGTHS[arg.encoding] ?? max;
  });
  if (methodSpec.invocation === 'mint') {
    argSizes.push(16);
  }

  const totalInputs = 1 + extraInputs;
  if (totalInputs + readCount > 256) {
    throw new Error(
      `Total inputs (${totalInputs}) plus read inputs (${readCount}) exceeds the C06 cap of 256.`,
    );
  }
  const scriptCu = staticInvocationCu(scriptBytes, argSizes, totalInputs, outputCount);
  const walletInputCu =
    extraInputs > 0
      ? staticInvocationCu(DUMMY_KEYHASH_PROGRAM, [64, 32], totalInputs, outputCount)
      : 0n;

  // Conservative wire-byte model:
  // - Tx header: 16B (version 4 + lock 8 + inCount 2 + outCount 2)
  // - Contract input: prevTxid(32) + prevIdx(4) + seq(4) + flags/path/witness overhead(8)
  //   + script + proof(32B * depth) + args(len + 3B compactSize each)
  // - Extra wallet inputs: ~180B each (prevout + seq + 37B keyhash script + 64B sig + 32B pk)
  // - Read inputs (kind 05): 41B each (prevTxid(32) + prevIdx(4) + seq(4) + flags(1));
  //   reads run no script and spend nothing, so they add no script CU and earn no dust credit.
  // - Outputs: ~96B each (flags + value + branch + paths + optional stateRoot)
  const argsWireBytes = argSizes.reduce((sum, sz) => sum + sz + 3, 0);
  const contractInputBytes = 48 + scriptBytes.length + methodSpec.proof.length * 32 + argsWireBytes;
  const wireBytes =
    16 +
    contractInputBytes +
    extraInputs * 180 +
    readCount * READ_INPUT_WIRE_BYTES +
    outputCount * 96;

  const req = feeRequirement(
    {
      wireBytes,
      inputs: [
        { kind: 'spend', scriptCosts: [scriptCu] },
        ...Array.from({ length: extraInputs }, () => ({
          kind: 'spend' as const,
          scriptCosts: [walletInputCu],
        })),
      ],
      outputs: Array.from({ length: outputCount }, () => ({ burn: false })),
    },
    tokenOutputCount,
    {
      parameters: {
        relayAtomsPerKcu,
        floorAtomsPerKcu,
        dustLimitAtoms,
      },
    },
  );

  const margined = ceilDiv(req.requiredFeeAtoms * safetyMarginBps, 10_000n);
  const maxFeeAtoms = margined > minMaxFeeAtoms ? margined : minMaxFeeAtoms;

  return {
    method,
    scriptCu,
    transactionCostCu: req.transactionCostCu,
    wireBytes,
    baseFeeAtoms: req.requiredFeeAtoms,
    maxFeeAtoms,
  };
}

function estimateFundMaxFee(
  outputCount: number,
  tokenOutputCount: number,
  options: EstimateMaxFeeOptions = {},
): bigint {
  const relayAtomsPerKcu =
    options.feeRateAtomsPerKCu !== undefined
      ? parsePositiveAtoms(options.feeRateAtomsPerKCu, 'feeRateAtomsPerKCu')
      : DEFAULT_CLIENT_FEE_PARAMETERS.relayAtomsPerKcu;
  const floorAtomsPerKcu =
    options.floorAtomsPerKCu !== undefined
      ? parsePositiveAtoms(options.floorAtomsPerKCu, 'floorAtomsPerKCu')
      : relayAtomsPerKcu;
  const dustLimitAtoms =
    options.dustLimitAtoms !== undefined
      ? parsePositiveAtoms(options.dustLimitAtoms, 'dustLimitAtoms')
      : DEFAULT_CLIENT_FEE_PARAMETERS.dustLimitAtoms;
  const safetyMarginBps =
    options.safetyMarginBps !== undefined
      ? parseStrictInt(options.safetyMarginBps, 'safetyMarginBps')
      : DEFAULT_SAFETY_MARGIN_BPS;
  if (safetyMarginBps < 10_000n) {
    throw new Error(`safetyMarginBps must be at least 10000 (1.0x), received ${safetyMarginBps}.`);
  }
  const minMaxFeeAtoms =
    options.minMaxFeeAtoms !== undefined
      ? parsePositiveAtoms(options.minMaxFeeAtoms, 'minMaxFeeAtoms')
      : DEFAULT_MIN_MAX_FEE_ATOMS;

  const fundingInputs = Math.max(options.extraInputs ?? 2, 2);
  const totalOutputs = Math.max(options.outputCount ?? outputCount + 1, outputCount + 1);
  const walletInputCu = staticInvocationCu(DUMMY_KEYHASH_PROGRAM, [64, 32], fundingInputs, totalOutputs);
  const wireBytes = 16 + fundingInputs * 180 + totalOutputs * 96;

  const req = feeRequirement(
    {
      wireBytes,
      inputs: Array.from({ length: fundingInputs }, () => ({
        kind: 'spend' as const,
        scriptCosts: [walletInputCu],
      })),
      outputs: Array.from({ length: totalOutputs }, () => ({ burn: false })),
    },
    tokenOutputCount,
    {
      parameters: {
        relayAtomsPerKcu,
        floorAtomsPerKcu,
        dustLimitAtoms,
      },
    },
  );

  const margined = ceilDiv(req.requiredFeeAtoms * safetyMarginBps, 10_000n);
  return margined > minMaxFeeAtoms ? margined : minMaxFeeAtoms;
}

// ---------------------------------------------------------------------------
// Method arg & output normalization
// ---------------------------------------------------------------------------

function normalizeMethodArgs(
  artifact: ClientArtifactLike,
  methodSpec: ClientArtifactMethod,
  rawArgs: Readonly<Record<string, ContractCallArgInput>> | undefined,
  walletSignatureEncodings: readonly string[] = [],
): Record<string, ContractCallWireArgValue> {
  const argsRecord = rawArgs !== undefined ? assertRecordObject(rawArgs, `args for ${methodSpec.name}`) : {};
  const declared = new Map(methodSpec.args.map((p) => [p.name, p.type]));

  for (const key of Object.keys(argsRecord)) {
    if (!declared.has(key)) {
      throw new Error(`Unknown argument "${key}" for method "${artifact.contract}.${methodSpec.name}".`);
    }
  }

  const out: Record<string, ContractCallWireArgValue> = {};
  for (const param of methodSpec.args) {
    const hasOwn = Object.prototype.hasOwnProperty.call(argsRecord, param.name);
    const val = hasOwn ? argsRecord[param.name] : undefined;

    if (param.type === 'Signature') {
      if (val === null) {
        out[param.name] = null;
        continue;
      }
      if (val === undefined) {
        throw new Error(`Missing required Signature argument "${param.name}" (pass null for wallet signing).`);
      }
      const sigBytes = parseHexBytes(val, `arg "${param.name}" (Signature)`, 64);
      out[param.name] = sigBytes;
      continue;
    }

    if (param.encoding !== undefined) {
      if (val === null) {
        // A wallet fills a non-BIP340 signature only if it says it can and the
        // artifact says what the signature covers.
        if (param.signs !== undefined && walletSignatureEncodings.includes(param.encoding)) {
          out[param.name] = null;
          continue;
        }
        throw new Error(
          `Argument "${param.name}" (${param.encoding}) cannot be null: ` +
            (param.signs === undefined
              ? 'the artifact does not say what it signs, so no wallet can fill it.'
              : `pass the signature, or list "${param.encoding}" in walletSignatureEncodings when the wallet produces it.`),
        );
      }
      if (val === undefined) {
        throw new Error(`Missing required argument "${param.name}" (${param.type}) for "${artifact.contract}.${methodSpec.name}".`);
      }
      if (bytesBound(param.type) === undefined && !FIXED_32_TYPES.has(param.type)) {
        throw new Error(`Argument "${param.name}" declares encoding ${param.encoding} on non-byte type ${param.type}.`);
      }
      const raw = parseHexBytes(val, `arg "${param.name}" (${param.type})`, undefined, bytesBound(param.type) ?? 32);
      checkArgEncoding(param.encoding, raw, `arg "${param.name}"`);
      out[param.name] = typeof val === 'string' ? hex(raw) : raw;
      continue;
    }

    if (val === null) {
      throw new Error(`Argument "${param.name}" (${param.type}) cannot be null; only Signature parameters accept null.`);
    }
    if (val === undefined) {
      throw new Error(`Missing required argument "${param.name}" (${param.type}) for "${artifact.contract}.${methodSpec.name}".`);
    }

    if (param.type === 'Int') {
      out[param.name] = parseInt128(val, `arg "${param.name}" (Int)`, false);
      continue;
    }
    if (param.type === 'Amount') {
      out[param.name] = parseInt128(val, `arg "${param.name}" (Amount)`, true);
      continue;
    }
    if (param.type === 'Bool') {
      if (typeof val !== 'boolean') {
        throw new Error(`Argument "${param.name}" (Bool) must be a boolean.`);
      }
      out[param.name] = val;
      continue;
    }
    if (param.type === 'Bytes8') {
      const raw = parseHexBytes(val, `arg "${param.name}" (Bytes8)`, 8);
      out[param.name] = typeof val === 'string' ? hex(raw) : raw;
      continue;
    }
    if (FIXED_32_TYPES.has(param.type)) {
      const raw = parseHexBytes(val, `arg "${param.name}" (${param.type})`, 32);
      out[param.name] = typeof val === 'string' ? hex(raw) : raw;
      continue;
    }
    const bb = bytesBound(param.type);
    if (bb !== undefined) {
      const raw = parseHexBytes(val, `arg "${param.name}" (${param.type})`, undefined, bb);
      out[param.name] = typeof val === 'string' ? hex(raw) : raw;
      continue;
    }
    const sb = stringBound(param.type);
    if (sb !== undefined) {
      // Always emit UTF-8 Uint8Array so Vase's coerceCallArgs never treats String(N) as hex.
      out[param.name] = encodeTypedValueBytes(param.type, val, `arg "${param.name}"`, artifact.types);
      continue;
    }
    if (isMerkleMapType(param.type)) {
      const raw = encodeTypedValueBytes(param.type, val, `arg "${param.name}"`, artifact.types);
      out[param.name] = typeof val === 'string' ? hex(raw) : raw;
      continue;
    }
    if (parseSmallMapType(param.type) !== undefined) {
      out[param.name] = encodeTypedValueBytes(param.type, val, `arg "${param.name}"`, artifact.types);
      continue;
    }
    const desc = artifact.types?.[param.type];
    if (desc?.kind === 'enum') {
      // Validate via encodeTypedValueBytes, emit canonical tag bigint or variant bytes
      encodeTypedValueBytes(param.type, val, `arg "${param.name}"`, artifact.types);
      if (typeof val === 'string') {
        out[param.name] = BigInt(desc.variants.indexOf(val));
      } else if (typeof val === 'object' && val !== null && 'tag' in val) {
        out[param.name] = BigInt((val as { tag: number }).tag);
      } else {
        out[param.name] = parseStrictInt(val, `arg "${param.name}"`);
      }
      continue;
    }
    if (desc?.kind === 'struct') {
      out[param.name] = encodeTypedValueBytes(param.type, val, `arg "${param.name}"`, artifact.types);
      continue;
    }
    throw new Error(`Unsupported parameter type "${param.type}" for argument "${param.name}".`);
  }
  return out;
}

function resolveAddressRoot(
  address: string,
  profile: ClientCommitmentProfile,
  customDecoder?: (address: string) => string | Uint8Array,
): string {
  if (typeof address !== 'string' || address.trim().length === 0) {
    throw new Error('payToAddress must be a non-empty Lotus address string.');
  }
  if (customDecoder) {
    return normalizeHex32(customDecoder(address.trim()), 'decoded address branch root');
  }
  return decodeLotusAddressToBranchRoot(address.trim(), profile);
}

function normalizeOutputSpec(
  raw: ContractCallOutputInput,
  ctx: {
    artifact: ClientArtifactLike;
    branchRoot: string;
    profile: ClientCommitmentProfile;
    stateName?: string;
    decodeAddress?: (address: string) => string | Uint8Array;
    defaultContinueState?: Record<string, unknown>;
    label: string;
  },
): ContractCallWireOutput {
  const obj = assertRecordObject(raw, ctx.label);
  const value = parseNonNegativeAtoms(obj.value, `${ctx.label}.value`);
  const rawAsset = obj.asset ?? obj.tokenId;
  const asset =
    rawAsset !== undefined
      ? typeof rawAsset === 'string' && rawAsset.trim().length > 0
        ? rawAsset.trim()
        : (() => {
            throw new Error(`${ctx.label}.asset must be a non-empty string.`);
          })()
      : undefined;

  if ('continue' in obj && obj.continue === true) {
    const stateObj = (obj.state as Record<string, unknown> | undefined) ?? ctx.defaultContinueState;
    if (stateObj !== undefined && obj.stateRoot !== undefined) {
      throw new Error(`${ctx.label} cannot specify both state and stateRoot.`);
    }
    const stateRoot =
      stateObj !== undefined
        ? hashContractState(ctx.artifact, stateObj, {
            commitmentProfile: ctx.profile,
            stateName: ctx.stateName,
          })
        : obj.stateRoot !== undefined
          ? normalizeHex32(obj.stateRoot, `${ctx.label}.stateRoot`)
          : undefined;
    return {
      value,
      branches: [ctx.branchRoot],
      paths: [[0]],
      ...(asset !== undefined ? { asset } : {}),
      ...(stateRoot !== undefined ? { stateRoot } : {}),
    };
  }

  if ('payToRoot' in obj && obj.payToRoot !== undefined) {
    const rootHex = normalizeHex32(obj.payToRoot, `${ctx.label}.payToRoot`);
    return {
      value,
      branches: [rootHex],
      paths: [[0]],
      ...(asset !== undefined ? { asset } : {}),
    };
  }

  if ('payToAddress' in obj && obj.payToAddress !== undefined) {
    const rootHex = resolveAddressRoot(obj.payToAddress as string, ctx.profile, ctx.decodeAddress);
    return {
      value,
      branches: [rootHex],
      paths: [[0]],
      ...(asset !== undefined ? { asset } : {}),
    };
  }

  // Raw output spec
  const burn = obj.burn === true;
  if (obj.burn !== undefined && typeof obj.burn !== 'boolean') {
    throw new Error(`${ctx.label}.burn must be a boolean.`);
  }
  if (obj.state !== undefined && obj.stateRoot !== undefined) {
    throw new Error(`${ctx.label} cannot specify both state and stateRoot.`);
  }
  const stateRoot =
    obj.state !== undefined
      ? hashContractState(ctx.artifact, obj.state as Record<string, unknown>, {
          commitmentProfile: ctx.profile,
          stateName: ctx.stateName,
        })
      : obj.stateRoot !== undefined
        ? normalizeHex32(obj.stateRoot, `${ctx.label}.stateRoot`)
        : undefined;
  if (burn && stateRoot !== undefined) {
    throw new Error(`${ctx.label}: burn output cannot carry state or stateRoot.`);
  }

  let branches: string[] | undefined;
  if (obj.branches !== undefined) {
    if (!Array.isArray(obj.branches) || obj.branches.length === 0) {
      throw new Error(`${ctx.label}.branches must be a non-empty array of 32-byte hex roots.`);
    }
    branches = obj.branches.map((b, i) => normalizeHex32(b, `${ctx.label}.branches[${i}]`));
  }
  let recipient: string | undefined;
  if (obj.recipient !== undefined) {
    if (typeof obj.recipient !== 'string' || obj.recipient.trim().length === 0) {
      throw new Error(`${ctx.label}.recipient must be a non-empty string.`);
    }
    recipient = obj.recipient.trim();
  }
  if (!branches && !recipient) {
    throw new Error(`${ctx.label} must specify continue, payToRoot, payToAddress, branches, or recipient.`);
  }

  let paths: number[][] | undefined;
  if (obj.paths !== undefined) {
    if (!Array.isArray(obj.paths)) {
      throw new Error(`${ctx.label}.paths must be an array of branch index arrays.`);
    }
    paths = obj.paths.map((path, pIdx) => {
      if (!Array.isArray(path) || path.length === 0) {
        throw new Error(`${ctx.label}.paths[${pIdx}] must be a non-empty array of branch indices.`);
      }
      return path.map((idx) => {
        if (typeof idx !== 'number' || !Number.isSafeInteger(idx) || idx < 0) {
          throw new Error(`${ctx.label}.paths[${pIdx}] contains an invalid branch index.`);
        }
        return idx;
      });
    });
  } else if (branches) {
    paths = burn ? [] : [[0]];
  }

  return {
    value,
    ...(branches !== undefined ? { branches } : {}),
    ...(paths !== undefined ? { paths } : {}),
    ...(recipient !== undefined ? { recipient } : {}),
    ...(asset !== undefined ? { asset } : {}),
    ...(stateRoot !== undefined ? { stateRoot } : {}),
    ...(burn ? { burn: true } : {}),
  };
}

function normalizeContractInput(
  raw: ContractCallSingleInput,
  ctx: {
    artifact: ClientArtifactLike;
    branchRoot: string;
    profile: ClientCommitmentProfile;
    stateName?: string;
    defaultSequence?: number;
    label: string;
  },
): ContractCallWireInput {
  const obj = assertRecordObject(raw, ctx.label);
  const prevTxid = normalizeHex32(obj.prevTxid, `${ctx.label}.prevTxid`);
  const prevIndex = parseU32(obj.prevIndex, `${ctx.label}.prevIndex`);
  const seqRaw = obj.sequence ?? ctx.defaultSequence ?? U32_MAX;
  const sequence = assertValidP01Sequence(seqRaw as number, `${ctx.label}.sequence`);

  if (obj.coin !== undefined) {
    const coinObj = assertRecordObject(obj.coin, `${ctx.label}.coin`);
    const coinValue = parseNonNegativeAtoms(coinObj.value, `${ctx.label}.coin.value`);
    const branches =
      coinObj.branches !== undefined
        ? (() => {
            if (!Array.isArray(coinObj.branches) || coinObj.branches.length === 0) {
              throw new Error(`${ctx.label}.coin.branches must be a non-empty array.`);
            }
            return coinObj.branches.map((b, i) => normalizeHex32(b, `${ctx.label}.coin.branches[${i}]`));
          })()
        : [ctx.branchRoot];
    const paths =
      coinObj.paths !== undefined
        ? (coinObj.paths as readonly (readonly number[])[]).map((p) => [...p])
        : [[0]];
    const effectiveState = (coinObj.state ?? obj.state) as Record<string, unknown> | undefined;
    const effectiveStateRootRaw = coinObj.stateRoot ?? obj.stateRoot;
    if (effectiveState !== undefined && effectiveStateRootRaw !== undefined) {
      throw new Error(`${ctx.label}.coin cannot specify both state and stateRoot.`);
    }
    const stateRoot =
      effectiveState !== undefined
        ? hashContractState(ctx.artifact, effectiveState, {
            commitmentProfile: ctx.profile,
            stateName: ctx.stateName,
          })
        : effectiveStateRootRaw !== undefined
          ? normalizeHex32(effectiveStateRootRaw, `${ctx.label}.coin.stateRoot`)
          : undefined;
    const rawAsset = coinObj.asset ?? coinObj.tokenId;
    const asset = typeof rawAsset === 'string' && rawAsset.trim().length > 0 ? rawAsset.trim() : undefined;
    return {
      prevTxid,
      prevIndex,
      sequence,
      coin: {
        value: coinValue,
        branches,
        paths,
        ...(asset !== undefined ? { asset } : {}),
        ...(stateRoot !== undefined ? { stateRoot } : {}),
        ...(coinObj.burn === true ? { burn: true } : {}),
      },
    };
  }

  if (obj.value === undefined) {
    throw new Error(`${ctx.label} must provide either coin or value.`);
  }
  const value = parseNonNegativeAtoms(obj.value, `${ctx.label}.value`);
  if (obj.state !== undefined && obj.stateRoot !== undefined) {
    throw new Error(`${ctx.label} cannot specify both state and stateRoot.`);
  }
  const stateRoot =
    obj.state !== undefined
      ? hashContractState(ctx.artifact, obj.state as Record<string, unknown>, {
          commitmentProfile: ctx.profile,
          stateName: ctx.stateName,
        })
      : obj.stateRoot !== undefined
        ? normalizeHex32(obj.stateRoot, `${ctx.label}.stateRoot`)
        : undefined;

  return {
    prevTxid,
    prevIndex,
    sequence,
    coin: {
      value,
      branches: [ctx.branchRoot],
      paths: [[0]],
      ...(stateRoot !== undefined ? { stateRoot } : {}),
    },
  };
}

function normalizeContractRead(
  raw: ContractCallReadInput,
  label: string,
): ContractCallWireRead {
  const obj = assertRecordObject(raw, label);
  const prevTxid = normalizeHex32(obj.prevTxid, `${label}.prevTxid`);
  const prevIndex = parseU32(obj.prevIndex, `${label}.prevIndex`);
  return { prevTxid, prevIndex };
}

// ---------------------------------------------------------------------------
// Pure intent builder & ContractClient factory
// ---------------------------------------------------------------------------

/**
 * Pure builder for a `MessagePort`-safe, Vase-compatible `contractCall` intent.
 */
export function buildContractCallIntent(
  rawArtifact: ClientArtifactLike,
  method: string,
  options: ContractCallBuildOptions = {},
): ContractCallIntent {
  const plainArtifact = sanitizeForMessagePort(rawArtifact);
  const { artifact, branchRoot } = assertArtifactBasics(plainArtifact);
  const profile = resolveProfile(options.commitmentProfile, artifact.commitmentProfile);

  const methodSpec = artifact.methods.find((m) => m.name === method);
  if (!methodSpec) {
    throw new Error(`Contract "${artifact.contract}" has no method "${method}".`);
  }

  if (options.input !== undefined && options.inputs !== undefined) {
    throw new Error('Specify either "input" or "inputs", not both.');
  }
  if (options.sequence !== undefined) {
    assertValidP01Sequence(options.sequence, 'sequence');
  }

  const rawInputs: readonly ContractCallSingleInput[] =
    options.inputs !== undefined
      ? options.inputs
      : options.input !== undefined
        ? [options.input]
        : [];

  const contractInputs = rawInputs.map((inp, idx) =>
    normalizeContractInput(inp, {
      artifact,
      branchRoot,
      profile,
      stateName: options.stateName,
      defaultSequence: options.sequence,
      label: `contractInputs[${idx}]`,
    }),
  );

  if (options.reads !== undefined && !Array.isArray(options.reads)) {
    throw new Error('reads must be an array.');
  }
  const reads = (options.reads ?? []).map((read, idx) =>
    normalizeContractRead(read, `reads[${idx}]`),
  );

  if (contractInputs.length + reads.length > 256) {
    throw new Error(
      `Total contract inputs (${contractInputs.length}) plus read inputs (${reads.length}) exceeds the C06 cap of 256.`,
    );
  }

  const seenOutpoints = new Set<string>();
  for (let idx = 0; idx < contractInputs.length; idx++) {
    const inp = contractInputs[idx]!;
    const key = `${inp.prevTxid}:${inp.prevIndex}`;
    if (seenOutpoints.has(key)) {
      throw new Error(`Duplicate outpoint ${key} in contractInputs[${idx}].`);
    }
    seenOutpoints.add(key);
  }
  for (let idx = 0; idx < reads.length; idx++) {
    const read = reads[idx]!;
    const key = `${read.prevTxid}:${read.prevIndex}`;
    if (seenOutpoints.has(key)) {
      throw new Error(
        `Duplicate outpoint ${key} in reads[${idx}] (outpoints must be unique across contractInputs and reads).`,
      );
    }
    seenOutpoints.add(key);
  }

  // For covenant spends (contractInputs.length > 0), validate args strictly against method schema.
  // For funding calls (contractInputs.length === 0), args may be omitted (default {}).
  const args =
    contractInputs.length > 0 || options.args !== undefined
      ? normalizeMethodArgs(artifact, methodSpec, options.args, options.walletSignatureEncodings)
      : {};

  let rawOutputs: readonly ContractCallOutputInput[];
  if (options.outputs !== undefined) {
    rawOutputs = options.outputs;
  } else if (options.value !== undefined) {
    rawOutputs = [
      {
        continue: true,
        value: options.value,
        ...(options.nextState !== undefined ? { state: options.nextState } : {}),
      },
    ];
  } else {
    throw new Error('Contract call must specify outputs (or value for a continuation output).');
  }

  if (rawOutputs.length === 0) {
    throw new Error('Contract call must specify at least one output.');
  }

  const outputs = rawOutputs.map((out, idx) =>
    normalizeOutputSpec(out, {
      artifact,
      branchRoot,
      profile,
      stateName: options.stateName,
      decodeAddress: options.decodeAddress,
      defaultContinueState: idx === 0 ? options.nextState : undefined,
      label: `outputs[${idx}]`,
    }),
  );

  const lock =
    options.lock !== undefined ? parseNonNegativeAtoms(options.lock, 'lock') : undefined;
  if (lock !== undefined) {
    const lockKind = Number(lock & 255n);
    if (lockKind > 2 || (lockKind === 0 && lock !== 0n)) {
      throw new Error('Invalid P01 lock encoding.');
    }
  }

  const tokenOutputCount = outputs.filter((o) => Boolean(o.asset)).length;
  const defaultExtraInputs = Math.min(2, Math.max(0, 256 - Math.max(contractInputs.length, 1) - reads.length));
  const maxFeeAtoms =
    options.maxFeeAtoms !== undefined
      ? parsePositiveAtoms(options.maxFeeAtoms, 'maxFeeAtoms')
      : estimateContractCallMaxFee(artifact, method, {
          feeRateAtomsPerKCu: options.feeRateAtomsPerKCu,
          floorAtomsPerKCu: options.floorAtomsPerKCu,
          dustLimitAtoms: options.dustLimitAtoms,
          safetyMarginBps: options.safetyMarginBps,
          minMaxFeeAtoms: options.minMaxFeeAtoms,
          extraInputs: options.extraInputs ?? defaultExtraInputs,
          readCount: reads.length,
          outputCount: options.outputCount ?? Math.max(outputs.length + 1, 3),
          tokenOutputCount,
        }).maxFeeAtoms;

  const intent: ContractCallIntent = {
    kind: 'contractCall',
    ...(options.caip2 !== undefined ? { caip2: options.caip2 } : {}),
    artifact: plainArtifact as unknown as Record<string, unknown>,
    method,
    args,
    contractInputs,
    ...(reads.length > 0 ? { reads } : {}),
    outputs,
    ...(lock !== undefined ? { lock } : {}),
    maxFeeAtoms,
    ...(options.memo !== undefined ? { memo: options.memo } : {}),
    ...(options.orderId !== undefined ? { orderId: options.orderId } : {}),
    ...(options.expiresAt !== undefined ? { expiresAt: options.expiresAt } : {}),
    broadcast: options.broadcast !== false,
  };

  return sanitizeForMessagePort(intent);
}

/**
 * Create a typed, `MessagePort`-safe contract client bound to a compiled
 * `lotus/contract-artifact/2` artifact.
 */
export function createContractClient(
  rawArtifact: ClientArtifactLike,
  options: ContractClientOptions = {},
): ContractClient {
  const plainArtifact = sanitizeForMessagePort(rawArtifact);
  const { artifact, branchRoot } = assertArtifactBasics(plainArtifact);
  const commitmentProfile = resolveProfile(options.commitmentProfile, artifact.commitmentProfile);

  const schemas = resolveArtifactStateSchemas(artifact);
  const stateSchema: ClientStateSchema | undefined =
    options.stateName !== undefined
      ? selectStateSchema(artifact, options.stateName)
      : schemas.length === 1
        ? schemas[0]
        : undefined;

  const baseFeeOpts: EstimateMaxFeeOptions = {
    feeRateAtomsPerKCu: options.feeRateAtomsPerKCu,
    floorAtomsPerKCu: options.floorAtomsPerKCu,
    dustLimitAtoms: options.dustLimitAtoms,
    safetyMarginBps: options.safetyMarginBps,
    minMaxFeeAtoms: options.minMaxFeeAtoms,
    extraInputs: options.extraInputs,
    readCount: options.readCount,
    outputCount: options.outputCount,
    tokenOutputCount: options.tokenOutputCount,
  };

  return {
    contract: artifact.contract,
    branchRoot,
    commitmentProfile,
    artifact: plainArtifact as unknown as Record<string, unknown>,
    stateSchema,

    encodeState(stateObj, opts) {
      return encodeContractStateFields(artifact, stateObj, {
        stateName: opts?.stateName ?? options.stateName,
      });
    },

    hashState(stateObj, opts) {
      return hashContractState(artifact, stateObj, {
        commitmentProfile: opts?.commitmentProfile ?? commitmentProfile,
        stateName: opts?.stateName ?? options.stateName,
      });
    },

    estimateMaxFee(method, opts) {
      return estimateContractCallMaxFee(artifact, method, {
        ...baseFeeOpts,
        ...opts,
      });
    },

    fund(fundOpts) {
      const methodName = fundOpts.method ?? artifact.methods[0]!.name;
      if (!artifact.methods.some((m) => m.name === methodName)) {
        throw new Error(`Contract "${artifact.contract}" has no method "${methodName}".`);
      }
      const primaryOutput: ContractCallOutputInput = {
        continue: true,
        value: fundOpts.value,
        ...(fundOpts.state !== undefined ? { state: fundOpts.state } : {}),
        ...(fundOpts.stateRoot !== undefined ? { stateRoot: fundOpts.stateRoot } : {}),
        ...(fundOpts.asset !== undefined ? { asset: fundOpts.asset } : {}),
        ...(fundOpts.tokenId !== undefined ? { tokenId: fundOpts.tokenId } : {}),
      };
      const allOutputs: ContractCallOutputInput[] = [
        primaryOutput,
        ...(fundOpts.outputs ?? []),
      ];
      const tokenOutputCount = allOutputs.filter((o) => Boolean('asset' in o ? o.asset : undefined) || Boolean('tokenId' in o ? o.tokenId : undefined)).length;
      const maxFeeAtoms =
        fundOpts.maxFeeAtoms !== undefined
          ? parsePositiveAtoms(fundOpts.maxFeeAtoms, 'maxFeeAtoms')
          : estimateFundMaxFee(allOutputs.length, tokenOutputCount, baseFeeOpts);
      return buildContractCallIntent(artifact, methodName, {
        ...baseFeeOpts,
        caip2: fundOpts.caip2 ?? options.caip2,
        commitmentProfile,
        stateName: options.stateName,
        decodeAddress: options.decodeAddress,
        inputs: [],
        outputs: allOutputs,
        lock: fundOpts.lock,
        maxFeeAtoms,
        memo: fundOpts.memo,
        orderId: fundOpts.orderId,
        expiresAt: fundOpts.expiresAt,
        broadcast: fundOpts.broadcast,
      });
    },

    call(method, callOpts = {}) {
      return buildContractCallIntent(artifact, method, {
        ...baseFeeOpts,
        ...callOpts,
        caip2: callOpts.caip2 ?? options.caip2,
        commitmentProfile,
        stateName: callOpts.stateName ?? options.stateName,
        decodeAddress: options.decodeAddress,
      });
    },

    allowance(allowanceOpts) {
      if (!Array.isArray(allowanceOpts.methods) || allowanceOpts.methods.length === 0) {
        throw new Error('allowance.methods must be a non-empty array of contract method names.');
      }
      const allowedMethods: string[] = [];
      const seen = new Set<string>();
      for (const m of allowanceOpts.methods) {
        if (typeof m !== 'string' || !artifact.methods.some((spec) => spec.name === m)) {
          throw new Error(`Contract "${artifact.contract}" has no method "${String(m)}".`);
        }
        if (!seen.has(m)) {
          seen.add(m);
          allowedMethods.push(m);
        }
      }

      const feeMultiplier =
        allowanceOpts.feeMultiplier !== undefined
          ? parseStrictInt(allowanceOpts.feeMultiplier, 'feeMultiplier')
          : 1n;
      if (feeMultiplier <= 0n) {
        throw new Error('allowance.feeMultiplier must be positive.');
      }

      let worstCaseFee = 0n;
      for (const m of allowedMethods) {
        const est = estimateContractCallMaxFee(artifact, m, baseFeeOpts).maxFeeAtoms;
        if (est > worstCaseFee) worstCaseFee = est;
      }
      const feeBudget = worstCaseFee * feeMultiplier;
      const entryValueAtoms =
        allowanceOpts.entryValueAtoms !== undefined
          ? parseNonNegativeAtoms(allowanceOpts.entryValueAtoms, 'entryValueAtoms')
          : 0n;

      const maxPerTxAtoms =
        allowanceOpts.maxPerTxAtoms !== undefined
          ? parsePositiveAtoms(allowanceOpts.maxPerTxAtoms, 'maxPerTxAtoms')
          : entryValueAtoms + feeBudget;

      const maxEntries =
        allowanceOpts.maxEntries !== undefined
          ? parsePositiveAtoms(allowanceOpts.maxEntries, 'maxEntries')
          : 10n;

      const maxTotalAtoms =
        allowanceOpts.maxTotalAtoms !== undefined
          ? parsePositiveAtoms(allowanceOpts.maxTotalAtoms, 'maxTotalAtoms')
          : maxPerTxAtoms * maxEntries;

      if (maxPerTxAtoms > maxTotalAtoms) {
        throw new Error(`allowance.maxPerTxAtoms (${maxPerTxAtoms}) cannot exceed maxTotalAtoms (${maxTotalAtoms}).`);
      }

      let label: string | undefined;
      if (allowanceOpts.label !== undefined) {
        if (
          typeof allowanceOpts.label !== 'string' ||
          allowanceOpts.label.trim().length === 0 ||
          allowanceOpts.label.length > 80 ||
          FORBIDDEN_LABEL_RE.test(allowanceOpts.label)
        ) {
          throw new Error('allowance.label must be a single-line string of 1..80 characters.');
        }
        label = allowanceOpts.label.trim();
      }

      const caip2 = allowanceOpts.caip2 ?? options.caip2;
      const payload: ContractAllowancePayload = {
        ...(caip2 !== undefined ? { caip2 } : {}),
        allowedKinds: ['contractCall'],
        allowedBranchRoots: [branchRoot],
        allowedMethods,
        maxPerTxAtoms,
        maxTotalAtoms,
        ...(label !== undefined ? { label } : {}),
        ...(allowanceOpts.expiresAt !== undefined ? { expiresAt: allowanceOpts.expiresAt } : {}),
      };
      return sanitizeForMessagePort(payload);
    },
  };
}
