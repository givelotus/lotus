<script setup>
import { onMounted, onBeforeUnmount, ref } from 'vue';
import jsQR from 'jsqr';
import { parseRecipient } from './profile.js';

const props = defineProps({ checkRecipient: { type: Function, default: parseRecipient } });
const emit = defineEmits(['recipient']);
const video = ref(null);
const state = ref('idle');
const message = ref('');
let stream;
let timer;
let generation = 0;

function stop() {
  generation++;
  clearTimeout(timer);
  stream?.getTracks().forEach(track => track.stop());
  stream = undefined;
  if (video.value) video.value.srcObject = null;
  state.value = 'idle';
}

async function start() {
  const attempt = ++generation;
  state.value = 'starting';
  message.value = '';
  try {
    const media = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } }, audio: false,
    });
    if (generation !== attempt) {
      media.getTracks().forEach(track => track.stop());
      return;
    }
    stream = media;
    video.value.srcObject = stream;
    await video.value.play();
    if (generation !== attempt) return;
    state.value = 'active';
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });
    function read() {
      if (attempt !== generation) return;
      const frame = video.value;
      if (frame.readyState >= 2 && frame.videoWidth) {
        const edge = Math.min(frame.videoWidth, frame.videoHeight);
        canvas.width = canvas.height = Math.min(edge, 520);
        context.drawImage(frame, (frame.videoWidth-edge)/2, (frame.videoHeight-edge)/2,
          edge, edge, 0, 0, canvas.width, canvas.height);
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
        const result = jsQR(pixels.data, pixels.width, pixels.height);
        if (result) {
          try {
            const recipient = props.checkRecipient(result.data);
            stop();
            emit('recipient', recipient);
            return;
          } catch (error) {
            message.value = error.message;
          }
        }
      }
      timer = setTimeout(read, 180);
    }
    read();
  } catch {
    if (generation !== attempt) return;
    stop();
    message.value = 'Camera unavailable. Choose Send to paste an address.';
  }
}

function onVisibility() { if (document.hidden) stop(); }
onMounted(() => document.addEventListener('visibilitychange', onVisibility));
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibility);
  stop();
});
</script>

<template>
  <div class="scanner">
    <video ref="video" muted playsinline aria-hidden="true"></video>
    <div class="reticle">
      <button v-if="state === 'idle'" type="button" @click="start">Scan a QR code</button>
      <button v-else type="button" @click="stop">{{ state === 'starting' ? 'Cancel camera' : 'Stop camera' }}</button>
    </div>
    <p class="scan-message" role="status">{{ message }}</p>
  </div>
</template>
