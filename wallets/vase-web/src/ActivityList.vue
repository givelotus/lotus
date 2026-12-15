<script setup>
import { activityCopy } from './coin-expiry.js';
import { computed, ref } from 'vue';
import { formatGroupedExactXpi, formatWholeXpi } from './display-xpi.js';
import { resolveHistoryRowDisplay } from './history-row.js';
import { formatMaturingStatus } from './immature-balance.js';
import {
  ANNOTATION_PRESET_TAGS,
  NOTE_MAX_LENGTH,
  TAG_MAX_LENGTH,
  buildTransactionsCsv,
  downloadTransactionsCsv,
  getAllPaymentAnnotations,
  savePaymentAnnotation,
} from './notes.js';
import { formatPaymentTimestamp, paymentTimestampMs } from './payment-time.js';

const props = defineProps({
  records: { type: Array, required: true },
  exportRecords: { type: Array, default: null },
  tipHeight: { type: Number, default: null },
  disabled: Boolean,
  unresolvedPayment: String,
  contacts: { type: Object, default: () => ({}) },
  notes: { type: Object, default: () => ({}) },
  annotations: { type: Object, default: () => ({}) },
  checkpoint: { type: String, default: 'default' },
  oracleRate: { type: Object, default: null },
  showExport: { type: Boolean, default: true },
  allowAnnotate: { type: Boolean, default: true },
});
const emit = defineEmits(['open', 'pay-again', 'update-annotation', 'export-csv']);

const statuses = {
  pending: 'Pending', unconfirmed: 'Unconfirmed', frozen: 'Frozen', confirmed: 'Confirmed', simulated: 'Practice',
};

const storageRevision = ref(0);
const editingTxid = ref('');
const draftNote = ref('');
const draftTag = ref('');
const exportStatus = ref('');

const storedAnnotations = computed(() => {
  void storageRevision.value;
  return getAllPaymentAnnotations(props.checkpoint);
});

function annotationFor(txid) {
  if (!txid) return { note: '', tag: '' };
  const key = txid.toLowerCase();
  const propAnn = props.annotations?.[txid] ?? props.annotations?.[key];
  const storedAnn = storedAnnotations.value[key];
  const propNote = props.notes?.[txid] ?? props.notes?.[key] ?? '';
  return {
    note: propAnn?.note ?? storedAnn?.note ?? propNote ?? '',
    tag: propAnn?.tag ?? storedAnn?.tag ?? '',
    referenceAvuPerXpi: propAnn?.referenceAvuPerXpi ?? storedAnn?.referenceAvuPerXpi ?? null,
    referenceAvuPerUsd: propAnn?.referenceAvuPerUsd ?? storedAnn?.referenceAvuPerUsd ?? null,
    referenceUsdPerXpi: propAnn?.referenceUsdPerXpi ?? storedAnn?.referenceUsdPerXpi ?? null,
  };
}

const mergedAnnotations = computed(() => {
  const merged = { ...storedAnnotations.value };
  for (const record of props.records) {
    const key = record.txid?.toLowerCase();
    if (!key) continue;
    const ann = annotationFor(record.txid);
    if (ann.note || ann.tag || ann.referenceAvuPerXpi || ann.referenceAvuPerUsd || ann.referenceUsdPerXpi) {
      merged[key] = ann;
    }
  }
  return merged;
});

function openAnnotationEditor(record) {
  const existing = annotationFor(record.txid);
  editingTxid.value = record.txid;
  draftNote.value = existing.note;
  draftTag.value = existing.tag;
}

function cancelAnnotationEditor() {
  editingTxid.value = '';
  draftNote.value = '';
  draftTag.value = '';
}

function togglePresetTag(tag) {
  draftTag.value = draftTag.value === tag ? '' : tag;
}

function submitAnnotation(record) {
  const existing = annotationFor(record.txid);
  const next = {
    note: draftNote.value,
    tag: draftTag.value,
    referenceAvuPerXpi: existing.referenceAvuPerXpi ?? null,
    referenceAvuPerUsd: existing.referenceAvuPerUsd ?? null,
    referenceUsdPerXpi: existing.referenceUsdPerXpi ?? null,
  };
  savePaymentAnnotation(props.checkpoint, record.txid, next);
  storageRevision.value += 1;
  emit('update-annotation', { txid: record.txid, ...next });
  cancelAnnotationEditor();
}

function onExportCsv() {
  const rows = props.exportRecords ?? props.records;
  if (!rows.length) return;
  const csv = buildTransactionsCsv(rows, {
    annotations: mergedAnnotations.value,
    notes: props.notes,
    contacts: props.contacts,
    oracleRate: props.oracleRate,
  });
  const downloaded = downloadTransactionsCsv(csv);
  exportStatus.value = downloaded ? `Exported ${rows.length} rows to CSV.` : 'CSV ready.';
  emit('export-csv', { csv, count: rows.length, downloaded });
}

function monogram(name) {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase();
}

function rowDisplay(record) {
  return resolveHistoryRowDisplay(record, {
    contacts: props.contacts,
    note: annotationFor(record.txid).note,
  });
}

function statusLabel(record) {
  if (record.txid === props.unresolvedPayment) return 'Submission unverified';
  if (record.maturing) return formatMaturingStatus(record, props.tipHeight);
  return statuses[record.txStatus ?? record.state] ?? 'Confirmed';
}

function statusClass(record) {
  if (record.txid === props.unresolvedPayment) return 'status-unverified';
  if (record.maturing) return 'status-maturing';
  if (record.state === 'pending') return 'status-pending';
  return 'status-confirmed';
}

function formattedTime(record) {
  return formatPaymentTimestamp(paymentTimestampMs(record));
}

function signedAmount(record) {
  // A refresh moves nothing out of the wallet; what it cost is the fee.
  if (record.purpose === 'coin-renewal') return `\u2212${formatWholeXpi(record.fee ?? 0n)}`;
  const sign = record.direction === 'sent' ? '\u2212' : '+';
  return `${sign}${formatWholeXpi(record.value)}`;
}

defineExpose({ exportCsv: onExportCsv });
</script>

<template>
  <p v-if="!records.length" class="muted empty-activity">No payments yet.</p>
  <div v-else class="activity-wrapper">
    <div v-if="showExport" class="activity-toolbar">
      <span v-if="exportStatus" role="status" class="export-status">{{ exportStatus }}</span>
      <button
        type="button"
        class="text-button export-csv-btn"
        data-testid="export-tax-csv"
        :disabled="disabled"
        @click="onExportCsv"
      >Export Tax CSV</button>
    </div>

    <ul class="payment-history ledger-list">
      <li v-for="record in records" :key="record.txid" class="ledger-row">
        <div class="ledger-row-main">
          <button type="button" class="payment-card" :disabled="disabled" @click="$emit('open', record.txid)">
            <span v-if="rowDisplay(record).avatarName" class="contact-avatar" aria-hidden="true">{{ monogram(rowDisplay(record).avatarName) }}</span>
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
              <span class="payment-title-row">
                <span v-if="rowDisplay(record).directionPrefix" class="direction-prefix">{{ rowDisplay(record).directionPrefix }}</span>
                <strong class="payment-title" data-testid="history-row-title">{{ rowDisplay(record).title }}</strong>
                <span v-if="rowDisplay(record).secondaryHandle" class="payment-handle" data-testid="history-row-handle">{{ rowDisplay(record).secondaryHandle }}</span>
              </span>
              <span v-if="rowDisplay(record).memo" class="private-note" data-testid="history-row-memo">{{ rowDisplay(record).memo }}</span>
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
                <span v-if="annotationFor(record.txid).tag" class="private-tag" data-testid="tx-tag-badge">{{ annotationFor(record.txid).tag }}</span>
                <template v-if="rowDisplay(record).secondaryAddress">
                  <span class="meta-dot" aria-hidden="true">·</span>
                  <span
                    class="payment-secondary-address"
                    :title="rowDisplay(record).fullAddress"
                    data-testid="history-row-address"
                  >{{ rowDisplay(record).secondaryAddress }}</span>
                </template>
              </span>
            </span>

            <span class="payment-amount-col">
              <strong
                class="payment-amount"
                :class="record.direction === 'sent' ? 'amount-sent' : record.maturing ? 'amount-maturing' : 'amount-received'"
                :title="formatGroupedExactXpi(record.purpose === 'coin-renewal' ? (record.fee ?? 0n) : record.value)"
              >{{ signedAmount(record) }}</strong>
            </span>
          </button>

          <button
            v-if="allowAnnotate"
            type="button"
            class="annotate-btn"
            :class="{ 'annotate-btn--has-note': Boolean(annotationFor(record.txid).note || annotationFor(record.txid).tag), 'annotate-btn--active': editingTxid === record.txid }"
            data-testid="tx-annotate-btn"
            :aria-label="annotationFor(record.txid).note || annotationFor(record.txid).tag ? 'Edit note / tag' : 'Add note / tag'"
            :title="annotationFor(record.txid).note || annotationFor(record.txid).tag ? 'Edit note / tag' : 'Add note / tag'"
            :disabled="disabled"
            @click="editingTxid === record.txid ? cancelAnnotationEditor() : openAnnotationEditor(record)"
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/>
              <line x1="7" y1="7" x2="7.01" y2="7"/>
            </svg>
          </button>

          <button
            type="button"
            class="row-chevron-btn"
            aria-label="View payment details"
            tabindex="-1"
            :disabled="disabled"
            @click="$emit('open', record.txid)"
          >
            <span class="row-chevron" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg>
            </span>
          </button>
        </div>

        <div
          v-if="record.direction === 'sent' && record.recipient && !record.purpose && record.valueKind !== 'net-wallet-debit'"
          class="row-actions"
        >
          <button
            type="button"
            class="text-button pay-again"
            :disabled="disabled"
            @click="$emit('pay-again', record)"
          >Pay again</button>
        </div>

        <form
          v-if="allowAnnotate && editingTxid === record.txid"
          class="annotation-editor"
          data-testid="tx-annotation-editor"
          @submit.prevent="submitAnnotation(record)"
        >
          <div class="tag-chips" role="group" aria-label="Preset tags">
            <button
              v-for="preset in ANNOTATION_PRESET_TAGS"
              :key="preset"
              type="button"
              class="tag-chip"
              :class="{ 'tag-chip--active': draftTag === preset }"
              :disabled="disabled"
              @click="togglePresetTag(preset)"
            >{{ preset }}</button>
          </div>
          <div class="annotation-fields">
            <input
              v-model="draftTag"
              type="text"
              class="annotation-input"
              :maxlength="TAG_MAX_LENGTH"
              placeholder="Custom tag (optional)"
              aria-label="Private transaction tag"
              :disabled="disabled"
            >
            <input
              v-model="draftNote"
              type="text"
              class="annotation-input"
              :maxlength="NOTE_MAX_LENGTH"
              placeholder="Private note (kept locally on this device)"
              aria-label="Private transaction note"
              :disabled="disabled"
            >
          </div>
          <div class="annotation-actions">
            <button type="submit" class="annotation-save-btn" :disabled="disabled">Save</button>
            <button type="button" class="text-button" :disabled="disabled" @click="cancelAnnotationEditor">Cancel</button>
          </div>
        </form>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.empty-activity { padding: 2rem 0; margin: 0; font-size: .92rem; text-align: center; }
.activity-wrapper { display: grid; gap: .35rem; }
.activity-toolbar {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: .65rem;
}
.export-status {
  font-size: .78rem;
  color: var(--text-secondary);
}
.export-csv-btn {
  font-size: .8rem;
  font-weight: 600;
}
.payment-history { display: grid; gap: 0; margin: 0; padding: 0; list-style: none; }
.payment-history li {
  min-inline-size: 0;
  border-bottom: 1px solid var(--border-subtle);
}
.payment-history li:last-child { border-bottom: 0; }
.ledger-row-main {
  display: flex;
  align-items: center;
  gap: .25rem;
  min-inline-size: 0;
  border-radius: .65rem;
  transition: background-color 140ms ease;
}
.ledger-row-main:hover {
  background: rgba(255, 255, 255, 0.045);
}
.payment-history .payment-card {
  display: grid;
  grid-template-columns: 2.25rem minmax(0, 1fr) auto;
  align-items: center;
  gap: .85rem;
  flex: 1 1 0;
  min-inline-size: 0;
  width: auto;
  overflow: hidden;
  overflow-wrap: break-word;
  word-break: normal;
  padding: .85rem .35rem .85rem .65rem;
  box-sizing: border-box;
  text-align: left;
  background: transparent;
  border: 0;
  border-radius: .65rem;
  box-shadow: none;
  color: var(--text-primary);
}
.payment-history .payment-card:hover:not(:disabled) {
  background: transparent;
}
.payment-history .row-chevron-btn {
  flex: 0 0 auto;
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 32px;
  min-width: 28px;
  min-height: 32px;
  margin: 0 .35rem 0 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  box-shadow: none;
  cursor: pointer;
}
.payment-history .row-chevron-btn:hover:not(:disabled) {
  background: transparent;
  color: var(--text-primary);
  box-shadow: none;
  transform: none;
}
.payment-main {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: .18rem;
  min-inline-size: 0;
  overflow-wrap: break-word;
  word-break: normal;
}
.payment-title-row {
  display: flex;
  align-items: baseline;
  gap: .35rem;
  min-inline-size: 0;
}
.direction-prefix {
  flex: 0 0 auto;
  font-size: .78rem;
  font-weight: 500;
  color: var(--text-secondary);
}
.payment-title {
  font-size: .95rem;
  font-weight: 650;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.payment-handle {
  flex: 0 1 auto;
  font-size: .8rem;
  font-weight: 600;
  color: #f9a8d4;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.payment-secondary-address {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: .74rem;
  color: var(--text-secondary);
  opacity: .75;
  white-space: nowrap;
}
.payment-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: .28rem;
  min-inline-size: 0;
  font-size: .8rem;
  color: var(--text-secondary);
  overflow-wrap: break-word;
  word-break: normal;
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
.private-tag {
  display: inline-flex;
  align-items: center;
  padding: .05rem .42rem;
  border-radius: 999px;
  font-size: .72rem;
  font-weight: 650;
  background: rgba(232, 93, 153, 0.16);
  color: #f9a8d4;
}
.payment-history .private-note {
  font-size: .84rem;
  color: #e2e8f0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.row-chevron { color: var(--text-secondary); opacity: .6; display: inline-flex; }
.row-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: .75rem;
  margin: -.15rem 0 .45rem 3.1rem;
}
.payment-history .pay-again {
  min-block-size: 2rem;
  margin: 0;
  font-size: .8rem;
}
.payment-history .annotate-btn {
  flex: 0 0 auto;
  display: inline-grid;
  place-items: center;
  width: 32px;
  height: 32px;
  min-width: 32px;
  min-height: 32px;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: .5rem;
  background: transparent;
  color: var(--text-secondary);
  box-shadow: none;
  cursor: pointer;
  opacity: .72;
  transition: opacity 140ms ease, color 140ms ease, background-color 140ms ease;
}
.payment-history .annotate-btn:hover:not(:disabled) {
  opacity: 1;
  color: var(--text-primary);
  background: rgba(255, 255, 255, 0.07);
  box-shadow: none;
  transform: none;
}
.payment-history .annotate-btn--has-note,
.payment-history .annotate-btn--active {
  opacity: 1;
  color: #f9a8d4;
  background: rgba(232, 93, 153, 0.14);
}
.annotation-editor {
  display: grid;
  gap: .45rem;
  margin: 0 .65rem .65rem 3.1rem;
  padding: .6rem .7rem;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid var(--border-subtle);
}
.tag-chips {
  display: flex;
  flex-wrap: wrap;
  gap: .3rem;
}
.tag-chip {
  padding: .18rem .55rem;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: rgba(255, 255, 255, 0.04);
  color: var(--text-secondary);
  font-size: .75rem;
  font-weight: 600;
  box-shadow: none;
}
.tag-chip--active {
  background: rgba(232, 93, 153, 0.22);
  border-color: rgba(232, 93, 153, 0.5);
  color: #fff;
}
.annotation-fields {
  display: grid;
  gap: .35rem;
}
.annotation-input {
  width: 100%;
  box-sizing: border-box;
  font-size: .85rem;
}
.annotation-actions {
  display: flex;
  align-items: center;
  gap: .5rem;
}
.annotation-save-btn {
  padding: .3rem .75rem;
  border-radius: 8px;
  border: 1px solid rgba(232, 93, 153, 0.45);
  background: rgba(232, 93, 153, 0.2);
  color: #fff;
  font-size: .8rem;
  font-weight: 650;
}
@media (max-width: 440px) {
  .ledger-row-main {
    align-items: flex-start;
    gap: .15rem;
  }
  .payment-history .payment-card {
    grid-template-columns: 2rem minmax(0, 1fr);
    grid-template-rows: auto auto;
    column-gap: .6rem;
    row-gap: .22rem;
    align-items: start;
    padding: .75rem .25rem .75rem .35rem;
  }
  .direction-badge,
  .payment-history .contact-avatar {
    width: 2rem;
    height: 2rem;
    grid-row: 1 / span 2;
    align-self: center;
  }
  .payment-main {
    grid-column: 2;
    grid-row: 1;
  }
  .payment-amount-col {
    grid-column: 2;
    grid-row: 2;
    justify-content: flex-start;
    min-inline-size: 0;
  }
  .payment-amount {
    font-size: .9rem;
    text-align: left;
  }
  .payment-history .annotate-btn,
  .payment-history .row-chevron-btn {
    margin-top: .6rem;
  }
  .payment-history .row-chevron-btn {
    width: 24px;
    min-width: 24px;
    margin-right: .15rem;
  }
  .row-actions,
  .annotation-editor {
    margin-left: 2.6rem;
  }
}
</style>
