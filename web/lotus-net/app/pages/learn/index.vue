<script setup>
const lp = useLocalizedHref()
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'global' })

useHead({
  title: () => t('learnPage.metaTitle'),
  meta: [{
    name: 'description',
    content: () => t('learnPage.metaDescription'),
  }],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article learn">
    <p class="eyebrow">{{ t('learnPage.eyebrow') }}</p>
    <h1>{{ t('learnPage.heading') }}</h1>
    <p class="lead">
      {{ t('learnPage.lead') }}
    </p>

    <section aria-labelledby="what-is-xpi" class="learn-step">
      <span class="step-badge">1</span>
      <div>
        <h2 id="what-is-xpi">{{ t('learnPage.step1.heading') }}</h2>
        <p>
          <strong>XPI</strong> {{ t('learnPage.step1.p1After') }}
        </p>
        <p>
          {{ t('learnPage.step1.p2') }}
        </p>
      </div>
    </section>

    <section aria-labelledby="why-it-beats" class="learn-step">
      <span class="step-badge">2</span>
      <div>
        <h2 id="why-it-beats">{{ t('learnPage.step2.heading') }}</h2>
        <div class="compare-cards">
          <article class="compare-card">
            <h3>{{ t('learnPage.step2.venmo.title') }}</h3>
            <p>
              {{ t('learnPage.step2.venmo.body') }}
            </p>
          </article>
          <article class="compare-card">
            <h3>{{ t('learnPage.step2.crypto.title') }}</h3>
            <p>
              {{ t('learnPage.step2.crypto.bodyBefore') }} <strong>{{ t('learnPage.step2.crypto.bodyStrong') }}</strong> {{ t('learnPage.step2.crypto.bodyAfter') }}
            </p>
          </article>
        </div>
      </div>
    </section>

    <section aria-labelledby="how-wallets-work" class="learn-step">
      <span class="step-badge">3</span>
      <div>
        <h2 id="how-wallets-work">{{ t('learnPage.step3.heading') }}</h2>
        <p>
          {{ t('learnPage.step3.intro') }}
        </p>
        <ul class="wallet-facts">
          <li>
            <strong>{{ t('learnPage.step3.address.strong') }}</strong> {{ t('learnPage.step3.address.body') }}
          </li>
          <li>
            <strong>{{ t('learnPage.step3.key.strong') }}</strong> {{ t('learnPage.step3.key.body') }}
          </li>
          <li>
            <strong>{{ t('learnPage.step3.backup.strong') }}</strong> {{ t('learnPage.step3.backup.body') }}
          </li>
        </ul>
      </div>
    </section>

    <section aria-labelledby="inspect-real-payment" class="cta-band">
      <span class="step-badge step-badge-accent">4</span>
      <h2 id="inspect-real-payment">{{ t('learnPage.step4.heading') }}</h2>
      <p>
        {{ t('learnPage.step4.body') }}
      </p>
      <div class="hero-actions">
        <NuxtLink class="btn-primary" :to="lp('/learn/payment/')">{{ t('learnPage.step4.inspectCta') }}</NuxtLink>
        <NuxtLink class="btn-secondary" :to="lp('/get-started/')">{{ t('learnPage.step4.vaseCta') }}</NuxtLink>
      </div>
    </section>

    <section aria-labelledby="keep-reading" class="further-reading">
      <h2 id="keep-reading">{{ t('learnPage.furtherReading.heading') }}</h2>
      <ul>
        <li><NuxtLink :to="lp('/why-lotus/')">{{ t('learnPage.furtherReading.whyLotus') }}</NuxtLink></li>
        <li><NuxtLink :to="lp('/credit-money/')">{{ t('creditMoney.hero.title') }}</NuxtLink></li>
        <li><NuxtLink :to="lp('/bitcoin-economics/')">{{ t('bitcoinEconomics.hero.title') }}</NuxtLink></li>
        <li><NuxtLink :to="lp('/currency-competition/')">{{ t('currencyComp.hero.title') }}</NuxtLink></li>
        <li><NuxtLink :to="lp('/economic-rapture/')">{{ t('raptureInfographic.title') }}</NuxtLink></li>
        <li><NuxtLink to="/writing/bitcoins-real-breakthrough/">{{ t('learnPage.furtherReading.essay') }}</NuxtLink></li>
        <li><NuxtLink :to="lp('/research/')">{{ t('learnPage.furtherReading.research') }}</NuxtLink></li>
        <li><NuxtLink :to="lp('/developers/')">{{ t('learnPage.furtherReading.developers') }}</NuxtLink></li>
      </ul>
    </section>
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
.learn .lead {
  font-size: clamp(1.06rem, 1.5vw, 1.22rem);
  line-height: 1.62;
  max-width: 62ch;
  margin-bottom: 2.2rem;
}
.learn-step {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 1rem 1.25rem;
  align-items: start;
  margin: 0 0 2.2rem;
}
.learn-step h2 {
  margin-top: 0.1rem;
}
.step-badge {
  display: inline-grid;
  place-items: center;
  width: 2.1rem;
  height: 2.1rem;
  border-radius: 50%;
  background: #f6edf8;
  border: 1px solid #d9c0e0;
  color: var(--purple);
  font-weight: 800;
  font-size: 0.95rem;
}
.step-badge-accent {
  background: var(--purple);
  border-color: var(--purple);
  color: #fff;
  margin-bottom: 0.75rem;
}
.compare-cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 15.5rem), 1fr));
  gap: 1rem;
  margin-top: 0.9rem;
}
.compare-card {
  padding: 1.15rem 1.25rem;
  border: 1px solid var(--line);
  border-radius: 0.9rem;
  background: #fcf9fd;
}
.compare-card h3 {
  margin: 0 0 0.5rem;
  font-size: 1.08rem;
  color: var(--purple);
}
.compare-card p {
  margin: 0;
  font-size: 0.95rem;
  line-height: 1.55;
}
.wallet-facts {
  padding-inline-start: 1.25rem;
}
.wallet-facts li + li {
  margin-top: 0.7rem;
}
.cta-band {
  margin: 2.2rem 0;
  padding: clamp(1.3rem, 3.5vw, 2rem);
  border-radius: 1rem;
  border: 1px solid #d9c0e0;
  background: #f6edf8;
}
.cta-band h2 {
  margin: 0 0 0.6rem;
  color: var(--purple);
}
.hero-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.85rem 1.15rem;
  margin-top: 1.2rem;
}
.btn-primary,
.btn-secondary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0.7rem 1.35rem;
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
  background: transparent;
  color: var(--purple);
  border: 1px solid var(--purple);
}
.btn-secondary:hover {
  background: #fcf9fd;
}
.further-reading ul {
  padding-inline-start: 1.25rem;
}
@media (max-width: 520px) {
  .learn-step {
    grid-template-columns: minmax(0, 1fr);
    gap: 0.6rem;
  }
}
</style>
