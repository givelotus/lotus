import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  BITCOIN_ECON_PRESETS,
  BITCOIN_ECON_PRIORS,
  DEFAULT_BITCOIN_ECON_PARAMS,
  runBitcoinEconSim,
} from './bitcoinEconomicsAbm.ts';
import type { BitcoinEconSnapshot } from './bitcoinEconomicsAbm.ts';

function realizedVolatilityPct(prices: number[]): number {
  const returns: number[] = [];
  for (let i = 1; i < prices.length; i++) {
    returns.push((prices[i]! - prices[i - 1]!) / Math.max(1e-9, prices[i - 1]!));
  }
  const mean = returns.reduce((acc, r) => acc + r, 0) / returns.length;
  const variance = returns.reduce((acc, r) => acc + (r - mean) ** 2, 0) / returns.length;
  return Math.sqrt(variance) * Math.sqrt(12) * 100;
}

describe('bitcoinEconomicsAbm', () => {
  it('is bit-identical and deterministic at t = 120 for the same seed and documents priors', () => {
    const runA: BitcoinEconSnapshot = runBitcoinEconSim(DEFAULT_BITCOIN_ECON_PARAMS, 120);
    const runB: BitcoinEconSnapshot = runBitcoinEconSim(DEFAULT_BITCOIN_ECON_PARAMS, 120);

    assert.equal(runA.history.length, 121);
    assert.equal(runA.shops.length, 40);
    assert.equal(runA.lotusShops.length, 40);
    assert.equal(runA.consumers.length, 140);
    assert.equal(runA.lotusConsumers.length, 140);
    assert.equal(runA.shops[0]?.name, "Sam's Coffee Shop");
    assert.equal(runA.lotusShops[0]?.name, "Sam's Coffee Shop");
    // Exact same 40 shop identities and margins in both parallel universes
    for (let i = 0; i < 40; i++) {
      assert.equal(runA.lotusShops[i]?.id, runA.shops[i]?.id);
      assert.equal(runA.lotusShops[i]?.name, runA.shops[i]?.name);
      assert.equal(runA.lotusShops[i]?.marginPct, runA.shops[i]?.marginPct);
    }
    assert.deepEqual(runA, runB);

    // Priors table is populated with valid tags
    assert.ok(BITCOIN_ECON_PRIORS.length >= 8);
    for (const prior of BITCOIN_ECON_PRIORS) {
      assert.ok(['consensus', 'literature', 'judgement'].includes(prior.source));
      assert.ok(prior.name.length > 0 && prior.note.length > 0);
    }
  });

  it('enforces exact agent-grid consistency for both BTC and Lotus (no post-hoc grid painting)', () => {
    const cases = [
      BITCOIN_ECON_PRESETS.halving_cycle.params,
      BITCOIN_ECON_PRESETS.coffee_trap.params,
      BITCOIN_ECON_PRESETS.lightning_wall.params,
      BITCOIN_ECON_PRESETS.productivity_control.params,
      { demandGrowth: 28, speculativeWave: 0, merchantMarginPct: 5, l2Scaling: 50, seed: 2026 },
      { demandGrowth: 60, speculativeWave: 100, merchantMarginPct: 12, l2Scaling: 80, seed: 2026 },
    ];

    for (const params of cases) {
      const sim = runBitcoinEconSim(params, 120);
      const btcOpen = sim.shops.filter((s) => s.status === 'open').length;
      const btcIou = sim.shops.filter((s) => s.status === 'usd_only').length;
      const btcHodl = sim.shops.filter((s) => s.status === 'hodling').length;
      assert.equal(btcOpen + btcIou + btcHodl, 40);
      assert.equal(sim.latest.shopsOpenBtcPct, Math.round(((btcOpen / 40) * 100) * 100) / 100);
      assert.equal(sim.latest.shopsUsdOnlyPct, Math.round(((btcIou / 40) * 100) * 100) / 100);
      assert.equal(sim.latest.shopsClosedHodlPct, Math.round(((btcHodl / 40) * 100) * 100) / 100);

      const lotusOpen = sim.lotusShops.filter((s) => s.status === 'open').length;
      const lotusIou = sim.lotusShops.filter((s) => s.status === 'usd_only').length;
      const lotusHodl = sim.lotusShops.filter((s) => s.status === 'hodling').length;
      assert.equal(lotusOpen + lotusIou + lotusHodl, 40);
      assert.equal(sim.latest.lotus.shopsOpenPct, Math.round(((lotusOpen / 40) * 100) * 100) / 100);
    }
  });

  it('applies living-expense runway check so working owners stay open in custodial/IOU fallback instead of starving', () => {
    const sim = runBitcoinEconSim(BITCOIN_ECON_PRESETS.halving_cycle.params, 120);
    const btcIou = sim.shops.filter((s) => s.status === 'usd_only').length;
    const btcHodl = sim.shops.filter((s) => s.status === 'hodling').length;

    assert.ok(btcIou > 0, `expected working owners to stay open in custodial/IOU fallback, got ${btcIou}`);
    assert.ok(btcHodl > 0, `expected well-capitalized owners to park capital in HODL, got ${btcHodl}`);
    assert.ok(
      btcHodl < 26,
      `expected <65% of Main Street closed/parked due to living-expense runway requirement, got ${btcHodl}/40`,
    );
  });

  it('proves Lotus genuinely responds to user inputs with no hardcoded 96-104 / 88-98.5% / 5-15 clamps', () => {
    const lowDemand = runBitcoinEconSim(
      { demandGrowth: 5, speculativeWave: 0, merchantMarginPct: 40, l2Scaling: 0, seed: 2026 },
      120,
    );
    const highDemand = runBitcoinEconSim(
      { demandGrowth: 60, speculativeWave: 0, merchantMarginPct: 40, l2Scaling: 0, seed: 2026 },
      120,
    );
    const tightMarginCalm = runBitcoinEconSim(
      { demandGrowth: 28, speculativeWave: 0, merchantMarginPct: 5, l2Scaling: 40, seed: 2026 },
      120,
    );
    const tightMarginWild = runBitcoinEconSim(
      { demandGrowth: 28, speculativeWave: 100, merchantMarginPct: 5, l2Scaling: 40, seed: 2026 },
      120,
    );
    const wideMarginWild = runBitcoinEconSim(
      { demandGrowth: 28, speculativeWave: 100, merchantMarginPct: 40, l2Scaling: 40, seed: 2026 },
      120,
    );

    // Price escapes the old 96-104 clamp in both directions
    assert.ok(
      lowDemand.latest.lotus.priceIndex < 65,
      `expected Lotus price < 65 at demandGrowth=5, got ${lowDemand.latest.lotus.priceIndex}`,
    );
    assert.ok(
      highDemand.latest.lotus.priceIndex > 200,
      `expected Lotus price > 200 at demandGrowth=60, got ${highDemand.latest.lotus.priceIndex}`,
    );

    // Open shops responds genuinely to margin & wave with no hardcoded clamp
    assert.ok(
      tightMarginWild.latest.lotus.shopsOpenPct < 50,
      `expected Lotus open shops < 50% at margin=5% + wave=100%, got ${tightMarginWild.latest.lotus.shopsOpenPct}%`,
    );
    assert.ok(
      wideMarginWild.latest.lotus.shopsOpenPct > tightMarginWild.latest.lotus.shopsOpenPct,
      `expected wider margin (40%) to keep more Lotus shops open than tight margin (5%): ${wideMarginWild.latest.lotus.shopsOpenPct}% vs ${tightMarginWild.latest.lotus.shopsOpenPct}%`,
    );
    const meanOpen = (snap: BitcoinEconSnapshot) =>
      snap.history.reduce((acc, h) => acc + h.lotus.shopsOpenPct, 0) / snap.history.length;
    assert.ok(
      meanOpen(tightMarginWild) < meanOpen(tightMarginCalm),
      `expected speculativeWave=100 to reduce mean open shops vs wave=0 (${meanOpen(tightMarginWild).toFixed(1)}% vs ${meanOpen(tightMarginCalm).toFixed(1)}%)`,
    );

    // Security instability escapes the old 5-15 clamp when low demand depresses price & miner margins
    assert.ok(
      lowDemand.latest.lotus.securityInstability > 25,
      `expected Lotus security instability > 25 under low-demand price drop, got ${lowDemand.latest.lotus.securityInstability}`,
    );
    assert.ok(
      lowDemand.latest.lotus.securityInstability > highDemand.latest.lotus.securityInstability,
      `expected lower demand/price to raise Lotus miner stress (${lowDemand.latest.lotus.securityInstability} vs ${highDemand.latest.lotus.securityInstability})`,
    );
  });

  it('satisfies monotonicity for merchantMarginPct, speculativeWave, l2Scaling, and halving cliffs', () => {
    // 1. Tighter merchantMarginPct reduces or keeps open shops lower on Lotus
    const m5 = runBitcoinEconSim({ demandGrowth: 28, speculativeWave: 50, merchantMarginPct: 5, seed: 2026 }, 120);
    const m21 = runBitcoinEconSim({ demandGrowth: 28, speculativeWave: 50, merchantMarginPct: 21, seed: 2026 }, 120);
    const m40 = runBitcoinEconSim({ demandGrowth: 28, speculativeWave: 50, merchantMarginPct: 40, seed: 2026 }, 120);
    assert.ok(m5.latest.lotus.shopsOpenPct <= m21.latest.lotus.shopsOpenPct);
    assert.ok(m21.latest.lotus.shopsOpenPct <= m40.latest.lotus.shopsOpenPct);

    // 2. Higher speculativeWave increases realized price volatility and moves Lotus shops/price at dg=5 and dg=28
    for (const dg of [5, 28]) {
      const w0 = runBitcoinEconSim({ demandGrowth: dg, speculativeWave: 0, seed: 2026 }, 120);
      const w65 = runBitcoinEconSim({ demandGrowth: dg, speculativeWave: 65, seed: 2026 }, 120);
      const w100 = runBitcoinEconSim({ demandGrowth: dg, speculativeWave: 100, seed: 2026 }, 120);

      const btcVol0 = realizedVolatilityPct(w0.history.map((h) => h.btcPriceIndex));
      const btcVol65 = realizedVolatilityPct(w65.history.map((h) => h.btcPriceIndex));
      const btcVol100 = realizedVolatilityPct(w100.history.map((h) => h.btcPriceIndex));
      assert.ok(btcVol0 < btcVol65 && btcVol65 < btcVol100);

      const lotusVol0 = realizedVolatilityPct(w0.history.map((h) => h.lotus.priceIndex));
      const lotusVol65 = realizedVolatilityPct(w65.history.map((h) => h.lotus.priceIndex));
      const lotusVol100 = realizedVolatilityPct(w100.history.map((h) => h.lotus.priceIndex));
      assert.ok(lotusVol0 < lotusVol65 && lotusVol65 < lotusVol100);

      const meanOpen0 =
        w0.history.reduce((a, t) => a + t.lotus.shopsOpenPct, 0) / w0.history.length;
      const meanOpen65 =
        w65.history.reduce((a, t) => a + t.lotus.shopsOpenPct, 0) / w65.history.length;
      const meanOpen100 =
        w100.history.reduce((a, t) => a + t.lotus.shopsOpenPct, 0) / w100.history.length;
      assert.ok(
        meanOpen0 > meanOpen65 && meanOpen65 > meanOpen100,
        `expected speculativeWave to reduce mean Lotus open shops at dg=${dg}: ${meanOpen0.toFixed(1)}% -> ${meanOpen65.toFixed(1)}% -> ${meanOpen100.toFixed(1)}%`,
      );
      assert.notEqual(w0.latest.lotus.priceIndex, w65.latest.lotus.priceIndex);
    }

    // 3. Strict 4-year BTC halving cliffs aligned to Dec 2026 start: months 16 (Apr 2028), 64, 112
    const halving = runBitcoinEconSim(BITCOIN_ECON_PRESETS.halving_cycle.params, 120);
    assert.equal(halving.history[15]!.blockSubsidy, halving.history[0]!.blockSubsidy);
    assert.equal(halving.history[16]!.blockSubsidy, halving.history[15]!.blockSubsidy / 2);
    assert.equal(halving.history[63]!.blockSubsidy, halving.history[16]!.blockSubsidy);
    assert.equal(halving.history[64]!.blockSubsidy, halving.history[63]!.blockSubsidy / 2);
    assert.equal(halving.history[111]!.blockSubsidy, halving.history[64]!.blockSubsidy);
    assert.equal(halving.history[112]!.blockSubsidy, halving.history[111]!.blockSubsidy / 2);
    assert.ok(halving.history[112]!.securityInstability > halving.history[0]!.securityInstability);
    assert.ok(
      halving.history[112]!.lotus.securityInstability < halving.history[112]!.securityInstability,
    );

    // 4. Higher l2Scaling increases BTC custodial share under L1 fee walls while Lotus stays non-custodial
    const l2Low = runBitcoinEconSim({ ...BITCOIN_ECON_PRESETS.lightning_wall.params, l2Scaling: 0 }, 120);
    const l2High = runBitcoinEconSim(BITCOIN_ECON_PRESETS.lightning_wall.params, 120);
    assert.ok(l2High.latest.custodialSharePct > l2Low.latest.custodialSharePct + 30);
    assert.ok(l2High.latest.lotus.custodialSharePct < 5);
  });

  it('penalizes rapid currency depreciation symmetrically without pushing shops into HODL', () => {
    // Under low demand growth (dg=5%), early Lotus bootstrap issuance outpaces demand, causing rapid depreciation.
    // Symmetric working-capital erosion must compress shop margins into fallback ('usd_only'), never free 100% open
    // and never closing to HODL a falling currency.
    const depreciating = runBitcoinEconSim(
      { demandGrowth: 5, speculativeWave: 0, merchantMarginPct: 21, l2Scaling: 40, seed: 2026 },
      18,
    );
    assert.ok(
      depreciating.latest.lotus.priceIndex < 75,
      `expected Lotus price to depreciate below 75 at month 18 with dg=5%, got ${depreciating.latest.lotus.priceIndex}`,
    );
    assert.ok(
      depreciating.latest.lotus.shopsOpenPct < 60,
      `expected symmetric depreciation penalty to reduce open Lotus shops below 60%, got ${depreciating.latest.lotus.shopsOpenPct}%`,
    );
    const lotusHodling = depreciating.lotusShops.filter((s) => s.status === 'hodling').length;
    assert.equal(
      lotusHodling,
      0,
      `expected 0 shops closing to HODL a depreciating currency, got ${lotusHodling}`,
    );
  });

  it('holds soft multi-seed ranges across presets (10 seeds)', () => {
    const seeds = [2021, 2022, 2023, 2024, 2025, 2026, 2027, 2028, 2029, 2030];

    let halvingLotusOpenSum = 0;
    let halvingBtcOpenSum = 0;
    let coffeeRevSum = 0;
    for (const seed of seeds) {
      const h = runBitcoinEconSim({ ...BITCOIN_ECON_PRESETS.halving_cycle.params, seed }, 120);
      assert.ok(h.latest.shopsOpenBtcPct <= 25);
      assert.ok(h.latest.lotus.securityInstability < h.latest.securityInstability);
      halvingBtcOpenSum += h.latest.shopsOpenBtcPct;
      halvingLotusOpenSum += h.latest.lotus.shopsOpenPct;

      const c = runBitcoinEconSim({ ...BITCOIN_ECON_PRESETS.coffee_trap.params, seed }, 120);
      assert.ok(
        c.coffeeLedger.verdict === 'hodl_beats_work' || c.coffeeLedger.verdict === 'usd_fallback',
        `expected coffee_trap verdict to be hodl_beats_work or usd_fallback, got ${c.coffeeLedger.verdict}`,
      );
      coffeeRevSum += c.coffeeLedger.actualRevenueBtc;

      const lw = runBitcoinEconSim({ ...BITCOIN_ECON_PRESETS.lightning_wall.params, seed }, 120);
      assert.ok(lw.latest.custodialSharePct >= 35);
      assert.ok(lw.latest.lotus.custodialSharePct < 5);

      const pc = runBitcoinEconSim({ ...BITCOIN_ECON_PRESETS.productivity_control.params, seed }, 120);
      assert.equal(pc.coffeeLedger.verdict, 'profitable');
      assert.ok(pc.latest.shopsOpenBtcPct >= 90);
      assert.ok(pc.latest.lotus.shopsOpenPct >= 90);
      assert.ok(pc.latest.realCommerceIndex > 115);
      assert.ok(pc.latest.lotus.realCommerceIndex > 115);
    }

    const avgHalvingBtcOpen = halvingBtcOpenSum / seeds.length;
    const avgHalvingLotusOpen = halvingLotusOpenSum / seeds.length;
    assert.ok(
      avgHalvingLotusOpen > avgHalvingBtcOpen + 40,
      `expected mean Lotus open shops to exceed BTC by >40pp in halving_cycle across 10 seeds (Lotus ${avgHalvingLotusOpen}% vs BTC ${avgHalvingBtcOpen}%)`,
    );
  });

  it('scales cleanly across dynamic agentCount (50 to 500) and exposes paired lotusConsumers', () => {
    for (const agentCount of [50, 200, 500]) {
      const snap = runBitcoinEconSim({ ...BITCOIN_ECON_PRESETS.halving_cycle.params, agentCount }, 60);
      assert.equal(snap.shops.length, snap.lotusShops.length);
      assert.equal(snap.consumers.length, snap.lotusConsumers.length);
      assert.ok(snap.shops.length >= 10 && snap.consumers.length >= 20);
      if (agentCount === 200) {
        assert.equal(snap.shops.length, 40);
        assert.equal(snap.consumers.length, 140);
      }
    }
  });

  it('prevents Lotus coffee-shop trap and lockstep swings across M0-M360 (P0-2)', () => {
    for (const presetId of ['halving_cycle', 'lightning_wall'] as const) {
      const snap = runBitcoinEconSim(BITCOIN_ECON_PRESETS[presetId].params, 360);
      const lotusOpen = snap.history.map((t) => t.lotus.shopsOpenPct);
      const zeroMonths = lotusOpen.filter((v) => v === 0).length;
      let bigSwings = 0;
      for (let i = 1; i < lotusOpen.length; i++) {
        if (Math.abs(lotusOpen[i]! - lotusOpen[i - 1]!) > 40) bigSwings += 1;
      }
      assert.equal(zeroMonths, 0, `${presetId}: expected 0 zero-open Lotus months, got ${zeroMonths}`);
      assert.equal(bigSwings, 0, `${presetId}: expected 0 >40pp Lotus open swings, got ${bigSwings}`);
    }

    const base21 = runBitcoinEconSim(BITCOIN_ECON_PRESETS.halving_cycle.params, 360);
    const wide40 = runBitcoinEconSim(
      { ...BITCOIN_ECON_PRESETS.halving_cycle.params, merchantMarginPct: 40 },
      360,
    );
    const minBase = Math.min(...base21.history.map((t) => t.lotus.realCommerceIndex));
    const minWide = Math.min(...wide40.history.map((t) => t.lotus.realCommerceIndex));
    assert.ok(minBase >= 90, `expected halving_cycle min Lotus commerce >= 90, got ${minBase}`);
    assert.ok(
      minWide >= minBase,
      `expected higher merchantMarginPct (40%) not to worsen min Lotus commerce (${minWide} vs ${minBase})`,
    );
    assert.ok(
      base21.latest.securityInstability < 99,
      `expected BTC security risk at M360 not to peg flat at 100, got ${base21.latest.securityInstability}`,
    );
  });

  it('has zero 48-month halving sine leak into Lotus in productivity mode (P1-4)', () => {
    const pc = runBitcoinEconSim(BITCOIN_ECON_PRESETS.productivity_control.params, 360);
    const rets: number[] = [];
    const sines: number[] = [];
    for (let m = 1; m <= 360; m++) {
      const prev = pc.history[m - 1]!.lotus.priceIndex;
      const cur = pc.history[m]!.lotus.priceIndex;
      rets.push((cur - prev) / prev);
      const cm = (((m - 16) % 48) + 48) % 48;
      sines.push(Math.sin((cm / 48) * 2 * Math.PI));
    }
    const corr = (a: number[], b: number[]) => {
      const ma = a.reduce((x, y) => x + y, 0) / a.length;
      const mb = b.reduce((x, y) => x + y, 0) / b.length;
      let num = 0;
      let da = 0;
      let db = 0;
      for (let i = 0; i < a.length; i++) {
        num += (a[i]! - ma) * (b[i]! - mb);
        da += (a[i]! - ma) ** 2;
        db += (b[i]! - mb) ** 2;
      }
      return num / Math.sqrt(da * db);
    };
    const r0 = Math.abs(corr(rets, sines));
    const r8 = Math.abs(corr(rets.slice(8), sines.slice(0, -8)));
    assert.ok(r0 < 0.15, `expected |r(lag 0)| < 0.15, got ${r0.toFixed(4)}`);
    assert.ok(r8 < 0.15, `expected |r(lag 8)| < 0.15, got ${r8.toFixed(4)}`);
  });

  it('keeps M0 consistent, eliminates M1-M3 whiplash, and aligns Sam ledger with Sam status (P1-5, P2-6, P2-7)', () => {
    for (const presetId of Object.keys(BITCOIN_ECON_PRESETS) as Array<keyof typeof BITCOIN_ECON_PRESETS>) {
      const p = BITCOIN_ECON_PRESETS[presetId].params;
      const m0 = runBitcoinEconSim(p, 0);
      assert.equal(m0.latest.shopsOpenBtcPct, 100, `${presetId} M0 BTC open`);
      assert.equal(m0.latest.lotus.shopsOpenPct, 100, `${presetId} M0 Lotus open`);
      assert.equal(m0.latest.realCommerceIndex, 100, `${presetId} M0 BTC commerce`);
      assert.equal(m0.latest.lotus.realCommerceIndex, 100, `${presetId} M0 Lotus commerce`);

      for (const horizon of [0, 6, 12, 48, 60, 120, 240, 360]) {
        const snap = runBitcoinEconSim(p, horizon);
        const samStatus = snap.shops[0]!.status;
        const expectedVerdict =
          samStatus === 'hodling'
            ? 'hodl_beats_work'
            : samStatus === 'usd_only'
              ? 'usd_fallback'
              : 'profitable';
        assert.equal(
          snap.coffeeLedger.verdict,
          expectedVerdict,
          `${presetId} M${horizon}: ledger verdict ${snap.coffeeLedger.verdict} must match Sam status ${samStatus}`,
        );
        if (snap.coffeeLedger.verdict === 'profitable') {
          assert.ok(
            snap.coffeeLedger.profitOrLossBtc >= 0,
            `${presetId} M${horizon}: profitable verdict must not have negative profit (${snap.coffeeLedger.profitOrLossBtc})`,
          );
        }
        if (snap.coffeeLedger.verdict === 'hodl_beats_work') {
          assert.ok(
            snap.coffeeLedger.profitOrLossBtc < 0,
            `${presetId} M${horizon}: hodl_beats_work verdict must have negative profit (${snap.coffeeLedger.profitOrLossBtc})`,
          );
        }
      }
    }

    // Productivity M0 -> M1 has no artificial 5-point jump and responds to all sliders
    const pc = runBitcoinEconSim(BITCOIN_ECON_PRESETS.productivity_control.params, 120);
    assert.ok(
      pc.history[1]!.realCommerceIndex < 101,
      `expected smooth productivity M0->M1 commerce, got ${pc.history[1]!.realCommerceIndex}`,
    );
    assert.notEqual(pc.coffeeLedger.appreciationDuringCyclePct, 1.2);

    const pcLowMargin = runBitcoinEconSim(
      { ...BITCOIN_ECON_PRESETS.productivity_control.params, merchantMarginPct: 5 },
      120,
    );
    const pcHighMargin = runBitcoinEconSim(
      { ...BITCOIN_ECON_PRESETS.productivity_control.params, merchantMarginPct: 40 },
      120,
    );
    assert.ok(pcHighMargin.latest.realCommerceIndex > pcLowMargin.latest.realCommerceIndex);

    const pcLowL2 = runBitcoinEconSim(
      { ...BITCOIN_ECON_PRESETS.productivity_control.params, l2Scaling: 0 },
      120,
    );
    const pcHighL2 = runBitcoinEconSim(
      { ...BITCOIN_ECON_PRESETS.productivity_control.params, l2Scaling: 100 },
      120,
    );
    assert.ok(pcHighL2.latest.realCommerceIndex > pcLowL2.latest.realCommerceIndex);

    const pcLowWave = runBitcoinEconSim(
      { ...BITCOIN_ECON_PRESETS.productivity_control.params, speculativeWave: 0 },
      120,
    );
    const pcHighWave = runBitcoinEconSim(
      { ...BITCOIN_ECON_PRESETS.productivity_control.params, speculativeWave: 100 },
      120,
    );
    assert.ok(pcHighWave.latest.volatilityPct > pcLowWave.latest.volatilityPct);
  });
});
