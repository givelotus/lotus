/**
 * Deterministic Lotus V2 Network Stats & PoW Energy-Spend XPI Price Oracle.
 *
 * Implements the `/v1/explorer/stats`, `/v1/explorer/stats/history`,
 * `/v1/explorer/price`, and `/v1/explorer/price/history` calculations
 * specified in `docs/lotus-v2/explorer-api.md` (Issue #47 + PoW AVU oracle).
 *
 * 1 AVU === 1 kWh === 3.6e6 Joules.
 * All returned numeric fields are canonical decimal or unsigned integer strings
 * matching the `/v1/explorer` schema contract (no JSON numbers).
 */

import {add, decimalText, divide, multiply, parseDecimal, rational, type Rational} from './exact-decimal.js';

export const ATOMS_PER_XPI = 1_000_000n;
export const JOULES_PER_KWH = 3_600_000;
export const TARGET_BLOCK_INTERVAL_SECS = 120;
export const DEFAULT_WINDOW_BLOCKS = 144;
export const MAX_WINDOW_BLOCKS = 720;
export const METHODOLOGY_VERSION = 'pow-avu-v2';

export interface EfficiencyScheduleEntry {
  /** Effective UTC date (YYYY-MM-DD, inclusive). */
  effectiveDate: string;
  /** Effective UNIX timestamp in seconds (inclusive). */
  effectiveUnix: number;
  algorithm: string;
  hardwareProfile: string;
  /** Fleet energy efficiency in Joules per Gigahash (J/GH). */
  efficiencyJPerGh: string | number;
  exactRatio?: {numerator:string; denominator:string};
  observationId?: string;
  status?: string;
}

export interface ElectricityRateEntry {
  /** Effective UTC date (YYYY-MM-DD, inclusive). */
  effectiveDate: string;
  /** Effective UNIX timestamp in seconds (inclusive). */
  effectiveUnix: number;
  /** Electricity price in USD per kWh ($/kWh). */
  usdPerKwh: string | number;
  observationId?: string;
  status?: string;
  rateSource: string;
}

// Schedules come from versioned source records, not guessed constants.
export const DEFAULT_EFFICIENCY_SCHEDULE: readonly EfficiencyScheduleEntry[] = Object.freeze([]);
export const DEFAULT_ELECTRICITY_RATE_SCHEDULE: readonly ElectricityRateEntry[] = Object.freeze([]);

export interface BlockMetricInput {
  height: bigint;
  /** Block timestamp in UNIX seconds. */
  time: number;
  /** Compact target nBits (u32). */
  bits: bigint;
  /** Total coinbase subsidy in atoms (miner + staker + treasury). */
  totalSubsidyAtoms: bigint | null;
  /** Miner share of subsidy + miner share of fees, in atoms. */
  minerRewardAtoms: bigint | null;
  /** Only the qualified gross native coinbase payout is available from the public index. */
  coinbasePayoutAtoms?: bigint | null;
  /** Staker share in atoms (0n if none). */
  stakerRewardAtoms?: bigint | null;
  /** Treasury share in atoms (0n if none). */
  treasuryRewardAtoms?: bigint | null;
  /** Protocol-burned native XPI in this block (50% base fee burn + explicit native burn + expiry sweeps), in atoms. */
  burnedAtoms?: bigint | null;
  /** Number of non-coinbase transactions in this block. */
  nonCoinbaseTxCount?: number;
}

export interface MempoolSummaryInput {
  txCount: bigint;
  bytes: bigint;
  minFeePerKbAtoms: bigint;
}

export interface MiningPoolTelemetryInput {
  feeBps: bigint;
  activeWorkers: bigint;
  shareWindowSecs: bigint;
  blocksFound: bigint;
  payoutCount: bigint;
  observedAt: string;
}

export interface SupplyReconciliationInput {
  /** Reconciled native-XPI spendable UTXO sum in atoms; null if not yet reconciled. */
  circulatingAtoms: bigint | null;
  /** Cumulative protocol-burned native XPI in atoms through tip; null if unavailable. */
  cumulativeBurnedAtoms: bigint | null;
  /** Cumulative gross minted subsidy in atoms through tip; null if unavailable. */
  grossIssuanceAtoms: bigint | null;
}

export type RewardBasis = 'verified_miner_reward' | 'native_coinbase_payout';

export interface OracleScheduleOptions {
  rewardBasis?: RewardBasis;
  efficiencySchedule?: readonly EfficiencyScheduleEntry[];
  electricitySchedule?: readonly ElectricityRateEntry[];
  observedAt?: string;
}

/** Decode Bitcoin/Lotus compact target `nBits` (u32) to exact 256-bit target integer. */
export function compactBitsToTarget(bits: bigint): bigint {
  if (bits < 0n || bits > 0xffff_ffffn) throw new Error('Invalid compact nBits');
  const exponent = Number((bits >> 24n) & 0xffn);
  const mantissa = bits & 0x007f_ffffn;
  const negative = (bits & 0x0080_0000n) !== 0n;
  if (negative || mantissa === 0n) return 0n;
  if (exponent <= 3) return mantissa >> BigInt(8 * (3 - exponent));
  return mantissa << BigInt(8 * (exponent - 3));
}

const TWO_256 = 1n << 256n;
const MAX_TARGET_BITS = 0x1d00ffffn;
const DIFF1_TARGET = compactBitsToTarget(MAX_TARGET_BITS);

/** Expected hashes to find a block at compact target `bits`: floor(2^256 / (target + 1)). */
export function expectedHashesPerBlock(bits: bigint): bigint {
  const target = compactBitsToTarget(bits);
  if (target <= 0n || target >= TWO_256) return 0n;
  return TWO_256 / (target + 1n);
}

/** Difficulty relative to diff-1 target (0x1d00ffff), formatted as fixed decimal string. */
export function difficultyFromBits(bits: bigint): number {
  const target = compactBitsToTarget(bits);
  if (target <= 0n) return 0;
  // Scale by 1e6 in BigInt to preserve precision across arbitrary 256-bit targets
  const scaled = (DIFF1_TARGET * 1_000_000n) / target;
  return Number(scaled) / 1_000_000;
}

export function selectScheduleEntry<T extends { effectiveUnix: number }>(
  schedule: readonly T[],
  unixTime: number,
): T | null {
  let chosen: T | null = null;
  for (const entry of schedule) {
    if (entry.effectiveUnix <= unixTime && (!chosen || entry.effectiveUnix >= chosen.effectiveUnix)) {
      chosen = entry;
    }
  }
  return chosen;
}

function formatDecimal(value: number, decimals: number): string {
  if (!Number.isFinite(value) || value < 0) return (0).toFixed(decimals);
  return value.toFixed(decimals);
}

function sumKnown(values: readonly (bigint | null)[]): bigint | null {
  let total = 0n;
  for (const value of values) {
    if (value === null) return null;
    total += value;
  }
  return total;
}

function atoms(value: bigint | null): string | null {
  return value === null ? null : value.toString();
}

function formatUint(value: number | bigint): string {
  if (typeof value === 'bigint') return (value < 0n ? 0n : value).toString();
  if (!Number.isFinite(value) || value <= 0) return '0';
  return BigInt(Math.round(value)).toString();
}

function isoUtc(unixSecs: number): string {
  return new Date(unixSecs * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function computeAvgIntervalSecs(windowBlocks: readonly BlockMetricInput[]): number | null {
  if (windowBlocks.length < 2) return null;
  const first = windowBlocks[0]!;
  const last = windowBlocks[windowBlocks.length - 1]!;
  const span = last.time - first.time;
  if (span <= 0) return null;
  return span / (windowBlocks.length - 1);
}

/** Exact per-date aggregate. Every priced group uses the same reward basis.
 * A missing work, payout or relevant assumption makes the corresponding
 * reference unavailable rather than substituting zero or a future observation.
 */
export interface WorkGroup {
  time: number;
  work: bigint | null;
  payoutAtoms: bigint | null;
}
export function computeReference(groups: readonly WorkGroup[], options: OracleScheduleOptions) {
  let energy: Rational | null = rational(0n);
  let usd: Rational | null = rational(0n);
  let payout: bigint | null = 0n;
  const efficiencies = new Map<string, EfficiencyScheduleEntry>();
  const rates = new Map<string, ElectricityRateEntry>();
  for (const group of groups) {
    const eff = selectScheduleEntry(options.efficiencySchedule ?? DEFAULT_EFFICIENCY_SCHEDULE, group.time);
    const rate = selectScheduleEntry(options.electricitySchedule ?? DEFAULT_ELECTRICITY_RATE_SCHEDULE, group.time);
    if (eff) efficiencies.set(eff.observationId ?? eff.effectiveDate, eff);
    if (rate) rates.set(rate.observationId ?? rate.effectiveDate, rate);
    const e = eff ? (eff.exactRatio
      ? rational(BigInt(eff.exactRatio.numerator), BigInt(eff.exactRatio.denominator))
      : parseDecimal(eff.efficiencyJPerGh)) : null;
    const r = rate ? parseDecimal(rate.usdPerKwh) : null;
    const groupEnergy = group.work !== null && group.work > 0n && e && e.n > 0n
      ? multiply(rational(group.work, 3_600_000_000_000_000n), e) : null;
    energy = energy && groupEnergy ? add(energy, groupEnergy) : null;
    usd = usd && groupEnergy && r && r.n > 0n ? add(usd, multiply(groupEnergy, r)) : null;
    payout = payout !== null && group.payoutAtoms !== null ? payout + group.payoutAtoms : null;
  }
  const denominator = payout !== null && payout > 0n && groups.length ? rational(payout, ATOMS_PER_XPI) : null;
  return {
    energy, payout,
    avu: energy && denominator ? decimalText(divide(energy, denominator)) : null,
    usd: usd && denominator ? decimalText(divide(usd, denominator)) : null,
    efficiencies: [...efficiencies.values()], rates: [...rates.values()],
  };
}

function snapshotForWindow(windowSlice: readonly BlockMetricInput[], options: OracleScheduleOptions) {
  const tip = windowSlice[windowSlice.length - 1]!;
  const basis = options.rewardBasis ?? 'verified_miner_reward';
  // Genesis is not a mining reward observation. Exclude its work and payout
  // together, never mix denominators from different height scopes.
  const priceBlocks = basis === 'native_coinbase_payout' ? windowSlice.filter(b => b.height > 0n) : windowSlice;
  const groups = priceBlocks.map(b => ({
    time: b.time, work: expectedHashesPerBlock(b.bits),
    payoutAtoms: basis === 'native_coinbase_payout' ? b.coinbasePayoutAtoms ?? null : b.minerRewardAtoms,
  }));
  const reference = computeReference(groups, options);
  const totalExpectedHashes = windowSlice.reduce((sum,b) => sum + expectedHashesPerBlock(b.bits), 0n);
  const count = BigInt(windowSlice.length);
  const priceCount = BigInt(groups.length);
  const avgExpectedHashes = totalExpectedHashes / count;
  const minerReward = sumKnown(windowSlice.map(b => b.minerRewardAtoms));
  const interval = computeAvgIntervalSecs(windowSlice);
  const hashrate = interval === null ? null : Number(avgExpectedHashes) / interval;
  const eff = reference.efficiencies.length === 1 ? reference.efficiencies[0]! : null;
  const rate = reference.rates.length === 1 ? reference.rates[0]! : null;
  return {
    asset: 'XPI',
    kind: 'energy_spend_reference',
    methodology_version: METHODOLOGY_VERSION,
    observed_at: options.observedAt ?? isoUtc(tip.time),
    window_blocks: String(windowSlice.length),
    calculation_coverage: {
      from_height: windowSlice[0]!.height.toString(), through_height: tip.height.toString(),
      priced_blocks: priceCount.toString(), complete_assumptions: reference.energy !== null && reference.usd !== null,
    },
    avu_per_xpi: reference.avu,
    usd_per_xpi: reference.usd,
    kwh_per_block: reference.energy && priceCount > 0n ? decimalText(divide(reference.energy, rational(priceCount))) : null,
    expected_hashes_per_block: avgExpectedHashes.toString(),
    hashrate_hs: hashrate === null ? null : formatUint(hashrate),
    avg_miner_reward_atoms: minerReward === null ? null : (minerReward / count).toString(),
    ...(basis === 'native_coinbase_payout' ? {
      avg_coinbase_payout_atoms: reference.payout === null || priceCount === 0n ? null : (reference.payout / priceCount).toString(),
    } : {}),
    assumptions: {
      reward_basis: basis,
      algorithm: 'BLAKE3',
      hardware_profile: eff?.hardwareProfile ?? (reference.efficiencies.length > 1 ? 'multiple' : 'unavailable'),
      efficiency_j_per_gh: eff ? String(eff.efficiencyJPerGh) : null,
      usd_per_kwh: rate ? String(rate.usdPerKwh) : null,
      rate_source: rate?.rateSource ?? null,
      rate_effective_date: rate?.effectiveDate ?? null,
      efficiency_observations: reference.efficiencies.map(e => ({id:e.observationId ?? null, effective_date:e.effectiveDate, decimal_value:String(e.efficiencyJPerGh), exact_ratio:e.exactRatio ?? null, status:e.status ?? 'unspecified'})),
      electricity_observations: reference.rates.map(r => ({id:r.observationId ?? null, effective_date:r.effectiveDate, decimal_value:String(r.usdPerKwh), status:r.status ?? 'unspecified'})),
    },
  };
}

export function computeEnergyPriceSnapshot(
  blocksAsc: readonly BlockMetricInput[],
  options: OracleScheduleOptions & { windowBlocks?: number } = {},
) {
  if (blocksAsc.length === 0) throw new Error('At least one canonical block is required');
  const reqWindow = options.windowBlocks ?? DEFAULT_WINDOW_BLOCKS;
  if (!Number.isInteger(reqWindow) || reqWindow < 1 || reqWindow > MAX_WINDOW_BLOCKS) {
    throw new Error(`window_blocks must be in 1..${MAX_WINDOW_BLOCKS}`);
  }
  return snapshotForWindow(blocksAsc.slice(-reqWindow), options);
}

export type HistoryInterval = '1h' | '1d';

function bucketSeconds(interval: HistoryInterval): number {
  return interval === '1h' ? 3600 : 86400;
}

function groupIntoBuckets(
  blocksAsc: readonly BlockMetricInput[],
  interval: HistoryInterval,
): { bucketStart: number; blocks: BlockMetricInput[] }[] {
  const step = bucketSeconds(interval);
  const buckets = new Map<number, BlockMetricInput[]>();
  for (const b of blocksAsc) {
    const start = Math.floor(b.time / step) * step;
    const list = buckets.get(start);
    if (list) list.push(b);
    else buckets.set(start, [b]);
  }
  return [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([bucketStart, blocks]) => ({ bucketStart, blocks }));
}

export function computeEnergyPriceHistory(
  blocksAsc: readonly BlockMetricInput[],
  options: OracleScheduleOptions & { interval: HistoryInterval },
) {
  const effSchedule = options.efficiencySchedule ?? DEFAULT_EFFICIENCY_SCHEDULE;
  const rateSchedule = options.electricitySchedule ?? DEFAULT_ELECTRICITY_RATE_SCHEDULE;
  return groupIntoBuckets(blocksAsc, options.interval).map(({ bucketStart, blocks }) => {
    const first = blocks[0]!;
    const last = blocks[blocks.length - 1]!;
    const snap = snapshotForWindow(blocks, {
      efficiencySchedule: effSchedule,
      electricitySchedule: rateSchedule,
      ...(options.rewardBasis ? { rewardBasis: options.rewardBasis } : {}),
      observedAt: isoUtc(last.time),
    });
    const avgDiff = blocks.reduce((acc, b) => acc + difficultyFromBits(b.bits), 0) / blocks.length;
    return {
      bucket_start: isoUtc(bucketStart),
      provisional: true,
      from_height: first.height.toString(),
      through_height: last.height.toString(),
      avu_per_xpi: snap.avu_per_xpi,
      usd_per_xpi: snap.usd_per_xpi,
      avg_difficulty: formatDecimal(avgDiff, 6),
      hashrate_hs: snap.hashrate_hs,
      avg_miner_reward_atoms: snap.avg_miner_reward_atoms,
      ...(options.rewardBasis === 'native_coinbase_payout' ? {
        avg_coinbase_payout_atoms: snap.avg_coinbase_payout_atoms,
        reward_basis: options.rewardBasis,
      } : {}),
      efficiency_j_per_gh: snap.assumptions.efficiency_j_per_gh,
      usd_per_kwh: snap.assumptions.usd_per_kwh,
    };
  });
}

export function computeNetworkStatsSnapshot(
  blocksAsc: readonly BlockMetricInput[],
  extras: {
    windowBlocks?: number;
    observedAt?: string;
    supply?: SupplyReconciliationInput;
    mempool?: MempoolSummaryInput | null;
    miningPool?: MiningPoolTelemetryInput | null;
  } = {},
) {
  if (blocksAsc.length === 0) throw new Error('At least one canonical block is required');
  const reqWindow = extras.windowBlocks ?? DEFAULT_WINDOW_BLOCKS;
  if (!Number.isInteger(reqWindow) || reqWindow < 1 || reqWindow > MAX_WINDOW_BLOCKS) {
    throw new Error(`window_blocks must be in 1..${MAX_WINDOW_BLOCKS}`);
  }
  const windowSlice = blocksAsc.slice(-reqWindow);
  const tip = windowSlice[windowSlice.length - 1]!;
  const avgIntervalSecs = computeAvgIntervalSecs(windowSlice);

  let totalExpectedHashes = 0n;
  const windowSubsidyAtoms = sumKnown(windowSlice.map(b => b.totalSubsidyAtoms));
  const windowBurnedAtoms = sumKnown(windowSlice.map(b => b.burnedAtoms ?? null));
  let nonCoinbaseTxCount = 0;
  for (const b of windowSlice) {
    totalExpectedHashes += expectedHashesPerBlock(b.bits);
    nonCoinbaseTxCount += b.nonCoinbaseTxCount ?? 0;
  }
  const avgExpectedHashes = totalExpectedHashes / BigInt(windowSlice.length);
  const hashrateHs = avgIntervalSecs === null ? null : Number(avgExpectedHashes) / avgIntervalSecs;
  const difficulty = difficultyFromBits(tip.bits);

  const supply = extras.supply ?? {
    circulatingAtoms: null,
    cumulativeBurnedAtoms: null,
    grossIssuanceAtoms: null,
  };

  let annualizedInflationPct: string | null = null;
  if (supply.circulatingAtoms !== null && supply.circulatingAtoms > 0n && windowSubsidyAtoms !== null && windowBurnedAtoms !== null && avgIntervalSecs !== null) {
    const windowSecs = Math.max(1, avgIntervalSecs * windowSlice.length);
    const netWindowAtoms = Number(windowSubsidyAtoms - windowBurnedAtoms);
    const secsPerYear = 365.25 * 86400;
    const annualNetAtoms = (netWindowAtoms / windowSecs) * secsPerYear;
    const pct = (annualNetAtoms / Number(supply.circulatingAtoms)) * 100;
    annualizedInflationPct = Number.isFinite(pct) ? pct.toFixed(4) : null;
  }

  return {
    observed_at: extras.observedAt ?? isoUtc(tip.time),
    window_blocks: String(windowSlice.length),
    difficulty: formatDecimal(difficulty, 6),
    hashrate_hs: hashrateHs === null ? null : formatUint(hashrateHs),
    avg_block_interval_secs: avgIntervalSecs === null ? null : formatDecimal(avgIntervalSecs, 2),
    supply: {
      circulating_atoms: supply.circulatingAtoms === null ? null : supply.circulatingAtoms.toString(),
      cumulative_burned_atoms: supply.cumulativeBurnedAtoms === null ? null : supply.cumulativeBurnedAtoms.toString(),
      gross_issuance_atoms: supply.grossIssuanceAtoms === null ? null : supply.grossIssuanceAtoms.toString(),
      annualized_inflation_pct: annualizedInflationPct,
    },
    rewards: {
      total_subsidy_atoms: atoms(tip.totalSubsidyAtoms),
      miner_atoms: atoms(tip.minerRewardAtoms),
      staker_atoms: atoms(tip.stakerRewardAtoms ?? null),
      treasury_atoms: atoms(tip.treasuryRewardAtoms ?? null),
      burned_fees_atoms: atoms(tip.burnedAtoms ?? null),
      ...(tip.coinbasePayoutAtoms !== undefined ? { coinbase_payout_atoms: atoms(tip.coinbasePayoutAtoms) } : {}),
    },
    activity: {
      non_coinbase_tx_count: String(nonCoinbaseTxCount),
    },
    mempool: extras.mempool
      ? {
          tx_count: extras.mempool.txCount.toString(),
          bytes: extras.mempool.bytes.toString(),
          min_fee_per_kb_atoms: extras.mempool.minFeePerKbAtoms.toString(),
        }
      : null,
    mining_pool: extras.miningPool
      ? {
          fee_bps: extras.miningPool.feeBps.toString(),
          active_workers: extras.miningPool.activeWorkers.toString(),
          share_window_secs: extras.miningPool.shareWindowSecs.toString(),
          blocks_found: extras.miningPool.blocksFound.toString(),
          payout_count: extras.miningPool.payoutCount.toString(),
          observed_at: extras.miningPool.observedAt,
        }
      : null,
  };
}

export function computeNetworkStatsHistory(
  blocksAsc: readonly BlockMetricInput[],
  options: { interval: HistoryInterval },
) {
  const genesisComplete = blocksAsc.length > 0 && blocksAsc.every((block,i) =>
    block.height === BigInt(i) && (i === 0 || block.time >= blocksAsc[i-1]!.time));
  let cumulativeIssuance: bigint | null = genesisComplete ? 0n : null;
  let cumulativeBurned: bigint | null = genesisComplete ? 0n : null;
  return groupIntoBuckets(blocksAsc, options.interval).map(({ bucketStart, blocks }) => {
    const first = blocks[0]!;
    const last = blocks[blocks.length - 1]!;
    const bucketIssuance = sumKnown(blocks.map(b => b.totalSubsidyAtoms));
    const bucketBurned = sumKnown(blocks.map(b => b.burnedAtoms ?? null));
    let bucketNonCoinbaseTx = 0;
    let totalExpectedHashes = 0n;
    for (const b of blocks) {
      bucketNonCoinbaseTx += b.nonCoinbaseTxCount ?? 0;
      totalExpectedHashes += expectedHashesPerBlock(b.bits);
    }
    cumulativeIssuance = sumKnown([cumulativeIssuance, bucketIssuance]);
    cumulativeBurned = sumKnown([cumulativeBurned, bucketBurned]);
    const avgIntervalSecs = computeAvgIntervalSecs(blocks);
    const avgExpectedHashes = totalExpectedHashes / BigInt(blocks.length);
    const hashrateHs = avgIntervalSecs === null ? null : Number(avgExpectedHashes) / avgIntervalSecs;
    const avgDiff = blocks.reduce((acc, b) => acc + difficultyFromBits(b.bits), 0) / blocks.length;
    return {
      bucket_start: isoUtc(bucketStart),
      provisional: true,
      from_height: first.height.toString(),
      through_height: last.height.toString(),
      block_count: String(blocks.length),
      avg_difficulty: formatDecimal(avgDiff, 6),
      hashrate_hs: hashrateHs === null ? null : formatUint(hashrateHs),
      avg_block_interval_secs: avgIntervalSecs === null ? null : formatDecimal(avgIntervalSecs,2),
      non_coinbase_tx_count: String(bucketNonCoinbaseTx),
      issuance_atoms: atoms(bucketIssuance),
      burned_atoms: atoms(bucketBurned),
      cumulative_issuance_atoms: atoms(cumulativeIssuance),
      cumulative_burned_atoms: atoms(cumulativeBurned),
    };
  });
}
