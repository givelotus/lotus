<script setup lang="ts">
import { computed, shallowRef } from 'vue';
import { object, type Json, type ObjectValue } from '~~/src/client';
import { networkAnalytics } from '~~/src/analytics';
import { formatFeeRate, recentBlockActivity, setStripMempool, type MempoolSnapshot } from '~~/src/records';
import { usePageLoad } from '~/composables/usePageLoad';
import { blockTimeUtc, formatBytes } from '~/utils/format';

useHead({ title: 'Network · Lotus Explorer' });

const blocks = shallowRef<ObjectValue[]>([]);
const mempool = shallowRef<MempoolSnapshot | null>(null);
const analyticsNodes = shallowRef<Node[]>([]);
const activityNodes = shallowRef<Node[]>([]);

const tip = computed(() => blocks.value[0]);
const recentTxs = computed(() => blocks.value.reduce((n, b) => n + BigInt(String(b.tx_count)), 0n));

usePageLoad(() => 'network', async ({ pinned, client, signal }) => {
  const env = await pinned.get('/blocks?page_size=12');
  const items = (env.data.items as Json[]).map(object);
  const activity = recentBlockActivity(items);
  const strip = activity.find(el => el.classList.contains('block-strip'));
  const analytics = networkAnalytics(client, signal, env, items, snapshot => {
    mempool.value = snapshot;
    if (strip) setStripMempool(strip, snapshot);
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([analytics.start(), new Promise<void>(resolve => { timer = setTimeout(resolve, 1500); })]);
  if (timer) clearTimeout(timer);
  signal.throwIfAborted();
  blocks.value = items;
  analyticsNodes.value = analytics.elements;
  activityNodes.value = activity;
}, () => {
  blocks.value = [];
  analyticsNodes.value = [];
  activityNodes.value = [];
});
</script>

<template>
  <div class="explorer-page">
    <h2 class="explorer-page__title">Network overview</h2>
    <NetworkTabs />
    <div class="stat-grid">
      <StatTile label="Tip height" :value="tip ? String(tip.height) : undefined" :detail="tip ? blockTimeUtc(tip.time) : undefined" />
      <StatTile label="Transactions in recent blocks" :value="blocks.length ? String(recentTxs) : undefined" :detail="blocks.length ? blocks.length + ' blocks' : undefined" />
      <StatTile label="Mempool" :value="mempool ? mempool.tx_count + ' txs' : undefined" :detail="mempool ? formatBytes(mempool.bytes) + ' · min ' + formatFeeRate(mempool.min_fee_per_kb_atoms) : 'Next block (mempool)'" />
    </div>
    <RecordMount :nodes="analyticsNodes" />
    <UiCard v-if="activityNodes.length" class="explorer-panel" bordered flat>
      <h3 class="explorer-panel__title">Latest blocks</h3>
      <RecordMount :nodes="activityNodes" />
      <UiButton to="/blocks" flat no-caps label="All blocks →" />
    </UiCard>
  </div>
</template>
