<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { hashrateText } from '~~/src/analytics';
import { networkBase } from '~~/src/network-base';

useHead({ title: 'Pool · Lotus Explorer' });

/** GET /api/v1/explorer/pool `data`: the pool this Explorer's server reads (POOL_ORIGIN). */
interface PoolStats {
  host: string;
  enabled: boolean;
  active_workers?: string;
  pool_hashrate?: string;
  blocks_found?: string;
  accepted_shares?: string;
  rejected_shares?: string;
  fee_bps?: string;
  unpaid_recipients?: string;
  pool_address?: string;
}

const REFRESH_MS = 30_000;
const DIGITS = /^[0-9]{1,20}$/;

const pool = ref<PoolStats | null>(null);
const state = ref<'loading' | 'ready' | 'unavailable'>('loading');

const count = (value?: string) => value && DIGITS.test(value) ? BigInt(value).toLocaleString('en-US') : undefined;
const fee = (bps?: string) => bps && DIGITS.test(bps) ? String(Number(bps) / 100) + '%' : undefined;

const tiles = computed(() => {
  const p = pool.value;
  if (!p?.enabled) return [];
  return [
    { label: 'Active workers', value: count(p.active_workers) },
    { label: 'Pool hashrate', value: p.pool_hashrate && DIGITS.test(p.pool_hashrate) ? hashrateText(p.pool_hashrate) : undefined },
    { label: 'Blocks found', value: count(p.blocks_found) },
    { label: 'Accepted shares', value: count(p.accepted_shares) },
    { label: 'Rejected shares', value: count(p.rejected_shares) },
    { label: 'Fee', value: fee(p.fee_bps) },
    { label: 'Addresses owed a payout', value: count(p.unpaid_recipients) },
  ];
});

let controller: AbortController | undefined;
let timer: ReturnType<typeof setInterval> | undefined;

async function refresh() {
  controller?.abort();
  const own = controller = new AbortController();
  try {
    const response = await fetch(networkBase() + '/api/v1/explorer/pool', { signal: own.signal, headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const data = (await response.json() as { data?: PoolStats }).data;
    if (!data || typeof data.host !== 'string' || typeof data.enabled !== 'boolean') throw new Error('Invalid pool statistics');
    pool.value = data;
    state.value = 'ready';
  } catch {
    if (own.signal.aborted) return;
    pool.value = null;
    state.value = 'unavailable';
  }
}

onMounted(() => {
  void refresh();
  timer = setInterval(() => void refresh(), REFRESH_MS);
});
onBeforeUnmount(() => {
  clearInterval(timer);
  controller?.abort();
});
</script>

<template>
  <div class="explorer-page">
    <h2 class="explorer-page__title" data-testid="pool-title">{{ pool ? 'Pool · ' + pool.host : 'Pool' }}</h2>
    <NetworkTabs />
    <p v-if="state === 'loading'" class="explorer-muted">Loading…</p>
    <p v-else-if="state === 'unavailable'" class="explorer-muted" data-testid="pool-state">Unavailable</p>
    <p v-else-if="pool && !pool.enabled" class="explorer-muted" data-testid="pool-state">Pool disabled</p>
    <div v-else class="stat-grid pool-grid">
      <StatTile v-for="tile in tiles" :key="tile.label" :label="tile.label" :value="tile.value" />
      <StatTile v-if="pool?.pool_address" class="pool-address" label="Pool address">
        <NuxtLink :to="'/address/' + pool.pool_address">{{ pool.pool_address }}</NuxtLink>
      </StatTile>
    </div>
  </div>
</template>

<style scoped>
.explorer-page__title { overflow-wrap: anywhere; }
.pool-grid { grid-template-columns: repeat(auto-fill, minmax(min(10.5rem, calc(50% - .375rem)), 1fr)); }
.pool-grid > * { min-inline-size: 0; }
.pool-grid :deep(.stat-tile__label) { overflow-wrap: anywhere; }
.pool-grid :deep(.stat-tile__detail) { display: none; }
.pool-address { grid-column: 1 / -1; }
.pool-address :deep(.stat-tile__value) { font-size: .95rem; font-weight: 600; }
</style>
