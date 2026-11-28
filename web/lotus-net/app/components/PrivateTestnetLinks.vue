<script setup>
const localReview = useLocalReview()
const { reviewPeerWallet, reviewPeerExplorer } = useRuntimeConfig().public
</script>

<template>
  <section v-if="localReview && reviewPeerWallet && reviewPeerExplorer" aria-label="Private testnet">
    <p>Check which test network Vase is connected to, or look up a block. This preview is read-only.</p>
    <p><a :href="reviewPeerWallet">Check Vase on private testnet</a></p>
    <p><a :href="reviewPeerExplorer">Browse the private testnet explorer</a></p>
  </section>
</template>
