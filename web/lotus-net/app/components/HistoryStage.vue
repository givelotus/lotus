<script setup>
const props = defineProps({
  entries: { type: Array, required: true },
  position: { type: Number, required: true },
  enabled: { type: Boolean, default: false },
})

const ease = value => {
  const t = Math.max(0, Math.min(1, value))
  return t * t * (3 - 2 * t)
}
const attraction = .32
const range = 1.65
const current = computed(() => Math.round(props.position))
const cards = computed(() => {
  const first = Math.max(0, Math.ceil(props.position - range))
  const last = Math.min(props.entries.length - 1, Math.floor(props.position + range))
  const visible = new Map()
  for (let index = first; index <= last; index++) {
    const chapter = props.entries[index]
    const side = index % 2 ? 1 : -1
    const elapsed = props.position - index
    const distance = Math.abs(elapsed)
    const spotlight = 1 - ease((distance - attraction) / .63)
    const opacity = ease((range - distance) / .6)
    const flight = 1 - opacity
    const x = 50 + side * (25 + flight ** 2 * 68)
    const top = 9 + (elapsed < 0 ? 47 : -6) * (1 - spotlight)
    visible.set(chapter.id, {
      chapter, index, opacity, x, top, height: 40 + 42 * spotlight,
      dateY: 50 - elapsed * 28, edgeX: x - side * 19,
    })
  }
  return visible
})
</script>

<template>
  <section v-show="enabled" class="history-stage" aria-label="Scrolling chapter timeline">
    <div class="stage-frame">
      <div class="stage-present" aria-hidden="true"></div>
      <svg class="stage-rail" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <line x1="50" x2="50" y1="0" y2="100" class="stage-axis" />
        <line v-for="card in cards.values()" :key="card.chapter.id"
          x1="50" :y1="card.dateY" :x2="card.edgeX" :y2="card.top + 4"
          :data-connector="card.chapter.id" :opacity="card.opacity"
          class="stage-connector" :class="{ 'stage-connector-current': card.index === current }" />
      </svg>
      <template v-for="card in cards.values()" :key="card.chapter.id">
        <div v-if="card.chapter.date" class="stage-date" aria-hidden="true"
          :class="{ 'stage-date-current': card.index === current }" :data-tick="card.chapter.id"
          :style="{ top: card.dateY + '%', opacity: card.opacity }">
          {{ card.chapter.date }}
        </div>
      </template>
      <div v-for="(chapter, index) in entries" :id="'stage-body-' + chapter.id" :key="chapter.id"
        v-show="cards.has(chapter.id)" class="stage-card" :class="{ 'stage-card-current': index === current }"
        :inert="(cards.get(chapter.id)?.opacity ?? 0) < .8" :tabindex="index === current ? 0 : undefined"
        :role="index === current && chapter.title ? 'region' : undefined"
        :aria-label="index === current ? chapter.title : undefined"
        :data-stage-chapter="chapter.id" :aria-current="index === current ? 'location' : undefined"
        :style="cards.has(chapter.id) ? {
          left: cards.get(chapter.id).x + '%',
          top: cards.get(chapter.id).top + '%',
          maxBlockSize: cards.get(chapter.id).height + '%',
          opacity: cards.get(chapter.id).opacity,
        } : undefined" />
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
  min-block-size: 4.75rem;
  transform: translateX(-50%);
  contain: layout;
  overflow: hidden scroll;
  border: 1px solid #d2b9cc;
  border-radius: 1rem;
  scrollbar-gutter: stable;
  background: #fffcf9;
  box-shadow: 0 .32rem 1.3rem #48244a12;
}
.stage-card::-webkit-scrollbar { width: .75rem; }
.stage-card::-webkit-scrollbar-track { background: #ebdde8; }
.stage-card::-webkit-scrollbar-thumb {
  border: 2px solid #ebdde8;
  border-radius: .5rem;
  background: #8a4c7e;
}
@supports not selector(::-webkit-scrollbar) {
  .stage-card { scrollbar-color: #8a4c7e #ebdde8; }
}
.stage-card-current {
  border-color: #8a4c7e;
  box-shadow: 0 .38rem 1.35rem #48244a25;
}
.stage-card:focus-within { border-color: #702064; outline: 2px solid #702064; }
</style>
