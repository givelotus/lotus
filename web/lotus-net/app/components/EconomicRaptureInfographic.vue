<script setup>
import { useI18n } from "vue-i18n"
import data from "../data/economic-rapture.json"
import {
  CURRENCY_COMP_PRESETS,
  runCurrencyCompSim,
} from "../sim/currencyCompetitionAbm"

// The economic-rapture infographic. Every figure comes from the monetary simulation
// (scripts/economic-rapture-data.mjs); nothing here is a forecast, and the disclaimer
// stays beside the highlight wherever the component is used.
const props = defineProps({
  // Inside an article the figure links to its own full-viewport page.
  embedded: { type: Boolean, default: false },
  headingLevel: { type: Number, default: 1 },
})

const { t, locale } = useI18n({ useScope: "global" })
const lp = useLocalizedHref()
const k = key => t(`raptureInfographic.${key}`)

const shareCopied = ref(false)
let shareResetTimer = null

// Live multi-seed ABM + synchronized infographic playback (progressive enhancement: SSR/no-JS renders full static charts)
const isHydrated = ref(false)
const playing = ref(false)
const speed = ref(2)
const playheadYear = ref(null)
const abmMinorityPct = ref(6)
let playTimer = null
let startDelayTimer = null

const ABM_SEEDS = [11, 23, 37, 53, 71, 89, 107, 131, 157]
const ABM_HORIZON_YEARS = 30
const ABM_STEPS = ABM_HORIZON_YEARS * 12 // 360 months (2026..2056)
const ABM_LAUNCH_USD = 0.0001 // xpiPriceIndex = 100 corresponds to $0.0001 (0.001 AVU)

const liveAbmEnsemble = computed(() => {
  if (!isHydrated.value || props.embedded) return null
  const runs = ABM_SEEDS.map(seed =>
    runCurrencyCompSim(
      {
        ...CURRENCY_COMP_PRESETS.emerging_crisis.params,
        agentCount: 100,
        intransigentMinorityPct: abmMinorityPct.value,
        seedMiningGifting: Math.min(90, 20 + abmMinorityPct.value * 4),
        seed,
      },
      ABM_STEPS,
    ),
  )
  // Sort runs by tipping speed (earliest tippingMonth first, then highest final users)
  const sorted = [...runs].sort((a, b) => {
    const ta = a.tippingMonth ?? 9999
    const tb = b.tippingMonth ?? 9999
    if (ta !== tb) return ta - tb
    return b.latest.activeNetworkParticipants - a.latest.activeNetworkParticipants
  })
  const groups = {
    early: sorted.slice(0, 3),
    typical: sorted.slice(3, 6),
    late: sorted.slice(6, 9),
  }
  const sampleMonths = []
  for (let m = 0; m <= ABM_STEPS; m += 3) sampleMonths.push(m)
  const tArr = sampleMonths.map(m => Number((data.launch + m / 12).toFixed(2)))

  const buildCohort = (cohortRuns) => {
    const usersMed = []
    const usersLow = []
    const usersHigh = []
    const priceUsd = []
    for (const m of sampleMonths) {
      const us = cohortRuns.map(r => r.history[m]?.activeNetworkParticipants ?? 1000).sort((a, b) => a - b)
      const ps = cohortRuns.map(r => ((r.history[m]?.xpiPriceIndex ?? 100) / 100) * ABM_LAUNCH_USD).sort((a, b) => a - b)
      usersLow.push(us[0])
      usersMed.push(us[Math.floor(us.length / 2)])
      usersHigh.push(us[us.length - 1])
      priceUsd.push(Math.max(1e-5, ps[Math.floor(ps.length / 2)]))
    }
    const tips = cohortRuns.map(r => r.tippingMonth).filter(x => x !== null).sort((a, b) => a - b)
    const tipMonth = tips.length > 0 ? tips[Math.floor(tips.length / 2)] : null
    return {
      t: tArr,
      tip: tipMonth !== null ? data.launch + tipMonth / 12 : null,
      users: { low: usersLow, median: usersMed, high: usersHigh },
      price: priceUsd,
    }
  }

  const abmCurves = {
    early: buildCohort(groups.early),
    typical: buildCohort(groups.typical),
    late: buildCohort(groups.late),
  }
  const medianRun = sorted[4] ?? sorted[0]
  return { curves: abmCurves, medianRun, xMin: data.launch, xMax: data.launch + ABM_HORIZON_YEARS }
})

const activeXMin = computed(() => liveAbmEnsemble.value ? liveAbmEnsemble.value.xMin : xMin)
const activeXMax = computed(() => liveAbmEnsemble.value ? liveAbmEnsemble.value.xMax : xMax)
const activeXAxis = computed(() => {
  if (!liveAbmEnsemble.value) return xAxis
  const ticks = [2026, 2032, 2038, 2044, 2050, 2056].map(v => ({ v, label: String(v) }))
  return { min: activeXMin.value, max: activeXMax.value, ticks, narrowEvery: 2 }
})

const liveFraction = computed(() => {
  if (playheadYear.value === null) return 1
  return Math.max(0, Math.min(1, (playheadYear.value - activeXMin.value) / (activeXMax.value - activeXMin.value)))
})

const liveAbmStep = computed(() => {
  const hist = liveAbmEnsemble.value?.medianRun.history
  if (!hist || hist.length === 0) return null
  const idx = Math.min(hist.length - 1, Math.round(liveFraction.value * (hist.length - 1)))
  return hist[idx] ?? hist[hist.length - 1]
})

const liveTownTiles = computed(() => {
  const step = liveAbmStep.value
  const total = 150
  if (!step) return Array(total).fill("usd")
  const xpiCount = Math.round((step.xpiAcceptancePct / 100) * total)
  const btcCount = Math.min(total - xpiCount, Math.round((step.btcSavingsSharePct / 100) * total * 0.5))
  const tiles = []
  for (let i = 0; i < total; i += 1) {
    const hash = ((i * 73 + 19) % total)
    if (hash < xpiCount) tiles.push("xpi")
    else if (hash < xpiCount + btcCount) tiles.push("btc")
    else tiles.push("usd")
  }
  return tiles
})

const liveMacroAtPlayhead = computed(() => {
  const step = liveAbmStep.value
  const yr = playheadYear.value ?? activeXMax.value
  if (step) {
    const priceUsd = Math.max(1e-5, ((step.xpiPriceIndex ?? 100) / 100) * ABM_LAUNCH_USD)
    return {
      year: Math.floor(yr),
      users: compactLong(Math.max(1000, Math.round(step.activeNetworkParticipants ?? 1000))),
      priceAvu: avu(priceUsd),
      priceUsd: cents(priceUsd),
      townXpiPct: `${Math.round(step.xpiAcceptancePct)}%`,
    }
  }
  const idx = typical.t.findIndex(v => v >= yr)
  const i = idx < 0 ? typical.t.length - 1 : idx
  return {
    year: Math.floor(yr),
    users: compactLong(Math.max(1000, Math.round(typical.users.median[i] ?? 0))),
    priceAvu: avu(typical.price[i] ?? milestones.year40Price),
    priceUsd: cents(typical.price[i] ?? milestones.year40Price),
    townXpiPct: "0%",
  }
})

function stopPlayback() {
  playing.value = false
  if (startDelayTimer) {
    clearTimeout(startDelayTimer)
    startDelayTimer = null
  }
  if (playTimer) {
    clearInterval(playTimer)
    playTimer = null
  }
}

function startPlayback() {
  stopPlayback()
  if (playheadYear.value === null || playheadYear.value >= activeXMax.value) {
    playheadYear.value = activeXMin.value
  }
  playing.value = true
  playTimer = setInterval(() => {
    const stepYr = 0.25 * speed.value
    if ((playheadYear.value ?? activeXMin.value) + stepYr >= activeXMax.value) {
      playheadYear.value = activeXMax.value
      stopPlayback()
      return
    }
    playheadYear.value = Number(((playheadYear.value ?? activeXMin.value) + stepYr).toFixed(2))
  }, 90)
}

function togglePlayback() {
  if (playing.value) stopPlayback()
  else startPlayback()
}

function onScrubYear(ev) {
  stopPlayback()
  playheadYear.value = Number(ev.target.value)
}

onMounted(() => {
  if (props.embedded) return
  isHydrated.value = true
  playheadYear.value = data.launch
  startDelayTimer = setTimeout(() => {
    startDelayTimer = null
    startPlayback()
  }, 450)
})

onBeforeUnmount(() => {
  if (shareResetTimer) clearTimeout(shareResetTimer)
  stopPlayback()
})
async function sharePage() {
  if (typeof window === "undefined") return
  const url = window.location.href
  const title = k("title")
  const text = `${k("highlight.free")} ${k("highlight.act")}`
  if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
    try {
      await navigator.share({ title, text, url })
      return
    } catch (err) {
      if (err?.name === "AbortError") return
      // Share unavailable; fall back to clipboard copy.
    }
  }
  try {
    await navigator.clipboard.writeText(url)
    shareCopied.value = true
    clearTimeout(shareResetTimer)
    shareResetTimer = setTimeout(() => { shareCopied.value = false }, 2600)
  } catch {
    // Ignore clipboard failure in restricted contexts.
  }
}

const COLORS = { early: "#00a383", typical: "#6b0080", late: "#e0621f", hyper: "#b81d3a", fixed: "#8a8390", purple: "#6b0080" }
const ORDER = ["early", "typical", "late"]
const USD_PER_AVU = data.usdPerAvu ?? 0.1
const INFLATION_SCENARIOS = [
  { key: "real", rate: 0, color: COLORS.purple, dash: "5 5" },
  { key: "moderate", rate: 0.03, color: COLORS.early },
  { key: "high", rate: 0.08, color: COLORS.late },
  { key: "hyper", rate: 0.50, color: COLORS.hyper, clipMax: true },
]

const titleTag = computed(() => `h${props.headingLevel}`)
const sectionTag = computed(() => `h${props.headingLevel + 1}`)
const phaseTag = computed(() => `h${props.headingLevel + 2}`)

const number = options => new Intl.NumberFormat(locale.value, options)
const year = value => String(Math.floor(value))
const compactLong = value => number({ notation: "compact", compactDisplay: "long", maximumSignificantDigits: 3 }).format(value)
const compactShort = value => number({ notation: "compact", maximumSignificantDigits: 3 }).format(value)
const percent = value => number({ style: "percent", maximumFractionDigits: 0 }).format(value / 100)
const dollars = (value, compact = false) => number({
  style: "currency",
  currency: "USD",
  ...(compact ? { notation: "compact", maximumSignificantDigits: 3 } : { maximumFractionDigits: value < 10 ? 2 : 0 }),
}).format(value)
function cents(usd, tick = false) {
  const c = usd * 100
  if (c >= 100) return dollars(usd, tick || usd >= 1000)
  const options = tick ? { maximumSignificantDigits: 1 }
    : c >= 10 ? { maximumFractionDigits: 0 }
    : c >= 1 ? { minimumFractionDigits: 1, maximumFractionDigits: 1 }
    : c >= 0.01 ? { maximumSignificantDigits: 2 }
    : { maximumSignificantDigits: 1 }
  return t("raptureInfographic.units.cents", { n: number(options).format(c) })
}
function avu(usd, tick = false) {
  const val = usd / USD_PER_AVU
  if (tick) {
    if (val >= 1) return t("raptureInfographic.units.avu", { n: number({ maximumSignificantDigits: 1 }).format(val) })
    if (val >= 0.001) return number({ maximumSignificantDigits: 1 }).format(val)
    const exp = Math.round(Math.log10(val))
    const sup = String(exp).replace("-", "−").replace(/\d/g, d => "⁰¹²³⁴⁵⁶⁷⁸⁹"[d])
    return `10${sup}`
  }
  const options = val >= 10 ? { maximumFractionDigits: 0 }
    : val >= 1 ? { minimumFractionDigits: 1, maximumFractionDigits: 1 }
    : val >= 0.01 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 }
    : val >= 0.001 ? { minimumFractionDigits: 3, maximumFractionDigits: 3 }
    : { maximumSignificantDigits: 1 }
  return t("raptureInfographic.units.avu", { n: number(options).format(val) })
}
const nominalAtYear = (realUsd, rate, years) => realUsd * Math.pow(1 + rate, years)

const curves = data.curves
const typical = curves.typical
const xMin = data.launch
const xMax = Math.floor(data.launch) + data.horizonYears
const decades = [2030, 2040, 2050, 2060, 2070, 2080].map(v => ({ v, label: String(v) }))
const xAxis = { min: xMin, max: xMax, ticks: decades, narrowEvery: 2 }
const tipIndex = typical.t.findIndex(value => value >= typical.tip)
const tipYears = Object.fromEntries(ORDER.map(name => [name, year(curves[name].tip)]))
const milestones = data.milestones

const stats = computed(() => [
  { value: compactLong(data.reserve), label: k("stats.reserve") },
  { value: `${tipYears.early}–${year(typical.tip + 2)}`, label: k("stats.window") },
  {
    value: t("raptureInfographic.units.under", { value: avu(0.0001) }),
    label: t("raptureInfographic.stats.before", { usd: cents(0.0001) }),
  },
  {
    value: t("raptureInfographic.units.about", { value: avu(milestones.year40Price) }),
    label: t("raptureInfographic.stats.after", { usd: cents(milestones.year40Price) }),
  },
])

const bootstrap = (() => {
  const years = [], tail = [], total = []
  for (let elapsed = 0; elapsed <= data.horizonYears; elapsed += 0.5) {
    years.push(data.launch + elapsed)
    tail.push(data.baseTail)
    total.push(data.baseTail + data.firstBootstrap * Math.exp(-elapsed / data.bootstrapTauYears))
  }
  return { years, tail, total, zero: years.map(() => 0) }
})()
const leapYears = data.leap.fixed.map((_, i) => data.launch + i + 1)
const leapEnd = { moving: data.leap.moving.at(-1), fixed: data.leap.fixed.at(-1) }

const activeCurves = computed(() => liveAbmEnsemble.value ? liveAbmEnsemble.value.curves : curves)
const activeTypical = computed(() => activeCurves.value.typical)
const activeTipYears = computed(() =>
  Object.fromEntries(
    ORDER.map(name => [
      name,
      activeCurves.value[name].tip ? year(activeCurves.value[name].tip) : "—",
    ]),
  ),
)

const inflationSeries = computed(() => INFLATION_SCENARIOS.map(scenario => {
  const typ = activeTypical.value
  const y = typ.price.map((p, i) => nominalAtYear(p, scenario.rate, Math.max(0, typ.t[i] - data.launch)))
  const endVal = y.at(-1)
  return {
    x: typ.t,
    y,
    color: scenario.color,
    dash: scenario.dash,
    width: scenario.key === "hyper" ? 3 : 2.6,
    clipMax: scenario.clipMax,
    end: scenario.clipMax ? `${dollars(1e6, true)}+` : cents(endVal),
  }
}))

const inflationTable = computed(() => [
  ...INFLATION_SCENARIOS.map(scenario => ({
    key: scenario.key,
    color: scenario.color,
    label: k(`avu.rows.${scenario.key}`),
    avu: avu(milestones.year40Price),
    usd: cents(nominalAtYear(milestones.year40Price, scenario.rate, 40)),
  })),
  {
    key: "cagan",
    color: COLORS.hyper,
    label: k("avu.rows.cagan"),
    avu: avu(milestones.year40Price),
    usd: k("avu.caganValue"),
  },
])

const charts = computed(() => {
  const c = activeCurves.value
  const typ = activeTypical.value
  const tYrs = activeTipYears.value
  const maxUsers = Math.max(1e9, ...ORDER.map(name => Math.max(...c[name].users.high)))
  const yUsersMax = maxUsers > 1.1e9 ? 1.5e9 : 1e9
  const yUsersTicks = yUsersMax > 1e9
    ? [0, 3e8, 6e8, 9e8, 1.2e9, 1.5e9].map(v => ({ v, label: compactShort(v) }))
    : [0, 2.5e8, 5e8, 7.5e8, 1e9].map(v => ({ v, label: compactShort(v) }))
  const endTypicalPrice = typ.price.at(-1) ?? milestones.year40Price
  return [
  {
    id: "adoption",
    num: 1,
    title: k("adoption.title"),
    note: k("adoption.note"),
    label: t("raptureInfographic.adoption.alt", {
      users: compactLong(Number((typ.users.median.at(-1) || 1e6).toPrecision(2))),
      early: tYrs.early, typical: tYrs.typical, late: tYrs.late,
    }),
    legend: ORDER.map(name => ({ color: COLORS[name], text: t(`raptureInfographic.adoption.${name}`, { year: tYrs[name] }) })),
    x: activeXAxis.value,
    y: { min: 0, max: yUsersMax, ticks: yUsersTicks },
    areas: ORDER.map(name => ({ x: c[name].t, low: c[name].users.low, high: c[name].users.high, color: COLORS[name] })),
    series: ORDER.map(name => ({
      x: c[name].t, y: c[name].users.median, color: COLORS[name],
      mark: c[name].tip ? { x: c[name].tip, label: tYrs[name], side: name === "late" ? "left" : "right" } : undefined,
    })),
  },
  {
    id: "price",
    num: 2,
    title: k("price.title"),
    note: t("raptureInfographic.price.note", {
      avu: avu(endTypicalPrice),
      usd: cents(endTypicalPrice),
      rate: cents(USD_PER_AVU),
    }),
    label: t("raptureInfographic.price.alt", {
      start: avu(0.0001), tip: avu(typ.price[Math.min(tipIndex, typ.price.length - 1)] ?? 0.001),
      peak: avu(Math.max(...typ.price)), settle: avu(endTypicalPrice),
    }),
    legend: ORDER.map(name => ({ color: COLORS[name], text: k(`price.${name}`) })),
    x: activeXAxis.value,
    y: {
      min: 1e-5, max: 10, log: true,
      ticks: [1e-5, 1e-4, 1e-3, 1e-2, 1e-1, 1, 10].map(v => ({ v, label: avu(v * USD_PER_AVU, true) })),
    },
    series: ORDER.map(name => ({
      x: c[name].t,
      y: c[name].price.map(p => p / USD_PER_AVU),
      color: COLORS[name],
      mark: c[name].tip ? { x: c[name].tip } : undefined,
    })),
  },
  {
    id: "inflation",
    num: 3,
    title: k("inflation.title"),
    note: t("raptureInfographic.inflation.note", { avu: avu(endTypicalPrice) }),
    label: t("raptureInfographic.inflation.alt", {
      real: cents(nominalAtYear(endTypicalPrice, 0, 30)),
      moderate: cents(nominalAtYear(endTypicalPrice, 0.03, 30)),
      high: cents(nominalAtYear(endTypicalPrice, 0.08, 30)),
      hyper: cents(nominalAtYear(endTypicalPrice, 0.50, 30)),
      avu: avu(endTypicalPrice),
    }),
    legend: INFLATION_SCENARIOS.map(s => ({ color: s.color, dashed: Boolean(s.dash), text: k(`inflation.${s.key}`) })),
    x: activeXAxis.value,
    y: {
      min: 1e-4, max: 1e6, log: true,
      ticks: [1e-4, 1e-2, 1, 1e2, 1e4, 1e6].map(v => ({ v, label: cents(v, true) })),
    },
    series: inflationSeries.value,
  },
  {
    id: "avu",
    isAvuCard: true,
    title: k("avu.title"),
  },
  {
    id: "issuance",
    num: 4,
    title: k("issuance.title"),
    note: t("raptureInfographic.issuance.note", { reserve: compactLong(data.reserve) }),
    label: t("raptureInfographic.issuance.alt", {
      first: compactLong(Number(data.firstBootstrap.toPrecision(2))), tail: compactLong(data.baseTail),
    }),
    legend: [
      { color: COLORS.purple, text: k("issuance.bootstrap") },
      { color: COLORS.early, text: k("issuance.tail") },
      { dashed: true, color: "#6a6170", text: k("issuance.half") },
    ],
    x: xAxis,
    y: { min: 0, max: 13e6, ticks: [0, 2.5e6, 5e6, 7.5e6, 1e7, 1.25e7].map(v => ({ v, label: compactShort(v) })) },
    areas: [
      { x: bootstrap.years, low: bootstrap.zero, high: bootstrap.tail, color: COLORS.early, opacity: 0.8 },
      { x: bootstrap.years, low: bootstrap.tail, high: bootstrap.total, color: COLORS.purple, opacity: 0.85 },
    ],
    vlines: [{ x: data.launch + data.bootstrapTauYears * Math.LN2 }],
  },
  {
    id: "leap",
    num: 5,
    title: k("leap.title"),
    note: k("leap.note"),
    label: t("raptureInfographic.leap.alt", { moving: percent(leapEnd.moving), fixed: percent(leapEnd.fixed) }),
    legend: [
      { color: COLORS.purple, text: k("leap.moving") },
      { color: COLORS.fixed, dashed: true, text: k("leap.fixed") },
      { dashed: true, color: "#6a6170", text: k("leap.event") },
    ],
    x: xAxis,
    y: { min: 0, max: 125, ticks: [0, 25, 50, 75, 100, 125].map(v => ({ v, label: percent(v) })) },
    series: [
      { x: leapYears, y: data.leap.fixed, color: COLORS.fixed, dash: "7 6", end: percent(leapEnd.fixed) },
      { x: leapYears, y: data.leap.moving, color: COLORS.purple, width: 3.4, end: percent(leapEnd.moving) },
    ],
    vlines: [{ x: data.launch + data.leapYear }],
  },
  ]
})

const loop = computed(() => [1, 2, 3, 4, 5].map((step, i) => {
  const angle = -Math.PI / 2 + i * 2 * Math.PI / 5
  return {
    step,
    title: k(`loop.step${step}.title`),
    body: k(`loop.step${step}.body`),
    style: { left: `${50 + 34 * Math.cos(angle)}%`, top: `${50 + 38 * Math.sin(angle)}%` },
  }
}))
// Arcs between the five loop cards, in a 100 x 115 box matching the ring's aspect ratio.
const loopArcs = [0, 1, 2, 3, 4].map(i => {
  const rx = 34, ry = 43.7
  const point = angle => `${(50 + rx * Math.cos(angle)).toFixed(2)} ${(57.5 + ry * Math.sin(angle)).toFixed(2)}`
  const from = -Math.PI / 2 + i * 2 * Math.PI / 5 + 0.36
  const to = -Math.PI / 2 + (i + 1) * 2 * Math.PI / 5 - 0.36
  return `M${point(from)}A${rx} ${ry} 0 0 1 ${point(to)}`
})

const phases = computed(() => [
  {
    name: k("phases.seed.name"),
    when: t("raptureInfographic.phases.seed.when", { year: year(milestones.million.year) }),
    points: [k("phases.seed.point1"), k("phases.seed.point2")],
  },
  {
    name: k("phases.spark.name"),
    when: t("raptureInfographic.phases.spark.when", { from: year(milestones.million.year), to: year(milestones.hundredMillion.year) }),
    points: [
      k("phases.spark.point1"),
      t("raptureInfographic.phases.spark.point2", {
        first: avu(milestones.tenMillion.price),
        second: avu(milestones.hundredMillion.price),
        firstUsd: cents(milestones.tenMillion.price),
        secondUsd: cents(milestones.hundredMillion.price),
      }),
    ],
  },
  {
    name: k("phases.rapture.name"),
    when: t("raptureInfographic.phases.rapture.when", { year: tipYears.typical }),
    hot: true,
    points: [
      t("raptureInfographic.phases.rapture.point1", { users: compactLong(typical.users.median[tipIndex]) }),
      t("raptureInfographic.phases.rapture.point2", {
        price: avu(typical.price[tipIndex]),
        peak: avu(milestones.peak.price),
        years: number().format(Math.round(milestones.peak.yearsAfterTipping)),
      }),
    ],
  },
  {
    name: k("phases.settle.name"),
    when: k("phases.settle.when"),
    points: [
      t("raptureInfographic.phases.settle.point1", {
        price: avu(milestones.year40Price),
        usd: cents(milestones.year40Price),
      }),
      k("phases.settle.point2"),
    ],
  },
])
</script>

<template>
  <div class="ri" :class="{ 'ri-embedded': embedded }">
    <div class="ri-layout">
      <div class="ri-col">
        <div class="ri-intro">
          <p class="ri-eyebrow">{{ k("eyebrow") }}</p>
          <component :is="titleTag" class="ri-title">{{ k("title") }}</component>
          <p class="ri-sub">{{ k("sub") }}</p>
          <div class="ri-highlight">
            <p class="ri-highlight-head">
              <span>{{ k("highlight.free") }}</span>
              <span>{{ k("highlight.act") }}</span>
            </p>
            <p class="ri-highlight-body">{{ k("highlight.body") }}</p>
            <div v-if="!embedded" class="ri-highlight-actions">
              <NuxtLink class="ri-cta-primary" :to="lp('/get-started/')">{{ k("highlight.startCta") }}</NuxtLink>
              <button type="button" class="ri-cta-share" aria-live="polite" @click="sharePage">
                {{ shareCopied ? k("highlight.shared") : k("highlight.shareCta") }}
              </button>
            </div>
            <p class="ri-highlight-disclaimer">{{ k("highlight.disclaimer") }}</p>
          </div>
          <NuxtLink v-if="embedded" class="ri-open" :to="lp('/economic-rapture/')">
            <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d="M3 8V3h5M12 3h5v5M17 12v5h-5M8 17H3v-5" /></svg>
            {{ k("open") }}
          </NuxtLink>
        </div>

        <section class="ri-loop" :aria-label="k('loop.label')">
          <div class="ri-ring">
            <svg viewBox="0 0 100 115" aria-hidden="true" focusable="false">
              <defs>
                <marker id="ri-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                  <path d="M0 0L10 5L0 10z" />
                </marker>
              </defs>
              <ellipse cx="50" cy="57.5" rx="18" ry="15" />
              <path v-for="arc in loopArcs" :key="arc" :d="arc" marker-end="url(#ri-arrow)" />
            </svg>
            <ol>
              <li v-for="item in loop" :key="item.step" :style="item.style">
                <strong>{{ item.step }}. {{ item.title }}</strong>
                <span>{{ item.body }}</span>
              </li>
            </ol>
            <div class="ri-ring-centre">
              <strong>{{ k("loop.centre") }}</strong>
              <span>{{ k("loop.centreBody") }}</span>
            </div>
          </div>
        </section>

        <p class="ri-foot"><strong>{{ k("foot.lead") }}</strong> {{ k("foot.body") }}</p>
      </div>

      <div class="ri-col">
        <ul class="ri-stats">
          <li v-for="stat in stats" :key="stat.label">
            <strong>{{ stat.value }}</strong>
            <span>{{ stat.label }}</span>
          </li>
        </ul>

        <!-- Progressive-enhanced Live ABM + Synchronized Playback Bar (SSR/no-JS hides cleanly) -->
        <section v-if="!embedded && isHydrated" class="ri-live-abm" :aria-label="k('live.title')">
          <div class="ri-live-head">
            <div class="ri-live-controls">
              <button
                type="button"
                class="ri-live-btn ri-live-btn--primary"
                @click="togglePlayback"
              >
                {{ playing ? "❚❚" : "▶" }} {{ k(playing ? "live.pause" : "live.play") }}
              </button>
              <div class="ri-live-speeds" role="group">
                <button
                  v-for="s in [1, 2, 4]"
                  :key="s"
                  type="button"
                  class="ri-live-btn"
                  :class="{ 'ri-live-btn--active': speed === s }"
                  @click="speed = s"
                >
                  {{ s }}×
                </button>
              </div>
              <span class="ri-live-year">{{ liveMacroAtPlayhead.year }}</span>
            </div>
            <div class="ri-live-minority">
              <label for="ri-abm-minority">
                {{ k("live.minorityLabel") }}: <strong>{{ abmMinorityPct }}%</strong>
              </label>
              <input
                id="ri-abm-minority"
                v-model.number="abmMinorityPct"
                type="range"
                min="0"
                max="15"
                step="0.5"
                class="ri-live-range ri-live-range--sm"
              />
            </div>
          </div>

          <input
            type="range"
            :min="activeXMin"
            :max="activeXMax"
            step="0.25"
            :value="playheadYear ?? activeXMax"
            class="ri-live-range"
            :aria-label="k('live.scrubAria')"
            @input="onScrubYear"
          />

          <div class="ri-live-body">
            <div class="ri-live-kpis">
              <div class="ri-live-kpi">
                <span>{{ k("live.kpiUsers") }}</span>
                <strong>{{ liveMacroAtPlayhead.users }}</strong>
              </div>
              <div class="ri-live-kpi">
                <span>{{ k("live.kpiPrice") }}</span>
                <strong>{{ liveMacroAtPlayhead.priceAvu }}</strong>
                <small>{{ liveMacroAtPlayhead.priceUsd }}</small>
              </div>
              <div class="ri-live-kpi ri-live-kpi--lotus">
                <span>{{ k("live.kpiTown") }}</span>
                <strong>{{ liveMacroAtPlayhead.townXpiPct }}</strong>
              </div>
            </div>
            <div class="ri-live-town" :aria-label="k('live.townAria')">
              <div class="ri-town-grid">
                <span
                  v-for="(tile, idx) in liveTownTiles"
                  :key="idx"
                  class="ri-town-tile"
                  :class="`ri-town-tile--${tile}`"
                />
              </div>
              <div class="ri-town-legend">
                <span><i class="ri-dot-sw ri-dot-sw--xpi" /> Lotus (XPI)</span>
                <span><i class="ri-dot-sw ri-dot-sw--btc" /> BTC</span>
                <span><i class="ri-dot-sw ri-dot-sw--usd" /> USD</span>
              </div>
            </div>
          </div>
        </section>

        <div class="ri-charts">
          <section v-for="chart in charts" :key="chart.id" class="ri-chart" :class="{ 'ri-avu-section': chart.isAvuCard }">
            <component :is="sectionTag" class="ri-chart-title">
              <span v-if="chart.num" aria-hidden="true">{{ chart.num }}</span>
              <span v-else class="ri-badge" aria-hidden="true">AVU</span>
              {{ chart.title }}
            </component>
            <div v-if="chart.isAvuCard" class="ri-avu-card">
              <p class="ri-avu-def">
                <strong>{{ k("avu.eq") }}</strong>
                {{ t("raptureInfographic.avu.def", { rate: cents(USD_PER_AVU) }) }}
              </p>
              <p class="ri-avu-why">{{ k("avu.why") }}</p>
              <p class="ri-safety-net">
                <strong>{{ k("safetyNet.title") }}</strong>
                {{ k("safetyNet.body") }}
              </p>
              <div class="ri-avu-table-wrap">
              <table class="ri-avu-table">
                <caption>{{ k("avu.tableCaption") }}</caption>
                <thead>
                  <tr>
                    <th scope="col">{{ k("avu.colScenario") }}</th>
                    <th scope="col">{{ k("avu.colAvu") }}</th>
                    <th scope="col">{{ k("avu.colUsd") }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="row in inflationTable" :key="row.key">
                    <td><i class="ri-swatch" :style="{ background: row.color }" aria-hidden="true"></i>{{ row.label }}</td>
                    <td class="ri-num">{{ row.avu }}</td>
                    <td class="ri-num"><strong>{{ row.usd }}</strong></td>
                  </tr>
                </tbody>
              </table>
              </div>
            </div>
            <figure v-else>
              <ul class="ri-legend">
                <li v-for="item in chart.legend" :key="item.text">
                  <i :class="{ dashed: item.dashed }" :style="{ color: item.color }" aria-hidden="true"></i>{{ item.text }}
                </li>
              </ul>
              <RaptureChart :label="chart.label" :x="chart.x" :y="chart.y" :areas="chart.areas" :series="chart.series" :vlines="chart.vlines" :playhead="!embedded && isHydrated ? playheadYear : null" />
              <figcaption>{{ chart.note }}</figcaption>
            </figure>
          </section>
        </div>

        <ol class="ri-phases">
          <li v-for="(phase, i) in phases" :key="phase.name" :class="{ hot: phase.hot }">
            <small>{{ t("raptureInfographic.phases.label", { n: i + 1 }) }}</small>
            <component :is="phaseTag" class="ri-phase-name">{{ phase.name }}</component>
            <span class="ri-phase-when">{{ phase.when }}</span>
            <ul>
              <li v-for="point in phase.points" :key="point">{{ point }}</li>
            </ul>
          </li>
        </ol>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ri {
  --ri-panel: #faf7fb;
  --ri-soft: #6a6170;
  --ri-line: #e3dae6;
  --ri-wash: #f3ebf7;
  container: ri / inline-size;
  position: relative;
  color: var(--ink);
  line-height: 1.4;
  text-align: start;
}
.ri-layout {
  display: flex;
  flex-direction: column;
  gap: 1.5rem;
}
.ri-col {
  display: contents;
}
.ri-intro { order: 1; }
.ri-stats { order: 2; }
.ri-live-abm { order: 2; }
.ri-charts { order: 3; }

.ri-live-abm {
  padding: 1rem 1.15rem;
  border-radius: 1rem;
  border: 1.5px solid #d7c0e2;
  background: linear-gradient(180deg, #fcf9fd 0%, #f6eff9 100%);
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}
.ri-live-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.6rem 1rem;
}
.ri-live-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}
.ri-live-speeds {
  display: inline-flex;
  gap: 0.25rem;
}
.ri-live-btn {
  padding: 0.35rem 0.75rem;
  border-radius: 999px;
  border: 1px solid #cdb8d8;
  background: #fff;
  color: #3d2f47;
  font: inherit;
  font-size: 0.84rem;
  font-weight: 700;
  cursor: pointer;
}
.ri-live-btn--primary,
.ri-live-btn--active {
  background: var(--purple);
  border-color: var(--purple);
  color: #fff;
}
.ri-live-year {
  padding: 0.22rem 0.75rem;
  border-radius: 999px;
  background: #221c25;
  color: #fff;
  font-weight: 800;
  font-size: 0.9rem;
  font-variant-numeric: tabular-nums;
}
.ri-live-minority {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.84rem;
  color: #42344c;
}
.ri-live-range {
  width: 100%;
  accent-color: var(--purple);
  cursor: pointer;
}
.ri-live-range--sm {
  width: 7.5rem;
}
.ri-live-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.35fr);
  gap: 0.9rem;
  align-items: center;
}
@media (max-width: 700px) {
  .ri-live-body {
    grid-template-columns: 1fr;
  }
}
.ri-live-kpis {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.55rem;
}
.ri-live-kpi {
  padding: 0.6rem 0.75rem;
  border-radius: 0.7rem;
  border: 1px solid #e1d5e8;
  background: #fff;
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
}
.ri-live-kpi--lotus {
  border-color: #bfe4d5;
  background: #f2fbf7;
}
.ri-live-kpi span {
  font-size: 0.72rem;
  font-weight: 700;
  color: #5f5369;
}
.ri-live-kpi strong {
  font-size: 1.15rem;
  font-variant-numeric: tabular-nums;
  color: #1f1726;
}
.ri-live-kpi small {
  font-size: 0.72rem;
  color: #6a5f74;
}
.ri-live-town {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}
.ri-town-grid {
  display: grid;
  grid-template-columns: repeat(30, 1fr);
  gap: 2px;
}
.ri-town-tile {
  aspect-ratio: 1;
  border-radius: 2px;
  transition: background-color 140ms ease;
}
.ri-town-tile--xpi { background: #009e73; }
.ri-town-tile--btc { background: #0072b2; }
.ri-town-tile--usd { background: #e8b89a; }
.ri-town-legend {
  display: flex;
  gap: 0.9rem;
  font-size: 0.74rem;
  font-weight: 700;
  color: #51445c;
}
.ri-dot-sw {
  display: inline-block;
  width: 0.55rem;
  height: 0.55rem;
  border-radius: 2px;
  margin-right: 0.25rem;
  vertical-align: middle;
}
.ri-dot-sw--xpi { background: #009e73; }
.ri-dot-sw--btc { background: #0072b2; }
.ri-dot-sw--usd { background: #e8b89a; }
.ri-loop { order: 4; }
.ri-phases { order: 5; }
.ri-foot { order: 6; }

.ri p,
.ri ul,
.ri ol,
.ri figure {
  margin: 0;
  padding: 0;
  max-width: none;
}
.ri li {
  max-width: none;
  margin: 0;
  list-style: none;
}
.ri-eyebrow {
  color: var(--purple);
  font-size: 0.78rem;
  font-weight: 800;
  letter-spacing: 0.13em;
  text-transform: uppercase;
}
.ri .ri-title {
  margin: 0.35rem 0 0.6rem;
  font-size: clamp(2rem, 7.5cqi, 3.4rem);
  line-height: 1.02;
  letter-spacing: -0.035em;
  color: var(--purple);
  overflow-wrap: anywhere;
}
.ri-sub {
  color: var(--ri-soft);
  font-size: 1.12rem;
}
.ri-highlight {
  margin-top: 1.2rem;
  padding: clamp(1.1rem, 4cqi, 1.6rem);
  border-radius: 1.1rem;
  background: var(--purple);
  color: #fff;
}
.ri-highlight-head span {
  display: block;
  font-size: clamp(1.45rem, 5.2cqi, 2rem);
  font-weight: 900;
  line-height: 1.12;
  letter-spacing: -0.02em;
}
.ri-highlight-head span + span {
  margin-top: 0.35rem;
}
.ri .ri-highlight-body {
  margin-top: 0.8rem;
  font-size: 1rem;
}
.ri .ri-highlight-disclaimer {
  margin-top: 0.8rem;
  font-size: 0.82rem;
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.ri-open {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  margin-top: 1rem;
  padding: 0.55rem 1.1rem;
  border: 1.5px solid var(--purple);
  border-radius: 2rem;
  background: #fff;
  color: var(--purple);
  font-weight: 800;
  text-decoration: none;
}
.ri-open svg {
  width: 1.05rem;
  height: 1.05rem;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
/* The whole embedded figure is the link's hit area. */
.ri-open::after {
  content: "";
  position: absolute;
  inset: -0.6rem;
  border-radius: 1.2rem;
}
.ri-open:hover::after {
  box-shadow: 0 0 0 2px #c9a8d6;
}
.ri-open:hover {
  background: var(--purple);
  color: #fff;
}
.ri-open:focus-visible {
  outline: none;
}
.ri-open:focus-visible::after {
  outline: 3px solid #1768a1;
  outline-offset: 2px;
}

.ri .ri-stats {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.75rem;
}
.ri-stats li {
  padding: 0.85rem 1rem 0.95rem;
  border: 1px solid var(--ri-line);
  border-radius: 0.9rem;
  background: var(--ri-panel);
}
.ri-stats strong {
  display: block;
  color: var(--purple);
  font-size: clamp(1.25rem, 5.4cqi, 1.9rem);
  font-weight: 900;
  line-height: 1.1;
  overflow-wrap: anywhere;
}
.ri-stats span {
  display: block;
  margin-top: 0.3rem;
  color: var(--ri-soft);
  font-size: 0.9rem;
}

.ri-charts {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 1.4rem 1rem;
}
.ri-chart {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.ri .ri-chart-title {
  display: flex;
  align-items: flex-start;
  gap: 0.6rem;
  margin: 0 0 0.6rem;
  font-size: 1.25rem;
  line-height: 1.15;
  letter-spacing: -0.015em;
}
.ri-chart-title span {
  flex: none;
  display: grid;
  place-items: center;
  width: 1.5em;
  height: 1.5em;
  margin-top: -0.12em;
  border-radius: 50%;
  background: var(--purple);
  color: #fff;
  font-size: 0.8em;
  letter-spacing: 0;
}
.ri-chart figure {
  flex: 1;
  padding: 0.9rem 0.9rem 0.8rem;
  border: 1px solid var(--ri-line);
  border-radius: 0.9rem;
  background: var(--ri-panel);
}
.ri .ri-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem 1rem;
  margin-bottom: 0.5rem;
  color: var(--ri-soft);
  font-size: 0.86rem;
}
.ri-legend li {
  display: flex;
  align-items: center;
  gap: 0.4rem;
}
.ri-legend i {
  flex: none;
  width: 1.3rem;
  border-top: 3px solid currentColor;
  border-radius: 2px;
}
.ri-legend i.dashed {
  border-top-style: dashed;
  border-top-width: 2px;
  border-radius: 0;
}
.ri-chart figcaption {
  margin-top: 0.4rem;
  color: var(--ri-soft);
  font-size: 0.86rem;
}
.ri-chart-title span.ri-badge {
  width: auto;
  padding: 0 0.48em;
  border-radius: 999px;
  font-size: 0.68em;
  letter-spacing: 0.04em;
}
.ri-avu-card {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  padding: 0.95rem 1rem 0.9rem;
  border: 1px solid var(--ri-line);
  border-radius: 0.9rem;
  background: var(--ri-wash);
  font-size: 0.9rem;
}
.ri-avu-def strong {
  color: var(--purple);
}
.ri-avu-why {
  color: var(--ri-soft);
  font-size: 0.86rem;
}
.ri-safety-net {
  padding: 0.65rem 0.8rem;
  border-inline-start: 3px solid var(--purple);
  border-radius: 0.45rem;
  background: #fff;
  font-size: 0.86rem;
  line-height: 1.45;
  color: var(--ink);
}
.ri-safety-net strong {
  color: var(--purple);
}
.ri-avu-table-wrap {
  max-width: 100%;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  margin-top: auto;
}
.ri-highlight-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.55rem;
  margin-top: 0.9rem;
}
.ri-cta-primary,
.ri-cta-share {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 2.75rem;
  padding: 0.5rem 1.05rem;
  border-radius: 999px;
  font: inherit;
  font-size: 0.92rem;
  font-weight: 800;
  text-decoration: none;
  cursor: pointer;
  transition: background-color 0.15s ease, transform 0.12s ease;
}
.ri-cta-primary {
  background: #fff;
  color: var(--purple);
  border: 1.5px solid #fff;
}
.ri-cta-primary:hover {
  background: #f5ebf7;
}
.ri-cta-share {
  background: rgba(255, 255, 255, 0.16);
  color: #fff;
  border: 1.5px solid rgba(255, 255, 255, 0.62);
}
.ri-cta-share:hover {
  background: rgba(255, 255, 255, 0.28);
}
.ri-cta-primary:focus-visible,
.ri-cta-share:focus-visible {
  outline: 3px solid #fff;
  outline-offset: 2px;
}
.ri-avu-table {
  width: 100%;
  border-collapse: collapse;
  margin-top: auto;
  font-size: 0.82rem;
  background: #fff;
  border-radius: 0.6rem;
  border: 1px solid var(--ri-line);
}
.ri-avu-table caption {
  caption-side: top;
  text-align: start;
  font-weight: 700;
  font-size: 0.78rem;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--ri-soft);
  padding: 0 0 0.35rem;
}
.ri-avu-table th,
.ri-avu-table td {
  padding: 0.36rem 0.55rem;
  border-bottom: 1px solid var(--ri-line);
  text-align: start;
}
.ri-avu-table thead th {
  background: var(--ri-panel);
  color: var(--ri-soft);
  font-weight: 700;
  font-size: 0.76rem;
}
.ri-avu-table tbody tr:last-child td {
  border-bottom: 0;
}
.ri-avu-table td.ri-num,
.ri-avu-table th:not(:first-child) {
  text-align: end;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.ri-swatch {
  display: inline-block;
  width: 0.6rem;
  height: 0.6rem;
  border-radius: 50%;
  margin-inline-end: 0.4rem;
  vertical-align: -0.05em;
}

/* The loop: a plain numbered list on small screens, a ring where there is room. */
.ri-loop {
  container: riloop / inline-size;
  padding: 1rem;
  border: 1px solid var(--ri-line);
  border-radius: 0.9rem;
  background: var(--ri-panel);
}
.ri-ring svg {
  display: none;
}
.ri-ring ol {
  display: grid;
  gap: 0.55rem;
}
.ri-ring li {
  position: static !important;
  padding: 0.55rem 0.8rem;
  border: 1.5px solid var(--purple);
  border-radius: 0.8rem;
  background: #fff;
}
.ri-ring li strong,
.ri-ring-centre strong {
  display: block;
  font-size: 0.95rem;
  line-height: 1.2;
}
.ri-ring li span {
  display: block;
  color: var(--ri-soft);
  font-size: 0.84rem;
  line-height: 1.25;
}
.ri .ri-ring-centre {
  margin-top: 0.7rem;
  text-align: center;
}
.ri .ri-loop-note {
  margin: 0.25rem 0 0;
  color: var(--ri-soft);
  font-size: 0.84rem;
  line-height: 1.3;
  text-align: center;
}
.ri-ring-centre strong {
  color: var(--purple);
}
@container riloop (min-width: 19rem) {
  .ri-ring {
    position: relative;
    aspect-ratio: 100 / 115;
    max-width: 32rem;
    margin: 0 auto;
  }
  .ri-ring svg {
    display: block;
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
  .ri-ring svg ellipse {
    fill: var(--ri-wash);
  }
  .ri-ring svg path {
    fill: none;
    stroke: var(--purple);
    stroke-width: 0.9;
    stroke-linecap: round;
  }
  .ri-ring svg marker path {
    fill: var(--purple);
    stroke: none;
  }
  .ri-ring ol {
    display: block;
  }
  .ri-ring li {
    position: absolute !important;
    width: 31%;
    padding: 0.42rem 0.35rem;
    transform: translate(-50%, -50%);
    text-align: center;
  }
  .ri-ring li strong,
  .ri-ring-centre strong {
    font-size: clamp(0.72rem, 3.1cqi, 0.92rem);
  }
  .ri-ring li span,
  .ri-ring-centre span {
    display: block;
    color: var(--ri-soft);
    font-size: clamp(0.64rem, 2.7cqi, 0.8rem);
    line-height: 1.25;
  }
  .ri .ri-ring-centre {
    position: absolute;
    left: 50%;
    top: 50%;
    width: 32%;
    margin: 0;
    transform: translate(-50%, -50%);
    text-align: center;
  }
}

.ri .ri-phases {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  border: 1px solid var(--ri-line);
  border-radius: 0.9rem;
  overflow: hidden;
  background: var(--ri-line);
  gap: 1px;
}
.ri-phases > li {
  padding: 0.85rem 1rem 0.95rem;
  background: var(--ri-panel);
}
.ri-phases > li.hot {
  background: var(--ri-wash);
}
.ri-phases small {
  display: block;
  color: var(--purple);
  font-size: 0.74rem;
  font-weight: 800;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}
.ri .ri-phase-name {
  display: inline;
  margin: 0 0.5rem 0 0;
  font-size: 1.3rem;
  letter-spacing: -0.015em;
}
.ri-phase-when {
  display: inline-block;
  color: var(--ri-soft);
  font-size: 0.88rem;
  white-space: nowrap;
}
.ri .ri-phases ul {
  margin-top: 0.4rem;
  padding-inline-start: 1.1rem;
  font-size: 0.92rem;
}
.ri .ri-phases ul li {
  list-style: disc;
  margin: 0.15rem 0;
}
.ri .ri-foot {
  color: var(--ri-soft);
  font-size: 0.86rem;
}
.ri-foot strong {
  color: var(--ink);
}

@container ri (min-width: 34rem) {
  .ri .ri-stats {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .ri-stats strong {
    font-size: clamp(1.2rem, 3.4cqi, 1.9rem);
  }
  .ri .ri-phases {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@container ri (min-width: 44rem) {
  .ri-charts {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
/* The one-screen widescreen arrangement: story on the left, evidence on the right. */
@container ri (min-width: 74rem) {
  .ri-layout {
    display: grid;
    grid-template-columns: minmax(0, 3fr) minmax(0, 7fr);
    gap: 2.2rem;
    align-items: start;
  }
  .ri-col {
    display: flex;
    flex-direction: column;
    gap: 1.3rem;
    min-width: 0;
  }
  .ri-col:first-child {
    /* Let the full story column (intro + tipping-point flywheel + footnote)
       scroll naturally with the page instead of clipping inside a viewport-tall
       nested scroll container with hidden macOS scrollbars. */
    align-self: start;
  }
  .ri .ri-title {
    font-size: clamp(2.6rem, 4.1cqi, 4.6rem);
  }
  .ri-highlight-head span {
    font-size: clamp(1.5rem, 2.25cqi, 2.6rem);
  }
  .ri-stats strong {
    font-size: clamp(1.3rem, 2.1cqi, 2.2rem);
  }
  .ri .ri-phases {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .ri-phases > li {
    padding: 0.85rem 0.85rem 0.95rem;
  }
  .ri-phase-when {
    font-size: 0.84rem;
  }
}
</style>
