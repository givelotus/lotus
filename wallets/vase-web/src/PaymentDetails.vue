<script setup>
import { ref, watch } from 'vue';
import CompactAddress from './CompactAddress.vue';
import { formatXpi } from './profile.js';

const props = defineProps({
  payment: { type: Object, required: true },
  network: { type: String, required: true },
  allowFullAddress: { type: Boolean, default: false },
});

const showFull = ref(false);
watch(() => props.payment?.recipient, () => {
  showFull.value = false;
});
</script>

<template>
  <dl class="payment-details">
    <div><dt>Network</dt><dd>{{ network }}</dd></div>
    <div class="recipient">
      <dt>Recipient</dt>
      <dd>
        <CompactAddress v-if="!showFull" :address="payment.recipient" />
        <code v-else class="full-address">{{ payment.recipient }}</code>
      </dd>
      <button v-if="allowFullAddress" type="button" class="text-button address-toggle"
        :aria-expanded="showFull" @click="showFull = !showFull">
        {{ showFull ? 'Show shortened address' : 'Show full address' }}
      </button>
    </div>
    <div><dt>Amount</dt><dd>{{ formatXpi(payment.amountAtoms) }}</dd></div>
    <div><dt>Fee</dt><dd>{{ formatXpi(payment.feeAtoms) }}</dd></div>
    <div class="total"><dt>Total debit</dt><dd>{{ formatXpi(payment.totalAtoms) }}</dd></div>
  </dl>
</template>

<style scoped>
.full-address {
  display: block;
  direction: ltr;
  font: 0.8rem/1.6 ui-monospace, monospace;
  overflow-wrap: anywhere;
  word-break: break-all;
}
.address-toggle {
  margin-top: .35rem;
}
</style>
