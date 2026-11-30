<script setup>
import essays from '../../data/writings.generated.json'
const sections = [
  { topic: 'start', title: 'Start here' },
  { topic: 'series', title: 'What comes after Bitcoin?', description: 'A three-part series on buying power, Bitcoin and building money people can use.' },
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
    <p>Essays on money, who gets to choose it, and how those ideas became Lotus and Rapture.</p>
    <section v-for="section in sections" :key="section.topic" :aria-labelledby="section.topic">
      <h2 :id="section.topic">{{ section.title }}</h2>
      <p v-if="section.description">{{ section.description }}</p>
      <article v-for="essay in section.essays" :key="essay.slug">
        <h3><NuxtLink :to="`/writing/${essay.slug}/`">{{ essay.title }}</NuxtLink></h3>
        <p class="essay-meta">{{ essay.author }} · <time :datetime="essay.published">{{ essay.publishedLabel }}</time></p>
        <p>{{ essay.summary }}</p>
      </article>
    </section>
  </main>
</template>

<style scoped>
.writing section { margin-block: 2rem; }
.writing article h3 { margin-block-end: .3rem; }
.essay-meta { margin-block-start: 0; font-size: .95rem; color: #655a65; }
</style>
