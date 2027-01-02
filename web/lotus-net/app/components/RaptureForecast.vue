<script setup>
import { useI18n } from "vue-i18n"
import data from "../data/economic-rapture.json"

// The main forecast: users from the accounts that exist today, with and without the apps, and what
// is assumed about each app (docs/lotus/tools/lotus_monetary_apps.py). Users only: no price.
const { t, locale } = useI18n({ useScope: "global" })
const k = (key, values) => t(`raptureInfographic.forecast.${key}`, values)
const number = (value, options) => new Intl.NumberFormat(locale.value, options).format(value)
const rounded = (value, digits = 3) => number(value, { maximumSignificantDigits: digits })
const short = value => number(value, { notation: "compact", maximumSignificantDigits: 3 })
const percent = value => number(value / 100, { style: "percent", maximumFractionDigits: 1 })

const LINES = [
  { key: "high", color: "#00a383" },
  { key: "base", color: "#6b0080" },
  { key: "none", color: "#8a8390", dash: "6 5" },
]
const LEVELS = [50_000, 250_000, 1_000_000]
const months = data.firstYears.none.map((_, i) => 3 * i)
const last = key => data.firstYears[key].at(-1)
const x = computed(() => ({
  min: 0, max: 36, narrowEvery: 1,
  ticks: [0, 12, 24, 36].map(v => ({ v, label: number(v) })),
}))
const y = computed(() => ({
  min: 0, max: 200000,
  ticks: [0, 50000, 100000, 150000, 200000].map(v => ({ v, label: short(v) })),
}))
const series = computed(() => LINES.map(line => ({
  x: months, y: data.firstYears[line.key], color: line.color, dash: line.dash,
  // the lowest line has no end label: on a phone it would sit on the line above
  name: k(line.key), end: line.key === "none" ? undefined : short(last(line.key)),
})))

const levels = computed(() => LEVELS.map((level, i) => ({
  size: number(level),
  cells: ["base", "none"].map((key) => {
    const { years, sharePct } = data.yearsTo[key][i]
    return {
      key,
      years: years === null ? `> ${number(30)}` : number(years, { maximumFractionDigits: 1 }),
      share: k("share", { pct: percent(sharePct) }),
    }
  }),
})))

const people = values => values.map(value => rounded(value, 2))
const starts = name => data.apps.starts[name] ? k("startMonth", { n: number(data.apps.starts[name]) }) : k("startNow")
const apps = computed(() => [
  { name: "LearnGains", why: "learngains", values: people(data.apps.firstXpi.LearnGains) },
  { name: "xpi.win", why: "xpiwin", values: people(data.apps.firstXpi["xpi.win"]) },
  { name: "Harold", why: "harold", values: people(data.apps.firstXpi.Harold) },
  { name: "FairClassifieds", why: "fairclassifieds", values: people(data.apps.firstXpi.FairClassifieds) },
  { name: "Wallet and mining", label: k("wallet"), why: "walletWhy", values: people(data.apps.firstXpi["Wallet and mining"]) },
  { name: "Rapture", why: "rapture", unit: k("raptureUnit"), values: data.apps.rapture.map(v => number(v)) },
  { name: "PadmaSwap", why: "padmaswap", unit: k("keeperUnit"), values: data.apps.keepers.PadmaSwap.map(percent) },
  { name: "Lotus Top Up", why: "topup", unit: k("keeperUnit"), values: data.apps.keepers["Lotus Top Up"].map(percent) },
])
</script>

<template>
  <section class="forecast" aria-labelledby="forecast-heading">
    <h2 id="forecast-heading">{{ k("title", { start: number(data.startUsers) }) }}</h2>
    <p>{{ k("lead", { start: number(data.startUsers) }) }}</p>

    <table class="forecast-levels">
      <caption>{{ k("levelsCaption") }}</caption>
      <thead>
        <tr>
          <th scope="col">{{ k("users") }}</th>
          <th scope="col">{{ k("base") }}</th>
          <th scope="col">{{ k("none") }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in levels" :key="row.size">
          <th scope="row">{{ row.size }}</th>
          <td v-for="cell in row.cells" :key="cell.key" :class="cell.key">
            <strong>{{ cell.years }}</strong> <small>{{ cell.share }}</small>
          </td>
        </tr>
      </tbody>
    </table>

    <h3>{{ k("chartTitle") }}</h3>
    <ul class="forecast-legend">
      <li v-for="line in LINES" :key="line.key">
        <i :class="{ dashed: line.dash }" :style="{ color: line.color }" aria-hidden="true"></i>
        {{ k(line.key) }} <strong>{{ rounded(last(line.key)) }}</strong>
      </li>
    </ul>
    <figure>
      <RaptureChart
        :label="k('alt', { none: rounded(last('none')), base: rounded(last('base')), high: rounded(last('high')) })"
        :x="x" :y="y" :series="series" :format-y="short"
      />
      <figcaption>{{ k("axis") }}</figcaption>
    </figure>
    <p class="forecast-note">{{ k("note", { runs: number(data.runs) }) }}</p>

    <h3>{{ k("appsTitle") }}</h3>
    <p>{{ k("appsLead") }}</p>
    <div class="forecast-scroll">
      <table class="forecast-apps">
        <thead>
          <tr>
            <th scope="col">{{ k("app") }}</th>
            <th scope="col">{{ k("starts") }}</th>
            <th scope="col">{{ k("caseLow") }}</th>
            <th scope="col">{{ k("caseBase") }}</th>
            <th scope="col">{{ k("caseHigh") }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="app in apps" :key="app.name">
            <th scope="row">
              {{ app.label ?? app.name }}
              <small>{{ k(`why.${app.why}`) }} <em v-if="app.unit">{{ app.unit }}</em></small>
            </th>
            <td class="starts">{{ starts(app.name) }}</td>
            <td v-for="(value, i) in app.values" :key="i" :class="{ base: i === 1 }">{{ value }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <p>{{ k("learngains", { base: rounded(last("base")), without: rounded(data.withoutLearnGains) }) }}</p>
    <p>
      {{ k("xpiwin", {
        later: rounded(data.xpiWin.later), nobody: rounded(data.xpiWin.nobody),
        high: rounded(data.xpiWin.high), base: rounded(last("base")),
      }) }}
    </p>
    <p class="forecast-note"><strong>{{ k("disclaimer") }}</strong></p>
  </section>
</template>

<style scoped>
.forecast {
  container: forecast / inline-size;
  padding: 1.1rem 1.2rem 1.2rem;
  border: 1.5px solid #d7c0e2;
  border-radius: 1rem;
  background: #fff;
}
.forecast h2 {
  margin: 0 0 0.6rem;
  font-size: clamp(1.3rem, 2vw, 1.75rem);
  font-weight: 800;
  line-height: 1.2;
}
.forecast h3 {
  margin: 1.5rem 0 0.5rem;
  font-size: 1.1rem;
  font-weight: 800;
}
.forecast p {
  max-width: none;
  margin: 0 0 0.9rem;
  line-height: 1.5;
}
.forecast table {
  width: 100%;
  border-collapse: collapse;
  font-variant-numeric: tabular-nums;
}
.forecast caption {
  margin-bottom: 0.5rem;
  text-align: start;
  font-size: 0.9rem;
  color: var(--muted, #5c4e68);
}
.forecast th,
.forecast td {
  padding: 0.5rem 0.6rem;
  border-bottom: 1px solid #e3dae6;
  text-align: start;
  vertical-align: top;
}
.forecast thead th {
  font-size: 0.85rem;
  font-weight: 700;
  color: var(--muted, #5c4e68);
}
.forecast-levels strong {
  font-size: 1.5rem;
  line-height: 1.1;
}
.forecast-levels .base strong {
  color: var(--purple);
}
.forecast-levels small {
  display: block;
  font-size: 0.82rem;
}
.forecast-levels tbody th {
  font-size: 1.05rem;
  font-weight: 800;
}
.forecast-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem 1.25rem;
  margin: 0 0 0.5rem;
  padding: 0;
  list-style: none;
}
.forecast-legend li {
  margin: 0;
}
.forecast-legend i {
  display: inline-block;
  width: 1.6rem;
  margin-inline-end: 0.4rem;
  border-top: 3px solid currentColor;
  vertical-align: middle;
}
.forecast-legend i.dashed {
  border-top-style: dashed;
}
.forecast figure {
  margin: 0 0 0.9rem;
}
.forecast figcaption {
  text-align: center;
  font-size: 0.9rem;
}
.forecast .forecast-note {
  font-size: 0.9rem;
  color: var(--muted, #5c4e68);
}
.forecast .forecast-note:last-child {
  margin: 0;
}
.forecast-scroll {
  overflow-x: auto;
  margin-bottom: 0.9rem;
}
.forecast-apps {
  font-size: 0.92rem;
}
.forecast-apps small {
  display: block;
  font-size: 0.82rem;
  font-weight: 400;
  line-height: 1.4;
  color: var(--muted, #5c4e68);
}
.forecast-apps small em {
  display: block;
}
.forecast-apps td.starts {
  white-space: nowrap;
}
.forecast-apps td.base {
  font-weight: 800;
}
@container forecast (max-width: 34rem) {
  /* the app and its reason take a full row above the numbers */
  .forecast-apps tr {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    border-bottom: 1px solid #e3dae6;
  }
  .forecast-apps th,
  .forecast-apps td {
    border-bottom: 0;
    padding: 0.3rem 0.25rem;
  }
  .forecast-apps tr > :first-child {
    grid-column: 1 / -1;
    padding-top: 0.6rem;
  }
}
</style>
