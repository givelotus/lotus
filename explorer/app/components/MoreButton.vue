<script setup lang="ts">
// The end of a list that comes in pages. The next page loads by itself when
// this comes near the screen, again and again until the screen is full. The
// button is for the keyboard, for a page that failed, which does not load
// again by itself, and for a list with another below it, which would
// otherwise stay out of reach.
import { onBeforeUnmount, useTemplateRef, watch } from 'vue';
import type { useRecordPages } from '~/composables/useRecordPages';

const { pages, onlyButton = false } = defineProps<{ pages: ReturnType<typeof useRecordPages>; onlyButton?: boolean }>();

const end = useTemplateRef('end');
const observer = typeof IntersectionObserver !== 'function' ? undefined : new IntersectionObserver(entries => {
  if (entries.at(-1)!.isIntersecting) void pages.more();
}, { rootMargin: '280px 0px' });
// Observing anew after each page tells whether the end is still near.
watch([end, pages.items, pages.loading, pages.failed, () => onlyButton], ([el, , loading, failed]) => {
  observer?.disconnect();
  if (el && !loading && !failed && !onlyButton) observer?.observe(el);
}, { flush: 'post' });
onBeforeUnmount(() => observer?.disconnect());

// After a new block, rows can come in above: the reader stays at the same row.
let row: Element | undefined, top = 0;
watch(pages.items, () => {
  const rows = [...end.value?.parentElement?.querySelectorAll('tbody > tr, .record-list > li') ?? []];
  row = rows.find(el => el.getBoundingClientRect().top >= 0) ?? rows.at(-1);
  top = row?.getBoundingClientRect().top ?? 0;
}, { flush: 'sync' });
watch(pages.items, () => {
  if (row?.isConnected) window.scrollBy({ top: row.getBoundingClientRect().top - top, behavior: 'instant' });
  row = undefined;
}, { flush: 'post' });
</script>

<template>
  <div v-if="pages.next.value" ref="end" class="explorer-more">
    <p v-if="pages.failed.value" role="alert">The next page did not load. {{ pages.failed.value }}</p>
    <!-- Not `disabled` while loading: that would take the keyboard's focus away. -->
    <UiButton outline rounded no-caps data-next-page :aria-disabled="pages.loading.value || undefined" :label="pages.loading.value ? 'Loading…' : 'Load next page'" @click="pages.more()" />
  </div>
</template>
