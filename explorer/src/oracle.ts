/**
 * Deterministic Lotus V2 Network Stats & PoW Energy-Spend XPI Price Oracle.
 *
 * Implements the `/api/v1/explorer/stats`, `/api/v1/explorer/stats/history`,
 * `/api/v1/explorer/price`, and `/api/v1/explorer/price/history` calculations
 * specified in `docs/lotus/explorer-api.md` (Issue #47 + PoW AVU oracle).
 *
 * 1 AVU === 1 kWh === 3.6e6 Joules.
 * All returned numeric fields are canonical decimal or unsigned integer strings
 * matching the `/api/v1/explorer` schema contract (no JSON numbers).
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
  effectiveTo?: string | null;
  firstVerifiedAt?: string;
  lastVerifiedAt?: string;
  sourceUrl?: string;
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
  effectiveTo?: string | null;
  firstVerifiedAt?: string;
  lastVerifiedAt?: string;
  sourceUrl?: string;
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
  foundationRewardAtoms?: bigint | null;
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

export type RewardBasis = 'verified_miner_reward' | 'native_coinbase_payout_share';

/**
 * The owner's chosen basis for every priced network: half of each priced
 * native coinbase payout. Mirrors rewardShare in stats/oracle_web.go.
 */
export const REWARD_SHARE = { numerator: 1n, denominator: 2n } as const;

/** The response fields that name a basis: reward_basis, and reward_share for the payout share. */
export function rewardBasisFields(basis: RewardBasis) {
  return basis === 'native_coinbase_payout_share'
    ? { reward_basis: basis, reward_share: { numerator: REWARD_SHARE.numerator.toString(), denominator: REWARD_SHARE.denominator.toString() } }
    : { reward_basis: basis };
}

export interface OracleScheduleOptions {
  rewardBasis?: RewardBasis;
  efficiencySchedule?: readonly EfficiencyScheduleEntry[];
  electricitySchedule?: readonly ElectricityRateEntry[];
  observedAt?: string;
}

/** Decode canonical compact target `nBits`, or return zero for an invalid encoding. */
export function compactBitsToTarget(bits: bigint): bigint {
  if (bits < 0n || bits > 0xffff_ffffn) throw new Error('Invalid compact nBits');
  const exponent = Number(bits >> 24n);
  const mantissa = bits & 0x007f_ffffn;
  if ((bits & 0x0080_0000n) !== 0n || mantissa === 0n) return 0n;
  const target = exponent <= 3
    ? mantissa >> BigInt(8 * (3 - exponent))
    : mantissa << BigInt(8 * (exponent - 3));
  if (target === 0n || target >= TWO_256) return 0n;

  let byteLength = Math.ceil(target.toString(16).length / 2);
  let compact = byteLength <= 3
    ? target << BigInt(8 * (3 - byteLength))
    : target >> BigInt(8 * (byteLength - 3));
  if ((compact & 0x0080_0000n) !== 0n) {
    compact >>= 8n;
    byteLength++;
  }
  return ((BigInt(byteLength) << 24n) | compact) === bits ? target : 0n;
}

const TWO_256 = 1n << 256n;
const MAX_TARGET_BITS = 0x1d00ffffn;
const DIFF1_TARGET = compactBitsToTarget(MAX_TARGET_BITS);

/** Expected hashes to find a block at compact target `bits`: floor(2^256 / (target + 1)). */
export function expectedHashesPerBlock(bits: bigint): bigint {
  const target = compactBitsToTarget(bits);
  if (target === 0n) return 0n;
  return TWO_256 / (target + 1n);
}

/** Difficulty relative to diff-1 target (0x1d00ffff), formatted as fixed decimal string. */
const DIFFICULTY_SCALE = 1_000_000_000_000_000_000n;
function scaledDifficulty(bits: bigint): bigint {
  const target = compactBitsToTarget(bits);
  return target > 0n ? DIFF1_TARGET * DIFFICULTY_SCALE / target : 0n;
}
export function difficultyFromBits(bits: bigint): number {
  return Number(scaledDifficulty(bits)) / Number(DIFFICULTY_SCALE);
}
function exactDifficulty(bits: bigint): string {
  const target=compactBitsToTarget(bits);
  return target>0n ? decimalText(rational(DIFF1_TARGET,target)) : '0';
}
function averageDifficulty(blocks: readonly Pick<BlockMetricInput, 'bits'>[]): string {
  return decimalText(rational(blocks.reduce((sum,b)=>sum+scaledDifficulty(b.bits),0n),
    BigInt(blocks.length)*DIFFICULTY_SCALE));
}
function estimatedHashrate(blocks:readonly BlockMetricInput[], work:bigint):string|null {
  if(blocks.length<2)return null;
  const span=blocks.at(-1)!.time-blocks[0]!.time;
  if(!Number.isSafeInteger(span)||span<=0)return null;
  const denominator=BigInt(span)*BigInt(blocks.length);
  const numerator=work*BigInt(blocks.length-1);
  return ((2n*numerator+denominator)/(2n*denominator)).toString();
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
  let hardwareKnown=0,electricityKnown=0;
  const contributions=new Map<string,{efficiency:string|null;electricity:string|null;groups:bigint;work:bigint|null;payout:bigint|null}>();
  const efficiencies = new Map<string, EfficiencyScheduleEntry>();
  const rates = new Map<string, ElectricityRateEntry>();
  for (const group of groups) {
    const eff = selectScheduleEntry(options.efficiencySchedule ?? DEFAULT_EFFICIENCY_SCHEDULE, group.time);
    const rate = selectScheduleEntry(options.electricitySchedule ?? DEFAULT_ELECTRICITY_RATE_SCHEDULE, group.time);
    if (eff) efficiencies.set(eff.observationId ?? eff.effectiveDate, eff);
    if (rate) rates.set(rate.observationId ?? rate.effectiveDate, rate);
    const efficiencyID=eff?(eff.observationId??eff.effectiveDate):null;
    const electricityID=rate?(rate.observationId??rate.effectiveDate):null;
    const key=JSON.stringify([efficiencyID,electricityID]);
    let contribution=contributions.get(key);
    if(!contribution){
      contribution={efficiency:efficiencyID,electricity:electricityID,groups:0n,work:0n,payout:0n};
      contributions.set(key,contribution);
    }
    contribution.groups++;
    contribution.work=contribution.work!==null&&group.work!==null&&group.work>0n?contribution.work+group.work:null;
    contribution.payout=contribution.payout!==null&&group.payoutAtoms!==null?contribution.payout+group.payoutAtoms:null;
    const e = eff ? (eff.exactRatio
      ? rational(BigInt(eff.exactRatio.numerator), BigInt(eff.exactRatio.denominator))
      : parseDecimal(eff.efficiencyJPerGh)) : null;
    const r = rate ? parseDecimal(rate.usdPerKwh) : null;
    if(e&&e.n>0n)hardwareKnown++;
    if(r&&r.n>0n)electricityKnown++;
    const groupEnergy = group.work !== null && group.work > 0n && e && e.n > 0n
      ? multiply(rational(group.work, 3_600_000_000_000_000n), e) : null;
    energy = energy && groupEnergy ? add(energy, groupEnergy) : null;
    usd = usd && groupEnergy && r && r.n > 0n ? add(usd, multiply(groupEnergy, r)) : null;
    payout = payout !== null && group.payoutAtoms !== null ? payout + group.payoutAtoms : null;
  }
  const share = (atoms: bigint | null) => atoms !== null && options.rewardBasis === 'native_coinbase_payout_share' ? atoms * REWARD_SHARE.numerator / REWARD_SHARE.denominator : atoms;
  payout = share(payout);
  for (const contribution of contributions.values()) contribution.payout = share(contribution.payout);
  const denominator = payout !== null && payout > 0n && groups.length ? rational(payout, ATOMS_PER_XPI) : null;
  return {
    energy, payout, hardwareKnown,electricityKnown,
    avu: energy && denominator ? decimalText(divide(energy, denominator)) : null,
    usd: usd && denominator ? decimalText(divide(usd, denominator)) : null,
    efficiencies: [...efficiencies.values()], rates: [...rates.values()],
    contributions:[...contributions.values()].map(g=>({efficiency_observation_id:g.efficiency,electricity_observation_id:g.electricity,
      group_count:g.groups.toString(),expected_work:g.work?.toString()??null,reward_atoms:g.payout?.toString()??null})),
  };
}

function snapshotForWindow(windowSlice: readonly BlockMetricInput[], options: OracleScheduleOptions) {
  const tip = windowSlice[windowSlice.length - 1]!;
  const basis = options.rewardBasis ?? 'verified_miner_reward';
  const payoutBasis = basis !== 'verified_miner_reward';
  // Genesis is not a mining reward observation. Exclude its work and payout
  // together, never mix denominators from different height scopes.
  const priceBlocks = payoutBasis ? windowSlice.filter(b => b.height > 0n) : windowSlice;
  const groups = priceBlocks.map(b => ({
    time: b.time, work: expectedHashesPerBlock(b.bits),
    payoutAtoms: payoutBasis ? b.coinbasePayoutAtoms ?? null : b.minerRewardAtoms,
  }));
  const reference = computeReference(groups, options);
  const totalExpectedHashes = windowSlice.reduce((sum,b) => sum + expectedHashesPerBlock(b.bits), 0n);
  const count = BigInt(windowSlice.length);
  const priceCount = BigInt(groups.length);
  const pricedWork=groups.reduce((sum,g)=>sum+(g.work??0n),0n);
  const avgExpectedHashes = priceCount>0n?pricedWork/priceCount:0n;
  const minerReward = sumKnown(windowSlice.map(b => b.minerRewardAtoms));
  const grossPayout = sumKnown(groups.map(g => g.payoutAtoms));
  const hashrate = estimatedHashrate(windowSlice,totalExpectedHashes);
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
      priced_blocks: priceCount.toString(),
      work_known_blocks:String(groups.filter(g=>g.work!==null&&g.work>0n).length),
      payout_known_blocks:String(groups.filter(g=>g.payoutAtoms!==null).length),
      hardware_input_blocks:String(reference.hardwareKnown),electricity_input_blocks:String(reference.electricityKnown),
      expected_work_sum:groups.every(g=>g.work!==null&&g.work>0n)?pricedWork.toString():null,
      matching_reward_atoms:reference.payout?.toString()??null,
      complete_assumptions: reference.hardwareKnown===groups.length&&reference.electricityKnown===groups.length&&groups.length>0,
    },
    calculation_inputs:reference.contributions,
    avu_per_xpi: reference.avu,
    usd_per_xpi: reference.usd,
    kwh_per_block: reference.energy && priceCount > 0n ? decimalText(divide(reference.energy, rational(priceCount))) : null,
    expected_hashes_per_block: avgExpectedHashes.toString(),
    hashrate_hs: hashrate,
    avg_miner_reward_atoms: minerReward === null ? null : (minerReward / count).toString(),
    ...(payoutBasis ? {
      avg_coinbase_payout_atoms: grossPayout === null || priceCount === 0n ? null : (grossPayout / priceCount).toString(),
    } : {}),
    assumptions: {
      ...rewardBasisFields(basis),
      algorithm: 'BLAKE3',
      hardware_profile: eff?.hardwareProfile ?? (reference.efficiencies.length > 1 ? 'multiple' : 'unavailable'),
      efficiency_j_per_gh: eff ? String(eff.efficiencyJPerGh) : null,
      usd_per_kwh: rate ? String(rate.usdPerKwh) : null,
      rate_source: rate?.rateSource ?? null,
      rate_effective_date: rate?.effectiveDate ?? null,
      rate_effective_to: rate?.effectiveTo ?? null,
      rate_carried_forward: rate?.effectiveTo ? tip.time>=Date.parse(rate.effectiveTo)/1000 : null,
      efficiency_observations: reference.efficiencies.map(e => ({id:e.observationId ?? null, effective_date:e.effectiveDate, effective_to:e.effectiveTo??null, first_verified_at:e.firstVerifiedAt??null,last_verified_at:e.lastVerifiedAt??null,source_url:e.sourceUrl??null, decimal_value:String(e.efficiencyJPerGh), exact_ratio:e.exactRatio ?? null, status:e.status ?? 'unspecified'})),
      electricity_observations: reference.rates.map(r => ({id:r.observationId ?? null, effective_date:r.effectiveDate, effective_to:r.effectiveTo??null, first_verified_at:r.firstVerifiedAt??null,last_verified_at:r.lastVerifiedAt??null,source_url:r.sourceUrl??null, decimal_value:String(r.usdPerKwh), status:r.status ?? 'unspecified'})),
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
    const avgDiff = averageDifficulty(blocks);
    return {
      bucket_start: isoUtc(bucketStart),
      provisional: true,
      from_height: first.height.toString(),
      through_height: last.height.toString(),
      block_count: String(blocks.length),
      calculation_coverage:snap.calculation_coverage,calculation_inputs:snap.calculation_inputs,
      avu_per_xpi: snap.avu_per_xpi,
      usd_per_xpi: snap.usd_per_xpi,
      avg_difficulty: avgDiff,
      hashrate_hs: snap.hashrate_hs,
      avg_miner_reward_atoms: snap.avg_miner_reward_atoms,
      ...(options.rewardBasis && options.rewardBasis !== 'verified_miner_reward' ? {
        avg_coinbase_payout_atoms: snap.avg_coinbase_payout_atoms,
        ...rewardBasisFields(options.rewardBasis),
      } : {}),
      efficiency_j_per_gh: snap.assumptions.efficiency_j_per_gh,
      usd_per_kwh: snap.assumptions.usd_per_kwh,
      rate_effective_date:snap.assumptions.rate_effective_date,
      rate_effective_to:snap.assumptions.rate_effective_to,
      rate_carried_forward:snap.assumptions.rate_carried_forward,
      electricity_observation_id:snap.assumptions.electricity_observations.length===1?snap.assumptions.electricity_observations[0]!.id:null,
      efficiency_observation_id:snap.assumptions.efficiency_observations.length===1?snap.assumptions.efficiency_observations[0]!.id:null,
      rate_source_status:snap.assumptions.electricity_observations.length===1?snap.assumptions.electricity_observations[0]!.status:'unavailable',
      energy_assumption_status:snap.assumptions.efficiency_observations.length===1?snap.assumptions.efficiency_observations[0]!.status:'unavailable',
      electricity_observations:snap.assumptions.electricity_observations,
      efficiency_observations:snap.assumptions.efficiency_observations,
    };
  });
}

type ChainBlock = Pick<BlockMetricInput, 'height' | 'time' | 'bits'>;

/**
 * Hashrate now: the work of the last day's blocks over the time they took,
 * up to `now`, so the estimate falls while no block arrives.
 * Mirrors recentHashrate in stats/oracle_web.go.
 */
export function recentHashrate(blocksAsc: readonly Pick<ChainBlock, 'time' | 'bits'>[], now: number): string | null {
  return hashrateAt(blocksAsc, workSums(blocksAsc), blocksAsc.length - 1, now);
}

/** For each block, the work of the blocks up to and including it. */
function workSums(blocksAsc: readonly Pick<ChainBlock, 'bits'>[]): bigint[] {
  let sum = 0n;
  return blocksAsc.map(b => sum += expectedHashesPerBlock(b.bits));
}

/**
 * recentHashrate as of block `i`. It counts from the last block at least a day
 * old, among the MAX_WINDOW_BLOCKS blocks up to `i`, and always covers at least
 * one block.
 */
function hashrateAt(blocksAsc: readonly Pick<ChainBlock, 'time'>[], sums: readonly bigint[], i: number, now: number): string | null {
  if (i < 1) return null;
  const end = Math.max(now, blocksAsc[i]!.time);
  const first = Math.max(0, i - MAX_WINDOW_BLOCKS + 1);
  let start = i - 1;
  while (start > first && blocksAsc[start]!.time > end - 86_400) start--;
  const span = BigInt(end - blocksAsc[start]!.time);
  if (span <= 0n) return null;
  return ((2n * (sums[i]! - sums[start]!) + span) / (2n * span)).toString();
}

/** The most points a block series has: the blocks of a day at the target interval. */
export const MAX_BLOCK_POINTS = 720;

/**
 * The series of the blocks with a timestamp in [from, to), in UNIX seconds. Each
 * point is one block, or the same number of consecutive blocks when there are
 * more than MAX_BLOCK_POINTS, at the time of the last of them. Runs count back
 * from the newest block, so only the oldest can be shorter. Hashrate is
 * recentHashrate as of the point's block, once there is a day of blocks to measure. Earlier blocks in `blocksAsc` only
 * supply that day and the previous timestamp.
 * Mirrors blockPoints in stats/oracle_web.go.
 */
export function blockPoints(blocksAsc: readonly ChainBlock[], from = 0, to = Infinity) {
  const inRange = (b: ChainBlock) => b.time >= from && b.time < to;
  const first = blocksAsc.findIndex(inRange);
  if (first < 0) return [];
  let last = blocksAsc.length - 1;
  while (!inRange(blocksAsc[last]!)) last--;
  const sums = workSums(blocksAsc);
  const size = Math.ceil((last - first + 1) / MAX_BLOCK_POINTS);
  const points = [];
  for (let i = first + (last - first) % size; i <= last; i += size) {
    const block = blocksAsc[i]!;
    if (!inRange(block)) continue;
    const start = Math.max(first, i - size + 1);
    // Without the whole day before it a block has no hashrate: the first
    // block or two of a chain would otherwise draw a spike.
    const dayKnown = i >= MAX_WINDOW_BLOCKS - 1 || blocksAsc[0]!.time <= block.time - 86_400;
    // Timestamps can go backwards, so an interval can be negative.
    const previous = Math.max(0, start - 1);
    const elapsed = block.time - blocksAsc[previous]!.time;
    points.push({
      time: String(block.time),
      from_height: blocksAsc[start]!.height.toString(),
      through_height: block.height.toString(),
      block_count: String(i - start + 1),
      avg_difficulty: averageDifficulty(blocksAsc.slice(start, i + 1)),
      hashrate_hs: dayKnown ? hashrateAt(blocksAsc, sums, i, block.time) : null,
      avg_block_interval_secs: i > previous
        ? (elapsed < 0 ? '-' : '') + decimalText(rational(BigInt(Math.abs(elapsed)), BigInt(i - previous))) : null,
    });
  }
  return points;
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

  const windowSubsidyAtoms = sumKnown(windowSlice.map(b => b.totalSubsidyAtoms));
  const windowBurnedAtoms = sumKnown(windowSlice.map(b => b.burnedAtoms ?? null));
  let nonCoinbaseTxCount = 0;
  for (const b of windowSlice) {
    nonCoinbaseTxCount += b.nonCoinbaseTxCount ?? 0;
  }
  const hashrateHs = recentHashrate(blocksAsc, extras.observedAt === undefined ? tip.time : Math.floor(Date.parse(extras.observedAt) / 1000));
  const difficulty = exactDifficulty(tip.bits);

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
    difficulty,
    hashrate_hs: hashrateHs,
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
      foundation_atoms:atoms(tip.foundationRewardAtoms??null),
      net_issuance_atoms:tip.totalSubsidyAtoms!==null&&tip.burnedAtoms!==null&&tip.burnedAtoms!==undefined?(tip.totalSubsidyAtoms-tip.burnedAtoms).toString():null,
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
    const hashrateHs = estimatedHashrate(blocks,totalExpectedHashes);
    const avgDiff = averageDifficulty(blocks);
    return {
      bucket_start: isoUtc(bucketStart),
      provisional: true,
      from_height: first.height.toString(),
      through_height: last.height.toString(),
      block_count: String(blocks.length),
      avg_difficulty: avgDiff,
      hashrate_hs: hashrateHs,
      avg_block_interval_secs: avgIntervalSecs === null ? null : formatDecimal(avgIntervalSecs,2),
      non_coinbase_tx_count: String(bucketNonCoinbaseTx),
      issuance_atoms: atoms(bucketIssuance),
      net_issuance_atoms:bucketIssuance!==null&&bucketBurned!==null?(bucketIssuance-bucketBurned).toString():null,
      circulating_atoms:null,
      miner_atoms:atoms(sumKnown(blocks.map(b=>b.minerRewardAtoms))),
      foundation_atoms:atoms(sumKnown(blocks.map(b=>b.foundationRewardAtoms??null))),
      treasury_atoms:atoms(sumKnown(blocks.map(b=>b.treasuryRewardAtoms??null))),
      burned_atoms: atoms(bucketBurned),
      cumulative_issuance_atoms: atoms(cumulativeIssuance),
      cumulative_burned_atoms: atoms(cumulativeBurned),
    };
  });
}
