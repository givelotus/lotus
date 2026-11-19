/**
 * Fee floors for planned transactions (C14a, C14b, C14c and P05).
 *
 * Nothing here is a chain default. Every value that depends on the chain (the
 * byte-fee rate, the dust limit, the subsidy index and the EMA) comes from an
 * explicit `FeeParameters` object. `SPEC_FEE_PARAMETERS` holds the spec values
 * at the calibration point (I_sub = 1, a quiet chain) for tests and examples.
 *
 * Two floors exist:
 * - the consensus floor: C14b's indexed byte fee and C14a's token-output burn;
 * - the cu share (P05 "Relay and wallet fee policy"): the transaction's share
 *   of the block burn floor R, 2 * ((C_tx * max(E, E_min)) >> S_linear) * sqrt(I),
 *   plus its share of the concentration term Q. This is what relay and wallet
 *   fee estimation charge; a transaction paying only the consensus floor is
 *   valid but leaves the miner to burn its share out of the subsidy.
 */

import { MAX_MONEY } from './runtime.js';
export { MAX_MONEY };
const U64 = (1n << 64n) - 1n;

/** P05's approved cost schedule (2026-11-18), as in the reference `APPROVED` and `APPROVED_BURN`. */
export type CostSchedule = {
  /** cu per serialized wire byte. */
  wireByteCu: bigint;
  /** S_tx_knee: C_tx = L + ((L * L) >> S_tx_knee). */
  txKneeShift: bigint;
  /** E_min, the floor of the EMA price M = max(E, E_min). */
  emaMin: bigint;
  /** S_linear: the linear burn is (C * M) >> S_linear. */
  linearShift: bigint;
  /** S_quad: the fixed concentration branch is C_block^2 >> S_quad. */
  quadShift: bigint;
};

export const APPROVED_COST_SCHEDULE: Readonly<CostSchedule> = Object.freeze({
  wireByteCu: 2n,
  txKneeShift: 18n,
  emaMin: 1n << 34n,
  linearShift: 32n,
  quadShift: 32n,
});

export type FeeParameters = CostSchedule & {
  /** C14b MIN_FEE_PER_KB, atoms per 1,000 bytes. */
  minFeePerKb: bigint;
  /** C14a/C14c DUST_LIMIT. */
  dustLimitAtoms: bigint;
  /** Genesis tail anchor T_g (atoms) and genesis work W_g. */
  genesisTail: bigint;
  genesisWork: bigint;
  /** Subsidy S_a of block a = max(1, h - COINBASE_MATURITY) and its parent's work W_(a-1). */
  indexSubsidy: bigint;
  indexWork: bigint;
  /** The chain's ema_block_cost E_n. */
  ema: bigint;
  /** Expected cost of the rest of the block, for the transaction's share of Q. */
  blockCostCu?: bigint;
};

/**
 * Spec values at the calibration point: MIN_FEE_PER_KB = 1000 (C14b), DUST_LIMIT = 546
 * (C14c), the approved schedule, I_sub = 1 and E = E_min. A wallet replaces the index
 * and EMA with the chain's values.
 */
export const SPEC_FEE_PARAMETERS: Readonly<FeeParameters> = Object.freeze({
  ...APPROVED_COST_SCHEDULE,
  minFeePerKb: 1000n,
  dustLimitAtoms: 546n,
  genesisTail: 1n,
  genesisWork: 1n,
  indexSubsidy: 1n,
  indexWork: 1n,
  ema: 0n,
});

/** How the required fee is computed. */
export type FeeRule = 'cu-share' | 'consensus';
/**
 * `rule` defaults to `cu-share`. `consensus` pays only the per-transaction consensus
 * minimum, for vectors and tests. The fee may not exceed `maxFeeAtoms`, which defaults
 * to DEFAULT_MAX_FEE_MULTIPLE times the required fee; set it to pay more.
 */
export type FeePolicy = {
  parameters: FeeParameters;
  rule?: FeeRule;
  maxFeeAtoms?: bigint;
  /**
   * Measured VM charges keyed `input:witness`, such as testv2transaction's
   * accounting_cost; they replace the static estimate for those invocations.
   */
  invocationCu?: Readonly<Record<string, bigint>>;
};
export const DEFAULT_MAX_FEE_MULTIPLE = 10n;

function nonnegative(value: unknown, name: string): bigint {
  if (typeof value !== 'bigint' || value < 0n) throw new Error(`fee parameter ${name} must be a nonnegative bigint`);
  return value;
}
export function assertFeeParameters(p: FeeParameters): void {
  if (!p || typeof p !== 'object') throw new Error('fee parameters required');
  for (const name of ['wireByteCu', 'txKneeShift', 'emaMin', 'linearShift', 'quadShift', 'minFeePerKb', 'dustLimitAtoms',
    'genesisTail', 'genesisWork', 'indexSubsidy', 'indexWork', 'ema'] as const) nonnegative(p[name], name);
  if (p.blockCostCu !== undefined) nonnegative(p.blockCostCu, 'blockCostCu');
  for (const name of ['genesisTail', 'genesisWork', 'indexWork', 'emaMin', 'wireByteCu'] as const)
    if (p[name] === 0n) throw new Error(`fee parameter ${name} must be positive`);
  if (p.dustLimitAtoms > MAX_MONEY) throw new Error('fee parameter dustLimitAtoms exceeds MAX_MONEY');
  for (const name of ['txKneeShift', 'linearShift', 'quadShift'] as const)
    if (p[name] > 255n) throw new Error(`fee parameter ${name} is not a shift`);
}
export function assertFeePolicy(policy: FeePolicy): void {
  if (!policy || typeof policy !== 'object') throw new Error('fee policy required: { parameters, rule?, maxFeeAtoms?, invocationCu? }');
  assertFeeParameters(policy.parameters);
  if (policy.rule !== undefined && policy.rule !== 'cu-share' && policy.rule !== 'consensus') throw new Error('fee rule must be cu-share or consensus');
  for (const [key, value] of Object.entries(policy.invocationCu ?? {})) {
    if (!/^(0|[1-9][0-9]*):(0|[1-9][0-9]*)$/.test(key)) throw new Error(`invocationCu key ${key} is not input:witness`);
    nonnegative(value, `invocationCu[${key}]`);
  }
  if (policy.maxFeeAtoms !== undefined) nonnegative(policy.maxFeeAtoms, 'maxFeeAtoms');
}

export function isqrt(n: bigint): bigint {
  if (n < 0n) throw new Error('isqrt of a negative value');
  if (n < 2n) return n;
  let x = BigInt(Math.floor(Math.sqrt(Number(n))));
  while (x * x > n) x--;
  while ((x + 1n) * (x + 1n) <= n) x++;
  return x;
}
function ceilSqrt(n: bigint): bigint { const r = isqrt(n); return r * r < n ? r + 1n : r; }
/** floor(v^2 * I_sub) with I_sub = S_a * W_g / (T_g * W_(a-1)), as P05 floors it. */
function indexRadicand(v: bigint, p: FeeParameters): bigint {
  return (v * v * p.indexSubsidy * p.genesisWork) / p.indexWork / p.genesisTail;
}
/** C14b ByteFee(b) = ceil(MIN_FEE_PER_KB * b / 1000). */
export function byteFee(size: number | bigint, p: FeeParameters): bigint {
  const b = BigInt(size);
  if (b < 0n) throw new Error('byte count must be nonnegative');
  return (p.minFeePerKb * b + 999n) / 1000n;
}
/** C14b IndexedByteFee: the ceiling square root of floor(ByteFee(b)^2 * I_sub). */
export function indexedByteFee(size: number | bigint, p: FeeParameters): bigint {
  return ceilSqrt(indexRadicand(byteFee(size, p), p));
}
/** C14a: 2 * DUST_LIMIT per token-bearing output created. */
export function tokenOutputBurn(tokenOutputs: number, p: FeeParameters): bigint {
  return 2n * p.dustLimitAtoms * BigInt(tokenOutputs);
}
/** C_tx = L + ((L * L) >> S_tx_knee). */
export function transactionCost(linear: bigint, p: CostSchedule): bigint {
  if (linear < 0n || linear > U64) throw new Error('linear cost out of u64 range');
  const c = linear + ((linear * linear) >> p.txKneeShift);
  if (c > U64) throw new Error('transaction cost exceeds u64');
  return c;
}
/**
 * The transaction's cu share in atoms: twice what it must burn, because C16 burns half
 * of the fee. The linear part is 2 * ceil((C_tx * M) / 2^S_linear) scaled by sqrt(I_sub)
 * (rounded up); the concentration part is twice the growth of P05's Q that the transaction
 * causes on top of `blockCostCu` (0 when unset). Rounding is upward throughout, so the
 * share is never below P05's expression.
 */
export function cuShareAtoms(costCu: bigint, p: FeeParameters): bigint {
  const m = p.ema > p.emaMin ? p.ema : p.emaMin;
  const shift = 1n << p.linearShift;
  const linear = (costCu * m + shift - 1n) / shift;
  const indexed = ceilSqrt(indexRadicand(linear, p));
  const block = p.blockCostCu ?? 0n, after = block + costCu;
  return 2n * (indexed + concentration(after, p, true) - concentration(block, p, false));
}
/**
 * P05 Q = max(C^2 >> S_quad, floor(S * e^2 / E_min^2)), e = max(0, C - E_min), with S the
 * block subsidy (`indexSubsidy`). `up` rounds the divisions up.
 */
export function concentration(cost: bigint, p: FeeParameters, up = false): bigint {
  const div = (a: bigint, b: bigint) => (up ? (a + b - 1n) / b : a / b);
  const excess = cost > p.emaMin ? cost - p.emaMin : 0n;
  const fixed = div(cost * cost, 1n << p.quadShift);
  const counted = div(p.indexSubsidy * excess * excess, p.emaMin * p.emaMin);
  return fixed > counted ? fixed : counted;
}

// ---------------------------------------------------------------------------
// L(tx): the reference's `linear_cost` under the approved schedule.

/** Outer (non-VM) weights of the approved schedule, from the reference `Schedule`. */
export const APPROVED_OUTER_WEIGHTS = Object.freeze({
  hashBlock: 1n, invocationBase: 6n, coinRead: 64n, coinByte: 1n, keyRead: 64n, keyLevels: 27n,
  pathMatch: 2n, assetRecord: 1n, mintLookup: 2n,
});
export type CostShapeInput =
  | { kind: 'spend'; coreBytes: number; fullBytes: number; coinOutputBytes: number; witnesses: CostShapeWitness[] }
  | { kind: 'mint'; coreBytes: number; fullBytes: number; witnesses: [CostShapeWitness] };
/** `vmCu` is the invocation's static VM charge, including 1 cu per script byte. */
export type CostShapeWitness = { scriptBytes: number; siblings: number; vmCu: bigint };
export type CostShape = { wireBytes: number; inputs: CostShapeInput[]; outputs: { bytes: number; burn: boolean }[] };

function cs(n: number): number { return n < 253 ? 1 : n <= 0xffff ? 3 : n <= 0xffffffff ? 5 : 9; }
function h(n: number): bigint { return APPROVED_OUTER_WEIGHTS.hashBlock * BigInt(Math.ceil((n + 64) / 64)); }
/** P02 Coin record length for an output of `n` bytes. */
function coinLength(n: number): number { return 32 + 4 + cs(n) + n + 8 + 8 + 1 + 1 + 8 + 8; }
function stateKey(coin: number): bigint {
  const w = APPROVED_OUTER_WEIGHTS;
  return h(36) + h(33 + cs(coin) + coin) + w.keyLevels * h(67) + w.keyRead;
}
/** L(tx) for an ordinary transaction. */
export function linearCost(shape: CostShape, p: CostSchedule): bigint {
  const w = APPROVED_OUTER_WEIGHTS;
  let total = p.wireByteCu * BigInt(shape.wireBytes) + 2n * h(112);
  let spends = 0;
  for (const input of shape.inputs) {
    total += h(input.coreBytes) + h(input.fullBytes);
    for (const witness of input.witnesses)
      total += witness.vmCu + w.invocationBase + h(1 + cs(witness.scriptBytes) + witness.scriptBytes) + BigInt(witness.siblings) * h(65);
    if (input.kind === 'spend') {
      spends++;
      const n = input.coinOutputBytes, coin = coinLength(n);
      total += w.coinRead + w.coinByte * BigInt(coin);
      total += h(cs(n) + n) + h(input.coreBytes + cs(n) + n);
      total += w.pathMatch + stateKey(coin);
    } else total += h(0) + w.mintLookup;
  }
  total += (6n * BigInt(Math.max(shape.inputs.length, 1)) + 2n * BigInt(Math.max(shape.outputs.length, 1))) * h(66);
  for (const output of shape.outputs) {
    total += h(cs(output.bytes) + output.bytes);
    if (!output.burn) total += stateKey(coinLength(output.bytes));
  }
  total += w.assetRecord * BigInt(shape.inputs.length + shape.outputs.length + spends);
  if (total > U64) throw new Error('transaction linear cost exceeds u64');
  return total;
}

// ---------------------------------------------------------------------------
// Static VM charge of one invocation (an upper estimate).

type OpCharge = readonly [base: number, operandKib: number, resultKib: number];
const DEFAULT_OP: OpCharge = [1, 1, 1];
/** The reference's `recommended_opcodes()` overrides. */
const OP_CHARGES: Record<number, OpCharge> = (() => {
  const ops: Record<number, OpCharge> = {};
  for (const op of [0x98, 0x99, 0x9a, 0x9b, 0x9e, 0x9f, 0xad, 0xae]) ops[op] = [2, 20, 20];
  for (const op of [0x9c, 0x9d, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xab, 0xac, 0xaf]) ops[op] = [2, 25, 1];
  Object.assign(ops, {
    0xeb: [2, 0, 0], 0x88: [1, 0, 1], 0x8a: [2, 25, 4], 0x8b: [2, 17, 17], 0x94: [1, 11, 1], 0xa0: [2, 7, 7],
    0xa1: [2, 24, 24], 0xa2: [2, 24, 24], 0xa3: [2, 25, 25], 0xb0: [2, 9, 9], 0xb1: [2, 9, 9], 0xb2: [2, 8, 8],
    0xb3: [3, 175, 1], 0xb4: [4, 34, 1], 0xb8: [3, 5, 0], 0xb9: [4, 5, 0], 0xba: [2, 11, 0], 0xbe: [2, 14, 0],
    0xbf: [3, 0, 0], 0xc2: [4, 0, 1], 0xc3: [2, 11, 0],
  });
  return ops;
})();
const SIGNATURE_CU: Record<number, number> = { 0xbb: 210, 0xbc: 210, 0xbd: 49_400 };
/** Opcodes the compiler and optimizer emit; their results stay within the size bound below. */
const TRACKED = new Set([0x00, 0x4d, ...Array.from({ length: 16 }, (_, i) => 0x4e + i), 0x61, 0x62, 0x63, 0x64, 0x65, 0x69, 0x6a,
  0x79, 0x7a, 0x7d, 0x7e, 0x80, 0x91, 0x92, 0x9a, 0x9c, 0x9e, 0x9f, 0xa0, 0xa4, 0xa5, 0xa6, 0xa7, 0xa9, 0xaa, 0xab, 0xac,
  0xb8, 0xb9, 0xba, 0xbb, 0xbc, 0xc9, 0xca, 0xd0, 0xd1, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xdb, 0xdd, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5,
  0xe6, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4]);
const MAX_ELEMENT_BYTES = 8192;

type Node = { op: number; push?: number } | { loop: Node[]; bound: 'inputs' | 'outputs' | number } | { then: Node[]; otherwise: Node[] };
function decodeScript(script: Uint8Array): { nodes: Node[]; maxPush: number; tracked: boolean } {
  let i = 0, maxPush = 0, tracked = true;
  const sequence = (end: Set<number>): { nodes: Node[]; stop: number } => {
    const nodes: Node[] = [];
    while (i < script.length) {
      const op = script[i++]!;
      if (end.has(op)) return { nodes, stop: op };
      if (op >= 0x01 && op <= 0x4b) { i += op; maxPush = Math.max(maxPush, op); nodes.push({ op, push: op }); continue; }
      if (op === 0x4c) {
        let n = script[i++] ?? 0;
        if (n === 0xfd) { n = (script[i] ?? 0) | ((script[i + 1] ?? 0) << 8); i += 2; }
        else if (n >= 0xfe) { tracked = false; n = MAX_ELEMENT_BYTES; }
        i += n; maxPush = Math.max(maxPush, n); nodes.push({ op, push: n }); continue;
      }
      if (op === 0xff) { i++; tracked = false; nodes.push({ op }); continue; }
      if (!TRACKED.has(op)) tracked = false;
      if (op === 0x61 || op === 0x62) {
        const then = sequence(new Set([0x63, 0x64]));
        const otherwise = then.stop === 0x63 ? sequence(new Set([0x64])).nodes : [];
        nodes.push({ then: then.nodes, otherwise }); continue;
      }
      if (op === 0x69) {
        const previous = nodes.at(-1);
        let bound: 'inputs' | 'outputs' | number = 256;
        if (previous && 'op' in previous && previous.push === undefined) {
          if (previous.op === 0xc9) bound = 'inputs';
          else if (previous.op === 0xca) bound = 'outputs';
          else if (previous.op === 0x00) bound = 0;
          else if (previous.op >= 0x4e && previous.op <= 0x5d) bound = previous.op - 0x4d;
        }
        nodes.push({ loop: sequence(new Set([0x6a])).nodes, bound }); continue;
      }
      nodes.push({ op });
    }
    return { nodes, stop: -1 };
  };
  return { nodes: sequence(new Set()).nodes, maxPush, tracked };
}
/**
 * Upper estimate of one invocation's static VM charge in cu: 1 cu per script byte plus
 * each instruction charged with every operand and result at a common size bound. Loops
 * multiply their body by their static bound (P05), and both arms of a conditional are
 * charged. For scripts this compiler emits, every stack item is a number, hash, key,
 * signature, path or argument, so the bound is the largest of those; any other opcode
 * charges at MAX_ELEMENT_BYTES. The consensus charge is the node's; this is a ceiling
 * for fee estimation.
 */
export function estimateInvocationCu(script: Uint8Array, argumentBytes: number[], inputCount: number, outputCount: number): bigint {
  const decoded = decodeScript(script);
  const size = decoded.tracked ? Math.max(65, 32, 17, decoded.maxPush, ...argumentBytes) : MAX_ELEMENT_BYTES;
  const charge = (op: number): bigint => {
    if (SIGNATURE_CU[op] !== undefined) return BigInt(SIGNATURE_CU[op]!);
    const [base, operand, result] = OP_CHARGES[op] ?? DEFAULT_OP;
    return BigInt(base + Math.ceil((operand * 3 * size + result * 2 * size) / 1024));
  };
  const cost = (nodes: Node[]): bigint => {
    let total = 0n;
    for (const node of nodes) {
      if ('loop' in node) {
        const bound = node.bound === 'inputs' ? inputCount : node.bound === 'outputs' ? outputCount : node.bound;
        total += charge(0x69) + BigInt(bound) * (charge(0x6a) + cost(node.loop));
      } else if ('then' in node) total += charge(0x61) + charge(0x63) + charge(0x64) + cost(node.then) + cost(node.otherwise);
      else total += node.push !== undefined ? BigInt(1 + Math.ceil((node.push) / 1024)) : charge(node.op);
    }
    return total;
  };
  return BigInt(script.length) + cost(decoded.nodes);
}

// ---------------------------------------------------------------------------

export type FeeRequirement = {
  wireBytes: number;
  linearCostCu: bigint;
  transactionCostCu: bigint;
  /** C14b at this size and index. */
  byteFeeAtoms: bigint;
  /** C14a. */
  tokenOutputBurnAtoms: bigint;
  cuShareAtoms: bigint;
  /** The consensus floor: max(byte fee, token burn). */
  minimumFeeAtoms: bigint;
  /** The floor the policy requires. */
  requiredFeeAtoms: bigint;
  maxFeeAtoms: bigint;
  rule: FeeRule;
};
export function feeRequirement(shape: CostShape, tokenOutputs: number, policy: FeePolicy): FeeRequirement {
  assertFeePolicy(policy);
  const p = policy.parameters, rule = policy.rule ?? 'cu-share';
  const linearCostCu = linearCost(shape, p), transactionCostCu = transactionCost(linearCostCu, p);
  const byte = indexedByteFee(shape.wireBytes, p), burn = tokenOutputBurn(tokenOutputs, p);
  const share = cuShareAtoms(transactionCostCu, p);
  const minimumFeeAtoms = byte > burn ? byte : burn;
  // The token burn is burned on its own and does not count toward R (C16: G = F - T_tok).
  const withShare = burn + share;
  const requiredFeeAtoms = rule === 'consensus' ? minimumFeeAtoms : withShare > minimumFeeAtoms ? withShare : minimumFeeAtoms;
  const maxFeeAtoms = policy.maxFeeAtoms ?? DEFAULT_MAX_FEE_MULTIPLE * requiredFeeAtoms;
  return { wireBytes: shape.wireBytes, linearCostCu, transactionCostCu, byteFeeAtoms: byte, tokenOutputBurnAtoms: burn,
    cuShareAtoms: share, minimumFeeAtoms, requiredFeeAtoms, maxFeeAtoms, rule };
}
