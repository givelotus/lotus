<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { BrowserPoolMiner, RetryablePoolWorkError } from '../../node-pwa/src/lib/browser-pool-miner.js';
import { POOL_JOB_RETRY, poolUnpaidWeight, poolWorkerPayout } from '../../node-pwa/src/lib/pool-mining.js';
import CompactAddress from './CompactAddress.vue';

const props = defineProps({
  address: { type: String, required: true },
  checkpoint: { type: String, default: '' },
  networkName: { type: String, default: 'Lotus' },
  explorerOrigin: { type: String, default: '' },
});

const emit = defineEmits(['mining-active', 'mining-status', 'payout', 'pool-block']);

const POOL_ENDPOINT = '/mining/pool';
const SCOPE_HEADER = 'x-lotus-mining-session';
const RENEW_AFTER_MS = 9 * 60 * 1000;

const gpu = ref(false);
const intensity = ref(50);
const reviewed = ref(null);
const termsLoading = ref(false);
const termsError = ref('');
const serverUnavailable = ref(false);

const running = ref(false);
const poolBusy = ref(false);
const reserving = ref(false);
const canceling = ref(false);
const releaseState = ref('idle');
const poolStatus = ref('');
const poolError = ref('');

const hashRate = ref(0);
const acceptedShares = ref(null);
const estimateAtoms = ref(null);
const paidNextBlock = ref(null);
const unpaidWeight = ref(null);
const poolJobPayout = ref(null);
const poolBlockHeld = ref(false);
const payout = ref(null);
const payoutStatus = ref(null);
const atomicUnits = ref('1000000');

const startControl = ref(null);
const stopControl = ref(null);
const retryControl = ref(null);
const statusElement = ref(null);
const errorElement = ref(null);

let termsController;
let epoch = 0;
let poolSession = null;
let sessionScope = '';
let sessionToRelease = null;
let sessionToReleaseScope = '';
let miner = null;

const canStop = computed(() => running.value || (Boolean(reviewed.value) && poolBusy.value && !canceling.value));
const statusPhase = computed(() => {
  if (poolError.value && !running.value && !poolBusy.value) return 'error';
  if (canceling.value || releaseState.value === 'releasing') return 'stopping';
  if (running.value) return 'mining';
  if (poolBusy.value || reserving.value) return 'starting';
  return 'idle';
});
const statusLabel = computed(() => ({
  idle: 'Idle',
  starting: 'Starting',
  mining: 'Mining',
  stopping: 'Stopping',
  error: 'Error',
})[statusPhase.value]);

const formattedHashRate = computed(() => {
  const rate = hashRate.value;
  if (!Number.isFinite(rate) || rate <= 0) return '0 H/s';
  if (rate >= 1e9) return `${(rate / 1e9).toFixed(2)} GH/s`;
  if (rate >= 1e6) return `${(rate / 1e6).toFixed(2)} MH/s`;
  if (rate >= 1e3) return `${(rate / 1e3).toFixed(1)} kH/s`;
  return `${Math.round(rate)} H/s`;
});

const activePayoutAddress = ref('');
const displayAddress = computed(() => activePayoutAddress.value || props.address);

watch(canStop, (active) => emit('mining-active', Boolean(active)));
watch([canStop, statusPhase, formattedHashRate], ([active, phase, rate]) => {
  emit('mining-status', {
    active: Boolean(active),
    phase,
    hashRate: active && hashRate.value > 0 ? rate : '',
  });
}, { immediate: true });

function formatAmount(value) {
  const atoms = BigInt(value);
  const units = BigInt(atomicUnits.value);
  const decimals = Math.max(0, atomicUnits.value.length - 1);
  const fraction = decimals
    ? (atoms % units).toString().padStart(decimals, '0').replace(/0+$/, '')
    : '';
  return (atoms / units).toString() + (fraction ? `.${fraction}` : '');
}

function setIntensity(event) {
  const value = event.currentTarget.valueAsNumber;
  if (!Number.isInteger(value) || value < 10 || value > 100) return;
  intensity.value = value;
  miner?.setIntensity(value);
}

async function poolAction(body, { signal, keepalive = false, scope = sessionScope } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (scope) headers[SCOPE_HEADER] = scope;
  const response = await fetch(POOL_ENDPOINT, {
    method: 'POST',
    cache: 'no-store',
    credentials: 'same-origin',
    keepalive,
    signal,
    headers,
    body: JSON.stringify(body),
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  const nextScope = response.headers.get(SCOPE_HEADER);
  if (response.ok) {
    if (body.action === 'start' && nextScope) sessionScope = nextScope;
    return data;
  }
  const failure = new Error(data?.error || 'The mining pool could not be reached.');
  failure.status = response.status;
  failure.data = data;
  throw failure;
}

function poolRpcError(action, failure) {
  const status = failure.status;
  const { error, code } = failure.data ?? {};
  const tipRace = !code && ((status === 409 && (
    error === 'The mining tip changed. Request a job on the verified tip.' ||
    error === 'The chain changed. Reload payout history.'
  )) || (status === 503 && error === 'The payout index and mining node are on different chain tips.'));
  const workRead = ['getminingjob', 'getpoolinfo', 'getpoolworker'].includes(action);
  const temporaryRead = workRead && !code && (
    !status || [429, 502, 504].includes(status) ||
    (status === 409 && error === 'The previous mining request is still active.') ||
    (status === 503 && (!error || ['The private mining node could not answer.', 'Payout history is temporarily unavailable.'].includes(error)))
  );
  if (tipRace || temporaryRead || (action === 'getminingjob' && code === POOL_JOB_RETRY)) {
    return new RetryablePoolWorkError(error || 'The mining pool could not supply fresh work.');
  }
  if (action === 'submitminingshare' && (!status || status >= 500) && !code &&
      (!error || error === 'The private mining node could not answer.' || error === 'The mining worker is temporarily unavailable.')) {
    return new Error('The pool did not confirm the share. Check History before restarting.');
  }
  return new Error(error || failure.message || 'The mining pool could not be reached.');
}

async function releaseSession(sessionId, scope = sessionScope) {
  if (!sessionId) return;
  sessionToRelease = sessionId;
  sessionToReleaseScope = scope;
  releaseState.value = 'releasing';
  try {
    await poolAction({ action: 'stop', sessionId }, { keepalive: true, scope });
    sessionToRelease = null;
    sessionToReleaseScope = '';
    releaseState.value = 'idle';
  } catch {
    releaseState.value = 'failed';
  }
}

async function retryRelease(event) {
  if (releaseState.value !== 'failed') return;
  const hadFocus = document.activeElement === event.currentTarget;
  await releaseSession(sessionToRelease, sessionToReleaseScope);
  await nextTick();
  if (hadFocus && document.activeElement === document.body) {
    (retryControl.value ?? startControl.value ?? statusElement.value)?.focus();
  }
}

function stopMining(status = 'Mining stopped.') {
  ++epoch;
  const session = poolSession;
  const scope = sessionScope;
  poolSession = null;
  sessionScope = '';
  const activeMiner = miner;
  miner = null;
  activeMiner?.stop();
  void releaseSession(session, scope);
  if (reserving.value) canceling.value = true;
  running.value = false;
  poolBusy.value = false;
  activePayoutAddress.value = '';
  hashRate.value = 0;
  estimateAtoms.value = null;
  paidNextBlock.value = null;
  unpaidWeight.value = null;
  poolJobPayout.value = null;
  poolBlockHeld.value = false;
  poolStatus.value = status;
  if (props.address && gpu.value && reviewed.value?.address && reviewed.value.address !== props.address) {
    reviewed.value = null;
    void loadPoolTerms();
  }
}

async function stopFromControl() {
  stopMining(reserving.value ? 'Mining canceled before it started.' : 'Mining stopped.');
  await nextTick();
  statusElement.value?.focus({ preventScroll: true });
}

function whenPageHides() {
  if (running.value || poolBusy.value) stopMining();
}

async function loadPoolTerms() {
  if (!props.address || !gpu.value || termsLoading.value || running.value || poolBusy.value) return;
  termsController?.abort();
  const controller = new AbortController();
  termsController = controller;
  termsLoading.value = true;
  termsError.value = '';
  serverUnavailable.value = false;
  try {
    const response = await poolAction(
      { action: 'review', address: props.address },
      { signal: controller.signal, scope: '' },
    );
    if (!controller.signal.aborted) {
      reviewed.value = response;
    }
  } catch (failure) {
    if (!controller.signal.aborted) {
      if (failure.status === 503 && failure.data?.error === 'Mining is not configured on this server.') {
        serverUnavailable.value = true;
      }
      termsError.value = failure.data?.error || failure.message || 'The mining pool could not be reached.';
    }
  } finally {
    if (termsController === controller) {
      termsController = undefined;
      termsLoading.value = false;
    }
  }
}

watch(() => props.address, (nextAddress, prevAddress) => {
  if (nextAddress !== prevAddress) {
    // Keep an active mining session running on its pinned HD address when a
    // mined block or incoming payment rotates the wallet's next receive address.
    if (running.value || poolBusy.value) return;
    reviewed.value = null;
    termsError.value = '';
    if (nextAddress && gpu.value) void loadPoolTerms();
  }
});

async function reserveSession(attempt) {
  reserving.value = true;
  try {
    const payload = {
      action: 'start',
      address: reviewed.value.address ?? props.address,
      checkpoint: reviewed.value.checkpoint ?? props.checkpoint,
      terms: reviewed.value.terms,
    };
    const session = await poolAction(payload, { scope: '' })
      .catch((failure) => { throw poolRpcError('start', failure); });
    if (attempt !== epoch) {
      await releaseSession(session.sessionId, sessionScope);
      return null;
    }
    poolSession = session.sessionId;
    if (session.awaitingActivation) {
      await poolAction({ action: 'activate', sessionId: session.sessionId });
      if (attempt !== epoch) return null;
    }
    return session;
  } finally {
    reserving.value = false;
    canceling.value = false;
  }
}

async function startMining(event) {
  if (!props.address || !reviewed.value || poolBusy.value || reserving.value
      || releaseState.value !== 'idle' || running.value || !gpu.value) return;
  const attempt = ++epoch;
  const hadFocus = document.activeElement === event.currentTarget;
  poolBusy.value = true;
  activePayoutAddress.value = reviewed.value.address ?? props.address;
  poolError.value = '';
  poolStatus.value = 'Requesting a mining session…';
  hashRate.value = 0;
  acceptedShares.value = null;
  estimateAtoms.value = null;
  paidNextBlock.value = null;
  unpaidWeight.value = null;
  poolJobPayout.value = null;
  poolBlockHeld.value = false;
  payout.value = null;
  payoutStatus.value = null;
  try {
    let sessionStarted = performance.now();
    const reservation = reserveSession(attempt);
    if (hadFocus) {
      await nextTick();
      if (document.activeElement === document.body && attempt === epoch) stopControl.value?.focus();
    }
    let session = await reservation;
    if (!session || attempt !== epoch) return;
    if (session.atomicUnitsPerCoin) atomicUnits.value = String(session.atomicUnitsPerCoin);

    async function renewSession(previousEnded) {
      if (attempt !== epoch) return;
      const previous = poolSession;
      const previousScope = sessionScope;
      poolSession = null;
      sessionScope = '';
      if (!previousEnded) {
        await releaseSession(previous, previousScope);
        if (attempt !== epoch) return;
        if (releaseState.value !== 'idle') throw new Error('Release the previous pool session before mining again.');
      }
      const replacementStarted = performance.now();
      const replacement = await reserveSession(attempt);
      if (!replacement || attempt !== epoch) return;
      if (replacement.atomicUnitsPerCoin !== session.atomicUnitsPerCoin) {
        throw new Error('The pool parameters changed. Review pool terms and start again.');
      }
      session = replacement;
      sessionStarted = replacementStarted;
    }

    miner = new BrowserPoolMiner({
      async beforeJob() {
        if (performance.now() - sessionStarted >= RENEW_AFTER_MS) await renewSession(false);
      },
      rpc: {
        call(action, params, { signal }) {
          const body = { action, sessionId: session.sessionId };
          if (action === 'submitminingshare') {
            body.jobId = params[0];
            body.nonce = params[2];
          }
          return poolAction(body, { signal }).catch((failure) => {
            throw poolRpcError(action, failure);
          });
        },
      },
      onState(state) {
        if (attempt !== epoch) return;
        if (state.running) {
          running.value = true;
          if (state.status) poolStatus.value = state.status;
        }
        if (typeof state.hashRate === 'number' && Number.isFinite(state.hashRate)) {
          hashRate.value = state.hashRate;
        }
        if ((state.workerStats || state.shareResult) && Number.isSafeInteger(state.acceptedShares)) {
          acceptedShares.value = state.acceptedShares;
        }
        if (state.workerStats) {
          const payout = poolWorkerPayout(state.workerStats);
          unpaidWeight.value = poolUnpaidWeight(state.workerStats);
          paidNextBlock.value = payout?.eligible ?? null;
          estimateAtoms.value = payout?.atoms ?? null;
        }
        if (state.poolJobPayout) poolJobPayout.value = state.poolJobPayout;
        if (state.poolInfo) poolBlockHeld.value = state.poolInfo.block_held === true;
        if (state.shareResult?.block_found) {
          if (state.shareResult.payout) {
            payout.value = state.shareResult.payout;
            emit('payout', payout.value.txid);
          }
          payoutStatus.value = state.shareResult.payoutStatus;
          if (payoutStatus.value === 'node-changed' || payoutStatus.value === 'unavailable') {
            reviewed.value = null;
            acceptedShares.value = null;
          }
        }
        if (state.running === false && running.value) {
          const hadStopFocus = document.activeElement === stopControl.value;
          stopMining();
          if (state.status && state.status !== 'Stopped') {
            reviewed.value = null;
            acceptedShares.value = null;
            poolError.value = state.status;
            const stoppedEpoch = epoch;
            if (hadStopFocus) {
              void nextTick(() => {
                if (epoch === stoppedEpoch && document.activeElement === document.body) {
                  errorElement.value?.focus();
                }
              });
            }
          }
        }
      },
      onPoolBlock() {
        if (attempt === epoch) emit('pool-block');
      },
      async onBlock() {
        if (attempt !== epoch) return;
        if (payoutStatus.value === 'node-changed') {
          stopMining('The mining node changed. Review pool terms before restarting.');
          return;
        }
        poolStatus.value = 'Block found! Continuing with fresh mining work…';
        await renewSession(true);
      },
    });
    miner.setIntensity(intensity.value);
    await miner.start(session.workerId, session.descriptor, session.terms);
  } catch (failure) {
    if (attempt === epoch) {
      reviewed.value = null;
      stopMining('Mining could not start.');
      poolError.value = failure.data?.error || failure.message || 'The mining pool could not be reached.';
    }
  } finally {
    if (attempt === epoch) poolBusy.value = false;
  }
}

onMounted(() => {
  gpu.value = Boolean(navigator.gpu);
  window.addEventListener('pagehide', whenPageHides);
  if (props.address && gpu.value) void loadPoolTerms();
});

onBeforeUnmount(() => {
  termsController?.abort();
  window.removeEventListener('pagehide', whenPageHides);
  if (canStop.value) emit('mining-active', false);
  stopMining();
});
</script>

<template>
  <section class="wallet-mining" aria-label="Browser mining">
    <div class="mining-card">
      <div class="mining-card-head">
        <div>
          <p class="mining-eyebrow">{{ networkName }}</p>
          <h2 class="mining-heading">Direct browser mining</h2>
        </div>
        <span class="mining-status-badge" :class="`mining-status-badge--${statusPhase}`">
          <span class="mining-status-dot" aria-hidden="true"></span>
          {{ statusLabel }}
        </span>
      </div>

      <p class="small muted mining-intro">
        Mine Lotus (XPI) directly to this wallet with WebGPU. Mining stays active while your wallet is unlocked, even as you switch tabs. Mined coinbase outputs mature after 100 block confirmations and appear automatically in your Balance and History.
      </p>

      <div class="mining-payout-box">
        <span class="mining-meta-label">Payout address</span>
        <CompactAddress
          v-if="displayAddress"
          :address="displayAddress"
          :leading-chars="10"
          :trailing-chars="10"
          class="mining-address"
        />
        <code v-else class="mining-address">Waiting for wallet address…</code>
      </div>

      <p v-if="!gpu" role="status" class="mining-notice">
        Browser mining requires WebGPU, which is not available in this browser or device.
      </p>

      <template v-else>
        <div class="mining-intensity" data-no-swipe>
          <div class="mining-intensity-head">
            <label for="wallet-mining-intensity">GPU intensity</label>
            <span class="mining-intensity-value">{{ intensity }}%</span>
          </div>
          <input
            id="wallet-mining-intensity"
            type="range"
            min="10"
            max="100"
            step="5"
            :value="intensity"
            :aria-valuetext="`${intensity}% mining intensity`"
            @input="setIntensity"
          >
          <p class="small muted mining-intensity-hint">Lower intensity leaves more GPU capacity for other apps.</p>
        </div>

        <div class="mining-status-slot">
          <p v-if="termsError" role="alert" class="mining-error">{{ termsError }}</p>
          <p v-else-if="poolError" ref="errorElement" tabindex="-1" role="alert" class="mining-error">{{ poolError }}</p>
          <p v-else-if="poolStatus" ref="statusElement" tabindex="-1" role="status" class="small mining-status-text">{{ poolStatus }}</p>
          <p v-else-if="reviewed" class="small muted mining-terms">
            Pool fee {{ reviewed.terms.feeBps / 100 }}%. The pool keeps unpaid work for future blocks.
          </p>
          <p v-else-if="termsLoading" role="status" class="small muted mining-terms">Loading pool terms…</p>
        </div>

        <div class="mining-actions">
          <button
            v-if="termsError && !serverUnavailable"
            type="button"
            class="secondary mining-retry-btn"
            :disabled="termsLoading"
            @click="loadPoolTerms"
          >
            Retry pool terms
          </button>
          <button
            v-if="!canStop"
            ref="startControl"
            type="button"
            class="mining-start-btn"
            :disabled="!reviewed || !address || poolBusy || reserving || releaseState !== 'idle' || !gpu"
            @click="startMining"
          >
            Start mining
          </button>
          <button
            v-if="canStop"
            ref="stopControl"
            type="button"
            class="mining-stop-btn"
            @click="stopFromControl"
          >
            Stop mining
          </button>
        </div>

        <div v-if="releaseState === 'failed'" class="mining-release-warning" role="alert">
          <p class="small">Mining stopped locally, but the pool did not confirm session release.</p>
          <button ref="retryControl" type="button" class="secondary" @click="retryRelease">
            Retry releasing session
          </button>
        </div>

        <p v-if="running && poolBlockHeld" class="small">The pool is holding a block until the network can accept it.</p>
        <dl class="mining-stats" aria-label="Mining telemetry">
          <div class="mining-stat">
            <dt>Hash rate</dt>
            <dd>{{ formattedHashRate }}</dd>
          </div>
          <div class="mining-stat">
            <dt>Accepted shares</dt>
            <dd>{{ acceptedShares ?? '—' }}</dd>
          </div>
          <div class="mining-stat">
            <dt>Unpaid work for this address</dt>
            <dd>{{ unpaidWeight ?? '—' }}</dd>
          </div>
          <div class="mining-stat">
            <dt>Expected payment in the next pool block</dt>
            <dd>
              <template v-if="paidNextBlock === true && estimateAtoms !== null">{{ formatAmount(estimateAtoms) }} XPI if the pool finds a block now</template>
              <template v-else-if="paidNextBlock === false">No payment estimated for the next block</template>
              <template v-else>Estimate unavailable</template>
            </dd>
          </div>
          <div v-if="running && poolJobPayout" class="mining-stat">
            <dt>Total miner rewards in this job</dt>
            <dd>{{ formatAmount(poolJobPayout.worker_reward_sats) }} XPI</dd>
          </div>
          <div v-if="running && poolJobPayout" class="mining-stat">
            <dt>Pool fee in this job</dt>
            <dd>{{ formatAmount(poolJobPayout.operator_commission_sats) }} XPI</dd>
          </div>
          <div class="mining-stat">
            <dt>Latest payout</dt>
            <dd>
              <template v-if="payout">{{ formatAmount(payout.atoms) }} XPI</template>
              <template v-else-if="payoutStatus === 'unavailable'">Unverified</template>
              <template v-else>None yet</template>
            </dd>
          </div>
        </dl>

        <div v-if="payout" class="mining-payout-receipt">
          <p class="small">
            Reward transaction at block <strong>{{ payout.height }}</strong>
          </p>
          <a
            v-if="explorerOrigin"
            class="mining-explorer-link"
            :href="`${explorerOrigin}/#/transactions/by-id/${payout.txid}`"
            target="_blank"
            rel="noopener noreferrer"
          >
            View payout in Explorer ↗
          </a>
          <code v-else class="mining-txid">{{ payout.txid }}</code>
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped>
.wallet-mining {
  max-inline-size: 38rem;
}

.mining-card {
  display: grid;
  gap: .75rem;
  padding: .95rem;
  border-radius: .9rem;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid var(--border-subtle);
}

.mining-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: .75rem;
}

.mining-eyebrow {
  margin: 0 0 .15rem;
  font-size: .74rem;
  font-weight: 700;
  letter-spacing: .06em;
  text-transform: uppercase;
  color: var(--text-secondary);
}

.mining-heading {
  margin: 0;
  font-size: 1.15rem;
  font-weight: 750;
  color: var(--text-primary);
}

.mining-status-badge {
  display: inline-flex;
  align-items: center;
  gap: .4rem;
  padding: .3rem .65rem;
  border-radius: 999px;
  font-size: .78rem;
  font-weight: 700;
  border: 1px solid var(--border-subtle);
  background: rgba(255, 255, 255, 0.05);
  color: var(--text-secondary);
  white-space: nowrap;
}

.mining-status-dot {
  width: .48rem;
  height: .48rem;
  border-radius: 50%;
  background: currentColor;
}

.mining-status-badge--mining {
  background: rgba(16, 185, 129, 0.16);
  border-color: rgba(52, 211, 153, 0.42);
  color: #6ee7b7;
}

.mining-status-badge--starting,
.mining-status-badge--stopping {
  background: rgba(245, 158, 11, 0.14);
  border-color: rgba(251, 191, 36, 0.35);
  color: #fde68a;
}

.mining-status-badge--error {
  background: rgba(239, 68, 68, 0.14);
  border-color: rgba(248, 113, 113, 0.38);
  color: #fca5a5;
}

.mining-intro,
.mining-terms,
.mining-status-text,
.mining-intensity-hint {
  margin: 0;
}

.mining-status-slot {
  min-block-size: 1.35rem;
  display: flex;
  align-items: center;
}

.mining-payout-box {
  display: grid;
  gap: .15rem;
  min-inline-size: 0;
  padding: .55rem .75rem;
  border-radius: .65rem;
  background: rgba(12, 16, 24, 0.6);
  border: 1px solid var(--border-subtle);
}

.mining-meta-label {
  font-size: .74rem;
  font-weight: 650;
  letter-spacing: .04em;
  text-transform: uppercase;
  color: var(--text-secondary);
}

.mining-address,
.mining-txid {
  font-size: .86rem;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.mining-notice {
  margin: 0;
  padding: .75rem .85rem;
  border-radius: .75rem;
  background: rgba(245, 158, 11, 0.1);
  border: 1px solid rgba(251, 191, 36, 0.3);
  color: #fde68a;
  font-size: .9rem;
}

.mining-intensity {
  display: grid;
  gap: .25rem;
}

.mining-intensity-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: .5rem;
  font-size: .9rem;
  font-weight: 650;
}

.mining-intensity-value {
  font-variant-numeric: tabular-nums;
  color: #f9a8d4;
}

.mining-intensity input[type='range'] {
  inline-size: 100%;
  min-block-size: 28px;
  margin: 0;
  accent-color: #e85d99;
}

.mining-actions {
  display: flex;
  flex-wrap: wrap;
  gap: .5rem;
}

.mining-retry-btn {
  min-block-size: 38px;
  padding: .45rem .95rem;
  font-size: .88rem;
}

.mining-start-btn {
  min-block-size: 38px;
  padding: .45rem 1.05rem;
  border-radius: 999px;
  font-size: .9rem;
  font-weight: 700;
  background: #e85d99;
  border: 1px solid rgba(244, 114, 182, 0.5);
  color: #0b0e14;
}

.mining-start-btn:hover:not(:disabled) {
  background: #f472b6;
}

.mining-stop-btn {
  min-block-size: 38px;
  padding: .45rem 1.05rem;
  border-radius: 999px;
  font-size: .9rem;
  font-weight: 700;
  background: rgba(239, 68, 68, 0.18);
  border: 1px solid rgba(248, 113, 113, 0.45);
  color: #fecaca;
}

.mining-stop-btn:hover:not(:disabled) {
  background: rgba(239, 68, 68, 0.28);
}

.mining-error {
  margin: 0;
  color: #fca5a5;
  font-size: .9rem;
}

.mining-release-warning {
  display: grid;
  gap: .5rem;
  padding: .75rem .85rem;
  border-radius: .75rem;
  background: rgba(239, 68, 68, 0.12);
  border: 1px solid rgba(248, 113, 113, 0.35);
}

.mining-release-warning p {
  margin: 0;
  color: #fecaca;
}

.mining-stats {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: .5rem;
  margin: 0;
}

.mining-stat {
  padding: .6rem .75rem;
  border-radius: .65rem;
  background: rgba(12, 16, 24, 0.55);
  border: 1px solid var(--border-subtle);
}

.mining-stat dt {
  font-size: .74rem;
  font-weight: 600;
  color: var(--text-secondary);
  margin-bottom: .15rem;
}

.mining-stat dd {
  margin: 0;
  min-block-size: 1.35rem;
  font-size: .95rem;
  font-weight: 750;
  font-variant-numeric: tabular-nums;
  color: var(--text-primary);
}

.mining-payout-receipt {
  display: grid;
  gap: .35rem;
  padding: .75rem .85rem;
  border-radius: .75rem;
  background: rgba(16, 185, 129, 0.1);
  border: 1px solid rgba(52, 211, 153, 0.3);
}

.mining-payout-receipt p {
  margin: 0;
}

.mining-explorer-link {
  color: #6ee7b7;
  font-weight: 650;
  text-decoration: none;
}

.mining-explorer-link:hover {
  text-decoration: underline;
}
</style>
