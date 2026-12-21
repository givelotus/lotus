<script setup>
import { computed, ref, watch } from 'vue';
import { UiSelect } from '@givelotus/ui';
import { dustMargin } from '@givelotus/lotus-wallet';
import { formatGroupedExactXpi } from './display-xpi.js';
import { isPaymentCodeAddress, truncateContactAddress } from './contacts.js';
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
  formatTxid: { type: Function, default: (txid) => txid },
});

const emit = defineEmits(['close', 'complete', 'working']);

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
// Lets the wallet hold back anything that would reload the page meanwhile.
watch(sending, value => emit('working', value));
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

const noSpendableBalance = computed(() => props.spendableAtoms === 0n);
const amountError = computed(() => {
  if (amountMode.value === 'percent') {
    return !noSpendableBalance.value && !resolvedTotal.value.atoms
      ? 'Choose a larger percentage or enter an exact amount.'
      : '';
  }
  return exactInput.value.trim() ? resolvedTotal.value.error : '';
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
    error.value = failure?.message || 'Could not prepare the payment.';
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
    error.value = failure?.message || 'Could not send the payment.';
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
    class="rain-sheet-backdrop"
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
          <p class="small muted">Share one amount of XPI among several recipients.</p>
        </div>
        <button type="button" class="rain-close secondary" aria-label="Close Lotus Rain" @click="emit('close')">×</button>
      </header>

      <div class="rain-sheet-body">
        <div v-if="result" class="rain-result" data-testid="rain-result">
          <p class="rain-result-headline">
            Sent {{ formatGroupedExactXpi(result.totalAtoms) }} to {{ result.recipientCount }}
            {{ result.recipientCount === 1 ? 'recipient' : 'recipients' }}
            <template v-if="result.paymentCodeCount > 0">
              ({{ result.notifiedCount }} notified)
            </template>
          </p>
          <p class="small muted">
            Fee {{ formatGroupedExactXpi(result.feeAtoms) }} · Payment ID
            <code>{{ props.formatTxid(result.txid).slice(0, 14) }}…{{ props.formatTxid(result.txid).slice(-8) }}</code>
          </p>
          <p v-if="result.failedNotifications.length > 0" class="small muted">
            The payment went through. A private message could not be delivered to {{ result.failedNotifications.length }}
            {{ result.failedNotifications.length === 1 ? 'recipient' : 'recipients' }}.
          </p>
        </div>

        <template v-else-if="preview">
          <div class="rain-review" data-testid="rain-review">
            <h3>Review Lotus Rain</h3>
            <dl class="rain-review-dl">
              <div>
                <dt>Recipients</dt>
                <dd>{{ preview.recipients.length }}</dd>
              </div>
              <div>
                <dt>Amount to send</dt>
                <dd>{{ formatGroupedExactXpi(preview.totalAtoms) }}</dd>
              </div>
              <div>
                <dt>Network fee</dt>
                <dd>{{ formatGroupedExactXpi(preview.feeAtoms) }}</dd>
              </div>
              <div>
                <dt>Total with fee</dt>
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
              >Percent of balance</button>
              <button
                type="button"
                class="ledger-pill"
                :class="{ active: amountMode === 'exact' }"
                :aria-pressed="amountMode === 'exact'"
                @click="amountMode = 'exact'"
              >Exact amount</button>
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
              <UiSelect
                v-model="exactUnit"
                class="rain-unit-select"
                aria-label="Rain amount unit"
                :options="availableUnits.map((unit) => ({ value: unit, label: unit }))"
              />
            </div>

            <p v-if="resolvedTotal.atoms" class="small muted">
              Total: <strong>{{ formatGroupedExactXpi(resolvedTotal.atoms) }}</strong>
              <template v-if="perRecipientDisplay"> · {{ perRecipientDisplay }}</template>
            </p>
            <p v-if="noSpendableBalance" class="small muted" role="status">Add XPI to your wallet before sending Rain.</p>
            <p v-if="amountError" class="small error">{{ amountError }}</p>
            <p v-if="splitPreview.error" class="small error">{{ splitPreview.error }}</p>
          </div>

          <div class="rain-section">
            <div v-if="contacts.length > 0" class="rain-mode-tabs ledger-direction-pills" role="group" aria-label="Recipient selection mode">
              <button
                type="button"
                class="ledger-pill"
                :class="{ active: selectionMode === 'random' }"
                :aria-pressed="selectionMode === 'random'"
                @click="selectionMode = 'random'"
              >Random contacts</button>
              <button
                type="button"
                class="ledger-pill"
                :class="{ active: selectionMode === 'manual' }"
                :aria-pressed="selectionMode === 'manual'"
                @click="selectionMode = 'manual'"
              >Pick contacts</button>
            </div>

            <div v-if="contacts.length > 0 && selectionMode === 'random'" class="rain-random-controls">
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
                data-testid="rain-shuffle-btn"
                @click="rollRandomRecipients"
              >Shuffle</button>
            </div>
            <p v-if="contacts.length === 0 && selectedRecipients.length === 0" class="small muted">
              No saved contacts yet. Add a recipient below.
            </p>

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
                <span class="small muted">{{ isPaymentCodeAddress(contact.address) ? 'Payment Code' : 'Address' }}</span>
              </button>
            </div>

            <div class="rain-manual-add">
              <input
                v-model="manualAddressInput"
                type="text"
                class="rain-input"
                placeholder="Address or code"
                aria-label="Recipient address or Payment Code"
                @keydown.enter.prevent="addManualRecipient"
              >
              <button type="button" class="secondary" :disabled="!manualAddressInput.trim()" @click="addManualRecipient">Add</button>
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
            <p v-else-if="contacts.length > 0" class="small muted">No recipients selected yet.</p>
          </div>

          <div class="rain-section">
            <label for="rain-note-input" class="small">Private message (optional)</label>
            <p id="rain-note-help" class="small muted">Only recipients added with a Payment Code receive this message.</p>
            <input
              id="rain-note-input"
              v-model="note"
              type="text"
              :maxlength="RAIN_NOTE_MAX_LENGTH"
              aria-describedby="rain-note-help"
            >
          </div>

          <p v-if="error" role="alert" class="error small">{{ error }}</p>
        </template>
      </div>

      <footer class="rain-sheet-actions">
        <button v-if="result" type="button" @click="emit('close')">Done</button>
        <template v-else-if="preview">
          <button type="button" class="secondary" :disabled="sending" @click="preview = null">Back</button>
          <button type="button" :disabled="sending" data-testid="rain-confirm-btn" @click="confirmAndSend">
            {{ sending ? 'Sending…' : 'Confirm and send' }}
          </button>
        </template>
        <template v-else>
          <button type="button" class="secondary" @click="emit('close')">Cancel</button>
          <button
            type="button"
            :disabled="!canPreview"
            data-testid="rain-preview-btn"
            @click="preparePreview"
          >{{ sending ? 'Calculating…' : 'Review Rain' }}</button>
        </template>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.rain-sheet-backdrop {
  position: fixed;
  inset: 0;
  z-index: 900;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: max(.6rem, env(safe-area-inset-top))
    max(.6rem, env(safe-area-inset-right))
    max(.6rem, env(safe-area-inset-bottom))
    max(.6rem, env(safe-area-inset-left));
  background: rgba(6, 8, 12, 0.62);
}
.rain-sheet-card {
  width: min(100%, 540px);
  max-height: 100%;
  min-width: 0;
  overflow: hidden;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: 16px;
  box-shadow: var(--shadow-card);
  padding: clamp(.85rem, 3vw, 1.25rem);
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  gap: 1rem;
}
.rain-sheet-body {
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: grid;
  align-content: start;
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
.rain-close.secondary {
  display: grid;
  place-items: center;
  flex: 0 0 44px;
  width: 44px;
  height: 44px;
  padding: 0;
  font-size: 1.25rem;
  line-height: 1;
}
.rain-section {
  display: grid;
  min-width: 0;
  gap: .55rem;
}
.rain-section p,
.rain-section label {
  margin: 0;
}
.rain-mode-tabs {
  justify-self: start;
  max-width: 100%;
  flex-wrap: wrap;
}
.rain-percent-grid,
.rain-random-controls,
.rain-sheet-actions {
  display: flex;
  flex-wrap: wrap;
  gap: .5rem;
  align-items: center;
}
.rain-sheet-actions {
  justify-content: flex-end;
}
.rain-exact-row,
.rain-manual-add {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: .5rem;
}
.rain-input {
  min-width: 0;
}
.rain-random-controls input.rain-count-input {
  width: 4.5rem;
}
.rain-unit-select {
  min-width: 4.75rem;
  min-height: 44px;
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  padding: 0 .6rem;
  background: var(--bg-input);
  color: var(--text-primary);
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
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  gap: .35rem;
  padding: .3rem .65rem;
  border-radius: 999px;
  font-size: .85rem;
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
.rain-selected-item > span {
  min-width: 0;
  overflow-wrap: anywhere;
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
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
  text-align: right;
}
.rain-result-headline {
  font-weight: 600;
  margin: 0;
}
</style>
