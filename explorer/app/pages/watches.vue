<script setup lang="ts">
import { shallowRef } from 'vue';
import { useRoute } from 'vue-router';
import { WatchEvents } from '~~/src/watch-events';
import { watchPanel } from '~~/src/watches';
import { addressWatchPanel } from '~~/src/address-watches';
import { usePageLoad } from '~/composables/usePageLoad';
import { useExplorer } from '~/composables/useExplorer';

useHead({ title: 'Watches · Lotus Explorer' });
const route = useRoute();
const explorer = useExplorer();
const nodes = shallowRef<Node[]>([]);

// The live watch feed (SSE on /api/v1/explorer/watch-events) is owned by
// WatchEvents and closes when the page's abort signal fires.
usePageLoad(() => route.fullPath, async ({ client, signal }) => {
  const draft = typeof route.query.address === 'string' ? route.query.address.slice(0, 80) : '';
  const feed = new WatchEvents(signal);
  nodes.value = [
    watchPanel(client, explorer.transactionWatches, signal, feed),
    addressWatchPanel(client, explorer.addressWatches, signal, draft, feed),
  ];
});
</script>

<template>
  <div class="explorer-page explorer-page--wide">
    <h2 class="explorer-page__title">Watch list</h2>
    <RecordMount class="watch-panels" :nodes="nodes" />
  </div>
</template>
