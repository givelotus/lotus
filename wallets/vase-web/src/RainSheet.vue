<script setup>
import { computed, ref, watch } from 'vue';
import { dustMargin } from '@givelotus/lotus-wallet';
import { formatGroupedExactXpi } from './display-xpi.js';
import { isPaymentCodeAddress, truncateContactAddress } from './contacts.js';
import { formatAtomsInput } from './live-amount.js';
import { parseLiveRecipient } from './live-payment.js';
import { formatXpiUsdEstimate } from './price-reference.js';
import {
  RAIN_MAX_RECIPIENTS,
  RAIN_MIN_RECIPIENTS,
  RAIN_NOTE_MAX_LENGTH,
  RAIN_PERCENT_PRESETS,
  executeLotusRain,
  pickRandomRainRecipients,
  previewLotusRain,
  resolveRainTotalAtoms,
  splitRainAtoms,
} from './rain.js';

const props = defineProps({
  open: { type: Boolean, default: false },
  wallet: { type: Object, default: null },
  chain: { type: Object, required: true },
  spendableAtoms: { type: BigInt, default: 0n },
  contacts: { type: Array, default: () => [] },
  priceReference: { type: Object, default: null },
  senderName: { type: String, default: '' },
  senderPaymentCode: { type: String, default: '' },
  senderKeys: { type: Object, default: null },
  checkpoint: { type: String, default: '' },
  payreqServerOrigin: { type: String, default: '' },
  busy: { type: Boolean, default: false },
});

const emit = defineEmits(['close', 'complete']);

const amountMode = ref('percent');
const selectedPercent = ref(5);
const exactUnit = ref('XPI');
const exactInput = ref('');
const selectionMode = ref('random');
const randomCount = ref(5);
const selectedRecipients = ref([]);
const manualAddressInput = ref('');
const note = ref('');
const error = ref('');
const sending = ref(false);
const preview = ref(null);
const minimumPayment = ref(null);
watch(() => [props.open, props.wallet], async ([open, wallet], _, onCleanup) => {
  let current = true;
  onCleanup(() => { current = false; });
  minimumPayment.value = null;
  if (!open || !wallet) return;
  try {
    const { dustLimitAtoms } = await wallet.currentFeeRate();
    if (current) minimumPayment.value = dustLimitAtoms + dustMargin(dustLimitAtoms);
  } catch {
    if (current) error.value = 'The network fee is unavailable. Try again shortly.';
  }
}, { immediate: true });
const result = ref(null);

const availableUnits = computed(() => {
  const units = ['XPI'];
  if (props.priceReference?.avuPerXpi) units.push('AVU');
  if (props.priceReference?.usdPerXpi) units.push('USD');
  return units;
});

const resolvedTotal = computed(() => {
  try {
    const atoms = resolveRainTotalAtoms({
      mode: amountMode.value,
      percent: selectedPercent.value,
      amountInput: exactInput.value,
      unit: exactUnit.value,
      spendableAtoms: props.spendableAtoms ?? 0n,
      priceReference: props.priceReference,
    });
    return { atoms, error: '' };
  } catch (failure) {
    return { atoms: null, error: failure?.message || 'Invalid Rain amount.' };
  }
});

const splitPreview = computed(() => {
  if (!minimumPayment.value || !resolvedTotal.value.atoms || selectedRecipients.value.length === 0) {
    return { shares: null, error: '' };
  }
  try {
    const shares = splitRainAtoms(
      resolvedTotal.value.atoms,
      selectedRecipients.value.length,
      minimumPayment.value,
    );
    return { shares, error: '' };
  } catch (failure) {
    return { shares: null, error: failure?.message || 'Amount per recipient is below the current minimum payment.' };
  }
});

const perRecipientDisplay = computed(() => {
  if (!splitPreview.value.shares?.length) return '';
  const minShare = splitPreview.value.shares[splitPreview.value.shares.length - 1];
  const maxShare = splitPreview.value.shares[0];
  if (minShare === maxShare) {
    return `${formatGroupedExactXpi(minShare)} each`;
  }
  return `${formatGroupedExactXpi(minShare)} – ${formatGroupedExactXpi(maxShare)} each`;
});

const canPreview = computed(() =>
  Boolean(
    props.wallet
    && !sending.value
    && !props.busy
    && resolvedTotal.value.atoms
    && selectedRecipients.value.length >= RAIN_MIN_RECIPIENTS
    && selectedRecipients.value.length <= RAIN_MAX_RECIPIENTS
    && splitPreview.value.shares,
  ),
);

function rollRandomRecipients() {
  error.value = '';
  preview.value = null;
  const count = Math.max(
    RAIN_MIN_RECIPIENTS,
    Math.min(RAIN_MAX_RECIPIENTS, Math.trunc(Number(randomCount.value) || 1)),
  );
  randomCount.value = count;
  selectedRecipients.value = pickRandomRainRecipients(props.contacts, count);
}

function toggleContactRecipient(contact) {
  error.value = '';
  preview.value = null;
  const addr = contact.address.toLowerCase();
  const idx = selectedRecipients.value.findIndex((item) => item.address.toLowerCase() === addr);
  if (idx >= 0) {
    selectedRecipients.value = selectedRecipients.value.filter((_, i) => i !== idx);
    return;
  }
  if (selectedRecipients.value.length >= RAIN_MAX_RECIPIENTS) {
    error.value = `At most ${RAIN_MAX_RECIPIENTS} recipients can be selected.`;
    return;
  }
  selectedRecipients.value = [
    ...selectedRecipients.value,
    { address: addr, label: contact.label || '' },
  ];
}

function isContactSelected(address) {
  const normalized = address.toLowerCase();
  return selectedRecipients.value.some((item) => item.address.toLowerCase() === normalized);
}

function removeRecipient(address) {
  error.value = '';
  preview.value = null;
  const normalized = address.toLowerCase();
  selectedRecipients.value = selectedRecipients.value.filter(
    (item) => item.address.toLowerCase() !== normalized,
  );
}

function addManualRecipient() {
  error.value = '';
  preview.value = null;
  const raw = manualAddressInput.value.trim();
  if (!raw) return;
  try {
    const canonical = parseLiveRecipient(raw, props.chain);
    if (isContactSelected(canonical)) {
      error.value = 'Recipient is already in the Rain list.';
      return;
    }
    if (selectedRecipients.value.length >= RAIN_MAX_RECIPIENTS) {
      error.value = `At most ${RAIN_MAX_RECIPIENTS} recipients can be selected.`;
      return;
    }
    const existing = props.contacts.find((c) => c.address.toLowerCase() === canonical);
    selectedRecipients.value = [
      ...selectedRecipients.value,
      { address: canonical, label: existing?.label || '' },
    ];
    manualAddressInput.value = '';
  } catch (failure) {
    error.value = failure?.message || 'Enter a valid Lotus address or Payment Code.';
  }
}

async function preparePreview() {
  if (!canPreview.value) return;
  error.value = '';
  sending.value = true;
  try {
    preview.value = await previewLotusRain({
      wallet: props.wallet,
      chain: props.chain,
      recipients: selectedRecipients.value,
      totalAtoms: resolvedTotal.value.atoms,
    });
  } catch (failure) {
    error.value = failure?.message || 'Could not build Lotus Rain transaction.';
  } finally {
    sending.value = false;
  }
}

async function confirmAndSend() {
  if (!preview.value || sending.value) return;
  error.value = '';
  sending.value = true;
  try {
    const outcome = await executeLotusRain({
      wallet: props.wallet,
      chain: props.chain,
      recipients: selectedRecipients.value,
      totalAtoms: preview.value.totalAtoms,
      note: note.value,
      senderName: props.senderName,
      senderPaymentCode: props.senderPaymentCode,
      senderKeys: props.senderKeys,
      checkpoint: props.checkpoint,
      payreqServerOrigin: props.payreqServerOrigin || undefined,
    });
    result.value = outcome;
    preview.value = null;
    emit('complete', outcome);
  } catch (failure) {
    error.value = failure?.message || 'Lotus Rain broadcast failed.';
  } finally {
    sending.value = false;
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) return;
    error.value = '';
    preview.value = null;
    result.value = null;
    manualAddressInput.value = '';
    if (selectionMode.value === 'random' && props.contacts.length > 0 && selectedRecipients.value.length === 0) {
      rollRandomRecipients();
    }
  },
);
</script>

<template>
  <div
    v-if="open"
    class="inbox-drawer-backdrop"
    role="dialog"
    aria-modal="true"
    aria-labelledby="rain-sheet-title"
    data-testid="rain-sheet"
    @click.self="emit('close')"
  >
    <div class="rain-sheet-card">
      <header class="rain-sheet-header">
        <div>
          <h2 id="rain-sheet-title">Lotus Rain</h2>
          <p class="small muted">Send one atomic multi-output splash to your contacts.</p>
        </div>
        <button type="button" class="icon-action-btn" aria-label="Close Lotus Rain" @click="emit('close')">✕</button>
      </header>

      <div v-if="result" class="rain-result" data-testid="rain-result">
        <p class="rain-result-headline">
          Rained {{ formatGroupedExactXpi(result.totalAtoms) }} to {{ result.recipientCount }}
          {{ result.recipientCount === 1 ? 'recipient' : 'recipients' }}
          <template v-if="result.paymentCodeCount > 0">
            ({{ result.notifiedCount }} notified)
          </template>
        </p>
        <p class="small muted">
          Fee: {{ formatGroupedExactXpi(result.feeAtoms) }} · TxID:
          <code>{{ result.txid.slice(0, 14) }}…{{ result.txid.slice(-8) }}</code>
        </p>
        <p v-if="result.failedNotifications.length > 0" class="small muted">
          {{ result.failedNotifications.length }} private inbox notification(s) could not be delivered, but the on-chain transaction succeeded.
        </p>
        <div class="rain-sheet-actions">
          <button type="button" @click="emit('close')">Done</button>
        </div>
      </div>

      <template v-else-if="preview">
        <div class="rain-review" data-testid="rain-review">
          <h3>Review Lotus Rain</h3>
          <dl class="rain-review-dl">
            <div>
              <dt>Recipients</dt>
              <dd>{{ preview.recipients.length }} ({{ preview.outputCount }} outputs)</dd>
            </div>
            <div>
              <dt>Total Rain</dt>
              <dd>{{ formatGroupedExactXpi(preview.totalAtoms) }}</dd>
            </div>
            <div>
              <dt>Network fee</dt>
              <dd>{{ formatGroupedExactXpi(preview.feeAtoms) }}</dd>
            </div>
            <div>
              <dt>Total spend</dt>
              <dd>
                <strong>{{ formatGroupedExactXpi(preview.totalWithFeeAtoms) }}</strong>
                <span v-if="priceReference" class="small muted">
                  (≈ {{ formatXpiUsdEstimate(preview.totalWithFeeAtoms, priceReference.usdPerXpi) }} USD)
                </span>
              </dd>
            </div>
            <div v-if="note.trim()">
              <dt>Private note</dt>
              <dd>{{ note.trim() }}</dd>
            </div>
          </dl>
          <p v-if="error" role="alert" class="error small">{{ error }}</p>
          <div class="rain-sheet-actions">
            <button type="button" class="secondary" :disabled="sending" @click="preview = null">Back</button>
            <button type="button" :disabled="sending" data-testid="rain-confirm-btn" @click="confirmAndSend">
              {{ sending ? 'Broadcasting…' : 'Confirm & Rain' }}
            </button>
          </div>
        </div>
      </template>

      <template v-else>
        <div class="rain-section">
          <div class="rain-mode-tabs ledger-direction-pills" role="group" aria-label="Rain amount mode">
            <button
              type="button"
              class="ledger-pill"
              :class="{ active: amountMode === 'percent' }"
              :aria-pressed="amountMode === 'percent'"
              @click="amountMode = 'percent'"
            >% of Balance</button>
            <button
              type="button"
              class="ledger-pill"
              :class="{ active: amountMode === 'exact' }"
              :aria-pressed="amountMode === 'exact'"
              @click="amountMode = 'exact'"
            >Exact Amount</button>
          </div>

          <div v-if="amountMode === 'percent'" class="rain-percent-grid">
            <button
              v-for="pct in RAIN_PERCENT_PRESETS"
              :key="pct"
              type="button"
              class="ledger-pill"
              :class="{ active: selectedPercent === pct }"
              :aria-pressed="selectedPercent === pct"
              @click="selectedPercent = pct"
            >{{ pct }}%</button>
          </div>

          <div v-else class="rain-exact-row">
            <input
              v-model="exactInput"
              type="text"
              inputmode="decimal"
              class="rain-input"
              :placeholder="`Amount in ${exactUnit}`"
              aria-label="Exact Rain amount"
            >
            <select v-model="exactUnit" class="rain-unit-select" aria-label="Rain amount unit">
              <option v-for="unit in availableUnits" :key="unit" :value="unit">{{ unit }}</option>
            </select>
          </div>

          <p v-if="resolvedTotal.atoms" class="small muted">
            Total: <strong>{{ formatGroupedExactXpi(resolvedTotal.atoms) }}</strong>
            <template v-if="perRecipientDisplay"> · {{ perRecipientDisplay }}</template>
          </p>
          <p v-else-if="resolvedTotal.error" class="small error">{{ resolvedTotal.error }}</p>
          <p v-if="splitPreview.error" class="small error">{{ splitPreview.error }}</p>
        </div>

        <div class="rain-section">
          <div class="rain-recipients-header">
            <div class="rain-mode-tabs ledger-direction-pills" role="group" aria-label="Recipient selection mode">
              <button
                type="button"
                class="ledger-pill"
                :class="{ active: selectionMode === 'random' }"
                :aria-pressed="selectionMode === 'random'"
                @click="selectionMode = 'random'"
              >Random Contacts</button>
              <button
                type="button"
                class="ledger-pill"
                :class="{ active: selectionMode === 'manual' }"
                :aria-pressed="selectionMode === 'manual'"
                @click="selectionMode = 'manual'"
              >Pick Manually</button>
            </div>
            <div v-if="selectionMode === 'random'" class="rain-random-controls">
              <label class="small" for="rain-random-count">Count</label>
              <input
                id="rain-random-count"
                v-model.number="randomCount"
                type="number"
                :min="RAIN_MIN_RECIPIENTS"
                :max="RAIN_MAX_RECIPIENTS"
                class="rain-count-input"
              >
              <button
                type="button"
                class="secondary"
                :disabled="contacts.length === 0"
                data-testid="rain-shuffle-btn"
                @click="rollRandomRecipients"
              >Shuffle</button>
            </div>
          </div>

          <div v-if="selectionMode === 'manual' && contacts.length > 0" class="rain-contact-picker">
            <button
              v-for="contact in contacts"
              :key="contact.address"
              type="button"
              class="rain-contact-chip"
              :class="{ selected: isContactSelected(contact.address) }"
              @click="toggleContactRecipient(contact)"
            >
              <span>{{ contact.label || truncateContactAddress(contact.address) }}</span>
              <span class="small muted">{{ isPaymentCodeAddress(contact.address) ? 'PC' : 'Addr' }}</span>
            </button>
          </div>

          <div class="rain-manual-add">
            <input
              v-model="manualAddressInput"
              type="text"
              class="rain-input"
              placeholder="Add Lotus address or Payment Code…"
              aria-label="Add recipient address or Payment Code"
              @keydown.enter.prevent="addManualRecipient"
            >
            <button type="button" class="secondary" @click="addManualRecipient">Add</button>
          </div>

          <ul v-if="selectedRecipients.length > 0" class="rain-selected-list" aria-label="Selected Rain recipients">
            <li v-for="recipient in selectedRecipients" :key="recipient.address" class="rain-selected-item">
              <span>{{ recipient.label || truncateContactAddress(recipient.address) }}</span>
              <button
                type="button"
                class="text-button small"
                :aria-label="`Remove ${recipient.label || recipient.address}`"
                @click="removeRecipient(recipient.address)"
              >Remove</button>
            </li>
          </ul>
          <p v-else class="small muted">No recipients selected yet.</p>
        </div>

        <div class="rain-section">
          <label for="rain-note-input" class="small">Optional private message (sent E2E to Payment Code recipients)</label>
          <input
            id="rain-note-input"
            v-model="note"
            type="text"
            class="rain-input"
            :maxlength="RAIN_NOTE_MAX_LENGTH"
            placeholder="Happy Lotus Rain!"
          >
        </div>

        <p v-if="error" role="alert" class="error small">{{ error }}</p>

        <div class="rain-sheet-actions">
          <button type="button" class="secondary" @click="emit('close')">Cancel</button>
          <button
            type="button"
            :disabled="!canPreview"
            data-testid="rain-preview-btn"
            @click="preparePreview"
          >{{ sending ? 'Calculating…' : 'Review Rain' }}</button>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.rain-sheet-card {
  width: min(100%, 540px);
  max-height: 90vh;
  overflow-y: auto;
  background: var(--surface, #141820);
  border: 1px solid var(--border, rgba(255, 255, 255, 0.12));
  border-radius: 16px;
  padding: 1.25rem;
  display: grid;
  gap: 1rem;
}
.rain-sheet-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
}
.rain-sheet-header h2,
.rain-sheet-header p {
  margin: 0;
}
.rain-section {
  display: grid;
  gap: 0.6rem;
}
.rain-mode-tabs {
  justify-self: start;
}
.rain-percent-grid,
.rain-random-controls,
.rain-exact-row,
.rain-manual-add,
.rain-sheet-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  align-items: center;
}
.rain-recipients-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 0.5rem;
  align-items: center;
}
.rain-input {
  flex: 1 1 200px;
  min-width: 0;
}
.rain-count-input {
  width: 72px;
}
.rain-contact-picker {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  max-height: 140px;
  overflow-y: auto;
}
.rain-contact-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  padding: 0.3rem 0.65rem;
  border-radius: 999px;
  font-size: 0.85rem;
}
.rain-contact-chip.selected {
  outline: 2px solid var(--accent, #22c55e);
}
.rain-selected-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: grid;
  gap: 0.35rem;
  max-height: 150px;
  overflow-y: auto;
}
.rain-selected-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
  padding: 0.35rem 0.6rem;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.04);
}
.rain-review-dl {
  display: grid;
  gap: 0.5rem;
  margin: 0;
}
.rain-review-dl > div {
  display: flex;
  justify-content: space-between;
  gap: 1rem;
}
.rain-review-dl dt {
  opacity: 0.7;
}
.rain-review-dl dd {
  margin: 0;
  text-align: right;
}
.rain-result-headline {
  font-weight: 600;
  margin: 0;
}
</style>
