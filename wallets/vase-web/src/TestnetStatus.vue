<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { liveConnectOrigin, profileIdentityFailure } from './connect-check.js';
import { gatewayChainProfile, selectVaseTestnetProfile } from './testnet-review-profile.js';
import { resolveWalletOrigin } from './account-realm.js';
import { useTestnetAppUpdate } from './testnet-app-update.js';

const props = defineProps({ registration: Promise });

const profileId = import.meta.env.VITE_VASE_TESTNET_REVIEW_PROFILE;
const hosted = import.meta.env.VITE_VASE_HOSTED_TESTNET === '1';
const profile = selectVaseTestnetProfile(profileId, hosted);
const statusOrigin = resolveWalletOrigin({
  hosted,
  sharedAccounts:hosted && import.meta.env.VITE_VASE_HOSTED_PAYMENTS==='1'
    && import.meta.env.VITE_VASE_SHARED_ACCOUNT==='1',
  realmConfig:import.meta.env.VITE_LOTUS_ACCOUNT_REALMS,
  currentOrigin:location.origin,
  legacyHostedOrigin:import.meta.env.VITE_VASE_WALLET_ORIGIN,
  localOrigin:liveConnectOrigin,
});
const { updateReady, applying, online, updateError, updated, applyUpdate, retryUpdateCheck } = useTestnetAppUpdate(props.registration, statusOrigin);
const explorer = hosted
  ? (import.meta.env.VITE_VASE_EXPLORER_ORIGIN ? `${import.meta.env.VITE_VASE_EXPLORER_ORIGIN.replace(/\/$/, '')}/` : 'https://explorer.lotus.net/')
  : `http://127.0.0.1:${Number(import.meta.env.VITE_VASE_EXPLORER_PORT ?? 4182)}/`;
const connected = ref(null);
const busy = ref(true);
const error = ref('');
const verifiedPanel = ref(null);
const checkButton = ref(null);
const detailsOpen = ref(false);
const recheckDelay = 20_000;
let attempt;
let nextCheck;

function stopRechecking() {
  clearTimeout(nextCheck);
  const previous = attempt;
  attempt = undefined;
  previous?.abort();
}

function checkWhenVisible() {
  if (document.visibilityState !== 'visible') {
    stopRechecking();
    return;
  }
  clearConnection();
  void scan();
}

function clearConnection() {
  if (verifiedPanel.value?.contains(document.activeElement)) {
    checkButton.value?.focus({ preventScroll: true });
  }
  connected.value = null;
}

function markOffline() {
  stopRechecking();
  busy.value = false;
  clearConnection();
  error.value = 'You’re offline. Vase will check the testnet when your connection returns.';
}

async function scan() {
  stopRechecking();
  if (!navigator.onLine) {
    markOffline();
    return;
  }
  const current = new AbortController();
  attempt = current;
  busy.value = true;
  error.value = '';
  let timedOut = false;
  const deadline = setTimeout(() => {
    timedOut = true;
    current.abort();
  }, 15_000);
  try {
    if (!statusOrigin || location.origin !== statusOrigin) throw new Error('Open this preview at its configured address.');
    const response = await fetch('/node-profile', { cache: 'no-store', signal: current.signal });
    if (!response.ok) throw new Error('The testnet connection could not be verified.');
    const result = await response.json();
    // The gateway names the chain instance it verified; the bundle supplies
    // only the network facts that every instance of this testnet shares.
    let chainProfile;
    try { chainProfile = gatewayChainProfile(profile, result); } catch { chainProfile = null; }
    if (!chainProfile || result.profileId !== profileId || profileIdentityFailure(result, chainProfile, true)) {
      throw new Error('The node does not match this testnet preview.');
    }
    if (!current.signal.aborted) connected.value = result;
  } catch (failure) {
    if (attempt === current && (!current.signal.aborted || timedOut)) {
      clearConnection();
      error.value = timedOut || failure.name === 'TypeError'
        ? 'The testnet connection could not be verified.' : failure.message;
    }
  } finally {
    clearTimeout(deadline);
    if (attempt === current && (!current.signal.aborted || timedOut)) {
      busy.value = false;
      if (document.visibilityState === 'visible') {
        nextCheck = setTimeout(() => {
          if (document.visibilityState === 'visible') void scan();
        }, recheckDelay);
      }
    }
  }
}

function restore(event) {
  if (event.persisted) checkWhenVisible();
}

onMounted(() => {
  window.addEventListener('offline', markOffline);
  window.addEventListener('online', checkWhenVisible);
  window.addEventListener('pageshow', restore);
  document.addEventListener('visibilitychange', checkWhenVisible);
  checkWhenVisible();
});
onBeforeUnmount(() => {
  window.removeEventListener('offline', markOffline);
  window.removeEventListener('online', checkWhenVisible);
  window.removeEventListener('pageshow', restore);
  document.removeEventListener('visibilitychange', checkWhenVisible);
  stopRechecking();
});
</script>

<template>
  <main class="testnet-status" aria-labelledby="testnet-title">
    <h1 id="testnet-title">Vase testnet status</h1>
    <p v-if="hosted">Check the network and open the matching block in the explorer. {{ connected?.walletPayments ? 'You can also open Vase to receive and send test XPI.' : 'Payments are unavailable in this view.' }}</p>
    <p v-else>This private preview checks the network and opens the explorer. Wallet setup and payments require separate approval.</p>
    <p role="status">{{ busy
      ? connected ? 'Checking again. The explorer link opens the last verified block.' : 'Checking the node and explorer index…'
      : connected ? (hosted ? 'Connected to the Lotus testnet.' : 'Connected to the private Lotus testnet.') : '' }}</p>
    <p role="alert">{{ error }}</p>
    <div :class="{ 'app-update': updateReady || applying || updateError || updated }">
      <p role="status">{{ applying ? 'Updating Vase…' : updateReady
        ? online ? 'An update is ready.' : 'Reconnect to update Vase.'
        : updated ? 'Vase has updated.' : '' }}</p>
      <p role="alert">{{ updateError }}</p>
      <button v-if="updateReady || applying || updateError" type="button" :aria-disabled="applying || !online"
        @click="updateReady ? applyUpdate() : retryUpdateCheck()">
        {{ updateReady || applying ? 'Update Vase' : 'Check for app update' }}
      </button>
    </div>
    <div v-if="connected" ref="verifiedPanel">
      <a v-if="connected.walletPayments" class="explorer-link" href="/">Open Vase wallet</a>
      <dl>
        <dt>{{ busy ? 'Last verified block' : 'Latest block' }}</dt><dd>{{ connected.rpcAfter.blocks }}</dd>
        <dt>Connected peers</dt><dd>{{ connected.peerCount }}</dd>
      </dl>
      <a class="explorer-link" :href="explorer + '#/blocks/' + connected.explorer.indexed_anchor.block_id">
        View this block in the explorer
      </a>
      <details :open="detailsOpen" @toggle="detailsOpen = $event.currentTarget.open">
        <summary>Network details</summary>
        <dl>
          <dt>Profile</dt><dd>{{ profileId }}</dd>
          <dt>Block 1 checkpoint</dt><dd><code>{{ connected.checkpoint.hash }}</code></dd>
          <dt>Pinned profile source</dt><dd><code>{{ profile.source_commit }}</code></dd>
        </dl>
      </details>
    </div>
    <button ref="checkButton" type="button" :aria-disabled="busy" @click="!busy && scan()">Check connection</button>
  </main>
</template>

<style scoped>
.testnet-status { max-inline-size: 34rem; margin: 2rem auto; padding: 0 1rem; }
h1 { line-height: 1.12; }
p:empty { margin: 0; }
.app-update { margin-block: 1rem; }
dt { font-weight: 600; }
dd { margin: 0 0 .7rem; overflow-wrap: anywhere; }
.explorer-link {
  display: inline-grid;
  place-items: center;
  min-block-size: 44px;
  max-inline-size: 100%;
  padding: .5rem 1.05rem;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  background: #f8fafc;
  color: #0b0e14;
  font-weight: 650;
  text-align: center;
  text-decoration: none;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.65), 0 4px 12px rgba(0, 0, 0, 0.28);
  transition: transform 140ms ease, background-color 140ms ease, box-shadow 140ms ease;
}
.explorer-link:hover {
  background: #ffffff;
  transform: translateY(-1px);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.8), 0 6px 16px rgba(0, 0, 0, 0.36);
}
details { margin: 1rem 0; }
</style>
