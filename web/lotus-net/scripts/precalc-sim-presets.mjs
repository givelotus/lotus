#!/usr/bin/env node
/**
 * Deterministically precalculates default preset simulation snapshots for:
 *   1. /economic-rapture/: the published forecast for slow / modest / fast, with the households
 *      and miners along its typical path (raptureForecast)
 *   2. /currency-competition/ (currencyCompetitionAbm: all 5 presets, 11-seed ensemble x 600 months)
 *
 * Keeps mobile initial load and preset switches instant (0 ms) while custom slider
 * changes seamlessly run live in the browser / Web Worker using the exact same engines.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { withHouseholds } from "../app/sim/raptureForecast.ts";
import {
  CURRENCY_COMP_PRESETS,
  runCurrencyCompEnsemble,
} from "../app/sim/currencyCompetitionAbm.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(__dirname, "../app/data");

function roundSig(val, digits = 5) {
  if (typeof val !== "number" || !Number.isFinite(val)) return val;
  if (val === 0) return 0;
  return Number(val.toPrecision(digits));
}

function compactValue(v) {
  if (typeof v === "number") return roundSig(v, 5);
  if (Array.isArray(v)) return v.map(compactValue);
  if (v && typeof v === "object") {
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      out[k] = compactValue(val);
    }
    return out;
  }
  return v;
}

const t0 = performance.now();

// 1. /economic-rapture/ forecasts, as written by scripts/economic-rapture-data.mjs
const readData = name => JSON.parse(fs.readFileSync(path.join(dataDir, name), "utf8"));
const { horizonYears, startUsers } = readData("economic-rapture.json");
const forecastPresets = {};
for (const [regime, forecast] of Object.entries(readData("economic-rapture-regimes.json"))) {
  forecastPresets[regime] = compactValue(withHouseholds(forecast, {
    regime, cohortCount: 1024, committedMinorityPct: 6, years: horizonYears, startUsers,
  }));
}
const rapturePath = path.join(dataDir, "rapture-forecast-presets.json");
fs.writeFileSync(rapturePath, JSON.stringify(forecastPresets) + "\n", "utf8");

// 2. /currency-competition/ all 5 presets (11-seed ensemble x 600 months)
const ENSEMBLE_SEEDS = [2026, 101, 202, 303, 404, 505, 606, 707, 808, 909, 1010];
const MAX_MONTHS = 600;
const currencyPresets = {};
for (const [id, preset] of Object.entries(CURRENCY_COMP_PRESETS)) {
  const ens = runCurrencyCompEnsemble(preset.params, MAX_MONTHS, ENSEMBLE_SEEDS);
  currencyPresets[id] = ens;
}

const currencyPath = path.join(dataDir, "currency-comp-presets.json");
fs.writeFileSync(currencyPath, JSON.stringify(currencyPresets) + "\n", "utf8");

const elapsedMs = (performance.now() - t0).toFixed(0);
const raptureKb = (fs.statSync(rapturePath).size / 1024).toFixed(1);
const currencyKb = (fs.statSync(currencyPath).size / 1024).toFixed(1);
console.log(
  `precalc-sim-presets: generated rapture-forecast-presets.json (${raptureKb} KB) + currency-comp-presets.json (${currencyKb} KB) in ${elapsedMs}ms`,
);
