<script setup lang="ts">
// The end of a list that comes in pages. The next page loads by itself when
// this comes near the screen, again and again until the screen is full. The
// button is for the keyboard and for a page that failed, which does not load
// again by itself.
import { onBeforeUnmount, useTemplateRef, watch } from 'vue';
import type { useRecordPages } from '~/composables/useRecordPages';

const { pages } = defineProps<{ pages: ReturnType<typeof useRecordPages> }>();

const end = useTemplateRef('end');
const observer = typeof IntersectionObserver !== 'function' ? undefined : new IntersectionObserver(entries => {
  if (entries.at(-1)!.isIntersecting) void pages.more();
}, { rootMargin: '280px 0px' });
// Observing anew after each page tells whether the end is still near.
watch([end, pages.items, pages.loading, pages.failed], ([el, , loading, failed]) => {
  observer?.disconnect();
  if (el && !loading && !failed) observer?.observe(el);
}, { flush: 'post' });
onBeforeUnmount(() => observer?.disconnect());
</script>

<template>
  <div v-if="pages.next.value" ref="end" class="explorer-more">
    <p v-if="pages.failed.value" role="alert">The next page did not load. {{ pages.failed.value }}</p>
    <UiButton outline rounded no-caps data-next-page :loading="pages.loading.value" :disabled="pages.loading.value" label="Load next page" @click="pages.more()" />
  </div>
</template>
