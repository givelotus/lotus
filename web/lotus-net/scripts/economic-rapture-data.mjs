// Builds app/data/economic-rapture.json, the data behind the economic-rapture
// infographic (app/components/EconomicRaptureInfographic.vue).
//
// Inputs are the monetary-simulation outputs in docs/lotus-v2/research/monetary-sim:
//   rapture-paths.json    adoption and price paths on the accepted issuance rules under the
//                         assumptions it records (attention burn, growing reachable population),
//                         and the same paths with no attention burn (no_burn)
//   reference-paths.json  fixed against moving reference under a forced 100x hardware leap
// The issuance constants are the accepted set in docs/lotus-v2/decisions/issuance-and-time.md.
//
// Run from web/lotus-net after the simulation outputs change:
//   node scripts/economic-rapture-data.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const sim = new URL('../../../docs/lotus-v2/research/monetary-sim/', import.meta.url)
const read = name => JSON.parse(readFileSync(new URL(name, sim), 'utf8'))
const paths = read('rapture-paths.json')
const reference = read('reference-paths.json')

const BOOTSTRAP_RESERVE_XPI = 42e12
const BOOTSTRAP_SHIFT = 22
const BASE_TAIL_XPI = 2_400_000
const BLOCK_SECONDS = 120
const YEAR_SECONDS = 31_557_600
const LEAP_YEAR = 12 // the forced leap in reference-paths.json (lotus_monetary_reference_charts.py)
const HORIZON_YEARS = 60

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
    // the same paths with no attention spending burned
    priceNoBurn: thin(paths.no_burn.curves[name].P[1], { log: true }),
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
const burn = paths.assumptions.attention_burn
const reach = paths.assumptions.ceiling_growth
const after = paths.after_tipping
const plain = paths.no_burn.after_tipping
const median = key => ({ year: sig(launch + m[key].year[1], 6), price: sig(m[key].price[1]) })

// The page's sentences state directions (rises, falls, below its peak). Refuse to build
// if a new run reverses one, so the copy cannot contradict the numbers.
const typicalBack = after.from_surge_peak.typical.change
const directions = [
  after.price_per_year[0] > 0, after.price_per_year[1] > 0,
  plain.price_per_year[0] < 0, plain.price_per_year[1] < 0, typicalBack < 0,
]
if (directions.includes(false)) throw new Error('a trend changed sign: reword raptureInfographic.balance.result in every locale')

// Price from each path's own tipping point on, monthly, as simulated: no smoothing.
const aligned = paths.aligned
const data = {
  launch: sig(launch, 7),
  horizonYears: HORIZON_YEARS,
  reserve: BOOTSTRAP_RESERVE_XPI,
  firstBootstrap: sig(BOOTSTRAP_RESERVE_XPI / 2 ** BOOTSTRAP_SHIFT, 9),
  baseTail: BASE_TAIL_XPI,
  bootstrapTauYears: sig(2 ** BOOTSTRAP_SHIFT * BLOCK_SECONDS / YEAR_SECONDS, 6),
  leapYear: LEAP_YEAR,
  // The assumptions behind the paths, as recorded by lotus_monetary_rapture.py.
  assumptions: {
    // Dollars burned for attention per person per year at each path's tipping point (medians).
    attentionUsdAtTipping: {
      median: sig(burn.usd_at_tipping[1], 3),
      early: sig(burn.usd_at_tipping_by_group.early, 3),
      typical: sig(burn.usd_at_tipping_by_group.typical, 3),
      late: sig(burn.usd_at_tipping_by_group.late, 3),
    },
    attentionGrowth: burn.ad_growth,
    // The same spending later on, in the published run: medians per person per year, and the
    // share of the market value of all XPI burned for attention per year.
    attentionUsdAtYear: Object.fromEntries([20, 40, 60].map(y => [y, sig(burn.size_in_headline_run[`year ${y}`].usd_per_user_per_year, 3)])),
    attentionShareOfValueAtYear40: sig(burn.size_in_headline_run['year 40'].share_of_market_value_per_year, 2),
    reachableAtLaunch: reach.users_at_launch,
    reachableGrowth: reach.per_year,
  },
  // Median yearly price change of the paths that tip, in the two decades after the tipping point.
  afterTipping: {
    years: after.years,
    pricePerYear: after.price_per_year.map(v => sig(v, 3)),
    pricePerYearNoBurn: plain.price_per_year.map(v => sig(v, 3)),
    shareFalling: sig(after.share_of_paths_falling_first_decade, 3),
    typicalFromSurgePeak: sig(typicalBack, 3),
    surgePeak: sig(after.from_surge_peak.all.surge_peak_usd),
    decadeLater: sig(after.from_surge_peak.all.price_usd_13_years_after),
    t: aligned.all.P[1].map((_, i) => Number((i * aligned.step_years).toFixed(3))),
    low: aligned.all.P[0].map(v => sig(v)),
    median: aligned.all.P[1].map(v => sig(v)),
    high: aligned.all.P[2].map(v => sig(v)),
    noBurn: aligned.all.P_no_burn.map(v => sig(v)),
  },
  curves,
  leap,
  milestones: {
    million: median('1 million'),
    tenMillion: median('10 million'),
    hundredMillion: median('100 million'),
    peak: { price: sig(m['surge peak'].price[1]), yearsAfterTipping: sig(m['surge peak'].years_after_tipping, 3) },
    year40Price: sig(m['year 40'].price[1]),
    year60Price: sig(m['year 60'].price[1]),
  },
}

const out = fileURLToPath(new URL('../app/data/economic-rapture.json', import.meta.url))
writeFileSync(out, JSON.stringify(data) + '\n')
console.log(`wrote ${out}`)
