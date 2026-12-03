<script setup>
import essays from '../../data/writings.generated.json'

const sections = [
  { topic: 'start', title: 'Start here', eyebrow: 'Recommended first read' },
  {
    topic: 'series',
    title: 'What comes after Bitcoin?',
    eyebrow: 'Three-part series',
    description: 'A three-part series on buying power, Bitcoin, and building money people can use.',
  },
  { topic: 'perspectives', title: 'Faith, money and power' },
].map(section => ({ ...section, essays: essays.filter(essay => essay.topic === section.topic) }))

useHead({
  title: 'Writing',
  meta: [{ name: 'description', content: 'Essays on money, who gets to choose it, and the ideas behind Lotus and Rapture.' }],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article writing">
    <h1>Writing</h1>
    <p class="lead">Essays on money, who gets to choose it, and how those ideas became Lotus and Rapture.</p>

    <section
      v-for="section in sections"
      :key="section.topic"
      :aria-labelledby="section.topic"
      :class="['writing-section', `section-${section.topic}`]"
    >
      <p v-if="section.eyebrow" class="section-eyebrow">{{ section.eyebrow }}</p>
      <h2 :id="section.topic">{{ section.title }}</h2>
      <p v-if="section.description" class="section-desc">{{ section.description }}</p>

      <div :class="section.topic === 'series' ? 'series-grid' : 'essay-list'">
        <article
          v-for="(essay, idx) in section.essays"
          :key="essay.slug"
          :class="[
            'essay-card',
            section.topic === 'start' ? 'essay-featured' : '',
            section.topic === 'series' ? 'essay-series' : '',
          ]"
        >
          <p v-if="section.topic === 'series'" class="part-badge">Part {{ idx + 1 }} of {{ section.essays.length }}</p>
          <h3><NuxtLink :to="`/writing/${essay.slug}/`">{{ essay.title }}</NuxtLink></h3>
          <p class="essay-meta">{{ essay.author }} · <time :datetime="essay.published">{{ essay.publishedLabel }}</time></p>
          <p class="essay-summary">{{ essay.summary }}</p>
        </article>
      </div>
    </section>

    <section class="bridge-cta" aria-labelledby="where-next">
      <h2 id="where-next">Go deeper</h2>
      <p>Move from the essays to the protocol papers, developer tooling, or a working wallet.</p>
      <div class="bridge-links">
        <NuxtLink class="button" to="/developers/">Build on Lotus</NuxtLink>
        <NuxtLink class="button-secondary" to="/research/">Read the research</NuxtLink>
        <NuxtLink class="button-secondary" to="/wallets/">Get a wallet</NuxtLink>
      </div>
    </section>
  </main>
</template>

<style scoped>
.lead {
  font-size: 1.12rem;
  max-width: 62ch;
}

.writing-section {
  margin-block: 2.25rem;
}

.section-eyebrow {
  margin: 0 0 .25rem;
  font-size: .8rem;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: .06em;
  color: var(--purple);
}

.section-start h2,
.section-series h2 {
  border-top: 0;
  padding-top: 0;
  margin-top: 0;
}

.section-start {
  padding: 1.4rem 1.5rem;
  border: 1px solid #d6b8dc;
  border-left: 4px solid var(--purple);
  border-radius: .85rem;
  background: #f6edf8;
}

.section-series {
  padding: 1.4rem 1.5rem;
  border: 1px solid #e4d7e7;
  border-radius: .85rem;
  background: #faf6fb;
}

.section-desc {
  margin: .35rem 0 1.15rem;
  color: #463a49;
}

.series-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
  gap: 1rem;
}

.essay-series {
  display: flex;
  flex-direction: column;
  padding: 1.1rem 1.15rem;
  border: 1px solid #e4d7e7;
  border-radius: .7rem;
  background: var(--paper);
}

.part-badge {
  margin: 0 0 .4rem;
  font-size: .78rem;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: .05em;
  color: var(--purple);
}

.essay-card h3 {
  margin: 0 0 .3rem;
  font-size: 1.35rem;
  line-height: 1.2;
}

.essay-featured h3 {
  font-size: 1.55rem;
}

.essay-list .essay-card:not(.essay-featured) {
  padding-block: .85rem;
  border-bottom: 1px solid #ece3ee;
}

.essay-list .essay-card:last-child {
  border-bottom: 0;
}

.essay-meta {
  margin-block: 0 .45rem;
  font-size: .9rem;
  color: #655a65;
}

.essay-summary {
  margin-block: 0;
  font-size: .96rem;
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
