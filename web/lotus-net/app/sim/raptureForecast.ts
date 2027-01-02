/**
 * The interactive model on /economic-rapture/: the same model as the charts drawn without JavaScript
 * (docs/lotus/tools/lotus_monetary_apps.py), so both take off, or do not, in the same share of runs.
 *
 * economicRaptureSim.ts says how many people use Lotus, and at what price. globalProxyAbm.ts then
 * follows the typical path and says only who they are and which machines mine.
 */
import type { AppDrivers, RaptureCohortCurve, RaptureEnsembleOutput } from "./economicRaptureSim.ts";
import { runEconomicRaptureEnsemble } from "./economicRaptureSim.ts";
import type { GlobalProxyFrame } from "./globalProxyAbm.ts";
import { runGlobalProxyAbm } from "./globalProxyAbm.ts";

export type ForecastRegime = "slow" | "modest" | "fast";

export interface ForecastOptions {
  regime: ForecastRegime;
  committedMinorityPct: number;
  cohortCount: number;
  paths: number;
  years: number;
  startUsers: number;
  apps: AppDrivers;
}

export interface Forecast {
  launch: number;
  runs: number;
  /** share of all runs that take off within the horizon, with and without the apps */
  takeoffPct: number;
  noAppsTakeoffPct: number;
  curves: RaptureEnsembleOutput["curves"];
  /** the typical third without the apps */
  noApps: RaptureCohortCurve;
}

export interface ForecastView extends Forecast {
  cohortCount: number;
  /** half-yearly frames along the typical path */
  frames: GlobalProxyFrame[];
}

export function runForecast(options: ForecastOptions): Forecast {
  const { regime, committedMinorityPct, paths, years, startUsers, apps } = options;
  const base = { regime, committedMinorityPct, paths, years, startUsers, priceEffect: false };
  const withApps = runEconomicRaptureEnsemble({ ...base, apps });
  const without = runEconomicRaptureEnsemble(base);
  return {
    launch: withApps.launch,
    runs: paths,
    takeoffPct: withApps.tippingRatePct,
    noAppsTakeoffPct: without.tippingRatePct,
    curves: withApps.curves,
    noApps: without.curves.typical,
  };
}

/** Log-linear reading of a curve, from the starting value at launch. */
function reader(t: number[], values: number[], launch: number, start: number): (year: number) => number {
  const xs = [launch, ...t];
  const ys = [start, ...values].map(Math.log);
  return (year) => {
    const i = xs.findIndex(x => x >= year);
    if (i === 0) return start;
    if (i < 0) return Math.exp(ys.at(-1)!);
    const f = (year - xs[i - 1]!) / (xs[i]! - xs[i - 1]!);
    return Math.exp(ys[i - 1]! + f * (ys[i]! - ys[i - 1]!));
  };
}

export function withHouseholds(
  forecast: Forecast,
  options: Pick<ForecastOptions, "regime" | "cohortCount" | "committedMinorityPct" | "years" | "startUsers">,
): ForecastView {
  const { typical } = forecast.curves;
  const users = reader(typical.t, typical.users.median, forecast.launch, options.startUsers);
  const price = reader(typical.t, typical.price, forecast.launch, typical.price[0]!);
  const run = runGlobalProxyAbm({
    regime: options.regime,
    cohortCount: options.cohortCount,
    committedMinorityPct: options.committedMinorityPct,
    years: options.years,
    targetUsers: month => users(forecast.launch + month / 12),
  });
  return {
    ...forecast,
    cohortCount: options.cohortCount,
    frames: run.frames.map((frame) => {
      const priceUsd = price(frame.year);
      return { ...frame, priceUsd, priceAvu: frame.priceUsd > 0 ? (priceUsd * frame.priceAvu) / frame.priceUsd : 0 };
    }),
  };
}
