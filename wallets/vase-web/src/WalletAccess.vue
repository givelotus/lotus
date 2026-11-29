<script setup>
import { nextTick, onMounted, onBeforeUnmount, ref, shallowRef } from 'vue';
import LiveWallet from './LiveWallet.vue';
import { hostedPayments, networkLabel, walletCheckpoint, walletOrigin } from './live-wallet.js';
import { encodeRecoveryCode } from './recovery-code.js';
import { useTestnetAppUpdate } from './testnet-app-update.js';
import { backup, openVault, vaultStatus } from './vault.js';

const props = defineProps({ registration: Promise });
const { updateReady, applying, online, updateError, updated, applyUpdate } =
  useTestnetAppUpdate(props.registration, walletOrigin);

const checkpoint = ref('');
const mode = ref('');
const setupTitle = ref();
const password = ref('');
const confirmation = ref('');
const file = ref();
const recoveryCode = ref('');
const backupError = ref('');
const error = ref('');
const busy = ref(false);
const walletBusy = ref(false);
const seed = shallowRef();
let release;
let timer;
let generation = 0;
let deadline = 0;
const timeout = 5 * 60 * 1000;

async function init() {
  try {
    checkpoint.value = (await walletCheckpoint()).hash;
    mode.value = vaultStatus(checkpoint.value);
    error.value = '';
  } catch { error.value = 'Cannot reach the wallet or its storage.'; }
}
function lock() {
  generation++;
  clearTimeout(timer);
  seed.value?.fill(0);
  seed.value = undefined;
  walletBusy.value = false;
  release?.();
  release = undefined;
  if (checkpoint.value) mode.value = vaultStatus(checkpoint.value);
  password.value = confirmation.value = '';
  file.value = undefined;
  clearSettings();
}
function resetTimer() {
  clearTimeout(timer);
  if (seed.value) {
    deadline = Date.now() + timeout;
    timer = setTimeout(() => walletBusy.value ? resetTimer() : lock(), timeout);
  }
}
async function switchSetup(nextMode) {
  if (busy.value || mode.value === nextMode) return;
  const switching = generation;
  mode.value = nextMode;
  error.value = '';
  password.value = confirmation.value = recoveryCode.value = '';
  file.value = undefined;
  await nextTick();
  if (generation === switching && mode.value === nextMode) setupTitle.value?.focus();
}
async function submit() {
  if (busy.value || applying.value) return;
  error.value = '';
  const opening = generation;
  const selected = mode.value;
  if (['create', 'migrate', 'recover'].includes(selected) && password.value !== confirmation.value) {
    error.value = 'The passwords must match.';
    return;
  }
  busy.value = true;
  try {
    if (!navigator.locks) throw new Error('Open Vase in a browser that supports secure wallet locking.');
    await navigator.locks.request('vase-live-wallet-session', { ifAvailable: true }, async lease => {
      if (!lease) throw new Error('Lock the wallet in the other tab first.');
      if (selected === 'restore' && (!file.value || file.value.size > 8192)) throw new Error('Choose a Vase backup file.');
      const bytes = selected === 'restore' ? await file.value.text() : recoveryCode.value;
      const opened = await openVault(checkpoint.value, password.value, selected, bytes);
      if (opening !== generation) { opened.fill(0); return; }
      password.value = confirmation.value = '';
      file.value = undefined;
      recoveryCode.value = '';
      seed.value = opened;
      resetTimer();
      busy.value = false;
      await new Promise(resolve => { release = resolve; });
    });
  } catch (failure) { error.value = failure.message; }
  finally { busy.value = false; }
}
function updateWhenLocked() {
  if (!seed.value && !busy.value && !walletBusy.value) return applyUpdate();
}
function clearSettings() {
  recoveryCode.value = '';
  backupError.value = '';
}
function toggleRecoveryCode() {
  recoveryCode.value = recoveryCode.value ? '' : encodeRecoveryCode(seed.value, checkpoint.value);
}
function download() {
  backupError.value = '';
  try {
    const url = URL.createObjectURL(new Blob([backup(checkpoint.value)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = hostedPayments ? 'vase-testnet-backup.json' : 'vase-regtest-backup.json';
    try { a.click(); } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
  } catch {
    backupError.value = 'Vase couldn’t download the backup. Check browser storage and try again.';
  }
}
function onVisible() {
  if (!document.hidden && seed.value && Date.now() >= deadline && !walletBusy.value) lock();
}
onMounted(() => {
  window.addEventListener('pagehide', lock);
  document.addEventListener('visibilitychange', onVisible);
  init();
});
onBeforeUnmount(() => {
  window.removeEventListener('pagehide', lock);
  document.removeEventListener('visibilitychange', onVisible);
  lock();
});
</script>

<template>
  <aside v-if="hostedPayments && (updateReady || applying || updated || updateError)" class="update-notice">
    <p role="status">{{ updateError || (applying ? 'Updating Vase…' : updateReady ? seed ? 'Lock your wallet to update Vase.' : 'A Vase update is ready.' : 'Vase is up to date.') }}</p>
    <button v-if="updateReady" type="button" :disabled="applying || !online || busy || walletBusy || Boolean(seed)"
      @click="updateWhenLocked">Update Vase</button>
  </aside>
  <div v-if="seed" @pointerdown="resetTimer" @keydown="resetTimer">
    <LiveWallet :seed="seed" @busy-change="walletBusy = $event" @leave-settings="clearSettings">
      <template #settings>
        <section class="wallet-setting" aria-labelledby="wallet-backup">
          <h2 id="wallet-backup">Back up this wallet</h2>
          <p>Keep the encrypted file and the password you use to unlock this wallet. You’ll need both to restore it.</p>
          <button type="button" @click="download">Download encrypted backup</button>
          <p v-if="backupError" role="alert">{{ backupError }}</p>

          <details class="recovery-options" @toggle="!$event.target.open && (recoveryCode = '')">
            <summary>Recovery code</summary>
            <p>Anyone with this code can restore your wallet and spend its funds. Save it privately.</p>
            <button type="button" :disabled="walletBusy" :aria-expanded="Boolean(recoveryCode)"
              aria-controls="wallet-recovery-code" @click="toggleRecoveryCode">
              {{ recoveryCode ? 'Hide recovery code' : 'Show recovery code' }}
            </button>
            <div id="wallet-recovery-code">
              <label v-if="recoveryCode" class="recovery-code">Vase recovery code
                <textarea readonly rows="4" autocomplete="off" spellcheck="false" :value="recoveryCode"></textarea>
              </label>
            </div>
          </details>
        </section>

        <section class="wallet-setting" aria-labelledby="wallet-restore">
          <h2 id="wallet-restore">Restore a wallet</h2>
          <p>Open this Vase address in a separate browser profile or on another device. On the setup screen, choose
            <strong>Use a backup</strong> or <strong>Use a recovery code</strong> before creating a wallet in that browser profile.</p>
          <p>A backup restores the key. Confirmed payments load from the network. Keep the original wallet until pending payments settle.</p>
        </section>

        <section class="wallet-setting" aria-labelledby="wallet-lock">
          <h2 id="wallet-lock">Lock this wallet</h2>
          <button type="button" class="secondary" :disabled="walletBusy" @click="lock">Lock wallet</button>
        </section>
      </template>
    </LiveWallet>
  </div>
  <main v-else class="wallet panel">
    <p class="fixture">{{ networkLabel }}</p>
    <h1 ref="setupTitle" tabindex="-1">{{ { unlock: 'Unlock your wallet', create: 'Create your wallet', migrate: 'Protect your existing wallet', restore: 'Restore your wallet', recover: 'Import recovery code' }[mode] || 'Opening wallet' }}</h1>
    <form v-if="mode" @submit.prevent="submit">
      <p v-if="mode === 'restore'">Choose your encrypted Vase backup and enter the wallet password used at the time of the backup.</p>
      <p v-else-if="mode === 'recover'">Enter your Vase recovery code for this network, then choose a new password to protect the wallet on this device.</p>
      <p v-else-if="mode === 'create' || mode === 'migrate'">Choose a password to protect your disposable wallet. Keep your encrypted backup and password so you can restore it on another device.</p>
      <p v-if="['restore', 'recover'].includes(mode)">Restoring brings back your balance and confirmed payments. For a sent payment, Vase can show how much left your wallet. The original recipient and fee breakdown are kept in the browser you sent it from.</p>
      <label v-if="mode === 'restore'">Backup file<input type="file" required accept=".json,application/json" @change="file = $event.target.files[0]"></label>
      <label v-if="mode === 'recover'">Vase recovery code<textarea v-model="recoveryCode" required maxlength="180" autocomplete="off" autocapitalize="off" spellcheck="false"></textarea></label>
      <label>Wallet password<input v-model="password" type="password" required :autocomplete="['create','migrate','recover'].includes(mode) ? 'new-password' : 'current-password'"></label>
      <label v-if="['create','migrate','recover'].includes(mode)">Confirm password<input v-model="confirmation" type="password" required autocomplete="new-password"></label>
      <div class="actions"><button :disabled="busy || applying">{{ { unlock:'Unlock wallet', create:'Create wallet', migrate:'Protect wallet', restore:'Restore wallet', recover:'Restore from code' }[mode] }}</button>
      <button v-if="['create','restore','recover'].includes(mode)" type="button" :disabled="busy" @click="switchSetup(mode === 'create' ? 'restore' : 'create')">{{ mode === 'create' ? 'Use a backup' : 'Create a new wallet' }}</button>
      <button v-if="mode === 'create'" type="button" :disabled="busy" @click="switchSetup('recover')">Use a recovery code</button></div>
    </form>
    <p role="alert">{{ error }}</p>
    <button v-if="!mode && error" @click="init">Retry</button>
  </main>
</template>
<style scoped>
.update-notice { display:flex; justify-content:center; align-items:center; flex-wrap:wrap; gap:.5rem; padding:.5rem 1rem; }
.update-notice p { margin:0; }
.wallet-setting { padding: 1rem 0; overflow-wrap: anywhere; }
.wallet-setting + .wallet-setting { border-top: 1px solid #ffffff63; }
.wallet-setting h2 { margin: 0 0 .55rem; font-size: 1.12rem; }
.recovery-options { margin-top: .75rem; }
.recovery-code textarea { resize: none; }
</style>
