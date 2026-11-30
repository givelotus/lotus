<script setup>
useHead({ title: 'Lotus explorer' })
const localReview = useLocalReview()
const config = useRuntimeConfig().public
</script>
<template>
  <main id="content" tabindex="-1" class="article">
    <p><NuxtLink to="/developers/">Developers</NuxtLink></p>
    <h1>Lotus explorer</h1>
    <p>An explorer lets you look up a block or follow a payment using its transaction ID. The Lotus explorer reads these records from Chronik, the indexer inside the node.</p>
    <h2>Availability</h2>
    <p>The temporary testnet is live for node operators. The public web explorer is still being set up.</p>
    <p><NuxtLink to="/learn/payment/">See what Explorer recorded for a test payment</NuxtLink>.</p>
    <p v-if="localReview && config.reviewGcpExplorer"><a :href="config.reviewGcpExplorer">Open the GCP regtest explorer</a></p>
    <p v-if="localReview && config.reviewExplorer"><a :href="config.reviewExplorer">Open the local regtest explorer</a></p>
    <PrivateTestnetLinks />
    <h2>What a Lotus transaction shows</h2>
    <dl class="transaction-fields">
      <div>
        <dt>Inputs</dt>
        <dd>A spend links to the output it used and names the spending path selected.
          Other input types identify a block reward or a native asset mint.</dd>
      </div>
      <div>
        <dt>Outputs</dt>
        <dd>See the amount, the available spending paths, and any native asset or state commitment.
          If an output has been spent, follow the next transaction.</dd>
      </div>
      <div>
        <dt>Public witnesses</dt>
        <dd>Inspect the evidence included for an input. A block confirmation
          means the transaction was included in that block.</dd>
      </div>
    </dl>
    <h2>Run a local explorer</h2>
    <p>The repository includes the frontend, a local server and the Chronik API contract. Use a compatible node with the schema 3 explorer index enabled.</p>
    <p><a href="https://github.com/givelotus/lotus/tree/00505898840826b09be2ecbb4c176f37b4e040c9/explorer/v2">Explorer source and local setup</a></p>
  </main>
</template>


<style scoped>
.transaction-fields {
  margin: 1rem 0 2rem;
  border-bottom: 1px solid var(--line);
}

.transaction-fields > div {
  display: grid;
  grid-template-columns: minmax(0, 9.5rem) minmax(0, 1fr);
  gap: .35rem 1.4rem;
  padding: .85rem 0;
  border-top: 1px solid var(--line);
}

.transaction-fields dt {
  font-weight: 700;
}

.transaction-fields dd {
  margin: 0;
  max-width: 64ch;
}

@media (max-width: 42rem) {
  .transaction-fields > div {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
