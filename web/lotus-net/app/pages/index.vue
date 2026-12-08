<script setup>
const lp = useLocalizedHref()
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'global' })
const localReview = useLocalReview()
const config = useRuntimeConfig().public
const vaseUrl = computed(() => config.publicWallet || 'https://wallet.lotus.net/live.html')
const explorerUrl = computed(() => config.publicExplorer || 'https://explorer.lotus.net/')
const canTryPayment = computed(() => localReview.value && config.firstFundsPilot)
const canJoin = computed(() => config.publicCitizens || (localReview.value && config.memberPilot))
const homepage = 'https://lotus.net/'
const title = computed(() => t('home.metaTitle'))
const description = computed(() => t('home.metaDescription'))
const shareImage = homepage + 'assets/lotus-share-card.png'
const shareImageAlt = 'Lotus flower mark beside the words “Money is what we make it.”'
const founderQuotes = computed(() => [
  { text: t('home.founder.quote1') },
  {
    text: t('home.founder.quote2'),
    source: '/writing/what-comes-after-bitcoin/',
    title: t('home.founder.quote2Title'),
  },
])
const activeQuote = ref(0)
const founderQuote = computed(() => founderQuotes.value[activeQuote.value])

function nextQuote() {
  activeQuote.value = (activeQuote.value + 1) % founderQuotes.value.length
}

useHead({
  title: () => t('home.metaTitle'),
  titleTemplate: null,
})
useSeoMeta({
  description,
  ogTitle: title,
  ogDescription: description,
  ogSiteName: 'Lotus',
  ogType: 'website',
  ogUrl: homepage,
  ogImage: shareImage,
  ogImageWidth: 1200,
  ogImageHeight: 630,
  ogImageType: 'image/png',
  ogImageAlt: shareImageAlt,
  twitterCard: 'summary_large_image',
  twitterTitle: title,
  twitterDescription: description,
  twitterImage: shareImage,
  twitterImageAlt: shareImageAlt,
})
</script>

<template>
  <main id="content" tabindex="-1" class="home">
    <section class="hero">
      <div class="hero-stage">
        <div class="hero-text">
          <p class="eyebrow hero-eyebrow">{{ t('home.hero.eyebrow') }}</p>
          <h1>{{ t('home.hero.headingPrefix') }}<em>{{ t('home.hero.headingEmphasis') }}</em></h1>
          <p class="hero-promise">{{ t('home.hero.promise') }}</p>
          <div class="actions">
            <NuxtLink class="button" :to="lp('/tour/')">{{ t('home.hero.ctaTour') }}</NuxtLink>
            <a v-if="config.publicWallet" class="secondary-cta" :href="config.publicWallet">{{ t('home.hero.ctaWallet') }}</a>
            <NuxtLink v-else class="secondary-cta" :to="lp('/wallets/#vase')">{{ t('home.hero.ctaWallet') }}</NuxtLink>
            <NuxtLink v-if="canJoin" class="text-cta" to="/citizens/">{{ t('navigation.citizens') }}</NuxtLink>
            <NuxtLink class="text-cta" :to="lp('/developers/')">{{ t('home.hero.ctaDevelopers') }}</NuxtLink>
          </div>
        </div>
        <div class="hero-brand-art" aria-hidden="true">
          <img src="/assets/lotus-icon.png" alt="" width="192" height="192" fetchpriority="high" />
        </div>
      </div>
      <div class="founder">
        <span class="founder-photo"><img src="/assets/shammah-chancellor.jpg" alt="" width="80" height="80" /></span>
        <div class="founder-copy">
          <div aria-live="polite" aria-atomic="true">
            <blockquote>“{{ founderQuote.text }}”</blockquote>
            <p class="founder-credit">Shammah Chancellor <span>{{ t('home.founder.role') }}</span></p>
            <NuxtLink v-if="founderQuote.source" class="founder-source" :to="founderQuote.source">{{ founderQuote.title }}</NuxtLink>
          </div>
          <button type="button" class="next-quote" @click="nextQuote">{{ t('home.founder.nextQuote') }}</button>
        </div>
      </div>
    </section>

    <section class="next why-strip" aria-labelledby="why-lotus-heading">
      <div class="section-head">
        <h2 id="why-lotus-heading">{{ t('home.why.heading') }}</h2>
        <NuxtLink class="section-more" :to="lp('/why-lotus/')">{{ t('home.why.more') }}</NuxtLink>
      </div>
      <div class="why-grid">
        <article class="why-card">
          <h3>{{ t('home.why.card1.title') }}</h3>
          <p>
            {{ t('home.why.card1.bodyBefore') }}<strong>{{ t('home.why.card1.bodyStrong') }}</strong>{{ t('home.why.card1.bodyAfter') }}
          </p>
        </article>
        <article class="why-card">
          <h3>{{ t('home.why.card2.title') }}</h3>
          <p>{{ t('home.why.card2.body') }}</p>
        </article>
        <article class="why-card">
          <h3>{{ t('home.why.card3.title') }}</h3>
          <p>{{ t('home.why.card3.body') }}</p>
        </article>
      </div>
    </section>

    <section class="next labs-strip" aria-labelledby="labs-strip-heading">
      <div class="section-head">
        <h2 id="labs-strip-heading">{{ t('home.labs.heading') }}</h2>
        <NuxtLink class="section-more" :to="lp('/currency-competition/')">{{ t('home.labs.more') }}</NuxtLink>
      </div>
      <p class="labs-intro">{{ t('home.labs.intro') }}</p>
      <div class="labs-grid">
        <article class="lab-card">
          <p class="lab-eyebrow">{{ t('home.labs.credit.eyebrow') }}</p>
          <h3>{{ t('home.labs.credit.title') }}</h3>
          <p class="lab-body">{{ t('home.labs.credit.body') }}</p>
          <NuxtLink class="lab-cta" :to="lp('/credit-money/')">{{ t('home.labs.credit.cta') }}</NuxtLink>
        </article>
        <article class="lab-card">
          <p class="lab-eyebrow">{{ t('home.labs.bitcoin.eyebrow') }}</p>
          <h3>{{ t('home.labs.bitcoin.title') }}</h3>
          <p class="lab-body">{{ t('home.labs.bitcoin.body') }}</p>
          <NuxtLink class="lab-cta" :to="lp('/bitcoin-economics/')">{{ t('home.labs.bitcoin.cta') }}</NuxtLink>
        </article>
        <article class="lab-card lab-card--featured">
          <p class="lab-eyebrow">{{ t('home.labs.competition.eyebrow') }}</p>
          <h3>{{ t('home.labs.competition.title') }}</h3>
          <p class="lab-body">{{ t('home.labs.competition.body') }}</p>
          <NuxtLink class="lab-cta" :to="lp('/currency-competition/')">{{ t('home.labs.competition.cta') }}</NuxtLink>
        </article>
      </div>
    </section>

    <section class="next product-paths" aria-labelledby="wallet-paths">
      <h2 id="wallet-paths">{{ t('home.products.heading') }}</h2>
      <div class="product-links">
        <article>
          <div class="card-head">
            <h3><a :href="vaseUrl" target="_blank" rel="noopener noreferrer">Vase ↗</a></h3>
            <p class="card-subtitle">{{ t('home.products.vase.subtitle') }}</p>
          </div>
          <p class="card-body">{{ t('home.products.vase.body') }}</p>
          <a v-if="config.publicWallet" :href="config.publicWallet">{{ t('home.products.vase.cta') }}</a>
          <NuxtLink v-else :to="lp('/wallets/#vase')">{{ t('home.products.vase.cta') }}</NuxtLink>
        </article>
        <article>
          <div class="card-head">
            <h3><a href="https://rapture.im/" target="_blank" rel="noopener noreferrer">Rapture ↗</a></h3>
            <p class="card-subtitle">{{ t('home.products.rapture.subtitle') }}</p>
          </div>
          <p class="card-body">{{ t('home.products.rapture.body') }}</p>
          <NuxtLink :to="lp('/rapture/')">{{ t('home.products.rapture.cta') }}</NuxtLink>
        </article>
        <article>
          <div class="card-head">
            <h3><a :href="explorerUrl" target="_blank" rel="noopener noreferrer">Explorer ↗</a></h3>
            <p class="card-subtitle">{{ t('home.products.explorer.subtitle') }}</p>
          </div>
          <p class="card-body">{{ t('home.products.explorer.body') }}</p>
          <a v-if="config.publicExplorer" :href="config.publicExplorer">{{ t('home.products.explorer.ctaPublic') }}</a>
          <NuxtLink v-else :to="lp('/learn/payment/')">{{ t('home.products.explorer.ctaRecorded') }}</NuxtLink>
        </article>
      </div>
    </section>

    <section class="next ecosystem-section" aria-labelledby="ecosystem-heading">
      <div class="section-head">
        <h2 id="ecosystem-heading">{{ t('home.ecosystem.heading') }}</h2>
        <NuxtLink class="section-more" :to="lp('/ecosystem/')">{{ t('home.ecosystem.more') }}</NuxtLink>
      </div>
      <p class="ecosystem-intro">{{ t('home.ecosystem.intro') }}</p>
      <div class="ecosystem-grid">
        <article class="ecosystem-card">
          <div class="card-head">
            <h3>PadmaSwap</h3>
            <p class="card-subtitle">{{ t('home.ecosystem.padmaswap.subtitle') }}</p>
          </div>
          <p class="card-body">{{ t('home.ecosystem.padmaswap.body') }}</p>
          <a href="https://staging.padmaswap.com" target="_blank" rel="noopener noreferrer">{{ t('home.ecosystem.padmaswap.cta') }}</a>
        </article>
        <article class="ecosystem-card">
          <div class="card-head">
            <h3>ClearForecasts</h3>
            <p class="card-subtitle">{{ t('home.ecosystem.clearforecasts.subtitle') }}</p>
          </div>
          <p class="card-body">{{ t('home.ecosystem.clearforecasts.body') }}</p>
          <a href="https://staging.clearforecasts.com" target="_blank" rel="noopener noreferrer">{{ t('home.ecosystem.clearforecasts.cta') }}</a>
        </article>
        <article class="ecosystem-card">
          <div class="card-head">
            <h3>LearnGains</h3>
            <p class="card-subtitle">{{ t('home.ecosystem.learngains.subtitle') }}</p>
          </div>
          <p class="card-body">{{ t('home.ecosystem.learngains.body') }}</p>
          <a href="https://learngains.com" target="_blank" rel="noopener noreferrer">{{ t('home.ecosystem.learngains.cta') }}</a>
        </article>
        <article class="ecosystem-card">
          <div class="card-head">
            <h3>Rapture</h3>
            <p class="card-subtitle">{{ t('home.ecosystem.rapture.subtitle') }}</p>
          </div>
          <p class="card-body">{{ t('home.ecosystem.rapture.body') }}</p>
          <NuxtLink :to="lp('/rapture/')">{{ t('home.ecosystem.rapture.cta') }}</NuxtLink>
        </article>
        <article class="ecosystem-card">
          <div class="card-head">
            <h3>Lotus Top Up</h3>
            <p class="card-subtitle">{{ t('home.ecosystem.topup.subtitle') }}</p>
          </div>
          <p class="card-body">{{ t('home.ecosystem.topup.body') }}</p>
          <span class="card-status">{{ t('home.ecosystem.topup.cta') }}</span>
        </article>
      </div>
    </section>

    <section class="next bridge-section" aria-labelledby="next-step-heading">
      <h2 id="next-step-heading">{{ t('home.bridge.heading') }}</h2>
      <div class="twocol bridge-grid">
        <div class="bridge-card">
          <p class="eyebrow">{{ t('home.bridge.try.eyebrow') }}</p>
          <h3>{{ t('home.bridge.try.title') }}</h3>
          <p>{{ t('home.bridge.try.body') }}</p>
          <div class="bridge-links">
            <NuxtLink class="button" :to="lp('/get-started/')">{{ t('home.bridge.try.ctaStart') }}</NuxtLink>
            <NuxtLink v-if="canJoin" to="/citizens/">{{ t('home.bridge.try.ctaJoin') }}</NuxtLink>
            <NuxtLink v-else-if="canTryPayment" :to="lp('/get-started/#get-xpi')">{{ t('home.bridge.try.ctaClaim') }}</NuxtLink>
            <NuxtLink v-else :to="lp('/learn/payment/')">{{ t('home.bridge.try.ctaRecorded') }}</NuxtLink>
          </div>
        </div>
        <div class="bridge-card">
          <p class="eyebrow">{{ t('home.bridge.build.eyebrow') }}</p>
          <h3>{{ t('home.bridge.build.title') }}</h3>
          <p>{{ t('home.bridge.build.body') }}</p>
          <div class="bridge-links">
            <NuxtLink class="secondary-cta" :to="lp('/developers/')">{{ t('home.bridge.build.ctaPortal') }}</NuxtLink>
            <NuxtLink :to="lp('/developers/#quickstart')">{{ t('home.bridge.build.ctaQuickstart') }}</NuxtLink>
          </div>
        </div>
      </div>
      <div class="resources">
        <NuxtLink :to="lp('/history/')">{{ t('home.resources.history') }}</NuxtLink>
        <NuxtLink :to="lp('/gameplan/')">{{ t('home.resources.gameplan') }}</NuxtLink>
        <NuxtLink :to="lp('/learn/')">{{ t('home.resources.learn') }}</NuxtLink>
        <NuxtLink :to="lp('/community/')">{{ t('home.resources.community') }}</NuxtLink>
        <NuxtLink :to="lp('/downloads/')">{{ t('home.resources.downloads') }}</NuxtLink>
      </div>
    </section>
  </main>
</template>

<style scoped>
.home {
  container: lotus-home / inline-size;
}

.hero {
  padding-block: clamp(1.15rem, 3.2vw, 3.5rem);
}

.hero-stage {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, .85fr);
  overflow: hidden;
  border: 1px solid #e4d7e7;
  border-radius: clamp(1rem, 2vw, 2rem);
  background: linear-gradient(150deg, #fff 22%, #faf2fc);
  box-shadow: 0 1rem 2.5rem -.9rem #54244e35;
}

.hero-text {
  align-self: center;
  min-inline-size: 0;
  padding: clamp(1.25rem, 4.7vw, 4.5rem);
  overflow-wrap: anywhere;
}

.hero-eyebrow {
  margin: 0 0 0.6rem;
}

.hero-promise {
  font-size: clamp(1.08rem, 1.55vw, 1.24rem);
  line-height: 1.56;
  max-width: 36rem;
  color: var(--ink);
}

.hero .actions {
  gap: 0.75rem 1.15rem;
}

.hero .actions a {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-block-size: 44px;
  padding: .65em 1.25em;
  border-radius: 2em;
  text-align: center;
}

.secondary-cta {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-block-size: 44px;
  padding: .65em 1.25em;
  border-radius: 2em;
  border: 1px solid var(--purple);
  background: #fff;
  color: var(--purple);
  font-weight: 650;
  text-decoration: none;
}

.secondary-cta:hover {
  background: #f6edf8;
  text-decoration: underline;
}

.hero .text-cta {
  padding-inline: 0.35em;
  font-weight: 650;
}

.hero-brand-art {
  isolation: isolate;
  display: grid;
  position: relative;
  place-items: center;
  min-block-size: clamp(17rem, 34vw, 29rem);
  overflow: hidden;
  background: radial-gradient(ellipse at 58% 45%, #6b0080 0%, #411651 50%, #25152e 100%);
}

.hero-brand-art::before {
  content: "";
  position: absolute;
  inset: 0;
  background:
    repeating-radial-gradient(ellipse at 55% 58%, transparent 0 2.2rem, #f2aefa33 2.25rem 2.3rem),
    radial-gradient(ellipse at 53% 65%, #25152e 10%, transparent 47%);
  mask-image: radial-gradient(ellipse at 50% 52%, #000 38%, transparent 90%);
}

.hero-brand-art img {
  z-index: 1;
  display: block;
  inline-size: min(55%, 13.5rem);
  block-size: auto;
  filter: drop-shadow(0 .9rem 1.2rem #180d25aa);
}

.hero .founder {
  min-inline-size: 0;
  max-width: none;
  align-items: center;
  padding: .9rem clamp(.9rem, 2vw, 1.5rem);
  border: 1px solid #e4d7e7;
  border-radius: 1rem;
  background: #faf6fb;
  overflow-wrap: anywhere;
}

.hero .founder-photo {
  flex-basis: clamp(2.6rem, 5vw, 3.75rem);
}

.founder-copy {
  min-inline-size: 0;
  display: grid;
  justify-items: start;
  gap: 0.5rem;
}

.founder-source {
  display: inline-block;
  margin-top: 0.4rem;
}

.next-quote {
  min-block-size: 2.75rem;
  margin-top: 0.15rem;
  padding: .45rem 0;
  border: 0;
  background: transparent;
  color: var(--purple);
  font: inherit;
  font-weight: 650;
  text-decoration: underline;
  cursor: pointer;
}

.section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.75rem 1.5rem;
}

.section-more {
  font-weight: 700;
  font-size: 1.02rem;
}

.why-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
  gap: 1.15rem;
  margin-block-start: 1.5rem;
}

.why-card {
  padding: clamp(1.1rem, 2.2vw, 1.6rem);
  border: 1px solid var(--line);
  border-radius: 1rem;
  background: #fcf9fd;
}

.why-card h3 {
  font-size: 1.22rem;
  color: var(--purple);
  margin-bottom: 0.6rem;
}

.why-card p {
  margin: 0;
  font-size: 0.97rem;
  line-height: 1.56;
}

.product-links {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1rem;
  margin-block-start: 1.5rem;
}

.product-links article {
  display: grid;
  grid-template-rows: auto 1fr auto;
  padding: clamp(1rem, 2vw, 1.5rem);
  border: 1px solid #e4d7e7;
  border-radius: 1rem;
  background: linear-gradient(160deg, #fff 32%, #faf6fb);
  box-shadow: 0 .55rem 1rem -.7rem #54244e45;
}

.card-head {
  margin-bottom: 0.7rem;
}

.product-links h3 {
  font-size: 1.28rem;
  line-height: 1.15;
  color: #3b1644;
  margin: 0;
  white-space: nowrap;
}

.product-links h3 a {
  color: inherit;
  text-decoration: underline;
  text-decoration-color: #c5aac9;
  text-underline-offset: 0.16em;
  text-decoration-thickness: 1.5px;
}

.product-links h3 a:hover,
.product-links h3 a:focus-visible {
  color: var(--purple);
  text-decoration-color: currentColor;
}

.card-subtitle {
  margin: 0.2rem 0 0;
  font-size: 0.88rem;
  font-weight: 700;
  color: var(--purple);
  line-height: 1.25;
  white-space: nowrap;
}

.card-body {
  margin: 0 0 1rem;
  font-size: 0.96rem;
  line-height: 1.52;
}

.card-status {
  font-size: 0.94rem;
  font-weight: 700;
  color: #6b5571;
}

.bridge-grid {
  gap: 1.25rem;
  padding: 1.75rem 0 2.25rem;
}

.bridge-card {
  display: grid;
  align-content: start;
  padding: clamp(1.2rem, 2.6vw, 1.9rem);
  border: 1px solid #d9c0e0;
  border-radius: 1rem;
  background: #f6edf8;
}

.bridge-card:last-child {
  border-color: var(--line);
  background: #fcf9fd;
}

.eyebrow {
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 0.8rem;
  font-weight: 800;
  color: var(--purple);
  margin: 0 0 0.4rem;
}

.bridge-card h3 {
  margin: 0 0 0.6rem;
}

.bridge-card p {
  margin: 0 0 1.2rem;
}

.bridge-links {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem 1.2rem;
}

.ecosystem-intro {
  max-width: 62ch;
  margin: 0.5rem 0 1.4rem;
}

.ecosystem-grid {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 1.1rem;
}

.ecosystem-card {
  grid-column: span 2;
  display: flex;
  flex-direction: column;
  padding: 1.3rem 1.4rem;
  border: 1px solid var(--line);
  border-radius: 0.9rem;
  background: #fcf9fd;
}

.ecosystem-card:nth-child(4) {
  grid-column: 2 / span 2;
}

.ecosystem-card:nth-child(5) {
  grid-column: 4 / span 2;
}

.ecosystem-card .eyebrow {
  margin: 0 0 0.35rem;
}

.ecosystem-card h3 {
  margin: 0;
  font-size: 1.24rem;
  line-height: 1.15;
  color: #3b1644;
  white-space: nowrap;
}

.ecosystem-card .card-body {
  margin: 0 0 1rem;
  font-size: 0.95rem;
  line-height: 1.5;
  flex: 1;
}

.ecosystem-card a {
  font-weight: 700;
  align-self: flex-start;
}

@container lotus-home (max-width: 56rem) {
  .ecosystem-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .ecosystem-card,
  .ecosystem-card:nth-child(4),
  .ecosystem-card:nth-child(5) {
    grid-column: auto;
  }
}

.labs-intro {
  margin: 0 0 1.25rem;
  max-width: 68ch;
  color: #4b4252;
  line-height: 1.55;
}

.labs-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1.1rem;
}

.lab-card {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  padding: 1.3rem 1.35rem;
  border-radius: 1rem;
  border: 1px solid #e4d7e7;
  background: #ffffff;
}

.lab-card--featured {
  border-color: #c59cd1;
  background: linear-gradient(160deg, #ffffff 30%, #faf2fc);
}

.lab-eyebrow {
  margin: 0;
  font-size: 0.78rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #6b0080;
}

.lab-card h3 {
  margin: 0;
  font-size: 1.12rem;
  line-height: 1.3;
  color: #221c25;
}

.lab-body {
  margin: 0;
  font-size: 0.94rem;
  line-height: 1.52;
  color: #4b4252;
  flex: 1;
}

.lab-cta {
  display: inline-flex;
  align-items: center;
  font-weight: 700;
  font-size: 0.92rem;
  color: #6b0080;
  text-decoration: none;
  margin-top: 0.35rem;
}

.lab-cta:hover {
  text-decoration: underline;
}

@container lotus-home (max-width: 46rem) {
  .hero-stage,
  .product-links,
  .ecosystem-grid,
  .labs-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .hero-brand-art {
    min-block-size: clamp(6rem, 28vw, 13rem);
  }

  .hero-brand-art img {
    inline-size: min(38%, 8.75rem);
  }

  .hero .actions {
    gap: .55rem;
  }
}
</style>
