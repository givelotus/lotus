<script setup lang="ts">
// Hosts DOM nodes produced by the reused record renderers in `src/`
// (records.ts, analytics.ts, history.ts, mempool-cloud.ts, ...). Those
// renderers only ever assign text through `textContent`, so untrusted chain
// data is never parsed as HTML here either.
import { ref, watch } from 'vue';

const props = defineProps<{ nodes: readonly Node[] }>();
const host = ref<HTMLElement | null>(null);

watch([host, () => props.nodes], ([el, nodes]) => {
  if (el) el.replaceChildren(...nodes);
}, { flush: 'post', immediate: true });
</script>

<template>
  <div ref="host" class="explorer-records" />
</template>
