<script setup>
import CompactAddress from './CompactAddress.vue';
import { formatGroupedExactXpi, formatWholeXpi } from './display-xpi.js';
import { formatPaymentTimestamp, paymentTimestampMs } from './payment-time.js';

const props = defineProps({
  records: { type: Array, required: true },
  disabled: Boolean,
  unresolvedPayment: String,
  contacts: { type: Object, default: () => ({}) },
  notes: { type: Object, default: () => ({}) },
});
defineEmits(['open', 'pay-again']);

const statuses = { pending: 'Pending', confirmed: 'Confirmed', simulated: 'Practice' };

function monogram(name) {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase();
}

function contactFor(address) {
  if (!address || !props.contacts) return '';
  return props.contacts[address.toLowerCase()] ?? '';
}

function statusLabel(record) {
  if (record.txid === props.unresolvedPayment) return 'Submission unverified';
  if (record.maturing) return 'Maturing';
  return statuses[record.state] ?? 'Confirmed';
}

function statusClass(record) {
  if (record.txid === props.unresolvedPayment) return 'status-unverified';
  if (record.maturing) return 'status-maturing';
  if (record.state === 'pending') return 'status-pending';
  return 'status-confirmed';
}

function rowTitle(record) {
  const contact = contactFor(record.recipient);
  if (contact) {
    return record.direction === 'sent' ? `Sent to ${contact}` : contact;
  }
  if (record.valueKind === 'net-wallet-debit') return 'Left this wallet';
  if (record.maturing) return 'Mining reward';
  return record.direction === 'sent' ? 'Sent' : 'Received';
}

function formattedTime(record) {
  return formatPaymentTimestamp(paymentTimestampMs(record));
}

function signedAmount(record) {
  const sign = record.direction === 'sent' ? '\u2212' : '+';
  return `${sign}${formatWholeXpi(record.value)}`;
}
</script>

<template>
  <p v-if="!records.length" class="muted empty-activity">No payments yet.</p>
  <ul v-else class="payment-history ledger-list">
    <li v-for="record in records" :key="record.txid" class="ledger-row">
      <button type="button" class="payment-card" :disabled="disabled" @click="$emit('open', record.txid)">
        <span v-if="contactFor(record.recipient)" class="contact-avatar" aria-hidden="true">{{ monogram(contactFor(record.recipient)) }}</span>
        <span
          v-else
          class="direction-badge"
          :class="record.direction === 'sent' ? 'is-sent' : record.maturing ? 'is-maturing' : 'is-received'"
          aria-hidden="true"
        >
          <svg v-if="record.direction === 'sent'" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="M5 12l7-7 7 7"/></svg>
          <svg v-else viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="M19 12l-7 7-7-7"/></svg>
        </span>

        <span class="payment-main">
          <strong class="payment-title">{{ rowTitle(record) }}</strong>
          <span class="payment-meta">
            <span class="payment-status" :class="statusClass(record)">{{ statusLabel(record) }}</span>
            <template v-if="formattedTime(record).short">
              <span class="meta-dot" aria-hidden="true">·</span>
              <time
                class="payment-timestamp"
                :datetime="formattedTime(record).iso"
                :title="formattedTime(record).full"
              >{{ formattedTime(record).short }}</time>
            </template>
            <template v-if="notes[record.txid]">
              <span class="meta-dot" aria-hidden="true">·</span>
              <span class="private-note">{{ notes[record.txid] }}</span>
            </template>
          </span>
          <CompactAddress v-if="record.recipient && !contactFor(record.recipient)" :address="record.recipient" />
        </span>

        <span class="payment-amount-col">
          <strong
            class="payment-amount"
            :class="record.direction === 'sent' ? 'amount-sent' : record.maturing ? 'amount-maturing' : 'amount-received'"
            :title="formatGroupedExactXpi(record.value)"
          >{{ signedAmount(record) }}</strong>
          <span class="row-chevron" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg>
          </span>
        </span>
      </button>
      <button
        v-if="record.direction === 'sent' && record.recipient && record.valueKind !== 'net-wallet-debit'"
        type="button"
        class="text-button pay-again"
        :disabled="disabled"
        @click="$emit('pay-again', record)"
      >Pay again</button>
    </li>
  </ul>
</template>

<style scoped>
.empty-activity { padding: 2rem 0; margin: 0; font-size: .92rem; text-align: center; }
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
  gap: .85rem;
  width: 100%;
  padding: .85rem .65rem;
  box-sizing: border-box;
  text-align: left;
  background: transparent;
  border: 0;
  border-radius: .65rem;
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
  gap: .18rem;
  min-inline-size: 0;
}
.payment-title {
  font-size: .95rem;
  font-weight: 650;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.payment-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: .28rem;
  font-size: .8rem;
  color: var(--text-secondary);
}
.meta-dot { opacity: .55; }
.payment-status { font-weight: 550; }
.payment-status.status-confirmed { color: var(--text-secondary); }
.payment-status.status-pending { color: #93c5fd; }
.payment-status.status-maturing { color: #fde68a; }
.payment-status.status-unverified { color: #fca5a5; }
.payment-timestamp {
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}
.payment-amount-col {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: .45rem;
  flex: none;
}
.payment-amount {
  font-size: .96rem;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  text-align: right;
  color: var(--text-primary);
}
.payment-amount.amount-received { color: #34d399; }
.payment-amount.amount-maturing { color: #fde68a; }
.payment-amount.amount-sent { color: var(--text-primary); }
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
.direction-badge.is-maturing {
  background: rgba(251, 191, 36, 0.14);
  color: #fde68a;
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
.payment-history .private-note {
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-inline-size: 16rem;
}
.row-chevron { color: var(--text-secondary); opacity: .6; display: inline-flex; }
.payment-history .pay-again { min-block-size: 2.25rem; margin: -.15rem 0 .45rem 3.1rem; font-size: .8rem; }
</style>
