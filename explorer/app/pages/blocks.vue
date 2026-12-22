<script setup lang="ts">
import { onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { object, type Json, type ObjectValue, type PinnedView } from '~~/src/client';
import { usePageLoad } from '~/composables/usePageLoad';
import { blockTimeUtc, formatBytes, shortHash } from '~/utils/format';

useHead({ title: 'Blocks · Lotus Explorer' });

const columns = [
  { key: 'height', label: 'Height', numeric: true, width: '7rem' },
  { key: 'block_id', label: 'Block hash' },
  { key: 'time', label: 'Time (UTC)' },
  { key: 'tx_count', label: 'Transactions', numeric: true },
  { key: 'size', label: 'Size', numeric: true },
];

const rows = shallowRef<ObjectValue[]>([]);
const cursor = ref<string | null>(null);
const loadingMore = ref(false);
const sentinel = ref<HTMLElement | null>(null);
let view: PinnedView | undefined;
let observer: IntersectionObserver | undefined;

function readPage(data: ObjectValue): ObjectValue[] {
  const next = data.next_cursor;
  if (typeof data.exhausted !== 'boolean' || !(next === null || typeof next === 'string') || (!data.exhausted && next === null)) {
    throw new Error('Invalid page continuation');
  }
  if (next !== null && next === cursor.value) throw new Error('Nonadvancing cursor');
  cursor.value = next;
  return (data.items as Json[]).map(object);
}

const load = usePageLoad(() => 'blocks', async ({ pinned }) => {
  view = pinned;
  cursor.value = null;
  const env = await pinned.get('/blocks?page_size=25');
  rows.value = readPage(env.data);
}, () => { rows.value = []; cursor.value = null; });

async function loadMore() {
  const pinned = view;
  const next = cursor.value;
  if (!pinned || !next || loadingMore.value || pinned.signal.aborted) return;
  loadingMore.value = true;
  try {
    const env = await pinned.get('/blocks?page_size=25&cursor=' + encodeURIComponent(next));
    pinned.signal.throwIfAborted();
    rows.value = [...rows.value, ...readPage(env.data)];
  } catch (error) {
    load.reportSecondary(error);
  } finally {
    loadingMore.value = false;
  }
}

watch(sentinel, el => {
  observer?.disconnect();
  if (!el || typeof IntersectionObserver !== 'function') return;
  observer = new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) void loadMore();
  }, { rootMargin: '280px 0px' });
  observer.observe(el);
});
onBeforeUnmount(() => observer?.disconnect());
</script>

<template>
  <div class="explorer-page">
    <h2 class="explorer-page__title">Canonical blocks</h2>
    <UiCard class="explorer-panel" bordered flat>
      <p v-if="load.loading.value && !rows.length" class="explorer-muted explorer-table-loading" role="status">Loading blocks…</p>
      <LotusTable v-else :columns="columns" :rows="rows" row-key="block_id" caption="Latest blocks" empty-text="No indexed blocks are available.">
        <template #cell-height="{ row }">
          <NuxtLink :to="'/block/' + row.block_id" :aria-label="'Block ' + row.height">{{ row.height }}</NuxtLink>
        </template>
        <template #cell-block_id="{ row }">
          <NuxtLink :to="'/block/' + row.block_id" class="mono" :title="String(row.block_id)">{{ shortHash(String(row.block_id), 12, 10) }}</NuxtLink>
        </template>
        <template #cell-time="{ row }">{{ blockTimeUtc(row.time as Json).replace(/ UTC$/, '') }}</template>
        <template #cell-size="{ row }">{{ formatBytes(row.size as Json) }}</template>
      </LotusTable>
      <div v-if="cursor" ref="sentinel" class="explorer-more">
        <UiButton outline rounded no-caps data-next-page :loading="loadingMore" :disabled="loadingMore" label="Load next page" @click="loadMore" />
      </div>
    </UiCard>
  </div>
</template>
