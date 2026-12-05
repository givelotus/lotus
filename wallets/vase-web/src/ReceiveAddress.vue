<script setup>
import QRCode from 'qrcode';
import { nextTick, ref, watch } from 'vue';
import CompactAddress from './CompactAddress.vue';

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
      <CompactAddress v-if="!showFull" :address="address" />
      <textarea v-if="showFull" id="receive-address" ref="fullAddress" :value="address" readonly rows="3"
        :aria-label="fullLabel" @focus="$event.target.select()"></textarea>
      <p role="status" class="small copy-status">{{ copyStatus || '\u00a0' }}</p>
      <div class="actions">
        <button type="button" @click="copyAddress">Copy {{ itemName }}</button>
        <button type="button" class="text-button" :aria-expanded="showFull" @click="showFull = !showFull">
          {{ showFull ? `Show shortened ${itemName}` : `Show full ${itemName}` }}
        </button>
        <button v-if="!showQrByDefault" type="button" class="text-button" :aria-expanded="showQr" @click="showQr = !showQr">
          {{ showQr ? 'Hide QR code' : 'Show QR code' }}
        </button>
      </div>
    </div>
    <div v-if="showQr" class="receive-code">
      <img v-if="qr" :src="qr" :alt="qrLabel" class="qr" width="192" height="192">
      <p v-if="qrStatus" role="status" class="small">{{ qrStatus }}</p>
    </div>
  </section>
</template>

<style scoped>
.receive-address, .address-details { min-inline-size: 0; }
.receive-code { display: grid; justify-items: center; }
.address-label { margin: .5rem 0 .2rem; }
.copy-status { min-block-size: 1.5em; margin: .35rem 0 0; }
.receive-address textarea { resize: none; }
.receive-address .actions { margin-top: .8rem; gap: .35rem; }
@media (min-width: 52rem) {
  :global(.live-wallet .receive-address) {
    display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 1.35rem; align-items: center;
  }
  :global(.live-wallet .receive-code .qr) { inline-size: min(10rem, 23vw); max-inline-size: 192px; margin: 0; }
  :global(.live-wallet .address-label) { margin-top: 0; }
  :global(.live-wallet .receive-address .actions) { display: flex; flex-wrap: wrap; }
}
</style>
