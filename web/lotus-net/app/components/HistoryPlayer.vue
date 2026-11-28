<script setup>
import { chapters, illustrations } from '../data/history.js'

const props = defineProps({ active: { type: Number, required: true } })
const dialog = ref(null)
const launcher = ref(null)
const playToggle = ref(null)
const stageScroll = ref(null)
const ready = ref(false)
const presented = ref(false)
const playing = ref(false)
const finished = ref(false)
const index = ref(-1)
const speed = ref('normal')
const origin = {
  id: 'before-bitcoin',
  date: 'Before 2008',
  title: 'Before Bitcoin',
  paragraphs: ['Some people worked on keeping payments private. Others worked on making digital money scarce or keeping a shared record nobody could quietly rewrite. Bitcoin brought several of those ideas together.'],
}
const scene = computed(() => chapters[index.value] ?? origin)
const artwork = computed(() => illustrations[scene.value.id])
const speeds = {
  slow: { label: 'Slow', minimum: 4700, wordsPerMinute: 355, rail: '1.7s' },
  normal: { label: 'Normal', minimum: 3400, wordsPerMinute: 720, rail: '1s' },
  fast: { label: 'Fast', minimum: 2300, wordsPerMinute: 1250, rail: '.55s' },
}

let timer
let startedAt = 0
let elapsed = 0

function sceneDuration(pace) {
  const { wordsPerMinute, minimum } = speeds[pace]
  const words = (scene.value.title + ' ' + scene.value.paragraphs[0]).split(/\s+/).length
  return Math.max(minimum, words * 60000 / wordsPerMinute)
}

function schedule() {
  clearTimeout(timer)
  if (!playing.value) return
  startedAt = performance.now()
  timer = setTimeout(() => {
    if (index.value < chapters.length - 1) {
      goTo(index.value + 1)
    } else {
      elapsed = 0
      playing.value = false
      finished.value = true
    }
  }, Math.max(0, sceneDuration(speed.value) - elapsed))
}

function goTo(next) {
  index.value = next
  elapsed = 0
  finished.value = false
  stageScroll.value?.scrollTo(0, 0)
  schedule()
}

function pause() {
  if (!playing.value) return
  elapsed += performance.now() - startedAt
  playing.value = false
  clearTimeout(timer)
}

function toggle() {
  if (playing.value) {
    pause()
    return
  }
  if (finished.value) goTo(-1)
  playing.value = true
  schedule()
}

async function open() {
  if (presented.value) return
  const anchor = window.location.hash.slice(1)
  const linkedChapter = chapters.findIndex(chapter => chapter.id === anchor)
  const visibleChapter = window.scrollY > 1 ? props.active : -1
  goTo(linkedChapter >= 0 ? linkedChapter : visibleChapter)
  presented.value = true
  await nextTick()
  dialog.value.showModal()
  toggle()
  playToggle.value?.focus({ preventScroll: true })
}

function close() {
  pause()
  dialog.value.close()
  presented.value = false
  launcher.value?.focus({ preventScroll: true })
}

function cancel() {
  if (playing.value) pause()
  else close()
}

function pauseWhenHidden() {
  if (document.hidden) pause()
}

watch(speed, (pace, previous) => {
  const time = elapsed + (playing.value ? performance.now() - startedAt : 0)
  elapsed = Math.min(1, time / sceneDuration(previous)) * sceneDuration(pace)
  schedule()
})

onMounted(() => {
  ready.value = true
  document.addEventListener('visibilitychange', pauseWhenHidden)
})
onBeforeUnmount(() => {
  clearTimeout(timer)
  document.removeEventListener('visibilitychange', pauseWhenHidden)
})
</script>

<template>
  <button ref="launcher" class="player-launch" type="button" aria-haspopup="dialog" :disabled="!ready" @click="open">Play timeline</button>
  <dialog ref="dialog" class="history-stage" aria-label="Timeline playback" @cancel.prevent="cancel">
    <div class="stage-layout" :style="{ '--rail-speed': speeds[speed].rail }" :class="{ 'stage-playing': playing }">
      <div class="stage-rail" aria-hidden="true"></div>
      <div ref="stageScroll" class="stage-scroll" @wheel.passive="pause" @touchmove.passive="pause">
        <Transition v-if="presented" name="stage-fade" mode="out-in">
          <article :key="scene.id" class="stage-scene" :aria-labelledby="'stage-' + scene.id">
            <p class="stage-date">{{ scene.date }}</p>
            <div class="stage-copy">
              <h2 :id="'stage-' + scene.id">{{ scene.title }}</h2>
              <p>{{ scene.paragraphs[0] }}</p>
              <a :href="'#' + scene.id" @click="close">Read full chapter</a>
            </div>
            <HistoryIllustration v-if="artwork" :scene="artwork" />
          </article>
        </Transition>
      </div>
      <div class="player-controls" role="group" aria-label="History playback">
        <progress :value="index + 1" :max="chapters.length" aria-label="Chapter progress"></progress>
        <div class="player-buttons">
          <button type="button" :disabled="index < 0" aria-label="Previous chapter" @click="goTo(index - 1)">‹</button>
          <button ref="playToggle" type="button" class="player-primary" @click="toggle">
            {{ playing ? 'Pause' : finished ? 'Replay' : 'Resume' }}
          </button>
          <button type="button" :disabled="index === chapters.length - 1" aria-label="Next chapter" @click="goTo(index + 1)">›</button>
          <select v-model="speed" aria-label="Playback speed">
            <option v-for="(pace, key) in speeds" :key="key" :value="key">{{ pace.label }}</option>
          </select>
          <button type="button" aria-label="Close timeline player" @click="close">×</button>
        </div>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
.player-launch, .player-controls button, .player-controls select {
  min-block-size: 44px;
  min-inline-size: 44px;
  padding: .25rem .6rem;
  border: 1px solid #a36f98;
  border-radius: .4rem;
  color: #fff3e6;
  background: #3e2642;
  font: inherit;
  font-size: .9rem;
}
.player-launch, .player-controls button { cursor: pointer; }
.player-launch, .player-controls .player-primary {
  color: #301d35;
  border-color: #f6cfad;
  background: #f6cfad;
  font-weight: 750;
}
.player-launch {
  position: fixed;
  z-index: 6;
  inset: auto max(.65rem, env(safe-area-inset-right)) max(.65rem, env(safe-area-inset-bottom)) auto;
  padding-inline: .85rem;
  box-shadow: 0 .3rem 1rem #28192d33;
}
.history-stage {
  --actor-ink: #794f76;
  color: #3e2340;
  width: 100%;
  height: 100%;
  max-width: none;
  max-height: none;
  margin: 0;
  padding: 0;
  border: 0;
  background: #fbf7f3;
  overflow: hidden;
}
.history-stage::backdrop { background: #28192d; }
.stage-layout {
  position: relative;
  display: grid;
  grid-template-rows: minmax(0, 1fr) auto;
  height: 100%;
  background: radial-gradient(ellipse at 50% 0, #f3e2ea, transparent 67%);
}
.stage-scroll { overflow: auto; overscroll-behavior: contain; }
.stage-rail {
  position: absolute;
  inset: 0 auto 0 50%;
  width: 3px;
  background: repeating-linear-gradient(180deg, #9d668e 0 10px, #d6b2cd 10px 14px, transparent 14px 23px);
  animation: stage-rail var(--rail-speed) linear infinite paused;
  pointer-events: none;
}
.stage-playing .stage-rail { animation-play-state: running; }
@keyframes stage-rail { from { background-position: 0 23px; } to { background-position: 0 0; } }
.stage-scene {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(4.5rem, 11rem) minmax(0, 1fr);
  grid-template-rows: auto auto;
  align-items: start;
  column-gap: clamp(.65rem, 2vw, 1.6rem);
  width: min(92%, 75rem);
  margin-inline: auto;
  padding-block: clamp(2.25rem, 12vh, 7rem) 2rem;
}
.stage-date {
  grid-area: 1 / 1 / 2 / -1;
  justify-self: center;
  margin-block: 0 clamp(1.3rem, 6vh, 4.5rem);
  padding: .32rem .75rem;
  border-radius: 999px;
  color: #fff3e6;
  background: #48264b;
  text-align: center;
  font-size: .9rem;
  font-weight: 750;
}
.stage-copy { grid-column: 1; min-width: 0; overflow-wrap: anywhere; }
.stage-copy h2 {
  margin: 0 0 .7rem;
  color: inherit;
  font-size: clamp(1.85rem, 4.5vw, 3.6rem);
  line-height: 1.04;
}
.stage-copy p { max-width: 48ch; margin-block: 0 .8rem; }
.stage-scene .history-illustration { grid-column: 3; min-width: 0; }
.stage-scene .scene-portrait { grid-column: 2; }
.stage-scene :deep(.city-backdrop) {
  width: 100%;
  max-height: 44vh;
  object-fit: cover;
}
.stage-fade-enter-active, .stage-fade-leave-active { transition: opacity .18s ease; }
.stage-fade-enter-from, .stage-fade-leave-to { opacity: 0; }
.player-controls {
  position: relative;
  padding: .5rem max(.65rem, env(safe-area-inset-right)) max(.65rem, env(safe-area-inset-bottom)) max(.65rem, env(safe-area-inset-left));
  background: #28192d;
}
.player-buttons {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: .3rem;
}
.player-controls progress {
  display: block;
  width: min(100%, 24rem);
  height: .35rem;
  margin: 0 auto .5rem;
  accent-color: #eab484;
}
.player-launch:disabled, .player-controls button:disabled { opacity: .55; cursor: default; }
.player-controls :is(button, select):focus-visible { outline: 2px solid #edb784; outline-offset: 2px; }
@media (max-width: 56rem) {
  .stage-rail { left: clamp(.5rem, 3vw, 1.5rem); }
  .stage-scene {
    grid-template-columns: minmax(0, 1fr);
    width: auto;
    margin-inline: clamp(1.35rem, 6vw, 3rem) .9rem;
    padding-block: 1rem;
  }
  .stage-date {
    grid-column: 1;
    justify-self: start;
    margin-block-end: 1rem;
  }
  .stage-scene .history-illustration { grid-column: 1; margin-top: 1rem; }
  .stage-scene :deep(.city-backdrop) { max-height: 30vh; }
  .stage-scene :deep(.scene-art) { min-height: 6rem; }
}
@media (prefers-reduced-motion: reduce) {
  .stage-rail { animation: none; }
  .stage-fade-enter-active, .stage-fade-leave-active { transition: none; }
}
</style>
