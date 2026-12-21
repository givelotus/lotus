<script setup>
const lp = useLocalizedHref()
import { useI18n } from "vue-i18n"
import LotusButton from '../components/ui/LotusButton.vue'
import LotusCard from '../components/ui/LotusCard.vue'

const { t } = useI18n({ useScope: "global" })

useHead({
  title: () => t("ecosystemPage.metaTitle"),
  meta: [{
    name: "description",
    content: () => t("ecosystemPage.metaDescription"),
  }],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article ecosystem-page">
    <p class="eyebrow">{{ t("ecosystemPage.eyebrow") }}</p>
    <h1>{{ t("ecosystemPage.heading") }}</h1>
    <p class="lead">
      {{ t("ecosystemPage.lead") }}
    </p>

    <section aria-labelledby="cat-core" class="eco-section">
      <h2 id="cat-core">{{ t("ecosystemPage.sections.core") }}</h2>
      <div class="eco-grid eco-grid-three">
        <LotusCard class="eco-card">
          <div class="card-head">
            <h3>{{ t("ecosystemPage.cards.vase.title") }}</h3>
            <p class="card-subtitle">{{ t("ecosystemPage.cards.vase.subtitle") }}</p>
          </div>
          <p class="card-body">
            {{ t("ecosystemPage.cards.vase.body") }}
          </p>
          <div class="card-links">
            <a href="https://wallet.lotus.net/" target="_blank" rel="noopener noreferrer">{{ t("ecosystemPage.cards.vase.primaryLink") }}</a>
            <NuxtLink class="secondary-link" :to="lp('/wallets/')">{{ t("ecosystemPage.cards.vase.secondaryLink") }}</NuxtLink>
          </div>
        </LotusCard>
        <LotusCard class="eco-card">
          <div class="card-head">
            <h3>{{ t("ecosystemPage.cards.explorer.title") }}</h3>
            <p class="card-subtitle">{{ t("ecosystemPage.cards.explorer.subtitle") }}</p>
          </div>
          <p class="card-body">
            {{ t("ecosystemPage.cards.explorer.body") }}
          </p>
          <a href="https://explorer.lotus.net/" target="_blank" rel="noopener noreferrer">{{ t("ecosystemPage.cards.explorer.link") }}</a>
        </LotusCard>
        <LotusCard class="eco-card">
          <div class="card-head">
            <h3>{{ t("ecosystemPage.cards.compiler.title") }}</h3>
            <p class="card-subtitle">{{ t("ecosystemPage.cards.compiler.subtitle", { version: COMPILER_VERSION_TAG }) }}</p>
          </div>
          <p class="card-body">
            {{ t("ecosystemPage.cards.compiler.body") }}
          </p>
          <div class="card-links">
            <a href="https://www.npmjs.com/package/@givelotus/compiler" target="_blank" rel="noopener noreferrer">{{ t("ecosystemPage.cards.compiler.primaryLink") }}</a>
            <a class="secondary-link" href="/developers/specs/lotus-language/">{{ t("ecosystemPage.cards.compiler.secondaryLink") }}</a>
          </div>
        </LotusCard>
      </div>
    </section>

    <section aria-labelledby="cat-markets" class="eco-section">
      <h2 id="cat-markets">{{ t("ecosystemPage.sections.markets") }}</h2>
      <div class="eco-grid">
        <LotusCard class="eco-card">
          <div class="card-head">
            <h3>{{ t("ecosystemPage.cards.padmaswap.title") }}</h3>
            <p class="card-subtitle">{{ t("ecosystemPage.cards.padmaswap.subtitle") }}</p>
          </div>
          <p class="card-body">
            {{ t("ecosystemPage.cards.padmaswap.body") }}
          </p>
          <a href="https://staging.padmaswap.com" target="_blank" rel="noopener noreferrer">{{ t("ecosystemPage.cards.padmaswap.link") }}</a>
        </LotusCard>
        <LotusCard class="eco-card">
          <div class="card-head">
            <h3>{{ t("ecosystemPage.cards.clearforecasts.title") }}</h3>
            <p class="card-subtitle">{{ t("ecosystemPage.cards.clearforecasts.subtitle") }}</p>
          </div>
          <p class="card-body">
            {{ t("ecosystemPage.cards.clearforecasts.body") }}
          </p>
          <a href="https://staging.clearforecasts.com" target="_blank" rel="noopener noreferrer">{{ t("ecosystemPage.cards.clearforecasts.link") }}</a>
        </LotusCard>
      </div>
    </section>

    <section aria-labelledby="cat-commerce" class="eco-section">
      <h2 id="cat-commerce">{{ t("ecosystemPage.sections.commerce") }}</h2>
      <div class="eco-grid">
        <LotusCard class="eco-card">
          <div class="card-head">
            <h3>{{ t("ecosystemPage.cards.learngains.title") }}</h3>
            <p class="card-subtitle">{{ t("ecosystemPage.cards.learngains.subtitle") }}</p>
          </div>
          <p class="card-body">
            {{ t("ecosystemPage.cards.learngains.body") }}
          </p>
          <a href="https://learngains.com" target="_blank" rel="noopener noreferrer">{{ t("ecosystemPage.cards.learngains.link") }}</a>
        </LotusCard>
        <LotusCard class="eco-card">
          <div class="card-head">
            <h3>{{ t("ecosystemPage.cards.topup.title") }}</h3>
            <p class="card-subtitle">{{ t("ecosystemPage.cards.topup.subtitle") }}</p>
          </div>
          <p class="card-body">
            {{ t("ecosystemPage.cards.topup.body") }}
          </p>
          <span class="card-status">{{ t("ecosystemPage.cards.topup.status") }}</span>
        </LotusCard>
        <LotusCard class="eco-card">
          <div class="card-head">
            <h3>{{ t("ecosystemPage.cards.fairclassifieds.title") }}</h3>
            <p class="card-subtitle">{{ t("ecosystemPage.cards.fairclassifieds.subtitle") }}</p>
          </div>
          <p class="card-body">
            {{ t("ecosystemPage.cards.fairclassifieds.body") }}
          </p>
          <a href="https://staging.fairclassifieds.com" target="_blank" rel="noopener noreferrer">{{ t("ecosystemPage.cards.fairclassifieds.link") }}</a>
        </LotusCard>
      </div>
    </section>

    <section aria-labelledby="cat-social" class="eco-section">
      <h2 id="cat-social">{{ t("ecosystemPage.sections.social") }}</h2>
      <div class="eco-grid">
        <LotusCard class="eco-card">
          <div class="card-head">
            <h3>{{ t("ecosystemPage.cards.rapture.title") }}</h3>
            <p class="card-subtitle">{{ t("ecosystemPage.cards.rapture.subtitle") }}</p>
          </div>
          <p class="card-body">
            {{ t("ecosystemPage.cards.rapture.body") }}
          </p>
          <div class="card-links">
            <a href="https://rapture.im/" target="_blank" rel="noopener noreferrer">{{ t("ecosystemPage.cards.rapture.primaryLink") }}</a>
            <NuxtLink class="secondary-link" :to="lp('/rapture/')">{{ t("ecosystemPage.cards.rapture.secondaryLink") }}</NuxtLink>
          </div>
        </LotusCard>
        <LotusCard class="eco-card">
          <div class="card-head">
            <h3>{{ t("ecosystemPage.cards.samples.title") }}</h3>
            <p class="card-subtitle">{{ t("ecosystemPage.cards.samples.subtitle") }}</p>
          </div>
          <p class="card-body">
            {{ t("ecosystemPage.cards.samples.body") }}
          </p>
          <div class="card-links">
            <a href="https://samples.lotus.net/" target="_blank" rel="noopener noreferrer">{{ t("ecosystemPage.cards.samples.primaryLink") }}</a>
            <a class="secondary-link" href="https://samples.lotus.net/games/" target="_blank" rel="noopener noreferrer">{{ t("ecosystemPage.cards.samples.secondaryLink") }}</a>
          </div>
        </LotusCard>
      </div>
    </section>

    <LotusCard as="section" tone="tinted" padding="spacious" aria-labelledby="build-cta" class="cta-band">
      <h2 id="build-cta">{{ t("ecosystemPage.cta.heading") }}</h2>
      <p>
        {{ t("ecosystemPage.cta.body") }}
      </p>
      <div class="cta-actions">
        <LotusButton to="/developers/" variant="primary">{{ t("ecosystemPage.cta.devPortal") }}</LotusButton>
        <LotusButton to="/community/" variant="secondary">{{ t("ecosystemPage.cta.community") }}</LotusButton>
      </div>
    </LotusCard>
  </main>
</template>

<style scoped>
.ecosystem-page {
  width: min(88%, 58rem);
}

.ecosystem-page .eyebrow {
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 0.82rem;
  font-weight: 800;
  color: var(--purple);
  margin: 0 0 0.45rem;
}

.ecosystem-page .lead {
  font-size: clamp(1.06rem, 1.45vw, 1.2rem);
  line-height: 1.62;
  max-width: 62ch;
}

.eco-section {
  margin: 2.6rem 0;
}

.eco-section h2 {
  margin-bottom: 1.15rem;
}

.eco-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 16.5rem), 1fr));
  gap: 1.15rem;
}

.eco-grid-three {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

@media (max-width: 52rem) {
  .eco-grid-three {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
  }
}

.eco-card {
  grid-template-rows: auto 1fr auto;
}

.card-head {
  margin-bottom: 0.7rem;
}

.eco-card h3 {
  font-size: 1.24rem;
  line-height: 1.15;
  color: #3b1644;
  margin: 0;
  white-space: nowrap;
}

.card-subtitle {
  margin: 0.22rem 0 0;
  font-size: 0.86rem;
  font-weight: 700;
  color: var(--purple);
  line-height: 1.25;
}

.card-body {
  margin: 0 0 1.05rem;
  font-size: 0.95rem;
  line-height: 1.54;
}

.eco-card a {
  font-weight: 700;
  justify-self: start;
}

.card-status {
  font-size: 0.94rem;
  font-weight: 700;
  color: #6b5571;
}

.card-links {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 1rem;
}

.secondary-link {
  font-weight: 600;
  font-size: 0.9rem;
  color: var(--ink);
}

.cta-band {
  margin: 3rem 0 1rem;
}

.cta-band h2 {
  color: var(--purple);
  border-top: 0;
  padding-top: 0;
  margin: 0 0 0.55rem;
}

.cta-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.85rem 1.15rem;
  margin-top: 1.2rem;
}
</style>
