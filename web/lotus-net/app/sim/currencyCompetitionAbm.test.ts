import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  CURRENCY_COMP_PRESETS,
  CURRENCY_COMP_PRIORS,
  DEFAULT_CURRENCY_COMP_PARAMS,
  runCurrencyCompEnsemble,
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
    assert.equal(t0.xpiSupplyIndex, 1);
  });

  it('conserves strictly 0% XPI across all 120 months when lotusEnabled is false (no_lotus) or both seeding & onboarding are 0', () => {
    const noLotus = runCurrencyCompSim(CURRENCY_COMP_PRESETS.no_lotus.params, 120);
    const zeroRamp = runCurrencyCompSim(
      {
        ...DEFAULT_CURRENCY_COMP_PARAMS,
        lotusEnabled: true,
        seedMiningGifting: 0,
        externalOnboarding: 0,
      },
      120,
    );

    for (const sim of [noLotus, zeroRamp]) {
      assert.equal(sim.tippingMonth, null);
      for (const tick of sim.history) {
        assert.equal(tick.xpiPaymentSharePct, 0);
        assert.equal(tick.xpiAcceptancePct, 0);
        assert.equal(tick.xpiSavingsSharePct, 0);
        assert.equal(tick.merchantXpiPct, 0);
        assert.equal(tick.bilateralXpiSettlementPct, 0);
        assert.equal(tick.dualCurrencyPct, 0);
      }
      // Without local Lotus adoption, savers still flee inflating USD into BTC while retail stays mostly USD
      assert.ok(
        sim.latest.btcSavingsSharePct > sim.latest.btcPaymentSharePct,
        `expected BTC savings (${sim.latest.btcSavingsSharePct}%) > BTC checkout (${sim.latest.btcPaymentSharePct}%)`,
      );
      assert.ok(
        sim.latest.usdPaymentSharePct > 70,
        `expected retail checkout trapped on USD (>70%), got ${sim.latest.usdPaymentSharePct}%`,
      );
      // Real Maya agent check: no household adopted XPI
      assert.equal(sim.neighbors.earlyXpi.switchedMonth, null);
      assert.equal(sim.neighbors.earlyXpi.agentId, null);
    }

    // Only explicit `lotusEnabled: false` zeroes global Lotus network metrics
    for (const tick of noLotus.history) {
      assert.equal(tick.activeNetworkParticipants, 0);
      assert.equal(tick.xpiPriceIndex, 0);
      assert.equal(tick.xpiSupplyIndex, 0);
      assert.equal(tick.xpiNetIssuancePct, 0);
    }
  });

  it('scales smoothly from externalOnboarding 0 -> 1 without a discontinuous Lotus on/off jump', () => {
    const seeds = Array.from({ length: 20 }, (_, i) => 1000 + i * 37);
    const eo0 = runCurrencyCompEnsemble(
      { ...DEFAULT_CURRENCY_COMP_PARAMS, seedMiningGifting: 0, externalOnboarding: 0 },
      120,
      seeds,
    );
    const eo1 = runCurrencyCompEnsemble(
      { ...DEFAULT_CURRENCY_COMP_PARAMS, seedMiningGifting: 0, externalOnboarding: 1 },
      120,
      seeds,
    );
    const eo5 = runCurrencyCompEnsemble(
      { ...DEFAULT_CURRENCY_COMP_PARAMS, seedMiningGifting: 0, externalOnboarding: 5 },
      120,
      seeds,
    );
    const eo45 = runCurrencyCompEnsemble(
      { ...DEFAULT_CURRENCY_COMP_PARAMS, seedMiningGifting: 0, externalOnboarding: 45 },
      120,
      seeds,
    );

    assert.equal(eo0.tippingRatePct, 0);
    assert.equal(eo0.medianFinalXpiPaymentPct, 0);
    // Moving externalOnboarding from 0 -> 1 produces a small continuous change, not a cliff jump
    assert.ok(
      eo1.medianFinalXpiPaymentPct < 5,
      `expected small continuous change at eo=1 (median < 5%), got ${eo1.medianFinalXpiPaymentPct}%`,
    );
    assert.ok(
      eo1.tippingRatePct < 25,
      `expected small continuous tipping rate at eo=1 (< 25%), got ${eo1.tippingRatePct}%`,
    );
    assert.ok(
      eo45.medianFinalXpiPaymentPct > eo5.medianFinalXpiPaymentPct &&
        eo5.medianFinalXpiPaymentPct > eo1.medianFinalXpiPaymentPct,
      `expected smooth monotone increase eo=1 (${eo1.medianFinalXpiPaymentPct}%) < eo=5 (${eo5.medianFinalXpiPaymentPct}%) < eo=45 (${eo45.medianFinalXpiPaymentPct}%)`,
    );
  });

  it('uses accepted Lotus consensus schedule (lotusMonetary.ts) without artificial 650 price cap, and models BTC halvings', () => {
    const emerging = runCurrencyCompSim(CURRENCY_COMP_PRESETS.emerging_crisis.params, 120);
    const collapse = runCurrencyCompSim(CURRENCY_COMP_PRESETS.usd_collapse.params, 180);

    // Supply index grows monotonically from 1.0 under R_0=42T, k_boot=22 + moving-reference tail
    assert.equal(emerging.history[0]!.xpiSupplyIndex, 1);
    for (let m = 1; m < emerging.history.length; m += 1) {
      assert.ok(
        emerging.history[m]!.xpiSupplyIndex >= emerging.history[m - 1]!.xpiSupplyIndex,
        `expected monotonic supply growth at month ${m}`,
      );
    }

    // Annualized net issuance starts derived from consensus schedule (>50%/yr at chain age 1y) and decays to ~6-10%/yr by month 120
    assert.ok(
      emerging.history[0]!.xpiNetIssuancePct > 50,
      `expected consensus year-1 issuance > 50%/yr, got ${emerging.history[0]!.xpiNetIssuancePct}%`,
    );
    assert.ok(
      emerging.latest.xpiNetIssuancePct > 4 && emerging.latest.xpiNetIssuancePct < 15,
      `expected year-11 issuance in (4%, 15%)/yr, got ${emerging.latest.xpiNetIssuancePct}%`,
    );
    assert.ok(emerging.latest.xpiNetIssuancePct < emerging.history[0]!.xpiNetIssuancePct);

    // No artificial 650 price cap saturation in usd_collapse
    const maxCollapsePrice = Math.max(...collapse.history.map((t) => t.xpiPriceIndex));
    assert.ok(
      maxCollapsePrice > 650,
      `expected usd_collapse XPI price to move freely above old 650 cap, got max ${maxCollapsePrice}`,
    );

    // BTC halves cleanly at months 16, 64, and 112 (aligned to ~April 2028 from Dec 2026)
    assert.equal(emerging.history[0]!.btcIssuancePct, 0.84);
    assert.equal(emerging.history[15]!.btcIssuancePct, 0.84);
    assert.equal(emerging.history[16]!.btcIssuancePct, 0.42);
    assert.equal(emerging.history[63]!.btcIssuancePct, 0.42);
    assert.equal(emerging.history[64]!.btcIssuancePct, 0.21);
    assert.equal(emerging.history[111]!.btcIssuancePct, 0.21);
    assert.equal(emerging.history[112]!.btcIssuancePct, 0.105);
  });

  it('updates David (USD holdout) and Alex (BTC-only) using the exact same flow-based monthly wealth rule as simulated agents', () => {
    const params = CURRENCY_COMP_PRESETS.emerging_crisis.params;
    const sim = runCurrencyCompSim(params, 120);

    const ctrl = params.capitalControls / 100;
    const btcVol = params.btcVolatility / 100;
    const monthlyInflationRate = params.usdInflationRate / 100 / 12;
    const monthlyControlDrag = (ctrl * 0.045) / 12;

    let expectedDavid = 100;
    let expectedAlex = 100;
    for (let m = 1; m <= 120; m += 1) {
      const btcHalvings = m < 16 ? 0 : 1 + Math.floor((m - 16) / 48);
      const btcHalvingImpulse = 1 - Math.pow(0.5, btcHalvings);
      const btcCycleWave =
        Math.sin((2 * Math.PI * m) / 48) * 0.045 * btcVol +
        Math.cos((2 * Math.PI * m) / 17) * 0.02 * btcVol;
      const btcMonthlyRealReturn = 0.0018 + 0.001 * btcHalvingImpulse + btcCycleWave;
      const btcL1SpendDrag = 0.003 + 0.006 * btcVol + 0.0024 * btcHalvingImpulse;

      const usdRet = -(monthlyInflationRate + monthlyControlDrag);
      const davidFlow = Math.min(expectedDavid, 100) * 0.08;
      expectedDavid = Math.max(
        0.01,
        Math.min(100_000, expectedDavid * (1 + usdRet) - davidFlow * monthlyControlDrag * 1.5),
      );
      const alexFlow = Math.min(expectedAlex, 100) * 0.08;
      expectedAlex = Math.max(
        0.01,
        Math.min(
          100_000,
          expectedAlex * (1 + btcMonthlyRealReturn) - alexFlow * btcL1SpendDrag * 2.0,
        ),
      );
    }

    assert.equal(sim.neighbors.usdHoldout.finalPurchasingPower, Math.round(expectedDavid * 100) / 100);
    assert.equal(sim.neighbors.btcOnly.finalPurchasingPower, Math.round(expectedAlex * 100) / 100);
    // David is a debt-free shadow agent and must never flip to usd_debt badge
    assert.equal(sim.neighbors.usdHoldout.primaryCurrency, 'usd');
  });

  it('tracks a real early-switching household agent for Maya (not a hardcoded Month-4 formula)', () => {
    const calm = runCurrencyCompSim(CURRENCY_COMP_PRESETS.status_quo_fail.params, 120);
    const emerging = runCurrencyCompSim(CURRENCY_COMP_PRESETS.emerging_crisis.params, 120);

    for (const sim of [calm, emerging]) {
      const maya = sim.neighbors.earlyXpi;
      if (maya.agentId !== null && maya.agentId !== undefined) {
        const realAgent = sim.agents.find((a) => a.id === maya.agentId);
        assert.ok(realAgent, `expected real agent #${maya.agentId} in sim.agents`);
        assert.equal(realAgent.role, 'household');
        assert.equal(maya.primaryCurrency, realAgent.primaryCurrency);
        assert.ok(maya.switchedMonth !== null && maya.switchedMonth >= 1);
      }
    }
    // In calm USD vs emerging crisis, Maya's real switch month differs naturally by world
    assert.notEqual(
      calm.neighbors.earlyXpi.agentId,
      emerging.neighbors.earlyXpi.agentId,
    );
  });

  it('obeys monotonicity: higher inflation and capital controls accelerate fiat exit', () => {
    const seeds = [2026, 101, 202, 303, 404, 505, 606, 707];
    const avgUsdSavings = (overrides: Partial<typeof DEFAULT_CURRENCY_COMP_PARAMS>) => {
      const vals = seeds.map(
        (seed) =>
          runCurrencyCompSim({ ...DEFAULT_CURRENCY_COMP_PARAMS, ...overrides, seed }, 120).latest
            .usdSavingsSharePct,
      );
      return vals.reduce((a, b) => a + b, 0) / vals.length;
    };

    const lowInfUsdSave = avgUsdSavings({ usdInflationRate: 2 });
    const highInfUsdSave = avgUsdSavings({ usdInflationRate: 24 });
    assert.ok(
      highInfUsdSave < lowInfUsdSave,
      `expected higher inflation to reduce USD savings (${highInfUsdSave.toFixed(1)}% < ${lowInfUsdSave.toFixed(1)}%)`,
    );

    const lowCtrlUsdSave = avgUsdSavings({ capitalControls: 5 });
    const highCtrlUsdSave = avgUsdSavings({ capitalControls: 85 });
    assert.ok(
      highCtrlUsdSave < lowCtrlUsdSave,
      `expected higher capital controls to reduce USD savings (${highCtrlUsdSave.toFixed(1)}% < ${lowCtrlUsdSave.toFixed(1)}%)`,
    );
  });

  it('distinguishes Gresham Law (fixed-rate legal tender) from Thiers Law (floating rate)', () => {
    const floating = runCurrencyCompSim(
      { ...CURRENCY_COMP_PRESETS.grassroots_wave.params, legalTenderEnforcement: 0 },
      120,
    );
    const enforced = runCurrencyCompSim(
      { ...CURRENCY_COMP_PRESETS.grassroots_wave.params, legalTenderEnforcement: 95 },
      120,
    );

    // Fixed-rate legal-tender enforcement suppresses bilateral XPI checkout (Gresham's Law)
    assert.ok(
      enforced.latest.bilateralXpiSettlementPct < floating.latest.bilateralXpiSettlementPct,
      `expected enforced legal tender bilateral XPI (${enforced.latest.bilateralXpiSettlementPct}%) < floating (${floating.latest.bilateralXpiSettlementPct}%)`,
    );
    // While hard-money savings (XPI + BTC) stay at least as high or higher relative to checkout
    const enforcedHardSavings =
      enforced.latest.xpiSavingsSharePct + enforced.latest.btcSavingsSharePct;
    assert.ok(
      enforcedHardSavings > enforced.latest.bilateralXpiSettlementPct,
      `expected Gresham hoarding: hard-money savings (${enforcedHardSavings.toFixed(1)}%) > bilateral XPI checkout (${enforced.latest.bilateralXpiSettlementPct}%)`,
    );
  });

  it('produces genuine multi-seed uncertainty spread rather than deterministic 40/40 or 0/40 lock-in', () => {
    const seeds = Array.from({ length: 40 }, (_, i) => 1000 + i * 37);
    const emergingEns = runCurrencyCompEnsemble(
      CURRENCY_COMP_PRESETS.emerging_crisis.params,
      120,
      seeds,
    );
    const grassrootsEns = runCurrencyCompEnsemble(
      CURRENCY_COMP_PRESETS.grassroots_wave.params,
      120,
      seeds,
    );
    const calmEns = runCurrencyCompEnsemble(
      CURRENCY_COMP_PRESETS.status_quo_fail.params,
      120,
      seeds,
    );
    const collapseEns = runCurrencyCompEnsemble(
      CURRENCY_COMP_PRESETS.usd_collapse.params,
      120,
      seeds,
    );

    // Grassroots wave and emerging crisis have genuine p10-p90 spread and partial tipping (~50-90%)
    const gwLast = grassrootsEns.bands[grassrootsEns.bands.length - 1]!;
    assert.ok(
      gwLast.xpiAcceptanceP90 > gwLast.xpiAcceptanceP10,
      `expected genuine multi-seed spread in grassroots_wave (p10=${gwLast.xpiAcceptanceP10}, p90=${gwLast.xpiAcceptanceP90})`,
    );
    assert.ok(
      grassrootsEns.tippingRatePct >= 50 && grassrootsEns.tippingRatePct <= 90,
      `expected grassroots_wave tipping rate in [50%, 90%], got ${grassrootsEns.tippingRatePct}%`,
    );
    assert.ok(
      emergingEns.tippingRatePct >= 50 && emergingEns.tippingRatePct <= 90,
      `expected emerging_crisis tipping rate in [50%, 90%], got ${emergingEns.tippingRatePct}%`,
    );

    // usd_collapse shows high tipping rate with genuine timing and final-share spread
    const collapseLast = collapseEns.bands[collapseEns.bands.length - 1]!;
    assert.ok(
      collapseEns.tippingRatePct >= 80 && collapseEns.tippingRatePct <= 100,
      `expected usd_collapse tipping rate in [80%, 100%], got ${collapseEns.tippingRatePct}%`,
    );
    assert.ok(
      collapseLast.xpiPaymentP10 < collapseLast.xpiPaymentP90,
      `expected usd_collapse p10 (${collapseLast.xpiPaymentP10}) < p90 (${collapseLast.xpiPaymentP90})`,
    );
    assert.equal(collapseEns.tippingMonths.length, seeds.length);

    // status_quo_fail avoids 0/40 lock-in while staying in slow-world ~10-25% band
    assert.ok(
      calmEns.tippingRatePct >= 10 && calmEns.tippingRatePct <= 25,
      `expected status_quo_fail tipping rate in [10%, 25%], got ${calmEns.tippingRatePct}%`,
    );
    assert.ok(
      collapseEns.tippingRatePct > calmEns.tippingRatePct,
      `expected usd_collapse tipping rate (${collapseEns.tippingRatePct}%) > status_quo_fail (${calmEns.tippingRatePct}%)`,
    );
  });

  it('exports documented CURRENCY_COMP_PRIORS and scales cleanly across dynamic agentCount (50 to 1,000)', () => {
    assert.ok(CURRENCY_COMP_PRIORS.length >= 8);
    const validSources = new Set(['consensus', 'literature', 'judgement']);
    for (const p of CURRENCY_COMP_PRIORS) {
      assert.ok(p.name.length > 0);
      assert.ok(p.value.length > 0);
      assert.ok(validSources.has(p.source), `invalid prior source: ${p.source}`);
    }

    for (const count of [50, 1000]) {
      const sim = runCurrencyCompSim({ ...DEFAULT_CURRENCY_COMP_PARAMS, agentCount: count }, 60);
      assert.equal(sim.agents.length, count);
      assert.ok(Number.isFinite(sim.latest.xpiAcceptancePct));
      assert.ok(Number.isFinite(sim.latest.bilateralXpiSettlementPct));
    }
  });

  it('satisfies P1/P2/P3 invariants through M360 (BTC CPI-invariance, flow checkout, debt-service trap, global cap, extGrowth=0)', () => {
    // P1-6: BTC real return is independent of local USD CPI and halving premium saturates
    const infl0 = runCurrencyCompSim({ ...DEFAULT_CURRENCY_COMP_PARAMS, usdInflationRate: 0 }, 360);
    const infl30 = runCurrencyCompSim({ ...DEFAULT_CURRENCY_COMP_PARAMS, usdInflationRate: 30 }, 360);
    assert.equal(
      infl0.neighbors.btcOnly.finalPurchasingPower,
      infl30.neighbors.btcOnly.finalPurchasingPower,
    );
    assert.ok(
      infl30.neighbors.btcOnly.finalPurchasingPower < 400,
      `expected saturated BTC real wealth < 400 at M360, got ${infl30.neighbors.btcOnly.finalPurchasingPower}`,
    );

    // P1-8 & P2-2: Maya does not outpace xpiPriceIndex via stock compounding; David is not frozen at 5.0
    const emerging360 = runCurrencyCompSim(CURRENCY_COMP_PRESETS.emerging_crisis.params, 360);
    assert.ok(
      emerging360.neighbors.earlyXpi.finalPurchasingPower <= emerging360.latest.xpiPriceIndex,
      `expected Maya (${emerging360.neighbors.earlyXpi.finalPurchasingPower}) <= xpiPriceIndex (${emerging360.latest.xpiPriceIndex})`,
    );
    assert.ok(
      emerging360.neighbors.usdHoldout.finalPurchasingPower < 2,
      `expected David not frozen at 5.0 by M360, got ${emerging360.neighbors.usdHoldout.finalPurchasingPower}`,
    );
    assert.ok(emerging360.latest.btcIssuancePct > 0, 'expected non-zero btcIssuancePct at M360');

    // P1-9: No-Lotus BTC savings stays realistic (~20-38%) and debt trap is bounded by debt service
    const noLotus360 = runCurrencyCompSim(CURRENCY_COMP_PRESETS.no_lotus.params, 360);
    assert.ok(
      noLotus360.latest.btcSavingsSharePct >= 20 && noLotus360.latest.btcSavingsSharePct <= 38,
      `expected No-Lotus BTC savings in [20%, 38%], got ${noLotus360.latest.btcSavingsSharePct}%`,
    );
    assert.ok(
      noLotus360.latest.usdDebtTrappedPct < 50,
      `expected realistic debt-service trap (< 50%), got ${noLotus360.latest.usdDebtTrappedPct}%`,
    );

    // P2-1: Outside Network Growth = 0 keeps participants at initial 1,000; global Gompertz S-curve
    // exceeds old 25M cap without slamming flat into the 5B ceiling even at externalOnboarding = 100.
    const extZero = runCurrencyCompSim(
      { ...CURRENCY_COMP_PRESETS.usd_collapse.params, externalOnboarding: 0 },
      360,
    );
    assert.equal(extZero.latest.activeNetworkParticipants, 1000);
    const collapse360 = runCurrencyCompSim(CURRENCY_COMP_PRESETS.usd_collapse.params, 360);
    assert.ok(
      collapse360.latest.activeNetworkParticipants > 100_000_000 &&
        collapse360.latest.activeNetworkParticipants < 4_500_000_000,
      `expected smooth global S-curve in (100M, 4.5B), got ${collapse360.latest.activeNetworkParticipants}`,
    );
    const collapseMaxExt = runCurrencyCompSim(
      { ...CURRENCY_COMP_PRESETS.usd_collapse.params, externalOnboarding: 100 },
      360,
    );
    assert.ok(
      collapseMaxExt.latest.activeNetworkParticipants < 4_500_000_000,
      `expected max externalOnboarding not to slam flat into 5B cap, got ${collapseMaxExt.latest.activeNetworkParticipants}`,
    );
    assert.ok(
      emerging360.latest.activeNetworkParticipants >= 10_000_000 &&
        emerging360.latest.activeNetworkParticipants <= 250_000_000,
      `expected emerging_crisis M360 participants in [10M, 250M], got ${emerging360.latest.activeNetworkParticipants}`,
    );

    // P3: Acceptance is distinct from payment share when dual-currency users exist
    const calm120 = runCurrencyCompSim(CURRENCY_COMP_PRESETS.status_quo_fail.params, 120);
    assert.ok(
      calm120.latest.xpiAcceptancePct > calm120.latest.xpiPaymentSharePct,
      `expected xpiAcceptancePct (${calm120.latest.xpiAcceptancePct}) > xpiPaymentSharePct (${calm120.latest.xpiPaymentSharePct}) with dual-currency users`,
    );

    // Taleb (2016) minority rule: raising committed XPI minority in Calm USD increases merchant & peer XPI adoption
    const calm0 = runCurrencyCompSim(
      { ...CURRENCY_COMP_PRESETS.status_quo_fail.params, intransigentMinorityPct: 0 },
      240,
    );
    const calm12 = runCurrencyCompSim(
      { ...CURRENCY_COMP_PRESETS.status_quo_fail.params, intransigentMinorityPct: 12 },
      240,
    );
    assert.ok(
      calm12.latest.xpiAcceptancePct > calm0.latest.xpiAcceptancePct + 20,
      `expected Taleb 12% intransigent minority to lift Calm USD XPI adoption (${calm12.latest.xpiAcceptancePct}% vs ${calm0.latest.xpiAcceptancePct}%)`,
    );
    assert.ok(
      calm12.latest.merchantXpiPct > calm0.latest.merchantXpiPct + 20,
      `expected Taleb 12% intransigent minority to lift Calm USD merchant XPI adoption (${calm12.latest.merchantXpiPct}% vs ${calm0.latest.merchantXpiPct}%)`,
    );
  });

  it('uses shared 32-miner AVU equilibrium with <1e-6 3-pool conservation and GPU -> FPGA -> ASIC progression', () => {
    const collapse360 = runCurrencyCompSim(CURRENCY_COMP_PRESETS.usd_collapse.params, 360);
    const noLotus = runCurrencyCompSim(CURRENCY_COMP_PRESETS.no_lotus.params, 120);

    for (const tick of collapse360.history) {
      assert.ok(
        tick.xpiConservationRelError < 1e-6,
        `expected 3-pool conservation error < 1e-6 at month ${tick.month}, got ${tick.xpiConservationRelError}`,
      );
      assert.ok(tick.xpiPriceAvu > 0, `expected positive xpiPriceAvu at month ${tick.month}`);
    }
    assert.equal(collapse360.history[0]!.xpiMinerTier, 'GPU');
    assert.equal(collapse360.latest.xpiMinerTier, 'ASIC');
    assert.ok(collapse360.latest.xpiPriceAvu > collapse360.history[0]!.xpiPriceAvu);

    for (const tick of noLotus.history) {
      assert.equal(tick.xpiPriceAvu, 0);
      assert.equal(tick.xpiConservationRelError, 0);
    }
  });
});
