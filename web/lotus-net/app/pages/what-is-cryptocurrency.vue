<script setup>
const lp = useLocalizedHref()
import { useI18n } from 'vue-i18n'
import LotusButton from '../components/ui/LotusButton.vue'
import LotusCard from '../components/ui/LotusCard.vue'

const { t } = useI18n({ useScope: 'global' })

useHead({
  title: () => t('cryptoGuide.meta.title'),
  meta: [{
    name: 'description',
    content: () => t('cryptoGuide.meta.description'),
  }],
})

useSeoMeta({
  ogTitle: () => t('cryptoGuide.meta.title'),
  ogDescription: () => t('cryptoGuide.meta.description'),
})

const objections = ['crime', 'scams', 'banks', 'energy']
</script>

<template>
  <main id="content" tabindex="-1" class="article crypto-guide">
    <p class="eyebrow">{{ t('cryptoGuide.hero.eyebrow') }}</p>
    <h1>{{ t('cryptoGuide.hero.title') }}</h1>
    <p class="lead">{{ t('cryptoGuide.hero.lead') }}</p>
    <p>
      {{ t('cryptoGuide.hero.beforePdf') }}
      <a href="https://bitcoin.org/bitcoin.pdf" target="_blank" rel="noopener noreferrer"><code>bitcoin.pdf</code></a>
      {{ t('cryptoGuide.hero.afterPdf') }}
    </p>

    <section aria-labelledby="policy-heading" class="cg-section">
      <h2 id="policy-heading">{{ t('cryptoGuide.policy.heading') }}</h2>
      <p>{{ t('cryptoGuide.policy.p1') }}</p>
      <p>{{ t('cryptoGuide.policy.p2') }}</p>
      <figure class="cg-quote">
        <blockquote>“{{ t('home.quotes.satoshi2009.text') }}”</blockquote>
        <figcaption><a href="https://en.wikipedia.org/wiki/Satoshi_Nakamoto" target="_blank" rel="noopener noreferrer"><strong>{{ t('home.quotes.satoshi2009.author') }}</strong></a> · {{ t('home.quotes.satoshi2009.source') }}</figcaption>
      </figure>
    </section>

    <section aria-labelledby="how-heading" class="cg-section">
      <h2 id="how-heading">{{ t('cryptoGuide.how.heading') }}</h2>
      <p>{{ t('cryptoGuide.how.intro') }}</p>
      <div class="cg-grid">
        <LotusCard as="article" padding="compact" class="cg-card">
          <h3>{{ t('cryptoGuide.how.cards.keys.title') }}</h3>
          <p>{{ t('cryptoGuide.how.cards.keys.body') }}</p>
        </LotusCard>
        <LotusCard as="article" padding="compact" class="cg-card">
          <h3>{{ t('cryptoGuide.how.cards.ledger.title') }}</h3>
          <p>{{ t('cryptoGuide.how.cards.ledger.body') }}</p>
        </LotusCard>
        <LotusCard as="article" padding="compact" class="cg-card">
          <h3>{{ t('cryptoGuide.how.cards.pow.title') }}</h3>
          <p>{{ t('cryptoGuide.how.cards.pow.body') }}</p>
        </LotusCard>
      </div>
    </section>

    <section aria-labelledby="objections-heading" class="cg-section">
      <h2 id="objections-heading">{{ t('cryptoGuide.objections.heading') }}</h2>
      <p>{{ t('cryptoGuide.objections.intro') }}</p>
      <div class="cg-objections">
        <LotusCard
          v-for="item in objections"
          :key="item"
          as="article"
          padding="default"
          class="cg-objection-card"
        >
          <h3>{{ t(`cryptoGuide.objections.items.${item}.q`) }}</h3>
          <p>{{ t(`cryptoGuide.objections.items.${item}.a`) }}</p>
        </LotusCard>
      </div>
    </section>

    <LotusCard as="section" tone="tinted" padding="spacious" class="cg-principle" aria-labelledby="principle-heading">
      <p class="eyebrow">{{ t('cryptoGuide.principle.eyebrow') }}</p>
      <h2 id="principle-heading">{{ t('cryptoGuide.principle.heading') }}</h2>
      <p class="cg-principle-lead">{{ t('cryptoGuide.principle.p1') }}</p>
      <p>{{ t('cryptoGuide.principle.p2') }}</p>
      <figure class="cg-quote cg-quote--inline">
        <blockquote>“{{ t('home.quotes.hughes1993.text') }}”</blockquote>
        <figcaption><a href="https://en.wikipedia.org/wiki/Eric_Hughes_(cypherpunk)" target="_blank" rel="noopener noreferrer"><strong>{{ t('home.quotes.hughes1993.author') }}</strong></a> · {{ t('home.quotes.hughes1993.source') }}</figcaption>
      </figure>
    </LotusCard>

    <section aria-labelledby="lotus-fit-heading" class="cg-next">
      <h2 id="lotus-fit-heading">{{ t('cryptoGuide.lotusFit.heading') }}</h2>
      <i18n-t keypath="cryptoGuide.lotusFit.p1" tag="p" scope="global">
        <template #whyNotBitcoinLink>
          <NuxtLink :to="`${lp('/why-lotus/')}#why-not-bitcoin`">{{ t('cryptoGuide.lotusFit.whyNotBitcoinLink') }}</NuxtLink>
        </template>
      </i18n-t>
      <p>{{ t('cryptoGuide.lotusFit.p2') }}</p>
      <p>{{ t('cryptoGuide.lotusFit.p3') }}</p>
      <p>{{ t('cryptoGuide.lotusFit.p4') }}</p>
      <figure class="cg-quote">
        <blockquote>“{{ t('home.quotes.friedman1999.text') }}”</blockquote>
        <figcaption><a href="https://en.wikipedia.org/wiki/Milton_Friedman" target="_blank" rel="noopener noreferrer"><strong>{{ t('home.quotes.friedman1999.author') }}</strong></a> · {{ t('home.quotes.friedman1999.source') }}</figcaption>
      </figure>
      <div class="cg-actions">
        <LotusButton :to="lp('/tour/')" variant="primary">{{ t('cryptoGuide.lotusFit.tourCta') }}</LotusButton>
        <LotusButton :to="lp('/history/')" variant="secondary">{{ t('cryptoGuide.lotusFit.historyCta') }}</LotusButton>
        <LotusButton :to="lp('/why-lotus/')" variant="secondary">{{ t('cryptoGuide.lotusFit.whyLotusCta') }}</LotusButton>
      </div>
    </section>
  </main>
</template>

<style scoped>
.crypto-guide {
  max-width: 52rem;
}
.cg-section {
  margin: 2.2rem 0;
}
.cg-section h2 {
  margin-top: 0;
}
.cg-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr));
  gap: 1rem;
  margin-top: 1.1rem;
}
.cg-card h3,
.cg-objection-card h3 {
  margin: 0 0 0.45rem;
  font-size: 1.05rem;
  line-height: 1.35;
  color: var(--purple);
}
.cg-card p,
.cg-objection-card p {
  margin: 0;
  font-size: 0.95rem;
  line-height: 1.56;
}
.cg-objections {
  display: grid;
  gap: 1rem;
  margin-top: 1.1rem;
}
.cg-principle {
  margin: 2.4rem 0;
}
.cg-principle h2 {
  margin-top: 0.25rem;
  color: var(--purple);
}
.cg-principle-lead {
  font-size: 1.08rem;
  font-weight: 700;
  line-height: 1.55;
}
.cg-next {
  margin: 2.5rem 0 1rem;
  padding-top: 1.5rem;
  border-top: 1px solid #e7d8ec;
}
.cg-next h2 {
  margin-top: 0;
}
.cg-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  margin-top: 1.1rem;
}
.cg-quote {
  margin: 1.35rem 0 0;
  padding: 0.95rem 1.2rem;
  border-inline-start: 3px solid var(--purple);
  background: #fcf9fd;
  border-radius: 0.65rem;
}
.cg-quote--inline {
  background: rgba(255, 255, 255, 0.72);
}
.cg-quote blockquote {
  margin: 0;
  font-style: italic;
  line-height: 1.55;
  color: var(--ink);
}
.cg-quote figcaption {
  margin-top: 0.45rem;
  font-size: 0.88rem;
  color: var(--muted);
}
.cg-quote figcaption strong {
  color: var(--purple);
}
</style>
