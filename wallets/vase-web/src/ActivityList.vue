<script setup>
import CompactAddress from './CompactAddress.vue';
import { formatXpi } from './profile.js';
const props = defineProps({
  records: { type: Array, required: true },
  disabled: Boolean,
  unresolvedPayment: String,
  contacts: { type: Object, default: () => ({}) },
  notes: { type: Object, default: () => ({}) },
});
defineEmits(['open', 'pay-again']);
const statuses = { pending: 'Pending', confirmed: 'Confirmed', simulated: 'Practice' };
function monogram(name) { return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase(); }
function relativeTime(seconds) {
  if (!seconds) return '';
  const delta = Math.max(0, Math.floor(Date.now() / 1000 - seconds));
  if (delta < 60) return 'just now';
  if (delta < 3600) return `${Math.floor(delta / 60)}m ago`;
  if (delta < 86400) return `${Math.floor(delta / 3600)}h ago`;
  return `${Math.floor(delta / 86400)}d ago`;
}
function contactFor(address) {
  if (!address || !props.contacts) return '';
  return props.contacts[address.toLowerCase()] ?? '';
}
</script>

<template>
  <p v-if="!records.length">No payments yet.</p>
  <ul v-else class="payment-history">
    <li v-for="record in records" :key="record.txid">
      <button type="button" class="secondary payment-card" :disabled="disabled" @click="$emit('open', record.txid)">
        <span v-if="contactFor(record.recipient)" class="contact-avatar" aria-hidden="true">{{ monogram(contactFor(record.recipient)) }}</span>
        <strong>{{ record.valueKind === 'net-wallet-debit' ? 'Left this wallet' : record.direction === 'sent' ? 'Sent' : 'Received' }}
          {{ formatXpi(record.value) }}</strong>
        <span>{{ record.txid === unresolvedPayment ? 'Submission unverified' : statuses[record.state] }}</span>
        <span v-if="contactFor(record.recipient)" class="contact-name">{{ contactFor(record.recipient) }}</span>
        <span v-if="notes[record.txid]" class="private-note">{{ notes[record.txid] }}</span>
        <span v-if="relativeTime(record.recordedAt)" class="relative-time">{{ relativeTime(record.recordedAt) }}</span>
        <CompactAddress v-if="record.recipient" :address="record.recipient" />
      </button>
      <button v-if="record.direction === 'sent' && record.recipient && record.valueKind !== 'net-wallet-debit'" type="button"
        class="text-button pay-again" :disabled="disabled" @click="$emit('pay-again', record)">Pay again</button>
    </li>
  </ul>
</template>

<style scoped>
.payment-history { display: grid; gap: .6rem; margin: 0; padding: 0; list-style: none; }
.payment-history li { min-inline-size: 0; }
.payment-history .payment-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: .25rem;
  width: 100%;
  padding: .75rem .9rem;
  box-sizing: border-box;
  text-align: left;
  background: var(--bg-surface-elevated);
  border-color: var(--border-subtle);
}
.payment-history .payment-card:hover:not(:disabled) {
  background: var(--bg-secondary-hover);
  border-color: var(--border-strong);
}
.payment-history .payment-card > span { font-size: .84rem; color: var(--text-secondary); overflow-wrap: anywhere; }
.payment-history .contact-name { font-size: .9rem; font-weight: 650; color: var(--text-primary); }
.payment-history .contact-avatar { display: grid; place-items: center; width: 2rem; height: 2rem; border-radius: 50%; color: #0b0e14; background: #e85d99; font-weight: 750; }
.payment-history .private-note { color: var(--text-primary); }
.payment-history .relative-time { font-size: .75rem; }
.payment-history .pay-again { min-block-size: 2.75rem; margin: .15rem 0 0; }
</style>
