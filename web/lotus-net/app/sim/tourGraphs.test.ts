import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runDemandSurgeCoffeeSim } from './demandSurgeSim.ts';

const std = (a: number[]): number => {
  const m = a.reduce((x, y) => x + y, 0) / a.length;
  return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length);
};
const logReturns = (a: number[]): number[] => a.slice(1).map((v, i) => Math.log(v / a[i]!));

describe('tour Slide 4 demand-surge sim', () => {
  const sim = runDemandSurgeCoffeeSim();
  it('is deterministic with 11 annual samples starting at $5', () => {
    assert.deepEqual(runDemandSurgeCoffeeSim(), sim);
    for (const k of ['fiat', 'btc', 'lotus'] as const) {
      assert.equal(sim[k].length, 11);
      assert.equal(sim[k][0], 5);
    }
  });
  it('fiat erodes purchasing power', () => assert.ok(sim.fiat[10]! > 5));
  it('lotus appreciates smoothly with no clipping inside the 0..9 chart', () => {
    for (let i = 1; i <= 10; i += 1) assert.ok(sim.lotus[i]! < sim.lotus[i - 1]!);
    for (const k of ['fiat', 'btc', 'lotus'] as const)
      for (const v of sim[k]) assert.ok(v > 0 && v < 9, `${k} ${v}`);
  });
  it('lotus endogenous PoW issuance deflates less than the fixed 1/D floor', () => {
    // A pure fixed-supply coin would clear at 5 / 5 = $1.00 after the 5x surge; Lotus's
    // work-responsive tail adds supply on top, so it must land strictly above that floor
    // (but the sqrt(W/A) tail is deliberately bounded, so the lift is modest).
    assert.ok(sim.lotus[10]! > 1.0 && sim.lotus[10]! < 4.0, `lotus[10]=${sim.lotus[10]}`);
    assert.ok(sim.lotus[10]! > 5 / 5);
  });
  it('bitcoin is the most volatile with the deepest trough', () => {
    assert.ok(std(logReturns(sim.btc)) > std(logReturns(sim.lotus)));
    assert.ok(std(logReturns(sim.btc)) > std(logReturns(sim.fiat)));
    assert.ok(Math.min(...sim.btc) < Math.min(...sim.lotus));
  });
});
