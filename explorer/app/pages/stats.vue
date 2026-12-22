<script setup lang="ts">
import { shallowRef } from 'vue';
import { useRoute } from 'vue-router';
import { analyticsDetail } from '~~/src/analytics';
import { usePageLoad } from '~/composables/usePageLoad';
import { renderJson } from '~/utils/legacy-render';

useHead({ title: 'Network statistics · Lotus Explorer' });
const route = useRoute();
const nodes = shallowRef<Node[]>([]);

usePageLoad(() => '/stats' + route.fullPath.slice(route.path.length), async ({ client, signal }) => {
  const query = route.fullPath.slice(route.path.length);
  const analytics = analyticsDetail('/stats' + query, client, signal, data => renderJson(data));
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([analytics.start(), new Promise<void>(resolve => { timer = setTimeout(resolve, 1500); })]);
  if (timer) clearTimeout(timer);
  signal.throwIfAborted();
  nodes.value = analytics.elements;
}, () => { nodes.value = []; });
</script>

<template>
  <div class="explorer-page">
    <h2 class="explorer-page__title">Network statistics</h2>
    <NetworkTabs />
    <RecordMount :nodes="nodes" />
  </div>
</template>
