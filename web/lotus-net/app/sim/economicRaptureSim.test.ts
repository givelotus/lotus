import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runEconomicRaptureEnsemble } from "./economicRaptureSim.ts";

describe("economicRaptureSim (TS port of lotus_monetary_sim.py)", () => {
  it("is deterministic and runs 21 60-year coupled paths quickly", () => {
    const t0 = Date.now();
    const a = runEconomicRaptureEnsemble({ regime: "modest", committedMinorityPct: 6 });
    const elapsed = Date.now() - t0;
    const b = runEconomicRaptureEnsemble({ regime: "modest", committedMinorityPct: 6 });
    assert.deepEqual(a.curves.typical.users.median, b.curves.typical.users.median);
    assert.ok(elapsed < 1000, `Expected <1000ms, got ${elapsed}ms`);
  });

  it("orders Early <= Typical <= Late tipping years and reaches S-curve scale", () => {
    const res = runEconomicRaptureEnsemble({ regime: "modest", committedMinorityPct: 6 });
    const { early, typical, late } = res.curves;
    assert.ok(early.tip !== null && typical.tip !== null);
    assert.ok(early.tip <= typical.tip, `early ${early.tip} <= typical ${typical.tip}`);
    // the slowest third counts too, and it may never take off
    assert.ok(late.tip === null || typical.tip <= late.tip, `typical ${typical.tip} <= late ${late.tip}`);
    assert.ok(typical.users.median.at(-1)! > 1e8, "typical reaches >100M users over 60y");
    assert.ok(res.medianYear40PriceUsd > 1e-4 && res.medianYear40PriceUsd < 10, `realistic settled price: ${res.medianYear40PriceUsd}`);
  });

  it("accelerates tipping when committed minority / grassroots gifting increases", () => {
    const low = runEconomicRaptureEnsemble({ regime: "modest", committedMinorityPct: 2 });
    const high = runEconomicRaptureEnsemble({ regime: "modest", committedMinorityPct: 12 });
    // null: the typical run never takes off
    assert.ok((high.curves.typical.tip ?? Infinity) < (low.curves.typical.tip ?? Infinity), `high ${high.curves.typical.tip} < low ${low.curves.typical.tip}`);
  });
});
