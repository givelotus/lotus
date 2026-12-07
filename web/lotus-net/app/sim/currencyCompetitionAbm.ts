import { mulberry32, randNormal } from './prng.ts';

export type CurrencyChoice = 'usd' | 'usd_debt' | 'btc' | 'dual_xpi_usd' | 'xpi';

export type BeliefType = 'fundamentalist' | 'price_watcher' | 'conformist';

export type CurrencyCompPresetId =
  | 'emerging_crisis'
  | 'status_quo_fail'
  | 'usd_collapse'
  | 'grassroots_wave';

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
  /** Enforced legal-tender laws & spending tax friction (0..100). High values trigger Gresham's Law (spend USD, hoard XPI/BTC). */
  legalTenderEnforcement?: number;
  /** Number of simulated citizens & merchants (50..1000, default 400). */
  agentCount?: number;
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
  /** Expanding global active XPI participant count (starts at 1,000 pioneers; 0% in local town). */
  activeNetworkParticipants: number;
  /** Endogenous XPI real purchasing power index (100 at month 0), damped by elastic PoW issuance. */
  xpiPriceIndex: number;
  /** Live annualized net XPI issuance rate (%/yr) = bootstrap decay + sqrt(work) tail - fee burn. */
  xpiNetIssuancePct: number;
  /** Endogenous XPI mining difficulty index (1.0 at month 0). */
  xpiDifficultyIndex: number;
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

export const DEFAULT_CURRENCY_COMP_PARAMS: CurrencyCompParams = {
  usdInflationRate: 14,
  capitalControls: 50,
  seedMiningGifting: 55,
  btcVolatility: 70,
  networkStickiness: 55,
  socialStubbornness: 48,
  externalOnboarding: 45,
  legalTenderEnforcement: 35,
  agentCount: 400,
  seed: 2026,
};

export const CURRENCY_COMP_PRESETS: Record<CurrencyCompPresetId, CurrencyCompPreset> = {
  emerging_crisis: {
    id: 'emerging_crisis',
    label: 'High Inflation & Capital Controls',
    description:
      '14%/yr fiat erosion and banking friction push households to save in BTC while grassroots mining, rising outside adoption, and local merchant clusters cross Granovetter thresholds.',
    params: { ...DEFAULT_CURRENCY_COMP_PARAMS },
  },
  status_quo_fail: {
    id: 'status_quo_fail',
    label: 'Calm USD (Slow Build)',
    description:
      'Even with ideologically possessed Lotusians relentlessly gifting & mining (65% outreach), low 2%/yr USD inflation, 80% payroll lock-in, and high social stubbornness cap XPI as a ~14% grassroots enclave that never tips the mainstream.',
    params: {
      usdInflationRate: 2,
      capitalControls: 5,
      seedMiningGifting: 65,
      btcVolatility: 60,
      networkStickiness: 80,
      socialStubbornness: 78,
      externalOnboarding: 15,
      legalTenderEnforcement: 80,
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
      seed: 2026,
    },
  },
  grassroots_wave: {
    id: 'grassroots_wave',
    label: 'Moderate Inflation + Grassroots Wave',
    description:
      'Moderate 7%/yr inflation paired with strong zero-capital spare-compute mining, peer gifting, and expanding outside users builds dense complex-contagion clusters organically.',
    params: {
      usdInflationRate: 7,
      capitalControls: 25,
      seedMiningGifting: 85,
      btcVolatility: 70,
      networkStickiness: 50,
      socialStubbornness: 42,
      externalOnboarding: 62,
      legalTenderEnforcement: 35,
      seed: 2026,
    },
  },
};

type SavingsCurrency = 'usd' | 'btc' | 'xpi';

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
  realWealth: number;
  debtRatio: number;
  usdInstitutionalLock: number;
  btcConviction: number;
  techOpenness: number;
  riskTolerance: number;
  xpiExposed: boolean;
  /** Accumulated bilateral XPI trade familiarity (0..1) from pairwise X -> Y encounters. */
  xpiFamiliarity: number;
  switchedMonth: number | null;
}

const DEFAULT_AGENT_COUNT = 400;
const INITIAL_NETWORK_PARTICIPANTS = 1000;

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

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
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
  // Granovetter (1978) heterogeneous activation thresholds:
  // Fundamentalists act near 0% adoption; Price-Watchers sit in the lower-mid range;
  // Social Conformists span the bulk of the ladder and shift up with socialStubbornness.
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
      realWealth,
      debtRatio,
      usdInstitutionalLock,
      btcConviction,
      techOpenness,
      riskTolerance,
      xpiExposed: false,
      xpiFamiliarity: 0,
      switchedMonth: null,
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
      realWealth,
      debtRatio,
      usdInstitutionalLock,
      btcConviction,
      techOpenness,
      riskTolerance,
      xpiExposed: false,
      xpiFamiliarity: 0,
      switchedMonth: null,
    });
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

    // Always connect to at least one local merchant (if household) or local customers (if merchant)
    for (let k = 0; k < merch.length; k += 1) {
      if (merch[k] !== a.id) peers.add(merch[k]!);
    }

    // Add 4 local-cluster peers for dense complex-contagion reinforcement
    let guard = 0;
    while (peers.size < 5 && guard < 24) {
      const candidate = local[Math.floor(rng() * local.length)]!;
      if (candidate !== a.id) peers.add(candidate);
      guard += 1;
    }

    // Add 1 weak tie in an adjacent cluster so cascades can bridge neighborhoods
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
  bilateralXpiSettlementPct: number,
  activeNetworkParticipants: number,
  xpiPriceIndex: number,
  xpiNetIssuancePct: number,
  xpiDifficultyIndex: number,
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
    } else {
      // Both 'dual_xpi_usd' and 'xpi' prefer XPI when paying peers who accept XPI.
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
    networkEffectUsd: round2(clamp(usdAcceptancePct * (0.4 + 0.6 * stick), 0, 100)),
    inflationPain: round2(clamp(inf * 65 + ctrl * 35, 0, 100)),
    btcFriction: round2(
      clamp(params.btcVolatility * 0.85 + 15 * (1 - btcPaymentSharePct / 100), 0, 100),
    ),
    xpiGrassrootsPull: round2(
      clamp(
        params.seedMiningGifting * 0.35 +
          bilateralXpiSettlementPct * 0.35 +
          merchantXpiPct * 0.15 +
          params.externalOnboarding * 0.15,
        0,
        100,
      ),
    ),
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
    activeNetworkParticipants: Math.round(activeNetworkParticipants),
    xpiPriceIndex: round2(xpiPriceIndex),
    xpiNetIssuancePct: round2(xpiNetIssuancePct),
    xpiDifficultyIndex: round2(xpiDifficultyIndex),
    btcIssuancePct: round2(btcIssuancePct),
    forces,
  };
}

export function runCurrencyCompSim(
  paramsInput?: Partial<CurrencyCompParams>,
  steps = 120,
): CurrencyCompSnapshot {
  const params = normalizeParams(paramsInput);
  const pop = derivePop(params.agentCount);
  const totalSteps = Math.max(0, Math.floor(steps));
  const rng = mulberry32(params.seed);

  const agents = createInitialAgents(rng, params, pop);
  const history: CurrencyCompTick[] = [];

  let activeNetworkParticipants = INITIAL_NETWORK_PARTICIPANTS;
  let xpiPriceIndex = 100;
  let xpiSupplyIndex = 1.0;
  let xpiDifficultyIndex = 1.0;
  // Early decaying bootstrap issuance (~22%/yr at t=0) encourages early spending & gifting
  let xpiNetIssuancePct = 22.8;
  // Post-2024 BTC epoch (~0.84%/yr, halving 50% every 48 months)
  let btcIssuancePct = 0.84;
  const xpiPriceHistory: number[] = [100];

  const tick0 = buildTick(
    0,
    agents,
    params,
    pop,
    0,
    activeNetworkParticipants,
    xpiPriceIndex,
    xpiNetIssuancePct,
    xpiDifficultyIndex,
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

  const monthlyInflationRate = params.usdInflationRate / 100 / 12;
  const monthlyControlDrag = (ctrl * 0.045) / 12;

  // Named neighbors tracked in the same economy (indexed to 100 purchasing power at t = 0).
  let mayaPower = 100;
  let davidPower = 100;
  let alexPower = 100;
  let mayaSwitchedMonth: number | null = null;

  // Determine how many initial seed clusters grassroots mining/gifting can realistically form.
  const activeSeedClusters =
    params.seedMiningGifting <= 10 ? 1 : clamp(Math.round(1 + seedNorm * 5), 2, 6);

  for (let m = 1; m <= totalSteps; m += 1) {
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
    //    modulated by Gresham's Law under enforced legal-tender / tax friction.
    let pairTotalTrades = 0;
    let pairXpiTrades = 0;
    const agentPairXpiSuccess = new Array<number>(pop.totalAgents).fill(0);
    const agentPairAttempts = new Array<number>(pop.totalAgents).fill(0);
    const prev6mPrice = xpiPriceHistory[Math.max(0, xpiPriceHistory.length - 7)]!;
    const prev6mMomentum = clamp((xpiPriceIndex - prev6mPrice) / Math.max(1, prev6mPrice), 0, 0.8);
    // High legal-tender enforcement + appreciating XPI triggers Gresham's Law,
    // EXCEPT high early bootstrap issuance makes early holders willing to spend/gift XPI!
    const earlySpendPressure = clamp((xpiNetIssuancePct - 4) / 20, 0, 0.7);
    const greshamHoardProb = clamp(
      legalNorm *
        (1 - 0.55 * inf) *
        (0.45 + 0.55 * clamp(prev6mMomentum * 3, 0, 1)) *
        (1 - earlySpendPressure),
      0,
      0.82,
    );

    for (let i = 0; i < pop.householdCount; i += 1) {
      const buyer = agents[i]!;
      const tradesThisMonth = Math.min(3, buyer.peers.length);
      for (let t = 0; t < tradesThisMonth; t += 1) {
        const partnerId = buyer.peers[(m + t) % buyer.peers.length]!;
        const seller = agents[partnerId]!;
        pairTotalTrades += 1;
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
          // Under Gresham's Law (enforced legal tender), dual-currency pairs often
          // spend USD at checkout and hoard XPI as savings instead.
          if (bothAcceptUsd && rng() < greshamHoardProb) {
            buyer.xpiFamiliarity = clamp(buyer.xpiFamiliarity + 0.03, 0, 1);
            seller.xpiFamiliarity = clamp(seller.xpiFamiliarity + 0.03, 0, 1);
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
          const nudge = 0.02 + 0.05 * seedNorm;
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

    const bilateralXpiSettlementPct =
      pairTotalTrades > 0 ? (pairXpiTrades / pairTotalTrades) * 100 : 0;
    const bilateralFrac = bilateralXpiSettlementPct / 100;

    // 3. Expanding participant pool, 3-part Lotus issuance (bootstrap decay + sqrt(work) tail - fee burn),
    //    and endogenous XPI purchasing power (P_XPI).
    const logisticCap = 25_000_000;
    const saturation = 1 - activeNetworkParticipants / logisticCap;
    const monthlyParticipantGrowth =
      saturation *
      (0.004 * extGrowth +
        0.075 * extGrowth * (0.25 + 0.75 * smoothstep(0.02, 0.35, gXpi + bilateralFrac * 0.5)) +
        0.045 * inf * smoothstep(0.05, 0.4, gXpi));
    activeNetworkParticipants = clamp(
      activeNetworkParticipants * (1 + monthlyParticipantGrowth),
      INITIAL_NETWORK_PARTICIPANTS,
      logisticCap,
    );

    const rawNetworkDemand =
      Math.pow(activeNetworkParticipants / INITIAL_NETWORK_PARTICIPANTS, 0.42) *
      (1 + 0.35 * bilateralFrac);

    // Endogenous PoW difficulty follows price & network demand with realistic hardware/deployment lag.
    const targetDifficulty = clamp((xpiPriceIndex / 100) * Math.pow(rawNetworkDemand, 0.65), 0.5, 500);
    xpiDifficultyIndex += (targetDifficulty - xpiDifficultyIndex) * 0.14;

    // Lotus 3-part issuance equation:
    // (a) Decaying bootstrap issuance (~22%/yr -> tapers exponentially with 30-month half-life)
    const annualBootstrapPct = 22.0 * Math.pow(0.5, m / 30);
    // (b) Adaptive sqrt(work) tail issuance (scales sublinearly with PoW difficulty to fund security & damp spikes)
    const annualTailPct = clamp(0.8 * Math.sqrt(xpiDifficultyIndex) / Math.max(1, Math.pow(xpiSupplyIndex, 0.35)), 0.4, 8.5);
    // (c) On-chain base/cu fee burn scaling with bilateral X -> Y checkout volume
    const annualFeeBurnPct = clamp(2.4 * bilateralFrac * Math.pow(activeNetworkParticipants / INITIAL_NETWORK_PARTICIPANTS, 0.12), 0, 5.5);

    xpiNetIssuancePct = clamp(annualBootstrapPct + annualTailPct - annualFeeBurnPct, -1.5, 25);
    xpiSupplyIndex = clamp(xpiSupplyIndex * (1 + xpiNetIssuancePct / 100 / 12), 0.5, 12);

    const prevXpiPrice = xpiPriceIndex;
    const targetPriceIndex = clamp(
      100 * (rawNetworkDemand / Math.max(1, Math.pow(xpiSupplyIndex, 0.78))),
      78,
      650,
    );
    xpiPriceIndex = prevXpiPrice + (targetPriceIndex - prevXpiPrice) * 0.18;
    xpiPriceHistory.push(xpiPriceIndex);

    const price6mAgo = xpiPriceHistory[Math.max(0, xpiPriceHistory.length - 7)]!;
    const trailing6mXpiMomentum = clamp((xpiPriceIndex - price6mAgo) / Math.max(1, price6mAgo), -0.35, 0.8);
    const xpiMonthlyRealReturn = clamp((xpiPriceIndex - prevXpiPrice) / Math.max(1, prevXpiPrice), -0.02, 0.035);

    // 4. BTC 4-year halving issuance schedule + boom-bust cycle return for month m.
    const btcHalvings = Math.floor(m / 48);
    btcIssuancePct = 0.84 * Math.pow(0.5, btcHalvings);
    const btcCycleWave =
      Math.sin((2 * Math.PI * m) / 48) * 0.045 * btcVol +
      Math.cos((2 * Math.PI * m) / 17) * 0.02 * btcVol;
    const btcMonthlyRealReturn = 0.002 + 0.005 * inf + 0.0008 * btcHalvings + btcCycleWave;
    // Post-halving subsidy cliffs shift more security burden onto L1 checkout fees.
    const btcL1SpendDrag = 0.003 + 0.006 * btcVol + 0.0012 * btcHalvings;

    // 5. Grassroots seeding & peer-to-peer gifting exposure.
    for (let i = 0; i < agents.length; i += 1) {
      const a = agents[i]!;
      if (a.xpiExposed) {
        continue;
      }

      const c = a.clusterId;
      let peerXpiCount = 0;
      for (let p = 0; p < a.peers.length; p += 1) {
        if (agents[a.peers[p]!]!.primaryCurrency === 'xpi') peerXpiCount += 1;
      }
      const peerXpiFrac = a.peers.length > 0 ? peerXpiCount / a.peers.length : 0;
      const isSeedCluster = c < activeSeedClusters;
      let exposeProb = 0;

      if (params.seedMiningGifting <= 10) {
        // Even with minimal outreach, fundamentalists still discover XPI organically online
        // from its monetary prospects, forming a small niche (~1–5%) even if it never tips.
        const fundamentalistDiscovery = a.beliefType === 'fundamentalist' ? 0.012 : 0;
        exposeProb =
          fundamentalistDiscovery +
          (isSeedCluster ? 0.004 : 0.0005) * (params.seedMiningGifting / 10) +
          peerXpiFrac * 0.08 +
          gXpi * 0.04;
      } else {
        const seedClusterBoost = isSeedCluster ? 0.065 * seedNorm : 0.006 * seedNorm;
        const wordOfMouth = peerXpiFrac * (0.34 + 0.18 * seedNorm);
        const globalMedia = gXpi * 0.1 + extGrowth * 0.025;
        exposeProb = clamp(
          (seedClusterBoost + wordOfMouth + globalMedia) * (0.45 + 0.75 * a.techOpenness),
          0,
          0.58,
        );
      }

      if (rng() < exposeProb) {
        a.xpiExposed = true;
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

      // Direct social-graph peer share (Centola complex contagion)
      let peerXpiCount = 0;
      for (let p = 0; p < a.peers.length; p += 1) {
        if (agents[a.peers[p]!]!.primaryCurrency === 'xpi') peerXpiCount += 1;
      }
      const peerXpiFrac = a.peers.length > 0 ? peerXpiCount / a.peers.length : cXpi;

      const effUsd = 0.45 * gUsd + 0.55 * cUsd;
      const effBtc = 0.5 * gBtc + 0.5 * cBtc;
      const effXpi = 0.2 * gXpi + 0.3 * cXpi + 0.5 * peerXpiFrac;
      const effMerchXpi = 0.4 * gMerchXpi + 0.6 * cMerchXpi;
      const localPairSuccess =
        agentPairAttempts[a.id]! > 0 ? agentPairXpiSuccess[a.id]! / agentPairAttempts[a.id]! : 0;

      const noisePay = randNormal(rng, 0, 0.11);
      const noiseSave = randNormal(rng, 0, 0.11);

      // --- Everyday Checkout Utility ---
      const debtTrapLock = a.primaryCurrency === 'usd_debt' ? 1.55 + 0.65 * a.debtRatio : 0;
      const institutionalBonus =
        (a.usdInstitutionalLock > 0.72 ? 1.45 : 0.75) *
          a.usdInstitutionalLock *
          (0.45 + 0.55 * stick) +
        debtTrapLock;
      const merchantFeePain = a.role === 'merchant' ? 0.18 * ctrl : 0;
      const uPayUsd =
        (0.42 + 0.72 * stick) * effUsd +
        institutionalBonus -
        1.15 * inf -
        0.58 * ctrl -
        merchantFeePain +
        (a.primaryCurrency === 'usd' || a.primaryCurrency === 'usd_debt' ? 0.12 * stick : 0);

      const uPayBtc =
        0.42 * effBtc +
        0.28 * inf +
        0.24 * ctrl +
        (a.btcConviction > 0.86 ? 2.15 : 0.75) * a.btcConviction -
        (0.55 + 0.85 * btcVol);

      let uPayXpi = -999;
      if (a.xpiExposed || peerXpiFrac >= 0.15 || effXpi >= 0.12) {
        // Belief-type specific conviction driver:
        // - Fundamentalists respond to monetary soundness & inflation pain even at 0% adoption.
        // - Price-Watchers respond strongly to trailing 6-month XPI purchasing power appreciation.
        // - Social Conformists respond sharply once direct peer XPI share crosses their Granovetter threshold.
        let beliefBoost = 0;
        let coldStartMult = 1;
        if (a.beliefType === 'fundamentalist') {
          // Fundamentalists value sound work-backed money on its own merits & long-term prospect
          // even before mainstream adoption or price surges, forming an honest niche floor (~2–6%).
          beliefBoost = 0.88 + 0.55 * a.techOpenness + 0.35 * inf + 0.25 * ctrl;
          coldStartMult = 0.65;
        } else if (a.beliefType === 'price_watcher') {
          beliefBoost = clamp(trailing6mXpiMomentum * 3.8, -0.35, 1.15) + 0.2 * extGrowth;
        } else {
          // Kuran / Granovetter threshold flip: below threshold = reluctance; above threshold = strong herd pull
          const margin = peerXpiFrac - a.activationThreshold;
          beliefBoost = margin >= 0 ? 0.55 + 0.9 * margin : -0.45 * stubborn + 0.4 * margin;
        }

        const coldStartPenalty =
          coldStartMult * (0.48 + 0.24 * stubborn) * (1 - smoothstep(0.0, 0.24, effXpi));
        const pressure = clamp(inf * 0.65 + ctrl * 0.45 + seedNorm * 0.4 + extGrowth * 0.25, 0, 1.45);
        const thiersBoost = 0.5 * smoothstep(0.1, 0.42, effXpi) * pressure;
        const grassrootsOnboarding =
          params.seedMiningGifting <= 10
            ? 0.04 * (params.seedMiningGifting / 10)
            : 0.68 * seedNorm * (0.42 + 0.58 * a.techOpenness);
        const merchantSignal =
          a.role === 'household'
            ? 0.36 * effMerchXpi + 0.28 * localPairSuccess
            : 0.44 * effXpi + 0.22 * ctrl + 0.24 * localPairSuccess;

        uPayXpi =
          (0.32 + 0.44 * stick) * effXpi +
          merchantSignal +
          thiersBoost +
          beliefBoost +
          0.26 * inf +
          0.26 * ctrl +
          grassrootsOnboarding -
          coldStartPenalty +
          (a.primaryCurrency === 'xpi' ? 0.08 : 0);
      }

      const evalChance =
        a.role === 'merchant'
          ? clamp(0.05 + 0.07 * (1 - stick) + 0.05 * inf, 0.035, 0.2)
          : clamp(0.065 + 0.085 * (1 - stick) + 0.06 * inf, 0.045, 0.24);

      let chosenPay: CurrencyChoice = a.primaryCurrency;
      if (rng() < evalChance) {
        const scoreUsd = uPayUsd + noisePay;
        const scoreBtc = uPayBtc + randNormal(rng, 0, 0.11);
        const scoreXpi = uPayXpi + randNormal(rng, 0, 0.11);

        if (scoreXpi > scoreUsd && scoreXpi > scoreBtc) {
          // Real-world dual-currency transition: citizens & shops keep accepting USD
          // alongside XPI until fiat pain overcomes legal-tender enforcement.
          const fiatToxic = inf * 0.65 + ctrl * 0.35 - 0.35 * legalNorm >= 0.4 && effXpi >= 0.45;
          const usdObsoleteLocally = effUsd < 0.18 && effXpi >= 0.72 && legalNorm < 0.55;
          chosenPay = fiatToxic || usdObsoleteLocally ? 'xpi' : 'dual_xpi_usd';
        } else if (scoreBtc > scoreUsd && scoreBtc > scoreXpi) {
          chosenPay = 'btc';
        } else {
          chosenPay = a.primaryCurrency === 'usd_debt' ? 'usd_debt' : 'usd';
        }
      }

      // --- Continuous Diversified Savings Portfolio (wUsd + wBtc + wXpi = 1) ---
      // Households diversify smoothly across USD, BTC, and XPI rather than flipping 100% all-or-nothing.
      const uSaveUsd =
        0.48 +
        (0.38 + 0.5 * stick) * effUsd +
        0.55 * a.usdInstitutionalLock -
        2.1 * inf -
        0.62 * ctrl;

      const uSaveBtc =
        0.22 +
        1.15 * inf +
        0.42 * ctrl +
        1.35 * a.btcConviction -
        0.52 * btcVol * (1.15 - 0.65 * a.riskTolerance);

      let uSaveXpi = -20;
      if (a.xpiExposed || gXpi >= 0.08) {
        const xpiTrustPenalty = 0.62 * (1 - smoothstep(0.02, 0.28, gXpi));
        // Long-run sound-money conviction + mild momentum (prevents abrupt cliff when growth matures)
        const pricePull = clamp(trailing6mXpiMomentum * 1.1, -0.1, 0.45);
        uSaveXpi =
          0.34 +
          0.62 * effXpi +
          0.32 * gXpi +
          0.78 * inf +
          0.42 * ctrl +
          0.28 * a.techOpenness +
          pricePull -
          xpiTrustPenalty;
      }

      const temp = 0.65;
      const maxU = Math.max(uSaveUsd, uSaveBtc, uSaveXpi);
      const eUsd = Math.exp((uSaveUsd - maxU) / temp);
      const eBtc = Math.exp((uSaveBtc - maxU) / temp);
      const eXpi = a.xpiExposed || gXpi >= 0.08 ? Math.exp((uSaveXpi - maxU) / temp) : 0;
      const sumE = Math.max(1e-9, eUsd + eBtc + eXpi);
      const twUsd = eUsd / sumE;
      const twBtc = eBtc / sumE;
      const twXpi = eXpi / sumE;

      // Smooth monthly portfolio rebalancing (10% toward target allocation)
      const rebal = 0.1;
      a.saveWUsd = clamp(a.saveWUsd + rebal * (twUsd - a.saveWUsd), 0, 1);
      a.saveWBtc = clamp(a.saveWBtc + rebal * (twBtc - a.saveWBtc), 0, 1);
      a.saveWXpi = clamp(a.saveWXpi + rebal * (twXpi - a.saveWXpi), 0, 1);
      const wSum = Math.max(1e-9, a.saveWUsd + a.saveWBtc + a.saveWXpi);
      a.saveWUsd /= wSum;
      a.saveWBtc /= wSum;
      a.saveWXpi /= wSum;

      // 7. Update agent real wealth using diversified portfolio return & check USD debt trap.
      const usdRet = -(monthlyInflationRate + monthlyControlDrag);
      const portfolioReturn =
        a.saveWUsd * usdRet + a.saveWBtc * btcMonthlyRealReturn + a.saveWXpi * xpiMonthlyRealReturn;
      let wealthMult = 1 + portfolioReturn;

      if (chosenPay === 'btc') {
        wealthMult *= 1 - btcL1SpendDrag * 0.4;
      } else if (chosenPay === 'usd' || chosenPay === 'usd_debt') {
        wealthMult *= 1 - monthlyControlDrag * 0.5;
      }

      a.realWealth = clamp(a.realWealth * wealthMult, 5, 1000);

      if (
        a.role === 'household' &&
        (chosenPay === 'usd' || chosenPay === 'usd_debt')
      ) {
        const stressScore =
          inf * 0.65 + ctrl * 0.35 + a.debtRatio * 0.75 + (a.realWealth < 75 ? 0.35 : 0);
        if (stressScore > 0.82 && (a.realWealth < 82 || monthlyInflationRate > 0.008)) {
          chosenPay = 'usd_debt';
        } else if (stressScore < 0.6 && a.realWealth > 88) {
          chosenPay = 'usd';
        }
      }

      const isXpiNow = chosenPay === 'xpi' || chosenPay === 'dual_xpi_usd';
      const wasXpi = a.primaryCurrency === 'xpi' || a.primaryCurrency === 'dual_xpi_usd';
      if (chosenPay !== a.primaryCurrency) {
        if (isXpiNow && a.switchedMonth === null) {
          a.switchedMonth = m;
        } else if (!isXpiNow && wasXpi) {
          a.switchedMonth = null;
        }
      }

      nextPrimary[i] = chosenPay;
    }

    for (let i = 0; i < agents.length; i += 1) {
      const p = nextPrimary[i]!;
      agents[i]!.primaryCurrency = p;
      agents[i]!.acceptsXpi = p === 'xpi' || p === 'dual_xpi_usd';
      agents[i]!.acceptsUsd = p !== 'xpi';
      agents[i]!.acceptsBtc = p === 'btc';
    }

    // 8. Update the 3 named neighbors in the same economy.
    davidPower = clamp(
      davidPower * (1 - monthlyInflationRate - monthlyControlDrag * 1.1),
      5,
      500,
    );

    alexPower = clamp(
      alexPower * (1 + btcMonthlyRealReturn - btcL1SpendDrag * 0.65),
      5,
      500,
    );

    if (mayaSwitchedMonth === null && (params.seedMiningGifting > 10 ? m >= 4 : m >= 12)) {
      mayaSwitchedMonth = m;
    }
    if (mayaSwitchedMonth !== null) {
      const localMerchantBenefit = smoothstep(0.08, 0.5, gMerchXpi);
      const mayaReturn =
        xpiMonthlyRealReturn +
        0.0018 * localMerchantBenefit -
        0.0022 * (1 - localMerchantBenefit);
      mayaPower = clamp(mayaPower * (1 + mayaReturn), 5, 500);
    } else {
      mayaPower = clamp(mayaPower * (1 - monthlyInflationRate - monthlyControlDrag), 5, 500);
    }

    const tick = buildTick(
      m,
      agents,
      params,
      pop,
      bilateralXpiSettlementPct,
      activeNetworkParticipants,
      xpiPriceIndex,
      xpiNetIssuancePct,
      xpiDifficultyIndex,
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

  const earlyXpiFinal = round2(mayaPower);
  const usdHoldoutFinal = round2(davidPower);
  const btcOnlyFinal = round2(alexPower);

  const neighbors: CurrencyCompSnapshot['neighbors'] = {
    earlyXpi: {
      id: 'earlyXpi',
      name: 'Maya',
      strategy: 'Early XPI Earner & Spender',
      primaryCurrency: tippingMonth !== null ? 'xpi' : 'usd',
      startingPurchasingPower: 100,
      finalPurchasingPower: earlyXpiFinal,
      purchasingPowerChangePct: round2(earlyXpiFinal - 100),
      switchedMonth: mayaSwitchedMonth,
      notes:
        tippingMonth !== null
          ? `Adopted XPI in month ${mayaSwitchedMonth}; bilateral XPI checkout reached ${latest.bilateralXpiSettlementPct}% and local merchants reached ${latest.merchantXpiPct}%.`
          : `Tested XPI in month ${mayaSwitchedMonth}, but XPI never tipped (${latest.xpiPaymentSharePct}% share), leaving thin local merchant acceptance.`,
    },
    usdHoldout: {
      id: 'usdHoldout',
      name: 'David',
      strategy: 'USD Bank Holdout',
      primaryCurrency: latest.usdDebtTrappedPct >= 15 ? 'usd_debt' : 'usd',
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
