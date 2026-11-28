<script setup>
import { chapters, illustrations, junctions, origins } from '../data/history.js'

const timeline = ref(null)
const closingLink = ref(null)
const active = ref(-1)
const player = ref(null)
const playToggle = ref(null)
const playerOpen = ref(false)
const playing = ref(false)
const finished = ref(false)
const speed = ref(1)
const currentLabel = computed(() => chapters[active.value]?.label ?? 'Before Bitcoin')
const speeds = [
  { value: .65, label: 'Slow' },
  { value: 1, label: 'Normal' },
  { value: 1.5, label: 'Fast' },
]
let sections = []
let playbackFrame = 0
let scrollPosition = 0
let lastTick = 0
let stepDistance = 0
let lastScrollTop = 0
let reducedMotion

function playbackEnd() {
  const ending = closingLink.value.getBoundingClientRect().bottom + window.scrollY
  const readableHeight = Math.min(window.innerHeight * .74, player.value.getBoundingClientRect().top - 16)
  const pageEnd = document.documentElement.scrollHeight - window.innerHeight
  return Math.min(pageEnd, Math.max(0, ending - readableHeight))
}

function pausePlayback() {
  playing.value = false
  cancelAnimationFrame(playbackFrame)
  playbackFrame = 0
}

function tick(now) {
  if (Math.abs(window.scrollY - lastScrollTop) > 2) {
    pausePlayback()
    return
  }
  const distance = Math.min(now - lastTick, 80) * .048 * speed.value
  lastTick = now
  const end = playbackEnd()

  if (reducedMotion.matches) {
    const step = window.innerHeight * .55
    stepDistance += distance
    if (stepDistance >= step) {
      scrollPosition += step
      stepDistance -= step
    }
  } else {
    scrollPosition += distance
  }

  const position = Math.min(scrollPosition, end)
  if (Math.abs(window.scrollY - position) >= 1) {
    window.scrollTo({ top: position, behavior: 'instant' })
    lastScrollTop = window.scrollY
  }
  if (position >= end) {
    pausePlayback()
    finished.value = true
    return
  }
  playbackFrame = requestAnimationFrame(tick)
}

function startPlayback() {
  if (finished.value || window.scrollY >= playbackEnd()) {
    document.getElementById('before-bitcoin').scrollIntoView({ behavior: 'instant' })
  }
  finished.value = false
  scrollPosition = lastScrollTop = window.scrollY
  stepDistance = 0
  lastTick = performance.now()
  playerOpen.value = true
  playing.value = true
  playbackFrame = requestAnimationFrame(tick)
}

async function togglePlayback() {
  if (playing.value) {
    pausePlayback()
    return
  }
  const opening = !playerOpen.value
  startPlayback()
  if (opening) {
    await nextTick()
    playToggle.value?.focus({ preventScroll: true })
  }
}

async function closePlayer() {
  pausePlayback()
  playerOpen.value = false
  await nextTick()
  player.value?.querySelector('button')?.focus({ preventScroll: true })
}

function jumpChapter(change) {
  const index = Math.max(-1, Math.min(chapters.length - 1, active.value + change))
  const destination = sections[index] ?? document.getElementById('before-bitcoin')
  destination.scrollIntoView({ behavior: 'instant' })
  active.value = index
  finished.value = false
  scrollPosition = lastScrollTop = window.scrollY
  stepDistance = 0
}

function handleReaderKey(event) {
  if (!playing.value) return
  if (event.key === 'Escape') pausePlayback()
  if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(event.key)
    && !player.value?.contains(event.target)) pausePlayback()
}

function pauseForContentFocus(event) {
  if (playing.value && !player.value?.contains(event.target)) pausePlayback()
}

function pauseWhenHidden() {
  if (document.hidden) pausePlayback()
}

useHead({
  title: 'From Bitcoin to Lotus',
  meta: [{ name: 'description', content: 'The people, forks and funding fights behind Lotus, from the Bitcoin whitepaper to GiveLotus.' }],
})

const shareFeedback = ref(null)

function copyChapter(event, id) {
  const fallback = { id, message: 'Copy the link from the address bar' }
  if (!navigator.clipboard) {
    shareFeedback.value = fallback
    return
  }
  // Keep the native permalink even if the browser denies clipboard access.
  navigator.clipboard.writeText(event.currentTarget.href).then(
    () => { shareFeedback.value = { id, message: 'Link copied' } },
    () => { shareFeedback.value = fallback },
  )
}

let stopTracking

onMounted(() => {
  sections = [...timeline.value.querySelectorAll('.history-chapter')]
  const panels = sections.map(section => section.querySelector('.chapter-panel'))
  const graphics = [...timeline.value.querySelectorAll('.history-illustration')]
  reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  let frame = 0

  function track() {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      const height = window.innerHeight
      const tops = sections.map(section => section.getBoundingClientRect().top)
      const illustrationBounds = graphics.map(figure => figure.getBoundingClientRect())
      active.value = tops.findLastIndex(top => top <= height * .48)
      illustrationBounds.forEach(({ top, bottom }, index) => {
        const entering = Math.min(1, Math.max(0, (top / height - .72) / .36))
        const leaving = Math.min(1, Math.max(0, (.3 - bottom / height) / .4))
        const offset = reducedMotion.matches ? 0 : (entering - leaving) * 5
        const opacity = reducedMotion.matches ? 1 : 1 - Math.max(entering, leaving) * .9
        const graphic = graphics[index].firstElementChild
        graphic.style.setProperty('--art-shift', offset + 'rem')
        graphic.style.setProperty('--art-opacity', opacity)
      })
      tops.forEach((top, index) => {
        const approach = reducedMotion.matches ? 0 : Math.min(1, Math.max(0, (top / height - .62) / .37))
        // Ease into the rail and leave the full chapter in place for reading.
        panels[index].style.setProperty('--approach', approach ** 1.35)
      })
    })
  }

  window.addEventListener('scroll', track, { passive: true })
  window.addEventListener('resize', track)
  reducedMotion.addEventListener('change', track)
  window.addEventListener('wheel', pausePlayback, { passive: true })
  window.addEventListener('touchmove', pausePlayback, { passive: true })
  window.addEventListener('keydown', handleReaderKey)
  window.addEventListener('focusin', pauseForContentFocus)
  window.addEventListener('hashchange', pausePlayback)
  document.addEventListener('visibilitychange', pauseWhenHidden)
  const observer = new ResizeObserver(track)
  observer.observe(timeline.value)
  track()

  stopTracking = () => {
    cancelAnimationFrame(frame)
    window.removeEventListener('scroll', track)
    window.removeEventListener('resize', track)
    reducedMotion.removeEventListener('change', track)
    window.removeEventListener('wheel', pausePlayback)
    window.removeEventListener('touchmove', pausePlayback)
    window.removeEventListener('keydown', handleReaderKey)
    window.removeEventListener('focusin', pauseForContentFocus)
    window.removeEventListener('hashchange', pausePlayback)
    document.removeEventListener('visibilitychange', pauseWhenHidden)
    pausePlayback()
    observer.disconnect()
  }
})

onBeforeUnmount(() => stopTracking?.())
</script>

<template>
  <main id="content" class="history">
    <header class="history-opening">
      <div class="opening-copy">
        <h1>From Bitcoin<br />to <em>Lotus.</em></h1>
        <p>A way to pay without asking permission. A fight over who gets to change the rules.
          And the people who tried a different way to start a currency: give it away.</p>
        <a href="#before-bitcoin">Before Bitcoin <span aria-hidden="true">↓</span></a>
      </div>
    </header>

    <div class="history-body">
      <section id="before-bitcoin" class="history-origins" aria-labelledby="origin-title">
        <h2 id="origin-title">Before Bitcoin</h2>
        <p>How could money move across the internet? Some people worked on privacy, others on scarcity or a record nobody could quietly rewrite. Their ideas help explain what Satoshi put together.</p>
        <ol class="origin-threads">
          <li v-for="idea in origins" :key="idea.title">
            <p class="chapter-date">{{ idea.date }} · {{ idea.name }}</p>
            <h3><a :href="idea.source">{{ idea.title }}</a></h3>
            <p>{{ idea.summary }}</p>
            <p class="origin-kind">{{ idea.kind }}</p>
          </li>
        </ol>
        <a class="origin-destination" href="#the-paper">Start in 2008</a>
      </section>

      <details class="chapter-menu">
        <summary>Jump to a chapter</summary>
        <nav class="chapter-nav" aria-label="History chapters">
          <a v-for="(chapter, index) in chapters" :key="chapter.id" :href="'#' + chapter.id"
            :aria-current="active === index ? 'location' : undefined">{{ chapter.label }}</a>
        </nav>
      </details>

      <div ref="timeline" class="history-story">
        <section v-for="(chapter, index) in chapters" :id="chapter.id" :key="chapter.id"
          class="history-chapter" :class="{ 'chapter-reached': index <= active, 'chapter-reset': junctions[chapter.id]?.newLedger }"
          :aria-labelledby="chapter.id + '-heading'">
          <div class="chapter-marker"><span>{{ chapter.date }}</span></div>
          <div class="chapter-panel">
            <h2 :id="chapter.id + '-heading'">{{ chapter.title }}</h2>
            <blockquote v-if="chapter.quote">
              <p>“{{ chapter.quote }}”</p>
              <cite>{{ chapter.quoteCredit }}</cite>
            </blockquote>
            <p v-for="paragraph in chapter.paragraphs" :key="paragraph">{{ paragraph }}</p>
            <div class="chapter-actions">
              <details class="chapter-sources">
                <summary>Sources and recordings</summary>
                <ul>
                  <li v-for="[label, href] in chapter.sources" :key="href"><a :href="href">{{ label }}</a></li>
                </ul>
              </details>
              <a :href="'#' + chapter.id" @click="copyChapter($event, chapter.id)">Share chapter</a>
              <span v-if="shareFeedback?.id === chapter.id" role="status">{{ shareFeedback.message }}</span>
            </div>
          </div>
          <HistoryIllustration v-if="illustrations[chapter.id]" :scene="illustrations[chapter.id]" />
          <figure v-if="junctions[chapter.id]" class="history-junction"
            :class="{ 'junction-tentative': junctions[chapter.id].tentative, 'junction-new': junctions[chapter.id].newLedger }">
            <figcaption>{{ junctions[chapter.id].type }}</figcaption>
            <p>{{ junctions[chapter.id].from }}</p>
            <ul :class="{ 'junction-fork': junctions[chapter.id].to.length > 1 }">
              <li v-for="branch in junctions[chapter.id].to" :key="branch">{{ branch }}</li>
            </ul>
          </figure>
          <div v-if="chapter.parallel" class="parallel-events">
            <h3>{{ chapter.parallel.title }}</h3>
            <ol>
              <li v-for="event in chapter.parallel.events" :id="event.id" :key="event.id">
                <p class="parallel-date">{{ event.date }}</p>
                <h4><a :href="event.source">{{ event.title }}</a></h4>
                <p>{{ event.summary }}</p>
              </li>
            </ol>
          </div>
        </section>
      </div>
      <p ref="closingLink" class="chapter-end"><NuxtLink class="button" to="/gameplan/">Read the Lotus Gameplan</NuxtLink></p>
    </div>

    <div ref="player" class="history-player" role="group" aria-label="History playback"
      :class="{ 'player-open': playerOpen }">
      <button v-if="!playerOpen" type="button" class="player-start" @click="togglePlayback">Play timeline</button>
      <template v-else>
        <div class="player-heading">
          <p>{{ currentLabel }}</p>
          <button type="button" class="player-close" aria-label="Close timeline player" @click="closePlayer">×</button>
        </div>
        <progress :value="active + 1" :max="chapters.length" aria-label="Chapter progress"></progress>
        <div class="player-controls">
          <button type="button" :disabled="active < 0" aria-label="Previous chapter" @click="jumpChapter(-1)">‹</button>
          <button ref="playToggle" type="button" class="player-start" @click="togglePlayback">
            {{ playing ? 'Pause' : finished ? 'Replay' : 'Resume' }}
          </button>
          <button type="button" :disabled="active === chapters.length - 1" aria-label="Next chapter" @click="jumpChapter(1)">›</button>
          <select v-model.number="speed" aria-label="Playback speed">
            <option v-for="pace in speeds" :key="pace.value" :value="pace.value">{{ pace.label }}</option>
          </select>
        </div>
      </template>
    </div>
  </main>
</template>

<style scoped>
.history {
  --timeline-paper: #fbf7f3;
  --timeline-ink: #3f2441;
  --timeline-line: #a8709b;
  overflow-x: clip;
  background: var(--timeline-paper);
}
.history-player {
  position: fixed;
  z-index: 6;
  inset: auto max(.65rem, env(safe-area-inset-right)) max(.65rem, env(safe-area-inset-bottom)) auto;
  max-width: calc(100% - 1.3rem);
  color: #fff3e6;
}
.history-player.player-open {
  width: min(23rem, calc(100% - 1.3rem));
  padding: .55rem;
  border: 1px solid #89577c;
  border-radius: .8rem;
  background: #28192d;
  box-shadow: 0 .5rem 1.6rem #28192d44;
}
.player-heading, .player-controls {
  display: flex;
  gap: .3rem;
  align-items: center;
}
.player-heading { justify-content: space-between; }
.player-heading p {
  min-width: 0;
  overflow-wrap: anywhere;
  margin: 0 .2rem;
  font-size: .91rem;
  font-weight: 680;
  line-height: 1.2;
}
.history-player progress {
  display: block;
  width: 100%;
  height: .32rem;
  margin: .35rem 0 .5rem;
  accent-color: #eab484;
}
.player-controls { flex-wrap: wrap; }
.history-player button, .history-player select {
  font: inherit;
  font-size: .9rem;
  color: inherit;
  background: #3e2642;
  border: 1px solid #a36f98;
  border-radius: .4rem;
  min-block-size: max(44px, 2.4rem);
  padding: .22rem .5rem;
}
.history-player button { min-inline-size: max(44px, 2.4rem); cursor: pointer; }
.history-player .player-close {
  background: transparent;
  border-color: transparent;
  font-size: 1.2em;
}
.history-player button:disabled { opacity: .55; cursor: default; }
.history-player :is(button, select):focus-visible { outline: 3px solid #edb784; outline-offset: 2px; }
.history-player .player-start {
  background: #f6cfad;
  color: #2d1c2f;
  border-color: #f6cfad;
  font-weight: 750;
}
.history-player:not(.player-open) .player-start {
  padding-inline: .85rem;
  box-shadow: 0 .3rem 1rem #28192d33;
}
.history-player select { margin-inline-start: auto; }
.history:has(.player-open) .history-body { padding-block-end: 10rem; }
.history-opening {
  background: radial-gradient(ellipse at 50% 130%, #6f3566, #221427 75%);
  color: #fff7ee;
  padding: clamp(3rem, 8vw, 6.5rem) 1rem;
  text-align: center;
}
.opening-copy { margin-inline: auto; }
.history-opening h1 {
  color: inherit;
  font-size: clamp(3rem, 9vw, 7.25rem);
  line-height: .92;
  margin: 0 0 1.4rem;
}
.history-opening em { color: #e6afd9; }
.history-opening p {
  max-width: 45ch;
  font-size: clamp(1rem, 2.5vw, 1.2rem);
  margin: 0 auto 1.3rem;
}
.history-opening a { color: #ffdbf2; }
.history-body {
  width: min(92%, 76rem);
  margin-inline: auto;
  padding-block: 1.5rem clamp(3rem, 7vw, 6rem);
}
.history-origins {
  margin: 1.5rem auto 2.5rem;
  max-width: 59rem;
  scroll-margin-top: 1rem;
}
.history-origins > h2 {
  color: var(--timeline-ink);
  font-size: clamp(2rem, 5vw, 4rem);
  margin: 0 0 .55rem;
  text-align: center;
}
.history-origins > p {
  max-width: 53ch;
  margin-inline: auto;
  text-align: center;
}
.origin-threads {
  list-style: none;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 3.5rem;
  position: relative;
  margin: 1.7rem 0 0;
  padding: 0;
}
.origin-threads::before {
  position: absolute;
  inset: .75rem auto 0 50%;
  border-left: 1px dashed var(--timeline-line);
  content: '';
}
.origin-threads li {
  padding: 0 .75rem 1.1rem;
  position: relative;
}
.origin-threads li::after {
  position: absolute;
  top: .7rem;
  right: -1.75rem;
  width: 1.75rem;
  border-top: 1px dashed var(--timeline-line);
  content: '';
}
.origin-threads li:nth-child(even)::after { right: auto; left: -1.75rem; }
.origin-threads h3 { font-size: 1.3rem; margin: .15rem 0 .35rem; }
.origin-threads p { margin: 0; }
.origin-threads .chapter-date, .origin-kind { color: #695366; font-size: .91rem; }
.origin-threads .origin-kind { margin-top: .35rem; font-weight: 650; }
.origin-destination {
  display: table;
  margin: 0 auto;
  padding: .23rem .7rem;
  border: 1px solid var(--timeline-line);
  border-radius: 1rem;
  background: var(--timeline-paper);
}
.chapter-menu {
  width: fit-content;
  max-width: 100%;
  margin: 0 auto 1.75rem;
  color: var(--timeline-ink);
}
.chapter-menu summary { cursor: pointer; }
.chapter-nav {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: .2rem .55rem;
  max-width: 47rem;
  margin-top: .7rem;
}
.chapter-nav a, .chapter-nav a:last-child { padding: .2rem .35rem; border: 0; }
.chapter-nav a[aria-current] { background: #f3e8f1; font-weight: 700; }

.history-story {
  position: relative;
  padding-block: 1.25rem 2rem;
}
.history-story::before {
  position: absolute;
  inset: 0 auto 0 50%;
  width: 2px;
  transform: translateX(-50%);
  background: linear-gradient(transparent, var(--timeline-line) 2rem, var(--timeline-line) calc(100% - 2rem), transparent);
  content: '';
}
.history-chapter {
  --marker-width: clamp(9rem, 15vw, 12rem);
  --enter-x: max(-26vw, -18rem);
  --enter-y: -3.2rem;
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr) var(--marker-width) minmax(0, 1fr);
  align-items: start;
  padding-block: 0 clamp(2.2rem, 5vw, 4rem);
  scroll-margin-top: 1.25rem;
}
.history-chapter:last-child { padding-block-end: 0; }
.chapter-reset::before {
  position: absolute;
  top: -1.15rem;
  left: 50%;
  width: .5rem;
  height: 1.5rem;
  transform: translateX(-50%);
  background: var(--timeline-paper);
  content: '';
}
.history-chapter:nth-child(even) {
  --enter-x: min(26vw, 18rem);
  --enter-y: 3.2rem;
}
.chapter-marker {
  grid-area: 1 / 2;
  display: grid;
  place-items: center;
  position: relative;
  min-height: 3.25rem;
  margin-top: 1.1rem;
}
.chapter-marker::before {
  position: absolute;
  inset-inline: 0 50%;
  border-top: 1px solid var(--timeline-line);
  content: '';
}
.history-chapter:nth-child(even) .chapter-marker::before { inset-inline: 50% 0; }
.chapter-marker span {
  position: relative;
  z-index: 1;
  padding: .25rem .48rem;
  border: 1px solid var(--timeline-line);
  border-radius: 999px;
  background: var(--timeline-paper);
  color: var(--timeline-ink);
  font-size: .91rem;
  font-weight: 750;
  font-variant-numeric: tabular-nums;
  max-width: calc(100% - 1rem);
  line-height: 1.3;
  text-align: center;
  text-wrap: balance;
}
.chapter-reached .chapter-marker span {
  border-color: var(--timeline-ink);
  background: var(--timeline-ink);
  color: #fff7ee;
}
.chapter-panel {
  grid-area: 1 / 1;
  padding: clamp(.5rem, 2.4vw, 1.9rem);
  overflow-wrap: anywhere;
  transform: translate(
    calc(var(--approach, 0) * var(--enter-x)),
    calc(var(--approach, 0) * var(--enter-y))
  );
  opacity: calc(1 - var(--approach, 0) * .8);
}
.history-chapter:nth-child(even) .chapter-panel { grid-column: 3; }
.chapter-panel:focus-within, .history-chapter:target .chapter-panel {
  transform: none;
  opacity: 1;
}
.history-illustration {
  --art-direction: 1;
  grid-area: 1 / 3;
  align-self: center;
  min-width: 0;
  margin: clamp(.45rem, 2vw, 1.25rem);
}
.history-chapter:nth-child(even) .history-illustration {
  --art-direction: -1;
  grid-column: 1;
}
.history-illustration :deep(.scene-art) {
  transform: translateX(calc(var(--art-shift, 0rem) * var(--art-direction)));
  opacity: var(--art-opacity, 1);
}
.chapter-panel h2 {
  color: var(--timeline-ink);
  font-size: clamp(1.5rem, 3.2vw, 2.55rem);
  line-height: 1.08;
  margin: 0 0 .9rem;
}
.chapter-panel p { margin-block: 0 .9rem; }
blockquote {
  border-inline-start: 2px solid var(--timeline-line);
  margin: 1rem 0;
  padding-inline-start: .9rem;
}
blockquote p { font-weight: 650; }
blockquote cite { color: #695366; }
.chapter-sources summary { color: var(--purple); cursor: pointer; }
.chapter-sources ul { margin-top: .4rem; padding-inline-start: 1.2rem; }
.chapter-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: .25rem 1rem;
  font-size: .93rem;
}
.chapter-actions [role="status"] { color: var(--timeline-ink); }
.history-junction {
  grid-area: 2 / 1 / auto / -1;
  z-index: 1;
  width: min(100%, 28rem);
  margin: 1rem auto 1.8rem;
  padding: .75rem;
  background: var(--timeline-paper);
  color: var(--timeline-ink);
  text-align: center;
}
.history-junction figcaption {
  font-size: .86rem;
  font-weight: 750;
  margin-bottom: .15rem;
}
.history-junction p { margin: 0; font-weight: 600; }
.history-junction ul {
  position: relative;
  padding: 1.15rem 0 0;
  margin: 0;
  list-style: none;
}
.history-junction ul::before {
  position: absolute;
  height: .85rem;
  top: .15rem;
  left: 50%;
  border-left: 2px solid var(--timeline-line);
  content: '';
}
.history-junction li { line-height: 1.25; }
.history-junction .junction-fork {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  padding-top: .95rem;
}
.junction-fork li {
  position: relative;
  padding: .84rem .25rem 0;
}
.junction-fork li::before {
  position: absolute;
  inset: 0 0 auto 50%;
  height: .6rem;
  border-top: 2px solid var(--timeline-line);
  border-left: 2px solid var(--timeline-line);
  border-top-left-radius: .3rem;
  content: '';
}
.junction-fork li:nth-child(2)::before {
  inset-inline: 0 50%;
  border-left: 0;
  border-right: 2px solid var(--timeline-line);
  border-radius: 0 .3rem 0 0;
}
.junction-tentative .junction-fork li:nth-child(2)::before {
  border-top-style: dashed;
  border-right-style: dashed;
}
.junction-new ul::before { border-left-style: dashed; }
.junction-new li::before { content: '●'; color: var(--timeline-ink); margin-inline-end: .45rem; }
.parallel-events {
  grid-area: 3 / 1 / auto / -1;
  position: relative;
  margin: 1rem auto .4rem;
  width: min(100%, 61rem);
}
.parallel-events h3 {
  position: relative;
  width: fit-content;
  max-width: 100%;
  margin: 0 auto 1.2rem;
  padding: .35rem .75rem;
  background: var(--timeline-paper);
  color: var(--timeline-ink);
  text-align: center;
  font-size: clamp(1.15rem, 2.4vw, 1.6rem);
}
.parallel-events ol {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1.15rem 6rem;
  list-style: none;
  padding: 0;
  margin: 0;
}
.parallel-events li {
  position: relative;
  min-width: 0;
  padding-bottom: .75rem;
  scroll-margin-top: 1.25rem;
}
.parallel-events li:nth-child(odd) { padding-inline-start: clamp(0rem, 5vw, 3rem); }
.parallel-events li:nth-child(even) { margin-top: 1.5rem; padding-inline-end: clamp(0rem, 5vw, 3rem); }
.parallel-events li::before {
  position: absolute;
  top: .7rem;
  left: 100%;
  width: 3rem;
  height: 1px;
  background: var(--timeline-line);
  transform: skewY(26deg);
  transform-origin: left;
  content: '';
}
.parallel-events li:nth-child(even)::before {
  right: 100%;
  left: auto;
  transform: skewY(-26deg);
  transform-origin: right;
}
.parallel-events h4 { margin: .1rem 0 .25rem; font-size: 1.2rem; }
.parallel-events p { margin: 0; }
.parallel-events .parallel-date { color: #695366; font-size: .91rem; }
.chapter-end { margin-block: 1.7rem 0; text-align: center; }
.chapter-end .button { display: inline-block; }
@media (max-width: 60rem) {
  .history-story::before, .chapter-reset::before { left: .5rem; }
  .history-chapter, .history-chapter:nth-child(even) {
    --enter-x: 2rem;
    --enter-y: .75rem;
    grid-template-columns: 1rem minmax(0, 1fr);
    column-gap: .75rem;
    padding-block-end: 1.45rem;
  }
  .chapter-marker {
    grid-area: 1 / 2;
    justify-self: start;
    min-width: 0;
    min-height: auto;
    margin: 0 0 .45rem;
  }
  .chapter-marker::before, .history-chapter:nth-child(even) .chapter-marker::before {
    inset-inline: -1.25rem 50%;
  }
  .chapter-marker span { max-width: 100%; }
  .chapter-panel, .history-chapter:nth-child(even) .chapter-panel { grid-area: 2 / 2; }
  .history-chapter:nth-child(n) .history-illustration {
    --art-direction: 1;
    grid-area: 3 / 2;
    margin: .55rem 0 .9rem;
  }
  .history-illustration :deep(.scene-art) { transform: translateX(calc(var(--art-shift, 0rem) * .26)); }
  .history-junction { grid-area: 4 / 2; }
  .parallel-events { grid-area: 5 / 2; }
  .parallel-events h3 { margin-inline-start: 0; padding-inline: 0; text-align: left; }
  .parallel-events ol { grid-template-columns: 1fr; gap: .65rem; }
  .parallel-events li:nth-child(n) { margin: 0; padding-inline: .5rem 0; }
  .parallel-events li:nth-child(n)::before {
    left: -1.25rem;
    right: auto;
    width: 1.45rem;
    transform: skewY(18deg);
    transform-origin: right;
  }
}
@media (max-width: 38rem) {
  .chapter-nav { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .origin-threads { grid-template-columns: 1fr; }
  .origin-threads::before { left: .5rem; }
  .origin-threads li { padding-inline: 1.8rem 0; }
  .origin-threads li::after, .origin-threads li:nth-child(even)::after { left: .5rem; width: .9rem; }
  .origin-destination { margin-inline: 0 auto; }
}
@media (prefers-reduced-motion: reduce) {
  .chapter-panel, .history-illustration :deep(.scene-art) { transform: none; opacity: 1; }
}
</style>
