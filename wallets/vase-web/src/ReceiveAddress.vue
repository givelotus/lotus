<script setup>
import QRCode from 'qrcode';
import { ref, watch } from 'vue';

const props = defineProps({
  address: { type: String, required: true },
  label: { type: String, required: true },
  qrLabel: { type: String, required: true },
});
const qr = ref('');
const copyStatus = ref('');

watch(() => props.address, async (address, _, onCleanup) => {
  let current = true;
  onCleanup(() => { current = false; });
  qr.value = '';
  copyStatus.value = '';
  try {
    const rendered = await QRCode.toDataURL(address, { errorCorrectionLevel: 'M', width: 256 });
    if (current) qr.value = rendered;
  } catch {
    if (current) copyStatus.value = 'Select the address below to copy it.';
  }
}, { immediate: true });

async function copyAddress() {
  try {
    await navigator.clipboard.writeText(props.address);
    copyStatus.value = 'Address copied.';
  } catch {
    copyStatus.value = 'Select the address below to copy it.';
  }
}
</script>

<template>
  <img v-if="qr" :src="qr" :alt="qrLabel" class="qr" width="192" height="192">
  <label for="receive-address">{{ label }}</label>
  <textarea id="receive-address" :value="address" readonly rows="2" @focus="$event.target.select()"></textarea>
  <p v-if="copyStatus" role="status" class="small">{{ copyStatus }}</p>
  <div class="actions">
    <button type="button" @click="copyAddress">Copy address</button>
  </div>
</template>
