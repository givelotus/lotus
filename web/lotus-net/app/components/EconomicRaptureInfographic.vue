<script setup>
import { useI18n } from "vue-i18n"
import data from "../data/economic-rapture.json"

// The economic-rapture infographic. Every figure comes from the monetary simulation
// (scripts/economic-rapture-data.mjs); nothing here is a forecast, and the disclaimer
// stays beside the highlight wherever the component is used. The paths rest on the
// assumptions in data.assumptions (attention spending burned in XPI, a growing reachable
// population); the dashed price lines are the same paths with no attention spending.
const props = defineProps({
  // Inside an article the figure links to its own full-viewport page.
  embedded: { type: Boolean, default: false },
  headingLevel: { type: Number, default: 1 },
})

const { t, locale } = useI18n({ useScope: "global" })
const k = key => t(`raptureInfographic.${key}`)

const COLORS = { early: "#00a383", typical: "#6b0080", late: "#e0621f", fixed: "#8a8390", purple: "#6b0080" }
const ORDER = ["early", "typical", "late"]

const titleTag = computed(() => `h${props.headingLevel}`)
const sectionTag = computed(() => `h${props.headingLevel + 1}`)
const phaseTag = computed(() => `h${props.headingLevel + 2}`)

const number = options => new Intl.NumberFormat(locale.value, options)
const year = value => String(Math.floor(value))
const compactLong = value => number({ notation: "compact", compactDisplay: "long", maximumSignificantDigits: 3 }).format(value)
const compactShort = value => number({ notation: "compact", maximumSignificantDigits: 3 }).format(value)
const percent = value => number({ style: "percent", maximumFractionDigits: 0 }).format(value / 100)
const rate = value => number({ style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(Math.abs(value))
const dollars = value => number({ style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(value)
function cents(usd, tick = false) {
  const c = usd * 100
  if (c >= 100) return dollars(usd)
  const options = tick ? { maximumSignificantDigits: 1 }
    : c >= 10 ? { maximumFractionDigits: 0 }
    : c >= 1 ? { minimumFractionDigits: 1, maximumFractionDigits: 1 }
    : c >= 0.01 ? { maximumSignificantDigits: 2 }
    : { maximumSignificantDigits: 1 }
  return t("raptureInfographic.units.cents", { n: number(options).format(c) })
}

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
  { value: t("raptureInfographic.units.about", { value: cents(milestones.million.price) }), label: k("stats.before") },
  { value: t("raptureInfographic.units.about", { value: cents(milestones.year40Price) }), label: k("stats.after") },
])

const assumed = data.assumptions
const after = data.afterTipping
const reachable = year => assumed.reachableAtLaunch * Math.exp(assumed.reachableGrowth * (year - data.launch))
const balance = computed(() => ({
  steps: ["high", "low", "level"].map(name => ({ name, title: k(`balance.${name}.title`), body: k(`balance.${name}.body`) })),
  assumption: t("raptureInfographic.balance.assumption", {
    usd: dollars(assumed.attentionUsdAtTipping.median), early: dollars(assumed.attentionUsdAtTipping.early),
    late: dollars(assumed.attentionUsdAtTipping.late), growth: percent(100 * assumed.attentionGrowth),
    start: compactLong(assumed.reachableAtLaunch), ceilingGrowth: percent(100 * assumed.reachableGrowth),
  }),
  size: t("raptureInfographic.balance.size", {
    y20: dollars(assumed.attentionUsdAtYear[20]), y40: dollars(assumed.attentionUsdAtYear[40]),
    y60: dollars(assumed.attentionUsdAtYear[60]), share: percent(100 * assumed.attentionShareOfValueAtYear40),
  }),
  result: t("raptureInfographic.balance.result", {
    first: rate(after.pricePerYear[0]), second: rate(after.pricePerYear[1]),
    noneFirst: rate(after.pricePerYearNoBurn[0]), noneSecond: rate(after.pricePerYearNoBurn[1]),
    pullback: percent(-100 * after.typicalFromSurgePeak), share: percent(100 * after.shareFalling),
  }),
  // Price from each path's tipping point on: all paths that tip, with and without attention spending.
  chart: {
    title: k("balance.after.title"),
    note: t("raptureInfographic.balance.after.note", { years: number().format(Math.round(after.t.at(-1))) }),
    label: t("raptureInfographic.balance.after.alt", {
      years: number().format(Math.round(after.t.at(-1))), peak: cents(after.surgePeak), mid: cents(after.decadeLater),
      end: cents(after.median.at(-1)), none: cents(after.noBurn.at(-1)),
    }),
    legend: [
      { color: COLORS.purple, text: k("balance.after.with") },
      { dashed: true, color: "#6a6170", text: k("balance.after.without") },
    ],
    x: { min: 0, max: after.t.at(-1), ticks: [0, 5, 10, 15, 20].map(v => ({ v, label: number().format(v) })), narrowEvery: 1 },
    y: { min: 0, max: 0.5, ticks: [0, 0.1, 0.2, 0.3, 0.4, 0.5].map(v => ({ v, label: v ? cents(v) : "0" })) },
    areas: [{ x: after.t, low: after.low, high: after.high, color: COLORS.purple, opacity: 0.12 }],
    series: [
      { x: after.t, y: after.noBurn, color: "#6a6170", width: 2, dash: "6 5", end: cents(after.noBurn.at(-1)) },
      { x: after.t, y: after.median, color: COLORS.purple, width: 3, end: cents(after.median.at(-1)) },
    ],
  },
}))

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

const charts = computed(() => [
  {
    id: "adoption",
    title: k("adoption.title"),
    note: t("raptureInfographic.adoption.note", {
      growth: percent(100 * assumed.reachableGrowth), start: compactLong(assumed.reachableAtLaunch),
    }),
    label: t("raptureInfographic.adoption.alt", {
      users: compactLong(Number(typical.users.median.at(-1).toPrecision(2))),
      early: tipYears.early, typical: tipYears.typical, late: tipYears.late,
    }),
    legend: [
      ...ORDER.map(name => ({ color: COLORS[name], text: t(`raptureInfographic.adoption.${name}`, { year: tipYears[name] }) })),
      { dashed: true, color: "#6a6170", text: k("adoption.ceiling") },
    ],
    x: xAxis,
    y: { min: 0, max: 2e9, ticks: [0, 5e8, 1e9, 1.5e9, 2e9].map(v => ({ v, label: compactShort(v) })) },
    areas: ORDER.map(name => ({ x: curves[name].t, low: curves[name].users.low, high: curves[name].users.high, color: COLORS[name] })),
    series: [
      { x: typical.t, y: typical.t.map(reachable), color: "#6a6170", width: 1.6, dash: "5 4" },
      ...ORDER.map(name => ({
        x: curves[name].t, y: curves[name].users.median, color: COLORS[name],
        mark: { x: curves[name].tip, label: tipYears[name], side: name === "late" ? "left" : "right" },
      })),
    ],
  },
  {
    id: "price",
    title: k("price.title"),
    note: k("price.note"),
    label: t("raptureInfographic.price.alt", {
      start: cents(0.0001), tip: cents(typical.price[tipIndex]),
      peak: cents(milestones.peak.price), settle: cents(milestones.year40Price),
    }),
    legend: [
      ...ORDER.map(name => ({ color: COLORS[name], text: k(`price.${name}`) })),
      { dashed: true, color: "#6a6170", text: k("price.noBurn") },
    ],
    x: xAxis,
    y: {
      min: 1e-6, max: 10, log: true,
      ticks: [1e-6, 1e-5, 1e-4, 1e-3, 1e-2, 1e-1, 1, 10].map(v => ({ v, label: cents(v, true) })),
    },
    series: [
      ...ORDER.map(name => ({ x: curves[name].t, y: curves[name].priceNoBurn, color: COLORS[name], width: 1.6, dash: "5 4" })),
      ...ORDER.map(name => ({ x: curves[name].t, y: curves[name].price, color: COLORS[name], mark: { x: curves[name].tip } })),
    ],
  },
  {
    id: "issuance",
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
])

// The loop: five cards on an ellipse. The ring is drawn whole behind the cards,
// which cover it where they sit, with one arrowhead midway between each pair.
const RING = { cx: 50, cy: 57.5, rx: 33, ry: 44.85 }
const ringAngle = i => -Math.PI / 2 + i * 2 * Math.PI / 5
const loop = computed(() => [1, 2, 3, 4, 5].map((step, i) => {
  const angle = ringAngle(i)
  return {
    step,
    title: k(`loop.step${step}.title`),
    body: k(`loop.step${step}.body`),
    style: { left: `${RING.cx + RING.rx * Math.cos(angle)}%`, top: `${50 + 39 * Math.sin(angle)}%` },
  }
}))
const loopArrows = [0, 1, 2, 3, 4].map(i => {
  const angle = ringAngle(i + 0.5)
  const x = RING.cx + RING.rx * Math.cos(angle)
  const y = RING.cy + RING.ry * Math.sin(angle)
  const turn = Math.atan2(RING.ry * Math.cos(angle), -RING.rx * Math.sin(angle)) * 180 / Math.PI
  return `translate(${x.toFixed(2)} ${y.toFixed(2)}) rotate(${turn.toFixed(1)})`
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
      t("raptureInfographic.phases.spark.point2", { first: cents(milestones.tenMillion.price), second: cents(milestones.hundredMillion.price) }),
    ],
  },
  {
    name: k("phases.rapture.name"),
    when: t("raptureInfographic.phases.rapture.when", { year: tipYears.typical }),
    hot: true,
    points: [
      t("raptureInfographic.phases.rapture.point1", { users: compactLong(typical.users.median[tipIndex]) }),
      t("raptureInfographic.phases.rapture.point2", {
        price: cents(typical.price[tipIndex]), peak: cents(milestones.peak.price),
        years: number().format(Math.round(milestones.peak.yearsAfterTipping)),
      }),
    ],
  },
  {
    name: k("phases.settle.name"),
    when: k("phases.settle.when"),
    points: [
      t("raptureInfographic.phases.settle.point1", { price: cents(milestones.year40Price), later: cents(milestones.year60Price) }),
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
            <p class="ri-highlight-disclaimer">{{ k("highlight.disclaimer") }}</p>
          </div>
          <NuxtLink v-if="embedded" class="ri-open" to="/economic-rapture/">
            <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d="M3 8V3h5M12 3h5v5M17 12v5h-5M8 17H3v-5" /></svg>
            {{ k("open") }}
          </NuxtLink>
        </div>

        <section class="ri-loop" :aria-label="k('loop.label')">
          <div class="ri-ring">
            <svg viewBox="0 0 100 115" aria-hidden="true" focusable="false">
              <ellipse class="ri-ring-centre-wash" cx="50" cy="57.5" rx="17" ry="9" />
              <ellipse class="ri-ring-track" cx="50" cy="57.5" rx="33" ry="44.85" />
              <path v-for="arrow in loopArrows" :key="arrow" class="ri-ring-arrow" d="M-2.6 -2.4L2.6 0L-2.6 2.4z" :transform="arrow" />
            </svg>
            <ol>
              <li v-for="item in loop" :key="item.step" :style="item.style">
                <strong>{{ item.step }}. {{ item.title }}</strong>
                <span>{{ item.body }}</span>
              </li>
            </ol>
            <p class="ri-ring-centre">
              <strong>{{ k("loop.centre") }}</strong>
            </p>
          </div>
          <p class="ri-loop-note">{{ k("loop.centreBody") }}</p>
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

        <div class="ri-charts">
          <section v-for="(chart, i) in charts" :key="chart.id" class="ri-chart">
            <component :is="sectionTag" class="ri-chart-title"><span aria-hidden="true">{{ i + 1 }}</span>{{ chart.title }}</component>
            <figure>
              <ul class="ri-legend">
                <li v-for="item in chart.legend" :key="item.text">
                  <i :class="{ dashed: item.dashed }" :style="{ color: item.color }" aria-hidden="true"></i>{{ item.text }}
                </li>
              </ul>
              <RaptureChart :label="chart.label" :x="chart.x" :y="chart.y" :areas="chart.areas" :series="chart.series" :vlines="chart.vlines" />
              <figcaption>{{ chart.note }}</figcaption>
            </figure>
          </section>
        </div>

        <section class="ri-balance">
          <component :is="sectionTag" class="ri-balance-title">{{ k("balance.title") }}</component>
          <p class="ri-balance-lead">{{ k("balance.lead") }}</p>
          <ol class="ri-balance-steps">
            <li v-for="step in balance.steps" :key="step.name" :class="`ri-balance-${step.name}`">
              <strong>{{ step.title }}</strong>
              <span>{{ step.body }}</span>
            </li>
          </ol>
          <p class="ri-balance-note">{{ balance.assumption }}</p>
          <p class="ri-balance-note">{{ balance.size }}</p>
          <figure class="ri-balance-chart">
            <component :is="phaseTag" class="ri-balance-chart-title">{{ balance.chart.title }}</component>
            <ul class="ri-legend">
              <li v-for="item in balance.chart.legend" :key="item.text">
                <i :class="{ dashed: item.dashed }" :style="{ color: item.color }" aria-hidden="true"></i>{{ item.text }}
              </li>
            </ul>
            <RaptureChart :label="balance.chart.label" :x="balance.chart.x" :y="balance.chart.y" :areas="balance.chart.areas" :series="balance.chart.series" />
            <figcaption>{{ balance.chart.note }}</figcaption>
          </figure>
          <p class="ri-balance-note">{{ balance.result }} <strong>{{ k("balance.caveat") }}</strong></p>
        </section>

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
.ri-charts { order: 3; }
.ri-balance { order: 4; }
.ri-loop { order: 5; }
.ri-phases { order: 6; }
.ri-foot { order: 7; }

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

/* Rendered only when embedded (e.g., on /why-lotus/). */
.ri-embedded .ri-open {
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
.ri-embedded .ri-open svg {
  width: 1.05rem;
  height: 1.05rem;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
/* The whole embedded figure is the link's hit area. */
.ri-embedded .ri-open::after {
  content: "";
  position: absolute;
  inset: -0.6rem;
  border-radius: 1.2rem;
}
.ri-embedded .ri-open:hover::after {
  box-shadow: 0 0 0 2px #c9a8d6;
}
.ri-embedded .ri-open:hover {
  background: var(--purple);
  color: #fff;
}
.ri-embedded .ri-open:focus-visible {
  outline: none;
}
.ri-embedded .ri-open:focus-visible::after {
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

/* The balance: how dollar-budgeted burning pulls the price towards a level. */
.ri-balance {
  padding: 1rem;
  border: 1px solid var(--ri-line);
  border-radius: 0.9rem;
  background: var(--ri-panel);
}
.ri .ri-balance-title {
  margin: 0 0 0.35rem;
  font-size: 1.25rem;
  line-height: 1.15;
  letter-spacing: -0.015em;
}
.ri-balance-lead {
  color: var(--ri-soft);
}
.ri .ri-balance-steps {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.55rem;
  margin: 0.8rem 0;
}
.ri-balance-steps li {
  padding: 0.6rem 0.8rem 0.7rem;
  border: 1.5px solid var(--purple);
  border-radius: 0.8rem;
  background: #fff;
}
.ri-balance-steps li.ri-balance-level {
  background: var(--ri-wash);
}
.ri-balance-steps strong {
  display: block;
  color: var(--purple);
  font-size: 0.98rem;
  line-height: 1.2;
}
.ri-balance-steps span {
  display: block;
  margin-top: 0.2rem;
  font-size: 0.9rem;
  line-height: 1.3;
}
.ri .ri-balance-note {
  margin-top: 0.5rem;
  color: var(--ri-soft);
  font-size: 0.86rem;
}
.ri-balance-note strong {
  color: var(--ink);
}
.ri .ri-balance-chart {
  max-width: 44rem;
  margin: 0.9rem auto 0.3rem;
  padding: 0.8rem 0.9rem;
  border: 1px solid var(--ri-line);
  border-radius: 0.8rem;
  background: #fff;
}
.ri .ri-balance-chart-title {
  margin: 0 0 0.4rem;
  font-size: 1.05rem;
  line-height: 1.2;
}
.ri-balance-chart figcaption {
  margin-top: 0.4rem;
  color: var(--ri-soft);
  font-size: 0.86rem;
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
  .ri-ring svg .ri-ring-centre-wash {
    fill: var(--ri-wash);
  }
  .ri-ring svg .ri-ring-track {
    fill: none;
    stroke: var(--purple);
    stroke-width: 0.7;
  }
  .ri-ring svg .ri-ring-arrow {
    fill: var(--purple);
  }
  .ri-ring ol {
    display: block;
  }
  .ri-ring li {
    position: absolute !important;
    width: 33%;
    padding: 0.4rem 0.3rem;
    transform: translate(-50%, -50%);
    text-align: center;
  }
  .ri-ring li strong,
  .ri-ring-centre strong {
    font-size: clamp(0.72rem, 3.3cqi, 0.95rem);
  }
  .ri-ring li span {
    font-size: clamp(0.66rem, 2.9cqi, 0.84rem);
  }
  .ri .ri-ring-centre {
    position: absolute;
    left: 50%;
    top: 50%;
    width: 30%;
    margin: 0;
    transform: translate(-50%, -50%);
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
  .ri .ri-balance-steps {
    grid-template-columns: repeat(3, minmax(0, 1fr));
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
    position: sticky;
    top: 1rem;
    max-block-size: calc(100vh - 2rem);
    max-block-size: calc(100dvh - 2rem);
    overflow-y: auto;
    overscroll-behavior: contain;
    padding-inline-end: 0.25rem;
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
