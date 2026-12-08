<script setup>
import { computed, ref, watch } from 'vue';
import CompactAddress from './CompactAddress.vue';
import { formatXpi } from './profile.js';
import { formatPaymentTimestamp } from './payment-time.js';

const props = defineProps({
  payment: { type: Object, required: true },
  network: { type: String, required: true },
  contactLabel: { type: String, default: '' },
  timestamp: { type: Number, default: undefined },
  allowFullAddress: { type: Boolean, default: false },
  alwaysShowAddress: { type: Boolean, default: false },
});

const formattedDate = computed(() =>
  formatPaymentTimestamp(props.timestamp ?? props.payment?.timestamp ?? props.payment?.recordedAt),
);

const showFull = ref(false);
watch(() => props.payment?.recipient, () => {
  showFull.value = false;
});
</script>

<template>
  <dl class="payment-details">
    <div><dt>Network</dt><dd>{{ network }}</dd></div>
    <div v-if="formattedDate.full"><dt>Date</dt><dd><time :datetime="formattedDate.iso">{{ formattedDate.full }}</time></dd></div>
    <div class="recipient">
      <dt>Recipient</dt>
      <dd>
        <span v-if="contactLabel" class="contact-label">{{ contactLabel }}</span>
        <CompactAddress v-if="!showFull && !alwaysShowAddress" :address="payment.recipient" />
        <code v-else class="full-address">{{ payment.recipient }}</code>
      </dd>
      <button v-if="allowFullAddress && !alwaysShowAddress" type="button" class="text-button address-toggle"
        :aria-expanded="showFull" @click="showFull = !showFull">
        {{ showFull ? 'Show shortened address' : 'Show full address' }}
      </button>
    </div>
    <div><dt>You send</dt><dd>{{ formatXpi(payment.amountAtoms) }}</dd></div>
    <div><dt>Network fee (fixed)</dt><dd>{{ formatXpi(payment.feeAtoms) }}</dd></div>
    <div class="total"><dt>Total debit</dt><dd>{{ formatXpi(payment.totalAtoms) }}</dd></div>
  </dl>
</template>

<style scoped>
.payment-details > div,
.payment-details dd {
  min-inline-size: 0;
  max-inline-size: 100%;
}
.contact-label {
  display: block;
  margin-bottom: .15rem;
  font-size: .98rem;
  font-weight: 700;
  color: var(--text-primary);
}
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
