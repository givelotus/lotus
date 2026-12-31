<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue';
import { object, type Envelope, type Json, type ObjectValue } from '~~/src/client';
import { blockCharts, durationText, hashrateText, lastDayActivity, networkAnalytics, significant, statsChart } from '~~/src/analytics';
import { formatFeeRate, formatRelativeAge, recentBlockActivity, setBlockReward, setStripMempool, txCountText, type MempoolSnapshot } from '~~/src/records';
import { usePageLoad } from '~/composables/usePageLoad';
import { formatBytes } from '~/utils/format';

useHead({ title: 'Network · Lotus Explorer' });

// The latest-blocks list shows the first rows of the page the charts plot.
const LIST_BLOCKS = 12;
const CHART_BLOCKS = 100;

const blocks = shallowRef<ObjectValue[]>([]);
const mempool = shallowRef<MempoolSnapshot | null>(null);
const stats = shallowRef<ObjectValue | null>(null);
const day = shallowRef<{ blocks: bigint; transactions: bigint } | null>(null);
const analyticsNodes = shallowRef<Node[]>([]);
const chartNodes = shallowRef<Node[]>([]);
const activityNodes = shallowRef<Node[]>([]);
const now = ref(Date.now());
const clock = setInterval(() => { now.value = Date.now(); }, 30_000);
onBeforeUnmount(() => clearInterval(clock));

const tip = computed(() => blocks.value[0]);
const count = (n: bigint) => new Intl.NumberFormat('en-US').format(n);
const statText = (key: string, format: (value: string) => string) => {
  const value = stats.value?.[key];
  return typeof value === 'string' ? format(value) : undefined;
};

const load = usePageLoad(() => 'network', async ({ pinned, client, signal }) => {
  const env = await pinned.get('/blocks?page_size=' + CHART_BLOCKS);
  const items = (env.data.items as Json[]).map(object);
  const listed = items.slice(0, LIST_BLOCKS);
  const activity = recentBlockActivity(listed);
  const strip = activity.find(el => el.classList.contains('block-strip'));
  const analytics = networkAnalytics(client, signal, snapshot => {
    mempool.value = snapshot;
    if (strip) setStripMempool(strip, snapshot);
  }, (statsEnv: Envelope) => { stats.value = statsEnv.data; });
  void lastDayActivity(client, signal).then(result => { day.value = result; }, () => { day.value = null; });
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([analytics.start(), new Promise<void>(resolve => { timer = setTimeout(resolve, 1500); })]);
  if (timer) clearTimeout(timer);
  signal.throwIfAborted();
  blocks.value = items;
  analyticsNodes.value = analytics.elements;
  chartNodes.value = blockCharts(items);
  activityNodes.value = activity;
  // Rewards come from each block's detail, in the same pinned snapshot.
  const table = activity.find(el => el.querySelector('[data-reward-for]'));
  if (table) {
    for (const block of listed) {
      const id = String(block.block_id);
      void pinned.get('/blocks/' + id).then(detail => {
        if (!signal.aborted) setBlockReward(table, id, detail.data.totals);
      }, () => {});
    }
  }
}, () => {
  blocks.value = [];
  stats.value = null;
  day.value = null;
  analyticsNodes.value = [];
  chartNodes.value = [];
  activityNodes.value = [];
});

await load.settled;
</script>

<template>
  <div class="explorer-page explorer-page--wide overview-page">
    <h2 class="explorer-page__title">Network overview</h2>
    <NetworkTabs />
    <div class="stat-grid stat-grid--glance">
      <StatTile label="Height" :value="tip ? String(tip.height) : undefined" :to="statsChart('height')" :detail="tip ? 'last block ' + formatRelativeAge(tip.time, now) : undefined" :detail-to="tip ? '/block/' + tip.block_id : undefined" />
      <StatTile label="Block time" :value="statText('avg_block_interval_secs', v => durationText(Number(v)))" :to="statsChart('interval')" :detail="day ? count(day.blocks) + (day.blocks === 1n ? ' block' : ' blocks') + ' in 24 h' : undefined" />
      <StatTile label="Estimated hashrate" :value="statText('hashrate_hs', v => hashrateText(v))" :to="statsChart('hashrate')" detail="last 24 h" />
      <StatTile label="Difficulty" :value="statText('difficulty', v => significant(v))" :to="statsChart('difficulty')" />
      <StatTile label="Mempool" to="/live" :value="mempool ? txCountText(mempool.tx_count) : undefined" :detail="mempool ? formatBytes(mempool.bytes) + (mempool.min_fee_per_kb_atoms === null ? '' : ' · min ' + formatFeeRate(mempool.min_fee_per_kb_atoms)) : 'Next block (mempool)'" />
      <StatTile label="Transactions in 24 h" :value="day ? count(day.transactions) : undefined" :to="statsChart('transactions', '24h')" detail="excl. block rewards" />
    </div>
    <div v-if="chartNodes.length" class="block-charts">
      <RecordMount :nodes="chartNodes" />
    </div>
    <RecordMount class="overview-panels" :nodes="analyticsNodes" />
    <UiCard v-if="activityNodes.length" class="explorer-panel latest-blocks" bordered flat>
      <h3 class="explorer-panel__title">Latest blocks</h3>
      <RecordMount :nodes="activityNodes" />
      <UiButton to="/blocks" flat no-caps label="All blocks →" />
    </UiCard>
  </div>
</template>
