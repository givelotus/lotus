/**
 * Lotus Stratified Global Proxy Agent-Based Model (IMPCD v2).
 *
 * Unifies discrete heterogeneous agent dynamics with Lotus's exact accepted P05/P06
 * consensus issuance and AVU mining-energy equilibrium over a 60-year horizon (2026 -> 2086):
 *
 * - 1,024 mesoscopic household cohorts (scalable to 4,096) in 4 strata summing to 7.00B people:
 *     0: Pioneers (128 cohorts, w_i = 500..5,000, ~250K pop — cold-start seeders & gifters)
 *     1: High-Inflation Emerging (256 cohorts, w_i = 4.0M, 1.024B pop)
 *     2: Moderate-Inflation Developing (384 cohorts, w_i = 9.0M, 3.456B pop)
 *     3: Developed Economies (256 cohorts, w_i = 9.84375M, 2.520B pop)
 * - Intra-stratum k=6 Watts-Strogatz small-world network (uniform w_i, symmetric trade)
 *   + mass-conserving 4x4 inter-stratum remittance/bridge contact matrix.
 * - Continuous internal adoption share f_i in [0, 1] per cohort with separate Gresham
 *   savings share wXpi_i vs. Thiers checkout share fPay_i and embedded merchant acceptance m_i.
 * - Multi-rate integration: monthly agent social/adoption loop (720 ticks) wrapping a
 *   6-substep (dt_sub ~ 5.07d) exact P05/P06 + ASERT + 32-discrete-miner equilibrium loop.
 * - Exact 3-pool conservation: flt + sum(mTre) + sTre === (R0 - R) + cumTail - cumBurn.
 */

import { LOTUS_CONSENSUS } from "./lotusMonetary.ts";
import {
  USD_PER_AVU,
  createAvuMiningMarket,
  getAvuMarketCirculatingSupply,
  getAvuMinerFleetSnapshot,
  stepAvuMiningMonth,
} from "./avuMiningEquilibrium.ts";

export type ProxyAbmRegime = "slow" | "modest" | "fast" | "boom-bust";
export type ProxyAbmShock = "none" | "asic" | "energy" | "bear";

export interface GlobalProxyAbmOptions {
  /** Number of household cohorts: 1024 (default) or 4096 (high-res). */
  cohortCount?: number;
  regime?: ProxyAbmRegime;
  shock?: ProxyAbmShock;
  /** Latent committed XPI minority predisposition % (0..15; 6% = baseline). */
  committedMinorityPct?: number;
  /** Regional legal-tender / capital-control friction in EM stratum (0..1; 0.35 default). */
  emCapitalControls?: number;
  /** Whether Lotus (XPI) is enabled (false -> XPI strictly 0 across all 60 years). */
  lotusEnabled?: boolean;
  years?: number;
  seed?: number;
  /** Active users by month from another model: this one then only says who and where they are. */
  targetUsers?: (month: number) => number;
  /** Optional structural prior draw overrides (used by LHS ensemble). */
  priorDraw?: Partial<StructuralPriorDraw>;
}

export interface StructuralPriorDraw {
  hScale: number;        // 0.55..1.85 regional cash-cap multiplier
  cagan: number;         // 0.15..0.90 semi-elasticity to net issuance
  giftConv: number;      // 0.04..0.22 gifting activation probability
  womRate: number;       // 0.18..0.55 payment-utility word-of-mouth
  thresholdScale: number;// 0.70..1.40 switching friction multiplier
  sentVol: number;       // 0.25..0.75 annualized sentiment volatility
  tauP: number;          // 7..25 days price relaxation
  minerSell: number;     // 0.72..0.95 baseline miner sell fraction
  stakeSell: number;     // 0.25..0.65 baseline staker sell fraction
  asicGain: number;      // 40..250 first-gen ASIC gain
  postGain: number;      // 30..400 mature ASIC gain
  asicUsd: number;       // 3e7..2.5e8 annual miner revenue to trigger ASIC
  fpgaUsd: number;       // 3e6..2e7 annual miner revenue to trigger FPGA
  usdPer1e15: number;    // 2.0..11.0 launch USD per 1e15 hashes
}

export interface StratumSnapshot {
  id: number;
  popTotal: number;
  activePop: number;
  savingsSharePct: number;
  checkoutSharePct: number;
  merchantAcceptPct: number;
  btcSharePct: number;
}

export interface MinerFleetSnapshot {
  gpuWorkSharePct: number;
  fpgaWorkSharePct: number;
  asicWorkSharePct: number;
  activeOperators: number;
  totalOperators: number;
  maxOperatorSharePct: number;
  workMultiple: number;
  tailRatio: number;
}

export interface GlobalProxyFrame {
  year: number;
  month: number;
  activeUsers: number;
  globalAdoptionPct: number;
  priceUsd: number;
  priceAvu: number;
  circulatingSupplyXpi: number;
  netIssuancePctYr: number;
  txPerBlock: number;
  feeBurnPerBlockXpi: number;
  conservationRelError: number;
  strata: [StratumSnapshot, StratumSnapshot, StratumSnapshot, StratumSnapshot];
  miners: MinerFleetSnapshot;
}

export interface GlobalProxyRunResult {
  seed: number;
  launch: number;
  horizonYears: number;
  totalPopulation: number;
  tipYear: number | null;
  stratumTipYears: [number | null, number | null, number | null, number | null];
  maxConservationRelError: number;
  frames: GlobalProxyFrame[];
}

export interface ProxyCohortBand {
  t: number[];
  tip: number | null;
  users: { low: number[]; median: number[]; high: number[] };
  price: number[];
}

export interface GlobalProxyEnsembleResult {
  launch: number;
  horizonYears: number;
  totalPopulation: number;
  seedsCompleted: number;
  seedsTarget: number;
  cohortCount: number;
  tippingRatePct: number;
  medianYear40PriceUsd: number;
  curves: {
    early: ProxyCohortBand;
    typical: ProxyCohortBand;
    late: ProxyCohortBand;
  };
  /** Median run frames (half-yearly, 121 points) for proportional stratum bars & miner fleet UI. */
  medianFrames: GlobalProxyFrame[];
  stratumTipYears: [number | null, number | null, number | null, number | null];
}

const LAUNCH_YEAR = 2026 + 355 / 365;
const DT_MONTH_YEARS = 1 / 12;

interface StratumConfig {
  id: number;
  fracCohorts: number;
  totalPop: number;
  baseInflationYr: number;
  hCapUsd: number;
  baseFriction: number;
  baseTxPerDay: number;
  capitalControlDefault: number;
}

const STRATA_CONFIG: readonly StratumConfig[] = [
  // 0: Pioneers (128 / 1024 = 12.5% of cohorts, ~250K pop)
  { id: 0, fracCohorts: 0.125, totalPop: 250_000, baseInflationYr: 0.06, hCapUsd: 1_200, baseFriction: 0.06, baseTxPerDay: 0.45, capitalControlDefault: 0.1 },
  // 1: High-Inflation Emerging (256 / 1024 = 25% of cohorts, 1.024B pop)
  { id: 1, fracCohorts: 0.25, totalPop: 1_024_000_000, baseInflationYr: 0.28, hCapUsd: 340, baseFriction: 0.14, baseTxPerDay: 0.32, capitalControlDefault: 0.35 },
  // 2: Moderate-Inflation Developing (384 / 1024 = 37.5% of cohorts, 3.456B pop)
  { id: 2, fracCohorts: 0.375, totalPop: 3_456_000_000, baseInflationYr: 0.08, hCapUsd: 620, baseFriction: 0.22, baseTxPerDay: 0.26, capitalControlDefault: 0.15 },
  // 3: Developed Economies (256 / 1024 = 25% of cohorts, 2.520B pop)
  { id: 3, fracCohorts: 0.25, totalPop: 2_520_000_000, baseInflationYr: 0.032, hCapUsd: 3_800, baseFriction: 0.34, baseTxPerDay: 0.22, capitalControlDefault: 0.05 },
];

// Mass-conserving cross-stratum contact/remittance intensity matrix B[src][dst]
// Represents annual cross-border seeding/media flow per active user in src toward dst.
const BRIDGE_MATRIX: readonly (readonly [number, number, number, number])[] = [
  [0.0, 0.24, 0.08, 0.04], // Pioneers seed Emerging first, then Developing & Developed
  [0.02, 0.0, 0.16, 0.06], // Emerging tips spill via remittances into Developing & Developed
  [0.01, 0.08, 0.0, 0.10], // Developing connects to Emerging & Developed
  [0.01, 0.04, 0.08, 0.0], // Developed remittances & trade
];

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeNormal(rand: () => number): () => number {
  let spare: number | null = null;
  return () => {
    if (spare !== null) {
      const v = spare;
      spare = null;
      return v;
    }
    let u = 0;
    while (u <= 1e-12) u = rand();
    const v = rand();
    const mag = Math.sqrt(-2.0 * Math.log(u));
    spare = mag * Math.sin(2.0 * Math.PI * v);
    return mag * Math.cos(2.0 * Math.PI * v);
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function quantileSorted(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = clamp(q, 0, 1) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (pos - lo) * (sorted[hi]! - sorted[lo]!);
}

function defaultPriors(regime: ProxyAbmRegime): StructuralPriorDraw {
  const base: StructuralPriorDraw = {
    hScale: 1.0,
    cagan: 0.42,
    giftConv: 0.11,
    womRate: 0.34,
    thresholdScale: 1.0,
    sentVol: 0.45,
    tauP: 14.0,
    minerSell: 0.84,
    stakeSell: 0.42,
    asicGain: 110.0,
    postGain: 120.0,
    asicUsd: 9e7,
    fpgaUsd: 8e6,
    usdPer1e15: 4.5,
  };
  if (regime === "slow") {
    base.giftConv = 0.065;
    base.womRate = 0.21;
    base.thresholdScale = 1.25;
  } else if (regime === "fast") {
    base.giftConv = 0.17;
    base.womRate = 0.48;
    base.thresholdScale = 0.82;
  } else if (regime === "boom-bust") {
    base.sentVol = 0.82;
    base.cagan = 0.55;
    base.womRate = 0.38;
  }
  return base;
}

function buildIntraStratumNeighbors(count: number, offset: number, rand: () => number, out: Int32Array): void {
  // Degree k=6 Watts-Strogatz ring within [offset, offset + count), rewiring p = 0.15
  for (let i = 0; i < count; i += 1) {
    const baseIdx = (offset + i) * 6;
    const offsets = [-3, -2, -1, 1, 2, 3];
    for (let e = 0; e < 6; e += 1) {
      let target = (i + offsets[e]! + count) % count;
      if (rand() < 0.15) {
        const candidate = Math.floor(rand() * count);
        if (candidate !== i) target = candidate;
      }
      out[baseIdx + e] = offset + target;
    }
  }
}

/**
 * Runs a single 60-year stratified global proxy ABM path (1,024 or 4,096 cohorts + 32 discrete miners).
 */
export function runGlobalProxyAbm(options: GlobalProxyAbmOptions = {}): GlobalProxyRunResult {
  const cohortCount = options.cohortCount === 4096 ? 4096 : 1024;
  const regime = options.regime ?? "modest";
  const shock = options.shock ?? "none";
  const minorityPct = clamp(options.committedMinorityPct ?? 6, 0, 15);
  const emCapControls = clamp(options.emCapitalControls ?? 0.35, 0, 1);
  const lotusEnabled = options.lotusEnabled ?? true;
  const years = Math.max(10, Math.min(60, Math.round(options.years ?? 60)));
  const totalMonths = years * 12;
  const seed = options.seed ?? 20261205;

  const rand = mulberry32(seed);
  const randn = makeNormal(mulberry32(seed ^ 0x9e3779b9));
  const prior: StructuralPriorDraw = { ...defaultPriors(regime), ...options.priorDraw };

  // --- Allocate Structure-of-Arrays for 1,024 (or 4,096) cohorts ---
  const stratumOf = new Uint8Array(cohortCount);
  const weightPop = new Float64Array(cohortCount);
  const hCap = new Float64Array(cohortCount);
  const localInfl = new Float64Array(cohortCount);
  const capControl = new Float64Array(cohortCount);
  const txBase = new Float64Array(cohortCount);
  const threshold = new Float64Array(cohortCount);
  const committedLatent = new Uint8Array(cohortCount); // latent predisposition (0/1)

  const fAdopt = new Float64Array(cohortCount); // active XPI adoption share in [0, 1]
  const fPay = new Float64Array(cohortCount);   // active XPI checkout/payment share in [0, 1]
  const wXpi = new Float64Array(cohortCount);   // portfolio savings allocation to XPI in [0, 1]
  const mAccept = new Float64Array(cohortCount);// embedded local merchant XPI acceptance in [0, 1]
  const btcShare = new Float64Array(cohortCount);// BTC savings share in [0, 1]
  const hangover = new Float64Array(cohortCount);// drawdown hangover fraction in [0, 1]

  const neighbors = new Int32Array(cohortCount * 6);
  const stratumStart = [0, 0, 0, 0];
  const stratumCount = [0, 0, 0, 0];

  let cursor = 0;
  let totalPopulation = 0;
  for (let s = 0; s < 4; s += 1) {
    const cfg = STRATA_CONFIG[s]!;
    const cnt = s === 3 ? cohortCount - cursor : Math.round(cohortCount * cfg.fracCohorts);
    stratumStart[s] = cursor;
    stratumCount[s] = cnt;
    buildIntraStratumNeighbors(cnt, cursor, rand, neighbors);

    // Log-spaced pioneer weights (500..5,000) normalized to cfg.totalPop; uniform within macro strata
    let rawSum = 0;
    const rawW = new Float64Array(cnt);
    for (let j = 0; j < cnt; j += 1) {
      rawW[j] = s === 0 ? 500 * Math.pow(10, j / Math.max(1, cnt - 1)) : 1.0;
      rawSum += rawW[j]!;
    }
    const wScale = cfg.totalPop / rawSum;

    for (let j = 0; j < cnt; j += 1) {
      const idx = cursor + j;
      stratumOf[idx] = s;
      weightPop[idx] = rawW[j]! * wScale;
      totalPopulation += weightPop[idx]!;
      hCap[idx] = cfg.hCapUsd * prior.hScale * (0.75 + 0.5 * rand());
      localInfl[idx] = cfg.baseInflationYr * (0.75 + 0.5 * rand());
      capControl[idx] = s === 1 ? emCapControls * (0.7 + 0.6 * rand()) : cfg.capitalControlDefault;
      txBase[idx] = cfg.baseTxPerDay * (0.75 + 0.5 * rand());
      threshold[idx] = cfg.baseFriction * prior.thresholdScale * (0.65 + 0.7 * rand());
      committedLatent[idx] = rand() * 100 < minorityPct ? 1 : 0;
      btcShare[idx] = s === 0 ? 0.12 : s === 1 ? 0.06 : s === 2 ? 0.04 : 0.05;

      // Cold-start initialization: ONLY pioneers have initial active users (N_0 ~ 6,000..12,000)
      if (lotusEnabled && s === 0 && j < Math.max(4, Math.round(cnt * 0.06))) {
        fAdopt[idx] = 0.55;
        fPay[idx] = 0.35;
        wXpi[idx] = 0.25;
        mAccept[idx] = 0.20;
      }
    }
    cursor += cnt;
  }

  // Scale adoption so the active people add up to the target; a full cohort passes the rest on.
  const fitToTarget = (f: Float64Array, month: number): void => {
    if (!options.targetUsers) return;
    const target = options.targetUsers(month);
    for (let round = 0; round < 12; round += 1) {
      let full = 0;
      let open = 0;
      for (let i = 0; i < cohortCount; i += 1) {
        if (f[i]! >= 0.96) full += weightPop[i]! * f[i]!;
        else open += weightPop[i]! * f[i]!;
      }
      // above the target, every cohort shrinks; below it, only those with room grow
      const shrink = target < full + open;
      const scale = shrink ? target / (full + open) : (target - full) / Math.max(open, 1e-30);
      if (Math.abs(scale - 1) < 1e-9) return;
      for (let i = 0; i < cohortCount; i += 1) {
        if (shrink || f[i]! < 0.96) f[i] = Math.min(0.96, f[i]! * scale);
      }
    }
  };
  if (lotusEnabled) fitToTarget(fAdopt, 0);

  // --- Compute cold-start clearing price so t=0 matches launch-quarter fundamentals ---
  let initActivePop = 0;
  for (let i = 0; i < cohortCount; i += 1) initActivePop += weightPop[i]! * fAdopt[i]!;
  const initNetScale = Math.pow(Math.max(1, initActivePop / 1e4), 0.18);
  let vStar0 = 0;
  for (let i = 0; i < cohortCount; i += 1) {
    const hEff0 = Math.min(hCap[i]!, hCap[i]! * 0.18 * initNetScale);
    vStar0 += weightPop[i]! * hEff0 * wXpi[i]!;
  }
  const initQuarterFloat = LOTUS_CONSENSUS.B_0_XPI * LOTUS_CONSENSUS.BLOCKS_PER_YEAR * 0.25;
  const initialPriceUsd = lotusEnabled
    ? clamp(Math.max(100, vStar0) / Math.max(initQuarterFloat, 1.0), 1e-7, 0.0001)
    : 0;

  // --- Shared 32-discrete-miner AVU equilibrium market ---
  const market = createAvuMiningMarket({
    enabled: lotusEnabled,
    priors: prior,
    rand,
    initialPriceUsd,
  });
  const shockYear = 8 + 7 * rand();

  const frames: GlobalProxyFrame[] = [];
  const monthlyUsers = new Float64Array(totalMonths + 1);
  const stratumMonthlyUsers = [
    new Float64Array(totalMonths + 1),
    new Float64Array(totalMonths + 1),
    new Float64Array(totalMonths + 1),
    new Float64Array(totalMonths + 1),
  ];

  const recordFrame = (month: number, consErr: number) => {
    const strataSnaps: StratumSnapshot[] = [];
    let activeTotal = 0;
    for (let s = 0; s < 4; s += 1) {
      const start = stratumStart[s]!;
      const cnt = stratumCount[s]!;
      let popSum = 0;
      let actSum = 0;
      let savSum = 0;
      let paySum = 0;
      let merSum = 0;
      let btcSum = 0;
      for (let j = 0; j < cnt; j += 1) {
        const i = start + j;
        const w = weightPop[i]!;
        popSum += w;
        actSum += w * fAdopt[i]!;
        savSum += w * wXpi[i]!;
        paySum += w * fPay[i]!;
        merSum += w * mAccept[i]!;
        btcSum += w * btcShare[i]!;
      }
      activeTotal += actSum;
      strataSnaps.push({
        id: s,
        popTotal: popSum,
        activePop: actSum,
        savingsSharePct: popSum > 0 ? (savSum / popSum) * 100 : 0,
        checkoutSharePct: popSum > 0 ? (paySum / popSum) * 100 : 0,
        merchantAcceptPct: popSum > 0 ? (merSum / popSum) * 100 : 0,
        btcSharePct: popSum > 0 ? (btcSum / popSum) * 100 : 0,
      });
    }

    const priceUsd = lotusEnabled ? Math.exp(market.lnP) : 0;
    const circ = getAvuMarketCirculatingSupply(market);
    const minerFleet = getAvuMinerFleetSnapshot(market);

    frames.push({
      year: Number((LAUNCH_YEAR + month / 12).toFixed(2)),
      month,
      activeUsers: activeTotal,
      globalAdoptionPct: totalPopulation > 0 ? (activeTotal / totalPopulation) * 100 : 0,
      priceUsd,
      priceAvu: priceUsd / USD_PER_AVU,
      circulatingSupplyXpi: circ,
      netIssuancePctYr: market.lastNetInflYr * 100,
      txPerBlock: market.lastTxBlk,
      feeBurnPerBlockXpi: market.lastFeeBurnBlk,
      conservationRelError: consErr,
      strata: strataSnaps as [StratumSnapshot, StratumSnapshot, StratumSnapshot, StratumSnapshot],
      miners: minerFleet,
    });
  };

  recordFrame(0, 0);

  // Scratch buffers for synchronous monthly update
  const nextAdopt = new Float64Array(cohortCount);
  const stratumActivePop = new Float64Array(4);
  const stratumTotalPop = new Float64Array(4);
  for (let s = 0; s < 4; s += 1) stratumTotalPop[s] = STRATA_CONFIG[s]!.totalPop;

  // --- Main 60-Year Simulation Loop (720 Monthly Agent Ticks) ---
  for (let month = 1; month <= totalMonths; month += 1) {
    // 1. Compute per-stratum active population for mass-conserving cross-stratum bridges
    stratumActivePop.fill(0);
    let globalActivePrev = 0;
    for (let i = 0; i < cohortCount; i += 1) {
      const act = weightPop[i]! * fAdopt[i]!;
      stratumActivePop[stratumOf[i]!]! += act;
      globalActivePrev += act;
    }

    const rMomentum = clamp((market.fFast - market.fSlow) / 0.35, -3.0, 3.0);
    const drawdown = Math.max(0, 1.0 - Math.exp(market.lnP - market.peakLnP));
    const attentionMult = clamp(1.0 + 1.6 * Math.tanh(rMomentum >= 0 ? rMomentum : 1.8 * rMomentum), 0.15, 2.8);
    const minorityMult = 0.45 + (minorityPct / 6.0) * 0.55;

    let vStarUsd = 0;
    let totalTxPerDay = 0;

    if (lotusEnabled) {
      for (let i = 0; i < cohortCount; i += 1) {
        const s = stratumOf[i]!;
        const w = weightPop[i]!;
        const curF = fAdopt[i]!;

        // Intra-stratum k=6 neighbor mean (strictly uniform weight within stratum)
        const nbBase = i * 6;
        let nbSum = 0;
        for (let e = 0; e < 6; e += 1) nbSum += fAdopt[neighbors[nbBase + e]!]!;
        const nbMean = nbSum / 6.0;

        // Mass-conserving cross-stratum bridge pressure:
        // Pioneers (src=0) seed concentrated early beachhead cohorts (first 8 EM / 4 Dev / 2 Developed)
        // rather than diluting 250K pioneers uniformly across 7B strangers; macro strata bridge across all cohorts.
        const localIdx = i - stratumStart[s]!;
        const beachheadCounts = [0, 8, 4, 2];
        const isBeachhead = s > 0 && localIdx < beachheadCounts[s]!;
        let bridgeInflow = 0;
        for (let src = 0; src < 4; src += 1) {
          const bRate = BRIDGE_MATRIX[src]![s]!;
          if (bRate <= 0) continue;
          if (src === 0) {
            if (!isBeachhead) continue;
            const beachheadPop = weightPop[i]! * beachheadCounts[s]!;
            bridgeInflow += bRate * (stratumActivePop[0]! / Math.max(1, beachheadPop));
          } else {
            bridgeInflow += bRate * (stratumActivePop[src]! / Math.max(1, stratumTotalPop[s]!));
          }
        }
        // Small pioneer organic seeding baseline
        const pioneerSeed = s === 0 ? 0.025 * minorityMult : 0;

        // Embedded local merchant acceptance flips smoothly once local demand > friction
        const localDemand = curF + 0.5 * nbMean + (committedLatent[i] ? 0.04 * (curF > 0.01 ? 1 : 0) : 0);
        const merchantTarget = clamp((localDemand - threshold[i]! * 0.45) / Math.max(0.08, 1.0 - threshold[i]! * 0.45), 0, 1);
        mAccept[i] = clamp(mAccept[i]! + (merchantTarget - mAccept[i]!) * 0.18, 0, 1);

        // Adoption inflow (gifting matching lotus_monetary_sim.py gifts=3.46 + peer contagion + bridge seeding)
        const inflPush = clamp(localInfl[i]! / 0.15, 0.2, 2.8);
        const committedBoost = committedLatent[i] ? 1.45 : 1.0;
        const util = 0.15 + 0.85 * Math.pow(mAccept[i]!, 0.6);
        const susceptible = Math.max(0, 1.0 - curF - hangover[i]!);

        const giftFlow = (pioneerSeed + curF * 3.46 * minorityMult) * prior.giftConv * (0.4 + 0.6 * attentionMult);
        const peerFlow = (nbMean * prior.womRate * util * inflPush * attentionMult * committedBoost);
        const totalInflow = (giftFlow + peerFlow + bridgeInflow * 3.5 * inflPush * minorityMult) * susceptible;

        // Churn (committed cohorts with active XPI never revert on drawdown)
        const baseChurn = committedLatent[i] ? 0.01 : 0.14 * (1.0 - 0.82 * Math.sqrt(mAccept[i]!));
        const ddChurn = committedLatent[i] ? 0 : 0.45 * drawdown * drawdown * (1.0 - 0.65 * util);
        const churn = (baseChurn + ddChurn) * curF;
        const backFromHang = hangover[i]! / 2.2;

        const dF = (totalInflow - churn) * DT_MONTH_YEARS;
        const fNew = clamp(curF + dF, 0, 0.96);
        nextAdopt[i] = fNew;
        hangover[i] = clamp(hangover[i]! + (churn - backFromHang) * DT_MONTH_YEARS, 0, 1 - fNew);

        // Separate Gresham savings share vs. Thiers checkout share
        const netInflPenalty = Math.exp(-prior.cagan * clamp(market.lastNetInflYr, -0.5, 4.0));
        const thiersFreedom = 1.0 - 0.65 * capControl[i]!;
        const greshamSavingsBoost = 1.0 + 0.35 * capControl[i]! * clamp(localInfl[i]! / 0.15, 0, 2);

        const targetPay = fNew * (0.12 + 0.88 * mAccept[i]!) * thiersFreedom;
        const targetSav = clamp(fNew * (0.28 + 0.52 * util) * greshamSavingsBoost * netInflPenalty, 0, 0.92);
        fPay[i] = fPay[i]! + (targetPay - fPay[i]!) * 0.25;
        wXpi[i] = wXpi[i]! + (targetSav - wXpi[i]!) * 0.25;

        // Exogenous stratum real cash demand (NEVER mark-to-market XPI wealth)
        const networkScale = Math.pow(Math.max(1, globalActivePrev / 1e4), 0.18);
        const hEff = Math.min(hCap[i]!, hCap[i]! * 0.18 * networkScale);
        vStarUsd += w * hEff * wXpi[i]!;

        // Kiyotaki-Wright symmetric bilateral XPI checkout volume (intra-cohort fPay^2 + neighbor overlap)
        const bilateralFrac = fPay[i]! * (0.65 * fPay[i]! + 0.35 * nbMean);
        totalTxPerDay += w * txBase[i]! * bilateralFrac;
      }
      fitToTarget(nextAdopt, month);
      for (let i = 0; i < cohortCount; i += 1) fAdopt[i] = nextAdopt[i]!;
    }

    // Track monthly user counts for peak 12-month dN/dt tipping detection
    let monthUsers = 0;
    for (let s = 0; s < 4; s += 1) {
      let sSum = 0;
      const start = stratumStart[s]!;
      const cnt = stratumCount[s]!;
      for (let j = 0; j < cnt; j += 1) sSum += weightPop[start + j]! * fAdopt[start + j]!;
      stratumMonthlyUsers[s]![month] = sSum;
      monthUsers += sSum;
    }
    monthlyUsers[month] = monthUsers;

    // 2. Inner 6-substep consensus + 32-discrete-miner + AVU price loop (shared core)
    const stepRes = stepAvuMiningMonth(market, {
      month,
      vStarUsd,
      txPerDay: totalTxPerDay,
      randn,
      getSubstepShocks: (tYr: number) => {
        const shOn = tYr >= shockYear;
        const energyMult = shock === "energy" && shOn && tYr < shockYear + 2.0 ? 2.0 : 1.0;
        const asicShockMult = shock === "asic" && shOn ? 1.0 + 99.0 * clamp((tYr - shockYear) / 0.5, 0, 1) : 1.0;
        let macroMult = 1.0;
        if (shock === "bear" && shOn) {
          const ts = tYr - shockYear;
          macroMult = ts < 0.25 ? 1.0 - (0.6 * ts) / 0.25 : ts < 1.25 ? 0.4 : Math.min(1.0, 0.4 + 0.6 * (ts - 1.25));
        }
        return { energyMult, asicShockMult, macroMult };
      },
    });

    // Record half-yearly frames (121 frames over 60 years -> compact <30 KB payload)
    if (month % 6 === 0) {
      recordFrame(month, stepRes.conservationRelError);
    }
  }

  // Detect tipping year as peak 12-month dN/dt for paths reaching >= 5% of totalPopulation
  const detectTip = (series: Float64Array, popCap: number): number | null => {
    let maxVal = 0;
    for (let m = 0; m <= totalMonths; m += 1) {
      if (series[m]! > maxVal) maxVal = series[m]!;
    }
    if (maxVal < 0.05 * popCap) return null;
    let bestGain = -Infinity;
    let bestMonth = -1;
    for (let m = 12; m <= totalMonths; m += 1) {
      const gain = series[m]! - series[m - 12]!;
      if (gain > bestGain) {
        bestGain = gain;
        bestMonth = m - 6;
      }
    }
    return bestMonth > 0 ? Number((LAUNCH_YEAR + bestMonth / 12).toFixed(2)) : null;
  };

  const tipYear = detectTip(monthlyUsers, totalPopulation);
  const stratumTipYears: [number | null, number | null, number | null, number | null] = [
    detectTip(stratumMonthlyUsers[0]!, STRATA_CONFIG[0]!.totalPop),
    detectTip(stratumMonthlyUsers[1]!, STRATA_CONFIG[1]!.totalPop),
    detectTip(stratumMonthlyUsers[2]!, STRATA_CONFIG[2]!.totalPop),
    detectTip(stratumMonthlyUsers[3]!, STRATA_CONFIG[3]!.totalPop),
  ];

  return {
    seed,
    launch: LAUNCH_YEAR,
    horizonYears: years,
    totalPopulation,
    tipYear,
    stratumTipYears,
    maxConservationRelError: market.maxConservationRelError,
    frames,
  };
}

/**
 * Generates Latin-Hypercube structural prior draws for an ensemble of `n` seeds.
 */
function buildLhsPriors(n: number, regime: ProxyAbmRegime, seed: number): StructuralPriorDraw[] {
  const rand = mulberry32(seed ^ 0x51f15e5);
  const base = defaultPriors(regime);
  const ranges: Record<keyof StructuralPriorDraw, readonly [number, number, "lin" | "log"]> = {
    hScale: [0.65, 1.55, "log"],
    cagan: [0.20, 0.80, "log"],
    giftConv: [base.giftConv * 0.55, base.giftConv * 1.65, "log"],
    womRate: [base.womRate * 0.65, base.womRate * 1.50, "log"],
    thresholdScale: [base.thresholdScale * 0.78, base.thresholdScale * 1.28, "lin"],
    sentVol: [base.sentVol * 0.7, base.sentVol * 1.4, "lin"],
    tauP: [8.0, 24.0, "log"],
    minerSell: [0.74, 0.94, "lin"],
    stakeSell: [0.25, 0.62, "lin"],
    asicGain: [50.0, 220.0, "log"],
    postGain: [40.0, 320.0, "log"],
    asicUsd: [4e7, 2.2e8, "log"],
    fpgaUsd: [4e6, 1.8e7, "log"],
    usdPer1e15: [2.2, 9.5, "log"],
  };

  const keys = Object.keys(ranges) as (keyof StructuralPriorDraw)[];
  const draws: StructuralPriorDraw[] = Array.from({ length: n }, () => ({ ...base }));
  const perm = new Int32Array(n);
  for (const key of keys) {
    const [lo, hi, scale] = ranges[key];
    for (let i = 0; i < n; i += 1) perm[i] = i;
    for (let i = n - 1; i > 0; i -= 1) {
      const j = Math.floor(rand() * (i + 1));
      const tmp = perm[i]!;
      perm[i] = perm[j]!;
      perm[j] = tmp;
    }
    for (let i = 0; i < n; i += 1) {
      const u = (perm[i]! + rand()) / n;
      draws[i]![key] = scale === "log" ? lo * Math.pow(hi / lo, u) : lo + (hi - lo) * u;
    }
  }
  return draws;
}

export function aggregateProxyRuns(
  runs: GlobalProxyRunResult[],
  seedsTarget: number,
  cohortCount: number,
): GlobalProxyEnsembleResult {
  const first = runs[0]!;
  const nFrames = first.frames.length;
  const tArr = first.frames.map(f => f.year);

  const tipped = runs.filter(r => r.tipYear !== null).sort((a, b) => a.tipYear! - b.tipYear!);
  const tippingRatePct = Math.round((tipped.length / runs.length) * 100);
  const ordered = tipped.length >= 3
    ? tipped
    : [...runs].sort((a, b) => (b.frames[nFrames - 1]?.activeUsers ?? 0) - (a.frames[nFrames - 1]?.activeUsers ?? 0));

  const third = Math.max(1, Math.floor(ordered.length / 3));
  const earlyRuns = ordered.slice(0, third);
  const typicalRuns = ordered.slice(third, Math.min(ordered.length, third * 2));
  const lateRuns = ordered.slice(Math.min(ordered.length - 1, third * 2));

  const buildBand = (group: GlobalProxyRunResult[]): ProxyCohortBand => {
    const low: number[] = [];
    const median: number[] = [];
    const high: number[] = [];
    const price: number[] = [];
    for (let f = 0; f < nFrames; f += 1) {
      const us = group.map(r => r.frames[f]!.activeUsers).sort((a, b) => a - b);
      const ps = group.map(r => r.frames[f]!.priceUsd).sort((a, b) => a - b);
      low.push(quantileSorted(us, 0.1));
      median.push(quantileSorted(us, 0.5));
      high.push(quantileSorted(us, 0.9));
      price.push(Math.max(1e-7, quantileSorted(ps, 0.5)));
    }
    const tips = group.map(r => r.tipYear).filter((v): v is number => v !== null).sort((a, b) => a - b);
    const tip = tips.length > 0 ? quantileSorted(tips, 0.5) : null;
    return { t: tArr, tip, users: { low, median, high }, price };
  };

  const early = buildBand(earlyRuns);
  const typical = buildBand(typicalRuns);
  const late = buildBand(lateRuns);
  const medianRun = ordered[Math.floor(ordered.length / 2)] ?? first;
  const yr40Idx = Math.min(nFrames - 1, Math.round((40 / first.horizonYears) * (nFrames - 1)));
  const medianYear40PriceUsd = typical.price[yr40Idx] ?? typical.price[nFrames - 1] ?? 0.01;

  const stratumTipYears: [number | null, number | null, number | null, number | null] = [0, 1, 2, 3].map(s => {
    const vals = runs.map(r => r.stratumTipYears[s]).filter((v): v is number => v !== null).sort((a, b) => a - b);
    return vals.length > 0 ? quantileSorted(vals, 0.5) : null;
  }) as [number | null, number | null, number | null, number | null];

  return {
    launch: first.launch,
    horizonYears: first.horizonYears,
    totalPopulation: first.totalPopulation,
    seedsCompleted: runs.length,
    seedsTarget,
    cohortCount,
    tippingRatePct,
    medianYear40PriceUsd,
    curves: { early, typical, late },
    medianFrames: medianRun.frames,
    stratumTipYears,
  };
}

export function runGlobalProxyAbmEnsemble(
  options: GlobalProxyAbmOptions & { seeds?: number; onProgress?: (partial: GlobalProxyEnsembleResult) => void } = {},
): GlobalProxyEnsembleResult {
  const nSeeds = Math.max(1, Math.min(21, options.seeds ?? 15));
  const regime = options.regime ?? "modest";
  const baseSeed = options.seed ?? 20261205;
  const cohortCount = options.cohortCount === 4096 ? 4096 : 1024;
  const lhsPriors = buildLhsPriors(nSeeds, regime, baseSeed);

  const runs: GlobalProxyRunResult[] = [];
  const streamAt = new Set([1, 3, 7, nSeeds]);
  for (let i = 0; i < nSeeds; i += 1) {
    const run = runGlobalProxyAbm({
      ...options,
      cohortCount,
      seed: baseSeed + i * 7919,
      priorDraw: lhsPriors[i],
    });
    runs.push(run);
    if (options.onProgress && streamAt.has(runs.length)) {
      options.onProgress(aggregateProxyRuns(runs, nSeeds, cohortCount));
    }
  }
  return aggregateProxyRuns(runs, nSeeds, cohortCount);
}
