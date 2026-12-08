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
  BITCOIN_ECON_PRESETS,
  DEFAULT_BITCOIN_ECON_PARAMS,
  runBitcoinEconSim,
  type BitcoinDeflationMode,
  type BitcoinEconParams,
  type BitcoinPresetId,
  type ShopAgent,
  type ShopStatus,
} from "../sim/bitcoinEconomicsAbm";
import { BTC_ACTUAL_VOLATILITY_2009_2026 } from "../data/empiricalBenchmarks";
import {
  copyAbmShareUrl,
  parseQueryNumber,
  readAbmQueryParams,
  type AbmShareQuery,
} from "../utils/abmShareUrl";

const { t } = useI18n({ useScope: "global" });
const lp = useLocalizedHref();

useHead({
  title: () => t("bitcoinEconomics.meta.title"),
  meta: [
    {
      name: "description",
      content: () => t("bitcoinEconomics.meta.description"),
    },
  ],
});

const INITIAL_MONTHS = 0;
const MAX_MONTHS = 600;
const PLAY_BASE_INTERVAL_MS = 420;
const FIRST_HALVING_MONTH = 48;
const HALVING_INTERVAL_MONTHS = 48;
const INITIAL_BLOCK_SUBSIDY = 50;

const params = ref<BitcoinEconParams>({ ...DEFAULT_BITCOIN_ECON_PARAMS });
const activePreset = ref<string>("halving_cycle");
const currentMonth = ref<number>(INITIAL_MONTHS);
const playing = ref<boolean>(false);
const playSpeed = ref<number>(1);
const compareLotus = ref<boolean>(true);
const activeTab = ref<string>("grid");
const selectedShopId = ref<number>(0);
const shareCopied = ref<boolean>(false);
let shareTimer: ReturnType<typeof setTimeout> | null = null;

function buildShareState(includeMonth = false): AbmShareQuery {
  const isCustom = activePreset.value === "custom";
  return {
    preset: activePreset.value,
    tab: activeTab.value !== "grid" ? activeTab.value : undefined,
    compareLotus: compareLotus.value,
    month: includeMonth && currentMonth.value > 0 ? currentMonth.value : undefined,
    overrides: isCustom
      ? {
          dg: params.value.demandGrowth,
          sw: params.value.speculativeWave,
          mgn: params.value.merchantMarginPct,
          l2: params.value.l2Scaling,
          ...(params.value.agentCount && params.value.agentCount !== 100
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

// Deterministic synchronous SSR + initial hydration snapshot
const snapshot = computed(() =>
  runBitcoinEconSim(params.value, currentMonth.value),
);

const latest = computed(() => snapshot.value.latest);
const coffeeLedger = computed(() => snapshot.value.coffeeLedger);

let playbackTimer: ReturnType<typeof setTimeout> | null = null;

function stopPlayback() {
  if (playbackTimer !== null) {
    clearTimeout(playbackTimer);
    playbackTimer = null;
  }
  playing.value = false;
}

function scheduleNextTick() {
  if (!playing.value) return;
  const stepMonths = playSpeed.value >= 10 ? 3 : 1;
  const delay = Math.max(
    40,
    Math.round((PLAY_BASE_INTERVAL_MS * stepMonths) / playSpeed.value),
  );
  playbackTimer = setTimeout(() => {
    playbackTimer = null;
    if (!playing.value) return;
    if (currentMonth.value >= MAX_MONTHS) {
      stopPlayback();
      return;
    }
    currentMonth.value = Math.min(MAX_MONTHS, currentMonth.value + stepMonths);
    if (currentMonth.value >= MAX_MONTHS) {
      stopPlayback();
      return;
    }
    scheduleNextTick();
  }, delay);
}

function setPlaySpeed(next: number) {
  playSpeed.value = next;
  if (playing.value && playbackTimer !== null) {
    clearTimeout(playbackTimer);
    playbackTimer = null;
    scheduleNextTick();
  }
}

function togglePlay() {
  if (playing.value) {
    stopPlayback();
    return;
  }
  if (currentMonth.value >= MAX_MONTHS) {
    currentMonth.value = 0;
  }
  playing.value = true;
  scheduleNextTick();
}

onMounted(() => {
  let startPaused = false;
  const sp = readAbmQueryParams();
  if (sp) {
    const presetParam = sp.get("preset");
    if (presetParam && presetParam in BITCOIN_ECON_PRESETS) {
      const pid = presetParam as BitcoinPresetId;
      activePreset.value = pid;
      params.value = { ...BITCOIN_ECON_PRESETS[pid].params };
    }
    const dg = parseQueryNumber(sp, "dg", 0, 100);
    const sw = parseQueryNumber(sp, "sw", 0, 100);
    const mgn = parseQueryNumber(sp, "mgn", 2, 40);
    const l2 = parseQueryNumber(sp, "l2", 0, 100);
    const n = parseQueryNumber(sp, "n", 50, 500);
    if (dg !== null || sw !== null || mgn !== null || l2 !== null || n !== null) {
      params.value = {
        ...params.value,
        ...(dg !== null ? { demandGrowth: dg } : {}),
        ...(sw !== null ? { speculativeWave: sw } : {}),
        ...(mgn !== null ? { merchantMarginPct: mgn } : {}),
        ...(l2 !== null ? { l2Scaling: l2 } : {}),
        ...(n !== null ? { agentCount: Math.round(n) } : {}),
      };
      if (dg !== null || sw !== null || mgn !== null || l2 !== null) {
        activePreset.value = "custom";
      }
    }
    const tabParam = sp.get("tab");
    if (tabParam && ["grid", "halving", "treasury", "volatility"].includes(tabParam)) {
      activeTab.value = tabParam;
    }
    if (sp.get("compare") === "0") {
      compareLotus.value = false;
    }
    const m = parseQueryNumber(sp, "m", 0, MAX_MONTHS);
    if (m !== null && m > 0) {
      currentMonth.value = Math.round(m);
      startPaused = true;
    }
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

function stepOnce() {
  stopPlayback();
  currentMonth.value = Math.min(MAX_MONTHS, currentMonth.value + 1);
}

function resetSim() {
  stopPlayback();
  currentMonth.value = 0;
  selectedShopId.value = 0;
}

function selectPreset(id: string) {
  stopPlayback();
  const preset = BITCOIN_ECON_PRESETS[id as BitcoinPresetId];
  if (!preset) return;
  params.value = {
    ...preset.params,
    agentCount: params.value.agentCount ?? DEFAULT_BITCOIN_ECON_PARAMS.agentCount,
  };
  activePreset.value = preset.id;
  currentMonth.value = 0;
  selectedShopId.value = 0;
}

function updateParam<K extends keyof BitcoinEconParams>(
  key: K,
  value: BitcoinEconParams[K],
) {
  const baseParams: BitcoinEconParams = params.value.useHistoricalBtcPrices
    ? {
        ...params.value,
        speculativeWave: displayedSpeculativeWave.value,
        useHistoricalBtcPrices: false,
      }
    : { ...params.value };
  params.value = { ...baseParams, [key]: value };
  activePreset.value = "custom";
}

const displayedSpeculativeWave = computed(() => {
  if (!params.value.useHistoricalBtcPrices) return params.value.speculativeWave;
  const offset = params.value.historicalStartMonthOffset ?? 0;
  const idx = Math.min(
    offset + currentMonth.value,
    BTC_ACTUAL_VOLATILITY_2009_2026.length - 1,
  );
  const vol = BTC_ACTUAL_VOLATILITY_2009_2026[idx] ?? 0;
  if (vol <= 0) return params.value.speculativeWave;
  return Math.max(10, Math.min(100, Math.round(vol * 0.75)));
});

function setDeflationMode(mode: BitcoinDeflationMode) {
  updateParam("deflationMode", mode);
}

onBeforeUnmount(stopPlayback);

const monthLabel = computed(() => {
  const base = t("bitcoinEconomics.toolbar.monthLabel", {
    month: String(latest.value.month),
    year: (latest.value.month / 12).toFixed(1),
  });
  if (activePreset.value === "el_salvador_2021") {
    const totalMonths = 8 + latest.value.month; // Sep 2021 = month index 8
    const calYear = 2021 + Math.floor(totalMonths / 12);
    const calMonth = String((totalMonths % 12) + 1).padStart(2, "0");
    return `${calYear}-${calMonth} · ${base}`;
  }
  if (activePreset.value === "btc_2009_2026" || activePreset.value === "halving_cycle") {
    const calYear = 2009 + Math.floor(latest.value.month / 12);
    const calMonth = String((latest.value.month % 12) + 1).padStart(2, "0");
    return `${calYear}-${calMonth} · ${base}`;
  }
  return base;
});

const presets = computed<AbmPreset[]>(() => [
  { id: "halving_cycle", label: t("bitcoinEconomics.presets.halvingCycle") },
  { id: "coffee_trap", label: t("bitcoinEconomics.presets.coffeeTrap") },
  { id: "lightning_wall", label: t("bitcoinEconomics.presets.lightningWall") },
  {
    id: "productivity_control",
    label: t("bitcoinEconomics.presets.productivityControl"),
  },
]);

const empiricalPresets = computed<AbmPreset[]>(() => [
  { id: "btc_2009_2026", label: t("bitcoinEconomics.presets.btcActual") },
  { id: "el_salvador_2021", label: t("bitcoinEconomics.presets.elSalvador") },
]);

const kpis = computed<AbmKpi[]>(() => {
  const cur = latest.value;
  const openTone: AbmKpi["tone"] =
    cur.shopsOpenBtcPct >= 75
      ? "success"
      : cur.shopsOpenBtcPct >= 40
        ? "warning"
        : "danger";
  const custodialTone: AbmKpi["tone"] =
    cur.custodialSharePct >= 35
      ? "danger"
      : cur.custodialSharePct >= 15
        ? "warning"
        : "success";
  const commerceTone: AbmKpi["tone"] =
    cur.realCommerceIndex >= 95
      ? "success"
      : cur.realCommerceIndex >= 70
        ? "warning"
        : "danger";
  const securityTone: AbmKpi["tone"] =
    cur.securityInstability >= 60
      ? "danger"
      : cur.securityInstability >= 30
        ? "warning"
        : "success";

  return [
    {
      label: t("bitcoinEconomics.kpis.shopsOpenLabel"),
      value: `${cur.shopsOpenBtcPct.toFixed(0)}%`,
      delta: compareLotus.value
        ? t("bitcoinEconomics.kpis.lotusDelta", {
            value: `${cur.lotus.shopsOpenPct.toFixed(0)}%`,
          })
        : undefined,
      tone: openTone,
    },
    {
      label: t("bitcoinEconomics.kpis.custodialLabel"),
      value: `${cur.custodialSharePct.toFixed(0)}%`,
      delta: compareLotus.value
        ? t("bitcoinEconomics.kpis.lotusDelta", {
            value: `${cur.lotus.custodialSharePct.toFixed(1)}%`,
          })
        : t("bitcoinEconomics.kpis.l1FeeDelta", {
            fee: cur.l1FeeUsd.toFixed(0),
          }),
      tone: custodialTone,
    },
    {
      label: t("bitcoinEconomics.kpis.realCommerceLabel"),
      value: cur.realCommerceIndex.toFixed(0),
      delta: compareLotus.value
        ? t("bitcoinEconomics.kpis.lotusDelta", {
            value: cur.lotus.realCommerceIndex.toFixed(0),
          })
        : undefined,
      tone: commerceTone,
    },
    {
      label: t("bitcoinEconomics.kpis.securityRiskLabel"),
      value: `${cur.securityInstability.toFixed(0)}/100`,
      delta: compareLotus.value
        ? t("bitcoinEconomics.kpis.lotusDelta", {
            value: `${cur.lotus.securityInstability.toFixed(0)}/100`,
          })
        : undefined,
      tone: securityTone,
    },
  ];
});

const tabItems = computed(() => [
  { value: "grid", label: t("bitcoinEconomics.tabs.grid") },
  { value: "ledger", label: t("bitcoinEconomics.tabs.ledger") },
  { value: "halving", label: t("bitcoinEconomics.tabs.halving") },
  { value: "commerce", label: t("bitcoinEconomics.tabs.commerce") },
]);

const SHOP_COLORS: Record<ShopStatus, string> = {
  open: "#15803d",
  usd_only: "#d97706",
  hodling: "#b91c1c",
};

function shopStatusText(status: ShopStatus): string {
  if (status === "open") return t("bitcoinEconomics.grid.statusOpen");
  if (status === "usd_only") return t("bitcoinEconomics.grid.statusUsd");
  return t("bitcoinEconomics.grid.statusHodl");
}

function lotusShopStatusText(status: ShopStatus): string {
  if (status === "open") return t("bitcoinEconomics.dual.lotusStatusOpen");
  if (status === "usd_only") return t("bitcoinEconomics.dual.lotusStatusFallback");
  return t("bitcoinEconomics.dual.lotusStatusHodl");
}

function shopBadgeVariant(status: ShopStatus) {
  if (status === "open") return "success" as const;
  if (status === "usd_only") return "warning" as const;
  return "danger" as const;
}

const shopCells = computed<AbmAgentCell[]>(() =>
  snapshot.value.shops.map((shop) => ({
    id: shop.id,
    color: SHOP_COLORS[shop.status],
    pinned: shop.id === 0,
    label: t("bitcoinEconomics.grid.shopCellLabel", {
      name: shop.name,
      status: shopStatusText(shop.status),
      margin: shop.marginPct.toFixed(0),
      sales: shop.monthlySales.toFixed(0),
    }),
  })),
);

const shopCounts = computed(() => {
  let open = 0;
  let usd = 0;
  let hodl = 0;
  for (const s of snapshot.value.shops) {
    if (s.status === "open") open += 1;
    else if (s.status === "usd_only") usd += 1;
    else hodl += 1;
  }
  return { open, usd, hodl };
});

const shopLegend = computed<AbmAgentLegendItem[]>(() => [
  {
    color: SHOP_COLORS.open,
    label: t("bitcoinEconomics.grid.legendOpen"),
    count: String(shopCounts.value.open),
  },
  {
    color: SHOP_COLORS.usd_only,
    label: t("bitcoinEconomics.grid.legendUsd"),
    count: String(shopCounts.value.usd),
  },
  {
    color: SHOP_COLORS.hodling,
    label: t("bitcoinEconomics.grid.legendHodl"),
    count: String(shopCounts.value.hodl),
  },
]);

const lotusShopCells = computed<AbmAgentCell[]>(() =>
  snapshot.value.lotusShops.map((shop) => ({
    id: shop.id,
    color: SHOP_COLORS[shop.status],
    pinned: shop.id === 0,
    label: t("bitcoinEconomics.grid.shopCellLabel", {
      name: shop.name,
      status: lotusShopStatusText(shop.status),
      margin: shop.marginPct.toFixed(0),
      sales: shop.monthlySales.toFixed(0),
    }),
  })),
);

const lotusShopCounts = computed(() => {
  let open = 0;
  let usd = 0;
  let hodl = 0;
  for (const s of snapshot.value.lotusShops) {
    if (s.status === "open") open += 1;
    else if (s.status === "usd_only") usd += 1;
    else hodl += 1;
  }
  return { open, usd, hodl };
});

const lotusShopLegend = computed<AbmAgentLegendItem[]>(() => [
  {
    color: SHOP_COLORS.open,
    label: t("bitcoinEconomics.dual.lotusLegendOpen"),
    count: String(lotusShopCounts.value.open),
  },
  {
    color: SHOP_COLORS.usd_only,
    label: t("bitcoinEconomics.dual.lotusLegendFallback"),
    count: String(lotusShopCounts.value.usd),
  },
  {
    color: SHOP_COLORS.hodling,
    label: t("bitcoinEconomics.dual.lotusLegendHodl"),
    count: String(lotusShopCounts.value.hodl),
  },
]);

const selectedShop = computed<ShopAgent>(
  () =>
    snapshot.value.shops.find((s) => s.id === selectedShopId.value) ??
    snapshot.value.shops[0]!,
);

const selectedLotusShop = computed<ShopAgent>(
  () =>
    snapshot.value.lotusShops.find((s) => s.id === selectedShopId.value) ??
    snapshot.value.lotusShops[0]!,
);

const samShop = computed<ShopAgent>(() => snapshot.value.shops[0]!);
const samLotusShop = computed<ShopAgent>(() => snapshot.value.lotusShops[0]!);

const samLiveBody = computed(() => {
  if (samShop.value.status === "open") {
    return t("bitcoinEconomics.grid.samCardBodyOpen");
  }
  if (samShop.value.status === "usd_only") {
    return t("bitcoinEconomics.grid.samCardBodyUsd");
  }
  const loss = Math.abs(coffeeLedger.value.profitOrLossBtc).toFixed(2);
  return t("bitcoinEconomics.grid.samCardBodyHodl", { loss });
});

const samLotusBody = computed(() => {
  if (samLotusShop.value.status === "open") {
    return t("bitcoinEconomics.dual.samLotusBody", {
      sales: samLotusShop.value.monthlySales.toFixed(0),
    });
  }
  if (samLotusShop.value.status === "usd_only") {
    return t("bitcoinEconomics.dual.samLotusBodyFallback", {
      sales: samLotusShop.value.monthlySales.toFixed(0),
    });
  }
  return t("bitcoinEconomics.dual.samLotusBodyHodl");
});

const ledgerVerdict = computed(() => {
  const v = coffeeLedger.value.verdict;
  const actual = coffeeLedger.value.actualRevenueBtc.toFixed(2);
  const margin = params.value.merchantMarginPct.toFixed(0);
  if (v === "hodl_beats_work") {
    return {
      tone: "danger" as const,
      title: t("bitcoinEconomics.ledger.verdictHodlTitle"),
      body: t("bitcoinEconomics.ledger.verdictHodlBody", { actual }),
    };
  }
  if (v === "usd_fallback") {
    return {
      tone: "warning" as const,
      title: t("bitcoinEconomics.ledger.verdictUsdTitle"),
      body: t("bitcoinEconomics.ledger.verdictUsdBody"),
    };
  }
  return {
    tone: "success" as const,
    title: t("bitcoinEconomics.ledger.verdictProfitableTitle"),
    body: t("bitcoinEconomics.ledger.verdictProfitableBody", { actual, margin }),
  };
});

const formattedLedgerProfit = computed(() => {
  const p = coffeeLedger.value.profitOrLossBtc;
  const sign = p >= 0 ? "+" : "";
  return `${sign}${p.toFixed(2)} BTC`;
});

const xLabels = computed(() =>
  snapshot.value.history.map((tick) => {
    if (activePreset.value === "el_salvador_2021") {
      const totalMonths = 8 + tick.month;
      const y = 2021 + Math.floor(totalMonths / 12);
      const m = (totalMonths % 12) + 1;
      return m === 1 ? String(y) : `${y}-${String(m).padStart(2, "0")}`;
    }
    if (activePreset.value === "btc_2009_2026" || activePreset.value === "halving_cycle") {
      const y = 2009 + Math.floor(tick.month / 12);
      const m = (tick.month % 12) + 1;
      return m === 1 ? String(y) : `${y}-${String(m).padStart(2, "0")}`;
    }
    return `M${tick.month}`;
  }),
);

const halvingMarkers = computed<AbmChartMarker[]>(() => {
  const markers: AbmChartMarker[] = [];
  const legacyKeys = [
    "bitcoinEconomics.halving.markerHalving1",
    "bitcoinEconomics.halving.markerHalving2",
    "bitcoinEconomics.halving.markerHalving3",
  ] as const;
  for (
    let k = 0, month = FIRST_HALVING_MONTH;
    month <= currentMonth.value;
    k += 1, month += HALVING_INTERVAL_MONTHS
  ) {
    if (k < legacyKeys.length) {
      markers.push({
        index: month,
        label: t(legacyKeys[k]!),
      });
    } else {
      const year = 2012 + k * 4;
      const fromSub = INITIAL_BLOCK_SUBSIDY / Math.pow(2, k);
      const toSub = fromSub / 2;
      markers.push({
        index: month,
        label: t("bitcoinEconomics.halving.markerHalvingN", {
          year: String(year),
          from: String(fromSub),
          to: String(toSub),
        }),
      });
    }
  }
  return markers;
});

const priceSeries = computed<AbmChartSeries[]>(() => {
  const items: AbmChartSeries[] = [
    {
      id: "btc-price",
      label: t("bitcoinEconomics.halving.seriesBtcPrice"),
      color: "#d97706",
      values: snapshot.value.history.map((tick) => tick.btcPriceIndex),
    },
  ];
  if (compareLotus.value) {
    items.push({
      id: "lotus-price",
      label: t("bitcoinEconomics.halving.seriesLotusPrice"),
      color: "#6b0080",
      dashed: true,
      values: snapshot.value.history.map((tick) => tick.lotus.priceIndex),
    });
  }
  return items;
});

const subsidyVolSeries = computed<AbmChartSeries[]>(() => {
  const items: AbmChartSeries[] = [
    {
      id: "btc-volatility",
      label: t("bitcoinEconomics.halving.seriesVolatility"),
      color: "#b91c1c",
      suffix: "%",
      values: snapshot.value.history.map((tick) => tick.volatilityPct),
    },
    {
      id: "block-subsidy",
      label: t("bitcoinEconomics.halving.seriesSubsidy"),
      color: "#1768a1",
      dashed: true,
      suffix: " BTC",
      values: snapshot.value.history.map((tick) => tick.blockSubsidy),
    },
  ];
  if (
    activePreset.value === "btc_2009_2026" ||
    activePreset.value === "el_salvador_2021" ||
    activePreset.value === "halving_cycle"
  ) {
    const offset = activePreset.value === "el_salvador_2021" ? 152 : 0;
    items.push({
      id: "btc-actual-volatility",
      label: t("bitcoinEconomics.halving.seriesActualVolatility"),
      color: "#0f766e",
      dashed: true,
      suffix: "%",
      values: BTC_ACTUAL_VOLATILITY_2009_2026.slice(
        offset,
        offset + snapshot.value.history.length,
      ),
    });
  }
  return items;
});

const commerceSeries = computed<AbmChartSeries[]>(() => {
  const items: AbmChartSeries[] = [
    {
      id: "btc-commerce",
      label: t("bitcoinEconomics.commerce.seriesBtcCommerce"),
      color: "#d97706",
      values: snapshot.value.history.map((tick) => tick.realCommerceIndex),
    },
  ];
  if (compareLotus.value) {
    items.push({
      id: "lotus-commerce",
      label: t("bitcoinEconomics.commerce.seriesLotusCommerce"),
      color: "#6b0080",
      dashed: true,
      values: snapshot.value.history.map(
        (tick) => tick.lotus.realCommerceIndex,
      ),
    });
  }
  return items;
});

const custodialSecuritySeries = computed<AbmChartSeries[]>(() => {
  const items: AbmChartSeries[] = [
    {
      id: "custodial-share",
      label: t("bitcoinEconomics.commerce.seriesCustodial"),
      color: "#d97706",
      suffix: "%",
      values: snapshot.value.history.map((tick) => tick.custodialSharePct),
    },
    {
      id: "security-risk",
      label: t("bitcoinEconomics.commerce.seriesSecurity"),
      color: "#b91c1c",
      suffix: "/100",
      values: snapshot.value.history.map((tick) => tick.securityInstability),
    },
  ];
  if (compareLotus.value) {
    items.push(
      {
        id: "lotus-custodial",
        label: t("bitcoinEconomics.commerce.seriesLotusCustodial"),
        color: "#6b0080",
        dashed: true,
        suffix: "%",
        values: snapshot.value.history.map(
          (tick) => tick.lotus.custodialSharePct,
        ),
      },
      {
        id: "lotus-security",
        label: t("bitcoinEconomics.commerce.seriesLotusSecurity"),
        color: "#15803d",
        dashed: true,
        suffix: "/100",
        values: snapshot.value.history.map(
          (tick) => tick.lotus.securityInstability,
        ),
      },
    );
  }
  return items;
});

const shopGridColumns = computed(() => {
  const n = snapshot.value.shops.length;
  if (n <= 15) return 5;
  if (n <= 24) return 6;
  if (n <= 40) return 8;
  if (n <= 64) return 8;
  return 10;
});

const totalShopCount = computed(() => snapshot.value.shops.length);
const totalConsumerCount = computed(() => snapshot.value.consumers.length);

const consumerCounts = computed(() => {
  let spending = 0;
  let custodial = 0;
  let hoarding = 0;
  for (const c of snapshot.value.consumers) {
    if (c.status === "spending") spending += 1;
    else if (c.status === "custodial") custodial += 1;
    else hoarding += 1;
  }
  const total = Math.max(1, snapshot.value.consumers.length);
  return {
    spending,
    custodial,
    hoarding,
    total,
    spendingPct: Math.round((spending / total) * 100),
    custodialPct: Math.round((custodial / total) * 100),
    hoardingPct: Math.round((hoarding / total) * 100),
  };
});

const lotusConsumerCounts = computed(() => {
  let spending = 0;
  let custodial = 0;
  let hoarding = 0;
  for (const c of snapshot.value.lotusConsumers) {
    if (c.status === "spending") spending += 1;
    else if (c.status === "custodial") custodial += 1;
    else hoarding += 1;
  }
  const total = Math.max(1, snapshot.value.lotusConsumers.length);
  return {
    spending,
    custodial,
    hoarding,
    total,
    spendingPct: Math.round((spending / total) * 100),
    custodialPct: Math.round((custodial / total) * 100),
    hoardingPct: Math.round((hoarding / total) * 100),
  };
});

const references = computed(() => [
  {
    citation: t("bitcoinEconomics.after.ref1Citation"),
    note: t("bitcoinEconomics.after.ref1Note"),
    href: "https://www.nber.org/papers/w19747",
  },
  {
    citation: t("bitcoinEconomics.after.ref2Citation"),
    note: t("bitcoinEconomics.after.ref2Note"),
    href: "https://doi.org/10.1126/science.add2844",
  },
  {
    citation: t("bitcoinEconomics.after.ref3Citation"),
    note: t("bitcoinEconomics.after.ref3Note"),
    href: "https://doi.org/10.1145/2976749.2978408",
  },
  {
    citation: t("bitcoinEconomics.after.ref4Citation"),
    note: t("bitcoinEconomics.after.ref4Note"),
    href: "https://www.nber.org/papers/w24717",
  },
  {
    citation: t("bitcoinEconomics.after.ref5Citation"),
    note: t("bitcoinEconomics.after.ref5Note"),
    href: "https://doi.org/10.1088/1367-2630/aba062",
  },
]);
</script>

<template>
  <AbmLabShell
    :eyebrow="t('bitcoinEconomics.hero.eyebrow')"
    :title="t('bitcoinEconomics.hero.title')"
    :lead="t('bitcoinEconomics.hero.lead')"
    :challenge-title="t('bitcoinEconomics.hero.challengeTitle')"
    :challenge-body="t('bitcoinEconomics.hero.challengeBody')"
    :month-label="monthLabel"
    :playing="playing"
    :compare-lotus="compareLotus"
    :compare-label="t('bitcoinEconomics.toolbar.compareLotus')"
    :presets="presets"
    :empirical-presets="empiricalPresets"
    :active-preset="activePreset"
    :kpis="kpis"
    :play-label="t('bitcoinEconomics.toolbar.play')"
    :pause-label="t('bitcoinEconomics.toolbar.pause')"
    :step-label="t('bitcoinEconomics.toolbar.step')"
    :reset-label="t('bitcoinEconomics.toolbar.reset')"
    :equations-title="t('bitcoinEconomics.equations.title')"
    :equations-intro="t('bitcoinEconomics.equations.intro')"
    :equations-code="t('bitcoinEconomics.equations.code')"
    source-href="https://github.com/givelotus/lotus/blob/main/web/lotus-net/app/sim/bitcoinEconomicsAbm.ts"
    :source-label="t('bitcoinEconomics.equations.sourceLabel')"
    :speed="playSpeed"
    :share-copied="shareCopied"
    @select-preset="selectPreset"
    @toggle-play="togglePlay"
    @step="stepOnce"
    @reset="resetSim"
    @update:speed="setPlaySpeed"
    @update:compare-lotus="compareLotus = $event"
    @share="handleShare"
  >
    <template #controls>
      <div class="btc-mode">
        <span class="btc-mode__heading">
          {{ t("bitcoinEconomics.controls.modeHeading") }}
        </span>
        <div
          class="btc-mode__buttons"
          role="group"
          :aria-label="t('bitcoinEconomics.controls.modeAria')"
        >
          <LotusButton
            :variant="params.deflationMode === 'monetary' ? 'primary' : 'outline'"
            size="sm"
            :aria-pressed="params.deflationMode === 'monetary'"
            class="btc-mode__btn"
            @click="setDeflationMode('monetary')"
          >
            {{ t("bitcoinEconomics.controls.modeMonetary") }}
          </LotusButton>
          <LotusButton
            :variant="
              params.deflationMode === 'productivity' ? 'primary' : 'outline'
            "
            size="sm"
            :aria-pressed="params.deflationMode === 'productivity'"
            class="btc-mode__btn"
            @click="setDeflationMode('productivity')"
          >
            {{ t("bitcoinEconomics.controls.modeProductivity") }}
          </LotusButton>
        </div>
        <p class="btc-mode__note">
          {{
            params.deflationMode === "monetary"
              ? t("bitcoinEconomics.controls.modeMonetaryNote")
              : t("bitcoinEconomics.controls.modeProductivityNote")
          }}
        </p>
      </div>

      <AbmSlider
        :model-value="params.demandGrowth"
        :min="5"
        :max="60"
        :step="1"
        :label="t('bitcoinEconomics.controls.demandGrowthLabel')"
        :display-value="String(params.demandGrowth)"
        unit="%"
        :hint="t('bitcoinEconomics.controls.demandGrowthHint')"
        @update:model-value="updateParam('demandGrowth', $event)"
      />

      <AbmSlider
        :model-value="displayedSpeculativeWave"
        :min="0"
        :max="100"
        :step="1"
        :label="t('bitcoinEconomics.controls.speculativeWaveLabel')"
        :display-value="String(displayedSpeculativeWave)"
        unit="%"
        :hint="t('bitcoinEconomics.controls.speculativeWaveHint')"
        @update:model-value="updateParam('speculativeWave', $event)"
      />

      <AbmSlider
        :model-value="params.merchantMarginPct"
        :min="5"
        :max="40"
        :step="1"
        :label="t('bitcoinEconomics.controls.merchantMarginLabel')"
        :display-value="String(params.merchantMarginPct)"
        unit="%"
        :hint="t('bitcoinEconomics.controls.merchantMarginHint')"
        @update:model-value="updateParam('merchantMarginPct', $event)"
      />

      <AbmSlider
        :model-value="params.l2Scaling"
        :min="0"
        :max="100"
        :step="1"
        :label="t('bitcoinEconomics.controls.l2ScalingLabel')"
        :display-value="String(params.l2Scaling)"
        unit="%"
        :hint="t('bitcoinEconomics.controls.l2ScalingHint')"
        @update:model-value="updateParam('l2Scaling', $event)"
      />

      <AbmSlider
        :model-value="params.agentCount ?? 200"
        :min="50"
        :max="500"
        :step="25"
        :label="t('bitcoinEconomics.controls.agentCountLabel')"
        :display-value="String(params.agentCount ?? 200)"
        :hint="
          t('bitcoinEconomics.controls.agentCountHint', {
            consumers: String(totalConsumerCount),
            shops: String(totalShopCount),
          })
        "
        @update:model-value="updateParam('agentCount', $event)"
      />
    </template>

    <template #views>
      <LotusTabs
        v-model="activeTab"
        :items="tabItems"
        :aria-label="t('bitcoinEconomics.tabs.ariaLabel')"
      >
        <template #tab-grid>
          <div class="btc-view">
            <header class="btc-view__header">
              <h2 class="btc-view__title">
                {{ t("bitcoinEconomics.grid.title") }}
              </h2>
              <p class="btc-view__subtitle">
                {{ t("bitcoinEconomics.grid.subtitle") }}
              </p>
            </header>

            <div v-if="compareLotus" class="btc-dual-grids">
              <section class="btc-dual-panel btc-dual-panel--btc">
                <div class="btc-dual-panel__head">
                  <h3 class="btc-dual-panel__title">
                    {{ t("bitcoinEconomics.dual.btcPanelTitle") }}
                  </h3>
                  <LotusBadge
                    :variant="
                      shopCounts.open / totalShopCount >= 0.75
                        ? 'success'
                        : shopCounts.open / totalShopCount >= 0.4
                          ? 'warning'
                          : 'danger'
                    "
                    size="sm"
                  >
                    {{
                      t("bitcoinEconomics.dual.btcPanelCount", {
                        open: String(shopCounts.open),
                        total: String(totalShopCount),
                      })
                    }}
                  </LotusBadge>
                </div>

                <AbmAgentGrid
                  :cells="shopCells"
                  :columns="shopGridColumns"
                  :selected-id="selectedShopId"
                  :aria-label="t('bitcoinEconomics.grid.ariaLabel')"
                  :legend="shopLegend"
                  @select="selectedShopId = $event"
                >
                  <template #detail>
                    <div class="btc-shop-detail">
                      <div class="btc-shop-detail__top">
                        <strong class="btc-shop-detail__name">
                          {{ selectedShop.name }}
                        </strong>
                        <LotusBadge
                          v-if="selectedShop.id === 0"
                          variant="accent"
                          size="sm"
                        >
                          {{ t("bitcoinEconomics.grid.pinnedBadge") }}
                        </LotusBadge>
                        <LotusBadge
                          :variant="shopBadgeVariant(selectedShop.status)"
                          size="sm"
                        >
                          {{ shopStatusText(selectedShop.status) }}
                        </LotusBadge>
                      </div>
                      <div class="btc-shop-detail__metrics">
                        <span>
                          {{ t("bitcoinEconomics.grid.selectedMargin") }}:
                          <strong>{{ selectedShop.marginPct.toFixed(0) }}%</strong>
                        </span>
                        <span>
                          {{ t("bitcoinEconomics.grid.selectedSales") }}:
                          <strong>{{ selectedShop.monthlySales.toFixed(0) }}</strong>
                        </span>
                      </div>
                    </div>
                  </template>
                </AbmAgentGrid>

                <div class="btc-consumer-strip">
                  <div class="btc-consumer-strip__head">
                    <span>{{ t("bitcoinEconomics.grid.consumersStripTitle", { count: String(totalConsumerCount) }) }}</span>
                  </div>
                  <div class="btc-consumer-strip__bar" role="img" :aria-label="t('bitcoinEconomics.grid.consumersStripTitle', { count: String(totalConsumerCount) })">
                    <span class="btc-consumer-strip__seg btc-consumer-strip__seg--spend" :style="{ width: `${(consumerCounts.spending / consumerCounts.total) * 100}%` }" />
                    <span class="btc-consumer-strip__seg btc-consumer-strip__seg--cust" :style="{ width: `${(consumerCounts.custodial / consumerCounts.total) * 100}%` }" />
                    <span class="btc-consumer-strip__seg btc-consumer-strip__seg--hoard" :style="{ width: `${(consumerCounts.hoarding / consumerCounts.total) * 100}%` }" />
                  </div>
                  <div class="btc-consumer-strip__legend">
                    <span><i class="btc-dot btc-dot--spend" />{{ t("bitcoinEconomics.grid.consumersSpending", { count: String(consumerCounts.spending) }) }}</span>
                    <span><i class="btc-dot btc-dot--cust" />{{ t("bitcoinEconomics.grid.consumersCustodial", { count: String(consumerCounts.custodial) }) }}</span>
                    <span><i class="btc-dot btc-dot--hoard" />{{ t("bitcoinEconomics.grid.consumersHoarding", { count: String(consumerCounts.hoarding) }) }}</span>
                  </div>
                </div>
              </section>

              <section class="btc-dual-panel btc-dual-panel--lotus">
                <div class="btc-dual-panel__head">
                  <h3 class="btc-dual-panel__title">
                    {{ t("bitcoinEconomics.dual.lotusPanelTitle") }}
                  </h3>
                  <LotusBadge
                    :variant="
                      lotusShopCounts.open / totalShopCount >= 0.75
                        ? 'success'
                        : lotusShopCounts.open / totalShopCount >= 0.4
                          ? 'warning'
                          : 'danger'
                    "
                    size="sm"
                  >
                    {{
                      t("bitcoinEconomics.dual.lotusPanelCount", {
                        open: String(lotusShopCounts.open),
                        total: String(totalShopCount),
                      })
                    }}
                  </LotusBadge>
                </div>

                <AbmAgentGrid
                  :cells="lotusShopCells"
                  :columns="shopGridColumns"
                  :selected-id="selectedShopId"
                  :aria-label="t('bitcoinEconomics.dual.lotusGridAriaLabel')"
                  :legend="lotusShopLegend"
                  @select="selectedShopId = $event"
                >
                  <template #detail>
                    <div class="btc-shop-detail">
                      <div class="btc-shop-detail__top">
                        <strong class="btc-shop-detail__name">
                          {{ selectedLotusShop.name }}
                        </strong>
                        <LotusBadge
                          v-if="selectedLotusShop.id === 0"
                          variant="accent"
                          size="sm"
                        >
                          {{ t("bitcoinEconomics.grid.pinnedBadge") }}
                        </LotusBadge>
                        <LotusBadge
                          :variant="shopBadgeVariant(selectedLotusShop.status)"
                          size="sm"
                        >
                          {{ lotusShopStatusText(selectedLotusShop.status) }}
                        </LotusBadge>
                      </div>
                      <div class="btc-shop-detail__metrics">
                        <span>
                          {{ t("bitcoinEconomics.grid.selectedMargin") }}:
                          <strong>
                            {{ selectedLotusShop.marginPct.toFixed(0) }}%
                          </strong>
                        </span>
                        <span>
                          {{ t("bitcoinEconomics.grid.selectedSales") }}:
                          <strong>
                            {{ selectedLotusShop.monthlySales.toFixed(0) }}
                          </strong>
                        </span>
                      </div>
                    </div>
                  </template>
                </AbmAgentGrid>

                <div class="btc-consumer-strip">
                  <div class="btc-consumer-strip__head">
                    <span>{{ t("bitcoinEconomics.grid.consumersStripTitle", { count: String(totalConsumerCount) }) }}</span>
                  </div>
                  <div class="btc-consumer-strip__bar" role="img" :aria-label="t('bitcoinEconomics.grid.consumersStripTitle', { count: String(totalConsumerCount) })">
                    <span class="btc-consumer-strip__seg btc-consumer-strip__seg--spend" :style="{ width: `${(lotusConsumerCounts.spending / lotusConsumerCounts.total) * 100}%` }" />
                    <span class="btc-consumer-strip__seg btc-consumer-strip__seg--cust" :style="{ width: `${(lotusConsumerCounts.custodial / lotusConsumerCounts.total) * 100}%` }" />
                    <span class="btc-consumer-strip__seg btc-consumer-strip__seg--hoard" :style="{ width: `${(lotusConsumerCounts.hoarding / lotusConsumerCounts.total) * 100}%` }" />
                  </div>
                  <div class="btc-consumer-strip__legend">
                    <span><i class="btc-dot btc-dot--spend" />{{ t("bitcoinEconomics.grid.consumersSpending", { count: String(lotusConsumerCounts.spending) }) }}</span>
                    <span><i class="btc-dot btc-dot--cust" />{{ t("bitcoinEconomics.grid.consumersCustodial", { count: String(lotusConsumerCounts.custodial) }) }}</span>
                    <span><i class="btc-dot btc-dot--hoard" />{{ t("bitcoinEconomics.grid.consumersHoarding", { count: String(lotusConsumerCounts.hoarding) }) }}</span>
                  </div>
                </div>
              </section>
            </div>

            <AbmAgentGrid
              v-else
              :cells="shopCells"
              :columns="shopGridColumns"
              :aria-label="t('bitcoinEconomics.grid.ariaLabel')"
              :legend="shopLegend"
              @select="selectedShopId = $event"
            >
              <template #detail>
                <div class="btc-shop-detail">
                  <div class="btc-shop-detail__top">
                    <strong class="btc-shop-detail__name">
                      {{ selectedShop.name }}
                    </strong>
                    <LotusBadge
                      v-if="selectedShop.id === 0"
                      variant="accent"
                      size="sm"
                    >
                      {{ t("bitcoinEconomics.grid.pinnedBadge") }}
                    </LotusBadge>
                    <LotusBadge
                      :variant="shopBadgeVariant(selectedShop.status)"
                      size="sm"
                    >
                      {{ shopStatusText(selectedShop.status) }}
                    </LotusBadge>
                  </div>
                  <div class="btc-shop-detail__metrics">
                    <span>
                      {{ t("bitcoinEconomics.grid.selectedMargin") }}:
                      <strong>{{ selectedShop.marginPct.toFixed(0) }}%</strong>
                    </span>
                    <span>
                      {{ t("bitcoinEconomics.grid.selectedSales") }}:
                      <strong>{{ selectedShop.monthlySales.toFixed(0) }}</strong>
                    </span>
                  </div>
                </div>
              </template>
            </AbmAgentGrid>

            <LotusCard
              variant="subtle"
              padding="md"
              as="div"
              class="btc-sam-card"
              :class="
                compareLotus
                  ? 'btc-sam-card--dual'
                  : `btc-sam-card--${samShop.status}`
              "
            >
              <template v-if="compareLotus">
                <div class="btc-sam-card__head">
                  <h3 class="btc-sam-card__title">
                    {{ t("bitcoinEconomics.dual.samDualTitle") }}
                  </h3>
                </div>
                <div class="btc-sam-dual">
                  <div
                    class="btc-sam-dual__col"
                    :class="`btc-sam-dual__col--${samShop.status}`"
                  >
                    <div class="btc-sam-dual__head">
                      <span class="btc-sam-dual__label">
                        {{ t("bitcoinEconomics.dual.samBtcHeading") }}
                      </span>
                      <LotusBadge
                        :variant="shopBadgeVariant(samShop.status)"
                        size="sm"
                      >
                        {{ shopStatusText(samShop.status) }}
                      </LotusBadge>
                    </div>
                    <p class="btc-sam-card__body">{{ samLiveBody }}</p>
                  </div>

                  <div class="btc-sam-dual__col btc-sam-dual__col--lotus">
                    <div class="btc-sam-dual__head">
                      <span class="btc-sam-dual__label">
                        {{ t("bitcoinEconomics.dual.samLotusHeading") }}
                      </span>
                      <LotusBadge
                        :variant="shopBadgeVariant(samLotusShop.status)"
                        size="sm"
                      >
                        {{ lotusShopStatusText(samLotusShop.status) }}
                      </LotusBadge>
                    </div>
                    <p class="btc-sam-card__body">{{ samLotusBody }}</p>
                  </div>
                </div>
              </template>

              <template v-else>
                <div class="btc-sam-card__head">
                  <h3 class="btc-sam-card__title">
                    {{ t("bitcoinEconomics.grid.samCardTitle") }}
                  </h3>
                  <LotusBadge
                    :variant="shopBadgeVariant(samShop.status)"
                    size="sm"
                  >
                    {{ shopStatusText(samShop.status) }}
                  </LotusBadge>
                </div>
                <p class="btc-sam-card__body">{{ samLiveBody }}</p>
              </template>
            </LotusCard>
          </div>
        </template>

        <template #tab-ledger>
          <div class="btc-view">
            <header class="btc-view__header">
              <h2 class="btc-view__title">
                {{ t("bitcoinEconomics.ledger.title") }}
              </h2>
              <p class="btc-view__subtitle">
                {{ t("bitcoinEconomics.ledger.subtitle") }}
              </p>
            </header>

            <div class="btc-ledger-flow">
              <div class="btc-ledger-row">
                <div>
                  <p class="btc-ledger-row__label">
                    {{ t("bitcoinEconomics.ledger.step1Label") }}
                  </p>
                  <p class="btc-ledger-row__desc">
                    {{ t("bitcoinEconomics.ledger.step1Desc") }}
                  </p>
                </div>
                <span class="btc-ledger-row__val">
                  {{ coffeeLedger.beansCostBtc.toFixed(2) }} BTC
                </span>
              </div>

              <div class="btc-ledger-row">
                <div>
                  <p class="btc-ledger-row__label">
                    {{ t("bitcoinEconomics.ledger.step2Label") }}
                  </p>
                  <p class="btc-ledger-row__desc">
                    {{
                      t("bitcoinEconomics.ledger.step2Desc", {
                        margin: String(params.merchantMarginPct),
                      })
                    }}
                  </p>
                </div>
                <span class="btc-ledger-row__val">
                  {{ coffeeLedger.expectedRevenueBtc.toFixed(2) }} BTC
                </span>
              </div>

              <div class="btc-ledger-row">
                <div>
                  <p class="btc-ledger-row__label">
                    {{ t("bitcoinEconomics.ledger.step3Label") }}
                  </p>
                  <p class="btc-ledger-row__desc">
                    {{ t("bitcoinEconomics.ledger.step3Desc") }}
                  </p>
                </div>
                <span class="btc-ledger-row__val btc-ledger-row__val--warn">
                  {{
                    coffeeLedger.appreciationDuringCyclePct >= 0 ? "+" : ""
                  }}{{ coffeeLedger.appreciationDuringCyclePct.toFixed(1) }}%
                </span>
              </div>

              <div class="btc-ledger-row btc-ledger-row--total">
                <div>
                  <p class="btc-ledger-row__label">
                    {{ t("bitcoinEconomics.ledger.step4Label") }}
                  </p>
                  <p class="btc-ledger-row__desc">
                    {{ t("bitcoinEconomics.ledger.step4Desc") }}
                  </p>
                </div>
                <div class="btc-ledger-row__end">
                  <span class="btc-ledger-row__val">
                    {{ coffeeLedger.actualRevenueBtc.toFixed(2) }} BTC
                  </span>
                  <LotusBadge :variant="ledgerVerdict.tone" size="sm">
                    {{ t("bitcoinEconomics.ledger.netResultLabel") }}:
                    {{ formattedLedgerProfit }}
                  </LotusBadge>
                </div>
              </div>
            </div>

            <div
              class="btc-verdict"
              :class="`btc-verdict--${ledgerVerdict.tone}`"
              role="status"
            >
              <h3 class="btc-verdict__title">{{ ledgerVerdict.title }}</h3>
              <p class="btc-verdict__body">{{ ledgerVerdict.body }}</p>
            </div>

            <section class="btc-contrast">
              <h3 class="btc-contrast__heading">
                {{ t("bitcoinEconomics.ledger.contrastHeading") }}
              </h3>
              <div class="btc-contrast__grid">
                <LotusCard variant="subtle" padding="sm" as="div">
                  <h4 class="btc-contrast__title">
                    {{ t("bitcoinEconomics.ledger.contrastMonetaryTitle") }}
                  </h4>
                  <p class="btc-contrast__body">
                    {{ t("bitcoinEconomics.ledger.contrastMonetaryBody") }}
                  </p>
                </LotusCard>
                <LotusCard variant="subtle" padding="sm" as="div">
                  <h4 class="btc-contrast__title">
                    {{ t("bitcoinEconomics.ledger.contrastProductivityTitle") }}
                  </h4>
                  <p class="btc-contrast__body">
                    {{ t("bitcoinEconomics.ledger.contrastProductivityBody") }}
                  </p>
                </LotusCard>
                <LotusCard variant="subtle" padding="sm" as="div">
                  <h4 class="btc-contrast__title">
                    {{ t("bitcoinEconomics.ledger.contrastLotusTitle") }}
                  </h4>
                  <p class="btc-contrast__body">
                    {{
                      latest.lotus.shopsOpenPct >= 60
                        ? t("bitcoinEconomics.ledger.contrastLotusBody", {
                            shopsOpen: latest.lotus.shopsOpenPct.toFixed(0),
                          })
                        : t("bitcoinEconomics.ledger.contrastLotusBodyStressed", {
                            shopsOpen: latest.lotus.shopsOpenPct.toFixed(0),
                          })
                    }}
                  </p>
                </LotusCard>
              </div>
            </section>
          </div>
        </template>

        <template #tab-halving>
          <div class="btc-view">
            <header class="btc-view__header">
              <h2 class="btc-view__title">
                {{ t("bitcoinEconomics.halving.title") }}
              </h2>
              <p class="btc-view__subtitle">
                {{ t("bitcoinEconomics.halving.subtitle") }}
              </p>
            </header>

            <AbmSvgChart
              :series="priceSeries"
              :x-labels="xLabels"
              :v-markers="halvingMarkers"
              :aria-label="t('bitcoinEconomics.halving.priceChartAria')"
              :caption="t('bitcoinEconomics.halving.priceChartCaption')"
            />

            <AbmSvgChart
              :series="subsidyVolSeries"
              :x-labels="xLabels"
              :y-min="0"
              :v-markers="halvingMarkers"
              :aria-label="t('bitcoinEconomics.halving.subsidyChartAria')"
              :caption="t('bitcoinEconomics.halving.subsidyChartCaption')"
            />
          </div>
        </template>

        <template #tab-commerce>
          <div class="btc-view">
            <header class="btc-view__header">
              <h2 class="btc-view__title">
                {{ t("bitcoinEconomics.commerce.title") }}
              </h2>
              <p class="btc-view__subtitle">
                {{ t("bitcoinEconomics.commerce.subtitle") }}
              </p>
            </header>

            <div class="btc-stat-strip">
              <div class="btc-stat-pill">
                <span class="btc-stat-pill__label">
                  {{ t("bitcoinEconomics.commerce.statL1Fee") }}
                </span>
                <strong class="btc-stat-pill__val">
                  ${{ latest.l1FeeUsd.toFixed(2) }}
                </strong>
              </div>
              <div class="btc-stat-pill">
                <span class="btc-stat-pill__label">
                  {{ t("bitcoinEconomics.commerce.statChannelCost") }}
                </span>
                <strong class="btc-stat-pill__val">
                  ${{ (latest.l1FeeUsd * 2.5).toFixed(2) }}
                </strong>
              </div>
              <div class="btc-stat-pill">
                <span class="btc-stat-pill__label">
                  {{ t("bitcoinEconomics.commerce.statSpending") }}
                </span>
                <strong class="btc-stat-pill__val">
                  {{ consumerCounts.spendingPct }}%
                </strong>
              </div>
              <div class="btc-stat-pill">
                <span class="btc-stat-pill__label">
                  {{ t("bitcoinEconomics.commerce.statCustodial") }}
                </span>
                <strong class="btc-stat-pill__val">
                  {{ consumerCounts.custodialPct }}%
                </strong>
              </div>
              <div class="btc-stat-pill">
                <span class="btc-stat-pill__label">
                  {{ t("bitcoinEconomics.commerce.statHoarding") }}
                </span>
                <strong class="btc-stat-pill__val">
                  {{ consumerCounts.hoardingPct }}%
                </strong>
              </div>
            </div>

            <AbmSvgChart
              :series="commerceSeries"
              :x-labels="xLabels"
              :y-min="0"
              :v-markers="halvingMarkers"
              :aria-label="t('bitcoinEconomics.commerce.commerceChartAria')"
              :caption="t('bitcoinEconomics.commerce.commerceChartCaption')"
            />

            <AbmSvgChart
              :series="custodialSecuritySeries"
              :x-labels="xLabels"
              :y-min="0"
              :y-max="100"
              :v-markers="halvingMarkers"
              :aria-label="t('bitcoinEconomics.commerce.riskChartAria')"
              :caption="t('bitcoinEconomics.commerce.riskChartCaption')"
            />
          </div>
        </template>
      </LotusTabs>
    </template>

    <template #after>
      <LotusCard variant="default" padding="lg" as="section" class="btc-pincer">
        <LotusBadge variant="warning" size="sm">
          {{ t("bitcoinEconomics.after.stablecoinEyebrow") }}
        </LotusBadge>
        <h2 class="btc-section__title">
          {{ t("bitcoinEconomics.after.stablecoinTitle") }}
        </h2>
        <p class="btc-section__body">
          {{ t("bitcoinEconomics.after.stablecoinBody") }}
        </p>
        <p class="btc-pincer__equation">
          {{ t("bitcoinEconomics.after.stablecoinEquation") }}
        </p>
        <div class="btc-section__actions">
          <NuxtLink :to="lp('/credit-money/')" class="btc-link-btn">
            {{ t("bitcoinEconomics.after.stablecoinLink") }}
          </NuxtLink>
        </div>
      </LotusCard>

      <LotusCard variant="subtle" padding="lg" as="section" class="btc-section">
        <LotusBadge variant="accent" size="sm">
          {{ t("bitcoinEconomics.after.lotusEyebrow") }}
        </LotusBadge>
        <h2 class="btc-section__title">
          {{ t("bitcoinEconomics.after.lotusTitle") }}
        </h2>
        <p class="btc-section__body">
          {{ t("bitcoinEconomics.after.lotusIntro") }}
        </p>
        <div class="btc-three-grid">
          <LotusCard variant="default" padding="md" as="article">
            <h3 class="btc-card-title">
              {{ t("bitcoinEconomics.after.lotusCardFiatTitle") }}
            </h3>
            <p class="btc-card-body">
              {{ t("bitcoinEconomics.after.lotusCardFiatBody") }}
            </p>
          </LotusCard>
          <LotusCard variant="default" padding="md" as="article">
            <h3 class="btc-card-title">
              {{ t("bitcoinEconomics.after.lotusCardWorkTitle") }}
            </h3>
            <p class="btc-card-body">
              {{ t("bitcoinEconomics.after.lotusCardWorkBody") }}
            </p>
          </LotusCard>
          <LotusCard variant="default" padding="md" as="article">
            <h3 class="btc-card-title">
              {{ t("bitcoinEconomics.after.lotusCardBurnTitle") }}
            </h3>
            <p class="btc-card-body">
              {{ t("bitcoinEconomics.after.lotusCardBurnBody") }}
            </p>
          </LotusCard>
        </div>
      </LotusCard>

      <LotusCard variant="default" padding="lg" as="section" class="btc-section">
        <LotusBadge variant="success" size="sm">
          {{ t("bitcoinEconomics.after.healthyEyebrow") }}
        </LotusBadge>
        <h2 class="btc-section__title">
          {{ t("bitcoinEconomics.after.healthyTitle") }}
        </h2>
        <div class="btc-three-grid">
          <div class="btc-rule">
            <h3 class="btc-card-title">
              {{ t("bitcoinEconomics.after.healthyRule1Title") }}
            </h3>
            <p class="btc-card-body">
              {{ t("bitcoinEconomics.after.healthyRule1Body") }}
            </p>
          </div>
          <div class="btc-rule">
            <h3 class="btc-card-title">
              {{ t("bitcoinEconomics.after.healthyRule2Title") }}
            </h3>
            <p class="btc-card-body">
              {{ t("bitcoinEconomics.after.healthyRule2Body") }}
            </p>
          </div>
          <div class="btc-rule">
            <h3 class="btc-card-title">
              {{ t("bitcoinEconomics.after.healthyRule3Title") }}
            </h3>
            <p class="btc-card-body">
              {{ t("bitcoinEconomics.after.healthyRule3Body") }}
            </p>
          </div>
        </div>
        <div class="btc-section__actions">
          <NuxtLink
            :to="lp('/economic-rapture/')"
            class="btc-link-btn btc-link-btn--primary"
          >
            {{ t("bitcoinEconomics.after.ctaRapture") }}
          </NuxtLink>
          <NuxtLink :to="lp('/why-lotus/')" class="btc-link-btn">
            {{ t("bitcoinEconomics.after.ctaWhyLotus") }}
          </NuxtLink>
          <NuxtLink :to="lp('/get-started/')" class="btc-link-btn">
            {{ t("bitcoinEconomics.after.ctaGetStarted") }}
          </NuxtLink>
          <NuxtLink :to="lp('/credit-money/')" class="btc-link-btn">
            {{ t("bitcoinEconomics.after.ctaCreditMoney") }}
          </NuxtLink>
        </div>
      </LotusCard>

      <LotusCard variant="subtle" padding="lg" as="section" class="btc-section">
        <LotusBadge variant="accent" size="sm">
          {{ t("bitcoinEconomics.after.notInfiniteEyebrow") }}
        </LotusBadge>
        <h2 class="btc-section__title">
          {{ t("bitcoinEconomics.after.notInfiniteTitle") }}
        </h2>
        <p class="btc-section__body">
          {{ t("bitcoinEconomics.after.notInfiniteBody1") }}
        </p>
        <p class="btc-section__body">
          {{ t("bitcoinEconomics.after.notInfiniteBody2") }}
        </p>
        <div class="btc-section__actions">
          <a
            href="https://explorer.lotus.net/"
            target="_blank"
            rel="noopener noreferrer"
            class="btc-link-btn btc-link-btn--primary"
          >
            {{ t("bitcoinEconomics.after.ctaExplorer") }}
          </a>
          <NuxtLink :to="lp('/wallets/')" class="btc-link-btn">
            {{ t("bitcoinEconomics.after.ctaVase") }}
          </NuxtLink>
          <NuxtLink :to="lp('/currency-competition/')" class="btc-link-btn">
            {{ t("bitcoinEconomics.after.ctaCurrencyComp") }}
          </NuxtLink>
        </div>
      </LotusCard>

      <LotusCard variant="outlined" padding="lg" as="section" class="btc-refs">
        <h2 class="btc-section__title">
          {{ t("bitcoinEconomics.after.refsTitle") }}
        </h2>
        <p class="btc-section__body">
          {{ t("bitcoinEconomics.after.refsIntro") }}
        </p>
        <ol class="btc-refs__list">
          <li
            v-for="(refItem, idx) in references"
            :key="idx"
            class="btc-refs__item"
          >
            <strong class="btc-refs__citation">
              <a
                :href="refItem.href"
                target="_blank"
                rel="noopener noreferrer"
              >{{ refItem.citation }}</a>
            </strong>
            <span class="btc-refs__note">{{ refItem.note }}</span>
          </li>
        </ol>
      </LotusCard>
    </template>
  </AbmLabShell>
</template>

<style scoped>
.btc-mode {
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-2, 0.5rem);
  padding-bottom: var(--lotus-space-3, 0.75rem);
  border-bottom: 1px solid var(--lotus-border-subtle, #eae4ed);
}

.btc-mode__heading {
  font-size: var(--lotus-text-xs, 0.75rem);
  font-weight: var(--lotus-weight-bold, 700);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--lotus-ink-muted, #62586a);
}

.btc-mode__buttons {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}

.btc-mode__buttons :deep(.btc-mode__btn),
.btc-mode__btn {
  width: 100%;
  height: auto;
  min-height: 2.75rem;
  padding: 0.55rem 0.9rem;
  border-radius: 0.75rem;
  justify-content: flex-start;
  text-align: left;
  white-space: normal;
  line-height: 1.3;
  overflow-wrap: anywhere;
}

.btc-mode__note {
  margin: 0;
  font-size: var(--lotus-text-xs, 0.75rem);
  line-height: 1.5;
  color: var(--lotus-ink-secondary, #4b4252);
}

.btc-view {
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-4, 1rem);
  min-width: 0;
}

.btc-view__header {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.btc-view__title {
  margin: 0;
  font-family: var(--lotus-font-display, var(--sans, sans-serif));
  font-size: clamp(1.15rem, 2vw, 1.45rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-ink, #221c25);
}

.btc-view__subtitle {
  margin: 0;
  font-size: var(--lotus-text-sm, 0.875rem);
  line-height: 1.55;
  color: var(--lotus-ink-secondary, #4b4252);
}

.btc-dual-grids {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--lotus-space-4, 1rem);
  min-width: 0;
}

@media (min-width: 64rem) {
  .btc-dual-grids {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.btc-dual-panel {
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-3, 0.75rem);
  padding: var(--lotus-space-3, 0.75rem);
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
  border-top: 3px solid var(--lotus-border-strong, #beb2c4);
  background-color: var(--lotus-surface, #ffffff);
  min-width: 0;
}

.btc-dual-panel--btc {
  border-top-color: var(--lotus-warning-border, #d97706);
}

.btc-dual-panel--lotus {
  border-top-color: var(--lotus-accent, #6b0080);
}

.btc-dual-panel__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  min-width: 0;
}

.btc-dual-panel__title {
  margin: 0;
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-ink, #221c25);
}

.btc-consumer-strip {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  margin-top: var(--lotus-space-3, 0.75rem);
  padding-top: var(--lotus-space-3, 0.75rem);
  border-top: 1px solid var(--lotus-border, #ddd5e0);
}

.btc-consumer-strip__head {
  font-size: var(--lotus-text-xs, 0.75rem);
  font-weight: var(--lotus-weight-semibold, 600);
  color: var(--lotus-ink-secondary, #4b4252);
}

.btc-consumer-strip__bar {
  display: flex;
  height: 0.55rem;
  border-radius: 999px;
  overflow: hidden;
  background-color: var(--lotus-surface-subtle, #f6f3f8);
}

.btc-consumer-strip__seg {
  height: 100%;
  transition: width 0.18s ease;
}

.btc-consumer-strip__seg--spend {
  background-color: #15803d;
}

.btc-consumer-strip__seg--cust {
  background-color: #d97706;
}

.btc-consumer-strip__seg--hoard {
  background-color: #b91c1c;
}

.btc-consumer-strip__legend {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem 0.75rem;
  font-size: 0.72rem;
  color: var(--lotus-ink-muted, #62586a);
  font-variant-numeric: tabular-nums;
}

.btc-consumer-strip__legend span {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
}

.btc-dot {
  display: inline-block;
  width: 0.5rem;
  height: 0.5rem;
  border-radius: 999px;
  flex-shrink: 0;
}

.btc-dot--spend {
  background-color: #15803d;
}

.btc-dot--cust {
  background-color: #d97706;
}

.btc-dot--hoard {
  background-color: #b91c1c;
}

.btc-shop-detail {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  width: 100%;
  min-width: 0;
}

.btc-shop-detail__top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem;
}

.btc-shop-detail__name {
  font-size: var(--lotus-text-sm, 0.875rem);
  color: var(--lotus-ink, #221c25);
}

.btc-shop-detail__metrics {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 1.25rem;
  font-size: var(--lotus-text-xs, 0.75rem);
  color: var(--lotus-ink-secondary, #4b4252);
  font-variant-numeric: tabular-nums;
}

.btc-sam-card {
  border-left: 4px solid var(--lotus-accent, #6b0080);
}

.btc-sam-card--hodling {
  border-left-color: var(--lotus-danger-border, #b91c1c);
}

.btc-sam-card--usd_only {
  border-left-color: var(--lotus-warning-border, #d97706);
}

.btc-sam-card--open {
  border-left-color: var(--lotus-success-border, #15803d);
}

.btc-sam-card--dual {
  border-left-color: var(--lotus-accent, #6b0080);
}

.btc-sam-dual {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--lotus-space-3, 0.75rem);
  margin-top: 0.5rem;
  min-width: 0;
}

@media (min-width: 48rem) {
  .btc-sam-dual {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.btc-sam-dual__col {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  padding: var(--lotus-space-3, 0.75rem);
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
  border-left: 3px solid var(--lotus-border-strong, #beb2c4);
  background-color: var(--lotus-surface, #ffffff);
  min-width: 0;
}

.btc-sam-dual__col--hodling {
  border-left-color: var(--lotus-danger-border, #b91c1c);
}

.btc-sam-dual__col--usd_only {
  border-left-color: var(--lotus-warning-border, #d97706);
}

.btc-sam-dual__col--open {
  border-left-color: var(--lotus-success-border, #15803d);
}

.btc-sam-dual__col--lotus {
  border-left-color: var(--lotus-accent, #6b0080);
}

.btc-sam-dual__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.45rem;
}

.btc-sam-dual__label {
  font-size: var(--lotus-text-xs, 0.75rem);
  font-weight: var(--lotus-weight-bold, 700);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--lotus-ink-muted, #62586a);
}

.btc-sam-card__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin-bottom: 0.35rem;
}

.btc-sam-card__title {
  margin: 0;
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-ink, #221c25);
}

.btc-sam-card__body {
  margin: 0;
  font-size: var(--lotus-text-sm, 0.875rem);
  line-height: 1.55;
  color: var(--lotus-ink-secondary, #4b4252);
}

.btc-ledger-flow {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--lotus-border, #ddd5e0);
  border-radius: var(--lotus-radius-md, 0.625rem);
  overflow: hidden;
}

.btc-ledger-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.85rem 1rem;
  border-bottom: 1px solid var(--lotus-border-subtle, #eae4ed);
  background-color: var(--lotus-surface, #ffffff);
}

.btc-ledger-row:last-child {
  border-bottom: none;
}

.btc-ledger-row--total {
  background-color: var(--lotus-surface-subtle, #f6f3f8);
}

.btc-ledger-row__label {
  margin: 0;
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-ink, #221c25);
}

.btc-ledger-row__desc {
  margin: 0.15rem 0 0;
  font-size: var(--lotus-text-xs, 0.75rem);
  color: var(--lotus-ink-muted, #62586a);
}

.btc-ledger-row__end {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 0.3rem;
}

.btc-ledger-row__val {
  font-family: var(--lotus-font-mono, ui-monospace, monospace);
  font-size: 1.05rem;
  font-weight: var(--lotus-weight-bold, 700);
  font-variant-numeric: tabular-nums;
  color: var(--lotus-ink, #221c25);
}

.btc-ledger-row__val--warn {
  color: var(--lotus-warning-text, #92400e);
}

.btc-verdict {
  padding: 0.9rem 1rem;
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
}

.btc-verdict--danger {
  border-color: var(--lotus-danger-border, #fca5a5);
  background-color: var(--lotus-danger-bg, #fee2e2);
  color: var(--lotus-danger-text, #991b1b);
}

.btc-verdict--warning {
  border-color: var(--lotus-warning-border, #f59e0b);
  background-color: var(--lotus-warning-bg, #fef3c7);
  color: var(--lotus-warning-text, #92400e);
}

.btc-verdict--success {
  border-color: var(--lotus-success-border, #b7dbc9);
  background-color: var(--lotus-success-bg, #eaf4ef);
  color: var(--lotus-success-text, #1f513b);
}

.btc-verdict__title {
  margin: 0 0 0.25rem;
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-bold, 700);
}

.btc-verdict__body {
  margin: 0;
  font-size: var(--lotus-text-sm, 0.875rem);
  line-height: 1.5;
}

.btc-contrast {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.btc-contrast__heading {
  margin: 0;
  font-size: var(--lotus-text-base, 1rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-ink, #221c25);
}

.btc-contrast__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(13.5rem, 1fr));
  gap: var(--lotus-space-3, 0.75rem);
}

.btc-contrast__title {
  margin: 0 0 0.35rem;
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-ink, #221c25);
}

.btc-contrast__body {
  margin: 0;
  font-size: var(--lotus-text-xs, 0.75rem);
  line-height: 1.55;
  color: var(--lotus-ink-secondary, #4b4252);
}

.btc-stat-strip {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(8.5rem, 1fr));
  gap: 0.5rem;
}

.btc-stat-pill {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  padding: 0.55rem 0.75rem;
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
  background-color: var(--lotus-surface-subtle, #f6f3f8);
}

.btc-stat-pill__label {
  font-size: var(--lotus-text-xs, 0.75rem);
  color: var(--lotus-ink-muted, #62586a);
}

.btc-stat-pill__val {
  font-family: var(--lotus-font-mono, ui-monospace, monospace);
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-bold, 700);
  font-variant-numeric: tabular-nums;
  color: var(--lotus-ink, #221c25);
}

.btc-pincer {
  border-left: 4px solid var(--lotus-warning-border, #f59e0b);
}

.btc-pincer__equation {
  margin: 0.75rem 0;
  padding: 0.75rem 1rem;
  border-radius: var(--lotus-radius-md, 0.625rem);
  background-color: var(--lotus-warning-bg, #fef3c7);
  border: 1px solid var(--lotus-warning-border, #f59e0b);
  color: var(--lotus-warning-text, #92400e);
  font-family: var(--lotus-font-mono, ui-monospace, monospace);
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-bold, 700);
}

.btc-section__title {
  margin: 0.5rem 0 0.5rem;
  font-family: var(--lotus-font-display, var(--sans, sans-serif));
  font-size: clamp(1.3rem, 2.5vw, 1.75rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-ink, #221c25);
}

.btc-section__body {
  margin: 0 0 1rem;
  font-size: var(--lotus-text-base, 1rem);
  line-height: 1.65;
  color: var(--lotus-ink-secondary, #4b4252);
  max-width: 60rem;
}

.btc-three-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr));
  gap: var(--lotus-space-4, 1rem);
}

.btc-rule {
  padding: var(--lotus-space-4, 1rem);
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
  background-color: var(--lotus-surface-subtle, #f6f3f8);
}

.btc-card-title {
  margin: 0 0 0.4rem;
  font-size: var(--lotus-text-base, 1rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-ink, #221c25);
}

.btc-card-body {
  margin: 0;
  font-size: var(--lotus-text-sm, 0.875rem);
  line-height: 1.55;
  color: var(--lotus-ink-secondary, #4b4252);
}

.btc-section__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.65rem;
  margin-top: 1.25rem;
}

.btc-link-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 2.6rem;
  padding: 0.5rem 1.05rem;
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid var(--lotus-border-strong, #beb2c4);
  background-color: var(--lotus-surface, #ffffff);
  color: var(--lotus-ink, #221c25);
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-semibold, 600);
  text-decoration: none;
  transition: background-color 140ms ease, border-color 140ms ease;
}

.btc-link-btn:hover {
  background-color: var(--lotus-surface-subtle, #f6f3f8);
  border-color: var(--lotus-accent, #6b0080);
}

.btc-link-btn--primary {
  background-color: var(--lotus-accent, #6b0080);
  border-color: var(--lotus-accent, #6b0080);
  color: #ffffff;
}

.btc-link-btn--primary:hover {
  background-color: var(--lotus-accent-hover, #510063);
  border-color: var(--lotus-accent-hover, #510063);
}

.btc-refs__list {
  margin: 0;
  padding-left: 1.25rem;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.btc-refs__item {
  font-size: var(--lotus-text-sm, 0.875rem);
  line-height: 1.55;
  color: var(--lotus-ink-secondary, #4b4252);
}

.btc-refs__citation {
  display: block;
  color: var(--lotus-ink, #221c25);
}

.btc-refs__note {
  display: block;
  margin-top: 0.15rem;
}
</style>
