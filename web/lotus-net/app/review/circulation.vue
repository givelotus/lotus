<script setup>
import evidence from './circulation-receipt.json'

useHead({ title: 'Follow a payment that gets spent again' })

const { a_to_b: first, b_to_c: second, spend_edge: spend } = evidence
function xpi(atoms) {
  return (atoms / 1_000_000).toFixed(6).replace(/0+$/, '').replace(/\.$/, '')
}
</script>

<template>
  <main id="content" tabindex="-1" class="article circulation">
    <p><NuxtLink to="/review/trade/">Private trade pilot</NuxtLink></p>
    <h1>Follow a payment that gets spent again</h1>
    <p>One Vase wallet paid another. The second wallet then spent part of what it had just received.</p>
    <p>Recorded from three disposable wallets on private regtest. The amounts are test XPI.</p>

    <ol class="flow">
      <li>
        <h2>Wallet A paid Wallet B</h2>
        <p><strong>{{ xpi(first.amount_atoms) }} test XPI</strong> reached a wallet that had started with zero. The payment was mined in block {{ first.height }}.</p>
        <p class="fee">Wallet A paid a fee of {{ xpi(first.fee_atoms) }} test XPI.</p>
      </li>
      <li>
        <h2>Wallet B paid Wallet C</h2>
        <p>Wallet B paid <strong>{{ xpi(second.amount_atoms) }} test XPI</strong> using the exact output it had received from Wallet A. The payment was mined in block {{ second.height }}.</p>
        <p class="fee">Wallet B paid a fee of {{ xpi(second.fee_atoms) }} test XPI.</p>
      </li>
    </ol>

    <h2>What was checked</h2>
    <p>Node RPC, Chronik, and the explorer all agreed on the two confirmed payments. They also identified the same link from the first payment’s output to the second payment’s input.</p>
    <details>
      <summary>Show the recorded transaction IDs</summary>
      <dl>
        <dt>First transaction (wire order), output {{ spend.vout }}</dt>
        <dd><code>{{ spend.txid }}</code></dd>
        <dt>Second transaction (wire order), input {{ spend.input }}</dt>
        <dd><code>{{ spend.spent_by }}</code></dd>
      </dl>
    </details>
    <p>The three wallets were operated for the test. A real trade still depends on finding someone who wants what you offer and someone else who will take Lotus from you.</p>
    <p><NuxtLink to="/review/trade/">Find an offer in a private trade group</NuxtLink></p>
  </main>
</template>

<style scoped>
.circulation { overflow-wrap: anywhere; }
.flow { padding-inline-start: 1.75rem; }
.flow li { padding-inline-start: .25rem; margin-block: 1.2rem; }
.flow h2 { margin-block-start: 0; }
.fee { color: #655466; }
summary { min-block-size: 44px; padding-block: .6rem; cursor: pointer; }
dd { margin-inline: 0; margin-block-end: .65rem; }
</style>
