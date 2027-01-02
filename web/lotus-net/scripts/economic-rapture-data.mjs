// Builds app/data/economic-rapture.json, the data behind /economic-rapture/
// (EconomicRaptureInfographic.vue and RaptureForecast.vue), and economic-rapture-regimes.json,
// the same curves for the slow, modest and fast buttons (scripts/precalc-sim-presets.mjs).
// economic-rapture.json also feeds slide 5 of /tour/; gifting-rule.json feeds /gameplan/.
//
// Input: docs/lotus/research/monetary-sim/apps.json (lotus_monetary_apps.py), the forecast from
// the accounts that exist today, with and without the apps.
// The issuance constants are the accepted set in docs/lotus/decisions/issuance-and-time.md.
//
// Run from web/lotus-net after the simulation outputs change:
//   node scripts/economic-rapture-data.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const sim = new URL('../../../docs/lotus/research/monetary-sim/', import.meta.url)
const read = name => JSON.parse(readFileSync(new URL(name, sim), 'utf8'))
const apps = read('apps.json')

const BOOTSTRAP_RESERVE_XPI = 42e12
const BOOTSTRAP_SHIFT = 22
const BASE_TAIL_XPI = 2_400_000
const BLOCK_SECONDS = 120
const YEAR_SECONDS = 31_557_600
const LAUNCH = 2026 + 355 / 365 // 21 December 2026
const HORIZON_YEARS = 60
// Monetary-model electricity benchmark (calibration.py): 1 AVU = 1 kWh ≈ $0.10 in 2026 USD.
const USD_PER_AVU_2026 = 0.10

const sig = (value, digits = 4) => Number(value.toPrecision(digits))

const curve = ({ tip, N, P }, t) => ({
  tip: tip === null ? null : sig(LAUNCH + tip, 6),
  t,
  users: { low: N[0].map(x => sig(x)), median: N[1].map(x => sig(x)), high: N[2].map(x => sig(x)) },
  price: P.map(x => sig(x)),
})
function forecast(regime) {
  const [base, none] = ['base', 'none'].map(name => apps.results[`${regime}|${name}`])
  const t = base.t.map(x => Number((LAUNCH + x).toFixed(2)))
  return {
    launch: sig(LAUNCH, 7),
    runs: apps.draws,
    takeoffPct: Math.round(100 * base.takeoff_within_60_years),
    noAppsTakeoffPct: Math.round(100 * none.takeoff_within_60_years),
    curves: Object.fromEntries(Object.entries(base.curves).map(([name, c]) => [name, curve(c, t)])),
    noApps: curve(none.curves.typical, t),
  }
}
const main = forecast('modest')

// When the typical third passes a size, and the price there
const { t: years, users, price } = main.curves.typical
const passes = (level) => {
  const i = users.median.findIndex(n => n >= level)
  return { year: years[i], price: price[i] }
}
const peakAt = price.indexOf(Math.max(...price))
const result = name => apps.results[`modest|${name}`]
const month36 = name => result(name).users['month 36'][1]
const yearsTo = name => Object.values(result(name).years_to)
  .map(v => ({ years: v.median, sharePct: Math.round(100 * v.within_30_years) }))
const data = {
  ...main,
  horizonYears: HORIZON_YEARS,
  reserve: BOOTSTRAP_RESERVE_XPI,
  firstBootstrap: sig(BOOTSTRAP_RESERVE_XPI / 2 ** BOOTSTRAP_SHIFT, 9),
  baseTail: BASE_TAIL_XPI,
  bootstrapTauYears: sig(2 ** BOOTSTRAP_SHIFT * BLOCK_SECONDS / YEAR_SECONDS, 6),
  leapYear: apps.leap_year,
  usdPerAvu: USD_PER_AVU_2026,
  leap: apps.leap,
  startUsers: apps.start_accounts,
  drivers: apps.drivers.base,
  // median active users every three months
  firstYears: Object.fromEntries(['none', 'base', 'high'].map(name => [name, result(name).quarterly_median])),
  // 50 thousand, 250 thousand, 1 million: median years over every run (null: not within 30) and share within 30
  yearsTo: { none: yearsTo('none'), base: yearsTo('base') },
  // users after three years if xpi.win starts at month 12 instead of 3, brings nobody, or reaches its high case
  xpiWin: {
    later: month36('base|xpi.win starts month 12'),
    nobody: month36('base|without xpi.win'),
    high: month36('base|xpi.win high'),
  },
  withoutLearnGains: month36('base|without LearnGains'),
  apps: {
    firstXpi: apps.first_xpi_3_years,
    starts: Object.fromEntries(Object.entries({ ...apps.inputs.sources, ...apps.inputs.keepers, Rapture: apps.inputs.rapture })
      .map(([name, row]) => [name, row.start])),
    rapture: [0, 1, 2].map(i => sig(100 * apps.inputs.rapture.users[i] * apps.inputs.rapture.writes[i] * apps.inputs.rapture.stay[i])),
    keepers: Object.fromEntries(Object.entries(apps.inputs.keepers)
      .map(([name, row]) => [name, row.use.map((use, i) => sig(100 * use * row.keeps[i]))])),
  },
  milestones: {
    million: passes(1e6),
    tenMillion: passes(1e7),
    hundredMillion: passes(1e8),
    peak: { price: price[peakAt], yearsAfterTipping: sig(years[peakAt] - main.curves.typical.tip, 3) },
  },
}

const write = (name, value) => {
  const out = fileURLToPath(new URL(`../app/data/${name}`, import.meta.url))
  writeFileSync(out, JSON.stringify(value) + '\n')
  console.log(`wrote ${out}`)
}
write('economic-rapture.json', data)
// The gifting rule on /gameplan/: what happens if everybody brings this many people a year
const gifting = (perYear) => {
  const r = result(`base|${perYear} gifts a year`)
  return {
    year: r.median_takeoff === null ? null : Math.floor(LAUNCH + r.median_takeoff),
    yearsFromLaunch: r.median_takeoff,
    takeoffPct: Math.round(100 * r.takeoff_within_60_years),
    year10Avu: sig(r.price_year_10 / USD_PER_AVU_2026, 2),
  }
}
write('gifting-rule.json', {
  hoard: [gifting(0)], quarterly: [gifting(4)], monthly: [gifting(24), gifting(12)], heavy: [gifting(48)],
})
write('economic-rapture-regimes.json', { slow: forecast('slow'), modest: main, fast: forecast('fast') })
