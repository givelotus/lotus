<script setup>
import { chapters } from '../data/history.js'

const timeline = ref(null)
const active = ref(-1)

useHead({
  title: 'From Bitcoin to Lotus',
  meta: [{ name: 'description', content: 'The people, forks and funding fights behind Lotus, from the Bitcoin whitepaper to GiveLotus.' }],
})

let stopTracking

onMounted(() => {
  const sections = [...timeline.value.querySelectorAll('.history-chapter')]
  const panels = sections.map(section => section.querySelector('.chapter-panel'))
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  let frame = 0

  function track() {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      const height = window.innerHeight
      const tops = sections.map(section => section.getBoundingClientRect().top)
      active.value = tops.findLastIndex(top => top <= height * .48)
      tops.forEach((top, index) => {
        const approach = reduced.matches ? 0 : Math.min(1, Math.max(0, (top / height - .62) / .37))
        // Ease into the rail and leave the full chapter in place for reading.
        panels[index].style.setProperty('--approach', approach ** 1.35)
      })
    })
  }

  window.addEventListener('scroll', track, { passive: true })
  window.addEventListener('resize', track)
  reduced.addEventListener('change', track)
  const observer = new ResizeObserver(track)
  observer.observe(timeline.value)
  track()

  stopTracking = () => {
    cancelAnimationFrame(frame)
    window.removeEventListener('scroll', track)
    window.removeEventListener('resize', track)
    reduced.removeEventListener('change', track)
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
        <a href="#the-paper">Start in 2008 <span aria-hidden="true">↓</span></a>
      </div>
    </header>

    <div class="history-body">
      <details class="chapter-menu">
        <summary>Jump to a chapter</summary>
        <nav class="chapter-nav" aria-label="History chapters">
          <a v-for="(chapter, index) in chapters" :key="chapter.id" :href="'#' + chapter.id"
            :aria-current="active === index ? 'location' : undefined">{{ chapter.label }}</a>
        </nav>
      </details>

      <div ref="timeline" class="history-story">
        <section v-for="(chapter, index) in chapters" :id="chapter.id" :key="chapter.id"
          class="history-chapter" :class="{ 'chapter-reached': index <= active }"
          :aria-labelledby="chapter.id + '-heading'">
          <div class="chapter-marker" aria-hidden="true"><span>{{ chapter.year }}</span></div>
          <div class="chapter-panel">
            <p class="chapter-date">{{ chapter.date }}</p>
            <h2 :id="chapter.id + '-heading'">{{ chapter.title }}</h2>
            <blockquote v-if="chapter.quote">
              <p>“{{ chapter.quote }}”</p>
              <cite>{{ chapter.quoteCredit }}</cite>
            </blockquote>
            <p v-for="paragraph in chapter.paragraphs" :key="paragraph">{{ paragraph }}</p>
            <details class="chapter-sources">
              <summary>Sources and recordings</summary>
              <ul>
                <li v-for="[label, href] in chapter.sources" :key="href"><a :href="href">{{ label }}</a></li>
              </ul>
            </details>
          </div>
        </section>
      </div>
      <p class="chapter-end"><NuxtLink class="button" to="/gameplan/">Read the Lotus Gameplan</NuxtLink></p>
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
  --marker-width: clamp(6.75rem, 11vw, 9rem);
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
  white-space: nowrap;
}
.chapter-reached .chapter-marker span {
  border-color: var(--timeline-ink);
  background: var(--timeline-ink);
  color: #fff7ee;
}
.chapter-panel {
  grid-area: 1 / 1;
  padding: clamp(1.05rem, 2.65vw, 2rem);
  border: 1px solid #decbd6;
  border-top: 3px solid var(--timeline-line);
  border-radius: .85rem;
  background: #fffdf9;
  box-shadow: 0 .65rem 1.6rem rgba(65, 36, 65, .06);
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
.chapter-panel h2 {
  color: var(--timeline-ink);
  font-size: clamp(1.5rem, 3.2vw, 2.55rem);
  line-height: 1.08;
  margin: .4rem 0 .9rem;
}
.chapter-panel p { margin-block: 0 .9rem; }
.chapter-panel .chapter-date { color: #695366; margin: 0; }
blockquote {
  border-inline-start: 2px solid var(--timeline-line);
  margin: 1rem 0;
  padding-inline-start: .9rem;
}
blockquote p { font-weight: 650; }
blockquote cite { color: #695366; }
.chapter-sources summary { color: var(--purple); cursor: pointer; }
.chapter-sources ul { margin-top: .4rem; padding-inline-start: 1.2rem; }
.chapter-end { margin-block: 1.7rem 0; text-align: center; }
.chapter-end .button { display: inline-block; }
@media (prefers-reduced-motion: reduce) {
  .chapter-panel { transform: none; opacity: 1; }
}
@media (max-width: 60rem) {
  .history-story::before { left: .5rem; }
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
    min-height: auto;
    margin: 0 0 .45rem;
  }
  .chapter-marker::before, .history-chapter:nth-child(even) .chapter-marker::before {
    inset-inline: -1.25rem 50%;
  }
  .chapter-panel, .history-chapter:nth-child(even) .chapter-panel { grid-area: 2 / 2; }
}
@media (max-width: 38rem) {
  .chapter-nav { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
</style>
