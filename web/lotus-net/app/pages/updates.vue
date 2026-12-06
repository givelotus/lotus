<script setup>
import updates from '../data/updates.json'
import LotusCard from '../components/ui/LotusCard.vue'

const dateLabel = new Intl.DateTimeFormat('en', { dateStyle: 'long', timeZone: 'UTC' })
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
    <p class="lead">What’s live on the Lotus network today and what the team has shipped.</p>
    <p v-if="localReview && memberPilot">
      <NuxtLink to="/review/account/#newsletter-heading">Manage email updates</NuxtLink>
    </p>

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
      <h2 id="release-feed">Recent dispatches</h2>
      <article v-for="update in updates" :id="update.id" :key="update.id" class="update-entry">
        <h3>{{ update.title }}</h3>
        <p class="date"><time :datetime="update.date">{{ dateLabel.format(new Date(update.date)) }}</time></p>
        <p>{{ update.summary }}</p>
        <ul>
          <li v-for="item in update.items" :key="item.path">
            {{ item.text }}
            <NuxtLink :to="item.path">{{ item.label }}</NuxtLink>.
          </li>
        </ul>
      </article>
    </section>

    <p class="rss-link"><a href="/updates/feed.xml">Follow updates by RSS</a></p>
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
  margin-top: 2rem;
  font-weight: 650;
}
</style>
