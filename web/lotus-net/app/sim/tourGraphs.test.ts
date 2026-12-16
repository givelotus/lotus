import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runDemandSurgeCoffeeSim } from './demandSurgeSim.ts';
import { runGlobalProxyAbmEnsemble } from './globalProxyAbm.ts';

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
  it('bitcoin is the most volatile with the deepest trough', () => {
    assert.ok(std(logReturns(sim.btc)) > std(logReturns(sim.lotus)));
    assert.ok(std(logReturns(sim.btc)) > std(logReturns(sim.fiat)));
    assert.ok(Math.min(...sim.btc) < Math.min(...sim.lotus));
  });
});

describe('economic-rapture-presets.json parity', () => {
  const presets = JSON.parse(
    fs.readFileSync(new URL('../data/economic-rapture-presets.json', import.meta.url), 'utf8'),
  );
  const compact = (v: unknown): unknown => {
    if (typeof v === 'number') return Number.isFinite(v) && v !== 0 ? Number(v.toPrecision(5)) : v;
    if (Array.isArray(v)) return v.map(compact);
    if (v && typeof v === 'object')
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, compact(x)]));
    return v;
  };
  for (const regime of ['slow', 'modest', 'fast'] as const) {
    it(`${regime} matches the live ABM ensemble`, { timeout: 120_000 }, () => {
      const live = compact(
        runGlobalProxyAbmEnsemble({
          regime,
          committedMinorityPct: 6,
          cohortCount: 1024,
          years: 60,
          seeds: 15,
        }),
      );
      assert.deepEqual(JSON.parse(JSON.stringify(live)), presets[regime]);
    });
  }
});
