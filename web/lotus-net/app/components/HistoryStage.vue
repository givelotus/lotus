<script setup>
import { historyStops, chapterVisuals } from '../data/history.js'

const props = defineProps({
  position: { type: Number, default: 0 },
  reducedMotion: { type: Boolean, default: false },
})
const stage = ref(null)
const pointedChapter = ref(null)
const focusedChapter = ref(null)
const chapters = historyStops.slice(1)
const slots = [[21, 23], [79, 50], [21, 77]]
const clamp = value => Math.max(0, Math.min(1, value))
const current = computed(() => Math.round(props.position))
const cards = computed(() => chapters
  .slice(Math.max(0, current.value - 1), current.value + 2)
  .map((chapter, offset) => {
    const index = Math.max(0, current.value - 1) + offset
    const elapsed = props.position - index
    const [left, top] = slots[index % slots.length]
    const side = left < 50 ? -1 : 1
    const opacity = props.reducedMotion ? 1 : clamp((1.5 - Math.abs(elapsed)) / .38)
    const flight = props.reducedMotion ? 0 : (1 - opacity) ** 2
    const x = left + side * flight * 65
    const y = top - Math.sign(elapsed) * flight * 12
    const dateY = 50 - elapsed * 27
    return { chapter, index, opacity, x, y, dateY, edgeX: x - side * 17 }
  }))
const tracedChapter = computed(() => [focusedChapter.value, pointedChapter.value]
  .find(id => cards.value.some(card => card.chapter.id === id && card.opacity >= .85)))
const backdrop = computed(() => {
  const chapter = chapters[current.value]
  const visual = chapter.art ?? chapterVisuals[chapter.id]
  return visual?.image ? { kind: visual.kind, src: '/assets/history/' + visual.image + '.webp' } : null
})

watch(cards, async next => {
  const canTrace = id => next.some(card => card.chapter.id === id && card.opacity >= .85)
  if (pointedChapter.value && !canTrace(pointedChapter.value)) pointedChapter.value = null

  const focused = document.activeElement
  const id = focused?.dataset.stageChapter
  if (!id || !stage.value?.contains(focused) || canTrace(id)) return

  await nextTick()
  // A focused card can leave the stage while the reader wheels or scrubs.
  // Yield if they have already chosen another control.
  if (document.activeElement === focused || document.activeElement === document.body) {
    stage.value?.querySelector('.stage-card[aria-current]')?.focus({ preventScroll: true })
  }
})
</script>

<template>
  <aside ref="stage" class="history-stage" aria-label="Scrolling chapter timeline">
    <div class="stage-frame">
      <Transition name="stage-backdrop">
        <img v-if="backdrop" :key="backdrop.src" class="stage-backdrop" :data-stage-art="backdrop.kind"
          :src="backdrop.src" alt="" loading="lazy" decoding="async" />
      </Transition>
      <div class="stage-present" aria-hidden="true"></div>
      <svg class="stage-rail" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <line x1="50" x2="50" y1="0" y2="100" class="stage-axis" />
        <line v-for="card in cards" :key="card.chapter.id" :data-connector="card.chapter.id"
          x1="50" :y1="card.dateY" :x2="card.edgeX" :y2="card.y"
          :opacity="card.opacity" :data-traced="card.chapter.id === tracedChapter"
          class="stage-connector" :class="{ 'stage-connector-current': card.index === current }" />
      </svg>
      <div v-for="card in cards" :id="'stage-date-' + card.chapter.id" :key="card.chapter.id"
        :data-tick="card.chapter.id" :data-traced="card.chapter.id === tracedChapter" class="stage-date" :class="{ 'stage-date-current': card.index === current }"
        :style="{ top: card.dateY + '%', opacity: card.opacity }" aria-hidden="true">
        {{ card.chapter.date }}
      </div>
      <a v-for="card in cards" :key="card.chapter.id" :data-stage-chapter="card.chapter.id"
        class="stage-card" :class="{ 'stage-card-current': card.index === current }"
        :href="'#' + card.chapter.id" :style="{ left: card.x + '%', top: card.y + '%', opacity: card.opacity }"
        :inert="card.opacity < .85" :aria-current="card.index === current ? 'location' : undefined"
        :aria-describedby="'stage-date-' + card.chapter.id"
        @pointerenter="pointedChapter = card.chapter.id" @pointerleave="pointedChapter = null"
        @focus="focusedChapter = card.chapter.id" @blur="focusedChapter = null">
        <span class="stage-card-title">{{ card.chapter.title }}</span>
      </a>
    </div>
  </aside>
</template>

<style scoped>
.history-stage {
  position: sticky;
  top: clamp(.65rem, 3vh, 1.8rem);
  height: min(92vh, 49rem);
  min-width: 0;
}
.stage-frame {
  position: relative;
  isolation: isolate;
  height: 100%;
  overflow: clip;
  border: 1px solid #e6d7e2;
  border-radius: 1.5rem;
  background: radial-gradient(ellipse at 50% 50%, #fcf8f4, #f0e5ec);
}
.stage-backdrop, .stage-rail, .stage-present {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.stage-backdrop { object-fit: cover; opacity: .24; }
.stage-backdrop[data-stage-art="artifact"], .stage-backdrop[data-stage-art="portrait"] {
  object-fit: contain;
  padding: 12% 14%;
  opacity: .22;
}
.stage-backdrop-enter-active, .stage-backdrop-leave-active { transition: opacity .22s ease; }
.stage-backdrop-enter-from, .stage-backdrop-leave-to { opacity: 0; }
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
.stage-connector { stroke: #ad81a1; }
.stage-connector-current { stroke: #754169; stroke-width: 2; }
.stage-connector[data-traced="true"] { stroke: #702064; stroke-width: 3; }
.stage-date, .stage-card {
  position: absolute;
  transform: translate(-50%, -50%);
}
.stage-date {
  left: 50%;
  max-width: 23%;
  padding: .3rem .5rem;
  border: 1px solid var(--timeline-line);
  border-radius: .7rem;
  background: var(--timeline-paper);
  color: var(--timeline-ink);
  font-size: .78rem;
  font-weight: 750;
  font-variant-numeric: tabular-nums;
  line-height: 1.2;
  text-align: center;
  text-wrap: balance;
}
.stage-date-current { background: var(--timeline-ink); color: #fff7ee; border-color: var(--timeline-ink); }
.stage-date[data-traced="true"] {
  outline: 2px solid #702064;
  outline-offset: 2px;
}
.stage-card {
  display: grid;
  align-content: center;
  inline-size: 34%;
  min-block-size: 4.25rem;
  padding: .68rem .78rem;
  border: 1px solid #d2b9cc;
  border-radius: .75rem;
  background: #fffcf9;
  color: var(--timeline-ink);
  box-shadow: 0 .32rem 1.3rem #48244a12;
  text-decoration: none;
  overflow-wrap: anywhere;
}
.stage-card-current { border-color: #8a4c7e; box-shadow: 0 .38rem 1.35rem #48244a25; }
.stage-card-title { font-size: clamp(.82rem, 1.14vw, 1.08rem); font-weight: 750; line-height: 1.2; }
.stage-card:hover, .stage-card:focus-visible { color: #750087; border-color: currentColor; }
@media (prefers-reduced-motion: reduce) {
  .stage-backdrop-enter-active, .stage-backdrop-leave-active { transition: none; }
}
</style>
