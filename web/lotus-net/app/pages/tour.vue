<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  US_1971_2025_ANNUAL_PP,
  US_1971_2025_WID_TOP01,
  US_1971_2025_WID_TOP1,
} from "../data/empiricalBenchmarks";
import {
  CREDIT_MONEY_PRESETS,
  runCreditMoneySim,
} from "../sim/creditMoneyAbm";
import { runDemandSurgeCoffeeSim } from "../sim/demandSurgeSim";
import { USD_PER_AVU } from "../sim/avuMiningEquilibrium";
import economicRapture from "../data/economic-rapture.json";

const lp = useLocalizedHref();
const { t } = useI18n({ useScope: "global" });
const route = useRoute();
const canonicalUrl = computed(() => {
  const path = route.path.endsWith("/") ? route.path : `${route.path}/`;
  return `https://lotus.net${path}`;
});
const config = useRuntimeConfig().public;
const localReview = useLocalReview();
const canJoin = computed(
  () => config.publicCitizens || (localReview.value && config.memberPilot),
);

useHead({
  title: () => t("tourPage.meta.title"),
  titleTemplate: null,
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
  ogUrl: canonicalUrl,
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
  } else if (currentSlide.value === 2) {
    scheduleSlide4Autoplay();
  } else if (currentSlide.value === 3) {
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

// Slide 1 interactive state: 1971..2025 FRED CPIAUCSL & WID.world scrubber (starts at 1971 and autoplays smoothly)
const slide1Year = ref<number>(1971);
const slide1Playing = ref<boolean>(false);
let slide1Raf: number | null = null;
let slide1LastTs: number | null = null;
let slide1StartDelay: ReturnType<typeof setTimeout> | null = null;

function stopSlide1Play() {
  slide1Playing.value = false;
  slide1LastTs = null;
  if (slide1StartDelay) {
    clearTimeout(slide1StartDelay);
    slide1StartDelay = null;
  }
  if (slide1Raf !== null) {
    cancelAnimationFrame(slide1Raf);
    slide1Raf = null;
  }
}

function startSlide1Play() {
  stopSlide1Play();
  if (slide1Year.value >= 2025) {
    slide1Year.value = 1971;
  }
  slide1Playing.value = true;
  const yearsPerSec = 54 / 5.5;
  const tick = (ts: number) => {
    if (!slide1Playing.value) return;
    if (slide1LastTs !== null) {
      const dt = Math.min(0.1, (ts - slide1LastTs) / 1000);
      const next = slide1Year.value + dt * yearsPerSec;
      if (next >= 2025) {
        slide1Year.value = 2025;
        stopSlide1Play();
        return;
      }
      slide1Year.value = next;
    }
    slide1LastTs = ts;
    slide1Raf = requestAnimationFrame(tick);
  };
  slide1Raf = requestAnimationFrame(tick);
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

function interpSeries(series: readonly number[], pos: number): number {
  const clamped = Math.max(0, Math.min(series.length - 1, pos));
  const lo = Math.floor(clamped);
  const hi = Math.min(series.length - 1, lo + 1);
  const frac = clamped - lo;
  return series[lo]! + (series[hi]! - series[lo]!) * frac;
}

const slide1Data = computed(() => {
  const pos = Math.max(0, Math.min(54, slide1Year.value - 1971));
  const pp = interpSeries(US_1971_2025_ANNUAL_PP, pos);
  const top1 = interpSeries(US_1971_2025_WID_TOP1, pos);
  const top01 = interpSeries(US_1971_2025_WID_TOP01, pos);
  return {
    year: Math.round(slide1Year.value),
    dollarValue: (pp / 100).toFixed(2),
    ppPct: Math.round(pp),
    top1Pct: top1.toFixed(1),
    top01Pct: top01.toFixed(1),
  };
});

const s1X = (i: number) => 48 + (i / 54) * 512;
const s1Y = (pp: number) => 136 - (pp / 100) * 118;
const slide1FullPath = US_1971_2025_ANNUAL_PP.map(
  (pp, i) => `${i === 0 ? "M" : "L"}${s1X(i).toFixed(1)},${s1Y(pp).toFixed(1)}`,
).join(" ");

const slide1Chart = computed(() => {
  const pos = Math.max(0, Math.min(54, slide1Year.value - 1971));
  const lo = Math.floor(pos);
  const segs: string[] = [];
  for (let i = 0; i <= lo; i += 1) {
    segs.push(`${i === 0 ? "M" : "L"}${s1X(i).toFixed(1)},${s1Y(US_1971_2025_ANNUAL_PP[i]!).toFixed(1)}`);
  }
  const curPp = interpSeries(US_1971_2025_ANNUAL_PP, pos);
  const xEnd = s1X(pos);
  const yEnd = s1Y(curPp);
  if (pos > lo) {
    segs.push(`L${xEnd.toFixed(1)},${yEnd.toFixed(1)}`);
  }
  const linePath = segs.join(" ");
  const areaPath = `${linePath} L${xEnd.toFixed(1)},136 L48.0,136 Z`;
  const pillX = Math.max(78, Math.min(530, xEnd));
  const pillY = yEnd < 44 ? yEnd + 20 : yEnd - 18;
  return {
    linePath,
    areaPath,
    xEnd,
    yEnd,
    pillX,
    pillY,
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
const SLIDE4_COFFEE = runDemandSurgeCoffeeSim();
const slide4Year = ref<number>(0);
const slide4Playing = ref<boolean>(false);
let slide4Raf: number | null = null;
let slide4LastTs: number | null = null;
let slide4StartDelay: ReturnType<typeof setTimeout> | null = null;

function stopSlide4Play() {
  slide4Playing.value = false;
  slide4LastTs = null;
  if (slide4StartDelay) {
    clearTimeout(slide4StartDelay);
    slide4StartDelay = null;
  }
  if (slide4Raf !== null) {
    cancelAnimationFrame(slide4Raf);
    slide4Raf = null;
  }
}

function startSlide4Play() {
  stopSlide4Play();
  if (slide4Year.value >= 10) {
    slide4Year.value = 0;
  }
  slide4Playing.value = true;
  const yearsPerSec = 10 / 3.2;
  const tick = (ts: number) => {
    if (!slide4Playing.value) return;
    if (slide4LastTs !== null) {
      const dt = Math.min(0.1, (ts - slide4LastTs) / 1000);
      const next = slide4Year.value + dt * yearsPerSec;
      if (next >= 10) {
        slide4Year.value = 10;
        stopSlide4Play();
        return;
      }
      slide4Year.value = next;
    }
    slide4LastTs = ts;
    slide4Raf = requestAnimationFrame(tick);
  };
  slide4Raf = requestAnimationFrame(tick);
}

function scheduleSlide4Autoplay() {
  stopSlide4Play();
  slide4StartDelay = setTimeout(() => {
    slide4StartDelay = null;
    if (currentSlide.value === 2 && slide4Year.value < 10) {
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
  const clamped = Math.max(0, Math.min(10, maxYr));
  const lo = Math.floor(clamped);
  const pts: string[] = [];
  for (let i = 0; i <= lo; i += 1) {
    pts.push(`${i === 0 ? "M" : "L"}${s4X(i).toFixed(1)},${s4Y(series[i]!).toFixed(1)}`);
  }
  if (clamped > lo) {
    const cur = interpSeries(series, clamped);
    pts.push(`L${s4X(clamped).toFixed(1)},${s4Y(cur).toFixed(1)}`);
  }
  return pts.join(" ");
}
const slide4Chart = computed(() => {
  const yr = Math.max(0, Math.min(10, slide4Year.value));
  const fiatNow = interpSeries(SLIDE4_COFFEE.fiat, yr);
  const btcNow = interpSeries(SLIDE4_COFFEE.btc, yr);
  const lotusNow = interpSeries(SLIDE4_COFFEE.lotus, yr);
  return {
    yr: Math.round(yr),
    fiatPath: s4Path(SLIDE4_COFFEE.fiat, yr),
    btcPath: s4Path(SLIDE4_COFFEE.btc, yr),
    lotusPath: s4Path(SLIDE4_COFFEE.lotus, yr),
    fiatVal: fiatNow.toFixed(2),
    btcVal: btcNow.toFixed(2),
    lotusVal: lotusNow.toFixed(2),
    xEnd: s4X(yr),
    fiatY: s4Y(fiatNow),
    btcY: s4Y(btcNow),
    lotusY: s4Y(lotusNow),
  };
});

// Slide 5 interactive state: the /economic-rapture/ forecast, users + log AVU price overlay (2027..2087, 60fps)
type Slide5Scenario = "early" | "typical" | "late";
const slide5Scenario = ref<Slide5Scenario>("typical");
const slide5Year = ref<number>(2027);
const slide5Playing = ref<boolean>(false);
let slide5Raf: number | null = null;
let slide5LastTs: number | null = null;
let slide5StartDelay: ReturnType<typeof setTimeout> | null = null;

function stopSlide5Play() {
  slide5Playing.value = false;
  slide5LastTs = null;
  if (slide5StartDelay) {
    clearTimeout(slide5StartDelay);
    slide5StartDelay = null;
  }
  if (slide5Raf !== null) {
    cancelAnimationFrame(slide5Raf);
    slide5Raf = null;
  }
}

function startSlide5Play() {
  stopSlide5Play();
  if (slide5Year.value >= 2087) {
    slide5Year.value = 2027;
  }
  slide5Playing.value = true;
  const yearsPerSec = 60 / 4.2;
  const tick = (ts: number) => {
    if (!slide5Playing.value) return;
    if (slide5LastTs !== null) {
      const dt = Math.min(0.1, (ts - slide5LastTs) / 1000);
      const next = slide5Year.value + dt * yearsPerSec;
      if (next >= 2087) {
        slide5Year.value = 2087;
        stopSlide5Play();
        return;
      }
      slide5Year.value = next;
    }
    slide5LastTs = ts;
    slide5Raf = requestAnimationFrame(tick);
  };
  slide5Raf = requestAnimationFrame(tick);
}

function scheduleSlide5Autoplay() {
  stopSlide5Play();
  slide5StartDelay = setTimeout(() => {
    slide5StartDelay = null;
    if (currentSlide.value === 3 && slide5Year.value < 2087) {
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

function formatUsersShort(u: number): string {
  if (u >= 1e9) return `${(u / 1e9).toFixed(2)}B`;
  if (u >= 1e6) return `${(u / 1e6).toFixed(0)}M`;
  if (u >= 1e3) return `${(u / 1e3).toFixed(0)}k`;
  return String(Math.round(u));
}

function formatAvuShort(avu: number): string {
  if (avu >= 1) return `${avu.toFixed(2)} AVU`;
  if (avu >= 0.01) return `${avu.toFixed(2)} AVU`;
  if (avu >= 0.001) return `${avu.toFixed(3)} AVU`;
  return "<0.001 AVU";
}

// The page's own curves, from the accounts that exist today in January 2027
const slide5Curves = economicRapture.curves;
const SLIDE5_MAX_USERS = 1e9;
const slide5Takeoff = (name: Slide5Scenario) => {
  const tip = slide5Curves[name].tip;
  return tip === null ? t("raptureInfographic.adoption.never", { year: 2087 }) : String(Math.floor(tip));
};

const slide5Chart = computed(() => {
  const c = slide5Curves[slide5Scenario.value];
  const tArr = [2027, ...c.t];
  const usersArr = [economicRapture.startUsers, ...c.users.median];
  const avuArr = [c.price[0]!, ...c.price].map((usd: number) => usd / USD_PER_AVU);
  const log10AvuArr = avuArr.map((v: number) => Math.log10(v));

  const xAtYr = (yr: number) => 46 + ((yr - 2027) / 60) * 474;
  const yUsers = (u: number) => 148 - (Math.max(0, Math.min(SLIDE5_MAX_USERS, u)) / SLIDE5_MAX_USERS) * 122;
  // Log10 scale from 1e-8 to 1 AVU
  const yAvu = (avu: number) => {
    const logv = Math.max(-8, Math.min(0, Math.log10(avu)));
    return 148 - ((logv + 8) / 8) * 122;
  };

  const fullAcceptPath = usersArr
    .map((u: number, i: number) => `${i === 0 ? "M" : "L"}${xAtYr(tArr[i]!).toFixed(1)},${yUsers(u).toFixed(1)}`)
    .join(" ");
  const fullPricePath = avuArr
    .map((v: number, i: number) => `${i === 0 ? "M" : "L"}${xAtYr(tArr[i]!).toFixed(1)},${yAvu(v).toFixed(1)}`)
    .join(" ");

  const yr = Math.max(2027, Math.min(2087, slide5Year.value));
  const next = tArr.findIndex((x: number) => x > yr);
  const lo = next < 0 ? tArr.length - 1 : next - 1;
  const pos = next < 0 ? lo : lo + (yr - tArr[lo]!) / (tArr[next]! - tArr[lo]!);
  const curUsers = interpSeries(usersArr, pos);
  const curAvu = Math.pow(10, interpSeries(log10AvuArr, pos));
  const xEnd = xAtYr(yr);
  const acceptYEnd = yUsers(curUsers);
  const priceYEnd = yAvu(curAvu);

  const aSegs: string[] = [];
  const pSegs: string[] = [];
  for (let i = 0; i <= lo; i += 1) {
    const x = xAtYr(tArr[i]!).toFixed(1);
    aSegs.push(`${i === 0 ? "M" : "L"}${x},${yUsers(usersArr[i]!).toFixed(1)}`);
    pSegs.push(`${i === 0 ? "M" : "L"}${x},${yAvu(avuArr[i]!).toFixed(1)}`);
  }
  if (pos > lo) {
    aSegs.push(`L${xEnd.toFixed(1)},${acceptYEnd.toFixed(1)}`);
    pSegs.push(`L${xEnd.toFixed(1)},${priceYEnd.toFixed(1)}`);
  }
  const acceptPath = aSegs.join(" ");
  const acceptArea = `${acceptPath} L${xEnd.toFixed(1)},148 L46.0,148 Z`;
  const pricePath = pSegs.join(" ");

  const tipYr = c.tip;
  const tipX = tipYr === null ? null : xAtYr(tipYr);

  return {
    yr: Math.round(yr),
    tipYear: slide5Takeoff(slide5Scenario.value),
    tipX,
    fullAcceptPath,
    fullPricePath,
    acceptPath,
    acceptArea,
    pricePath,
    xEnd,
    acceptYEnd,
    priceYEnd,
    curUsersLabel: formatUsersShort(curUsers),
    curAvuLabel: formatAvuShort(curAvu),
  };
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
  } else if (idx === 2 && slide4Year.value < 10) {
    scheduleSlide4Autoplay();
  } else if (idx === 3 && slide5Year.value < 2087) {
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
    <!-- Floating Progress & Slide Navigation Bar -->
    <nav class="tour-topbar" :aria-label="t('tourPage.chrome.progressAria')">
      <button
        type="button"
        class="tour-nav-btn tour-nav-btn--back"
        :disabled="currentSlide === 0"
        @click="prevSlide"
      >
        ← {{ t("tourPage.chrome.back") }}
      </button>

      <div class="tour-topbar-center">
        <span class="tour-step-badge">
          {{
            t("tourPage.chrome.stepOf", {
              current: String(currentSlide + 1),
              total: String(SLIDE_IDS.length),
            })
          }}
        </span>
        <div class="tour-dots" role="group" :aria-label="t('tourPage.chrome.progressAria')">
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
        </div>
        <button type="button" class="tour-ghost-btn" @click="copySlideLink">
          {{
            copiedSlideLink
              ? t("tourPage.chrome.copied")
              : t("tourPage.chrome.copySlide")
          }}
        </button>
      </div>

      <button
        v-if="currentSlide < SLIDE_IDS.length - 1"
        type="button"
        class="tour-nav-btn tour-nav-btn--next"
        @click="nextSlide"
      >
        {{ t("tourPage.chrome.next") }} →
      </button>
      <a
        v-else-if="config.publicWallet"
        :href="`${config.publicWallet}#mine`"
        target="_blank"
        rel="noopener noreferrer"
        class="tour-nav-btn tour-nav-btn--next"
      >
        {{ t("navigation.mineFree") }} →
      </a>
      <NuxtLink
        v-else
        :to="lp('/get-started/')"
        class="tour-nav-btn tour-nav-btn--next"
      >
        {{ t("navigation.mineFree") }} →
      </NuxtLink>
    </nav>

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
              :aria-label="slide1Playing ? t('creditMoney.controls.pause') : t('creditMoney.controls.play')"
              @click="toggleSlide1Play"
            >
              {{ slide1Playing ? "❚❚" : "▶" }}
            </button>
            <span class="tour-year-pill">{{ slide1Data.year }}</span>
          </div>
        </div>

        <svg
          class="tour-s1-svg"
          viewBox="0 0 580 156"
          role="img"
          :aria-label="t('tourPage.s1.dollarLabel')"
        >
          <defs>
            <linearGradient id="tour-s1-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#d55e00" stop-opacity="0.22" />
              <stop offset="100%" stop-color="#d55e00" stop-opacity="0.02" />
            </linearGradient>
          </defs>

          <!-- Grid lines ($1.00, $0.75, $0.50, $0.25, $0.00) -->
          <line x1="48" y1="18" x2="560" y2="18" stroke="#c8b8d4" stroke-width="1" stroke-dasharray="4 4" />
          <line x1="48" y1="47.5" x2="560" y2="47.5" stroke="#ece6f1" stroke-width="1" />
          <line x1="48" y1="77" x2="560" y2="77" stroke="#ece6f1" stroke-width="1" />
          <line x1="48" y1="106.5" x2="560" y2="106.5" stroke="#ece6f1" stroke-width="1" />
          <line x1="48" y1="136" x2="560" y2="136" stroke="#d9cfe0" stroke-width="1" />

          <text x="42" y="22" text-anchor="end" class="tour-svg-tick tour-svg-tick--bold">$1.00</text>
          <text x="42" y="81" text-anchor="end" class="tour-svg-tick">$0.50</text>
          <text x="42" y="139" text-anchor="end" class="tour-svg-tick">$0.00</text>

          <text x="48" y="151" text-anchor="start" class="tour-svg-tick">1971</text>
          <text x="181" y="151" text-anchor="middle" class="tour-svg-tick">1985</text>
          <text x="304" y="151" text-anchor="middle" class="tour-svg-tick">1998</text>
          <text x="437" y="151" text-anchor="middle" class="tour-svg-tick">2012</text>
          <text x="560" y="151" text-anchor="end" class="tour-svg-tick">2025</text>

          <!-- Ghost full-horizon curve -->
          <path
            :d="slide1FullPath"
            fill="none"
            stroke="#e4c5b8"
            stroke-width="1.5"
            stroke-dasharray="4 4"
            opacity="0.7"
          />

          <!-- Shaded area & active purchasing-power collapse curve -->
          <path :d="slide1Chart.areaPath" fill="url(#tour-s1-fill)" />
          <path
            :d="slide1Chart.linePath"
            fill="none"
            stroke="#d55e00"
            stroke-width="3"
            stroke-linecap="round"
            stroke-linejoin="round"
          />

          <!-- Current year vertical guide + live dot + floating value pill -->
          <line
            :x1="slide1Chart.xEnd"
            :y1="slide1Chart.yEnd"
            :x2="slide1Chart.xEnd"
            y2="136"
            stroke="#d55e00"
            stroke-width="1"
            stroke-dasharray="2 3"
            opacity="0.55"
          />
          <circle
            :cx="slide1Chart.xEnd"
            :cy="slide1Chart.yEnd"
            r="8"
            fill="#d55e00"
            opacity="0.16"
          />
          <circle
            :cx="slide1Chart.xEnd"
            :cy="slide1Chart.yEnd"
            r="4.5"
            fill="#d55e00"
            stroke="#ffffff"
            stroke-width="1.5"
          />
          <g :transform="`translate(${slide1Chart.pillX.toFixed(1)}, ${slide1Chart.pillY.toFixed(1)})`">
            <rect
              x="-24"
              y="-10"
              width="48"
              height="19"
              rx="9.5"
              fill="#d55e00"
            />
            <text
              x="0"
              y="3"
              text-anchor="middle"
              class="tour-svg-pill-text"
            >
              ${{ slide1Data.dollarValue }}
            </text>
          </g>
        </svg>

        <input
          id="tour-s1-year"
          v-model.number="slide1Year"
          type="range" @pointerup="($event.target as HTMLInputElement)?.blur()"
          min="1971"
          max="2025"
          step="0.1"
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
            <strong class="tour-metric-val">{{ slide1Data.top1Pct }}%</strong>
            <span class="tour-metric-sub">{{ t("tourPage.s1.top10Sub") }}</span>
          </div>
          <div class="tour-metric">
            <span class="tour-metric-label">{{ t("tourPage.s1.bottom50Label") }}</span>
            <strong class="tour-metric-val">{{ slide1Data.top01Pct }}%</strong>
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
          type="range" @pointerup="($event.target as HTMLInputElement)?.blur()"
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

    <!-- SLIDE 3: How Lotus Fixes It (Live Demand-Surge Coffee-Price Chart + 3 Rules) -->
    <section v-else-if="currentSlide === 2" class="tour-slide">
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
              :aria-label="slide4Playing ? t('creditMoney.controls.pause') : t('creditMoney.controls.play')"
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
          type="range" @pointerup="($event.target as HTMLInputElement)?.blur()"
          min="0"
          max="10"
          step="0.05"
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

      <p class="tour-deep-link tour-deep-link--split">
        <NuxtLink :to="lp('/economic-rapture/')">{{ t("tourPage.s4.deepLink") }}</NuxtLink>
        <span aria-hidden="true">·</span>
        <NuxtLink :to="`${lp('/why-lotus/')}#why-not-bitcoin`">{{ t("whyLotus.cta.whyNotBitcoin") }} →</NuxtLink>
      </p>
    </section>

    <!-- SLIDE 4: Can Honest Money Actually Win? (Live Tipping-Point Slider) -->
    <section v-else-if="currentSlide === 3" class="tour-slide">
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
              :aria-label="slide5Playing ? t('creditMoney.controls.pause') : t('creditMoney.controls.play')"
              @click="toggleSlide5Play"
            >
              {{ slide5Playing ? "❚❚" : "▶" }}
            </button>
            <span class="tour-year-pill">{{ slide5Chart.yr }}</span>
          </div>
        </div>

        <svg
          class="tour-s5-svg"
          viewBox="0 0 580 176"
          role="img"
          :aria-label="t('tourPage.s5.xpiAcceptLabel')"
        >
          <defs>
            <linearGradient id="tour-s5-accept-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#009e73" stop-opacity="0.18" />
              <stop offset="100%" stop-color="#009e73" stop-opacity="0.02" />
            </linearGradient>
          </defs>

          <!-- Top dual-axis keys on either side -->
          <text x="46" y="14" text-anchor="start" class="tour-svg-key tour-svg-key--adopt">
            ● {{ t("tourPage.s5.xpiAcceptLabel") }} ({{ slide5Chart.curUsersLabel }})
          </text>
          <text x="520" y="14" text-anchor="end" class="tour-svg-key tour-svg-key--price">
            ■ 1 XPI ({{ slide5Chart.curAvuLabel }})
          </text>

          <!-- Horizontal grid lines + 1 AVU equilibrium guide -->
          <line x1="46" y1="26" x2="520" y2="26" stroke="#ece6f1" stroke-width="1" />
          <line x1="46" y1="87" x2="520" y2="87" stroke="#ece6f1" stroke-width="1" />
          <line x1="46" y1="148" x2="520" y2="148" stroke="#d9cfe0" stroke-width="1" />

          <!-- Vertical tipping-point marker -->
          <line
            v-if="slide5Chart.tipX !== null"
            :x1="slide5Chart.tipX"
            y1="26"
            :x2="slide5Chart.tipX ?? undefined"
            y2="148"
            stroke="#b5a3c4"
            stroke-width="1"
            stroke-dasharray="3 3"
          />

          <!-- Left Y-axis: Global Adoption (0..1B) -->
          <text x="40" y="30" text-anchor="end" class="tour-svg-tick tour-svg-tick--adopt">1B</text>
          <text x="40" y="91" text-anchor="end" class="tour-svg-tick tour-svg-tick--adopt">500M</text>
          <text x="40" y="151" text-anchor="end" class="tour-svg-tick tour-svg-tick--adopt">0</text>

          <!-- Right Y-axis: 1 XPI in AVU (log scale 10^-8..1 AVU) -->
          <text x="526" y="30" text-anchor="start" class="tour-svg-tick tour-svg-tick--price tour-svg-tick--bold">1 AVU</text>
          <text x="526" y="91" text-anchor="start" class="tour-svg-tick tour-svg-tick--price">10⁻⁴</text>
          <text x="526" y="151" text-anchor="start" class="tour-svg-tick tour-svg-tick--price">10⁻⁸</text>

          <!-- X-axis: 2027..2087 -->
          <text x="46" y="166" text-anchor="start" class="tour-svg-tick">2027</text>
          <text x="149" y="166" text-anchor="middle" class="tour-svg-tick">2040</text>
          <text x="267" y="166" text-anchor="middle" class="tour-svg-tick">2055</text>
          <text x="386" y="166" text-anchor="middle" class="tour-svg-tick">2070</text>
          <text x="520" y="166" text-anchor="end" class="tour-svg-tick">2087</text>

          <!-- Faint ghost curves -->
          <path :d="slide5Chart.fullAcceptPath" fill="none" stroke="#a6decb" stroke-width="1.4" stroke-dasharray="3 3" opacity="0.55" />
          <path :d="slide5Chart.fullPricePath" fill="none" stroke="#d8b5e3" stroke-width="1.4" stroke-dasharray="3 3" opacity="0.55" />

          <!-- Animated Adoption S-curve + fill -->
          <path :d="slide5Chart.acceptArea" fill="url(#tour-s5-accept-fill)" />
          <path
            :d="slide5Chart.acceptPath"
            fill="none"
            stroke="#009e73"
            stroke-width="3"
            stroke-linecap="round"
            stroke-linejoin="round"
          />

          <!-- Animated 1 XPI AVU Value curve -->
          <path
            :d="slide5Chart.pricePath"
            fill="none"
            stroke="#6b0080"
            stroke-width="2.6"
            stroke-linecap="round"
            stroke-linejoin="round"
          />

          <!-- Live markers -->
          <circle
            :cx="slide5Chart.xEnd"
            :cy="slide5Chart.acceptYEnd"
            r="4.5"
            fill="#009e73"
            stroke="#ffffff"
            stroke-width="1.5"
          />
          <rect
            :x="slide5Chart.xEnd - 4"
            :y="slide5Chart.priceYEnd - 4"
            width="8"
            height="8"
            rx="1.5"
            fill="#6b0080"
            stroke="#ffffff"
            stroke-width="1.2"
          />
        </svg>

        <input
          id="tour-s5-minority"
          v-model.number="slide5Year"
          type="range" @pointerup="($event.target as HTMLInputElement)?.blur()"
          min="2027"
          max="2087"
          step="0.25"
          class="tour-range"
          @input="stopSlide5Play"
        />

        <div class="tour-toggle-group" role="group">
          <button
            type="button"
            class="tour-seg-btn"
            :class="{ 'tour-seg-btn--active': slide5Scenario === 'early' }"
            @click="slide5Scenario = 'early'"
          >
            {{ t("raptureInfographic.adoption.early", { year: slide5Takeoff("early") }) }}
          </button>
          <button
            type="button"
            class="tour-seg-btn"
            :class="{ 'tour-seg-btn--active': slide5Scenario === 'typical' }"
            @click="slide5Scenario = 'typical'"
          >
            {{ t("raptureInfographic.adoption.typical", { year: slide5Takeoff("typical") }) }}
          </button>
          <button
            type="button"
            class="tour-seg-btn"
            :class="{ 'tour-seg-btn--active': slide5Scenario === 'late' }"
            @click="slide5Scenario = 'late'"
          >
            {{ t("raptureInfographic.adoption.late", { year: slide5Takeoff("late") }) }}
          </button>
        </div>

        <div class="tour-metrics">
          <div class="tour-metric tour-metric--lotus">
            <span class="tour-metric-label">{{ t("tourPage.s5.xpiAcceptLabel") }}</span>
            <strong class="tour-metric-val">{{ slide5Chart.curUsersLabel }}</strong>
            <span class="tour-metric-sub">{{ t("tourPage.s5.xpiAcceptSub") }}</span>
          </div>
          <div class="tour-metric">
            <span class="tour-metric-label">{{ t("tourPage.s5.bilateralLabel") }}</span>
            <strong class="tour-metric-val">{{ slide5Chart.curAvuLabel }}</strong>
            <span class="tour-metric-sub">{{ t("tourPage.s5.bilateralSub") }}</span>
          </div>
          <div class="tour-metric">
            <span class="tour-metric-label">{{ t("tourPage.s5.argLabel") }}</span>
            <strong class="tour-metric-val">{{ slide5Chart.tipYear }}</strong>
            <span class="tour-metric-sub">{{ t("tourPage.s5.argSub", { n: economicRapture.takeoffPct }) }}</span>
          </div>
        </div>
        <p class="tour-citation">{{ t("tourPage.s5.citation", { runs: economicRapture.runs, start: economicRapture.startUsers }) }}</p>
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
          {{ " " + t("tourPage.s5.takeaway") }}
        </p>
      </div>

      <p class="tour-deep-link">
        <NuxtLink :to="lp('/economic-rapture/')">{{ t("tourPage.s5.deepLink") }}</NuxtLink>
      </p>
    </section>

    <!-- SLIDE 6: Where We Start & How You Join -->
    <section v-else class="tour-slide">
      <p class="tour-eyebrow">{{ t("tourPage.s6.eyebrow") }}</p>
      <h1 class="tour-h1">{{ t("tourPage.s6.title") }}</h1>
      <p class="tour-lead">{{ t("tourPage.s6.lead") }}</p>

      <div class="tour-action-grid">
        <NuxtLink :to="canJoin ? '/citizens/' : lp('/get-started/')" class="tour-action-card tour-action-card--primary">
          <h3>{{ t("tourPage.s6.citizensTitle") }}</h3>
          <p>{{ t("citizensAuth.joinFree") }}</p>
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

      <p class="tour-deep-link">
        <NuxtLink :to="lp('/why-lotus/')">{{ t("navigation.featuresTour") }} →</NuxtLink>
      </p>
    </section>

    <!-- Bottom Slide Navigation Bar -->
    <nav class="tour-bottom-nav" :aria-label="t('tourPage.chrome.progressAria')">
      <button
        type="button"
        class="tour-nav-btn tour-nav-btn--back"
        :disabled="currentSlide === 0"
        @click="prevSlide"
      >
        ← {{ t("tourPage.chrome.back") }}
      </button>
      <button
        v-if="currentSlide < SLIDE_IDS.length - 1"
        type="button"
        class="tour-nav-btn tour-nav-btn--next"
        @click="nextSlide"
      >
        {{ t("tourPage.chrome.next") }} →
      </button>
      <a
        v-else-if="config.publicWallet"
        :href="`${config.publicWallet}#mine`"
        target="_blank"
        rel="noopener noreferrer"
        class="tour-nav-btn tour-nav-btn--next"
      >
        {{ t("navigation.mineFree") }} →
      </a>
      <NuxtLink
        v-else
        :to="canJoin ? '/citizens/' : lp('/get-started/')"
        class="tour-nav-btn tour-nav-btn--next"
      >
        {{ canJoin ? t("navigation.citizens") : t("navigation.mineFree") }} →
      </NuxtLink>
    </nav>

    <!-- Keyboard / Swipe Hint -->
    <div class="tour-footer-hint">
      <span class="tour-key-hint">{{ t("tourPage.chrome.keyHint") }}</span>
    </div>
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

.tour-shell:focus,
.tour-shell:focus-visible {
  outline: none;
}

.tour-topbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem 0.75rem;
  padding: 0.45rem 0.55rem;
  border-radius: 999px;
  border: 1px solid #dfd5e4;
  background: rgba(255, 255, 255, 0.92);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  box-shadow:
    0 8px 24px rgba(34, 20, 46, 0.08),
    0 1px 3px rgba(34, 20, 46, 0.05);
  position: sticky;
  top: 4.75rem;
  z-index: 30;
}

.tour-topbar-center {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 0.5rem 0.7rem;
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
  gap: 0.25rem;
}

.tour-dot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 2.75rem;
  min-height: 2.75rem;
  width: 2.75rem;
  height: 2.75rem;
  padding: 0;
  border-radius: 999px;
  border: 1px solid #cfc2d6;
  background: #fff;
  color: #5b4f64;
  font-size: 0.82rem;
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
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 2.75rem;
  min-width: 2.75rem;
  padding: 0.45rem 0.85rem;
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

.tour-h1:lang(hi) {
  letter-spacing: 0;
  line-height: 1.24;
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
  min-height: 2.75rem;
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
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 2.75rem;
  min-width: 2.75rem;
  padding: 0.45rem 0.85rem;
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

.tour-s1-svg,
.tour-s4-svg,
.tour-s5-svg {
  width: 100%;
  height: auto;
  max-height: 11.5rem;
  display: block;
}

.tour-svg-key {
  font-size: 11px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
}

.tour-svg-key--adopt,
.tour-svg-tick--adopt {
  fill: #007a59;
}

.tour-svg-key--price,
.tour-svg-tick--price {
  fill: var(--purple);
}

.tour-svg-pill-text {
  font-size: 10.5px;
  font-weight: 800;
  fill: #ffffff;
  font-variant-numeric: tabular-nums;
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
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.9rem;
}

@media (max-width: 40rem) {
  .tour-action-grid {
    grid-template-columns: 1fr;
  }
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

.tour-deep-link--split {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 0.5rem 0.75rem;
}

.tour-deep-link {
  margin: 0;
  font-size: 0.92rem;
  font-weight: 700;
}

.tour-bottom-nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding-top: 0.75rem;
  border-top: 1px solid #ece3f0;
}

.tour-footer-hint {
  display: flex;
  justify-content: center;
  padding-top: 0.5rem;
}

.tour-nav-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.35rem;
  min-height: 2.75rem;
  min-width: 2.75rem;
  padding: 0.48rem 1rem;
  border-radius: 999px;
  font-weight: 700;
  font-size: 0.86rem;
  text-decoration: none;
  white-space: nowrap;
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

@media (max-width: 720px) {
  .tour-topbar {
    border-radius: 1rem;
    padding: 0.55rem 0.7rem;
  }

  .tour-topbar-center {
    order: 3;
    width: 100%;
    padding-top: 0.2rem;
    border-top: 1px solid #eee6f2;
  }
}

@media (max-width: 640px) {
  .tour-key-hint {
    display: none;
  }
}
</style>
