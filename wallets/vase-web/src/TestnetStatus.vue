<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { liveConnectOrigin, profileIdentityFailure } from './connect-check.js';
import { selectTestnetReviewProfile } from './testnet-review-profile.js';

const profileId = import.meta.env.VITE_VASE_TESTNET_REVIEW_PROFILE;
const profile = selectTestnetReviewProfile(profileId);
const checkpoint = import.meta.env.VITE_VASE_TESTNET_REVIEW_CHECKPOINT;
const explorer = `http://127.0.0.1:${Number(import.meta.env.VITE_VASE_EXPLORER_PORT ?? 4182)}/`;
const connected = ref(null);
const busy = ref(true);
const error = ref('');
let attempt;

async function scan() {
  attempt?.abort();
  const current = new AbortController();
  attempt = current;
  busy.value = true;
  error.value = '';
  connected.value = null;
  try {
    if (location.origin !== liveConnectOrigin) throw new Error('Open this preview at its configured address.');
    const response = await fetch('/node-profile', { cache: 'no-store', signal: current.signal });
    if (!response.ok) throw new Error('The testnet connection could not be verified.');
    const result = await response.json();
    if (!/^[a-f0-9]{64}$/.test(checkpoint ?? '') || result.profileId !== profileId
        || result.expectedCheckpoint !== checkpoint || profileIdentityFailure(result, profile, true)) {
      throw new Error('The node does not match this testnet preview.');
    }
    if (!current.signal.aborted) connected.value = result;
  } catch (failure) {
    if (!current.signal.aborted) error.value = failure.message;
  } finally {
    if (!current.signal.aborted) busy.value = false;
  }
}

onMounted(scan);
onBeforeUnmount(() => attempt?.abort());
</script>

<template>
  <main class="testnet-status" aria-labelledby="testnet-title">
    <h1 id="testnet-title">Vase testnet status</h1>
    <p>This private preview checks the network and opens the explorer. Wallet setup and payments require separate approval.</p>
    <p v-if="busy" role="status">Checking the node and explorer index…</p>
    <p v-else-if="error" role="alert">{{ error }}</p>
    <template v-else-if="connected">
      <p role="status">Connected to the private Lotus V2 testnet.</p>
      <dl>
        <dt>Latest block</dt><dd>{{ connected.rpcAfter.blocks }}</dd>
        <dt>Connected peers</dt><dd>{{ connected.peerCount }}</dd>
      </dl>
      <a class="explorer-link" :href="explorer + '#/blocks/' + connected.explorer.indexed_anchor.block_id">
        View this block in the explorer
      </a>
      <details>
        <summary>Network details</summary>
        <dl>
          <dt>Profile</dt><dd>{{ profileId }}</dd>
          <dt>Block 1 checkpoint</dt><dd><code>{{ connected.checkpoint.hash }}</code></dd>
          <dt>Pinned profile source</dt><dd><code>{{ profile.source_commit }}</code></dd>
        </dl>
      </details>
    </template>
    <button type="button" :disabled="busy" @click="scan">Check connection</button>
  </main>
</template>

<style scoped>
.testnet-status { max-inline-size: 34rem; margin: 2rem auto; padding: 0 1rem; }
h1 { line-height: 1.12; }
dt { font-weight: 600; }
dd { margin: 0 0 .7rem; overflow-wrap: anywhere; }
.explorer-link {
  display: inline-grid;
  place-items: center;
  min-block-size: 44px;
  max-inline-size: 100%;
  padding: .4rem .8rem;
  border-radius: 14px;
  background: white;
  color: #540094;
  font-weight: 650;
  text-align: center;
}
details { margin: 1rem 0; }
</style>
