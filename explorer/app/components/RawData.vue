<script setup lang="ts">
// The way to every field of a record: the API answers the page was read from.
import { computed } from 'vue';
import { useExplorer } from '~/composables/useExplorer';

/** `[label, API route]`; a lone link needs no label. */
const props = defineProps<{ links: readonly (readonly [string, string])[] }>();
const explorer = useExplorer();
const base = computed(() => explorer.state.apiBase + '/api/v1/explorer');
</script>

<template>
  <p class="raw-data">
    <template v-if="props.links.length > 1">From the API: </template>
    <a v-for="[label, route] in props.links" :key="route" :href="base + route">{{ props.links.length > 1 ? label : 'Raw data' }}</a>
  </p>
</template>
