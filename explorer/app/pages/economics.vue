<script setup lang="ts">
import { computed } from 'vue';
import { nativeTicker, nativeTickerForHrp } from '~~/src/network-base';
import { useExplorer } from '~/composables/useExplorer';
import { useAnalyticsPage } from '~/composables/useAnalyticsPage';

definePageMeta({ keepScrollOnQuery: true });
useHead({ title: 'Economics · Lotus Explorer' });
const explorer = useExplorer();
const ticker = computed(() => explorer.state.config.watchHrp ? nativeTickerForHrp(explorer.state.config.watchHrp) : nativeTicker());
const { nodes, settled } = useAnalyticsPage('/price');

await settled;
</script>

<template>
  <div class="explorer-page">
    <h2 class="explorer-page__title">Energy-spend {{ ticker }} price oracle</h2>
    <RecordMount :nodes="nodes" />
  </div>
</template>
