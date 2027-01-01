// Builds app/data/economic-rapture.json, the data behind the economic-rapture
// infographic (app/components/EconomicRaptureInfographic.vue).
//
// Inputs are the monetary-simulation outputs in docs/lotus/research/monetary-sim:
//   rapture-paths.json    adoption and price paths on the accepted issuance rules
//   reference-paths.json  fixed against moving reference under a forced 100x hardware leap
//   apps.json             the first three years with and without the apps (lotus_monetary_apps.py)
// The issuance constants are the accepted set in docs/lotus/decisions/issuance-and-time.md.
//
// Run from web/lotus-net after the simulation outputs change:
//   node scripts/economic-rapture-data.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const sim = new URL('../../../docs/lotus/research/monetary-sim/', import.meta.url)
const read = name => JSON.parse(readFileSync(new URL(name, sim), 'utf8'))
const paths = read('rapture-paths.json')
const reference = read('reference-paths.json')
const apps = read('apps.json')

const BOOTSTRAP_RESERVE_XPI = 42e12
const BOOTSTRAP_SHIFT = 22
const BASE_TAIL_XPI = 2_400_000
const BLOCK_SECONDS = 120
const YEAR_SECONDS = 31_557_600
const LEAP_YEAR = 12 // the forced leap in reference-paths.json (lotus_monetary_reference_charts.py)
const HORIZON_YEARS = 60
// Monetary-model electricity benchmark (calibration.py): 1 AVU = 1 kWh ≈ $0.10 in 2026 USD.
const USD_PER_AVU_2026 = 0.10

const sig = (value, digits = 4) => Number(value.toPrecision(digits))

// A centred nine-month mean (of the logarithm for prices), then every third point:
// each line is the median of about 27 paths, which is jagged month to month.
function thin(values, { log = false, step = 3, window = 9 } = {}) {
  const v = log ? values.map(x => Math.log(Math.max(x, 1e-12))) : values
  const half = Math.floor(window / 2)
  const out = []
  for (let i = 0; i < v.length; i += step) {
    const part = v.slice(Math.max(0, i - half), i + half + 1)
    const mean = part.reduce((a, b) => a + b, 0) / part.length
    out.push(sig(log ? Math.exp(mean) : mean))
  }
  return out
}

const launch = paths.launch
const curves = {}
for (const [name, curve] of Object.entries(paths.curves)) {
  curves[name] = {
    tip: sig(launch + curve.tip, 6),
    t: curve.t.filter((_, i) => i % 3 === 0).map(t => Number((launch + t).toFixed(2))),
    users: { low: thin(curve.N[0]), median: thin(curve.N[1]), high: thin(curve.N[2]) },
    price: thin(curve.P[1], { log: true }),
  }
}

// Price with the leap as a share of the same future without it: free of scale.
const leap = {}
for (const rule of ['fixed', 'moving']) {
  const base = reference[`${rule}|1`].P[1]
  const hit = reference[`${rule}|100`].P[1]
  leap[rule] = base.slice(0, HORIZON_YEARS).map((b, i) => sig(100 * hit[i] / b))
}

const m = paths.milestones
const median = key => ({ year: sig(launch + m[key].year[1], 6), price: sig(m[key].price[1]) })
const data = {
  launch: sig(launch, 7),
  horizonYears: HORIZON_YEARS,
  reserve: BOOTSTRAP_RESERVE_XPI,
  firstBootstrap: sig(BOOTSTRAP_RESERVE_XPI / 2 ** BOOTSTRAP_SHIFT, 9),
  baseTail: BASE_TAIL_XPI,
  bootstrapTauYears: sig(2 ** BOOTSTRAP_SHIFT * BLOCK_SECONDS / YEAR_SECONDS, 6),
  leapYear: LEAP_YEAR,
  usdPerAvu: USD_PER_AVU_2026,
  curves,
  leap,
  // median active users every three months from the accounts counted on 31 December 2026
  firstYears: Object.fromEntries([['none', 'no apps'], ['base', 'both base'], ['high', 'both high']]
    .map(([key, name]) => [key, apps.results[`modest|55 accounts|price effect off|${name}`].quarterly_median])),
  milestones: {
    million: median('1 million'),
    tenMillion: median('10 million'),
    hundredMillion: median('100 million'),
    peak: { price: sig(m['price peak'].price[1]), yearsAfterTipping: sig(m['price peak'].years_after_tipping, 3) },
    year40Price: sig(m['year 40'].price[1]),
  },
}

const out = fileURLToPath(new URL('../app/data/economic-rapture.json', import.meta.url))
writeFileSync(out, JSON.stringify(data) + '\n')
console.log(`wrote ${out}`)
