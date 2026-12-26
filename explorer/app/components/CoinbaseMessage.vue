<script setup lang="ts">
// An untrusted coinbase message, as written, with its safe links.
import { ref, watch } from 'vue';
import { messageNodes } from '~~/src/message-text';

const props = defineProps<{ text: string }>();
const host = ref<HTMLElement | null>(null);

watch([host, () => props.text], ([el, text]) => {
  if (el) el.replaceChildren(...messageNodes(text));
}, { flush: 'post', immediate: true });
</script>

<template>
  <bdi ref="host" />
</template>
