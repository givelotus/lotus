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
  <ExplorerPage class="chart-page" :title="nodes ? title : undefined">
    <template v-if="info" #back>
      <NuxtLink :to="info.back" class="chart-page__back">← {{ info.backLabel }}</NuxtLink>
    </template>
    <RecordMount v-if="nodes" :nodes="nodes" />
    <LotusEmptyState v-else title="Unknown chart" :description="'There is no chart at ' + route.path + '.'">
      <template #action>
        <UiButton to="/stats" color="primary" unelevated rounded no-caps label="Go to Network statistics" />
      </template>
    </LotusEmptyState>
  </ExplorerPage>
</template>
