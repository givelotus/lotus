import { mulberry32, randNormal } from './prng.ts';
import {
  LOTUS_MONETARY_PRIORS,
  type PriorDoc,
} from './lotusMonetary.ts';
import {
  USD_PER_AVU,
  createAvuMiningMarket,
  getAvuMarketCirculatingSupply,
  stepAvuMiningMonth,
} from './avuMiningEquilibrium.ts';

export type CurrencyChoice = 'usd' | 'usd_debt' | 'btc' | 'dual_xpi_usd' | 'xpi';

export type BeliefType = 'fundamentalist' | 'price_watcher' | 'conformist';

export type CurrencyCompPresetId =
  | 'emerging_crisis'
  | 'status_quo_fail'
  | 'usd_collapse'
  | 'grassroots_wave'
  | 'no_lotus';

/**
 * Documented priors and structural parameters for the currency-competition ABM.
 * Monetary-schedule constants come directly from `lotusMonetary.ts` (accepted P05/P06 consensus).
 */
export const CURRENCY_COMP_PRIORS: readonly PriorDoc[] = [
  ...LOTUS_MONETARY_PRIORS,
  {
    name: 'INITIAL_CHAIN_AGE_MONTHS',
    value: '12 months',
    source: 'judgement',
    note: 'Pioneer phase prior to local-town encounter (1,000 global pioneers; 0% local adoption at t=0).',
  },
  {
    name: 'BTC_INITIAL_ISSUANCE_PCT',
    value: '0.84%/yr, halving at month 16 from Dec 2026 then every 48 months (months 16, 64, 112, ...)',
    source: 'consensus',
    note: 'Post-2024 Bitcoin epoch subsidy rate (3.125 BTC/block) stepping down 50% at the ~April 2028 halving and every 4 years thereafter, with diminishing marginal halving impulse (1 - 0.5^h) for real return and L1 fee pressure.',
  },
  {
    name: 'BTC_CYCLE_HARMONICS',
    value: '48-month halving sine (amp 4.5%*btcVol) + 17-month liquidity cosine (amp 2.0%*btcVol)',
    source: 'judgement',
    note: 'Stylized medium-term BTC boom-bust and macro-liquidity oscillation; independent of local fiat CPI.',
  },
  {
    name: 'GRANOVETTER_THRESHOLDS',
    value: 'Fundamentalists ~0.01-0.28, Price-Watchers ~0.12-0.85, Conformists ~0.20-0.96',
    source: 'literature',
    note: 'Granovetter (1978) heterogeneous activation threshold distribution across belief archetypes.',
  },
  {
    name: 'COMPLEX_CONTAGION_GRAPH',
    value: '4 local cluster peers + local merchant + 1 adjacent-cluster weak tie',
    source: 'literature',
    note: 'Centola & Macy (2007) clustered neighborhood graph with bridging weak ties.',
  },
  {
    name: 'BILATERAL_TRADE_MATCHING',
    value: '3 pairwise X -> Y encounters per household per month',
    source: 'literature',
    note: 'Kiyotaki & Wright (1989) search-theoretic bilateral settlement matching.',
  },
  {
    name: 'GRESHAM_VS_THIERS_REGIME',
    value: 'Fixed-rate legal tender -> Gresham hoarding; floating exchange rate -> Thiers adoption',
    source: 'literature',
    note: 'Rolnick & Weber (1986) / Bernholz (1989): Gresham requires legal par enforcement; Thiers holds under floating rates.',
  },
  {
    name: 'SEED_UNCERTAINTY_LOGNORMAL',
    value: 'onboarding sigma=0.50, coldStart sigma=0.58, giftingConv sigma=0.48, regimeShift sigma=0.58, AR(1) sentiment phi=0.86, sigma=0.14',
    source: 'judgement',
    note: 'Per-seed structural uncertainty and monthly sentiment shock process so outcomes show realistic spread across seeds.',
  },
  {
    name: 'PORTFOLIO_REBALANCE_RATE',
    value: '10%/month toward softmax target (temp=0.65)',
    source: 'judgement',
    note: 'Gradual monthly savings reallocation across USD, BTC, and XPI.',
  },
  {
    name: 'TALEB_INTRANSIGENT_MINORITY',
    value: '0-25% committed XPI minority (default 5%)',
    source: 'literature',
    note: 'Taleb (2016) minority rule: a small committed minority preferring XPI and rejecting USD/BTC when possible induces flexible merchants and peers to add XPI acceptance.',
  },
];

export interface CurrencyCompParams {
  /** Annual USD & debt-linked fiat inflation rate (0..30 %/yr). */
  usdInflationRate: number;
  /** Banking friction, freeze risk, and remittance cost (0..100). */
  capitalControls: number;
  /** Grassroots zero-capital spare-compute mining & P2P gifting outreach (0..100). */
  seedMiningGifting: number;
  /** BTC boom-bust volatility & L1 fee friction (20..100). */
  btcVolatility: number;
  /** Incumbent USD network-effect inertia (0..100). */
  networkStickiness: number;
  /** Granovetter (1978) social activation stubbornness (0..100). Higher = steeper thresholds & missing rungs. */
  socialStubbornness: number;
  /** Outside network onboarding & participant expansion pace (0..100), driving endogenous XPI valuation. */
  externalOnboarding: number;
  /** Enforced fixed-rate legal-tender laws & spending tax friction (0..100). High values trigger Gresham's Law (spend USD at par, hoard XPI/BTC); low values allow floating-rate Thiers' Law. */
  legalTenderEnforcement?: number;
  /** Whether Lotus (XPI) exists in this simulation (false for the No Lotus USD-vs-BTC baseline). */
  lotusEnabled?: boolean;
  /** Number of simulated citizens & merchants (50..1000, default 400). */
  agentCount?: number;
  /** % of population acting as a committed Taleb (2016) intransigent XPI minority (0..25). */
  intransigentMinorityPct?: number;
  /** Deterministic PRNG seed. */
  seed: number;
}

export interface CurrencyCompPreset {
  id: CurrencyCompPresetId;
  label: string;
  description: string;
  params: CurrencyCompParams;
}

export interface CompetitionAgent {
  id: number;
  role: 'household' | 'merchant';
  beliefType: BeliefType;
  /** Granovetter activation threshold (0..1): fraction of direct peers required to flip. */
  activationThreshold: number;
  primaryCurrency: CurrencyChoice;
  acceptsUsd: boolean;
  acceptsXpi: boolean;
  acceptsBtc: boolean;
  realWealth: number;
  switchedMonth: number | null;
}

export interface NeighborComparison {
  id: 'earlyXpi' | 'usdHoldout' | 'btcOnly';
  name: string;
  strategy: string;
  primaryCurrency: CurrencyChoice;
  startingPurchasingPower: number;
  finalPurchasingPower: number;
  purchasingPowerChangePct: number;
  switchedMonth: number | null;
  /** Real simulated agent ID when backed directly by an individual agent in the economy. */
  agentId?: number | null;
  notes: string;
}

export interface CurrencyCompForces {
  networkEffectUsd: number;
  inflationPain: number;
  btcFriction: number;
  xpiGrassrootsPull: number;
}

export interface CurrencyCompTick {
  month: number;
  usdPaymentSharePct: number;
  btcPaymentSharePct: number;
  xpiPaymentSharePct: number;
  /** Independent multi-currency acceptance rates (do NOT need to sum to 100%). */
  usdAcceptancePct: number;
  btcAcceptancePct: number;
  xpiAcceptancePct: number;
  /** % of agents simultaneously accepting BOTH USD and XPI. */
  dualCurrencyPct: number;
  usdSavingsSharePct: number;
  btcSavingsSharePct: number;
  xpiSavingsSharePct: number;
  merchantXpiPct: number;
  usdDebtTrappedPct: number;
  /** % of pairwise X -> Y bilateral trades settled in XPI this month (Kiyotaki-Wright). */
  bilateralXpiSettlementPct: number;
  /** % of pairwise X -> Y bilateral trades settled in BTC this month (Kiyotaki-Wright). */
  bilateralBtcSettlementPct: number;
  /** Expanding global active XPI participant count (starts at 1,000 pioneers; 0% in local town; 0 when Lotus disabled). */
  activeNetworkParticipants: number;
  /** Endogenous XPI real purchasing power index (100 at month 0; 0 when Lotus disabled). */
  xpiPriceIndex: number;
  /** Endogenous XPI real value in AVU (1 AVU = 1 kWh ≈ $0.10 in 2026 USD) from the shared 32-miner equilibrium core. */
  xpiPriceAvu: number;
  /** Dominant active mining hardware tier in the 32-miner fleet (GPU / FPGA / ASIC). */
  xpiMinerTier: 'GPU' | 'FPGA' | 'ASIC';
  /** Relative 3-pool XPI conservation error (always < 1e-6). */
  xpiConservationRelError: number;
  /** BTC real purchasing power index (100 at month 0). */
  btcPriceIndex: number;
  /** Live annualized net XPI issuance rate (%/yr) from the accepted Lotus consensus schedule (bootstrap + moving-reference tail - 50% fee burn). */
  xpiNetIssuancePct: number;
  /** Endogenous XPI mining work/difficulty index (1.0 at month 0; 0 when Lotus disabled). */
  xpiDifficultyIndex: number;
  /** Cumulative circulating XPI supply index relative to month 0 (1.0 at month 0; 0 when Lotus disabled). */
  xpiSupplyIndex: number;
  /** Live annualized BTC issuance rate (%/yr) stepping down 50% every 48-month halving. */
  btcIssuancePct: number;
  forces: CurrencyCompForces;
}

export interface CurrencyCompSnapshot {
  params: CurrencyCompParams;
  steps: number;
  history: CurrencyCompTick[];
  latest: CurrencyCompTick;
  agents: CompetitionAgent[];
  tippingMonth: number | null;
  neighbors: {
    earlyXpi: NeighborComparison;
    usdHoldout: NeighborComparison;
    btcOnly: NeighborComparison;
  };
}

export interface CurrencyCompEnsembleBandPoint {
  month: number;
  xpiAcceptanceP10: number;
  xpiAcceptanceP50: number;
  xpiAcceptanceP90: number;
  xpiPaymentP10: number;
  xpiPaymentP50: number;
  xpiPaymentP90: number;
}

export interface CurrencyCompEnsembleResult {
  seeds: number[];
  /** Per-seed tipping month (null if that seed never tipped within the simulated horizon). */
  tippingMonths: (number | null)[];
  tippingRatePct: number;
  medianFinalXpiAcceptancePct: number;
  medianFinalXpiPaymentPct: number;
  bands: CurrencyCompEnsembleBandPoint[];
}

export const DEFAULT_CURRENCY_COMP_PARAMS: CurrencyCompParams = {
  usdInflationRate: 14,
  capitalControls: 50,
  seedMiningGifting: 55,
  btcVolatility: 70,
  networkStickiness: 55,
  socialStubbornness: 48,
  externalOnboarding: 45,
  legalTenderEnforcement: 35,
  intransigentMinorityPct: 2,
  lotusEnabled: true,
  agentCount: 400,
  seed: 2026,
};

export const CURRENCY_COMP_PRESETS: Record<CurrencyCompPresetId, CurrencyCompPreset> = {
  emerging_crisis: {
    id: 'emerging_crisis',
    label: 'High Inflation & Capital Controls',
    description:
      '14%/yr fiat erosion and banking friction push households to save in BTC while grassroots mining, rising outside adoption, and local merchant clusters test Granovetter thresholds.',
    params: { ...DEFAULT_CURRENCY_COMP_PARAMS },
  },
  status_quo_fail: {
    id: 'status_quo_fail',
    label: 'Calm USD (Slow Build)',
    description:
      'Even with dedicated Lotusians relentlessly gifting & mining (65% outreach), low 2%/yr USD inflation, 80% payroll lock-in, and high social stubbornness keep XPI a small enclave in most worlds.',
    params: {
      usdInflationRate: 2,
      capitalControls: 5,
      seedMiningGifting: 65,
      btcVolatility: 60,
      networkStickiness: 80,
      socialStubbornness: 78,
      externalOnboarding: 15,
      legalTenderEnforcement: 80,
      intransigentMinorityPct: 5,
      lotusEnabled: true,
      seed: 2026,
    },
  },
  usd_collapse: {
    id: 'usd_collapse',
    label: 'USD Debt Crisis & Reserve Flight',
    description:
      'Severe 28%/yr inflation and 75% capital controls trigger rapid flight out of fiat into BTC savings and XPI everyday commerce as outside participants surge.',
    params: {
      usdInflationRate: 28,
      capitalControls: 75,
      seedMiningGifting: 65,
      btcVolatility: 75,
      networkStickiness: 45,
      socialStubbornness: 38,
      externalOnboarding: 68,
      legalTenderEnforcement: 20,
      intransigentMinorityPct: 2,
      lotusEnabled: true,
      seed: 2026,
    },
  },
  grassroots_wave: {
    id: 'grassroots_wave',
    label: 'Moderate Inflation + Grassroots Wave',
    description:
      'Moderate 7%/yr inflation paired with strong zero-capital spare-compute mining, peer gifting, and expanding outside users builds dense complex-contagion clusters organically—with genuine uncertainty over whether it tips.',
    params: {
      usdInflationRate: 7,
      capitalControls: 25,
      seedMiningGifting: 85,
      btcVolatility: 70,
      networkStickiness: 50,
      socialStubbornness: 42,
      externalOnboarding: 62,
      legalTenderEnforcement: 35,
      intransigentMinorityPct: 4,
      lotusEnabled: true,
      seed: 2026,
    },
  },
  no_lotus: {
    id: 'no_lotus',
    label: 'No Lotus (USD vs. BTC Only)',
    description:
      'Counterfactual baseline where Lotus (XPI) is never born. Under 14%/yr inflation and 50% capital controls, savers flee USD into BTC, while everyday retail checkout remains trapped in USD because BTC volatility and L1 fees block daily commerce.',
    params: {
      usdInflationRate: 14,
      capitalControls: 50,
      seedMiningGifting: 0,
      btcVolatility: 70,
      networkStickiness: 55,
      socialStubbornness: 48,
      externalOnboarding: 0,
      legalTenderEnforcement: 35,
      intransigentMinorityPct: 0,
      lotusEnabled: false,
      seed: 2026,
    },
  },
};

interface InternalAgent {
  id: number;
  role: 'household' | 'merchant';
  clusterId: number;
  beliefType: BeliefType;
  /** Personal Granovetter (1978) activation threshold (0..1). */
  activationThreshold: number;
  /** Direct social & trade graph peer IDs (local cluster + merchant + cross-cluster weak ties). */
  peers: number[];
  primaryCurrency: CurrencyChoice;
  acceptsUsd: boolean;
  acceptsXpi: boolean;
  acceptsBtc: boolean;
  /** Continuous diversified savings portfolio weights (sum to 1.0). */
  saveWUsd: number;
  saveWBtc: number;
  saveWXpi: number;
  initialWealth: number;
  realWealth: number;
  debtRatio: number;
  usdInstitutionalLock: number;
  btcConviction: number;
  techOpenness: number;
  riskTolerance: number;
  /** True if this agent is part of the committed Taleb intransigent XPI minority. */
  intransigentXpi: boolean;
  xpiExposed: boolean;
  /** Accumulated bilateral XPI trade familiarity (0..1) from pairwise X -> Y encounters. */
  xpiFamiliarity: number;
  switchedMonth: number | null;
  firstSwitchedMonth: number | null;
}

const DEFAULT_AGENT_COUNT = 400;
const INITIAL_NETWORK_PARTICIPANTS = 1000;
const INITIAL_CHAIN_AGE_MONTHS = 12;

interface PopConfig {
  totalAgents: number;
  householdCount: number;
  merchantCount: number;
  clusterCount: number;
  initialBtcHouseholds: number;
  initialBtcMerchants: number;
}

function derivePop(agentCount?: number): PopConfig {
  const totalAgents = Math.round(clamp(agentCount ?? DEFAULT_AGENT_COUNT, 50, 1000));
  const merchantCount = Math.max(5, Math.round(totalAgents * 0.1));
  const householdCount = totalAgents - merchantCount;
  const clusterCount = Math.round(clamp(totalAgents / 20, 5, 40));
  const initialBtcHouseholds = Math.max(1, Math.round(householdCount * 0.05));
  const initialBtcMerchants = Math.max(1, Math.round(merchantCount * 0.05));
  return {
    totalAgents,
    householdCount,
    merchantCount,
    clusterCount,
    initialBtcHouseholds,
    initialBtcMerchants,
  };
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const pos = clamp(q, 0, 1) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

function normalizeParams(input?: Partial<CurrencyCompParams>): CurrencyCompParams {
  return {
    usdInflationRate: clamp(
      input?.usdInflationRate ?? DEFAULT_CURRENCY_COMP_PARAMS.usdInflationRate,
      0,
      30,
    ),
    capitalControls: clamp(
      input?.capitalControls ?? DEFAULT_CURRENCY_COMP_PARAMS.capitalControls,
      0,
      100,
    ),
    seedMiningGifting: clamp(
      input?.seedMiningGifting ?? DEFAULT_CURRENCY_COMP_PARAMS.seedMiningGifting,
      0,
      100,
    ),
    btcVolatility: clamp(
      input?.btcVolatility ?? DEFAULT_CURRENCY_COMP_PARAMS.btcVolatility,
      20,
      100,
    ),
    networkStickiness: clamp(
      input?.networkStickiness ?? DEFAULT_CURRENCY_COMP_PARAMS.networkStickiness,
      0,
      100,
    ),
    socialStubbornness: clamp(
      input?.socialStubbornness ?? DEFAULT_CURRENCY_COMP_PARAMS.socialStubbornness,
      0,
      100,
    ),
    externalOnboarding: clamp(
      input?.externalOnboarding ?? DEFAULT_CURRENCY_COMP_PARAMS.externalOnboarding,
      0,
      100,
    ),
    legalTenderEnforcement: clamp(
      input?.legalTenderEnforcement ?? DEFAULT_CURRENCY_COMP_PARAMS.legalTenderEnforcement ?? 35,
      0,
      100,
    ),
    intransigentMinorityPct: clamp(
      input?.intransigentMinorityPct ?? DEFAULT_CURRENCY_COMP_PARAMS.intransigentMinorityPct ?? 5,
      0,
      25,
    ),
    lotusEnabled: input?.lotusEnabled ?? DEFAULT_CURRENCY_COMP_PARAMS.lotusEnabled ?? true,
    agentCount: Math.round(clamp(input?.agentCount ?? DEFAULT_AGENT_COUNT, 50, 1000)),
    seed: Math.floor(input?.seed ?? DEFAULT_CURRENCY_COMP_PARAMS.seed),
  };
}

function assignBeliefType(rng: () => number): BeliefType {
  const u = rng();
  if (u < 0.14) return 'fundamentalist';
  if (u < 0.52) return 'price_watcher';
  return 'conformist';
}

function drawGranovetterThreshold(
  beliefType: BeliefType,
  stubbornnessNorm: number,
  rng: () => number,
): number {
  if (beliefType === 'fundamentalist') {
    return clamp(0.01 + 0.12 * stubbornnessNorm + randNormal(rng, 0, 0.04), 0, 0.28);
  }
  if (beliefType === 'price_watcher') {
    return clamp(0.12 + 0.34 * stubbornnessNorm + randNormal(rng, 0, 0.11), 0.04, 0.85);
  }
  return clamp(0.2 + 0.52 * stubbornnessNorm + randNormal(rng, 0, 0.16), 0.08, 0.96);
}

function createInitialAgents(
  rng: () => number,
  params: CurrencyCompParams,
  pop: PopConfig,
): InternalAgent[] {
  const agents: InternalAgent[] = [];
  const stubbornNorm = params.socialStubbornness / 100;
  const extraBtcSavers = Math.max(1, Math.round(pop.householdCount / 30));

  for (let i = 0; i < pop.householdCount; i += 1) {
    const clusterId = i % pop.clusterCount;
    const isInitialBtc = i < pop.initialBtcHouseholds;
    const beliefType = assignBeliefType(rng);
    const activationThreshold = drawGranovetterThreshold(beliefType, stubbornNorm, rng);
    const techOpenness = clamp(0.5 + randNormal(rng, 0, 0.22), 0.05, 0.98);
    const riskTolerance = clamp(0.45 + randNormal(rng, 0, 0.24), 0.05, 0.98);
    const debtRatio = clamp(0.28 + randNormal(rng, 0, 0.18), 0, 0.75);
    const usdInstitutionalLock = clamp(0.32 + randNormal(rng, 0, 0.28), 0.02, 0.98);
    const btcConviction = isInitialBtc
      ? clamp(0.75 + randNormal(rng, 0, 0.12), 0.55, 0.99)
      : clamp(0.38 + 0.35 * riskTolerance + randNormal(rng, 0, 0.2), 0.05, 0.96);
    const realWealth = clamp(100 + randNormal(rng, 0, 26), 35, 220);

    const isExtraBtc =
      !isInitialBtc &&
      i >= pop.initialBtcHouseholds &&
      i < pop.initialBtcHouseholds + extraBtcSavers;
    const saveWBtc = isInitialBtc ? 0.8 : isExtraBtc ? 0.35 : 0;
    const saveWUsd = 1 - saveWBtc;

    agents.push({
      id: i,
      role: 'household',
      clusterId,
      beliefType,
      activationThreshold,
      peers: [],
      primaryCurrency: isInitialBtc ? 'btc' : 'usd',
      acceptsUsd: true,
      acceptsXpi: false,
      acceptsBtc: isInitialBtc,
      saveWUsd,
      saveWBtc,
      saveWXpi: 0,
      initialWealth: realWealth,
      realWealth,
      debtRatio,
      usdInstitutionalLock,
      btcConviction,
      techOpenness,
      riskTolerance,
      intransigentXpi: false,
      xpiExposed: false,
      xpiFamiliarity: 0,
      switchedMonth: null,
      firstSwitchedMonth: null,
    });
  }

  for (let j = 0; j < pop.merchantCount; j += 1) {
    const id = pop.householdCount + j;
    const clusterId = j % pop.clusterCount;
    const isInitialBtc = j < pop.initialBtcMerchants;
    const beliefType = assignBeliefType(rng);
    const activationThreshold = drawGranovetterThreshold(beliefType, stubbornNorm, rng);
    const techOpenness = clamp(0.48 + randNormal(rng, 0, 0.2), 0.05, 0.98);
    const riskTolerance = clamp(0.4 + randNormal(rng, 0, 0.2), 0.05, 0.95);
    const debtRatio = clamp(0.22 + randNormal(rng, 0, 0.14), 0, 0.6);
    const usdInstitutionalLock = clamp(0.3 + randNormal(rng, 0, 0.24), 0.02, 0.95);
    const btcConviction = isInitialBtc
      ? clamp(0.72 + randNormal(rng, 0, 0.12), 0.5, 0.98)
      : clamp(0.32 + 0.3 * riskTolerance + randNormal(rng, 0, 0.18), 0.05, 0.92);
    const realWealth = clamp(220 + randNormal(rng, 0, 45), 90, 420);

    agents.push({
      id,
      role: 'merchant',
      clusterId,
      beliefType,
      activationThreshold,
      peers: [],
      primaryCurrency: isInitialBtc ? 'btc' : 'usd',
      acceptsUsd: true,
      acceptsXpi: false,
      acceptsBtc: isInitialBtc,
      saveWUsd: isInitialBtc ? 0.25 : 1,
      saveWBtc: isInitialBtc ? 0.75 : 0,
      saveWXpi: 0,
      initialWealth: realWealth,
      realWealth,
      debtRatio,
      usdInstitutionalLock,
      btcConviction,
      techOpenness,
      riskTolerance,
      intransigentXpi: false,
      xpiExposed: false,
      xpiFamiliarity: 0,
      switchedMonth: null,
      firstSwitchedMonth: null,
    });
  }

  // Assign committed Taleb (2016) intransigent XPI minority from lowest-threshold, highest-tech-openness
  // non-BTC-maxi agents when Lotus is enabled (0% when lotusEnabled === false or slider === 0).
  const minorityPct = params.lotusEnabled !== false ? (params.intransigentMinorityPct ?? 0) : 0;
  const minorityTarget = Math.round((agents.length * minorityPct) / 100);
  if (minorityTarget > 0) {
    const candidates = agents
      .filter((a) => a.primaryCurrency !== 'btc')
      .sort((a, b) => {
        const scoreA = (a.beliefType === 'fundamentalist' ? 1 : 0) + a.techOpenness - a.activationThreshold;
        const scoreB = (b.beliefType === 'fundamentalist' ? 1 : 0) + b.techOpenness - b.activationThreshold;
        return scoreB - scoreA;
      });
    for (let k = 0; k < Math.min(minorityTarget, candidates.length); k += 1) {
      candidates[k]!.intransigentXpi = true;
    }
  }

  // Wire Centola-style complex-contagion social & trade graph:
  // Each agent connects to 4 local-cluster peers, 1 local merchant, and 1 cross-cluster weak tie.
  const clusterMembers: number[][] = Array.from({ length: pop.clusterCount }, () => []);
  const clusterMerchants: number[][] = Array.from({ length: pop.clusterCount }, () => []);
  for (let i = 0; i < agents.length; i += 1) {
    const a = agents[i]!;
    clusterMembers[a.clusterId]!.push(a.id);
    if (a.role === 'merchant') {
      clusterMerchants[a.clusterId]!.push(a.id);
    }
  }

  for (let i = 0; i < agents.length; i += 1) {
    const a = agents[i]!;
    const peers = new Set<number>();
    const local = clusterMembers[a.clusterId]!;
    const merch = clusterMerchants[a.clusterId]!;

    for (let k = 0; k < merch.length; k += 1) {
      if (merch[k] !== a.id) peers.add(merch[k]!);
    }

    let guard = 0;
    while (peers.size < 5 && guard < 24) {
      const candidate = local[Math.floor(rng() * local.length)]!;
      if (candidate !== a.id) peers.add(candidate);
      guard += 1;
    }

    const adjCluster = (a.clusterId + (rng() < 0.5 ? 1 : pop.clusterCount - 1)) % pop.clusterCount;
    const adjList = clusterMembers[adjCluster]!;
    peers.add(adjList[Math.floor(rng() * adjList.length)]!);

    a.peers = Array.from(peers);
  }

  return agents;
}

function buildTick(
  month: number,
  agents: InternalAgent[],
  params: CurrencyCompParams,
  pop: PopConfig,
  lotusActive: boolean,
  bilateralXpiSettlementPct: number,
  bilateralBtcSettlementPct: number,
  activeNetworkParticipants: number,
  xpiPriceIndex: number,
  xpiPriceAvu: number,
  xpiMinerTier: 'GPU' | 'FPGA' | 'ASIC',
  xpiConservationRelError: number,
  btcPriceIndex: number,
  xpiNetIssuancePct: number,
  xpiDifficultyIndex: number,
  xpiSupplyIndex: number,
  btcIssuancePct: number,
): CurrencyCompTick {
  let usdPay = 0;
  let btcPay = 0;
  let xpiPay = 0;
  let usdAccept = 0;
  let btcAccept = 0;
  let xpiAccept = 0;
  let dualCount = 0;
  let usdSave = 0;
  let btcSave = 0;
  let xpiSave = 0;
  let merchantXpi = 0;
  let usdDebt = 0;

  for (let i = 0; i < agents.length; i += 1) {
    const agent = agents[i]!;
    if (agent.acceptsUsd) usdAccept += 1;
    if (agent.acceptsBtc) btcAccept += 1;
    if (agent.acceptsXpi) xpiAccept += 1;
    if (agent.acceptsUsd && agent.acceptsXpi) dualCount += 1;

    if (agent.primaryCurrency === 'usd' || agent.primaryCurrency === 'usd_debt') {
      usdPay += 1;
      if (agent.primaryCurrency === 'usd_debt') {
        usdDebt += 1;
      }
    } else if (agent.primaryCurrency === 'btc') {
      btcPay += 1;
    } else if (agent.primaryCurrency === 'dual_xpi_usd') {
      // Dual-currency agents accept both USD and XPI, splitting everyday checkout across both rails.
      usdPay += 0.5;
      xpiPay += 0.5;
      if (agent.role === 'merchant') {
        merchantXpi += 1;
      }
    } else {
      xpiPay += 1;
      if (agent.role === 'merchant') {
        merchantXpi += 1;
      }
    }

    usdSave += agent.saveWUsd;
    btcSave += agent.saveWBtc;
    xpiSave += agent.saveWXpi;
  }

  const usdPaymentSharePct = round2((usdPay / pop.totalAgents) * 100);
  const btcPaymentSharePct = round2((btcPay / pop.totalAgents) * 100);
  const xpiPaymentSharePct = round2((xpiPay / pop.totalAgents) * 100);
  const usdAcceptancePct = round2((usdAccept / pop.totalAgents) * 100);
  const btcAcceptancePct = round2((btcAccept / pop.totalAgents) * 100);
  const xpiAcceptancePct = round2((xpiAccept / pop.totalAgents) * 100);
  const dualCurrencyPct = round2((dualCount / pop.totalAgents) * 100);
  const usdSavingsSharePct = round2((usdSave / pop.totalAgents) * 100);
  const btcSavingsSharePct = round2((btcSave / pop.totalAgents) * 100);
  const xpiSavingsSharePct = round2((xpiSave / pop.totalAgents) * 100);
  const merchantXpiPct = round2((merchantXpi / pop.merchantCount) * 100);
  const usdDebtTrappedPct = round2((usdDebt / pop.totalAgents) * 100);

  const stick = params.networkStickiness / 100;
  const inf = params.usdInflationRate / 30;
  const ctrl = params.capitalControls / 100;

  const forces: CurrencyCompForces = {
    networkEffectUsd: round2(clamp(usdPaymentSharePct * (0.4 + 0.6 * stick), 0, 100)),
    inflationPain: round2(clamp(inf * 65 + ctrl * 35, 0, 100)),
    btcFriction: round2(
      clamp(params.btcVolatility * 0.85 + 15 * (1 - btcPaymentSharePct / 100), 0, 100),
    ),
    xpiGrassrootsPull: lotusActive
      ? round2(
          clamp(
            params.seedMiningGifting * 0.35 +
              bilateralXpiSettlementPct * 0.35 +
              merchantXpiPct * 0.15 +
              params.externalOnboarding * 0.15,
            0,
            100,
          ),
        )
      : 0,
  };

  return {
    month,
    usdPaymentSharePct,
    btcPaymentSharePct,
    xpiPaymentSharePct,
    usdAcceptancePct,
    btcAcceptancePct,
    xpiAcceptancePct,
    dualCurrencyPct,
    usdSavingsSharePct,
    btcSavingsSharePct,
    xpiSavingsSharePct,
    merchantXpiPct,
    usdDebtTrappedPct,
    bilateralXpiSettlementPct: round2(bilateralXpiSettlementPct),
    bilateralBtcSettlementPct: round2(bilateralBtcSettlementPct),
    activeNetworkParticipants: Math.round(activeNetworkParticipants),
    xpiPriceIndex: round2(xpiPriceIndex),
    xpiPriceAvu,
    xpiMinerTier,
    xpiConservationRelError,
    btcPriceIndex: round2(btcPriceIndex),
    xpiNetIssuancePct: round2(xpiNetIssuancePct),
    xpiDifficultyIndex: round2(xpiDifficultyIndex),
    xpiSupplyIndex: round2(xpiSupplyIndex),
    btcIssuancePct: round4(btcIssuancePct),
    forces,
  };
}

interface MonthlyWealthMarket {
  monthlyInflationRate: number;
  monthlyControlDrag: number;
  btcMonthlyRealReturn: number;
  btcL1SpendDrag: number;
  xpiMonthlyRealReturn: number;
  gMerchXpi: number;
}

/**
 * Shared monthly real-wealth update rule used identically by every simulated agent
 * and by the pinned reference neighbors (David: 100% USD, Alex: 100% BTC).
 */
function stepAgentMonthlyWealth(
  realWealth: number,
  initialWealth: number,
  saveWUsd: number,
  saveWBtc: number,
  saveWXpi: number,
  chosenPay: CurrencyChoice,
  market: MonthlyWealthMarket,
): number {
  const usdRet = -(market.monthlyInflationRate + market.monthlyControlDrag);
  const portfolioReturn =
    saveWUsd * usdRet +
    saveWBtc * market.btcMonthlyRealReturn +
    saveWXpi * market.xpiMonthlyRealReturn;
  const stockWealth = realWealth * (1 + portfolioReturn);

  // Checkout friction is a flow cost on monthly spending (~8% of starting real wealth,
  // capped by current wealth), never a compounding multiplier on total wealth stock.
  const monthlySpendFlow = Math.min(realWealth, initialWealth) * 0.08;
  let checkoutFlowDelta = 0;
  if (chosenPay === 'btc') {
    checkoutFlowDelta = -monthlySpendFlow * market.btcL1SpendDrag * 2.0;
  } else if (chosenPay === 'usd' || chosenPay === 'usd_debt') {
    checkoutFlowDelta = -monthlySpendFlow * market.monthlyControlDrag * 1.5;
  } else if (chosenPay === 'xpi' || chosenPay === 'dual_xpi_usd') {
    // Thin local merchant acceptance imposes search/conversion friction on spending;
    // liquid XPI checkout has zero friction (it does not mint extra wealth above XPI return).
    const localLiquidity = smoothstep(0.08, 0.5, market.gMerchXpi);
    checkoutFlowDelta = -monthlySpendFlow * 0.008 * (1 - localLiquidity);
  }

  const minWealth = Math.max(1e-4, initialWealth * 1e-4);
  const maxWealth = initialWealth * 1000;
  return clamp(stockWealth + checkoutFlowDelta, minWealth, maxWealth);
}

export function runCurrencyCompSim(
  paramsInput?: Partial<CurrencyCompParams>,
  steps = 120,
): CurrencyCompSnapshot {
  const params = normalizeParams(paramsInput);
  const pop = derivePop(params.agentCount);
  const totalSteps = Math.max(0, Math.floor(steps));
  const rng = mulberry32(params.seed);

  // Explicit counterfactual switch: only `lotusEnabled === false` disables Lotus.
  // When enabled, all seeding/discovery/onboarding forces scale smoothly to 0 as sliders -> 0.
  const lotusActive = params.lotusEnabled !== false;

  // Per-seed structural uncertainty draws (100% deterministic for any given seed).
  const onboardingMult = clamp(Math.exp(randNormal(rng, 0, 0.5)), 0.3, 2.8);
  const coldStartUncertMult = clamp(Math.exp(randNormal(rng, 0, 0.58)), 0.28, 3.6);
  const giftingConvMult = clamp(Math.exp(randNormal(rng, 0, 0.48)), 0.3, 2.6);
  const seedRegimeShift = randNormal(rng, 0, 0.58);

  const agents = createInitialAgents(rng, params, pop);
  const history: CurrencyCompTick[] = [];

  // Initialize shared 32-discrete-miner AVU equilibrium market (R_0=42T, k_boot=22, T_g=2.4M, k_ref=19, 50% fee burn).
  // Uses an isolated deterministic PRNG so agent & structural-uncertainty draws remain invariant.
  const minerRng = mulberry32((params.seed ^ 0x415655) >>> 0);
  const avuMarket = createAvuMiningMarket({
    enabled: lotusActive,
    rand: minerRng,
    initialPriceUsd: 0.0001,
  });
  let xpiPriceAvu = 0;
  let xpiMinerTier: 'GPU' | 'FPGA' | 'ASIC' = 'GPU';
  let xpiConservationRelError = 0;
  let initialSupplyXpi = 1;
  let initialPriceAvu = 1;
  let initialAnnualizedIssuancePct = 0;
  let initialDifficultyIndex = 0;

  if (lotusActive) {
    // Warm up to 12-month chain age at the 1,000-pioneer baseline so month 0 starts with
    // exact 3-pool conservation and consensus year-1 net issuance.
    const pioneerTxDay = INITIAL_NETWORK_PARTICIPANTS * 0.25;
    let warmRes = null;
    for (let wm = 1; wm <= INITIAL_CHAIN_AGE_MONTHS; wm += 1) {
      const warmInflPen = Math.exp(-0.42 * clamp(avuMarket.lastNetInflYr, -0.5, 4.0));
      warmRes = stepAvuMiningMonth(avuMarket, {
        month: wm,
        vStarUsd: INITIAL_NETWORK_PARTICIPANTS * 130 * 0.55 * warmInflPen,
        txPerDay: pioneerTxDay,
        randn: () => 0,
        disableInternalSentiment: true,
      });
    }
    initialSupplyXpi = getAvuMarketCirculatingSupply(avuMarket);
    initialPriceAvu = warmRes ? warmRes.priceAvu : Math.exp(avuMarket.lnP) / USD_PER_AVU;
    initialAnnualizedIssuancePct = warmRes ? warmRes.netIssuancePctYr : 0;
    initialDifficultyIndex = warmRes ? warmRes.workMultiple : 1.0;
    xpiPriceAvu = initialPriceAvu;
    xpiMinerTier = warmRes ? warmRes.dominantTier : 'GPU';
    xpiConservationRelError = warmRes ? warmRes.conservationRelError : 0;
  }

  let activeNetworkParticipants = lotusActive ? INITIAL_NETWORK_PARTICIPANTS : 0;
  let xpiPriceIndex = lotusActive ? 100 : 0;
  let xpiSupplyIndex = lotusActive ? 1.0 : 0;
  let xpiDifficultyIndex = lotusActive ? initialDifficultyIndex : 0;
  let xpiNetIssuancePct = lotusActive ? initialAnnualizedIssuancePct : 0;
  // Post-2024 BTC epoch (~0.84%/yr, halving 50% every 48 months)
  let btcIssuancePct = 0.84;
  const xpiPriceHistory: number[] = [xpiPriceIndex];
  let sentimentShock = 0;

  const tick0 = buildTick(
    0,
    agents,
    params,
    pop,
    lotusActive,
    0,
    0,
    activeNetworkParticipants,
    xpiPriceIndex,
    xpiPriceAvu,
    xpiMinerTier,
    xpiConservationRelError,
    100,
    xpiNetIssuancePct,
    xpiDifficultyIndex,
    xpiSupplyIndex,
    btcIssuancePct,
  );
  history.push(tick0);

  let tippingMonth: number | null = tick0.xpiPaymentSharePct >= 25 ? 0 : null;

  const inf = params.usdInflationRate / 30; // 0..1
  const ctrl = params.capitalControls / 100; // 0..1
  const seedNorm = params.seedMiningGifting / 100; // 0..1
  const btcVol = params.btcVolatility / 100; // 0.2..1
  const stick = params.networkStickiness / 100; // 0..1
  const stubborn = params.socialStubbornness / 100; // 0..1
  const extGrowth = params.externalOnboarding / 100; // 0..1
  const legalNorm = (params.legalTenderEnforcement ?? 35) / 100; // 0..1

  // Fixed-rate legal-tender enforcement regime vs. floating-rate regime:
  // High legal-tender enforcement + capital controls compel par USD acceptance (Gresham's Law).
  // Low enforcement allows floating exchange rates where sound money drives out bad (Thiers' Law).
  const fixedRateEnforcement = clamp(legalNorm * (0.6 + 0.4 * ctrl), 0, 1);
  const floatingFreedom = 1 - 0.65 * fixedRateEnforcement;

  const monthlyInflationRate = params.usdInflationRate / 100 / 12;
  const monthlyControlDrag = (ctrl * 0.045) / 12;

  // Pinned reference shadow agents for USD-holdout (David) and BTC-only (Alex),
  // updated each month through the exact same `stepAgentMonthlyWealth` rule as all households.
  let davidPower = 100;
  let alexPower = 100;

  for (let m = 1; m <= totalSteps; m += 1) {
    // Monthly AR(1) sentiment & price-shock process (deterministic from seeded rng).
    sentimentShock = clamp(0.86 * sentimentShock + randNormal(rng, 0, 0.14), -0.75, 0.75);

    // 1. Compute global and per-cluster shares from start of month m.
    const clusterTotal = new Array<number>(pop.clusterCount).fill(0);
    const clusterUsd = new Array<number>(pop.clusterCount).fill(0);
    const clusterBtc = new Array<number>(pop.clusterCount).fill(0);
    const clusterXpi = new Array<number>(pop.clusterCount).fill(0);
    const clusterMerchTotal = new Array<number>(pop.clusterCount).fill(0);
    const clusterMerchXpi = new Array<number>(pop.clusterCount).fill(0);

    let globalUsdCount = 0;
    let globalBtcCount = 0;
    let globalXpiCount = 0;
    let globalMerchXpiCount = 0;

    for (let i = 0; i < agents.length; i += 1) {
      const a = agents[i]!;
      const c = a.clusterId;
      clusterTotal[c]! += 1;
      if (a.role === 'merchant') {
        clusterMerchTotal[c]! += 1;
      }

      if (a.primaryCurrency === 'usd' || a.primaryCurrency === 'usd_debt') {
        clusterUsd[c]! += 1;
        globalUsdCount += 1;
      } else if (a.primaryCurrency === 'btc') {
        clusterBtc[c]! += 1;
        globalBtcCount += 1;
      } else {
        clusterXpi[c]! += 1;
        globalXpiCount += 1;
        if (a.role === 'merchant') {
          clusterMerchXpi[c]! += 1;
          globalMerchXpiCount += 1;
        }
      }
    }

    const gUsd = globalUsdCount / pop.totalAgents;
    const gBtc = globalBtcCount / pop.totalAgents;
    const gXpi = globalXpiCount / pop.totalAgents;
    const gMerchXpi = globalMerchXpiCount / pop.merchantCount;

    // 2. Pairwise X -> Y bilateral trade negotiation (Kiyotaki-Wright, 1989)
    //    modulated by Gresham's Law under fixed-rate legal-tender enforcement.
    let pairTotalTrades = 0;
    let pairXpiTrades = 0;
    let pairBtcTrades = 0;
    const agentPairXpiSuccess = new Array<number>(pop.totalAgents).fill(0);
    const agentPairAttempts = new Array<number>(pop.totalAgents).fill(0);
    const prev6mPrice = xpiPriceHistory[Math.max(0, xpiPriceHistory.length - 7)]!;
    const prev6mMomentum =
      lotusActive && prev6mPrice > 0
        ? clamp((xpiPriceIndex - prev6mPrice) / prev6mPrice, -0.5, 1.5)
        : 0;

    // Under fixed-rate legal-tender enforcement, dual-currency counterparties spend
    // depreciating USD at par at the register and hoard XPI in savings (Gresham's Law).
    // Diverted trades settle in USD and do NOT build XPI checkout familiarity.
    const greshamHoardProb = clamp(
      fixedRateEnforcement * (0.35 + 0.55 * clamp(prev6mMomentum * 2.5 + 0.35 * inf, 0, 1)),
      0,
      0.85,
    );

    for (let i = 0; i < pop.householdCount; i += 1) {
      const buyer = agents[i]!;
      const tradesThisMonth = Math.min(3, buyer.peers.length);
      for (let t = 0; t < tradesThisMonth; t += 1) {
        const partnerId = buyer.peers[(m + t) % buyer.peers.length]!;
        const seller = agents[partnerId]!;
        pairTotalTrades += 1;

        if (buyer.acceptsBtc && seller.acceptsBtc) {
          pairBtcTrades += 1;
        }

        if (lotusActive) {
          agentPairAttempts[buyer.id]! += 1;
          agentPairAttempts[seller.id]! += 1;

          const buyerWantsXpi =
            buyer.acceptsXpi ||
            (buyer.xpiExposed && buyer.beliefType === 'fundamentalist' && buyer.xpiFamiliarity > 0.25);
          const sellerAcceptsXpi =
            seller.acceptsXpi ||
            (seller.xpiExposed && seller.xpiFamiliarity > 0.45);
          const bothAcceptUsd = buyer.acceptsUsd && seller.acceptsUsd;

          if (buyerWantsXpi && sellerAcceptsXpi) {
            if (bothAcceptUsd && rng() < greshamHoardProb) {
              // Gresham's Law: settled in legally enforced USD at par; XPI is hoarded, no XPI checkout familiarity gained.
            } else {
              pairXpiTrades += 1;
              agentPairXpiSuccess[buyer.id]! += 1;
              agentPairXpiSuccess[seller.id]! += 1;
              buyer.xpiFamiliarity = clamp(buyer.xpiFamiliarity + 0.08, 0, 1);
              seller.xpiFamiliarity = clamp(seller.xpiFamiliarity + 0.08, 0, 1);
            }
          } else if (buyerWantsXpi || sellerAcceptsXpi) {
            // One side prefers XPI, the other falls back to USD:
            // Grassroots pioneer gifting nudges the counterparty's familiarity up.
            const nudge = (0.018 + 0.045 * seedNorm) * giftingConvMult;
            if (!buyerWantsXpi) {
              buyer.xpiExposed = true;
              buyer.xpiFamiliarity = clamp(buyer.xpiFamiliarity + nudge, 0, 1);
            } else {
              seller.xpiExposed = true;
              seller.xpiFamiliarity = clamp(seller.xpiFamiliarity + nudge, 0, 1);
            }
          }
        }
      }
    }

    const bilateralXpiSettlementPct =
      pairTotalTrades > 0 ? (pairXpiTrades / pairTotalTrades) * 100 : 0;
    const bilateralBtcSettlementPct =
      pairTotalTrades > 0 ? (pairBtcTrades / pairTotalTrades) * 100 : 0;
    const bilateralFrac = bilateralXpiSettlementPct / 100;

    // 3. Expanding participant pool, accepted Lotus consensus issuance (lotusMonetary.ts),
    //    and endogenous XPI real purchasing power (no artificial 650 saturation cap).
    let trailing6mXpiMomentum = 0;
    let xpiMonthlyRealReturn = 0;

    if (lotusActive) {
      const logisticCap = 5_000_000_000;
      // Gompertz log-space saturation: fast early pioneer growth that smoothly decelerates
      // as global scale approaches 5B without slamming flat into the cap.
      const logProgress =
        Math.log(Math.max(INITIAL_NETWORK_PARTICIPANTS, activeNetworkParticipants) / INITIAL_NETWORK_PARTICIPANTS) /
        Math.log(logisticCap / INITIAL_NETWORK_PARTICIPANTS);
      const saturation = Math.max(0, 1 - logProgress);
      const shockGrowthMult = Math.exp(sentimentShock * 0.35);
      // Gate all outside participant expansion by extGrowth so Outside Network Growth = 0
      // keeps global participants strictly at the initial pioneer pool.
      const monthlyParticipantGrowth =
        saturation *
        onboardingMult *
        shockGrowthMult *
        extGrowth *
        (0.006 +
          0.098 * (0.2 + 0.8 * smoothstep(0.02, 0.35, gXpi + bilateralFrac * 0.5)) +
          0.082 * inf * smoothstep(0.05, 0.4, gXpi));
      activeNetworkParticipants = clamp(
        activeNetworkParticipants * (1 + monthlyParticipantGrowth),
        INITIAL_NETWORK_PARTICIPANTS,
        logisticCap,
      );

      // Step the shared 32-discrete-miner AVU mining-energy equilibrium core
      // (exact 2026-12-06 P05/P06 consensus + ASERT + GPU -> FPGA -> ASIC + 3-pool conservation).
      // Mirrors globalProxyAbm's Cagan net-issuance cash-demand elasticity.
      const netInflPenalty = Math.exp(-0.42 * clamp(avuMarket.lastNetInflYr, -0.5, 4.0));
      const networkScale = Math.pow(Math.max(1, activeNetworkParticipants / 1e4), 0.14);
      const hEffUsd = Math.min(720, 130 * networkScale) * (0.55 + 0.45 * bilateralFrac) * netInflPenalty;
      const vStarUsd = activeNetworkParticipants * hEffUsd;
      const txPerDay = activeNetworkParticipants * (0.25 + 1.75 * bilateralFrac);
      const shockPriceMult = Math.exp(sentimentShock * 0.55);

      const prevXpiPrice = xpiPriceIndex;
      const avuRes = stepAvuMiningMonth(avuMarket, {
        month: INITIAL_CHAIN_AGE_MONTHS + m,
        vStarUsd,
        txPerDay,
        randn: () => 0,
        externalMacroMult: shockPriceMult,
        disableInternalSentiment: true,
      });

      xpiPriceAvu = avuRes.priceAvu;
      xpiMinerTier = avuRes.dominantTier;
      xpiConservationRelError = avuRes.conservationRelError;
      xpiDifficultyIndex = avuRes.workMultiple;
      xpiNetIssuancePct = avuRes.netIssuancePctYr;
      xpiSupplyIndex = avuRes.circulatingSupplyXpi / initialSupplyXpi;
      xpiPriceIndex = Math.max(5, 100 * (avuRes.priceAvu / Math.max(1e-9, initialPriceAvu)));
      xpiPriceHistory.push(xpiPriceIndex);

      const price6mAgo = xpiPriceHistory[Math.max(0, xpiPriceHistory.length - 7)]!;
      trailing6mXpiMomentum = clamp(
        (xpiPriceIndex - price6mAgo) / Math.max(1, price6mAgo),
        -0.45,
        1.2,
      );
      xpiMonthlyRealReturn = clamp(
        (xpiPriceIndex - prevXpiPrice) / Math.max(1, prevXpiPrice),
        -0.15,
        0.15,
      );
    } else {
      xpiPriceHistory.push(0);
    }

    // 4. BTC 4-year halving issuance schedule (aligned to ~April 2028 = month 16 from Dec 2026:
    //    halvings at months 16, 64, 112, ...) + saturated halving impulse & boom-bust cycle.
    //    BTC real return is independent of local fiat CPI.
    const btcHalvings = m < 16 ? 0 : 1 + Math.floor((m - 16) / 48);
    btcIssuancePct = 0.84 * Math.pow(0.5, btcHalvings);
    const btcHalvingImpulse = 1 - Math.pow(0.5, btcHalvings);
    const btcCycleWave =
      Math.sin((2 * Math.PI * m) / 48) * 0.045 * btcVol +
      Math.cos((2 * Math.PI * m) / 17) * 0.02 * btcVol;
    const btcMonthlyRealReturn = 0.0018 + 0.001 * btcHalvingImpulse + btcCycleWave;
    const btcL1SpendDrag = 0.003 + 0.006 * btcVol + 0.0024 * btcHalvingImpulse;
    const wealthMarket: MonthlyWealthMarket = {
      monthlyInflationRate,
      monthlyControlDrag,
      btcMonthlyRealReturn,
      btcL1SpendDrag,
      xpiMonthlyRealReturn,
      gMerchXpi,
    };

    // 5. Grassroots seeding & peer-to-peer gifting exposure (only when Lotus is active).
    //    Scales smoothly and continuously to 0 as seedMiningGifting -> 0 and externalOnboarding -> 0.
    if (lotusActive) {
      for (let i = 0; i < agents.length; i += 1) {
        const a = agents[i]!;
        if (a.xpiExposed) {
          continue;
        }

        const c = a.clusterId;
        let peerXpiCount = 0;
        for (let p = 0; p < a.peers.length; p += 1) {
          if (agents[a.peers[p]!]!.acceptsXpi) peerXpiCount += 1;
        }
        const peerXpiFrac = a.peers.length > 0 ? peerXpiCount / a.peers.length : 0;
        const clusterSeedFrac = clamp(seedNorm * 6 - c, 0, 1);
        const seedClusterBoost =
          (0.05 * clusterSeedFrac + 0.005) * seedNorm * giftingConvMult;
        const wordOfMouth = peerXpiFrac * (0.18 + 0.3 * seedNorm);
        const extSignal =
          extGrowth *
          0.022 *
          onboardingMult *
          (a.beliefType === 'fundamentalist' ? 1.5 : 1.0);
        const globalMedia = gXpi * 0.1 + extSignal;
        const exposeProb = clamp(
          (seedClusterBoost + wordOfMouth + globalMedia) * (0.45 + 0.75 * a.techOpenness),
          0,
          0.58,
        );

        if (rng() < exposeProb) {
          a.xpiExposed = true;
        }
      }
    }

    // 6. Agent utility & Granovetter threshold activation for Checkout and Savings.
    const nextPrimary: CurrencyChoice[] = new Array(pop.totalAgents);

    for (let i = 0; i < agents.length; i += 1) {
      const a = agents[i]!;
      const c = a.clusterId;
      const cUsd = clusterUsd[c]! / Math.max(1, clusterTotal[c]!);
      const cBtc = clusterBtc[c]! / Math.max(1, clusterTotal[c]!);
      const cXpi = clusterXpi[c]! / Math.max(1, clusterTotal[c]!);
      const cMerchXpi = clusterMerchXpi[c]! / Math.max(1, clusterMerchTotal[c]!);

      // Direct social-graph peer share (Centola complex contagion + Taleb intransigent minority)
      let peerXpiCount = 0;
      let peerIntransigentXpiCount = 0;
      for (let p = 0; p < a.peers.length; p += 1) {
        const peer = agents[a.peers[p]!]!;
        if (peer.acceptsXpi) {
          peerXpiCount += 1;
          if (peer.intransigentXpi) peerIntransigentXpiCount += 1;
        }
      }
      const peerXpiFrac = a.peers.length > 0 ? peerXpiCount / a.peers.length : cXpi;
      const peerIntransigentXpiFrac =
        a.peers.length > 0 ? peerIntransigentXpiCount / a.peers.length : 0;

      const effUsd = 0.45 * gUsd + 0.55 * cUsd;
      const effBtc = 0.5 * gBtc + 0.5 * cBtc;
      const effXpi = 0.2 * gXpi + 0.3 * cXpi + 0.5 * peerXpiFrac;
      const effMerchXpi = 0.4 * gMerchXpi + 0.6 * cMerchXpi;
      const localPairSuccess =
        agentPairAttempts[a.id]! > 0 ? agentPairXpiSuccess[a.id]! / agentPairAttempts[a.id]! : 0;

      const noisePay = randNormal(rng, 0, 0.11);

      // --- Everyday Checkout Utility ---
      const debtTrapLock = a.primaryCurrency === 'usd_debt' ? 1.75 + 0.75 * a.debtRatio : 0;
      const institutionalBonus =
        (a.usdInstitutionalLock > 0.72 ? 1.85 : 0.85) *
          a.usdInstitutionalLock *
          (0.45 + 0.55 * stick) +
        debtTrapLock;
      const merchantFeePain = a.role === 'merchant' ? 0.18 * ctrl : 0;
      // Fixed-rate legal-tender enforcement compels par USD acceptance at the register.
      const legalTenderCheckoutPull =
        0.32 * fixedRateEnforcement * (a.role === 'merchant' ? 1.35 : 0.85);
      // Committed Taleb minority actively rejects USD/BTC whenever local XPI commerce exists.
      const intransigentRejectPenalty =
        lotusActive && a.intransigentXpi && a.xpiExposed && effXpi >= 0.04 ? 0.65 : 0;
      const uPayUsd =
        (0.42 + 0.72 * stick) * effUsd +
        institutionalBonus +
        legalTenderCheckoutPull -
        1.15 * inf -
        0.58 * ctrl -
        merchantFeePain -
        intransigentRejectPenalty +
        (a.primaryCurrency === 'usd' || a.primaryCurrency === 'usd_debt' ? 0.12 * stick : 0);

      const btcMaxiStickiness =
        a.btcConviction > 0.82
          ? 2.2 +
            (2.4 * (a.btcConviction - 0.82)) / 0.18 +
            (a.primaryCurrency === 'btc' ? 0.55 : 0)
          : 0.75 * a.btcConviction;
      const uPayBtc =
        0.42 * effBtc +
        0.28 * inf +
        0.24 * ctrl +
        btcMaxiStickiness -
        intransigentRejectPenalty -
        (0.55 + 0.85 * btcVol);

      let uPayXpi = -999;
      if (lotusActive && (a.xpiExposed || peerXpiFrac >= 0.15 || effXpi >= 0.12)) {
        let beliefBoost: number;
        let coldStartRoleMult = 1;
        if (a.beliefType === 'fundamentalist') {
          beliefBoost = 0.84 + 0.48 * a.techOpenness + 0.35 * inf + 0.25 * ctrl;
          coldStartRoleMult = 0.65;
        } else if (a.beliefType === 'price_watcher') {
          beliefBoost =
            clamp(trailing6mXpiMomentum * 3.0, -0.45, 1.05) + 0.16 * extGrowth * onboardingMult;
        } else {
          const margin = peerXpiFrac - a.activationThreshold;
          beliefBoost = margin >= 0 ? 0.35 + 0.65 * margin : -0.58 * stubborn + 0.45 * margin;
        }

        const coldStartPenalty =
          coldStartRoleMult *
          coldStartUncertMult *
          (1.02 + 0.48 * stubborn) *
          (1 - smoothstep(0.0, 0.32, effXpi));
        const pressure = clamp(
          inf * 0.65 + ctrl * 0.45 + seedNorm * 0.32 + extGrowth * 0.22,
          0,
          1.45,
        );
        // Thiers' Law (good money drives out bad at checkout) strengthens under floating exchange rates.
        const thiersBoost = 0.48 * floatingFreedom * smoothstep(0.1, 0.45, effXpi) * pressure;
        const grassrootsOnboarding =
          0.42 * seedNorm * giftingConvMult * (0.42 + 0.58 * a.techOpenness);
        const merchantSignal =
          a.role === 'household'
            ? 0.36 * effMerchXpi + 0.28 * localPairSuccess
            : 0.44 * effXpi + 0.22 * ctrl + 0.24 * localPairSuccess;

        // Taleb (2016) minority rule: committed Lotusians strongly prefer XPI, and flexible
        // merchants/peers add XPI acceptance to capture trades from intransigent XPI peers.
        const intransigentSelfBoost = a.intransigentXpi ? 0.85 : 0;
        const talebMinorityPull = !a.intransigentXpi
          ? (a.role === 'merchant' ? 1.35 : 0.65) * smoothstep(0.04, 0.2, peerIntransigentXpiFrac)
          : 0;

        uPayXpi =
          (0.32 + 0.44 * stick) * effXpi +
          merchantSignal +
          thiersBoost +
          beliefBoost +
          intransigentSelfBoost +
          talebMinorityPull +
          0.26 * inf +
          0.26 * ctrl +
          grassrootsOnboarding +
          seedRegimeShift -
          coldStartPenalty +
          (a.acceptsXpi ? 0.08 : 0);
      }

      const evalChance =
        a.role === 'merchant'
          ? clamp(0.05 + 0.07 * (1 - stick) + 0.05 * inf, 0.035, 0.2)
          : clamp(0.065 + 0.085 * (1 - stick) + 0.06 * inf, 0.045, 0.24);

      let chosenPay: CurrencyChoice = a.primaryCurrency;
      if (rng() < evalChance) {
        const scoreUsd = uPayUsd + noisePay;
        const scoreBtc = uPayBtc + randNormal(rng, 0, 0.11);
        const scoreXpi = lotusActive ? uPayXpi + randNormal(rng, 0, 0.11) : -999;

        if (lotusActive && scoreXpi > scoreUsd && scoreXpi > scoreBtc) {
          const fiatToxic =
            inf * 0.65 + ctrl * 0.35 - 0.4 * fixedRateEnforcement >= 0.4 && effXpi >= 0.45;
          const usdObsoleteLocally =
            effUsd < 0.18 && effXpi >= 0.72 && fixedRateEnforcement < 0.55;
          chosenPay =
            fiatToxic || usdObsoleteLocally || a.intransigentXpi ? 'xpi' : 'dual_xpi_usd';
        } else if (scoreBtc > scoreUsd && scoreBtc > scoreXpi) {
          chosenPay = 'btc';
        } else {
          chosenPay = a.primaryCurrency === 'usd_debt' ? 'usd_debt' : 'usd';
        }
      }

      // --- Continuous Diversified Savings Portfolio (wUsd + wBtc + wXpi = 1) ---
      // Gresham's Law under fixed-rate legal tender: people spend USD at checkout and hoard
      // harder assets (XPI / BTC) in savings, reducing USD savings utility when inflation bites.
      const greshamSavingsShift = fixedRateEnforcement * (0.4 + 0.6 * inf);
      // Net USD position: debt obligations keep households on USD checkout rails, but
      // higher debt reduces rather than inflates desired USD cash savings.
      const uSaveUsd =
        1.3 +
        (0.45 + 0.5 * stick) * effUsd +
        0.75 * a.usdInstitutionalLock -
        0.2 * a.debtRatio -
        1.65 * inf -
        0.55 * ctrl -
        0.25 * fixedRateEnforcement * inf;

      const uSaveBtc =
        0.15 +
        1.05 * inf +
        0.38 * ctrl +
        0.32 * greshamSavingsShift +
        1.25 * a.btcConviction -
        1.35 * btcVol * (1.25 - 0.85 * a.riskTolerance) -
        0.55 * (1 - a.techOpenness);

      let uSaveXpi = -20;
      const xpiSaveAvailable = lotusActive && (a.xpiExposed || gXpi >= 0.08);
      if (xpiSaveAvailable) {
        const xpiTrustPenalty = 0.62 * (1 - smoothstep(0.02, 0.28, gXpi));
        const pricePull = clamp(trailing6mXpiMomentum * 1.0, -0.25, 0.55);
        uSaveXpi =
          0.34 +
          0.62 * effXpi +
          0.32 * gXpi +
          0.78 * inf +
          0.42 * ctrl +
          0.38 * greshamSavingsShift +
          0.28 * a.techOpenness +
          pricePull -
          xpiTrustPenalty;
      }

      const temp = 0.65;
      const maxU = xpiSaveAvailable
        ? Math.max(uSaveUsd, uSaveBtc, uSaveXpi)
        : Math.max(uSaveUsd, uSaveBtc);
      const eUsd = Math.exp((uSaveUsd - maxU) / temp);
      const eBtc = Math.exp((uSaveBtc - maxU) / temp);
      const eXpi = xpiSaveAvailable ? Math.exp((uSaveXpi - maxU) / temp) : 0;
      const sumE = Math.max(1e-9, eUsd + eBtc + eXpi);
      const twUsd = eUsd / sumE;
      const twBtc = eBtc / sumE;
      const twXpi = eXpi / sumE;

      // Smooth monthly portfolio rebalancing (10% toward target allocation)
      const rebal = 0.1;
      a.saveWUsd = clamp(a.saveWUsd + rebal * (twUsd - a.saveWUsd), 0, 1);
      a.saveWBtc = clamp(a.saveWBtc + rebal * (twBtc - a.saveWBtc), 0, 1);
      a.saveWXpi = lotusActive ? clamp(a.saveWXpi + rebal * (twXpi - a.saveWXpi), 0, 1) : 0;
      const wSum = Math.max(1e-9, a.saveWUsd + a.saveWBtc + a.saveWXpi);
      a.saveWUsd /= wSum;
      a.saveWBtc /= wSum;
      a.saveWXpi = lotusActive ? a.saveWXpi / wSum : 0;

      // 7. Update agent real wealth using diversified portfolio return & check USD debt trap.
      a.realWealth = stepAgentMonthlyWealth(
        a.realWealth,
        a.initialWealth,
        a.saveWUsd,
        a.saveWBtc,
        a.saveWXpi,
        chosenPay,
        wealthMarket,
      );

      // Debt trap is defined by actual monthly debt-service burden relative to real wage flow,
      // not by low accumulated savings alone.
      if (a.role === 'household' && (chosenPay === 'usd' || chosenPay === 'usd_debt')) {
        const baseIncome = a.initialWealth * 0.12;
        const realIncome = baseIncome * (1 - 0.35 * inf - 0.15 * ctrl);
        const debtService = baseIncome * a.debtRatio * (0.45 + 0.55 * inf + 0.25 * ctrl);
        const dsr = debtService / Math.max(1e-6, realIncome);
        if (a.debtRatio >= 0.28 && dsr > 0.36) {
          chosenPay = 'usd_debt';
        } else if (dsr < 0.28 || a.debtRatio < 0.22) {
          chosenPay = 'usd';
        }
      }

      const isXpiNow = chosenPay === 'xpi' || chosenPay === 'dual_xpi_usd';
      const wasXpi = a.primaryCurrency === 'xpi' || a.primaryCurrency === 'dual_xpi_usd';
      if (chosenPay !== a.primaryCurrency) {
        if (isXpiNow) {
          if (a.switchedMonth === null) a.switchedMonth = m;
          if (a.firstSwitchedMonth === null) a.firstSwitchedMonth = m;
        } else if (!isXpiNow && wasXpi) {
          a.switchedMonth = null;
        }
      }

      nextPrimary[i] = chosenPay;
    }

    for (let i = 0; i < agents.length; i += 1) {
      const p = nextPrimary[i]!;
      agents[i]!.primaryCurrency = p;
      agents[i]!.acceptsXpi = lotusActive && (p === 'xpi' || p === 'dual_xpi_usd');
      agents[i]!.acceptsUsd = p !== 'xpi';
      agents[i]!.acceptsBtc = p === 'btc';
    }

    // 8. Update pinned reference USD-holdout (David) and BTC-only (Alex) shadow households
    //    through the exact same monthly wealth update function as all simulated agents.
    davidPower = stepAgentMonthlyWealth(davidPower, 100, 1, 0, 0, 'usd', wealthMarket);
    alexPower = stepAgentMonthlyWealth(alexPower, 100, 0, 1, 0, 'btc', wealthMarket);

    const tick = buildTick(
      m,
      agents,
      params,
      pop,
      lotusActive,
      bilateralXpiSettlementPct,
      bilateralBtcSettlementPct,
      activeNetworkParticipants,
      xpiPriceIndex,
      xpiPriceAvu,
      xpiMinerTier,
      xpiConservationRelError,
      alexPower,
      xpiNetIssuancePct,
      xpiDifficultyIndex,
      xpiSupplyIndex,
      btcIssuancePct,
    );
    history.push(tick);

    if (tippingMonth === null && tick.xpiPaymentSharePct >= 25) {
      tippingMonth = m;
    }
  }

  const latest = history[history.length - 1]!;

  const exportedAgents: CompetitionAgent[] = agents.map((a) => ({
    id: a.id,
    role: a.role,
    beliefType: a.beliefType,
    activationThreshold: round2(a.activationThreshold),
    primaryCurrency: a.primaryCurrency,
    acceptsUsd: a.acceptsUsd,
    acceptsXpi: a.acceptsXpi,
    acceptsBtc: a.acceptsBtc,
    realWealth: round2(a.realWealth),
    switchedMonth: a.switchedMonth,
  }));

  // Select a real early-switching household agent for Maya (no scripted Month-4 formula).
  let mayaAgent: InternalAgent | null = null;
  for (let i = 0; i < pop.householdCount; i += 1) {
    const a = agents[i]!;
    if (a.firstSwitchedMonth !== null) {
      if (
        mayaAgent === null ||
        a.firstSwitchedMonth < mayaAgent.firstSwitchedMonth! ||
        (a.firstSwitchedMonth === mayaAgent.firstSwitchedMonth! && a.id < mayaAgent.id)
      ) {
        mayaAgent = a;
      }
    }
  }

  const usdHoldoutFinal = round2(davidPower);
  const btcOnlyFinal = round2(alexPower);

  let earlyXpiNeighbor: NeighborComparison;
  if (mayaAgent !== null) {
    const mayaFinalPower = round2((mayaAgent.realWealth / Math.max(1, mayaAgent.initialWealth)) * 100);
    const swMonth = mayaAgent.firstSwitchedMonth!;
    earlyXpiNeighbor = {
      id: 'earlyXpi',
      name: 'Maya',
      strategy: `Early XPI Adopter (Household #${mayaAgent.id + 1})`,
      primaryCurrency: mayaAgent.primaryCurrency,
      startingPurchasingPower: 100,
      finalPurchasingPower: mayaFinalPower,
      purchasingPowerChangePct: round2(mayaFinalPower - 100),
      switchedMonth: swMonth,
      agentId: mayaAgent.id,
      notes:
        tippingMonth !== null && mayaFinalPower > usdHoldoutFinal
          ? `Real simulated household #${mayaAgent.id + 1} switched to XPI in month ${swMonth} and outperformed David (${mayaFinalPower} vs ${usdHoldoutFinal}); bilateral XPI checkout reached ${latest.bilateralXpiSettlementPct}% and local merchants reached ${latest.merchantXpiPct}%.`
          : tippingMonth !== null
            ? `Real simulated household #${mayaAgent.id + 1} switched to XPI in month ${swMonth}; although XPI tipped (${latest.merchantXpiPct}% merchants), early price volatility and partial USD holdings left Maya behind David (${mayaFinalPower} vs ${usdHoldoutFinal}).`
            : `Real simulated household #${mayaAgent.id + 1} adopted XPI in month ${swMonth}, but XPI never tipped (${latest.xpiPaymentSharePct}% share), leaving thin local merchant acceptance.`,
    };
  } else {
    earlyXpiNeighbor = {
      id: 'earlyXpi',
      name: 'Maya',
      strategy: 'No XPI Adopter in This Run',
      primaryCurrency: 'usd',
      startingPurchasingPower: 100,
      finalPurchasingPower: usdHoldoutFinal,
      purchasingPowerChangePct: round2(usdHoldoutFinal - 100),
      switchedMonth: null,
      agentId: null,
      notes: lotusActive
        ? 'No household adopted XPI for checkout during this run, so Maya stayed on USD rails.'
        : 'Lotus (XPI) is disabled in this baseline (USD vs. BTC only), so no household adopted XPI.',
    };
  }

  const neighbors: CurrencyCompSnapshot['neighbors'] = {
    earlyXpi: earlyXpiNeighbor,
    usdHoldout: {
      id: 'usdHoldout',
      name: 'David',
      strategy: 'USD Bank Holdout',
      primaryCurrency: 'usd',
      startingPurchasingPower: 100,
      finalPurchasingPower: usdHoldoutFinal,
      purchasingPowerChangePct: round2(usdHoldoutFinal - 100),
      switchedMonth: null,
      notes: `Stayed in USD at ${params.usdInflationRate}%/yr inflation and ${params.capitalControls}% capital-control friction.`,
    },
    btcOnly: {
      id: 'btcOnly',
      name: 'Alex',
      strategy: 'BTC-Only Saver & Spender',
      primaryCurrency: 'btc',
      startingPurchasingPower: 100,
      finalPurchasingPower: btcOnlyFinal,
      purchasingPowerChangePct: round2(btcOnlyFinal - 100),
      switchedMonth: 0,
      notes: `Hedged inflation in BTC savings, but absorbed ${params.btcVolatility}% volatility and L1 fee friction on everyday spending.`,
    },
  };

  return {
    params,
    steps: totalSteps,
    history,
    latest,
    agents: exportedAgents,
    tippingMonth,
    neighbors,
  };
}

const DEFAULT_ENSEMBLE_SEEDS = [
  2026, 101, 202, 303, 404, 505, 606, 707, 808, 909, 1010,
];

/**
 * Run a lightweight multi-seed ensemble to compute p10 / p50 / p90 adoption uncertainty bands
 * and tipping-rate statistics across plausible parameter/shock draws.
 */
export function runCurrencyCompEnsemble(
  paramsInput?: Partial<CurrencyCompParams>,
  steps = 120,
  seeds: number[] = DEFAULT_ENSEMBLE_SEEDS,
): CurrencyCompEnsembleResult {
  const base = normalizeParams(paramsInput);
  const usedSeeds = seeds.length > 0 ? seeds : [base.seed];
  const runs = usedSeeds.map((seed) => runCurrencyCompSim({ ...base, seed }, steps));
  const length = Math.max(0, Math.floor(steps)) + 1;

  const bands: CurrencyCompEnsembleBandPoint[] = [];
  for (let m = 0; m < length; m += 1) {
    const acc = runs.map((r) => r.history[m]!.xpiAcceptancePct).sort((a, b) => a - b);
    const pay = runs.map((r) => r.history[m]!.xpiPaymentSharePct).sort((a, b) => a - b);
    bands.push({
      month: m,
      xpiAcceptanceP10: round2(quantile(acc, 0.1)),
      xpiAcceptanceP50: round2(quantile(acc, 0.5)),
      xpiAcceptanceP90: round2(quantile(acc, 0.9)),
      xpiPaymentP10: round2(quantile(pay, 0.1)),
      xpiPaymentP50: round2(quantile(pay, 0.5)),
      xpiPaymentP90: round2(quantile(pay, 0.9)),
    });
  }

  const tippingMonths = runs.map((r) => r.tippingMonth);
  const tippedCount = tippingMonths.filter((tm) => tm !== null).length;
  const lastBand = bands[bands.length - 1];

  return {
    seeds: [...usedSeeds],
    tippingMonths,
    tippingRatePct: round2((tippedCount / runs.length) * 100),
    medianFinalXpiAcceptancePct: lastBand?.xpiAcceptanceP50 ?? 0,
    medianFinalXpiPaymentPct: lastBand?.xpiPaymentP50 ?? 0,
    bands,
  };
}
