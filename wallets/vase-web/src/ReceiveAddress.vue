<script setup>
import QRCode from 'qrcode';
import { nextTick, ref, watch } from 'vue';
import CompactAddress from './CompactAddress.vue';
import { createPaymentRequestLink, splitBillAmount } from './request-link.js';
import { formatAtomsInput, parseLiveAmount } from './live-amount.js';

const props = defineProps({
  address: { type: String, required: true },
  label: { type: String, required: true },
  qrLabel: { type: String, required: true },
  itemName: { type: String, default: 'address' },
  fullLabel: { type: String, default: 'Full receiving address' },
  showQrByDefault: { type: Boolean, default: true },
});
const qr = ref('');
const copyStatus = ref('');
const qrStatus = ref('');
const showQr = ref(props.showQrByDefault);
const showFull = ref(false);
const fullAddress = ref(null);
const amountEnabled = ref(false);
const requestedAmount = ref('');
const splitPeople = ref('2');
const requestError = ref('');
const splitStatus = ref('');
const shareStatus = ref('');
const paymentHash = ref('');
const qrValue = ref(props.address);
const paymentUri = ref(props.address);

function updatePaymentRequest({ requireAmount = false } = {}) {
  requestError.value = '';
  shareStatus.value = '';
  try {
    const cleanAmount = amountEnabled.value ? requestedAmount.value.trim() : '';
    if (amountEnabled.value && !cleanAmount) {
      if (requireAmount) throw new Error('Enter the amount you want to request.');
      paymentHash.value = createPaymentRequestLink(props.address, '');
      paymentUri.value = `${location.origin}/live.html${paymentHash.value}`;
      qrValue.value = props.address;
      return;
    }
    const formattedAmount = cleanAmount ? formatAtomsInput(parseLiveAmount(cleanAmount)) : '';
    paymentHash.value = createPaymentRequestLink(props.address, formattedAmount);
    paymentUri.value = `${location.origin}/live.html${paymentHash.value}`;
    qrValue.value = formattedAmount ? `lotus:${props.address}?amount=${formattedAmount}` : props.address;
  } catch (error) {
    requestError.value = error.message;
    paymentHash.value = '';
    paymentUri.value = props.address;
    qrValue.value = props.address;
  }
}

function divideBill() {
  try {
    const totalAtoms = parseLiveAmount(requestedAmount.value);
    const people = Number(splitPeople.value);
    const share = splitBillAmount(requestedAmount.value, people);
    const remainder = totalAtoms % BigInt(people);
    requestedAmount.value = formatAtomsInput(share);
    splitStatus.value = remainder ? `${remainder} base unit${remainder === 1n ? '' : 's'} left for the final share.` : 'Even split.';
    requestError.value = '';
    updatePaymentRequest();
  } catch (error) { requestError.value = error.message; splitStatus.value = ''; }
}

async function shareRequest() {
  updatePaymentRequest({ requireAmount: amountEnabled.value });
  if (requestError.value) return;
  try {
    if (navigator.share) await navigator.share({ title: 'Pay me with Vase', text: 'Payment request', url: paymentUri.value });
    else await navigator.clipboard.writeText(paymentUri.value);
    shareStatus.value = navigator.share ? 'Request shared.' : 'Request link copied.';
  } catch (error) {
    if (error.name !== 'AbortError') {
      try { await navigator.clipboard.writeText(paymentUri.value); shareStatus.value = 'Request link copied.'; }
      catch { shareStatus.value = 'Copy this link: ' + paymentUri.value; }
    }
  }
}

watch(() => props.address, () => {
  copyStatus.value = '';
  showFull.value = false;
  showQr.value = props.showQrByDefault;
  updatePaymentRequest();
});
watch([qrValue, showQr], async ([address, visible], _, onCleanup) => {
  let current = true;
  onCleanup(() => { current = false; });
  qrStatus.value = '';
  if (!visible) {
    qr.value = '';
    return;
  }
  try {
    const rendered = await QRCode.toDataURL(address, { errorCorrectionLevel: 'M', width: 256 });
    if (current) qr.value = rendered;
  } catch {
    if (current) {
      qr.value = '';
      qrStatus.value = `QR code unavailable. You can still copy the ${props.itemName}.`;
    }
  }
}, { immediate: true });

updatePaymentRequest();

async function copyAddress() {
  try {
    await navigator.clipboard.writeText(props.address);
    copyStatus.value = `${props.itemName[0].toUpperCase()}${props.itemName.slice(1)} copied.`;
  } catch {
    showFull.value = true;
    await nextTick();
    fullAddress.value?.focus();
    copyStatus.value = `Select and copy the full ${props.itemName}.`;
  }
}
</script>

<template>
  <section class="receive-address" aria-label="Receiving address">
    <div v-if="showQr" class="receive-code">
      <div class="qr-frame">
        <img v-if="qr" :src="qr" :alt="amountEnabled ? 'QR code for an XPI payment request' : qrLabel" class="qr" width="192" height="192">
        <p v-else-if="qrStatus" role="status" class="small">{{ qrStatus }}</p>
        <p v-else role="status" class="small muted">Preparing QR code…</p>
      </div>
    </div>
    <div class="address-details">
      <p class="address-label">{{ label }}</p>
      <div class="address-value">
        <CompactAddress v-if="!showFull" :address="address" />
        <textarea v-else id="receive-address" ref="fullAddress" :value="address" readonly rows="3"
          :aria-label="fullLabel" @focus="$event.target.select()"></textarea>
      </div>
      <p v-if="copyStatus" role="status" aria-live="polite" class="small receive-status">{{ copyStatus }}</p>
      <div class="actions">
        <button type="button" @click="copyAddress">Copy {{ itemName }}</button>
        <button type="button" class="text-button" :aria-expanded="showFull" @click="showFull = !showFull">
          {{ showFull ? `Show shortened ${itemName}` : `Show full ${itemName}` }}
        </button>
        <button v-if="!showQrByDefault" type="button" class="text-button" :aria-expanded="showQr" @click="showQr = !showQr">
          {{ showQr ? 'Hide QR code' : 'Show QR code' }}
        </button>
      </div>
      <details class="request-amount" :open="amountEnabled || Boolean(shareStatus) || Boolean(requestError)">
        <summary class="request-summary">Request a specific amount or share link</summary>
        <div class="request-amount-body">
          <label class="request-toggle"><input v-model="amountEnabled" type="checkbox" @change="updatePaymentRequest"> Request a specific amount</label>
          <template v-if="amountEnabled">
            <label for="request-amount-xpi">Amount in XPI</label>
            <input id="request-amount-xpi" v-model="requestedAmount" inputmode="decimal" autocomplete="off" placeholder="25" @input="updatePaymentRequest">
            <div class="split-helper">
              <label for="split-people">Split ÷ people</label>
              <input id="split-people" v-model="splitPeople" type="number" min="1" max="1000" inputmode="numeric">
              <button type="button" class="secondary" @click="divideBill">Calculate share</button>
            </div>
            <p v-if="splitStatus" class="small muted request-feedback" role="status">{{ splitStatus }}</p>
            <p v-if="requestError" class="error request-feedback" role="alert">{{ requestError }}</p>
          </template>
          <button type="button" class="secondary" :disabled="!paymentHash" @click="shareRequest">Share Vase request</button>
          <p v-if="shareStatus" class="small request-feedback" role="status">{{ shareStatus }}</p>
        </div>
      </details>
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
.address-details { min-inline-size: 0; max-inline-size: 100%; }
.receive-code { display: grid; justify-items: center; margin: 0; padding: .1rem 0 0; }
.address-value {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-items: center;
  min-inline-size: 0;
  max-inline-size: 100%;
  min-block-size: 2.55rem;
  padding: .5rem .75rem;
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.03);
}
.address-label { margin: 0 0 .35rem; font-size: .88rem; color: var(--text-secondary); }
.receive-address textarea { resize: none; block-size: 4.5rem; }
.receive-status, .request-feedback { margin: .35rem 0 0; }
.request-amount {
  margin-top: .75rem;
  padding: .3rem .85rem;
  border: 1px solid var(--border-subtle);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.02);
}
.request-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 40px;
  padding: .25rem 0;
  font-size: .88rem;
  font-weight: 600;
  color: var(--text-label);
  list-style: none;
}
.request-summary::-webkit-details-marker { display: none; }
.request-summary::after {
  content: '›';
  font-size: 1.15rem;
  color: var(--text-secondary);
  transition: transform 140ms ease;
}
.request-amount[open] .request-summary::after {
  transform: rotate(90deg);
}
.request-amount-body {
  display: grid;
  gap: .55rem;
  padding: .35rem 0 .6rem;
  border-top: 1px solid var(--border-subtle);
}
.request-toggle { display: inline-flex; align-items: center; gap: .6rem; margin: 0; cursor: pointer; font-weight: 500; }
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
.qr-frame .qr { display: block; inline-size: 100%; block-size: 100%; object-fit: contain; margin: 0; }
.qr-frame p { margin: .5rem; }
@media (min-width: 52rem) {
  :global(.live-wallet .receive-address) {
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
