import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  CURRENCY_COMP_PRESETS,
  DEFAULT_CURRENCY_COMP_PARAMS,
  runCurrencyCompSim,
} from './currencyCompetitionAbm.ts';
import type { CurrencyCompSnapshot } from './currencyCompetitionAbm.ts';

describe('currencyCompetitionAbm', () => {
  it('is bit-identical and deterministic at t = 120 for the same parameters', () => {
    const runA: CurrencyCompSnapshot = runCurrencyCompSim(DEFAULT_CURRENCY_COMP_PARAMS, 120);
    const runB: CurrencyCompSnapshot = runCurrencyCompSim(DEFAULT_CURRENCY_COMP_PARAMS, 120);

    assert.equal(runA.history.length, 121);
    assert.deepEqual(runA, runB);
  });

  it('starts at t = 0 with 0% XPI holders (95% USD, 5% BTC, 0% XPI)', () => {
    const sim = runCurrencyCompSim(DEFAULT_CURRENCY_COMP_PARAMS, 120);
    const t0 = sim.history[0]!;

    assert.equal(t0.month, 0);
    assert.equal(t0.usdPaymentSharePct, 95);
    assert.equal(t0.btcPaymentSharePct, 5);
    assert.equal(t0.xpiPaymentSharePct, 0);
    assert.equal(t0.xpiSavingsSharePct, 0);
    assert.equal(t0.merchantXpiPct, 0);
  });

  it('honestly fails to tip under status_quo_fail despite zealous outreach (5% <= xpiPaymentSharePct < 25% and tippingMonth === null)', () => {
    const sim = runCurrencyCompSim(CURRENCY_COMP_PRESETS.status_quo_fail.params, 120);

    assert.ok(
      sim.latest.xpiPaymentSharePct >= 5 && sim.latest.xpiPaymentSharePct < 25,
      `expected XPI enclave in [5%, 25%) under status_quo_fail, got ${sim.latest.xpiPaymentSharePct}%`,
    );
    assert.equal(
      sim.tippingMonth,
      null,
      `expected tippingMonth === null under status_quo_fail, got ${sim.tippingMonth}`,
    );
  });

  it('tips under emerging_crisis and usd_collapse (xpiPaymentSharePct >= 40) while BTC stays savings-heavy', () => {
    const emerging = runCurrencyCompSim(CURRENCY_COMP_PRESETS.emerging_crisis.params, 120);
    const collapse = runCurrencyCompSim(CURRENCY_COMP_PRESETS.usd_collapse.params, 120);

    assert.ok(
      emerging.latest.xpiPaymentSharePct >= 40,
      `expected emerging_crisis xpiPaymentSharePct >= 40, got ${emerging.latest.xpiPaymentSharePct}%`,
    );
    assert.notEqual(emerging.tippingMonth, null);
    assert.ok(
      emerging.latest.btcSavingsSharePct > emerging.latest.btcPaymentSharePct,
      `expected emerging_crisis btcSavingsSharePct (${emerging.latest.btcSavingsSharePct}%) > btcPaymentSharePct (${emerging.latest.btcPaymentSharePct}%)`,
    );

    assert.ok(
      collapse.latest.xpiPaymentSharePct >= 40,
      `expected usd_collapse xpiPaymentSharePct >= 40, got ${collapse.latest.xpiPaymentSharePct}%`,
    );
    assert.notEqual(collapse.tippingMonth, null);
    assert.ok(
      collapse.latest.btcSavingsSharePct > collapse.latest.btcPaymentSharePct,
      `expected usd_collapse btcSavingsSharePct (${collapse.latest.btcSavingsSharePct}%) > btcPaymentSharePct (${collapse.latest.btcPaymentSharePct}%)`,
    );
  });

  it('tracks exactly 400 agents (360 households + 40 merchants) and 3 named neighbors', () => {
    const sim = runCurrencyCompSim(DEFAULT_CURRENCY_COMP_PARAMS, 120);

    assert.equal(sim.agents.length, 400);
    const households = sim.agents.filter((a) => a.role === 'household').length;
    const merchants = sim.agents.filter((a) => a.role === 'merchant').length;
    assert.equal(households, 360);
    assert.equal(merchants, 40);

    assert.ok(sim.neighbors.earlyXpi.name.length > 0);
    assert.ok(sim.neighbors.usdHoldout.name.length > 0);
    assert.ok(sim.neighbors.btcOnly.name.length > 0);
  });

  it('models Granovetter thresholds, belief types, pairwise X -> Y settlement, and expanding participants', () => {
    const emerging = runCurrencyCompSim(CURRENCY_COMP_PRESETS.emerging_crisis.params, 120);
    const fail = runCurrencyCompSim(CURRENCY_COMP_PRESETS.status_quo_fail.params, 120);

    // All three heterogeneous belief types are present with valid Granovetter thresholds
    const beliefs = new Set(emerging.agents.map((a) => a.beliefType));
    assert.ok(beliefs.has('fundamentalist'));
    assert.ok(beliefs.has('price_watcher'));
    assert.ok(beliefs.has('conformist'));
    for (const a of emerging.agents) {
      assert.ok(a.activationThreshold >= 0 && a.activationThreshold <= 1);
    }

    // Expanding participant pool drives endogenous XPI purchasing power & bilateral X -> Y settlement
    assert.ok(
      emerging.latest.activeNetworkParticipants > fail.latest.activeNetworkParticipants,
      `expected expanding participants (${emerging.latest.activeNetworkParticipants}) > stalled (${fail.latest.activeNetworkParticipants})`,
    );
    assert.ok(
      emerging.latest.xpiPriceIndex > fail.latest.xpiPriceIndex,
      `expected endogenous xpiPriceIndex (${emerging.latest.xpiPriceIndex}) > stalled (${fail.latest.xpiPriceIndex})`,
    );
    assert.ok(
      emerging.latest.bilateralXpiSettlementPct > 40,
      `expected bilateral X -> Y XPI settlement > 40% under emerging_crisis, got ${emerging.latest.bilateralXpiSettlementPct}%`,
    );
    assert.ok(
      fail.latest.bilateralXpiSettlementPct < 25,
      `expected bilateral X -> Y XPI settlement < 25% under status_quo_fail, got ${fail.latest.bilateralXpiSettlementPct}%`,
    );
  });

  it('models simultaneous dual-currency acceptance (USD + XPI exceeding 100% combined)', () => {
    const grassroots = runCurrencyCompSim(CURRENCY_COMP_PRESETS.grassroots_wave.params, 120);
    assert.ok(
      grassroots.latest.dualCurrencyPct > 20,
      `expected dualCurrencyPct > 20% under grassroots_wave, got ${grassroots.latest.dualCurrencyPct}%`,
    );
    assert.ok(
      grassroots.latest.usdAcceptancePct + grassroots.latest.xpiAcceptancePct > 105,
      `expected combined USD + XPI acceptance > 105% due to dual acceptance, got ${grassroots.latest.usdAcceptancePct}% + ${grassroots.latest.xpiAcceptancePct}%`,
    );
  });

  it('scales cleanly across dynamic agentCount (50 to 1,000)', () => {
    for (const count of [50, 1000]) {
      const sim = runCurrencyCompSim({ ...DEFAULT_CURRENCY_COMP_PARAMS, agentCount: count }, 60);
      assert.equal(sim.agents.length, count);
      assert.ok(Number.isFinite(sim.latest.xpiAcceptancePct));
      assert.ok(Number.isFinite(sim.latest.bilateralXpiSettlementPct));
    }
  });

  it('exhibits Gresham Law under high legalTenderEnforcement (lowers bilateral XPI checkout while preserving savings)', () => {
    const floating = runCurrencyCompSim(
      { ...CURRENCY_COMP_PRESETS.grassroots_wave.params, legalTenderEnforcement: 0 },
      120,
    );
    const enforced = runCurrencyCompSim(
      { ...CURRENCY_COMP_PRESETS.grassroots_wave.params, legalTenderEnforcement: 95 },
      120,
    );
    assert.ok(
      enforced.latest.bilateralXpiSettlementPct < floating.latest.bilateralXpiSettlementPct,
      `expected enforced legal tender bilateral XPI (${enforced.latest.bilateralXpiSettlementPct}%) < floating (${floating.latest.bilateralXpiSettlementPct}%)`,
    );
    assert.ok(
      enforced.latest.xpiSavingsSharePct > 15,
      `expected agents to still hold diversified XPI savings under Gresham Law, got ${enforced.latest.xpiSavingsSharePct}%`,
    );
  });

  it('models 3-part Lotus issuance decay + difficulty tail + fee burn AND BTC 4-year halvings', () => {
    const sim = runCurrencyCompSim(CURRENCY_COMP_PRESETS.emerging_crisis.params, 120);
    // Early bootstrap issuance starts high (~22%/yr) and decays smoothly by Month 120
    assert.ok(sim.history[0]!.xpiNetIssuancePct > 15);
    assert.ok(sim.latest.xpiNetIssuancePct < sim.history[0]!.xpiNetIssuancePct);
    // Mining difficulty grows with adoption
    assert.ok(sim.latest.xpiDifficultyIndex > 1);
    // BTC halves cleanly at month 48 and month 96
    assert.equal(sim.history[0]!.btcIssuancePct, 0.84);
    assert.equal(sim.history[48]!.btcIssuancePct, 0.42);
    assert.equal(sim.history[96]!.btcIssuancePct, 0.21);
  });
});
