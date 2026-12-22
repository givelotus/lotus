<script setup>
const lp = useLocalizedHref()
import { useI18n } from 'vue-i18n'
import updates from '../data/updates.json'
import LotusButton from '../components/ui/LotusButton.vue'
import LotusCard from '../components/ui/LotusCard.vue'

const { t, locale } = useI18n({ useScope: 'global' })
const hydrated = ref(false)
onMounted(() => {
  hydrated.value = true
})

function formatIsoDate(iso) {
  const raw = String(iso)
  if (!hydrated.value) return raw
  const [year, month, day] = raw.split('-').map(Number)
  if (!year || !month || !day) return raw
  try {
    return new Intl.DateTimeFormat(locale.value, {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(Date.UTC(year, month - 1, day)))
  } catch {
    return raw
  }
}

const PACKAGE_VERSION_RE = /(\b[a-zA-Z0-9_-]+@\d+(?:\.\d+)+)/g

function splitInlineCode(text) {
  const parts = String(text ?? '').split(PACKAGE_VERSION_RE)
  const out = []
  for (let i = 0; i < parts.length; i += 1) {
    const value = parts[i]
    if (!value) continue
    out.push({ code: i % 2 === 1, value })
  }
  return out
}

const memberPilot = useRuntimeConfig().public.memberPilot
const localReview = useLocalReview()
const route = useRoute()
const canonicalUrl = computed(() => {
  const path = route.path.endsWith('/') ? route.path : `${route.path}/`
  return `https://lotus.net${path}`
})
const fullPageTitle = computed(() => `${t('updatesPage.metaTitle')} · Lotus`)
const metaDescription = computed(() => t('updatesPage.metaDescription'))

useHead({
  title: () => t('updatesPage.metaTitle'),
  meta: [{
    name: 'description',
    content: metaDescription,
  }],
})
useSeoMeta({
  ogTitle: fullPageTitle,
  ogDescription: metaDescription,
  ogUrl: canonicalUrl,
  twitterTitle: fullPageTitle,
  twitterDescription: metaDescription,
})
</script>

<template>
  <main id="content" tabindex="-1" class="article updates-page">
    <p class="eyebrow">{{ t('updatesPage.eyebrow') }}</p>
    <h1>{{ t('updatesPage.heading') }}</h1>
    <p class="lead">{{ t('updatesPage.lead') }}</p>
    <ClientOnly>
      <p v-if="localReview && memberPilot">
        <NuxtLink to="/review/account/#newsletter-heading" external>{{ t('updatesPage.manageEmailUpdates') }}</NuxtLink>
      </p>
    </ClientOnly>

    <LotusCard as="section" tone="tinted" padding="spacious" class="milestone-card" aria-labelledby="current-milestone">
      <div class="milestone-header">
        <div>
          <p class="milestone-label">{{ t('updatesPage.milestone.label') }}</p>
          <h2 id="current-milestone">{{ t('updatesPage.milestone.heading') }}</h2>
        </div>
        <span class="live-pill">{{ t('updatesPage.milestone.livePill') }}</span>
      </div>
      <p class="milestone-intro">
        {{ t('updatesPage.milestone.intro') }}
      </p>
      <ul class="milestone-grid">
        <LotusCard as="li" padding="compact" class="milestone-item">
          <strong>{{ t('updatesPage.milestone.vase.title') }}</strong>
          <span>{{ t('updatesPage.milestone.vase.body') }}</span>
          <NuxtLink :to="lp('/wallets/#vase')">{{ t('updatesPage.milestone.vase.link') }}</NuxtLink>
        </LotusCard>
        <LotusCard as="li" padding="compact" class="milestone-item">
          <strong>{{ t('updatesPage.milestone.compiler.titlePrefix') }} <code>edition 2026.2</code></strong>
          <span>{{ t('updatesPage.milestone.compiler.bodyBefore') }}<code>cu</code>{{ t('updatesPage.milestone.compiler.bodyAfter') }}</span>
          <a href="/developers/specs/lotus-language/">{{ t('updatesPage.milestone.compiler.link') }}</a>
        </LotusCard>
        <LotusCard as="li" padding="compact" class="milestone-item">
          <strong>{{ t('updatesPage.milestone.contracts.title') }}</strong>
          <span>{{ t('updatesPage.milestone.contracts.body') }}</span>
          <NuxtLink :to="lp('/developers/')">{{ t('updatesPage.milestone.contracts.link') }}</NuxtLink>
        </LotusCard>
        <LotusCard as="li" padding="compact" class="milestone-item">
          <strong>{{ t('updatesPage.milestone.chronik.title') }}</strong>
          <span>{{ t('updatesPage.milestone.chronik.body') }}</span>
          <NuxtLink :to="lp('/developers/#tools')">{{ t('updatesPage.milestone.chronik.link') }}</NuxtLink>
        </LotusCard>
      </ul>
    </LotusCard>

    <section aria-labelledby="release-feed" class="feed">
      <div class="feed-header">
        <h2 id="release-feed">{{ t('updatesPage.feed.heading') }}</h2>
        <a class="rss-link" href="/updates/feed.xml">{{ t('updatesPage.feed.rssLink') }}</a>
      </div>
      <article
        v-for="update in updates"
        :id="update.id"
        :key="update.id"
        class="update-entry"
        :lang="locale !== 'en' ? 'en' : undefined"
      >
        <h3>{{ update.title }}</h3>
        <p class="date" :lang="locale !== 'en' ? locale : undefined"><time :datetime="update.date">{{ formatIsoDate(update.date) }}</time></p>
        <p>
          <template v-for="(seg, idx) in splitInlineCode(update.summary)" :key="idx">
            <code v-if="seg.code">{{ seg.value }}</code>
            <template v-else>{{ seg.value }}</template>
          </template>
        </p>
        <ul>
          <li v-for="item in update.items" :key="item.path">
            <template v-for="(seg, idx) in splitInlineCode(item.text)" :key="idx">
              <code v-if="seg.code">{{ seg.value }}</code>
              <template v-else>{{ seg.value }}</template>
            </template>{{ ' ' }}<NuxtLink :to="lp(item.path)">{{ item.label }}</NuxtLink>.
          </li>
        </ul>
      </article>
    </section>

    <LotusCard as="section" tone="tinted" padding="spacious" class="updates-cta" aria-labelledby="updates-cta-heading">
      <h2 id="updates-cta-heading">{{ t('updatesPage.cta.heading') }}</h2>
      <p>
        {{ t('updatesPage.cta.body') }}
      </p>
      <div class="updates-cta-actions">
        <LotusButton to="/get-started/" variant="primary">{{ t('updatesPage.cta.getStarted') }}</LotusButton>
        <LotusButton to="/community/" variant="secondary">{{ t('updatesPage.cta.joinLotusia') }}</LotusButton>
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
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  min-block-size: 1.65rem;
  line-height: 1.5;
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
