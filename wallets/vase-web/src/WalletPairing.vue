<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import QRCode from 'qrcode';
import Scanner from './Scanner.vue';
import SegmentedToggle from './SegmentedToggle.vue';
import {
  collectLocalWalletState,
  formatDisplayPin,
  formatVaseServerDisplayHost,
  getVaseServerOrigin,
  parsePairingCodeResult,
  parseVasePairingScan,
  receiveVaseDeviceBundle,
  requestWebPairingNavigation,
  sendVaseDeviceBundle,
  startVasePairingSenderSession,
  VASE_PAIRING_SCHEME,
} from './device-pairing.js';

const props = defineProps({
  mode: { type: String, required: true }, // 'send' | 'receive'
  seed: { type: Uint8Array, default: null },
  hasExistingWallet: { type: Boolean, default: undefined },
  checkpoint: { type: String, required: true },
  contacts: { type: Object, default: () => ({}) },
  shippingProfile: { type: Object, default: null },
  passwordRecipesVault: { type: Object, default: null },
  isExtension: { type: Boolean, default: false },
  busy: { type: Boolean, default: false },
  serverOrigin: { type: String, default: '' },
  initialPairEntry: { type: Object, default: null },
});

const emit = defineEmits(['paired', 'cancel']);

const activeMode = ref(props.mode === 'receive' ? 'receive' : 'send');
watch(
  () => props.mode,
  (next) => {
    if (next === 'send' || next === 'receive') {
      activeMode.value = next;
    }
  },
);

const canToggleMode = computed(() => Boolean(props.seed));
const walletExistsLocally = computed(() =>
  props.hasExistingWallet !== undefined ? props.hasExistingWallet : Boolean(props.seed),
);
const activeServerOrigin = computed(() => props.serverOrigin || getVaseServerOrigin());
const serverDisplayHost = computed(() => formatVaseServerDisplayHost(activeServerOrigin.value));

const phase = ref('idle');
const error = ref('');
const statusText = ref('');
const copied = ref('');

// Send-mode state
const sessionId = ref('');
const pin = ref('');
const universalPairUrl = ref('');
const manualCode = ref('');
const qrDataUrl = ref('');

// Receive-mode state
const showScanner = ref(false);
const codeInput = ref(props.initialPairEntry?.session || '');
const pinInput = ref('');
const scannedServerOverride = ref(props.initialPairEntry?.bouncer || '');
const overwriteConfirmed = ref(false);
const receivedBundle = ref(null);
const password = ref('');
const confirmation = ref('');
const webHintBusy = ref(false);
const webHintNotice = ref('');

if (props.initialPairEntry?.session) {
  activeMode.value = 'receive';
  statusText.value = 'Pairing link loaded. Enter the 6-digit PIN shown on the sending device.';
}
watch(
  () => props.initialPairEntry,
  (entry) => {
    if (!entry?.session) return;
    activeMode.value = 'receive';
    codeInput.value = entry.session;
    scannedServerOverride.value = entry.bouncer || '';
    statusText.value = 'Pairing link loaded. Enter the 6-digit PIN shown on the sending device.';
  },
);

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
  failed: 'Pairing failed. Check your Server setting in More → Network & Server and try again.',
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

function selectMode(nextMode) {
  if (activeMode.value === nextMode || isRunning.value) return;
  if (nextMode === 'send' && !props.seed) return;
  stopActiveSession();
  clearReceivedSeed();
  activeMode.value = nextMode;
  phase.value = 'idle';
  error.value = '';
  statusText.value = '';
  showScanner.value = false;
  overwriteConfirmed.value = false;
  scannedServerOverride.value = '';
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
  if (activeMode.value !== 'send' || !props.seed || isRunning.value) return;
  stopActiveSession();
  error.value = '';
  statusText.value = '';
  copied.value = '';

  const serverUrl = activeServerOrigin.value;
  phase.value = 'starting';
  abortController = new AbortController();
  const { signal } = abortController;

  try {
    const session = await startVasePairingSenderSession({
      bouncerBaseUrl: serverUrl,
      signal,
    });
    sessionId.value = session.sessionId;
    pin.value = session.pin;
    universalPairUrl.value = session.universalPairUrl;
    manualCode.value = session.manualCode;
    qrDataUrl.value = await QRCode.toDataURL(session.universalPairUrl, {
      width: 224,
      margin: 2,
      color: { dark: '#111827', light: '#ffffff' },
    });

    const localState = collectLocalWalletState(props.checkpoint, undefined, {
      shippingProfile: props.shippingProfile,
      passwordRecipesVault: props.passwordRecipesVault,
    });
    const result = await sendVaseDeviceBundle({
      client: session.client,
      sessionId: session.sessionId,
      pin: session.pin,
      seed: props.seed,
      checkpoint: props.checkpoint,
      contacts: props.contacts,
      contactRecords: localState.contactRecords,
      txNotes: localState.txNotes,
      shippingProfile: localState.shippingProfile,
      pendingGifts: localState.pendingGifts,
      blockedSenders: localState.blockedSenders,
      preferences: localState.preferences,
      passwordRecipesVault: localState.passwordRecipesVault,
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
  universalPairUrl.value = '';
  manualCode.value = '';
  qrDataUrl.value = '';
  statusText.value = '';
  error.value = '';
}

function onQrScanned(parsed) {
  showScanner.value = false;
  error.value = '';
  codeInput.value = parsed.sessionId;
  scannedServerOverride.value = parsed.relayBaseUrl || '';
  if (parsed.pin) {
    pinInput.value = parsed.pin;
    if (!walletExistsLocally.value || overwriteConfirmed.value) {
      void startReceiving();
    } else {
      statusText.value = 'Confirm the overwrite warning below to continue receiving.';
    }
  } else {
    statusText.value = 'Pairing QR scanned. Enter the 6-digit PIN shown on the sending device.';
  }
}

async function startReceiving() {
  if (activeMode.value !== 'receive' || isRunning.value) return;
  if (walletExistsLocally.value && !overwriteConfirmed.value) {
    error.value = 'Confirm that receiving a wallet will replace the existing wallet on this device.';
    return;
  }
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
        : parsedRes.message || 'Enter a valid Vase pairing link (https://xpi.cash/p?…) or session ID + 6-digit PIN.';
    return;
  }

  const effectiveServer =
    parsedRes.value.relayBaseUrl || scannedServerOverride.value || activeServerOrigin.value;

  phase.value = 'waiting';
  statusText.value = phaseLabels.waiting;
  abortController = new AbortController();
  const { signal } = abortController;

  try {
    const result = await receiveVaseDeviceBundle({
      bouncerBaseUrl: effectiveServer,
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
      contactRecords: result.contactRecords ?? [],
      txNotes: result.txNotes ?? [],
      shippingProfile: result.shippingProfile,
      pendingGifts: result.pendingGifts ?? [],
      blockedSenders: result.blockedSenders ?? [],
      preferences: result.preferences ?? null,
      exportedAtUnixMs: result.exportedAtUnixMs ?? 0,
      passwordRecipesVault: result.passwordRecipesVault ?? null,
      replaceWallet: Boolean(walletExistsLocally.value && overwriteConfirmed.value),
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
    contactRecords: receivedBundle.value.contactRecords ?? [],
    txNotes: receivedBundle.value.txNotes ?? [],
    shippingProfile: receivedBundle.value.shippingProfile,
    pendingGifts: receivedBundle.value.pendingGifts ?? [],
    blockedSenders: receivedBundle.value.blockedSenders ?? [],
    preferences: receivedBundle.value.preferences ?? null,
    exportedAtUnixMs: receivedBundle.value.exportedAtUnixMs ?? 0,
    passwordRecipesVault: receivedBundle.value.passwordRecipesVault ?? null,
    replaceWallet: Boolean(receivedBundle.value.replaceWallet),
    password: password.value,
  };
  clearReceivedSeed();
  password.value = '';
  confirmation.value = '';
  emit('paired', payload);
}

async function pasteCodeFromClipboard() {
  error.value = '';
  try {
    const text = await navigator.clipboard?.readText?.();
    if (!text || !text.trim()) {
      error.value = 'Clipboard is empty. Copy the pairing link from your other device first.';
      return;
    }
    codeInput.value = text.trim();
  } catch {
    error.value = 'Clipboard paste was blocked by the browser. Paste directly into the field.';
  }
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
  <section class="wallet-pairing" :aria-label="activeMode === 'send' ? 'Send wallet to another device' : 'Receive wallet from another device'">
    <SegmentedToggle
      v-if="canToggleMode"
      :model-value="activeMode"
      aria-label="Pairing direction"
      data-testid="pairing-mode-toggle"
      :disabled="isRunning"
      :options="[
        { value: 'send', label: 'Send Wallet', testId: 'pairing-mode-send' },
        { value: 'receive', label: 'Receive Wallet', testId: 'pairing-mode-receive' },
      ]"
      @update:model-value="selectMode"
    />

    <template v-if="activeMode === 'send'">
      <p class="small muted">
        Transfer your encrypted Lotus wallet, contacts, and Shipping &amp; Contact details to another device or browser extension using a one-time 6-digit PIN.
      </p>

      <p class="small muted pairing-server-note" data-testid="pairing-server-note">
        Server: <strong>{{ serverDisplayHost }}</strong> · Only opaque encrypted messages pass through the server.
      </p>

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
          <label for="vase-pairing-link">Pairing link (PIN kept separate)</label>
          <div class="pairing-input-row">
            <input
              id="vase-pairing-link"
              type="text"
              readonly
              :value="universalPairUrl"
              spellcheck="false"
              data-testid="pairing-universal-url"
            >
            <button
              type="button"
              class="secondary pairing-icon-copy-btn"
              data-testid="pairing-copy-link-btn"
              :aria-label="copied === 'link' ? 'Copied pairing link' : 'Copy pairing link'"
              :title="copied === 'link' ? 'Copied pairing link' : 'Copy pairing link'"
              @click="copyText(universalPairUrl, 'link')"
            >
              <svg v-if="copied === 'link'" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M20 6L9 17l-5-5"/>
              </svg>
              <svg v-else viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
              </svg>
            </button>
          </div>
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
        <div
          v-if="walletExistsLocally"
          class="pairing-overwrite-warning"
          role="alert"
          data-testid="pairing-overwrite-warning"
        >
          <strong>Overwrite warning</strong>
          <p class="small">
            Receiving a wallet from another device will replace the Lotus wallet currently stored on this device. Make sure you have saved your Recovery Code before continuing.
          </p>
          <label class="pairing-overwrite-check">
            <input
              v-model="overwriteConfirmed"
              type="checkbox"
              :disabled="isRunning"
              data-testid="pairing-overwrite-confirm"
            >
            <span class="small">I understand this will replace the existing wallet on this device.</span>
          </label>
        </div>

        <p class="small muted pairing-receive-intro">
          Scan the QR code or enter the pairing link and 6-digit PIN from your other Vase wallet.
        </p>

        <p v-if="scannedServerOverride" class="small muted pairing-server-note" data-testid="pairing-server-note">
          Server: <strong>{{ serverDisplayHost }}</strong>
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
          :auto-start="true"
          :check-recipient="parseVasePairingScan"
          @recipient="onQrScanned"
          @close="showScanner = false"
        />

        <form class="pairing-receive-form" autocomplete="off" @submit.prevent="startReceiving">
          <label for="vase-pairing-code-input">Pairing link or session ID</label>
          <div class="pairing-input-row">
            <input
              id="vase-pairing-code-input"
              v-model="codeInput"
              type="text"
              required
              autocomplete="off"
              spellcheck="false"
              placeholder="Paste pairing link or session ID"
              :disabled="isRunning"
            >
            <button
              type="button"
              class="secondary"
              data-testid="pairing-paste-btn"
              :disabled="isRunning"
              @click="pasteCodeFromClipboard"
            >
              Paste
            </button>
          </div>

          <label for="vase-pairing-pin-input">6-digit PIN</label>
          <input
            id="vase-pairing-pin-input"
            v-model="pinInput"
            type="text"
            inputmode="numeric"
            maxlength="7"
            autocomplete="off"
            placeholder="Enter 6-digit PIN"
            :disabled="isRunning"
          >

          <p v-if="statusText" role="status" class="small pairing-status">{{ statusText }}</p>
          <p v-if="error" role="alert" class="error small">{{ error }}</p>

          <div class="actions">
            <button
              type="submit"
              :disabled="isRunning || !codeInput.trim() || (walletExistsLocally && !overwriteConfirmed)"
            >
              {{ isRunning ? 'Pairing…' : 'Receive wallet' }}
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
.pairing-overwrite-warning {
  display: grid;
  gap: 0.5rem;
  padding: 0.85rem 1rem;
  border-radius: 0.85rem;
  border: 1px solid rgba(245, 158, 11, 0.45);
  background: rgba(245, 158, 11, 0.1);
}
.pairing-overwrite-warning p {
  margin: 0;
}
.pairing-overwrite-check {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  cursor: pointer;
}
.pairing-overwrite-check input {
  width: auto;
  margin-top: 0.2rem;
}
.pairing-server-note,
.pairing-receive-intro {
  margin: 0;
}
.pairing-manual-block,
.pairing-receive-form,
.pairing-password-form,
.ext-web-pair-box {
  display: grid;
  gap: .45rem;
}
.pairing-copy-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.5rem;
}
.pairing-input-row {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 0.5rem;
  align-items: center;
}
.pairing-icon-copy-btn {
  display: inline-grid;
  place-items: center;
  width: 2.75rem;
  min-width: 2.75rem;
  padding: 0;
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
