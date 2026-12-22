<script setup lang="ts">
import { shallowRef } from 'vue';
import { historyView } from '~~/src/history';
import { usePageLoad } from '~/composables/usePageLoad';
import { useExplorer } from '~/composables/useExplorer';

useHead({ title: 'Chain history · Lotus Explorer' });
const explorer = useExplorer();
const nodes = shallowRef<Node[]>([]);

usePageLoad(() => 'history', async ({ signal }) => {
  nodes.value = historyView(explorer.state.config.dailyStats, signal);
});
</script>

<template>
  <div class="explorer-page">
    <NetworkTabs />
    <RecordMount :nodes="nodes" />
  </div>
</template>
