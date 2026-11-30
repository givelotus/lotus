<script setup>
import updates from '../data/updates.json'

const dateLabel = new Intl.DateTimeFormat('en', { dateStyle: 'long', timeZone: 'UTC' })
const memberPilot = useRuntimeConfig().public.memberPilot
const localReview = useLocalReview()

useHead({
  title: 'Lotus Updates',
  meta: [{ name: 'description', content: 'What Lotus has shipped and what people can try now.' }],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article">
    <h1>Lotus Updates</h1>
    <p>What’s new in Lotus and what you can try.</p>
    <p v-if="localReview && memberPilot"><NuxtLink to="/review/account/#newsletter-heading">Manage email updates</NuxtLink></p>
    <article v-for="update in updates" :id="update.id" :key="update.id">
      <h2>{{ update.title }}</h2>
      <p class="date"><time :datetime="update.date">{{ dateLabel.format(new Date(update.date)) }}</time></p>
      <p>{{ update.summary }}</p>
      <ul>
        <li v-for="item in update.items" :key="item.path">
          {{ item.text }}
          <NuxtLink :to="item.path">{{ item.label }}</NuxtLink>.
        </li>
      </ul>
    </article>

    <p><a href="/updates/feed.xml">Follow updates by RSS</a></p>
  </main>
</template>

<style scoped>
.date { color: #655a65; }
</style>
