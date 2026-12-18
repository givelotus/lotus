/**
 * P05 static VM charge of one invocation: the reference's size pass
 * (tools/lotus-v2-reference, vm_cost.static_size_cost) under the approved opcode
 * schedule, plus 1 cu per script byte. The pass tracks an upper bound on every
 * stack item's size and charges each instruction from its operand and result
 * bounds; loops multiply their body by the static bound, and a conditional charges
 * its dearer arm. Anything the pass cannot follow charges at MAX_ELEMENT_BYTES.
 */

import { MAX_SCRIPT_BYTES } from './limits.js';
import {
  WOTS_PK_FALLBACK_CU,
  decodeTweakMerkleParams,
  decodeWotsPkParams,
  tweakMerkleFallbackCu,
  tweakMerkleStaticCu,
  wotsPkStaticCu,
} from './pq-hash.js';

const LIMIT = 8192; // MAX_ELEMENT_BYTES
const MAX_STACK_ITEMS = 1000;
const MIN_NUMERIC = 16, MAX_NUMERIC = 1024, MAX_MUL = 2048;
const STRUCTURAL_BYTE = 1n;
const ENFORCE_PER_OUTPUT = 1n;
// By selector: BIP340, P-256 ECDSA, strict Ed25519, secp256k1 ECDSA,
// ML-DSA-44, ML-DSA-65, ML-DSA-87. The VERIFY forms are deferred (BIP340 and Ed25519
// in a batch, ECDSA in parallel) and priced for a batch of one, the
// costliest a charge can be checked in (benchmark build 9439 on c2d-highcpu-32;
// lotusd vm_cost.inc); ML-DSA is checked inline and costs the same in both forms.
const CHECKDATASIG_PRICES = [320, 870, 49_400, 330, 730, 1_150, 2_000];
const CHECKDATASIGVERIFY_PRICES = [320, 870, 41_000, 330, 730, 1_150, 2_000];
const MERKLE_STEP_PRICES = [2, 2, 2, 4];
const SIGNATURE_PRICE = 320;
const VERIFY_SIGNATURE_PRICE = 320;
const MAX_CHECKMULTISIG_KEYS = 64;
// BLS_G1_MSM and BLS_PAIRING_CHECK: base + per term or pair, the count read
// from the constant just before the opcode, else the most it takes.
const BLS_PRICES: Record<number, readonly [base: number, each: number, cap: number]> = {
  0xf7: [300, 1_300, 64],
  0xf8: [3_600, 2_600, 16],
};
// Linear depth surcharge for ROLL (0x7e) under approved pricing: floor(depth / 32).
function rollDepthCost(depth: number): bigint {
  return BigInt(Math.floor(depth / 32));
}
// SHRINCS (BIP 363) in CHECKDATASIG(VERIFY) / CHECKDATAMULTISIG(VERIFY) as
// algorithms 7 (either), 8 (stateful only), and 9 (stateless only), with empty
// context: one price for both plain and VERIFY forms; lotusd vm_cost.inc.
const SHRINCS_STATELESS = 8_000, SHRINCS_STATEFUL = 800, SHRINCS_LEVEL = 2, SHRINCS_MESSAGE_PER_KIB = 5;
const SHRINCS_SL_SIGNATURE = 5777;
/**
 * The static charge of a SHRINCS signature check (algorithms 7, 8, 9) from the
 * signature and message bounds and the constant algorithm just before the
 * opcode: the stateless price when algorithm is 7 or 9 and the signature can
 * be 5,777 bytes, otherwise a stateful price per authentication-path level
 * the signature's bound allows; plus the message's hashing.
 */
export function shrincsCu(algorithm: number | undefined, sig: number, msg: number): bigint {
  const levels = Math.min(255, sig >= 532 ? Math.floor((sig - 532) / 16) : 0);
  const verify = algorithm !== 8 && sig >= SHRINCS_SL_SIGNATURE ? SHRINCS_STATELESS : SHRINCS_STATEFUL + SHRINCS_LEVEL * levels;
  return BigInt(verify + Math.ceil((SHRINCS_MESSAGE_PER_KIB * msg) / 1024));
}

type Formula = readonly [base: number, operandKib: number, resultKib: number] | number;
/** The reference's recommended_opcodes(), DEFAULT_OP and signature charges. */
const COSTS: Record<number, Formula> = (() => {
  const ops: Record<number, Formula> = {};
  for (const op of [0x98, 0x99, 0x9a, 0x9b, 0x9e, 0x9f, 0xad, 0xae]) ops[op] = [2, 20, 20];
  for (const op of [0x9c, 0x9d, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xab, 0xac, 0xaf]) ops[op] = [2, 25, 1];
  Object.assign(ops, {
    0xeb: [2, 0, 0], 0x88: [1, 0, 1], 0x8a: [2, 25, 4], 0x8b: [2, 17, 17], 0x94: [1, 11, 1], 0x95: [1, 0, 1], 0x96: [1, 0, 1], 0x97: [1, 6, 0], 0xa0: [2, 7, 7],
    0xa1: [2, 24, 24], 0xa2: [2, 24, 24], 0xa3: [2, 25, 25], 0xb0: [2, 9, 9], 0xb1: [2, 9, 9], 0xb2: [2, 8, 8],
    0xb3: [3, 175, 1], 0xb4: [4, 34, 1], 0xb5: [4, 0, 0], 0xb6: [3, 0, 0], 0x83: [3, 3, 1], 0x84: [3, 16, 0], 0xf9: [3, 3, 1], 0xfa: [3, 4, 1], 0xb7: [3, 16, 0], 0xb8: [3, 5, 0], 0xb9: [4, 5, 0], 0xba: [2, 11, 0], 0xbe: [2, 14, 0],
    0xbf: [3, 0, 0], 0xc2: [4, 0, 1], 0xc3: [2, 11, 0], 0xc7: 515,
    0xbb: SIGNATURE_PRICE, 0xbc: VERIFY_SIGNATURE_PRICE, // CHECKSIG, CHECKSIGVERIFY
    // CHECKMULTISIG(VERIFY), for each of its m signatures
    0xc4: SIGNATURE_PRICE, 0xc5: VERIFY_SIGNATURE_PRICE,
    // CHECKDATAMULTISIG(VERIFY): priced by algorithm and count in operationCu.
    0xfd: CHECKDATASIG_PRICES[2]!, 0xfe: CHECKDATASIGVERIFY_PRICES[2]!,
  });
  return ops;
})();
function charge(op: number, operands: number[], results: number[]): bigint {
  const f = COSTS[op] ?? [1, 1, 1];
  if (typeof f === 'number') return BigInt(f);
  const sized = f[1] * operands.reduce((a, b) => a + b, 0) + f[2] * results.reduce((a, b) => a + b, 0);
  return BigInt(f[0] + Math.ceil(sized / 1024));
}

type Ins = { op: number; data?: Uint8Array };
type Node = Ins | { cond: number; then: Node[]; otherwise: Node[]; hasElse: boolean } | { loop: Node[] };
// Unassigned one-byte opcodes. All EXT2 selectors also succeed automatically.
const SUCCESS = new Set([0x5e, 0x5f, 0x67, 0x68, 0x6e, 0x6f, 0x82, 0x87, 0xfb, 0xfc]);
function decode(script: Uint8Array): Node[] | undefined {
  if (script.length > MAX_SCRIPT_BYTES) throw new Error('script exceeds explicit bound');
  const list: Ins[] = [];
  for (let i = 0; i < script.length;) {
    const op = script[i++]!;
    if (op === 0xff) {
      if (i === script.length) throw new Error('truncated EXT2');
      return undefined;
    }
    if (op === 0x6c) throw new Error('EMITLOG is invalid on-chain');
    if (SUCCESS.has(op)) return undefined;
    if (op >= 1 && op <= 0x4c) {
      let n = op;
      if (op === 0x4c) {
        if (i === script.length) throw new Error('truncated PUSHDATA');
        n = script[i++]!;
        if (n === 0xfd) {
          if (i + 2 > script.length) throw new Error('truncated CompactSize');
          n = script[i]! | (script[i + 1]! << 8); i += 2;
          if (n < 0xfd) throw new Error('nonminimal CompactSize');
        } else if (n >= 0xfe || (n > 0 && n <= 75)) throw new Error('invalid PUSHDATA length');
      }
      if (n > LIMIT || i + n > script.length) throw new Error('invalid push size');
      list.push({ op, data: script.subarray(i, i + n) }); i += n; continue;
    }
    list.push({ op });
  }
  let cursor = 0;
  const sequence = (stops: number[], depth = 0, loops = 0): { nodes: Node[]; end?: number } => {
    if (depth > 64) throw new Error('AST depth exceeded');
    if (loops > 2) throw new Error('loop nesting exceeds two');
    const nodes: Node[] = [];
    while (cursor < list.length) {
      const ins = list[cursor++]!;
      if (ins.op === 0x63 || ins.op === 0x64 || ins.op === 0x6a) {
        if (!stops.includes(ins.op)) throw new Error('unmatched structure delimiter');
        return { nodes, end: ins.op };
      }
      if (ins.op === 0x61 || ins.op === 0x62) {
        const then = sequence([0x63, 0x64], depth + 1, loops);
        let otherwise: Node[] = [], end = then.end;
        if (end === 0x63) { const e = sequence([0x64], depth + 1, loops); otherwise = e.nodes; end = e.end; }
        if (end !== 0x64) throw new Error('unclosed IF');
        nodes.push({ cond: ins.op, then: then.nodes, otherwise, hasElse: then.end === 0x63 });
      } else if (ins.op === 0x69) {
        const body = sequence([0x6a], depth + 1, loops + 1);
        if (body.end !== 0x6a) throw new Error('unclosed ENUMERATE');
        nodes.push({ loop: body.nodes });
      } else nodes.push(ins);
    }
    return { nodes };
  };
  return sequence([]).nodes;
}
/** Bit length of a constant MODEXP exponent (negative counts as 0), or undefined. */
function literalBits(ins: Ins | undefined): number | undefined {
  if (!ins) return undefined;
  if (ins.data) {
    if (ins.data.length !== 16) return undefined;
    let n = 0n;
    for (let i = 15; i >= 0; i--) n = (n << 8n) | BigInt(ins.data[i]!);
    return n >= 1n << 127n ? 0 : n.toString(2).length - (n === 0n ? 1 : 0);
  }
  const v = literal(ins);
  return v === undefined ? undefined : v <= 0 ? 0 : Math.floor(Math.log2(v)) + 1;
}
/** The limb surcharge MULMOD (83), MODEXP (f9) and MODINV (fa) add to their operands. */
export function modularSurcharge(op: number, a: number, m: number, bits = 0, b = 0): number {
  const lim = (n: number) => Math.max(1, Math.floor((Math.min(n, 1024) + 15) / 16));
  const la = lim(a), lm = lim(m);
  // Quotient limbs of dividing an lx-limb operand by m. MODEXP's base pays
  // for all its limbs: the price cannot see how much of m's width its value fills.
  const q = (lx: number) => (lx >= lm ? lx - lm + 1 : 1);
  if (op === 0x83) { const lb = lim(b); return (la * lb + (la + lb) * lm + 16 * (q(la) + q(lb)) + 80 * lm) * 16; }
  if (op === 0xf9) return (la * lm + 16 * la + 80 * lm + bits * (96 + 8 * lm * lm)) * 16;
  return (la * lm + 4800 * lm + 320 * lm * lm) * 16;
}
function literal(ins: Ins | undefined): number | undefined {
  if (!ins) return undefined;
  if (ins.data) {
    if (ins.data.length !== 16) return undefined;
    let n = 0n;
    for (let i = 15; i >= 0; i--) n = (n << 8n) | BigInt(ins.data[i]!);
    if (n >= 1n << 127n) n -= 1n << 128n;
    return n >= -(1n << 52n) && n <= 1n << 52n ? Number(n) : (n < 0n ? -Infinity : Infinity);
  }
  if (ins.op === 0) return 0;
  if (ins.op === 0x4d) return -1;
  if (ins.op >= 0x4e && ins.op <= 0x5d) return ins.op - 0x4d;
  return undefined;
}
/**
 * CHECKMULTISIG's counts [m, n], when they are constants pushed by the two
 * instructions just before the opcode with 1 <= m <= n <= 64. Counts the pass
 * cannot read are charged for 64 signatures.
 */
function multisigCounts(previous: Ins | undefined, before: Ins | undefined): [number, number] | undefined {
  const n = literal(previous), m = literal(before);
  if (n === undefined || m === undefined) return undefined;
  return m >= 1 && m <= n && n <= MAX_CHECKMULTISIG_KEYS ? [m, n] : undefined;
}
/**
 * CHECKDATAMULTISIG's counts [m, n]: `<m> <n> <algorithm> fd`, read only when
 * the algorithm is a constant too, so that the two instructions before it are
 * the counts (CHECKMULTISIG's rule applied to them).
 */
function dataMultisigCounts(previous: Ins | undefined, before: Ins | undefined,
  earlier: Ins | undefined): [number, number] | undefined {
  return literal(previous) === undefined ? undefined : multisigCounts(before, earlier);
}
const cs = (n: number) => (n < 253 ? 1 : n <= 0xffff ? 3 : n <= 0xffffffff ? 5 : 9);

const MAX_OUTPUT_BRANCHES = 4, MAX_OUTPUT_PATHS = 6;
/**
 * How many stack operands ENFORCEOUTPUT pops besides its claim and template,
 * for template bytes the node's ParseOutputTemplate accepts: a FROM_STACK
 * value, one root per branch_stack_mask bit, a stack state root and a stack
 * output index. Undefined for a malformed template.
 */
function templateStackOperands(t: Uint8Array): number | undefined {
  let at = 0;
  const le = (width: number): number | undefined => {
    if (t.length - at < width) return undefined;
    let v = 0;
    for (let i = width - 1; i >= 0; i--) v = v * 256 + t[at + i]!;
    at += width;
    return v;
  };
  const skip = (width: number) => { if (t.length - at < width) return false; at += width; return true; };
  // Shortest-form CompactSize no larger than `cap`.
  const compact = (cap: number): number | undefined => {
    const lead = le(1);
    if (lead === undefined) return undefined;
    if (lead < 253) return lead <= cap ? lead : undefined;
    const width = lead === 253 ? 2 : lead === 254 ? 4 : 8;
    const v = le(width);
    if (v === undefined || v < (width === 2 ? 253 : width === 4 ? 0x10000 : 0x100000000)) return undefined;
    return v <= cap ? v : undefined;
  };
  const flags = le(1);
  if (flags === undefined) return undefined;
  const valueMode = flags & 3, tokenMode = (flags >> 2) & 3, pathsMode = (flags >> 4) & 3, burn = (flags & 0x40) !== 0;
  if (pathsMode === 3) return undefined;
  if ((valueMode === 1 || valueMode === 2) && !skip(8)) return undefined;
  if (tokenMode === 2 && !skip(32)) return undefined;
  const count = le(1), mask = le(2), stackMask = le(2), stateMode = le(1), outputMode = le(1);
  if (count === undefined || mask === undefined || stackMask === undefined || stateMode === undefined || outputMode === undefined) return undefined;
  if (count > MAX_OUTPUT_BRANCHES || stateMode > 2 || outputMode > 2 || (mask & stackMask)) return undefined;
  if (count && (mask | stackMask) >> count) return undefined;
  const popcount = (m: number) => { let n = 0; for (; m; m &= m - 1) n++; return n; };
  if (stateMode === 1) {
    if (t.length - at < 32 || t.subarray(at, at + 32).every(b => b === 0)) return undefined;
    at += 32;
  }
  if (outputMode === 1 && !skip(2)) return undefined;
  if (!skip(32 * popcount(mask))) return undefined;
  let paths = 0;
  if (pathsMode === 1) {
    const pathCount = compact(MAX_OUTPUT_PATHS);
    if (pathCount === undefined) return undefined;
    paths = pathCount;
    for (let p = 0; p < pathCount; p++) {
      const length = compact(MAX_OUTPUT_BRANCHES);
      if (length === undefined) return undefined;
      for (let i = 0; i < length; i++) if (compact(MAX_OUTPUT_BRANCHES - 1) === undefined) return undefined;
    }
  }
  if (at !== t.length) return undefined;
  if (burn && (pathsMode === 2 || (pathsMode === 1 && paths > 0))) return undefined;
  return (valueMode === 3 ? 1 : 0) + popcount(stackMask) + (stateMode === 2 ? 1 : 0) + (outputMode === 2 ? 1 : 0);
}

const NUMERIC = new Set([0x78, 0x8b, 0x8c, ...range(0x98, 0xb5), 0xc8, 0xc9, 0xca, 0xcb, 0xcc, 0xcd,
  0xd0, 0xd1, 0xd3, 0xd4, 0xd5, 0xd6, 0xd8, 0xda, 0xde, 0xe0, 0xe1, 0xe3, 0xe5, 0xe8, 0xe9, 0xea, 0xf1, 0xf5, 0xf6, 0x85]);
const HASHES = new Set([0x84, ...range(0xb7, 0xbb), 0xbe, 0xbf, 0xc0, 0xc1, 0xc2, 0xc7, 0xce, 0xcf, 0xd2, 0xd7, 0xd9, 0xe2, 0xe4, 0xee, 0xef, 0xf2]);
const FIELD_READS = new Set([0xdb, 0xdc, 0xe6, 0xe7, 0xf0]);
// READCOIN fields that push a number, and those that push a 32-byte hash.
const READCOIN_NUMBER_FIELDS = new Set([0, 1, 4, 9, 12]);
const READCOIN_HASH_FIELDS = new Set([2, 3, 5, 6, 7, 8, 11]);
function range(a: number, b: number): number[] { return Array.from({ length: b - a }, (_, i) => a + i); }

type State = { main: number[]; alt: number[] } | null; // null: unknown
type Charge = { cost: bigint; state: State | undefined; exits: Map<number, State>; worst: bigint };
const UNKNOWN: State = null;
function merge(a: State | undefined, b: State | undefined): State | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  if (a === null || b === null || a.main.length !== b.main.length || a.alt.length !== b.alt.length) return UNKNOWN;
  return { main: a.main.map((x, i) => Math.max(x, b.main[i]!)), alt: a.alt.map((x, i) => Math.max(x, b.alt[i]!)) };
}
const sameHeight = (a: State | undefined, b: State | undefined) =>
  !!a && !!b && a.main.length === b.main.length && a.alt.length === b.alt.length;

/** Serialized sizes the field reads push (UTXOPATH, UTXOOUTPUT, OUTPUTPATH, OUTPUTRECORD). */
export type FieldSizes = Partial<Record<0xdb | 0xdc | 0xe6 | 0xe7, number[]>>;

export function staticInvocationCu(script: Uint8Array, initialSizes: number[], inputCount: number, outputCount: number,
  fields: FieldSizes = {}): bigint {
  const ast = decode(script);
  if (ast === undefined) return STRUCTURAL_BYTE * BigInt(script.length);
  const fieldSize = (op: number) => (fields as Record<number, number[] | undefined>)[op];
  const scan = (op: number) => (op === 0xeb ? ENFORCE_PER_OUTPUT * BigInt(outputCount) : 0n);
  const selectorPrice = (prices: readonly number[], previous: Ins | undefined): bigint =>
    BigInt(prices[literal(previous) ?? -1] ?? Math.max(...prices));
  const operationCu = (op: number, operands: number[], results: number[], previous: Ins | undefined,
    proofBound?: number, before?: Ins, earlier?: Ins): bigint => {
    if (op === 0xb5) {
      const lit = literal(previous);
      const params = lit !== undefined && Number.isSafeInteger(lit) ? decodeWotsPkParams(BigInt(lit)) : undefined;
      return params ? wotsPkStaticCu(params) : WOTS_PK_FALLBACK_CU;
    }
    if (op === 0xb6) {
      const lit = literal(previous);
      const params = lit !== undefined && Number.isSafeInteger(lit) ? decodeTweakMerkleParams(BigInt(lit)) : undefined;
      const pb = proofBound ?? LIMIT;
      return params ? tweakMerkleStaticCu(params, pb) : tweakMerkleFallbackCu(pb);
    }
    if (op === 0xbd || op === 0xc6) {
      const alg = literal(previous);
      if (alg === 7 || alg === 8 || alg === 9) {
        // Operands in pop order: algorithm, key, message, signature.
        return shrincsCu(alg, operands[3] ?? LIMIT, operands[2] ?? LIMIT);
      }
      return selectorPrice(op === 0xbd ? CHECKDATASIG_PRICES : CHECKDATASIGVERIFY_PRICES, previous);
    }
    if (op === 0xc4 || op === 0xc5) {
      return BigInt(op === 0xc4 ? SIGNATURE_PRICE : VERIFY_SIGNATURE_PRICE) *
        BigInt(multisigCounts(previous, before)?.[0] ?? MAX_CHECKMULTISIG_KEYS);
    }
    // CHECKDATAMULTISIG(VERIFY): CHECKDATASIG(VERIFY)'s price for the
    // algorithm, once for each of the m signatures (64 when m is not read).
    if (op === 0xfd || op === 0xfe) {
      const alg = literal(previous);
      const repeats = dataMultisigCounts(previous, before, earlier)?.[0] ?? MAX_CHECKMULTISIG_KEYS;
      if (alg === 7 || alg === 8 || alg === 9) {
        // Operands in pop order: alg, n, m, key_n..key_1, msg, sig_m..sig_1, bitfield.
        let msgBound = LIMIT;
        let sigBound = LIMIT;
        if (operands.length >= repeats + 5) {
          msgBound = operands[operands.length - 2 - repeats]!;
          sigBound = 0;
          for (let i = operands.length - 1 - repeats; i < operands.length - 1; i++) {
            sigBound = Math.max(sigBound, operands[i]!);
          }
        }
        return shrincsCu(alg, sigBound, msgBound) * BigInt(repeats);
      }
      return selectorPrice(op === 0xfd ? CHECKDATASIG_PRICES : CHECKDATASIGVERIFY_PRICES, previous) *
        BigInt(repeats);
    }
    const bls = BLS_PRICES[op];
    if (bls) {
      const k = literal(previous);
      return BigInt(bls[0] + bls[1] * (k !== undefined && k >= 1 && k <= bls[2] ? k : bls[2]));
    }
    if (op === 0xc0 || op === 0xc1) {
      const cap = op === 0xc0 ? 64 : 256;
      const steps = Math.min(cap, Math.floor((proofBound ?? LIMIT) / 32));
      return 3n + selectorPrice(MERKLE_STEP_PRICES, previous) * BigInt(steps);
    }
    return charge(op, operands, results) + scan(op);
  };
  const worst = (op: number, previous?: Ins, before?: Ins, earlier?: Ins): bigint => {
    let ops: number[] = Array(6).fill(LIMIT);
    if (op === 0xeb) ops = Array(21).fill(LIMIT);
    if (op === 0xc3) ops = [...Array(65).fill(LIMIT), cs(64) + 64 * cs(LIMIT)];
    if ([0xa0, 0xa1, 0xa2, 0xb2, 0xb3, 0xb4].includes(op)) {
      const limbs = Math.max(1, Math.floor((Math.min(LIMIT, 1024) + 15) / 16)), quad = limbs * limbs;
      if (quad > 1) ops = [...ops, (quad - 1) * 16];
    }
    if (op === 0x83 || op === 0xf9 || op === 0xfa) ops = [...ops, modularSurcharge(op, LIMIT, LIMIT, 8 * Math.min(LIMIT, 1024), LIMIT)];
    return operationCu(op, ops, Array(4).fill(LIMIT), previous, undefined, before, earlier) +
      (op === 0x7e ? rollDepthCost(MAX_STACK_ITEMS) : 0n);
  };
  const clamp = (n: number) => Math.min(Math.max(n, MIN_NUMERIC), MAX_NUMERIC);
  const limbs = (n: number) => Math.max(1, Math.floor((Math.min(n, MAX_NUMERIC) + 15) / 16));

  const transfer = (ins: Ins, state: State, previous: Ins | undefined, before: Ins | undefined,
    earlier: Ins | undefined): [State, bigint] => {
    const op = ins.op;
    if (state === null) return [UNKNOWN, worst(op, previous, before, earlier)];
    const main = [...state.main], alt = [...state.alt], operands: number[] = [], result: number[] = [];
    let proofBound: number | undefined;
    let rollDepth = 0;
    class Under extends Error {}
    const pop = () => { if (!main.length) throw new Under(); const s = main.pop()!; operands.push(s); return s; };
    const push = (s: number) => { const v = Math.min(s, LIMIT); main.push(v); result.push(v); };
    const need = (n: number) => { if (main.length < n) throw new Under(); };
    try {
      if (ins.data) push(ins.data.length);
      else if (op === 0 || (op >= 0x4d && op <= 0x5d)) push(16);
      else if (op === 0x60 || op === 0x66) { /* nothing */ }
      else if (op === 0x70) alt.push(pop());
      else if (op === 0x71) { if (!alt.length) throw new Under(); const s = alt.pop()!; operands.push(s); push(s); }
      else if (op === 0x72) { pop(); pop(); }
      else if (op === 0x73 || op === 0x74 || op === 0x75) {
        const [count, offset] = op === 0x73 ? [2, 2] : op === 0x74 ? [3, 3] : [2, 4];
        need(offset);
        for (const s of main.slice(main.length - offset, main.length - offset + count)) push(s);
      } else if (op === 0x76 || op === 0x77) {
        const count = op === 0x76 ? 6 : 4; need(count);
        const tail = main.slice(-count); operands.push(...tail);
        main.splice(main.length - count, count, ...tail.slice(2), ...tail.slice(0, 2));
      } else if (op === 0x78) push(16);
      else if (op === 0x79) pop();
      else if (op === 0x7a) { need(1); operands.push(main.at(-1)!); push(main.at(-1)!); }
      else if (op === 0x7b) { need(2); operands.push(main.splice(-2, 1)[0]!); }
      else if (op === 0x7c) { need(2); operands.push(main.at(-2)!); push(main.at(-2)!); }
      else if (op === 0x7d || op === 0x7e) {
        pop();
        const index = literal(previous);
        if (index !== undefined && index >= 0 && index < main.length) {
          rollDepth = index;
          const chosen = main[main.length - 1 - index]!; operands.push(chosen);
          if (op === 0x7d) push(chosen); else push(main.splice(main.length - 1 - index, 1)[0]!);
        } else {
          rollDepth = main.length ? main.length - 1 : 0;
          const largest = main.length ? Math.max(...main) : LIMIT; operands.push(largest);
          if (op === 0x7d) push(largest); else main.fill(largest);
        }
      } else if (op === 0x7f) { need(3); const t = main.slice(-3); operands.push(...t); main.splice(-3, 3, t[1]!, t[2]!, t[0]!); }
      else if (op === 0x80) { need(2); const t = main.slice(-2); operands.push(...t); main.splice(-2, 2, t[1]!, t[0]!); }
      else if (op === 0x81) { need(2); const [a, b] = main.slice(-2) as [number, number]; operands.push(a, b); main.splice(-2, 2, b, a, b); result.push(b); }
      else if (op === 0x88) { const b = pop(), a = pop(); push(a + b); }
      else if (op === 0x89) { pop(); const s = pop(); push(s); push(s); }
      else if (op === 0x8a) { pop(); pop(); const w = literal(previous); push(w !== undefined && w >= 0 && w <= LIMIT ? w : LIMIT); }
      else if (op === 0x8b) push(clamp(pop()));
      else if (op === 0x8c) { need(1); operands.push(main.at(-1)!); push(16); }
      else if (op === 0x8d) push(pop());
      else if ([0x8e, 0x8f, 0x90, 0x93].includes(op)) { const b = pop(), a = pop(); push(Math.max(a, b)); if (op === 0x93) push(Math.max(a, b)); }
      else if (op === 0x91 || op === 0x92) { pop(); pop(); if (op === 0x91) push(16); }
      else if (op === 0x94) { pop(); push(pop()); }
      else if (op === 0x83) { const m = pop(), b = pop(), a = pop(); operands.push(modularSurcharge(op, a, m, 0, b)); push(clamp(m)); }
      else if (op === 0xf9) {
        // A constant exponent just before is priced at its bit length.
        const e = pop(), m = pop(), a = pop();
        operands.push(modularSurcharge(op, a, m, literalBits(previous) ?? 8 * Math.min(e, MAX_NUMERIC)));
        push(clamp(m));
      }
      else if (op === 0xfa) { const m = pop(), a = pop(); operands.push(modularSurcharge(op, a, m)); push(clamp(m)); }
      else if (op === 0x97) { pop(); push(16); }
      else if (op === 0x95) { pop(); pop(); const s = pop(); const n = literal(previous); push(n !== undefined && n >= 0 && n <= LIMIT ? Math.min(n, s) : s); }
      else if (op === 0x96) { pop(); pop(); const repl = pop(); const s = pop(); const n = literal(previous); push(n !== undefined && n >= 0 && n <= LIMIT ? Math.max(0, s - n) + repl : s + repl); }
      else if ((op >= 0x98 && op < 0x9e) || op === 0xb3 || op === 0xb4) {
        const a = pop();
        if (op === 0xb3 || op === 0xb4) { const l = limbs(a); if (l > 1) operands.push((l * l - 1) * 16); }
        push(op === 0x9c || op === 0x9d || op === 0xb3 ? 16 : clamp(a));
      } else if ([0x9e, 0x9f, 0xa0, 0xa1, 0xa2, 0xa3].includes(op) || (op >= 0xa4 && op < 0xaf)) {
        const b = pop(), a = pop(), ca = clamp(a), cb = clamp(b);
        if (op === 0xa0 || op === 0xa1 || op === 0xa2) { const q = limbs(a) * limbs(b); if (q > 1) operands.push((q - 1) * 16); }
        // A product is as wide as it needs to be, up to the sum of its
        // operands' widths, and every later instruction is charged by that.
        if (op === 0xa0) push(Math.min(MAX_MUL, ca + cb));
        else if (op === 0xa3) push(ca);
        else if ([0x9e, 0x9f, 0xa1, 0xa2, 0xad, 0xae].includes(op)) push(Math.max(ca, cb));
        else if (op !== 0xa7) push(16);
      } else if (op === 0xaf || op === 0xb0 || op === 0xb1) {
        pop(); const b = pop(), a = pop();
        if (op === 0xaf) push(16); else { push(clamp(Math.max(a, b))); push(16); }
      } else if (op === 0xb2) {
        const b = pop(), a = pop(), q = limbs(a) * limbs(b);
        if (q > 1) operands.push((q - 1) * 16);
        const w = clamp(Math.max(a, b)); push(w); push(w);
      } else if (op === 0xb5) {
        for (let i = 0; i < 5; i++) pop();
        const lit = literal(previous);
        const params = lit !== undefined && Number.isSafeInteger(lit) ? decodeWotsPkParams(BigInt(lit)) : undefined;
        push(params ? params.n : 32);
      } else if (op === 0xb6) {
        for (let i = 0; i < 5; i++) {
          const operand = pop();
          if (i === 3) proofBound = operand;
        }
        const lit = literal(previous);
        const params = lit !== undefined && Number.isSafeInteger(lit) ? decodeTweakMerkleParams(BigInt(lit)) : undefined;
        push(params ? params.n : 32);
      } else if (HASHES.has(op)) {
        const arity = ({ 0xbf: 2, 0xc0: 3, 0xc1: 4, 0xc2: 1, 0xc7: 4, 0xd9: 2, 0xe4: 2 } as Record<number, number>)[op] ?? ([0xce, 0xcf, 0xf2].includes(op) ? 0 : 1);
        for (let i = 0; i < arity; i++) {
          const operand = pop();
          if ((op === 0xc0 || op === 0xc1) && i === 1) proofBound = operand;
        }
        push(32);
      } else if (op === 0xeb) {
        // Exact only for `<template push> <claim push> ENFORCEOUTPUT`: the
        // template then fixes how many operands are popped. Nothing is pushed.
        const extra = previous && previous.op <= 0x5d && before?.data ? templateStackOperands(before.data) : undefined;
        if (extra === undefined) return [UNKNOWN, worst(op)];
        pop(); pop(); // claim, template
        for (let i = 0; i < extra; i++) pop();
      }
      else if (op === 0xc3) {
        const k = literal(previous);
        if (k === undefined || k < 0 || k > 64) return [UNKNOWN, worst(op)];
        pop(); let framing = cs(k);
        for (let i = 0; i < k; i++) framing += cs(pop());
        operands.push(framing); push(32);
      } else if (op === 0xbb || op === 0xbc) { pop(); pop(); if (op === 0xbb) push(16); }
      else if (op === 0xc4 || op === 0xc5) {
        // bitfield sig_1..sig_m key_1..key_n N(m) N(n) -> Boolean (c4) or nothing (c5)
        const counts = multisigCounts(previous, before);
        if (!counts) return [UNKNOWN, worst(op, previous, before)];
        for (let i = 0; i < counts[0] + counts[1] + 3; i++) pop();
        if (op === 0xc4) push(16);
      }
      else if (op === 0xbd || op === 0xc6) { pop(); pop(); pop(); pop(); if (op === 0xbd) push(16); }
      else if (op === 0xfd || op === 0xfe) {
        // bitfield sig_1..sig_m message key_1..key_n N(m) N(n) N(algorithm)
        // -> Boolean (fd) or nothing (fe)
        const counts = dataMultisigCounts(previous, before, earlier);
        if (!counts) return [UNKNOWN, worst(op, previous, before, earlier)];
        for (let i = 0; i < counts[0] + counts[1] + 5; i++) pop();
        if (op === 0xfd) push(16);
      }
      else if (op === 0xf7 || op === 0xf8) {
        // p_1 s_1 .. p_k s_k N(k) -> G1 point (f7); g1_1 g2_1 .. N(k) -> Boolean (f8)
        const k = literal(previous);
        if (k === undefined || k < 1 || k > BLS_PRICES[op]![2]) return [UNKNOWN, worst(op, previous)];
        for (let i = 0; i < 2 * k + 1; i++) pop();
        push(op === 0xf7 ? 48 : 16);
      }
      else if (op === 0xdd) { pop(); pop(); push(16); }
      else if (op === 0xec) { pop(); push(16); push(16); }
      // STATEVERIFY: Hash32 -> empty; the root is charged at its bound.
      else if (op === 0xed) pop();
      // CHECKLOCKTIMEVERIFY, CHECKSEQUENCEVERIFY: N(kind) N(bound) -> empty.
      else if (op === 0xf3 || op === 0xf4) { pop(); pop(); }
      else if (op === 0xdf) { pop(); pop(); pop(); push(LIMIT); }
      else if (op === 0x86) {
        // READCOIN: j field -> item. A literal field just before fixes the
        // item's size; any other field is bounded by the element limit.
        const field = literal(previous); pop(); pop();
        push(field !== undefined && READCOIN_NUMBER_FIELDS.has(field) ? 16
          : field !== undefined && READCOIN_HASH_FIELDS.has(field) ? 32 : LIMIT);
      }
      else if (NUMERIC.has(op)) {
        if ([0xd1, 0xd3, 0xd4, 0xd5, 0xd6, 0xd8, 0xda, 0xde, 0xe0, 0xe1, 0xe3, 0xe5].includes(op)) pop();
        if (op === 0xe8 || op === 0xe9 || op === 0xea) { pop(); pop(); }
        push(16);
      } else if (FIELD_READS.has(op)) {
        const index = literal(previous);
        for (let i = 0; i < (op === 0xdb || op === 0xe6 ? 2 : op === 0xf0 ? 0 : 1); i++) pop();
        const sizes = fieldSize(op);
        push(op === 0xf0 ? script.length
          : sizes?.length && index !== undefined && index >= 0 && index < sizes.length ? sizes[index]!
            : sizes?.length ? Math.max(...sizes) : LIMIT);
      } else return [UNKNOWN, worst(op)];
    } catch (e) {
      if (e instanceof Under) return [UNKNOWN, worst(op, previous, before, earlier)];
      throw e;
    }
    return [
      { main, alt },
      operationCu(op, operands, result, previous, proofBound, before, earlier) +
        (op === 0x7e ? rollDepthCost(rollDepth) : 0n),
    ];
  };

  const sequence = (nodes: Node[], state: State, entries: State[]): Charge => {
    let current: State | undefined = state;
    const exits = new Map<number, State>();
    let total = 0n, worstTotal = 0n;
    let previous: Ins | undefined, before: Ins | undefined, earlier: Ins | undefined;
    for (const node of nodes) {
      const starting: State = current === undefined ? UNKNOWN : current;
      let part: bigint, worstPart: bigint;
      if ('op' in node) {
        if (node.op === 0x6b || node.op === 0x6d) {
          const popped = node.op === 0x6b ? 1 : 2;
          const after: State = starting === null || starting.main.length < popped ? UNKNOWN
            : { main: starting.main.slice(0, -popped), alt: starting.alt };
          const lit = literal(previous);
          const targets = lit === 1 && entries.length ? [1] : range(1, entries.length + 1);
          for (const depth of targets) {
            const target = entries[entries.length - depth];
            exits.set(depth, merge(exits.get(depth), sameHeight(after, target) ? after : UNKNOWN)!);
          }
          // The depth is charged at the bound of the stack slot it is popped from.
          const depthSize = starting !== null && starting.main.length ? starting.main.at(-1)! : LIMIT;
          if (node.op === 0x6b) { part = charge(node.op, [depthSize], []); current = undefined; }
          else {
            const condSize = starting !== null && starting.main.length >= 2 ? starting.main.at(-2)! : LIMIT;
            part = charge(node.op, [depthSize, condSize], []);
            current = current !== undefined ? after : undefined;
          }
        } else if (node.op === 0x65) {
          const next: State = starting !== null && starting.main.length ? { main: starting.main.slice(0, -1), alt: starting.alt } : UNKNOWN;
          part = charge(node.op, [starting?.main.length ? starting.main.at(-1)! : LIMIT], []);
          current = current !== undefined ? next : undefined;
        } else {
          const [next, p] = transfer(node, starting, previous, before, earlier);
          part = p; current = current !== undefined ? next : undefined;
        }
        worstPart = worst(node.op, previous, before, earlier);
        earlier = before; before = previous; previous = node;
      } else if ('cond' in node) {
        const condSize = starting?.main.length ? starting.main.at(-1)! : LIMIT;
        const arm: State = starting !== null && starting.main.length ? { main: starting.main.slice(0, -1), alt: starting.alt } : UNKNOWN;
        const left = sequence(node.then, arm, entries), right = sequence(node.otherwise, arm, entries);
        part = charge(node.cond, [condSize], []) + charge(0x64, [], []) + (node.hasElse ? charge(0x63, [], []) : 0n)
          + (left.cost > right.cost ? left.cost : right.cost);
        worstPart = charge(node.cond, Array(6).fill(LIMIT), Array(4).fill(LIMIT)) + charge(0x64, [], [])
          + (node.hasElse ? charge(0x63, [], []) : 0n) + (left.worst > right.worst ? left.worst : right.worst);
        current = current !== undefined ? merge(left.state, right.state) : undefined;
        for (const source of [left.exits, right.exits]) for (const [d, s] of source) exits.set(d, merge(exits.get(d), s)!);
        previous = before = earlier = undefined;
      } else {
        const countSize = Math.min(starting?.main.at(-1) ?? MAX_NUMERIC, MAX_NUMERIC);
        const entry: State = starting !== null && starting.main.length ? { main: starting.main.slice(0, -1), alt: starting.alt } : UNKNOWN;
        const lit = previous && !previous.data && previous.op === 0xc9 ? inputCount
          : previous && !previous.data && previous.op === 0xca ? outputCount : literal(previous);
        const bound = lit !== undefined && lit >= 0 && lit <= 256 ? lit : 256;
        const start: State = entry !== null ? { main: [...entry.main, 16], alt: entry.alt } : UNKNOWN;
        const inner = [...entries, entry];
        let body = sequence(node.loop, start, inner);
        const localBreak = body.exits.get(1);
        const joined = merge(body.state, localBreak);
        let post: State | undefined;
        const blowUp = (b: Charge): Charge => ({ cost: b.worst, state: UNKNOWN, exits: new Map([...b.exits.keys()].map(d => [d, UNKNOWN])), worst: b.worst });
        if (joined !== undefined && sameHeight(joined, entry)) {
          const widened = { main: joined!.main.map((x, i) => (x > entry!.main[i]! ? LIMIT : entry!.main[i]!)),
            alt: joined!.alt.map((x, i) => (x > entry!.alt[i]! ? LIMIT : entry!.alt[i]!)) };
          const second = sequence(node.loop, { main: [...widened.main, 16], alt: widened.alt }, inner);
          const secondJoined = merge(second.state, second.exits.get(1));
          if (secondJoined !== undefined && sameHeight(secondJoined, widened)
            && [...secondJoined!.main, ...secondJoined!.alt].every((x, i) => x <= [...widened.main, ...widened.alt][i]!)) {
            body = second; post = merge(entry, secondJoined);
          } else { body = blowUp(second); post = UNKNOWN; }
        } else if (joined === undefined) post = merge(entry, localBreak);
        else { body = blowUp(body); post = UNKNOWN; }
        part = charge(0x69, [countSize], []) + BigInt(bound) * (charge(0x6a, [], []) + body.cost);
        worstPart = charge(0x69, Array(6).fill(LIMIT), Array(4).fill(LIMIT)) + BigInt(bound) * (charge(0x6a, [], []) + body.worst);
        current = current !== undefined ? post : undefined;
        for (const [d, s] of body.exits) if (d > 1) exits.set(d - 1, merge(exits.get(d - 1), s)!);
        previous = before = earlier = undefined;
      }
      total += part; worstTotal += worstPart;
    }
    return { cost: total, state: current, exits, worst: worstTotal };
  };
  const sizes = initialSizes.map(s => Math.min(s, LIMIT));
  return STRUCTURAL_BYTE * BigInt(script.length) + sequence(ast, { main: sizes, alt: [] }, []).cost;
}
