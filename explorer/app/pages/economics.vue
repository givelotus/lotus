<script setup lang="ts">
import { computed, shallowRef } from 'vue';
import { useRoute } from 'vue-router';
import { analyticsDetail } from '~~/src/analytics';
import { nativeTicker, nativeTickerForHrp } from '~~/src/network-base';
import { useExplorer } from '~/composables/useExplorer';
import { usePageLoad } from '~/composables/usePageLoad';
import { renderJson } from '~/utils/legacy-render';

useHead({ title: 'Economics · Lotus Explorer' });
const explorer = useExplorer();
const ticker = computed(() => explorer.state.config.watchHrp ? nativeTickerForHrp(explorer.state.config.watchHrp) : nativeTicker());
const route = useRoute();
const nodes = shallowRef<Node[]>([]);

usePageLoad(() => '/price' + route.fullPath.slice(route.path.length), async ({ client, signal }) => {
  const query = route.fullPath.slice(route.path.length);
  const analytics = analyticsDetail('/price' + query, client, signal, data => renderJson(data));
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([analytics.start(), new Promise<void>(resolve => { timer = setTimeout(resolve, 1500); })]);
  if (timer) clearTimeout(timer);
  signal.throwIfAborted();
  nodes.value = analytics.elements;
}, () => { nodes.value = []; });
</script>

<template>
  <div class="explorer-page">
    <h2 class="explorer-page__title">Energy-spend {{ ticker }} price oracle</h2>
    <RecordMount :nodes="nodes" />
  </div>
</template>
