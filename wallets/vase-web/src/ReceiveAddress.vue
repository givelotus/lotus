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
    <div class="address-details">
      <p class="address-label">{{ label }}</p>
      <div class="address-value">
        <CompactAddress v-if="!showFull" :address="address" />
        <textarea v-else id="receive-address" ref="fullAddress" :value="address" readonly rows="3"
          :aria-label="fullLabel" @focus="$event.target.select()"></textarea>
      </div>
      <p role="status" aria-live="polite" class="small receive-status">{{ copyStatus }}</p>
      <div class="actions">
        <button type="button" @click="copyAddress">Copy {{ itemName }}</button>
        <button type="button" class="text-button" :aria-expanded="showFull" @click="showFull = !showFull">
          {{ showFull ? `Show shortened ${itemName}` : `Show full ${itemName}` }}
        </button>
        <button v-if="!showQrByDefault" type="button" class="text-button" :aria-expanded="showQr" @click="showQr = !showQr">
          {{ showQr ? 'Hide QR code' : 'Show QR code' }}
        </button>
      </div>
      <div class="request-amount">
        <label class="request-toggle"><input v-model="amountEnabled" type="checkbox" @change="updatePaymentRequest"> Request a specific amount</label>
        <template v-if="amountEnabled">
          <label for="request-amount-xpi">Amount in XPI</label>
          <input id="request-amount-xpi" v-model="requestedAmount" inputmode="decimal" autocomplete="off" placeholder="25" @input="updatePaymentRequest">
          <div class="split-helper">
            <label for="split-people">Split ÷ people</label>
            <input id="split-people" v-model="splitPeople" type="number" min="1" max="1000" inputmode="numeric">
            <button type="button" class="secondary" @click="divideBill">Calculate share</button>
          </div>
          <p class="small muted request-feedback" role="status">{{ splitStatus }}</p>
          <p class="error request-feedback" role="alert">{{ requestError }}</p>
        </template>
        <button type="button" :disabled="!paymentHash" @click="shareRequest">Share Vase request</button>
        <p class="small request-feedback" role="status">{{ shareStatus }}</p>
      </div>
    </div>
    <div v-if="showQr" class="receive-code">
      <div class="qr-frame">
        <img v-if="qr" :src="qr" :alt="amountEnabled ? 'QR code for an XPI payment request' : qrLabel" class="qr" width="192" height="192">
        <p v-else-if="qrStatus" role="status" class="small">{{ qrStatus }}</p>
        <p v-else role="status" class="small muted">Preparing QR code…</p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.receive-address, .address-details { min-inline-size: 0; max-inline-size: 100%; }
.receive-code { display: grid; justify-items: center; margin-top: 1.25rem; padding-bottom: 1rem; }
.address-value {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-items: center;
  min-inline-size: 0;
  max-inline-size: 100%;
  min-block-size: 2.75rem;
  padding: .6rem .8rem;
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.03);
}
.address-label { margin: .25rem 0 .45rem; }
.receive-address textarea { resize: none; block-size: 4.7rem; }
.receive-status, .request-feedback { min-block-size: 1.45rem; margin: .25rem 0 0; }
.request-feedback:empty, .receive-status:empty { visibility: hidden; }
.request-amount { display: grid; gap: .6rem; margin-top: .85rem; padding: .95rem; border: 1px solid var(--border-subtle); border-radius: 1rem; }
.request-toggle { display: inline-flex; align-items: center; gap: .6rem; margin: 0; cursor: pointer; font-weight: 500; }
.split-helper { display: flex; align-items: end; flex-wrap: wrap; gap: .45rem; }
.split-helper label { width: 100%; }
.split-helper input { max-width: 7rem; }
.receive-address .actions { display: flex; flex-wrap: wrap; margin-top: .8rem; gap: .35rem; }
.receive-address .actions button { min-block-size: 2.8rem; white-space: nowrap; }
.receive-address .actions .text-button { min-inline-size: 0; }
.qr-frame {
  display: grid;
  place-items: center;
  inline-size: min(12rem, 100%);
  aspect-ratio: 1;
  padding: .65rem;
  box-sizing: border-box;
  overflow: hidden;
  border-radius: 1rem;
  background: #fff;
  color: #475569;
  text-align: center;
}
.qr-frame .qr { display: block; inline-size: 100%; block-size: 100%; object-fit: contain; margin: 0; }
.qr-frame p { margin: .5rem; }
@media (min-width: 52rem) {
  :global(.live-wallet .receive-address) {
    display: grid; grid-template-columns: minmax(0, 1fr) 12rem; gap: 1.35rem; align-items: start;
  }
  :global(.live-wallet .receive-code) { margin-top: 0; padding-bottom: 0; }
  :global(.live-wallet .qr-frame) { inline-size: 12rem; }
  :global(.live-wallet .address-label) { margin-top: 0; }
  :global(.live-wallet .receive-address .actions) { display: flex; flex-wrap: wrap; }
}
</style>
