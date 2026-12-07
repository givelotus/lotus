<script setup>
const lp = useLocalizedHref()
import { useI18n } from 'vue-i18n'
import receipt from '../../../public/receipts/vase-public-312.json'

const { t } = useI18n({ useScope: 'global' })

useHead({
  title: () => t('learnPaymentPage.metaTitle'),
  meta: [{
    name: 'description',
    content: () => t('learnPaymentPage.metaDescription'),
  }],
})

const config = useRuntimeConfig().public
const { txid, blockHeight, blockId, amountAtoms, feeAtoms, atomsPerXpi, recipientOutput } = receipt
const amount = atoms => (atoms / atomsPerXpi).toFixed(6)
const paymentUrl = 'https://explorer.lotus.net/#/transactions/by-id/' + txid
</script>

<template>
  <main id="content" tabindex="-1" class="article payment-page">
    <p class="eyebrow">{{ t('learnPaymentPage.eyebrow') }}</p>
    <h1>{{ t('learnPaymentPage.heading') }}</h1>
    <p class="lead">
      {{ t('learnPaymentPage.lead') }}
    </p>

    <section class="receipt-card" aria-labelledby="receipt-heading">
      <div class="receipt-header">
        <div>
          <p class="receipt-label" id="receipt-heading">{{ t('learnPaymentPage.receipt.heading') }}</p>
          <p class="receipt-amount">{{ amount(amountAtoms) }} <span>{{ t('learnPaymentPage.receipt.testXpiUnit') }}</span></p>
        </div>
        <span class="status-pill">{{ t('learnPaymentPage.receipt.statusPill', { blockHeight }) }}</span>
      </div>

      <dl class="receipt-grid">
        <div class="receipt-row">
          <dt>{{ t('learnPaymentPage.receipt.amountSentLabel') }}</dt>
          <dd>{{ t('learnPaymentPage.receipt.amountSentValue', { amount: amount(amountAtoms) }) }} <span class="detail-note">{{ t('learnPaymentPage.receipt.outputNote', { output: recipientOutput }) }}</span></dd>
        </div>
        <div class="receipt-row">
          <dt>{{ t('learnPaymentPage.receipt.feeLabel') }}</dt>
          <dd>{{ t('learnPaymentPage.receipt.feeValue', { amount: amount(feeAtoms) }) }}</dd>
        </div>
        <div class="receipt-row">
          <dt>{{ t('learnPaymentPage.receipt.totalLabel') }}</dt>
          <dd><strong>{{ t('learnPaymentPage.receipt.totalValue', { amount: amount(amountAtoms + feeAtoms) }) }}</strong></dd>
        </div>
        <div class="receipt-row">
          <dt>{{ t('learnPaymentPage.receipt.blockLabel') }}</dt>
          <dd>{{ t('learnPaymentPage.receipt.blockValue', { blockHeight }) }}</dd>
        </div>
        <div class="receipt-row">
          <dt>{{ t('learnPaymentPage.receipt.changeLabel') }}</dt>
          <dd>{{ t('learnPaymentPage.receipt.changeValue') }}</dd>
        </div>
      </dl>

      <div class="receipt-actions">
        <a class="btn-primary" :href="paymentUrl">{{ t('learnPaymentPage.receipt.openExplorer') }}</a>
        <NuxtLink class="btn-secondary" :to="lp('/learn/')">{{ t('learnPaymentPage.receipt.backToLearn') }}</NuxtLink>
      </div>
    </section>

    <section aria-labelledby="check-the-receipt">
      <h2 id="check-the-receipt">{{ t('learnPaymentPage.howToRead.heading') }}</h2>
      <p>
        {{ t('learnPaymentPage.howToRead.beforeOutputRecipient') }}
        <strong>{{ t('learnPaymentPage.howToRead.outputRecipient', { output: recipientOutput }) }}</strong>
        {{ t('learnPaymentPage.howToRead.betweenOutputs') }}
        <strong>{{ t('learnPaymentPage.howToRead.outputChange') }}</strong>
        {{ t('learnPaymentPage.howToRead.afterOutputChange', { fee: amount(feeAtoms) }) }}
      </p>
    </section>

    <details class="proof-details">
      <summary>{{ t('learnPaymentPage.proof.summary') }}</summary>
      <div class="proof-body">
        <dl class="proof-list">
          <div>
            <dt>{{ t('learnPaymentPage.proof.txidLabel') }}</dt>
            <dd><code class="txid">{{ txid }}</code></dd>
          </div>
          <div v-if="blockId">
            <dt>{{ t('learnPaymentPage.proof.blockHashLabel', { blockHeight }) }}</dt>
            <dd><code class="txid">{{ blockId }}</code></dd>
          </div>
          <div>
            <dt>{{ t('learnPaymentPage.proof.exactAmountsLabel') }}</dt>
            <dd><code>{{ amountAtoms }}</code> {{ t('learnPaymentPage.proof.sentUnit') }} · <code>{{ feeAtoms }}</code> {{ t('learnPaymentPage.proof.feeUnit') }} · <code>{{ atomsPerXpi }}</code> {{ t('learnPaymentPage.proof.atomsPerXpiUnit') }}</dd>
          </div>
        </dl>
        <p class="proof-download">
          <a href="/receipts/vase-public-312.json">{{ t('learnPaymentPage.proof.downloadJson') }}</a>
        </p>
      </div>
    </details>

    <section aria-labelledby="try-yourself" class="cta-band">
      <h2 id="try-yourself">{{ t('learnPaymentPage.cta.heading') }}</h2>
      <p v-if="config.publicWallet">
        {{ t('learnPaymentPage.cta.bodyPublicWallet') }}
      </p>
      <p v-else>
        {{ t('learnPaymentPage.cta.bodyDefault') }}
      </p>
      <div class="receipt-actions">
        <NuxtLink class="btn-primary" :to="lp('/get-started/#get-xpi')">{{ t('learnPaymentPage.cta.getTestXpi') }}</NuxtLink>
        <a class="btn-secondary" href="/developers/docs/">{{ t('learnPaymentPage.cta.protocolDocs') }}</a>
        <NuxtLink class="text-link" :to="lp('/developers/#tools')">{{ t('learnPaymentPage.cta.indexerSdk') }}</NuxtLink>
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
