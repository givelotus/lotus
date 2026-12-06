<script setup>
import { useI18n } from 'vue-i18n'
import LotusAccordion from '../components/ui/LotusAccordion.vue'
import LotusButton from '../components/ui/LotusButton.vue'
import LotusCard from '../components/ui/LotusCard.vue'

const { t } = useI18n({ useScope: 'global' })

const faqItems = computed(() => [
  { id: 'cash-out', question: 'Can I turn Lotus into cash?' },
  { id: 'lotus-legacy', question: 'What if I already hold XPI on Lotus Legacy?' },
  { id: 'quantum-resistant', question: t('getStarted.faq.quantum.question') },
  { id: 'monetary-policy', question: 'How does Lotus control supply without a fixed halving cliff?' },
  { id: 'try-with-someone', question: 'How do I start a local circle with people I know?' },
  { id: 'community-help', question: 'Where can I meet others or follow progress?' },
])

useHead({
  title: 'Frequently Asked Questions',
  meta: [{
    name: 'description',
    content: 'Answers to common questions about Lotus (XPI), wallets, testnet, quantum resistance, monetary policy, and Lotus Legacy.',
  }],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article faq-page">
    <p class="eyebrow">Answers</p>
    <h1>{{ t('getStarted.faq.heading') }}</h1>
    <p class="lead">
      Straight answers about using Lotus, trying the public testnet, quantum resistance, and how the protocol works.
    </p>

    <LotusAccordion :items="faqItems" :default-open="['cash-out']">
      <template #cash-out>
        <p>
          The public testnet is for trying wallets, payments, and apps—there is no cash redemption for
          test XPI. When trading real goods or services with neighbors, agree up front on what part of
          the job is paid in Lotus and what needs local currency for parts or supplies.
        </p>
      </template>

      <template #lotus-legacy>
        <p>
          Any XPI you already hold on Lotus Legacy stays on that network. The current Lotus testnet runs
          its own independent ledger, so always check that both wallets are on the same network before
          sharing a receiving address.
        </p>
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
        <p>
          Lotus anchors issuance directly to verifiable Proof-of-Work difficulty (a decaying bootstrap curve
          plus an adaptive square-root-of-work tail) and burns part of every transaction fee. There is no
          monetary committee and no sudden 50% halving cliff that starves network security.
        </p>
        <p>
          <NuxtLink to="/why-lotus/">Read Why Lotus</NuxtLink> or
          <NuxtLink to="/economic-rapture/">explore the Economic Rapture curve</NuxtLink>.
        </p>
      </template>

      <template #try-with-someone>
        <p>
          Start with a payment you already make together—say a neighbor fixes your bike or shares fresh
          produce. Ask if they would take Lotus and what they could spend it on next.
          <NuxtLink to="/gameplan/">Read the Lotus Gameplan</NuxtLink> for practical ways a local group
          can build a circle of trade.
        </p>
      </template>

      <template #community-help>
        <p>
          <NuxtLink to="/community/">Visit the Lotus community</NuxtLink> to connect with contributors
          and other testers, or <NuxtLink to="/updates/">read Lotus Updates</NuxtLink> for the latest
          release notes.
        </p>
      </template>
    </LotusAccordion>

    <LotusCard as="section" tone="tinted" class="faq-cta">
      <h2>Ready to try Lotus in 30 seconds?</h2>
      <p>
        Open Vase Web in any browser—zero install, zero signup—then mine free test XPI in Citizens
        or ask a friend to send you a first gift and watch it settle in seconds.
      </p>
      <div class="faq-cta-actions">
        <LotusButton to="/get-started/" variant="primary">Get started</LotusButton>
        <LotusButton to="/why-lotus/" variant="secondary">Why Lotus</LotusButton>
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
