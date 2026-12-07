<script setup lang="ts">
import { computed } from "vue";

export interface AbmChartSeries {
  id: string;
  label: string;
  color: string;
  dashed?: boolean;
  values: number[];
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
    vMarkers?: AbmChartMarker[];
    ariaLabel: string;
    caption?: string;
  }>(),
  {
    yMin: undefined,
    yMax: undefined,
    ySuffix: "",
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
    left: narrow ? 48 : 58,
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
      label: `${formatNumber(v, ySpan)}${props.ySuffix}`,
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

  const lines = props.series.map((item) => {
    const segments: string[] = [];
    let lastPoint: { x: number; y: number } | null = null;
    let penDown = false;
    for (let i = 0; i < item.values.length; i++) {
      const v = item.values[i];
      if (typeof v === "number" && Number.isFinite(v)) {
        const px = X(i);
        const py = Y(v);
        segments.push(`${penDown ? "L" : "M"}${px} ${py}`);
        lastPoint = { x: px, y: py };
        penDown = true;
      } else {
        penDown = false;
      }
    }
    return {
      id: item.id,
      d: segments.join(""),
      color: item.color,
      dashed: Boolean(item.dashed),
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

const drawings = computed(() => [
  { name: "wide", ...buildDrawing(640, 290, false) },
  { name: "narrow", ...buildDrawing(360, 235, true) },
]);

const legendItems = computed(() => {
  const span = bounds.value.max - bounds.value.min;
  return props.series.map((item) => {
    let latest: number | null = null;
    for (let i = item.values.length - 1; i >= 0; i--) {
      const v = item.values[i];
      if (typeof v === "number" && Number.isFinite(v)) {
        latest = v;
        break;
      }
    }
    return {
      id: item.id,
      label: item.label,
      color: item.color,
      dashed: Boolean(item.dashed),
      latest: latest !== null ? `${formatNumber(latest, span)}${props.ySuffix}` : "—",
    };
  });
});
</script>

<template>
  <figure class="abm-chart">
    <div v-if="legendItems.length > 0" class="abm-chart__legend" role="list">
      <div
        v-for="item in legendItems"
        :key="item.id"
        class="abm-chart__legend-item"
        role="listitem"
      >
        <span
          class="abm-chart__line-sample"
          :class="{ 'abm-chart__line-sample--dashed': item.dashed }"
          :style="{ '--sample-color': item.color }"
          aria-hidden="true"
        />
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
          class="abm-chart__dot"
          :cx="line.lastPoint?.x ?? 0"
          :cy="line.lastPoint?.y ?? 0"
          r="4"
          :fill="line.color"
        />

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
  gap: var(--lotus-space-2, 0.5rem) var(--lotus-space-4, 1rem);
  min-width: 0;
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
