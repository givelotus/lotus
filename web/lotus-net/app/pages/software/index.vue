<script setup>
const lp = useLocalizedHref()
import { useI18n } from "vue-i18n"

const { t } = useI18n({ useScope: "global" })
const config = useRuntimeConfig().public
const walletUrl = computed(() => config.publicWallet || "https://wallet.lotus.net/")
const explorerUrl = computed(() => config.publicExplorer || "https://explorer.lotus.net/")

useHead({
  title: () => t("softwarePage.metaTitle"),
  meta: [{
    name: "description",
    content: () => t("softwarePage.metaDescription"),
  }],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article software-hub">
    <p class="eyebrow">{{ t("softwarePage.eyebrow") }}</p>
    <h1>{{ t("softwarePage.heading") }}</h1>
    <p class="lead">{{ t("softwarePage.lead") }}</p>

    <section class="featured-card" aria-labelledby="software-vase-heading">
      <p class="badge">{{ t("softwarePage.vase.badge") }}</p>
      <h2 id="software-vase-heading">{{ t("softwarePage.vase.heading") }}</h2>
      <p class="featured-body">{{ t("softwarePage.vase.body") }}</p>
      <div class="card-actions">
        <NuxtLink class="btn-primary" :to="lp('/software/vase/')">{{ t("softwarePage.vase.ctaExplore") }}</NuxtLink>
        <a class="btn-secondary" :href="walletUrl" target="_blank" rel="noopener noreferrer">{{ t("softwarePage.vase.ctaOpen") }}</a>
        <NuxtLink class="btn-secondary" :to="lp('/software/vase/') + '#get'">{{ t("softwarePage.vase.ctaGet") }}</NuxtLink>
      </div>
    </section>

    <section class="software-grid" :aria-label="t('softwarePage.gridLabel')">
      <article class="software-card">
        <p class="badge">{{ t("softwarePage.rapture.badge") }}</p>
        <h2>{{ t("softwarePage.rapture.heading") }}</h2>
        <p>{{ t("softwarePage.rapture.body") }}</p>
        <p class="card-links">
          <NuxtLink :to="lp('/rapture/')">{{ t("softwarePage.rapture.ctaExplore") }}</NuxtLink>
          <span aria-hidden="true"> · </span>
          <a href="https://rapture.im/" target="_blank" rel="noopener noreferrer">{{ t("softwarePage.rapture.ctaVisit") }}</a>
        </p>
      </article>

      <article class="software-card">
        <p class="badge">{{ t("softwarePage.explorer.badge") }}</p>
        <h2>{{ t("softwarePage.explorer.heading") }}</h2>
        <p>{{ t("softwarePage.explorer.body") }}</p>
        <p class="card-links">
          <a :href="explorerUrl" target="_blank" rel="noopener noreferrer">{{ t("softwarePage.explorer.ctaOpen") }}</a>
          <span aria-hidden="true"> · </span>
          <NuxtLink :to="lp('/developers/explorer/')">{{ t("softwarePage.explorer.ctaDetails") }}</NuxtLink>
        </p>
      </article>

      <article class="software-card">
        <p class="badge">{{ t("softwarePage.node.badge") }}</p>
        <h2>{{ t("softwarePage.node.heading") }}</h2>
        <p>{{ t("softwarePage.node.body") }}</p>
        <p class="card-links">
          <NuxtLink :to="lp('/downloads/')">{{ t("softwarePage.node.ctaDownloads") }}</NuxtLink>
          <span aria-hidden="true"> · </span>
          <NuxtLink :to="lp('/developers/')">{{ t("softwarePage.node.ctaDevelopers") }}</NuxtLink>
        </p>
      </article>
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

.software-hub .lead {
  font-size: clamp(1.06rem, 1.5vw, 1.2rem);
  line-height: 1.6;
  max-width: 62ch;
}

.featured-card {
  margin: 1.75rem 0 2rem;
  padding: clamp(1.35rem, 3.2vw, 2.15rem);
  border: 1px solid #d9c0e0;
  border-radius: 1rem;
  background: #f6edf8;
}

.badge {
  text-transform: uppercase;
  letter-spacing: 0.07em;
  font-size: 0.78rem;
  font-weight: 800;
  color: var(--purple);
  margin: 0 0 0.45rem;
}

.featured-card h2 {
  border-top: 0;
  padding-top: 0;
  margin: 0 0 0.6rem;
  color: var(--purple);
  font-size: clamp(1.6rem, 2.8vw, 2.15rem);
}

.featured-body {
  margin: 0;
  max-width: 62ch;
  line-height: 1.6;
}

.card-actions {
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

.software-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 17.5rem), 1fr));
  gap: 1.25rem;
  margin-top: 1.5rem;
}

.software-card {
  display: grid;
  align-content: start;
  padding: clamp(1.15rem, 2.4vw, 1.6rem);
  border: 1px solid var(--line);
  border-radius: 1rem;
  background: #fcf9fd;
}

.software-card h2 {
  border-top: 0;
  padding-top: 0;
  margin: 0 0 0.55rem;
  font-size: 1.32rem;
}

.software-card p {
  margin-top: 0;
  font-size: 0.96rem;
  line-height: 1.55;
}

.card-links {
  margin-bottom: 0;
  font-weight: 650;
}
</style>
