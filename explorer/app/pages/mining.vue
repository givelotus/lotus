<script setup lang="ts">
import { shallowRef } from 'vue';
import { ApiError, hash, object, type Json } from '~~/src/client';
import { miningCostCalculator, recentMiningDefaults } from '~~/src/mining-cost';
import { usePageLoad } from '~/composables/usePageLoad';

useHead({ title: 'Mining cost · Lotus Explorer' });
const nodes = shallowRef<Node[]>([]);

usePageLoad(() => 'mining', async ({ pinned, signal }) => {
  let defaults;
  try {
    const env = await pinned.get('/blocks?page_size=12');
    const blocks = (env.data.items as Json[]).map(object);
    const latest = blocks[0], earliest = blocks.at(-1);
    if (latest && earliest && blocks.length > 1) {
      const tip = await pinned.get('/blocks/' + hash(latest.block_id));
      defaults = recentMiningDefaults(Number(object(tip.data.header).bits), blocks.length - 1,
        Number(latest.time) - Number(earliest.time), String(object(tip.data.totals).reward_atoms));
    }
  } catch (failure) {
    signal.throwIfAborted();
    if (failure instanceof ApiError && failure.status === 409) throw failure;
  }
  nodes.value = miningCostCalculator(defaults);
});
</script>

<template>
  <div class="explorer-page">
    <h2 class="explorer-page__title">Mining cost</h2>
    <UiCard class="explorer-panel" bordered flat>
      <RecordMount :nodes="nodes" />
    </UiCard>
  </div>
</template>
