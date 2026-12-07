/**
 * Accepted Lotus (XPI) consensus monetary schedule, rescaled to monthly steps.
 *
 * Source of truth:
 *   - tools/lotus-v2-reference/lotus_v2_reference/monetary.py (P05 / P06)
 *   - tools/lotus-v2-reference/lotus_v2_reference/calibration.py (RECOMMENDED)
 *   - docs/lotus-v2/tools/lotus_monetary_sim.py (PROPOSED, 2026-12-05 owner decision §4c)
 *
 * Consensus rules implemented:
 *   1. Bootstrap reserve: R_0 = 42,000,000,000,000 XPI, k_boot = 22.
 *      Each block issues B_n = max(1 atom, R_n >> k_boot), giving a half-life of
 *      2^22 * ln(2) / 262,980 ≈ 11.055 years (~132.7 months).
 *   2. Moving-reference adaptive tail (formula version 2, P06):
 *      T_{n+1} = isqrt(T_g^2 * W_n / A_n), with T_g = 2,400,000 XPI and
 *      A_n a carried exponential moving average of per-block work over 2^k_ref
 *      blocks (k_ref = 19 -> 524,288 blocks ≈ 1.994 years).
 *      Under steady work (W = A), the tail pays T_g at any work level.
 *   3. Fee burn (50% of fees burned, fees priced at P05 relay minimum):
 *      Half of ordinary transaction fees are burned (owner decision 2026-12-06;
 *      the block-level Q burn floor was retired on launch profiles). At the P05
 *      sqrt(I_sub)-indexed relay minimum, burns stay <5% of gross issuance near
 *      tipping and <1% of the tail at maturity.
 */

export const LOTUS_CONSENSUS = {
  ATOMS_PER_XPI: 1_000_000,
  BLOCK_SECONDS: 120,
  BLOCKS_PER_DAY: 720,
  DAYS_PER_YEAR: 365.25,
  BLOCKS_PER_YEAR: 262_980,
  BLOCKS_PER_MONTH: 21_915, // 262_980 / 12 exact
  RESERVE_0_XPI: 42_000_000_000_000,
  K_BOOT: 22,
  B_0_XPI: 42_000_000_000_000 / 2 ** 22, // 10,013,580.322265625 XPI
  BOOT_HALF_LIFE_YEARS: (2 ** 22 * Math.LN2) / 262_980, // ~11.055 years
  T_G_XPI: 2_400_000,
  K_REF: 19,
  REF_WINDOW_BLOCKS: 2 ** 19, // 524,288 blocks
  REF_WINDOW_YEARS: 2 ** 19 / 262_980, // ~1.9936 years
  T_INDEX_XPI: 7_000,
  E_MIN: 2 ** 34, // 17,179,869,184 cu (P05)
  PAYMENT_CU: 1537, // standard 1-in/2-out keyhash payment (P05)
  COINBASE_ONLY_CU: 1438,
} as const;

export interface PriorDoc {
  name: string;
  value: string;
  source: 'consensus' | 'literature' | 'judgement';
  note: string;
}

export const LOTUS_MONETARY_PRIORS: readonly PriorDoc[] = [
  {
    name: 'RESERVE_0_XPI',
    value: '42,000,000,000,000 XPI',
    source: 'consensus',
    note: 'Bootstrap reserve R_0 (2026-12-05 accepted profile, calibration.RECOMMENDED).',
  },
  {
    name: 'K_BOOT',
    value: '22 (~11.06 yr half-life)',
    source: 'consensus',
    note: 'Per-block bootstrap right-shift B_n = R_n >> 22.',
  },
  {
    name: 'T_G_XPI',
    value: '2,400,000 XPI / block',
    source: 'consensus',
    note: 'Steady-work tail subsidy T_g under moving-reference formula v2 (P06).',
  },
  {
    name: 'K_REF',
    value: '19 (~1.99 yr EMA window)',
    source: 'consensus',
    note: 'Carried work-average window 2^19 = 524,288 blocks; tail = T_g * sqrt(W / A).',
  },
  {
    name: 'T_INDEX_XPI',
    value: '7,000 XPI',
    source: 'consensus',
    note: 'P05 fee-index tail anchor at W_g; keeps fee burn <5% near tipping and <1% at maturity.',
  },
];

export interface LotusMonetaryState {
  month: number;
  reserveXpi: number;
  supplyXpi: number;
  cumulativeBootstrapXpi: number;
  cumulativeTailXpi: number;
  cumulativeBurnXpi: number;
  /** Per-block PoW work as a multiple of genesis work W_g (> 0). */
  workMultiple: number;
  /** Carried 2-year moving-average work A / W_g (> 0). */
  refWorkMultiple: number;
  tailPerBlockXpi: number;
  bootstrapPerBlockXpi: number;
}

export interface LotusMonetaryStepInput {
  /** Current per-block PoW work as a multiple of W_g (> 0). */
  workMultiple: number;
  /** On-chain standard payments per day across the network (default 0). */
  txPerDay?: number;
  /** Optional explicit non-fee burn as an annual fraction of supply (default 0, capped at 0.005). */
  explicitBurnAnnualRate?: number;
  /** Optional ASERT block-rate multiplier for the step (default 1.0, clamped to [0.6, 1.65]). */
  blockRateMultiplier?: number;
}

export interface LotusMonetaryStepResult {
  state: LotusMonetaryState;
  bootstrapIssuedXpi: number;
  tailIssuedXpi: number;
  feeBurnXpi: number;
  explicitBurnXpi: number;
  grossIssuedXpi: number;
  netIssuedXpi: number;
  /** Annualized issuance components as % of pre-step circulating supply. */
  annualizedBootstrapPct: number;
  annualizedTailPct: number;
  annualizedBurnPct: number;
  annualizedNetIssuancePct: number;
  /** Total burns as a percentage of gross issuance for this month. */
  burnShareOfGrossPct: number;
  /** Multiplicative supply change (newSupply / prevSupply). */
  supplyGrowthFactor: number;
}

const BOOT_DECAY_PER_BLOCK = 1 - 2 ** -LOTUS_CONSENSUS.K_BOOT;
const MAX_TAIL_RATIO = Math.sqrt(LOTUS_CONSENSUS.REF_WINDOW_BLOCKS); // 2^(k_ref / 2)

/**
 * Compute exact integer square root for non-negative BigInt (Newton's method).
 */
export function bigintIsqrt(n: bigint): bigint {
  if (n < 0n) throw new RangeError('bigintIsqrt requires non-negative input');
  if (n < 2n) return n;
  let x = 1n << BigInt((n.toString(2).length + 1) >> 1);
  while (true) {
    const next = (x + n / x) >> 1n;
    if (next >= x) return x;
    x = next;
  }
}

/**
 * Exact integer moving-reference tail: isqrt(T_g^2 * W // A).
 * Matches lotus_v2_reference.monetary.moving_tail.
 */
export function exactMovingTail(tgAtoms: bigint, work: bigint, refWork: bigint): bigint {
  if (work <= 0n || refWork <= 0n) {
    throw new RangeError('work and refWork must be positive');
  }
  return bigintIsqrt((tgAtoms * tgAtoms * work) / refWork);
}

/**
 * Exact integer bootstrap recurrence over `blocks` blocks:
 * R_{n+1} = R_n - max(1, R_n >> k_boot).
 * Matches lotus_monetary_sim.bootstrap_exact.
 */
export function exactBootstrapAdvance(
  reserveAtoms: bigint,
  kBoot: number,
  blocks: number,
): { reserveAtoms: bigint; issuedAtoms: bigint } {
  let r = reserveAtoms;
  const shift = BigInt(kBoot);
  for (let i = 0; i < blocks; i += 1) {
    if (r <= 0n) break;
    const pay = r >> shift;
    r -= pay > 1n ? pay : 1n;
  }
  return { reserveAtoms: r, issuedAtoms: reserveAtoms - r };
}

/**
 * Burned half of transaction fees per block in XPI (50% of fees burned, with
 * fees at the P05 sqrt(I_sub)-indexed relay minimum).
 *
 * Owner decision 2026-12-06 retired the block-level quadratic floor Q on launch
 * profiles; consensus burns half of ordinary fees (and the other unburned half
 * goes to the miner coinbase).
 */
export function feeBurnPerBlockXpi(
  txPerBlock: number,
  subsidyPerBlockXpi: number,
  workMultiple: number,
): number {
  const maxTx = LOTUS_CONSENSUS.E_MIN / LOTUS_CONSENSUS.PAYMENT_CU;
  const tx = Math.max(0, Math.min(txPerBlock, maxTx));
  if (tx <= 0) {
    return 0;
  }
  const safeWork = Math.max(1e-6, workMultiple);
  const index = Math.max(0, (subsidyPerBlockXpi / LOTUS_CONSENSUS.T_INDEX_XPI) / safeWork);
  const sqrtI = Math.sqrt(index);
  // 50% burned share of the P05 sqrt(I_sub)-indexed relay minimum (4 atoms/cu at I_sub = 1).
  const burnedAtoms = LOTUS_CONSENSUS.PAYMENT_CU * 4 * tx * sqrtI;
  return burnedAtoms / LOTUS_CONSENSUS.ATOMS_PER_XPI;
}

/** @deprecated Alias kept for backward compatibility; use feeBurnPerBlockXpi. */
export const p05FeeBurnPerBlockXpi = feeBurnPerBlockXpi;

/**
 * Create an initial Lotus monetary state.
 *
 * At `initialChainMonths = 0` (genesis), circulating supply starts at 1 day of
 * initial bootstrap issuance (matching `lotus_monetary_sim.py` L262) so ratios
 * are well-defined without inventing an arbitrary starting percentage.
 * Pass `initialChainMonths > 0` to fast-forward the exact recurrence to a mature
 * chain age at steady work.
 */
export function createLotusMonetaryState(options?: {
  initialChainMonths?: number;
  initialWorkMultiple?: number;
}): LotusMonetaryState {
  const initialWork = Math.max(1e-6, options?.initialWorkMultiple ?? 1);
  const initialDaySupply = LOTUS_CONSENSUS.B_0_XPI * LOTUS_CONSENSUS.BLOCKS_PER_DAY;
  let state: LotusMonetaryState = {
    month: 0,
    reserveXpi: LOTUS_CONSENSUS.RESERVE_0_XPI - initialDaySupply,
    supplyXpi: initialDaySupply,
    cumulativeBootstrapXpi: initialDaySupply,
    cumulativeTailXpi: 0,
    cumulativeBurnXpi: 0,
    workMultiple: initialWork,
    refWorkMultiple: initialWork,
    tailPerBlockXpi: LOTUS_CONSENSUS.T_G_XPI,
    bootstrapPerBlockXpi: LOTUS_CONSENSUS.B_0_XPI,
  };

  const warmupMonths = Math.max(0, Math.floor(options?.initialChainMonths ?? 0));
  for (let m = 0; m < warmupMonths; m += 1) {
    state = stepLotusMonetaryMonth(state, { workMultiple: initialWork }).state;
  }
  return { ...state, month: 0 };
}

/**
 * Advance the Lotus monetary state by one calendar month (21,915 blocks at 1x rate).
 * Uses the exact float64 equivalents of `lotus_monetary_sim.py` L340-386, verified
 * against the exact integer recurrence in `lotusMonetary.test.ts`.
 */
export function stepLotusMonetaryMonth(
  prev: LotusMonetaryState,
  input: LotusMonetaryStepInput,
): LotusMonetaryStepResult {
  const work = Math.max(1e-6, input.workMultiple);
  const rateMult = Math.max(0.6, Math.min(1.65, input.blockRateMultiplier ?? 1.0));
  const blocks = LOTUS_CONSENSUS.BLOCKS_PER_MONTH * rateMult;

  // 1. Bootstrap reserve decay: R_new = R * (1 - 2^-k_boot)^blocks
  const nextReserve = prev.reserveXpi * Math.pow(BOOT_DECAY_PER_BLOCK, blocks);
  const bootstrapIssuedXpi = Math.max(0, prev.reserveXpi - nextReserve);
  const bootstrapPerBlockXpi = bootstrapIssuedXpi / blocks;

  // 2. Moving-reference work EMA & tail issuance:
  //    ref_new = W + (ref_old - W) * exp(-blocks / 2^k_ref)
  //    tail_now = T_g * sqrt(W / ref_new)
  //    tail_issued = tail_prev + (blocks - 1) * T_g * sqrt(W / sqrt(ref_old * ref_new))
  const refOld = Math.max(1e-6, prev.refWorkMultiple);
  const refNew = Math.max(
    1e-6,
    work + (refOld - work) * Math.exp(-blocks / LOTUS_CONSENSUS.REF_WINDOW_BLOCKS),
  );
  const tailRatioNow = Math.min(MAX_TAIL_RATIO, Math.sqrt(work / refNew));
  const tailRatioMid = Math.min(MAX_TAIL_RATIO, Math.sqrt(work / Math.sqrt(refOld * refNew)));
  const tailPerBlockXpi = LOTUS_CONSENSUS.T_G_XPI * tailRatioNow;
  const tailIssuedXpi =
    prev.tailPerBlockXpi + Math.max(0, blocks - 1) * LOTUS_CONSENSUS.T_G_XPI * tailRatioMid;

  const grossIssuedXpi = bootstrapIssuedXpi + tailIssuedXpi;
  const subsidyPerBlockXpi = bootstrapPerBlockXpi + tailPerBlockXpi;

  // 3. 50% fee burn (fees at P05 relay minimum) + optional explicit burn
  const txPerBlock = Math.max(0, (input.txPerDay ?? 0) / LOTUS_CONSENSUS.BLOCKS_PER_DAY);
  const burnPerBlockXpi = feeBurnPerBlockXpi(txPerBlock, subsidyPerBlockXpi, work);
  const rawFeeBurnXpi = burnPerBlockXpi * blocks;
  const explicitRate = Math.max(0, Math.min(0.005, input.explicitBurnAnnualRate ?? 0));
  const rawExplicitBurnXpi = (explicitRate / 12) * prev.supplyXpi;

  // Burns cannot exceed available supply + new gross issuance.
  const maxBurnable = Math.max(0, prev.supplyXpi + grossIssuedXpi - 1);
  const totalRawBurn = rawFeeBurnXpi + rawExplicitBurnXpi;
  const burnScale = totalRawBurn > maxBurnable && totalRawBurn > 0 ? maxBurnable / totalRawBurn : 1;
  const feeBurnXpi = rawFeeBurnXpi * burnScale;
  const explicitBurnXpi = rawExplicitBurnXpi * burnScale;
  const totalBurnXpi = feeBurnXpi + explicitBurnXpi;

  const netIssuedXpi = grossIssuedXpi - totalBurnXpi;
  const nextSupply = Math.max(1, prev.supplyXpi + netIssuedXpi);

  // Use average supply over the step so month-1 genesis rates remain meaningful and finite.
  const denomSupply = Math.max(1, 0.5 * (prev.supplyXpi + nextSupply));
  const annualizedBootstrapPct = (bootstrapIssuedXpi * 12 / denomSupply) * 100;
  const annualizedTailPct = (tailIssuedXpi * 12 / denomSupply) * 100;
  const annualizedBurnPct = (totalBurnXpi * 12 / denomSupply) * 100;
  const annualizedNetIssuancePct = (netIssuedXpi * 12 / denomSupply) * 100;
  const burnShareOfGrossPct = grossIssuedXpi > 0 ? (totalBurnXpi / grossIssuedXpi) * 100 : 0;

  const state: LotusMonetaryState = {
    month: prev.month + 1,
    reserveXpi: nextReserve,
    supplyXpi: nextSupply,
    cumulativeBootstrapXpi: prev.cumulativeBootstrapXpi + bootstrapIssuedXpi,
    cumulativeTailXpi: prev.cumulativeTailXpi + tailIssuedXpi,
    cumulativeBurnXpi: prev.cumulativeBurnXpi + totalBurnXpi,
    workMultiple: work,
    refWorkMultiple: refNew,
    tailPerBlockXpi,
    bootstrapPerBlockXpi,
  };

  return {
    state,
    bootstrapIssuedXpi,
    tailIssuedXpi,
    feeBurnXpi,
    explicitBurnXpi,
    grossIssuedXpi,
    netIssuedXpi,
    annualizedBootstrapPct,
    annualizedTailPct,
    annualizedBurnPct,
    annualizedNetIssuancePct,
    burnShareOfGrossPct,
    supplyGrowthFactor: nextSupply / Math.max(1, prev.supplyXpi),
  };
}
