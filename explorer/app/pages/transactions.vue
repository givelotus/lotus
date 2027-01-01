<script setup lang="ts">
import { shallowRef } from 'vue';
import { hash, object, type Json, type PinnedView, type RecordView } from '~~/src/client';
import { usePageLoad } from '~/composables/usePageLoad';
import { useRecordPages } from '~/composables/useRecordPages';

useHead({ title: 'Transactions · Lotus Explorer' });
const pages = useRecordPages('transactions');
const view = shallowRef<PinnedView>();

/** A page of blocks, answered with the transactions in them. */
async function blockTxs(from: RecordView, cursor: string | null) {
  const { data } = await from.get('/blocks?page_size=12' + (cursor === null ? '' : '&cursor=' + encodeURIComponent(cursor)));
  const lists = await Promise.all((data.items as Json[]).map(async block =>
    (await from.get('/blocks/' + hash(object(block).block_id) + '/transactions?page_size=25')).data.items as Json[]));
  return { ...data, items: lists.flat() };
}

const load = usePageLoad(() => 'transactions', async ({ pinned }) => {
  await pages.start(pinned, blockTxs);
  view.value = pinned;
}, pages.reset);

await load.settled;
</script>

<template>
  <div class="explorer-page">
    <h2 class="explorer-page__title">Recent transactions</h2>
    <LotusEmptyState v-if="load.ready.value && !pages.items.value.length" title="No indexed blocks are available." />
    <UiCard v-else class="explorer-panel tx-grid-section" bordered flat>
      <TransactionTable v-if="view && pages.items.value.length" :items="pages.items.value" :client="view.client" :signal="view.signal" show-block-column />
      <MoreButton :pages="pages" />
    </UiCard>
  </div>
</template>
