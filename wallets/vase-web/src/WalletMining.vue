<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ChronikClient, coreHashHex, fromHex } from '@givelotus/chronik-client';
import { BrowserPoolMiner } from '../../node-pwa/src/lib/browser-pool-miner.js';
import { poolUnpaidWeight, poolWorkerPayout } from '../../node-pwa/src/lib/pool-mining.js';
import CompactAddress from './CompactAddress.vue';
import { formatAtomsInput as formatAmount } from './live-amount.js';
import {
  buildMiningPayoutRows,
  estimatePendingPayoutAtoms,
  estimateSecondsToBlock,
  formatDurationEstimate,
  formatExpectedHashesFromWeight,
  formatHashRate,
} from './mining-display.js';
import { createNativeMiningPool } from './native-mining-pool.js';
import { DESKTOP_MINER_RELEASES_URL, detectBrowserEnvironment, isWebGpuAdapterError, webGpuSetupGuide } from './webgpu-guide.js';
import { explorerOrigin, hostedPayments, miningPoolOrigin, networkEndpoint, regtestCapture, verifiedChainProfile, walletCheckpoint, walletOrigin } from './wallet-profile.js';

const props = defineProps({
  address: { type: String, required: true },
  checkpoint: { type: String, default: '' },
  networkName: { type: String, default: 'Lotus' },
  miningPayouts: { type: Array, default: () => [] },
  tipHeight: { type: Number, default: null },
});
const emit = defineEmits(['mining-status', 'pool-block']);

const gpu = ref(false);
const gpuAdapter = ref('');
const gpuAdapterUnavailable = ref(false);
const webGpuGuide = ref(null);
const copiedGuideCode = ref('');
let guideCopyTimer;
const intensity = ref(50);
const reviewed = ref(null);
const termsLoading = ref(false);
const termsError = ref('');
const starting = ref(false);
const running = ref(false);
const poolStatus = ref('');
const poolError = ref('');
const hashRate = ref(0);
const acceptedShares = ref(null);
const estimateAtoms = ref(null);
const paidNextBlock = ref(null);
const unpaidWeight = ref(null);
const poolUnpaid = ref(null);
const workerRewardAtoms = ref(null);
const poolJobPayout = ref(null);
const poolBlockHeld = ref(false);
const poolHashRate = ref(null);
const poolNetworkTarget = ref('');
const poolExpectedBlockSeconds = ref(null);
const activePayoutAddress = ref('');
const stopControl = ref(null);
const statusElement = ref(null);
const errorElement = ref(null);

let termsController;
let epoch = 0;
let miner = null;
let pool = null;
let label;
const nonceCursors = new Map();

function activeProfile() {
  if (hostedPayments) return verifiedChainProfile();
  if (regtestCapture?.profile) return regtestCapture.profile;
  try {
    return verifiedChainProfile();
  } catch {
    return null;
  }
}

function payoutExplorerUrl(row) {
  if (!explorerOrigin || !row) return '';
  if (typeof row.txid === 'string' && /^[0-9a-f]{64}$/i.test(row.txid)) {
    let order = 'reverse-native';
    try {
      order = activeProfile()?.rpc_genesis_byte_order ?? 'reverse-native';
    } catch { /* fallback to default reversed order */ }
    const displayId = coreHashHex(fromHex(row.txid.toLowerCase()), order);
    return `${explorerOrigin}/#/transactions/by-id/${displayId}`;
  }
  if (Number.isInteger(row.height) && row.height >= 0) {
    return `${explorerOrigin}/#/blocks/by-height/${row.height}`;
  }
  return '';
}

const canStop = computed(() => starting.value || running.value);
const statusPhase = computed(() => {
  if (poolError.value && !canStop.value) return 'error';
  if (starting.value) return 'starting';
  return running.value ? 'mining' : 'idle';
});
const statusLabel = computed(() => ({
  idle: 'Idle', starting: 'Starting', mining: 'Mining', error: 'Error',
})[statusPhase.value]);
const displayAddress = computed(() => activePayoutAddress.value || props.address);
const formattedHashRate = computed(() => formatHashRate(hashRate.value));
const formattedUnpaidHashes = computed(() => formatExpectedHashesFromWeight(unpaidWeight.value));
const formattedPendingPayout = computed(() => {
  const atoms = estimatePendingPayoutAtoms(unpaidWeight.value, poolUnpaid.value, workerRewardAtoms.value);
  if (atoms === null) return null;
  // Whole XPI from 1 XPI up: the digits after that are noise in an estimate.
  return `${formatAmount(atoms < 1_000_000n ? atoms : atoms - atoms % 1_000_000n)} XPI`;
});
const formattedPoolHashRate = computed(() =>
  Number.isFinite(poolHashRate.value) && poolHashRate.value > 0
    ? formatHashRate(poolHashRate.value)
    : null,
);
const formattedTimeToBlock = computed(() => {
  const sec = Number.isFinite(poolExpectedBlockSeconds.value) && poolExpectedBlockSeconds.value > 0
    ? poolExpectedBlockSeconds.value
    : estimateSecondsToBlock(poolHashRate.value, poolNetworkTarget.value);
  return formatDurationEstimate(sec);
});
const payoutRows = computed(() => buildMiningPayoutRows(props.miningPayouts, props.tipHeight));

watch([canStop, statusPhase, formattedHashRate], ([active, phase, rate]) => {
  emit('mining-status', { active, phase, hashRate: active && hashRate.value > 0 ? rate : '' });
}, { immediate: true });

function setIntensity(event) {
  const value = event.currentTarget.valueAsNumber;
  if (!Number.isInteger(value) || value < 10 || value > 100) return;
  intensity.value = value;
  miner?.setIntensity(value);
}

function readWorkerStats(stats, info = null) {
  const estimate = poolWorkerPayout(stats);
  unpaidWeight.value = poolUnpaidWeight(stats);
  poolUnpaid.value = poolUnpaidWeight(info);
  paidNextBlock.value = estimate?.eligible ?? null;
  estimateAtoms.value = estimate?.atoms ?? null;
  acceptedShares.value = Number.isSafeInteger(stats?.accepted_shares) ? stats.accepted_shares : null;
}

async function loadPoolTerms() {
  if (!props.address || !gpu.value || canStop.value) return;
  termsController?.abort();
  const controller = new AbortController();
  termsController = controller;
  termsLoading.value = true;
  termsError.value = '';
  poolError.value = '';
  poolStatus.value = '';
  reviewed.value = null;
  readWorkerStats(null);
  try {
    const profile = activeProfile();
    label ??= `vase-${globalThis.crypto.randomUUID().slice(0, 8)}`;
    const direct = createNativeMiningPool({
      profile, checkpoint: props.checkpoint, address: props.address, label,
      poolOrigin: miningPoolOrigin(),
      chronik: new ChronikClient({
        baseUrl: walletOrigin + networkEndpoint('chronik'),
        ...(profile?.rpc_genesis_byte_order && { coreHashOrder: profile.rpc_genesis_byte_order }),
      }),
      verifyCheckpoint: signal => walletCheckpoint({ signal }),
    });
    const { terms, worker } = await direct.review(controller.signal);
    if (controller.signal.aborted) return;
    pool = direct;
    reviewed.value = terms;
    readWorkerStats(worker);
    try {
      const info = await direct.call('getpoolinfo', [], { signal: controller.signal });
      if (!controller.signal.aborted && info) {
        readWorkerStats(worker, info);
        if (Number.isFinite(Number(info.pool_hashrate)) && Number(info.pool_hashrate) > 0) {
          poolHashRate.value = Number(info.pool_hashrate);
        }
        if (typeof info.network_target === 'string' && info.network_target) {
          poolNetworkTarget.value = info.network_target;
        }
        if (Number.isFinite(Number(info.expected_block_seconds)) && Number(info.expected_block_seconds) > 0) {
          poolExpectedBlockSeconds.value = Number(info.expected_block_seconds);
        }
      }
    } catch {
      // Optional pool rate telemetry; never blocks mining review.
    }
  } catch (failure) {
    if (!controller.signal.aborted) termsError.value = failure.message || 'The mining pool could not be reached.';
  } finally {
    if (termsController === controller) {
      termsController = undefined;
      termsLoading.value = false;
    }
  }
}

function stopMining(status = 'Mining stopped.', refresh = true) {
  ++epoch;
  const active = miner;
  miner = null;
  active?.stop();
  starting.value = false;
  running.value = false;
  activePayoutAddress.value = '';
  hashRate.value = 0;
  poolJobPayout.value = null;
  poolBlockHeld.value = false;
  poolStatus.value = status;
  if (refresh && props.address && pool?.address !== props.address) void loadPoolTerms();
}

async function stopFromControl() {
  stopMining();
  await nextTick();
  statusElement.value?.focus({ preventScroll: true });
}

async function startMining(event) {
  if (!pool || !reviewed.value || canStop.value || !gpu.value) return;
  const attempt = ++epoch;
  const hadFocus = document.activeElement === event.currentTarget;
  const direct = pool;
  activePayoutAddress.value = direct.address;
  starting.value = true;
  poolError.value = '';
  poolStatus.value = 'Checking for mining work…';
  const runner = new BrowserPoolMiner({
    rpc: direct,
    rpcHashOrder: direct.rpcHashOrder,
    nonceCursors,
    onState(state) {
      if (attempt !== epoch) return;
      if (state.running === true) {
        running.value = true;
        if (state.status) poolStatus.value = state.status;
      }
      if (typeof state.gpuAdapter === 'string' && state.gpuAdapter) {
        gpuAdapter.value = state.gpuAdapter;
        gpuAdapterUnavailable.value = false;
      }
      if (Number.isFinite(state.hashRate)) hashRate.value = state.hashRate;
      if (state.workerStats) readWorkerStats(state.workerStats, state.poolInfo);
      if (state.shareResult && Number.isSafeInteger(state.acceptedShares)) acceptedShares.value = state.acceptedShares;
      if (state.poolJobPayout) {
        starting.value = false;
        poolJobPayout.value = state.poolJobPayout;
        workerRewardAtoms.value = state.poolJobPayout.worker_reward_sats;
      }
      if (state.poolInfo) {
        poolBlockHeld.value = state.poolInfo.block_held === true;
        if (Number.isFinite(Number(state.poolInfo.pool_hashrate)) && Number(state.poolInfo.pool_hashrate) > 0) {
          poolHashRate.value = Number(state.poolInfo.pool_hashrate);
        }
        if (typeof state.poolInfo.network_target === 'string' && state.poolInfo.network_target) {
          poolNetworkTarget.value = state.poolInfo.network_target;
        }
        if (Number.isFinite(Number(state.poolInfo.expected_block_seconds)) && Number(state.poolInfo.expected_block_seconds) > 0) {
          poolExpectedBlockSeconds.value = Number(state.poolInfo.expected_block_seconds);
        }
      }
      if (typeof state.networkTarget === 'string' && state.networkTarget) {
        poolNetworkTarget.value = state.networkTarget;
      }
      if (state.running === false && running.value) {
        const hadStopFocus = document.activeElement === stopControl.value;
        stopMining('Mining stopped.', false);
        const stoppedEpoch = epoch;
        reviewed.value = null;
        poolError.value = state.status || 'Mining stopped.';
        if (hadStopFocus) void nextTick(() => {
          if (epoch === stoppedEpoch && document.activeElement === document.body) errorElement.value?.focus();
        });
      }
    },
    onPoolBlock() {
      if (attempt === epoch) emit('pool-block');
    },
    async onBlock(result) {
      if (attempt !== epoch) return;
      const confirmed = await direct.confirmedBlock(result, runner.controller.signal).catch(() => false);
      if (attempt !== epoch) return;
      if (confirmed) emit('pool-block');
      poolStatus.value = confirmed ? 'Block confirmed. Checking wallet history…' : 'Checking the reported block. Rewards appear in History when confirmed.';
    },
  });
  miner = runner;
  runner.setIntensity(intensity.value);
  const run = runner.start(direct.workerId, direct.descriptor, reviewed.value);
  if (hadFocus) {
    await nextTick();
    if (document.activeElement === document.body && attempt === epoch) stopControl.value?.focus();
  }
  await run;
  if (attempt === epoch) starting.value = false;
}

function whenPageHides() {
  if (canStop.value) stopMining('Mining stopped.', false);
}

const addressCopied = ref(false);
const showFullPayoutAddress = ref(false);
const payoutAddressField = ref(null);
let addressCopyTimer;

async function copyPayoutAddress() {
  const addr = displayAddress.value;
  if (!addr) return;
  try {
    await navigator.clipboard.writeText(addr);
    if (addr !== displayAddress.value) return;
    showFullPayoutAddress.value = false;
    addressCopied.value = true;
    clearTimeout(addressCopyTimer);
    addressCopyTimer = setTimeout(() => { addressCopied.value = false; }, 1800);
  } catch {
    if (addr !== displayAddress.value) return;
    showFullPayoutAddress.value = true;
    await nextTick();
    payoutAddressField.value?.focus();
  }
}

watch(displayAddress, () => {
  clearTimeout(addressCopyTimer);
  addressCopied.value = false;
  showFullPayoutAddress.value = false;
});
watch(() => props.address, () => { if (!canStop.value) void loadPoolTerms(); });
const showWebGpuGuide = computed(() =>
  !gpu.value || gpuAdapterUnavailable.value || isWebGpuAdapterError(poolError.value));

async function copyGuideCode(value) {
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
    copiedGuideCode.value = value;
    clearTimeout(guideCopyTimer);
    guideCopyTimer = setTimeout(() => { copiedGuideCode.value = ''; }, 1600);
  } catch { /* clipboard unavailable */ }
}

async function detectGpuAdapter() {
  if (!navigator.gpu) return;
  try {
    const adapter = (await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }))
      ?? (await navigator.gpu.requestAdapter());
    if (!adapter) {
      gpuAdapterUnavailable.value = true;
      return;
    }
    gpuAdapterUnavailable.value = false;
    const info = adapter.info ?? (await adapter.requestAdapterInfo?.().catch(() => null));
    if (!info || typeof info !== 'object') return;
    const primary = String(info.description || '').trim();
    const parts = [info.vendor, info.architecture, info.device]
      .map(value => String(value || '').trim())
      .filter(Boolean);
    const base = primary || parts.filter((value, index) => parts.indexOf(value) === index).join(' ');
    const labelText = base
      ? (info.isFallbackAdapter ? `${base} (software fallback)` : base)
      : (info.isFallbackAdapter ? 'Software WebGPU fallback' : '');
    if (labelText && !gpuAdapter.value) gpuAdapter.value = labelText;
  } catch {
    gpuAdapterUnavailable.value = true;
  }
}

onMounted(() => {
  gpu.value = Boolean(navigator.gpu);
  webGpuGuide.value = webGpuSetupGuide(detectBrowserEnvironment());
  void detectGpuAdapter();
  window.addEventListener('pagehide', whenPageHides);
  void loadPoolTerms();
});
onBeforeUnmount(() => {
  clearTimeout(addressCopyTimer);
  clearTimeout(guideCopyTimer);
  termsController?.abort();
  window.removeEventListener('pagehide', whenPageHides);
  if (canStop.value) emit('mining-status', { active: false, phase: 'idle', hashRate: '' });
  stopMining('Mining stopped.', false);
});
</script>

<template>
  <section class="wallet-mining" aria-label="Browser mining">
    <div class="mining-card">
      <div class="mining-card-head">
        <div>
          <p class="mining-eyebrow">{{ networkName }}</p>
          <h2 class="mining-heading">Browser pool mining</h2>
        </div>
        <span class="mining-status-badge" :class="`mining-status-badge--${statusPhase}`">
          <span class="mining-status-dot" aria-hidden="true"></span>
          {{ statusLabel }}
        </span>
      </div>

      <p class="small muted mining-intro">
        Mine Lotus (XPI) in your browser through the node’s mining pool using WebGPU. Mining stays active while your wallet is unlocked, even as you switch tabs. Each block the pool finds pays your wallet for 1/8 (12.5%) of your unpaid work (if it has no room for everyone, those owed the most go first), and each reward becomes spendable 100 blocks after it is mined.
      </p>

      <div class="mining-payout-box">
        <div class="mining-payout-copy">
          <span class="mining-meta-label">Payout address</span>
          <input
            v-if="showFullPayoutAddress"
            ref="payoutAddressField"
            class="mining-address mining-address-field"
            aria-label="Full payout address"
            :value="displayAddress"
            readonly
            @focus="$event.target.select()"
          >
          <CompactAddress
            v-else-if="displayAddress"
            :address="displayAddress"
            :leading-chars="10"
            :trailing-chars="10"
            class="mining-address"
          />
          <code v-else class="mining-address">Waiting for wallet address…</code>
          <span v-if="showFullPayoutAddress" class="small muted" role="status">Select and copy the full payout address.</span>
        </div>
        <button
          v-if="displayAddress"
          type="button"
          class="mining-copy-btn"
          :class="{ copied: addressCopied }"
          :aria-label="addressCopied ? 'Payout address copied' : 'Copy payout address'"
          :title="addressCopied ? 'Copied' : 'Copy payout address'"
          data-testid="mining-copy-payout-address"
          @click="copyPayoutAddress"
        >
          <svg v-if="addressCopied" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="20 6 9 17 4 12" />
          </svg>
          <svg v-else viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
          </svg>
        </button>
      </div>

      <section v-if="showWebGpuGuide && webGpuGuide" class="mining-webgpu-guide" data-testid="webgpu-setup-guide" aria-label="WebGPU setup instructions">
        <p class="mining-webgpu-title">{{ webGpuGuide.title }}</p>
        <p class="small muted mining-webgpu-summary">{{ webGpuGuide.summary }}</p>
        <p v-if="webGpuGuide.preferDesktopMiner" class="small mining-desktop-cta">
          <a :href="DESKTOP_MINER_RELEASES_URL" target="_blank" rel="noopener noreferrer" data-testid="desktop-miner-link">Download the latest Lotus desktop GPU miner</a>
        </p>
        <details v-if="webGpuGuide.preferDesktopMiner" class="mining-webgpu-details">
          <summary>{{ webGpuGuide.stepsHeading || 'Browser WebGPU steps (experimental)' }}</summary>
          <div class="mining-webgpu-details-body">
            <p v-if="webGpuGuide.warning" class="small mining-webgpu-warning">{{ webGpuGuide.warning }}</p>
            <ol class="mining-webgpu-steps">
              <li v-for="(step, idx) in webGpuGuide.steps" :key="idx">
                <span>{{ step.prefix }}</span>
                <template v-if="step.code">
                  {{ ' ' }}<button
                    type="button"
                    class="mining-code-copy"
                    :title="copiedGuideCode === step.code ? 'Copied' : `Copy ${step.code}`"
                    @click="copyGuideCode(step.code)"
                  ><code>{{ step.code }}</code><span v-if="copiedGuideCode === step.code" class="mining-code-copied">Copied</span></button>
                </template>
                <template v-if="step.suffix">{{ ' ' }}<span>{{ step.suffix }}</span></template>
              </li>
            </ol>
            <p v-if="webGpuGuide.tip" class="small muted mining-webgpu-tip">{{ webGpuGuide.tip }}</p>
          </div>
        </details>
        <template v-else>
          <ol class="mining-webgpu-steps">
            <li v-for="(step, idx) in webGpuGuide.steps" :key="idx">
              <span>{{ step.prefix }}</span>
              <template v-if="step.code">
                {{ ' ' }}<button
                  type="button"
                  class="mining-code-copy"
                  :title="copiedGuideCode === step.code ? 'Copied' : `Copy ${step.code}`"
                  @click="copyGuideCode(step.code)"
                ><code>{{ step.code }}</code><span v-if="copiedGuideCode === step.code" class="mining-code-copied">Copied</span></button>
              </template>
              <template v-if="step.suffix">{{ ' ' }}<span>{{ step.suffix }}</span></template>
            </li>
          </ol>
          <p v-if="webGpuGuide.tip" class="small muted mining-webgpu-tip">{{ webGpuGuide.tip }}</p>
          <p class="small mining-desktop-cta">
            Prefer native GPU mining?
            <a :href="DESKTOP_MINER_RELEASES_URL" target="_blank" rel="noopener noreferrer" data-testid="desktop-miner-link">Download the latest Lotus desktop miner</a>.
          </p>
        </template>
      </section>

      <template v-if="gpu">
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
          <p class="small muted mining-intensity-hint">
            Set to 100% for full speed; lower intensity leaves more GPU capacity for other apps.
            For maximum hashrate, use the <a :href="DESKTOP_MINER_RELEASES_URL" target="_blank" rel="noopener noreferrer">desktop GPU miner</a>.
          </p>
          <p v-if="gpuAdapter" class="small muted mining-gpu-info" data-testid="mining-gpu-adapter">
            Active GPU: <span>{{ gpuAdapter }}</span>
          </p>
        </div>

        <div class="mining-status-slot">
          <p v-if="termsError" role="alert" class="mining-error">{{ termsError }}</p>
          <p v-else-if="poolError" ref="errorElement" tabindex="-1" role="alert" class="mining-error">{{ poolError }}</p>
          <p v-else-if="poolStatus" ref="statusElement" tabindex="-1" role="status" class="small mining-status-text">{{ poolStatus }}</p>
          <p v-else-if="reviewed" class="small muted mining-terms">
            Pool fee {{ reviewed.feeBps / 100 }}%. The pool keeps unpaid work for future blocks.
          </p>
          <p v-else-if="termsLoading" role="status" class="small muted mining-terms">Loading pool terms…</p>
        </div>

        <div class="mining-actions">
          <button
            v-if="termsError || poolError"
            type="button"
            class="secondary mining-retry-btn"
            :disabled="termsLoading"
            @click="loadPoolTerms"
          >
            Retry pool terms
          </button>
          <button
            v-if="!canStop"
            type="button"
            class="mining-start-btn"
            :disabled="!reviewed || !address || termsLoading"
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
            <dt>Unpaid work (expected hashes)</dt>
            <dd :title="unpaidWeight !== null ? `Share weight: ${unpaidWeight} (×2 expected hashes)` : undefined">
              {{ formattedUnpaidHashes ?? '—' }}
            </dd>
            <span class="mining-stat-note">Each block the pool finds pays 1/8 (12.5%) of your unpaid work. If it has no room for everyone, those owed the most go first.</span>
          </div>
          <div class="mining-stat" data-testid="mining-pending-payout">
            <dt>Pending payout (estimate)</dt>
            <dd>{{ formattedPendingPayout ?? '—' }}</dd>
          </div>
          <div class="mining-stat">
            <dt>Expected payment in the next pool block</dt>
            <dd>
              <template v-if="paidNextBlock === true && estimateAtoms !== null">{{ formatAmount(estimateAtoms) }} XPI</template>
              <template v-else-if="paidNextBlock === false">No payment estimated for the next block</template>
              <template v-else>Estimate unavailable</template>
            </dd>
            <span class="mining-stat-note" data-testid="mining-pool-eta">
              <template v-if="formattedPoolHashRate && formattedTimeToBlock">
                Pool rate {{ formattedPoolHashRate }} · Est. next block {{ formattedTimeToBlock }}
              </template>
              <template v-else-if="formattedPoolHashRate">
                Pool rate {{ formattedPoolHashRate }}
              </template>
              <template v-else>
                Pool rate &amp; block ETA unavailable from pool feed.
              </template>
            </span>
          </div>
          <div v-if="running && poolJobPayout" class="mining-stat">
            <dt>Total miner rewards in this job</dt>
            <dd>{{ formatAmount(poolJobPayout.worker_reward_sats) }} XPI</dd>
          </div>
          <div v-if="running && poolJobPayout" class="mining-stat">
            <dt>Pool fee in this job</dt>
            <dd>{{ formatAmount(poolJobPayout.operator_commission_sats) }} XPI</dd>
          </div>
        </dl>

        <section class="mining-payouts" aria-label="Recent pool payouts" data-testid="mining-payouts-section">
          <h3 class="mining-payouts-heading">Recent pool payouts</h3>
          <ul v-if="payoutRows.length" class="mining-payouts-list">
            <li v-for="row in payoutRows" :key="`${row.txid}:${row.height}`" class="mining-payout-item">
              <component
                :is="payoutExplorerUrl(row) ? 'a' : 'div'"
                class="mining-payout-row"
                :class="{ 'mining-payout-row-link': Boolean(payoutExplorerUrl(row)) }"
                :href="payoutExplorerUrl(row) || undefined"
                :target="payoutExplorerUrl(row) ? '_blank' : undefined"
                :rel="payoutExplorerUrl(row) ? 'noopener noreferrer' : undefined"
              >
                <div class="mining-payout-main">
                  <strong class="mining-payout-amount">+{{ formatAmount(row.value) }} XPI</strong>
                  <span class="small muted">Block #{{ row.height.toLocaleString('en-US') }}</span>
                </div>
                <span class="mining-payout-meta">
                  <span class="small" :class="row.spendable ? 'mining-payout-ready' : 'mining-payout-maturing'">
                    <template v-if="row.spendable">
                      Spendable (block #{{ row.spendableHeight.toLocaleString('en-US') }})
                    </template>
                    <template v-else-if="row.blocksRemaining !== null">
                      Spendable at block #{{ row.spendableHeight.toLocaleString('en-US') }} ({{ row.blocksRemaining }} {{ row.blocksRemaining === 1 ? 'block' : 'blocks' }} left)
                    </template>
                    <template v-else>
                      Spendable at block #{{ row.spendableHeight.toLocaleString('en-US') }} (+100 blocks)
                    </template>
                  </span>
                  <span v-if="payoutExplorerUrl(row)" class="mining-payout-ext" aria-hidden="true">↗</span>
                </span>
              </component>
            </li>
          </ul>
          <p v-else class="small muted mining-payouts-empty">
            No pool payouts received by this wallet yet. Rewards appear here as pool blocks land and become spendable 100 blocks after the reward block.
          </p>
        </section>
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

.mining-status-badge--starting {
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
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: .6rem;
  min-inline-size: 0;
  padding: .55rem .55rem .55rem .75rem;
  border-radius: .65rem;
  background: rgba(12, 16, 24, 0.6);
  border: 1px solid var(--border-subtle);
}

.mining-payout-copy {
  display: grid;
  gap: .15rem;
  min-inline-size: 0;
  flex: 1 1 auto;
}

.mining-copy-btn {
  flex: 0 0 auto;
  display: inline-grid;
  place-items: center;
  width: 36px;
  height: 36px;
  min-width: 36px;
  min-height: 36px;
  padding: 0;
  border-radius: .5rem;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  box-shadow: none;
  cursor: pointer;
  transition: color 140ms ease, background-color 140ms ease, border-color 140ms ease;
}

.mining-copy-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.07);
  border-color: var(--border-subtle);
  color: var(--text-primary);
  box-shadow: none;
  transform: none;
}

.mining-copy-btn.copied {
  color: #6ee7b7;
  background: rgba(16, 185, 129, 0.14);
  border-color: rgba(52, 211, 153, 0.35);
}

.mining-meta-label {
  font-size: .74rem;
  font-weight: 650;
  letter-spacing: .04em;
  text-transform: uppercase;
  color: var(--text-secondary);
}

.mining-address {
  font-size: .86rem;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.mining-address-field {
  inline-size: 100%;
  min-inline-size: 0;
  font-family: ui-monospace, monospace;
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

.mining-webgpu-guide {
  display: grid;
  gap: .5rem;
  padding: .85rem .95rem;
  border-radius: 12px;
  border: 1px solid rgba(251, 191, 36, 0.32);
  background: rgba(251, 191, 36, 0.08);
}

.mining-webgpu-title {
  margin: 0;
  font-size: .95rem;
  font-weight: 700;
  color: #fde68a;
}

.mining-webgpu-summary,
.mining-webgpu-tip,
.mining-desktop-cta {
  margin: 0;
}

.mining-webgpu-steps {
  margin: 0;
  padding-left: 1.25rem;
  display: grid;
  gap: .4rem;
  font-size: .88rem;
  line-height: 1.45;
  color: var(--text-primary);
}

.mining-code-copy {
  display: inline-flex;
  align-items: center;
  gap: .35rem;
  min-height: 0;
  min-width: 0;
  padding: .1rem .4rem;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(15, 23, 42, 0.72);
  color: #f8fafc;
  font-size: .84em;
  font-weight: 500;
  box-shadow: none;
  vertical-align: baseline;
}

.mining-code-copy:hover:not(:disabled) {
  background: rgba(30, 41, 59, 0.92);
  border-color: rgba(244, 114, 182, 0.45);
  transform: none;
  box-shadow: none;
}

.mining-code-copy code {
  font-family: var(--font-mono);
  word-break: break-all;
}

.mining-code-copied {
  font-size: .78em;
  font-weight: 700;
  color: #34d399;
}

.mining-desktop-cta a,
.mining-intensity-hint a {
  color: #f472b6;
  text-decoration: underline;
  text-underline-offset: 2px;
}

.mining-webgpu-details {
  margin-top: .15rem;
  border-top: 1px solid rgba(251, 191, 36, 0.22);
  padding-top: .45rem;
}

.mining-webgpu-details summary {
  cursor: pointer;
  font-size: .85rem;
  font-weight: 600;
  color: var(--text-secondary);
}

.mining-webgpu-details-body {
  display: grid;
  gap: .5rem;
  padding-top: .5rem;
}

.mining-webgpu-warning {
  margin: 0;
  color: #fca5a5;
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

.mining-stat-note {
  display: block;
  margin-top: .2rem;
  font-size: .74rem;
  line-height: 1.35;
  color: var(--text-secondary);
}

.mining-payouts {
  display: grid;
  gap: .45rem;
  padding-top: .5rem;
  border-top: 1px solid var(--border-subtle);
}

.mining-payouts-heading {
  margin: 0;
  font-size: .84rem;
  font-weight: 700;
  color: var(--text-primary);
}

.mining-payouts-empty {
  margin: 0;
}

.mining-payouts-list {
  display: grid;
  gap: .4rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.mining-payout-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: .25rem .75rem;
  padding: .5rem .7rem;
  border-radius: .6rem;
  background: rgba(12, 16, 24, 0.55);
  border: 1px solid var(--border-subtle);
  text-decoration: none;
  color: inherit;
}

.mining-payout-row-link {
  transition: border-color 140ms ease, background 140ms ease;
}

.mining-payout-row-link:hover,
.mining-payout-row-link:focus-visible {
  border-color: rgba(244, 114, 182, 0.45);
  background: rgba(232, 93, 153, 0.08);
}

.mining-payout-meta {
  display: inline-flex;
  align-items: center;
  gap: .45rem;
}

.mining-payout-ext {
  color: var(--text-secondary);
  font-size: .82rem;
  transition: color 140ms ease, transform 140ms ease;
}

.mining-payout-row-link:hover .mining-payout-ext {
  color: var(--accent, #f472b6);
  transform: translate(1px, -1px);
}

.mining-payout-main {
  display: inline-flex;
  align-items: baseline;
  gap: .5rem;
}

.mining-payout-amount {
  font-size: .9rem;
  font-weight: 700;
  color: #6ee7b7;
  font-variant-numeric: tabular-nums;
}

.mining-payout-maturing {
  color: #fde68a;
}

.mining-payout-ready {
  color: #6ee7b7;
}

</style>
