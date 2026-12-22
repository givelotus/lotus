<script setup>
import { onMounted, onBeforeUnmount, ref } from 'vue';
import jsQR from 'jsqr';
import { parseUniversalLink } from './payment-intent.js';
import { parseRecipient } from './profile.js';

const props = defineProps({
  checkRecipient: { type: Function, default: null },
  allowLoopback: { type: Boolean, default: false },
  autoStart: { type: Boolean, default: false },
});
const emit = defineEmits(['recipient', 'intent', 'close']);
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

function cancel() {
  stop();
  emit('close');
}

function handleDecodedText(raw) {
  let intent;
  try {
    intent = parseUniversalLink(raw, { allowLoopback: props.allowLoopback });
  } catch (universalError) {
    // Fallback to custom checkRecipient for practice/demo addresses (e.g. App.vue)
    if (props.checkRecipient) {
      const recipient = props.checkRecipient(raw);
      stop();
      emit('recipient', recipient);
      return;
    }
    try {
      const fallbackRecipient = parseRecipient(raw);
      stop();
      emit('recipient', fallbackRecipient);
      return;
    } catch {
      throw universalError;
    }
  }

  if (intent.kind === 'auth' || intent.kind === 'pair' || intent.kind === 'connect') {
    stop();
    emit('intent', intent);
    return;
  }

  // kind === 'send': validate recipient with checkRecipient if provided
  if (props.checkRecipient) {
    const validated = props.checkRecipient(raw);
    stop();
    emit('intent', intent);
    emit('recipient', validated);
    return;
  }

  stop();
  emit('intent', intent);
  emit('recipient', intent.amount ? { recipient: intent.recipient, amount: intent.amount } : intent.recipient);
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
            handleDecodedText(result.data);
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
    message.value = 'Camera unavailable. Choose Send to paste an address or link.';
  }
}

function onVisibility() { if (document.hidden) stop(); }
onMounted(() => {
  document.addEventListener('visibilitychange', onVisibility);
  if (props.autoStart) {
    void start();
  }
});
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
      <button v-else type="button" @click="cancel">{{ state === 'starting' ? 'Cancel camera' : 'Stop camera' }}</button>
    </div>
    <p class="scan-message" role="status">{{ message }}</p>
  </div>
</template>
