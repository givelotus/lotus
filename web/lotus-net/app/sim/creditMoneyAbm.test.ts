import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CREDIT_MONEY_PRESETS,
  CREDIT_MONEY_PRIORS,
  DEFAULT_CREDIT_MONEY_PARAMS,
  runCreditMoneySim,
  type CreditMoneyParams,
} from './creditMoneyAbm.ts';
import {
  EMPIRICAL_CREDIT_MONEY_DATASETS,
} from '../data/empiricalBenchmarks.ts';

const FAIR_CONTROL_BASE: CreditMoneyParams = {
  interestRate: 0,
  growthRate: 2.0,
  govDeficitRate: 0,
  bankerSpendBackRate: 100,
  policyLagMonths: 0,
  householdCount: 400,
  seed: 2026,
};

describe('Credit-Money ABM', () => {
  it('1. is bit-identical and deterministic across runs and documents parameter priors', () => {
    const run1 = runCreditMoneySim(DEFAULT_CREDIT_MONEY_PARAMS, 120);
    const run2 = runCreditMoneySim(DEFAULT_CREDIT_MONEY_PARAMS, 120);

    assert.deepStrictEqual(run1, run2);
    assert.equal(run1.history.length, 121);
    assert.equal(run1.latest.month, 120);
    assert.equal(run1.agents.length, 400);
    assert.equal(run1.lotusAgents.length, 400);
    assert.ok(
      Number.isFinite(run1.lotusMaya.monthlyInterest) && run1.lotusMaya.monthlyInterest >= 0,
    );
    assert.equal(run1.lorenz[0].p, 0);
    assert.equal(run1.lorenz[run1.lorenz.length - 1].p, 1);
    assert.equal(run1.lotusLorenz[0].p, 0);
    assert.equal(run1.lotusLorenz[run1.lotusLorenz.length - 1].p, 1);
    assert.ok(['solvent', 'tight', 'underwater'].includes(run1.maya.status));

    assert.ok(CREDIT_MONEY_PRIORS.length >= 8, 'Expected documented parameter priors table');
    for (const prior of CREDIT_MONEY_PRIORS) {
      assert.ok(['consensus', 'literature', 'judgement'].includes(prior.source));
      assert.ok(prior.name.length > 0 && prior.note.length > 0);
    }
  });

  it('2. conserves closed-loop money accounting across all presets and fair-control baseline', () => {
    // Fair control (interestRate = 0, govDeficitRate = 0, policyLagMonths = 0, bankerSpendBackRate = 100)
    // Both sides share identical neutral base-money injections, zero bank retention, zero capitalized interest
    const fairControl = runCreditMoneySim(
      {
        ...FAIR_CONTROL_BASE,
        growthRate: 0,
      },
      120,
    );
    assert.ok(
      Math.abs(
        fairControl.accounting.fiat.externalInjections -
          fairControl.accounting.lotus.externalInjections,
      ) < 1e-6,
      'Expected identical base-money externalInjections on both sides in 0/0/0/100 fair control',
    );
    assert.equal(fairControl.accounting.fiat.bankRetainedInterest, 0);
    assert.equal(fairControl.accounting.fiat.capitalizedInterest, 0);
    assert.equal(fairControl.accounting.lotus.bankRetainedInterest, 0);
    assert.equal(fairControl.accounting.lotus.capitalizedInterest, 0);
    assert.ok(
      Math.abs(fairControl.accounting.fiat.residual) < 1e-6,
      `Expected fair-control fiat accounting residual < 1e-6, got ${fairControl.accounting.fiat.residual}`,
    );
    assert.ok(
      Math.abs(fairControl.accounting.lotus.residual) < 1e-6,
      `Expected fair-control lotus accounting residual < 1e-6, got ${fairControl.accounting.lotus.residual}`,
    );

    // Double-entry conservation holds for both Fiat and Lotus under every preset
    for (const preset of Object.values(CREDIT_MONEY_PRESETS)) {
      const snap = runCreditMoneySim(preset.params, 120);
      assert.ok(
        Math.abs(snap.accounting.fiat.residual) < 1e-6,
        `[${preset.id}] Fiat accounting residual ${snap.accounting.fiat.residual} >= 1e-6`,
      );
      assert.ok(
        Math.abs(snap.accounting.lotus.residual) < 1e-6,
        `[${preset.id}] Lotus accounting residual ${snap.accounting.lotus.residual} >= 1e-6`,
      );
      assert.equal(
        snap.accounting.lotus.bankRetainedInterest,
        0,
        `[${preset.id}] Lotus should have 0 bank-retained interest (P2P credit recycles 100% to savers)`,
      );
      assert.ok(
        snap.accounting.lotus.capitalizedInterest >= 0,
        `[${preset.id}] Lotus capitalized private-credit interest should be non-negative`,
      );
    }
  });

  it('3. fair-control parity: at 0/0/0/100, Fiat and Lotus converge across growthRate = 0, 2, 6 and multiple seeds', () => {
    const growthRates = [0, 2, 6];
    const seeds = [42, 101, 777, 2026, 9001];

    for (const growthRate of growthRates) {
      for (const seed of seeds) {
        const snap = runCreditMoneySim({ ...FAIR_CONTROL_BASE, growthRate, seed }, 120);
        const { latest } = snap;
        const uwDiff = Math.abs(latest.underwaterPct - latest.lotus.underwaterPct);
        const ppDiff = Math.abs(latest.purchasingPower - latest.lotus.purchasingPower);
        const giniDiff = Math.abs(latest.gini - latest.lotus.gini);
        const ampDiff = Math.abs(latest.cycleAmplitude - latest.lotus.cycleAmplitude);

        assert.ok(
          uwDiff <= 1.0,
          `[g=${growthRate}, seed ${seed}] Fair-control underwaterPct gap too large: Fiat ${latest.underwaterPct}% vs Lotus ${latest.lotus.underwaterPct}%`,
        );
        assert.ok(
          ppDiff <= 1.0,
          `[g=${growthRate}, seed ${seed}] Fair-control purchasingPower gap too large: Fiat ${latest.purchasingPower} vs Lotus ${latest.lotus.purchasingPower}`,
        );
        assert.ok(
          giniDiff <= 0.01,
          `[g=${growthRate}, seed ${seed}] Fair-control gini gap too large: Fiat ${latest.gini} vs Lotus ${latest.lotus.gini}`,
        );
        assert.equal(
          ampDiff,
          0,
          `[g=${growthRate}, seed ${seed}] Expected identical cycleAmplitude at policyLagMonths=0, got diff ${ampDiff}`,
        );
      }
    }
  });

  it('4. monotonicity: higher interestRate, higher govDeficitRate, lower bankerSpendBackRate, and higher policyLagMonths move outcomes in the expected direction', () => {
    // 4a. Raising interestRate monotonically increases underwaterPct relative to 0% control
    const rates = [0, 4, 8, 12];
    const rateRuns = rates.map((interestRate) =>
      runCreditMoneySim({ ...FAIR_CONTROL_BASE, interestRate }, 120).latest,
    );
    for (let i = 1; i < rateRuns.length; i += 1) {
      assert.ok(
        rateRuns[i].underwaterPct > rateRuns[i - 1].underwaterPct,
        `Expected underwaterPct to rise with interestRate (${rates[i - 1]}% -> ${rates[i]}%): ${rateRuns[i - 1].underwaterPct}% -> ${rateRuns[i].underwaterPct}%`,
      );
    }

    // 4b. Raising govDeficitRate monotonically erodes purchasingPower
    const deficits = [0, 15, 35];
    const deficitRuns = deficits.map((govDeficitRate) =>
      runCreditMoneySim({ ...FAIR_CONTROL_BASE, govDeficitRate }, 120).latest,
    );
    for (let i = 1; i < deficitRuns.length; i += 1) {
      assert.ok(
        deficitRuns[i].purchasingPower < deficitRuns[i - 1].purchasingPower,
        `Expected purchasingPower to fall with govDeficitRate (${deficits[i - 1]}% -> ${deficits[i]}%): ${deficitRuns[i - 1].purchasingPower} -> ${deficitRuns[i].purchasingPower}`,
      );
    }

    // 4c. Two Bad Choices tradeoff under positive interest: higher deficit lowers purchasingPower
    //     while lower deficit raises underwaterPct and defaultRatePct
    const lowDef = runCreditMoneySim(
      { ...DEFAULT_CREDIT_MONEY_PARAMS, interestRate: 7.5, govDeficitRate: 4 },
      120,
    ).latest;
    const highDef = runCreditMoneySim(
      { ...DEFAULT_CREDIT_MONEY_PARAMS, interestRate: 7.5, govDeficitRate: 40 },
      120,
    ).latest;
    assert.ok(highDef.purchasingPower < lowDef.purchasingPower);
    assert.ok(lowDef.underwaterPct > highDef.underwaterPct);
    assert.ok(lowDef.defaultRatePct > highDef.defaultRatePct);

    // 4d. Lowering bankerSpendBackRate under positive interest worsens underwaterPct
    const sb100 = runCreditMoneySim(
      { ...FAIR_CONTROL_BASE, interestRate: 6.0, bankerSpendBackRate: 100 },
      120,
    ).latest;
    const sb50 = runCreditMoneySim(
      { ...FAIR_CONTROL_BASE, interestRate: 6.0, bankerSpendBackRate: 50 },
      120,
    ).latest;
    const sb0 = runCreditMoneySim(
      { ...FAIR_CONTROL_BASE, interestRate: 6.0, bankerSpendBackRate: 0 },
      120,
    ).latest;
    assert.ok(
      sb0.underwaterPct > sb50.underwaterPct && sb50.underwaterPct > sb100.underwaterPct,
      `Expected lower bankerSpendBackRate to worsen underwaterPct (100%:${sb100.underwaterPct}% < 50%:${sb50.underwaterPct}% < 0%:${sb0.underwaterPct}%)`,
    );

    // 4e. Raising policyLagMonths increases cycleAmplitude relative to Lotus (0 lag)
    const lag0 = runCreditMoneySim({ ...DEFAULT_CREDIT_MONEY_PARAMS, policyLagMonths: 0 }, 120).latest;
    const lag6 = runCreditMoneySim({ ...DEFAULT_CREDIT_MONEY_PARAMS, policyLagMonths: 6 }, 120).latest;
    const lag15 = runCreditMoneySim({ ...DEFAULT_CREDIT_MONEY_PARAMS, policyLagMonths: 15 }, 120).latest;
    assert.ok(
      lag15.cycleAmplitude > lag6.cycleAmplitude && lag6.cycleAmplitude > lag0.cycleAmplitude,
      `Expected cycleAmplitude to rise with policyLagMonths (0:${lag0.cycleAmplitude} < 6:${lag6.cycleAmplitude} < 15:${lag15.cycleAmplitude})`,
    );
    assert.ok(lag15.cycleAmplitude > lag15.lotus.cycleAmplitude);
  });

  it('5. multi-seed ensemble range checks for current_2026 baseline', () => {
    const seeds = [11, 42, 101, 314, 777, 1337, 2026, 9001];
    let fiatUwSum = 0;
    let lotusUwSum = 0;
    let fiatPpSum = 0;
    let lotusPpSum = 0;
    let realCostSum = 0;
    let cpiSum = 0;

    for (const seed of seeds) {
      const { latest } = runCreditMoneySim(
        { ...CREDIT_MONEY_PRESETS.current_2026.params, seed },
        120,
      );
      fiatUwSum += latest.underwaterPct;
      lotusUwSum += latest.lotus.underwaterPct;
      fiatPpSum += latest.purchasingPower;
      lotusPpSum += latest.lotus.purchasingPower;
      realCostSum += latest.realCostIndex;
      cpiSum += latest.cpiReported;
    }

    const avgFiatUw = fiatUwSum / seeds.length;
    const avgLotusUw = lotusUwSum / seeds.length;
    const avgFiatPp = fiatPpSum / seeds.length;
    const avgLotusPp = lotusPpSum / seeds.length;
    const avgRealCost = realCostSum / seeds.length;
    const avgCpi = cpiSum / seeds.length;

    assert.ok(
      avgRealCost >= avgCpi,
      `Expected ensemble realCostIndex (${avgRealCost.toFixed(1)}) >= cpiReported (${avgCpi.toFixed(1)})`,
    );
    assert.ok(
      avgLotusUw < avgFiatUw,
      `Expected ensemble Lotus underwaterPct (${avgLotusUw.toFixed(1)}%) < Fiat (${avgFiatUw.toFixed(1)}%)`,
    );
    assert.ok(
      avgLotusPp > avgFiatPp,
      `Expected ensemble Lotus purchasingPower (${avgLotusPp.toFixed(1)}) > Fiat (${avgFiatPp.toFixed(1)})`,
    );
    assert.ok(
      avgFiatUw >= 25 && avgFiatUw <= 65,
      `Expected multi-seed current_2026 Fiat underwaterPct in [25, 65], got ${avgFiatUw.toFixed(1)}`,
    );
    assert.ok(
      avgLotusUw >= 2 && avgLotusUw <= 20,
      `Expected multi-seed current_2026 Lotus underwaterPct in [2, 20], got ${avgLotusUw.toFixed(1)}`,
    );
    assert.ok(
      avgFiatPp >= 45 && avgFiatPp <= 75,
      `Expected multi-seed current_2026 Fiat purchasingPower in [45, 75], got ${avgFiatPp.toFixed(1)}`,
    );
    assert.ok(
      avgLotusPp >= 82 && avgLotusPp <= 110,
      `Expected multi-seed current_2026 Lotus purchasingPower in [82, 110], got ${avgLotusPp.toFixed(1)}`,
    );
  });

  it('6. scales cleanly across dynamic householdCount (50 to 1,000)', () => {
    for (const count of [50, 1000]) {
      const snap = runCreditMoneySim({ ...DEFAULT_CREDIT_MONEY_PARAMS, householdCount: count }, 60);
      assert.equal(snap.agents.length, count);
      assert.equal(snap.lotusAgents.length, count);
      assert.ok(Number.isFinite(snap.latest.underwaterPct));
      assert.ok(Number.isFinite(snap.latest.lotus.underwaterPct));
      assert.ok(Math.abs(snap.accounting.fiat.residual) < 1e-6);
      assert.ok(Math.abs(snap.accounting.lotus.residual) < 1e-6);
    }
  });

  it('7. P0-1 & P1-1 regressions: Lotus has no debt-pressure drag, and higher rates cool fiat inflation', () => {
    // P0-1: Lotus PP rises over 30yr at 2% real growth and stays well above 65 at 0% growth
    const base360 = runCreditMoneySim(CREDIT_MONEY_PRESETS.current_2026.params, 360).latest;
    assert.ok(
      base360.lotus.purchasingPower > 120,
      `Expected Lotus M360 PP > 120 at 2% growth, got ${base360.lotus.purchasingPower}`,
    );
    const zeroGrowth360 = runCreditMoneySim(
      { ...CREDIT_MONEY_PRESETS.current_2026.params, growthRate: 0 },
      360,
    ).latest;
    assert.ok(
      zeroGrowth360.lotus.purchasingPower > 65,
      `Expected Lotus M360 PP > 65 at 0% growth (no phantom debt pressure), got ${zeroGrowth360.lotus.purchasingPower}`,
    );

    // P1-1: Raising positive interestRate cools inflation and preserves Fiat PP at equal deficit
    const coolingRates = [0, 5.5, 10, 14];
    const coolingRuns120 = coolingRates.map((interestRate) =>
      runCreditMoneySim({ ...DEFAULT_CREDIT_MONEY_PARAMS, interestRate }, 120).latest,
    );
    for (let i = 1; i < coolingRuns120.length; i += 1) {
      assert.ok(
        coolingRuns120[i].purchasingPower > coolingRuns120[i - 1].purchasingPower,
        `Expected higher interestRate (${coolingRates[i - 1]}% -> ${coolingRates[i]}%) to cool inflation and raise Fiat PP: ${coolingRuns120[i - 1].purchasingPower} -> ${coolingRuns120[i].purchasingPower}`,
      );
      assert.equal(
        coolingRuns120[i].lotus.purchasingPower,
        coolingRuns120[0].lotus.purchasingPower,
        'Expected Lotus purchasingPower to remain invariant to fiat interestRate slider',
      );
    }

    // P2-1: High productivity growth does not pin PP at 200%
    const highGrowth360 = runCreditMoneySim(
      { ...FAIR_CONTROL_BASE, growthRate: 6 },
      360,
    ).latest;
    assert.ok(
      highGrowth360.lotus.purchasingPower > 250,
      `Expected high-growth M360 PP > 250 (no artificial 50 costIndex floor), got ${highGrowth360.lotus.purchasingPower}`,
    );
    assert.equal(highGrowth360.defaultRatePct, highGrowth360.lotus.defaultRatePct);
    assert.equal(highGrowth360.realCostIndex, highGrowth360.lotus.realCostIndex);
  });

  it('8. P2-4 regression: Maya tracks a representative median household across householdCount (50..1,000)', () => {
    for (const count of [50, 400, 1000]) {
      const snap = runCreditMoneySim(
        { ...DEFAULT_CREDIT_MONEY_PARAMS, householdCount: count },
        120,
      );
      const fiatRank = snap.agents.filter((a) => a.netWorth > snap.maya.netWorth).length + 1;
      const lotusRank =
        snap.lotusAgents.filter((a) => a.netWorth > snap.lotusMaya.netWorth).length + 1;
      const fiatPctile = fiatRank / count;
      const lotusPctile = lotusRank / count;
      assert.ok(
        fiatPctile >= 0.25 && fiatPctile <= 0.85,
        `[N=${count}] Expected Fiat Maya rank percentile in [0.25, 0.85], got ${fiatPctile.toFixed(2)} (nw=${snap.maya.netWorth})`,
      );
      assert.ok(
        lotusPctile >= 0.25 && lotusPctile <= 0.85,
        `[N=${count}] Expected Lotus Maya rank percentile in [0.25, 0.85], got ${lotusPctile.toFixed(2)} (nw=${snap.lotusMaya.netWorth})`,
      );
      assert.ok(
        snap.lotusMaya.netWorth > snap.maya.netWorth,
        `[N=${count}] Expected Lotus Maya (${snap.lotusMaya.netWorth}) > Fiat Maya (${snap.maya.netWorth}) in current_2026`,
      );
      assert.ok(Math.abs(snap.accounting.fiat.residual) < 1e-6);
      assert.ok(Math.abs(snap.accounting.lotus.residual) < 1e-6);
    }

    // Fair-control parity still holds for Maya at 0/0/0/100
    const fair = runCreditMoneySim(FAIR_CONTROL_BASE, 120);
    assert.equal(fair.maya.netWorth, fair.lotusMaya.netWorth);
    assert.equal(fair.maya.cash, fair.lotusMaya.cash);
    assert.equal(fair.maya.debt, fair.lotusMaya.debt);
  });

  it('9. empirical historical replays (7 countries incl. out-of-sample DE/UK/AR) track FRED/OECD PP and WID.world bounds, with fair matched Lotus start + optional monopoly toggle', () => {
    for (const [id, ds] of Object.entries(EMPIRICAL_CREDIT_MONEY_DATASETS)) {
      const preset = CREDIT_MONEY_PRESETS[id as keyof typeof CREDIT_MONEY_PRESETS];
      assert.ok(preset, `missing preset for empirical dataset ${id}`);
      const snap = runCreditMoneySim(preset.params, ds.dataMonths);
      const l = snap.latest;
      const m0 = snap.history[0]!;

      // Fair A/B counterfactual by default: Lotus starts from the exact same empirical wealth brackets as Fiat
      assert.equal(
        m0.lotus.top10SharePct,
        m0.top10SharePct,
        `[${id}] expected default Lotus M0 Top 10% (${m0.lotus.top10SharePct}) === Fiat M0 (${m0.top10SharePct})`,
      );
      assert.ok(
        l.lotus.gini < l.gini,
        `[${id}] expected Lotus Gini (${l.lotus.gini}) < Fiat Gini (${l.gini}) at end of historical replay`,
      );

      // Exact closed-loop money accounting even under 125x historical CPI
      assert.ok(
        Math.abs(snap.accounting.fiat.residual) < 1e-6,
        `[${id}] expected fiat accounting residual < 1e-6, got ${snap.accounting.fiat.residual}`,
      );

      // Purchasing power tracks official FRED/OECD/INDEC CPI within +/-15 points across all 7 countries
      const targetPp = ds.actualPurchasingPowerMonthly[ds.actualPurchasingPowerMonthly.length - 1]!;
      assert.ok(
        Math.abs(l.purchasingPower - targetPp) <= 15,
        `[${id}] expected purchasingPower (${l.purchasingPower}) within +/-15 of actual (${targetPp})`,
      );

      // Strict Lorenz bounds across all 7 countries (incl. out-of-sample DE, UK, AR):
      // Top 10% within +/-11pp, Top 1% within +/-10pp, Gini within +/-0.13 of WID.world / Fed DFA
      const widGini = ds.lorenzGiniEnd!;
      assert.ok(
        Math.abs(l.gini - widGini) <= 0.13,
        `[${id}] expected Gini (${l.gini}) within +/-0.13 of WID.world (${widGini})`,
      );
      const lastQ = ds.actualLorenzQuarterly![ds.actualLorenzQuarterly!.length - 1]!;
      const widTop10 = 100 - lastQ[1]!;
      const widTop1 = 100 - lastQ[2]!;
      assert.ok(
        Math.abs(l.top10SharePct - widTop10) <= 11,
        `[${id}] expected Top 10% (${l.top10SharePct}%) within +/-11pp of WID.world (${widTop10.toFixed(1)}%)`,
      );
      assert.ok(
        Math.abs(l.top1SharePct - widTop1) <= 10,
        `[${id}] expected Top 1% (${l.top1SharePct}%) within +/-10pp of WID.world (${widTop1.toFixed(1)}%)`,
      );
    }

    // Optional genesis monopoly stress test still starts Lotus at 100% single-holder monopoly and unwinds organically
    const mono = runCreditMoneySim(
      { ...CREDIT_MONEY_PRESETS.us_1995_2025.params, lotusGenesisMonopoly: true },
      360,
    );
    assert.equal(mono.history[0]!.lotus.top1SharePct, 100);
    assert.ok(
      mono.latest.lotus.top1SharePct < 45,
      `expected Lotus monopoly to organically decentralize (<45% Top 1% after 30yr), got ${mono.latest.lotus.top1SharePct}%`,
    );
  });

  it('10. tour calibration regression (us_1995_2025, N=200): Lotus Top 10% stabilizes in 50–57% and Fiat Long-Term Planners drops under cumulative PP erosion', () => {
    const snap = runCreditMoneySim(
      { ...CREDIT_MONEY_PRESETS.us_1995_2025.params, householdCount: 200 },
      360,
    );
    const y0 = snap.history[0]!;
    const y30 = snap.latest;

    // Year 0 parity
    assert.equal(y0.top10SharePct, y0.lotus.top10SharePct);
    assert.equal(y0.longHorizonPct, y0.lotus.longHorizonPct);
    assert.equal(y0.purchasingPower, 100);
    assert.equal(y0.lotus.purchasingPower, 100);

    // Year 30 Credit-Money: ~47% PP, Top 10% 65–68%, Top 1% rises above 1995 start (29–38%) and exceeds Lotus, Long-Term Planners drops strictly below Year 0 (32–44%)
    assert.ok(
      y30.top10SharePct >= 64.5 && y30.top10SharePct <= 68.5,
      `expected Fiat Y30 Top 10% in [64.5, 68.5], got ${y30.top10SharePct}%`,
    );
    assert.ok(
      y30.top1SharePct > y0.top1SharePct &&
        y30.top1SharePct >= 29 &&
        y30.top1SharePct <= 38,
      `expected Fiat Y30 Top 1% in [29, 38] and > Y0 (${y0.top1SharePct}%), got ${y30.top1SharePct}%`,
    );
    assert.ok(
      y30.top1SharePct > y30.lotus.top1SharePct,
      `expected Fiat Y30 Top 1% (${y30.top1SharePct}%) > Lotus Y30 Top 1% (${y30.lotus.top1SharePct}%)`,
    );
    assert.ok(
      y30.longHorizonPct < y0.longHorizonPct &&
        y30.longHorizonPct >= 32 &&
        y30.longHorizonPct <= 44,
      `expected Fiat Y30 longHorizonPct in [32, 44] and < Y0 (${y0.longHorizonPct}%), got ${y30.longHorizonPct}%`,
    );

    // Year 30 Lotus: ~155–165% PP, Top 10% stabilizes/modestly eases in 50–57%, Long-Term Planners climbs (72–85%)
    assert.ok(
      y30.lotus.purchasingPower >= 155 && y30.lotus.purchasingPower <= 165,
      `expected Lotus Y30 purchasingPower in [155, 165], got ${y30.lotus.purchasingPower}`,
    );
    assert.ok(
      y30.lotus.top10SharePct >= 50 && y30.lotus.top10SharePct <= 57,
      `expected Lotus Y30 Top 10% in [50, 57], got ${y30.lotus.top10SharePct}%`,
    );
    assert.ok(
      y30.lotus.longHorizonPct >= 72 && y30.lotus.longHorizonPct <= 85,
      `expected Lotus Y30 longHorizonPct in [72, 85], got ${y30.lotus.longHorizonPct}%`,
    );
  });

  it('11. stimulus_2020 Cantillon & post-data projection regressions: ZIRP+deficit concentrates wealth above Lotus, and empirical 50y projections avoid single-quarter anomalies', () => {
    // 2020 Stimulus / Inflation (1% rate, 38% deficit): financial repression + broad-money
    // creation must concentrate wealth above Lotus at 10y, 30y, and 50y while still showing
    // the Two Bad Choices tradeoff (lower underwaterPct than Volcker, severe PP erosion).
    for (const months of [120, 360, 600]) {
      const snap = runCreditMoneySim(CREDIT_MONEY_PRESETS.stimulus_2020.params, months);
      const l = snap.latest;
      assert.ok(
        l.gini > l.lotus.gini + 0.05,
        `[stimulus_2020 m=${months}] expected Fiat Gini (${l.gini}) > Lotus Gini (${l.lotus.gini}) + 0.05`,
      );
      assert.ok(
        l.top10SharePct > l.lotus.top10SharePct + 5,
        `[stimulus_2020 m=${months}] expected Fiat Top 10% (${l.top10SharePct}%) > Lotus (${l.lotus.top10SharePct}%) + 5pp`,
      );
      assert.ok(Math.abs(snap.accounting.fiat.residual) < 1e-6);
    }

    // Post-data projections (m=600) use historical averages rather than freezing single-quarter anomalies:
    // Japan does not freeze 2020 COVID Q4 (-4.2% GDP) for 20 years; UK/Germany do not freeze 2024 QT dips into deflation.
    const jp50 = runCreditMoneySim(CREDIT_MONEY_PRESETS.japan_1990_2020.params, 600).latest;
    assert.ok(
      jp50.lotus.purchasingPower > 85,
      `expected Japan 50y Lotus PP > 85 (no frozen -4.2% COVID crash), got ${jp50.lotus.purchasingPower}`,
    );
    const ukDataEnd = runCreditMoneySim(
      CREDIT_MONEY_PRESETS.uk_1990_2025.params,
      EMPIRICAL_CREDIT_MONEY_DATASETS.uk_1990_2025!.dataMonths,
    ).latest;
    const uk50 = runCreditMoneySim(CREDIT_MONEY_PRESETS.uk_1990_2025.params, 600).latest;
    assert.ok(
      uk50.purchasingPower < ukDataEnd.purchasingPower,
      `expected UK 50y Fiat PP (${uk50.purchasingPower}) < end-of-data PP (${ukDataEnd.purchasingPower})`,
    );
    const deDataEnd = runCreditMoneySim(
      CREDIT_MONEY_PRESETS.germany_1995_2025.params,
      EMPIRICAL_CREDIT_MONEY_DATASETS.germany_1995_2025!.dataMonths,
    ).latest;
    const de50 = runCreditMoneySim(CREDIT_MONEY_PRESETS.germany_1995_2025.params, 600).latest;
    assert.ok(
      de50.purchasingPower < deDataEnd.purchasingPower,
      `expected Germany 50y Fiat PP (${de50.purchasingPower}) < end-of-data PP (${deDataEnd.purchasingPower})`,
    );
  });
});
