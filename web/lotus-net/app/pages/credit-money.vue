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
  type AbmChartSeries,
} from "../components/abm/AbmSvgChart.vue";
import YouTubeEmbed from "../components/YouTubeEmbed.vue";
import {
  CREDIT_MONEY_PRESETS,
  DEFAULT_CREDIT_MONEY_PARAMS,
  runCreditMoneySim,
  type AgentStatus,
  type CreditMoneyParams,
  type CreditMoneyPresetId,
  type CreditMoneySnapshot,
  type MayaStatus,
} from "../sim/creditMoneyAbm";
import {
  EMPIRICAL_CREDIT_MONEY_DATASETS,
  type EmpiricalCreditMoneyDataset,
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
  title: () => t("creditMoney.meta.title"),
  meta: [
    {
      name: "description",
      content: () => t("creditMoney.meta.description"),
    },
  ],
});

const INITIAL_MONTHS = 0;
const MAX_MONTHS = 600;
const PLAY_STEP_MONTHS = 1;
const PLAY_BASE_INTERVAL_MS = 420;
const MANUAL_STEP_MONTHS = 6;

const SOURCE_HREF =
  "https://github.com/givelotus/lotus/blob/main/web/lotus-net/app/sim/creditMoneyAbm.ts";

const STATUS_COLORS: Record<AgentStatus, string> = {
  creditor: "#1f513b",
  solvent: "#2a8c67",
  tight: "#d97706",
  underwater: "#b91c1c",
};

const params = ref<CreditMoneyParams>({ ...DEFAULT_CREDIT_MONEY_PARAMS });
const activePreset = ref<CreditMoneyPresetId | "custom">("current_2026");
const currentStep = ref<number>(INITIAL_MONTHS);
const compareLotus = ref<boolean>(true);
const playing = ref<boolean>(false);
const playSpeed = ref<number>(1);
const activeTab = ref<string>("grid");
const selectedAgentId = ref<number>(0);
const shareCopied = ref<boolean>(false);
let shareTimer: ReturnType<typeof setTimeout> | null = null;

function buildShareState(includeMonth = false): AbmShareQuery {
  const isCustom = activePreset.value === "custom";
  return {
    preset: activePreset.value,
    tab: activeTab.value !== "grid" ? activeTab.value : undefined,
    compareLotus: compareLotus.value,
    month: includeMonth && currentStep.value > 0 ? currentStep.value : undefined,
    overrides: isCustom
      ? {
          r: params.value.interestRate,
          g: params.value.growthRate,
          d: params.value.govDeficitRate,
          sb: params.value.bankerSpendBackRate,
          lag: params.value.policyLagMonths,
          ...(params.value.householdCount && params.value.householdCount !== 400
            ? { n: params.value.householdCount }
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

// Deterministic synchronous SSR & initial hydration snapshot.
const snapshot = ref<CreditMoneySnapshot>(
  runCreditMoneySim(DEFAULT_CREDIT_MONEY_PARAMS, INITIAL_MONTHS),
);

let playTimer: ReturnType<typeof setTimeout> | null = null;

function stopPlayback() {
  if (playTimer !== null) {
    clearTimeout(playTimer);
    playTimer = null;
  }
  playing.value = false;
}

function recompute() {
  snapshot.value = runCreditMoneySim(params.value, currentStep.value);
}

const activeEmpiricalDataset = computed<EmpiricalCreditMoneyDataset | null>(
  () => {
    const id = params.value.empiricalDatasetId ?? activePreset.value;
    return EMPIRICAL_CREDIT_MONEY_DATASETS[id] ?? null;
  },
);

function seriesAverage(series: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < series.length; i += 1) {
    sum += series[i] ?? 0;
  }
  return Math.round((sum / Math.max(1, series.length)) * 10) / 10;
}

const displayedInterestRate = computed(() => {
  const ds = activeEmpiricalDataset.value;
  const series = ds?.interestRateMonthly;
  if (!ds || !series?.length) return params.value.interestRate;
  if (currentStep.value > ds.dataMonths) return seriesAverage(series);
  const idx = Math.min(currentStep.value, series.length - 1);
  return series[idx] ?? params.value.interestRate;
});

const displayedGrowthRate = computed(() => {
  const ds = activeEmpiricalDataset.value;
  const series = ds?.gdpGrowthQuarterly;
  if (!ds || !series?.length) return params.value.growthRate;
  if (currentStep.value > ds.dataMonths) return seriesAverage(series);
  const qIdx = Math.min(Math.floor(currentStep.value / 3), series.length - 1);
  return series[qIdx] ?? params.value.growthRate;
});

const displayedDeficitRate = computed(() => {
  const ds = activeEmpiricalDataset.value;
  const series = ds?.deficitPctAnnual;
  if (!ds || !series?.length) return params.value.govDeficitRate;
  if (currentStep.value > ds.dataMonths) return seriesAverage(series);
  const yIdx = Math.min(Math.floor(currentStep.value / 12), series.length - 1);
  return series[yIdx] ?? params.value.govDeficitRate;
});

function updateParam<K extends keyof CreditMoneyParams>(
  key: K,
  value: CreditMoneyParams[K],
) {
  const baseParams: CreditMoneyParams = activeEmpiricalDataset.value
    ? {
        ...params.value,
        interestRate: displayedInterestRate.value,
        growthRate: displayedGrowthRate.value,
        govDeficitRate: displayedDeficitRate.value,
        useHistoricalUsSchedule: false,
        empiricalDatasetId: undefined,
      }
    : { ...params.value };
  params.value = {
    ...baseParams,
    [key]: value,
  };
  activePreset.value = "custom";
  recompute();
  syncAbmUrlBar(buildShareState(false));
}

function toggleLotusMonopoly(enabled: boolean) {
  params.value = {
    ...params.value,
    lotusGenesisMonopoly: enabled,
  };
  recompute();
}

function selectPreset(id: string) {
  if (!(id in CREDIT_MONEY_PRESETS)) return;
  const presetId = id as CreditMoneyPresetId;
  stopPlayback();
  activePreset.value = presetId;
  params.value = {
    ...CREDIT_MONEY_PRESETS[presetId].params,
    householdCount:
      params.value.householdCount ?? DEFAULT_CREDIT_MONEY_PARAMS.householdCount,
  };
  currentStep.value = 0;
  const empiricalDs = EMPIRICAL_CREDIT_MONEY_DATASETS[presetId];
  recompute();
  syncAbmUrlBar(buildShareState(false));
  if (
    empiricalDs &&
    typeof window !== "undefined" &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    playing.value = true;
    scheduleNextTick();
  }
}

function scheduleNextTick() {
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
    const prevStep = currentStep.value;
    const rawNext = Math.min(MAX_MONTHS, prevStep + stepMonths);
    const ds = activeEmpiricalDataset.value;
    // Auto-pause right on the historical endYear (e.g. 1985 / 2020 / 2025) so every
    // real-world replay lands squarely on the exact Sim vs. Actual comparison;
    // pressing Play again continues smoothly into the 50-year projection.
    if (ds && prevStep < ds.dataMonths && rawNext >= ds.dataMonths) {
      currentStep.value = ds.dataMonths;
      recompute();
      stopPlayback();
      return;
    }
    currentStep.value = rawNext;
    recompute();
    if (currentStep.value >= MAX_MONTHS) {
      stopPlayback();
      return;
    }
    scheduleNextTick();
  }, delay);
}

function setPlaySpeed(next: number) {
  playSpeed.value = next;
  if (playing.value && playTimer !== null) {
    clearTimeout(playTimer);
    playTimer = null;
    scheduleNextTick();
  }
}

function togglePlay() {
  if (playing.value) {
    stopPlayback();
    return;
  }
  if (currentStep.value >= MAX_MONTHS) {
    currentStep.value = 0;
    recompute();
  }
  playing.value = true;
  scheduleNextTick();
}

function stepForward() {
  stopPlayback();
  currentStep.value = Math.min(MAX_MONTHS, currentStep.value + MANUAL_STEP_MONTHS);
  recompute();
}

function resetSim() {
  stopPlayback();
  currentStep.value = 0;
  recompute();
}

onMounted(() => {
  let startPaused = false;
  const sp = readAbmQueryParams();
  if (sp) {
    const presetParam = sp.get("preset");
    if (presetParam && presetParam in CREDIT_MONEY_PRESETS) {
      const pid = presetParam as CreditMoneyPresetId;
      activePreset.value = pid;
      params.value = { ...CREDIT_MONEY_PRESETS[pid].params };
    }
    const r = parseQueryNumber(sp, "r", -15, 50);
    const g = parseQueryNumber(sp, "g", -10, 14);
    const d = parseQueryNumber(sp, "d", -15, 50);
    const sb = parseQueryNumber(sp, "sb", 0, 100);
    const lag = parseQueryNumber(sp, "lag", 0, 18);
    const n = parseQueryNumber(sp, "n", 50, 1000);
    if (
      r !== null ||
      g !== null ||
      d !== null ||
      sb !== null ||
      lag !== null ||
      n !== null
    ) {
      params.value = {
        ...params.value,
        ...(r !== null ? { interestRate: r } : {}),
        ...(g !== null ? { growthRate: g } : {}),
        ...(d !== null ? { govDeficitRate: d } : {}),
        ...(sb !== null ? { bankerSpendBackRate: sb } : {}),
        ...(lag !== null ? { policyLagMonths: Math.round(lag) } : {}),
        ...(n !== null ? { householdCount: Math.round(n) } : {}),
        ...(r !== null || g !== null || d !== null || sb !== null || lag !== null
          ? { useHistoricalUsSchedule: false, empiricalDatasetId: undefined }
          : {}),
      };
      if (r !== null || g !== null || d !== null || sb !== null || lag !== null) {
        activePreset.value = "custom";
      }
    }
    const tabParam = sp.get("tab");
    if (tabParam && ["grid", "pie", "choices", "horizon"].includes(tabParam)) {
      activeTab.value = tabParam;
    }
    if (sp.get("compare") === "0") {
      compareLotus.value = false;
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
    scheduleNextTick();
  }
});

onBeforeUnmount(() => {
  stopPlayback();
});

const presets = computed<AbmPreset[]>(() => [
  { id: "current_2026", label: t("creditMoney.presets.current_2026") },
  { id: "banker_100", label: t("creditMoney.presets.banker_100") },
  { id: "volcker_1980", label: t("creditMoney.presets.volcker_1980") },
  { id: "stimulus_2020", label: t("creditMoney.presets.stimulus_2020") },
  { id: "debt_spiral", label: t("creditMoney.presets.debt_spiral") },
]);

const empiricalPresets = computed<AbmPreset[]>(() =>
  Object.values(EMPIRICAL_CREDIT_MONEY_DATASETS).map((ds) => ({
    id: ds.id,
    label: t(`creditMoney.presets.${ds.id}`),
  })),
);

const activePresetLabel = computed(() => {
  const match =
    presets.value.find((p) => p.id === activePreset.value) ??
    empiricalPresets.value.find((p) => p.id === activePreset.value);
  return match ? match.label : t("creditMoney.controls.customPreset");
});

const monthLabel = computed(() => {
  const base = t("creditMoney.controls.monthLabel", {
    month: String(currentStep.value),
    year: (currentStep.value / 12).toFixed(1),
  });
  const ds = activeEmpiricalDataset.value;
  if (ds) {
    const calYear = ds.startYear + Math.floor(currentStep.value / 12);
    const calMonth = String((currentStep.value % 12) + 1).padStart(2, "0");
    return `${calYear}-${calMonth} · ${base}`;
  }
  return base;
});

const latest = computed(() => snapshot.value.latest);

const annualizedInflationPct = computed(() => {
  const m = latest.value.month;
  if (m <= 0 || latest.value.realCostIndex <= 0) return 0;
  return (Math.pow(latest.value.realCostIndex / 100, 12 / m) - 1) * 100;
});

const kpis = computed<AbmKpi[]>(() => {
  const cur = latest.value;
  const cmp = compareLotus.value;
  const infRate = `${annualizedInflationPct.value.toFixed(1)}%/yr`;
  return [
    {
      label: t("creditMoney.kpis.underwaterLabel"),
      value: `${cur.underwaterPct.toFixed(1)}%`,
      delta: cmp
        ? t("creditMoney.kpis.lotusDelta", {
            value: `${cur.lotus.underwaterPct.toFixed(1)}%`,
          })
        : undefined,
      tone:
        cur.underwaterPct >= 50
          ? "danger"
          : cur.underwaterPct >= 30
            ? "warning"
            : "success",
    },
    {
      label: t("creditMoney.kpis.purchasingPowerLabel"),
      value: `${cur.purchasingPower.toFixed(0)}%`,
      delta: (() => {
        const parts: string[] = [infRate];
        const ds = activeEmpiricalDataset.value;
        if (ds?.actualPurchasingPowerMonthly?.length) {
          const pastHistorical = currentStep.value > ds.dataMonths;
          const actPp =
            ds.actualPurchasingPowerMonthly[
              Math.min(currentStep.value, ds.actualPurchasingPowerMonthly.length - 1)
            ];
          if (actPp !== undefined) {
            const label = pastHistorical
              ? `Actual (${ds.endYear})`
              : "Actual";
            parts.push(`${label}: ${actPp.toFixed(0)}%`);
          }
        }
        if (cmp) {
          parts.push(
            t("creditMoney.kpis.lotusDelta", {
              value: `${cur.lotus.purchasingPower.toFixed(0)}%`,
            }),
          );
        }
        return parts.join(" · ");
      })(),
      tone:
        cur.purchasingPower <= 55
          ? "danger"
          : cur.purchasingPower <= 80
            ? "warning"
            : "success",
    },
    {
      label: t("creditMoney.kpis.giniLabel"),
      value: cur.gini.toFixed(2),
      delta: cmp
        ? t("creditMoney.kpis.lotusDelta", {
            value: cur.lotus.gini.toFixed(2),
          })
        : undefined,
      tone:
        cur.gini >= 0.65 ? "danger" : cur.gini >= 0.45 ? "warning" : "success",
    },
    {
      label: t("creditMoney.kpis.longHorizonLabel"),
      value: `${cur.longHorizonPct.toFixed(1)}%`,
      delta: cmp
        ? t("creditMoney.kpis.lotusDelta", {
            value: `${cur.lotus.longHorizonPct.toFixed(1)}%`,
          })
        : undefined,
      tone:
        cur.longHorizonPct >= 50
          ? "success"
          : cur.longHorizonPct >= 25
            ? "warning"
            : "danger",
    },
  ];
});

const tabItems = computed(() => [
  { value: "grid", label: t("creditMoney.tabs.grid") },
  { value: "pie", label: t("creditMoney.tabs.pie") },
  { value: "choices", label: t("creditMoney.tabs.choices") },
  { value: "horizon", label: t("creditMoney.tabs.horizon") },
]);

function statusLabel(status: AgentStatus | MayaStatus): string {
  if (status === "creditor") return t("creditMoney.grid.statusCreditor");
  if (status === "solvent") return t("creditMoney.grid.statusSolvent");
  if (status === "tight") return t("creditMoney.grid.statusTight");
  return t("creditMoney.grid.statusUnderwater");
}

function mayaBadgeVariant(status: AgentStatus | MayaStatus) {
  if (status === "underwater") return "danger" as const;
  if (status === "tight") return "warning" as const;
  return "success" as const;
}

const selectedFiatLedger = computed(() => {
  const agents = snapshot.value.agents;
  const idx =
    selectedAgentId.value >= 0 && selectedAgentId.value < agents.length
      ? selectedAgentId.value
      : 0;
  if (idx === 0) {
    return {
      id: 0,
      isMaya: true,
      cash: snapshot.value.maya.cash,
      debt: snapshot.value.maya.debt,
      netMonthlyInterest: snapshot.value.maya.netMonthlyInterest,
      netWorth: snapshot.value.maya.netWorth,
      status: snapshot.value.maya.status as AgentStatus | MayaStatus,
    };
  }
  const a = agents[idx]!;
  return {
    id: a.id,
    isMaya: false,
    cash: a.cash,
    debt: a.debt,
    netMonthlyInterest: a.netMonthlyInterest,
    netWorth: a.netWorth,
    status: a.status as AgentStatus | MayaStatus,
  };
});

const selectedLotusLedger = computed(() => {
  const agents = snapshot.value.lotusAgents;
  const idx =
    selectedAgentId.value >= 0 && selectedAgentId.value < agents.length
      ? selectedAgentId.value
      : 0;
  if (idx === 0) {
    return {
      id: 0,
      isMaya: true,
      cash: snapshot.value.lotusMaya.cash,
      debt: snapshot.value.lotusMaya.debt,
      netMonthlyInterest: snapshot.value.lotusMaya.netMonthlyInterest,
      netWorth: snapshot.value.lotusMaya.netWorth,
      status: snapshot.value.lotusMaya.status as AgentStatus | MayaStatus,
    };
  }
  const a = agents[idx]!;
  return {
    id: a.id,
    isMaya: false,
    cash: a.cash,
    debt: a.debt,
    netMonthlyInterest: a.netMonthlyInterest,
    netWorth: a.netWorth,
    status: a.status as AgentStatus | MayaStatus,
  };
});

function formatSigned(value: number): string {
  return value >= 0 ? `+${value.toFixed(1)}` : value.toFixed(1);
}

function formatSigned2(value: number): string {
  return value > 0 ? `+${value.toFixed(2)}` : value.toFixed(2);
}

// View 1: 400-household grid + Maya ledger (Credit-Money + paired Lotus)
function buildAgentLegend(
  agents: CreditMoneySnapshot["agents"],
): AbmAgentLegendItem[] {
  const counts: Record<AgentStatus, number> = {
    creditor: 0,
    solvent: 0,
    tight: 0,
    underwater: 0,
  };
  for (const agent of agents) {
    counts[agent.status] += 1;
  }
  return [
    {
      color: STATUS_COLORS.creditor,
      label: t("creditMoney.grid.legendCreditor"),
      count: String(counts.creditor),
    },
    {
      color: STATUS_COLORS.solvent,
      label: t("creditMoney.grid.legendSolvent"),
      count: String(counts.solvent),
    },
    {
      color: STATUS_COLORS.tight,
      label: t("creditMoney.grid.legendTight"),
      count: String(counts.tight),
    },
    {
      color: STATUS_COLORS.underwater,
      label: t("creditMoney.grid.legendUnderwater"),
      count: String(counts.underwater),
    },
  ];
}

const agentCells = computed<AbmAgentCell[]>(() => {
  const maya = snapshot.value.maya;
  return snapshot.value.agents.map((agent) => {
    const isMaya = agent.id === 0;
    const label = isMaya
      ? t("creditMoney.grid.mayaCellLabel", {
          status: statusLabel(maya.status),
          cash: maya.cash.toFixed(1),
          debt: maya.debt.toFixed(1),
          interest: formatSigned2(maya.netMonthlyInterest),
          netWorth: formatSigned(maya.netWorth),
        })
      : t("creditMoney.grid.cellLabel", {
          id: String(agent.id + 1),
          status: statusLabel(agent.status),
          cash: agent.cash.toFixed(1),
          debt: agent.debt.toFixed(1),
          netWorth: formatSigned(agent.netWorth),
        });
    return {
      id: agent.id,
      color: STATUS_COLORS[agent.status],
      label,
      pinned: isMaya,
    };
  });
});

const gridColumns = computed(() => {
  const n = params.value.householdCount ?? 400;
  return Math.max(10, Math.min(40, Math.round(Math.sqrt(n * 1.56))));
});

function clampSocial(value: number, min: number, max: number): number {
  return Math.round(Math.max(min, Math.min(max, value)));
}

function computeSocialScores(m: {
  gini: number;
  underwaterPct: number;
  purchasingPower: number;
  longHorizonPct: number;
  defaultRatePct: number;
}) {
  // Identical formula and identical clamps for both Fiat and Lotus; normalized to 100 at M0
  // (where gini=0, underwaterPct=0, purchasingPower=100, longHorizonPct=100, defaultRatePct=0).
  return {
    crime: clampSocial(100 + m.gini * 45 + m.underwaterPct * 0.55, 50, 200),
    family: clampSocial(
      100 + (m.purchasingPower - 100) * 0.35 - m.underwaterPct * 0.3,
      30,
      130,
    ),
    infant: clampSocial(
      100 +
        (m.purchasingPower - 100) * 0.25 -
        m.defaultRatePct * 0.4 -
        m.underwaterPct * 0.1,
      40,
      125,
    ),
    ecology: clampSocial(
      100 + (m.longHorizonPct - 100) * 0.65 + (m.purchasingPower - 100) * 0.2,
      25,
      130,
    ),
  };
}

const socialHistory = computed(() =>
  snapshot.value.history.map((tick) => ({
    fiat: computeSocialScores({
      gini: tick.gini,
      underwaterPct: tick.underwaterPct,
      purchasingPower: tick.purchasingPower,
      longHorizonPct: tick.longHorizonPct,
      defaultRatePct: tick.defaultRatePct,
    }),
    lotus: computeSocialScores({
      gini: tick.lotus.gini,
      underwaterPct: tick.lotus.underwaterPct,
      purchasingPower: tick.lotus.purchasingPower,
      longHorizonPct: tick.lotus.longHorizonPct,
      defaultRatePct: tick.lotus.defaultRatePct,
    }),
  })),
);

const socialCrimeFamilySeries = computed<AbmChartSeries[]>(() => {
  const rows = socialHistory.value;
  const items: AbmChartSeries[] = [
    {
      id: "social-crime-fiat",
      label: t("creditMoney.social.crimeLabel"),
      color: "#b91c1c",
      values: rows.map((r) => r.fiat.crime),
    },
    {
      id: "social-family-fiat",
      label: t("creditMoney.social.familyLabel"),
      color: "#b45309",
      values: rows.map((r) => r.fiat.family),
    },
  ];
  if (compareLotus.value) {
    items.push(
      {
        id: "social-crime-lotus",
        label: t("creditMoney.social.crimeLotusSeries"),
        color: "#6b0080",
        dashed: true,
        values: rows.map((r) => r.lotus.crime),
      },
      {
        id: "social-family-lotus",
        label: t("creditMoney.social.familyLotusSeries"),
        color: "#1f7a56",
        dashed: true,
        values: rows.map((r) => r.lotus.family),
      },
    );
  }
  return items;
});

const socialHealthEcologySeries = computed<AbmChartSeries[]>(() => {
  const rows = socialHistory.value;
  const items: AbmChartSeries[] = [
    {
      id: "social-infant-fiat",
      label: t("creditMoney.social.infantLabel"),
      color: "#b91c1c",
      values: rows.map((r) => r.fiat.infant),
    },
    {
      id: "social-ecology-fiat",
      label: t("creditMoney.social.ecologyLabel"),
      color: "#475569",
      values: rows.map((r) => r.fiat.ecology),
    },
  ];
  if (compareLotus.value) {
    items.push(
      {
        id: "social-infant-lotus",
        label: t("creditMoney.social.infantLotusSeries"),
        color: "#6b0080",
        dashed: true,
        values: rows.map((r) => r.lotus.infant),
      },
      {
        id: "social-ecology-lotus",
        label: t("creditMoney.social.ecologyLotusSeries"),
        color: "#1f7a56",
        dashed: true,
        values: rows.map((r) => r.lotus.ecology),
      },
    );
  }
  return items;
});

const socialIndicators = computed(() => {
  const cur = latest.value;
  const fiat = computeSocialScores({
    gini: cur.gini,
    underwaterPct: cur.underwaterPct,
    purchasingPower: cur.purchasingPower,
    longHorizonPct: cur.longHorizonPct,
    defaultRatePct: cur.defaultRatePct,
  });
  const lotus = computeSocialScores({
    gini: cur.lotus.gini,
    underwaterPct: cur.lotus.underwaterPct,
    purchasingPower: cur.lotus.purchasingPower,
    longHorizonPct: cur.lotus.longHorizonPct,
    defaultRatePct: cur.lotus.defaultRatePct,
  });
  return [
    { key: "crime", fiat: `${fiat.crime}`, lotus: `${lotus.crime}`, cite: "Fajnzylber et al. (2002, JLE); Kelly (2000, REStat)" },
    { key: "family", fiat: `${fiat.family}`, lotus: `${lotus.family}`, cite: "Dettling & Kearney (2014, JPubE); Schneider (2011, ASR)" },
    { key: "infant", fiat: `${fiat.infant}`, lotus: `${lotus.infant}`, cite: "Pritchett & Summers (1996, JHR); Baird et al. (2011, REStat)" },
    { key: "ecology", fiat: `${fiat.ecology}`, lotus: `${lotus.ecology}`, cite: "Grossman & Krueger (1995, QJE); Fehr & Leibbrandt (2011, JPubE)" },
  ];
});

const agentLegend = computed<AbmAgentLegendItem[]>(() =>
  buildAgentLegend(snapshot.value.agents),
);

const lotusAgentCells = computed<AbmAgentCell[]>(() => {
  const lotusMaya = snapshot.value.lotusMaya;
  return snapshot.value.lotusAgents.map((agent) => {
    const isMaya = agent.id === 0;
    const label = isMaya
      ? t("creditMoney.dual.lotusMayaCellLabel", {
          status: statusLabel(lotusMaya.status),
          cash: lotusMaya.cash.toFixed(1),
          debt: lotusMaya.debt.toFixed(1),
          interest: formatSigned2(lotusMaya.netMonthlyInterest),
          netWorth: formatSigned(lotusMaya.netWorth),
        })
      : t("creditMoney.dual.lotusCellLabel", {
          id: String(agent.id + 1),
          status: statusLabel(agent.status),
          cash: agent.cash.toFixed(1),
          debt: agent.debt.toFixed(1),
          netWorth: formatSigned(agent.netWorth),
        });
    return {
      id: agent.id,
      color: STATUS_COLORS[agent.status],
      label,
      pinned: isMaya,
    };
  });
});

const lotusAgentLegend = computed<AbmAgentLegendItem[]>(() =>
  buildAgentLegend(snapshot.value.lotusAgents),
);

// View 2: Lorenz curve SVG geometry
const LORENZ_W = 420;
const LORENZ_H = 290;
const LORENZ_PAD = { left: 48, right: 20, top: 18, bottom: 42 };
const LORENZ_PLOT_W = LORENZ_W - LORENZ_PAD.left - LORENZ_PAD.right;
const LORENZ_PLOT_H = LORENZ_H - LORENZ_PAD.top - LORENZ_PAD.bottom;
const LORENZ_TICKS = [0, 25, 50, 75, 100];

const round1 = (v: number) => Math.round(v * 10) / 10;

function lorenzX(p: number): number {
  return round1(LORENZ_PAD.left + Math.max(0, Math.min(1, p)) * LORENZ_PLOT_W);
}

function lorenzY(w: number): number {
  return round1(
    LORENZ_PAD.top + (1 - Math.max(0, Math.min(1, w))) * LORENZ_PLOT_H,
  );
}

function buildLorenzPath(points: Array<{ p: number; w: number }>): string {
  return points
    .map(
      (pt, idx) => `${idx === 0 ? "M" : "L"}${lorenzX(pt.p)} ${lorenzY(pt.w)}`,
    )
    .join("");
}

/**
 * Monotone cubic Hermite (Fritsch-Carlson / PCHIP) SVG Bézier interpolation.
 * Passes strictly through every empirical quantile knot while preserving the
 * true convex bow of a Lorenz curve without overshooting [0, 1].
 */
function buildSmoothLorenzPath(points: Array<{ p: number; w: number }>): string {
  const n = points.length;
  if (n < 2) return buildLorenzPath(points);

  const h: number[] = [];
  const d: number[] = [];
  for (let i = 0; i < n - 1; i += 1) {
    const dx = Math.max(1e-6, points[i + 1]!.p - points[i]!.p);
    h.push(dx);
    d.push((points[i + 1]!.w - points[i]!.w) / dx);
  }

  const m = new Array<number>(n).fill(0);
  // Endpoints (one-sided shape-preserving PCHIP slope, clamped to [0, 3*d])
  m[0] =
    n >= 3
      ? Math.max(
          0,
          Math.min(
            3 * d[0]!,
            ((2 * h[0]! + h[1]!) * d[0]! - h[0]! * d[1]!) / (h[0]! + h[1]!),
          ),
        )
      : Math.max(0, d[0]!);
  m[n - 1] =
    n >= 3
      ? Math.max(
          0,
          Math.min(
            3 * d[n - 2]!,
            ((2 * h[n - 2]! + h[n - 3]!) * d[n - 2]! - h[n - 2]! * d[n - 3]!) /
              (h[n - 2]! + h[n - 3]!),
          ),
        )
      : Math.max(0, d[n - 2]!);

  // Interior tangents via weighted harmonic mean (strictly monotone)
  for (let i = 1; i < n - 1; i += 1) {
    if (d[i - 1]! <= 0 || d[i]! <= 0) {
      m[i] = 0;
    } else {
      const w1 = 2 * h[i]! + h[i - 1]!;
      const w2 = h[i]! + 2 * h[i - 1]!;
      m[i] = (w1 + w2) / (w1 / d[i - 1]! + w2 / d[i]!);
    }
  }

  // Fritsch-Carlson monotonicity limiter
  for (let i = 0; i < n - 1; i += 1) {
    if (d[i]! <= 0) {
      m[i] = 0;
      m[i + 1] = 0;
    } else {
      const alpha = m[i]! / d[i]!;
      const beta = m[i + 1]! / d[i]!;
      const norm = Math.hypot(alpha, beta);
      if (norm > 3) {
        const tau = 3 / norm;
        m[i] = tau * alpha * d[i]!;
        m[i + 1] = tau * beta * d[i]!;
      }
    }
  }

  let path = `M${lorenzX(points[0]!.p)} ${lorenzY(points[0]!.w)}`;
  for (let i = 0; i < n - 1; i += 1) {
    const p0 = points[i]!;
    const p1 = points[i + 1]!;
    const dx = h[i]!;
    const c1p = p0.p + dx / 3;
    const c1w = Math.max(p0.w, Math.min(p1.w, p0.w + (m[i]! * dx) / 3));
    const c2p = p1.p - dx / 3;
    const c2w = Math.max(p0.w, Math.min(p1.w, p1.w - (m[i + 1]! * dx) / 3));
    path += `C${lorenzX(c1p)} ${lorenzY(c1w)},${lorenzX(c2p)} ${lorenzY(c2w)},${lorenzX(p1.p)} ${lorenzY(p1.w)}`;
  }
  return path;
}

const creditLorenzPath = computed(() => buildLorenzPath(snapshot.value.lorenz));
const lotusLorenzPath = computed(() =>
  buildLorenzPath(snapshot.value.lotusLorenz),
);
const empiricalLorenzAtStep = computed(() => {
  const ds = activeEmpiricalDataset.value;
  const series = ds?.actualLorenzQuarterly;
  if (!ds || !series?.length) return null;
  const qIdx = Math.min(series.length - 1, Math.floor(currentStep.value / 3));
  const [b50, b90, b99, b999] = series[qIdx]!;
  const year = ds.startYear + Math.floor(qIdx / 4);
  return {
    year,
    b50,
    b90,
    b99,
    b999,
    top10: (100 - b90).toFixed(1),
    top1: (100 - b99).toFixed(1),
    top01: (100 - b999).toFixed(1),
    gini: (ds.lorenzGiniEnd ?? 0.85).toFixed(2),
  };
});

const empiricalLorenzLegend = computed(() => {
  const ds = activeEmpiricalDataset.value;
  const d = empiricalLorenzAtStep.value;
  if (!ds || !d) return "";
  if (ds.id === "us_1995_2025") {
    return t("creditMoney.pie.legendUsActual", { year: String(d.year) });
  }
  return `${ds.countryName} (${ds.lorenzSourceLabel ?? "WID.world"}, ${d.year})`;
});

const empiricalLorenzNote = computed(() => {
  const ds = activeEmpiricalDataset.value;
  const d = empiricalLorenzAtStep.value;
  if (!ds || !d) return "";
  if (ds.id === "us_1995_2025") {
    return t("creditMoney.pie.usActualBenchmark", {
      year: String(d.year),
      top10: d.top10,
      top1: d.top1,
      top01: d.top01,
      gini: d.gini,
    });
  }
  return `${ds.countryName} (${ds.lorenzSourceLabel ?? "WID.world"} ${d.year}): Top 10% ${d.top10}% · Top 1% ${d.top1}% · Top 0.1% ${d.top01}% · Gini ${d.gini}`;
});

const empiricalLorenzKnots = computed(() => {
  const d = empiricalLorenzAtStep.value;
  if (!d) return [];
  return [
    { p: 0.5, w: d.b50 / 100 },
    { p: 0.9, w: d.b90 / 100 },
    { p: 0.99, w: d.b99 / 100 },
  ];
});

const empiricalActualLorenzPath = computed(() => {
  const d = empiricalLorenzAtStep.value;
  if (!d) return "";
  return buildSmoothLorenzPath([
    { p: 0, w: 0 },
    { p: 0.5, w: d.b50 / 100 },
    { p: 0.9, w: d.b90 / 100 },
    { p: 0.99, w: d.b99 / 100 },
    { p: 0.999, w: d.b999 / 100 },
    { p: 1, w: 1 },
  ]);
});
const creditLorenzArea = computed(() => {
  const pts = snapshot.value.lorenz;
  if (pts.length === 0) return "";
  const curve = buildLorenzPath(pts);
  return `${curve}L${lorenzX(0)} ${lorenzY(0)}Z`;
});

const empiricalProjectionMarkers = computed(() => {
  const ds = activeEmpiricalDataset.value;
  if (!ds || currentStep.value <= ds.dataMonths) return [];
  return [{ index: ds.dataMonths, label: `${ds.endYear} →`, color: "#0f766e" }];
});

// Shared time-series X labels
const xLabels = computed(() => {
  const ds = activeEmpiricalDataset.value;
  return snapshot.value.history.map((tick) => {
    if (ds) {
      const y = ds.startYear + Math.floor(tick.month / 12);
      const m = (tick.month % 12) + 1;
      return m === 1 ? String(y) : `${y}-${String(m).padStart(2, "0")}`;
    }
    return tick.month % 12 === 0 ? `Y${tick.month / 12}` : `M${tick.month}`;
  });
});

// View 3: The Two Bad Choices + Policy Lag & CPI Drift (Okabe-Ito colorblind-safe palette + distinct shapes & dash patterns)
const twoBadChoicesSeries = computed<AbmChartSeries[]>(() => {
  const hist = snapshot.value.history;
  const base: AbmChartSeries[] = [
    {
      id: "underwater",
      label: t("creditMoney.choices.seriesUnderwater"),
      color: "#d55e00",
      marker: "square",
      values: hist.map((tick) => tick.underwaterPct),
    },
    {
      id: "purchasing-power",
      label: t("creditMoney.choices.seriesPurchasingPower"),
      color: "#0072b2",
      marker: "circle",
      values: hist.map((tick) => tick.purchasingPower),
    },
  ];
  if (compareLotus.value) {
    base.push(
      {
        id: "lotus-underwater",
        label: t("creditMoney.choices.seriesLotusUnderwater"),
        color: "#009e73",
        dashed: true,
        dashArray: "4 3",
        marker: "triangle",
        values: hist.map((tick) => tick.lotus.underwaterPct),
      },
      {
        id: "lotus-purchasing-power",
        label: t("creditMoney.choices.seriesLotusPurchasingPower"),
        color: "#6b0080",
        dashed: true,
        dashArray: "9 4",
        marker: "diamond",
        values: hist.map((tick) => tick.lotus.purchasingPower),
      },
    );
  }
  const ds = activeEmpiricalDataset.value;
  if (ds?.actualPurchasingPowerMonthly?.length) {
    base.push({
      id: "empirical-actual-pp",
      label:
        ds.id === "us_1995_2025"
          ? t("creditMoney.choices.seriesUsActualPp")
          : `${ds.countryName} Actual (${ds.sourceLabel})`,
      color: "#111827",
      dashed: true,
      dashArray: "2 3.5",
      marker: "ring",
      values: ds.actualPurchasingPowerMonthly.slice(0, hist.length),
    });
  }
  return base;
});

const twoBadChoicesYMax = computed(() => {
  let maxVal = 120;
  for (const s of twoBadChoicesSeries.value) {
    for (const v of s.values) {
      if (Number.isFinite(v) && v > maxVal) maxVal = v;
    }
  }
  return Math.ceil(maxVal / 20) * 20;
});

const cpiDriftSeries = computed<AbmChartSeries[]>(() => {
  const hist = snapshot.value.history;
  const items: AbmChartSeries[] = [
    {
      id: "real-cost",
      label: t("creditMoney.choices.seriesRealCost"),
      color: "#d55e00",
      marker: "square",
      values: hist.map((tick) => tick.realCostIndex),
    },
    {
      id: "reported-cpi",
      label: t("creditMoney.choices.seriesReportedCpi"),
      color: "#0072b2",
      dashed: true,
      dashArray: "8 4",
      marker: "triangle",
      values: hist.map((tick) => tick.cpiReported),
    },
  ];
  const ds = activeEmpiricalDataset.value;
  if (ds?.actualCpiMonthly?.length) {
    items.push({
      id: "empirical-actual-cpi",
      label:
        ds.id === "us_1995_2025"
          ? t("creditMoney.choices.seriesUsActualCpi")
          : `${ds.countryName} Actual CPI (${ds.sourceLabel}, ${ds.startYear}=100)`,
      color: "#111827",
      dashed: true,
      dashArray: "2 3.5",
      marker: "ring",
      values: ds.actualCpiMonthly.slice(0, hist.length),
    });
  }
  return items;
});

const cpiDriftYMin = computed(() => {
  let minVal = 90;
  for (const s of cpiDriftSeries.value) {
    for (const v of s.values) {
      if (Number.isFinite(v) && v < minVal) minVal = v;
    }
  }
  return Math.max(0, Math.floor(minVal / 10) * 10);
});

const cpiGapPct = computed(() => {
  const cur = latest.value;
  if (cur.cpiReported <= 0) return 0;
  return Math.max(0, cur.realCostIndex - cur.cpiReported);
});

// View 4: Surviving Until Friday vs. 7th-Generation Horizon
const horizonSeries = computed<AbmChartSeries[]>(() => {
  const hist = snapshot.value.history;
  const base: AbmChartSeries[] = [
    {
      id: "long-horizon",
      label: t("creditMoney.horizon.seriesLongHorizon"),
      color: "#6b0080",
      values: hist.map((tick) => tick.longHorizonPct),
    },
    {
      id: "short-horizon",
      label: t("creditMoney.horizon.seriesShortHorizon"),
      color: "#b91c1c",
      values: hist.map((tick) => Math.max(0, 100 - tick.longHorizonPct)),
    },
  ];
  if (compareLotus.value) {
    base.push({
      id: "lotus-long-horizon",
      label: t("creditMoney.horizon.seriesLotusLongHorizon"),
      color: "#1f7a56",
      dashed: true,
      values: hist.map((tick) => tick.lotus.longHorizonPct),
    });
  }
  return base;
});
</script>

<template>
  <main id="content" tabindex="-1" class="cm-page">
    <AbmLabShell
      :eyebrow="t('creditMoney.hero.eyebrow')"
      :title="t('creditMoney.hero.title')"
      :lead="t('creditMoney.hero.lead')"
      :challenge-title="t('creditMoney.challenge.title')"
      :challenge-body="t('creditMoney.challenge.body')"
      :month-label="monthLabel"
      :playing="playing"
      :compare-lotus="compareLotus"
      :compare-label="t('creditMoney.controls.compareLotus')"
      :presets="presets"
      :empirical-presets="empiricalPresets"
      :active-preset="activePreset"
      :kpis="kpis"
      :play-label="t('creditMoney.controls.play')"
      :pause-label="t('creditMoney.controls.pause')"
      :step-label="t('creditMoney.controls.step')"
      :reset-label="t('creditMoney.controls.reset')"
      :equations-title="t('creditMoney.equations.title')"
      :equations-intro="t('creditMoney.equations.intro')"
      :equations-code="t('creditMoney.equations.code')"
      :source-href="SOURCE_HREF"
      :source-label="t('creditMoney.equations.sourceLabel')"
      :speed="playSpeed"
      :share-copied="shareCopied"
      @select-preset="selectPreset"
      @toggle-play="togglePlay"
      @step="stepForward"
      @reset="resetSim"
      @update:speed="setPlaySpeed"
      @update:compare-lotus="compareLotus = $event"
      @share="handleShare"
    >
      <template #controls>
        <div class="cm-controls-head">
          <h2 class="cm-controls-title">
            {{ t("creditMoney.controls.slidersHeading") }}
          </h2>
          <p class="cm-controls-scenario">
            {{
              t("creditMoney.controls.presetNote", {
                label: activePresetLabel,
              })
            }}
          </p>
        </div>

        <AbmSlider
          id="cm-interest-rate"
          :model-value="displayedInterestRate"
          :min="-15"
          :max="50"
          :step="0.5"
          :label="t('creditMoney.controls.interestRateLabel')"
          :display-value="displayedInterestRate.toFixed(1)"
          unit="%"
          :hint="t('creditMoney.controls.interestRateHint')"
          @update:model-value="updateParam('interestRate', $event)"
        />

        <AbmSlider
          id="cm-growth-rate"
          :model-value="displayedGrowthRate"
          :min="-10"
          :max="14"
          :step="0.5"
          :label="t('creditMoney.controls.growthRateLabel')"
          :display-value="displayedGrowthRate.toFixed(1)"
          unit="%"
          :hint="t('creditMoney.controls.growthRateHint')"
          @update:model-value="updateParam('growthRate', $event)"
        />

        <AbmSlider
          id="cm-gov-deficit"
          :model-value="displayedDeficitRate"
          :min="-15"
          :max="50"
          :step="1"
          :label="t('creditMoney.controls.govDeficitLabel')"
          :display-value="String(displayedDeficitRate)"
          unit="%"
          :hint="t('creditMoney.controls.govDeficitHint')"
          @update:model-value="updateParam('govDeficitRate', $event)"
        />

        <AbmSlider
          id="cm-banker-spendback"
          :model-value="params.bankerSpendBackRate"
          :min="0"
          :max="100"
          :step="5"
          :label="t('creditMoney.controls.bankerSpendBackLabel')"
          :display-value="String(params.bankerSpendBackRate)"
          unit="%"
          :hint="t('creditMoney.controls.bankerSpendBackHint')"
          @update:model-value="updateParam('bankerSpendBackRate', $event)"
        />

        <AbmSlider
          id="cm-policy-lag"
          :model-value="params.policyLagMonths"
          :min="0"
          :max="18"
          :step="1"
          :label="t('creditMoney.controls.policyLagLabel')"
          :display-value="String(params.policyLagMonths)"
          :unit="t('creditMoney.controls.policyLagUnit')"
          :hint="t('creditMoney.controls.policyLagHint')"
          @update:model-value="updateParam('policyLagMonths', $event)"
        />

        <AbmSlider
          id="cm-household-count"
          :model-value="params.householdCount ?? 400"
          :min="50"
          :max="1000"
          :step="50"
          :label="t('creditMoney.controls.householdsLabel')"
          :display-value="String(params.householdCount ?? 400)"
          :hint="t('creditMoney.controls.householdsHint')"
          @update:model-value="updateParam('householdCount', $event)"
        />

        <div v-if="activeEmpiricalDataset" class="cm-monopoly-toggle">
          <LotusSwitch
            id="cm-lotus-monopoly"
            :model-value="Boolean(params.lotusGenesisMonopoly)"
            :label="t('creditMoney.controls.lotusMonopolyLabel')"
            @update:model-value="toggleLotusMonopoly($event)"
          />
          <span class="cm-monopoly-hint">{{ t('creditMoney.controls.lotusMonopolyHint') }}</span>
        </div>
      </template>

      <template #views>
        <LotusTabs
          v-model="activeTab"
          :items="tabItems"
          :aria-label="t('creditMoney.tabs.ariaLabel')"
        >
          <!-- View 1: People Underwater Grid + Maya Live Mini-Ledger -->
          <template #tab-grid>
            <div class="cm-view">
              <p class="cm-view-intro">{{ t("creditMoney.grid.intro") }}</p>

              <div v-if="compareLotus" class="cm-dual-grids">
                <section class="cm-dual-panel cm-dual-panel--credit">
                  <div class="cm-dual-panel-head">
                    <h3 class="cm-dual-panel-title">
                      {{ t("creditMoney.dual.creditGridHeading", { count: String(params.householdCount ?? 400) }) }}
                    </h3>
                    <LotusBadge
                      :variant="
                        latest.underwaterPct >= 50
                          ? 'danger'
                          : latest.underwaterPct >= 30
                            ? 'warning'
                            : 'success'
                      "
                      size="sm"
                    >
                      {{
                        t("creditMoney.dual.underwaterBadge", {
                          pct: latest.underwaterPct.toFixed(1),
                        })
                      }}
                    </LotusBadge>
                  </div>
                  <AbmAgentGrid
                    :cells="agentCells"
                    :columns="gridColumns"
                    :selected-id="selectedAgentId"
                    :aria-label="t('creditMoney.grid.ariaLabel')"
                    :legend="agentLegend"
                    @select="selectedAgentId = $event"
                  />
                </section>

                <section class="cm-dual-panel cm-dual-panel--lotus">
                  <div class="cm-dual-panel-head">
                    <h3 class="cm-dual-panel-title">
                      {{ t("creditMoney.dual.lotusGridHeading", { count: String(params.householdCount ?? 400) }) }}
                    </h3>
                    <LotusBadge variant="success" size="sm">
                      {{
                        t("creditMoney.dual.underwaterBadge", {
                          pct: latest.lotus.underwaterPct.toFixed(1),
                        })
                      }}
                    </LotusBadge>
                  </div>
                  <AbmAgentGrid
                    :cells="lotusAgentCells"
                    :columns="gridColumns"
                    :selected-id="selectedAgentId"
                    :aria-label="t('creditMoney.dual.lotusGridAriaLabel', { count: String(params.householdCount ?? 400) })"
                    :legend="lotusAgentLegend"
                    @select="selectedAgentId = $event"
                  />
                </section>
              </div>

              <AbmAgentGrid
                v-else
                :cells="agentCells"
                :columns="gridColumns"
                :selected-id="selectedAgentId"
                :aria-label="t('creditMoney.grid.ariaLabel')"
                :legend="agentLegend"
                @select="selectedAgentId = $event"
              />

              <LotusCard
                variant="subtle"
                padding="md"
                as="section"
                class="cm-maya-card"
              >
                <template v-if="compareLotus">
                  <div class="cm-maya-head">
                    <div>
                      <h3 class="cm-maya-title">
                        {{
                          selectedFiatLedger.isMaya
                            ? t("creditMoney.dual.mayaCompareTitle")
                            : t("creditMoney.dual.householdCompareTitle", {
                                id: String(selectedFiatLedger.id + 1),
                              })
                        }}
                      </h3>
                      <p class="cm-maya-sub">
                        {{ t("creditMoney.dual.mayaCompareSubtitle") }}
                      </p>
                    </div>
                    <button
                      v-if="!selectedFiatLedger.isMaya"
                      type="button"
                      class="cm-reset-maya-btn"
                      @click="selectedAgentId = 0"
                    >
                      {{ t("creditMoney.dual.resetToMaya") }}
                    </button>
                  </div>

                  <div class="cm-maya-compare">
                    <div class="cm-maya-col cm-maya-col--credit">
                      <div class="cm-maya-col-head">
                        <h4 class="cm-maya-col-title">
                          {{
                            selectedFiatLedger.isMaya
                              ? t("creditMoney.dual.mayaCreditHeading")
                              : t("creditMoney.dual.householdCreditHeading", {
                                  id: String(selectedFiatLedger.id + 1),
                                })
                          }}
                        </h4>
                        <LotusBadge
                          :variant="mayaBadgeVariant(selectedFiatLedger.status)"
                          size="sm"
                        >
                          {{ statusLabel(selectedFiatLedger.status) }}
                        </LotusBadge>
                      </div>
                      <dl class="cm-maya-grid cm-maya-grid--dual">
                        <div class="cm-maya-stat">
                          <dt>{{ t("creditMoney.grid.mayaCash") }}</dt>
                          <dd>{{ selectedFiatLedger.cash.toFixed(1) }}</dd>
                        </div>
                        <div class="cm-maya-stat">
                          <dt>{{ t("creditMoney.grid.mayaDebt") }}</dt>
                          <dd
                            :class="
                              selectedFiatLedger.debt > 0
                                ? 'cm-val-danger'
                                : 'cm-val-success'
                            "
                          >
                            {{ selectedFiatLedger.debt.toFixed(1) }}
                          </dd>
                        </div>
                        <div class="cm-maya-stat">
                          <dt>{{ t("creditMoney.grid.mayaInterest") }}</dt>
                          <dd
                            :class="
                              selectedFiatLedger.netMonthlyInterest < 0
                                ? 'cm-val-warning'
                                : 'cm-val-success'
                            "
                          >
                            {{ formatSigned2(selectedFiatLedger.netMonthlyInterest) }}
                          </dd>
                        </div>
                        <div class="cm-maya-stat">
                          <dt>{{ t("creditMoney.grid.mayaNetWorth") }}</dt>
                          <dd
                            :class="
                              selectedFiatLedger.netWorth < 0
                                ? 'cm-val-danger'
                                : 'cm-val-success'
                            "
                          >
                            {{ formatSigned(selectedFiatLedger.netWorth) }}
                          </dd>
                        </div>
                      </dl>
                    </div>

                    <div class="cm-maya-col cm-maya-col--lotus">
                      <div class="cm-maya-col-head">
                        <h4 class="cm-maya-col-title">
                          {{
                            selectedLotusLedger.isMaya
                              ? t("creditMoney.dual.mayaLotusHeading")
                              : t("creditMoney.dual.householdLotusHeading", {
                                  id: String(selectedLotusLedger.id + 1),
                                })
                          }}
                        </h4>
                        <LotusBadge
                          :variant="mayaBadgeVariant(selectedLotusLedger.status)"
                          size="sm"
                        >
                          {{ statusLabel(selectedLotusLedger.status) }}
                        </LotusBadge>
                      </div>
                      <dl class="cm-maya-grid cm-maya-grid--dual">
                        <div class="cm-maya-stat">
                          <dt>{{ t("creditMoney.grid.mayaCash") }}</dt>
                          <dd class="cm-val-success">
                            {{ selectedLotusLedger.cash.toFixed(1) }}
                          </dd>
                        </div>
                        <div class="cm-maya-stat">
                          <dt>{{ t("creditMoney.grid.mayaDebt") }}</dt>
                          <dd
                            :class="
                              selectedLotusLedger.debt > 0
                                ? 'cm-val-danger'
                                : 'cm-val-success'
                            "
                          >
                            {{ selectedLotusLedger.debt.toFixed(1) }}
                          </dd>
                        </div>
                        <div class="cm-maya-stat">
                          <dt>{{ t("creditMoney.dual.mayaLotusCapital") }}</dt>
                          <dd
                            :class="
                              selectedLotusLedger.netMonthlyInterest < 0
                                ? 'cm-val-warning'
                                : 'cm-val-success'
                            "
                          >
                            {{ formatSigned2(selectedLotusLedger.netMonthlyInterest) }}
                          </dd>
                        </div>
                        <div class="cm-maya-stat">
                          <dt>{{ t("creditMoney.grid.mayaNetWorth") }}</dt>
                          <dd
                            :class="
                              selectedLotusLedger.netWorth < 0
                                ? 'cm-val-danger'
                                : 'cm-val-success'
                            "
                          >
                            {{ formatSigned(selectedLotusLedger.netWorth) }}
                          </dd>
                        </div>
                      </dl>
                    </div>
                  </div>
                </template>

                <template v-else>
                  <div class="cm-maya-head">
                    <div>
                      <h3 class="cm-maya-title">
                        {{
                          selectedFiatLedger.isMaya
                            ? t("creditMoney.grid.mayaTitle")
                            : t("creditMoney.dual.householdCreditHeading", {
                                id: String(selectedFiatLedger.id + 1),
                              })
                        }}
                      </h3>
                      <p class="cm-maya-sub">
                        {{ t("creditMoney.grid.mayaSubtitle") }}
                      </p>
                    </div>
                    <LotusBadge
                      :variant="mayaBadgeVariant(selectedFiatLedger.status)"
                      size="md"
                    >
                      {{ statusLabel(selectedFiatLedger.status) }}
                    </LotusBadge>
                  </div>

                  <dl class="cm-maya-grid">
                    <div class="cm-maya-stat">
                      <dt>{{ t("creditMoney.grid.mayaCash") }}</dt>
                      <dd>{{ selectedFiatLedger.cash.toFixed(1) }}</dd>
                    </div>
                    <div class="cm-maya-stat">
                      <dt>{{ t("creditMoney.grid.mayaDebt") }}</dt>
                      <dd
                        :class="
                          selectedFiatLedger.debt > 0
                            ? 'cm-val-danger'
                            : 'cm-val-success'
                        "
                      >
                        {{ selectedFiatLedger.debt.toFixed(1) }}
                      </dd>
                    </div>
                    <div class="cm-maya-stat">
                      <dt>{{ t("creditMoney.grid.mayaInterest") }}</dt>
                      <dd
                        :class="
                          selectedFiatLedger.netMonthlyInterest < 0
                            ? 'cm-val-warning'
                            : 'cm-val-success'
                        "
                      >
                        {{ formatSigned2(selectedFiatLedger.netMonthlyInterest) }}
                      </dd>
                    </div>
                    <div class="cm-maya-stat">
                      <dt>{{ t("creditMoney.grid.mayaNetWorth") }}</dt>
                      <dd
                        :class="
                          selectedFiatLedger.netWorth < 0
                            ? 'cm-val-danger'
                            : 'cm-val-success'
                        "
                      >
                        {{ formatSigned(selectedFiatLedger.netWorth) }}
                      </dd>
                    </div>
                  </dl>
                </template>
              </LotusCard>

              <div v-if="compareLotus" class="cm-compare-strip">
                <h3 class="cm-compare-title">
                  {{ t("creditMoney.grid.compareHeading") }}
                </h3>
                <div class="cm-bar-row">
                  <span class="cm-bar-label">{{
                    t("creditMoney.grid.compareCreditLabel")
                  }}</span>
                  <div class="cm-bar-track">
                    <div
                      class="cm-bar-fill cm-bar-fill--danger"
                      :style="{ width: `${Math.min(100, latest.underwaterPct)}%` }"
                    />
                  </div>
                  <span class="cm-bar-val"
                    >{{ latest.underwaterPct.toFixed(1) }}%</span
                  >
                </div>
                <div class="cm-bar-row">
                  <span class="cm-bar-label">{{
                    t("creditMoney.grid.compareLotusLabel")
                  }}</span>
                  <div class="cm-bar-track">
                    <div
                      class="cm-bar-fill cm-bar-fill--success"
                      :style="{
                        width: `${Math.min(100, latest.lotus.underwaterPct)}%`,
                      }"
                    />
                  </div>
                  <span class="cm-bar-val"
                    >{{ latest.lotus.underwaterPct.toFixed(1) }}%</span
                  >
                </div>
                <p class="cm-compare-note">
                  {{ t("creditMoney.grid.compareNote") }}
                </p>
              </div>
            </div>
          </template>

          <!-- View 2: Who Holds the Pie (Lorenz Curve) -->
          <template #tab-pie>
            <div class="cm-view">
              <p class="cm-view-intro">{{ t("creditMoney.pie.intro") }}</p>

              <div class="cm-lorenz-layout">
                <div class="cm-lorenz-card">
                  <div class="cm-lorenz-legend" role="list">
                    <span class="cm-lorenz-leg-item" role="listitem">
                      <span
                        class="cm-line-swatch cm-line-swatch--dashed"
                        style="--sw: #7c7185"
                        aria-hidden="true"
                      />
                      {{ t("creditMoney.pie.legendEquality") }}
                    </span>
                    <span class="cm-lorenz-leg-item" role="listitem">
                      <span
                        class="cm-line-swatch"
                        style="--sw: #b91c1c"
                        aria-hidden="true"
                      />
                      {{ t("creditMoney.pie.legendCredit") }}
                    </span>
                    <span
                      v-if="compareLotus"
                      class="cm-lorenz-leg-item"
                      role="listitem"
                    >
                      <span
                        class="cm-line-swatch"
                        style="--sw: #1f7a56"
                        aria-hidden="true"
                      />
                      {{ t("creditMoney.pie.legendLotus") }}
                    </span>
                    <span
                      v-if="empiricalLorenzAtStep"
                      class="cm-lorenz-leg-item"
                      role="listitem"
                    >
                      <span
                        class="cm-line-swatch cm-line-swatch--dashed"
                        style="--sw: #0f766e"
                        aria-hidden="true"
                      />
                      {{ empiricalLorenzLegend }}
                    </span>
                  </div>

                  <svg
                    class="cm-lorenz-svg"
                    :viewBox="`0 0 ${LORENZ_W} ${LORENZ_H}`"
                    role="img"
                    :aria-label="t('creditMoney.pie.svgAriaLabel')"
                    focusable="false"
                  >
                    <!-- Grid lines -->
                    <g class="cm-lorenz-grid">
                      <line
                        v-for="tick in LORENZ_TICKS"
                        :key="`ly-${tick}`"
                        :x1="LORENZ_PAD.left"
                        :x2="LORENZ_W - LORENZ_PAD.right"
                        :y1="lorenzY(tick / 100)"
                        :y2="lorenzY(tick / 100)"
                      />
                      <line
                        v-for="tick in LORENZ_TICKS"
                        :key="`lx-${tick}`"
                        :x1="lorenzX(tick / 100)"
                        :x2="lorenzX(tick / 100)"
                        :y1="LORENZ_PAD.top"
                        :y2="LORENZ_H - LORENZ_PAD.bottom"
                      />
                    </g>

                    <!-- Shaded Gini area -->
                    <path
                      v-if="creditLorenzArea"
                      :d="creditLorenzArea"
                      fill="rgba(185, 28, 28, 0.12)"
                    />

                    <!-- Perfect equality diagonal -->
                    <line
                      :x1="lorenzX(0)"
                      :y1="lorenzY(0)"
                      :x2="lorenzX(1)"
                      :y2="lorenzY(1)"
                      stroke="#7c7185"
                      stroke-width="1.5"
                      stroke-dasharray="5 5"
                    />

                    <!-- Lotus Lorenz curve overlay -->
                    <path
                      v-if="compareLotus"
                      :d="lotusLorenzPath"
                      fill="none"
                      stroke="#1f7a56"
                      stroke-width="2.5"
                      stroke-linejoin="round"
                    />

                    <!-- Credit-Money Lorenz curve -->
                    <path
                      :d="creditLorenzPath"
                      fill="none"
                      stroke="#b91c1c"
                      stroke-width="2.75"
                      stroke-linejoin="round"
                    />

                    <!-- Actual empirical Lorenz curve overlay (monotone cubic Bézier through published quantile knots) -->
                    <path
                      v-if="empiricalActualLorenzPath"
                      :d="empiricalActualLorenzPath"
                      fill="none"
                      stroke="#0f766e"
                      stroke-width="2.5"
                      stroke-dasharray="6 4"
                      stroke-linejoin="round"
                    />
                    <g v-if="empiricalLorenzKnots.length > 0" aria-hidden="true">
                      <circle
                        v-for="knot in empiricalLorenzKnots"
                        :key="`knot-${knot.p}`"
                        :cx="lorenzX(knot.p)"
                        :cy="lorenzY(knot.w)"
                        r="3"
                        fill="#ffffff"
                        stroke="#0f766e"
                        stroke-width="2"
                      />
                    </g>

                    <!-- Axes & Tick Labels -->
                    <g class="cm-lorenz-ticks">
                      <text
                        v-for="tick in LORENZ_TICKS"
                        :key="`ty-${tick}`"
                        :x="LORENZ_PAD.left - 8"
                        :y="lorenzY(tick / 100) + 4"
                        text-anchor="end"
                      >
                        {{ tick }}%
                      </text>
                      <text
                        v-for="tick in LORENZ_TICKS"
                        :key="`tx-${tick}`"
                        :x="lorenzX(tick / 100)"
                        :y="LORENZ_H - LORENZ_PAD.bottom + 16"
                        text-anchor="middle"
                      >
                        {{ tick }}%
                      </text>
                      <text
                        class="cm-lorenz-axis-title"
                        :x="LORENZ_PAD.left + LORENZ_PLOT_W / 2"
                        :y="LORENZ_H - 6"
                        text-anchor="middle"
                      >
                        {{ t("creditMoney.pie.axisX") }}
                      </text>
                      <text
                        class="cm-lorenz-axis-title"
                        :x="14"
                        :y="LORENZ_PAD.top + LORENZ_PLOT_H / 2"
                        text-anchor="middle"
                        :transform="`rotate(-90 14 ${LORENZ_PAD.top + LORENZ_PLOT_H / 2})`"
                      >
                        {{ t("creditMoney.pie.axisY") }}
                      </text>
                    </g>
                  </svg>
                </div>

                <div class="cm-pie-stats">
                  <div class="cm-stat-box cm-stat-box--danger">
                    <span class="cm-stat-label">{{
                      t("creditMoney.pie.top10Label")
                    }}</span>
                    <span class="cm-stat-val"
                      >{{ latest.top10SharePct.toFixed(1) }}%</span
                    >
                    <span v-if="compareLotus" class="cm-stat-sub">
                      {{ t("creditMoney.kpis.lotusDelta", { value: `${latest.lotus.top10SharePct.toFixed(1)}%` }) }}
                    </span>
                  </div>
                  <div class="cm-stat-box cm-stat-box--danger">
                    <span class="cm-stat-label">{{
                      t("creditMoney.pie.top1Label")
                    }}</span>
                    <span class="cm-stat-val"
                      >{{ latest.top1SharePct.toFixed(1) }}%</span
                    >
                    <span v-if="compareLotus" class="cm-stat-sub">
                      {{ t("creditMoney.kpis.lotusDelta", { value: `${latest.lotus.top1SharePct.toFixed(1)}%` }) }}
                    </span>
                  </div>
                  <div class="cm-stat-box cm-stat-box--danger">
                    <span class="cm-stat-label">{{
                      t("creditMoney.pie.top01Label")
                    }}</span>
                    <span class="cm-stat-val"
                      >{{ latest.top01SharePct.toFixed(1) }}%</span
                    >
                    <span v-if="compareLotus" class="cm-stat-sub">
                      {{ t("creditMoney.kpis.lotusDelta", { value: `${latest.lotus.top01SharePct.toFixed(1)}%` }) }}
                    </span>
                  </div>
                  <div class="cm-stat-box">
                    <span class="cm-stat-label">{{
                      t("creditMoney.pie.bottom60Label")
                    }}</span>
                    <span class="cm-stat-val"
                      >{{ latest.bottom60SharePct.toFixed(1) }}%</span
                    >
                  </div>
                  <div class="cm-stat-box">
                    <span class="cm-stat-label">{{
                      t("creditMoney.pie.giniLabel")
                    }}</span>
                    <span class="cm-stat-val">{{ latest.gini.toFixed(2) }}</span>
                  </div>
                  <div
                    v-if="compareLotus"
                    class="cm-stat-box cm-stat-box--success"
                  >
                    <span class="cm-stat-label">{{
                      t("creditMoney.pie.lotusGiniLabel")
                    }}</span>
                    <span class="cm-stat-val">{{
                      latest.lotus.gini.toFixed(2)
                    }}</span>
                  </div>
                </div>
              </div>

              <p v-if="empiricalLorenzAtStep" class="cm-empirical-note">
                {{ empiricalLorenzNote }}
              </p>

              <p class="cm-view-note">{{ t("creditMoney.pie.explainer") }}</p>
            </div>
          </template>

          <!-- View 3: The Two Bad Choices + Policy Lag & CPI Drift -->
          <template #tab-choices>
            <div class="cm-view">
              <p class="cm-view-intro">{{ t("creditMoney.choices.intro") }}</p>

              <div class="cm-chart-block">
                <h3 class="cm-chart-title">
                  {{ t("creditMoney.choices.primaryTitle") }}
                </h3>
                <AbmSvgChart
                  :series="twoBadChoicesSeries"
                  :x-labels="xLabels"
                  :v-markers="empiricalProjectionMarkers"
                  :y-min="0"
                  :y-max="twoBadChoicesYMax"
                  y-suffix="%"
                  :aria-label="t('creditMoney.choices.primaryAriaLabel')"
                  :caption="t('creditMoney.choices.primaryCaption')"
                />
              </div>

              <div class="cm-chart-block">
                <h3 class="cm-chart-title">
                  {{ t("creditMoney.choices.lagTitle") }}
                </h3>
                <AbmSvgChart
                  :series="cpiDriftSeries"
                  :x-labels="xLabels"
                  :v-markers="empiricalProjectionMarkers"
                  :y-min="cpiDriftYMin"
                  :aria-label="t('creditMoney.choices.lagAriaLabel')"
                  :caption="t('creditMoney.choices.lagCaption')"
                />

                <div class="cm-mini-metrics">
                  <div class="cm-stat-box">
                    <span class="cm-stat-label">{{
                      t("creditMoney.choices.cycleAmpLabel")
                    }}</span>
                    <span class="cm-stat-val"
                      >{{ latest.cycleAmplitude.toFixed(1) }}%</span
                    >
                  </div>
                  <div
                    v-if="compareLotus"
                    class="cm-stat-box cm-stat-box--success"
                  >
                    <span class="cm-stat-label">{{
                      t("creditMoney.choices.lotusCycleAmpLabel")
                    }}</span>
                    <span class="cm-stat-val"
                      >{{ latest.lotus.cycleAmplitude.toFixed(1) }}%</span
                    >
                  </div>
                  <div class="cm-stat-box cm-stat-box--warning">
                    <span class="cm-stat-label">{{
                      t("creditMoney.choices.cpiGapLabel")
                    }}</span>
                    <span class="cm-stat-val"
                      >+{{ cpiGapPct.toFixed(1) }} pts</span
                    >
                  </div>
                </div>
              </div>
            </div>
          </template>

          <!-- View 4: Surviving Until Friday vs. 7th-Generation Horizon -->
          <template #tab-horizon>
            <div class="cm-view">
              <p class="cm-view-intro">{{ t("creditMoney.horizon.intro") }}</p>

              <AbmSvgChart
                :series="horizonSeries"
                :x-labels="xLabels"
                :y-min="0"
                :y-max="100"
                y-suffix="%"
                :aria-label="t('creditMoney.horizon.ariaLabel')"
                :caption="t('creditMoney.horizon.caption')"
              />

              <div class="cm-compare-strip">
                <div class="cm-bar-row">
                  <span class="cm-bar-label">{{
                    t("creditMoney.horizon.creditShareLabel")
                  }}</span>
                  <div class="cm-bar-track">
                    <div
                      class="cm-bar-fill cm-bar-fill--accent"
                      :style="{
                        width: `${Math.min(100, latest.longHorizonPct)}%`,
                      }"
                    />
                  </div>
                  <span class="cm-bar-val"
                    >{{ latest.longHorizonPct.toFixed(1) }}%</span
                  >
                </div>
                <div v-if="compareLotus" class="cm-bar-row">
                  <span class="cm-bar-label">{{
                    t("creditMoney.horizon.lotusShareLabel")
                  }}</span>
                  <div class="cm-bar-track">
                    <div
                      class="cm-bar-fill cm-bar-fill--success"
                      :style="{
                        width: `${Math.min(100, latest.lotus.longHorizonPct)}%`,
                      }"
                    />
                  </div>
                  <span class="cm-bar-val"
                    >{{ latest.lotus.longHorizonPct.toFixed(1) }}%</span
                  >
                </div>
              </div>

              <section class="cm-social-panel">
                <h3 class="cm-chart-title">{{ t("creditMoney.social.heading") }}</h3>
                <p class="cm-view-note">{{ t("creditMoney.social.intro") }}</p>
                <div class="cm-social-grid">
                  <div v-for="item in socialIndicators" :key="item.key" class="cm-social-card">
                    <span class="cm-stat-label">{{ t(`creditMoney.social.${item.key}Label`) }}</span>
                    <div class="cm-social-vals">
                      <span class="cm-social-fiat">{{ item.fiat }}</span>
                      <span v-if="compareLotus" class="cm-social-lotus">{{ t("creditMoney.kpis.lotusDelta", { value: item.lotus }) }}</span>
                    </div>
                    <span class="cm-social-cite">{{ item.cite }}</span>
                  </div>
                </div>
                <div class="cm-social-charts">
                  <AbmSvgChart
                    :series="socialCrimeFamilySeries"
                    :x-labels="xLabels"
                    :y-min="30"
                    :aria-label="t('creditMoney.social.crimeFamilyAria')"
                    :caption="t('creditMoney.social.crimeFamilyCaption')"
                  />
                  <AbmSvgChart
                    :series="socialHealthEcologySeries"
                    :x-labels="xLabels"
                    :y-min="25"
                    :aria-label="t('creditMoney.social.healthEcologyAria')"
                    :caption="t('creditMoney.social.healthEcologyCaption')"
                  />
                </div>
              </section>

              <p class="cm-view-note">{{ t("creditMoney.horizon.takeaway") }}</p>
            </div>
          </template>
        </LotusTabs>
      </template>

      <template #after>
        <!-- Narrative 1: Discretionary Rate Cuts & CPI Adjustments -->
        <LotusCard variant="default" padding="lg" as="section" class="cm-prose">
          <h2>{{ t("creditMoney.after.cyclesHeading") }}</h2>
          <p>{{ t("creditMoney.after.cyclesP1") }}</p>
          <p>{{ t("creditMoney.after.cyclesP2") }}</p>
          <p>{{ t("creditMoney.after.cyclesP3") }}</p>

          <aside class="cm-citations" :aria-label="t('creditMoney.after.cyclesSourcesLabel')">
            <p class="cm-citations-title">{{ t("creditMoney.after.cyclesSourcesLabel") }}</p>
            <ol class="cm-citations-list">
              <li>
                <a href="https://www.jstor.org/stable/1828534" target="_blank" rel="noopener noreferrer">
                  Friedman, M. (1961), "The Lag in Effect of Monetary Policy," <em>Journal of Political Economy</em>, 69(5), 447–466
                </a>;
                <a href="https://www.jstor.org/stable/1831652" target="_blank" rel="noopener noreferrer">
                  Friedman, M. (1968), "The Role of Monetary Policy," <em>American Economic Review</em>, 58(1), 1–17
                </a>.
              </li>
              <li>
                <a href="https://www.ijcb.org/journal/ijcb13q4a2.htm" target="_blank" rel="noopener noreferrer">
                  Havránek, T. &amp; Rusnák, M. (2013), "Transmission Lags of Monetary Policy: A Meta-Analysis," <em>International Journal of Central Banking</em>, 9(4), 39–75
                </a>.
              </li>
              <li>
                <a href="https://www.bls.gov/opub/hom/cpi/" target="_blank" rel="noopener noreferrer">
                  U.S. Bureau of Labor Statistics, <em>Consumer Price Index: Handbook of Methods</em>
                </a>
                (geometric-mean substitution, expenditure weight updates, and hedonic quality adjustments).
              </li>
              <li>
                <a href="https://www.ssa.gov/history/reports/boskinrpt.html" target="_blank" rel="noopener noreferrer">
                  Boskin Commission (1996), <em>Toward a More Accurate Measure of the Cost of Living</em>, Final Report to the U.S. Senate Finance Committee
                </a>.
              </li>
              <li>
                <a href="https://www.nber.org/papers/w32163" target="_blank" rel="noopener noreferrer">
                  Bolhuis, M., Cramer, J. N. L., &amp; Summers, L. H. (2024), "The Cost of Money is Part of the Cost of Living: New Evidence on the Consumer Sentiment Anomaly," NBER Working Paper 32163
                </a>.
              </li>
            </ol>
          </aside>
        </LotusCard>

        <!-- Narrative 2: What Healthy Money Needs + Honest Limitations + Cross-links -->
        <LotusCard variant="default" padding="lg" as="section" class="cm-prose">
          <h2>{{ t("creditMoney.after.healthyHeading") }}</h2>
          <p>{{ t("creditMoney.after.healthyLead") }}</p>

          <div class="cm-rules-grid">
            <div class="cm-rule-card">
              <h3>{{ t("creditMoney.after.rule1Title") }}</h3>
              <p>{{ t("creditMoney.after.rule1Body") }}</p>
            </div>
            <div class="cm-rule-card">
              <h3>{{ t("creditMoney.after.rule2Title") }}</h3>
              <p>{{ t("creditMoney.after.rule2Body") }}</p>
            </div>
            <div class="cm-rule-card">
              <h3>{{ t("creditMoney.after.rule3Title") }}</h3>
              <p>{{ t("creditMoney.after.rule3Body") }}</p>
            </div>
          </div>

          <p class="cm-lotus-bridge">{{ t("creditMoney.after.lotusNote") }}</p>

          <div class="cm-limits-box">
            <h3>{{ t("creditMoney.after.limitsHeading") }}</h3>
            <p>{{ t("creditMoney.after.limitsBody") }}</p>
          </div>

          <div class="cm-cta-band">
            <h3 class="cm-cta-heading">
              {{ t("creditMoney.after.ctaHeading") }}
            </h3>
            <div class="cm-cta-actions">
              <NuxtLink :to="lp('/bitcoin-economics/')" class="cm-cta-primary">
                {{ t("creditMoney.after.ctaBitcoin") }}
              </NuxtLink>
              <NuxtLink :to="lp('/economic-rapture/')" class="cm-cta-secondary">
                {{ t("creditMoney.after.ctaRapture") }}
              </NuxtLink>
              <NuxtLink :to="lp('/get-started/')" class="cm-cta-secondary">
                {{ t("creditMoney.after.ctaGetStarted") }}
              </NuxtLink>
            </div>
          </div>
        </LotusCard>

        <!-- Further Watching: Modern Credit-Money Lecture -->
        <LotusCard
          id="further-watching"
          variant="default"
          padding="lg"
          as="section"
          class="cm-prose cm-video-card"
        >
          <p class="cm-video-eyebrow">{{ t("creditMoney.video.eyebrow") }}</p>
          <h2>{{ t("creditMoney.video.heading") }}</h2>
          <p>{{ t("creditMoney.video.intro") }}</p>
          <YouTubeEmbed
            video-id="E5JTn7GS4oA"
            :title="t('creditMoney.video.title')"
            channel="St. Francis College"
            thumbnail="/images/videos/E5JTn7GS4oA.jpg"
            :play-label="t('video.playLabel', { title: t('creditMoney.video.title') })"
            :watch-external-label="t('video.watchExternal')"
            :privacy-note="t('video.privacyNote')"
          />
        </LotusCard>

        <!-- Narrative 3: Verified Peer-Reviewed References -->
        <LotusCard variant="subtle" padding="lg" as="section" class="cm-prose">
          <h2>{{ t("creditMoney.after.refsHeading") }}</h2>
          <ol class="cm-refs-list">
            <li>
              <a
                href="https://www.bankofengland.co.uk/quarterly-bulletin/2014/q1/money-creation-in-the-modern-economy"
                target="_blank"
                rel="noopener noreferrer"
              >{{ t("creditMoney.after.ref1") }}</a>
            </li>
            <li>
              <a
                href="https://doi.org/10.1103/RevModPhys.81.1703"
                target="_blank"
                rel="noopener noreferrer"
              >{{ t("creditMoney.after.ref2") }}</a>
            </li>
            <li>
              <a
                href="https://www.levyinstitute.org/pubs/wp74.pdf"
                target="_blank"
                rel="noopener noreferrer"
              >{{ t("creditMoney.after.ref3") }}</a>
            </li>
            <li>
              <a
                href="https://doi.org/10.1086/258537"
                target="_blank"
                rel="noopener noreferrer"
              >{{ t("creditMoney.after.ref4") }}</a>
            </li>
            <li>
              <a
                href="https://doi.org/10.1086/260580"
                target="_blank"
                rel="noopener noreferrer"
              >{{ t("creditMoney.after.ref5") }}</a>
            </li>
            <li>
              <a
                href="https://www.nobelprize.org/prizes/economic-sciences/1974/hayek/lecture/"
                target="_blank"
                rel="noopener noreferrer"
              >{{ t("creditMoney.after.ref6") }}</a>
              (<a
                href="https://www.ssa.gov/history/reports/boskinrpt.html"
                target="_blank"
                rel="noopener noreferrer"
              >SSA</a>)
            </li>
          </ol>
        </LotusCard>
      </template>
    </AbmLabShell>
  </main>
</template>

<style scoped>
.cm-page {
  outline: none;
}

.cm-video-eyebrow {
  margin: 0 0 0.35rem;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 0.78rem;
  font-weight: 800;
  color: var(--purple);
}

.cm-video-card :deep(.yt-embed) {
  margin-top: 0.75rem;
}

.cm-controls-head {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  padding-bottom: var(--lotus-space-2, 0.5rem);
  border-bottom: 1px solid var(--lotus-border-subtle, #eae4ed);
}

.cm-controls-title {
  margin: 0;
  font-size: var(--lotus-text-base, 1rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-ink, #221c25);
}

.cm-controls-scenario {
  margin: 0;
  font-size: var(--lotus-text-xs, 0.75rem);
  color: var(--lotus-ink-muted, #62586a);
}

.cm-view {
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-4, 1rem);
  min-width: 0;
}

.cm-view-intro,
.cm-view-note {
  margin: 0;
  font-size: var(--lotus-text-sm, 0.875rem);
  line-height: 1.6;
  color: var(--lotus-ink-secondary, #4b4252);
}

.cm-view-note {
  padding: var(--lotus-space-3, 0.75rem) var(--lotus-space-4, 1rem);
  border-radius: var(--lotus-radius-md, 0.625rem);
  background-color: var(--lotus-surface-subtle, #f6f3f8);
  border: 1px solid var(--lotus-border-subtle, #eae4ed);
}

.cm-empirical-note {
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

.cm-dual-grids {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--lotus-space-4, 1rem);
  min-width: 0;
}

@media (min-width: 64rem) {
  .cm-dual-grids {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.cm-dual-panel {
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-2, 0.5rem);
  padding: var(--lotus-space-3, 0.75rem);
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
  background-color: var(--lotus-surface, #ffffff);
  min-width: 0;
}

.cm-dual-panel--credit {
  border-top: 3px solid #b91c1c;
}

.cm-dual-panel--lotus {
  border-top: 3px solid #1f7a56;
}

.cm-dual-panel-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--lotus-space-2, 0.5rem);
  min-width: 0;
}

.cm-dual-panel-title {
  margin: 0;
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-ink, #221c25);
}

.cm-maya-card {
  border-left: 4px solid var(--lotus-accent, #6b0080);
}

.cm-maya-compare {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--lotus-space-3, 0.75rem);
  min-width: 0;
}

@media (min-width: 48rem) {
  .cm-maya-compare {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.cm-maya-col {
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-2, 0.5rem);
  padding: var(--lotus-space-3, 0.75rem);
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid var(--lotus-border-subtle, #eae4ed);
  background-color: var(--lotus-surface, #ffffff);
  min-width: 0;
}

.cm-maya-col--credit {
  border-top: 3px solid #b91c1c;
}

.cm-maya-col--lotus {
  border-top: 3px solid #1f7a56;
}

.cm-maya-col-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--lotus-space-2, 0.5rem);
}

.cm-maya-col-title {
  margin: 0;
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-ink, #221c25);
}

.cm-maya-grid.cm-maya-grid--dual {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.cm-maya-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--lotus-space-2, 0.5rem);
  margin-bottom: var(--lotus-space-3, 0.75rem);
}

.cm-reset-maya-btn {
  padding: 0.3rem 0.7rem;
  border-radius: 999px;
  border: 1px solid var(--lotus-border-subtle, #e2dce8);
  background: var(--lotus-surface-elevated, #fff);
  color: var(--lotus-accent, #6b0080);
  font-size: 0.78rem;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.cm-reset-maya-btn:hover {
  background: rgba(107, 0, 128, 0.06);
}

.cm-maya-title {
  margin: 0;
  font-size: var(--lotus-text-base, 1rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-ink, #221c25);
}

.cm-maya-sub {
  margin: 0.2rem 0 0;
  font-size: var(--lotus-text-xs, 0.75rem);
  color: var(--lotus-ink-muted, #62586a);
}

.cm-maya-grid {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(8.5rem, 1fr));
  gap: var(--lotus-space-3, 0.75rem);
}

.cm-maya-stat {
  padding: var(--lotus-space-2, 0.5rem) var(--lotus-space-3, 0.75rem);
  border-radius: var(--lotus-radius-sm, 0.375rem);
  background-color: var(--lotus-surface, #ffffff);
  border: 1px solid var(--lotus-border-subtle, #eae4ed);
}

.cm-maya-stat dt {
  font-size: var(--lotus-text-xs, 0.75rem);
  color: var(--lotus-ink-muted, #62586a);
  margin-bottom: 0.2rem;
}

.cm-maya-stat dd {
  margin: 0;
  font-family: var(--lotus-font-mono, ui-monospace, monospace);
  font-size: var(--lotus-text-lg, 1.125rem);
  font-weight: var(--lotus-weight-bold, 700);
  font-variant-numeric: tabular-nums;
  color: var(--lotus-ink, #221c25);
}

.cm-val-danger {
  color: var(--lotus-danger-text, #991b1b) !important;
}

.cm-val-warning {
  color: var(--lotus-warning-text, #92400e) !important;
}

.cm-val-success {
  color: var(--lotus-success-text, #1f513b) !important;
}

.cm-compare-strip {
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-2, 0.5rem);
  padding: var(--lotus-space-3, 0.75rem) var(--lotus-space-4, 1rem);
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
  background-color: var(--lotus-surface-subtle, #f6f3f8);
}

.cm-compare-title {
  margin: 0 0 0.25rem;
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-ink, #221c25);
}

.cm-compare-note {
  margin: 0.25rem 0 0;
  font-size: var(--lotus-text-xs, 0.75rem);
  color: var(--lotus-ink-muted, #62586a);
}

.cm-bar-row {
  display: grid;
  grid-template-columns: minmax(8.5rem, 12rem) minmax(0, 1fr) 3.75rem;
  align-items: center;
  gap: var(--lotus-space-3, 0.75rem);
}

.cm-bar-label {
  font-size: var(--lotus-text-xs, 0.75rem);
  font-weight: var(--lotus-weight-semibold, 600);
  color: var(--lotus-ink-secondary, #4b4252);
}

.cm-bar-track {
  height: 0.7rem;
  border-radius: 9999px;
  background-color: var(--lotus-surface, #ffffff);
  border: 1px solid var(--lotus-border, #ddd5e0);
  overflow: hidden;
}

.cm-bar-fill {
  height: 100%;
  border-radius: 9999px;
  transition: width 180ms ease;
}

.cm-bar-fill--danger {
  background-color: #b91c1c;
}

.cm-bar-fill--success {
  background-color: #1f7a56;
}

.cm-bar-fill--accent {
  background-color: #6b0080;
}

.cm-bar-val {
  text-align: right;
  font-family: var(--lotus-font-mono, ui-monospace, monospace);
  font-size: var(--lotus-text-xs, 0.75rem);
  font-weight: var(--lotus-weight-bold, 700);
  font-variant-numeric: tabular-nums;
  color: var(--lotus-ink, #221c25);
}

/* Lorenz curve */
.cm-lorenz-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--lotus-space-4, 1rem);
  align-items: start;
}

@media (min-width: 48rem) {
  .cm-lorenz-layout {
    grid-template-columns: minmax(0, 1.5fr) minmax(11rem, 1fr);
  }
}

.cm-lorenz-card {
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-2, 0.5rem);
  padding: var(--lotus-space-3, 0.75rem);
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid var(--lotus-border-subtle, #eae4ed);
  background-color: var(--lotus-surface-subtle, #f6f3f8);
}

.cm-lorenz-legend {
  display: flex;
  flex-wrap: wrap;
  gap: var(--lotus-space-2, 0.5rem) var(--lotus-space-4, 1rem);
}

.cm-lorenz-leg-item {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  font-size: var(--lotus-text-xs, 0.75rem);
  color: var(--lotus-ink-secondary, #4b4252);
}

.cm-line-swatch {
  width: 1.1rem;
  height: 0;
  border-top: 2.5px solid var(--sw);
  flex-shrink: 0;
}

.cm-line-swatch--dashed {
  border-top-style: dashed;
}

.cm-lorenz-svg {
  display: block;
  width: 100%;
  height: auto;
}

.cm-lorenz-grid line {
  stroke: var(--lotus-border-subtle, #e2d9e6);
  stroke-width: 1;
}

.cm-lorenz-ticks text {
  fill: var(--lotus-ink-muted, #62586a);
  font-family: var(--lotus-font-sans, sans-serif);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
}

.cm-lorenz-axis-title {
  font-weight: 600;
  fill: var(--lotus-ink-secondary, #4b4252) !important;
}

.cm-pie-stats,
.cm-mini-metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr));
  gap: var(--lotus-space-3, 0.75rem);
}

.cm-stat-box {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  padding: var(--lotus-space-3, 0.75rem);
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
  background-color: var(--lotus-surface, #ffffff);
}

.cm-stat-box--danger {
  border-color: var(--lotus-danger-border, #fca5a5);
  background-color: var(--lotus-danger-bg, #fee2e2);
}

.cm-stat-box--success {
  border-color: var(--lotus-success-border, #b7dbc9);
  background-color: var(--lotus-success-bg, #eaf4ef);
}

.cm-stat-box--warning {
  border-color: var(--lotus-warning-border, #f59e0b);
  background-color: var(--lotus-warning-bg, #fef3c7);
}

.cm-stat-label {
  font-size: var(--lotus-text-xs, 0.75rem);
  font-weight: var(--lotus-weight-semibold, 600);
  color: var(--lotus-ink-muted, #62586a);
}

.cm-stat-val {
  font-family: var(--lotus-font-mono, ui-monospace, monospace);
  font-size: var(--lotus-text-lg, 1.125rem);
  font-weight: var(--lotus-weight-bold, 700);
  font-variant-numeric: tabular-nums;
  color: var(--lotus-ink, #221c25);
}

.cm-stat-sub {
  font-family: var(--lotus-font-mono, ui-monospace, monospace);
  font-size: var(--lotus-text-xs, 0.72rem);
  font-weight: var(--lotus-weight-semibold, 600);
  color: var(--lotus-success-text, #166534);
  font-variant-numeric: tabular-nums;
}

.cm-chart-block {
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-3, 0.75rem);
  padding-top: var(--lotus-space-2, 0.5rem);
}

.cm-chart-block + .cm-chart-block {
  border-top: 1px solid var(--lotus-border-subtle, #eae4ed);
  padding-top: var(--lotus-space-4, 1rem);
}

.cm-chart-title {
  margin: 0;
  font-size: var(--lotus-text-base, 1rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-ink, #221c25);
}

/* Narrative sections */
.cm-prose h2 {
  margin: 0 0 var(--lotus-space-3, 0.75rem);
  font-family: var(--lotus-font-display, var(--sans, sans-serif));
  font-size: clamp(1.35rem, 2.4vw, 1.75rem);
  font-weight: var(--lotus-weight-black, 900);
  letter-spacing: -0.025em;
  color: var(--lotus-ink, #221c25);
}

.cm-prose p {
  margin: 0 0 var(--lotus-space-3, 0.75rem);
  line-height: 1.68;
  color: var(--lotus-ink-secondary, #4b4252);
}

.cm-prose p:last-child {
  margin-bottom: 0;
}

.cm-citations {
  margin-top: var(--lotus-space-5, 1.25rem);
  padding-top: var(--lotus-space-4, 1rem);
  border-top: 1px solid var(--lotus-border-subtle, #e2dce8);
}

.cm-citations-title {
  margin: 0 0 0.5rem;
  font-size: 0.78rem;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--lotus-text-muted, #5f566b);
}

.cm-citations-list {
  margin: 0;
  padding-left: 1.25rem;
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  font-size: 0.84rem;
  line-height: 1.45;
  color: var(--lotus-text-muted, #5f566b);
}

.cm-citations-list a {
  color: var(--lotus-accent, #6b0080);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.cm-citations-list a:hover {
  opacity: 0.85;
}

.cm-rules-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr));
  gap: var(--lotus-space-3, 0.75rem);
  margin: var(--lotus-space-4, 1rem) 0;
}

.cm-rule-card {
  padding: var(--lotus-space-4, 1rem);
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
  background-color: var(--lotus-surface-subtle, #f6f3f8);
}

.cm-rule-card h3 {
  margin: 0 0 0.4rem;
  font-size: var(--lotus-text-base, 1rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-ink, #221c25);
}

.cm-rule-card p {
  margin: 0;
  font-size: var(--lotus-text-sm, 0.875rem);
  line-height: 1.55;
}

.cm-lotus-bridge {
  font-weight: var(--lotus-weight-medium, 500);
  color: var(--lotus-ink, #221c25) !important;
}

.cm-limits-box {
  margin-top: var(--lotus-space-4, 1rem);
  padding: var(--lotus-space-4, 1rem);
  border-radius: var(--lotus-radius-md, 0.625rem);
  border-left: 4px solid var(--lotus-border-strong, #beb2c4);
  background-color: var(--lotus-surface-subtle, #f6f3f8);
}

.cm-limits-box h3 {
  margin: 0 0 0.35rem;
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-ink, #221c25);
}

.cm-limits-box p {
  margin: 0;
  font-size: var(--lotus-text-sm, 0.875rem);
}

.cm-cta-band {
  margin-top: var(--lotus-space-5, 1.25rem);
  padding-top: var(--lotus-space-4, 1rem);
  border-top: 1px solid var(--lotus-border-subtle, #eae4ed);
}

.cm-cta-heading {
  margin: 0 0 var(--lotus-space-3, 0.75rem);
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-ink-muted, #62586a);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.cm-cta-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--lotus-space-3, 0.75rem);
}

.cm-cta-primary,
.cm-cta-secondary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 2.75rem;
  padding: 0.55rem 1.15rem;
  border-radius: var(--lotus-radius-md, 0.625rem);
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-bold, 700);
  text-decoration: none;
  transition: background-color 140ms ease, border-color 140ms ease;
}

.cm-cta-primary {
  background-color: var(--lotus-accent, #6b0080);
  color: #ffffff;
  border: 1.5px solid var(--lotus-accent, #6b0080);
}

.cm-cta-primary:hover {
  background-color: var(--lotus-accent-hover, #510063);
  border-color: var(--lotus-accent-hover, #510063);
}

.cm-cta-secondary {
  background-color: var(--lotus-surface, #ffffff);
  color: var(--lotus-accent-text, #6b0080);
  border: 1.5px solid var(--lotus-border-strong, #beb2c4);
}

.cm-cta-secondary:hover {
  background-color: var(--lotus-accent-bg, #f7eefa);
  border-color: var(--lotus-accent, #6b0080);
}

.cm-refs-list {
  margin: 0;
  padding-left: 1.35rem;
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-2, 0.5rem);
  font-size: var(--lotus-text-sm, 0.875rem);
  line-height: 1.55;
  color: var(--lotus-ink-secondary, #4b4252);
}

.cm-social-panel {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  margin-top: 0.5rem;
}

.cm-social-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.65rem;
}

.cm-social-charts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1rem;
  margin-top: 0.5rem;
}

@media (max-width: 56rem) {
  .cm-social-charts {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 40rem) {
  .cm-social-grid {
    grid-template-columns: 1fr;
  }
}

.cm-social-card {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  padding: 0.75rem 0.9rem;
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
  background: var(--lotus-surface, #ffffff);
}

.cm-social-vals {
  display: flex;
  align-items: baseline;
  gap: 0.6rem;
  flex-wrap: wrap;
}

.cm-social-fiat {
  font-size: 1.3rem;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  color: var(--lotus-ink, #221c25);
}

.cm-social-lotus {
  font-size: 0.8rem;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  padding: 0.1rem 0.45rem;
  border-radius: 999px;
  background: var(--lotus-success-bg, #ecfdf3);
  color: var(--lotus-success-text, #166534);
}

.cm-social-cite {
  font-size: 0.72rem;
  color: var(--lotus-ink-muted, #62586a);
  line-height: 1.35;
}

.cm-monopoly-toggle {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  margin-top: 0.25rem;
  padding-top: 0.75rem;
  border-top: 1px solid var(--lotus-border-subtle, #e7d8ec);
}

.cm-monopoly-hint {
  font-size: 0.76rem;
  color: var(--lotus-ink-muted, #62586a);
  line-height: 1.4;
}

@media (max-width: 36rem) {
  .cm-bar-row {
    grid-template-columns: minmax(0, 1fr) 3.5rem;
  }

  .cm-bar-label {
    grid-column: 1 / -1;
  }
}
</style>
