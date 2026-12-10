<script setup>
const lp = useLocalizedHref()
import { useI18n } from 'vue-i18n'
import guides from '../../data/guides.generated.json'

const { t } = useI18n({ useScope: 'global' })

const categories = computed(() => [
  {
    key: 'staking',
    eyebrow: t('guidesPage.categories.staking.eyebrow'),
    title: t('guidesPage.categories.staking.title'),
    description: t('guidesPage.categories.staking.description'),
  },
  {
    key: 'mining',
    eyebrow: t('guidesPage.categories.mining.eyebrow'),
    title: t('guidesPage.categories.mining.title'),
    description: t('guidesPage.categories.mining.description'),
  },
  {
    key: 'nodes',
    eyebrow: t('guidesPage.categories.nodes.eyebrow'),
    title: t('guidesPage.categories.nodes.title'),
    description: t('guidesPage.categories.nodes.description'),
  },
].map(section => ({ ...section, guides: guides.filter(guide => guide.category === section.key) })))

useHead({
  title: () => t('guidesPage.metaTitle'),
  meta: [{ name: 'description', content: () => t('guidesPage.metaDescription') }],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article guides">
    <h1>{{ t('guidesPage.heading') }}</h1>
    <p class="lead">{{ t('guidesPage.lead') }}</p>

    <section
      v-for="section in categories"
      :key="section.key"
      :aria-labelledby="`category-${section.key}`"
      class="guides-section"
    >
      <p class="section-eyebrow">{{ section.eyebrow }}</p>
      <h2 :id="`category-${section.key}`">{{ section.title }}</h2>
      <p class="section-desc">{{ section.description }}</p>

      <div class="guides-grid">
        <article
          v-for="guide in section.guides"
          :key="guide.slug"
          class="guide-card"
        >
          <p class="guide-audience">{{ guide.audience }}</p>
          <h3><NuxtLink :to="`/guides/${guide.slug}/`">{{ guide.title }}</NuxtLink></h3>
          <p class="guide-meta">{{ guide.readTime }} · <time :datetime="guide.updated">{{ guide.updatedLabel }}</time></p>
          <p class="guide-summary">{{ guide.summary }}</p>
        </article>
      </div>
    </section>

    <section class="bridge-cta" aria-labelledby="where-next">
      <h2 id="where-next">{{ t('guidesPage.bridge.heading') }}</h2>
      <p>{{ t('guidesPage.bridge.body') }}</p>
      <div class="bridge-links">
        <NuxtLink class="button" :to="lp('/downloads/')">{{ t('guidesPage.bridge.getDownloads') }}</NuxtLink>
        <NuxtLink class="button-secondary" :to="lp('/developers/')">{{ t('guidesPage.bridge.developerDocs') }}</NuxtLink>
        <NuxtLink class="button-secondary" :to="lp('/community/')">{{ t('guidesPage.bridge.joinCommunity') }}</NuxtLink>
      </div>
    </section>
  </main>
</template>

<style scoped>
.lead {
  font-size: 1.12rem;
  max-width: 62ch;
}

.guides-section {
  margin-block: 2.25rem;
  padding: 1.4rem 1.5rem;
  border: 1px solid #e4d7e7;
  border-radius: .85rem;
  background: #faf6fb;
}

.section-eyebrow {
  margin: 0 0 .25rem;
  font-size: .8rem;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: .06em;
  color: var(--purple);
}

.guides-section h2 {
  border-top: 0;
  padding-top: 0;
  margin-top: 0;
}

.section-desc {
  margin: .35rem 0 1.15rem;
  color: #463a49;
}

.guides-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
  gap: 1rem;
}

.guide-card {
  display: flex;
  flex-direction: column;
  padding: 1.15rem 1.2rem;
  border: 1px solid #e4d7e7;
  border-radius: .7rem;
  background: var(--paper);
}

.guide-audience {
  margin: 0 0 .35rem;
  font-size: .78rem;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: .05em;
  color: var(--purple);
}

.guide-card h3 {
  margin: 0 0 .35rem;
  font-size: 1.3rem;
  line-height: 1.25;
}

.guide-meta {
  margin-block: 0 .45rem;
  font-size: .88rem;
  color: #655a65;
}

.guide-summary {
  margin-block: 0;
  font-size: .95rem;
}

.bridge-cta {
  margin-top: 3rem;
  padding: 1.5rem 1.6rem;
  border: 1px solid #e4d7e7;
  border-radius: .85rem;
  background: #f6edf8;
}

.bridge-cta h2 {
  border-top: 0;
  padding-top: 0;
  margin: 0 0 .4rem;
  font-size: 1.75rem;
}

.bridge-cta p {
  margin: 0 0 1.1rem;
}

.bridge-links {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: .75rem 1rem;
}

.button-secondary {
  display: inline-flex;
  align-items: center;
  border-radius: 2rem;
  border: 1.5px solid var(--purple);
  color: var(--purple);
  background: var(--paper);
  padding: .62rem 1.25rem;
  text-decoration: none;
  font-weight: 650;
}

.button-secondary:hover {
  background: #fff;
}
</style>
