<script setup>
import receipt from '../../../public/receipts/vase-206.json'
useHead({ title: 'Follow a Vase payment' })
const localReview = useLocalReview()
const config = useRuntimeConfig().public
const { txid, blockHeight, bytes } = receipt.wallet
</script>

<template>
  <main id="content" class="article">
    <h1>Follow a Vase payment</h1>
    <p>A tester used Vase Web in Chromium to send 1.234567 test XPI. The wallet signed the payment
      with the Nakamoto SDK. The network fee was 0.000287 test XPI, bringing the total to 1.234854.</p>
    <h2>How the recipient can check</h2>
    <p>Both wallets can identify the payment by the same transaction ID. The explorer found it in
      block {{ blockHeight }} on the private test network. At the time of the recording it had two
      confirmations. The explorer reported finality as unknown.</p>
    <p>Transaction ID (wire order)</p><code class="txid">{{ txid }}</code>
    <p><a href="/receipts/vase-206.json">View the recorded wallet and explorer data (JSON)</a></p>
    <p v-if="localReview"><a :href="config.reviewExplorer + '#/transactions/by-id/' + txid">Look up the payment in the private explorer</a></p>
    <h2 id="check-the-receipt">Check the receipt yourself</h2>
    <p>Save the JSON file as <code>vase-206.json</code>. From the same folder, run this with Python 3.
      It compares the wallet’s transaction ID, block height and signed size with the explorer record,
      then calculates the debit in the smallest units of Lotus. This payment used {{ bytes }} signed bytes.</p>
    <pre><code>python3 - &lt;&lt;'PY'
import json
with open("vase-206.json") as file:
    receipt = json.load(file)
wallet, explorer = receipt["wallet"], receipt["explorer"]
assert wallet["txid"] == explorer["txid"]
assert wallet["blockHeight"] == int(explorer["location"]["height"])
assert wallet["bytes"] == int(explorer["wire_size"])
print(wallet["amountAtoms"] + wallet["feeAtoms"], "atoms spent")
PY</code></pre>
    <p>Expected output: <code>1234854 atoms spent</code>.</p>
    <p><a href="/developers/docs/">Browse the protocol documentation</a> or
      <NuxtLink to="/developers/#tools">find the indexer and SDK source</NuxtLink>.</p>
  </main>
</template>
<style scoped>
.txid { overflow-wrap: anywhere; }
</style>
