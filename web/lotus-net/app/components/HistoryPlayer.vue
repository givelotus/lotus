<script setup>
import { historyStops } from '../data/history.js'

const props = defineProps({ active: { type: Number, required: true } })
const ready = ref(false)
const expanded = ref(false)
const playing = ref(false)
const finished = ref(false)
const rates = [[25, 'Slow'], [78, 'Normal'], [110, 'Fast'], [220, 'Scan']]
const speed = ref(rates[1][0])
const controls = ref(null)
const launch = ref(null)
const toggle = ref(null)
const current = computed(() => historyStops[props.active])
const checkpoints = historyStops.length
watch(() => props.active, index => {
  if (index < checkpoints - 1) finished.value = false
})
let frame = 0
let at = 0
let target = 0
let lastScroll = 0
let distance = 0
let reduced
let end = 0
let layoutObserver

function pause() {
  playing.value = false
  cancelAnimationFrame(frame)
  frame = 0
}

function scrollEnd() {
  const end = document.getElementById('history-end')
  const limit = window.innerHeight - Math.min(controls.value.offsetHeight + 30, window.innerHeight * .44)
  return Math.min(document.documentElement.scrollHeight - window.innerHeight,
    end.getBoundingClientRect().bottom + window.scrollY - limit)
}

function measureEnd() {
  if (playing.value) end = scrollEnd()
}

function tick(now) {
  if (Math.abs(lastScroll - window.scrollY) > 2) {
    pause()
    return
  }
  // Allow slow frames to keep the chosen pace and bound jumps after a stall.
  const travel = Math.min(now - at, 250) * speed.value / 1000
  at = now
  if (reduced.matches) {
    distance += travel
    const step = window.innerHeight * .45
    if (distance >= step) {
      target += step
      distance -= step
    }
  } else {
    target += travel
  }
  const next = Math.min(end, target)
  if (Math.abs(window.scrollY - next) > .9) {
    window.scrollTo({ top: next, behavior: 'instant' })
    lastScroll = window.scrollY
  }
  if (target >= end) {
    finished.value = true
    pause()
    return
  }
  frame = requestAnimationFrame(tick)
}

async function togglePlayback() {
  if (playing.value) {
    pause()
    return
  }
  const opening = !expanded.value
  expanded.value = true
  await nextTick()
  end = scrollEnd()
  if (window.scrollY >= end - 2) {
    document.getElementById('before-bitcoin').scrollIntoView({ behavior: 'instant' })
  }
  target = lastScroll = window.scrollY
  at = performance.now()
  distance = 0
  finished.value = false
  playing.value = true
  if (opening) toggle.value.focus({ preventScroll: true })
  frame = requestAnimationFrame(tick)
}

async function close() {
  pause()
  expanded.value = false
  await nextTick()
  const button = launch.value
  const { top, bottom } = button.getBoundingClientRect()
  if (top >= 0 && bottom <= window.innerHeight) {
    button.focus({ preventScroll: true })
    return
  }
  const focusTarget = [
    document.getElementById(current.value?.id ?? 'history-opening'),
    document.querySelector('#money-prelude-title'),
    document.querySelector('#history-end > a'),
    ...document.querySelectorAll('#site-masthead, #before-bitcoin, .history-chapter, footer'),
  ].find(element => {
    const bounds = element?.getBoundingClientRect()
    return bounds && bounds.top < window.innerHeight && bounds.bottom > 0
  })
  if (!focusTarget) return
  if (!focusTarget.matches('a[href], summary, [tabindex]')) focusTarget.tabIndex = -1
  focusTarget.focus({ preventScroll: true })
}

function jump(offset) {
  pause()
  finished.value = false
  if (props.active === 0 && offset < 0) {
    window.scrollTo({ top: 0, behavior: 'instant' })
    return
  }
  const next = document.getElementById(historyStops[props.active + offset].id)
  // Leave room for subpixel rounding and the tail of an interrupted trackpad scroll.
  const top = next.getBoundingClientRect().top + window.scrollY - window.innerHeight * .25 + 24
  window.scrollTo({ top, behavior: 'instant' })
}

function byKey(event) {
  if (event.key === 'Escape' || (!controls.value.contains(event.target)
    && ['ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', ' '].includes(event.key))) pause()
}

function whenHidden() {
  if (document.hidden) pause()
}

function yieldFocus(event) {
  if (playing.value && !controls.value?.contains(event.target)) pause()
}

onMounted(() => {
  reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  ready.value = true
  layoutObserver = new ResizeObserver(measureEnd)
  layoutObserver.observe(document.body)
  layoutObserver.observe(controls.value)
  window.addEventListener('resize', measureEnd)
  window.addEventListener('wheel', pause, { passive: true })
  window.addEventListener('touchmove', pause, { passive: true })
  window.addEventListener('keydown', byKey)
  window.addEventListener('hashchange', pause)
  window.addEventListener('focusin', yieldFocus)
  window.addEventListener('pointerdown', yieldFocus)
  document.addEventListener('visibilitychange', whenHidden)
})
onBeforeUnmount(() => {
  pause()
  layoutObserver?.disconnect()
  window.removeEventListener('resize', measureEnd)
  window.removeEventListener('wheel', pause)
  window.removeEventListener('touchmove', pause)
  window.removeEventListener('keydown', byKey)
  window.removeEventListener('hashchange', pause)
  window.removeEventListener('focusin', yieldFocus)
  window.removeEventListener('pointerdown', yieldFocus)
  document.removeEventListener('visibilitychange', whenHidden)
})
</script>

<template>
  <div class="history-player-slot">
    <div ref="controls" class="history-player" :class="{ 'player-open': expanded }" role="group" aria-label="History playback">
      <button v-if="!expanded" ref="launch" class="player-primary" type="button" :disabled="!ready" @click="togglePlayback">Play timeline</button>
      <template v-else>
        <p v-if="current?.date" class="player-date">{{ current.date }}</p>
        <p v-if="current" class="player-chapter" :title="current.title">{{ current.title }}</p>
        <progress :value="active + 1" :max="checkpoints" aria-label="Chapter progress"></progress>
        <div class="player-buttons">
          <button type="button" :disabled="active < 0" aria-label="Previous chapter" @click="jump(-1)">‹</button>
          <button ref="toggle" type="button" class="player-primary" @click="togglePlayback">{{ playing ? 'Pause' : finished ? 'Replay' : 'Resume' }}</button>
          <button type="button" :disabled="active === checkpoints - 1" aria-label="Next chapter" @click="jump(1)">›</button>
          <select v-model.number="speed" aria-label="Playback speed" @focus="pause" @change="pause">
            <option v-for="[rate, label] in rates" :key="rate" :value="rate">{{ label }}</option>
          </select>
          <button type="button" aria-label="Close timeline controls" @click="close">×</button>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.history-player-slot { display: contents; }
.history-player {
  position: fixed;
  z-index: 6;
  inset: auto max(.6rem, env(safe-area-inset-right)) max(.6rem, env(safe-area-inset-bottom)) auto;
  max-width: calc(100% - 1.2rem);
}
@media (max-width: 40em) {
  .history-player-slot {
    --launcher-height: max(44px, 2rem);
    display: grid;
    justify-items: center;
    min-block-size: var(--launcher-height);
    margin-block-start: 1rem;
  }
  .history-player:not(.player-open) {
    position: static;
    max-width: 100%;
  }
  .history-player:not(.player-open) button { min-block-size: var(--launcher-height); }
}
.player-open {
  padding: .4rem .5rem .5rem;
  border-radius: .6rem;
  background: #28192d;
  box-shadow: 0 .35rem 1rem #321f3777;
}
.history-player button, .history-player select {
  min-block-size: 44px;
  min-inline-size: 44px;
  padding: .24rem .55rem;
  border: 1px solid #a36f98;
  border-radius: .4rem;
  color: #fff3e6;
  background: #3e2642;
  font: inherit;
  font-size: .9rem;
}
.history-player button { cursor: pointer; }
.history-player .player-primary {
  color: #301d35;
  border-color: #f6cfad;
  background: #f6cfad;
  font-weight: 750;
}
.history-player .player-primary:only-child { box-shadow: 0 .3rem 1rem #28192d33; }
.player-date {
  margin: 0 0 .18rem;
  color: #f6cfad;
  font-size: .875rem;
  line-height: 1.3;
  font-variant-numeric: tabular-nums;
}
.player-chapter {
  max-width: 16rem;
  margin: 0 0 .2rem;
  color: #fff3e6;
  font-size: .78rem;
  line-height: 1.3;
  text-overflow: ellipsis;
  overflow: hidden;
  white-space: nowrap;
}
.history-player progress {
  display: block;
  width: 100%;
  height: .32rem;
  margin: 0 0 .38rem;
  accent-color: #eab484;
}
.player-buttons { display: flex; flex-wrap: wrap; gap: .26rem; }
@media (max-width: 40em) {
  .player-buttons {
    display: grid;
    grid-template-columns: 44px minmax(0, 1fr) 44px;
  }
  .player-buttons button { padding-inline: .32rem; }
  .player-buttons select { grid-column: span 2; }
}
.history-player button:disabled { opacity: .55; cursor: default; }
.history-player :is(button, select):focus-visible { outline: 2px solid #edb784; outline-offset: 2px; }
</style>
