<script setup lang="ts">
import { computed } from 'vue';
import { useExplorer } from '~/composables/useExplorer';

const route = useRoute();
const explorer = useExplorer();
const tabs = computed(() => [
  { to: '/', label: 'Overview' },
  { to: '/stats', label: 'Statistics' },
  ...(explorer.state.config.dailyStats ? [{ to: '/history', label: 'Daily history' }] : []),
  { to: '/addresses', label: 'Addresses' },
  { to: '/pool', label: 'Pool' },
  { to: '/nodes', label: 'Nodes' },
]);
</script>

<template>
  <nav class="explorer-subnav" aria-label="Network views">
    <NuxtLink
      v-for="tab in tabs"
      :key="tab.to"
      :to="tab.to"
      class="explorer-subnav__link"
      :aria-current="route.path === tab.to ? 'page' : undefined"
    >
      {{ tab.label }}
    </NuxtLink>
  </nav>
</template>
