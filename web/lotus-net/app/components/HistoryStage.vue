<script setup>
const props = defineProps({
  entries: { type: Array, required: true },
  position: { type: Number, required: true },
  enabled: { type: Boolean, default: false },
})

const clamp = value => Math.max(0, Math.min(1, value))
const current = computed(() => Math.round(props.position))
const cards = computed(() => props.entries.map((chapter, index) => {
  const side = index % 2 ? 1 : -1
  const elapsed = props.position - index
  const role = -Math.sign(elapsed) * clamp((Math.abs(elapsed) - .36) / .6)
  const opacity = clamp((1.65 - Math.abs(elapsed)) / .6)
  const flight = 1 - opacity
  const x = 50 + side * (25 + flight ** 2 * 68)
  const y = 50 + role * 25 + Math.sign(elapsed) * flight * 6
  return { chapter, index, x, y, opacity, dateY: 50 - elapsed * 28, edgeX: x - side * 19 }
}))
</script>

<template>
  <section v-show="enabled" class="history-stage" aria-label="Scrolling chapter timeline">
    <div class="stage-frame">
      <div class="stage-present" aria-hidden="true"></div>
      <svg class="stage-rail" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <line x1="50" x2="50" y1="0" y2="100" class="stage-axis" />
        <template v-for="card in cards" :key="card.chapter.id">
          <line v-if="card.opacity > 0" x1="50" :y1="card.dateY" :x2="card.edgeX" :y2="card.y"
            :data-connector="card.chapter.id" :opacity="card.opacity"
            class="stage-connector" :class="{ 'stage-connector-current': card.index === current }" />
        </template>
      </svg>
      <template v-for="card in cards" :key="card.chapter.id">
        <div v-if="card.opacity > .05 && card.chapter.date" class="stage-date" aria-hidden="true"
          :class="{ 'stage-date-current': card.index === current }" :data-tick="card.chapter.id"
          :style="{ top: card.dateY + '%', opacity: card.opacity }">
          {{ card.chapter.date }}
        </div>
        <div :id="'stage-body-' + card.chapter.id" v-show="card.opacity > .05"
          class="stage-card" :class="{ 'stage-card-current': card.index === current }"
          :inert="card.opacity < .8" :tabindex="card.index === current ? 0 : undefined" :data-stage-chapter="card.chapter.id"
          :aria-current="card.index === current ? 'location' : undefined"
          :style="{ left: card.x + '%', top: card.y + '%', opacity: card.opacity }" />
      </template>
    </div>
  </section>
</template>

<style scoped>
.history-stage {
  position: sticky;
  inset-block-start: .5rem;
  height: calc(100dvh - 1rem);
  margin-block-end: calc(-100dvh + 1rem);
  z-index: 2;
}
.stage-frame {
  position: relative;
  isolation: isolate;
  height: 100%;
  overflow: clip;
  border: 1px solid #e6d7e2;
  border-radius: 1.35rem;
  background: radial-gradient(ellipse at 50% 50%, #fcf8f4, #f0e5ec);
}
.stage-rail, .stage-present {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.stage-present {
  top: 50%;
  height: 1px;
  background: linear-gradient(90deg, transparent, #a8709b55, transparent);
}
.stage-axis, .stage-connector {
  vector-effect: non-scaling-stroke;
  stroke: var(--timeline-line);
  stroke-width: 1.5;
}
.stage-axis { stroke-width: 2; }
.stage-connector-current { stroke: #754169; stroke-width: 2; }
.stage-date, .stage-card {
  position: absolute;
  transform: translate(-50%, -50%);
}
.stage-date {
  left: 50%;
  z-index: 1;
  max-width: 12%;
  padding: .28rem .5rem;
  border: 1px solid var(--timeline-line);
  border-radius: .7rem;
  background: var(--timeline-paper);
  color: var(--timeline-ink);
  font-size: .79rem;
  font-weight: 750;
  line-height: 1.2;
  text-align: center;
  text-wrap: balance;
  pointer-events: none;
}
.stage-date-current {
  background: var(--timeline-ink);
  color: #fff7ee;
  border-color: var(--timeline-ink);
}
.stage-card {
  inline-size: 38%;
  max-block-size: 41%;
  overflow: auto;
  border: 1px solid #d2b9cc;
  border-radius: 1rem;
  scrollbar-gutter: stable;
  background: #fffcf9;
  box-shadow: 0 .32rem 1.3rem #48244a12;
}
.stage-card-current {
  max-block-size: 86%;
  border-color: #8a4c7e;
  box-shadow: 0 .38rem 1.35rem #48244a25;
}
.stage-card:focus-within { border-color: #702064; outline: 2px solid #702064; }
</style>
