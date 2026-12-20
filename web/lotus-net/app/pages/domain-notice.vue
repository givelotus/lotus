<script setup>
const lp = useLocalizedHref()
import { useI18n } from 'vue-i18n'
import LotusCard from '../components/ui/LotusCard.vue'

const { t } = useI18n({ useScope: 'global' })
const route = useRoute()
const canonicalUrl = computed(() => {
  const path = route.path.endsWith('/') ? route.path : `${route.path}/`
  return `https://lotus.net${path}`
})
const fullPageTitle = computed(() => `${t('domainNoticePage.pageTitle')} · Lotus`)
const metaDescription = computed(() => t('domainNoticePage.metaDescription'))

const noticeStructuredData = computed(() => ({
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: [
    {
      '@type': 'Question',
      name: t('getStarted.faq.officialDomains.question'),
      acceptedAnswer: {
        '@type': 'Answer',
        text: t('getStarted.faq.officialDomains.body'),
      },
    },
    {
      '@type': 'Question',
      name: t('domainNoticePage.expired.heading'),
      acceptedAnswer: {
        '@type': 'Answer',
        text: t('domainNoticePage.expired.body'),
      },
    },
    {
      '@type': 'Question',
      name: t('domainNoticePage.legacy.heading'),
      acceptedAnswer: {
        '@type': 'Answer',
        text: t('domainNoticePage.legacy.body'),
      },
    },
    {
      '@type': 'Question',
      name: t('domainNoticePage.notErc20.heading'),
      acceptedAnswer: {
        '@type': 'Answer',
        text: t('domainNoticePage.notErc20.body'),
      },
    },
  ],
}))

useHead({
  title: () => t('domainNoticePage.pageTitle'),
  meta: [{
    name: 'description',
    content: metaDescription,
  }],
  script: [{
    key: 'domain-notice-jsonld',
    type: 'application/ld+json',
    innerHTML: () => JSON.stringify(noticeStructuredData.value),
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
  <main id="content" tabindex="-1" class="article domain-notice-page">
    <p class="eyebrow">{{ t('domainNoticePage.eyebrow') }}</p>
    <h1>{{ t('domainNoticePage.heading') }}</h1>
    <p class="lead">{{ t('domainNoticePage.lead') }}</p>

    <LotusCard as="section" tone="tinted" padding="spacious" class="notice-card" aria-labelledby="official-heading">
      <h2 id="official-heading">{{ t('domainNoticePage.official.heading') }}</h2>
      <p>{{ t('domainNoticePage.official.intro') }}</p>
      <ul class="domain-list">
        <li>
          <strong><a href="https://lotus.net/">https://lotus.net/</a></strong>
          — {{ t('domainNoticePage.official.siteDesc') }}
        </li>
        <li>
          <strong><a href="https://wallet.lotus.net/" target="_blank" rel="noopener noreferrer">https://wallet.lotus.net/</a></strong>
          — {{ t('domainNoticePage.official.walletDesc') }}
        </li>
        <li>
          <strong><a href="https://explorer.lotus.net/" target="_blank" rel="noopener noreferrer">https://explorer.lotus.net/</a></strong>
          — {{ t('domainNoticePage.official.explorerDesc') }}
        </li>
        <li>
          <strong><a href="https://github.com/givelotus" target="_blank" rel="noopener noreferrer">https://github.com/givelotus</a></strong>
          — {{ t('domainNoticePage.official.githubDesc') }}
        </li>
        <li>
          <strong><a href="https://x.com/givelotusa" target="_blank" rel="noopener noreferrer">https://x.com/givelotusa</a></strong>
          — {{ t('domainNoticePage.official.twitterDesc') }}
        </li>
        <li>
          <strong><a href="https://t.me/TheLotusNetwork" target="_blank" rel="noopener noreferrer">https://t.me/TheLotusNetwork</a></strong>
          — {{ t('domainNoticePage.official.telegramDesc') }}
        </li>
        <li>
          <strong><a href="https://www.npmjs.com/package/@givelotus/compiler" target="_blank" rel="noopener noreferrer">@givelotus/compiler</a></strong>
          — {{ t('domainNoticePage.official.npmDesc') }}
        </li>
      </ul>
    </LotusCard>

    <section class="notice-section warning-box" aria-labelledby="expired-heading">
      <h2 id="expired-heading">{{ t('domainNoticePage.expired.heading') }}</h2>
      <p>{{ t('domainNoticePage.expired.body') }}</p>
    </section>

    <section class="notice-section" aria-labelledby="legacy-heading">
      <h2 id="legacy-heading">{{ t('domainNoticePage.legacy.heading') }}</h2>
      <p>{{ t('domainNoticePage.legacy.body') }}</p>
      <p>
        <NuxtLink :to="lp('/legacy/')">{{ t('domainNoticePage.legacy.link') }}</NuxtLink>
      </p>
    </section>

    <section class="notice-section" aria-labelledby="not-erc20-heading">
      <h2 id="not-erc20-heading">{{ t('domainNoticePage.notErc20.heading') }}</h2>
      <p>{{ t('domainNoticePage.notErc20.body') }}</p>
    </section>

    <section class="notice-section" aria-labelledby="verify-heading">
      <h2 id="verify-heading">{{ t('domainNoticePage.verify.heading') }}</h2>
      <p>{{ t('domainNoticePage.verify.body') }}</p>
      <p>
        <NuxtLink :to="lp('/downloads/')">{{ t('domainNoticePage.verify.downloadsLink') }}</NuxtLink>
        ·
        <NuxtLink :to="lp('/faq/')">{{ t('domainNoticePage.verify.faqLink') }}</NuxtLink>
      </p>
    </section>
  </main>
</template>

<style scoped>
.domain-notice-page {
  width: min(88%, 50rem);
}

.eyebrow {
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 0.82rem;
  font-weight: 800;
  color: var(--purple);
  margin: 0 0 0.45rem;
}

.lead {
  font-size: clamp(1.06rem, 1.45vw, 1.18rem);
  line-height: 1.62;
  max-width: 62ch;
}

.notice-card {
  margin: 1.75rem 0;
}

.notice-card h2 {
  margin-top: 0;
}

.domain-list {
  display: grid;
  gap: 0.55rem;
  padding-left: 1.25rem;
  margin-bottom: 0;
}

.notice-section {
  margin: 2rem 0;
}

.warning-box {
  padding: 1.15rem 1.35rem;
  border: 1px solid #e0b8c8;
  border-left: 4px solid #9e1b4f;
  border-radius: 0.75rem;
  background: #fdf5f8;
}

.warning-box h2 {
  margin-top: 0;
  color: #7c143d;
}

.warning-box p:last-child {
  margin-bottom: 0;
}
</style>
