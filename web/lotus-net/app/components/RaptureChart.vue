<script setup>
// A small SVG line/area chart. All wording stays outside the SVG (legend, caption,
// accessible label) so translated copy can wrap; the SVG itself carries numbers only.
// It renders a wide and a narrow drawing and shows the one that fits its container.
import { useId } from 'vue'

const props = defineProps({
  label: { type: String, required: true },
  x: { type: Object, required: true }, // { min, max, ticks: [{ v, label }], narrowEvery }
  y: { type: Object, required: true }, // { min, max, log, ticks: [{ v, label }] }
  areas: { type: Array, default: () => [] }, // [{ x, low, high, color, opacity }]
  series: { type: Array, default: () => [] }, // [{ x, y, color, width, dash, mark: { x, label, side }, end }]
  vlines: { type: Array, default: () => [] }, // [{ x }]
  playhead: { type: Number, default: null }, // Optional live playback x-value (null = full static SSR/no-JS view)
})

const uid = useId()
const round = value => Math.round(value * 10) / 10

function draw(width, height, narrow) {
  const margin = { left: narrow ? 58 : 66, right: 14, top: 14, bottom: 30 }
  const plotWidth = width - margin.left - margin.right
  const plotHeight = height - margin.top - margin.bottom
  const scale = props.y.log ? Math.log10 : value => value
  const yLow = scale(props.y.min)
  const ySpan = scale(props.y.max) - yLow
  const X = value => round(margin.left + (value - props.x.min) / (props.x.max - props.x.min) * plotWidth)
  const Y = value => round(margin.top + plotHeight
    - (scale(Math.min(Math.max(value, props.y.min), props.y.max)) - yLow) / ySpan * plotHeight)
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
  const valueAt = (item, x) => {
    const index = item.x.findIndex(value => value >= x)
    return item.y[index < 0 ? item.y.length - 1 : index]
  }
  const every = narrow ? (props.x.narrowEvery ?? 2) : 1
  const hasPlayhead = props.playhead !== null && Number.isFinite(props.playhead)
  const playheadClamped = hasPlayhead ? Math.min(Math.max(props.playhead, props.x.min), props.x.max) : null
  const playheadX = hasPlayhead ? X(playheadClamped) : null
  const clipW = hasPlayhead ? Math.max(0, playheadX - margin.left) : plotWidth
  return {
    width,
    height,
    left: margin.left,
    right: width - margin.right,
    top: margin.top,
    bottom: margin.top + plotHeight,
    plotHeight,
    hasPlayhead,
    playheadX,
    clipW,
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
      const curY = hasPlayhead ? Y(valueAt(item, playheadClamped)) : null
      return {
        d: line(xs, ys),
        color: item.color,
        width: item.width ?? 2.6,
        dash: item.dash,
        curY,
        mark: item.mark && (!hasPlayhead || playheadClamped >= item.mark.x) && {
          x: X(item.mark.x),
          y: Y(valueAt(item, item.mark.x)),
          label: narrow ? '' : item.mark.label,
          side: item.mark.side ?? 'right',
        },
        end: item.end && (!hasPlayhead || playheadClamped >= props.x.max - 0.5) && {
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

const drawings = computed(() => [
  { name: 'wide', ...draw(640, 320, false) },
  { name: 'narrow', ...draw(360, 270, true) },
])
</script>

<template>
  <div class="rc">
    <svg
      v-for="d in drawings"
      :key="d.name"
      :class="`rc-${d.name}`"
      :viewBox="`0 0 ${d.width} ${d.height}`"
      role="img"
      :aria-label="label"
      focusable="false"
    >
      <defs v-if="d.hasPlayhead">
        <clipPath :id="`${uid}-${d.name}-clip`">
          <rect :x="d.left" :y="d.top - 6" :width="d.clipW" :height="d.plotHeight + 12" />
        </clipPath>
      </defs>
      <g class="rc-grid">
        <line v-for="tick in d.yTicks" :key="tick.y" :x1="d.left" :x2="d.right" :y1="tick.y" :y2="tick.y" />
      </g>
      <template v-if="d.hasPlayhead">
        <path
          v-for="(item, i) in d.lines"
          :key="`g${i}`"
          :d="item.d"
          fill="none"
          :stroke="item.color"
          :stroke-width="item.width"
          :stroke-dasharray="item.dash"
          stroke-opacity="0.16"
          stroke-linejoin="round"
          stroke-linecap="round"
        />
      </template>
      <g :clip-path="d.hasPlayhead ? `url(#${uid}-${d.name}-clip)` : undefined">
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
      <template v-if="d.hasPlayhead">
        <line class="rc-playhead" :x1="d.playheadX" :x2="d.playheadX" :y1="d.top" :y2="d.bottom" />
        <circle
          v-for="(item, i) in d.lines"
          :key="`p${i}`"
          class="rc-dot"
          :cx="d.playheadX"
          :cy="item.curY"
          r="4.2"
          :fill="item.color"
        />
      </template>
      <line class="rc-axis" :x1="d.left" :x2="d.right" :y1="d.bottom" :y2="d.bottom" />
      <g class="rc-ticks">
        <text v-for="tick in d.yTicks" :key="`y${tick.y}`" :x="d.left - 8" :y="tick.y + 4" text-anchor="end">{{ tick.label }}</text>
        <text v-for="tick in d.xTicks" :key="`x${tick.x}`" :x="tick.x" :y="d.bottom + 20" text-anchor="middle">{{ tick.label }}</text>
      </g>
      <template v-for="(item, i) in d.lines" :key="`m${i}`">
        <g v-if="item.mark">
          <circle class="rc-dot" :cx="item.mark.x" :cy="item.mark.y" r="5.5" :fill="item.color" />
          <text
            v-if="item.mark.label"
            class="rc-mark"
            :x="item.mark.x + (item.mark.side === 'left' ? -11 : 11)"
            :y="item.mark.y + (item.mark.side === 'left' ? -8 : 5)"
            :text-anchor="item.mark.side === 'left' ? 'end' : 'start'"
          >{{ item.mark.label }}</text>
        </g>
        <text v-if="item.end" class="rc-mark" :x="item.end.x" :y="item.end.y" :text-anchor="item.end.anchor || 'end'" :style="{ fill: item.color }">{{ item.end.label }}</text>
      </template>
    </svg>
  </div>
</template>

<style scoped>
.rc {
  container: rc / inline-size;
}
.rc svg {
  display: block;
  width: 100%;
  height: auto;
  overflow: visible;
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
