import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  runGlobalProxyAbm,
  runGlobalProxyAbmEnsemble,
} from "./globalProxyAbm.ts";

describe("globalProxyAbm (IMPCD v2 Stratified 1,024-Cohort + 32-Miner ABM)", () => {
  it("1. is bit-identical and deterministic for the same seed and parameters", () => {
    const t0 = Date.now();
    const a = runGlobalProxyAbm({ regime: "modest", committedMinorityPct: 6, seed: 42 });
    const t1 = Date.now();
    const b = runGlobalProxyAbm({ regime: "modest", committedMinorityPct: 6, seed: 42 });
    // The faster of the two: other work on the machine can slow one down.
    const elapsed = Math.min(t1 - t0, Date.now() - t1);
    assert.deepEqual(a.frames, b.frames);
    assert.ok(elapsed < 400, `Single 1,024-cohort 60-year run should finish <400ms, got ${elapsed}ms`);
  });

  it("2. enforces exact 3-pool conservation (flt + sum(mTre) + sTre === issued - burned)", () => {
    const res = runGlobalProxyAbm({ regime: "fast", committedMinorityPct: 10, seed: 77 });
    assert.ok(
      res.maxConservationRelError < 1e-6,
      `Expected conservation rel error < 1e-6, got ${res.maxConservationRelError}`,
    );
    assert.ok(Math.abs(res.totalPopulation - 7_000_250_000) < 1e5, `Total pop ~7.00B, got ${res.totalPopulation}`);
  });

  it("3. enforces regional Thiers vs. Gresham invariants (EM tips before Developed; cap controls widen savings vs. checkout)", () => {
    const freeEm = runGlobalProxyAbm({ regime: "modest", committedMinorityPct: 6, emCapitalControls: 0.1, seed: 101 });
    const controlledEm = runGlobalProxyAbm({ regime: "modest", committedMinorityPct: 6, emCapitalControls: 0.85, seed: 101 });

    // Emerging markets (stratum 1) should tip earlier than Developed economies (stratum 3)
    const emTip = freeEm.stratumTipYears[1];
    const devTip = freeEm.stratumTipYears[3];
    assert.ok(emTip !== null, "Emerging markets should tip");
    if (devTip !== null) {
      assert.ok(emTip <= devTip, `Expected EM tip (${emTip}) <= Developed tip (${devTip})`);
    }

    // Higher capital controls -> lower checkout share relative to savings share (Gresham effect)
    const freeLast = freeEm.frames.at(-1)!.strata[1];
    const ctrlLast = controlledEm.frames.at(-1)!.strata[1];
    assert.ok(
      ctrlLast.checkoutSharePct < freeLast.checkoutSharePct,
      `Controlled EM checkout (${ctrlLast.checkoutSharePct.toFixed(1)}%) should be < free EM (${freeLast.checkoutSharePct.toFixed(1)}%)`,
    );
  });

  it("4. prevents miner winner-take-all and handles 100x ASIC shock without NaN/divergence", () => {
    const normal = runGlobalProxyAbm({ regime: "modest", committedMinorityPct: 6, seed: 202 });
    const shock = runGlobalProxyAbm({ regime: "modest", committedMinorityPct: 6, shock: "asic", seed: 202 });
    const lastMiners = normal.frames.at(-1)!.miners;
    assert.ok(lastMiners.activeOperators >= 4, `Expected >=4 active miners, got ${lastMiners.activeOperators}`);
    assert.ok(lastMiners.maxOperatorSharePct < 85, `No single miner should own 100%, got ${lastMiners.maxOperatorSharePct.toFixed(1)}%`);
    for (const f of shock.frames) {
      assert.ok(Number.isFinite(f.priceUsd) && f.priceUsd > 0, `Finite positive price at ${f.year}`);
      assert.ok(f.miners.tailRatio <= 725, `Tail ratio bounded by MAX_TAIL_RATIO`);
    }
    const launchRatio = normal.frames[0]!.priceUsd / normal.frames[1]!.priceUsd;
    assert.ok(
      launchRatio < 5,
      `Launch frame should not show an artificial initial price crash (t0/t1=${launchRatio.toFixed(2)})`,
    );
  });

  it("5. respects lotusEnabled=false and monotonicity on Committed XPI Minority", () => {
    const disabled = runGlobalProxyAbm({ lotusEnabled: false, committedMinorityPct: 12, seed: 55 });
    for (const f of disabled.frames) {
      assert.equal(f.activeUsers, 0);
      assert.equal(f.priceUsd, 0);
    }

    const low = runGlobalProxyAbmEnsemble({ regime: "modest", committedMinorityPct: 2, seeds: 9 });
    const high = runGlobalProxyAbmEnsemble({ regime: "modest", committedMinorityPct: 12, seeds: 9 });
    const lowEnd = low.curves.typical.users.median.at(-1)!;
    const highEnd = high.curves.typical.users.median.at(-1)!;
    assert.ok(
      (high.curves.typical.tip !== null && low.curves.typical.tip !== null && high.curves.typical.tip <= low.curves.typical.tip) ||
        highEnd >= lowEnd,
      `Higher committed minority should accelerate tipping or increase adoption (low tip=${low.curves.typical.tip}, high tip=${high.curves.typical.tip})`,
    );
  });

  it("6. produces Early <= Typical <= Late tipping and realistic AVU equilibrium in 15-seed LHS ensemble", () => {
    const t0 = Date.now();
    const streamed: number[] = [];
    const ens = runGlobalProxyAbmEnsemble({
      regime: "modest",
      committedMinorityPct: 6,
      seeds: 15,
      onProgress: (p) => streamed.push(p.seedsCompleted),
    });
    const elapsed = Date.now() - t0;
    assert.deepEqual(streamed, [1, 3, 7, 15]);
    assert.ok(ens.curves.early.tip !== null && ens.curves.typical.tip !== null);
    assert.ok(ens.curves.early.tip! <= ens.curves.typical.tip!);
    if (ens.curves.late.tip !== null) {
      assert.ok(ens.curves.typical.tip! <= ens.curves.late.tip!);
    }
    const yr40Avu = ens.medianYear40PriceUsd / 0.10;
    assert.ok(yr40Avu > 0.005 && yr40Avu < 5.0, `Realistic AVU equilibrium band, got ${yr40Avu.toFixed(4)} AVU`);
    console.log(
      `15-seed 1,024-cohort ensemble: ${elapsed}ms | tips=${ens.curves.early.tip}/${ens.curves.typical.tip}/${ens.curves.late.tip} | yr40=${yr40Avu.toFixed(3)} AVU | strataTips=${JSON.stringify(ens.stratumTipYears)}`,
    );
  });
});
