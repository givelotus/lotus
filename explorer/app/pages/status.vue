<script setup lang="ts">
import { shallowRef } from 'vue';
import { indexStatusView } from '~~/src/records';
import { usePageLoad } from '~/composables/usePageLoad';

useHead({ title: 'Index status · Lotus Explorer' });
const nodes = shallowRef<Node[]>([]);

usePageLoad(() => 'status', async ({ client, signal }) => {
  const status = await client.status(signal);
  nodes.value = indexStatusView(status);
}, () => { nodes.value = []; });
</script>

<template>
  <div class="explorer-page">
    <h2 class="explorer-page__title">Index status</h2>
    <UiCard class="explorer-panel" bordered flat>
      <RecordMount :nodes="nodes" />
    </UiCard>
  </div>
</template>
