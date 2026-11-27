<script setup>
import essays from '../../data/writings.generated.json'
useHead({
  title: 'Writing',
  meta: [{ name: 'description', content: 'Essays on money, who gets to choose it, and the ideas behind Lotus and Rapture.' }],
})
</script>

<template>
  <main id="content" class="article writing">
    <h1>Writing</h1>
    <p>Essays on money, who gets to choose it, and how those ideas became Lotus and Rapture.</p>
    <article v-for="essay in essays" :key="essay.slug">
      <h2><NuxtLink :to="`/writing/${essay.slug}/`">{{ essay.title }}</NuxtLink></h2>
      <p class="essay-meta">{{ essay.author }} · <time :datetime="essay.published">{{ essay.publishedLabel }}</time></p>
      <p>{{ essay.summary }}</p>
    </article>
  </main>
</template>

<style scoped>
.essay-meta { font-size: .95rem; color: #655a65; }
</style>
