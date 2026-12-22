#!/usr/bin/env node
/**
 * Deterministically precalculates default preset simulation snapshots for:
 *   1. /economic-rapture/ (globalProxyAbm: slow / modest / fast, 1,024 cohorts, 15 seeds)
 *   2. /currency-competition/ (currencyCompetitionAbm: all 5 presets, 11-seed ensemble x 600 months)
 *
 * Keeps mobile initial load and preset switches instant (0 ms) while custom slider
 * changes seamlessly run live in the browser / Web Worker using the exact same engines.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { runGlobalProxyAbmEnsemble } from "../app/sim/globalProxyAbm.ts";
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

// 1. /economic-rapture/ default 3 regimes (1,024 cohorts, 6% committed minority, 15 seeds)
const rapturePresets = {};
for (const regime of ["slow", "modest", "fast"]) {
  const ens = runGlobalProxyAbmEnsemble({
    regime,
    committedMinorityPct: 6,
    cohortCount: 1024,
    years: 60,
    seeds: 15,
  });
  rapturePresets[regime] = compactValue(ens);
}

const rapturePath = path.join(dataDir, "economic-rapture-presets.json");
fs.writeFileSync(rapturePath, JSON.stringify(rapturePresets) + "\n", "utf8");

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
  `precalc-sim-presets: generated economic-rapture-presets.json (${raptureKb} KB) + currency-comp-presets.json (${currencyKb} KB) in ${elapsedMs}ms`,
);
