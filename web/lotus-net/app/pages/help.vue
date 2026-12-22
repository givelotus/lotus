<script setup>
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import LotusAccordion from '../components/ui/LotusAccordion.vue'
import LotusButton from '../components/ui/LotusButton.vue'
import LotusCard from '../components/ui/LotusCard.vue'

const lp = useLocalizedHref()
const { t } = useI18n({ useScope: 'global' })
const walletMineUrl = `${useRuntimeConfig().public.publicWallet || 'https://wallet.lotus.net/'}#mine`

const guideItems = computed(() => [
  { id: 'getting-started', question: t('help.guides.gettingStarted.title') },
  { id: 'payment-codes', question: t('help.guides.paymentCodes.title') },
  { id: 'recovery-codes', question: t('help.guides.recoveryCodes.title') },
  { id: 'device-pairing', question: t('help.guides.devicePairing.title') },
  { id: 'mining', question: t('help.guides.mining.title') },
])

useHead(() => ({
  title: t('help.pageTitle'),
  meta: [
    {
      name: 'description',
      content: t('help.metaDescription'),
    },
  ],
}))
</script>

<template>
  <main id="content" tabindex="-1" class="article help-page">
    <p class="eyebrow">{{ t('help.eyebrow') }}</p>
    <h1>{{ t('help.heading') }}</h1>
    <p class="lead">
      {{ t('help.lead') }}
    </p>

    <div class="help-quick-links">
      <LotusButton :to="lp('/wallets/')" variant="primary">
        {{ t('help.quickLinks.wallets') }}
      </LotusButton>
      <LotusButton :to="lp('/faq/')" variant="secondary">
        {{ t('help.quickLinks.faq') }}
      </LotusButton>
      <LotusButton :to="lp('/community/')" variant="secondary">
        {{ t('help.quickLinks.community') }}
      </LotusButton>
    </div>

    <div class="help-cards">
      <LotusCard as="section" class="help-topic-card">
        <h2>{{ t('help.cards.gettingStarted.title') }}</h2>
        <p>{{ t('help.cards.gettingStarted.summary') }}</p>
      </LotusCard>
      <LotusCard as="section" class="help-topic-card">
        <h2>{{ t('help.cards.paymentCodes.title') }}</h2>
        <p>{{ t('help.cards.paymentCodes.summary') }}</p>
      </LotusCard>
      <LotusCard as="section" class="help-topic-card">
        <h2>{{ t('help.cards.recoveryCodes.title') }}</h2>
        <p>{{ t('help.cards.recoveryCodes.summary') }}</p>
      </LotusCard>
      <LotusCard as="section" class="help-topic-card">
        <h2>{{ t('help.cards.devicePairing.title') }}</h2>
        <p>{{ t('help.cards.devicePairing.summary') }}</p>
      </LotusCard>
    </div>

    <section class="help-guides" aria-labelledby="help-guides-heading">
      <h2 id="help-guides-heading" class="section-heading">
        {{ t('help.guidesHeading') }}
      </h2>

      <LotusAccordion
        :items="guideItems"
        :default-open="['getting-started', 'payment-codes', 'recovery-codes', 'device-pairing', 'mining']"
      >
        <template #getting-started>
          <p>{{ t('help.guides.gettingStarted.body') }}</p>
          <ul class="help-list">
            <li>{{ t('help.guides.gettingStarted.webStep') }}</li>
            <li>{{ t('help.guides.gettingStarted.mobileStep') }}</li>
            <li>{{ t('help.guides.gettingStarted.securityStep') }}</li>
          </ul>
        </template>

        <template #payment-codes>
          <p>{{ t('help.guides.paymentCodes.body') }}</p>
          <ul class="help-list">
            <li>{{ t('help.guides.paymentCodes.reusableStep') }}</li>
            <li>{{ t('help.guides.paymentCodes.qrStep') }}</li>
          </ul>
        </template>

        <template #recovery-codes>
          <p>{{ t('help.guides.recoveryCodes.body') }}</p>
          <ul class="help-list">
            <li>{{ t('help.guides.recoveryCodes.singleStep') }}</li>
            <li>{{ t('help.guides.recoveryCodes.sharesStep') }}</li>
            <li>{{ t('help.guides.recoveryCodes.restoreStep') }}</li>
          </ul>
        </template>

        <template #device-pairing>
          <p>{{ t('help.guides.devicePairing.body') }}</p>
          <ul class="help-list">
            <li>
              <strong>{{ t('help.guides.devicePairing.sendLabel') }}</strong>
              {{ t('help.guides.devicePairing.sendBody') }}
            </li>
            <li>
              <strong>{{ t('help.guides.devicePairing.receiveLabel') }}</strong>
              {{ t('help.guides.devicePairing.receiveBody') }}
            </li>
            <li>{{ t('help.guides.devicePairing.pinStep') }}</li>
          </ul>
        </template>

        <template #mining>
          <p>{{ t('getStarted.step2.vaseMineNote') }}</p>
          <LotusButton :href="walletMineUrl" external variant="primary">{{ t('memberMining.openVase') }}</LotusButton>
          <p>{{ t('getStarted.step2.nodeLabel') }} <NuxtLink :to="lp('/downloads/')">{{ t('getStarted.step2.nodeLink') }}</NuxtLink>.</p>
        </template>
      </LotusAccordion>
    </section>

    <LotusCard as="section" tone="tinted" class="help-cta">
      <h2>{{ t('help.cta.heading') }}</h2>
      <p>{{ t('help.cta.body') }}</p>
      <div class="help-cta-actions">
        <LotusButton :to="lp('/faq/')" variant="primary">
          {{ t('help.cta.faq') }}
        </LotusButton>
        <LotusButton :to="lp('/community/')" variant="secondary">
          {{ t('help.cta.community') }}
        </LotusButton>
        <LotusButton :to="lp('/wallets/')" variant="secondary">
          {{ t('help.cta.wallets') }}
        </LotusButton>
      </div>
    </LotusCard>
  </main>
</template>

<style scoped>
.help-page {
  width: min(88%, 54rem);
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
  margin-bottom: 1.4rem;
}

.help-quick-links {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  margin-bottom: 2rem;
}

.help-cards {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1rem;
  margin-bottom: 2.25rem;
}

@media (max-width: 40rem) {
  .help-cards {
    grid-template-columns: 1fr;
  }
}

.help-topic-card h2 {
  margin: 0 0 0.45rem;
  font-size: 1.08rem;
}

.help-topic-card p {
  margin: 0;
  line-height: 1.55;
}

.section-heading {
  margin: 0 0 1rem;
  font-size: clamp(1.25rem, 2vw, 1.55rem);
}

.help-guides {
  margin-bottom: 2.25rem;
}

.help-page :deep(.lotus-accordion-body p) {
  margin: 0 0 0.75rem;
  line-height: 1.6;
}

.help-list {
  margin: 0;
  padding-left: 1.25rem;
  display: grid;
  gap: 0.45rem;
  line-height: 1.55;
}

.help-cta h2 {
  margin: 0 0 0.45rem;
}

.help-cta p {
  margin: 0 0 1.15rem;
  line-height: 1.55;
}

.help-cta-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
}
</style>
