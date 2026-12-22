<script setup>
const lp = useLocalizedHref()
import { useI18n } from 'vue-i18n'
import LotusButton from '../components/ui/LotusButton.vue'
import LotusCard from '../components/ui/LotusCard.vue'
import PaymentWalkthrough from '../components/PaymentWalkthrough.vue'

const { t } = useI18n({ useScope: 'global' })
const route = useRoute()
const canonicalUrl = computed(() => {
  const path = route.path.endsWith('/') ? route.path : `${route.path}/`
  return `https://lotus.net${path}`
})
const fullPageTitle = computed(() => `${t('getStarted.pageTitle')} · Lotus`)
const metaDescription = computed(() => t('getStarted.metaDescription'))
const localReview = useLocalReview()
const config = useRuntimeConfig().public
const walletUrl = computed(() => config.publicWallet || 'https://wallet.lotus.net/')
const walletMineUrl = computed(() => `${walletUrl.value}#mine`)
const canTryPayment = computed(() => localReview.value && config.firstFundsPilot)

useHead({
  title: () => t('getStarted.pageTitle'),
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
  <main id="content" tabindex="-1" class="article get-started">
    <p class="status">{{ t('getStarted.status') }}</p>
    <h1>{{ t('getStarted.heading') }}</h1>
    <p class="lead">{{ t('getStarted.lead') }}</p>

    <PrivateTestnetLinks />

    <PaymentWalkthrough />

    <ol class="steps">
      <LotusCard as="li" tone="tinted" padding="spacious" class="step-card">
        <span class="step-num" aria-hidden="true">1</span>
        <div class="step-body">
          <h2>{{ t('getStarted.step1.title') }}</h2>
          <p>
            <strong>{{ t('getStarted.step1.bodyStrong') }}</strong>{{ t('getStarted.step1.bodyAfter') }}
          </p>
          <div class="step-actions">
            <LotusButton :href="walletUrl" external variant="primary">{{ t('getStarted.step1.ctaOpen') }}</LotusButton>
            <LotusButton :to="lp('/wallets/#vase')" variant="secondary">{{ t('getStarted.step1.ctaCompare') }}</LotusButton>
          </div>
          <p v-if="localReview && config.reviewGcpWallet" class="preview-link">
            <a :href="config.reviewGcpWallet">{{ t('getStarted.step1.previewCloud') }}</a>
          </p>
          <p v-else-if="localReview && config.reviewWallet" class="preview-link">
            <a :href="config.reviewWallet">{{ t('getStarted.step1.previewLocal') }}</a>
          </p>
        </div>
      </LotusCard>

      <LotusCard as="li" padding="spacious" class="step-card">
        <span class="step-num" aria-hidden="true">2</span>
        <div class="step-body">
          <h2 id="get-xpi" ref="fundsHeading" tabindex="-1">{{ t('getStarted.step2.title') }}</h2>
          <div class="step-actions">
            <LotusButton :href="walletMineUrl" external variant="primary">{{ t('memberMining.openVase') }}</LotusButton>
          </div>
          <p class="mine-hint">{{ t('getStarted.step2.vaseMineNote') }}</p>
          <ul class="funding-options">
            <li>
              <strong>{{ t('getStarted.step2.friendLabel') }}</strong> {{ t('getStarted.step2.friendBody') }}
            </li>
            <li>
              <strong>{{ t('getStarted.step2.nodeLabel') }}</strong> <NuxtLink :to="lp('/downloads/')">{{ t('getStarted.step2.nodeLink') }}</NuxtLink>.
            </li>
          </ul>
          <p v-if="canTryPayment">
            <NuxtLink to="/review/account/#distribution-heading" external>{{ t('getStarted.step2.requestReview') }}</NuxtLink>
          </p>
          <p v-if="localReview && config.localMemberPilot">
            <NuxtLink to="/review/trade/" external>{{ t('getStarted.step2.tradeLink') }}</NuxtLink>{{ t('getStarted.step2.tradeAfter') }}
          </p>
        </div>
      </LotusCard>

      <LotusCard as="li" padding="spacious" class="step-card">
        <span class="step-num" aria-hidden="true">3</span>
        <div class="step-body">
          <h2>{{ t('getStarted.step3.title') }}</h2>
          <p>
            {{ t('getStarted.step3.bodyBefore') }}<strong>{{ t('getStarted.step3.bodySend') }}</strong>{{ t('getStarted.step3.bodyAfter') }}
          </p>
          <div v-if="config.publicExplorer" class="step-actions">
            <LotusButton :href="config.publicExplorer" variant="secondary">{{ t('getStarted.step3.ctaExplorer') }}</LotusButton>
          </div>
        </div>
      </LotusCard>
    </ol>

    <section class="faq-cta" aria-labelledby="faq-heading">
      <h2 id="faq-heading">{{ t('getStarted.faq.heading') }}</h2>
      <p>{{ t('getStarted.faq.lead') }}</p>
      <LotusButton :to="lp('/faq/')" variant="secondary">{{ t('getStarted.faq.readFaq') }}</LotusButton>
    </section>
  </main>
</template>

<style scoped>
.get-started .lead {
  font-size: clamp(1.06rem, 1.45vw, 1.2rem);
  line-height: 1.6;
  max-width: 60ch;
}

.steps {
  list-style: none;
  padding: 0;
  margin: 2rem 0 2.75rem;
  display: grid;
  gap: 1.25rem;
}

.step-card {
  grid-template-columns: auto minmax(0, 1fr);
  gap: 1rem 1.25rem;
  align-items: start;
}

.step-num {
  display: grid;
  place-items: center;
  inline-size: 2.35rem;
  block-size: 2.35rem;
  border-radius: 50%;
  background: var(--purple);
  color: #fff;
  font-weight: 900;
  font-size: 1.15rem;
  line-height: 1;
}

.step-body h2 {
  border-top: 0;
  padding-top: 0;
  margin: 0 0 0.55rem;
  font-size: clamp(1.35rem, 2.3vw, 1.75rem);
  color: var(--ink);
}

.step-body p:first-of-type {
  margin-top: 0;
}

.step-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem 1rem;
  margin-top: 1.1rem;
}

.preview-link {
  margin: 0.75rem 0 0;
  font-size: 0.94rem;
}

.funding-options {
  padding-inline-start: 1.25rem;
  margin: 0.75rem 0 0;
}

.funding-options li + li {
  margin-block-start: 0.85rem;
}

.funding-options strong {
  display: block;
}

.faq {
  margin-top: 3rem;
}

.faq-points {
  margin: 0.6rem 0 0;
  padding-inline-start: 1.25rem;
  overflow-wrap: anywhere;
}

.faq-points li + li {
  margin-block-start: 0.45rem;
}

@media (max-width: 560px) {
  .step-card {
    grid-template-columns: 1fr;
  }
}
</style>
