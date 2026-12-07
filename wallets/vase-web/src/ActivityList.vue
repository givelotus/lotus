<script setup>
import CompactAddress from './CompactAddress.vue';
import { formatGroupedExactXpi, formatWholeXpi } from './display-xpi.js';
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
  <p v-if="!records.length" class="muted empty-activity">No payments yet.</p>
  <ul v-else class="payment-history">
    <li v-for="record in records" :key="record.txid">
      <button type="button" class="payment-card" :disabled="disabled" @click="$emit('open', record.txid)">
        <span v-if="contactFor(record.recipient)" class="contact-avatar" aria-hidden="true">{{ monogram(contactFor(record.recipient)) }}</span>
        <span v-else class="direction-badge" :class="record.direction === 'sent' ? 'is-sent' : 'is-received'" aria-hidden="true">
          <svg v-if="record.direction === 'sent'" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="M5 12l7-7 7 7"/></svg>
          <svg v-else viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="M19 12l-7 7-7-7"/></svg>
        </span>
        <span class="payment-main">
          <strong class="payment-amount" :title="formatGroupedExactXpi(record.value)">{{ record.valueKind === 'net-wallet-debit' ? 'Left this wallet' : record.direction === 'sent' ? 'Sent' : 'Received' }}
            {{ formatWholeXpi(record.value) }}</strong>
          <span class="payment-meta">
            <span>{{ record.txid === unresolvedPayment ? 'Submission unverified' : statuses[record.state] }}</span>
            <span v-if="contactFor(record.recipient)" class="contact-name">· {{ contactFor(record.recipient) }}</span>
            <span v-if="notes[record.txid]" class="private-note">· {{ notes[record.txid] }}</span>
            <span v-if="relativeTime(record.recordedAt)" class="relative-time">· {{ relativeTime(record.recordedAt) }}</span>
          </span>
          <CompactAddress v-if="record.recipient" :address="record.recipient" />
        </span>
        <span class="row-chevron" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg>
        </span>
      </button>
      <button v-if="record.direction === 'sent' && record.recipient && record.valueKind !== 'net-wallet-debit'" type="button"
        class="text-button pay-again" :disabled="disabled" @click="$emit('pay-again', record)">Pay again</button>
    </li>
  </ul>
</template>

<style scoped>
.empty-activity { padding: 1.5rem 0; margin: 0; font-size: .92rem; }
.payment-history { display: grid; gap: 0; margin: 0; padding: 0; list-style: none; }
.payment-history li {
  min-inline-size: 0;
  border-bottom: 1px solid var(--border-subtle);
}
.payment-history li:last-child { border-bottom: 0; }
.payment-history .payment-card {
  display: grid;
  grid-template-columns: 2.25rem minmax(0, 1fr) auto;
  align-items: center;
  gap: .75rem;
  width: 100%;
  padding: .85rem .5rem;
  box-sizing: border-box;
  text-align: left;
  background: transparent;
  border: 0;
  border-radius: .6rem;
  box-shadow: none;
  color: var(--text-primary);
  transition: background-color 140ms ease;
}
.payment-history .payment-card:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.045);
}
.payment-main {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: .15rem;
  min-inline-size: 0;
}
.payment-amount {
  font-size: .95rem;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}
.payment-meta {
  display: flex;
  flex-wrap: wrap;
  gap: .3rem;
  font-size: .82rem;
  color: var(--text-secondary);
}
.direction-badge {
  display: grid;
  place-items: center;
  width: 2.25rem;
  height: 2.25rem;
  border-radius: 999px;
  flex: none;
}
.direction-badge.is-received {
  background: rgba(52, 211, 153, 0.14);
  color: #34d399;
}
.direction-badge.is-sent {
  background: rgba(232, 93, 153, 0.14);
  color: #f472b6;
}
.payment-history .contact-avatar {
  display: grid;
  place-items: center;
  width: 2.25rem;
  height: 2.25rem;
  border-radius: 50%;
  color: #0b0e14;
  background: #e85d99;
  font-weight: 750;
  font-size: .82rem;
}
.payment-history .contact-name { font-weight: 650; color: var(--text-primary); }
.payment-history .private-note { color: var(--text-primary); }
.payment-history .relative-time { font-size: .78rem; }
.row-chevron { color: var(--text-secondary); opacity: .65; display: inline-flex; }
.payment-history .pay-again { min-block-size: 2.5rem; margin: 0 0 .5rem 3rem; font-size: .82rem; }
</style>
