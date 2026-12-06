<script setup>
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'global' })
const localReview = useLocalReview()
const config = useRuntimeConfig().public
const walletUrl = computed(() => config.publicWallet || 'https://wallet.lotus.net/')
const canTryPayment = computed(() => localReview.value && config.firstFundsPilot)
const route = useRoute()
const fundsHeading = ref(null)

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
      <li class="step-card">
        <span class="step-num" aria-hidden="true">1</span>
        <div class="step-body">
          <h2>{{ t('getStarted.step1.title') }}</h2>
          <p>
            <strong>{{ t('getStarted.step1.bodyStrong') }}</strong>{{ t('getStarted.step1.bodyAfter') }}
          </p>
          <div class="step-actions">
            <a class="btn-primary" :href="walletUrl" target="_blank" rel="noopener">{{ t('getStarted.step1.ctaOpen') }}</a>
            <NuxtLink class="btn-secondary" to="/wallets/#vase">{{ t('getStarted.step1.ctaCompare') }}</NuxtLink>
          </div>
          <p v-if="localReview && config.reviewGcpWallet" class="preview-link">
            <a :href="config.reviewGcpWallet">{{ t('getStarted.step1.previewCloud') }}</a>
          </p>
          <p v-else-if="localReview && config.reviewWallet" class="preview-link">
            <a :href="config.reviewWallet">{{ t('getStarted.step1.previewLocal') }}</a>
          </p>
        </div>
      </li>

      <li class="step-card">
        <span class="step-num" aria-hidden="true">2</span>
        <div class="step-body">
          <h2 id="get-xpi" ref="fundsHeading" tabindex="-1">{{ t('getStarted.step2.title') }}</h2>
          <p>
            {{ t('getStarted.step2.bodyBefore') }}<strong>{{ t('getStarted.step2.bodyCitizens') }}</strong>{{ t('getStarted.step2.bodyMiddle') }}<strong>{{ t('getStarted.step2.bodyVase') }}</strong>{{ t('getStarted.step2.bodyAfter') }}
          </p>
          <div class="step-actions">
            <NuxtLink class="btn-primary" to="/citizens/#member-mining-heading">{{ t('getStarted.step2.ctaSignUp') }}</NuxtLink>
            <NuxtLink class="btn-secondary" to="/citizens/#vase-address">{{ t('getStarted.step2.ctaConnect') }}</NuxtLink>
          </div>
          <ul class="funding-options">
            <li>
              <strong>{{ t('getStarted.step2.friendLabel') }}</strong> {{ t('getStarted.step2.friendBody') }}
            </li>
            <li>
              <strong>{{ t('getStarted.step2.nodeLabel') }}</strong> <NuxtLink to="/downloads/#linux-testnet">{{ t('getStarted.step2.nodeLink') }}</NuxtLink>.
            </li>
          </ul>
          <p v-if="canTryPayment">
            <NuxtLink to="/review/account/#distribution-heading">{{ t('getStarted.step2.requestReview') }}</NuxtLink>
          </p>
          <p v-if="localReview && config.localMemberPilot">
            <NuxtLink to="/review/trade/">{{ t('getStarted.step2.tradeLink') }}</NuxtLink>{{ t('getStarted.step2.tradeAfter') }}
          </p>
        </div>
      </li>

      <li class="step-card">
        <span class="step-num" aria-hidden="true">3</span>
        <div class="step-body">
          <h2>{{ t('getStarted.step3.title') }}</h2>
          <p>
            {{ t('getStarted.step3.bodyBefore') }}<strong>{{ t('getStarted.step3.bodySend') }}</strong>{{ t('getStarted.step3.bodyAfter') }}
          </p>
          <div class="step-actions">
            <a v-if="config.publicExplorer" class="btn-secondary" :href="config.publicExplorer">{{ t('getStarted.step3.ctaExplorer') }}</a>
            <NuxtLink v-else class="btn-secondary" to="/learn/payment/">{{ t('getStarted.step3.ctaLearn') }}</NuxtLink>
          </div>
        </div>
      </li>
    </ol>

    <section class="faq" aria-labelledby="faq-heading">
      <h2 id="faq-heading">{{ t('getStarted.faq.heading') }}</h2>

      <article class="faq-item">
        <h3 id="cash-out">Can I turn Lotus into cash?</h3>
        <p>
          The public testnet is for trying wallets, payments, and apps—there is no cash redemption for
          test XPI. When trading real goods or services with neighbors, agree up front on what part of
          the job is paid in Lotus and what needs local currency for parts or supplies.
        </p>
      </article>

      <article class="faq-item">
        <h3 id="lotus-legacy">What if I already hold XPI on Lotus Legacy?</h3>
        <p>
          Any XPI you already hold on Lotus Legacy stays on that network. The current Lotus testnet runs
          its own independent ledger, so always check that both wallets are on the same network before
          sharing a receiving address.
        </p>
      </article>

      <article class="faq-item">
        <h3 id="quantum-resistant">{{ t('getStarted.faq.quantum.question') }}</h3>
        <p>{{ t('getStarted.faq.quantum.lead') }}</p>
        <ul class="faq-points">
          <li v-for="point in ['hashedKeys', 'signatures', 'largeNumbers', 'opcodes']" :key="point">
            <strong>{{ t(`getStarted.faq.quantum.${point}.label`) }}</strong>
            {{ t(`getStarted.faq.quantum.${point}.body`) }}
          </li>
        </ul>
      </article>

      <article class="faq-item">
        <h3 id="try-with-someone">How do I start a local circle with people I know?</h3>
        <p>
          Start with a payment you already make together—say a neighbor fixes your bike or shares fresh
          produce. Ask if they would take Lotus and what they could spend it on next.
          <NuxtLink to="/gameplan/">Read the Lotus Gameplan</NuxtLink> for practical ways a local group
          can build a circle of trade.
        </p>
      </article>

      <article class="faq-item">
        <h3 id="community-help">Where can I meet others or follow progress?</h3>
        <p>
          <NuxtLink to="/community/">Visit the Lotus community</NuxtLink> to connect with contributors
          and other testers, or <NuxtLink to="/updates/">read Lotus Updates</NuxtLink> for the latest
          release notes.
        </p>
      </article>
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
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 1rem 1.25rem;
  align-items: start;
  padding: clamp(1.15rem, 2.5vw, 1.65rem);
  border: 1px solid var(--line);
  border-radius: 1rem;
  background: #fcf9fd;
  margin: 0;
  max-width: none;
}

.step-card:first-child {
  border-color: #d9c0e0;
  background: #f6edf8;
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

.btn-primary,
.btn-secondary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-block-size: 44px;
  padding: 0.65rem 1.3rem;
  border-radius: 2rem;
  font-weight: 700;
  text-decoration: none;
  line-height: 1.2;
}

.btn-primary {
  background: var(--purple);
  color: #fff;
  border: 1px solid var(--purple);
}

.btn-primary:hover {
  filter: brightness(1.12);
}

.btn-secondary {
  background: #fff;
  color: var(--purple);
  border: 1px solid var(--purple);
}

.btn-secondary:hover {
  background: #f6edf8;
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

.faq-item {
  padding: 1.15rem 0;
  border-bottom: 1px solid var(--line);
}

.faq-item:last-child {
  border-bottom: 0;
}

.faq-item h3 {
  margin: 0 0 0.45rem;
  font-size: 1.22rem;
  color: var(--purple);
}

.faq-item p {
  margin: 0;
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
