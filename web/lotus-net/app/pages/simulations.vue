<script setup>
const lp = useLocalizedHref()
import { useI18n } from 'vue-i18n'
import LotusCard from '../components/ui/LotusCard.vue'

const { t } = useI18n({ useScope: 'global' })

useHead({
  title: () => t('simulationsPage.metaTitle'),
  meta: [{
    name: 'description',
    content: () => t('simulationsPage.metaDescription'),
  }],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article simulations-page">
    <p class="eyebrow">{{ t('simulationsPage.eyebrow') }}</p>
    <h1>{{ t('simulationsPage.heading') }}</h1>
    <p class="lead">{{ t('simulationsPage.lead') }}</p>

    <div class="sim-grid">
      <LotusCard class="sim-card">
        <p class="eyebrow">{{ t('home.labs.credit.eyebrow') }}</p>
        <h2>{{ t('home.labs.credit.title') }}</h2>
        <p class="sim-body">{{ t('home.labs.credit.body') }}</p>
        <NuxtLink class="sim-cta" :to="lp('/credit-money/')">{{ t('home.labs.credit.cta') }}</NuxtLink>
      </LotusCard>

      <LotusCard class="sim-card">
        <p class="eyebrow">{{ t('home.labs.bitcoin.eyebrow') }}</p>
        <h2>{{ t('home.labs.bitcoin.title') }}</h2>
        <p class="sim-body">{{ t('home.labs.bitcoin.body') }}</p>
        <NuxtLink class="sim-cta" :to="lp('/bitcoin-economics/')">{{ t('home.labs.bitcoin.cta') }}</NuxtLink>
      </LotusCard>

      <LotusCard class="sim-card" tone="tinted">
        <p class="eyebrow">{{ t('home.labs.competition.eyebrow') }}</p>
        <h2>{{ t('home.labs.competition.title') }}</h2>
        <p class="sim-body">{{ t('home.labs.competition.body') }}</p>
        <NuxtLink class="sim-cta" :to="lp('/currency-competition/')">{{ t('home.labs.competition.cta') }}</NuxtLink>
      </LotusCard>

      <LotusCard class="sim-card">
        <p class="eyebrow">{{ t('simulationsPage.adoption.eyebrow') }}</p>
        <h2>{{ t('simulationsPage.adoption.title') }}</h2>
        <p class="sim-body">{{ t('simulationsPage.adoption.body') }}</p>
        <NuxtLink class="sim-cta" :to="lp('/economic-rapture/')">{{ t('simulationsPage.adoption.cta') }}</NuxtLink>
      </LotusCard>
    </div>
  </main>
</template>

<style scoped>
.simulations-page {
  max-width: 60rem;
}

.sim-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1.25rem;
  margin: 2rem 0 1rem;
}

.sim-card {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
}

.sim-card h2 {
  margin: 0;
  font-size: 1.2rem;
  line-height: 1.25;
}

.sim-body {
  margin: 0;
  color: var(--muted);
  line-height: 1.55;
  flex: 1;
}

.sim-cta {
  margin-top: 0.6rem;
  font-weight: 700;
  color: var(--accent);
  text-decoration: none;
}

.sim-cta:hover {
  text-decoration: underline;
}

@media (max-width: 44rem) {
  .sim-grid {
    grid-template-columns: 1fr;
  }
}
</style>
