<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import AbmLabShell, {
  type AbmKpi,
  type AbmPreset,
} from "../components/abm/AbmLabShell.vue";
import AbmSlider from "../components/abm/AbmSlider.vue";
import AbmAgentGrid, {
  type AbmAgentCell,
  type AbmAgentLegendItem,
} from "../components/abm/AbmAgentGrid.vue";
import AbmSvgChart, {
  type AbmChartMarker,
  type AbmChartSeries,
} from "../components/abm/AbmSvgChart.vue";
import {
  CURRENCY_COMP_PRESETS,
  DEFAULT_CURRENCY_COMP_PARAMS,
  runCurrencyCompEnsemble,
  runCurrencyCompSim,
  type BeliefType,
  type CompetitionAgent,
  type CurrencyChoice,
  type CurrencyCompEnsembleResult,
  type CurrencyCompParams,
  type CurrencyCompPresetId,
  type CurrencyCompSnapshot,
  type CurrencyCompTick,
  type NeighborComparison,
} from "../sim/currencyCompetitionAbm";
import precalcCurrencyEnsembles from "../data/currency-comp-presets.json";
import {
  ARGENTINA_2015_2025_PP_M,
  REAL_WORLD_CURRENCY_BENCHMARKS,
} from "../data/empiricalBenchmarks";
import {
  copyAbmShareUrl,
  parseQueryNumber,
  readAbmQueryParams,
  syncAbmUrlBar,
  type AbmShareQuery,
} from "../utils/abmShareUrl";

const { t } = useI18n({ useScope: "global" });
const lp = useLocalizedHref();

useHead({
  title: () => t("currencyComp.meta.title"),
  meta: [
    {
      name: "description",
      content: () => t("currencyComp.meta.description"),
    },
  ],
});

const INITIAL_MONTHS = 0;
const MAX_MONTHS = 600;
const PLAY_STEP_MONTHS = 1;
const PLAY_BASE_INTERVAL_MS = 420;
const MANUAL_STEP_MONTHS = 6;
const ENSEMBLE_SEEDS = [2026, 101, 202, 303, 404, 505, 606, 707, 808, 909, 1010];

const SOURCE_HREF =
  "https://github.com/givelotus/lotus/blob/main/web/lotus-net/app/sim/currencyCompetitionAbm.ts";

const CURRENCY_COLORS: Record<CurrencyChoice, string> = {
  usd: "#2563eb",
  usd_debt: "#b91c1c",
  btc: "#d97706",
  dual_xpi_usd: "#9333ea",
  xpi: "#6b0080",
};

const params = ref<CurrencyCompParams>({ ...DEFAULT_CURRENCY_COMP_PARAMS });
const activePreset = ref<CurrencyCompPresetId | "custom">("emerging_crisis");
const currentStep = ref<number>(INITIAL_MONTHS);
const playing = ref<boolean>(false);
const playSpeed = ref<number>(1);
const activeTab = ref<string>("map");
const shareCopied = ref<boolean>(false);
let shareTimer: ReturnType<typeof setTimeout> | null = null;

function buildShareState(includeMonth = false): AbmShareQuery {
  const isCustom = activePreset.value === "custom";
  return {
    preset: activePreset.value,
    tab: activeTab.value !== "map" ? activeTab.value : undefined,
    compareLotus: params.value.lotusEnabled,
    month: includeMonth && currentStep.value > 0 ? currentStep.value : undefined,
    overrides: isCustom
      ? {
          inf: params.value.usdInflationRate,
          cc: params.value.capitalControls,
          seed: params.value.seedMiningGifting,
          vol: params.value.btcVolatility,
          stk: params.value.networkStickiness,
          stb: params.value.socialStubbornness,
          ...(params.value.committedMinorityPct
            ? { min: params.value.committedMinorityPct }
            : {}),
          ...(params.value.agentCount && params.value.agentCount !== 200
            ? { n: params.value.agentCount }
            : {}),
        }
      : undefined,
  };
}

async function handleShare() {
  const ok = await copyAbmShareUrl(buildShareState(true));
  if (ok) {
    shareCopied.value = true;
    if (shareTimer) clearTimeout(shareTimer);
    shareTimer = setTimeout(() => {
      shareCopied.value = false;
    }, 2000);
  }
}

function lookupPrecalcEnsemble(p: CurrencyCompParams): CurrencyCompEnsembleResult | null {
  const presets = precalcCurrencyEnsembles as Record<string, CurrencyCompEnsembleResult>;
  for (const [id, preset] of Object.entries(CURRENCY_COMP_PRESETS)) {
    const bp = preset.params;
    if (
      p.usdInflationRate === bp.usdInflationRate &&
      p.capitalControls === bp.capitalControls &&
      p.seedMiningGifting === bp.seedMiningGifting &&
      p.btcVolatility === bp.btcVolatility &&
      p.networkStickiness === bp.networkStickiness &&
      p.socialStubbornness === bp.socialStubbornness &&
      p.externalOnboarding === bp.externalOnboarding &&
      (p.legalTenderEnforcement ?? 35) === (bp.legalTenderEnforcement ?? 35) &&
      (p.intransigentMinorityPct ?? 2) === (bp.intransigentMinorityPct ?? 2) &&
      (p.lotusEnabled !== false) === (bp.lotusEnabled !== false) &&
      (p.agentCount ?? DEFAULT_CURRENCY_COMP_PARAMS.agentCount) ===
        (bp.agentCount ?? DEFAULT_CURRENCY_COMP_PARAMS.agentCount) &&
      p.seed === bp.seed
    ) {
      return presets[id] ?? null;
    }
  }
  return null;
}

// Deterministic synchronous SSR & initial hydration snapshot.
// Uses precalculated 11-seed x 600-month ensemble for default presets (0ms on mobile);
// custom slider edits seamlessly compute live.
const rawSnapshot = ref<CurrencyCompSnapshot>(
  runCurrencyCompSim(DEFAULT_CURRENCY_COMP_PARAMS, INITIAL_MONTHS),
);
const ensembleResult = ref<CurrencyCompEnsembleResult>(
  lookupPrecalcEnsemble(DEFAULT_CURRENCY_COMP_PARAMS) ??
    runCurrencyCompEnsemble(DEFAULT_CURRENCY_COMP_PARAMS, MAX_MONTHS, ENSEMBLE_SEEDS),
);

const ENSEMBLE_DEBOUNCE_MS = 180;
let playTimer: ReturnType<typeof setTimeout> | null = null;
let ensembleDebounceTimer: ReturnType<typeof setTimeout> | null = null;

function clearEnsembleDebounce() {
  if (ensembleDebounceTimer !== null) {
    clearTimeout(ensembleDebounceTimer);
    ensembleDebounceTimer = null;
  }
}

function scheduleEnsembleRefresh(delayMs = ENSEMBLE_DEBOUNCE_MS) {
  clearEnsembleDebounce();
  const cached = lookupPrecalcEnsemble(params.value);
  if (cached) {
    ensembleResult.value = cached;
    return;
  }
  ensembleDebounceTimer = setTimeout(() => {
    ensembleDebounceTimer = null;
    ensembleResult.value = runCurrencyCompEnsemble(params.value, MAX_MONTHS, ENSEMBLE_SEEDS);
  }, delayMs);
}

function stopPlayback() {
  if (playTimer !== null) {
    clearTimeout(playTimer);
    playTimer = null;
  }
  playing.value = false;
}

function recompute(refreshEnsemble = false) {
  rawSnapshot.value = runCurrencyCompSim(params.value, currentStep.value);
  if (refreshEnsemble) {
    clearEnsembleDebounce();
    ensembleResult.value =
      lookupPrecalcEnsemble(params.value) ??
      runCurrencyCompEnsemble(params.value, MAX_MONTHS, ENSEMBLE_SEEDS);
  }
}

function updateParam<K extends keyof CurrencyCompParams>(
  key: K,
  value: CurrencyCompParams[K],
) {
  const next: CurrencyCompParams = {
    ...params.value,
    [key]: value,
  };
  if (
    (key === "seedMiningGifting" ||
      key === "externalOnboarding" ||
      key === "intransigentMinorityPct") &&
    typeof value === "number" &&
    value > 0 &&
    next.lotusEnabled === false
  ) {
    next.lotusEnabled = true;
  }
  params.value = next;
  activePreset.value = "custom";
  recompute(false);
  scheduleEnsembleRefresh();
}

function setLotusEnabled(enabled: boolean) {
  stopPlayback();
  clearEnsembleDebounce();
  params.value = {
    ...params.value,
    lotusEnabled: enabled,
  };
  recompute(true);
  syncAbmUrlBar(buildShareState(false));
}

function selectPreset(id: string) {
  if (!(id in CURRENCY_COMP_PRESETS)) return;
  const presetId = id as CurrencyCompPresetId;
  stopPlayback();
  clearEnsembleDebounce();
  activePreset.value = presetId;
  const preservedAgentCount = params.value.agentCount ?? DEFAULT_CURRENCY_COMP_PARAMS.agentCount;
  const preservedLotusEnabled = presetId === "no_lotus" ? false : params.value.lotusEnabled;
  params.value = {
    ...CURRENCY_COMP_PRESETS[presetId].params,
    agentCount: preservedAgentCount,
    lotusEnabled: preservedLotusEnabled,
  };
  currentStep.value = 0;
  recompute(true);
}

function scheduleNextPlayTick() {
  if (!playing.value) return;
  const stepMonths = playSpeed.value >= 10 ? 3 : PLAY_STEP_MONTHS;
  const delay = Math.max(
    40,
    Math.round((PLAY_BASE_INTERVAL_MS * stepMonths) / playSpeed.value),
  );
  playTimer = setTimeout(() => {
    playTimer = null;
    if (!playing.value) return;
    if (currentStep.value >= MAX_MONTHS) {
      stopPlayback();
      return;
    }
    currentStep.value = Math.min(MAX_MONTHS, currentStep.value + stepMonths);
    recompute(false);
    if (currentStep.value >= MAX_MONTHS) {
      stopPlayback();
      return;
    }
    scheduleNextPlayTick();
  }, delay);
}

function setPlaySpeed(next: number) {
  playSpeed.value = next;
  if (playing.value && playTimer !== null) {
    clearTimeout(playTimer);
    playTimer = null;
    scheduleNextPlayTick();
  }
}

function togglePlay() {
  if (playing.value) {
    stopPlayback();
    return;
  }
  if (currentStep.value >= MAX_MONTHS) {
    currentStep.value = 0;
    recompute(false);
  }
  playing.value = true;
  scheduleNextPlayTick();
}

function stepForward() {
  stopPlayback();
  if (currentStep.value >= MAX_MONTHS) return;
  currentStep.value = Math.min(MAX_MONTHS, currentStep.value + MANUAL_STEP_MONTHS);
  recompute(false);
}

function resetSim() {
  stopPlayback();
  currentStep.value = 0;
  recompute(false);
}

onMounted(() => {
  let startPaused = false;
  const sp = readAbmQueryParams();
  if (sp) {
    const presetParam = sp.get("preset");
    if (presetParam && presetParam in CURRENCY_COMP_PRESETS) {
      const pid = presetParam as CurrencyCompPresetId;
      activePreset.value = pid;
      params.value = { ...CURRENCY_COMP_PRESETS[pid].params };
    }
    const inf = parseQueryNumber(sp, "inf", 0, 100);
    const cc = parseQueryNumber(sp, "cc", 0, 100);
    const seed = parseQueryNumber(sp, "seed", 0, 100);
    const vol = parseQueryNumber(sp, "vol", 20, 100);
    const stk = parseQueryNumber(sp, "stk", 0, 100);
    const stb = parseQueryNumber(sp, "stb", 0, 100);
    const min = parseQueryNumber(sp, "min", 0, 25);
    const n = parseQueryNumber(sp, "n", 50, 1000);
    if (
      inf !== null ||
      cc !== null ||
      seed !== null ||
      vol !== null ||
      stk !== null ||
      stb !== null ||
      min !== null ||
      n !== null
    ) {
      params.value = {
        ...params.value,
        ...(inf !== null ? { usdInflationRate: inf } : {}),
        ...(cc !== null ? { capitalControls: cc } : {}),
        ...(seed !== null ? { seedMiningGifting: seed } : {}),
        ...(vol !== null ? { btcVolatility: vol } : {}),
        ...(stk !== null ? { networkStickiness: stk } : {}),
        ...(stb !== null ? { socialStubbornness: stb } : {}),
        ...(min !== null ? { committedMinorityPct: min } : {}),
        ...(n !== null ? { agentCount: Math.round(n) } : {}),
      };
      if (
        inf !== null ||
        cc !== null ||
        seed !== null ||
        vol !== null ||
        stk !== null ||
        stb !== null ||
        min !== null
      ) {
        activePreset.value = "custom";
      }
    }
    if (sp.get("compare") === "0") {
      params.value = { ...params.value, lotusEnabled: false };
    }
    const tabParam = sp.get("tab");
    if (tabParam && ["map", "share", "forces", "neighbors"].includes(tabParam)) {
      activeTab.value = tabParam;
    }
    const m = parseQueryNumber(sp, "m", 0, MAX_MONTHS);
    if (m !== null && m > 0) {
      currentStep.value = Math.round(m);
      startPaused = true;
    }
    recompute();
  }

  if (
    !startPaused &&
    typeof window !== "undefined" &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    playing.value = true;
    scheduleNextPlayTick();
  }
});

onBeforeUnmount(() => {
  stopPlayback();
  clearEnsembleDebounce();
});

const isMonthZero = computed(() => currentStep.value === 0);

const history = computed<CurrencyCompTick[]>(() =>
  isMonthZero.value
    ? [rawSnapshot.value.history[0]!]
    : rawSnapshot.value.history,
);

const latest = computed<CurrencyCompTick>(() =>
  isMonthZero.value
    ? rawSnapshot.value.history[0]!
    : rawSnapshot.value.latest,
);

const tippingMonth = computed<number | null>(() =>
  isMonthZero.value ? null : rawSnapshot.value.tippingMonth,
);

const agents = computed<CompetitionAgent[]>(() => rawSnapshot.value.agents);

const neighbors = computed<CurrencyCompSnapshot["neighbors"]>(() => {
  if (!isMonthZero.value) {
    return rawSnapshot.value.neighbors;
  }
  return {
    earlyXpi: {
      ...rawSnapshot.value.neighbors.earlyXpi,
      primaryCurrency: "usd",
      startingPurchasingPower: 100,
      finalPurchasingPower: 100,
      purchasingPowerChangePct: 0,
      switchedMonth: null,
    },
    usdHoldout: {
      ...rawSnapshot.value.neighbors.usdHoldout,
      primaryCurrency: "usd",
      startingPurchasingPower: 100,
      finalPurchasingPower: 100,
      purchasingPowerChangePct: 0,
      switchedMonth: null,
    },
    btcOnly: {
      ...rawSnapshot.value.neighbors.btcOnly,
      primaryCurrency: "btc",
      startingPurchasingPower: 100,
      finalPurchasingPower: 100,
      purchasingPowerChangePct: 0,
      switchedMonth: 0,
    },
  };
});

const presets = computed<AbmPreset[]>(() => [
  { id: "status_quo_fail", label: t("currencyComp.presets.statusQuoFail") },
  { id: "usd_collapse", label: t("currencyComp.presets.usdCollapse") },
  { id: "grassroots_wave", label: t("currencyComp.presets.grassrootsWave") },
]);

const empiricalPresets = computed<AbmPreset[]>(() => [
  { id: "emerging_crisis", label: t("currencyComp.presets.emergingCrisis") },
]);

const activePresetLabel = computed(() => {
  const match =
    presets.value.find((p) => p.id === activePreset.value) ??
    empiricalPresets.value.find((p) => p.id === activePreset.value);
  return match ? match.label : t("currencyComp.controls.customPreset");
});

const monthLabel = computed(() => {
  const base = t("currencyComp.controls.monthLabel", {
    year: (currentStep.value / 12).toFixed(1),
    month: String(currentStep.value),
  });
  if (activePreset.value === "emerging_crisis") {
    const calYear = 2015 + Math.floor(currentStep.value / 12);
    const calMonth = String((currentStep.value % 12) + 1).padStart(2, "0");
    return `${calYear}-${calMonth} · ${base}`;
  }
  return base;
});

const totalAgents = computed(() => params.value.agentCount ?? 400);
const totalMerchants = computed(() => Math.max(5, Math.round(totalAgents.value * 0.1)));
const gridColumns = computed(() => {
  const n = totalAgents.value;
  if (n <= 100) return 10;
  if (n <= 250) return 16;
  if (n <= 500) return 25;
  return 32;
});

const merchantXpiCount = computed(() =>
  Math.round((latest.value.merchantXpiPct / 100) * totalMerchants.value),
);

const kpis = computed<AbmKpi[]>(() => {
  const cur = latest.value;
  const tip = tippingMonth.value;
  const startAvu = history.value[0]?.xpiPriceAvu ?? 0;
  const xpiMult = startAvu > 0 ? cur.xpiPriceAvu / startAvu : 1;
  return [
    ...(params.value.lotusEnabled
      ? [
          {
            label: t("currencyComp.kpis.xpiCheckoutLabel"),
            value: `${cur.xpiAcceptancePct.toFixed(1)}%`,
            delta:
              tip !== null
                ? t("currencyComp.kpis.tippedDelta", { month: String(tip) })
                : t("currencyComp.kpis.notTippedDelta"),
            tone: (cur.xpiAcceptancePct >= 25
              ? "success"
              : cur.xpiAcceptancePct >= 10
                ? "warning"
                : "neutral") as AbmKpi["tone"],
          },
          {
            label: t("currencyComp.kpis.xpiPriceLabel"),
            value: formatAvuValue(cur.xpiPriceAvu),
            delta: t("currencyComp.kpis.xpiPriceDelta", {
              mult: formatPriceMultiple(xpiMult),
              tier: cur.xpiMinerTier,
            }),
            tone: (xpiMult >= 2
              ? "success"
              : xpiMult < 0.8
                ? "warning"
                : "neutral") as AbmKpi["tone"],
          },
        ]
      : []),
    {
      label: t("currencyComp.kpis.usdCheckoutLabel"),
      value: `${cur.usdAcceptancePct.toFixed(1)}%`,
      delta:
        cur.dualCurrencyPct >= 5
          ? t("currencyComp.kpis.dualDelta", {
              pct: cur.dualCurrencyPct.toFixed(1),
            })
          : t("currencyComp.kpis.debtTrappedDelta", {
              pct: cur.usdDebtTrappedPct.toFixed(1),
            }),
      tone:
        cur.usdDebtTrappedPct >= 15
          ? "danger"
          : cur.usdDebtTrappedPct >= 5
            ? "warning"
            : "neutral",
    },
    {
      label: t("currencyComp.kpis.btcSavingsLabel"),
      value: `${cur.btcSavingsSharePct.toFixed(1)}%`,
      delta: t("currencyComp.kpis.btcCheckoutDelta", {
        pct: cur.btcPaymentSharePct.toFixed(1),
      }),
      tone:
        cur.btcSavingsSharePct > cur.btcPaymentSharePct * 2
          ? "warning"
          : "neutral",
    },
    ...(params.value.lotusEnabled
      ? [
          {
            label: t("currencyComp.kpis.merchantsLabel"),
            value: `${cur.merchantXpiPct.toFixed(1)}%`,
            delta: t("currencyComp.kpis.merchantsDelta", {
              count: String(merchantXpiCount.value),
              total: String(totalMerchants.value),
            }),
            tone: (cur.merchantXpiPct >= 30
              ? "success"
              : cur.merchantXpiPct >= 10
                ? "warning"
                : "neutral") as AbmKpi["tone"],
          },
        ]
      : []),
  ];
});

const tabItems = computed(() => [
  { value: "map", label: t("currencyComp.tabs.map") },
  { value: "share", label: t("currencyComp.tabs.share") },
  { value: "forces", label: t("currencyComp.tabs.forces") },
  { value: "neighbors", label: t("currencyComp.tabs.neighbors") },
]);

function currencyLabel(choice: CurrencyChoice): string {
  if (choice === "usd") return t("currencyComp.currencies.usd");
  if (choice === "usd_debt") return t("currencyComp.currencies.usdDebt");
  if (choice === "btc") return t("currencyComp.currencies.btc");
  if (choice === "dual_xpi_usd") return t("currencyComp.currencies.dualXpiUsd");
  return t("currencyComp.currencies.xpi");
}

function beliefLabel(belief: BeliefType): string {
  if (belief === "fundamentalist") return t("currencyComp.beliefs.fundamentalist");
  if (belief === "price_watcher") return t("currencyComp.beliefs.priceWatcher");
  return t("currencyComp.beliefs.conformist");
}

function formatParticipants(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

function formatAvuValue(val: number): string {
  if (val <= 0) return "0 AVU";
  if (val >= 100) return `${Math.round(val)} AVU`;
  if (val >= 1) return `${val.toFixed(2)} AVU`;
  if (val >= 0.01) return `${val.toFixed(3)} AVU`;
  if (val >= 0.001) return `${(val * 1000).toFixed(2)} mAVU`;
  if (val >= 1e-6) return `${(val * 1e6).toFixed(1)} µAVU`;
  return `${(val * 1e9).toFixed(0)} nAVU`;
}

function formatPriceMultiple(mult: number): string {
  if (!Number.isFinite(mult) || mult <= 0) return "0×";
  if (mult >= 100) return `${Math.round(mult)}×`;
  if (mult >= 10) return `${mult.toFixed(1)}×`;
  return `${mult.toFixed(mult >= 2 ? 1 : 2)}×`;
}

function formatBtcIssuance(val: number): string {
  if (val <= 0) return "0.00";
  if (val < 0.01) return "<0.01";
  if (val < 0.05) return val.toFixed(3);
  return val.toFixed(2);
}

function currencyBadgeVariant(choice: CurrencyChoice) {
  if (choice === "xpi" || choice === "dual_xpi_usd") return "accent" as const;
  if (choice === "usd_debt") return "danger" as const;
  if (choice === "btc") return "warning" as const;
  return "neutral" as const;
}

function formatSignedPct(value: number): string {
  return value >= 0 ? `+${value.toFixed(1)}%` : `${value.toFixed(1)}%`;
}

// View 1: 400-Citizen Currency Map
const agentCells = computed<AbmAgentCell[]>(() =>
  agents.value.map((agent) => {
    const roleLabel =
      agent.role === "merchant"
        ? t("currencyComp.map.roleMerchant")
        : t("currencyComp.map.roleHousehold");
    const switchedText =
      agent.switchedMonth !== null
        ? t("currencyComp.map.switchedNote", {
            month: String(agent.switchedMonth),
          })
        : t("currencyComp.map.notSwitchedNote");

    return {
      id: agent.id,
      color: CURRENCY_COLORS[agent.primaryCurrency],
      label: t("currencyComp.map.cellLabel", {
        role: roleLabel,
        id: String(agent.id + 1),
        currency: currencyLabel(agent.primaryCurrency),
        wealth: agent.realWealth.toFixed(0),
        switched: t("currencyComp.map.cellMeta", {
          belief: beliefLabel(agent.beliefType),
          threshold: String(Math.round(agent.activationThreshold * 100)),
          switched: switchedText,
        }),
      }),
      pinned: agent.id === (neighbors.value.earlyXpi.agentId ?? -1),
    };
  }),
);

const agentLegend = computed<AbmAgentLegendItem[]>(() => {
  const counts: Record<CurrencyChoice, number> = {
    usd: 0,
    usd_debt: 0,
    btc: 0,
    dual_xpi_usd: 0,
    xpi: 0,
  };
  for (const agent of agents.value) {
    counts[agent.primaryCurrency] += 1;
  }
  return [
    {
      color: CURRENCY_COLORS.usd,
      label: t("currencyComp.map.legendUsd"),
      count: String(counts.usd),
    },
    {
      color: CURRENCY_COLORS.usd_debt,
      label: t("currencyComp.map.legendUsdDebt"),
      count: String(counts.usd_debt),
    },
    {
      color: CURRENCY_COLORS.btc,
      label: t("currencyComp.map.legendBtc"),
      count: String(counts.btc),
    },
    ...(params.value.lotusEnabled
      ? [
          {
            color: CURRENCY_COLORS.dual_xpi_usd,
            label: t("currencyComp.map.legendDual"),
            count: String(counts.dual_xpi_usd),
          },
          {
            color: CURRENCY_COLORS.xpi,
            label: t("currencyComp.map.legendXpi"),
            count: String(counts.xpi),
          },
        ]
      : []),
  ];
});

const tippingStatusVariant = computed(() => {
  if (tippingMonth.value !== null) return "success" as const;
  if (latest.value.xpiPaymentSharePct >= 10) return "warning" as const;
  return "neutral" as const;
});

const tippingStatusText = computed(() => {
  if (isMonthZero.value) {
    return t("currencyComp.map.tippingStart");
  }
  if (tippingMonth.value !== null) {
    return t("currencyComp.map.tippingCrossed", {
      month: String(tippingMonth.value),
      year: (tippingMonth.value / 12).toFixed(1),
    });
  }
  return t("currencyComp.map.tippingFailed", {
    share: latest.value.xpiPaymentSharePct.toFixed(1),
  });
});

// Shared chart X labels & Tipping Point vertical marker
const xLabels = computed(() =>
  history.value.map((tick) => {
    if (activePreset.value === "emerging_crisis") {
      const y = 2015 + Math.floor(tick.month / 12);
      const m = (tick.month % 12) + 1;
      return m === 1 ? String(y) : `${y}-${String(m).padStart(2, "0")}`;
    }
    return tick.month % 12 === 0 ? `Y${tick.month / 12}` : `M${tick.month}`;
  }),
);

const tippingMarkers = computed<AbmChartMarker[]>(() => {
  const tip = tippingMonth.value;
  if (tip === null) return [];
  const idx = history.value.findIndex((tick) => tick.month === tip);
  if (idx < 0) return [];
  return [
    {
      index: idx,
      label: t("currencyComp.share.tippingMarker", {
        month: String(tip),
      }),
    },
  ];
});

// View 2: Multi-Currency Acceptance (can exceed 100% combined) + p10–p90 XPI Uncertainty Band
const checkoutShareSeries = computed<AbmChartSeries[]>(() => [
  {
    id: "usd-accept",
    label: t("currencyComp.share.seriesUsd"),
    color: CURRENCY_COLORS.usd,
    values: history.value.map((tick) => tick.usdAcceptancePct),
  },
  {
    id: "btc-accept",
    label: t("currencyComp.share.seriesBtc"),
    color: CURRENCY_COLORS.btc,
    values: history.value.map((tick) => tick.btcAcceptancePct),
  },
  ...(params.value.lotusEnabled
    ? [
        {
          id: "xpi-accept",
          label: t("currencyComp.share.seriesXpi"),
          color: CURRENCY_COLORS.xpi,
          values: history.value.map((tick) => tick.xpiAcceptancePct),
        },
        {
          id: "xpi-bilateral",
          label: t("currencyComp.mechanics.bilateralLabel"),
          color: CURRENCY_COLORS.dual_xpi_usd,
          dashed: true,
          values: history.value.map((tick) => tick.bilateralXpiSettlementPct),
        },
      ]
    : [
        {
          id: "btc-bilateral",
          label: t("currencyComp.mechanics.btcBilateralLabel"),
          color: CURRENCY_COLORS.btc,
          dashed: true,
          values: history.value.map((tick) => tick.bilateralBtcSettlementPct),
        },
      ]),
  ...(activePreset.value === "emerging_crisis"
    ? [
        {
          id: "btc-retail-benchmark",
          label: `Global BTC Retail (~${REAL_WORLD_CURRENCY_BENCHMARKS.btcGlobalRetailCheckoutPct}%, Fed SHED/River)`,
          color: "#111827",
          dashed: true,
          values: history.value.map(
            () => REAL_WORLD_CURRENCY_BENCHMARKS.btcGlobalRetailCheckoutPct,
          ),
        },
      ]
    : []),
]);

const activeBands = computed(() =>
  ensembleResult.value.bands.slice(0, history.value.length),
);

const latestBand = computed(() => {
  const b = activeBands.value;
  return b[b.length - 1] ?? {
    month: 0,
    xpiAcceptanceP10: 0,
    xpiAcceptanceP50: 0,
    xpiAcceptanceP90: 0,
    xpiPaymentP10: 0,
    xpiPaymentP50: 0,
    xpiPaymentP90: 0,
  };
});

const ensembleTippingRateAtStep = computed(() => {
  const months = ensembleResult.value.tippingMonths;
  if (!months || months.length === 0 || currentStep.value === 0) return 0;
  const tippedByStep = months.filter(
    (tm) => tm !== null && tm <= currentStep.value,
  ).length;
  return (tippedByStep / months.length) * 100;
});

const ensembleBandSummary = computed(() =>
  t("currencyComp.share.bandSummary", {
    rate: ensembleTippingRateAtStep.value.toFixed(0),
    month: String(latest.value.month),
    p10: latestBand.value.xpiAcceptanceP10.toFixed(0),
    p90: latestBand.value.xpiAcceptanceP90.toFixed(0),
  }),
);

function buildAdoptionBandDrawing(width: number, height: number, narrow: boolean) {
  const r1 = (v: number) => Math.round(v * 10) / 10;
  const margin = {
    left: narrow ? 48 : 58,
    right: 14,
    top: tippingMarkers.value.length > 0 ? 22 : 14,
    bottom: 28,
  };
  const plotWidth = width - margin.left - margin.right;
  const plotHeight = height - margin.top - margin.bottom;
  const count = Math.max(history.value.length, xLabels.value.length);
  const xDenom = Math.max(1, count - 1);

  const X = (index: number) =>
    count <= 1
      ? r1(margin.left + plotWidth / 2)
      : r1(margin.left + (index / xDenom) * plotWidth);
  const Y = (value: number) => {
    const clamped = Math.min(Math.max(value, 0), 100);
    return r1(margin.top + plotHeight - (clamped / 100) * plotHeight);
  };

  const ySteps = narrow ? 3 : 4;
  const yTicks = Array.from({ length: ySteps + 1 }, (_, i) => {
    const v = Math.round((100 * i) / ySteps);
    return { y: Y(v), label: `${v}%` };
  });

  const targetXTicks = narrow ? 4 : 6;
  const xTickIndices = new Set<number>();
  if (xLabels.value.length > 0) {
    xTickIndices.add(0);
    xTickIndices.add(xLabels.value.length - 1);
    const step = Math.max(
      1,
      Math.ceil((xLabels.value.length - 1) / Math.max(1, targetXTicks - 1)),
    );
    for (let i = step; i < xLabels.value.length - 1; i += step) {
      xTickIndices.add(i);
    }
  }
  const xTicks = Array.from(xTickIndices)
    .sort((a, b) => a - b)
    .map((index) => ({
      index,
      x: X(index),
      label: xLabels.value[index] ?? String(index),
    }));

  // Build p10–p90 shaded polygon for XPI acceptance across seeds
  let bandPath = "";
  const bands = activeBands.value;
  if (bands.length >= 2) {
    const upper = bands.map((pt, idx) => `${idx === 0 ? "M" : "L"}${X(idx)} ${Y(pt.xpiAcceptanceP90)}`);
    const lower = [...bands]
      .reverse()
      .map((pt, rIdx) => `L${X(bands.length - 1 - rIdx)} ${Y(pt.xpiAcceptanceP10)}`);
    bandPath = `${upper.join("")}${lower.join("")}Z`;
  }

  const lines = checkoutShareSeries.value.map((item) => {
    const segs: string[] = [];
    let lastPoint: { x: number; y: number } | null = null;
    for (let i = 0; i < item.values.length; i += 1) {
      const v = item.values[i]!;
      const px = X(i);
      const py = Y(v);
      segs.push(`${i === 0 ? "M" : "L"}${px} ${py}`);
      lastPoint = { x: px, y: py };
    }
    return {
      id: item.id,
      d: segs.join(""),
      color: item.color,
      dashed: Boolean(item.dashed),
      lastPoint,
    };
  });

  const markers = tippingMarkers.value
    .filter((m) => Number.isFinite(m.index) && m.index >= 0 && m.index < Math.max(1, count))
    .map((m, idx) => ({
      num: idx + 1,
      x: X(m.index),
      label: m.label,
    }));

  return {
    width,
    height,
    left: margin.left,
    right: width - margin.right,
    top: margin.top,
    bottom: margin.top + plotHeight,
    yTicks,
    xTicks,
    bandPath,
    lines,
    markers,
  };
}

const adoptionDrawings = computed(() => [
  { name: "wide", ...buildAdoptionBandDrawing(640, 290, false) },
  { name: "narrow", ...buildAdoptionBandDrawing(360, 235, true) },
]);

const savingsShareSeries = computed<AbmChartSeries[]>(() => [
  {
    id: "usd-save",
    label: t("currencyComp.share.seriesUsd"),
    color: CURRENCY_COLORS.usd,
    marker: "square",
    values: history.value.map((tick) => tick.usdSavingsSharePct),
  },
  {
    id: "btc-save",
    label: t("currencyComp.share.seriesBtc"),
    color: CURRENCY_COLORS.btc,
    marker: "triangle",
    values: history.value.map((tick) => tick.btcSavingsSharePct),
  },
  ...(params.value.lotusEnabled
    ? [
        {
          id: "xpi-save",
          label: t("currencyComp.share.seriesXpi"),
          color: CURRENCY_COLORS.xpi,
          marker: "diamond" as const,
          values: history.value.map((tick) => tick.xpiSavingsSharePct),
        },
      ]
    : []),
  ...(activePreset.value === "emerging_crisis"
    ? [
        {
          id: "argentina-ars-pp",
          label: "Argentina Actual ARS Power (INDEC/WB, 2015=100%)",
          color: "#111827",
          dashed: true,
          dashArray: "2 3.5",
          marker: "ring" as const,
          values: ARGENTINA_2015_2025_PP_M.slice(0, history.value.length),
        },
      ]
    : []),
]);

const xpiPriceSeries = computed<AbmChartSeries[]>(() => [
  {
    id: "xpi-price-avu",
    label: t("currencyComp.share.seriesXpi"),
    color: CURRENCY_COLORS.xpi,
    marker: "diamond",
    values: history.value.map((tick) => tick.xpiPriceAvu),
  },
]);

// View 3: Why People Switch (4 forces bars + time series)
const forceRows = computed(() => {
  const f = latest.value.forces;
  return [
    {
      id: "network-usd",
      label: t("currencyComp.forces.usdNetworkLabel"),
      desc: t("currencyComp.forces.usdNetworkDesc"),
      value: f.networkEffectUsd,
      color: CURRENCY_COLORS.usd,
    },
    {
      id: "inflation-pain",
      label: t("currencyComp.forces.inflationPainLabel"),
      desc: t("currencyComp.forces.inflationPainDesc"),
      value: f.inflationPain,
      color: CURRENCY_COLORS.usd_debt,
    },
    {
      id: "btc-friction",
      label: t("currencyComp.forces.btcFrictionLabel"),
      desc: t("currencyComp.forces.btcFrictionDesc"),
      value: f.btcFriction,
      color: CURRENCY_COLORS.btc,
    },
    ...(params.value.lotusEnabled
      ? [
          {
            id: "xpi-pull",
            label: t("currencyComp.forces.xpiPullLabel"),
            desc: t("currencyComp.forces.xpiPullDesc"),
            value: f.xpiGrassrootsPull,
            color: CURRENCY_COLORS.xpi,
          },
        ]
      : []),
  ];
});

const forcesSeries = computed<AbmChartSeries[]>(() => [
  {
    id: "f-usd",
    label: t("currencyComp.forces.usdNetworkLabel"),
    color: CURRENCY_COLORS.usd,
    values: history.value.map((tick) => tick.forces.networkEffectUsd),
  },
  {
    id: "f-pain",
    label: t("currencyComp.forces.inflationPainLabel"),
    color: CURRENCY_COLORS.usd_debt,
    values: history.value.map((tick) => tick.forces.inflationPain),
  },
  {
    id: "f-btc",
    label: t("currencyComp.forces.btcFrictionLabel"),
    color: CURRENCY_COLORS.btc,
    dashed: true,
    values: history.value.map((tick) => tick.forces.btcFriction),
  },
  ...(params.value.lotusEnabled
    ? [
        {
          id: "f-xpi",
          label: t("currencyComp.forces.xpiPullLabel"),
          color: CURRENCY_COLORS.xpi,
          values: history.value.map((tick) => tick.forces.xpiGrassrootsPull),
        },
      ]
    : []),
]);

// View 4: 3 Neighbors Side-by-Side
interface NeighborCardView {
  id: NeighborComparison["id"];
  name: string;
  strategy: string;
  primaryCurrency: CurrencyChoice;
  startingPower: number;
  finalPower: number;
  changePct: number;
  usability: string;
  outcome: string;
  accentColor: string;
}

const maxNeighborPower = computed(() => {
  const n = neighbors.value;
  return Math.max(
    120,
    n.earlyXpi.finalPurchasingPower,
    n.usdHoldout.finalPurchasingPower,
    n.btcOnly.finalPurchasingPower,
  );
});

const neighborCards = computed<NeighborCardView[]>(() => {
  const n = neighbors.value;
  const cur = latest.value;
  const tip = tippingMonth.value;

  const mayaAdopted = !isMonthZero.value && n.earlyXpi.switchedMonth !== null;

  const mayaStrategy = isMonthZero.value
    ? t("currencyComp.neighbors.mayaStrategy")
    : mayaAdopted
      ? t("currencyComp.neighbors.mayaRealStrategy", {
          id: String((n.earlyXpi.agentId ?? 0) + 1),
        })
      : t("currencyComp.neighbors.mayaNoAdopterStrategy");

  const mayaBeatDavid =
    n.earlyXpi.finalPurchasingPower > n.usdHoldout.finalPurchasingPower;

  const mayaOutcome = isMonthZero.value
    ? t("currencyComp.neighbors.mayaMonthZero")
    : !mayaAdopted
      ? t("currencyComp.neighbors.mayaNoAdopter")
      : tip !== null && mayaBeatDavid
        ? t("currencyComp.neighbors.mayaTipped", {
            month: String(n.earlyXpi.switchedMonth),
            merchants: cur.merchantXpiPct.toFixed(1),
          })
        : tip !== null
          ? t("currencyComp.neighbors.mayaTippedLagged", {
              month: String(n.earlyXpi.switchedMonth),
              merchants: cur.merchantXpiPct.toFixed(1),
            })
          : t("currencyComp.neighbors.mayaNotTipped", {
              share: cur.xpiPaymentSharePct.toFixed(1),
            });

  const mayaUsability = !mayaAdopted && !isMonthZero.value
    ? t("currencyComp.neighbors.usabilityNoXpi")
    : cur.merchantXpiPct >= 30
      ? t("currencyComp.neighbors.usabilityHighXpi", {
          pct: cur.merchantXpiPct.toFixed(0),
        })
      : cur.merchantXpiPct >= 10
        ? t("currencyComp.neighbors.usabilityGrowingXpi", {
            pct: cur.merchantXpiPct.toFixed(0),
          })
        : t("currencyComp.neighbors.usabilityThinXpi", {
            pct: cur.merchantXpiPct.toFixed(0),
          });

  const davidOutcome = isMonthZero.value
    ? t("currencyComp.neighbors.davidMonthZero")
    : t("currencyComp.neighbors.davidNote", {
        inflation: String(params.value.usdInflationRate),
        controls: String(params.value.capitalControls),
      });

  const davidUsability =
    params.value.capitalControls >= 50
      ? t("currencyComp.neighbors.usabilityUsdRestricted")
      : t("currencyComp.neighbors.usabilityUsdBroad");

  const alexOutcome = isMonthZero.value
    ? t("currencyComp.neighbors.alexMonthZero")
    : t("currencyComp.neighbors.alexNote", {
        volatility: String(params.value.btcVolatility),
      });

  const alexUsability =
    params.value.btcVolatility >= 60
      ? t("currencyComp.neighbors.usabilityBtcFrictionHigh")
      : t("currencyComp.neighbors.usabilityBtcFrictionModerate");

  const cards: NeighborCardView[] = [
    ...(params.value.lotusEnabled
      ? [
          {
            id: "earlyXpi" as const,
            name: t("currencyComp.neighbors.mayaName"),
            strategy: mayaStrategy,
            primaryCurrency: n.earlyXpi.primaryCurrency,
            startingPower: n.earlyXpi.startingPurchasingPower,
            finalPower: n.earlyXpi.finalPurchasingPower,
            changePct: n.earlyXpi.purchasingPowerChangePct,
            usability: mayaUsability,
            outcome: mayaOutcome,
            accentColor:
              mayaAdopted || isMonthZero.value
                ? CURRENCY_COLORS.xpi
                : CURRENCY_COLORS.usd,
          },
        ]
      : []),
    {
      id: "usdHoldout",
      name: t("currencyComp.neighbors.davidName"),
      strategy: t("currencyComp.neighbors.davidStrategy"),
      primaryCurrency: n.usdHoldout.primaryCurrency,
      startingPower: n.usdHoldout.startingPurchasingPower,
      finalPower: n.usdHoldout.finalPurchasingPower,
      changePct: n.usdHoldout.purchasingPowerChangePct,
      usability: davidUsability,
      outcome: davidOutcome,
      accentColor: CURRENCY_COLORS[n.usdHoldout.primaryCurrency],
    },
    {
      id: "btcOnly",
      name: t("currencyComp.neighbors.alexName"),
      strategy: t("currencyComp.neighbors.alexStrategy"),
      primaryCurrency: n.btcOnly.primaryCurrency,
      startingPower: n.btcOnly.startingPurchasingPower,
      finalPower: n.btcOnly.finalPurchasingPower,
      changePct: n.btcOnly.purchasingPowerChangePct,
      usability: alexUsability,
      outcome: alexOutcome,
      accentColor: CURRENCY_COLORS.btc,
    },
  ];
  return cards;
});
</script>

<template>
  <main id="content" tabindex="-1" class="cc-page">
    <AbmLabShell
      :eyebrow="t('currencyComp.hero.eyebrow')"
      :title="t('currencyComp.hero.title')"
      :lead="t('currencyComp.hero.lead', { count: String(totalAgents) })"
      :challenge-title="t('currencyComp.challenge.title')"
      :challenge-body="t('currencyComp.challenge.body')"
      :month-label="monthLabel"
      :playing="playing"
      :compare-lotus="params.lotusEnabled"
      :compare-label="t('currencyComp.controls.compareLabel')"
      :presets="presets"
      :empirical-presets="empiricalPresets"
      :active-preset="activePreset"
      :kpis="kpis"
      :play-label="t('currencyComp.controls.play')"
      :pause-label="t('currencyComp.controls.pause')"
      :step-label="t('currencyComp.controls.step')"
      :reset-label="t('currencyComp.controls.reset')"
      :equations-title="t('currencyComp.equations.title')"
      :equations-intro="t('currencyComp.equations.intro')"
      :equations-code="t('currencyComp.equations.code')"
      :source-href="SOURCE_HREF"
      :source-label="t('currencyComp.equations.sourceLabel')"
      :speed="playSpeed"
      :share-copied="shareCopied"
      @select-preset="selectPreset"
      @toggle-play="togglePlay"
      @step="stepForward"
      @reset="resetSim"
      @update:speed="setPlaySpeed"
      @update:compare-lotus="setLotusEnabled"
      @share="handleShare"
    >
      <template #controls>
        <div class="cc-controls-head">
          <h2 class="cc-controls-title">
            {{ t("currencyComp.controls.slidersHeading") }}
          </h2>
          <p class="cc-controls-scenario">
            {{
              t("currencyComp.controls.presetNote", {
                label: activePresetLabel,
              })
            }}
          </p>
        </div>

        <AbmSlider
          id="cc-agent-count"
          :model-value="params.agentCount ?? 400"
          :min="50"
          :max="1000"
          :step="50"
          :label="t('currencyComp.controls.agentCountLabel')"
          :display-value="String(params.agentCount ?? 400)"
          unit=""
          :hint="t('currencyComp.controls.agentCountHint')"
          @update:model-value="updateParam('agentCount', $event)"
        />

        <AbmSlider
          id="cc-usd-inflation"
          :model-value="params.usdInflationRate"
          :min="0"
          :max="30"
          :step="1"
          :label="t('currencyComp.controls.usdInflationLabel')"
          :display-value="String(params.usdInflationRate)"
          unit="%"
          :hint="t('currencyComp.controls.usdInflationHint')"
          @update:model-value="updateParam('usdInflationRate', $event)"
        />

        <AbmSlider
          id="cc-capital-controls"
          :model-value="params.capitalControls"
          :min="0"
          :max="100"
          :step="5"
          :label="t('currencyComp.controls.capitalControlsLabel')"
          :display-value="String(params.capitalControls)"
          unit="%"
          :hint="t('currencyComp.controls.capitalControlsHint')"
          @update:model-value="updateParam('capitalControls', $event)"
        />

        <AbmSlider
          v-if="params.lotusEnabled"
          id="cc-seed-mining"
          :model-value="params.seedMiningGifting"
          :min="0"
          :max="100"
          :step="5"
          :label="t('currencyComp.controls.seedMiningLabel')"
          :display-value="String(params.seedMiningGifting)"
          unit="%"
          :hint="t('currencyComp.controls.seedMiningHint')"
          @update:model-value="updateParam('seedMiningGifting', $event)"
        />

        <AbmSlider
          id="cc-btc-volatility"
          :model-value="params.btcVolatility"
          :min="20"
          :max="100"
          :step="5"
          :label="t('currencyComp.controls.btcVolatilityLabel')"
          :display-value="String(params.btcVolatility)"
          unit="%"
          :hint="t('currencyComp.controls.btcVolatilityHint')"
          @update:model-value="updateParam('btcVolatility', $event)"
        />

        <AbmSlider
          id="cc-network-stickiness"
          :model-value="params.networkStickiness"
          :min="0"
          :max="100"
          :step="5"
          :label="t('currencyComp.controls.networkStickinessLabel')"
          :display-value="String(params.networkStickiness)"
          unit="%"
          :hint="t('currencyComp.controls.networkStickinessHint')"
          @update:model-value="updateParam('networkStickiness', $event)"
        />

        <AbmSlider
          id="cc-social-stubbornness"
          :model-value="params.socialStubbornness"
          :min="0"
          :max="100"
          :step="5"
          :label="t('currencyComp.controls.socialStubbornnessLabel')"
          :display-value="String(params.socialStubbornness)"
          unit="%"
          :hint="t('currencyComp.controls.socialStubbornnessHint')"
          @update:model-value="updateParam('socialStubbornness', $event)"
        />

        <AbmSlider
          v-if="params.lotusEnabled"
          id="cc-external-onboarding"
          :model-value="params.externalOnboarding"
          :min="0"
          :max="100"
          :step="5"
          :label="t('currencyComp.controls.externalOnboardingLabel')"
          :display-value="String(params.externalOnboarding)"
          unit="%"
          :hint="t('currencyComp.controls.externalOnboardingHint')"
          @update:model-value="updateParam('externalOnboarding', $event)"
        />

        <AbmSlider
          id="cc-legal-tender"
          :model-value="params.legalTenderEnforcement ?? 35"
          :min="0"
          :max="100"
          :step="5"
          :label="t('currencyComp.controls.legalTenderLabel')"
          :display-value="String(params.legalTenderEnforcement ?? 35)"
          unit="%"
          :hint="t('currencyComp.controls.legalTenderHint')"
          @update:model-value="updateParam('legalTenderEnforcement', $event)"
        />

        <AbmSlider
          v-if="params.lotusEnabled"
          id="cc-taleb-minority"
          :model-value="params.intransigentMinorityPct ?? 0"
          :min="0"
          :max="25"
          :step="1"
          :label="t('currencyComp.controls.minorityLabel')"
          :display-value="String(params.intransigentMinorityPct ?? 0)"
          unit="%"
          :hint="t('currencyComp.controls.minorityHint')"
          @update:model-value="updateParam('intransigentMinorityPct', $event)"
        />
      </template>

      <template #views>
        <LotusTabs
          v-model="activeTab"
          :items="tabItems"
          :aria-label="t('currencyComp.tabs.ariaLabel')"
        >
          <!-- View 1: 400-Citizen Currency Map -->
          <template #tab-map>
            <div class="cc-view">
              <div class="cc-map-header">
                <p class="cc-view-intro">{{ t("currencyComp.map.intro") }}</p>
                <LotusBadge
                  :variant="tippingStatusVariant"
                  size="md"
                  dot
                  class="cc-tipping-badge"
                >
                  {{ tippingStatusText }}
                </LotusBadge>
              </div>

              <AbmAgentGrid
                :cells="agentCells"
                :columns="gridColumns"
                :aria-label="t('currencyComp.map.gridAriaLabel')"
                :legend="agentLegend"
              />

              <p class="cc-view-note">{{ t("currencyComp.map.explainer") }}</p>
            </div>
          </template>

          <!-- View 2: Payments vs. Savings -->
          <template #tab-share>
            <div class="cc-view">
              <p class="cc-view-intro">{{ t("currencyComp.share.intro") }}</p>

              <p
                v-if="
                  activePreset === 'emerging_crisis' ||
                  activePreset === 'usd_collapse' ||
                  activePreset === 'no_lotus'
                "
                class="cc-empirical-note"
              >
                {{
                  t("currencyComp.share.empiricalBenchmark", {
                    arsLoss: String(REAL_WORLD_CURRENCY_BENCHMARKS.argentina10YrFiatLossPct),
                    btcCheckout: String(REAL_WORLD_CURRENCY_BENCHMARKS.btcGlobalRetailCheckoutPct),
                  })
                }}
              </p>

              <div class="cc-chart-block">
                <div class="cc-chart-head">
                  <h3 class="cc-chart-title">
                    {{ t("currencyComp.share.checkoutTitle") }}
                  </h3>
                  <span v-if="params.lotusEnabled" class="cc-band-pill">{{ ensembleBandSummary }}</span>
                </div>

                <figure class="cc-band-chart">
                  <div class="cc-band-legend" role="list">
                    <div
                      v-for="item in checkoutShareSeries"
                      :key="item.id"
                      class="cc-band-legend-item"
                      role="listitem"
                    >
                      <span
                        class="cc-band-line-sample"
                        :class="{ 'cc-band-line-sample--dashed': item.dashed }"
                        :style="{ '--sample-color': item.color }"
                        aria-hidden="true"
                      />
                      <span>{{ item.label }}</span>
                      <strong class="cc-band-legend-val">
                        {{ (item.values[item.values.length - 1] ?? 0).toFixed(0) }}%
                      </strong>
                    </div>
                    <div v-if="params.lotusEnabled" class="cc-band-legend-item" role="listitem">
                      <span class="cc-band-swatch" aria-hidden="true" />
                      <span>{{ t("currencyComp.share.bandLegend") }}</span>
                      <strong class="cc-band-legend-val">
                        {{ latestBand.xpiAcceptanceP10.toFixed(0) }}–{{ latestBand.xpiAcceptanceP90.toFixed(0) }}%
                      </strong>
                    </div>
                  </div>

                  <div class="cc-band-frame">
                    <svg
                      v-for="d in adoptionDrawings"
                      :key="d.name"
                      :class="`cc-band-svg cc-band-svg--${d.name}`"
                      :viewBox="`0 0 ${d.width} ${d.height}`"
                      role="img"
                      :aria-label="t('currencyComp.share.checkoutAriaLabel')"
                      focusable="false"
                    >
                      <g class="cc-band-grid">
                        <line
                          v-for="tick in d.yTicks"
                          :key="`g-${tick.y}`"
                          :x1="d.left"
                          :x2="d.right"
                          :y1="tick.y"
                          :y2="tick.y"
                        />
                      </g>

                      <path
                        v-if="params.lotusEnabled && d.bandPath"
                        :d="d.bandPath"
                        class="cc-band-area"
                      />

                      <g v-for="marker in d.markers" :key="`vm-${marker.num}`">
                        <line
                          class="cc-band-vline"
                          :x1="marker.x"
                          :x2="marker.x"
                          :y1="d.top"
                          :y2="d.bottom"
                        />
                        <circle
                          class="cc-band-vbadge"
                          :cx="marker.x"
                          :cy="d.top - 9"
                          r="7.5"
                        />
                        <text
                          class="cc-band-vnum"
                          :x="marker.x"
                          :y="d.top - 5.5"
                          text-anchor="middle"
                        >{{ marker.num }}</text>
                      </g>

                      <path
                        v-for="line in d.lines"
                        :key="line.id"
                        :d="line.d"
                        fill="none"
                        :stroke="line.color"
                        stroke-width="2.5"
                        :stroke-dasharray="line.dashed ? '6 5' : undefined"
                        stroke-linejoin="round"
                        stroke-linecap="round"
                      />

                      <circle
                        v-for="line in d.lines"
                        v-show="line.lastPoint"
                        :key="`pt-${line.id}`"
                        class="cc-band-dot"
                        :cx="line.lastPoint?.x ?? 0"
                        :cy="line.lastPoint?.y ?? 0"
                        r="4"
                        :fill="line.color"
                      />

                      <line
                        class="cc-band-axis"
                        :x1="d.left"
                        :x2="d.right"
                        :y1="d.bottom"
                        :y2="d.bottom"
                      />

                      <g class="cc-band-ticks">
                        <text
                          v-for="tick in d.yTicks"
                          :key="`yt-${tick.y}`"
                          :x="d.left - 8"
                          :y="tick.y + 4"
                          text-anchor="end"
                        >{{ tick.label }}</text>
                        <text
                          v-for="tick in d.xTicks"
                          :key="`xt-${tick.index}`"
                          :x="tick.x"
                          :y="d.bottom + 18"
                          text-anchor="middle"
                        >{{ tick.label }}</text>
                      </g>
                    </svg>
                  </div>

                  <figcaption class="cc-band-caption">
                    {{ t("currencyComp.share.checkoutCaption") }}
                  </figcaption>
                </figure>
              </div>

              <div class="cc-chart-block">
                <h3 class="cc-chart-title">
                  {{ t("currencyComp.share.savingsTitle") }}
                </h3>
                <AbmSvgChart
                  :series="savingsShareSeries"
                  :x-labels="xLabels"
                  :y-min="0"
                  :y-max="100"
                  y-suffix="%"
                  :v-markers="tippingMarkers"
                  :aria-label="t('currencyComp.share.savingsAriaLabel')"
                  :caption="t('currencyComp.share.savingsCaption')"
                />
              </div>

              <div v-if="params.lotusEnabled" class="cc-chart-block">
                <h3 class="cc-chart-title">
                  {{ t("currencyComp.share.xpiPriceTitle") }}
                </h3>
                <AbmSvgChart
                  :series="xpiPriceSeries"
                  :x-labels="xLabels"
                  :y-min="0"
                  :y-formatter="formatAvuValue"
                  :v-markers="tippingMarkers"
                  :aria-label="t('currencyComp.share.xpiPriceAriaLabel')"
                  :caption="t('currencyComp.share.xpiPriceCaption')"
                />
              </div>

              <p class="cc-view-note">{{ t("currencyComp.share.explainer") }}</p>
            </div>
          </template>

          <!-- View 3: Why People Switch -->
          <template #tab-forces>
            <div class="cc-view">
              <p class="cc-view-intro">{{ t("currencyComp.forces.intro") }}</p>

              <div v-if="params.lotusEnabled" class="cc-mech-strip">
                <div class="cc-mech-card">
                  <span class="cc-mech-label">{{ t("currencyComp.mechanics.bilateralLabel") }}</span>
                  <strong class="cc-mech-val">{{ latest.bilateralXpiSettlementPct.toFixed(1) }}%</strong>
                  <span class="cc-mech-hint">{{ t("currencyComp.mechanics.bilateralHint") }}</span>
                </div>
                <div class="cc-mech-card">
                  <span class="cc-mech-label">{{ t("currencyComp.mechanics.participantsLabel") }}</span>
                  <strong class="cc-mech-val">{{ formatParticipants(latest.activeNetworkParticipants) }}</strong>
                  <span class="cc-mech-hint">{{ t("currencyComp.mechanics.participantsHint") }}</span>
                </div>
                <div class="cc-mech-card">
                  <span class="cc-mech-label">{{ t("currencyComp.mechanics.priceLabel") }}</span>
                  <strong class="cc-mech-val">
                    {{ latest.xpiPriceIndex.toFixed(0) }}
                    <span class="cc-mech-sub">{{ formatAvuValue(latest.xpiPriceAvu) }} · {{ latest.xpiMinerTier }}</span>
                  </strong>
                  <span class="cc-mech-hint">{{ t("currencyComp.mechanics.priceHint") }}</span>
                </div>
                <div class="cc-mech-card">
                  <span class="cc-mech-label">{{ t("currencyComp.mechanics.issuanceLabel") }}</span>
                  <strong class="cc-mech-val">{{ formatSignedPct(latest.xpiNetIssuancePct) }}/yr</strong>
                  <span class="cc-mech-hint">{{ t("currencyComp.mechanics.issuanceHint", { btc: formatBtcIssuance(latest.btcIssuancePct) }) }}</span>
                </div>
              </div>
              <div v-else class="cc-mech-strip">
                <div class="cc-mech-card">
                  <span class="cc-mech-label">{{ t("currencyComp.mechanics.btcBilateralLabel") }}</span>
                  <strong class="cc-mech-val">{{ latest.bilateralBtcSettlementPct.toFixed(1) }}%</strong>
                  <span class="cc-mech-hint">{{ t("currencyComp.mechanics.btcBilateralHint") }}</span>
                </div>
                <div class="cc-mech-card">
                  <span class="cc-mech-label">{{ t("currencyComp.mechanics.btcCheckoutSavingsLabel") }}</span>
                  <strong class="cc-mech-val">{{ latest.btcPaymentSharePct.toFixed(1) }}% / {{ latest.btcSavingsSharePct.toFixed(1) }}%</strong>
                  <span class="cc-mech-hint">{{ t("currencyComp.mechanics.btcCheckoutSavingsHint") }}</span>
                </div>
                <div class="cc-mech-card">
                  <span class="cc-mech-label">{{ t("currencyComp.mechanics.btcPriceLabel") }}</span>
                  <strong class="cc-mech-val">{{ latest.btcPriceIndex.toFixed(0) }}</strong>
                  <span class="cc-mech-hint">{{ t("currencyComp.mechanics.btcPriceHint") }}</span>
                </div>
                <div class="cc-mech-card">
                  <span class="cc-mech-label">{{ t("currencyComp.mechanics.btcIssuanceLabel") }}</span>
                  <strong class="cc-mech-val">+{{ formatBtcIssuance(latest.btcIssuancePct) }}/yr</strong>
                  <span class="cc-mech-hint">{{ t("currencyComp.mechanics.btcIssuanceHint") }}</span>
                </div>
              </div>

              <div class="cc-forces-list">
                <div
                  v-for="force in forceRows"
                  :key="force.id"
                  class="cc-force-item"
                >
                  <div class="cc-force-head">
                    <span class="cc-force-label">{{ force.label }}</span>
                    <span class="cc-force-val">{{
                      force.value.toFixed(0)
                    }}/100</span>
                  </div>
                  <div class="cc-force-track">
                    <div
                      class="cc-force-fill"
                      :style="{
                        width: `${Math.min(100, Math.max(0, force.value))}%`,
                        backgroundColor: force.color,
                      }"
                    />
                  </div>
                  <p class="cc-force-desc">{{ force.desc }}</p>
                </div>
              </div>

              <div class="cc-chart-block">
                <h3 class="cc-chart-title">
                  {{ t("currencyComp.forces.chartTitle") }}
                </h3>
                <AbmSvgChart
                  :series="forcesSeries"
                  :x-labels="xLabels"
                  :y-min="0"
                  :y-max="100"
                  :v-markers="tippingMarkers"
                  :aria-label="t('currencyComp.forces.chartAriaLabel')"
                  :caption="t('currencyComp.forces.chartCaption')"
                />
              </div>
            </div>
          </template>

          <!-- View 4: 3 Neighbors Side-by-Side -->
          <template #tab-neighbors>
            <div class="cc-view">
              <p class="cc-view-intro">
                {{ t("currencyComp.neighbors.intro") }}
              </p>

              <div class="cc-neighbors-grid">
                <LotusCard
                  v-for="card in neighborCards"
                  :key="card.id"
                  variant="subtle"
                  padding="md"
                  as="section"
                  class="cc-neighbor-card"
                  :style="{ borderTopColor: card.accentColor }"
                >
                  <div class="cc-neighbor-head">
                    <div>
                      <h3 class="cc-neighbor-name">{{ card.name }}</h3>
                      <p class="cc-neighbor-strategy">{{ card.strategy }}</p>
                    </div>
                    <LotusBadge
                      :variant="currencyBadgeVariant(card.primaryCurrency)"
                      size="sm"
                    >
                      {{ currencyLabel(card.primaryCurrency) }}
                    </LotusBadge>
                  </div>

                  <div class="cc-neighbor-power">
                    <div class="cc-neighbor-power-row">
                      <span class="cc-neighbor-metric-label">{{
                        t("currencyComp.neighbors.powerLabel")
                      }}</span>
                      <span class="cc-neighbor-metric-val">
                        {{ card.finalPower.toFixed(0) }}
                        <span
                          class="cc-neighbor-delta"
                          :class="{
                            'cc-neighbor-delta--up': card.changePct > 0,
                            'cc-neighbor-delta--down': card.changePct < 0,
                          }"
                        >
                          ({{ formatSignedPct(card.changePct) }})
                        </span>
                      </span>
                    </div>
                    <div class="cc-force-track">
                      <div
                        class="cc-force-fill"
                        :style="{
                          width: `${Math.min(100, (card.finalPower / maxNeighborPower) * 100)}%`,
                          backgroundColor: card.accentColor,
                        }"
                      />
                    </div>
                    <p class="cc-neighbor-baseline">
                      {{
                        t("currencyComp.neighbors.baselineLabel", {
                          start: String(card.startingPower),
                        })
                      }}
                    </p>
                  </div>

                  <div class="cc-neighbor-detail">
                    <span class="cc-neighbor-metric-label">{{
                      t("currencyComp.neighbors.usabilityLabel")
                    }}</span>
                    <p class="cc-neighbor-usability">{{ card.usability }}</p>
                  </div>

                  <p class="cc-neighbor-outcome">{{ card.outcome }}</p>
                </LotusCard>
              </div>

              <p class="cc-view-note">
                {{ t("currencyComp.neighbors.takeaway") }}
              </p>
            </div>
          </template>
        </LotusTabs>
      </template>

      <template #after>
        <LotusCard variant="default" padding="lg" as="section" class="cc-prose">
          <h2>{{ t("currencyComp.after.thiersHeading") }}</h2>
          <p>{{ t("currencyComp.after.thiersP1") }}</p>
          <p>{{ t("currencyComp.after.thiersP2") }}</p>
          <p>{{ t("currencyComp.after.thiersP3") }}</p>
        </LotusCard>

        <LotusCard variant="default" padding="lg" as="section" class="cc-prose">
          <h2>{{ t("currencyComp.after.splitHeading") }}</h2>
          <p>{{ t("currencyComp.after.splitLead") }}</p>

          <div class="cc-pillars-grid">
            <div class="cc-pillar-card">
              <h3>{{ t("currencyComp.after.pillarUsdTitle") }}</h3>
              <p>{{ t("currencyComp.after.pillarUsdBody") }}</p>
            </div>
            <div class="cc-pillar-card">
              <h3>{{ t("currencyComp.after.pillarBtcTitle") }}</h3>
              <p>{{ t("currencyComp.after.pillarBtcBody") }}</p>
            </div>
            <div class="cc-pillar-card">
              <h3>{{ t("currencyComp.after.pillarXpiTitle") }}</h3>
              <p>{{ t("currencyComp.after.pillarXpiBody") }}</p>
            </div>
          </div>

          <div class="cc-limits-box">
            <h3>{{ t("currencyComp.after.limitsHeading") }}</h3>
            <p>{{ t("currencyComp.after.limitsBody") }}</p>
          </div>

          <div class="cc-cta-band">
            <h3 class="cc-cta-heading">
              {{ t("currencyComp.after.ctaHeading") }}
            </h3>
            <div class="cc-cta-actions">
              <NuxtLink :to="lp('/credit-money/')" class="cc-cta-secondary">
                {{ t("currencyComp.after.ctaCreditMoney") }}
              </NuxtLink>
              <NuxtLink
                :to="lp('/bitcoin-economics/')"
                class="cc-cta-secondary"
              >
                {{ t("currencyComp.after.ctaBitcoin") }}
              </NuxtLink>
              <NuxtLink :to="lp('/economic-rapture/')" class="cc-cta-secondary">
                {{ t("currencyComp.after.ctaRapture") }}
              </NuxtLink>
              <NuxtLink :to="lp('/get-started/')" class="cc-cta-primary">
                {{ t("currencyComp.after.ctaGetStarted") }}
              </NuxtLink>
            </div>
          </div>
        </LotusCard>

        <LotusCard variant="subtle" padding="lg" as="section" class="cc-prose">
          <h2>{{ t("currencyComp.after.refsHeading") }}</h2>
          <ol class="cc-refs-list">
            <li>
              <a
                href="https://doi.org/10.1086/261634"
                target="_blank"
                rel="noopener noreferrer"
              >{{ t("currencyComp.after.ref1") }}</a>
            </li>
            <li>
              <a
                href="https://www.jstor.org/stable/40751223"
                target="_blank"
                rel="noopener noreferrer"
              >{{ t("currencyComp.after.ref2") }}</a>
            </li>
            <li>
              <a
                href="https://medium.com/incerto/the-most-intolerant-wins-the-dominance-of-the-stubborn-minority-31f79199a499"
                target="_blank"
                rel="noopener noreferrer"
              >{{ t("currencyComp.after.ref3") }}</a>
            </li>
            <li>
              <a
                href="https://www.hks.harvard.edu/centers/carr/publications/35-rule-how-small-minority-can-change-world"
                target="_blank"
                rel="noopener noreferrer"
              >{{ t("currencyComp.after.ref4") }}</a>
            </li>
          </ol>
        </LotusCard>
      </template>
    </AbmLabShell>
  </main>
</template>

<style scoped>
.cc-page {
  outline: none;
}

.cc-refs-list {
  margin: 0.75rem 0 0;
  padding-left: 1.35rem;
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  font-size: 0.92rem;
  line-height: 1.55;
}

.cc-controls-head {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  padding-bottom: var(--lotus-space-2, 0.5rem);
  border-bottom: 1px solid var(--lotus-border-subtle, #eae4ed);
}

.cc-controls-title {
  margin: 0;
  font-size: var(--lotus-text-base, 1rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-ink, #221c25);
}

.cc-controls-scenario {
  margin: 0;
  font-size: var(--lotus-text-xs, 0.75rem);
  color: var(--lotus-ink-muted, #62586a);
}

.cc-view {
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-4, 1rem);
  min-width: 0;
}

.cc-view-intro,
.cc-view-note {
  margin: 0;
  font-size: var(--lotus-text-sm, 0.875rem);
  line-height: 1.6;
  color: var(--lotus-ink-secondary, #4b4252);
}

.cc-empirical-note {
  margin: 0;
  padding: 0.65rem 0.9rem;
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid #99f6e4;
  background: #f0fdfa;
  color: #115e59;
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: 600;
  line-height: 1.5;
}

.cc-map-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--lotus-space-3, 0.75rem);
}

.cc-tipping-badge {
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
  font-feature-settings: "tnum" 1;
}

.cc-chart-block {
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-2, 0.5rem);
  min-width: 0;
}

.cc-chart-title {
  margin: 0;
  font-size: var(--lotus-text-base, 1rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-ink, #221c25);
}

.cc-forces-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--lotus-space-3, 0.75rem);
}

@media (max-width: 40rem) {
  .cc-forces-list {
    grid-template-columns: 1fr;
  }
}

.cc-force-item {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  padding: var(--lotus-space-3, 0.75rem) var(--lotus-space-4, 1rem);
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid var(--lotus-border-subtle, #eae4ed);
  background-color: var(--lotus-surface-subtle, #f6f3f8);
  min-width: 0;
}

.cc-force-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--lotus-space-2, 0.5rem);
}

.cc-force-label {
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-ink, #221c25);
}

.cc-force-val {
  font-family: var(--lotus-font-mono, ui-monospace, monospace);
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-bold, 700);
  font-variant-numeric: tabular-nums;
  font-feature-settings: "tnum" 1;
  color: var(--lotus-ink, #221c25);
  white-space: nowrap;
}

.cc-force-track {
  width: 100%;
  height: 0.5rem;
  border-radius: var(--lotus-radius-pill, 9999px);
  background-color: var(--lotus-surface-muted, #efebf2);
  border: 1px solid var(--lotus-border, #ddd5e0);
  overflow: hidden;
}

.cc-force-fill {
  height: 100%;
  border-radius: var(--lotus-radius-pill, 9999px);
  transition: width 160ms ease;
}

.cc-force-desc {
  margin: 0;
  font-size: var(--lotus-text-xs, 0.75rem);
  line-height: 1.45;
  color: var(--lotus-ink-muted, #62586a);
}

.cc-neighbors-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--lotus-space-4, 1rem);
  min-width: 0;
}

@media (max-width: 52rem) {
  .cc-neighbors-grid {
    grid-template-columns: 1fr;
  }
}

.cc-neighbor-card {
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-3, 0.75rem);
  border-top: 4px solid var(--lotus-accent, #6b0080);
  min-width: 0;
}

.cc-neighbor-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--lotus-space-2, 0.5rem);
}

.cc-neighbor-name {
  margin: 0;
  font-size: var(--lotus-text-base, 1rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-ink, #221c25);
}

.cc-neighbor-strategy {
  margin: 0.15rem 0 0;
  font-size: var(--lotus-text-xs, 0.75rem);
  color: var(--lotus-ink-muted, #62586a);
}

.cc-neighbor-power {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}

.cc-neighbor-power-row {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.15rem;
}

.cc-neighbor-metric-label {
  font-size: var(--lotus-text-xs, 0.75rem);
  font-weight: var(--lotus-weight-semibold, 600);
  color: var(--lotus-ink-muted, #62586a);
}

.cc-neighbor-metric-val {
  white-space: nowrap;
  font-family: var(--lotus-font-mono, ui-monospace, monospace);
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-bold, 700);
  font-variant-numeric: tabular-nums;
  font-feature-settings: "tnum" 1;
  color: var(--lotus-ink, #221c25);
}

.cc-neighbor-delta {
  font-weight: var(--lotus-weight-semibold, 600);
  color: var(--lotus-ink-muted, #62586a);
}

.cc-neighbor-delta--up {
  color: var(--lotus-success-text, #1f513b);
}

.cc-neighbor-delta--down {
  color: var(--lotus-danger-text, #991b1b);
}

.cc-neighbor-baseline {
  margin: 0;
  font-size: var(--lotus-text-xs, 0.75rem);
  color: var(--lotus-ink-muted, #62586a);
}

.cc-neighbor-detail {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
}

.cc-neighbor-usability {
  margin: 0;
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-medium, 500);
  color: var(--lotus-ink, #221c25);
  line-height: 1.45;
}

.cc-neighbor-outcome {
  margin: 0;
  padding-top: var(--lotus-space-2, 0.5rem);
  border-top: 1px solid var(--lotus-border-subtle, #eae4ed);
  font-size: var(--lotus-text-xs, 0.75rem);
  line-height: 1.55;
  color: var(--lotus-ink-secondary, #4b4252);
}

.cc-prose {
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-4, 1rem);
  min-width: 0;
}

.cc-prose h2 {
  margin: 0;
  font-family: var(--lotus-font-display, var(--sans, sans-serif));
  font-size: clamp(1.35rem, 2.5vw, 1.8rem);
  font-weight: var(--lotus-weight-extrabold, 800);
  letter-spacing: -0.025em;
  color: var(--lotus-ink, #221c25);
}

.cc-prose p {
  margin: 0;
  font-size: var(--lotus-text-base, 1rem);
  line-height: var(--lotus-leading-relaxed, 1.65);
  color: var(--lotus-ink-secondary, #4b4252);
}

.cc-pillars-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr));
  gap: var(--lotus-space-4, 1rem);
  margin-top: 0.75rem;
}

.cc-pillar-card {
  padding: var(--lotus-space-4, 1rem);
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
  background-color: var(--lotus-surface-subtle, #f6f3f8);
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}

.cc-pillar-card h3 {
  margin: 0;
  font-size: var(--lotus-text-base, 1rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-ink, #221c25);
}

.cc-pillar-card p {
  margin: 0;
  font-size: var(--lotus-text-sm, 0.875rem);
  line-height: 1.55;
}

.cc-limits-box {
  margin-top: 1.5rem;
  margin-bottom: 1.5rem;
  padding: var(--lotus-space-4, 1rem);
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid var(--lotus-warning-border, #f59e0b);
  background-color: var(--lotus-warning-bg, #fef3c7);
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}

.cc-limits-box h3 {
  margin: 0;
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-warning-text, #92400e);
}

.cc-limits-box p {
  margin: 0;
  font-size: var(--lotus-text-sm, 0.875rem);
  line-height: 1.55;
  color: var(--lotus-ink, #221c25);
}

.cc-cta-band {
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-3, 0.75rem);
  margin-top: 1.75rem;
  padding-top: var(--lotus-space-5, 1.25rem);
  border-top: 1px solid var(--lotus-border, #ddd5e0);
}

.cc-cta-heading {
  margin: 0;
  font-size: var(--lotus-text-base, 1rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-ink, #221c25);
}

.cc-cta-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--lotus-space-3, 0.75rem);
}

.cc-cta-primary,
.cc-cta-secondary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 2.75rem;
  padding: 0.6rem 1.15rem;
  border-radius: var(--lotus-radius-md, 0.625rem);
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-semibold, 600);
  text-decoration: none;
  transition:
    background-color 140ms ease,
    border-color 140ms ease,
    color 140ms ease;
}

.cc-cta-primary {
  background-color: var(--lotus-accent, #6b0080);
  color: #ffffff;
  border: 1px solid var(--lotus-accent, #6b0080);
}

.cc-cta-primary:hover {
  background-color: var(--lotus-accent-hover, #510063);
  border-color: var(--lotus-accent-hover, #510063);
}

.cc-cta-secondary {
  background-color: var(--lotus-surface, #ffffff);
  color: var(--lotus-ink, #221c25);
  border: 1px solid var(--lotus-border-strong, #beb2c4);
}

.cc-cta-secondary:hover {
  background-color: var(--lotus-surface-subtle, #f6f3f8);
  border-color: var(--lotus-accent, #6b0080);
  color: var(--lotus-accent-text, #6b0080);
}

.cc-chart-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--lotus-space-2, 0.5rem);
}

.cc-band-pill {
  font-family: var(--lotus-font-mono, ui-monospace, monospace);
  font-size: var(--lotus-text-xs, 0.75rem);
  font-variant-numeric: tabular-nums;
  padding: 0.2rem 0.55rem;
  border-radius: var(--lotus-radius-pill, 9999px);
  background-color: var(--lotus-surface-subtle, #f6f3f8);
  border: 1px solid var(--lotus-border, #ddd5e0);
  color: var(--lotus-accent-text, #6b0080);
}

.cc-band-chart {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-3, 0.75rem);
  min-width: 0;
}

.cc-band-legend {
  display: flex;
  flex-wrap: wrap;
  gap: var(--lotus-space-2, 0.5rem) var(--lotus-space-4, 1rem);
  min-width: 0;
}

.cc-band-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  font-size: var(--lotus-text-xs, 0.75rem);
  color: var(--lotus-ink-secondary, #4b4252);
}

.cc-band-line-sample {
  width: 1.15rem;
  height: 0;
  border-top: 2.5px solid var(--sample-color);
  flex-shrink: 0;
}

.cc-band-line-sample--dashed {
  border-top-style: dashed;
}

.cc-band-swatch {
  width: 1.15rem;
  height: 0.65rem;
  border-radius: 2px;
  background-color: rgba(107, 0, 128, 0.16);
  border: 1px dashed rgba(107, 0, 128, 0.45);
  flex-shrink: 0;
}

.cc-band-legend-val {
  font-family: var(--lotus-font-mono, ui-monospace, monospace);
  font-weight: var(--lotus-weight-bold, 700);
  font-variant-numeric: tabular-nums;
  color: var(--lotus-ink, #221c25);
}

.cc-band-frame {
  container: cc-band / inline-size;
  width: 100%;
  min-width: 0;
}

.cc-band-svg {
  display: block;
  width: 100%;
  height: auto;
  overflow: visible;
}

.cc-band-svg--wide {
  display: none;
}

@container cc-band (min-width: 30rem) {
  .cc-band-svg--wide {
    display: block;
  }

  .cc-band-svg--narrow {
    display: none;
  }
}

.cc-band-grid line {
  stroke: var(--lotus-border-subtle, #eae4ed);
  stroke-width: 1;
}

.cc-band-area {
  fill: rgba(107, 0, 128, 0.14);
  stroke: rgba(107, 0, 128, 0.35);
  stroke-width: 1;
  stroke-dasharray: 3 3;
}

.cc-band-axis {
  stroke: var(--lotus-border-strong, #beb2c4);
  stroke-width: 1;
}

.cc-band-vline {
  stroke: var(--lotus-ink-muted, #62586a);
  stroke-width: 1.25;
  stroke-dasharray: 4 4;
}

.cc-band-vbadge {
  fill: var(--lotus-surface-subtle, #f6f3f8);
  stroke: var(--lotus-border-strong, #beb2c4);
  stroke-width: 1;
}

.cc-band-vnum {
  fill: var(--lotus-ink, #221c25);
  font-family: var(--lotus-font-mono, ui-monospace, monospace);
  font-size: 9.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.cc-band-ticks text {
  fill: var(--lotus-ink-muted, #62586a);
  font-family: var(--lotus-font-sans, sans-serif);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}

.cc-band-dot {
  stroke: var(--lotus-surface, #ffffff);
  stroke-width: 2;
}

.cc-band-caption {
  font-size: var(--lotus-text-xs, 0.75rem);
  line-height: 1.5;
  color: var(--lotus-ink-muted, #62586a);
}

.cc-mech-strip {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.65rem;
}

@media (max-width: 40rem) {
  .cc-mech-strip {
    grid-template-columns: 1fr;
  }
}

.cc-mech-card {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  padding: 0.75rem 0.9rem;
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
  background: var(--lotus-surface-subtle, #f6f3f8);
}

.cc-mech-label {
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--lotus-ink-secondary, #4b4252);
}

.cc-mech-val {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.35rem;
  font-size: 1.35rem;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  color: var(--lotus-accent-text, #6b0080);
  line-height: 1.15;
}

.cc-mech-sub {
  font-size: 0.72rem;
  font-weight: 700;
  color: var(--lotus-ink-secondary, #4b4252);
  white-space: nowrap;
}

.cc-mech-hint {
  font-size: 0.72rem;
  color: var(--lotus-ink-muted, #62586a);
  line-height: 1.35;
}
</style>
