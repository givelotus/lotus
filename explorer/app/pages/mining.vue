<script setup lang="ts">
import { shallowRef } from 'vue';
import { ApiError, PinnedView, hash, object, type Json } from '~~/src/client';
import { miningCostCalculator, miningDefaults } from '~~/src/mining-cost';
import { usePageLoad } from '~/composables/usePageLoad';

useHead({ title: 'Mining cost · Lotus Explorer' });
const nodes = shallowRef<Node[]>([]);

const load = usePageLoad(() => 'mining', async ({ pinned, client, signal }) => {
  let defaults;
  try {
    // The same figures as the rest of the site: /stats has the last day's hashrate.
    const [stats, latest] = await Promise.all([new PinnedView(client, signal).get('/stats'), pinned.get('/blocks?page_size=1')]);
    const block = (latest.data.items as Json[]).map(object)[0];
    if (block) {
      const tip = await pinned.get('/blocks/' + hash(block.block_id));
      defaults = miningDefaults(Number(object(tip.data.header).bits), String(stats.data.hashrate_hs), String(object(stats.data.rewards).miner_atoms));
    }
  } catch (failure) {
    signal.throwIfAborted();
    if (failure instanceof ApiError && failure.status === 409) throw failure;
  }
  nodes.value = miningCostCalculator(defaults);
});

await load.settled;
</script>

<template>
  <div class="explorer-page">
    <h2 class="explorer-page__title">Mining cost</h2>
    <UiCard class="explorer-panel" bordered flat>
      <RecordMount :nodes="nodes" />
    </UiCard>
  </div>
</template>
