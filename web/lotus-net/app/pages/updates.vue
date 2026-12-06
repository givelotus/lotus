<script setup>
import updates from '../data/updates.json'
import LotusButton from '../components/ui/LotusButton.vue'
import LotusCard from '../components/ui/LotusCard.vue'

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]

function formatIsoDate(iso) {
  const [year, month, day] = String(iso).split('-').map(Number)
  if (!year || !month || !day || !MONTHS[month - 1]) return String(iso)
  return `${MONTHS[month - 1]} ${day}, ${year}`
}

const memberPilot = useRuntimeConfig().public.memberPilot
const localReview = useLocalReview()

useHead({
  title: 'Lotus Updates',
  meta: [{
    name: 'description',
    content: 'Current public testnet milestone and changelog of what Lotus has shipped—Vase Web, Lotus Compiler edition 2026.2, Standard Contracts, and Chronik.',
  }],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article updates-page">
    <p class="eyebrow">Shipped &amp; live now</p>
    <h1>Lotus Updates</h1>
    <p class="lead">Building global peer-to-peer money in the open—here is what’s live on the Lotus network today and what shipped most recently.</p>
    <ClientOnly>
      <p v-if="localReview && memberPilot">
        <NuxtLink to="/review/account/#newsletter-heading">Manage email updates</NuxtLink>
      </p>
    </ClientOnly>

    <LotusCard as="section" tone="tinted" padding="spacious" class="milestone-card" aria-labelledby="current-milestone">
      <div class="milestone-header">
        <div>
          <p class="milestone-label">Current Milestone</p>
          <h2 id="current-milestone">Public Testnet</h2>
        </div>
        <span class="live-pill">Live now</span>
      </div>
      <p class="milestone-intro">
        The Lotus public testnet is open for anyone to try—send free test XPI, inspect confirmed
        blocks, and build contracts with the current developer stack:
      </p>
      <ul class="milestone-grid">
        <LotusCard as="li" padding="compact" class="milestone-item">
          <strong>Vase Web</strong>
          <span>Official browser wallet for sending and receiving free test XPI with exact pre-sign previews.</span>
          <NuxtLink to="/wallets/#vase">Open Vase Web</NuxtLink>
        </LotusCard>
        <LotusCard as="li" padding="compact" class="milestone-item">
          <strong>Lotus Compiler <code>edition 2026.2</code></strong>
          <span>Static Cost Unit (<code>cu</code>) analysis, nominal hash types, and deterministic script compilation.</span>
          <a href="/developers/specs/lotus-language/">Language reference</a>
        </LotusCard>
        <LotusCard as="li" padding="compact" class="milestone-item">
          <strong>Standard Contracts</strong>
          <span>Compile-verified building blocks for vaults, native tokens, escrows, and composable covenants.</span>
          <NuxtLink to="/developers/">Developer portal</NuxtLink>
        </LotusCard>
        <LotusCard as="li" padding="compact" class="milestone-item">
          <strong>Chronik</strong>
          <span>Fast indexed blockchain API powering real-time wallet balances, history, and Explorer.</span>
          <NuxtLink to="/developers/#tools">SDK &amp; indexer tools</NuxtLink>
        </LotusCard>
      </ul>
    </LotusCard>

    <section aria-labelledby="release-feed" class="feed">
      <div class="feed-header">
        <h2 id="release-feed">Recent dispatches</h2>
        <a class="rss-link" href="/updates/feed.xml">Follow updates by RSS</a>
      </div>
      <article v-for="update in updates" :id="update.id" :key="update.id" class="update-entry">
        <h3>{{ update.title }}</h3>
        <p class="date"><time :datetime="update.date">{{ formatIsoDate(update.date) }}</time></p>
        <p>{{ update.summary }}</p>
        <ul>
          <li v-for="item in update.items" :key="item.path">
            {{ item.text }}
            <NuxtLink :to="item.path">{{ item.label }}</NuxtLink>.
          </li>
        </ul>
      </article>
    </section>

    <LotusCard as="section" tone="tinted" padding="spacious" class="updates-cta" aria-labelledby="updates-cta-heading">
      <h2 id="updates-cta-heading">Try the public testnet</h2>
      <p>
        Open Vase Web in any browser to test instant payments, or join the Lotusia community to
        follow upcoming releases and help shape what ships next.
      </p>
      <div class="updates-cta-actions">
        <LotusButton to="/get-started/" variant="primary">Get started</LotusButton>
        <LotusButton to="/community/" variant="secondary">Join Lotusia</LotusButton>
      </div>
    </LotusCard>
  </main>
</template>

<style scoped>
.eyebrow {
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 0.82rem;
  font-weight: 800;
  color: var(--purple);
  margin-bottom: 0.35rem;
}
.updates-page .lead {
  font-size: clamp(1.04rem, 1.45vw, 1.18rem);
  line-height: 1.6;
  max-width: 60ch;
}
.milestone-card {
  margin: 1.6rem 0 2.5rem;
}
.milestone-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.5rem 1rem;
  margin-bottom: 0.75rem;
}
.milestone-label {
  margin: 0 0 0.2rem;
  font-size: 0.82rem;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: #5d475e;
}
.milestone-header h2 {
  border-top: 0;
  padding-top: 0;
  margin: 0;
  color: var(--purple);
}
.live-pill {
  display: inline-flex;
  align-items: center;
  padding: 0.28rem 0.8rem;
  border-radius: 999px;
  background: var(--purple);
  color: #fff;
  font-size: 0.82rem;
  font-weight: 750;
}
.milestone-intro {
  margin: 0 0 1.2rem;
}
.milestone-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr));
  gap: 0.9rem;
  list-style: none;
  padding: 0;
  margin: 0;
}
.milestone-item {
  gap: 0.35rem;
  font-size: 0.94rem;
  line-height: 1.48;
}
.milestone-grid strong {
  color: var(--ink);
  font-size: 1.02rem;
}
.milestone-grid a {
  font-weight: 650;
  margin-top: 0.2rem;
}
.feed {
  margin-top: 2rem;
}
.feed-header {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5rem 1rem;
  border-top: 1px solid var(--line);
  padding-top: 1.3rem;
  margin: 2.5rem 0 1rem;
}
.feed-header h2 {
  border-top: 0;
  padding-top: 0;
  margin: 0;
}
.update-entry {
  padding: 1.25rem 0;
  border-top: 1px solid var(--line);
}
.update-entry h3 {
  margin: 0 0 0.3rem;
  font-size: 1.3rem;
}
.date {
  color: #655a65;
  margin-top: 0;
  font-size: 0.92rem;
}
.rss-link {
  font-weight: 650;
  font-size: 0.95rem;
  white-space: nowrap;
}
.updates-cta {
  margin-top: 2.25rem;
  gap: 0.75rem;
}
.updates-cta h2 {
  border-top: 0;
  padding-top: 0;
  margin: 0;
  font-size: 1.45rem;
  color: var(--purple);
}
.updates-cta p {
  margin: 0;
}
.updates-cta-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  margin-top: 0.35rem;
}
</style>
