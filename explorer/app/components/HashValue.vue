<script setup lang="ts">
// A hash, address or run of hex in full, with a small copy button.
import { computed } from 'vue';
import { copyButton } from '~~/src/records';

const props = defineProps<{ value: string; label: string; to?: string }>();
const copy = computed(() => [copyButton(props.value, props.label.toLowerCase())]);
</script>

<template>
  <div class="hash-value">
    <NuxtLink v-if="to" :to="to" class="mono">{{ value }}</NuxtLink>
    <code v-else>{{ value }}</code>
    <RecordMount :nodes="copy" />
  </div>
</template>
