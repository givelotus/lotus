<script setup lang="ts">
import type { useRecordPages } from '~/composables/useRecordPages';

defineProps<{ pages: ReturnType<typeof useRecordPages> }>();
const emit = defineEmits<{ error: [error: unknown] }>();
</script>

<template>
  <div v-if="pages.next.value" class="explorer-more">
    <UiButton outline rounded no-caps data-next-page :loading="pages.loading.value" :disabled="pages.loading.value" label="Load next page" @click="pages.more(error => emit('error', error))" />
  </div>
</template>
