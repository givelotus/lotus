<script setup lang="ts">
import { computed, ref } from "vue";

export type AbmMarkerShape = "circle" | "square" | "diamond" | "triangle" | "ring";

export interface AbmChartSeries {
  id: string;
  label: string;
  color: string;
  dashed?: boolean;
  dashArray?: string;
  marker?: AbmMarkerShape;
  suffix?: string;
  values: number[];
}

const DEFAULT_MARKERS: readonly AbmMarkerShape[] = [
  "square",
  "circle",
  "triangle",
  "diamond",
  "ring",
];

function resolveMarker(item: AbmChartSeries, index: number): AbmMarkerShape {
  return item.marker ?? DEFAULT_MARKERS[index % DEFAULT_MARKERS.length]!;
}

function resolveDashArray(item: AbmChartSeries): string | undefined {
  if (item.dashArray !== undefined) return item.dashArray || undefined;
  return item.dashed ? "6 5" : undefined;
}

function markerShapePath(shape: AbmMarkerShape, cx: number, cy: number, r: number): string {
  if (shape === "square") {
    const s = round1(r * 0.85);
    return `M${round1(cx - s)} ${round1(cy - s)}H${round1(cx + s)}V${round1(cy + s)}H${round1(cx - s)}Z`;
  }
  if (shape === "diamond") {
    const d = round1(r * 1.15);
    return `M${round1(cx)} ${round1(cy - d)}L${round1(cx + d)} ${round1(cy)}L${round1(cx)} ${round1(cy + d)}L${round1(cx - d)} ${round1(cy)}Z`;
  }
  if (shape === "triangle") {
    const h = round1(r * 1.15);
    const w = round1(r * 1.1);
    return `M${round1(cx)} ${round1(cy - h)}L${round1(cx + w)} ${round1(cy + h * 0.75)}H${round1(cx - w)}Z`;
  }
  // circle or ring
  return `M${round1(cx - r)} ${round1(cy)}a${r} ${r} 0 1 0 ${round1(r * 2)} 0a${r} ${r} 0 1 0 ${round1(-r * 2)} 0`;
}

export interface AbmChartMarker {
  index: number;
  label: string;
}

const props = withDefaults(
  defineProps<{
    series: AbmChartSeries[];
    xLabels: string[];
    yMin?: number;
    yMax?: number;
    ySuffix?: string;
    yFormatter?: (value: number) => string;
    vMarkers?: AbmChartMarker[];
    ariaLabel: string;
    caption?: string;
  }>(),
  {
    yMin: undefined,
    yMax: undefined,
    ySuffix: "",
    yFormatter: undefined,
    vMarkers: () => [],
    caption: undefined,
  },
);

const round1 = (value: number) => Math.round(value * 10) / 10;

function formatNumber(value: number, span: number): string {
  if (!Number.isFinite(value)) return "0";
  const abs = Math.abs(value);
  if (abs >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(abs >= 10_000_000 ? 0 : 1)}M`;
  }
  if (abs >= 10_000) {
    return `${(value / 1_000).toFixed(0)}k`;
  }
  if (abs >= 1_000) {
    return `${(value / 1_000).toFixed(1)}k`;
  }
  if (span < 1) return value.toFixed(2);
  if (span < 10) return value.toFixed(1);
  return String(Math.round(value));
}

const bounds = computed(() => {
  const allValues: number[] = [];
  for (const s of props.series) {
    for (const v of s.values) {
      if (Number.isFinite(v)) allValues.push(v);
    }
  }
  const rawMin = props.yMin ?? (allValues.length ? Math.min(...allValues) : 0);
  const rawMax = props.yMax ?? (allValues.length ? Math.max(...allValues) : 100);
  if (rawMin === rawMax) {
    const pad = rawMin === 0 ? 1 : Math.abs(rawMin) * 0.1;
    return { min: rawMin - pad, max: rawMax + pad };
  }
  return rawMin < rawMax
    ? { min: rawMin, max: rawMax }
    : { min: rawMax, max: rawMin };
});

const maxPoints = computed(() => {
  const seriesMax = props.series.reduce(
    (acc, s) => Math.max(acc, s.values.length),
    0,
  );
  return Math.max(seriesMax, props.xLabels.length);
});

function buildDrawing(width: number, height: number, narrow: boolean) {
  const margin = {
    left: props.yFormatter ? (narrow ? 64 : 76) : narrow ? 48 : 58,
    right: 14,
    top: props.vMarkers.length > 0 ? 22 : 14,
    bottom: 28,
  };
  const plotWidth = width - margin.left - margin.right;
  const plotHeight = height - margin.top - margin.bottom;
  const { min: yLow, max: yHigh } = bounds.value;
  const ySpan = yHigh - yLow || 1;
  const count = maxPoints.value;
  const xDenom = Math.max(1, count - 1);

  const X = (index: number) =>
    count <= 1
      ? round1(margin.left + plotWidth / 2)
      : round1(margin.left + (index / xDenom) * plotWidth);

  const Y = (value: number) => {
    const clamped = Math.min(Math.max(value, yLow), yHigh);
    return round1(margin.top + plotHeight - ((clamped - yLow) / ySpan) * plotHeight);
  };

  const ySteps = narrow ? 3 : 4;
  const yTicks = Array.from({ length: ySteps + 1 }, (_, i) => {
    const v = yLow + (ySpan * i) / ySteps;
    return {
      y: Y(v),
      label: props.yFormatter
        ? props.yFormatter(v)
        : `${formatNumber(v, ySpan)}${props.ySuffix}`,
    };
  });

  const targetXTicks = narrow ? 4 : 6;
  const xTickIndices = new Set<number>();
  if (props.xLabels.length > 0) {
    xTickIndices.add(0);
    xTickIndices.add(props.xLabels.length - 1);
    const step = Math.max(
      1,
      Math.ceil((props.xLabels.length - 1) / Math.max(1, targetXTicks - 1)),
    );
    for (let i = step; i < props.xLabels.length - 1; i += step) {
      xTickIndices.add(i);
    }
  }
  const xTicks = Array.from(xTickIndices)
    .sort((a, b) => a - b)
    .map((index) => ({
      index,
      x: X(index),
      label: props.xLabels[index] ?? String(index),
    }));

  const lines = props.series.map((item, sIdx) => {
    const segments: string[] = [];
    const validPoints: { x: number; y: number }[] = [];
    let lastPoint: { x: number; y: number } | null = null;
    let penDown = false;
    for (let i = 0; i < item.values.length; i++) {
      const v = item.values[i];
      if (typeof v === "number" && Number.isFinite(v)) {
        const px = X(i);
        const py = Y(v);
        segments.push(`${penDown ? "L" : "M"}${px} ${py}`);
        lastPoint = { x: px, y: py };
        validPoints.push(lastPoint);
        penDown = true;
      } else {
        penDown = false;
      }
    }
    const shape = resolveMarker(item, sIdx);
    const samplePoints: { x: number; y: number }[] = [];
    if (validPoints.length >= 6) {
      for (const frac of [0.22, 0.48, 0.74]) {
        const pt = validPoints[Math.round(frac * (validPoints.length - 1))];
        if (pt) samplePoints.push(pt);
      }
    }
    return {
      id: item.id,
      d: segments.join(""),
      color: item.color,
      dashed: Boolean(item.dashed),
      dashArray: resolveDashArray(item),
      marker: shape,
      samplePoints,
      lastPoint,
    };
  });

  const markers = props.vMarkers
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
    lines,
    markers,
  };
}

const hoverIndex = ref<number | null>(null);
const highlightedSeriesId = ref<string | null>(null);

function onPointerMove(
  ev: PointerEvent,
  d: { width: number; left: number; right: number },
) {
  const el = ev.currentTarget as SVGSVGElement | null;
  if (!el) return;
  const count = maxPoints.value;
  if (count <= 0) return;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0) return;
  const svgX = ((ev.clientX - rect.left) / rect.width) * d.width;
  const plotW = Math.max(1, d.right - d.left);
  const frac = Math.min(1, Math.max(0, (svgX - d.left) / plotW));
  hoverIndex.value = count <= 1 ? 0 : Math.round(frac * (count - 1));
}

function onPointerLeave() {
  hoverIndex.value = null;
}

const drawings = computed(() => [
  { name: "wide", ...buildDrawing(640, 290, false) },
  { name: "narrow", ...buildDrawing(360, 235, true) },
]);

const hoveredXLabel = computed(() => {
  const idx = hoverIndex.value;
  if (idx === null) return null;
  return props.xLabels[idx] ?? `M${idx}`;
});

const legendItems = computed(() => {
  const span = bounds.value.max - bounds.value.min;
  const idx = hoverIndex.value;
  return props.series.map((item, sIdx) => {
    let val: number | null = null;
    if (idx !== null) {
      const hv = item.values[idx];
      if (typeof hv === "number" && Number.isFinite(hv)) {
        val = hv;
      }
    } else {
      for (let i = item.values.length - 1; i >= 0; i--) {
        const v = item.values[i];
        if (typeof v === "number" && Number.isFinite(v)) {
          val = v;
          break;
        }
      }
    }
    const suffix = item.suffix ?? props.ySuffix;
    return {
      id: item.id,
      label: item.label,
      color: item.color,
      dashed: Boolean(item.dashed),
      dashArray: resolveDashArray(item),
      marker: resolveMarker(item, sIdx),
      latest:
        val !== null
          ? props.yFormatter
            ? props.yFormatter(val)
            : `${formatNumber(val, span)}${suffix}`
          : "—",
    };
  });
});

function hoverPointFor(
  d: ReturnType<typeof buildDrawing>,
  seriesIdx: number,
): { x: number; y: number; color: string } | null {
  const idx = hoverIndex.value;
  if (idx === null) return null;
  const item = props.series[seriesIdx];
  if (!item) return null;
  const v = item.values[idx];
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  const count = maxPoints.value;
  const xDenom = Math.max(1, count - 1);
  const plotWidth = d.right - d.left;
  const plotHeight = d.bottom - d.top;
  const { min: yLow, max: yHigh } = bounds.value;
  const ySpan = yHigh - yLow || 1;
  const x =
    count <= 1
      ? round1(d.left + plotWidth / 2)
      : round1(d.left + (idx / xDenom) * plotWidth);
  const clamped = Math.min(Math.max(v, yLow), yHigh);
  const y = round1(d.top + plotHeight - ((clamped - yLow) / ySpan) * plotHeight);
  return { x, y, color: item.color };
}

function hoverXFor(d: ReturnType<typeof buildDrawing>): number | null {
  const idx = hoverIndex.value;
  if (idx === null) return null;
  const count = maxPoints.value;
  const xDenom = Math.max(1, count - 1);
  const plotWidth = d.right - d.left;
  return count <= 1
    ? round1(d.left + plotWidth / 2)
    : round1(d.left + (idx / xDenom) * plotWidth);
}
</script>

<template>
  <figure class="abm-chart">
    <div v-if="legendItems.length > 0" class="abm-chart__legend" role="list">
      <span
        v-if="xLabels.length > 0"
        class="abm-chart__hover-pill"
        :class="{ 'abm-chart__hover-pill--active': Boolean(hoveredXLabel) }"
      >
        {{ hoveredXLabel || xLabels[xLabels.length - 1] }}
      </span>
      <div
        v-for="item in legendItems"
        :key="item.id"
        class="abm-chart__legend-item"
        :class="{
          'abm-chart__legend-item--dim':
            highlightedSeriesId !== null && highlightedSeriesId !== item.id,
          'abm-chart__legend-item--active': highlightedSeriesId === item.id,
        }"
        role="listitem"
        tabindex="0"
        @mouseenter="highlightedSeriesId = item.id"
        @mouseleave="highlightedSeriesId = null"
        @focus="highlightedSeriesId = item.id"
        @blur="highlightedSeriesId = null"
      >
        <svg
          class="abm-chart__swatch-svg"
          viewBox="0 0 28 14"
          width="28"
          height="14"
          aria-hidden="true"
        >
          <line
            x1="1"
            y1="7"
            x2="27"
            y2="7"
            :stroke="item.color"
            stroke-width="2.4"
            :stroke-dasharray="item.dashArray"
            stroke-linecap="round"
          />
          <path
            :d="markerShapePath(item.marker, 14, 7, 3.6)"
            :fill="item.marker === 'ring' ? '#ffffff' : item.color"
            :stroke="item.marker === 'ring' ? item.color : '#ffffff'"
            :stroke-width="item.marker === 'ring' ? 2 : 1.1"
          />
        </svg>
        <span class="abm-chart__legend-label">{{ item.label }}</span>
        <span class="abm-chart__legend-value">{{ item.latest }}</span>
      </div>
    </div>

    <div class="abm-chart__frame">
      <svg
        v-for="d in drawings"
        :key="d.name"
        :class="`abm-chart__svg abm-chart__svg--${d.name}`"
        :viewBox="`0 0 ${d.width} ${d.height}`"
        role="img"
        :aria-label="ariaLabel"
        focusable="false"
        @pointermove="onPointerMove($event, d)"
        @pointerleave="onPointerLeave"
      >
        <g class="abm-chart__grid">
          <line
            v-for="tick in d.yTicks"
            :key="`g-${tick.y}`"
            :x1="d.left"
            :x2="d.right"
            :y1="tick.y"
            :y2="tick.y"
          />
        </g>

        <g v-for="marker in d.markers" :key="`vm-${marker.num}`">
          <line
            class="abm-chart__vline"
            :x1="marker.x"
            :x2="marker.x"
            :y1="d.top"
            :y2="d.bottom"
          />
          <circle
            class="abm-chart__vbadge"
            :cx="marker.x"
            :cy="d.top - 9"
            r="7.5"
          />
          <text
            class="abm-chart__vnum"
            :x="marker.x"
            :y="d.top - 5.5"
            text-anchor="middle"
          >{{ marker.num }}</text>
        </g>

        <g
          v-for="line in d.lines"
          :key="line.id"
          class="abm-chart__series-group"
          :style="{
            opacity:
              highlightedSeriesId !== null && highlightedSeriesId !== line.id
                ? 0.18
                : 1,
          }"
        >
          <path
            :d="line.d"
            fill="none"
            :stroke="line.color"
            :stroke-width="highlightedSeriesId === line.id ? 3.4 : 2.5"
            :stroke-dasharray="line.dashArray"
            stroke-linejoin="round"
            stroke-linecap="round"
          />

          <path
            v-for="(pt, pIdx) in line.samplePoints"
            :key="`sp-${line.id}-${pIdx}`"
            :d="markerShapePath(line.marker, pt.x, pt.y, 3.8)"
            :fill="line.marker === 'ring' ? '#ffffff' : line.color"
            :stroke="line.marker === 'ring' ? line.color : '#ffffff'"
            :stroke-width="line.marker === 'ring' ? 2 : 1.2"
          />

          <path
            v-if="line.lastPoint"
            class="abm-chart__dot"
            :d="markerShapePath(line.marker, line.lastPoint.x, line.lastPoint.y, 4.4)"
            :fill="line.marker === 'ring' ? '#ffffff' : line.color"
            :stroke="line.marker === 'ring' ? line.color : '#ffffff'"
            :stroke-width="line.marker === 'ring' ? 2.2 : 1.4"
          />
        </g>

        <g v-if="hoverXFor(d) !== null" class="abm-chart__crosshair" aria-hidden="true">
          <line
            class="abm-chart__cursor-line"
            :x1="hoverXFor(d)!"
            :x2="hoverXFor(d)!"
            :y1="d.top"
            :y2="d.bottom"
          />
          <template v-for="(line, sIdx) in d.lines" :key="`hp-${line.id}`">
            <path
              v-if="hoverPointFor(d, sIdx)"
              class="abm-chart__hover-dot"
              :d="markerShapePath(line.marker, hoverPointFor(d, sIdx)!.x, hoverPointFor(d, sIdx)!.y, 5.4)"
              :fill="line.marker === 'ring' ? '#ffffff' : hoverPointFor(d, sIdx)!.color"
              :stroke="line.marker === 'ring' ? hoverPointFor(d, sIdx)!.color : '#ffffff'"
              :stroke-width="line.marker === 'ring' ? 2.5 : 1.8"
            />
          </template>
        </g>

        <line
          class="abm-chart__axis"
          :x1="d.left"
          :x2="d.right"
          :y1="d.bottom"
          :y2="d.bottom"
        />

        <g class="abm-chart__ticks">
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

    <div v-if="vMarkers.length > 0" class="abm-chart__markers" role="list">
      <div
        v-for="(marker, idx) in vMarkers"
        :key="`ml-${idx}-${marker.index}`"
        class="abm-chart__marker-item"
        role="listitem"
      >
        <span class="abm-chart__marker-num" aria-hidden="true">{{ idx + 1 }}</span>
        <span class="abm-chart__marker-label">{{ marker.label }}</span>
      </div>
    </div>

    <figcaption v-if="caption" class="abm-chart__caption">
      {{ caption }}
    </figcaption>
  </figure>
</template>

<style scoped>
.abm-chart {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-3, 0.75rem);
  min-width: 0;
}

.abm-chart__legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--lotus-space-2, 0.5rem) var(--lotus-space-4, 1rem);
  min-width: 0;
}

.abm-chart__hover-pill {
  font-family: var(--lotus-font-mono, ui-monospace, monospace);
  font-size: var(--lotus-text-xs, 0.75rem);
  font-weight: 700;
  padding: 0.1rem 0.5rem;
  min-width: 4.5rem;
  text-align: center;
  border-radius: 999px;
  background: var(--lotus-surface-subtle, #f6f3f8);
  color: var(--lotus-text-muted, #5f566b);
  border: 1px solid var(--lotus-border, #ddd5e0);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  flex-shrink: 0;
}

.abm-chart__hover-pill--active {
  background: var(--lotus-accent-bg, #f7eefa);
  color: var(--lotus-accent-text, #6b0080);
  border-color: var(--lotus-accent-border, #d9b3e3);
}

.abm-chart__swatch-svg {
  flex: 0 0 auto;
  display: block;
}

.abm-chart__legend-item {
  cursor: pointer;
  padding: 0.1rem 0.35rem;
  margin: -0.1rem -0.35rem;
  border-radius: 0.4rem;
  transition: opacity 0.15s ease, background-color 0.15s ease;
}

.abm-chart__legend-item--dim {
  opacity: 0.38;
}

.abm-chart__legend-item--active {
  background: var(--lotus-surface-subtle, #f6f3f8);
}

.abm-chart__series-group {
  transition: opacity 0.15s ease;
}

.abm-chart__cursor-line {
  stroke: var(--lotus-accent, #6b0080);
  stroke-width: 1.5;
  stroke-dasharray: 4 3;
  opacity: 0.8;
  pointer-events: none;
}

.abm-chart__hover-dot {
  stroke: #ffffff;
  stroke-width: 2;
  pointer-events: none;
}

.abm-chart__legend-item {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  font-size: var(--lotus-text-xs, 0.75rem);
  color: var(--lotus-ink-secondary, #4b4252);
  min-width: 0;
}

.abm-chart__line-sample {
  width: 1.15rem;
  height: 0;
  border-top: 2.5px solid var(--sample-color);
  flex-shrink: 0;
}

.abm-chart__line-sample--dashed {
  border-top-style: dashed;
}

.abm-chart__legend-label {
  overflow-wrap: anywhere;
}

.abm-chart__legend-value {
  font-family: var(--lotus-font-mono, ui-monospace, monospace);
  font-weight: var(--lotus-weight-bold, 700);
  font-variant-numeric: tabular-nums;
  font-feature-settings: "tnum" 1;
  color: var(--lotus-ink, #221c25);
}

.abm-chart__frame {
  container: abm-chart / inline-size;
  width: 100%;
  min-width: 0;
}

.abm-chart__svg {
  display: block;
  width: 100%;
  height: auto;
  overflow: visible;
}

.abm-chart__svg--wide {
  display: none;
}

@container abm-chart (min-width: 30rem) {
  .abm-chart__svg--wide {
    display: block;
  }

  .abm-chart__svg--narrow {
    display: none;
  }
}

.abm-chart__grid line {
  stroke: var(--lotus-border-subtle, #eae4ed);
  stroke-width: 1;
}

.abm-chart__axis {
  stroke: var(--lotus-border-strong, #beb2c4);
  stroke-width: 1;
}

.abm-chart__vline {
  stroke: var(--lotus-ink-muted, #62586a);
  stroke-width: 1.25;
  stroke-dasharray: 4 4;
}

.abm-chart__vbadge {
  fill: var(--lotus-surface-subtle, #f6f3f8);
  stroke: var(--lotus-border-strong, #beb2c4);
  stroke-width: 1;
}

.abm-chart__vnum {
  fill: var(--lotus-ink, #221c25);
  font-family: var(--lotus-font-mono, ui-monospace, monospace);
  font-size: 9.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.abm-chart__ticks text {
  fill: var(--lotus-ink-muted, #62586a);
  font-family: var(--lotus-font-sans, sans-serif);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}

.abm-chart__dot {
  stroke: var(--lotus-surface, #ffffff);
  stroke-width: 2;
}

.abm-chart__markers {
  display: flex;
  flex-wrap: wrap;
  gap: var(--lotus-space-2, 0.5rem) var(--lotus-space-3, 0.75rem);
  min-width: 0;
}

.abm-chart__marker-item {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  font-size: var(--lotus-text-xs, 0.75rem);
  color: var(--lotus-ink-secondary, #4b4252);
  min-width: 0;
}

.abm-chart__marker-num {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.15rem;
  height: 1.15rem;
  border-radius: 9999px;
  background-color: var(--lotus-surface-subtle, #f6f3f8);
  border: 1px solid var(--lotus-border-strong, #beb2c4);
  font-family: var(--lotus-font-mono, ui-monospace, monospace);
  font-size: 0.7rem;
  font-weight: 700;
  color: var(--lotus-ink, #221c25);
  flex-shrink: 0;
}

.abm-chart__marker-label {
  overflow-wrap: anywhere;
}

.abm-chart__caption {
  font-size: var(--lotus-text-xs, 0.75rem);
  line-height: 1.5;
  color: var(--lotus-ink-muted, #62586a);
  overflow-wrap: anywhere;
}
</style>
