<script setup>
import { chapters } from '../data/history.js'

const active = ref(0)
const tracking = ref(false)
let stopTracking

useHead({
  title: 'From Bitcoin to Lotus',
  meta: [{ name: 'description', content: 'The people, forks and funding fights behind Lotus, from the Bitcoin whitepaper to GiveLotus.' }],
})

onMounted(() => {
  const sections = [...document.querySelectorAll('.history-chapter')]
  tracking.value = true
  let frame = 0

  function track() {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      const marker = Math.min(260, window.innerHeight / 3)
      const index = sections.findLastIndex(section => section.getBoundingClientRect().top <= marker)
      active.value = Math.max(0, index)
    })
  }

  window.addEventListener('scroll', track, { passive: true })
  window.addEventListener('resize', track)
  track()
  stopTracking = () => {
    cancelAnimationFrame(frame)
    window.removeEventListener('scroll', track)
    window.removeEventListener('resize', track)
  }
})

onBeforeUnmount(() => stopTracking?.())
</script>

<template>
  <main id="content" class="history">
    <header class="history-opening">
      <div>
        <h1>From Bitcoin<br />to <em>Lotus.</em></h1>
        <p>A way to pay without asking permission. A fight over who gets to change the rules.
          A new currency that started by giving it away.</p>
        <a href="#the-paper">Start in 2008</a>
      </div>
    </header>

    <div class="history-grid">
      <aside class="history-side">
        <div v-if="tracking" class="history-frame" aria-hidden="true">
          <span>{{ chapters[active].year }}</span>
          <p>{{ chapters[active].label }}</p>
        </div>
        <nav class="chapter-nav" aria-label="History chapters">
          <a v-for="(chapter, index) in chapters" :key="chapter.id" :href="'#' + chapter.id"
            :aria-current="tracking && active === index ? 'location' : undefined">{{ chapter.label }}</a>
        </nav>
      </aside>

      <div class="history-story">
        <div v-if="tracking" class="history-caption" aria-hidden="true">
          <strong>{{ chapters[active].year }}</strong> · {{ chapters[active].label }}
        </div>
        <section v-for="chapter in chapters" :id="chapter.id" :key="chapter.id"
          class="history-chapter" :aria-labelledby="chapter.id + '-heading'">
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
        </section>
        <p><NuxtLink class="button" to="/gameplan/">Read the Lotus Gameplan</NuxtLink></p>
      </div>
    </div>
  </main>
</template>

<style scoped>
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
  background: #f3e8f1;
  color: var(--purple);
  border-block-start: 3px solid var(--purple);
  padding: 1.15rem;
}
.history-frame span { font-size: clamp(2rem, 6vw, 4.1rem); line-height: 1; font-weight: 700; }
.history-frame p { margin: .5rem 0 0; }
.chapter-nav {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: .32rem;
  margin-top: .8rem;
}
.chapter-nav a, .chapter-nav a:last-child { padding: .2rem .35rem; border: 0; }
.chapter-nav a[aria-current] { background: #f3e8f1; font-weight: 700; }
.history-chapter {
  padding: clamp(1.2rem, 5vw, 3rem) 0;
  border-top: 1px solid var(--line);
  min-height: 52vh;
  scroll-margin-top: 1rem;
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
.history-story .button { display: inline-block; }
@media (max-width: 740px), (max-height: 620px) {
  .history-grid { grid-template-columns: 1fr; gap: 1.1rem; }
  .history-side { position: static; }
  .history-frame { display: none; }
  .chapter-nav { flex-direction: row; flex-wrap: wrap; gap: .25rem .5rem; margin-top: 0; }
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
  .history-chapter, .history-chapter a, .history-chapter summary { scroll-margin-top: 4.5rem; }
}
</style>
