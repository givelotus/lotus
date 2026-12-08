<script setup>
// A small SVG line/area chart. All wording stays outside the SVG (legend, caption,
// accessible label) so translated copy can wrap; the SVG itself carries numbers only.
// Static path geometry is memoized separately from playhead/hover overlays for 60fps scrubbing.
import { ref, computed, useId } from 'vue'

const props = defineProps({
  label: { type: String, required: true },
  x: { type: Object, required: true }, // { min, max, ticks: [{ v, label }], narrowEvery }
  y: { type: Object, required: true }, // { min, max, log, ticks: [{ v, label }] }
  areas: { type: Array, default: () => [] }, // [{ x, low, high, color, opacity }]
  series: { type: Array, default: () => [] }, // [{ x, y, color, width, dash, mark: { x, label, side }, end, name }]
  vlines: { type: Array, default: () => [] }, // [{ x }]
  playhead: { type: Number, default: null }, // Optional live playback x-value (null = full static SSR/no-JS view)
  formatY: { type: Function, default: null }, // Optional value formatter for hover tooltip
})

const uid = useId()
const round = value => Math.round(value * 10) / 10
const hoverXVal = ref(null)
const hoverClientPct = ref(50)

function onPointerMove(ev, d) {
  const svg = ev.currentTarget
  if (!svg) return
  const rect = svg.getBoundingClientRect()
  if (rect.width <= 0) return
  const svgX = ((ev.clientX - rect.left) / rect.width) * d.width
  const frac = (svgX - d.left) / (d.right - d.left)
  if (frac < 0 || frac > 1) {
    hoverXVal.value = null
    return
  }
  const rawX = props.x.min + frac * (props.x.max - props.x.min)
  const maxAllowed = props.playhead !== null ? Math.min(props.playhead, props.x.max) : props.x.max
  hoverXVal.value = rawX > maxAllowed ? maxAllowed : rawX
  hoverClientPct.value = Math.max(8, Math.min(92, frac * 100))
}

function onPointerLeave() {
  hoverXVal.value = null
}

function valueAt(item, x) {
  const index = item.x.findIndex(value => value >= x)
  return item.y[index < 0 ? item.y.length - 1 : index]
}

function buildStatic(width, height, narrow) {
  const margin = { left: narrow ? 58 : 66, right: 14, top: 14, bottom: 30 }
  const plotWidth = width - margin.left - margin.right
  const plotHeight = height - margin.top - margin.bottom
  const scale = props.y.log ? Math.log10 : value => value
  const yLow = scale(props.y.min)
  const ySpan = scale(props.y.max) - yLow
  const X = value => round(margin.left + ((value - props.x.min) / (props.x.max - props.x.min)) * plotWidth)
  const Y = value => round(margin.top + plotHeight
    - ((scale(Math.min(Math.max(value, props.y.min), props.y.max)) - yLow) / ySpan) * plotHeight)
  const line = (xs, ys) => xs.map((x, i) => `${i ? 'L' : 'M'}${X(x)} ${Y(ys[i])}`).join('')
  const clipSeries = (item) => {
    if (!item.clipMax) return { xs: item.x, ys: item.y, clipped: false }
    const xs = [], ys = []
    for (let i = 0; i < item.x.length; i++) {
      const x = item.x[i], y = item.y[i]
      if (y <= props.y.max) {
        xs.push(x)
        ys.push(y)
      } else {
        if (i > 0 && item.y[i - 1] < props.y.max) {
          const prevY = Math.max(item.y[i - 1], props.y.min)
          const frac = (scale(props.y.max) - scale(prevY)) / (scale(y) - scale(prevY))
          xs.push(item.x[i - 1] + frac * (x - item.x[i - 1]))
          ys.push(props.y.max)
        }
        return { xs, ys, clipped: true }
      }
    }
    return { xs, ys, clipped: false }
  }
  const every = narrow ? (props.x.narrowEvery ?? 2) : 1
  return {
    width,
    height,
    left: margin.left,
    right: width - margin.right,
    top: margin.top,
    bottom: margin.top + plotHeight,
    plotWidth,
    plotHeight,
    X,
    Y,
    yTicks: props.y.ticks.map(tick => ({ y: Y(tick.v), label: tick.label })),
    xTicks: props.x.ticks.filter((_, i) => i % every === 0).map(tick => ({ x: X(tick.v), label: tick.label })),
    areas: props.areas.map(area => ({
      d: `${line(area.x, area.high)}${area.x.map((x, i) => [x, area.low[i]]).reverse()
        .map(([x, low]) => `L${X(x)} ${Y(low)}`).join('')}Z`,
      color: area.color,
      opacity: area.opacity ?? 0.14,
    })),
    lines: props.series.map(item => {
      const { xs, ys, clipped } = clipSeries(item)
      const lastX = xs[xs.length - 1]
      const lastY = ys[ys.length - 1]
      return {
        raw: item,
        d: line(xs, ys),
        color: item.color,
        name: item.name || '',
        width: item.width ?? 2.6,
        dash: item.dash,
        markXVal: item.mark?.x ?? null,
        mark: item.mark && {
          x: X(item.mark.x),
          y: Y(valueAt(item, item.mark.x)),
          label: narrow ? '' : item.mark.label,
          side: item.mark.side ?? 'right',
        },
        end: item.end && {
          x: X(lastX) + (clipped ? 8 : 0),
          y: clipped ? Y(lastY) + 14 : Y(lastY) - 9,
          anchor: clipped ? 'start' : 'end',
          label: item.end,
        },
      }
    }),
    vlines: props.vlines.map(item => X(item.x)),
  }
}

// Memoized static geometry (recomputes ONLY when chart data changes, never on playhead/hover)
const staticDrawings = computed(() => [
  { name: 'wide', ...buildStatic(640, 320, false) },
  { name: 'narrow', ...buildStatic(360, 270, true) },
])

// Lightweight reactive overlay (playhead clip + hover crosshair)
const overlays = computed(() => {
  const hasPlayhead = props.playhead !== null && Number.isFinite(props.playhead)
  const playheadClamped = hasPlayhead ? Math.min(Math.max(props.playhead, props.x.min), props.x.max) : null
  const hasHover = hoverXVal.value !== null && Number.isFinite(hoverXVal.value)
  return staticDrawings.value.map(d => {
    const playheadX = hasPlayhead ? d.X(playheadClamped) : null
    const clipW = hasPlayhead ? Math.max(0, playheadX - d.left) : d.plotWidth
    const hoverXCoord = hasHover ? d.X(hoverXVal.value) : null
    return {
      hasPlayhead,
      playheadClamped,
      playheadX,
      clipW,
      hasHover,
      hoverXCoord,
      playYs: hasPlayhead ? d.lines.map(l => d.Y(valueAt(l.raw, playheadClamped))) : [],
      hoverYs: hasHover ? d.lines.map(l => d.Y(valueAt(l.raw, hoverXVal.value))) : [],
    }
  })
})

const hoverReadout = computed(() => {
  if (hoverXVal.value === null) return null
  const d = staticDrawings.value[0]
  if (!d || d.lines.length === 0) return null
  const fmt = props.formatY ?? (v => Number(v).toPrecision(3))
  return {
    year: Math.floor(hoverXVal.value),
    items: d.lines.map(item => ({
      color: item.color,
      name: item.name,
      text: fmt(valueAt(item.raw, hoverXVal.value)),
    })),
  }
})
</script>

<template>
  <div class="rc">
    <svg
      v-for="(d, dIdx) in staticDrawings"
      :key="d.name"
      :class="`rc-${d.name}`"
      :viewBox="`0 0 ${d.width} ${d.height}`"
      role="img"
      :aria-label="label"
      focusable="false"
      @pointermove="onPointerMove($event, d)"
      @pointerdown="onPointerMove($event, d)"
      @pointerleave="onPointerLeave"
    >
      <defs v-if="overlays[dIdx].hasPlayhead">
        <clipPath :id="`${uid}-${d.name}-clip`">
          <rect :x="d.left" :y="d.top - 6" :width="overlays[dIdx].clipW" :height="d.plotHeight + 12" />
        </clipPath>
      </defs>
      <g class="rc-grid">
        <line v-for="tick in d.yTicks" :key="tick.y" :x1="d.left" :x2="d.right" :y1="tick.y" :y2="tick.y" />
      </g>
      <g :clip-path="overlays[dIdx].hasPlayhead ? `url(#${uid}-${d.name}-clip)` : undefined">
        <path v-for="(area, i) in d.areas" :key="`a${i}`" :d="area.d" :fill="area.color" :fill-opacity="area.opacity" />
        <line v-for="x in d.vlines" :key="`v${x}`" class="rc-vline" :x1="x" :x2="x" :y1="d.top" :y2="d.bottom" />
        <path
          v-for="(item, i) in d.lines"
          :key="`l${i}`"
          :d="item.d"
          fill="none"
          :stroke="item.color"
          :stroke-width="item.width"
          :stroke-dasharray="item.dash"
          stroke-linejoin="round"
          stroke-linecap="round"
        />
      </g>
      <template v-if="overlays[dIdx].hasPlayhead">
        <line class="rc-playhead" :x1="overlays[dIdx].playheadX" :x2="overlays[dIdx].playheadX" :y1="d.top" :y2="d.bottom" />
        <circle
          v-for="(item, i) in d.lines"
          :key="`p${i}`"
          class="rc-dot"
          :cx="overlays[dIdx].playheadX"
          :cy="overlays[dIdx].playYs[i]"
          r="4.2"
          :fill="item.color"
        />
      </template>
      <template v-if="overlays[dIdx].hasHover">
        <line class="rc-hoverline" :x1="overlays[dIdx].hoverXCoord" :x2="overlays[dIdx].hoverXCoord" :y1="d.top" :y2="d.bottom" />
        <circle
          v-for="(item, i) in d.lines"
          :key="`h${i}`"
          class="rc-dot"
          :cx="overlays[dIdx].hoverXCoord"
          :cy="overlays[dIdx].hoverYs[i]"
          r="4.8"
          :fill="item.color"
        />
      </template>
      <line class="rc-axis" :x1="d.left" :x2="d.right" :y1="d.bottom" :y2="d.bottom" />
      <g class="rc-ticks">
        <text v-for="tick in d.yTicks" :key="`y${tick.y}`" :x="d.left - 8" :y="tick.y + 4" text-anchor="end">{{ tick.label }}</text>
        <text v-for="tick in d.xTicks" :key="`x${tick.x}`" :x="tick.x" :y="d.bottom + 20" text-anchor="middle">{{ tick.label }}</text>
      </g>
      <template v-for="(item, i) in d.lines" :key="`m${i}`">
        <g v-if="item.mark && (!overlays[dIdx].hasPlayhead || overlays[dIdx].playheadClamped >= item.markXVal)">
          <circle class="rc-dot" :cx="item.mark.x" :cy="item.mark.y" r="5.5" :fill="item.color" />
          <text
            v-if="item.mark.label"
            class="rc-mark"
            :x="item.mark.x + (item.mark.side === 'left' ? -11 : 11)"
            :y="item.mark.y + (item.mark.side === 'left' ? -8 : 5)"
            :text-anchor="item.mark.side === 'left' ? 'end' : 'start'"
          >{{ item.mark.label }}</text>
        </g>
        <text
          v-if="item.end && (!overlays[dIdx].hasPlayhead || overlays[dIdx].playheadClamped >= props.x.max - 0.5)"
          class="rc-mark"
          :x="item.end.x"
          :y="item.end.y"
          :text-anchor="item.end.anchor || 'end'"
          :style="{ fill: item.color }"
        >{{ item.end.label }}</text>
      </template>
    </svg>
    <div
      v-if="hoverReadout"
      class="rc-tooltip"
      :style="{ left: `${hoverClientPct}%` }"
      aria-live="polite"
    >
      <strong class="rc-tooltip-yr">{{ hoverReadout.year }}</strong>
      <div v-for="(item, idx) in hoverReadout.items" :key="idx" class="rc-tooltip-row">
        <i class="rc-tooltip-sw" :style="{ background: item.color }" />
        <span v-if="item.name">{{ item.name }}:</span>
        <strong>{{ item.text }}</strong>
      </div>
    </div>
  </div>
</template>

<style scoped>
.rc {
  position: relative;
  container: rc / inline-size;
}
.rc svg {
  display: block;
  width: 100%;
  height: auto;
  overflow: visible;
  cursor: crosshair;
  touch-action: pan-y;
}
.rc-hoverline {
  stroke: #221c25;
  stroke-width: 1.2;
  stroke-dasharray: 3 3;
  opacity: 0.6;
}
.rc-tooltip {
  position: absolute;
  top: 0.35rem;
  transform: translateX(-50%);
  pointer-events: none;
  z-index: 10;
  padding: 0.4rem 0.65rem;
  border-radius: 0.55rem;
  border: 1px solid #d5c5de;
  background: rgba(255, 255, 255, 0.96);
  box-shadow: 0 6px 18px rgba(34, 28, 37, 0.14);
  font-size: 0.76rem;
  line-height: 1.35;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.rc-tooltip-yr {
  display: block;
  margin-bottom: 0.15rem;
  color: #6b0080;
}
.rc-tooltip-row {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  color: #221c25;
}
.rc-tooltip-sw {
  width: 0.5rem;
  height: 0.5rem;
  border-radius: 999px;
  flex: none;
}
.rc-wide {
  display: none !important;
}
@container rc (min-width: 31rem) {
  .rc-wide {
    display: block !important;
  }
  .rc-narrow {
    display: none !important;
  }
}
.rc-grid line {
  stroke: #efe8f1;
  stroke-width: 1;
}
.rc-axis {
  stroke: #b9adbf;
  stroke-width: 1;
}
.rc-vline {
  stroke: #6a6170;
  stroke-width: 1.2;
  stroke-dasharray: 4 4;
}
.rc-playhead {
  stroke: #6b0080;
  stroke-width: 1.8;
  opacity: 0.72;
}
.rc-ticks text {
  fill: #6a6170;
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}
.rc-dot {
  stroke: #fff;
  stroke-width: 2.5;
}
.rc-mark {
  font-size: 13.5px;
  font-weight: 800;
  fill: #221c25;
  paint-order: stroke;
  stroke: #fff;
  stroke-width: 4px;
  stroke-linejoin: round;
}
</style>
