import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  BITCOIN_ECON_PRESETS,
  DEFAULT_BITCOIN_ECON_PARAMS,
  runBitcoinEconSim,
} from './bitcoinEconomicsAbm.ts';
import type { BitcoinEconSnapshot } from './bitcoinEconomicsAbm.ts';

describe('bitcoinEconomicsAbm', () => {
  it('is bit-identical and deterministic at t = 120 for the same parameters', () => {
    const runA: BitcoinEconSnapshot = runBitcoinEconSim(DEFAULT_BITCOIN_ECON_PARAMS, 120);
    const runB: BitcoinEconSnapshot = runBitcoinEconSim(DEFAULT_BITCOIN_ECON_PARAMS, 120);

    assert.equal(runA.history.length, 121);
    assert.equal(runA.shops.length, 40);
    assert.equal(runA.shops[0]?.name, "Sam's Coffee Shop");
    assert.equal(runA.lotusShops.length, 40);
    assert.equal(runA.lotusShops[0]?.name, "Sam's Coffee Shop");
    assert.equal(runA.lotusShops[0]?.status, 'open');
    assert.equal(runA.consumers.length, 100);
    assert.deepEqual(runA, runB);
  });

  it('enforces strict 4-year halving cliffs at month 48 and month 96', () => {
    const sim = runBitcoinEconSim(BITCOIN_ECON_PRESETS.halving_cycle.params, 120);

    const m0 = sim.history[0]!;
    const m47 = sim.history[47]!;
    const m48 = sim.history[48]!;
    const m95 = sim.history[95]!;
    const m96 = sim.history[96]!;

    assert.equal(m47.blockSubsidy, m0.blockSubsidy);
    assert.equal(m48.blockSubsidy, m47.blockSubsidy / 2);
    assert.equal(m95.blockSubsidy, m48.blockSubsidy);
    assert.equal(m96.blockSubsidy, m95.blockSubsidy / 2);
    assert.ok(
      m96.securityInstability > m0.securityInstability,
      `expected securityInstability to rise after halvings (${m0.securityInstability} -> ${m96.securityInstability})`,
    );
  });

  it('triggers the Coffee-Shop Trap under coffee_trap preset', () => {
    const sim = runBitcoinEconSim(BITCOIN_ECON_PRESETS.coffee_trap.params, 120);

    assert.equal(sim.coffeeLedger.beansCostBtc, 1.0);
    assert.equal(sim.coffeeLedger.expectedRevenueBtc, 1.21);
    assert.ok(
      sim.coffeeLedger.actualRevenueBtc < 1.0,
      `expected actualRevenueBtc < 1.0, got ${sim.coffeeLedger.actualRevenueBtc}`,
    );
    assert.ok(sim.coffeeLedger.profitOrLossBtc < 0);
    assert.equal(sim.coffeeLedger.verdict, 'hodl_beats_work');

    const disruptedShopsPct = sim.latest.shopsClosedHodlPct + sim.latest.shopsUsdOnlyPct;
    assert.ok(
      disruptedShopsPct > 50,
      `expected shopsClosedHodlPct + shopsUsdOnlyPct > 50, got ${disruptedShopsPct}`,
    );

    // Parallel Lotus universe keeps the same 40 shops healthy and Sam open
    assert.equal(sim.lotusShops.length, 40);
    assert.equal(sim.lotusShops[0]?.status, 'open');
    assert.ok(
      sim.lotusShops[0]!.monthlySales >= 100,
      `expected Sam's Lotus monthlySales >= 100, got ${sim.lotusShops[0]!.monthlySales}`,
    );
    const lotusOpenCount = sim.lotusShops.filter((s) => s.status === 'open').length;
    assert.ok(
      lotusOpenCount >= 36,
      `expected >= 36 of 40 Lotus shops open, got ${lotusOpenCount}`,
    );
  });

  it('keeps coffee shop profitable and real commerce healthy under productivity_control', () => {
    const sim = runBitcoinEconSim(BITCOIN_ECON_PRESETS.productivity_control.params, 120);

    assert.equal(sim.coffeeLedger.verdict, 'profitable');
    assert.ok(
      sim.coffeeLedger.actualRevenueBtc >= sim.coffeeLedger.expectedRevenueBtc,
      `expected actualRevenueBtc >= expectedRevenueBtc (${sim.coffeeLedger.actualRevenueBtc} vs ${sim.coffeeLedger.expectedRevenueBtc})`,
    );
    assert.ok(sim.coffeeLedger.profitOrLossBtc > 0);
    assert.ok(
      sim.latest.realCommerceIndex >= 100,
      `expected healthy realCommerceIndex >= 100, got ${sim.latest.realCommerceIndex}`,
    );
    assert.equal(sim.latest.shopsOpenBtcPct, 100);
  });

  it('shows L1 fee-wall custodialization and persistent Coffee-Shop trap under lightning_wall while Lotus stays open and non-custodial', () => {
    const sim = runBitcoinEconSim(BITCOIN_ECON_PRESETS.lightning_wall.params, 120);
    const baseline = runBitcoinEconSim(
      { ...BITCOIN_ECON_PRESETS.lightning_wall.params, l2Scaling: 0 },
      120,
    );

    assert.ok(
      sim.latest.custodialSharePct > baseline.latest.custodialSharePct + 30,
      `expected custodialSharePct to rise sharply with high l2Scaling (${baseline.latest.custodialSharePct}% -> ${sim.latest.custodialSharePct}%)`,
    );
    assert.ok(
      sim.latest.custodialSharePct >= 40,
      `expected custodialSharePct >= 40%, got ${sim.latest.custodialSharePct}%`,
    );
    assert.ok(
      sim.coffeeLedger.actualRevenueBtc < 1.0,
      `expected coffeeLedger to still fail under monetary appreciation, got ${sim.coffeeLedger.actualRevenueBtc}`,
    );
    assert.notEqual(sim.coffeeLedger.verdict, 'profitable');

    // Paired Lotus comparison
    assert.ok(
      sim.latest.lotus.shopsOpenPct > 85,
      `expected lotus.shopsOpenPct > 85, got ${sim.latest.lotus.shopsOpenPct}`,
    );
    assert.ok(
      sim.latest.lotus.custodialSharePct < 10,
      `expected lotus.custodialSharePct < 10, got ${sim.latest.lotus.custodialSharePct}`,
    );
  });
});
