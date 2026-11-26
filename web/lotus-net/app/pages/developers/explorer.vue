<script setup>
useHead({ title: 'Lotus V2 explorer' })
const localReview = ref(false)
onMounted(() => { localReview.value = location.origin === 'http://127.0.0.1:4178' })
</script>
<template>
  <main id="content" class="article">
    <p><NuxtLink to="/developers/">Developers</NuxtLink></p>
    <h1>Lotus V2 explorer</h1>
    <p>An explorer lets you look up a block or follow a payment using its transaction ID. The Lotus explorer reads these records from Chronik, the indexer inside the node.</p>
    <h2>Availability</h2>
    <p>The V2 explorer is in private regtest development. A hosted public network explorer is pending.</p>
    <p v-if="localReview"><a href="http://127.0.0.1:4182/">Open the private regtest explorer</a></p>
    <h2>Run a local explorer</h2>
    <p>The repository includes the frontend, a local server and the Chronik API contract. Use a compatible node with the schema 3 explorer index enabled.</p>
    <p><a href="https://github.com/givelotus/lotus/tree/00505898840826b09be2ecbb4c176f37b4e040c9/explorer/v2">Explorer source and local setup</a></p>
  </main>
</template>
