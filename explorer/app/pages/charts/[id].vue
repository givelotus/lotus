<script setup lang="ts">
import { computed } from 'vue';
import { chartInfo } from '~~/src/analytics';
import { useAnalyticsPage } from '~/composables/useAnalyticsPage';

definePageMeta({ keepScrollOnQuery: true });
const route = useRoute();
// The way back follows the range chosen here.
const info = computed(() => chartInfo(route.fullPath));
const title = chartInfo(route.fullPath)?.title;
useHead({ title: (title ?? 'Not found') + ' · Lotus Explorer' });
const chart = title ? useAnalyticsPage(`/charts/${String(route.params.id)}`) : undefined;
const nodes = chart?.nodes;

await chart?.settled;
</script>

<template>
  <div class="explorer-page chart-page">
    <template v-if="nodes">
      <NuxtLink v-if="info" :to="info.back" class="chart-page__back">← {{ info.backLabel }}</NuxtLink>
      <h2 class="explorer-page__title">{{ title }}</h2>
      <RecordMount :nodes="nodes" />
    </template>
    <LotusEmptyState v-else title="Unknown chart" :description="'There is no chart at ' + route.path + '.'">
      <template #action>
        <UiButton to="/stats" color="primary" unelevated rounded no-caps label="Go to Network statistics" />
      </template>
    </LotusEmptyState>
  </div>
</template>
