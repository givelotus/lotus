<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  US_1971_2025_ANNUAL_PP,
  US_1971_2025_WID_BOTTOM50,
  US_1971_2025_WID_TOP10,
} from "../data/empiricalBenchmarks";
import {
  CREDIT_MONEY_PRESETS,
  runCreditMoneySim,
} from "../sim/creditMoneyAbm";
import {
  CURRENCY_COMP_PRESETS,
  runCurrencyCompSim,
} from "../sim/currencyCompetitionAbm";

const lp = useLocalizedHref();
const { t } = useI18n({ useScope: "global" });
const config = useRuntimeConfig().public;
const localReview = useLocalReview();
const canJoin = computed(
  () => config.publicCitizens || (localReview.value && config.memberPilot),
);

useHead({
  title: () => t("tourPage.meta.title"),
  meta: [
    {
      name: "description",
      content: () => t("tourPage.meta.description"),
    },
  ],
});
useSeoMeta({
  ogTitle: () => t("tourPage.meta.title"),
  ogDescription: () => t("tourPage.meta.description"),
  ogImage: "https://lotus.net/assets/tour-share-card.png",
  ogImageWidth: 1200,
  ogImageHeight: 630,
  ogImageAlt: "You Did Everything Right. The Money Didn't. — Interactive 2-Minute Tour on lotus.net/tour",
  twitterTitle: () => t("tourPage.meta.title"),
  twitterDescription: () => t("tourPage.meta.description"),
  twitterImage: "https://lotus.net/assets/tour-share-card.png",
  twitterImageAlt: "You Did Everything Right. The Money Didn't. — Interactive 2-Minute Tour on lotus.net/tour",
});

const SLIDE_IDS = [
  "diagnosis",
  "credit-money",
  "bitcoin",
  "lotus",
  "tipping-point",
  "join",
] as const;

type SlideId = (typeof SLIDE_IDS)[number];

const currentSlide = ref<number>(0);
const copiedSlideLink = ref<boolean>(false);
let copyTimer: ReturnType<typeof setTimeout> | null = null;
let touchStartX: number | null = null;

function syncSlideFromHash() {
  if (typeof window === "undefined") return;
  const raw = window.location.hash.replace(/^#/, "").trim();
  const idx = SLIDE_IDS.indexOf(raw as SlideId);
  if (idx >= 0) {
    currentSlide.value = idx;
  }
}

function goToSlide(idx: number) {
  const clamped = Math.max(0, Math.min(SLIDE_IDS.length - 1, idx));
  currentSlide.value = clamped;
  if (typeof window !== "undefined") {
    const hash = `#${SLIDE_IDS[clamped]}`;
    if (window.location.hash !== hash) {
      window.history.replaceState(null, "", hash);
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
}

function nextSlide() {
  if (currentSlide.value < SLIDE_IDS.length - 1) {
    goToSlide(currentSlide.value + 1);
  }
}

function prevSlide() {
  if (currentSlide.value > 0) {
    goToSlide(currentSlide.value - 1);
  }
}

async function copySlideLink() {
  if (typeof window === "undefined") return;
  const url = `${window.location.origin}${window.location.pathname}#${SLIDE_IDS[currentSlide.value]}`;
  try {
    await navigator.clipboard.writeText(url);
    copiedSlideLink.value = true;
    if (copyTimer) clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      copiedSlideLink.value = false;
    }, 2200);
  } catch {
    copiedSlideLink.value = false;
  }
}

function onKeyDown(ev: KeyboardEvent) {
  const tag = (ev.target as HTMLElement | null)?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
  if (ev.key === "ArrowRight") nextSlide();
  else if (ev.key === "ArrowLeft") prevSlide();
}

function onTouchStart(ev: TouchEvent) {
  const target = ev.target as HTMLElement | null;
  if (target?.closest("input, button, a, select, textarea")) {
    touchStartX = null;
    return;
  }
  touchStartX = ev.touches[0]?.clientX ?? null;
}

function onTouchEnd(ev: TouchEvent) {
  if (touchStartX === null) return;
  const endX = ev.changedTouches[0]?.clientX ?? touchStartX;
  const dx = endX - touchStartX;
  touchStartX = null;
  if (Math.abs(dx) > 64) {
    if (dx < 0) nextSlide();
    else prevSlide();
  }
}

onMounted(() => {
  syncSlideFromHash();
  window.addEventListener("hashchange", syncSlideFromHash);
  window.addEventListener("keydown", onKeyDown);
  if (currentSlide.value === 0) {
    scheduleSlide1Autoplay();
  } else if (currentSlide.value === 1) {
    scheduleSlide2Autoplay();
  } else if (currentSlide.value === 3) {
    scheduleSlide4Autoplay();
  } else if (currentSlide.value === 4) {
    scheduleSlide5Autoplay();
  }
});

onBeforeUnmount(() => {
  if (typeof window !== "undefined") {
    window.removeEventListener("hashchange", syncSlideFromHash);
    window.removeEventListener("keydown", onKeyDown);
  }
  if (copyTimer) clearTimeout(copyTimer);
  stopSlide1Play();
  stopSlide2Play();
  stopSlide4Play();
  stopSlide5Play();
});

// Slide 1 interactive state: 1971..2025 FRED CPIAUCSL & WID.world scrubber (starts at 1971 and autoplays)
const slide1Year = ref<number>(1971);
const slide1Playing = ref<boolean>(false);
let slide1Timer: ReturnType<typeof setInterval> | null = null;
let slide1StartDelay: ReturnType<typeof setTimeout> | null = null;

function stopSlide1Play() {
  slide1Playing.value = false;
  if (slide1StartDelay) {
    clearTimeout(slide1StartDelay);
    slide1StartDelay = null;
  }
  if (slide1Timer) {
    clearInterval(slide1Timer);
    slide1Timer = null;
  }
}

function startSlide1Play() {
  stopSlide1Play();
  if (slide1Year.value >= 2025) {
    slide1Year.value = 1971;
  }
  slide1Playing.value = true;
  slide1Timer = setInterval(() => {
    if (slide1Year.value >= 2025) {
      stopSlide1Play();
      return;
    }
    slide1Year.value += 1;
  }, 110);
}

function scheduleSlide1Autoplay() {
  stopSlide1Play();
  slide1StartDelay = setTimeout(() => {
    slide1StartDelay = null;
    if (currentSlide.value === 0 && slide1Year.value < 2025) {
      startSlide1Play();
    }
  }, 450);
}

function toggleSlide1Play() {
  if (slide1Playing.value) {
    stopSlide1Play();
    return;
  }
  startSlide1Play();
}

const slide1Data = computed(() => {
  const idx = Math.max(0, Math.min(54, slide1Year.value - 1971));
  const pp = US_1971_2025_ANNUAL_PP[idx] ?? 12.6;
  const top10 = US_1971_2025_WID_TOP10[idx] ?? 69.5;
  const bottom50 = US_1971_2025_WID_BOTTOM50[idx] ?? 1.0;
  return {
    year: slide1Year.value,
    dollarValue: (pp / 100).toFixed(2),
    ppPct: Math.round(pp),
    top10Pct: top10.toFixed(1),
    bottom50Pct: bottom50.toFixed(1),
  };
});

// Slide 2 interactive state: precomputed 30-year Credit-Money vs Lotus history for instant zero-lag scrubbing & playback
const slide2History = runCreditMoneySim(
  { ...CREDIT_MONEY_PRESETS.us_1995_2025.params, householdCount: 200 },
  360,
).history;
const slide2Year = ref<number>(1995);
const slide2Playing = ref<boolean>(false);
let slide2Timer: ReturnType<typeof setInterval> | null = null;
let slide2StartDelay: ReturnType<typeof setTimeout> | null = null;

function stopSlide2Play() {
  slide2Playing.value = false;
  if (slide2StartDelay) {
    clearTimeout(slide2StartDelay);
    slide2StartDelay = null;
  }
  if (slide2Timer) {
    clearInterval(slide2Timer);
    slide2Timer = null;
  }
}

function startSlide2Play() {
  stopSlide2Play();
  if (slide2Year.value >= 2025) {
    slide2Year.value = 1995;
  }
  slide2Playing.value = true;
  slide2Timer = setInterval(() => {
    if (slide2Year.value >= 2025) {
      stopSlide2Play();
      return;
    }
    slide2Year.value += 1;
  }, 130);
}

function scheduleSlide2Autoplay() {
  stopSlide2Play();
  slide2StartDelay = setTimeout(() => {
    slide2StartDelay = null;
    if (currentSlide.value === 1 && slide2Year.value < 2025) {
      startSlide2Play();
    }
  }, 450);
}

function toggleSlide2Play() {
  if (slide2Playing.value) {
    stopSlide2Play();
    return;
  }
  startSlide2Play();
}

const slide2Sim = computed(() => {
  const mIdx = Math.min(
    slide2History.length - 1,
    Math.max(0, (slide2Year.value - 1995) * 12),
  );
  return slide2History[mIdx] ?? slide2History[slide2History.length - 1]!;
});

// Slide 4 interactive state: 3-way monetary rule comparison + autoplaying 10-year demand-surge coffee-price chart
const slide4Rule = ref<"fiat" | "btc" | "lotus">("lotus");
const SLIDE4_COFFEE = {
  fiat: [5.0, 5.2, 5.45, 5.8, 6.2, 6.6, 6.95, 7.25, 7.55, 7.85, 8.15],
  btc: [5.0, 3.8, 1.45, 2.95, 4.4, 1.15, 2.6, 0.95, 3.4, 1.75, 2.85],
  lotus: [5.0, 4.82, 4.42, 4.68, 4.92, 4.58, 4.85, 4.78, 4.96, 4.9, 4.95],
} as const;
const slide4Year = ref<number>(0);
const slide4Playing = ref<boolean>(false);
let slide4Timer: ReturnType<typeof setInterval> | null = null;
let slide4StartDelay: ReturnType<typeof setTimeout> | null = null;

function stopSlide4Play() {
  slide4Playing.value = false;
  if (slide4StartDelay) {
    clearTimeout(slide4StartDelay);
    slide4StartDelay = null;
  }
  if (slide4Timer) {
    clearInterval(slide4Timer);
    slide4Timer = null;
  }
}

function startSlide4Play() {
  stopSlide4Play();
  if (slide4Year.value >= 10) {
    slide4Year.value = 0;
  }
  slide4Playing.value = true;
  slide4Timer = setInterval(() => {
    if (slide4Year.value >= 10) {
      stopSlide4Play();
      return;
    }
    slide4Year.value += 1;
  }, 240);
}

function scheduleSlide4Autoplay() {
  stopSlide4Play();
  slide4StartDelay = setTimeout(() => {
    slide4StartDelay = null;
    if (currentSlide.value === 3 && slide4Year.value < 10) {
      startSlide4Play();
    }
  }, 450);
}

function toggleSlide4Play() {
  if (slide4Playing.value) {
    stopSlide4Play();
    return;
  }
  startSlide4Play();
}

function s4X(yr: number): number {
  return 44 + (yr / 10) * 516;
}
function s4Y(price: number): number {
  // $0..$9 -> y=148..14
  return 148 - (Math.max(0, Math.min(9, price)) / 9) * 134;
}
function s4Path(series: readonly number[], maxYr: number): string {
  const pts: string[] = [];
  for (let i = 0; i <= maxYr; i += 1) {
    pts.push(`${i === 0 ? "M" : "L"}${s4X(i).toFixed(1)},${s4Y(series[i]!).toFixed(1)}`);
  }
  return pts.join(" ");
}
const slide4Chart = computed(() => {
  const yr = slide4Year.value;
  return {
    yr,
    fiatPath: s4Path(SLIDE4_COFFEE.fiat, yr),
    btcPath: s4Path(SLIDE4_COFFEE.btc, yr),
    lotusPath: s4Path(SLIDE4_COFFEE.lotus, yr),
    fiatVal: SLIDE4_COFFEE.fiat[yr]!.toFixed(2),
    btcVal: SLIDE4_COFFEE.btc[yr]!.toFixed(2),
    lotusVal: SLIDE4_COFFEE.lotus[yr]!.toFixed(2),
    xEnd: s4X(yr),
    fiatY: s4Y(SLIDE4_COFFEE.fiat[yr]!),
    btcY: s4Y(SLIDE4_COFFEE.btc[yr]!),
    lotusY: s4Y(SLIDE4_COFFEE.lotus[yr]!),
  };
});

// Slide 5 interactive state: live Kiyotaki-Wright / Taleb committed-minority slider (0..15%, starts at 0% and autoplays to 8%)
const slide5MinorityPct = ref<number>(0);
const slide5Playing = ref<boolean>(false);
let slide5Timer: ReturnType<typeof setInterval> | null = null;
let slide5StartDelay: ReturnType<typeof setTimeout> | null = null;

function stopSlide5Play() {
  slide5Playing.value = false;
  if (slide5StartDelay) {
    clearTimeout(slide5StartDelay);
    slide5StartDelay = null;
  }
  if (slide5Timer) {
    clearInterval(slide5Timer);
    slide5Timer = null;
  }
}

function startSlide5Play() {
  stopSlide5Play();
  if (slide5MinorityPct.value >= 8) {
    slide5MinorityPct.value = 0;
  }
  slide5Playing.value = true;
  slide5Timer = setInterval(() => {
    if (slide5MinorityPct.value >= 8) {
      stopSlide5Play();
      return;
    }
    slide5MinorityPct.value = Math.min(8, Number((slide5MinorityPct.value + 0.5).toFixed(1)));
  }, 140);
}

function scheduleSlide5Autoplay() {
  stopSlide5Play();
  slide5StartDelay = setTimeout(() => {
    slide5StartDelay = null;
    if (currentSlide.value === 4 && slide5MinorityPct.value < 8) {
      startSlide5Play();
    }
  }, 450);
}

function toggleSlide5Play() {
  if (slide5Playing.value) {
    stopSlide5Play();
    return;
  }
  startSlide5Play();
}
const slide5Result = computed(() => {
  const res = runCurrencyCompSim(
    {
      ...CURRENCY_COMP_PRESETS.emerging_crisis.params,
      agentCount: 150,
      intransigentMinorityPct: slide5MinorityPct.value,
      seedMiningGifting: Math.min(90, 25 + slide5MinorityPct.value * 4),
    },
    120,
  );
  return res.latest;
});

watch(currentSlide, (idx) => {
  copiedSlideLink.value = false;
  stopSlide1Play();
  stopSlide2Play();
  stopSlide4Play();
  stopSlide5Play();
  if (idx === 0 && slide1Year.value < 2025) {
    scheduleSlide1Autoplay();
  } else if (idx === 1 && slide2Year.value < 2025) {
    scheduleSlide2Autoplay();
  } else if (idx === 3 && slide4Year.value < 10) {
    scheduleSlide4Autoplay();
  } else if (idx === 4 && slide5MinorityPct.value < 8) {
    scheduleSlide5Autoplay();
  }
});
</script>

<template>
  <main
    id="content"
    tabindex="-1"
    class="tour-shell"
    @touchstart.passive="onTouchStart"
    @touchend.passive="onTouchEnd"
  >
    <!-- Pinned Progress & Quick-Exit Bar -->
    <div class="tour-topbar">
      <div class="tour-progress-meta">
        <span class="tour-step-badge">
          {{
            t("tourPage.chrome.stepOf", {
              current: String(currentSlide + 1),
              total: String(SLIDE_IDS.length),
            })
          }}
        </span>
        <nav class="tour-dots" :aria-label="t('tourPage.chrome.progressAria')">
          <button
            v-for="(sid, idx) in SLIDE_IDS"
            :key="sid"
            type="button"
            class="tour-dot"
            :class="{
              'tour-dot--active': idx === currentSlide,
              'tour-dot--done': idx < currentSlide,
            }"
            :aria-current="idx === currentSlide ? 'step' : undefined"
            :aria-label="
              t('tourPage.chrome.jumpToStep', {
                step: String(idx + 1),
              })
            "
            @click="goToSlide(idx)"
          >
            {{ idx + 1 }}
          </button>
        </nav>
      </div>

      <div class="tour-quick-actions">
        <button type="button" class="tour-ghost-btn" @click="copySlideLink">
          {{
            copiedSlideLink
              ? t("tourPage.chrome.copied")
              : t("tourPage.chrome.copySlide")
          }}
        </button>
        <NuxtLink
          v-if="canJoin"
          to="/citizens/"
          class="tour-ghost-btn tour-ghost-btn--accent"
        >
          {{ t("navigation.citizens") }}
        </NuxtLink>
      </div>
    </div>

    <!-- SLIDE 1: The Diagnosis (FRED 1971-2025 Scrubber) -->
    <section v-if="currentSlide === 0" class="tour-slide">
      <p class="tour-eyebrow">{{ t("tourPage.s1.eyebrow") }}</p>
      <h1 class="tour-h1">{{ t("tourPage.s1.title") }}</h1>
      <p class="tour-lead">{{ t("tourPage.s1.lead") }}</p>

      <div class="tour-widget">
        <div class="tour-widget-head">
          <label for="tour-s1-year" class="tour-widget-prompt">
            {{ t("tourPage.s1.prompt") }}
          </label>
          <div class="tour-s2-controls">
            <button
              type="button"
              class="tour-seg-btn"
              :class="{ 'tour-seg-btn--active': slide1Playing }"
              @click="toggleSlide1Play"
            >
              {{ slide1Playing ? "❚❚" : "▶" }}
            </button>
            <span class="tour-year-pill">{{ slide1Data.year }}</span>
          </div>
        </div>
        <input
          id="tour-s1-year"
          v-model.number="slide1Year"
          type="range"
          min="1971"
          max="2025"
          step="1"
          class="tour-range"
          @input="stopSlide1Play"
        />
        <div class="tour-range-ends">
          <a
            href="https://wtfhappenedin1971.com/"
            target="_blank"
            rel="noopener noreferrer"
            class="tour-easter-egg"
          >1971</a>
          <span>1998</span>
          <span>2025</span>
        </div>

        <div class="tour-metrics">
          <div class="tour-metric tour-metric--warn">
            <span class="tour-metric-label">{{ t("tourPage.s1.dollarLabel") }}</span>
            <strong class="tour-metric-val">${{ slide1Data.dollarValue }}</strong>
            <span class="tour-metric-sub">{{ t("tourPage.s1.dollarSub", { pct: String(slide1Data.ppPct) }) }}</span>
          </div>
          <div class="tour-metric">
            <span class="tour-metric-label">{{ t("tourPage.s1.top10Label") }}</span>
            <strong class="tour-metric-val">{{ slide1Data.top10Pct }}%</strong>
            <span class="tour-metric-sub">{{ t("tourPage.s1.top10Sub") }}</span>
          </div>
          <div class="tour-metric">
            <span class="tour-metric-label">{{ t("tourPage.s1.bottom50Label") }}</span>
            <strong class="tour-metric-val">{{ slide1Data.bottom50Pct }}%</strong>
            <span class="tour-metric-sub">{{ t("tourPage.s1.bottom50Sub") }}</span>
          </div>
        </div>
        <p class="tour-citation">{{ t("tourPage.s1.citation") }}</p>
      </div>

      <p class="tour-takeaway">{{ t("tourPage.s1.takeaway") }}</p>
      <p class="tour-deep-link">
        <NuxtLink :to="lp('/vision/')">{{ t("tourPage.s1.deepLink") }}</NuxtLink>
      </p>
    </section>

    <!-- SLIDE 2: Why Debt-Money Concentrates Wealth (Live Mini-Sim) -->
    <section v-else-if="currentSlide === 1" class="tour-slide">
      <p class="tour-eyebrow">{{ t("tourPage.s2.eyebrow") }}</p>
      <h1 class="tour-h1">{{ t("tourPage.s2.title") }}</h1>
      <p class="tour-lead">{{ t("tourPage.s2.lead") }}</p>

      <div class="tour-widget">
        <div class="tour-widget-head">
          <label for="tour-s2-year" class="tour-widget-prompt">
            {{ t("tourPage.s2.prompt") }}
          </label>
          <div class="tour-s2-controls">
            <button
              type="button"
              class="tour-seg-btn tour-seg-btn--active"
              :aria-label="slide2Playing ? t('creditMoney.controls.pause') : t('creditMoney.controls.play')"
              @click="toggleSlide2Play"
            >
              {{ slide2Playing ? "❚❚" : "▶" }}
            </button>
            <span class="tour-year-pill">{{ slide2Year }}</span>
          </div>
        </div>

        <input
          id="tour-s2-year"
          v-model.number="slide2Year"
          type="range"
          min="1995"
          max="2025"
          step="1"
          class="tour-range"
          @input="stopSlide2Play"
        />
        <div class="tour-range-ends">
          <span>{{ t("tourPage.s2.btnStart") }}</span>
          <span>2010</span>
          <span>{{ t("tourPage.s2.btnEnd") }}</span>
        </div>

        <div class="tour-compare-grid">
          <div class="tour-compare-card tour-compare-card--fiat">
            <h3>{{ t("tourPage.s2.fiatTitle") }}</h3>
            <div class="tour-compare-bars">
              <div class="tour-cbar">
                <div class="tour-cbar-head">
                  <span>{{ t("tourPage.s2.metricPp") }}</span>
                  <strong>{{ slide2Sim.purchasingPower.toFixed(0) }}%</strong>
                </div>
                <div class="tour-bar-track">
                  <div
                    class="tour-bar-fill tour-bar-fill--warn"
                    :style="{ width: `${Math.min(100, slide2Sim.purchasingPower)}%` }"
                  />
                </div>
              </div>
              <div class="tour-cbar">
                <div class="tour-cbar-head">
                  <span>{{ t("tourPage.s2.metricTop10") }}</span>
                  <strong>{{ slide2Sim.top10SharePct.toFixed(1) }}%</strong>
                </div>
                <div class="tour-bar-track">
                  <div
                    class="tour-bar-fill tour-bar-fill--warn"
                    :style="{ width: `${Math.min(100, slide2Sim.top10SharePct)}%` }"
                  />
                </div>
              </div>
              <div class="tour-cbar">
                <div class="tour-cbar-head">
                  <span>{{ t("tourPage.s2.metricPlanners") }}</span>
                  <strong>{{ slide2Sim.longHorizonPct.toFixed(0) }}%</strong>
                </div>
                <div class="tour-bar-track">
                  <div
                    class="tour-bar-fill tour-bar-fill--blue"
                    :style="{ width: `${Math.min(100, slide2Sim.longHorizonPct)}%` }"
                  />
                </div>
              </div>
            </div>
          </div>

          <div class="tour-compare-card tour-compare-card--lotus">
            <h3>{{ t("tourPage.s2.lotusTitle") }}</h3>
            <div class="tour-compare-bars">
              <div class="tour-cbar">
                <div class="tour-cbar-head">
                  <span>{{ t("tourPage.s2.metricPp") }}</span>
                  <strong>{{ slide2Sim.lotus.purchasingPower.toFixed(0) }}%</strong>
                </div>
                <div class="tour-bar-track">
                  <div
                    class="tour-bar-fill tour-bar-fill--lotus"
                    :style="{ width: `${Math.min(100, slide2Sim.lotus.purchasingPower)}%` }"
                  />
                </div>
              </div>
              <div class="tour-cbar">
                <div class="tour-cbar-head">
                  <span>{{ t("tourPage.s2.metricTop10") }}</span>
                  <strong>{{ slide2Sim.lotus.top10SharePct.toFixed(1) }}%</strong>
                </div>
                <div class="tour-bar-track">
                  <div
                    class="tour-bar-fill tour-bar-fill--lotus"
                    :style="{ width: `${Math.min(100, slide2Sim.lotus.top10SharePct)}%` }"
                  />
                </div>
              </div>
              <div class="tour-cbar">
                <div class="tour-cbar-head">
                  <span>{{ t("tourPage.s2.metricPlanners") }}</span>
                  <strong>{{ slide2Sim.lotus.longHorizonPct.toFixed(0) }}%</strong>
                </div>
                <div class="tour-bar-track">
                  <div
                    class="tour-bar-fill tour-bar-fill--lotus"
                    :style="{ width: `${Math.min(100, slide2Sim.lotus.longHorizonPct)}%` }"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
        <p class="tour-citation">{{ t("tourPage.s2.citation") }}</p>
      </div>

      <p class="tour-takeaway">{{ t("tourPage.s2.takeaway") }}</p>
      <p class="tour-deep-link">
        <NuxtLink :to="lp('/credit-money/')">{{ t("tourPage.s2.deepLink") }}</NuxtLink>
      </p>
    </section>

    <!-- SLIDE 3: Why Bitcoin Stalled at the Coffee Shop -->
    <section v-else-if="currentSlide === 2" class="tour-slide">
      <p class="tour-eyebrow">{{ t("tourPage.s3.eyebrow") }}</p>
      <h1 class="tour-h1">{{ t("tourPage.s3.title") }}</h1>
      <p class="tour-lead">{{ t("tourPage.s3.lead") }}</p>

      <div class="tour-widget">
        <p class="tour-widget-prompt">{{ t("tourPage.s3.prompt") }}</p>
        <div class="tour-bar-list">
          <div class="tour-bar-row">
            <div class="tour-bar-meta">
              <span>{{ t("tourPage.s3.barTrial") }}</span>
              <strong>~20%</strong>
            </div>
            <div class="tour-bar-track">
              <div class="tour-bar-fill tour-bar-fill--muted" style="width: 20%" />
            </div>
          </div>
          <div class="tour-bar-row">
            <div class="tour-bar-meta">
              <span>{{ t("tourPage.s3.barActive") }}</span>
              <strong>~1.5%</strong>
            </div>
            <div class="tour-bar-track">
              <div class="tour-bar-fill tour-bar-fill--warn" style="width: 3%" />
            </div>
          </div>
          <div class="tour-bar-row">
            <div class="tour-bar-meta">
              <span>{{ t("tourPage.s3.barHoard") }}</span>
              <strong>~98%</strong>
            </div>
            <div class="tour-bar-track">
              <div class="tour-bar-fill tour-bar-fill--blue" style="width: 98%" />
            </div>
          </div>
        </div>
        <p class="tour-citation">{{ t("tourPage.s3.citation") }}</p>
      </div>

      <p class="tour-takeaway">{{ t("tourPage.s3.takeaway") }}</p>
      <p class="tour-deep-link">
        <NuxtLink :to="lp('/bitcoin-economics/')">{{ t("tourPage.s3.deepLink") }}</NuxtLink>
      </p>
    </section>

    <!-- SLIDE 4: How Lotus Fixes It (Live Demand-Surge Coffee-Price Chart + 3 Rules) -->
    <section v-else-if="currentSlide === 3" class="tour-slide">
      <p class="tour-eyebrow">{{ t("tourPage.s4.eyebrow") }}</p>
      <h1 class="tour-h1">{{ t("tourPage.s4.title") }}</h1>
      <p class="tour-lead">{{ t("tourPage.s4.lead") }}</p>

      <div class="tour-widget">
        <div class="tour-widget-head">
          <label for="tour-s4-year" class="tour-widget-prompt">{{ t("tourPage.s4.chartPrompt") }}</label>
          <div class="tour-s2-controls">
            <button
              type="button"
              class="tour-seg-btn"
              :class="{ 'tour-seg-btn--active': slide4Playing }"
              @click="toggleSlide4Play"
            >
              {{ slide4Playing ? "❚❚" : "▶" }}
            </button>
            <span class="tour-year-pill">{{ t("tourPage.s4.yearLabel", { n: String(slide4Chart.yr) }) }}</span>
          </div>
        </div>

        <svg
          class="tour-s4-svg"
          viewBox="0 0 580 166"
          role="img"
          :aria-label="t('tourPage.s4.chartPrompt')"
        >
          <!-- Grid lines ($0, $3, $5 baseline, $6, $9) -->
          <line x1="44" y1="14" x2="560" y2="14" stroke="#e9e2ee" stroke-width="1" />
          <line x1="44" y1="58.7" x2="560" y2="58.7" stroke="#e9e2ee" stroke-width="1" />
          <line x1="44" y1="73.6" x2="560" y2="73.6" stroke="#c8b8d4" stroke-width="1" stroke-dasharray="4 4" />
          <line x1="44" y1="103.3" x2="560" y2="103.3" stroke="#e9e2ee" stroke-width="1" />
          <line x1="44" y1="148" x2="560" y2="148" stroke="#d9cfe0" stroke-width="1" />
          <text x="38" y="18" text-anchor="end" class="tour-svg-tick">$9</text>
          <text x="38" y="77" text-anchor="end" class="tour-svg-tick tour-svg-tick--bold">$5</text>
          <text x="38" y="151" text-anchor="end" class="tour-svg-tick">$0</text>
          <text x="44" y="162" text-anchor="start" class="tour-svg-tick">Y0</text>
          <text x="302" y="162" text-anchor="middle" class="tour-svg-tick">Y5</text>
          <text x="560" y="162" text-anchor="end" class="tour-svg-tick">Y10</text>

          <!-- USD (dashed burnt-orange + square) -->
          <path
            :d="slide4Chart.fiatPath"
            fill="none"
            stroke="#d55e00"
            stroke-dasharray="7 4"
            :stroke-width="slide4Rule === 'fiat' ? 3.2 : 2"
            :opacity="slide4Rule === 'fiat' ? 1 : 0.42"
          />
          <rect
            :x="slide4Chart.xEnd - 4"
            :y="slide4Chart.fiatY - 4"
            width="8"
            height="8"
            fill="#d55e00"
            :opacity="slide4Rule === 'fiat' ? 1 : 0.55"
          />

          <!-- Bitcoin (dotted blue + triangle) -->
          <path
            :d="slide4Chart.btcPath"
            fill="none"
            stroke="#0072b2"
            stroke-dasharray="2 4"
            stroke-linecap="round"
            :stroke-width="slide4Rule === 'btc' ? 3.4 : 2.2"
            :opacity="slide4Rule === 'btc' ? 1 : 0.42"
          />
          <polygon
            :points="`${slide4Chart.xEnd},${slide4Chart.btcY - 5} ${slide4Chart.xEnd - 4.5},${slide4Chart.btcY + 4} ${slide4Chart.xEnd + 4.5},${slide4Chart.btcY + 4}`"
            fill="#0072b2"
            :opacity="slide4Rule === 'btc' ? 1 : 0.55"
          />

          <!-- Lotus (solid teal + circle) -->
          <path
            :d="slide4Chart.lotusPath"
            fill="none"
            stroke="#009e73"
            :stroke-width="slide4Rule === 'lotus' ? 3.4 : 2.2"
            :opacity="slide4Rule === 'lotus' ? 1 : 0.42"
          />
          <circle
            :cx="slide4Chart.xEnd"
            :cy="slide4Chart.lotusY"
            r="4.5"
            fill="#009e73"
            :opacity="slide4Rule === 'lotus' ? 1 : 0.55"
          />
        </svg>

        <input
          id="tour-s4-year"
          v-model.number="slide4Year"
          type="range"
          min="0"
          max="10"
          step="1"
          class="tour-range"
          @input="stopSlide4Play"
        />

        <div class="tour-toggle-group" role="group">
          <button
            type="button"
            class="tour-seg-btn tour-seg-btn--legend"
            :class="{ 'tour-seg-btn--active': slide4Rule === 'fiat' }"
            @click="slide4Rule = 'fiat'"
          >
            <span class="tour-swatch tour-swatch--fiat" aria-hidden="true">■</span>
            {{ t("tourPage.s4.tabFiat") }} · <strong>${{ slide4Chart.fiatVal }}</strong>
          </button>
          <button
            type="button"
            class="tour-seg-btn tour-seg-btn--legend"
            :class="{ 'tour-seg-btn--active': slide4Rule === 'btc' }"
            @click="slide4Rule = 'btc'"
          >
            <span class="tour-swatch tour-swatch--btc" aria-hidden="true">▲</span>
            {{ t("tourPage.s4.tabBtc") }} · <strong>${{ slide4Chart.btcVal }}</strong>
          </button>
          <button
            type="button"
            class="tour-seg-btn tour-seg-btn--legend"
            :class="{ 'tour-seg-btn--active': slide4Rule === 'lotus' }"
            @click="slide4Rule = 'lotus'"
          >
            <span class="tour-swatch tour-swatch--lotus" aria-hidden="true">●</span>
            {{ t("tourPage.s4.tabLotus") }} · <strong>${{ slide4Chart.lotusVal }}</strong>
          </button>
        </div>

        <div class="tour-rule-panel">
          <p class="tour-rule-body">{{ t(`tourPage.s4.rules.${slide4Rule}.body`) }}</p>
          <p class="tour-rule-verdict">
            <strong>{{ t("tourPage.s4.verdictLabel") }}:</strong>
            {{ t(`tourPage.s4.rules.${slide4Rule}.verdict`) }}
          </p>
        </div>
      </div>

      <div class="tour-precedent-box">
        <p>
          <strong>{{ t("tourPage.s4.caveatTitle") }}:</strong>
          {{ t("tourPage.s4.caveatBody") }}
        </p>
      </div>

      <p class="tour-deep-link">
        <NuxtLink :to="lp('/economic-rapture/')">{{ t("tourPage.s4.deepLink") }}</NuxtLink>
      </p>
    </section>

    <!-- SLIDE 5: Can Honest Money Actually Win? (Live Tipping-Point Slider) -->
    <section v-else-if="currentSlide === 4" class="tour-slide">
      <p class="tour-eyebrow">{{ t("tourPage.s5.eyebrow") }}</p>
      <h1 class="tour-h1">{{ t("tourPage.s5.title") }}</h1>
      <p class="tour-lead">{{ t("tourPage.s5.lead") }}</p>

      <div class="tour-widget">
        <div class="tour-widget-head">
          <label for="tour-s5-minority" class="tour-widget-prompt">
            {{ t("tourPage.s5.prompt") }}
          </label>
          <div class="tour-s2-controls">
            <button
              type="button"
              class="tour-seg-btn"
              :class="{ 'tour-seg-btn--active': slide5Playing }"
              @click="toggleSlide5Play"
            >
              {{ slide5Playing ? "❚❚" : "▶" }}
            </button>
            <span class="tour-year-pill">{{ slide5MinorityPct.toFixed(1) }}%</span>
          </div>
        </div>
        <input
          id="tour-s5-minority"
          v-model.number="slide5MinorityPct"
          type="range"
          min="0"
          max="15"
          step="0.5"
          class="tour-range"
          @input="stopSlide5Play"
        />
        <div class="tour-range-ends">
          <span>0%</span>
          <span>3.5%</span>
          <span>15%</span>
        </div>

        <div class="tour-metrics">
          <div class="tour-metric tour-metric--lotus">
            <span class="tour-metric-label">{{ t("tourPage.s5.xpiAcceptLabel") }}</span>
            <strong class="tour-metric-val">{{ slide5Result.xpiAcceptancePct.toFixed(0) }}%</strong>
            <span class="tour-metric-sub">{{ t("tourPage.s5.xpiAcceptSub") }}</span>
          </div>
          <div class="tour-metric">
            <span class="tour-metric-label">{{ t("tourPage.s5.bilateralLabel") }}</span>
            <strong class="tour-metric-val">{{ slide5Result.bilateralXpiSettlementPct.toFixed(0) }}%</strong>
            <span class="tour-metric-sub">{{ t("tourPage.s5.bilateralSub") }}</span>
          </div>
          <div class="tour-metric">
            <span class="tour-metric-label">{{ t("tourPage.s5.argLabel") }}</span>
            <strong class="tour-metric-val">-99.2%</strong>
            <span class="tour-metric-sub">{{ t("tourPage.s5.argSub") }}</span>
          </div>
        </div>
        <p class="tour-citation">{{ t("tourPage.s5.citation") }}</p>
      </div>

      <div class="tour-precedent-box">
        <p>
          <strong>{{ t("tourPage.s5.chenowethTitle") }}</strong>
          {{ t("tourPage.s5.chenowethBody") }}
          <a
            href="https://www.hks.harvard.edu/centers/carr/publications/35-rule-how-small-minority-can-change-world"
            target="_blank"
            rel="noopener noreferrer"
          >{{ t("tourPage.s5.chenowethLink") }}</a>
        </p>
      </div>

      <p class="tour-takeaway">{{ t("tourPage.s5.takeaway") }}</p>
      <p class="tour-deep-link">
        <NuxtLink :to="lp('/currency-competition/')">{{ t("tourPage.s5.deepLink") }}</NuxtLink>
      </p>
    </section>

    <!-- SLIDE 6: Where We Start & How You Join -->
    <section v-else class="tour-slide">
      <p class="tour-eyebrow">{{ t("tourPage.s6.eyebrow") }}</p>
      <h1 class="tour-h1">{{ t("tourPage.s6.title") }}</h1>
      <p class="tour-lead">{{ t("tourPage.s6.lead") }}</p>

      <div class="tour-action-grid">
        <NuxtLink :to="canJoin ? '/citizens/' : lp('/get-started/#get-xpi')" class="tour-action-card tour-action-card--primary">
          <h3>{{ t("tourPage.s6.citizensTitle") }}</h3>
          <p>{{ t("tourPage.s6.citizensSub") }}</p>
        </NuxtLink>
        <NuxtLink :to="lp('/wallets/')" class="tour-action-card">
          <h3>{{ t("tourPage.s6.vaseTitle") }}</h3>
          <p>{{ t("tourPage.s6.vaseSub") }}</p>
        </NuxtLink>
        <NuxtLink :to="lp('/gameplan/')" class="tour-action-card">
          <h3>{{ t("tourPage.s6.gameplanTitle") }}</h3>
          <p>{{ t("tourPage.s6.gameplanSub") }}</p>
        </NuxtLink>
        <NuxtLink :to="lp('/developers/')" class="tour-action-card">
          <h3>{{ t("tourPage.s6.devsTitle") }}</h3>
          <p>{{ t("tourPage.s6.devsSub") }}</p>
        </NuxtLink>
      </div>

      <p class="tour-takeaway">{{ t("tourPage.s6.takeaway") }}</p>
    </section>

    <!-- Bottom Slide Navigation -->
    <nav class="tour-footer-nav" :aria-label="t('tourPage.chrome.progressAria')">
      <button
        type="button"
        class="tour-nav-btn tour-nav-btn--back"
        :disabled="currentSlide === 0"
        @click="prevSlide"
      >
        ← {{ t("tourPage.chrome.back") }}
      </button>

      <span class="tour-key-hint">{{ t("tourPage.chrome.keyHint") }}</span>

      <button
        v-if="currentSlide < SLIDE_IDS.length - 1"
        type="button"
        class="tour-nav-btn tour-nav-btn--next"
        @click="nextSlide"
      >
        {{ t("tourPage.chrome.next") }} →
      </button>
      <NuxtLink
        v-else
        :to="canJoin ? '/citizens/' : lp('/get-started/#get-xpi')"
        class="tour-nav-btn tour-nav-btn--next"
      >
        {{ canJoin ? t("navigation.citizens") : t("navigation.mineFree") }} →
      </NuxtLink>
    </nav>
  </main>
</template>

<style scoped>
.tour-shell {
  width: min(92%, 52rem);
  margin-inline: auto;
  padding-block: 0.9rem clamp(2rem, 4vw, 3rem);
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.tour-topbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem 0.9rem;
  padding: 0.5rem 0.85rem;
  border-radius: 0.85rem;
  border: 1px solid #dfd5e4;
  background: rgba(255, 255, 255, 0.94);
  backdrop-filter: blur(8px);
  position: sticky;
  top: 4.65rem;
  z-index: 30;
}

.tour-progress-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem;
}

.tour-step-badge {
  font-size: 0.82rem;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--purple);
}

.tour-dots {
  display: inline-flex;
  gap: 0.35rem;
}

.tour-dot {
  width: 1.85rem;
  height: 1.85rem;
  border-radius: 999px;
  border: 1px solid #cfc2d6;
  background: #fff;
  color: #5b4f64;
  font-size: 0.8rem;
  font-weight: 700;
  cursor: pointer;
}

.tour-dot--done {
  background: #f5ebf8;
  border-color: #b78cc7;
  color: var(--purple);
}

.tour-dot--active {
  background: var(--purple);
  border-color: var(--purple);
  color: #fff;
}

.tour-quick-actions {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
}

.tour-ghost-btn {
  padding: 0.4rem 0.8rem;
  border-radius: 999px;
  border: 1px solid #d7c9de;
  background: #fff;
  color: #42374a;
  font-size: 0.82rem;
  font-weight: 700;
  text-decoration: none;
  cursor: pointer;
}

.tour-ghost-btn--accent {
  background: var(--purple);
  border-color: var(--purple);
  color: #fff;
}

.tour-slide {
  display: flex;
  flex-direction: column;
  gap: 0.8rem;
}

.tour-eyebrow {
  margin: 0;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 0.78rem;
  font-weight: 800;
  color: var(--purple);
}

.tour-h1 {
  margin: 0;
  font-size: clamp(1.7rem, 3.4vw, 2.35rem);
  line-height: 1.08;
  letter-spacing: -0.025em;
}

.tour-lead {
  margin: 0;
  font-size: clamp(0.98rem, 1.3vw, 1.08rem);
  line-height: 1.48;
  color: #3f3547;
  max-width: 72ch;
}

.tour-widget {
  padding: clamp(0.95rem, 2vw, 1.25rem);
  border-radius: 1rem;
  border: 1px solid #dccfe3;
  background: #fbf8fc;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.tour-widget-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.65rem;
}

.tour-widget-prompt {
  font-size: 0.92rem;
  font-weight: 700;
  color: #2f2437;
  margin: 0;
}

.tour-year-pill {
  display: inline-block;
  min-width: 4.75rem;
  box-sizing: border-box;
  text-align: center;
  padding: 0.2rem 0.7rem;
  border-radius: 999px;
  background: var(--purple);
  color: #fff;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
}

.tour-range {
  width: 100%;
  accent-color: var(--purple);
  cursor: pointer;
}

.tour-range::-webkit-slider-thumb {
  border: 2px solid var(--purple);
  box-shadow: 0 1px 4px rgba(34, 28, 37, 0.24);
}

.tour-range::-moz-range-thumb {
  border: 2px solid var(--purple);
  box-shadow: 0 1px 4px rgba(34, 28, 37, 0.24);
}

.tour-range-ends {
  display: flex;
  justify-content: space-between;
  font-size: 0.8rem;
  color: #6a5f74;
  margin-top: -0.45rem;
}

.tour-easter-egg,
.tour-easter-egg:hover,
.tour-easter-egg:visited {
  color: inherit;
  text-decoration: none;
  cursor: default;
}

.tour-metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
  gap: 0.65rem;
}

.tour-metric {
  padding: 0.75rem 0.9rem;
  border-radius: 0.75rem;
  border: 1px solid #e2d8e8;
  background: #fff;
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
}

.tour-metric--warn {
  border-color: #f0c2b8;
  background: #fff8f6;
}

.tour-metric--lotus {
  border-color: #c5e6d8;
  background: #f4fcf8;
}

.tour-metric-label {
  font-size: 0.78rem;
  font-weight: 700;
  color: #5f5369;
}

.tour-metric-val {
  font-size: 1.55rem;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
  color: #1f1726;
}

.tour-metric-sub {
  font-size: 0.8rem;
  color: #5b5064;
}

.tour-toggle-group {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}

.tour-seg-btn {
  padding: 0.4rem 0.85rem;
  border-radius: 999px;
  border: 1px solid #ccb9d6;
  background: #fff;
  color: #453750;
  font-size: 0.84rem;
  font-weight: 700;
  cursor: pointer;
}

.tour-seg-btn--active {
  background: var(--purple);
  border-color: var(--purple);
  color: #fff;
}

.tour-compare-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr));
  gap: 0.9rem;
}

.tour-compare-card {
  padding: 1rem 1.15rem;
  border-radius: 0.85rem;
  border: 1px solid #e2d8e8;
  background: #fff;
}

.tour-compare-card--fiat {
  border-color: #efc4bc;
  background: #fff9f7;
}

.tour-compare-card--lotus {
  border-color: #bee2d3;
  background: #f4fcf8;
}

.tour-compare-card h3 {
  margin: 0 0 0.7rem;
  font-size: 1rem;
}

.tour-compare-card ul {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.tour-compare-card li {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  font-size: 0.92rem;
}

.tour-bar-list {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}

.tour-bar-meta {
  display: flex;
  justify-content: space-between;
  font-size: 0.9rem;
  margin-bottom: 0.25rem;
}

.tour-bar-track {
  height: 0.7rem;
  border-radius: 999px;
  background: #e9e2ee;
  overflow: hidden;
}

.tour-bar-fill {
  height: 100%;
  border-radius: 999px;
}

.tour-bar-fill--muted {
  background: #6c6278;
}

.tour-bar-fill--warn {
  background: #d55e00;
}

.tour-bar-fill--blue {
  background: #0072b2;
}

.tour-bar-fill--lotus {
  background: #009e73;
}

.tour-s2-controls {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
}

.tour-compare-bars {
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
}

.tour-cbar-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  font-size: 0.88rem;
  margin-bottom: 0.2rem;
}

.tour-bar-fill {
  transition: width 0.14s ease;
}

.tour-s4-svg {
  width: 100%;
  height: auto;
  max-height: 11rem;
  display: block;
}

.tour-svg-tick {
  font-size: 11px;
  fill: #6a5f74;
  font-variant-numeric: tabular-nums;
}

.tour-svg-tick--bold {
  font-weight: 700;
  fill: #3d3147;
}

.tour-seg-btn--legend {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  font-variant-numeric: tabular-nums;
}

.tour-swatch--fiat {
  color: #d55e00;
}

.tour-swatch--btc {
  color: #0072b2;
}

.tour-swatch--lotus {
  color: #009e73;
}

.tour-seg-btn--active .tour-swatch {
  color: #fff;
}

.tour-rule-panel {
  padding: 0.75rem 1rem;
  border-radius: 0.8rem;
  border: 1px solid #dfd3e6;
  background: #fff;
}

.tour-rule-body {
  margin: 0 0 0.4rem;
  font-size: 0.92rem;
  line-height: 1.5;
}

.tour-rule-panel h3 {
  margin: 0 0 0.4rem;
}

.tour-rule-panel p {
  margin: 0 0 0.55rem;
  line-height: 1.55;
}

.tour-rule-verdict {
  margin-bottom: 0 !important;
  color: #362940;
}

.tour-caveat-box {
  padding: 0.9rem 1.1rem;
  border-radius: 0.75rem;
  border-left: 3px solid #d55e00;
  background: #fff8f3;
}

.tour-caveat-box h4 {
  margin: 0 0 0.25rem;
  font-size: 0.92rem;
  color: #9a3412;
}

.tour-caveat-box p {
  margin: 0;
  font-size: 0.88rem;
  line-height: 1.5;
  color: #4f3a30;
}

.tour-action-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(13.5rem, 1fr));
  gap: 0.9rem;
}

.tour-action-card {
  padding: 1.15rem 1.2rem;
  border-radius: 0.9rem;
  border: 1px solid #d8c8e2;
  background: #fff;
  text-decoration: none;
  color: inherit;
  transition: transform 0.14s ease, border-color 0.14s ease;
}

.tour-action-card:hover {
  transform: translateY(-2px);
  border-color: var(--purple);
}

.tour-action-card--primary {
  background: var(--purple);
  border-color: var(--purple);
  color: #fff;
}

.tour-action-card h3 {
  margin: 0 0 0.3rem;
  font-size: 1.05rem;
}

.tour-action-card p {
  margin: 0;
  font-size: 0.88rem;
  opacity: 0.88;
}

.tour-precedent-box {
  padding: 0.7rem 1rem;
  border-radius: 0.75rem;
  border-left: 3px solid var(--purple);
  background: #f8f2fa;
}

.tour-precedent-box p {
  margin: 0;
  font-size: 0.88rem;
  line-height: 1.5;
  color: #362940;
}

.tour-precedent-box a {
  font-weight: 700;
  white-space: nowrap;
}

.tour-citation {
  margin: 0;
  font-size: 0.78rem;
  color: #6b5f75;
}

.tour-takeaway {
  margin: 0;
  font-size: 1.02rem;
  font-weight: 600;
  line-height: 1.55;
  color: #241b2b;
}

.tour-deep-link {
  margin: 0;
  font-size: 0.92rem;
  font-weight: 700;
}

.tour-footer-nav {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding-top: 0.85rem;
  border-top: 1px solid #e4dbe9;
}

.tour-nav-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  padding: 0.58rem 1.2rem;
  border-radius: 999px;
  font-weight: 700;
  font-size: 0.92rem;
  text-decoration: none;
  cursor: pointer;
}

.tour-nav-btn--back {
  border: 1px solid #cfc1d8;
  background: #fff;
  color: #3f3349;
}

.tour-nav-btn--back:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.tour-nav-btn--next {
  border: 1px solid var(--purple);
  background: var(--purple);
  color: #fff;
}

.tour-key-hint {
  font-size: 0.8rem;
  color: #70647a;
}

@media (max-width: 640px) {
  .tour-key-hint {
    display: none;
  }
}
</style>
