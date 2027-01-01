<script setup>
import { useI18n } from "vue-i18n"
import data from "../data/economic-rapture.json"

// The first three years with and without the apps, from the accounts counted on
// 31 December 2026 (docs/lotus/tools/lotus_monetary_apps.py). Users only: no price.
const { t, locale } = useI18n({ useScope: "global" })
const k = (key, values) => t(`raptureInfographic.firstYears.${key}`, values)
const number = (value, options) => new Intl.NumberFormat(locale.value, options).format(value)
const rounded = value => number(value, { maximumSignificantDigits: 3 })
const short = value => number(value, { notation: "compact", maximumSignificantDigits: 3 })

const LINES = [
  { key: "high", color: "#00a383" },
  { key: "base", color: "#6b0080" },
  { key: "none", color: "#8a8390", dash: "6 5" },
]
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
</script>

<template>
  <section class="first-years" aria-labelledby="first-years-heading">
    <div>
      <h2 id="first-years-heading">{{ k("title") }}</h2>
      <p>{{ k("lead", { start: number(data.firstYears.none[0]) }) }}</p>
      <ul>
        <li v-for="line in LINES" :key="line.key">
          <i :class="{ dashed: line.dash }" :style="{ color: line.color }" aria-hidden="true"></i>
          {{ k(line.key) }} <strong>{{ rounded(last(line.key)) }}</strong>
        </li>
      </ul>
      <p class="first-years-note">{{ k("note") }}</p>
    </div>
    <figure>
      <RaptureChart
        :label="k('alt', { none: rounded(last('none')), base: rounded(last('base')), high: rounded(last('high')) })"
        :x="x" :y="y" :series="series" :format-y="short"
      />
      <figcaption>{{ k("axis") }}</figcaption>
    </figure>
  </section>
</template>

<style scoped>
.first-years {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.25fr);
  gap: 1.5rem 2.5rem;
  align-items: center;
  max-width: 118rem;
  margin: 2.2rem auto 0;
  padding-top: 1.6rem;
  border-top: 1px solid #e3dae6;
}
.first-years h2 {
  margin: 0 0 0.6rem;
  font-size: clamp(1.3rem, 2vw, 1.75rem);
  font-weight: 800;
}
.first-years p {
  margin: 0 0 1rem;
  line-height: 1.5;
}
.first-years ul {
  display: grid;
  gap: 0.5rem;
  margin: 0 0 1rem;
  padding: 0;
  list-style: none;
}
.first-years li strong {
  margin-inline-start: 0.35rem;
}
.first-years i {
  display: inline-block;
  width: 1.6rem;
  margin-inline-end: 0.5rem;
  border-top: 3px solid currentColor;
  vertical-align: middle;
}
.first-years i.dashed {
  border-top-style: dashed;
}
.first-years figure {
  margin: 0;
}
.first-years figcaption {
  text-align: center;
  font-size: 0.9rem;
}
.first-years .first-years-note {
  margin: 0;
  font-size: 0.9rem;
  color: var(--muted, #5c4e68);
}
@media (max-width: 56rem) {
  .first-years {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
