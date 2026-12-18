<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import { useRoute } from 'vue-router';
import { ApiError, hash, object, type Json, type ObjectValue } from '~~/src/client';
import { blockSummary, blockTransactions } from '~~/src/records';
import { usePageLoad } from '~/composables/usePageLoad';
import { ValidationError, loadSection, transactionExpander } from '~/utils/legacy-render';
import { loadMinerMessage } from '~/utils/miner-message-loader';
import { blockApiRoute } from '~/utils/routes';
import { blockTimeUtc, formatBytes } from '~/utils/format';

const route = useRoute();
const id = computed(() => String(route.params.id ?? ''));
useHead(() => ({ title: 'Block ' + id.value + ' · Lotus Explorer' }));

const block = shallowRef<ObjectValue | null>(null);
const summaryNodes = shallowRef<Node[]>([]);
const transactionNodes = shallowRef<Node[]>([]);
const minerMessage = ref<string | null>(null);

const load = usePageLoad(() => id.value, async ({ pinned }) => {
  const apiRoute = blockApiRoute(id.value);
  if (!apiRoute) throw new ValidationError('Enter a block height or a 64-character block ID.');
  const env = await pinned.get(apiRoute);
  pinned.signal.throwIfAborted();
  const blockId = hash(env.data.block_id);
  const container = document.createElement('div');
  const transactions = await loadSection(pinned, 'Transactions', '/blocks/' + blockId + '/transactions', {
    presentation: data => {
      const el = blockTransactions((data.items as Json[]).map(object), { onExpand: transactionExpander(pinned) });
      if (el.tagName !== 'TABLE') return [el];
      const wrap = document.createElement('div');
      wrap.className = 'table-scroll';
      wrap.append(el);
      return [wrap];
    },
    onError: error => load.reportSecondary(error),
  }, container);
  let message: string | null = null;
  try {
    message = await loadMinerMessage(transactions.env, pinned);
  } catch (error) {
    // A superseded snapshot still invalidates the entire view.
    if (error instanceof ApiError && error.status === 409) throw error;
  }
  block.value = env.data;
  summaryNodes.value = blockSummary(env.data);
  transactionNodes.value = [...container.childNodes];
  minerMessage.value = message;
}, () => {
  block.value = null;
  summaryNodes.value = [];
  transactionNodes.value = [];
  minerMessage.value = null;
});

const prevId = computed(() => {
  const value = block.value?.prev_id;
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) && !/^0{64}$/.test(value) ? value : null;
});
const nextHeight = computed(() => {
  const height = block.value?.height;
  return typeof height === 'string' && /^[0-9]+$/.test(height) ? (BigInt(height) + 1n).toString() : null;
});
</script>

<template>
  <div class="explorer-page">
    <h2 class="explorer-page__title">Block</h2>
    <template v-if="block">
      <UiCard class="explorer-panel explorer-hero" bordered flat data-testid="block-hero">
        <div class="explorer-hero__top">
          <strong class="explorer-hero__height lotus-tabular">#{{ block.height }}</strong>
          <UiBadge :label="block.finality === 'finalized' ? 'Finalized' : 'Confirmed'" :color="block.finality === 'finalized' ? 'positive' : 'primary'" rounded outline />
          <span class="explorer-hero__meta">{{ blockTimeUtc(block.time as Json) }} · {{ block.tx_count }} transactions · {{ formatBytes(block.size as Json) }}</span>
        </div>
        <LotusCopyField label="Block ID" :value="String(block.block_id)" monospace />
        <div class="explorer-hero__nav">
          <UiButton v-if="prevId" :to="'/block/' + prevId" flat dense no-caps label="← Previous block" />
          <UiButton v-if="nextHeight" :to="'/block/' + nextHeight" flat dense no-caps label="Next block →" />
        </div>
      </UiCard>
      <section v-if="minerMessage !== null" class="explorer-panel miner-message" data-testid="miner-message">
        <h3 class="explorer-panel__title">Miner message</h3>
        <p><bdi class="miner-message-text">{{ minerMessage }}</bdi></p>
        <p class="explorer-muted">Public block data. The author is unverified.</p>
      </section>
      <UiCard class="explorer-panel" bordered flat>
        <h3 class="explorer-panel__title">Overview</h3>
        <RecordMount :nodes="summaryNodes" />
      </UiCard>
      <RecordMount :nodes="transactionNodes" />
      <details class="explorer-panel explorer-technical">
        <summary>Block header and technical details</summary>
        <JsonView :value="block" />
      </details>
    </template>
  </div>
</template>
