<script setup>
import QRCode from 'qrcode';
import { nextTick, ref, watch } from 'vue';
import CompactAddress from './CompactAddress.vue';

const props = defineProps({
  address: { type: String, required: true },
  label: { type: String, required: true },
  qrLabel: { type: String, required: true },
});
const qr = ref('');
const copyStatus = ref('');
const showFull = ref(false);
const fullAddress = ref(null);

watch(() => props.address, async (address, _, onCleanup) => {
  let current = true;
  onCleanup(() => { current = false; });
  qr.value = '';
  copyStatus.value = '';
  showFull.value = false;
  try {
    const rendered = await QRCode.toDataURL(address, { errorCorrectionLevel: 'M', width: 256 });
    if (current) qr.value = rendered;
  } catch {
    if (current) copyStatus.value = 'QR code unavailable. You can still copy the address.';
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
    <img v-if="qr" :src="qr" :alt="qrLabel" class="qr" width="192" height="192">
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
    </div>
  </section>
</template>

<style scoped>
.receive-address { min-inline-size: 0; }
.address-label { margin: .5rem 0 .2rem; }
.receive-address textarea { resize: none; }
.receive-address .actions { margin-top: .8rem; gap: .35rem; }
</style>
