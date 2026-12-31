<script setup lang="ts">
import { useAnalyticsPage } from '~/composables/useAnalyticsPage';

definePageMeta({ keepScrollOnQuery: true });
useHead({ title: 'Network statistics · Lotus Explorer' });
const { nodes, settled } = useAnalyticsPage('/stats');

await settled;
</script>

<template>
  <div class="explorer-page">
    <h2 class="explorer-page__title">Network statistics</h2>
    <NetworkTabs />
    <RecordMount :nodes="nodes" />
  </div>
</template>
