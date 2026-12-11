/**
 * Fees for planned transactions (C14a, C14b and P05).
 *
 * The fee a node asks of an ordinary transaction is relay policy, not consensus:
 *
 *   fee = token burn + ceil(C_tx * rate / 1000)
 *
 * where `rate` is the node's published fee rate in atoms per 1,000 cost units (Chronik
 * `GET /status` `fee_rate`, RPC `getfeerateinfo`), `C_tx = L + ((L * L) >> 18)` is the
 * transaction's cost and the token burn is C14a's `2 * DUST_LIMIT` per token-bearing output.
 * A wallet passes the published rate as `FeePolicy.atomsPerKcu` and is charged exactly that
 * expression. `transactionCost`, `linearCost` and `tokenOutputBurn` are its parts, and
 * `relayCost`, `relayFeeForCost` and `relayFee` apply them to a transaction's shape under the
 * approved schedule.
 *
 * This is the one implementation of that arithmetic. It imports nothing but constants and the
 * static VM cost table, so `@givelotus/compiler/fees` can be bundled into a wallet without the
 * compiler; `@givelotus/lotus-wallet` prices payments by calling it.
 *
 * Without a published rate the planner falls back to the earlier model, which derives a fee
 * from an explicit `FeeParameters` object (a subsidy index, the EMA and a per-byte floor):
 * `indexedByteFee`, `cuShareAtoms` and the `cu-share` and `consensus` rules. The node no longer
 * enforces the separate indexed byte fee; that model remains for the reference vectors and for
 * planning without a node, and `SPEC_FEE_PARAMETERS` holds its values at the calibration point
 * (both subsidy indices 1, a quiet chain). Nothing here is a chain default.
 */

import { MAX_MONEY } from './limits.js';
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
  /**
   * The byte-fee index (C14b): subsidy S_a of block a = max(1, h - COINBASE_MATURITY) and
   * its parent's work W_(a-1), for a transaction in block h.
   */
  byteIndexSubsidy: bigint;
  byteIndexWork: bigint;
  /**
   * The block's own index (P05), for the cu share and Q: the subsidy S_n of the block the
   * transaction goes in and its parent's work W_(n-1).
   */
  blockSubsidy: bigint;
  parentWork: bigint;
  /** The chain's ema_block_cost E_n. */
  ema: bigint;
  /** Expected cost of the rest of the block, for the transaction's share of Q. */
  blockCostCu?: bigint;
};

/**
 * Spec values at the calibration point: MIN_FEE_PER_KB = 1000 (C14b), DUST_LIMIT = 546
 * (C14c), the approved schedule, both indices 1 and E = E_min. A wallet replaces the indices
 * and EMA with the chain's values.
 */
export const SPEC_FEE_PARAMETERS: Readonly<FeeParameters> = Object.freeze({
  ...APPROVED_COST_SCHEDULE,
  minFeePerKb: 1000n,
  dustLimitAtoms: 546n,
  genesisTail: 1n,
  genesisWork: 1n,
  byteIndexSubsidy: 1n,
  byteIndexWork: 1n,
  blockSubsidy: 1n,
  parentWork: 1n,
  ema: 0n,
});

/** How the required fee is computed. `published-rate` is reported when `atomsPerKcu` is set. */
export type FeeRule = 'cu-share' | 'consensus' | 'published-rate';
/**
 * With `atomsPerKcu`, the node's published fee rate in atoms per 1,000 cost units, the
 * required fee is the token burn plus ceil(C_tx * atomsPerKcu / 1000): what the node asks.
 * Otherwise `rule` applies and defaults to `cu-share`; `consensus` pays only the
 * per-transaction consensus minimum, for vectors and tests. The fee may not exceed
 * `maxFeeAtoms`, which defaults to DEFAULT_MAX_FEE_MULTIPLE times the required fee; set it
 * to pay more.
 */
export type FeePolicy = {
  parameters: FeeParameters;
  rule?: 'cu-share' | 'consensus';
  atomsPerKcu?: bigint;
  maxFeeAtoms?: bigint;
  /**
   * Measured VM charges keyed `input:witness`, such as testv2transaction's
   * accounting_cost; they replace the static charge for those invocations.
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
    'genesisTail', 'genesisWork', 'byteIndexSubsidy', 'byteIndexWork', 'blockSubsidy', 'parentWork', 'ema'] as const) nonnegative(p[name], name);
  if (p.blockCostCu !== undefined) nonnegative(p.blockCostCu, 'blockCostCu');
  for (const name of ['genesisTail', 'genesisWork', 'byteIndexWork', 'parentWork', 'emaMin', 'wireByteCu'] as const)
    if (p[name] === 0n) throw new Error(`fee parameter ${name} must be positive`);
  if (p.dustLimitAtoms > MAX_MONEY) throw new Error('fee parameter dustLimitAtoms exceeds MAX_MONEY');
  for (const name of ['txKneeShift', 'linearShift', 'quadShift'] as const)
    if (p[name] > 255n) throw new Error(`fee parameter ${name} is not a shift`);
}
export function assertFeePolicy(policy: FeePolicy): void {
  if (!policy || typeof policy !== 'object') throw new Error('fee policy required: { parameters, atomsPerKcu?, rule?, maxFeeAtoms?, invocationCu? }');
  assertFeeParameters(policy.parameters);
  if (policy.rule !== undefined && policy.rule !== 'cu-share' && policy.rule !== 'consensus') throw new Error('fee rule must be cu-share or consensus');
  if (policy.atomsPerKcu !== undefined && (typeof policy.atomsPerKcu !== 'bigint' || policy.atomsPerKcu <= 0n))
    throw new Error('fee rate atomsPerKcu must be a positive bigint (atoms per 1,000 cost units)');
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
/** floor(floor(v^2 * S * W_g / W) / T_g) = floor(v^2 * I) for an index I = S * W_g / (T_g * W). */
function radicand(v: bigint, subsidy: bigint, work: bigint, p: FeeParameters): bigint {
  return (v * v * subsidy * p.genesisWork) / work / p.genesisTail;
}
/** C14b ByteFee(b) = ceil(MIN_FEE_PER_KB * b / 1000). */
export function byteFee(size: number | bigint, p: FeeParameters): bigint {
  const b = BigInt(size);
  if (b < 0n) throw new Error('byte count must be nonnegative');
  return (p.minFeePerKb * b + 999n) / 1000n;
}
/** C14b IndexedByteFee: the ceiling square root of floor(ByteFee(b)^2 * I_sub). */
export function indexedByteFee(size: number | bigint, p: FeeParameters): bigint {
  return ceilSqrt(radicand(byteFee(size, p), p.byteIndexSubsidy, p.byteIndexWork, p));
}
/** C14a: 2 * DUST_LIMIT per token-bearing output created. */
export function tokenOutputBurn(tokenOutputs: number, p: Pick<FeeParameters, 'dustLimitAtoms'>): bigint {
  count(tokenOutputs, 'tokenOutputs');
  return 2n * p.dustLimitAtoms * BigInt(tokenOutputs);
}
/** C_tx = L + ((L * L) >> S_tx_knee). */
export function transactionCost(linear: bigint, p: CostSchedule): bigint {
  if (linear < 0n || linear > U64) throw new Error('linear cost out of u64 range');
  const c = linear + ((linear * linear) >> p.txKneeShift);
  if (c > U64) throw new Error('transaction cost exceeds u64');
  return c;
}
/** A published fee rate is in atoms per this many cost units. */
export const FEE_RATE_COST_UNITS = 1000n;
/** The relay fee for cost `costCu` at a published rate: ceil(costCu * atomsPerKcu / 1000), without the token burn. */
export function publishedRateFee(costCu: bigint, atomsPerKcu: bigint): bigint {
  if (typeof costCu !== 'bigint' || costCu < 0n) throw new RangeError('cost must be a nonnegative bigint');
  if (typeof atomsPerKcu !== 'bigint' || atomsPerKcu <= 0n)
    throw new RangeError('fee rate must be a positive bigint (atoms per 1,000 cost units)');
  return (costCu * atomsPerKcu + FEE_RATE_COST_UNITS - 1n) / FEE_RATE_COST_UNITS;
}
/**
 * The transaction's cu share in atoms: twice what it must burn, because C16 burns half
 * of the fee. The linear part is 2 * ceil((C_tx * M) / 2^S_linear) scaled by sqrt(I_n),
 * the block's own index
 * (rounded up); the concentration part is twice the growth of P05's Q that the transaction
 * causes on top of `blockCostCu` (0 when unset). Rounding is upward throughout, so the
 * share is never below P05's expression.
 */
export function cuShareAtoms(costCu: bigint, p: FeeParameters): bigint {
  const m = p.ema > p.emaMin ? p.ema : p.emaMin;
  const shift = 1n << p.linearShift;
  const linear = (costCu * m + shift - 1n) / shift;
  const indexed = ceilSqrt(radicand(linear, p.blockSubsidy, p.parentWork, p));
  const block = p.blockCostCu ?? 0n, after = block + costCu;
  return 2n * (indexed + concentration(after, p, true) - concentration(block, p, false));
}
/**
 * P05 Q = max(C^2 >> S_quad, floor(S * e^2 / E_min^2)), e = max(0, C - E_min), with S the
 * block subsidy (`blockSubsidy`). `up` rounds the divisions up.
 */
export function concentration(cost: bigint, p: FeeParameters, up = false): bigint {
  const div = (a: bigint, b: bigint) => (up ? (a + b - 1n) / b : a / b);
  const excess = cost > p.emaMin ? cost - p.emaMin : 0n;
  const fixed = div(cost * cost, 1n << p.quadShift);
  const counted = div(p.blockSubsidy * excess * excess, p.emaMin * p.emaMin);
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
  | { readonly kind: 'spend'; readonly coreBytes: number; readonly fullBytes: number; readonly coinOutputBytes: number; readonly witnesses: readonly CostShapeWitness[] }
  | { readonly kind: 'mint'; readonly coreBytes: number; readonly fullBytes: number; readonly witnesses: readonly CostShapeWitness[] };
/** `vmCu` is the invocation's static VM charge, including 1 cu per script byte. */
export type CostShapeWitness = { readonly scriptBytes: number; readonly siblings: number; readonly vmCu: bigint };
/** An output's serialized length; an IS_BURN output creates no coin, so it carries no state-key charge. */
export type CostShapeOutput = { readonly bytes: number; readonly burn?: boolean };
/** Everything the cost depends on. It is known before signing, because signatures have a fixed length. */
export type CostShape = { readonly wireBytes: number; readonly inputs: readonly CostShapeInput[]; readonly outputs: readonly CostShapeOutput[] };

function count(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${name} must be a non-negative integer`);
  return value;
}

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
  let total = p.wireByteCu * BigInt(count(shape.wireBytes, 'wireBytes')) + 2n * h(112);
  let spends = 0;
  for (const input of shape.inputs) {
    total += h(count(input.coreBytes, 'coreBytes')) + h(count(input.fullBytes, 'fullBytes'));
    for (const witness of input.witnesses) {
      if (typeof witness.vmCu !== 'bigint' || witness.vmCu < 0n) throw new RangeError('vmCu must be a non-negative bigint');
      const script = count(witness.scriptBytes, 'scriptBytes');
      total += witness.vmCu + w.invocationBase + h(1 + cs(script) + script) + BigInt(count(witness.siblings, 'siblings')) * h(65);
    }
    if (input.kind === 'spend') {
      spends++;
      const n = count(input.coinOutputBytes, 'coinOutputBytes'), coin = coinLength(n);
      total += w.coinRead + w.coinByte * BigInt(coin);
      total += h(cs(n) + n) + h(input.coreBytes + cs(n) + n);
      total += w.pathMatch + stateKey(coin);
    } else total += h(0) + w.mintLookup;
  }
  total += (6n * BigInt(Math.max(shape.inputs.length, 1)) + 2n * BigInt(Math.max(shape.outputs.length, 1))) * h(66);
  for (const output of shape.outputs) {
    const n = count(output.bytes, 'output bytes');
    total += h(cs(n) + n);
    if (!output.burn) total += stateKey(coinLength(n));
  }
  total += w.assetRecord * BigInt(shape.inputs.length + shape.outputs.length + spends);
  if (total > U64) throw new Error('transaction linear cost exceeds u64');
  return total;
}

export { staticInvocationCu, type FieldSizes } from './vm-cost.js';

// ---------------------------------------------------------------------------
// The relay fee of a transaction shape at a published rate, under the approved schedule.

/** `C_tx` of `shape`: `L + ((L * L) >> 18)` with `L = linearCost(shape)`, in cost units. */
export function relayCost(shape: CostShape): bigint {
  return transactionCost(linearCost(shape, APPROVED_COST_SCHEDULE), APPROVED_COST_SCHEDULE);
}
/**
 * The fee a node asks for a transaction of cost `costCu` that creates `tokenOutputs`
 * token-bearing outputs, at its published rate: token burn + ceil(costCu * atomsPerKcu / 1000).
 */
export function relayFeeForCost(costCu: bigint, atomsPerKcu: bigint, tokenOutputs = 0): bigint {
  return tokenOutputBurn(tokenOutputs, SPEC_FEE_PARAMETERS) + publishedRateFee(costCu, atomsPerKcu);
}
/** The fee a node asks for `shape` at its published rate: token burn + ceil(C_tx * atomsPerKcu / 1000). */
export function relayFee(shape: CostShape, atomsPerKcu: bigint, tokenOutputs = 0): bigint {
  return relayFeeForCost(relayCost(shape), atomsPerKcu, tokenOutputs);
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
  /** The earlier model's per-transaction floor: max(byte fee, token burn). */
  minimumFeeAtoms: bigint;
  /** The floor the policy requires. */
  requiredFeeAtoms: bigint;
  maxFeeAtoms: bigint;
  rule: FeeRule;
};
export function feeRequirement(shape: CostShape, tokenOutputs: number, policy: FeePolicy): FeeRequirement {
  assertFeePolicy(policy);
  const p = policy.parameters;
  const rule: FeeRule = policy.atomsPerKcu !== undefined ? 'published-rate' : policy.rule ?? 'cu-share';
  const linearCostCu = linearCost(shape, p), transactionCostCu = transactionCost(linearCostCu, p);
  const byte = indexedByteFee(shape.wireBytes, p), burn = tokenOutputBurn(tokenOutputs, p);
  const share = cuShareAtoms(transactionCostCu, p);
  const minimumFeeAtoms = byte > burn ? byte : burn;
  // The token burn is burned on its own and does not count toward R (C16: G = F - T_tok).
  const withShare = burn + share;
  const requiredFeeAtoms = policy.atomsPerKcu !== undefined ? burn + publishedRateFee(transactionCostCu, policy.atomsPerKcu)
    : rule === 'consensus' ? minimumFeeAtoms : withShare > minimumFeeAtoms ? withShare : minimumFeeAtoms;
  const maxFeeAtoms = policy.maxFeeAtoms ?? DEFAULT_MAX_FEE_MULTIPLE * requiredFeeAtoms;
  return { wireBytes: shape.wireBytes, linearCostCu, transactionCostCu, byteFeeAtoms: byte, tokenOutputBurnAtoms: burn,
    cuShareAtoms: share, minimumFeeAtoms, requiredFeeAtoms, maxFeeAtoms, rule };
}
