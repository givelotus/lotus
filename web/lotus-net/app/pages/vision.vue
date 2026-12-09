<script setup>
const lp = useLocalizedHref()
import { useI18n } from 'vue-i18n'
import LotusButton from '../components/ui/LotusButton.vue'
import LotusCard from '../components/ui/LotusCard.vue'

const { t } = useI18n({ useScope: 'global' })

useHead({
  title: () => t('visionPage.meta.title'),
  meta: [{
    name: 'description',
    content: () => t('visionPage.meta.description'),
  }],
})
useSeoMeta({
  ogTitle: () => t('visionPage.meta.title'),
  ogDescription: () => t('visionPage.meta.description'),
  ogImage: 'https://lotus.net/assets/tour-share-card.png',
  ogImageWidth: 1200,
  ogImageHeight: 630,
  ogImageAlt: "You Did Everything Right. The Money Didn't. — Lotus (XPI) Vision",
  twitterTitle: () => t('visionPage.meta.title'),
  twitterDescription: () => t('visionPage.meta.description'),
  twitterImage: 'https://lotus.net/assets/tour-share-card.png',
  twitterImageAlt: "You Did Everything Right. The Money Didn't. — Lotus (XPI) Vision",
})
</script>

<template>
  <main id="content" tabindex="-1" class="article vision">
    <!-- Section 1: Opening — Name the Quiet Betrayal -->
    <p class="eyebrow">{{ t('visionPage.hero.eyebrow') }}</p>
    <h1>{{ t('visionPage.hero.title') }}</h1>
    <p class="epigraph">{{ t('visionPage.hero.epigraph') }}</p>
    <p class="lead">{{ t('visionPage.hero.opening') }}</p>

    <figure class="vision-quote">
      <blockquote>“{{ t('home.quotes.keynes1919.text') }}”</blockquote>
      <figcaption><a href="https://en.wikipedia.org/wiki/John_Maynard_Keynes" target="_blank" rel="noopener noreferrer"><strong>{{ t('home.quotes.keynes1919.author') }}</strong></a> · {{ t('home.quotes.keynes1919.source') }}</figcaption>
    </figure>

    <LotusCard as="section" tone="tinted" padding="spacious" class="fred-callout" aria-labelledby="fred-callout-heading">
      <p class="eyebrow">{{ t('visionPage.fredCallout.eyebrow') }}</p>
      <h2 id="fred-callout-heading">{{ t('visionPage.fredCallout.heading') }}</h2>
      <p class="fred-intro">{{ t('visionPage.fredCallout.intro') }}</p>
      <dl class="fred-stats">
        <div class="fred-stat">
          <dt>{{ t('visionPage.fredCallout.stats.lossLabel') }}</dt>
          <dd class="stat-value stat-alert">{{ t('visionPage.fredCallout.stats.lossValue') }}</dd>
          <dd class="stat-note">{{ t('visionPage.fredCallout.stats.lossNote') }}</dd>
        </div>
        <div class="fred-stat">
          <dt>{{ t('visionPage.fredCallout.stats.top10Label') }}</dt>
          <dd class="stat-value">{{ t('visionPage.fredCallout.stats.top10Value') }}</dd>
          <dd class="stat-note">{{ t('visionPage.fredCallout.stats.top10Note') }}</dd>
        </div>
        <div class="fred-stat">
          <dt>{{ t('visionPage.fredCallout.stats.giniLabel') }}</dt>
          <dd class="stat-value">{{ t('visionPage.fredCallout.stats.giniValue') }}</dd>
          <dd class="stat-note">{{ t('visionPage.fredCallout.stats.giniNote') }}</dd>
        </div>
      </dl>
      <p class="fred-link-row">
        <NuxtLink class="inline-cta" :to="lp('/credit-money/')">{{ t('visionPage.fredCallout.link') }}</NuxtLink>
      </p>
    </LotusCard>

    <!-- Section 2: Why Everyone Sees a Different Face of the Same Machine -->
    <section aria-labelledby="same-machine" class="vision-section">
      <p class="eyebrow">{{ t('visionPage.machine.eyebrow') }}</p>
      <h2 id="same-machine">{{ t('visionPage.machine.heading') }}</h2>
      <p>{{ t('visionPage.machine.intro') }}</p>
      <figure class="vision-quote">
        <blockquote>“{{ t('home.quotes.hayek1984.text') }}”</blockquote>
        <figcaption><a href="https://en.wikipedia.org/wiki/Friedrich_Hayek" target="_blank" rel="noopener noreferrer"><strong>{{ t('home.quotes.hayek1984.author') }}</strong></a> · {{ t('home.quotes.hayek1984.source') }}</figcaption>
      </figure>

      <div class="tribe-grid">
        <LotusCard as="article" padding="default" class="tribe-card">
          <h3>{{ t('visionPage.machine.cards.families.title') }}</h3>
          <p>{{ t('visionPage.machine.cards.families.body') }}</p>
        </LotusCard>
        <LotusCard as="article" padding="default" class="tribe-card">
          <h3>{{ t('visionPage.machine.cards.antiRentier.title') }}</h3>
          <p>{{ t('visionPage.machine.cards.antiRentier.body') }}</p>
        </LotusCard>
        <LotusCard as="article" padding="default" class="tribe-card">
          <h3>{{ t('visionPage.machine.cards.soundMoney.title') }}</h3>
          <p>{{ t('visionPage.machine.cards.soundMoney.body') }}</p>
        </LotusCard>
      </div>

      <div class="empirical-receipt">
        <p class="receipt-lead">
          <strong>{{ t('visionPage.machine.receipt.leadStrong') }}</strong>
          {{ t('visionPage.machine.receipt.leadAfter') }}
        </p>
        <div class="receipt-links">
          <LotusButton to="/credit-money/" variant="secondary">{{ t('visionPage.machine.receipt.creditMoney') }}</LotusButton>
          <LotusButton to="/bitcoin-economics/" variant="secondary">{{ t('visionPage.machine.receipt.bitcoinEconomics') }}</LotusButton>
          <LotusButton to="/currency-competition/" variant="secondary">{{ t('visionPage.machine.receipt.currencyCompetition') }}</LotusButton>
        </div>
      </div>
    </section>

    <hr class="section-divider" />

    <!-- Section 3: What Actually Changes If Lotus Works -->
    <section aria-labelledby="what-changes" class="vision-section">
      <p class="eyebrow">{{ t('visionPage.outcomes.eyebrow') }}</p>
      <h2 id="what-changes">{{ t('visionPage.outcomes.heading') }}</h2>
      <p>{{ t('visionPage.outcomes.intro') }}</p>

      <div class="outcomes-grid">
        <LotusCard as="article" padding="default" class="outcome-card">
          <h3>{{ t('visionPage.outcomes.cards.plainCash.title') }}</h3>
          <p>{{ t('visionPage.outcomes.cards.plainCash.body') }}</p>
        </LotusCard>
        <LotusCard as="article" padding="default" class="outcome-card">
          <h3>{{ t('visionPage.outcomes.cards.firstRelief.title') }}</h3>
          <p>{{ t('visionPage.outcomes.cards.firstRelief.body') }}</p>
        </LotusCard>
        <LotusCard as="article" padding="default" class="outcome-card">
          <h3>{{ t('visionPage.outcomes.cards.earnedWealth.title') }}</h3>
          <p>{{ t('visionPage.outcomes.cards.earnedWealth.body') }}</p>
        </LotusCard>
        <LotusCard as="article" padding="default" class="outcome-card">
          <h3>{{ t('visionPage.outcomes.cards.peacefulDiscipline.title') }}</h3>
          <p>{{ t('visionPage.outcomes.cards.peacefulDiscipline.body') }}</p>
        </LotusCard>
      </div>
    </section>

    <hr class="section-divider" />

    <!-- Section 4: The Three Hard Objections (Answered Honestly) -->
    <section aria-labelledby="hard-objections" class="vision-section">
      <p class="eyebrow">{{ t('visionPage.objections.eyebrow') }}</p>
      <h2 id="hard-objections">{{ t('visionPage.objections.heading') }}</h2>
      <p>{{ t('visionPage.objections.intro') }}</p>

      <ol class="objections-list">
        <LotusCard as="li" padding="default" class="objection-card">
          <p class="objection-audience">{{ t('visionPage.objections.items.bitcoiners.audience') }}</p>
          <h3>{{ t('visionPage.objections.items.bitcoiners.question') }}</h3>
          <p>{{ t('visionPage.objections.items.bitcoiners.answer') }}</p>
        </LotusCard>
        <LotusCard as="li" padding="default" class="objection-card">
          <p class="objection-audience">{{ t('visionPage.objections.items.socialists.audience') }}</p>
          <h3>{{ t('visionPage.objections.items.socialists.question') }}</h3>
          <p>{{ t('visionPage.objections.items.socialists.answer') }}</p>
        </LotusCard>
        <LotusCard as="li" padding="default" class="objection-card">
          <p class="objection-audience">{{ t('visionPage.objections.items.skeptics.audience') }}</p>
          <h3>{{ t('visionPage.objections.items.skeptics.question') }}</h3>
          <p>{{ t('visionPage.objections.items.skeptics.answer') }}</p>
        </LotusCard>
      </ol>
    </section>

    <!-- Section 5: Closing CTA — From Diagnosis to Action -->
    <LotusCard as="section" tone="tinted" padding="spacious" class="vision-cta" aria-labelledby="vision-cta-heading">
      <p class="eyebrow">{{ t('visionPage.cta.eyebrow') }}</p>
      <h2 id="vision-cta-heading">{{ t('visionPage.cta.heading') }}</h2>
      <p>{{ t('visionPage.cta.body') }}</p>
      <div class="vision-cta-actions">
        <LotusButton to="/gameplan/" variant="primary">{{ t('visionPage.cta.gameplan') }}</LotusButton>
        <LotusButton to="/credit-money/" variant="secondary">{{ t('visionPage.cta.creditMoney') }}</LotusButton>
        <LotusButton to="/bitcoin-economics/" variant="secondary">{{ t('visionPage.cta.bitcoinEconomics') }}</LotusButton>
        <LotusButton to="/currency-competition/" variant="secondary">{{ t('visionPage.cta.currencyCompetition') }}</LotusButton>
      </div>
    </LotusCard>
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
.eyebrow + h2 {
  border-top: 0;
  padding-top: 0;
  margin-top: 0;
}
.epigraph {
  font-size: clamp(1.22rem, 3.2vw, 1.65rem);
  font-style: italic;
  font-weight: 650;
  line-height: 1.32;
  color: var(--purple);
  margin: 0.45rem 0 1.05rem;
  max-width: 56ch;
}
.vision .lead {
  font-size: clamp(1.06rem, 1.5vw, 1.2rem);
  line-height: 1.62;
  max-width: 62ch;
}
.fred-callout {
  margin: 2rem 0 2.6rem;
  gap: 0.85rem;
}
.fred-callout h2 {
  margin: 0;
  color: var(--purple);
  font-size: clamp(1.28rem, 2.4vw, 1.55rem);
}
.fred-intro {
  margin: 0;
  font-size: 0.98rem;
  line-height: 1.55;
}
.fred-stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr));
  gap: 0.9rem;
  margin: 0.35rem 0 0.25rem;
}
.fred-stat {
  display: grid;
  align-content: start;
  gap: 0.25rem;
  padding: 0.95rem 1.05rem;
  border-radius: 0.85rem;
  border: 1px solid #d9c0e0;
  background: #ffffff;
}
.fred-stat dt {
  font-size: 0.8rem;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: #5b4660;
}
.fred-stat dd {
  margin: 0;
}
.stat-value {
  font-size: clamp(1.35rem, 2.6vw, 1.75rem);
  font-weight: 850;
  line-height: 1.15;
  color: var(--purple);
}
.stat-alert {
  color: #9f1239;
}
.stat-note {
  font-size: 0.88rem;
  line-height: 1.45;
  color: var(--ink);
}
.fred-link-row {
  margin: 0.25rem 0 0;
}
.inline-cta {
  font-weight: 750;
  color: var(--purple);
}
.vision-section {
  margin: 2.3rem 0;
}
.tribe-grid,
.outcomes-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
  gap: 1rem;
  margin: 1.3rem 0 1.6rem;
}
.outcomes-grid {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
@media (max-width: 640px) {
  .outcomes-grid {
    grid-template-columns: 1fr;
  }
}
.tribe-card h3,
.outcome-card h3,
.objection-card h3 {
  margin: 0 0 0.5rem;
  font-size: 1.1rem;
  line-height: 1.3;
  color: var(--purple);
}
.tribe-card p,
.outcome-card p,
.objection-card p {
  margin: 0;
  font-size: 0.95rem;
  line-height: 1.55;
}
.empirical-receipt {
  margin-top: 1.35rem;
  padding: 1.15rem 1.3rem;
  border-inline-start: 4px solid var(--purple);
  background: #f6edf8;
  border-radius: 0 0.85rem 0.85rem 0;
}
.receipt-lead {
  margin: 0 0 0.85rem;
  font-size: 0.98rem;
  line-height: 1.52;
}
.receipt-links {
  display: flex;
  flex-wrap: wrap;
  gap: 0.65rem;
}
.section-divider {
  border: 0;
  border-top: 1px solid var(--line);
  margin: 2.6rem 0 2.2rem;
}
.objections-list {
  list-style: none;
  padding: 0;
  margin: 1.35rem 0 2.2rem;
  display: grid;
  gap: 1.05rem;
}
.objection-audience {
  text-transform: uppercase;
  letter-spacing: 0.06em;
  font-size: 0.78rem;
  font-weight: 800;
  color: #5b4660;
  margin-bottom: 0.25rem !important;
}
.vision-cta {
  margin-top: 2.5rem;
  gap: 0.75rem;
}
.vision-cta h2 {
  margin: 0;
  font-size: 1.45rem;
  color: var(--purple);
}
.vision-cta p {
  margin: 0;
}
.vision-cta-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  margin-top: 0.45rem;
}
.vision-quote {
  margin: 1.35rem 0 1.5rem;
  padding: 1rem 1.3rem;
  border: 1px solid #e4d7e7;
  border-inline-start: 4px solid var(--purple);
  border-radius: 0.85rem;
  background: #fcf9fd;
}
.vision-quote blockquote {
  margin: 0;
  font-style: italic;
  line-height: 1.58;
  color: var(--ink);
}
.vision-quote figcaption {
  margin-top: 0.5rem;
  font-size: 0.88rem;
  color: var(--muted);
}
.vision-quote figcaption strong {
  color: var(--purple);
}
</style>
