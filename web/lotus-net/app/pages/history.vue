<script setup>
import { chapters, chapterVisuals, historyStops, illustrations, junctions, moneyHistory, origins } from '../data/history.js'

const story = ref(null)
const active = ref(-1)
const stageEnabled = ref(false)
const stagePosition = ref(0)
const stageEntries = [
  ...moneyHistory,
  { id: 'money-transition' },
  ...origins.map((idea, index) => ({ ...idea, id: 'origin-idea-' + index })),
  { id: 'money-before-bitcoin' },
  ...chapters,
]
const stageTarget = id => '#stage-body-' + id
const chapterMenu = ref(null)
const chapterSearch = ref(null)
const chapterQuery = ref('')
const route = useRoute()
const savedChapterId = ref('')
const bookmarkReady = ref(false)
const showSavedPlace = computed(() => !route.hash)
const bookmarkFeedback = ref(null)
const bookmarkKey = 'lotus.history.saved-chapter.v1'
const savedChapter = computed(() => historyStops.find(chapter => chapter.id === savedChapterId.value))
const relatedTargets = new Set(chapters.flatMap(chapter => (chapter.related ?? []).map(([, id]) => id)))
function chapterWords(text) {
  return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').match(/[\p{L}\p{N}]+/gu) ?? []
}
const chapterIndex = historyStops.map(chapter => ({
  chapter, words: chapterWords([chapter.title, chapter.label, chapter.date].filter(Boolean).join(' ')),
}))
const chapterMatches = computed(() => {
  const search = chapterWords(chapterQuery.value)
  return chapterIndex.filter(({ words }) => search.every(term => words.some(word => word.startsWith(term))))
})

function openChapterFinder(event) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  showChapterFinder()
}

function showChapterFinder() {
  chapterMenu.value.open = true
  chapterSearch.value.focus()
}

function openFinderFromHash() {
  if (location.hash === '#chapter-menu' && chapterMenu.value) showChapterFinder()
}

onNuxtReady(openFinderFromHash)

function chooseChapter(event, chapter) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  chapterQuery.value = ''
  chapterMenu.value.open = false
  document.getElementById(chapter.id)?.focus({ preventScroll: true })
}

function readBookmark() {
  try { savedChapterId.value = localStorage.getItem(bookmarkKey) ?? '' }
  catch { savedChapterId.value = '' }
}

function toggleBookmark(id) {
  const removing = savedChapterId.value === id
  try {
    if (removing) localStorage.removeItem(bookmarkKey)
    else localStorage.setItem(bookmarkKey, id)
    savedChapterId.value = removing ? '' : id
    bookmarkFeedback.value = { id, message: removing ? 'Saved place cleared.' : 'Place saved in this browser.' }
  } catch {
    bookmarkFeedback.value = { id, message: 'This browser could not save your place.' }
  }
}

function bookmarkChanged(event) {
  if (event.key === bookmarkKey || event.key === null) {
    readBookmark()
    bookmarkFeedback.value = null
  }
}

function openOnlyMatch(event) {
  if (event.isComposing || chapterMatches.value.length !== 1) return
  event.preventDefault()
  chapterMenu.value.querySelector('.chapter-nav a')?.click()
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
  readBookmark()
  bookmarkReady.value = true
  const sections = historyStops.map(({ id }) => document.getElementById(id))
  const graphics = story.value.querySelectorAll('.history-timeline .scene-art, .chapter-marker, .chapter-scenery')
  const visible = new Set()
  const clamp = progress => Math.max(0, Math.min(1, progress))
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  const stageViewport = window.matchMedia('(min-width: 66rem) and (min-height: 40rem) and (prefers-reduced-motion: no-preference)')
  const stageStops = stageEntries.map(({ id }) => document.getElementById(id))
  function syncStage() {
    const fontSize = Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
    const enabled = stageViewport.matches && fontSize <= 20
    if (stageEnabled.value !== enabled) {
      const id = historyStops[active.value]?.id || location.hash.slice(1)
      stageEnabled.value = enabled
      if (id) nextTick(() => document.getElementById(id)?.scrollIntoView())
    }
    track()
  }
  let frame = 0

  function track() {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      const height = window.innerHeight
      const reduced = reducedMotion.matches
      const readingLine = height * .25
      let first = 0
      let last = sections.length
      while (first < last) {
        const middle = Math.floor((first + last) / 2)
        if (sections[middle].getBoundingClientRect().top <= readingLine) first = middle + 1
        else last = middle
      }
      active.value = first - 1
      if (stageEnabled.value) {
        const line = height * .25
        let low = 0
        let high = stageStops.length
        while (low < high) {
          const mid = Math.floor((low + high) / 2)
          if (stageStops[mid].getBoundingClientRect().top <= line) low = mid + 1
          else high = mid
        }
        const index = Math.max(0, low - 1)
        const from = stageStops[index].getBoundingClientRect().top
        const next = stageStops[index + 1]?.getBoundingClientRect().top
        // Switch chapters at the same reading line as the playback controls.
        stagePosition.value = next === undefined ? index
          : Math.max(0, index + clamp((line - from) / (next - from)) - .49)
        return
      }
      // Read geometry first so writing styles cannot force layout in the loop.
      const scroll = window.scrollY
      const bounds = [...visible].map(figure => [figure, (figure.classList.contains('chapter-marker') ? figure : figure.parentElement).getBoundingClientRect()])
      bounds.forEach(([figure, { top, bottom }]) => {
        const edge = Math.max(clamp((top / height - .57) / .43), clamp((.26 - bottom / height) / .26))
        if (figure.classList.contains('chapter-marker')) {
          figure.style.setProperty('--rail-cursor', (reduced ? 0 : scroll % 16) + 'px')
          return
        }
        const cue = reduced ? 1 : clamp((.94 - top / height) / .64)
        figure.style.setProperty('--art-shift', (reduced ? 0 : edge * 1.75) + 'rem')
        const scenic = figure.classList.contains('chapter-scenery')
        figure.style.setProperty('--art-opacity', reduced ? 1 : 1 - edge * (scenic ? .64 : .26))
        figure.style.setProperty('--prop-progress', cue)
      })
    })
  }

  const artworkObserver = new IntersectionObserver(entries => {
    entries.forEach(({ isIntersecting, target }) => {
      if (isIntersecting) visible.add(target)
      else visible.delete(target)
    })
    track()
  }, { rootMargin: '20% 0px' })
  graphics.forEach(figure => artworkObserver.observe(figure))
  window.addEventListener('scroll', track, { passive: true })
  window.addEventListener('resize', syncStage)
  window.addEventListener('hashchange', openFinderFromHash)
  window.addEventListener('storage', bookmarkChanged)
  reducedMotion.addEventListener('change', syncStage)
  const observer = new ResizeObserver(syncStage)
  observer.observe(story.value)
  syncStage()

  stopTracking = () => {
    cancelAnimationFrame(frame)
    window.removeEventListener('scroll', track)
    window.removeEventListener('resize', syncStage)
    window.removeEventListener('hashchange', openFinderFromHash)
    window.removeEventListener('storage', bookmarkChanged)
    reducedMotion.removeEventListener('change', syncStage)
    observer.disconnect()
    artworkObserver.disconnect()
  }
})

onBeforeUnmount(() => stopTracking?.())
</script>

<template>
  <main id="content" class="history">
    <header id="history-opening" class="history-opening" aria-labelledby="history-title">
      <div class="opening-copy">
        <h1 id="history-title">From Bitcoin<br />to <em>Lotus.</em></h1>
        <p>Someone marks a debt on clay. Thousands of years later, a stranger sends money across the internet. The fight over who gets to write the rules follows them both.</p>
        <nav class="opening-links" aria-label="Start reading">
          <a href="#before-bitcoin">Before Bitcoin <span aria-hidden="true">↓</span></a>
          <a href="#chapter-menu" @click="openChapterFinder">Find a chapter</a>
        </nav>
        <p v-if="showSavedPlace && savedChapter" class="saved-place">
          <a :href="'#' + savedChapter.id" @click="chooseChapter($event, savedChapter)">
            <strong>Continue reading</strong> {{ savedChapter.title }}
          </a>
        </p>
        <HistoryPlayer :active="active" />
      </div>
    </header>

    <div ref="story" class="history-body">
      <details id="chapter-menu" ref="chapterMenu" class="chapter-menu">
        <summary>Jump to a chapter</summary>
        <div class="chapter-filter">
          <label for="chapter-filter">Filter by title or date</label>
          <input id="chapter-filter" ref="chapterSearch" v-model="chapterQuery" type="search" autocomplete="off" @keydown.enter="openOnlyMatch">
        </div>
        <p v-if="chapterQuery.trim()" class="chapter-count" role="status">{{ chapterMatches.length === 1 ? '1 matching chapter'
          : chapterMatches.length ? chapterMatches.length + ' matching chapters' : 'No matching chapters. Try a year or another word.' }}</p>
        <nav class="chapter-nav" aria-label="History chapters">
          <a v-for="{ chapter } in chapterMatches" :key="chapter.id" :href="'#' + chapter.id"
            :aria-current="historyStops[active]?.id === chapter.id ? 'location' : undefined"
            @click="chooseChapter($event, chapter)">{{ chapter.label || chapter.title }}</a>
        </nav>
      </details>
      <section id="before-bitcoin" class="history-origins" tabindex="-1" aria-labelledby="origin-title">
          <h2 id="origin-title">Before Bitcoin</h2>
          <p>Nobody knows when or where money began. The familiar story starts with people bartering, then inventing money to make trades easier. The earliest records we have already show people keeping accounts.</p>
          <p>Here’s one way money might have grown out of returning favors. In a village, if you help fix a neighbor’s roof, you can trust them to help you later. In a town full of strangers, you need a way to carry that favor with you. Money lets you fix one person’s roof and buy bread from somebody you’ve never met.</p>
      </section>
      <div class="history-timeline" :class="{ 'stage-enabled': stageEnabled }">
        <HistoryStage :entries="stageEntries" :position="stagePosition" :enabled="stageEnabled" />
        <section class="history-origins history-prologue" aria-label="From early money to Bitcoin">
          <ol class="money-scenes" aria-label="A short history of money">
            <li v-for="(scene, index) in moneyHistory" :id="scene.id" :key="scene.id" tabindex="-1"
              :class="{ 'money-current': active === index + 1 }" :aria-current="active === index + 1 ? 'step' : undefined">
              <div class="chapter-marker"><span>{{ scene.date }}</span></div>
              <Teleport :to="stageTarget(scene.id)" :disabled="!stageEnabled">
                <div class="money-copy stage-content">
                  <h3>{{ scene.title }}</h3>
                  <p>{{ scene.text }}</p>
                  <p v-for="[label, id] in scene.related" :key="id" class="money-related"><a :href="'#' + id">{{ label }}</a></p>
                  <HistoryIllustration :scene="scene.art" />
                  <details>
                    <summary>Sources</summary>
                    <ul>
                      <li v-for="[label, href] in scene.sources" :key="href"><a :href="href">{{ label }}</a></li>
                    </ul>
                  </details>
                  <button type="button" class="bookmark" :disabled="!bookmarkReady" @click="toggleBookmark(scene.id)"
                    :aria-label="(savedChapterId === scene.id ? 'Clear saved place at ' : 'Save my place at ') + scene.title">
                    {{ savedChapterId === scene.id ? 'Clear saved place' : 'Save my place' }}
                  </button>
                  <span class="bookmark-feedback" role="status">{{ bookmarkFeedback?.id === scene.id ? bookmarkFeedback.message : '' }}</span>
                </div>
              </Teleport>
            </li>
          </ol>
          <section id="money-transition" class="stage-stop">
            <Teleport :to="stageTarget('money-transition')" :disabled="!stageEnabled">
              <div class="story-bridge stage-content">
            <p class="origin-takeaway">Money can carry the value of work you’ve already done. A bank deposit is a claim on a bank. A paper note might promise coin. The claim can fail even while the number on the account stays the same. With money people hold directly, purchasing power can still fall. The next chapters follow who can issue new units, what people can verify for themselves, and where the losses land.</p>
            <h3 class="origin-transition">How do you send money through a computer?</h3>
            <p>Some people worked on privacy, others on scarcity or a record nobody could quietly rewrite. Their ideas help explain what Satoshi put together.</p>
              </div>
            </Teleport>
          </section>
          <ol class="origin-threads">
            <li v-for="(idea, index) in origins" :id="'origin-idea-' + index" :key="idea.title">
              <div class="chapter-marker"><span>{{ idea.date }}</span></div>
              <Teleport :to="stageTarget('origin-idea-' + index)" :disabled="!stageEnabled">
                <div class="origin-card stage-content">
                  <HistoryIllustration :scene="{ kind: 'motif', motif: idea.motif }" />
                  <p class="chapter-date">{{ idea.name }}</p>
                  <h3><a :href="idea.source">{{ idea.title }}</a></h3>
                  <p>{{ idea.summary }}</p>
                  <p class="origin-kind">{{ idea.kind }}</p>
                </div>
              </Teleport>
            </li>
          </ol>
          <section id="money-before-bitcoin" class="stage-stop">
            <Teleport :to="stageTarget('money-before-bitcoin')" :disabled="!stageEnabled">
              <div class="story-bridge stage-content">
            <details class="money-prelude">
              <summary>What makes something money?</summary>
              <p>Bitcoin was a big bang. It created a scarce digital resource people could send directly. That settled a technical question and left a monetary one. How should new money reach people, and what would make them want to earn it, accept it and spend it?</p>
              <ul>
                <li><strong>Mises asks how planners can calculate costs.</strong> In 1920, the Austrian economist argued that a socialist economy without markets for capital goods would lack the prices planners need to tell which uses of scarce resources cost more. <a href="https://mises.org/library/book/economic-calculation-socialist-commonwealth">Read Mises’s essay</a>.</li>
                <li><strong>Graeber starts with who owes whom.</strong> In <em>Debt: The First 5,000 Years</em>, he challenges the story that people first bartered, then invented money. He looks at how people recorded debts and settled obligations long before modern cash. <a href="https://davidgraeber.org/books/debt-the-first-5000-years/">See Graeber’s book</a>.</li>
                <li><strong>How many people can keep track of favors?</strong> Robin Dunbar’s research inspired an estimate of roughly 150 stable relationships. Later research questions whether there’s a single limit. That leaves the everyday question of how to return a favor across a town where people barely know each other. <a href="https://www.psy.ox.ac.uk/publication/945607">Read Dunbar’s study</a> and <a href="https://pmc.ncbi.nlm.nih.gov/articles/PMC8103230/">the later analysis</a>.</li>
                <li><strong>Most money now takes the form of bank deposits.</strong> A commercial bank creates a deposit when it lends. Repaying the principal extinguishes deposit money. Banks still face capital, liquidity and other limits on their lending. <a href="https://www.bankofengland.co.uk/quarterly-bulletin/2014/q1/money-creation-in-the-modern-economy">Read the Bank of England’s explanation</a>.</li>
                <li><strong>Modern Monetary Theory starts with who issues the money.</strong> L. Randall Wray argues that a government spending its own currency faces a different constraint from a household. It can issue money, but that cannot create more workers, fuel or food on demand. <a href="https://doi.org/10.1057%2F9781137265142">See Wray’s introduction</a>.</li>
                <li><strong>When prices keep moving, waiting changes the deal.</strong> In one experiment, people who remembered the scenario put less value on future cash when asked to imagine higher inflation. Across 61 countries, higher inflation was associated with putting more weight on immediate money. Buying power, uncertainty and bills due now can all shape the choice. Whether people stay less willing to wait when inflation falls is still an open question. <a href="https://openaccess.city.ac.uk/id/eprint/19828/">Read the experiment</a> and <a href="https://pmc.ncbi.nlm.nih.gov/articles/PMC9584811/">the cross-country study</a>.</li>
              </ul>
              <p>Lotus builds on the technical breakthrough and changes the monetary design, starting with how coins come into circulation and why people would use them.</p>
            </details>
            <a class="origin-destination" href="#the-paper">Start in 2008</a>
              </div>
            </Teleport>
          </section>
        </section>

        <div class="history-story">
          <section v-for="(chapter, index) in chapters" :id="chapter.id" :key="chapter.id"
            class="history-chapter" :class="{ 'chapter-reached': index + moneyHistory.length + 1 <= active, 'chapter-current': index + moneyHistory.length + 1 === active, 'chapter-reset': junctions[chapter.id]?.genesis }"
            tabindex="-1"
            :aria-labelledby="chapter.id + '-heading'" :aria-current="index + moneyHistory.length + 1 === active ? 'step' : undefined">
            <span v-if="chapter.previousId" :id="chapter.previousId" class="chapter-alias" aria-hidden="true"></span>
            <template v-if="stageEnabled">
              <span v-for="event in chapter.parallel?.events" :id="event.id" :key="event.id" class="chapter-alias" aria-hidden="true"></span>
            </template>
            <div class="chapter-marker"><span>{{ chapter.date }}</span></div>
            <Teleport :to="stageTarget(chapter.id)" :disabled="!stageEnabled">
              <div class="chapter-panel stage-content">
                <h2 :id="chapter.id + '-heading'">{{ chapter.title }}</h2>
                <blockquote v-if="chapter.quote">
                  <p>“{{ chapter.quote }}”</p>
                  <cite>{{ chapter.quoteCredit }}</cite>
                </blockquote>
                <p v-for="paragraph in chapter.paragraphs" :key="paragraph">{{ paragraph }}</p>
                <p v-for="[label, id] in chapter.related" :key="id">
                  <a :href="'#' + id">{{ label }}</a>
                </p>
                <figure v-if="illustrations[chapter.id]?.kind === 'city'" class="chapter-scenery">
                  <img :src="'/assets/history/' + illustrations[chapter.id].image + '.webp'" width="1050" height="700"
                    alt="" loading="lazy" decoding="async" />
                  <figcaption>{{ illustrations[chapter.id].caption }}</figcaption>
                </figure>
                <HistoryIllustration v-if="chapterVisuals[chapter.id] && chapterVisuals[chapter.id].kind !== 'city'" :scene="chapterVisuals[chapter.id]" />
                <figure v-if="junctions[chapter.id]?.genesis" class="history-junction history-genesis">
                  <figcaption>Software and ledger</figcaption>
                  <dl>
                    <div>
                      <dt>Code inheritance</dt>
                      <dd class="code-inheritance">
                        <span>{{ junctions[chapter.id].code[0] }}</span>
                        <span>{{ junctions[chapter.id].code[1] }}</span>
                      </dd>
                    </div>
                    <div>
                      <dt>Independent ledger</dt>
                      <dd class="ledger-genesis">{{ junctions[chapter.id].genesis }}</dd>
                    </div>
                  </dl>
                </figure>
                <figure v-else-if="junctions[chapter.id]" class="history-junction"
                  :class="{ 'junction-tentative': junctions[chapter.id].tentative }">
                  <figcaption>{{ junctions[chapter.id].type }}</figcaption>
                  <p>{{ junctions[chapter.id].from }}</p>
                  <ul :class="{ 'junction-fork': junctions[chapter.id].to.length > 1 }">
                    <li v-for="branch in junctions[chapter.id].to" :key="branch">{{ branch }}</li>
                  </ul>
                </figure>
                <div v-if="chapter.parallel" class="parallel-events">
                  <h3>{{ chapter.parallel.title }}</h3>
                  <ol>
                    <li v-for="event in chapter.parallel.events" :id="stageEnabled ? undefined : event.id" :key="event.id"
                      :tabindex="relatedTargets.has(event.id) ? -1 : undefined">
                      <p class="parallel-date">{{ event.date }}</p>
                      <h4><a :href="event.source">{{ event.title }}</a></h4>
                      <p>{{ event.summary }}</p>
                    </li>
                  </ol>
                </div>
                <div class="chapter-actions">
                  <details class="chapter-sources">
                    <summary>Sources and recordings</summary>
                    <ul>
                      <li v-for="[label, href] in chapter.sources" :key="href"><a :href="href">{{ label }}</a></li>
                    </ul>
                  </details>
                  <a :href="'#' + chapter.id" @click="copyChapter($event, chapter.id)">Share chapter</a>
                  <button type="button" class="bookmark" :disabled="!bookmarkReady" @click="toggleBookmark(chapter.id)"
                    :aria-label="(savedChapterId === chapter.id ? 'Clear saved place at ' : 'Save my place at ') + chapter.title">
                    {{ savedChapterId === chapter.id ? 'Clear saved place' : 'Save my place' }}
                  </button>
                  <span v-if="shareFeedback?.id === chapter.id" role="status">{{ shareFeedback.message }}</span>
                  <span class="bookmark-feedback" role="status">{{ bookmarkFeedback?.id === chapter.id ? bookmarkFeedback.message : '' }}</span>
                </div>
              </div>
            </Teleport>
          </section>
        </div>
      </div>
      <p id="history-end" class="chapter-end"><NuxtLink class="button" to="/gameplan/">Read the Lotus Gameplan</NuxtLink></p>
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
.opening-links { display: flex; flex-wrap: wrap; justify-content: center; gap: .35rem 1rem; }
.opening-links a:last-child { border-color: #a36f98; }
.saved-place a { display: inline-block; color: inherit; text-underline-offset: .18em; }
.saved-place strong { display: block; }
.bookmark-feedback:empty { position: absolute; }
.bookmark {
  min-block-size: 44px;
  padding: .35rem 0;
  border: 0;
  background: transparent;
  color: var(--timeline-ink);
  font: inherit;
  text-decoration: underline;
  text-underline-offset: .18em;
  cursor: pointer;
}
.bookmark:disabled { cursor: default; }
.history-body {
  width: min(94%, 92rem);
  margin-inline: auto;
  padding-block: 1.5rem clamp(3rem, 7vw, 6rem);
}
.history-origins {
  margin: 1.5rem auto 2.5rem;
  scroll-margin-top: 1rem;
}
.history-origins > :is(h2, h3, p, details) {
  position: relative;
  max-width: 57ch;
  margin-inline: auto;
  padding: .35rem .6rem;
  background: var(--timeline-paper);
}
.history-origins > :is(h2, h3, p) { text-align: center; }
.history-origins > h2 {
  color: var(--timeline-ink);
  font-size: clamp(2rem, 5vw, 4rem);
  margin-block: 0 .55rem;
}
.money-scenes, .origin-threads {
  list-style: none;
  margin-block: 1.65rem 2rem;
  padding: 0;
}
.money-scenes h3, .origin-card h3 {
  margin: .1rem 0 .55rem;
  color: var(--timeline-ink);
  font-size: clamp(1.2rem, 2.5vw, 1.75rem);
  line-height: 1.16;
}
.money-copy p, .origin-card p { margin: 0 0 .65rem; }
.money-copy summary, .money-prelude summary { color: var(--purple); cursor: pointer; }
.money-copy details ul { margin-block: .4rem 0; padding-inline-start: 1.2rem; }
.money-copy :deep(.artifact-image) { height: clamp(8rem, 18vw, 13rem); }
.money-copy :deep(.scene-art) { min-height: clamp(6rem, 14vw, 10rem); }
.origin-card .history-illustration { width: 4.8rem; }
.origin-card .chapter-date, .origin-kind { color: #695366; font-size: .91rem; }
.origin-card .origin-kind { font-weight: 650; }
.money-prelude summary { font-weight: 700; }
.money-prelude ul { padding-inline-start: 1.35rem; }
.money-prelude li { margin-block: .65rem; }
.origin-destination {
  position: relative;
  display: table;
  margin: 1rem auto;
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
.chapter-menu[open] { width: min(100%, 47rem); }
.chapter-filter { display: grid; gap: .25rem; max-width: 26rem; margin-top: .65rem; }
.chapter-filter input { min-width: 0; min-height: 44px; padding: .45rem .65rem; font: inherit; }
.chapter-count { margin: .45rem 0 0; font-size: .9rem; }
.chapter-nav {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
  gap: .2rem .55rem;
  max-width: 47rem;
  margin-top: .7rem;
}
.chapter-nav a, .chapter-nav a:last-child { padding: .2rem .35rem; border: 0; }
.chapter-nav a[aria-current] { background: #f3e8f1; font-weight: 700; }

.history-timeline {
  --marker-width: clamp(8.75rem, 14vw, 12rem);
  --line-offset: 50%;
  position: relative;
}
.history-timeline::before {
  position: absolute;
  pointer-events: none;
  inset: 0 auto 0 var(--line-offset);
  width: 2px;
  transform: translateX(-50%);
  background: linear-gradient(transparent, var(--timeline-line) 2rem, var(--timeline-line) calc(100% - 2rem), transparent);
  content: '';
}
.history-story { padding-block: 1.25rem 2rem; }
.history-chapter, .money-scenes > li, .origin-threads > li {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr) var(--marker-width) minmax(0, 1fr);
  align-items: start;
  padding-block-end: clamp(1.35rem, 3.5vw, 3rem);
  scroll-margin-top: 1.25rem;
}
.history-chapter:last-child { padding-block-end: 0; }
.history-chapter:focus, .money-scenes > li:focus { outline: none; }
.history-chapter:focus-visible > .chapter-panel, .money-scenes > li:focus-visible > .money-copy {
  outline: 2px solid var(--purple);
  outline-offset: 3px;
}
.chapter-alias { position: absolute; inset: 0 auto auto 0; scroll-margin-top: 1.25rem; }
.chapter-reset::before {
  position: absolute;
  z-index: 2;
  pointer-events: none;
  top: -1.15rem;
  left: var(--line-offset);
  width: .5rem;
  height: 1.5rem;
  transform: translateX(-50%);
  background: var(--timeline-paper);
  content: '';
}
.chapter-marker {
  grid-area: 1 / 2;
  display: grid;
  place-items: center;
  position: relative;
  z-index: 2;
  min-height: 3.25rem;
  margin-top: 1.1rem;
}
.chapter-marker::before {
  position: absolute;
  inset-inline: 0 50%;
  top: 50%;
  height: 2px;
  background: repeating-linear-gradient(90deg, var(--timeline-line) 0 5px, #e8d7e5 5px 8px)
    var(--rail-cursor, 0px) 0;
  content: '';
}
:is(.history-chapter, .money-scenes > li, .origin-threads > li):nth-child(even) .chapter-marker::before {
  inset-inline: 50% 0;
  background-position-x: calc(-1 * var(--rail-cursor, 0px));
}
.chapter-marker::after {
  position: absolute;
  top: calc(50% - .19rem);
  left: 0;
  width: .42rem;
  height: .42rem;
  border: solid #915284;
  border-width: 2px 2px 0 0;
  transform: rotate(-135deg);
  content: '';
}
:is(.history-chapter, .money-scenes > li, .origin-threads > li):nth-child(even) .chapter-marker::after {
  right: 0;
  left: auto;
  transform: rotate(45deg);
}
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
.chapter-reached .chapter-marker span, .money-current .chapter-marker span {
  border-color: var(--timeline-ink);
  background: var(--timeline-ink);
  color: #fff7ee;
}
.chapter-current .chapter-marker span, .money-current .chapter-marker span { outline: 2px solid var(--timeline-line); outline-offset: 3px; }
.chapter-panel, .money-copy, .origin-card {
  --art-direction: -1;
  grid-area: 1 / 1;
  position: relative;
  min-width: 0;
  padding: clamp(.85rem, 2.3vw, 1.65rem);
  border: 1px solid #e8d7e5;
  border-radius: 1.1rem;
  background: #fffaf7;
  overflow-wrap: anywhere;
}
:is(.history-chapter, .money-scenes > li, .origin-threads > li):nth-child(even) > :is(.chapter-panel, .money-copy, .origin-card) {
  --art-direction: 1;
  grid-column: 3;
}
.history-illustration {
  min-width: 0;
  margin: 1rem 0;
}
.history-illustration :deep(figcaption),
.chapter-scenery figcaption {
  margin-top: .45rem;
  color: #695366;
  font-size: .86rem;
  line-height: 1.35;
  text-align: center;
}
.history-chapter .scene-motif { width: min(100%, 18rem); margin-inline: auto; }
.history-illustration :deep(.scene-art) {
  transform: translateX(calc(var(--art-shift, 0rem) * var(--art-direction)));
  opacity: var(--art-opacity, 1);
}
.history-illustration :deep(.paper-actor) {
  transform-origin: center bottom;
  transform: translateY(calc((1 - var(--prop-progress, 1)) * 3rem)) rotate(calc(-5deg - (1 - var(--prop-progress, 1)) * 24deg));
}
.history-illustration :deep(.pizza-pies i) {
  transform: translateX(calc((1 - var(--prop-progress, 1)) * -3rem)) rotate(calc((1 - var(--prop-progress, 1)) * -160deg));
}
.history-illustration :deep(.pizza-pies i + i) {
  transform: translateX(calc((1 - var(--prop-progress, 1)) * 3rem)) rotate(calc((1 - var(--prop-progress, 1)) * 180deg));
}
.history-illustration :deep(.lineage-paths > span) {
  transform: translateY(calc((1 - var(--prop-progress, 1)) * 1.8rem));
}
.history-illustration :deep(.scene-rewards i) {
  transform-origin: bottom;
  transform: scaleY(calc(.10 + .9 * var(--prop-progress, 1)));
}
.chapter-scenery { margin: 1rem 0; opacity: var(--art-opacity, 1); }
.chapter-scenery img {
  display: block;
  width: 100%;
  height: auto;
  max-height: 18rem;
  object-fit: cover;
  border-radius: .65rem;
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
.history-genesis {
  width: min(100%, 33rem);
  border: 1px solid var(--timeline-line);
  border-radius: .6rem;
  background: #301f37;
  color: #fff0e2;
}
.history-genesis dl { margin: .55rem 0 0; }
.history-genesis dl > div + div {
  margin-block-start: .65rem;
  padding-block-start: .65rem;
  border-block-start: 1px solid #84637f;
}
.history-genesis dt { color: #edb784; font-size: .86rem; font-weight: 700; }
.history-genesis dd { margin: .25rem 0 0; }
.code-inheritance { display: flex; gap: .15rem .5rem; flex-wrap: wrap; align-items: center; justify-content: center; }
.code-inheritance span + span::before {
  display: inline-block;
  width: 1rem;
  margin-inline-end: .4rem;
  border-block-start: 1px dashed currentColor;
  vertical-align: middle;
  content: '';
}
.ledger-genesis::before {
  display: inline-block;
  width: .52em;
  height: .52em;
  margin-inline-end: .38em;
  border-radius: 50%;
  background: currentColor;
  vertical-align: .12em;
  content: '';
}
.parallel-events { margin: 1.15rem 0; }
.parallel-events h3 {
  margin: 0 0 .8rem;
  color: var(--timeline-ink);
  font-size: clamp(1.12rem, 2.2vw, 1.45rem);
}
.parallel-events ol {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr));
  gap: .7rem;
  list-style: none;
  padding: 0;
  margin: 0;
}
.parallel-events li {
  min-width: 0;
  padding: .55rem .68rem;
  border-inline-start: 2px solid var(--timeline-line);
  scroll-margin-top: 1.25rem;
}
.parallel-events h4 { margin: .1rem 0 .25rem; font-size: 1.2rem; }
.parallel-events p { margin: 0; }
.parallel-events .parallel-date { color: #695366; font-size: .91rem; }
.chapter-end { margin-block: 1.7rem 0; text-align: center; }
.chapter-end .button { display: inline-block; }
@media (max-width: 60rem) {
  .history-timeline { --line-offset: .46rem; }
  .history-origins > :is(h2, h3, p, details), .origin-destination { margin-inline-start: 1.65rem; }
  .history-chapter, .money-scenes > li, .origin-threads > li {
    grid-template-columns: 1.65rem minmax(0, 1fr);
    padding-block-end: 1.5rem;
  }
  :is(.history-chapter, .money-scenes > li, .origin-threads > li):nth-child(n) > :is(.chapter-panel, .money-copy, .origin-card) {
    --art-direction: 1;
    grid-area: 2 / 2;
    margin-top: .5rem;
  }
  .chapter-marker {
    grid-area: 1 / 2;
    justify-self: start;
    min-width: 0;
    min-height: auto;
    margin: 0;
  }
  :is(.history-chapter, .money-scenes > li, .origin-threads > li):nth-child(n) .chapter-marker::before {
    inset-inline: -1.19rem 50%;
  }
  :is(.history-chapter, .money-scenes > li, .origin-threads > li):nth-child(n) .chapter-marker::after {
    inset-inline: -1.19rem auto;
    transform: rotate(45deg);
  }
  .chapter-marker span { max-width: 100%; }
  .history-illustration :deep(.scene-art) { transform: translateX(calc(var(--art-shift, 0rem) * .26)); }
}
.story-bridge {
  position: relative;
  max-width: 57ch;
  margin-inline: auto;
  padding: .6rem;
  background: var(--timeline-paper);
}
.stage-enabled {
  margin-inline: calc((min(94vw, 92rem) - 100vw) / 2 + .5rem);
  padding-block-end: 40vh;
}
.stage-enabled::before,
.stage-enabled .chapter-reset::before,
.stage-enabled .chapter-marker { display: none; }
.stage-enabled :is(.history-story, .history-prologue, .money-scenes, .origin-threads) {
  margin: 0;
  padding: 0;
}
.stage-enabled :is(.history-chapter, .money-scenes > li, .origin-threads > li, .stage-stop) {
  height: clamp(19rem, 54vh, 38rem);
  padding: 0;
  scroll-margin-block-start: 1rem;
}
.history-timeline :deep(.stage-card) .stage-content {
  display: block;
  width: 100%;
  max-width: none;
  padding: clamp(.75rem, 1.6vw, 1.55rem);
  border: 0;
  border-radius: 0;
  background: transparent;
}
.history-timeline :deep(.stage-card) .chapter-panel h2 {
  font-size: clamp(1.45rem, 2.5vw, 2.4rem);
}
@media (prefers-reduced-motion: reduce) {
  .history-illustration :deep(.scene-art), .chapter-scenery { transform: none; opacity: 1; }
}
</style>
