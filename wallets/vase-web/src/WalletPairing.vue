<script setup>
import { computed, onBeforeUnmount, ref } from 'vue';
import QRCode from 'qrcode';
import Scanner from './Scanner.vue';
import {
  DEFAULT_BOUNCER_BASE_URL,
  formatDisplayPin,
  getStoredBouncerBaseUrl,
  parsePairingCodeResult,
  parseVasePairingScan,
  receiveVaseDeviceBundle,
  requestWebPairingNavigation,
  sendVaseDeviceBundle,
  setStoredBouncerBaseUrl,
  startVasePairingSenderSession,
  VASE_PAIRING_SCHEME,
} from './device-pairing.js';

const props = defineProps({
  mode: { type: String, required: true }, // 'send' | 'receive'
  seed: { type: Uint8Array, default: null },
  checkpoint: { type: String, required: true },
  contacts: { type: Object, default: () => ({}) },
  shippingProfile: { type: Object, default: null },
  passwordRecipesVault: { type: Object, default: null },
  isExtension: { type: Boolean, default: false },
  busy: { type: Boolean, default: false },
});

const emit = defineEmits(['paired', 'cancel']);

const bouncerUrl = ref(getStoredBouncerBaseUrl());
const phase = ref('idle');
const error = ref('');
const statusText = ref('');
const copied = ref('');

// Send-mode state
const sessionId = ref('');
const pin = ref('');
const manualCode = ref('');
const qrDataUrl = ref('');

// Receive-mode state
const showScanner = ref(false);
const codeInput = ref('');
const pinInput = ref('');
const receivedBundle = ref(null);
const password = ref('');
const confirmation = ref('');
const webHintBusy = ref(false);
const webHintNotice = ref('');

let abortController = null;

const formattedPin = computed(() => formatDisplayPin(pin.value));
const isRunning = computed(() =>
  ['starting', 'waiting', 'verifying', 'sending', 'receiving'].includes(phase.value),
);

const phaseLabels = {
  idle: '',
  starting: 'Starting pairing session…',
  waiting: 'Waiting for the other device…',
  verifying: 'Verifying 6-digit PIN…',
  sending: 'Encrypting and sending wallet…',
  receiving: 'Decrypting wallet bundle…',
  paired: 'Device paired successfully.',
  'pin-mismatch': 'PIN did not match. A new PIN has been generated.',
  expired: 'Pairing session expired. Start a new session to try again.',
  ended: 'Too many wrong PIN attempts. Start a new session to try again.',
  cancelled: 'Pairing cancelled.',
  failed: 'Pairing failed. Check the bouncer URL and try again.',
};

function stopActiveSession() {
  if (abortController) {
    abortController.abort();
    abortController = null;
  }
}

function clearReceivedSeed() {
  if (receivedBundle.value?.seed instanceof Uint8Array) {
    receivedBundle.value.seed.fill(0);
  }
  receivedBundle.value = null;
}

function resetBouncerToDefault() {
  bouncerUrl.value = setStoredBouncerBaseUrl('');
  error.value = '';
}

async function copyText(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    copied.value = label;
    setTimeout(() => {
      if (copied.value === label) copied.value = '';
    }, 1800);
  } catch {
    error.value = 'Could not copy to clipboard.';
  }
}

async function startSending() {
  if (props.mode !== 'send' || !props.seed || isRunning.value) return;
  stopActiveSession();
  error.value = '';
  statusText.value = '';
  copied.value = '';

  let cleanBouncer;
  try {
    cleanBouncer = setStoredBouncerBaseUrl(bouncerUrl.value);
    bouncerUrl.value = cleanBouncer;
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : 'Invalid bouncer URL.';
    return;
  }

  phase.value = 'starting';
  abortController = new AbortController();
  const { signal } = abortController;

  try {
    const session = await startVasePairingSenderSession({
      bouncerBaseUrl: cleanBouncer,
      signal,
    });
    sessionId.value = session.sessionId;
    pin.value = session.pin;
    manualCode.value = session.manualCode;
    qrDataUrl.value = await QRCode.toDataURL(session.qrUri, {
      width: 224,
      margin: 2,
      color: { dark: '#111827', light: '#ffffff' },
    });

    const result = await sendVaseDeviceBundle({
      client: session.client,
      sessionId: session.sessionId,
      pin: session.pin,
      seed: props.seed,
      checkpoint: props.checkpoint,
      contacts: props.contacts,
      shippingProfile: props.shippingProfile,
      passwordRecipesVault: props.passwordRecipesVault,
      signal,
      onPhase: (next) => {
        phase.value = next;
        statusText.value = phaseLabels[next] ?? '';
      },
      onNewPin: (nextPin) => {
        pin.value = nextPin;
        manualCode.value = `${session.sessionId}-${nextPin}`;
      },
    });
    if (!result.ok && result.phase !== 'cancelled') {
      error.value = phaseLabels[result.phase] ?? 'Pairing did not complete.';
    }
  } catch (failure) {
    if (!signal.aborted) {
      phase.value = 'failed';
      error.value = failure instanceof Error ? failure.message : 'Could not start pairing.';
    }
  } finally {
    abortController = null;
  }
}

function cancelSending() {
  stopActiveSession();
  phase.value = 'idle';
  sessionId.value = '';
  pin.value = '';
  manualCode.value = '';
  qrDataUrl.value = '';
  statusText.value = '';
  error.value = '';
}

function onQrScanned(parsed) {
  showScanner.value = false;
  error.value = '';
  codeInput.value = parsed.sessionId;
  pinInput.value = parsed.pin;
  if (parsed.relayBaseUrl) {
    try {
      bouncerUrl.value = setStoredBouncerBaseUrl(parsed.relayBaseUrl);
    } catch {
      // Keep existing valid bouncer URL
    }
  }
  void startReceiving();
}

async function startReceiving() {
  if (props.mode !== 'receive' || isRunning.value) return;
  stopActiveSession();
  clearReceivedSeed();
  error.value = '';
  statusText.value = '';

  const parsedRes = parsePairingCodeResult(codeInput.value, {
    scheme: VASE_PAIRING_SCHEME,
    separatePin: pinInput.value,
  });
  if (!parsedRes.ok) {
    error.value =
      parsedRes.reason === 'domain-mismatch'
        ? `This QR code belongs to another app (${parsedRes.actualScheme}) and cannot be paired with Vase.`
        : 'Enter a valid Vase pairing code (or session ID + 6-digit PIN).';
    return;
  }

  let cleanBouncer;
  try {
    cleanBouncer = setStoredBouncerBaseUrl(
      parsedRes.value.relayBaseUrl || bouncerUrl.value,
    );
    bouncerUrl.value = cleanBouncer;
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : 'Invalid bouncer URL.';
    return;
  }

  phase.value = 'waiting';
  statusText.value = phaseLabels.waiting;
  abortController = new AbortController();
  const { signal } = abortController;

  try {
    const result = await receiveVaseDeviceBundle({
      bouncerBaseUrl: cleanBouncer,
      sessionId: parsedRes.value.sessionId,
      pin: parsedRes.value.pin,
      expectedCheckpoint: props.checkpoint,
      signal,
      onPhase: (next) => {
        phase.value = next;
        statusText.value = phaseLabels[next] ?? '';
      },
    });
    if (!result.ok) {
      error.value =
        result.message ||
        (result.reason === 'pin-mismatch'
          ? 'Incorrect 6-digit PIN. Check the new PIN on the sending device.'
          : result.reason === 'expired'
            ? 'Pairing session expired. Start a new pairing session on your other device.'
            : 'Could not pair with the other device.');
      return;
    }
    receivedBundle.value = {
      seed: result.seed,
      contacts: result.contacts,
      shippingProfile: result.shippingProfile,
      passwordRecipesVault: result.passwordRecipesVault ?? null,
    };
    phase.value = 'paired';
    statusText.value = 'Wallet received! Choose a password to protect it on this device.';
  } catch (failure) {
    if (!signal.aborted) {
      phase.value = 'failed';
      error.value = failure instanceof Error ? failure.message : 'Could not receive wallet.';
    }
  } finally {
    abortController = null;
  }
}

function submitPairedPassword() {
  if (!receivedBundle.value || props.busy) return;
  error.value = '';
  if (password.value.length < 12) {
    error.value = 'Use at least 12 characters.';
    return;
  }
  if (password.value !== confirmation.value) {
    error.value = 'The passwords must match.';
    return;
  }
  const payload = {
    seed: new Uint8Array(receivedBundle.value.seed),
    contacts: receivedBundle.value.contacts,
    shippingProfile: receivedBundle.value.shippingProfile,
    passwordRecipesVault: receivedBundle.value.passwordRecipesVault ?? null,
    password: password.value,
  };
  clearReceivedSeed();
  password.value = '';
  confirmation.value = '';
  emit('paired', payload);
}

async function openWebAppPairing() {
  webHintBusy.value = true;
  webHintNotice.value = '';
  error.value = '';
  try {
    const ok = await requestWebPairingNavigation();
    webHintNotice.value = ok
      ? 'Opened Pair / Add Device in Vase web app. Scan or enter the pairing code below.'
      : 'Open wallet.lotus.net in your browser, go to More → Pair / Add Device, and enter the code below.';
  } finally {
    webHintBusy.value = false;
  }
}

onBeforeUnmount(() => {
  stopActiveSession();
  clearReceivedSeed();
});
</script>

<template>
  <section class="wallet-pairing" :aria-label="mode === 'send' ? 'Pair or add device' : 'Pair from another device'">
    <template v-if="mode === 'send'">
      <p class="small muted">
        Transfer your encrypted Vase wallet, contacts, and Shipping &amp; Contact details to another device or browser extension using a one-time 6-digit PIN.
      </p>

      <div class="pairing-bouncer-field">
        <label for="vase-pairing-send-bouncer">Pairing bouncer URL</label>
        <div class="bouncer-row">
          <input
            id="vase-pairing-send-bouncer"
            v-model="bouncerUrl"
            type="url"
            autocomplete="off"
            spellcheck="false"
            :placeholder="DEFAULT_BOUNCER_BASE_URL"
            :disabled="isRunning"
          >
          <button
            v-if="bouncerUrl !== DEFAULT_BOUNCER_BASE_URL"
            type="button"
            class="secondary compact-btn"
            :disabled="isRunning"
            @click="resetBouncerToDefault"
          >
            Default
          </button>
        </div>
        <p class="small muted">Only opaque encrypted messages pass through the bouncer.</p>
      </div>

      <div v-if="!qrDataUrl" class="actions">
        <button type="button" :disabled="isRunning || !seed" @click="startSending">
          Generate pairing QR &amp; PIN
        </button>
      </div>

      <div v-else class="pairing-session-card">
        <div class="pairing-qr-frame">
          <img :src="qrDataUrl" alt="Vase device pairing QR code" width="224" height="224">
        </div>

        <div class="pairing-pin-block" aria-live="polite">
          <span class="small muted">6-digit verification PIN</span>
          <strong class="pairing-pin-value" data-testid="pairing-pin">{{ formattedPin }}</strong>
        </div>

        <div class="pairing-manual-block">
          <label for="vase-pairing-manual-code">Manual pairing code</label>
          <input
            id="vase-pairing-manual-code"
            type="text"
            readonly
            :value="manualCode"
            spellcheck="false"
          >
          <button
            type="button"
            class="secondary"
            @click="copyText(manualCode, 'code')"
          >
            {{ copied === 'code' ? 'Copied ✓' : 'Copy pairing code' }}
          </button>
        </div>

        <p v-if="statusText" role="status" class="small pairing-status">{{ statusText }}</p>

        <div class="actions">
          <button
            v-if="isRunning"
            type="button"
            class="secondary"
            @click="cancelSending"
          >
            Cancel pairing
          </button>
          <button
            v-else
            type="button"
            @click="startSending"
          >
            Start new pairing session
          </button>
        </div>
      </div>

      <p v-if="error" role="alert" class="error small">{{ error }}</p>
    </template>

    <template v-else>
      <template v-if="!receivedBundle">
        <p class="small muted">
          Scan the QR code or enter the pairing code shown in <strong>More → Pair / Add Device</strong> on your existing Vase wallet.
        </p>

        <div v-if="isExtension" class="ext-web-pair-box">
          <button
            type="button"
            class="secondary"
            data-testid="pair-with-web-app-btn"
            :disabled="webHintBusy || isRunning"
            @click="openWebAppPairing"
          >
            {{ webHintBusy ? 'Opening Vase web app…' : 'Pair with Vase web app' }}
          </button>
          <p v-if="webHintNotice" role="status" class="small muted">{{ webHintNotice }}</p>
        </div>

        <div class="scanner-toggle">
          <button
            type="button"
            class="secondary"
            :disabled="isRunning"
            @click="showScanner = !showScanner"
          >
            {{ showScanner ? 'Hide QR scanner' : 'Scan Vase pairing QR' }}
          </button>
        </div>

        <Scanner
          v-if="showScanner"
          :check-recipient="parseVasePairingScan"
          @recipient="onQrScanned"
        />

        <form class="pairing-receive-form" autocomplete="off" @submit.prevent="startReceiving">
          <label for="vase-pairing-code-input">Pairing code or session ID</label>
          <input
            id="vase-pairing-code-input"
            v-model="codeInput"
            type="text"
            required
            autocomplete="off"
            spellcheck="false"
            placeholder="vase-pair:v1?… or 32-hex-123456"
            :disabled="isRunning"
          >

          <label for="vase-pairing-pin-input">6-digit PIN (if not in code)</label>
          <input
            id="vase-pairing-pin-input"
            v-model="pinInput"
            type="text"
            inputmode="numeric"
            maxlength="7"
            autocomplete="off"
            placeholder="123 456"
            :disabled="isRunning"
          >

          <label for="vase-pairing-recv-bouncer">Pairing bouncer URL</label>
          <input
            id="vase-pairing-recv-bouncer"
            v-model="bouncerUrl"
            type="url"
            autocomplete="off"
            spellcheck="false"
            :placeholder="DEFAULT_BOUNCER_BASE_URL"
            :disabled="isRunning"
          >

          <p v-if="statusText" role="status" class="small pairing-status">{{ statusText }}</p>
          <p v-if="error" role="alert" class="error small">{{ error }}</p>

          <div class="actions">
            <button type="submit" :disabled="isRunning || !codeInput.trim()">
              {{ isRunning ? 'Pairing…' : 'Pair device' }}
            </button>
            <button
              type="button"
              class="secondary"
              @click="stopActiveSession(); emit('cancel')"
            >
              Back
            </button>
          </div>
        </form>
      </template>

      <form v-else class="pairing-password-form" autocomplete="off" data-form-type="other" @submit.prevent="submitPairedPassword">
        <p role="status" class="small pairing-status">{{ statusText }}</p>
        <label for="vase-paired-password">New wallet password (12+ characters)</label>
        <input
          id="vase-paired-password"
          v-model="password"
          name="local-vault-passphrase"
          type="password"
          required
          autocomplete="off"
          data-1p-ignore="true"
          data-lpignore="true"
          data-bwignore="true"
          :disabled="busy"
        >
        <label for="vase-paired-password-confirm">Confirm password</label>
        <input
          id="vase-paired-password-confirm"
          v-model="confirmation"
          name="local-vault-passphrase-confirmation"
          type="password"
          required
          autocomplete="off"
          data-1p-ignore="true"
          data-lpignore="true"
          data-bwignore="true"
          :disabled="busy"
        >
        <p v-if="error" role="alert" class="error small">{{ error }}</p>
        <div class="actions">
          <button type="submit" :disabled="busy">
            {{ busy ? 'Importing wallet…' : 'Save & unlock wallet' }}
          </button>
          <button
            type="button"
            class="secondary"
            :disabled="busy"
            @click="clearReceivedSeed(); phase = 'idle'; emit('cancel')"
          >
            Cancel
          </button>
        </div>
      </form>
    </template>
  </section>
</template>

<style scoped>
.wallet-pairing {
  display: grid;
  gap: .85rem;
}
.pairing-bouncer-field,
.pairing-manual-block,
.pairing-receive-form,
.pairing-password-form,
.ext-web-pair-box {
  display: grid;
  gap: .45rem;
}
.bouncer-row {
  display: flex;
  gap: .5rem;
  align-items: center;
}
.bouncer-row input {
  flex: 1;
  min-width: 0;
}
.compact-btn {
  width: auto;
  flex: none;
}
.pairing-session-card {
  display: grid;
  gap: .85rem;
  padding: 1rem;
  border: 1px solid var(--border-subtle);
  border-radius: .85rem;
  background: var(--bg-surface-elevated);
}
.pairing-qr-frame {
  display: flex;
  justify-content: center;
  padding: .75rem;
  background: #ffffff;
  border-radius: .75rem;
  width: fit-content;
  margin: 0 auto;
}
.pairing-qr-frame img {
  display: block;
}
.pairing-pin-block {
  display: grid;
  justify-items: center;
  gap: .2rem;
}
.pairing-pin-value {
  font-size: 1.75rem;
  letter-spacing: .16em;
  font-variant-numeric: tabular-nums;
}
.pairing-status {
  margin: 0;
  color: var(--text-label);
}
.scanner-toggle button {
  width: 100%;
}
</style>
