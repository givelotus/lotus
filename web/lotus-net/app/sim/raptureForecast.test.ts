import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import type { Forecast, ForecastRegime } from "./raptureForecast.ts";
import { runForecast, withHouseholds } from "./raptureForecast.ts";

const read = (name: string) => JSON.parse(fs.readFileSync(new URL(`../data/${name}`, import.meta.url), "utf8"));
const data = read("economic-rapture.json");
const published: Record<ForecastRegime, Forecast> = read("economic-rapture-regimes.json");
const regimes = ["slow", "modest", "fast"] as const;
const options = (regime: ForecastRegime) => ({
  regime, committedMinorityPct: 6, cohortCount: 1024, paths: 192, years: 60, startUsers: data.startUsers, apps: data.drivers,
});

describe("raptureForecast: the interactive model and the published one", () => {
  for (const regime of regimes) {
    it(`${regime}: takes off in the same share of runs, and the middle run has the same size`, () => {
      const live = runForecast(options(regime));
      const page = published[regime];
      for (const key of ["takeoffPct", "noAppsTakeoffPct"] as const) {
        assert.ok(Math.abs(live[key] - page[key]) <= 8, `${key}: live ${live[key]}, published ${page[key]}`);
      }
      const at = (c: Forecast["noApps"], year: number) => c.users.median[c.t.findIndex(t => t >= page.launch + year)]!;
      for (const [a, b] of [[live.curves.typical, page.curves.typical], [live.noApps, page.noApps]] as const) {
        for (const year of [1, 3, 5]) {
          const ratio = at(a, year) / at(b, year);
          assert.ok(ratio > 0.75 && ratio < 1.33, `year ${year}: live ${at(a, year)}, published ${at(b, year)}`);
        }
      }
    });
  }

  it("some runs take off and some do not, more of them with the apps", () => {
    const { takeoffPct, noAppsTakeoffPct } = published.modest;
    assert.ok(noAppsTakeoffPct > 0 && takeoffPct > noAppsTakeoffPct && takeoffPct < 100);
  });

  it("the households add up to the typical path, from the first account to the last year", () => {
    for (const regime of regimes) {
      const { frames, curves } = withHouseholds(published[regime], options(regime));
      assert.ok(Math.abs(frames[0]!.activeUsers - data.startUsers) < 1e-3, `launch ${frames[0]!.activeUsers}`);
      for (const frame of frames.slice(1)) {
        const i = curves.typical.t.findIndex(t => t >= frame.year);
        const [low, high] = [curves.typical.users.median[Math.max(0, i - 1)]!, curves.typical.users.median[i < 0 ? curves.typical.t.length - 1 : i]!]
          .sort((a, b) => a - b);
        assert.ok(frame.activeUsers > low! * 0.99 && frame.activeUsers < high! * 1.01, `${regime} ${frame.year}: ${frame.activeUsers}`);
      }
    }
  });
});
