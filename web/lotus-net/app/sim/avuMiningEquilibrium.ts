/**
 * Shared Discrete-Miner AVU Mining-Energy Equilibrium Core.
 *
 * Used by both:
 *  - `globalProxyAbm.ts` (/economic-rapture/ 60-year stratified 7B global proxy ABM)
 *  - `currencyCompetitionAbm.ts` (/currency-competition/ local town vs. global network ABM)
 *
 * Implements:
 *  - Exact 2026-12-06 P05/P06 Lotus consensus schedule (`lotusMonetary.ts`):
 *      R0 = 42T XPI, k_boot = 22 (~11.12 yr half-life), T_g = 2.4M XPI,
 *      2-year moving-reference tail capped at 8x, 50% fee burn (no retired Q or L_own).
 *  - Exact 3-pool conservation: flt + sum(mTre) + sTre === (R0 - reserveR) + cumTail - cumBurn.
 *  - 32 discrete mining operators on an upward-sloping electricity cost curve ($0.03-$0.14/kWh)
 *    with staggered GPU -> FPGA -> ASIC hardware unlocks, opex-driven treasury selling,
 *    ASERT difficulty lag, and hysteresis replicator dynamics.
 */

import { LOTUS_CONSENSUS, feeBurnPerBlockXpi } from "./lotusMonetary.ts";

export const USD_PER_AVU = 0.10;
export const NUM_MINERS = 32;
export const SUBSTEPS_PER_MONTH = 6;
export const DT_MONTH_DAYS = LOTUS_CONSENSUS.DAYS_PER_YEAR / 12;
export const DT_SUB_DAYS = DT_MONTH_DAYS / SUBSTEPS_PER_MONTH; // ~5.073 days
export const DT_SUB_YEARS = DT_SUB_DAYS / LOTUS_CONSENSUS.DAYS_PER_YEAR;
export const ASERT_TAU_DAYS = 2.0 / Math.LN2;
export const WG = 1_800_000_641_450_944; // Genesis launch work per block (hashes)
export const W_FLOOR_MULT = 1e-3; // hobbyist/CPU baseline prevents W->0 singularity
export const BOOT_DECAY = 1.0 - 2 ** -LOTUS_CONSENSUS.K_BOOT;
export const MAX_TAIL_RATIO = Math.sqrt(LOTUS_CONSENSUS.REF_WINDOW_BLOCKS); // 724.077

export interface AvuMiningPriors {
  sentVol: number;     // annualized sentiment volatility
  tauP: number;        // days price relaxation
  minerSell: number;   // baseline miner sell fraction
  stakeSell: number;   // baseline staker sell fraction
  asicGain: number;    // first-gen ASIC efficiency gain
  postGain: number;    // mature ASIC efficiency gain
  asicUsd: number;     // annual miner revenue USD to trigger ASIC R&D
  fpgaUsd: number;     // annual miner revenue USD to trigger FPGA R&D
  usdPer1e15: number;  // launch USD per 1e15 hashes
}

export const DEFAULT_AVU_MINING_PRIORS: AvuMiningPriors = {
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

export interface AvuMinerFleetSnapshot {
  gpuWorkSharePct: number;
  fpgaWorkSharePct: number;
  asicWorkSharePct: number;
  activeOperators: number;
  totalOperators: number;
  maxOperatorSharePct: number;
  workMultiple: number;
  tailRatio: number;
}

export interface AvuMiningMarketState {
  enabled: boolean;
  priors: AvuMiningPriors;
  kwhPer1e15Launch: number;

  // 32 discrete mining operators
  mPowerCostKwh: Float64Array;
  mCapMult: Float64Array;
  mWork: Float64Array;
  mTre: Float64Array;
  mEff: Float64Array;
  mTier: Uint8Array;
  mAdoptLag: Float64Array;
  mTauUp: Float64Array;
  mTauDown: Float64Array;
  wTotalMult: number;

  // Exact 3-pool consensus state
  reserveR: number;
  flt: number;
  sTre: number;
  cumTail: number;
  cumBurn: number;
  refWorkMult: number;
  prevWorkMult: number;
  tailPrev: number;

  // Price, momentum, hardware R&D state
  zSent: number;
  lnP: number;
  fFast: number;
  fSlow: number;
  peakLnP: number;
  revYrUsd: number;
  tFpgaUnlock: number;
  tAsicUnlock: number;

  // Latest diagnostics
  lastNetInflYr: number;
  lastTxBlk: number;
  lastFeeBurnBlk: number;
  lastConservationRelError: number;
  maxConservationRelError: number;
  elapsedMonths: number;
}

export interface CreateAvuMiningMarketOptions {
  enabled: boolean;
  priors?: Partial<AvuMiningPriors>;
  /** Uniform [0, 1) PRNG for staggered miner adoption lags & deployment timescales. */
  rand: () => number;
  /** Optional launch price in USD (default 0.0001 USD = 0.001 AVU). */
  initialPriceUsd?: number;
}

export interface StepAvuMiningMonthInput {
  /** 1-based month index (used for hardware trend clock tYr = (month - 1 + sub/6) / 12). */
  month: number;
  /** Fundamental USD cash-balance demand V* from active users & commerce. */
  vStarUsd: number;
  /** Aggregate network transactions per day. */
  txPerDay: number;
  /** Standard normal draw provider N(0, 1) for sentiment OU process. */
  randn: () => number;
  /** Optional external sentiment shock multiplier (default 1.0). */
  externalMacroMult?: number;
  /** Optional electricity price shock multiplier (default 1.0). */
  energyMult?: number;
  /** Optional ASIC shock efficiency multiplier (default 1.0). */
  asicShockMult?: number;
  /** Optional per-substep shock callback (overrides static multipliers when provided). */
  getSubstepShocks?: (tYr: number) => {
    energyMult: number;
    asicShockMult: number;
    macroMult: number;
  };
  /** Optional override to suppress internal OU sentiment noise when caller supplies externalMacroMult. */
  disableInternalSentiment?: boolean;
}

export interface StepAvuMiningMonthResult {
  priceUsd: number;
  priceAvu: number;
  circulatingSupplyXpi: number;
  netIssuancePctYr: number;
  workMultiple: number;
  tailRatio: number;
  txPerBlock: number;
  feeBurnPerBlockXpi: number;
  conservationRelError: number;
  dominantTier: "GPU" | "FPGA" | "ASIC";
  minerFleet: AvuMinerFleetSnapshot;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function createAvuMiningMarket(opts: CreateAvuMiningMarketOptions): AvuMiningMarketState {
  const priors: AvuMiningPriors = { ...DEFAULT_AVU_MINING_PRIORS, ...(opts.priors ?? {}) };
  const enabled = opts.enabled;
  const rand = opts.rand;

  const mPowerCostKwh = new Float64Array(NUM_MINERS);
  const mCapMult = new Float64Array(NUM_MINERS);
  const mWork = new Float64Array(NUM_MINERS);
  const mTre = new Float64Array(NUM_MINERS);
  const mEff = new Float64Array(NUM_MINERS);
  const mTier = new Uint8Array(NUM_MINERS);
  const mAdoptLag = new Float64Array(NUM_MINERS);
  const mTauUp = new Float64Array(NUM_MINERS);
  const mTauDown = new Float64Array(NUM_MINERS);

  const launchCostOpex = priors.usdPer1e15 * 0.45; // GPU power share ~45%
  const kwhPer1e15Launch = launchCostOpex / 0.07;  // anchored to median $0.07/kWh

  let wTotalMult = 0;
  for (let m = 0; m < NUM_MINERS; m += 1) {
    const frac = m / (NUM_MINERS - 1);
    mPowerCostKwh[m] = 0.03 + 0.11 * frac;
    const capShape =
      frac < 0.2
        ? 0.4 + 2.0 * frac
        : frac < 0.75
          ? 4.0 + 18.0 * (frac - 0.2)
          : 25.0 + 60.0 * (frac - 0.75);
    mCapMult[m] = capShape * 1e6;
    mWork[m] = enabled ? (1.2 / NUM_MINERS) * (1.3 - 0.6 * frac) : W_FLOOR_MULT / NUM_MINERS;
    mEff[m] = 1.0;
    mTier[m] = 0;
    mAdoptLag[m] = 0.15 + 1.35 * rand();
    mTauUp[m] = 75 + 90 * rand();
    mTauDown[m] = 18 + 38 * rand();
    wTotalMult += mWork[m]!;
  }

  const initFloat = enabled ? LOTUS_CONSENSUS.B_0_XPI * LOTUS_CONSENSUS.BLOCKS_PER_DAY : 0;
  const reserveR = enabled ? LOTUS_CONSENSUS.RESERVE_0_XPI - initFloat : LOTUS_CONSENSUS.RESERVE_0_XPI;
  const lnP = Math.log(opts.initialPriceUsd ?? 0.0001);

  return {
    enabled,
    priors,
    kwhPer1e15Launch,
    mPowerCostKwh,
    mCapMult,
    mWork,
    mTre,
    mEff,
    mTier,
    mAdoptLag,
    mTauUp,
    mTauDown,
    wTotalMult,
    reserveR,
    flt: initFloat,
    sTre: 0,
    cumTail: 0,
    cumBurn: 0,
    refWorkMult: 1.0,
    prevWorkMult: Math.max(W_FLOOR_MULT, wTotalMult),
    tailPrev: LOTUS_CONSENSUS.T_G_XPI,
    zSent: 0,
    lnP,
    fFast: lnP,
    fSlow: lnP,
    peakLnP: lnP,
    revYrUsd: 0,
    tFpgaUnlock: Number.POSITIVE_INFINITY,
    tAsicUnlock: Number.POSITIVE_INFINITY,
    lastNetInflYr: 0,
    lastTxBlk: 0,
    lastFeeBurnBlk: 0,
    lastConservationRelError: 0,
    maxConservationRelError: 0,
    elapsedMonths: 0,
  };
}

export function getAvuMarketCirculatingSupply(state: AvuMiningMarketState): number {
  let mTreSum = 0;
  for (let m = 0; m < NUM_MINERS; m += 1) mTreSum += state.mTre[m]!;
  return state.flt + mTreSum + state.sTre;
}

export function getAvuMinerFleetSnapshot(state: AvuMiningMarketState): AvuMinerFleetSnapshot {
  let gpuW = 0;
  let fpgaW = 0;
  let asicW = 0;
  let activeOps = 0;
  let maxOpW = 0;
  const safeW = Math.max(W_FLOOR_MULT, state.wTotalMult);
  for (let m = 0; m < NUM_MINERS; m += 1) {
    const wm = state.mWork[m]!;
    if (wm > safeW * 1e-4) activeOps += 1;
    if (wm > maxOpW) maxOpW = wm;
    if (state.mTier[m] === 0) gpuW += wm;
    else if (state.mTier[m] === 1) fpgaW += wm;
    else asicW += wm;
  }
  const tailRatio = Math.min(
    MAX_TAIL_RATIO,
    Math.sqrt(safeW / Math.max(W_FLOOR_MULT, state.refWorkMult)),
  );
  return {
    gpuWorkSharePct: (gpuW / safeW) * 100,
    fpgaWorkSharePct: (fpgaW / safeW) * 100,
    asicWorkSharePct: (asicW / safeW) * 100,
    activeOperators: state.enabled ? activeOps : 0,
    totalOperators: NUM_MINERS,
    maxOperatorSharePct: state.enabled ? (maxOpW / safeW) * 100 : 0,
    workMultiple: state.enabled ? state.wTotalMult : 0,
    tailRatio: state.enabled ? tailRatio : 0,
  };
}

export function stepAvuMiningMonth(
  state: AvuMiningMarketState,
  input: StepAvuMiningMonthInput,
): StepAvuMiningMonthResult {
  const {
    month,
    vStarUsd,
    txPerDay,
    randn,
    externalMacroMult = 1.0,
    energyMult: staticEnergyMult = 1.0,
    asicShockMult: staticAsicShockMult = 1.0,
    getSubstepShocks,
    disableInternalSentiment = false,
  } = input;

  state.elapsedMonths = month;

  if (!state.enabled) {
    const minerFleet = getAvuMinerFleetSnapshot(state);
    return {
      priceUsd: 0,
      priceAvu: 0,
      circulatingSupplyXpi: 0,
      netIssuancePctYr: 0,
      workMultiple: 0,
      tailRatio: 0,
      txPerBlock: 0,
      feeBurnPerBlockXpi: 0,
      conservationRelError: 0,
      dominantTier: "GPU",
      minerFleet,
    };
  }

  const prior = state.priors;
  let subConsErr = 0;

  for (let sub = 0; sub < SUBSTEPS_PER_MONTH; sub += 1) {
    const tYr = (month - 1 + (sub + 1) / SUBSTEPS_PER_MONTH) / 12;
    const shocks = getSubstepShocks ? getSubstepShocks(tYr) : null;
    const energyMult = shocks ? shocks.energyMult : staticEnergyMult;
    const asicShockMult = shocks ? shocks.asicShockMult : staticAsicShockMult;
    const macroMult = shocks ? shocks.macroMult : externalMacroMult;

    // ASERT block-rate lag + exact P05/P06 bootstrap & moving-reference tail
    const safeW = Math.max(W_FLOOR_MULT, state.wTotalMult);
    const gW = Math.log(safeW / Math.max(W_FLOOR_MULT, state.prevWorkMult)) / DT_SUB_DAYS;
    const rate = Math.exp(clamp(gW * ASERT_TAU_DAYS, -0.5, 0.5));
    const blocks = LOTUS_CONSENSUS.BLOCKS_PER_DAY * DT_SUB_DAYS * rate;

    const rNew = state.reserveR * Math.pow(BOOT_DECAY, blocks);
    const bootIss = state.reserveR - rNew;
    state.reserveR = rNew;

    const refPrev = state.refWorkMult;
    const refNew = safeW + (refPrev - safeW) * Math.exp(-blocks / LOTUS_CONSENSUS.REF_WINDOW_BLOCKS);
    const tailRatioNow = Math.min(MAX_TAIL_RATIO, Math.sqrt(safeW / Math.max(W_FLOOR_MULT, refNew)));
    const tailRatioMid = Math.min(
      MAX_TAIL_RATIO,
      Math.sqrt(safeW / Math.max(W_FLOOR_MULT, Math.sqrt(refPrev * refNew))),
    );
    const tailNow = LOTUS_CONSENSUS.T_G_XPI * tailRatioNow;
    const tailIss = state.tailPrev + Math.max(0, blocks - 1.0) * LOTUS_CONSENSUS.T_G_XPI * tailRatioMid;
    state.refWorkMult = refNew;
    state.prevWorkMult = safeW;
    state.tailPrev = tailNow;
    state.cumTail += tailIss;

    const bBlk = bootIss / blocks;
    const subsidyBlk = bBlk + tailNow;

    // Accepted 2026-12-06 P05 fee burn (no retired Q or L_own)
    const txBlk = txPerDay / LOTUS_CONSENSUS.BLOCKS_PER_DAY;
    const rawBurnBlk = feeBurnPerBlockXpi(txBlk, subsidyBlk, safeW);
    const rawFeeBurnTotal = rawBurnBlk * blocks;

    // Compute feeScale BEFORE crediting minerFee so zero unbacked coins are ever minted
    const subNewCoins = bootIss + tailIss;
    const approxSubsidySold = subNewCoins * 0.5 * (prior.minerSell + prior.stakeSell);
    const feeScale =
      rawFeeBurnTotal > 0 ? Math.min(1.0, (state.flt + approxSubsidySold) / (2.0 * rawFeeBurnTotal)) : 1.0;
    const feeBurn = rawFeeBurnTotal * feeScale;
    const minerFee = feeBurn; // 50% burned, 50% to coinbase
    state.cumBurn += feeBurn;

    // 50% miner / 50% staker coinbase split + endogenous opex-driven treasury selling
    const coinbase = subNewCoins + minerFee;
    const toMinersTotal = 0.5 * coinbase;
    const toStakers = 0.5 * coinbase;

    const P_cur = Math.exp(state.lnP);
    let soldFromMiners = 0;
    for (let m = 0; m < NUM_MINERS; m += 1) {
      const shareM = state.mWork[m]! / safeW;
      const inflowM = toMinersTotal * shareM;
      const opexUsdSub =
        (state.mWork[m]! * WG / 1e15) *
        (state.kwhPer1e15Launch / state.mEff[m]!) *
        state.mPowerCostKwh[m]! *
        energyMult *
        blocks;
      const opexXpiNeed = opexUsdSub / Math.max(P_cur, 1e-9);
      const availM = state.mTre[m]! + inflowM;
      const sellM = Math.min(availM, Math.max(prior.minerSell * inflowM, opexXpiNeed));
      state.mTre[m] = availM - sellM;
      soldFromMiners += sellM;
    }

    const relS = state.sTre * (1.0 - Math.exp(-0.12 * DT_SUB_YEARS));
    const sellS = Math.min(state.sTre + toStakers, prior.stakeSell * toStakers + relS);
    state.sTre = state.sTre + toStakers - sellS;

    const totalSold = soldFromMiners + sellS;
    state.flt = Math.max(1.0, state.flt + totalSold - 2.0 * feeBurn);

    let mTreSum = 0;
    for (let m = 0; m < NUM_MINERS; m += 1) mTreSum += state.mTre[m]!;
    const M_pools = state.flt + mTreSum + state.sTre;
    const M_ledger = (LOTUS_CONSENSUS.RESERVE_0_XPI - state.reserveR) + state.cumTail - state.cumBurn;
    subConsErr = M_ledger > 0 ? Math.abs(M_pools - M_ledger) / M_ledger : 0;
    if (subConsErr > state.maxConservationRelError) state.maxConservationRelError = subConsErr;

    // Price clearing against circulating float
    const netIss = subNewCoins - feeBurn;
    state.lastNetInflYr = clamp(netIss / DT_SUB_YEARS / Math.max(M_pools, 1.0), -1.0, 5.0);
    state.lastTxBlk = txBlk;
    state.lastFeeBurnBlk = rawBurnBlk * feeScale;

    if (!disableInternalSentiment) {
      state.zSent =
        state.zSent - state.zSent * DT_SUB_YEARS + prior.sentVol * Math.sqrt(DT_SUB_YEARS) * randn();
    }
    const vAdj = Math.max(100, vStarUsd) * Math.exp(state.zSent) * macroMult;
    const qSell = clamp(totalSold / DT_SUB_DAYS / Math.max(0.012 * state.flt, 1e-6), 0, 25);
    const lnTarget = Math.log(vAdj / Math.max(state.flt, 1.0)) - 0.065 * Math.sqrt(qSell);
    state.lnP = state.lnP + (1.0 - Math.exp(-DT_SUB_DAYS / prior.tauP)) * (lnTarget - state.lnP);

    state.fFast += (1.0 - Math.exp(-DT_SUB_DAYS / 14.0)) * (state.lnP - state.fFast);
    state.fSlow += (1.0 - Math.exp(-DT_SUB_DAYS / 90.0)) * (state.lnP - state.fSlow);
    state.peakLnP += (1.0 - Math.exp(-DT_SUB_YEARS)) * (state.lnP - state.peakLnP);

    // Update 32 discrete mining operators (hysteresis replicator dynamics + industry R&D unlock)
    const P_next = Math.exp(state.lnP);
    const revBlkUsd = 0.5 * (subsidyBlk + minerFee / blocks) * P_next;
    state.revYrUsd +=
      (1.0 - Math.exp(-DT_SUB_YEARS)) * (revBlkUsd * LOTUS_CONSENSUS.BLOCKS_PER_YEAR - state.revYrUsd);
    if (state.revYrUsd > prior.fpgaUsd && !Number.isFinite(state.tFpgaUnlock)) state.tFpgaUnlock = tYr + 0.75;
    if (state.revYrUsd > prior.asicUsd && !Number.isFinite(state.tAsicUnlock)) state.tAsicUnlock = tYr + 1.5;

    const revPerWgUsd = revBlkUsd / safeW;
    let newWTotal = 0;
    for (let m = 0; m < NUM_MINERS; m += 1) {
      const gpuTrend = Math.exp(0.16 * Math.min(tYr, state.tAsicUnlock, 30.0));
      const fpgaOn = tYr >= state.tFpgaUnlock + state.mAdoptLag[m]! * 0.5;
      const asicOn = tYr >= state.tAsicUnlock + state.mAdoptLag[m]!;
      let hwMult = gpuTrend * asicShockMult;
      if (asicOn) {
        const since = tYr - (state.tAsicUnlock + state.mAdoptLag[m]!);
        const mat = Math.log(prior.postGain) * (1.0 - Math.exp(-since / 6.0));
        hwMult = gpuTrend * prior.asicGain * Math.exp(mat) * asicShockMult;
        state.mTier[m] = 2;
      } else if (fpgaOn) {
        hwMult = gpuTrend * 5.5 * asicShockMult;
        state.mTier[m] = 1;
      } else {
        state.mTier[m] = 0;
      }
      state.mEff[m] = hwMult;

      const opexShare = state.mTier[m] === 2 ? 0.72 : 0.45;
      const opexPerWg = (WG / 1e15) * (state.kwhPer1e15Launch / hwMult) * state.mPowerCostKwh[m]! * energyMult;
      const allInPerWg = opexPerWg / opexShare;

      let wm = state.mWork[m]!;
      if (revPerWgUsd > allInPerWg) {
        const margin = clamp((revPerWgUsd - allInPerWg) / allInPerWg, 0, 2.0);
        const targetW = Math.min(state.mCapMult[m]!, wm * (1.0 + 0.45 * margin) + 0.05);
        wm = wm + (targetW - wm) * (1.0 - Math.exp(-DT_SUB_DAYS / state.mTauUp[m]!));
      } else if (revPerWgUsd < opexPerWg) {
        wm = wm * Math.exp(-DT_SUB_DAYS / state.mTauDown[m]!);
      } else {
        wm = wm * Math.exp(-0.18 * DT_SUB_YEARS);
      }
      wm = clamp(wm, W_FLOOR_MULT / NUM_MINERS, state.mCapMult[m]!);
      state.mWork[m] = wm;
      newWTotal += wm;
    }
    state.wTotalMult = Math.max(W_FLOOR_MULT, newWTotal);
  }

  state.lastConservationRelError = subConsErr;
  const priceUsd = Math.exp(state.lnP);
  const minerFleet = getAvuMinerFleetSnapshot(state);
  const dominantTier: "GPU" | "FPGA" | "ASIC" =
    minerFleet.asicWorkSharePct >= 50
      ? "ASIC"
      : minerFleet.fpgaWorkSharePct >= 50
        ? "FPGA"
        : "GPU";

  return {
    priceUsd,
    priceAvu: priceUsd / USD_PER_AVU,
    circulatingSupplyXpi: getAvuMarketCirculatingSupply(state),
    netIssuancePctYr: state.lastNetInflYr * 100,
    workMultiple: minerFleet.workMultiple,
    tailRatio: minerFleet.tailRatio,
    txPerBlock: state.lastTxBlk,
    feeBurnPerBlockXpi: state.lastFeeBurnBlk,
    conservationRelError: subConsErr,
    dominantTier,
    minerFleet,
  };
}
