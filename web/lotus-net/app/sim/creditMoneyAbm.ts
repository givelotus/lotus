import { giniCoefficient, lorenzCurve, mulberry32, randNormal } from './prng.ts';

export type CreditMoneyPresetId =
  | 'current_2026'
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
}

export interface MayaLedger {
  cash: number;
  debt: number;
  monthlyInterest: number;
  netWorth: number;
  status: MayaStatus;
}

export interface LotusBaselineTick {
  underwaterPct: number;
  gini: number;
  purchasingPower: number;
  longHorizonPct: number;
  cycleAmplitude: number;
}

export interface CreditMoneyTick {
  month: number;
  underwaterPct: number;
  top10SharePct: number;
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
}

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
  banker_100: {
    id: 'banker_100',
    label: '100% Banker Spend-Back Stress Test',
    description: 'Even when banks spend 100% of interest income back into circulation, compounding and shocks still push a majority into net debt.',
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
    interestRate: clamp(merged.interestRate, -15, 15),
    growthRate: clamp(merged.growthRate, -2, 6),
    govDeficitRate: clamp(merged.govDeficitRate, 0, 45),
    bankerSpendBackRate: clamp(merged.bankerSpendBackRate, 0, 100),
    policyLagMonths: clamp(Math.round(merged.policyLagMonths), 0, 18),
    householdCount: clamp(Math.round(merged.householdCount ?? HOUSEHOLD_COUNT), 50, 1000),
    seed: Math.trunc(merged.seed),
  };
}

function computeWealthShares(netWorths: number[]): {
  top10SharePct: number;
  bottom60SharePct: number;
} {
  const n = netWorths.length;
  const sorted = netWorths.map((v) => (v > 0 ? v : 0)).sort((a, b) => a - b);
  let total = 0;
  for (let i = 0; i < n; i += 1) {
    total += sorted[i];
  }
  if (total <= 0) {
    return { top10SharePct: 0, bottom60SharePct: 0 };
  }

  const bottomCount = Math.floor(n * 0.6);
  const topStart = Math.floor(n * 0.9);

  let bottomSum = 0;
  for (let i = 0; i < bottomCount; i += 1) {
    bottomSum += sorted[i];
  }

  let topSum = 0;
  for (let i = topStart; i < n; i += 1) {
    topSum += sorted[i];
  }

  return {
    top10SharePct: (topSum / total) * 100,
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

interface InternalAgent {
  cash: number;
  debt: number;
  assets: number;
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
  const fiatAgents: InternalAgent[] = Array.from({ length: N }, () => ({
    cash: INITIAL_CASH,
    debt: INITIAL_DEBT,
    assets: INITIAL_ASSETS,
  }));

  // Paired Lotus debt-free energy-anchored cash households
  const lotusAgents: InternalAgent[] = Array.from({ length: N }, () => ({
    cash: INITIAL_CASH,
    debt: INITIAL_DEBT,
    assets: INITIAL_ASSETS,
  }));

  let realCostIndex = 100;
  let cpiReported = 100;
  let lotusCostIndex = 100;
  let lotusWageIndex = 100;

  let fiatCycleGap = 0;
  let lotusCycleGap = 0;
  const fiatGapHistory: number[] = [0];
  const lotusGapHistory: number[] = [0];

  const monthlyDefaultCounts: number[] = [];
  let mayaMonthlyInterest = 0;

  const history: CreditMoneyTick[] = [];

  const recordTick = (month: number, annualizedInflation: number): CreditMoneyTick => {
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

    // Planning 7+ years ahead requires a solid liquid buffer and low monetary/cycle uncertainty.
    const fiatBufferReq =
      4.5 * BASE_MONTHLY_EXPENSE * fiatCostMult * (1 + 4.5 * annualizedInflation + 0.025 * fiatAmp);
    const lotusBufferReq = 4.5 * BASE_MONTHLY_EXPENSE * lotusCostMult * (1 + 0.025 * lotusAmp);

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
    const recentWindow = Math.min(12, monthlyDefaultCounts.length);
    let recentDefaults = 0;
    for (let k = monthlyDefaultCounts.length - recentWindow; k < monthlyDefaultCounts.length; k += 1) {
      recentDefaults += monthlyDefaultCounts[k];
    }
    const defaultRatePct =
      recentWindow > 0
        ? (recentDefaults / (N * recentWindow)) * 12 * 100
        : 0;

    const tick: CreditMoneyTick = {
      month,
      underwaterPct: round2((fiatUnderwater / N) * 100),
      top10SharePct: round2(shares.top10SharePct),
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
        gini: round4(giniCoefficient(lotusNetWorths)),
        purchasingPower: round2((100 / lotusCostIndex) * 100),
        longHorizonPct: round2((lotusLongHorizon / N) * 100),
        cycleAmplitude: round2(lotusAmp),
      },
    };
    return tick;
  };

  history.push(recordTick(0, 0));

  const monthlyGrowth = params.growthRate / 100 / 12;
  const baseAnnualRate = params.interestRate / 100;
  const deficitFrac = params.govDeficitRate / 100;
  const spendBackFrac = params.bankerSpendBackRate / 100;
  const lag = params.policyLagMonths;

  for (let m = 1; m <= totalSteps; m += 1) {
    // 1. Shared PRNG shocks for this month (identical across Credit-Money and Lotus)
    const macroShock = randNormal(rng, 0, 0.011);
    const incomeShocks = new Float64Array(N);
    const expenseTriggers = new Float64Array(N);
    const expenseMagnitudes = new Float64Array(N);
    const tradePartners = new Int32Array(N);

    for (let i = 0; i < N; i += 1) {
      incomeShocks[i] = randNormal(rng, 0, 0.22);
      expenseTriggers[i] = rng();
      expenseMagnitudes[i] = rng();
      tradePartners[i] = Math.floor(rng() * N);
    }

    // 2. Business cycle with discretionary central-bank policy lag vs. Lotus automatic damping
    const laggedIdx = Math.max(0, fiatGapHistory.length - 1 - lag);
    const laggedGap = fiatGapHistory[laggedIdx];
    const lagGain = lag === 0 ? 0.24 : 0.24 + 0.018 * lag;
    const rawFiatGap =
      0.86 * fiatCycleGap -
      lagGain * laggedGap +
      macroShock * (1 + 0.055 * lag) +
      (lag > 0 ? 0.0022 * lag * Math.sin((2 * Math.PI * m) / (18 + lag * 1.4)) : 0);
    fiatCycleGap = 0.24 * Math.tanh(rawFiatGap / 0.24);
    fiatGapHistory.push(fiatCycleGap);

    // Lotus: 0 policy lag + smooth energy-anchored difficulty damping
    const rawLotusGap = 0.48 * lotusCycleGap + 0.55 * macroShock;
    lotusCycleGap = 0.12 * Math.tanh(rawLotusGap / 0.12);
    lotusGapHistory.push(lotusCycleGap);

    // 3. Monetary expansion, purchasing power erosion, and CPI basket drift
    let totalFiatDebt = 0;
    for (let i = 0; i < N; i += 1) {
      totalFiatDebt += fiatAgents[i].debt;
    }
    const debtToMoneyPressure = clamp(totalFiatDebt / (N * INITIAL_CASH * 50), 0, 0.002);
    const deficitInflationMonthly = Math.max(
      0,
      (deficitFrac * 0.17) / 12 + debtToMoneyPressure - Math.max(0, monthlyGrowth) * 0.35,
    );
    const nirpInflationBoost = baseAnnualRate < 0 ? (-baseAnnualRate * 0.45) / 12 : 0;
    const effectiveMonthlyInflation = Math.max(
      0,
      deficitInflationMonthly + nirpInflationBoost + Math.max(0, fiatCycleGap) * 0.004,
    );

    realCostIndex *= 1 + effectiveMonthlyInflation;
    // CPI basket drift: reported CPI understates true living-cost inflation, worsening with policy lag
    const cpiCaptureRatio = clamp(0.76 - 0.007 * lag - 0.12 * deficitFrac, 0.54, 0.8);
    cpiReported *= 1 + effectiveMonthlyInflation * cpiCaptureRatio;

    // Lotus cost index: debt-free energy-anchored supply keeps purchasing power stable,
    // gently appreciating with real productivity growth (and steady if growth <= 0).
    const lotusMonthlyCostChange = -Math.max(0, monthlyGrowth) * 0.35 + lotusCycleGap * 0.003;
    lotusCostIndex = Math.max(82, lotusCostIndex * (1 + lotusMonthlyCostChange));
    lotusWageIndex *= 1 + monthlyGrowth * 0.65;

    // 4. Credit-Money closed-loop household, banking, and government sector step
    const fiatCostMult = realCostIndex / 100;
    const effectiveAnnualRate = clamp(
      Math.max(0, baseAnnualRate) * 1.45 + 0.02 + Math.max(0, -laggedGap) * 0.03 + effectiveMonthlyInflation * 12 * 0.2,
      0.015,
      0.28,
    );
    const monthlyDepositFeeRate = baseAnnualRate < 0 ? (-baseAnnualRate) / 12 : 0;
    const monthlyLoanRate = effectiveAnnualRate / 12;

    // Government deficit transfer (the only external net nominal liquidity injection;
    // cushions household defaults at the direct cost of purchasing-power erosion)
    const govTransferPerHousehold = deficitFrac * BASE_MONTHLY_INCOME * fiatCostMult * 0.14;

    // Closed-loop spending pool: every dollar spent by households becomes economy revenue,
    // split between labor wages and capital/creditor returns (strict money=debt conservation).
    const baseExpense = BASE_MONTHLY_EXPENSE * fiatCostMult;
    const householdSpend = new Float64Array(N);
    const laborWeights = new Float64Array(N);
    const capitalWeights = new Float64Array(N);
    let totalSpendPool = 0;
    let totalLaborWeight = 0;
    let totalCapitalWeight = 0;

    for (let i = 0; i < N; i += 1) {
      const emergencyExpense =
        expenseTriggers[i] < 0.08
          ? (1.4 + 2.4 * expenseMagnitudes[i]) * baseExpense
          : 0;
      const spend = baseExpense + emergencyExpense;
      householdSpend[i] = spend;
      totalSpendPool += spend;

      const lw = clamp(1 + incomeShocks[i], 0.3, 1.9);
      laborWeights[i] = lw;
      totalLaborWeight += lw;

      const nw = fiatAgents[i].cash - fiatAgents[i].debt;
      const cw = 0.05 + Math.pow(Math.max(0, nw) / (INITIAL_CASH * fiatCostMult) + 0.05, 2.0);
      capitalWeights[i] = cw;
      totalCapitalWeight += cw;
    }

    // Capital/creditor rent share rises with interest rate and real-vs-nominal squeeze;
    // boom-bust cycle modulates total payroll around the closed-loop pool.
    const rentShare = clamp(0.08 + baseAnnualRate * 0.85, 0.08, 0.24);
    const wagePool = totalSpendPool * (1 - rentShare) * (1 + fiatCycleGap * 0.35);
    const capitalPool = totalSpendPool * rentShare;

    let totalBankInterestCollected = 0;
    let defaultsThisMonth = 0;

    for (let i = 0; i < N; i += 1) {
      const a = fiatAgents[i];

      const wage = wagePool * (laborWeights[i] / totalLaborWeight);
      const capitalIncome = capitalPool * (capitalWeights[i] / totalCapitalWeight);

      // Under negative policy rates (NIRP), cash savers pay a carrying drag
      if (monthlyDepositFeeRate > 0 && a.cash > 0) {
        const carryDrag = a.cash * monthlyDepositFeeRate;
        a.cash -= carryDrag;
        totalBankInterestCollected += carryDrag;
      }

      // Debt interest (compounding)
      const interestDue = a.debt * monthlyLoanRate;
      if (i === 0) {
        mayaMonthlyInterest = interestDue;
      }

      // Peer-to-peer discretionary trade
      const discretionary = Math.min(a.cash * 0.03, baseExpense * 0.15);

      a.cash += wage + capitalIncome + govTransferPerHousehold - householdSpend[i] - discretionary;
      fiatAgents[tradePartners[i]].cash += discretionary;

      // Bank interest service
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
        }
      }

      // If cash is negative, borrow from the banking sector (money = debt creation)
      if (a.cash < 0) {
        a.debt += -a.cash;
        a.cash = 0;
      }

      // Pay down principal when holding excess cash above precautionary buffer
      const liquidityBuffer = 2.0 * baseExpense;
      if (a.debt > 0 && a.cash > liquidityBuffer) {
        const paydown = Math.min(a.debt, (a.cash - liquidityBuffer) * 0.45);
        a.cash -= paydown;
        a.debt -= paydown;
      }

      // Solvency / default threshold (scales with nominal cost level)
      const defaultThreshold = 9.0 * BASE_MONTHLY_INCOME * fiatCostMult;
      if (a.debt > defaultThreshold) {
        defaultsThisMonth += 1;
        // Restructuring writes off 30% of unpayable debt; household remains distressed
        a.debt *= 0.7;
        a.cash = Math.min(a.cash, baseExpense * 0.5);
      }

      a.assets = a.cash;
    }

    // Banker spend-back: spendBackFrac of bank interest income re-enters household circulation
    // Even at 100% spend-back, closed-loop money=debt symmetry + shocks + collateralized
    // compounding STILL push 60%+ of households into net debt.
    const bankerSpendBackPool = totalBankInterestCollected * spendBackFrac;
    if (bankerSpendBackPool > 0 && totalCapitalWeight > 0) {
      for (let i = 0; i < N; i += 1) {
        const share = capitalWeights[i] / totalCapitalWeight;
        fiatAgents[i].cash += bankerSpendBackPool * share;
        fiatAgents[i].assets = fiatAgents[i].cash;
      }
    }

    monthlyDefaultCounts.push(defaultsThisMonth);

    // 5. Paired Lotus Debt-Free Energy-Anchored Cash household step
    const lotusCostMult = lotusCostIndex / 100;
    const lotusWageMult = lotusWageIndex / 100;
    const lotusBaseExpense = BASE_MONTHLY_EXPENSE * lotusCostMult;

    for (let i = 0; i < N; i += 1) {
      const a = lotusAgents[i];

      // Exact same idiosyncratic shocks, damped cycle, 0% interest on base money,
      // productivity gains flow directly to households via stable purchasing power.
      const incomeFactor = clamp(1 + incomeShocks[i] * 0.85 + lotusCycleGap * 0.5, 0.35, 1.9);
      const wage = BASE_MONTHLY_INCOME * lotusWageMult * incomeFactor;

      const emergencyExpense =
        expenseTriggers[i] < 0.08
          ? (1.4 + 2.4 * expenseMagnitudes[i]) * lotusBaseExpense
          : 0;

      const discretionary = Math.min(a.cash * 0.03, lotusBaseExpense * 0.15);

      // 0% base monetary interest, no deficit dilution, no Cantillon extraction
      a.cash += wage - lotusBaseExpense - emergencyExpense - discretionary;
      lotusAgents[tradePartners[i]].cash += discretionary;

      // 0%-interest peer/mutual advance if emergency exceeds cash on hand
      if (a.cash < 0) {
        a.debt += -a.cash;
        a.cash = 0;
      }

      // Repay 0%-interest advance smoothly out of surplus without compounding trap
      const liquidityBuffer = 1.5 * lotusBaseExpense;
      if (a.debt > 0 && a.cash > liquidityBuffer) {
        const paydown = Math.min(a.debt, (a.cash - liquidityBuffer) * 0.65);
        a.cash -= paydown;
        a.debt -= paydown;
      }

      a.assets = a.cash;
    }

    const annualizedInflation = effectiveMonthlyInflation * 12;
    history.push(recordTick(m, annualizedInflation));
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
        netWorth: round2(netWorth),
        debt: round2(a.debt),
        cash: round2(a.cash),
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
    tightLimit: number,
  ): MayaLedger => {
    const netWorth = agent.cash - agent.debt;
    const status: MayaStatus =
      netWorth < 0 || agent.debt > agent.cash
        ? 'underwater'
        : agent.cash < tightLimit
          ? 'tight'
          : 'solvent';

    return {
      cash: round2(agent.cash),
      debt: round2(agent.debt),
      monthlyInterest: round2(monthlyInterest),
      netWorth: round2(netWorth),
      status,
    };
  };

  const maya = buildMayaLedger(fiatAgents[0], mayaMonthlyInterest, tightThreshold);
  const lotusMaya = buildMayaLedger(lotusAgents[0], 0, lotusTightThreshold);

  const fiatNetWorths = fiatAgents.map((a) => a.cash - a.debt);
  const lotusNetWorths = lotusAgents.map((a) => a.cash - a.debt);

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
  };
}
