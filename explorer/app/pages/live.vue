<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useExplorer } from '~/composables/useExplorer';
import { useLiveFeed, type LiveBlockItem, type LiveTxInspection, type LiveTxItem } from '~/composables/useLiveFeed';
import { nativeTicker, nativeTickerForHrp } from '~~/src/network-base';
import { formatBytes } from '~/utils/format';
import { txCountText } from '~~/src/records';
import type LiveSnowstormCanvas from '~/components/LiveSnowstormCanvas.vue';

useHead({ title: 'Live · Lotus Explorer' });

const explorer = useExplorer();
const enabled = computed(() => explorer.state.config.liveTraffic);
const ticker = computed(() => explorer.state.config.watchHrp ? nativeTickerForHrp(explorer.state.config.watchHrp) : nativeTicker());

const canvasRef = ref<InstanceType<typeof LiveSnowstormCanvas> | null>(null);
const paused = ref(false);
const calmMode = ref(false);
const showLegend = ref(false);
const nowMs = ref(Date.now());

const inspectorOpen = ref(false);
const inspectorLoading = ref(false);
const inspectedTx = ref<LiveTxInspection | null>(null);
const inspectedBlock = ref<LiveBlockItem | null>(null);
let inspectAbort: AbortController | null = null;
let clockTimer: ReturnType<typeof setInterval> | null = null;

const feed = useLiveFeed({
  onWaiting: items => canvasRef.value?.setWaiting(items),
  onMined: txids => canvasRef.value?.harvestTxs(txids),
  onTxAdded: item => canvasRef.value?.addTx(item),
  onTxStatus: (txid, state) => canvasRef.value?.updateTxStatus(txid, state),
  onTxMeta: meta => canvasRef.value?.updateTxMeta(meta),
  onTxDissolve: txid => canvasRef.value?.dissolveTx(txid),
  onBlockConnected: () => canvasRef.value?.triggerBlockBloom(),
});

// The list shows the newest few of the transactions drawn in the scene.
const LIST_TXS = 28;
const mempool = computed(() => feed.snapshot.value?.mempool ?? null);
const listed = computed(() => feed.waitingTxs.value.slice(0, LIST_TXS));
const mempoolDetail = computed(() => {
  if (mempool.value) return formatBytes(mempool.value.bytes);
  if (feed.status.value === 'reconnecting') return 'Reconnecting…';
  return feed.snapshot.value || feed.status.value === 'error' ? 'Unavailable right now' : 'Loading…';
});
// Say so whenever the page shows fewer transactions than are waiting.
const partialNote = computed(() => {
  const drawn = feed.waitingTxs.value.length;
  const total = Math.max(mempool.value?.tx_count ?? 0, drawn);
  if (!drawn || total <= listed.value.length) return null;
  const number = (n: number) => n.toLocaleString('en-US');
  return `Listing the newest ${number(listed.value.length)} of ${number(total)} waiting transactions; `
    + (drawn < total ? `the scene above shows the newest ${number(drawn)}.` : 'the scene above shows them all.');
});
const offline = computed(() => feed.status.value === 'reconnecting' || feed.status.value === 'error');
const emptyNote = computed(() => {
  if (feed.status.value === 'error') return 'This explorer is not serving a live stream.';
  if (feed.status.value === 'reconnecting') return 'Reconnecting to the live stream…';
  if (mempool.value?.tx_count === 0) return 'Quiet network — no transactions are waiting. New ones appear here as they arrive.';
  return feed.snapshot.value && !mempool.value
    ? 'The waiting transactions are unavailable right now. New ones appear here as they arrive.'
    : 'Loading waiting transactions…';
});

const elapsedSeconds = computed(() => {
  const blockTime = feed.snapshot.value?.block_time;
  if (!blockTime) return null;
  return Math.max(0, Math.floor(nowMs.value / 1000) - blockTime);
});

const elapsedLabel = computed(() => {
  const s = elapsedSeconds.value;
  if (s === null) return 'Waiting for tip';
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}m ${String(rem).padStart(2, '0')}s since last block`;
});

const statusLabel = computed(() => {
  if (!enabled.value) return 'Disabled';
  if (paused.value) return 'Paused';
  switch (feed.status.value) {
    case 'connected': return feed.snapshot.value?.sampled ? 'Connected · Sampled' : 'Connected';
    case 'connecting': return 'Connecting…';
    case 'reconnecting': return 'Reconnecting…';
    case 'error': return 'No live stream';
    default: return 'Disabled';
  }
});

function formatXpi(atomsStr: string | null): string {
  if (!atomsStr) return 'Unavailable';
  try {
    const atoms = BigInt(atomsStr);
    const whole = atoms / 1_000_000n;
    const frac = (atoms % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
    return frac ? `${whole.toLocaleString('en-US')}.${frac} ${ticker.value}` : `${whole.toLocaleString('en-US')} ${ticker.value}`;
  } catch {
    return 'Unavailable';
  }
}

function stateLabel(state: LiveTxItem['state']): string {
  if (state === 'snowstorm') return 'Snowstorm (pre-consensus)';
  if (state === 'confirmed') return 'PoW Block (included)';
  return 'Mempool (unconfirmed)';
}

async function openTxInspector(txid: string, state: LiveTxItem['state']) {
  inspectAbort?.abort();
  inspectAbort = new AbortController();
  inspectedBlock.value = null;
  inspectedTx.value = {
    txid,
    state,
    totalOutputAtoms: null,
    feeAtoms: null,
    sizeBytes: null,
    hasToken: false,
    hasCovenant: false,
    blockHeight: null,
    source: 'unavailable',
  };
  inspectorOpen.value = true;
  inspectorLoading.value = true;
  try {
    inspectedTx.value = await feed.inspectTx(txid, state, inspectAbort.signal);
  } finally {
    inspectorLoading.value = false;
  }
}

function openBlockInspector(block: LiveBlockItem) {
  inspectAbort?.abort();
  inspectedTx.value = null;
  inspectedBlock.value = block;
  inspectorOpen.value = true;
  inspectorLoading.value = false;
}

onMounted(() => {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    calmMode.value = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
  if (enabled.value) {
    feed.connectStream();
    clockTimer = setInterval(() => { nowMs.value = Date.now(); }, 1000);
  }
});

onBeforeUnmount(() => {
  inspectAbort?.abort();
  if (clockTimer) clearInterval(clockTimer);
  feed.disconnectStream();
});
</script>

<template>
  <div class="explorer-page live-page">
    <div class="live-page__header">
      <h2 class="explorer-page__title">Live Snowstorm</h2>
      <div v-if="enabled" class="live-page__controls">
        <UiBadge :label="statusLabel" outline rounded data-testid="live-status-badge" />
        <UiButton
          outline
          rounded
          dense
          no-caps
          :label="paused ? 'Resume' : 'Pause'"
          data-testid="live-pause-btn"
          @click="paused = !paused"
        />
        <UiButton
          outline
          rounded
          dense
          no-caps
          :label="calmMode ? 'Calm mode: On' : 'Calm mode'"
          data-testid="live-calm-btn"
          @click="calmMode = !calmMode"
        />
        <UiButton
          flat
          rounded
          dense
          no-caps
          :label="showLegend ? 'Hide legend' : 'Legend'"
          data-testid="live-legend-btn"
          @click="showLegend = !showLegend"
        />
      </div>
    </div>

    <LotusEmptyState
      v-if="!enabled"
      title="Live traffic visualizer is disabled"
      description="This explorer instance is not serving the optional live mempool and Snowstorm stream."
      data-testid="live-disabled-state"
    />

    <template v-else>
      <UiCard v-if="showLegend" class="explorer-panel live-legend" bordered flat data-testid="live-legend-card">
        <h3 class="explorer-panel__title">How to read the scene</h3>
        <ul class="live-legend__list">
          <li><strong>Mempool (top):</strong> Each snowflake is a waiting transaction, blown about until a block takes it.</li>
          <li><strong>Snowstorm (middle):</strong> Transactions the nodes agree on spiral in and freeze into one crystal. This is agreement, not finality. Snowstorm runs only when enough nodes take part.</li>
          <li><strong>Block (bottom):</strong> When a block is found, the lotus draws in the transactions it includes. One that leaves without being mined blows away. One that fades has only left the list shown here.</li>
          <li><strong>Size and color:</strong> The larger a flake, the more {{ ticker }} its transaction sends, change included. Gold ones send 100,000 or more. Violet marks native tokens, green marks MAST covenants. A flake stays plain until its details are read.</li>
        </ul>
      </UiCard>

      <div class="stat-grid">
        <StatTile
          label="Tip height"
          :value="feed.snapshot.value?.height ?? '—'"
          :detail="elapsedLabel"
        />
        <StatTile
          label="Mempool"
          :value="mempool ? txCountText(mempool.tx_count) : '—'"
          :detail="mempoolDetail"
        />
        <StatTile
          label="Observed rate (10s)"
          :value="feed.snapshot.value ? `${feed.snapshot.value.tps_10s} tx/s` : '0 tx/s'"
          :detail="feed.snapshot.value?.sampled ? 'Visuals sampled under burst' : 'Unfiltered live stream'"
        />
      </div>

      <LiveSnowstormCanvas
        ref="canvasRef"
        :paused="paused"
        :calm-mode="calmMode"
        :elapsed-seconds="elapsedSeconds"
        :current="feed.status.value === 'connected' && mempool !== null"
        :total="mempool?.tx_count ?? null"
        :last-block="feed.recentBlocks.value[0]"
        @select="sel => openTxInspector(sel.txid, sel.state)"
      />

      <div v-if="feed.recentBlocks.value.length" class="live-blocks" aria-label="Recent blocks">
        <span class="live-strip__label">Recent blocks:</span>
        <UiButton
          v-for="block in feed.recentBlocks.value"
          :key="block.height"
          outline
          rounded
          dense
          no-caps
          :label="`#${block.height}`"
          @click="openBlockInspector(block)"
        />
      </div>

      <UiCard class="explorer-panel live-activity" bordered flat>
        <h3 class="explorer-panel__title">Recent live activity</h3>
        <p v-if="offline && listed.length" class="live-activity__note" data-testid="live-stale-note">
          Not live: these were waiting when the connection was lost.
        </p>
        <p v-if="partialNote" class="live-activity__note" data-testid="live-partial-note">{{ partialNote }}</p>
        <p v-if="!listed.length" class="live-activity__note">{{ emptyNote }}</p>
        <ul v-else class="live-activity__list">
          <li v-for="tx in listed" :key="tx.txid" class="live-activity__item">
            <button
              type="button"
              class="live-activity__btn"
              @click="openTxInspector(tx.txid, tx.state)"
            >
              <span class="live-activity__txid">{{ tx.txid.slice(0, 12) }}…{{ tx.txid.slice(-8) }}</span>
              <span class="live-activity__meta">
                <UiBadge :label="stateLabel(tx.state)" outline rounded />
                <UiBadge v-if="tx.meta?.has_token" label="Token" outline rounded />
                <UiBadge v-if="tx.meta?.has_covenant" label="Covenant" outline rounded />
              </span>
            </button>
          </li>
        </ul>
      </UiCard>

      <LotusDialog
        :open="inspectorOpen"
        :title="inspectedBlock ? `Block #${inspectedBlock.height}` : 'Live Transaction'"
        :description="inspectedBlock ? 'PoW block inclusion (finality unknown)' : (inspectedTx ? stateLabel(inspectedTx.state) : undefined)"
        size="sm"
        @update:open="val => { inspectorOpen = val; }"
      >
        <div v-if="inspectedBlock" class="live-inspector">
          <p class="live-inspector__mono">{{ inspectedBlock.block_id ?? 'Block ID unavailable' }}</p>
          <p v-if="inspectedBlock.harvestedCount > 0">
            Harvested {{ inspectedBlock.harvestedCount }} visible live particle(s) on arrival.
          </p>
          <div class="live-inspector__actions">
            <NuxtLink :to="`/block/${inspectedBlock.block_id ?? inspectedBlock.height}`" @click="inspectorOpen = false">
              Open block in Explorer →
            </NuxtLink>
          </div>
        </div>

        <div v-else-if="inspectedTx" class="live-inspector">
          <p class="live-inspector__mono">{{ inspectedTx.txid }}</p>
          <p v-if="inspectorLoading">Loading transaction details…</p>
          <dl v-else class="live-inspector__dl">
            <dt>Status</dt>
            <dd>{{ stateLabel(inspectedTx.state) }}</dd>
            <dt>Total outputs</dt>
            <dd>{{ formatXpi(inspectedTx.totalOutputAtoms) }}</dd>
            <dt>Fee</dt>
            <dd>{{ formatXpi(inspectedTx.feeAtoms) }}</dd>
            <dt>Size</dt>
            <dd>{{ inspectedTx.sizeBytes ? formatBytes(inspectedTx.sizeBytes) : 'Unavailable' }}</dd>
            <dt>Features</dt>
            <dd>
              {{ [inspectedTx.hasToken && 'Native token', inspectedTx.hasCovenant && 'MAST covenant'].filter(Boolean).join(', ') || `Standard ${ticker}` }}
            </dd>
          </dl>
          <div class="live-inspector__actions">
            <NuxtLink :to="`/tx/${inspectedTx.txid}`" @click="inspectorOpen = false">
              Open transaction in Explorer →
            </NuxtLink>
          </div>
        </div>
      </LotusDialog>
    </template>
  </div>
</template>

<style scoped>
.live-page__header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.live-page__controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.live-legend__list {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 6px;
}

.live-blocks {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
}

.live-strip__label {
  font-size: 0.875rem;
  color: var(--lotus-text-muted, #94a3b8);
}

.live-activity {
  margin-top: 12px;
}

.live-activity__note {
  margin: 0 0 10px;
  color: var(--lotus-text-muted, #94a3b8);
}

.live-activity__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 6px;
}

.live-activity__btn {
  width: 100%;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--lotus-border, rgba(148, 163, 184, 0.2));
  background: transparent;
  color: inherit;
  cursor: pointer;
  text-align: left;
}

.live-activity__btn:hover {
  border-color: var(--lotus-accent, #f5b942);
}

.live-activity__txid {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.875rem;
}

.live-activity__meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.live-inspector {
  display: grid;
  gap: 12px;
}

.live-inspector__mono {
  margin: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.8rem;
  word-break: break-all;
}

.live-inspector__dl {
  margin: 0;
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 6px 14px;
}

.live-inspector__dl dt {
  color: var(--lotus-text-muted, #94a3b8);
}

.live-inspector__dl dd {
  margin: 0;
}

.live-inspector__actions {
  padding-top: 4px;
}
</style>
