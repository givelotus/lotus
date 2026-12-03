<script setup>
import receipt from '../../../public/receipts/vase-public-312.json'

useHead({
  title: 'Follow a Vase payment',
  meta: [{
    name: 'description',
    content: 'Inspect a real confirmed Vase Web payment on the Lotus public testnet—amount sent, tiny network fee, block confirmation, and change output.',
  }],
})

const config = useRuntimeConfig().public
const { txid, blockHeight, blockId, amountAtoms, feeAtoms, atomsPerXpi, recipientOutput } = receipt
const amount = atoms => (atoms / atomsPerXpi).toFixed(6)
const paymentUrl = 'https://explorer.lotus.net/#/transactions/by-id/' + txid
</script>

<template>
  <main id="content" tabindex="-1" class="article payment-page">
    <p class="eyebrow">Public testnet · Confirmed payment</p>
    <h1>Follow a Vase payment</h1>
    <p class="lead">
      Here is what a real Lotus payment looks like from the moment you hit Send in Vase Web to
      confirmation on the public testnet—with every coin accounted for.
    </p>

    <section class="receipt-card" aria-labelledby="receipt-heading">
      <div class="receipt-header">
        <div>
          <p class="receipt-label" id="receipt-heading">Confirmed Vase payment</p>
          <p class="receipt-amount">{{ amount(amountAtoms) }} <span>test XPI</span></p>
        </div>
        <span class="status-pill">Confirmed · Block #{{ blockHeight }}</span>
      </div>

      <dl class="receipt-grid">
        <div class="receipt-row">
          <dt>Amount sent</dt>
          <dd>{{ amount(amountAtoms) }} test XPI <span class="detail-note">(Output {{ recipientOutput }})</span></dd>
        </div>
        <div class="receipt-row">
          <dt>Tiny network fee</dt>
          <dd>{{ amount(feeAtoms) }} test XPI</dd>
        </div>
        <div class="receipt-row">
          <dt>Total spent by sender</dt>
          <dd><strong>{{ amount(amountAtoms + feeAtoms) }} test XPI</strong></dd>
        </div>
        <div class="receipt-row">
          <dt>Confirmed block</dt>
          <dd>Block {{ blockHeight }} on Lotus public testnet</dd>
        </div>
        <div class="receipt-row">
          <dt>Change returned cleanly</dt>
          <dd>Output 1 returned the remaining balance straight back to the sender’s wallet</dd>
        </div>
      </dl>

      <div class="receipt-actions">
        <a class="btn-primary" :href="paymentUrl">Open confirmed payment in Explorer</a>
        <NuxtLink class="btn-secondary" to="/learn/">Back to Lotus in 3 Minutes</NuxtLink>
      </div>
    </section>

    <section aria-labelledby="check-the-receipt">
      <h2 id="check-the-receipt">How to read this in Explorer</h2>
      <p>
        Open the payment in Explorer and look at the two outputs: <strong>Output {{ recipientOutput }}</strong>
        is the exact amount delivered to the recipient, and <strong>Output 1</strong> is the sender’s
        change—just like handing over a larger bill at a coffee shop and getting exact change back
        automatically. The difference between what went in and what came out is the tiny
        {{ amount(feeAtoms) }} test XPI network fee.
      </p>
    </section>

    <details class="proof-details">
      <summary>Inspect the raw cryptographic proof</summary>
      <div class="proof-body">
        <dl class="proof-list">
          <div>
            <dt>Transaction ID</dt>
            <dd><code class="txid">{{ txid }}</code></dd>
          </div>
          <div v-if="blockId">
            <dt>Block hash (#{{ blockHeight }})</dt>
            <dd><code class="txid">{{ blockId }}</code></dd>
          </div>
          <div>
            <dt>Exact amounts (atoms)</dt>
            <dd><code>{{ amountAtoms }}</code> sent · <code>{{ feeAtoms }}</code> fee · <code>{{ atomsPerXpi }}</code> atoms / XPI</dd>
          </div>
        </dl>
        <p class="proof-download">
          <a href="/receipts/vase-public-312.json">Download the public payment receipt (JSON)</a>
        </p>
      </div>
    </details>

    <section aria-labelledby="try-yourself" class="cta-band">
      <h2 id="try-yourself">Send one yourself</h2>
      <p v-if="config.publicWallet">
        Open Vase Web, share your testnet receiving address with a friend, and watch your own
        payment confirm in Explorer in seconds. Test XPI has no cash value.
      </p>
      <p v-else>
        Ready to try a payment on the public testnet? Grab free test XPI or dive into the protocol
        documentation and SDKs.
      </p>
      <div class="receipt-actions">
        <NuxtLink class="btn-primary" to="/get-started/#get-xpi">Get free test XPI</NuxtLink>
        <a class="btn-secondary" href="/developers/docs/">Protocol documentation</a>
        <NuxtLink class="text-link" to="/developers/#tools">Indexer &amp; SDK source</NuxtLink>
      </div>
    </section>
  </main>
</template>

<style scoped>
.eyebrow {
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 0.82rem;
  font-weight: 800;
  color: var(--purple);
  margin-bottom: 0.35rem;
}
.payment-page .lead {
  font-size: clamp(1.04rem, 1.45vw, 1.18rem);
  line-height: 1.62;
  max-width: 62ch;
}
.receipt-card {
  margin: 1.6rem 0 2.2rem;
  padding: clamp(1.2rem, 3.5vw, 1.85rem);
  border: 1px solid #d9c0e0;
  border-radius: 1rem;
  background: #fcf9fd;
  box-shadow: 0 10px 28px rgba(84, 36, 78, 0.07);
}
.receipt-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem 1rem;
  padding-bottom: 1.1rem;
  border-bottom: 1px solid var(--line);
}
.receipt-label {
  margin: 0 0 0.25rem;
  font-size: 0.85rem;
  font-weight: 750;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #655a65;
}
.receipt-amount {
  margin: 0;
  font-size: clamp(1.7rem, 4vw, 2.35rem);
  font-weight: 850;
  line-height: 1.1;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}
.receipt-amount span {
  font-size: 0.55em;
  font-weight: 700;
  color: var(--purple);
}
.status-pill {
  display: inline-flex;
  align-items: center;
  padding: 0.32rem 0.8rem;
  border-radius: 999px;
  background: #f6edf8;
  border: 1px solid #d9c0e0;
  color: var(--purple);
  font-size: 0.86rem;
  font-weight: 750;
  font-variant-numeric: tabular-nums;
}
.receipt-grid {
  display: grid;
  gap: 0.75rem;
  margin: 1.15rem 0 1.4rem;
}
.receipt-row {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 0.25rem 1rem;
  padding-bottom: 0.65rem;
  border-bottom: 1px dashed var(--line);
}
.receipt-row:last-child {
  padding-bottom: 0;
  border-bottom: 0;
}
.receipt-row dt {
  font-weight: 650;
  color: #5d475e;
}
.receipt-row dd {
  margin: 0;
  font-variant-numeric: tabular-nums;
  text-align: right;
}
.detail-note {
  color: #655a65;
  font-size: 0.9em;
}
.receipt-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.85rem 1.15rem;
}
.btn-primary,
.btn-secondary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0.7rem 1.35rem;
  border-radius: 2rem;
  font-weight: 700;
  text-decoration: none;
  line-height: 1.2;
}
.btn-primary {
  background: var(--purple);
  color: #fff;
  border: 1px solid var(--purple);
}
.btn-primary:hover {
  filter: brightness(1.12);
}
.btn-secondary {
  background: transparent;
  color: var(--purple);
  border: 1px solid var(--purple);
}
.btn-secondary:hover {
  background: #f6edf8;
}
.text-link {
  font-weight: 650;
}
.proof-details {
  margin: 1.8rem 0 2.2rem;
  border: 1px solid var(--line);
  border-radius: 0.9rem;
  background: #fcf9fd;
}
.proof-details summary {
  cursor: pointer;
  padding: 1rem 1.2rem;
  font-weight: 750;
  color: var(--purple);
}
.proof-body {
  padding: 1rem 1.2rem 1.2rem;
  border-top: 1px solid var(--line);
}
.proof-list {
  display: grid;
  gap: 0.85rem;
  margin: 0 0 1rem;
}
.proof-list dt {
  font-size: 0.86rem;
  font-weight: 700;
  color: #5d475e;
  margin-bottom: 0.2rem;
}
.proof-list dd {
  margin: 0;
}
.proof-download {
  margin: 0;
}
.txid {
  overflow-wrap: anywhere;
  font-size: 0.9rem;
}
.cta-band {
  margin: 2rem 0 0;
  padding: clamp(1.25rem, 3.5vw, 1.9rem);
  border-radius: 1rem;
  border: 1px solid #d9c0e0;
  background: #f6edf8;
}
.cta-band h2 {
  margin: 0 0 0.55rem;
  color: var(--purple);
}
.cta-band .receipt-actions {
  margin-top: 1.15rem;
}
@media (max-width: 560px) {
  .receipt-row dd {
    text-align: left;
  }
}
</style>
