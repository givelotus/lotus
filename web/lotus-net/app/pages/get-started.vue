<script setup>
const lp = useLocalizedHref()
import { useI18n } from 'vue-i18n'
import LotusAccordion from '../components/ui/LotusAccordion.vue'
import LotusButton from '../components/ui/LotusButton.vue'
import LotusCard from '../components/ui/LotusCard.vue'

const { t } = useI18n({ useScope: 'global' })
const localReview = useLocalReview()
const config = useRuntimeConfig().public
const walletUrl = computed(() => config.publicWallet || 'https://wallet.lotus.net/live.html')
const canTryPayment = computed(() => localReview.value && config.firstFundsPilot)
const route = useRoute()
const fundsHeading = ref(null)

const faqItems = computed(() => [
  { id: 'cash-out', question: t('getStarted.faq.cashOut.question') },
  { id: 'lotus-legacy', question: t('getStarted.faq.lotusLegacy.question') },
  { id: 'quantum-resistant', question: t('getStarted.faq.quantum.question') },
  { id: 'try-with-someone', question: t('getStarted.faq.tryWithSomeone.question') },
  { id: 'community-help', question: t('getStarted.faq.communityHelp.question') },
])

useHead({
  title: () => t('getStarted.pageTitle'),
  meta: [{
    name: 'description',
    content: () => t('getStarted.metaDescription'),
  }],
})

async function focusFundsHeading() {
  await nextTick()
  const heading = fundsHeading.value
  if (route.hash === '#get-xpi' && heading && !heading.parentElement.contains(document.activeElement)) {
    heading.focus({ preventScroll: true })
  }
}

onNuxtReady(focusFundsHeading)
watch(() => route.hash, focusFundsHeading, { flush: 'post' })
</script>

<template>
  <main id="content" tabindex="-1" class="article get-started">
    <p class="status">{{ t('getStarted.status') }}</p>
    <h1>{{ t('getStarted.heading') }}</h1>
    <p class="lead">{{ t('getStarted.lead') }}</p>

    <PrivateTestnetLinks />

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
          <p>
            {{ t('getStarted.step2.bodyBefore') }}<strong>{{ t('getStarted.step2.bodyCitizens') }}</strong>{{ t('getStarted.step2.bodyMiddle') }}<strong>{{ t('getStarted.step2.bodyVase') }}</strong>{{ t('getStarted.step2.bodyAfter') }}
          </p>
          <div class="step-actions">
            <LotusButton to="/citizens/#member-mining-heading" variant="primary">{{ t('getStarted.step2.ctaSignUp') }}</LotusButton>
            <LotusButton to="/citizens/#vase-address" variant="secondary">{{ t('getStarted.step2.ctaConnect') }}</LotusButton>
          </div>
          <ul class="funding-options">
            <li>
              <strong>{{ t('getStarted.step2.friendLabel') }}</strong> {{ t('getStarted.step2.friendBody') }}
            </li>
            <li>
              <strong>{{ t('getStarted.step2.nodeLabel') }}</strong> <NuxtLink :to="lp('/downloads/#linux-testnet')">{{ t('getStarted.step2.nodeLink') }}</NuxtLink>.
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
          <div class="step-actions">
            <LotusButton v-if="config.publicExplorer" :href="config.publicExplorer" variant="secondary">{{ t('getStarted.step3.ctaExplorer') }}</LotusButton>
            <LotusButton v-else to="/learn/payment/" variant="secondary">{{ t('getStarted.step3.ctaLearn') }}</LotusButton>
          </div>
        </div>
      </LotusCard>
    </ol>

    <section class="faq" aria-labelledby="faq-heading">
      <h2 id="faq-heading">{{ t('getStarted.faq.heading') }}</h2>

      <LotusAccordion :items="faqItems" :default-open="['cash-out']">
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
