<script setup lang="ts">
import { ref, shallowRef } from 'vue';
import { hash, object, type Json, type ObjectValue, type PinnedView } from '~~/src/client';
import { appendTransactionRows, blockTransactions, fillFees } from '~~/src/records';
import { usePageLoad } from '~/composables/usePageLoad';

useHead({ title: 'Transactions · Lotus Explorer' });
const nodes = shallowRef<Node[]>([]);
const cursor = ref<string | null>(null);
const loadingMore = ref(false);
const empty = ref(false);
let view: PinnedView | undefined;
let table: HTMLElement | undefined;
let options: Parameters<typeof blockTransactions>[1];

async function blockTxs(pinned: PinnedView, blocks: ObjectValue[]) {
  const pages = await Promise.all(blocks.map(async block => {
    const txs = await pinned.get('/blocks/' + hash(block.block_id) + '/transactions?page_size=25');
    return (txs.data.items as Json[]).map(object);
  }));
  return pages.flat();
}

const load = usePageLoad(() => 'transactions', async ({ pinned }) => {
  view = pinned;
  const env = await pinned.get('/blocks?page_size=12');
  const blocks = (env.data.items as Json[]).map(object);
  empty.value = !blocks.length;
  if (!blocks.length) { nodes.value = []; cursor.value = null; return; }
  options = { showBlockColumn: true };
  table = blockTransactions(await blockTxs(pinned, blocks), options);
  cursor.value = table.tagName === 'TABLE' && typeof env.data.next_cursor === 'string' ? env.data.next_cursor : null;
  nodes.value = [table];
  fillFees(table, pinned.client, pinned.signal);
}, () => { nodes.value = []; cursor.value = null; });

async function loadMore() {
  const pinned = view, next = cursor.value;
  if (!pinned || !next || !table || loadingMore.value || pinned.signal.aborted) return;
  loadingMore.value = true;
  try {
    const env = await pinned.get('/blocks?page_size=12&cursor=' + encodeURIComponent(next));
    const items = await blockTxs(pinned, (env.data.items as Json[]).map(object));
    pinned.signal.throwIfAborted();
    appendTransactionRows(table, items, options);
    fillFees(table, pinned.client, pinned.signal);
    cursor.value = typeof env.data.next_cursor === 'string' ? env.data.next_cursor : null;
  } catch (error) {
    load.reportSecondary(error);
  } finally {
    loadingMore.value = false;
  }
}

await load.settled;
</script>

<template>
  <div class="explorer-page">
    <h2 class="explorer-page__title">Recent transactions</h2>
    <LotusEmptyState v-if="empty" title="No indexed blocks are available." />
    <UiCard v-else class="explorer-panel tx-grid-section" bordered flat>
      <RecordMount :nodes="nodes" />
      <div v-if="cursor" class="explorer-more">
        <UiButton outline rounded no-caps data-next-page :loading="loadingMore" :disabled="loadingMore" label="Load more transactions" @click="loadMore" />
      </div>
    </UiCard>
  </div>
</template>
