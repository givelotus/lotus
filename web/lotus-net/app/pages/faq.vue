<script setup>
const lp = useLocalizedHref()
import { useI18n } from 'vue-i18n'
import LotusAccordion from '../components/ui/LotusAccordion.vue'
import LotusButton from '../components/ui/LotusButton.vue'
import LotusCard from '../components/ui/LotusCard.vue'

const { t } = useI18n({ useScope: 'global' })
const route = useRoute()
const canonicalUrl = computed(() => {
  const path = route.path.endsWith('/') ? route.path : `${route.path}/`
  return `https://lotus.net${path}`
})
const fullPageTitle = computed(() => `${t('getStarted.faq.pageTitle')} · Lotus`)
const metaDescription = computed(() => t('getStarted.faq.metaDescription'))

const faqItems = computed(() => [
  { id: 'what-is-lotus', question: t('getStarted.faq.whatIsLotus.question') },
  { id: 'vs-bitcoin', question: t('getStarted.faq.vsBitcoin.question') },
  { id: 'how-to-get-xpi', question: t('getStarted.faq.howToGetXpi.question') },
  { id: 'which-wallet', question: t('getStarted.faq.whichWallet.question') },
  { id: 'vs-stablecoins', question: t('getStarted.faq.vsStablecoins.question') },
  { id: 'mining-safety', question: t('getStarted.faq.miningSafety.question') },
  { id: 'scams-and-recovery', question: t('getStarted.faq.scamsAndRecovery.question') },
  { id: 'coin-expiry', question: t('getStarted.faq.coinExpiry.question') },
  { id: 'official-domains', question: t('getStarted.faq.officialDomains.question') },
  { id: 'cash-out', question: t('getStarted.faq.cashOut.question') },
  { id: 'lotus-legacy', question: t('getStarted.faq.lotusLegacy.question') },
  { id: 'quantum-resistant', question: t('getStarted.faq.quantum.question') },
  { id: 'monetary-policy', question: t('getStarted.faq.monetaryPolicy.question') },
  { id: 'try-with-someone', question: t('getStarted.faq.tryWithSomeone.question') },
  { id: 'community-help', question: t('getStarted.faq.communityHelp.question') },
])

const faqStructuredData = computed(() => ({
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: [
    {
      '@type': 'Question',
      name: t('getStarted.faq.whatIsLotus.question'),
      acceptedAnswer: {
        '@type': 'Answer',
        text: t('getStarted.faq.whatIsLotus.body'),
      },
    },
    {
      '@type': 'Question',
      name: t('getStarted.faq.vsBitcoin.question'),
      acceptedAnswer: {
        '@type': 'Answer',
        text: t('getStarted.faq.vsBitcoin.body'),
      },
    },
    {
      '@type': 'Question',
      name: t('getStarted.faq.howToGetXpi.question'),
      acceptedAnswer: {
        '@type': 'Answer',
        text: t('getStarted.faq.howToGetXpi.body'),
      },
    },
    {
      '@type': 'Question',
      name: t('getStarted.faq.whichWallet.question'),
      acceptedAnswer: {
        '@type': 'Answer',
        text: t('getStarted.faq.whichWallet.body'),
      },
    },
    {
      '@type': 'Question',
      name: t('getStarted.faq.coinExpiry.question'),
      acceptedAnswer: {
        '@type': 'Answer',
        text: ['lead', 'why', 'who', 'keep'].map(part => t(`getStarted.faq.coinExpiry.${part}`)).join(' '),
      },
    },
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
      name: t('getStarted.faq.cashOut.question'),
      acceptedAnswer: {
        '@type': 'Answer',
        text: t('getStarted.faq.cashOut.body'),
      },
    },
    {
      '@type': 'Question',
      name: t('getStarted.faq.lotusLegacy.question'),
      acceptedAnswer: {
        '@type': 'Answer',
        text: t('getStarted.faq.lotusLegacy.body'),
      },
    },
    {
      '@type': 'Question',
      name: t('getStarted.faq.quantum.question'),
      acceptedAnswer: {
        '@type': 'Answer',
        text: [
          t('getStarted.faq.quantum.lead'),
          ...['hashedKeys', 'signatures', 'largeNumbers', 'opcodes'].map(
            point => `${t(`getStarted.faq.quantum.${point}.label`)} ${t(`getStarted.faq.quantum.${point}.body`)}`,
          ),
        ].join(' '),
      },
    },
    {
      '@type': 'Question',
      name: t('getStarted.faq.monetaryPolicy.question'),
      acceptedAnswer: {
        '@type': 'Answer',
        text: `${t('getStarted.faq.monetaryPolicy.body')} ${t('getStarted.faq.monetaryPolicy.links', {
          whyLotus: t('getStarted.faq.monetaryPolicy.whyLotusLink'),
          rapture: t('getStarted.faq.monetaryPolicy.raptureLink'),
        })}`,
      },
    },
    {
      '@type': 'Question',
      name: t('getStarted.faq.tryWithSomeone.question'),
      acceptedAnswer: {
        '@type': 'Answer',
        text: t('getStarted.faq.tryWithSomeone.body', {
          gameplanLink: t('getStarted.faq.tryWithSomeone.gameplanLink'),
        }),
      },
    },
    {
      '@type': 'Question',
      name: t('getStarted.faq.communityHelp.question'),
      acceptedAnswer: {
        '@type': 'Answer',
        text: t('getStarted.faq.communityHelp.body', {
          communityLink: t('getStarted.faq.communityHelp.communityLink'),
          updatesLink: t('getStarted.faq.communityHelp.updatesLink'),
        }),
      },
    },
  ],
}))

useHead(() => ({
  title: t('getStarted.faq.pageTitle'),
  meta: [{
    name: 'description',
    content: metaDescription.value,
  }],
  script: [{
    key: 'lotus-faq-jsonld',
    type: 'application/ld+json',
    innerHTML: JSON.stringify(faqStructuredData.value),
  }],
}))
useSeoMeta({
  ogTitle: fullPageTitle,
  ogDescription: metaDescription,
  ogUrl: canonicalUrl,
  twitterTitle: fullPageTitle,
  twitterDescription: metaDescription,
})
</script>

<template>
  <main id="content" tabindex="-1" class="article faq-page">
    <p class="eyebrow">{{ t('getStarted.faq.eyebrow') }}</p>
    <h1>{{ t('getStarted.faq.heading') }}</h1>
    <p class="lead">
      {{ t('getStarted.faq.lead') }}
    </p>

    <LotusAccordion :items="faqItems" :default-open="['what-is-lotus']">
      <template #what-is-lotus>
        <p>{{ t('getStarted.faq.whatIsLotus.body') }}</p>
      </template>

      <template #vs-bitcoin>
        <p>{{ t('getStarted.faq.vsBitcoin.body') }}</p>
      </template>

      <template #how-to-get-xpi>
        <p>{{ t('getStarted.faq.howToGetXpi.body') }}</p>
      </template>

      <template #which-wallet>
        <p>{{ t('getStarted.faq.whichWallet.body') }}</p>
      </template>

      <template #vs-stablecoins>
        <p>{{ t('getStarted.faq.vsStablecoins.body') }}</p>
      </template>

      <template #mining-safety>
        <p>{{ t('getStarted.faq.miningSafety.body') }}</p>
      </template>

      <template #scams-and-recovery>
        <p>{{ t('getStarted.faq.scamsAndRecovery.body') }}</p>
      </template>

      <template #coin-expiry>
        <p v-for="part in ['lead', 'why', 'who', 'keep']" :key="part">{{ t(`getStarted.faq.coinExpiry.${part}`) }}</p>
        <p><a href="/developers/specs/monetary/#coin-expiry">{{ t('whyLotus.builtHere.expiry.link') }} →</a></p>
      </template>

      <template #official-domains>
        <p>{{ t('getStarted.faq.officialDomains.body') }}</p>
        <p><NuxtLink :to="lp('/domain-notice/')">{{ t('getStarted.faq.officialDomains.link') }}</NuxtLink></p>
      </template>

      <template #cash-out>
        <p>{{ t('getStarted.faq.cashOut.body') }}</p>
      </template>

      <template #lotus-legacy>
        <p>{{ t('getStarted.faq.lotusLegacy.body') }}</p>
      </template>

      <template #quantum-resistant>
        <p>{{ t('getStarted.faq.quantum.lead') }}</p>
        <ul class="faq-points">
          <li v-for="point in ['hashedKeys', 'signatures', 'largeNumbers', 'opcodes']" :key="point">
            <strong>{{ t(`getStarted.faq.quantum.${point}.label`) }}</strong>
            {{ t(`getStarted.faq.quantum.${point}.body`) }}
          </li>
        </ul>
      </template>

      <template #monetary-policy>
        <p>{{ t('getStarted.faq.monetaryPolicy.body') }}</p>
        <i18n-t keypath="getStarted.faq.monetaryPolicy.links" tag="p" scope="global">
          <template #whyLotus>
            <NuxtLink :to="lp('/why-lotus/')">{{ t('getStarted.faq.monetaryPolicy.whyLotusLink') }}</NuxtLink>
          </template>
          <template #rapture>
            <NuxtLink :to="lp('/economic-rapture/')">{{ t('getStarted.faq.monetaryPolicy.raptureLink') }}</NuxtLink>
          </template>
        </i18n-t>
      </template>

      <template #try-with-someone>
        <i18n-t keypath="getStarted.faq.tryWithSomeone.body" tag="p" scope="global">
          <template #gameplanLink>
            <NuxtLink :to="lp('/gameplan/')">{{ t('getStarted.faq.tryWithSomeone.gameplanLink') }}</NuxtLink>
          </template>
        </i18n-t>
      </template>

      <template #community-help>
        <i18n-t keypath="getStarted.faq.communityHelp.body" tag="p" scope="global">
          <template #communityLink>
            <NuxtLink :to="lp('/community/')">{{ t('getStarted.faq.communityHelp.communityLink') }}</NuxtLink>
          </template>
          <template #updatesLink>
            <NuxtLink :to="lp('/updates/')">{{ t('getStarted.faq.communityHelp.updatesLink') }}</NuxtLink>
          </template>
        </i18n-t>
      </template>
    </LotusAccordion>

    <LotusCard as="section" tone="tinted" class="faq-cta">
      <h2>{{ t('getStarted.faq.cta.heading') }}</h2>
      <p>{{ t('getStarted.faq.cta.body') }}</p>
      <div class="faq-cta-actions">
        <LotusButton to="/get-started/" variant="primary">{{ t('getStarted.faq.cta.primary') }}</LotusButton>
        <LotusButton to="/why-lotus/" variant="secondary">{{ t('getStarted.faq.cta.secondary') }}</LotusButton>
      </div>
    </LotusCard>
  </main>
</template>

<style scoped>
.faq-page {
  width: min(88%, 50rem);
  margin: 0 auto;
  padding-block: clamp(1.5rem, 4vw, 3rem) clamp(3rem, 6vw, 4.5rem);
}

.eyebrow {
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 0.82rem;
  font-weight: 800;
  color: var(--purple);
  margin: 0 0 0.35rem;
}

.lead {
  font-size: clamp(1.04rem, 1.4vw, 1.18rem);
  line-height: 1.55;
  margin-bottom: 1.75rem;
}

.faq-page :deep(.lotus-accordion-body p),
.faq-page :deep(.lotus-accordion-body li) {
  max-width: none;
}

.faq-points {
  margin: 0.75rem 0 0;
  padding-inline-start: 1.25rem;
  display: grid;
  gap: 0.5rem;
}

.faq-cta {
  margin-top: 2.25rem;
  gap: 0.75rem;
}

.faq-cta h2 {
  margin: 0;
  padding: 0;
  border: 0;
  font-size: 1.35rem;
  color: #3b1644;
}

.faq-cta p {
  margin: 0;
}

.faq-cta-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  margin-top: 0.35rem;
}
</style>
