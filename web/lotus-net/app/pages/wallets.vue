<script setup>
const lp = useLocalizedHref()
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'global' })
const localReview = useLocalReview()
const config = useRuntimeConfig().public
const walletUrl = computed(() => config.publicWallet || 'https://wallet.lotus.net/')
const canTryPayment = computed(() => localReview.value && config.firstFundsPilot)

const walletStructuredData = {
  '@context': 'https://schema.org',
  '@type': 'SoftwareApplication',
  name: 'Vase Web Wallet',
  applicationCategory: 'FinanceApplication',
  operatingSystem: 'Web, Android, macOS, Windows, Linux',
  url: 'https://wallet.lotus.net/',
  description: 'Self-custodial browser wallet for Lotus (XPI) digital cash with two-minute blocks and human-readable transaction verification.',
  offers: {
    '@type': 'Offer',
    price: '0',
    priceCurrency: 'USD',
  },
  publisher: {
    '@type': 'Organization',
    name: 'Lotus (XPI)',
    url: 'https://lotus.net/',
  },
}

useHead({
  title: () => t('wallets.pageTitle'),
  meta: [{
    name: 'description',
    content: () => t('wallets.metaDescription'),
  }],
  script: [{
    key: 'lotus-wallet-jsonld',
    type: 'application/ld+json',
    innerHTML: JSON.stringify(walletStructuredData),
  }],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article wallets-page">
    <p class="status">{{ t('wallets.status') }}</p>
    <h1>{{ t('wallets.heading') }}</h1>
    <p class="lead">
      {{ t('wallets.lead') }}
    </p>

    <section id="vase" class="vase-hero" aria-labelledby="vase-heading">
      <p class="eyebrow">{{ t('wallets.vase.eyebrow') }}</p>
      <h2 id="vase-heading">{{ t('wallets.vase.heading') }}</h2>
      <p>
        {{ (config.publicWallet || (config.hostedReview && canTryPayment)) ? t('wallets.vase.bodyTestXpi') : t('wallets.vase.bodyTestnet') }}
      </p>
      <div class="hero-actions">
        <a class="btn-primary" :href="walletUrl" target="_blank" rel="noopener noreferrer">{{ t('wallets.vase.ctaOpen') }}</a>
        <NuxtLink class="btn-secondary" :to="lp('/get-started/')">{{ t('wallets.vase.ctaGetXpi') }}</NuxtLink>
        <NuxtLink class="text-link" :to="lp('/software/vase/')">{{ t('wallets.vase.ctaLearnMore') }}</NuxtLink>
      </div>
      <div class="pwa-tip">
        <p class="pwa-tip-title">{{ t('wallets.vase.pwaTitle') }}</p>
        <i18n-t keypath="wallets.vase.pwaBody" tag="p" class="pwa-tip-body" scope="global">
          <template #addToHome><strong>{{ t('wallets.vase.pwaAddToHome') }}</strong></template>
          <template #installApp><strong>{{ t('wallets.vase.pwaInstallApp') }}</strong></template>
        </i18n-t>
      </div>
      <p v-if="localReview && config.reviewGcpWallet" class="preview-link">
        <a :href="config.reviewGcpWallet">{{ t('wallets.vase.previewCloud') }}</a>
      </p>
      <p v-else-if="localReview && config.reviewWallet" class="preview-link">
        <a :href="config.reviewWallet">{{ t('wallets.vase.previewLocal') }}</a>
      </p>
    </section>

    <PrivateTestnetLinks />

    <section class="other-wallets" :aria-label="t('wallets.otherLabel')">
      <article id="vase-native" class="wallet-card">
        <p class="badge">{{ t('wallets.mobile.badge') }}</p>
        <h2>{{ t('wallets.mobile.heading') }}</h2>
        <p>{{ t('wallets.mobile.body') }}</p>
        <p class="card-links">
          <NuxtLink :to="lp('/software/vase/') + '#get'">{{ t('wallets.mobile.install') }}</NuxtLink> ·
          <a href="https://github.com/givelotus/lotus" target="_blank" rel="noopener noreferrer">{{ t('wallets.mobile.link') }}</a>
        </p>
      </article>

      <article id="rapture" class="wallet-card">
        <p class="badge">{{ t('wallets.rapture.badge') }}</p>
        <h2>{{ t('wallets.rapture.heading') }}</h2>
        <p>{{ t('wallets.rapture.body') }}</p>
        <p class="card-links">
          <NuxtLink :to="lp('/rapture/')">{{ t('wallets.rapture.explore') }}</NuxtLink> ·
          <a href="https://rapture.im/" target="_blank" rel="noopener noreferrer">{{ t('wallets.rapture.visit') }}</a>
        </p>
      </article>
    </section>
  </main>
</template>

<style scoped>
.wallets-page .lead {
  font-size: clamp(1.06rem, 1.45vw, 1.2rem);
  line-height: 1.6;
  max-width: 60ch;
}

.vase-hero {
  margin: 1.75rem 0 2.5rem;
  padding: clamp(1.35rem, 3.2vw, 2.15rem);
  border: 1px solid #d9c0e0;
  border-radius: 1rem;
  background: #f6edf8;
}

.eyebrow {
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 0.8rem;
  font-weight: 800;
  color: var(--purple);
  margin: 0 0 0.4rem;
}

.vase-hero h2 {
  border-top: 0;
  padding-top: 0;
  margin: 0 0 0.65rem;
  color: var(--purple);
  font-size: clamp(1.65rem, 2.8vw, 2.25rem);
}

.hero-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.8rem 1.15rem;
  margin-top: 1.25rem;
}

.btn-primary,
.btn-secondary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-block-size: 44px;
  padding: 0.65rem 1.35rem;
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
  background: #fcf9fd;
}

.text-link {
  font-weight: 650;
}

.preview-link {
  margin: 0.85rem 0 0;
  font-size: 0.94rem;
}

.pwa-tip {
  margin-top: 1.4rem;
  padding: 0.95rem 1.15rem;
  border: 1px solid #d9c0e0;
  border-radius: 0.75rem;
  background: #fff;
}

.pwa-tip-title {
  margin: 0 0 0.3rem;
  font-weight: 800;
  font-size: 0.96rem;
  color: var(--purple);
}

.pwa-tip-body {
  margin: 0;
  font-size: 0.93rem;
  line-height: 1.5;
}

.other-wallets {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 17rem), 1fr));
  gap: 1.25rem;
  margin-top: 2rem;
}

.wallet-card {
  display: grid;
  align-content: start;
  padding: clamp(1.15rem, 2.4vw, 1.6rem);
  border: 1px solid var(--line);
  border-radius: 1rem;
  background: #fcf9fd;
}

.badge {
  text-transform: uppercase;
  letter-spacing: 0.07em;
  font-size: 0.78rem;
  font-weight: 800;
  color: var(--purple);
  margin: 0 0 0.45rem;
}

.wallet-card h2 {
  border-top: 0;
  padding-top: 0;
  margin: 0 0 0.55rem;
  font-size: 1.35rem;
}

.wallet-card p {
  margin-top: 0;
  font-size: 0.96rem;
}

.card-links {
  margin-bottom: 0;
  font-weight: 650;
}
</style>
