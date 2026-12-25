import { giniCoefficient, lorenzCurve, mulberry32, randNormal } from './prng.ts';
import {
  createLotusMonetaryState,
  stepLotusMonetaryMonth,
  type PriorDoc,
} from './lotusMonetary.ts';
import {
  EMPIRICAL_CREDIT_MONEY_DATASETS,
  type EmpiricalCreditMoneyDataset,
} from '../data/empiricalBenchmarks.ts';

export type CreditMoneyPresetId =
  | 'current_2026'
  | 'us_1995_2025'
  | 'us_1971_1985'
  | 'japan_1990_2020'
  | 'turkey_2015_2025'
  | 'germany_1995_2025'
  | 'uk_1990_2025'
  | 'argentina_2015_2025'
  | 'banker_100'
  | 'volcker_1980'
  | 'stimulus_2020'
  | 'debt_spiral';

export interface CreditMoneyParams {
  interestRate: number;
  growthRate: number;
  govDeficitRate: number;
  bankerSpendBackRate: number;
  policyLagMonths: number;
  householdCount?: number;
  initialWealthMode?: 'equal' | 'us_1995_vs_genesis';
  /** When true on empirical historical replays, Lotus starts at 100% single-holder monopoly instead of matching Fiat's starting wealth brackets. */
  lotusGenesisMonopoly?: boolean;
  useHistoricalUsSchedule?: boolean;
  /** Optional key in EMPIRICAL_CREDIT_MONEY_DATASETS for generic historical replay (U.S., Argentina, Venezuela, Zimbabwe, etc.). */
  empiricalDatasetId?: string;
  seed: number;
}

export interface CreditMoneyPreset {
  id: CreditMoneyPresetId;
  label: string;
  description: string;
  params: CreditMoneyParams;
}

export type AgentStatus = 'creditor' | 'solvent' | 'tight' | 'underwater';
export type MayaStatus = 'solvent' | 'tight' | 'underwater';

export interface CitizenAgent {
  id: number;
  status: AgentStatus;
  netWorth: number;
  debt: number;
  cash: number;
  netMonthlyInterest: number;
}

export interface MayaLedger {
  /** All values are expressed in real Year-0 purchasing-power units (deflated by price index). */
  cash: number;
  debt: number;
  monthlyInterest: number;
  monthlyInterestEarned: number;
  netMonthlyInterest: number;
  netWorth: number;
  status: MayaStatus;
}

export interface LotusBaselineTick {
  underwaterPct: number;
  top10SharePct: number;
  top1SharePct: number;
  top01SharePct: number;
  gini: number;
  purchasingPower: number;
  defaultRatePct: number;
  longHorizonPct: number;
  cycleAmplitude: number;
  realCostIndex: number;
}

export interface CreditMoneyTick {
  month: number;
  underwaterPct: number;
  top10SharePct: number;
  top1SharePct: number;
  top01SharePct: number;
  bottom60SharePct: number;
  gini: number;
  purchasingPower: number;
  defaultRatePct: number;
  longHorizonPct: number;
  cycleAmplitude: number;
  cpiReported: number;
  realCostIndex: number;
  lotus: LotusBaselineTick;
}

export interface EconomyAccounting {
  initialNetMoney: number;
  finalNetMoney: number;
  externalInjections: number;
  bankRetainedInterest: number;
  capitalizedInterest: number;
  defaultNetAdjustment: number;
  residual: number;
}

export interface CreditMoneySnapshot {
  params: CreditMoneyParams;
  steps: number;
  history: CreditMoneyTick[];
  latest: CreditMoneyTick;
  maya: MayaLedger;
  lotusMaya: MayaLedger;
  agents: CitizenAgent[];
  lotusAgents: CitizenAgent[];
  lorenz: Array<{ p: number; w: number }>;
  lotusLorenz: Array<{ p: number; w: number }>;
  accounting: {
    fiat: EconomyAccounting;
    lotus: EconomyAccounting;
  };
}

/**
 * Parameter priors and provenance for the Credit-Money vs. Lotus paired ABM.
 * Both economies execute the identical closed-loop household/firm economy step
 * and identical PRNG shock stream; they differ only in monetary rules.
 */
export const CREDIT_MONEY_PRIORS: readonly PriorDoc[] = [
  {
    name: 'LOTUS_MATURE_AGE_MONTHS',
    value: '480 months (40 yr)',
    source: 'consensus',
    note: 'Mature steady-state starting point on the accepted Lotus bootstrap + moving-reference tail schedule (lotusMonetary.ts); ~1.2%/yr average net issuance.',
  },
  {
    name: 'MPC_EXCESS_WEALTH_MONTHLY',
    value: '0.010 / month (tapering to 0.0048 / month at high wealth)',
    source: 'literature',
    note: 'Concave buffer-stock marginal propensity to consume out of liquid cash above the 4-month precautionary target (Carroll 1997; Carroll et al. 2017; Poterba 2000).',
  },
  {
    name: 'EMERGENCY_SHOCK_PROB',
    value: '0.08 / month',
    source: 'literature',
    note: 'Monthly probability of an uninsured household expense shock of 1.4x–3.8x monthly base expenses (Federal Reserve SHED liquidity shock incidence).',
  },
  {
    name: 'INCOME_SHOCK_STD',
    value: '0.22',
    source: 'literature',
    note: 'Monthly idiosyncratic labor-income dispersion across households, widening during downturns.',
  },
  {
    name: 'BASE_CAPITAL_RENT_SHARE',
    value: '0.072 (baseline) + 0.82 * r_real',
    source: 'judgement',
    note: 'Identical 7.2% baseline productive-capital share at r = 0 on both sides; rises with real policy rates, ZIRP/QE asset inflation, and deficit monetization on the credit-money side.',
  },
  {
    name: 'LOAN_SPREAD_MULTIPLIER',
    value: 'Fiat: 1.45 * r; Lotus P2P: min(r, 2.5%) (0 when r <= 0)',
    source: 'literature',
    note: 'Fiat household borrowing spread over policy rate vs. neutral Lotus peer-to-peer private credit rate (recycled 100% to household savers, zero bank retention); both strictly 0 when policy rate <= 0.',
  },
  {
    name: 'DEFICIT_INFLATION_PASS_THROUGH',
    value: '0.24 / yr per 100% deficit ratio',
    source: 'judgement',
    note: 'Annualized price-level pass-through from fiscal deficit monetization into real living costs.',
  },
  {
    name: 'RATE_INFLATION_COOLING',
    value: '0.22 * max(0, r) after policy lag transmission',
    source: 'literature',
    note: 'Lagged disinflationary transmission of positive policy interest rates on aggregate demand and price growth (Volcker tightening channel).',
  },
  {
    name: 'GOV_TRANSFER_COEFF',
    value: '0.11 * deficitFrac * baseIncome',
    source: 'judgement',
    note: 'Direct fiscal transfer cushion per household per month from deficit spending (creates the Two Bad Choices default-vs-inflation tradeoff).',
  },
  {
    name: 'POLICY_LAG_OSCILLATION',
    value: 'lagGain = lag > 0 ? 0.14 + 0.010 * lag : 0',
    source: 'literature',
    note: 'Delayed feedback in discretionary rate-setting (Friedman long-and-variable lags); when lag = 0 (Lotus and 0-lag Fiat), lagGain = 0 so both follow the identical exogenous AR(1) real-economy cycle without any countercyclical stabilizer.',
  },
  {
    name: 'BANKER_SPEND_BACK_SPLIT',
    value: '50% wages / 50% capital',
    source: 'judgement',
    note: 'Re-injected bank interest income splits evenly between bank operating wages (labor weights) and equity/creditor payouts (capital weights).',
  },
];

export const DEFAULT_CREDIT_MONEY_PARAMS: CreditMoneyParams = {
  interestRate: 5.5,
  growthRate: 2.0,
  govDeficitRate: 24,
  bankerSpendBackRate: 85,
  policyLagMonths: 9,
  householdCount: 400,
  seed: 2026,
};

export const CREDIT_MONEY_PRESETS: Record<CreditMoneyPresetId, CreditMoneyPreset> = {
  current_2026: {
    id: 'current_2026',
    label: 'Current 2026 Baseline',
    description: 'Moderate rates, persistent fiscal deficits, and 9-month central bank policy lag.',
    params: {
      interestRate: 5.5,
      growthRate: 2.0,
      govDeficitRate: 24,
      bankerSpendBackRate: 85,
      policyLagMonths: 9,
      seed: 2026,
    },
  },
  us_1995_2025: {
    id: 'us_1995_2025',
    label: 'U.S. 1995–2025 (Actual FRED Data)',
    description:
      'Replays actual 1995–2025 FRED Fed Funds, real GDP growth, and federal deficit/surplus share starting from 1995 U.S. wealth distribution vs. 1-holder Lotus genesis.',
    params: {
      interestRate: 5.5,
      growthRate: 3.5,
      govDeficitRate: 11,
      bankerSpendBackRate: 85,
      policyLagMonths: 9,
      initialWealthMode: 'us_1995_vs_genesis',
      useHistoricalUsSchedule: true,
      empiricalDatasetId: 'us_1995_2025',
      seed: 2026,
    },
  },
  us_1971_1985: {
    id: 'us_1971_1985',
    label: 'U.S. 1971–1985 (Nixon & Volcker)',
    description:
      'Post-gold-standard stagflation followed by Volcker tightening to 19.1% Fed Funds (actual FRED monthly series).',
    params: {
      interestRate: 4.1,
      growthRate: 2.7,
      govDeficitRate: 11,
      bankerSpendBackRate: 85,
      policyLagMonths: 12,
      empiricalDatasetId: 'us_1971_1985',
      seed: 2026,
    },
  },
  japan_1990_2020: {
    id: 'japan_1990_2020',
    label: 'Japan 1990–2020 (Lost Decades & ZIRP)',
    description:
      'Three decades of near-zero/negative rates, sluggish growth, and persistent deficits (actual FRED/OECD Japan series).',
    params: {
      interestRate: 6.6,
      growthRate: 4.9,
      govDeficitRate: 0,
      bankerSpendBackRate: 85,
      policyLagMonths: 9,
      empiricalDatasetId: 'japan_1990_2020',
      seed: 2026,
    },
  },
  turkey_2015_2025: {
    id: 'turkey_2015_2025',
    label: 'Turkey 2015–2025 (Lira Collapse)',
    description:
      'Unorthodox rate cuts into high inflation followed by 50% tightening as Turkish Lira lost >91% of purchasing power (FRED/OECD).',
    params: {
      interestRate: 7.5,
      growthRate: 6.1,
      govDeficitRate: 10,
      bankerSpendBackRate: 85,
      policyLagMonths: 15,
      empiricalDatasetId: 'turkey_2015_2025',
      seed: 2026,
    },
  },
  germany_1995_2025: {
    id: 'germany_1995_2025',
    label: 'Germany 1995–2025 (Euro & ZIRP)',
    description:
      'Low-inflation Eurozone industrial benchmark from Bundesbank rates through ECB negative rates and the 2022–2023 energy inflation shock (FRED/OECD).',
    params: {
      interestRate: 1.9,
      growthRate: 1.2,
      govDeficitRate: 12,
      bankerSpendBackRate: 85,
      policyLagMonths: 9,
      empiricalDatasetId: 'germany_1995_2025',
      seed: 2026,
    },
  },
  uk_1990_2025: {
    id: 'uk_1990_2025',
    label: 'UK 1990–2025 (ERM, QE & CPI Spike)',
    description:
      '35 years of UK monetary policy from 15% ERM rates through Bank of England QE and the 2022–2023 inflation surge (FRED/ONS).',
    params: {
      interestRate: 4.2,
      growthRate: 1.9,
      govDeficitRate: 18,
      bankerSpendBackRate: 85,
      policyLagMonths: 9,
      empiricalDatasetId: 'uk_1990_2025',
      seed: 2026,
    },
  },
  argentina_2015_2025: {
    id: 'argentina_2015_2025',
    label: 'Argentina 2015–2025 (Peso Hyperinflation)',
    description:
      'Chronic deficit monetization and >100% money growth wiping out 99.2% of peso purchasing power in a single decade (INDEC/World Bank).',
    params: {
      interestRate: 49.4,
      growthRate: 0.7,
      govDeficitRate: 30,
      bankerSpendBackRate: 85,
      policyLagMonths: 15,
      empiricalDatasetId: 'argentina_2015_2025',
      seed: 2026,
    },
  },
  banker_100: {
    id: 'banker_100',
    label: '100% Banker Spend-Back Stress Test',
    description: 'Even when banks spend 100% of interest income back into circulation, compounding debt service and shocks still push a large share of households into net debt.',
    params: {
      interestRate: 6.0,
      growthRate: 2.0,
      govDeficitRate: 15,
      bankerSpendBackRate: 100,
      policyLagMonths: 9,
      seed: 2026,
    },
  },
  volcker_1980: {
    id: 'volcker_1980',
    label: '1980 Rate Squeeze',
    description: 'Tight deficits and 14% interest rates preserve purchasing power at the cost of severe household defaults.',
    params: {
      interestRate: 14.0,
      growthRate: 1.0,
      govDeficitRate: 10,
      bankerSpendBackRate: 85,
      policyLagMonths: 12,
      seed: 2026,
    },
  },
  stimulus_2020: {
    id: 'stimulus_2020',
    label: '2020 Stimulus / Inflation',
    description: 'Low rates, massive fiscal deficits, and long policy lag erode purchasing power and amplify boom-bust swings.',
    params: {
      interestRate: 1.0,
      growthRate: 1.5,
      govDeficitRate: 38,
      bankerSpendBackRate: 90,
      policyLagMonths: 15,
      seed: 2026,
    },
  },
  debt_spiral: {
    id: 'debt_spiral',
    label: 'Debt-Inflation Spiral',
    description: 'High interest rates colliding with massive fiscal deficits and sluggish real growth.',
    params: {
      interestRate: 11.0,
      growthRate: 0.5,
      govDeficitRate: 42,
      bankerSpendBackRate: 90,
      policyLagMonths: 15,
      seed: 2026,
    },
  },
};

const HOUSEHOLD_COUNT = 400;
const INITIAL_CASH = 100;
const INITIAL_DEBT = 0;
const INITIAL_ASSETS = 100;
const BASE_MONTHLY_INCOME = 20;
const BASE_MONTHLY_EXPENSE = 16.5;

const LOTUS_MATURE_AGE_MONTHS = 480;
const LOTUS_BASELINE_TX_PER_DAY = 500_000;
const MPC_EXCESS_WEALTH_MONTHLY = 0.010;
const MPC_WEALTHY_TAIL_MONTHLY = 0.0048;
const TARGET_BUFFER_MONTHS = 4.0;
const EMERGENCY_SHOCK_PROB = 0.08;
const EMERGENCY_MIN_MULT = 1.4;
const EMERGENCY_SPAN_MULT = 2.4;
const INCOME_SHOCK_STD = 0.22;
const BASE_CAPITAL_RENT_SHARE = 0.072;
const RATE_RENT_SENSITIVITY = 0.82;
const DEFICIT_RENT_SENSITIVITY = 0.045;
const MAX_CAPITAL_RENT_SHARE = 0.30;
const LOAN_SPREAD_MULTIPLIER = 1.45;
const BANK_CREDIT_GROWTH_ANNUAL = 0.016;
const DEFICIT_INFLATION_PASS_THROUGH = 0.15;
const RATE_INFLATION_COOLING = 0.14;
const GOV_TRANSFER_COEFF = 0.11;
const CYCLE_PRICE_COEFF = 0.003;
const BANKER_SPEND_BACK_LABOR_SHARE = 0.5;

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

function normalizeParams(input?: Partial<CreditMoneyParams>): CreditMoneyParams {
  const merged: CreditMoneyParams = {
    ...DEFAULT_CREDIT_MONEY_PARAMS,
    ...input,
  };
  return {
    interestRate: clamp(merged.interestRate, -15, 50),
    growthRate: clamp(merged.growthRate, -10, 14),
    govDeficitRate: clamp(merged.govDeficitRate, -15, 50),
    bankerSpendBackRate: clamp(merged.bankerSpendBackRate, 0, 100),
    policyLagMonths: clamp(Math.round(merged.policyLagMonths), 0, 18),
    householdCount: clamp(Math.round(merged.householdCount ?? HOUSEHOLD_COUNT), 50, 1000),
    initialWealthMode:
      merged.initialWealthMode === 'us_1995_vs_genesis' ? 'us_1995_vs_genesis' : 'equal',
    lotusGenesisMonopoly: Boolean(merged.lotusGenesisMonopoly),
    useHistoricalUsSchedule: merged.useHistoricalUsSchedule === true,
    empiricalDatasetId:
      typeof merged.empiricalDatasetId === 'string' &&
      merged.empiricalDatasetId in EMPIRICAL_CREDIT_MONEY_DATASETS
        ? merged.empiricalDatasetId
        : merged.useHistoricalUsSchedule === true
          ? 'us_1995_2025'
          : undefined,
    seed: Math.trunc(merged.seed),
  };
}

function computeWealthShares(netWorths: number[]): {
  top10SharePct: number;
  top1SharePct: number;
  top01SharePct: number;
  bottom60SharePct: number;
} {
  const n = netWorths.length;
  const sorted = netWorths.map((v) => (v > 0 ? v : 0)).sort((a, b) => a - b);
  let total = 0;
  for (let i = 0; i < n; i += 1) {
    total += sorted[i];
  }
  if (total <= 0) {
    return { top10SharePct: 0, top1SharePct: 0, top01SharePct: 0, bottom60SharePct: 0 };
  }

  const bottomCount = Math.floor(n * 0.6);
  const top10Count = Math.max(1, Math.round(n * 0.1));
  const top1Count = Math.max(1, Math.round(n * 0.01));
  const top01Count = Math.max(1, Math.round(n * 0.001));

  let bottomSum = 0;
  for (let i = 0; i < bottomCount; i += 1) {
    bottomSum += sorted[i];
  }

  const sumTop = (count: number) => {
    let acc = 0;
    for (let i = n - count; i < n; i += 1) {
      acc += sorted[i];
    }
    return acc;
  };

  return {
    top10SharePct: (sumTop(top10Count) / total) * 100,
    top1SharePct: (sumTop(top1Count) / total) * 100,
    top01SharePct: (sumTop(top01Count) / total) * 100,
    bottom60SharePct: (bottomSum / total) * 100,
  };
}

function rollingCycleAmplitude(gaps: number[], window = 24): number {
  const start = Math.max(0, gaps.length - window);
  let minVal = gaps[start];
  let maxVal = gaps[start];
  for (let i = start + 1; i < gaps.length; i += 1) {
    const val = gaps[i];
    if (val < minVal) minVal = val;
    if (val > maxVal) maxVal = val;
  }
  return (maxVal - minVal) * 100;
}

function stepCycleGap(
  prevGap: number,
  gapHistory: number[],
  macroShock: number,
  lag: number,
  month: number,
): number {
  const laggedIdx = Math.max(0, gapHistory.length - 1 - lag);
  const laggedGap = gapHistory[laggedIdx];
  const lagGain = lag > 0 ? 0.14 + 0.01 * lag : 0;
  const rawGap =
    0.86 * prevGap -
    lagGain * laggedGap +
    macroShock * (1 + 0.03 * lag) +
    (lag > 0 ? 0.0008 * lag * Math.sin((2 * Math.PI * month) / (18 + lag * 1.4)) : 0);
  return 0.12 * Math.tanh(rawGap / 0.12);
}

function stepPriceLevel(
  costIndex: number,
  monthlyMoneyGrowth: number,
  monthlyRealGrowth: number,
  cycleGap: number,
): { nextCostIndex: number; monthlyInflation: number } {
  const monthlyInflation =
    monthlyMoneyGrowth - monthlyRealGrowth + cycleGap * CYCLE_PRICE_COEFF;
  const nextCostIndex = Math.max(10, costIndex * (1 + monthlyInflation));
  return { nextCostIndex, monthlyInflation };
}

interface InternalAgent {
  cash: number;
  debt: number;
  assets: number;
  lastMonthlyInterestPaid: number;
  lastMonthlyInterestEarned: number;
}

interface MonthShocks {
  incomeShocks: Float64Array;
  expenseTriggers: Float64Array;
  expenseMagnitudes: Float64Array;
  tradePartners: Int32Array;
}

interface MonetaryRuleStep {
  monthlyLoanRate: number;
  monthlyDepositFeeRate: number;
  rentShare: number;
  spendBackFrac: number;
  spendBackLaborShare: number;
  govTransferPerHousehold: number;
  totalNewMoney: number;
  newMoneyCapitalShare?: number;
  /** Super-linear institutional collateralized-credit boost on large balance sheets (0 on Lotus and fair-control). */
  institutionalLeverageBoost?: number;
}

interface EconomyStepResult {
  defaults: number;
  mayaMonthlyInterest: number;
  mayaMonthlyInterestEarned: number;
  externalInjections: number;
  bankRetainedInterest: number;
  capitalizedInterest: number;
  defaultNetAdjustment: number;
}

/**
 * Shared closed-loop household/firm economy step.
 * Every unit spent by households becomes revenue distributed back to households
 * via labor wages and capital returns. Monetary differences enter exclusively
 * through `monetary`.
 */
function stepClosedLoopEconomy(
  agents: InternalAgent[],
  costIndex: number,
  cycleGap: number,
  shocks: MonthShocks,
  monetary: MonetaryRuleStep,
): EconomyStepResult {
  const N = agents.length;
  const costMult = costIndex / 100;
  const baseExpense = BASE_MONTHLY_EXPENSE * costMult;
  const targetBuffer = TARGET_BUFFER_MONTHS * baseExpense;
  const shockScale = 1 + Math.max(0, -cycleGap) * 2.5;

  const householdSpend = new Float64Array(N);
  const laborWeights = new Float64Array(N);
  const capitalWeights = new Float64Array(N);
  const collateralWeights = new Float64Array(N);
  let totalSpendPool = 0;
  let totalLaborWeight = 0;
  let totalCapitalWeight = 0;
  let totalCollateralWeight = 0;

  for (let i = 0; i < N; i += 1) {
    const a = agents[i];
    const emergencyExpense =
      shocks.expenseTriggers[i] < EMERGENCY_SHOCK_PROB
        ? (EMERGENCY_MIN_MULT + EMERGENCY_SPAN_MULT * shocks.expenseMagnitudes[i]) * baseExpense
        : 0;
    // Mildly concave buffer-stock MPC (Carroll 1997 / Carroll et al. 2017 / Poterba 2000):
    // middle-class households spend ~1.0%/mo of excess cash; top wealth-holders taper toward ~0.48%/mo.
    const excessCash = Math.max(0, a.cash - targetBuffer);
    const wealthSpend =
      excessCash > 0
        ? targetBuffer *
            (MPC_EXCESS_WEALTH_MONTHLY - MPC_WEALTHY_TAIL_MONTHLY) *
            Math.log1p(excessCash / targetBuffer) +
          excessCash * MPC_WEALTHY_TAIL_MONTHLY
        : 0;
    const spend = baseExpense + emergencyExpense + wealthSpend;
    householdSpend[i] = spend;
    totalSpendPool += spend;

    const lw = clamp(1 + shocks.incomeShocks[i] * shockScale, 0.3, 1.9);
    laborWeights[i] = lw;
    totalLaborWeight += lw;

    const nw = a.cash - a.debt;
    // Mildly sub-linear capital returns with diminishing marginal returns on extreme
    // concentration (captures diseconomies of scale, capital-gains taxation, and estate division).
    const relNw = Math.max(0, nw) / (INITIAL_CASH * costMult);
    const subLinearNw = relNw > 0 ? Math.pow(relNw, 0.92) / (1 + 0.0025 * relNw) : 0;
    const cw = 0.05 + subLinearNw;
    capitalWeights[i] = cw;
    totalCapitalWeight += cw;
    // Collateralized bank-credit / Cantillon channel: ordinary household collateral scales
    // near-linearly (relNw^0.97 under LTV caps), while institutional-scale balance sheets
    // (relNw >> 1) command cheaper leverage and capture super-linear Cantillon asset-price
    // windfalls when credit-money expansion is active (strictly 0 on debt-free Lotus).
    const instBoost = monetary.institutionalLeverageBoost ?? 0;
    const colW =
      relNw > 0
        ? Math.pow(relNw, 0.97) * (1 + instBoost * Math.pow(relNw / 10, 0.85))
        : 0;
    collateralWeights[i] = colW;
    totalCollateralWeight += colW;
  }

  // Strict closed-loop conservation: wagePool + capitalPool === totalSpendPool
  const wagePool = totalSpendPool * (1 - monetary.rentShare);
  const capitalPool = totalSpendPool * monetary.rentShare;

  let totalBankInterestCollected = 0;
  let capitalizedInterest = 0;
  let defaultNetAdjustment = 0;
  let defaults = 0;
  let mayaMonthlyInterest = 0;
  let mayaMonthlyInterestEarned = 0;

  // Cantillon distribution of fiscal deficit / QE injections: 60% to asset/bond holders, 40% to labor/transfers.
  const totalGovTransfer = N * monetary.govTransferPerHousehold;
  const govCapitalPool = totalGovTransfer * 0.6;
  const govLaborPool = totalGovTransfer * 0.4;

  for (let i = 0; i < N; i += 1) {
    const a = agents[i];
    const wage = wagePool * (laborWeights[i] / totalLaborWeight);
    const capitalIncome = capitalPool * (capitalWeights[i] / totalCapitalWeight);
    const colFrac =
      totalCollateralWeight > 0
        ? collateralWeights[i] / totalCollateralWeight
        : capitalWeights[i] / totalCapitalWeight;
    const govTransfer =
      govLaborPool * (laborWeights[i] / totalLaborWeight) +
      govCapitalPool * colFrac;
    const newMoneyCapFrac = monetary.newMoneyCapitalShare ?? 0;
    const newMoneyShare =
      monetary.totalNewMoney *
      ((1 - newMoneyCapFrac) * (laborWeights[i] / totalLaborWeight) +
        newMoneyCapFrac * colFrac);

    // Under negative policy rates (NIRP), cash savers pay a carrying drag
    if (monetary.monthlyDepositFeeRate > 0 && a.cash > 0) {
      const carryDrag = a.cash * monetary.monthlyDepositFeeRate;
      a.cash -= carryDrag;
      totalBankInterestCollected += carryDrag;
    }

    // Debt interest (strictly 0 when monthlyLoanRate === 0)
    const interestDue = a.debt * monetary.monthlyLoanRate;
    a.lastMonthlyInterestPaid = interestDue;
    a.lastMonthlyInterestEarned = a.cash > a.debt ? capitalIncome : 0;
    if (i === 0) {
      mayaMonthlyInterest = interestDue;
      mayaMonthlyInterestEarned = a.lastMonthlyInterestEarned;
    }

    // Peer-to-peer discretionary trade (strictly conserved across pairs)
    const discretionary = Math.min(a.cash * 0.03, baseExpense * 0.15);

    a.cash +=
      wage +
      capitalIncome +
      govTransfer +
      newMoneyShare -
      householdSpend[i] -
      discretionary;
    agents[shocks.tradePartners[i]].cash += discretionary;

    // Interest service
    if (interestDue > 0) {
      if (a.cash >= interestDue) {
        a.cash -= interestDue;
        totalBankInterestCollected += interestDue;
      } else {
        const paid = Math.max(0, a.cash);
        const capitalized = interestDue - paid;
        a.cash -= paid;
        a.debt += capitalized;
        totalBankInterestCollected += paid;
        capitalizedInterest += capitalized;
      }
    }

    // Shortfall borrowing (inside credit creation; net worth cash - debt unchanged)
    if (a.cash < 0) {
      a.debt += -a.cash;
      a.cash = 0;
    }

    // Pay down principal out of cash above precautionary liquidity buffer
    const liquidityBuffer = 2.0 * baseExpense;
    if (a.debt > 0 && a.cash > liquidityBuffer) {
      const paydown = Math.min(a.debt, (a.cash - liquidityBuffer) * 0.45);
      a.cash -= paydown;
      a.debt -= paydown;
    }

    // Solvency / default restructuring threshold (scales with nominal cost level)
    const defaultThreshold = 9.0 * BASE_MONTHLY_INCOME * costMult;
    if (a.debt > defaultThreshold) {
      defaults += 1;
      const debtWriteOff = a.debt * 0.3;
      const newCash = Math.min(a.cash, baseExpense * 0.5);
      const cashSeized = a.cash - newCash;
      a.debt -= debtWriteOff;
      a.cash = newCash;
      defaultNetAdjustment += debtWriteOff - cashSeized;
    }

    a.assets = a.cash;
  }

  // Banker spend-back: spendBackFrac of bank interest income re-enters household circulation
  const bankerSpendBackPool = totalBankInterestCollected * monetary.spendBackFrac;
  const bankRetainedInterest = totalBankInterestCollected - bankerSpendBackPool;
  if (bankerSpendBackPool > 0 && totalLaborWeight > 0 && totalCapitalWeight > 0) {
    const sbLabor = bankerSpendBackPool * monetary.spendBackLaborShare;
    const sbCapital = bankerSpendBackPool * (1 - monetary.spendBackLaborShare);
    for (let i = 0; i < N; i += 1) {
      const capitalPayout = sbCapital * (capitalWeights[i] / totalCapitalWeight);
      if (agents[i].cash > agents[i].debt) {
        agents[i].lastMonthlyInterestEarned += capitalPayout;
      }
      if (i === 0 && agents[0].cash > agents[0].debt) {
        mayaMonthlyInterestEarned += capitalPayout;
      }
      agents[i].cash +=
        sbLabor * (laborWeights[i] / totalLaborWeight) +
        capitalPayout;
      agents[i].assets = agents[i].cash;
    }
  }

  return {
    defaults,
    mayaMonthlyInterest,
    mayaMonthlyInterestEarned,
    externalInjections: N * monetary.govTransferPerHousehold + monetary.totalNewMoney,
    bankRetainedInterest,
    capitalizedInterest,
    defaultNetAdjustment,
  };
}

function sumNetMoney(agents: InternalAgent[]): number {
  let total = 0;
  for (let i = 0; i < agents.length; i += 1) {
    total += agents[i].cash - agents[i].debt;
  }
  return total;
}

export function runCreditMoneySim(
  paramsInput?: Partial<CreditMoneyParams>,
  steps = 120,
): CreditMoneySnapshot {
  const params = normalizeParams(paramsInput);
  const N = params.householdCount ?? HOUSEHOLD_COUNT;
  const totalSteps = Math.max(0, Math.floor(steps));
  const rng = mulberry32(params.seed);

  // Credit-money households (index 0 = Maya, a nurse)
  const totalInitialCash = N * INITIAL_CASH;
  const fiatAgents: InternalAgent[] = Array.from({ length: N }, () => ({
    cash: INITIAL_CASH,
    debt: INITIAL_DEBT,
    assets: INITIAL_ASSETS,
    lastMonthlyInterestPaid: 0,
    lastMonthlyInterestEarned: 0,
  }));

  // Paired Lotus households running the identical closed-loop economy under Lotus monetary rules
  const lotusAgents: InternalAgent[] = Array.from({ length: N }, () => ({
    cash: INITIAL_CASH,
    debt: INITIAL_DEBT,
    assets: INITIAL_ASSETS,
    lastMonthlyInterestPaid: 0,
    lastMonthlyInterestEarned: 0,
  }));

  const empiricalDataset: EmpiricalCreditMoneyDataset | undefined = params.empiricalDatasetId
    ? EMPIRICAL_CREDIT_MONEY_DATASETS[params.empiricalDatasetId]
    : undefined;

  const initialBrackets =
    empiricalDataset?.initialWealthBrackets ??
    (params.initialWealthMode === 'us_1995_vs_genesis'
      ? ([0.035, 0.355, 0.346, 0.154, 0.11] as const)
      : undefined);

  if (initialBrackets) {
    // Initialize Fiat from empirical wealth brackets [b50, b50_90, b90_99, b99_999, top01]
    // vs. 1-holder Lotus genesis (perfect inequality -> organic redistribution).
    const [b50Share, b50_90Share, b90_99Share, b99_999Share, top01Share] = initialBrackets;
    const b50End = Math.floor(N * 0.5);
    const b90End = Math.floor(N * 0.9);
    const b99End = Math.max(b90End + 1, N - Math.max(1, Math.round(N * 0.01)));
    const b999End = Math.max(b99End, N - Math.max(1, Math.round(N * 0.001)));

    const assignBracket = (start: number, end: number, share: number) => {
      const count = Math.max(0, end - start);
      if (count <= 0) return;
      const each = (totalInitialCash * share) / count;
      for (let i = start; i < end; i += 1) {
        fiatAgents[i]!.cash = each;
        fiatAgents[i]!.assets = each;
      }
    };
    assignBracket(0, b50End, b50Share);
    assignBracket(b50End, b90End, b50_90Share);
    assignBracket(b90End, b99End, b90_99Share);
    if (b999End > b99End) {
      assignBracket(b99End, b999End, b99_999Share);
      assignBracket(b999End, N, top01Share);
    } else {
      assignBracket(b99End, N, b99_999Share + top01Share);
    }
    // Swap Maya (index 0) with the 50th-percentile median household so she starts as a median nurse
    const medianIdx = Math.min(N - 1, b50End);
    const tmpCash = fiatAgents[0]!.cash;
    fiatAgents[0]!.cash = fiatAgents[medianIdx]!.cash;
    fiatAgents[0]!.assets = fiatAgents[0]!.cash;
    fiatAgents[medianIdx]!.cash = tmpCash;
    fiatAgents[medianIdx]!.assets = tmpCash;

    if (params.lotusGenesisMonopoly) {
      // Optional stress test: initialize Lotus at 100% single-holder genesis monopoly
      for (let i = 0; i < N; i += 1) {
        const c = i === N - 1 ? totalInitialCash : 0;
        lotusAgents[i]!.cash = c;
        lotusAgents[i]!.assets = c;
      }
    } else {
      // Fair scientific A/B counterfactual: Lotus starts from the exact same empirical wealth brackets as Fiat
      for (let i = 0; i < N; i += 1) {
        lotusAgents[i]!.cash = fiatAgents[i]!.cash;
        lotusAgents[i]!.assets = fiatAgents[i]!.assets;
      }
    }
  }

  let realCostIndex = 100;
  let cpiReported = 100;
  let lotusCostIndex = 100;

  let fiatCycleGap = 0;
  let lotusCycleGap = 0;
  const fiatGapHistory: number[] = [0];
  const lotusGapHistory: number[] = [0];

  // Mature Lotus consensus monetary state (bootstrap decay + moving-reference PoW tail - 50% fee burn)
  let lotusMonetaryState = createLotusMonetaryState({
    initialChainMonths: LOTUS_MATURE_AGE_MONTHS,
    initialWorkMultiple: 1,
  });

  const monthlyDefaultCounts: number[] = [];
  const lotusMonthlyDefaultCounts: number[] = [];
  let mayaMonthlyInterest = 0;
  let mayaMonthlyInterestEarned = 0;
  let lotusMayaMonthlyInterest = 0;
  let lotusMayaMonthlyInterestEarned = 0;

  const initialNetMoney = N * INITIAL_CASH;
  const fiatAcc = {
    externalInjections: 0,
    bankRetainedInterest: 0,
    capitalizedInterest: 0,
    defaultNetAdjustment: 0,
  };
  const lotusAcc = {
    externalInjections: 0,
    bankRetainedInterest: 0,
    capitalizedInterest: 0,
    defaultNetAdjustment: 0,
  };

  const history: CreditMoneyTick[] = [];

  const recordTick = (
    month: number,
    fiatAnnualizedInflation: number,
    lotusAnnualizedInflation: number,
  ): CreditMoneyTick => {
    const fiatNetWorths = new Array<number>(N);
    const lotusNetWorths = new Array<number>(N);

    let fiatUnderwater = 0;
    let lotusUnderwater = 0;
    let fiatLongHorizon = 0;
    let lotusLongHorizon = 0;

    const fiatCostMult = realCostIndex / 100;
    const lotusCostMult = lotusCostIndex / 100;
    const fiatAmp = rollingCycleAmplitude(fiatGapHistory, 24);
    const lotusAmp = rollingCycleAmplitude(lotusGapHistory, 24);

    // Identical planning-horizon rule on both sides: liquid buffer + cumulative purchasing-power
    // security multiplier + current inflation & cycle stability. When a currency loses purchasing
    // power (costMult > 1), households require a larger real cash safety margin to plan long-term
    // in cash; when purchasing power appreciates (costMult < 1), real savings compound positively
    // and clear the buffer more readily (floored at 0.55x so a real liquidity buffer is still needed).
    const computeLongHorizonBuffer = (
      costMult: number,
      annualizedInflation: number,
      amp: number,
    ): number => {
      const ppSecurityMult = Math.max(0.55, Math.pow(costMult, 0.95));
      return (
        4.5 *
        BASE_MONTHLY_EXPENSE *
        costMult *
        ppSecurityMult *
        (1 + 4.5 * Math.max(0, annualizedInflation) + 0.025 * amp)
      );
    };
    const fiatBufferReq = computeLongHorizonBuffer(
      fiatCostMult,
      fiatAnnualizedInflation,
      fiatAmp,
    );
    const lotusBufferReq = computeLongHorizonBuffer(
      lotusCostMult,
      lotusAnnualizedInflation,
      lotusAmp,
    );

    for (let i = 0; i < N; i += 1) {
      const fa = fiatAgents[i];
      const fNw = fa.cash - fa.debt;
      fiatNetWorths[i] = fNw;
      if (fNw < 0 || fa.debt > fa.cash) {
        fiatUnderwater += 1;
      }
      if (fNw >= fiatBufferReq && fa.debt <= fa.cash * 0.25) {
        fiatLongHorizon += 1;
      }

      const la = lotusAgents[i];
      const lNw = la.cash - la.debt;
      lotusNetWorths[i] = lNw;
      if (lNw < 0 || la.debt > la.cash) {
        lotusUnderwater += 1;
      }
      if (lNw >= lotusBufferReq && la.debt <= la.cash * 0.25) {
        lotusLongHorizon += 1;
      }
    }

    const shares = computeWealthShares(fiatNetWorths);
    const lotusShares = computeWealthShares(lotusNetWorths);
    const recentWindow = Math.min(12, monthlyDefaultCounts.length);
    let recentDefaults = 0;
    let recentLotusDefaults = 0;
    for (
      let k = monthlyDefaultCounts.length - recentWindow;
      k < monthlyDefaultCounts.length;
      k += 1
    ) {
      recentDefaults += monthlyDefaultCounts[k];
      recentLotusDefaults += lotusMonthlyDefaultCounts[k];
    }
    const defaultRatePct =
      recentWindow > 0 ? (recentDefaults / (N * recentWindow)) * 12 * 100 : 0;
    const lotusDefaultRatePct =
      recentWindow > 0 ? (recentLotusDefaults / (N * recentWindow)) * 12 * 100 : 0;

    return {
      month,
      underwaterPct: round2((fiatUnderwater / N) * 100),
      top10SharePct: round2(shares.top10SharePct),
      top1SharePct: round2(shares.top1SharePct),
      top01SharePct: round2(shares.top01SharePct),
      bottom60SharePct: round2(shares.bottom60SharePct),
      gini: round4(giniCoefficient(fiatNetWorths)),
      purchasingPower: round2((100 / realCostIndex) * 100),
      defaultRatePct: round2(defaultRatePct),
      longHorizonPct: round2((fiatLongHorizon / N) * 100),
      cycleAmplitude: round2(fiatAmp),
      cpiReported: round2(cpiReported),
      realCostIndex: round2(realCostIndex),
      lotus: {
        underwaterPct: round2((lotusUnderwater / N) * 100),
        top10SharePct: round2(lotusShares.top10SharePct),
        top1SharePct: round2(lotusShares.top1SharePct),
        top01SharePct: round2(lotusShares.top01SharePct),
        gini: round4(giniCoefficient(lotusNetWorths)),
        purchasingPower: round2((100 / lotusCostIndex) * 100),
        defaultRatePct: round2(lotusDefaultRatePct),
        longHorizonPct: round2((lotusLongHorizon / N) * 100),
        cycleAmplitude: round2(lotusAmp),
        realCostIndex: round2(lotusCostIndex),
      },
    };
  };

  history.push(recordTick(0, 0, 0));

  const spendBackFrac = params.bankerSpendBackRate / 100;
  const lag = params.policyLagMonths;

  const avgSeries = (arr?: readonly number[]): number | undefined => {
    if (!arr?.length) return undefined;
    let sum = 0;
    for (let k = 0; k < arr.length; k += 1) {
      sum += arr[k]!;
    }
    return sum / arr.length;
  };
  const dataMonths = empiricalDataset?.dataMonths ?? 0;
  const empiricalAvgRate = avgSeries(empiricalDataset?.interestRateMonthly);
  const empiricalAvgGdp = avgSeries(empiricalDataset?.gdpGrowthQuarterly);
  const empiricalAvgDeficit = avgSeries(empiricalDataset?.deficitPctAnnual);
  const empiricalAvgBroadMoney = avgSeries(empiricalDataset?.broadMoneyGrowthMonthly);

  for (let m = 1; m <= totalSteps; m += 1) {
    const rateSeries = empiricalDataset?.interestRateMonthly;
    const gdpSeries = empiricalDataset?.gdpGrowthQuarterly;
    const deficitSeries = empiricalDataset?.deficitPctAnnual;
    const inPostDataProjection = Boolean(empiricalDataset && m > dataMonths);

    const stepInterestPct = rateSeries?.length
      ? inPostDataProjection && empiricalAvgRate !== undefined
        ? empiricalAvgRate
        : rateSeries[Math.min(rateSeries.length - 1, m)]!
      : params.interestRate;
    const stepGrowthPct = gdpSeries?.length
      ? inPostDataProjection && empiricalAvgGdp !== undefined
        ? empiricalAvgGdp
        : gdpSeries[Math.min(gdpSeries.length - 1, Math.floor(m / 3))]!
      : params.growthRate;
    const stepDeficitPct = deficitSeries?.length
      ? inPostDataProjection && empiricalAvgDeficit !== undefined
        ? empiricalAvgDeficit
        : deficitSeries[Math.min(deficitSeries.length - 1, Math.floor(m / 12))]!
      : params.govDeficitRate;

    const monthlyGrowth = stepGrowthPct / 100 / 12;
    const baseAnnualRate = stepInterestPct / 100;
    const deficitFrac = stepDeficitPct / 100;
    // 1. Shared PRNG shocks for this month (identical across Credit-Money and Lotus)
    const macroShock = randNormal(rng, 0, 0.011);
    const incomeShocks = new Float64Array(N);
    const expenseTriggers = new Float64Array(N);
    const expenseMagnitudes = new Float64Array(N);
    const tradePartners = new Int32Array(N);

    for (let i = 0; i < N; i += 1) {
      incomeShocks[i] = randNormal(rng, 0, INCOME_SHOCK_STD);
      expenseTriggers[i] = rng();
      expenseMagnitudes[i] = rng();
      tradePartners[i] = Math.floor(rng() * N);
    }
    // Pinned household #0 (Maya, Nurse): give deterministic median-nurse shocks
    // independent of N (population-mean emergency cadence ~1/12 mo vs 0.08/mo)
    // so Maya tracks a representative household across all householdCount (50..1,000).
    incomeShocks[0] = 0;
    const isMayaEmergency = m % 12 === 6;
    expenseTriggers[0] = isMayaEmergency ? 0 : 1;
    expenseMagnitudes[0] = 0.5;
    const shocks: MonthShocks = {
      incomeShocks,
      expenseTriggers,
      expenseMagnitudes,
      tradePartners,
    };

    // 2. Identical business-cycle rule: Fiat with policyLagMonths vs. Lotus with 0 lag
    fiatCycleGap = stepCycleGap(fiatCycleGap, fiatGapHistory, macroShock, lag, m);
    fiatGapHistory.push(fiatCycleGap);

    lotusCycleGap = stepCycleGap(lotusCycleGap, lotusGapHistory, macroShock, 0, m);
    lotusGapHistory.push(lotusCycleGap);

    // 3. Monetary supply & price-level evolution
    // Lotus uses the accepted consensus schedule (bootstrap decay + moving-reference tail - 50% fee burn)
    const lotusWorkMultiple = Math.max(0.5, 1 + 0.5 * lotusCycleGap);
    const lotusStep = stepLotusMonetaryMonth(lotusMonetaryState, {
      workMultiple: lotusWorkMultiple,
      txPerDay: LOTUS_BASELINE_TX_PER_DAY,
    });
    lotusMonetaryState = lotusStep.state;

    let totalFiatDebt = 0;
    let totalFiatCash = 0;
    let totalLotusCash = 0;
    for (let i = 0; i < N; i += 1) {
      totalFiatDebt += fiatAgents[i].debt;
      totalFiatCash += fiatAgents[i].cash;
      totalLotusCash += lotusAgents[i].cash;
    }

    const lotusMonthlySupplyGrowth = lotusStep.supplyGrowthFactor - 1;

    // Shared Equation-of-Exchange price-formation rule for BOTH sides:
    // monthlyInflation = broadMoneyGrowth - realOutputGrowth + cyclePressure.
    // Fiat credit-overhang pressure is normalized by nominal scale (costMult) so it
    // never ratchets mechanically with the price level, and positive policy rates exert
    // a lagged disinflationary cooling effect (Volcker tightening channel).
    // Lotus has zero credit-money creation, so its broad money growth is strictly
    // consensus PoW issuance minus fee burn.
    const fiatNominalScale = Math.max(1, N * INITIAL_CASH * (realCostIndex / 100));
    const fiatDebtPressure =
      baseAnnualRate > 0 || deficitFrac > 0
        ? clamp((totalFiatDebt / fiatNominalScale) * 0.0005, 0, 0.0006)
        : 0;
    const rateTransmission = lag > 0 ? clamp((m - lag * 0.5) / Math.max(6, lag), 0, 1) : 1;
    const rateInflationCooling =
      baseAnnualRate > 0 ? (baseAnnualRate * RATE_INFLATION_COOLING * rateTransmission) / 12 : 0;
    const isCreditMoneyActive =
      baseAnnualRate !== 0 || deficitFrac !== 0 || lag > 0 || spendBackFrac < 1;
    const bankCreditCreationMonthly = isCreditMoneyActive
      ? BANK_CREDIT_GROWTH_ANNUAL / 12
      : 0;
    const deficitInflationMonthly =
      (deficitFrac * DEFICIT_INFLATION_PASS_THROUGH) / 12 + fiatDebtPressure;
    const nirpInflationBoost = baseAnnualRate < 0 ? (-baseAnnualRate * 0.45) / 12 : 0;
    const broadMoneySeries = empiricalDataset?.broadMoneyGrowthMonthly;
    const useEmpiricalBroadMoney = Boolean(broadMoneySeries?.length);
    let empiricalBroadMoneyAnnualPct = 0;
    if (useEmpiricalBroadMoney) {
      if (m <= dataMonths) {
        empiricalBroadMoneyAnnualPct =
          broadMoneySeries![Math.min(broadMoneySeries!.length - 1, m)]!;
      } else {
        // Past the observed historical window, project smoothly from the full historical
        // average broad-money growth rather than freezing a single anomalous QT or peak year
        // (e.g. 2024 UK/Germany QT dips or 2024 Argentina peak).
        empiricalBroadMoneyAnnualPct = empiricalAvgBroadMoney ?? 0;
      }
    }
    // For historical replays with official M2/M3 broad-money series, drive the Equation of Exchange
    // directly from observed broad-money growth plus a textbook Baumol-Tobin + secular financialization
    // velocity drift (-1.5%/yr baseline, widening to -2.0%/yr under ZIRP/negative rates).
    const empiricalVelocityDriftAnnual = clamp(
      -0.009 + (baseAnnualRate - 0.04) * 0.14,
      -0.013,
      0.012,
    );
    const fiatMonthlyMoneyGrowth = useEmpiricalBroadMoney
      ? (empiricalBroadMoneyAnnualPct / 100 + empiricalVelocityDriftAnnual) / 12
      : lotusMonthlySupplyGrowth +
        bankCreditCreationMonthly +
        deficitInflationMonthly +
        nirpInflationBoost -
        rateInflationCooling;

    const fiatPrice = stepPriceLevel(
      realCostIndex,
      fiatMonthlyMoneyGrowth,
      monthlyGrowth,
      fiatCycleGap,
    );
    realCostIndex = fiatPrice.nextCostIndex;
    const fiatMonthlyInflation = fiatPrice.monthlyInflation;

    // CPI basket drift: reported CPI understates true living-cost inflation, worsening with policy lag
    const cpiCaptureRatio = clamp(0.76 - 0.007 * lag - 0.12 * deficitFrac, 0.54, 0.8);
    cpiReported = Math.max(10, cpiReported * (1 + fiatMonthlyInflation * cpiCaptureRatio));

    const lotusPrice = stepPriceLevel(
      lotusCostIndex,
      lotusMonthlySupplyGrowth,
      monthlyGrowth,
      lotusCycleGap,
    );
    lotusCostIndex = lotusPrice.nextCostIndex;
    const lotusMonthlyInflation = lotusPrice.monthlyInflation;

    // 4. Credit-Money closed-loop household/firm step
    const laggedGap = fiatGapHistory[Math.max(0, fiatGapHistory.length - 1 - lag)];
    // Fisher real-rate adjustment for high-inflation regimes (>5%/yr):
    // In stagflation / hyperinflation (e.g. U.S. 1971-85, Turkey 2015-25), high nominal policy rates
    // largely compensate for currency debasement rather than delivering 15-50% real creditor rent,
    // and existing fixed-rate mortgages do not reprice overnight to peak short-term rates.
    const annualizedFiatInflation = fiatMonthlyInflation * 12;
    const excessInflation = Math.max(0, annualizedFiatInflation - 0.04);
    const blendedLoanPolicyRate = useEmpiricalBroadMoney
      ? baseAnnualRate > 0.035
        ? 0.035 + (baseAnnualRate - 0.035) * 0.08
        : baseAnnualRate
      : baseAnnualRate > 0.08
        ? 0.08 + (baseAnnualRate - 0.08) * 0.35
        : baseAnnualRate;
    // True Fisher real rate (r_real = i - max(0, pi - 3.2%)) for real capital rent:
    // during 1970s stagflation when i ≈ pi, real bond/capital rent is near zero rather than +7% GDP.
    const rentPolicyRate = Math.max(0, blendedLoanPolicyRate - Math.max(0, annualizedFiatInflation - 0.032));
    // Fixed-rate mortgage / real-rate inertia during high inflation (>5%/yr):
    // existing 30-year fixed debt does not reprice overnight to peak Volcker/stagflation rates,
    // and CPI inflation erodes the real burden of nominal debt service.
    const realLoanPolicyRate =
      excessInflation > 0
        ? Math.max(0.015, blendedLoanPolicyRate - excessInflation * 0.65)
        : blendedLoanPolicyRate;
    const effectiveAnnualRate =
      baseAnnualRate > 0
        ? clamp(
            realLoanPolicyRate * LOAN_SPREAD_MULTIPLIER +
              Math.max(0, -laggedGap) * 0.03,
            0,
            0.22,
          )
        : 0;
    // ZIRP only inflates an asset-price Cantillon boom when broad money / QE is actively expanding
    // (e.g. U.S. 2008-2022 QE), not during a low-M3 balance-sheet recession (Japan 1990-2012).
    const qeAssetThrottle = useEmpiricalBroadMoney
      ? clamp((empiricalBroadMoneyAnnualPct - 0.5) / 4.5, 0.58, 1.0)
      : 1.0;
    const zirpAssetRent = isCreditMoneyActive
      ? Math.max(0, 0.055 - Math.max(0, baseAnnualRate)) * 0.10 * qeAssetThrottle
      : 0;
    // Financial-repression / Cantillon real-asset channel:
    // When inflation exceeds the policy rate (negative real rates, e.g. 2020 stimulus at 1% rates
    // and ~7% inflation, or chronic high inflation), leveraged real-asset holders capture windfalls
    // while wage earners and cash savers absorb the inflation tax.
    const realRateDeficit = Math.max(0, annualizedFiatInflation - Math.max(0, baseAnnualRate));
    const financialRepressionRent =
      isCreditMoneyActive && !useEmpiricalBroadMoney && realRateDeficit > 0.015
        ? Math.min(0.085, (realRateDeficit - 0.015) * 1.1)
        : 0;
    const inflationAssetRent =
      isCreditMoneyActive && excessInflation > 0.06
        ? Math.min(0.085, (excessInflation - 0.06) * 0.34)
        : 0;
    const fiatRentShare = clamp(
      BASE_CAPITAL_RENT_SHARE +
        rentPolicyRate * RATE_RENT_SENSITIVITY +
        zirpAssetRent +
        Math.max(inflationAssetRent, financialRepressionRent) +
        Math.max(0, deficitFrac) * DEFICIT_RENT_SENSITIVITY,
      BASE_CAPITAL_RENT_SHARE,
      MAX_CAPITAL_RENT_SHARE,
    );

    const govTransferPerHousehold =
      Math.max(0, deficitFrac) * BASE_MONTHLY_INCOME * (realCostIndex / 100) * GOV_TRANSFER_COEFF;
    const targetBroadMoneyInjection =
      useEmpiricalBroadMoney || isCreditMoneyActive
        ? Math.max(
            0,
            totalFiatCash * Math.max(lotusMonthlySupplyGrowth, fiatMonthlyMoneyGrowth) -
              N * govTransferPerHousehold,
          )
        : totalFiatCash * Math.max(0, lotusMonthlySupplyGrowth);

    const fiatStep = stepClosedLoopEconomy(fiatAgents, realCostIndex, fiatCycleGap, shocks, {
      monthlyLoanRate: effectiveAnnualRate / 12,
      monthlyDepositFeeRate: baseAnnualRate < 0 ? -baseAnnualRate / 12 : 0,
      rentShare: fiatRentShare,
      spendBackFrac,
      spendBackLaborShare: BANKER_SPEND_BACK_LABOR_SHARE,
      govTransferPerHousehold,
      // Under active credit-money (both empirical M2/M3 replays and synthetic regimes),
      // commercial-bank credit creates the net broad-money expansion via the Cantillon
      // collateralized-asset channel rather than uniform helicopter drops.
      totalNewMoney: targetBroadMoneyInjection,
      newMoneyCapitalShare: useEmpiricalBroadMoney || isCreditMoneyActive ? 0.915 : 0,
      // Super-linear institutional collateralized-credit leverage on large balance sheets
      // during normal/low-rate credit regimes; damps during high-inflation credit freezes
      // or Volcker-style tightening when borrowing costs squeeze leveraged balance sheets.
      institutionalLeverageBoost: isCreditMoneyActive
        ? 0.145 / (1 + 20 * excessInflation + 40 * Math.max(0, baseAnnualRate - 0.035))
        : 0,
    });

    mayaMonthlyInterest = fiatStep.mayaMonthlyInterest;
    mayaMonthlyInterestEarned = fiatStep.mayaMonthlyInterestEarned;
    monthlyDefaultCounts.push(fiatStep.defaults);
    fiatAcc.externalInjections += fiatStep.externalInjections;
    fiatAcc.bankRetainedInterest += fiatStep.bankRetainedInterest;
    fiatAcc.capitalizedInterest += fiatStep.capitalizedInterest;
    fiatAcc.defaultNetAdjustment += fiatStep.defaultNetAdjustment;

    // 5. Paired Lotus closed-loop household/firm step (identical economy, Lotus monetary rules)
    // Lotus has no central-bank policy rate: it is decoupled from the fiat interest-rate slider.
    const lotusStepRes = stepClosedLoopEconomy(lotusAgents, lotusCostIndex, lotusCycleGap, shocks, {
      monthlyLoanRate: 0,
      monthlyDepositFeeRate: 0,
      rentShare: BASE_CAPITAL_RENT_SHARE,
      spendBackFrac: 1.0,
      spendBackLaborShare: 0,
      govTransferPerHousehold: 0,
      totalNewMoney: totalLotusCash * Math.max(0, lotusMonthlySupplyGrowth),
    });

    lotusMayaMonthlyInterest = lotusStepRes.mayaMonthlyInterest;
    lotusMayaMonthlyInterestEarned = lotusStepRes.mayaMonthlyInterestEarned;
    lotusMonthlyDefaultCounts.push(lotusStepRes.defaults);

    lotusAcc.externalInjections += lotusStepRes.externalInjections;
    lotusAcc.bankRetainedInterest += lotusStepRes.bankRetainedInterest;
    lotusAcc.capitalizedInterest += lotusStepRes.capitalizedInterest;
    lotusAcc.defaultNetAdjustment += lotusStepRes.defaultNetAdjustment;

    history.push(recordTick(m, fiatMonthlyInflation * 12, lotusMonthlyInflation * 12));
  }

  const classifyAgents = (
    internalAgents: InternalAgent[],
    costIndex: number,
  ): { classified: CitizenAgent[]; tightThreshold: number } => {
    const costMult = costIndex / 100;
    const tightThreshold = 3.0 * BASE_MONTHLY_EXPENSE * costMult;
    const creditorThreshold = 1.8 * INITIAL_CASH * costMult;

    const classified: CitizenAgent[] = internalAgents.map((a, id) => {
      const netWorth = a.cash - a.debt;
      let status: AgentStatus;
      if (netWorth < 0 || a.debt > a.cash) {
        status = 'underwater';
      } else if (a.cash < tightThreshold) {
        status = 'tight';
      } else if (a.debt === 0 && netWorth >= creditorThreshold) {
        status = 'creditor';
      } else {
        status = 'solvent';
      }
      return {
        id,
        status,
        // Deflate to real Year-0 purchasing power so Credit-Money and Lotus are apples-to-apples
        netWorth: round2(netWorth / costMult),
        debt: round2(a.debt / costMult),
        cash: round2(a.cash / costMult),
        netMonthlyInterest: round2(
          (a.lastMonthlyInterestEarned - a.lastMonthlyInterestPaid) / costMult,
        ),
      };
    });

    return { classified, tightThreshold };
  };

  const { classified: agents, tightThreshold } = classifyAgents(fiatAgents, realCostIndex);
  const { classified: classifiedLotusAgents, tightThreshold: lotusTightThreshold } =
    classifyAgents(lotusAgents, lotusCostIndex);

  const buildMayaLedger = (
    agent: InternalAgent,
    monthlyInterest: number,
    monthlyInterestEarned: number,
    tightLimit: number,
    costIndex: number,
  ): MayaLedger => {
    const costMult = costIndex / 100;
    const netWorth = agent.cash - agent.debt;
    const status: MayaStatus =
      netWorth < 0 || agent.debt > agent.cash
        ? 'underwater'
        : agent.cash < tightLimit
          ? 'tight'
          : 'solvent';

    const realPaid = monthlyInterest / costMult;
    const realEarned = monthlyInterestEarned / costMult;
    return {
      cash: round2(agent.cash / costMult),
      debt: round2(agent.debt / costMult),
      monthlyInterest: round2(realPaid),
      monthlyInterestEarned: round2(realEarned),
      netMonthlyInterest: round2(realEarned - realPaid),
      netWorth: round2(netWorth / costMult),
      status,
    };
  };

  const maya = buildMayaLedger(
    fiatAgents[0],
    mayaMonthlyInterest,
    mayaMonthlyInterestEarned,
    tightThreshold,
    realCostIndex,
  );
  const lotusMaya = buildMayaLedger(
    lotusAgents[0],
    lotusMayaMonthlyInterest,
    lotusMayaMonthlyInterestEarned,
    lotusTightThreshold,
    lotusCostIndex,
  );

  const fiatNetWorths = fiatAgents.map((a) => a.cash - a.debt);
  const lotusNetWorths = lotusAgents.map((a) => a.cash - a.debt);

  const finalFiatNet = sumNetMoney(fiatAgents);
  const finalLotusNet = sumNetMoney(lotusAgents);
  const expectedFiatNet =
    initialNetMoney +
    fiatAcc.externalInjections -
    fiatAcc.bankRetainedInterest -
    fiatAcc.capitalizedInterest +
    fiatAcc.defaultNetAdjustment;
  const expectedLotusNet =
    initialNetMoney +
    lotusAcc.externalInjections -
    lotusAcc.bankRetainedInterest -
    lotusAcc.capitalizedInterest +
    lotusAcc.defaultNetAdjustment;

  return {
    params,
    steps: totalSteps,
    history,
    latest: history[history.length - 1],
    maya,
    lotusMaya,
    agents,
    lotusAgents: classifiedLotusAgents,
    lorenz: lorenzCurve(fiatNetWorths, 20),
    lotusLorenz: lorenzCurve(lotusNetWorths, 20),
    accounting: {
      fiat: {
        initialNetMoney,
        finalNetMoney: finalFiatNet,
        externalInjections: fiatAcc.externalInjections,
        bankRetainedInterest: fiatAcc.bankRetainedInterest,
        capitalizedInterest: fiatAcc.capitalizedInterest,
        defaultNetAdjustment: fiatAcc.defaultNetAdjustment,
        residual: finalFiatNet - expectedFiatNet,
      },
      lotus: {
        initialNetMoney,
        finalNetMoney: finalLotusNet,
        externalInjections: lotusAcc.externalInjections,
        bankRetainedInterest: lotusAcc.bankRetainedInterest,
        capitalizedInterest: lotusAcc.capitalizedInterest,
        defaultNetAdjustment: lotusAcc.defaultNetAdjustment,
        residual: finalLotusNet - expectedLotusNet,
      },
    },
  };
}
