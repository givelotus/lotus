<script setup>
import QRCode from 'qrcode';
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import CompactAddress from './CompactAddress.vue';
import SegmentedToggle from './SegmentedToggle.vue';
import { createUniversalPaymentLink, splitBillAmount } from './request-link.js';
import { formatAtomsInput, parseLiveAmount } from './live-amount.js';
import { normalizeClearAmount } from './send-amount.js';

const props = defineProps({
  address: { type: String, default: '' },
  paymentCode: { type: String, default: '' },
  mode: { type: String, default: '' },
  label: { type: String, default: '' },
  qrLabel: { type: String, default: 'QR code for receiving Lotus XPI' },
  itemName: { type: String, default: '' },
  fullLabel: { type: String, default: '' },
  showQrByDefault: { type: Boolean, default: true },
});

const emit = defineEmits(['update:mode']);

const hasPaymentCode = computed(() => Boolean(props.paymentCode?.trim()));
const hasDirectAddress = computed(() => Boolean(props.address?.trim()));
const showToggle = computed(() => hasPaymentCode.value && hasDirectAddress.value);

const internalMode = ref(hasPaymentCode.value ? 'payment-code' : 'address');

watch(() => props.mode, (incoming) => {
  if (incoming === 'payment-code' && hasPaymentCode.value) {
    internalMode.value = 'payment-code';
  } else if (incoming === 'address' || incoming === 'standard') {
    internalMode.value = 'address';
  }
}, { immediate: true });

watch(hasPaymentCode, (available) => {
  if (!available) {
    internalMode.value = 'address';
  } else if (!props.mode) {
    internalMode.value = 'payment-code';
  }
});

const activeMode = computed(() => (
  hasPaymentCode.value && internalMode.value === 'payment-code' ? 'payment-code' : 'address'
));

const activeAddress = computed(() => (
  activeMode.value === 'payment-code' ? props.paymentCode.trim() : props.address.trim()
));

const activeItemName = computed(() => {
  if (props.itemName && !showToggle.value) return props.itemName;
  return activeMode.value === 'payment-code' ? 'payment code' : 'address';
});

const activeLabel = computed(() => {
  if (props.label && !showToggle.value) return props.label;
  return activeMode.value === 'payment-code' ? 'Reusable private payment code' : 'Receiving address';
});

const activeFullLabel = computed(() => {
  if (props.fullLabel && !showToggle.value) return props.fullLabel;
  return activeMode.value === 'payment-code' ? 'Full payment code' : 'Full receiving address';
});

const activeQrLabel = computed(() => {
  if (appliedAmount.value) return `QR code requesting ${appliedAmount.value} XPI`;
  if (!showToggle.value && props.qrLabel) return props.qrLabel;
  return activeMode.value === 'payment-code'
    ? 'QR code for your Lotus payment code'
    : 'QR code for your Lotus receiving address';
});

const qr = ref('');
const copyStatus = ref('');
const qrStatus = ref('');
const showQr = ref(props.showQrByDefault);
const showFull = ref(false);
const fullAddress = ref(null);
const amountEditorOpen = ref(false);
const requestedAmount = ref('');
const appliedAmount = ref('');
const splitPeople = ref('2');
const requestError = ref('');
const splitStatus = ref('');
const shareStatus = ref('');
const amountInput = ref(null);

const qrValue = computed(() => {
  if (!activeAddress.value) return '';
  try {
    return createUniversalPaymentLink(activeAddress.value, appliedAmount.value);
  } catch {
    return activeAddress.value;
  }
});

function selectMode(nextMode) {
  if (nextMode === activeMode.value) return;
  internalMode.value = nextMode;
  copyStatus.value = '';
  shareStatus.value = '';
  showFull.value = false;
  emit('update:mode', nextMode);
}

function updateRequestedAmount({ requireAmount = false } = {}) {
  requestError.value = '';
  shareStatus.value = '';
  const clean = normalizeClearAmount(requestedAmount.value);
  if (!clean) {
    appliedAmount.value = '';
    if (requireAmount) requestError.value = 'Enter the amount you want to request.';
    return;
  }
  try {
    appliedAmount.value = formatAtomsInput(parseLiveAmount(clean));
  } catch (error) {
    appliedAmount.value = '';
    requestError.value = error.message;
  }
}

async function openAmountEditor() {
  amountEditorOpen.value = true;
  requestError.value = '';
  await nextTick();
  amountInput.value?.focus();
}

function closeAmountEditor() {
  updateRequestedAmount();
  if (!requestError.value) {
    amountEditorOpen.value = false;
  }
}

function clearAmount() {
  requestedAmount.value = '';
  appliedAmount.value = '';
  requestError.value = '';
  splitStatus.value = '';
  shareStatus.value = '';
  amountEditorOpen.value = false;
}

function divideBill() {
  try {
    const total = normalizeClearAmount(requestedAmount.value);
    const totalAtoms = parseLiveAmount(total);
    const people = Number(splitPeople.value);
    const share = splitBillAmount(total, people);
    const remainder = totalAtoms % BigInt(people);
    requestedAmount.value = formatAtomsInput(share);
    splitStatus.value = remainder
      ? `${remainder} base unit${remainder === 1n ? '' : 's'} left for the final share.`
      : 'Even split.';
    requestError.value = '';
    updateRequestedAmount();
  } catch (error) {
    requestError.value = error.message;
    splitStatus.value = '';
  }
}

async function shareRequest() {
  if (amountEditorOpen.value) updateRequestedAmount();
  if (requestError.value || !qrValue.value) return;
  const text = appliedAmount.value
    ? `Pay me ${appliedAmount.value} XPI with Lotus Vase`
    : 'Pay me with Lotus Vase';
  try {
    if (navigator.share) {
      await navigator.share({ title: 'Lotus payment request', text, url: qrValue.value });
      shareStatus.value = 'Request shared.';
    } else {
      await navigator.clipboard.writeText(qrValue.value);
      shareStatus.value = 'Request link copied.';
    }
  } catch (error) {
    if (error.name !== 'AbortError') {
      try {
        await navigator.clipboard.writeText(qrValue.value);
        shareStatus.value = 'Request link copied.';
      } catch {
        shareStatus.value = 'Copy this link: ' + qrValue.value;
      }
    }
  }
}

watch(activeAddress, () => {
  copyStatus.value = '';
  showFull.value = false;
  showQr.value = props.showQrByDefault;
});

watch([qrValue, showQr], async ([payload, visible], _, onCleanup) => {
  let current = true;
  onCleanup(() => { current = false; });
  qrStatus.value = '';
  if (!visible || !payload) {
    qr.value = '';
    return;
  }
  try {
    const rendered = await QRCode.toDataURL(payload, { errorCorrectionLevel: 'M', width: 256, margin: 1 });
    if (current) qr.value = rendered;
  } catch {
    if (current) {
      qr.value = '';
      qrStatus.value = `QR code unavailable. You can still copy the ${activeItemName.value}.`;
    }
  }
}, { immediate: true });

const copied = ref(false);
let copiedTimer;

onBeforeUnmount(() => {
  if (copiedTimer) clearTimeout(copiedTimer);
});

async function copyAddress() {
  if (!activeAddress.value) return;
  try {
    await navigator.clipboard.writeText(activeAddress.value);
    copyStatus.value = `${activeItemName.value[0].toUpperCase()}${activeItemName.value.slice(1)} copied.`;
    copied.value = true;
    if (copiedTimer) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      copied.value = false;
    }, 1800);
  } catch {
    showFull.value = true;
    await nextTick();
    fullAddress.value?.focus();
    copyStatus.value = `Select and copy the full ${activeItemName.value}.`;
  }
}
</script>

<template>
  <section class="receive-address" aria-label="Receive Lotus XPI">
    <div v-if="showToggle" class="receive-mode-bar">
      <SegmentedToggle
        class="receive-mode-toggle"
        :model-value="activeMode"
        aria-label="Receive format"
        :options="[
          { value: 'payment-code', label: 'Payment code' },
          { value: 'address', label: 'Address' },
        ]"
        @update:model-value="selectMode"
      />
    </div>

    <div class="receive-layout">
      <div v-if="showQr" class="receive-code">
        <div class="qr-frame">
          <img v-if="qr" :src="qr" :alt="activeQrLabel" class="qr" width="192" height="192">
          <p v-else-if="qrStatus" role="status" class="small">{{ qrStatus }}</p>
          <p v-else role="status" class="small muted">Preparing QR code…</p>
        </div>

        <div class="amount-pill-row">
          <div v-if="appliedAmount" class="amount-active-chip">
            <button
              type="button"
              class="amount-chip-edit"
              @click="openAmountEditor"
            >
              Requesting {{ appliedAmount }} XPI
            </button>
            <button
              type="button"
              class="amount-chip-clear"
              aria-label="Clear requested amount"
              @click="clearAmount"
            >
              ×
            </button>
          </div>
          <button
            v-else
            type="button"
            class="amount-pill-btn"
            :aria-expanded="amountEditorOpen"
            @click="openAmountEditor"
          >
            + Set amount
          </button>
        </div>
      </div>

      <div class="address-details">
        <p class="address-label">{{ activeLabel }}</p>
        <div class="address-value" :class="{ 'is-expanded': showFull }" @click="!showFull && copyAddress()">
          <CompactAddress v-if="!showFull" :address="activeAddress" :leading-chars="10" :trailing-chars="8" />
          <textarea
            v-else
            id="receive-address"
            ref="fullAddress"
            :value="activeAddress"
            readonly
            :rows="activeAddress.length > 80 ? 4 : 2"
            :aria-label="activeFullLabel"
            @focus="$event.target.select()"
          ></textarea>
          <button
            type="button"
            class="address-copy-btn"
            :class="{ 'is-copied': copied }"
            :aria-label="`Copy ${activeItemName}`"
            :title="copied ? 'Copied' : `Copy ${activeItemName}`"
            @click.stop="copyAddress"
          >
            <svg v-if="copied" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <polyline points="20 6 9 17 4 12" />
            </svg>
            <svg v-else viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
            </svg>
          </button>
        </div>
        <p v-if="copyStatus" role="status" aria-live="polite" class="small receive-status">{{ copyStatus }}</p>

        <div class="actions">
          <button type="button" class="secondary" :disabled="!qrValue || Boolean(requestError)" @click="shareRequest">
            Share link
          </button>
          <button type="button" class="text-button" :aria-expanded="showFull" @click="showFull = !showFull">
            {{ showFull ? `Shorten ${activeItemName}` : `Show full` }}
          </button>
          <button v-if="!showQrByDefault" type="button" class="text-button" :aria-expanded="showQr" @click="showQr = !showQr">
            {{ showQr ? 'Hide QR code' : 'Show QR code' }}
          </button>
        </div>

        <p v-if="shareStatus" class="small request-feedback" role="status">{{ shareStatus }}</p>

        <div v-if="amountEditorOpen" class="amount-editor-card">
          <div class="amount-editor-header">
            <label for="request-amount-xpi">Request amount (XPI)</label>
          </div>
          <input
            id="request-amount-xpi"
            ref="amountInput"
            v-model="requestedAmount"
            inputmode="decimal"
            autocomplete="off"
            placeholder="25"
            @input="updateRequestedAmount"
            @keydown.enter.prevent="closeAmountEditor"
          >
          <div class="split-helper">
            <label for="split-people">Split ÷ people</label>
            <input id="split-people" v-model="splitPeople" type="number" min="1" max="1000" inputmode="numeric">
            <button type="button" class="secondary" @click="divideBill">Calculate share</button>
          </div>
          <p v-if="splitStatus" class="small muted request-feedback" role="status">{{ splitStatus }}</p>
          <p v-if="requestError" class="error request-feedback" role="alert">{{ requestError }}</p>
          <div class="amount-editor-footer">
            <button type="button" class="secondary" @click="closeAmountEditor">Done</button>
          </div>
        </div>

        <p v-if="activeMode === 'payment-code'" class="small muted payment-code-hint">
          Share this reusable payment code for repeat payments. Senders derive a fresh private destination for each payment automatically.
        </p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.receive-address {
  display: grid;
  gap: .95rem;
  min-inline-size: 0;
  max-inline-size: 100%;
}
.receive-mode-bar {
  display: flex;
  justify-content: center;
}
.receive-mode-toggle {
  inline-size: min(100%, 19rem);
}
.receive-layout {
  display: grid;
  gap: .95rem;
  min-inline-size: 0;
  max-inline-size: 100%;
}
.address-details {
  container: receive-address / inline-size;
  min-inline-size: 0;
  max-inline-size: 100%;
}
.receive-code {
  display: grid;
  justify-items: center;
  gap: .65rem;
  margin: 0;
  padding: .1rem 0 0;
}
.amount-pill-row {
  display: flex;
  justify-content: center;
  align-items: center;
}
.amount-pill-btn {
  display: inline-flex;
  align-items: center;
  height: 34px;
  min-height: 34px;
  min-width: 0;
  padding: 0 .85rem;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: rgba(255, 255, 255, 0.05);
  color: var(--text-label, inherit);
  font-size: .84rem;
  font-weight: 600;
  line-height: 1;
  box-shadow: none;
  cursor: pointer;
}
.amount-pill-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.1);
  border-color: var(--border-strong);
  color: var(--text-primary);
  transform: none;
  box-shadow: none;
}
.amount-active-chip {
  display: inline-flex;
  align-items: center;
  height: 34px;
  gap: .15rem;
  padding: 0 .2rem 0 .75rem;
  border-radius: 999px;
  border: 1px solid rgba(244, 114, 182, 0.55);
  background: rgba(232, 93, 153, 0.16);
  color: #fbcfe8;
}
.amount-chip-edit {
  min-height: 30px;
  min-width: 0;
  padding: .15rem .25rem .15rem 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: inherit;
  font-size: .84rem;
  font-weight: 600;
  line-height: 1.2;
  box-shadow: none;
  cursor: pointer;
}
.amount-chip-edit:hover:not(:disabled) {
  background: transparent;
  color: #ffffff;
  transform: none;
  box-shadow: none;
}
.amount-chip-clear {
  display: inline-grid;
  place-items: center;
  width: 26px;
  height: 26px;
  min-width: 26px;
  min-height: 26px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: inherit;
  font-size: 1rem;
  line-height: 1;
  box-shadow: none;
  cursor: pointer;
}
.amount-chip-clear:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.14);
  color: #ffffff;
  transform: none;
  box-shadow: none;
}
.address-value {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: .35rem;
  min-inline-size: 0;
  max-inline-size: 100%;
  min-block-size: 2.75rem;
  padding: .15rem .2rem .15rem .75rem;
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.03);
  cursor: pointer;
}
.address-value.is-expanded {
  align-items: start;
  padding: .45rem .3rem .45rem .55rem;
  cursor: default;
}
.address-copy-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  min-width: 44px;
  min-height: 44px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--text-secondary);
  box-shadow: none;
  flex-shrink: 0;
  transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
}
.address-copy-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.08);
  border-color: var(--border-subtle);
  color: var(--text-primary);
  transform: none;
  box-shadow: none;
}
/* Give the address row the space used by the copy button at large text sizes. */
@container receive-address (inline-size < calc(10.5rem + 46px)) {
  .address-value { grid-template-columns: minmax(0, 1fr); }
  .address-copy-btn { justify-self: end; }
}
.address-copy-btn:active:not(:disabled) {
  background: rgba(255, 255, 255, 0.12);
  transform: none;
  box-shadow: none;
}
.address-copy-btn.is-copied,
.address-copy-btn.is-copied:hover:not(:disabled) {
  color: var(--status-ok);
}
.address-label { margin: 0 0 .35rem; font-size: .88rem; color: var(--text-secondary); }
.receive-address textarea {
  width: 100%;
  margin: 0;
  padding: .2rem .25rem;
  border: 0;
  background: transparent;
  box-shadow: none;
  color: var(--text-primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: .86rem;
  line-height: 1.45;
  word-break: break-all;
  resize: none;
  overflow: hidden;
  field-sizing: content;
  block-size: auto;
  min-block-size: 2.75rem;
}
.receive-address textarea:focus {
  outline: none;
  box-shadow: none;
}
.receive-status, .request-feedback { margin: .35rem 0 0; }
.payment-code-hint { margin: .75rem 0 0; }
.amount-editor-card {
  display: grid;
  gap: .55rem;
  margin-top: .75rem;
  padding: .75rem .85rem;
  border: 1px solid var(--border-subtle);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.03);
}
.amount-editor-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: .5rem;
}
.amount-editor-header label {
  margin: 0;
  font-size: .88rem;
  font-weight: 600;
}
.amount-editor-footer {
  display: flex;
  justify-content: flex-end;
  gap: .5rem;
  margin-top: .25rem;
}
.split-helper { display: flex; align-items: end; flex-wrap: wrap; gap: .45rem; }
.split-helper label { width: 100%; }
.split-helper input { max-width: 7rem; }
.receive-address .actions { display: flex; flex-wrap: wrap; margin-top: .65rem; gap: .4rem; }
.receive-address .actions button { min-block-size: 2.65rem; white-space: nowrap; }
.receive-address .actions .text-button { min-inline-size: 0; }
.qr-frame {
  display: grid;
  place-items: center;
  inline-size: min(11.5rem, 58vw);
  aspect-ratio: 1;
  padding: .6rem;
  box-sizing: border-box;
  overflow: hidden;
  border-radius: 1rem;
  background: #fff;
  color: #475569;
  text-align: center;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
}
.qr-frame .qr { display: block; inline-size: 100%; block-size: 100%; object-fit: contain; margin: 0; padding: 0; border-radius: 0; }
.qr-frame p { margin: .5rem; }
@media (min-width: 52rem) {
  :global(.live-wallet .receive-layout) {
    display: grid;
    grid-template-columns: 12rem minmax(0, 1fr);
    gap: 1.35rem;
    align-items: start;
  }
  :global(.live-wallet .receive-code) { margin-top: 0; padding: 0; }
  :global(.live-wallet .qr-frame) { inline-size: 12rem; }
  :global(.live-wallet .address-label) { margin-top: 0; }
  :global(.live-wallet .receive-address .actions) { display: flex; flex-wrap: wrap; }
}
</style>
