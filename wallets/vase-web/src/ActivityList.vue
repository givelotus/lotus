<script setup>
import { ref } from 'vue';
import CompactAddress from './CompactAddress.vue';
import { formatXpi } from './profile.js';
defineProps({
  records: { type: Array, required: true },
  disabled: Boolean,
  unresolvedPayment: String,
  showPaymentReference: Boolean,
});
defineEmits(['open']);
const statuses = { pending: 'Pending', confirmed: 'Mined', simulated: 'Practice' };
const list = ref(null);

function focusPayment(txid) {
  const button = list.value?.querySelector(`button[data-txid="${CSS.escape(txid)}"]:enabled`);
  if (!button) return false;
  button.focus();
  return document.activeElement === button;
}

defineExpose({ focusPayment });
</script>

<template>
  <p v-if="!records.length">No payments yet.</p>
  <ul v-else ref="list" class="payment-history">
    <li v-for="record in records" :key="record.txid">
      <button type="button" class="secondary" :data-txid="record.txid" :disabled="disabled" @click="$emit('open', record.txid)">
        <strong>{{ record.valueKind === 'net-wallet-debit' ? 'Left this wallet' : record.direction === 'sent' ? 'Sent' : 'Received' }}
          {{ formatXpi(record.value) }}</strong>
        <span>{{ record.txid === unresolvedPayment ? 'Submission unverified' : statuses[record.state] }}</span>
        <CompactAddress v-if="record.recipient" :address="record.recipient" />
        <span v-if="showPaymentReference" class="payment-reference">Transaction ID
          <code>{{ record.txid.slice(0, 6) }}…{{ record.txid.slice(-6) }}</code>
        </span>
      </button>
    </li>
  </ul>
</template>

<style scoped>
.payment-history { padding: 0; list-style: none; }
.payment-history li { margin-bottom: .6rem; }
.payment-history button { display: grid; grid-template-columns: minmax(0, 1fr); gap: .3rem; width: 100%; text-align: left; }
.payment-history span { font-size: .85rem; overflow-wrap: anywhere; }
.payment-history .payment-reference { font-size: .8rem; font-weight: 400; }
.payment-reference code { font-family: ui-monospace, monospace; }
</style>
