<script setup lang="ts">
import { shallowRef } from 'vue';
import { historyView } from '~~/src/history';
import { usePageLoad } from '~/composables/usePageLoad';
import { useExplorer } from '~/composables/useExplorer';

useHead({ title: 'Daily history · Lotus Explorer' });
const explorer = useExplorer();
const nodes = shallowRef<Node[]>([]);

const load = usePageLoad(() => 'history', async ({ signal }) => {
  nodes.value = historyView(explorer.state.config.dailyStats, signal);
});

await load.settled;
</script>

<template>
  <ExplorerPage title="Daily history" tabs>
    <RecordMount :nodes="nodes" />
  </ExplorerPage>
</template>
