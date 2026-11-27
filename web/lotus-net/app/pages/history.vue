<script setup>
import { chapters } from '../data/history.js'

const timeline = ref(null)
const active = ref(0)
const tracking = ref(false)
let stopTracking

useHead({
  title: 'From Bitcoin to Lotus',
  meta: [{ name: 'description', content: 'The people, forks and funding fights behind Lotus, from the Bitcoin whitepaper to GiveLotus.' }],
})

onMounted(() => {
  const sections = [...timeline.value.querySelectorAll('.history-chapter')]
  const headings = sections.map(section => section.querySelector('.chapter-heading'))
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  const clamp = value => Math.min(1, Math.max(0, value))
  tracking.value = true
  let frame = 0

  function track() {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      const marker = Math.min(260, window.innerHeight / 3)
      const tops = sections.map(section => section.getBoundingClientRect().top)
      active.value = Math.max(0, tops.findLastIndex(top => top <= marker))
      const crossing = Math.min(135, window.innerHeight / 5)
      const next = tops.findIndex((top, index) => index && Math.abs(top - marker) < crossing)
      const panels = timeline.value.querySelectorAll('.frame-panel')
      const passage = next < 0 ? 0 : clamp((marker + crossing - tops[next]) / (2 * crossing))
      headings.forEach(heading => {
        const top = heading.parentElement.getBoundingClientRect().top
        const entering = clamp((top - window.innerHeight * .65) / (window.innerHeight * .32))
        const leaving = clamp((-top - heading.offsetHeight * .15) / heading.offsetHeight)
        heading.style.setProperty('--approach', reduced.matches ? 0 : entering - leaving)

      })
      panels.forEach((panel, index) => {
        let offset = 0
        let opacity = Number(index === active.value)
        if (!reduced.matches && next !== -1) {
          opacity = 0
          if (index === next) {
            offset = 1 - passage
            opacity = passage
          } else if (index === next - 1) {
            offset = passage
            opacity = 1 - passage
          }
        }
        panel.style.setProperty('--approach', offset)
        panel.style.setProperty('--visibility', opacity)
      })
    })
  }

  window.addEventListener('scroll', track, { passive: true })
  window.addEventListener('resize', track)
  reduced.addEventListener('change', track)
  track()
  stopTracking = () => {
    cancelAnimationFrame(frame)
    window.removeEventListener('scroll', track)
    window.removeEventListener('resize', track)
    reduced.removeEventListener('change', track)
  }
})

onBeforeUnmount(() => stopTracking?.())
</script>

<template>
  <main id="content" ref="timeline" class="history">
    <header class="history-opening">
      <div>
        <h1>From Bitcoin<br />to <em>Lotus.</em></h1>
        <p>A way to pay without asking permission. A fight over who gets to change the rules.
          And the people who tried a different way to start a currency: give it away.</p>
        <a href="#the-paper">Start in 2008</a>
      </div>
    </header>

    <div class="history-grid">
      <aside class="history-side">
        <div v-if="tracking" class="history-frame" aria-hidden="true">
          <div v-for="(chapter, index) in chapters" :key="chapter.id" class="frame-panel"
            :class="{ 'frame-current': index === active }">
            <span>{{ chapter.year }}</span>
            <p>{{ chapter.label }}</p>
          </div>
        </div>
        <details class="chapter-menu">
          <summary>Jump to a chapter</summary>
          <nav class="chapter-nav" aria-label="History chapters">
            <a v-for="(chapter, index) in chapters" :key="chapter.id" :href="'#' + chapter.id"
              :aria-current="tracking && active === index ? 'location' : undefined">{{ chapter.label }}</a>
          </nav>
        </details>
      </aside>

      <div class="history-story">
        <div v-if="tracking" class="history-caption" aria-hidden="true">
          <strong>{{ chapters[active].year }}</strong> · {{ chapters[active].label }}
        </div>
        <section v-for="chapter in chapters" :id="chapter.id" :key="chapter.id"
          class="history-chapter" :aria-labelledby="chapter.id + '-heading'">
          <div class="chapter-title">
            <div class="chapter-heading">
              <p class="chapter-date">{{ chapter.date }}</p>
              <h2 :id="chapter.id + '-heading'">{{ chapter.title }}</h2>
            </div>
          </div>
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
        </section>
        <p class="chapter-end"><NuxtLink class="button" to="/gameplan/">Read the Lotus Gameplan</NuxtLink></p>
      </div>
    </div>
  </main>
</template>

<style scoped>
.history { overflow-x: clip; }
.history-opening {
  border: 0;
  background: radial-gradient(ellipse at 100% 100%, #502149, #221427 75%);
  color: #fff7ee;
  padding: clamp(2.6rem, 8vw, 6.2rem) 0;
}
.history-opening > div, .history-grid {
  width: min(90%, 70rem);
  margin-inline: auto;
}
.history-opening h1 {
  color: inherit;
  font-size: clamp(2.55rem, 8.8vw, 7.25rem);
  line-height: .97;
  margin: 0 0 1.25rem;
}
.history-opening em { color: #e6afd9; }
.history-opening p { max-width: 42ch; font-size: 1.18rem; }
.history-opening a { color: #ffdbf2; }
.history-grid {
  display: grid;
  grid-template-columns: minmax(14rem, .62fr) minmax(0, 1fr);
  gap: clamp(2rem, 7vw, 6rem);
  align-items: start;
  margin-block: clamp(2rem, 6vw, 4rem) 5rem;
}
.history-side { position: sticky; top: 1.5rem; }
.history-caption { display: none; }
.history-frame {
  display: grid;
  overflow: clip;
  background: #221427;
  color: #fff7ee;
  border-block-start: 3px solid #a66b9d;
}
.frame-panel {
  grid-area: 1 / 1;
  padding: 1.25rem;
  background: radial-gradient(ellipse at 100% 100%, #502149, #221427 80%);
  opacity: var(--visibility, 0);
  transform: translate(
    calc(var(--approach, 0) * var(--travel-x, 78%)),
    calc(var(--approach, 0) * var(--travel-y, 60%))
  );
}
.frame-current { --visibility: 1; }
.frame-panel:nth-child(even), .history-chapter:nth-of-type(even) { --direction: -1; --travel-x: -78%; }
.frame-panel:nth-child(4n + 2), .frame-panel:nth-child(4n + 3),
.history-chapter:nth-of-type(4n + 2), .history-chapter:nth-of-type(4n + 3) { --rise: -1; --travel-y: -60%; }
.chapter-menu { margin-top: .85rem; }
.chapter-menu summary { cursor: pointer; }
.history-frame span { font-size: clamp(2rem, 6vw, 4.1rem); line-height: 1; font-weight: 700; }
.history-frame p { margin: .5rem 0 0; }
.chapter-nav {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: .32rem;
  margin-top: .8rem;
  max-height: min(44vh, 22rem);
  overflow-y: auto;
  padding: .2rem;
}
.chapter-nav a, .chapter-nav a:last-child { padding: .2rem .35rem; border: 0; }
.chapter-nav a[aria-current] { background: #f3e8f1; font-weight: 700; }
.history-chapter {
  padding: clamp(1.2rem, 5vw, 3rem) 0;
  border-top: 1px solid var(--line);
  min-height: 52vh;
  scroll-margin-top: 1rem;
}
.chapter-title { display: flow-root; }
.chapter-heading {
  transform: translate(
    calc(var(--approach, 0) * var(--direction, 1) * var(--chapter-travel, clamp(2rem, 13vw, 13rem))),
    calc(var(--approach, 0) * var(--rise, 1) * clamp(1rem, 5vw, 4rem))
  );
}
.history-chapter h2 { font-size: clamp(1.85rem, 4vw, 3.25rem); margin: .3rem 0 .7rem; }
.history-chapter p { max-width: 68ch; }
.chapter-date { color: #655a65; margin: 0; }
blockquote {
  border-inline-start: 3px solid var(--purple);
  margin: 1rem 0;
  padding-inline-start: 1rem;
}
blockquote p { font-weight: 600; margin: 0 0 .3rem; }
.chapter-sources summary { cursor: pointer; }
.chapter-sources ul { margin-top: .4rem; padding-inline-start: 1.2rem; }
.chapter-end { margin-block-start: 2rem; }
.history-story .button { display: inline-block; }
@media (prefers-reduced-motion: reduce) {
  .frame-panel, .chapter-heading { transform: none; }
}
@media (max-width: 740px), (max-height: 620px) {
  .history-grid { grid-template-columns: 1fr; gap: 1.1rem; }
  .history-side { position: static; }
  .history-frame { display: none; }
  .chapter-nav { flex-direction: row; flex-wrap: wrap; gap: .25rem .5rem; margin-top: .4rem; max-height: none; }
  .history-caption {
    display: block;
    position: sticky;
    top: 0;
    z-index: 1;
    background: #f3e8f1;
    color: var(--purple);
    padding: .5rem .65rem;
  }
  .history-chapter { min-height: 0; }
  .chapter-heading { --chapter-travel: clamp(.75rem, 5vw, 3.5rem); }
  .history-chapter, .history-chapter a, .history-chapter summary { scroll-margin-top: 4.5rem; }
}
</style>
