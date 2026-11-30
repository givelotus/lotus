<script setup>
import receipt from '../../../public/receipts/vase-206.json'
useHead({ title: 'Follow a Vase payment' })
const localReview = useLocalReview()
const config = useRuntimeConfig().public
const { txid, blockHeight } = receipt.wallet
</script>

<template>
  <main id="content" tabindex="-1" class="article">
    <h1>Follow a Vase payment</h1>
    <p>A tester used Vase Web in Chromium to send 1.234567 test XPI. The wallet signed the payment
      with the Nakamoto SDK. The network fee was 0.000287 test XPI, bringing the total to 1.234854.</p>
    <h2>What the private node recorded</h2>
    <p>Both wallets can identify the payment by the same transaction ID. The explorer found it in
      block {{ blockHeight }} on private regtest, a mode for testing on an isolated node. At the time of the recording it had two
      confirmations. The explorer reported finality as unknown.</p>
    <p>Transaction ID (wire order)</p><code class="txid">{{ txid }}</code>
    <p><a href="/receipts/vase-206.json">View the recorded wallet and explorer data (JSON)</a></p>
    <p v-if="localReview && config.reviewRecordedExplorer"><a :href="config.reviewRecordedExplorer + '#/transactions/by-id/' + txid">Look up the payment in the private explorer</a></p>
    <h2>Can I try a payment?</h2>
    <p>Vase Web payments are in private testing.
      <NuxtLink to="/get-started/#get-xpi">See how to get test XPI</NuxtLink>, or
      <NuxtLink to="/updates/">read Lotus Updates</NuxtLink> for news about public testing.</p>
    <h2 id="check-the-receipt">What you can check</h2>
    <p>The JSON is a saved record from our test. Checking that the transaction was mined requires access
      to the private test chain that recorded it.</p>
    <p><a href="/developers/docs/">Browse the protocol documentation</a> or
      <NuxtLink to="/developers/#tools">find the indexer and SDK source</NuxtLink>.</p>
  </main>
</template>
<style scoped>
.txid { overflow-wrap: anywhere; }
</style>
