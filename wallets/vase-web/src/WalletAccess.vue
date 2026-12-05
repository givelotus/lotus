<script setup>
import { defineAsyncComponent, h, onMounted, onBeforeUnmount, ref, shallowRef } from 'vue';
import { hostedPayments, networkLabel, walletCheckpoint, walletOrigin } from './wallet-profile.js';
import { encodeRecoveryCode, encodeRecoveryShares } from './recovery-code.js';
import { useTestnetAppUpdate } from './testnet-app-update.js';
import { extractPaymentRequestHash } from './pay-request.js';
import { archiveVault, backup, openVault, vaultStatus } from './vault.js';

const loadWallet = () => import('./LiveWallet.vue');
const LiveWallet = defineAsyncComponent({
  loader: loadWallet,
  delay: 0,
  loadingComponent: () => h('p', { class: 'wallet wallet-startup', role: 'status' }, 'Opening wallet…'),
  errorComponent: () => h('main', { class: 'wallet wallet-startup' }, [
    h('p', { role: 'alert' }, 'Vase couldn’t load the wallet.'),
    h('a', { href: location.href }, 'Reload Vase'),
  ]),
});

const props = defineProps({ registration: Promise });
const { updateReady, applying, online, updateError, updated, applyUpdate } =
  useTestnetAppUpdate(props.registration, walletOrigin);

const checkpoint = ref('');
const mode = ref('');
const password = ref('');
const confirmation = ref('');
const file = ref();
const recoveryCode = ref('');
const recoverySharesInput = ref('');
const recoveryBackupMode = ref('single');
const shareThreshold = ref(2);
const shareCount = ref(3);
const recoveryShares = ref([]);
const shareCounts = Array.from({ length: 8 }, (_, index) => index + 2);
const thresholdOptions = [2, 3, 4, 5];
const eraseConfirm = ref('');
const pendingPaymentRequest = ref(null);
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
  eraseConfirm.value = '';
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
async function submit() {
  if (busy.value || applying.value) return;
  error.value = '';
  const opening = generation;
  const selected = mode.value;
  if (['create', 'migrate', 'recover', 'recover-shares'].includes(selected) && password.value !== confirmation.value) {
    error.value = 'The passwords must match.';
    return;
  }
  busy.value = true;
  void loadWallet().catch(() => {});
  try {
    if (!navigator.locks) throw new Error('Open Vase in a browser that supports secure wallet locking.');
    await navigator.locks.request('vase-live-wallet-session', { ifAvailable: true }, async lease => {
      if (!lease) throw new Error('Lock the wallet in the other tab first.');
      if (selected === 'restore' && (!file.value || file.value.size > 8192)) throw new Error('Choose a Vase backup file.');
      const bytes = selected === 'restore' ? await file.value.text()
        : selected === 'recover-shares' ? recoverySharesInput.value.split(/\s+/).filter(Boolean)
          : recoveryCode.value;
      const opened = await openVault(checkpoint.value, password.value, selected, bytes);
      if (opening !== generation) { opened.fill(0); return; }
      password.value = confirmation.value = '';
      file.value = undefined;
      recoveryCode.value = '';
      recoverySharesInput.value = '';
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
  recoveryShares.value = [];
  backupError.value = '';
}
function toggleRecoveryCode() {
  if (recoveryCode.value || recoveryShares.value.length) {
    recoveryCode.value = '';
    recoveryShares.value = [];
    return;
  }
  backupError.value = '';
  try {
    if (recoveryBackupMode.value === 'single') {
      recoveryCode.value = encodeRecoveryCode(seed.value, checkpoint.value);
    } else {
      recoveryShares.value = encodeRecoveryShares(seed.value, checkpoint.value, shareThreshold.value, shareCount.value);
    }
  } catch (failure) {
    backupError.value = failure.message;
  }
}
function setRecoveryBackupMode(mode) {
  recoveryBackupMode.value = mode;
  recoveryCode.value = '';
  recoveryShares.value = [];
  backupError.value = '';
}
function updateShareThreshold() {
  if (shareCount.value < shareThreshold.value) shareCount.value = shareThreshold.value;
  recoveryShares.value = [];
}
async function copyRecoveryShare(share, index) {
  try {
    await navigator.clipboard.writeText(share);
    backupError.value = `Recovery share ${index + 1} copied.`;
  } catch {
    backupError.value = `Select and copy recovery share ${index + 1}.`;
  }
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
function resetActiveWallet() {
  if (busy.value || eraseConfirm.value !== 'ERASE') return;
  error.value = '';
  backupError.value = '';
  try {
    archiveVault(checkpoint.value);
    mode.value = vaultStatus(checkpoint.value);
    password.value = confirmation.value = '';
    file.value = undefined;
    recoveryCode.value = '';
    recoveryShares.value = [];
    recoverySharesInput.value = '';
    eraseConfirm.value = '';
  } catch (failure) {
    error.value = failure.message;
  }
}
function onVisible() {
  if (!document.hidden && seed.value && Date.now() >= deadline && !walletBusy.value) lock();
}
onMounted(() => {
  const payRequest = extractPaymentRequestHash(window.location.hash);
  if (payRequest) {
    pendingPaymentRequest.value = payRequest;
    history.replaceState(null, '', window.location.pathname + window.location.search);
  }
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
    <LiveWallet :seed="seed" :checkpoint="checkpoint" :payment-request="pendingPaymentRequest" @busy-change="walletBusy = $event"
      @leave-settings="clearSettings" @consume-payment-request="pendingPaymentRequest = null">
      <template #settings>
        <section class="wallet-setting" aria-labelledby="wallet-backup">
          <h2 id="wallet-backup">Back up this wallet</h2>
          <p>Keep the encrypted file and the password you use to unlock this wallet. You’ll need both to restore it.</p>
          <button type="button" @click="download">Download encrypted backup</button>
          <p v-if="backupError" role="alert" class="error">{{ backupError }}</p>

          <details class="recovery-options" @toggle="!$event.target.open && clearSettings()">
            <summary>Recovery code</summary>
            <p v-if="recoveryBackupMode === 'single'">This single Codex32 code restores your wallet without its old password. Anyone with the code can spend your funds. Keep it private.</p>
            <p v-else>Frank Codex32 shares restore this wallet without its old password. Any {{ shareThreshold }} of {{ shareCount }} shares can restore it. Store the shares separately; anyone with enough shares can spend your funds.</p>
            <label for="wallet-recovery-mode">Recovery format</label>
            <select id="wallet-recovery-mode" :value="recoveryBackupMode" :disabled="walletBusy" @change="setRecoveryBackupMode($event.target.value)">
              <option value="single">One recovery code</option>
              <option value="shares">N-of-K recovery shares</option>
            </select>
            <div v-if="recoveryBackupMode === 'shares'" class="recovery-share-options">
              <label for="wallet-recovery-threshold">Shares needed (N)</label>
              <select id="wallet-recovery-threshold" v-model.number="shareThreshold" :disabled="walletBusy" @change="updateShareThreshold">
                <option v-for="threshold in thresholdOptions" :key="threshold" :value="threshold">{{ threshold }}</option>
              </select>
              <label for="wallet-recovery-count">Total shares (K)</label>
              <select id="wallet-recovery-count" v-model.number="shareCount" :disabled="walletBusy" @change="recoveryShares = []">
                <option v-for="count in shareCounts.filter(value => value >= shareThreshold)" :key="count" :value="count">{{ count }}</option>
              </select>
            </div>
            <button type="button" class="secondary" :disabled="walletBusy" :aria-expanded="Boolean(recoveryCode || recoveryShares.length)"
              aria-controls="wallet-recovery-code" @click="toggleRecoveryCode">
              {{ recoveryCode || recoveryShares.length ? (recoveryBackupMode === 'single' ? 'Hide recovery code' : 'Hide recovery shares') : (recoveryBackupMode === 'single' ? 'Show recovery code' : 'Create recovery shares') }}
            </button>
            <div id="wallet-recovery-code">
              <label v-if="recoveryCode" class="recovery-code">Vase recovery code
                <textarea readonly rows="4" autocomplete="off" spellcheck="false" :value="recoveryCode"></textarea>
              </label>
              <div v-for="(share, index) in recoveryShares" :key="index" class="recovery-share">
                <label :for="`wallet-recovery-share-${index}`">Vase recovery share {{ index + 1 }} of {{ shareCount }}</label>
                <textarea :id="`wallet-recovery-share-${index}`" readonly rows="3" autocomplete="off" spellcheck="false" :value="share"></textarea>
                <button type="button" class="text-button" @click="copyRecoveryShare(share, index)">Copy share {{ index + 1 }}</button>
              </div>
            </div>
          </details>
        </section>

        <section class="wallet-setting" aria-labelledby="wallet-restore">
          <h2 id="wallet-restore">Restore a wallet</h2>
          <p>Open this Vase address in a separate browser profile or on another device. On the setup screen, choose
            <strong>Use a backup</strong>, <strong>Use a recovery code</strong>, or <strong>Use recovery shares</strong> before creating a wallet there.</p>
          <p>A backup restores the key. Confirmed payments load from the network. Keep the original wallet until pending payments settle.</p>
        </section>

        <section class="wallet-setting" aria-labelledby="wallet-lock">
          <h2 id="wallet-lock">Lock this wallet</h2>
          <button type="button" class="secondary" :disabled="walletBusy" @click="lock">Lock wallet</button>
        </section>
      </template>
    </LiveWallet>
  </div>
  <main v-else class="wallet panel wallet-access">
    <header class="access-header">
      <p class="access-brand">Vase</p>
      <p class="network-pill">{{ networkLabel }}</p>
    </header>
    <h1>{{ { unlock: 'Unlock your wallet', create: 'Create your wallet', migrate: 'Protect your existing wallet', restore: 'Restore your wallet', recover: 'Import recovery code', 'recover-shares': 'Restore from recovery shares' }[mode] || 'Opening wallet' }}</h1>
    <form v-if="mode" method="post" autocomplete="on" @submit.prevent="submit">
      <p v-if="mode === 'restore'" class="muted">Choose your encrypted Vase backup and enter the wallet password used at the time of the backup.</p>
      <p v-else-if="mode === 'recover'" class="muted">Enter your Vase recovery code for this network, then choose a new password to protect the wallet on this device.</p>
      <p v-else-if="mode === 'recover-shares'" class="muted">Enter exactly the required number of Vase recovery shares, one per line, then choose a new password for this device.</p>
      <p v-else-if="mode === 'create' || mode === 'migrate'" class="muted">Vase keeps your Lotus keys encrypted on this device. Choose a password to protect your wallet.</p>
      <p v-if="['restore', 'recover'].includes(mode)" class="small muted">Restoring brings back your balance and confirmed payments. For a sent payment, Vase can show how much left your wallet. The original recipient and fee breakdown are kept in the browser you sent it from.</p>
      <label v-if="mode === 'restore'">Backup file<input type="file" required accept=".json,application/json" @change="file = $event.target.files[0]"></label>
      <label v-if="mode === 'recover'">Vase recovery code<textarea v-model="recoveryCode" required rows="3" maxlength="180" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="ms10vases…"></textarea></label>
      <label v-if="mode === 'recover-shares'" for="vase-recovery-shares">Vase recovery shares<textarea id="vase-recovery-shares" v-model="recoverySharesInput" required rows="6" maxlength="1800" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Paste each share on a separate line"></textarea></label>
      <label for="vase-password">Wallet password</label>
      <input id="vase-password" v-model="password" name="password" type="password" required
        :autocomplete="['create','migrate','recover','recover-shares'].includes(mode) ? 'new-password' : 'current-password'">
      <template v-if="['create','migrate','recover','recover-shares'].includes(mode)">
        <label for="vase-password-confirmation">Confirm password</label>
        <input id="vase-password-confirmation" v-model="confirmation" name="password-confirmation"
          type="password" required autocomplete="new-password">
      </template>
      <div class="actions" :class="{ 'unlock-actions': mode === 'unlock' }"><button :disabled="busy || applying">{{ { unlock:'Unlock wallet', create:'Create wallet', migrate:'Protect wallet', restore:'Restore wallet', recover:'Restore from code', 'recover-shares':'Restore from shares' }[mode] }}</button>
      <button v-if="['create','restore','recover','recover-shares'].includes(mode)" type="button" class="secondary" :disabled="busy" @click="mode = mode === 'create' ? 'restore' : 'create'; error = ''; password = confirmation = recoveryCode = recoverySharesInput = ''">{{ mode === 'create' ? 'Use a backup' : 'Create a new wallet' }}</button>
      <button v-if="mode === 'create'" type="button" class="text-button" :disabled="busy" @click="mode = 'recover'; error = ''; password = confirmation = ''">Use a recovery code</button>
      <button v-if="mode === 'create'" type="button" class="text-button" :disabled="busy" @click="mode = 'recover-shares'; error = ''; password = confirmation = ''">Use recovery shares</button>
      <button v-if="mode === 'recover'" type="button" class="text-button" :disabled="busy" @click="mode = 'recover-shares'; error = ''; password = confirmation = recoveryCode = ''">Use recovery shares</button>
      <button v-if="mode === 'recover-shares'" type="button" class="text-button" :disabled="busy" @click="mode = 'recover'; error = ''; password = confirmation = recoverySharesInput = ''">Use a recovery code</button></div>
    </form>
    <p role="alert" class="error">{{ error }}</p>
    <button v-if="!mode && error" @click="init">Retry</button>
    <details v-if="mode === 'unlock'" class="unlock-help" @toggle="!$event.target.open && (eraseConfirm = '', backupError = '')">
      <summary>Switch or reset wallet in this browser</summary>
      <div class="unlock-help-body">
        <p class="small muted">Vase cannot reset or recover a forgotten password.</p>
        <p class="small muted">Forgot your password? A Codex32 recovery code or enough recovery shares can restore without the old password. An encrypted backup file still requires its password.</p>
        <p class="small muted">Download your locked encrypted backup first. Resetting archives this wallet out of the active slot and lets you create or restore another wallet in this browser.</p>
        <button type="button" class="secondary unlock-backup-btn" :disabled="busy" @click="download">Download locked encrypted backup</button>
        <p v-if="backupError" role="alert" class="error">{{ backupError }}</p>
        <div class="unlock-reset">
          <label for="vase-erase-confirm">Type ERASE to confirm</label>
          <input id="vase-erase-confirm" v-model="eraseConfirm" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ERASE" :disabled="busy">
          <button type="button" class="danger" :disabled="busy || eraseConfirm !== 'ERASE'" @click="resetActiveWallet">Reset active wallet</button>
        </div>
      </div>
    </details>
  </main>
</template>
<style scoped>
.update-notice {
  display: flex;
  justify-content: center;
  align-items: center;
  flex-wrap: wrap;
  gap: .5rem;
  padding: .6rem 1rem;
  background: var(--bg-surface-elevated);
  border-bottom: 1px solid var(--border-subtle);
}
.update-notice p { margin: 0; font-size: .9rem; color: var(--text-label); }
.access-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: .75rem;
  flex-wrap: wrap;
  margin-bottom: 1rem;
  padding-bottom: .85rem;
  border-bottom: 1px solid var(--border-subtle);
}
.access-brand {
  margin: 0;
  font-size: 1.3rem;
  font-weight: 800;
  letter-spacing: -.02em;
  color: var(--text-primary);
}
.wallet-setting { padding: 1rem 0; overflow-wrap: anywhere; }
.wallet-setting + .wallet-setting { border-top: 1px solid var(--border-subtle); }
.wallet-setting h2 { margin: 0 0 .55rem; font-size: 1.12rem; }
.recovery-options { margin-top: .75rem; }
.recovery-code textarea { resize: none; }
.unlock-help {
  margin-top: 1.1rem;
  padding-top: .75rem;
  border-top: 1px solid var(--border-subtle);
}
.unlock-help summary { font-size: .88rem; color: var(--text-secondary); }
.unlock-help-body { display: grid; gap: .6rem; padding-top: .4rem; }
.unlock-help-body p { margin: 0; }
.unlock-backup-btn { width: 100%; }
.unlock-reset {
  display: grid;
  gap: .55rem;
  margin-top: .35rem;
  padding-top: .75rem;
  border-top: 1px solid var(--border-subtle);
}
.recovery-share-options, .recovery-share {
  display: grid;
  gap: .45rem;
  margin-block: .8rem;
}
.recovery-share textarea { resize: vertical; }
.recovery-share .text-button { justify-self: start; }
.unlock-reset label { margin: 0; }
.danger {
  width: 100%;
  background: rgba(239, 68, 68, 0.16);
  color: #fecaca;
  border: 1px solid rgba(239, 68, 68, 0.42);
  box-shadow: none;
}
.danger:hover:not(:disabled) {
  background: rgba(239, 68, 68, 0.28);
  color: #ffffff;
  border-color: rgba(248, 113, 113, 0.65);
  box-shadow: none;
}
.wallet-access .actions.unlock-actions button { width: 100%; }
@media (min-width: 52rem) {
  .wallet-access {
    min-height: 0;
    max-width: 30rem;
    margin: 2.5rem auto;
    border: 1px solid var(--border-subtle);
    border-radius: 1rem;
    background: var(--bg-surface);
    box-shadow: var(--shadow-card);
    padding: 1.65rem 1.75rem;
  }
  .wallet-access .actions { display: flex; flex-wrap: wrap; }
  .wallet-access .actions.unlock-actions button { width: 100%; }
}
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
</style>
