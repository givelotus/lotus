import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CREDIT_MONEY_PRESETS,
  DEFAULT_CREDIT_MONEY_PARAMS,
  runCreditMoneySim,
} from './creditMoneyAbm.ts';

describe('Credit-Money ABM', () => {
  it('1. is bit-identical and deterministic across runs at t = 120', () => {
    const run1 = runCreditMoneySim(DEFAULT_CREDIT_MONEY_PARAMS, 120);
    const run2 = runCreditMoneySim(DEFAULT_CREDIT_MONEY_PARAMS, 120);

    assert.deepStrictEqual(run1, run2);
    assert.equal(run1.history.length, 121);
    assert.equal(run1.latest.month, 120);
    assert.equal(run1.agents.length, 400);
    assert.equal(run1.lotusAgents.length, 400);
    assert.equal(run1.lotusMaya.debt, 0);
    assert.equal(run1.lotusMaya.monthlyInterest, 0);
    assert.equal(run1.lorenz[0].p, 0);
    assert.equal(run1.lorenz[run1.lorenz.length - 1].p, 1);
    assert.equal(run1.lotusLorenz[0].p, 0);
    assert.equal(run1.lotusLorenz[run1.lotusLorenz.length - 1].p, 1);
    assert.ok(['solvent', 'tight', 'underwater'].includes(run1.maya.status));
  });

  it('2. pushes >= 55% of households underwater by t = 120 under current_2026 AND banker_100 (100% spend-back)', () => {
    const current = runCreditMoneySim(CREDIT_MONEY_PRESETS.current_2026.params, 120);
    const banker100 = runCreditMoneySim(CREDIT_MONEY_PRESETS.banker_100.params, 120);

    assert.ok(
      current.latest.underwaterPct >= 55,
      `Expected current_2026 underwaterPct >= 55, got ${current.latest.underwaterPct}`,
    );
    assert.ok(
      banker100.latest.underwaterPct >= 55,
      `Expected banker_100 underwaterPct >= 55, got ${banker100.latest.underwaterPct}`,
    );
  });

  it('3. exhibits the Two Bad Choices trap: higher govDeficitRate erodes purchasingPower while lower govDeficitRate raises underwaterPct and defaultRatePct', () => {
    const lowDeficit = runCreditMoneySim(
      {
        ...DEFAULT_CREDIT_MONEY_PARAMS,
        interestRate: 7.5,
        govDeficitRate: 4,
      },
      120,
    );
    const highDeficit = runCreditMoneySim(
      {
        ...DEFAULT_CREDIT_MONEY_PARAMS,
        interestRate: 7.5,
        govDeficitRate: 40,
      },
      120,
    );

    assert.ok(
      highDeficit.latest.purchasingPower < lowDeficit.latest.purchasingPower,
      `Expected higher deficit to lower purchasingPower (${highDeficit.latest.purchasingPower} < ${lowDeficit.latest.purchasingPower})`,
    );
    assert.ok(
      lowDeficit.latest.underwaterPct > highDeficit.latest.underwaterPct,
      `Expected lower deficit to raise underwaterPct (${lowDeficit.latest.underwaterPct} > ${highDeficit.latest.underwaterPct})`,
    );
    assert.ok(
      lowDeficit.latest.defaultRatePct > highDeficit.latest.defaultRatePct,
      `Expected lower deficit to raise defaultRatePct (${lowDeficit.latest.defaultRatePct} > ${highDeficit.latest.defaultRatePct})`,
    );
  });

  it('4. higher policyLagMonths increases cycleAmplitude relative to lotus.cycleAmplitude', () => {
    const zeroLag = runCreditMoneySim(
      {
        ...DEFAULT_CREDIT_MONEY_PARAMS,
        policyLagMonths: 0,
      },
      120,
    );
    const highLag = runCreditMoneySim(
      {
        ...DEFAULT_CREDIT_MONEY_PARAMS,
        policyLagMonths: 15,
      },
      120,
    );

    const zeroLagRatio = zeroLag.latest.cycleAmplitude / Math.max(0.01, zeroLag.latest.lotus.cycleAmplitude);
    const highLagRatio = highLag.latest.cycleAmplitude / Math.max(0.01, highLag.latest.lotus.cycleAmplitude);

    assert.ok(
      highLag.latest.cycleAmplitude > zeroLag.latest.cycleAmplitude,
      `Expected higher policy lag to increase cycleAmplitude (${highLag.latest.cycleAmplitude} > ${zeroLag.latest.cycleAmplitude})`,
    );
    assert.ok(
      highLagRatio > zeroLagRatio,
      `Expected higher policy lag to increase cycleAmplitude/lotus ratio (${highLagRatio} > ${zeroLagRatio})`,
    );
    assert.ok(
      highLag.latest.cycleAmplitude > highLag.latest.lotus.cycleAmplitude,
      `Expected lagged credit-money cycleAmplitude (${highLag.latest.cycleAmplitude}) > lotus.cycleAmplitude (${highLag.latest.lotus.cycleAmplitude})`,
    );
  });

  it('5. paired Lotus baseline has lower underwaterPct, lower gini, higher longHorizonPct, and stable purchasingPower', () => {
    for (const preset of Object.values(CREDIT_MONEY_PRESETS)) {
      const snap = runCreditMoneySim(preset.params, 120);
      const { latest } = snap;

      assert.ok(
        latest.lotus.underwaterPct < latest.underwaterPct,
        `[${preset.id}] Expected lotus.underwaterPct (${latest.lotus.underwaterPct}) < underwaterPct (${latest.underwaterPct})`,
      );
      assert.ok(
        latest.lotus.gini < latest.gini,
        `[${preset.id}] Expected lotus.gini (${latest.lotus.gini}) < gini (${latest.gini})`,
      );
      assert.ok(
        latest.lotus.longHorizonPct > latest.longHorizonPct,
        `[${preset.id}] Expected lotus.longHorizonPct (${latest.lotus.longHorizonPct}) > longHorizonPct (${latest.longHorizonPct})`,
      );
      assert.ok(
        latest.lotus.purchasingPower >= 95 && latest.lotus.purchasingPower <= 125,
        `[${preset.id}] Expected stable lotus.purchasingPower in [95, 125], got ${latest.lotus.purchasingPower}`,
      );
      assert.ok(
        latest.lotus.purchasingPower > latest.purchasingPower,
        `[${preset.id}] Expected lotus.purchasingPower (${latest.lotus.purchasingPower}) > purchasingPower (${latest.purchasingPower})`,
      );
      assert.ok(
        latest.realCostIndex >= latest.cpiReported,
        `[${preset.id}] Expected realCostIndex (${latest.realCostIndex}) >= cpiReported (${latest.cpiReported})`,
      );
    }
  });

  it('6. scales cleanly across dynamic householdCount (50 to 1,000)', () => {
    for (const count of [50, 1000]) {
      const snap = runCreditMoneySim({ ...DEFAULT_CREDIT_MONEY_PARAMS, householdCount: count }, 60);
      assert.equal(snap.agents.length, count);
      assert.equal(snap.lotusAgents.length, count);
      assert.ok(Number.isFinite(snap.latest.underwaterPct));
      assert.ok(Number.isFinite(snap.latest.lotus.underwaterPct));
    }
  });
});
