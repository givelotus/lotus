<script setup>
const localReview = useLocalReview()
const { reviewPeerWallet, reviewPeerExplorer, hostedReview, firstFundsPilot } = useRuntimeConfig().public
</script>

<template>
  <section v-if="localReview && reviewPeerWallet && reviewPeerExplorer" :aria-label="hostedReview ? 'Lotus testnet' : 'Private testnet'">
    <template v-if="hostedReview && firstFundsPilot">
      <p><a :href="reviewPeerWallet">Open Vase on testnet</a></p>
      <p><a :href="reviewPeerExplorer">Browse the testnet explorer</a></p>
    </template>
    <template v-else-if="hostedReview">
      <p>See which test network Vase is connected to, or look up a block.</p>
      <p><a :href="reviewPeerWallet">Check Vase on testnet</a></p>
      <p><a :href="reviewPeerExplorer">Browse the testnet explorer</a></p>
    </template>
    <template v-else>
      <p>Check which test network Vase is connected to, or look up a block. This preview is read-only.</p>
      <p><a :href="reviewPeerWallet">Check Vase on private testnet</a></p>
      <p><a :href="reviewPeerExplorer">Browse the private testnet explorer</a></p>
    </template>
  </section>
</template>
