<script setup>
import QRCode from 'qrcode';
import { nextTick, ref, watch } from 'vue';
import CompactAddress from './CompactAddress.vue';

const props = defineProps({
  address: { type: String, required: true },
  label: { type: String, required: true },
  qrLabel: { type: String, required: true },
  showQrByDefault: { type: Boolean, default: true },
});
const qr = ref('');
const copyStatus = ref('');
const qrStatus = ref('');
const showQr = ref(props.showQrByDefault);
const showFull = ref(false);
const fullAddress = ref(null);

watch(() => props.address, () => {
  copyStatus.value = '';
  showFull.value = false;
  showQr.value = props.showQrByDefault;
});
watch([() => props.address, showQr], async ([address, visible], _, onCleanup) => {
  let current = true;
  onCleanup(() => { current = false; });
  qr.value = '';
  qrStatus.value = '';
  if (!visible) return;
  try {
    const rendered = await QRCode.toDataURL(address, { errorCorrectionLevel: 'M', width: 256 });
    if (current) qr.value = rendered;
  } catch {
    if (current) qrStatus.value = 'QR code unavailable. You can still copy the address.';
  }
}, { immediate: true });

async function copyAddress() {
  try {
    await navigator.clipboard.writeText(props.address);
    copyStatus.value = 'Address copied.';
  } catch {
    showFull.value = true;
    await nextTick();
    fullAddress.value?.focus();
    copyStatus.value = 'Select and copy the full address.';
  }
}
</script>

<template>
  <section class="receive-address" aria-label="Receiving address">
    <p class="address-label">{{ label }}</p>
    <CompactAddress v-if="!showFull" :address="address" />
    <textarea v-if="showFull" id="receive-address" ref="fullAddress" :value="address" readonly rows="3"
      aria-label="Full receiving address" @focus="$event.target.select()"></textarea>
    <p v-if="copyStatus" role="status" class="small">{{ copyStatus }}</p>
    <div class="actions">
      <button type="button" @click="copyAddress">Copy address</button>
      <button type="button" class="text-button" :aria-expanded="showFull" @click="showFull = !showFull">
        {{ showFull ? 'Show shortened address' : 'Show full address' }}
      </button>
      <button v-if="!showQrByDefault" type="button" class="text-button" :aria-expanded="showQr" @click="showQr = !showQr">
        {{ showQr ? 'Hide QR code' : 'Show QR code' }}
      </button>
    </div>
    <img v-if="qr" :src="qr" :alt="qrLabel" class="qr" width="192" height="192">
    <p v-if="qrStatus" role="status" class="small">{{ qrStatus }}</p>
  </section>
</template>

<style scoped>
.receive-address { min-inline-size: 0; }
.address-label { margin: .5rem 0 .2rem; }
.receive-address textarea { resize: none; }
.receive-address .actions { margin-top: .8rem; gap: .35rem; }
</style>
