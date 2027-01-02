/// <reference lib="webworker" />
import { runForecast, withHouseholds, type ForecastOptions, type ForecastView } from "./raptureForecast";

export interface ForecastRequest {
  runId: number;
  options: ForecastOptions;
}

export interface ForecastResponse {
  runId: number;
  result: ForecastView;
}

self.addEventListener("message", (ev: MessageEvent<ForecastRequest>) => {
  const { runId, options } = ev.data;
  self.postMessage({ runId, result: withHouseholds(runForecast(options), options) } satisfies ForecastResponse);
});
