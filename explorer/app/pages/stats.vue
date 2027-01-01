<script setup lang="ts">
import { useAnalyticsPage } from '~/composables/useAnalyticsPage';

definePageMeta({ keepScrollOnQuery: true });
useHead({ title: 'Network statistics · Lotus Explorer' });
const { nodes, settled } = useAnalyticsPage('/stats');

await settled;
</script>

<template>
  <ExplorerPage title="Network statistics" tabs>
    <RecordMount :nodes="nodes" />
  </ExplorerPage>
</template>
