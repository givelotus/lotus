<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import { useRoute } from 'vue-router';
import { ApiError, hash, object, type Json, type ObjectValue } from '~~/src/client';
import { blockTransactions, compactNativeAmount, formatRelativeAge, nativeAmount } from '~~/src/records';
import { difficultyFromBits } from '~~/src/block-header';
import { significant } from '~~/src/analytics';
import type { Fact } from '~/components/FactList.vue';
import { usePageLoad } from '~/composables/usePageLoad';
import { ValidationError, loadSection, transactionExpander } from '~/utils/legacy-render';
import { loadMinerMessage } from '~/utils/miner-message-loader';
import { blockApiRoute } from '~/utils/routes';
import { blockTimeUtc, formatBytes } from '~/utils/format';

const route = useRoute();
const id = computed(() => String(route.params.id ?? ''));
useHead(() => ({ title: 'Block ' + id.value + ' · Lotus Explorer' }));

const block = shallowRef<ObjectValue | null>(null);
const transactionNodes = shallowRef<Node[]>([]);
const minerMessage = ref<string[]>([]);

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
  let message: string[] = [];
  try {
    message = await loadMinerMessage(transactions.env, pinned);
  } catch (error) {
    // A superseded snapshot still invalidates the entire view.
    if (error instanceof ApiError && error.status === 409) throw error;
  }
  block.value = env.data;
  transactionNodes.value = [...container.childNodes];
  minerMessage.value = message;
}, () => {
  block.value = null;
  transactionNodes.value = [];
  minerMessage.value = [];
});

const prevId = computed(() => {
  const value = block.value?.prev_id;
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) && !/^0{64}$/.test(value) ? value : null;
});
const totals = computed(() => {
  const value = block.value?.totals;
  return value && typeof value === 'object' && !Array.isArray(value) ? value as ObjectValue : null;
});
const header = computed(() => object(block.value?.header ?? {}));

// At a glance. Exact values stay on hover.
const facts = computed<Fact[]>(() => {
  const b = block.value;
  if (!b) return [];
  const out: Fact[] = [
    { label: 'Time', value: blockTimeUtc(b.time as Json), detail: formatRelativeAge(b.time), title: String(b.time) + ' Unix seconds' },
    { label: 'Confirmations', value: Number(b.confirmations).toLocaleString('en-US') },
    { label: 'Transactions', value: Number(b.tx_count).toLocaleString('en-US') },
    { label: 'Size', value: formatBytes(b.size as Json), title: String(b.size) + ' bytes' },
  ];
  const t = totals.value;
  if (t && typeof t.reward_atoms === 'string') out.push({ label: 'Block reward', value: compactNativeAmount(t.reward_atoms), title: nativeAmount(t.reward_atoms) });
  else if (t && typeof t.genesis_output_atoms === 'string') out.push({ label: 'Genesis outputs', value: compactNativeAmount(t.genesis_output_atoms), title: nativeAmount(t.genesis_output_atoms) });
  const difficulty = difficultyFromBits(String(header.value.bits));
  if (difficulty !== null) out.push({ label: 'Difficulty', value: significant(difficulty), title: difficulty });
  return out;
});

// Everything else, each value once.
const detailFacts = computed<Fact[]>(() => {
  const b = block.value;
  if (!b) return [];
  const h = header.value;
  const out: Fact[] = [];
  if (prevId.value) out.push({ label: 'Previous block', value: String(b.prev_id), mono: true });
  out.push(
    { label: 'Block finalized', value: b.finality === 'finalized' ? 'Yes' : 'Unknown' },
    { label: 'Status', value: String(b.status) },
    { label: 'Body availability', value: String(b.body_availability) },
  );
  const t = totals.value;
  if (t) {
    out.push(
      { label: 'Amount spent', value: String(t.spent_atoms) },
      { label: 'Transaction outputs (including burns)', value: String(t.sent_atoms) },
      { label: 'Amount burned', value: String(t.burned_atoms) },
    );
  }
  out.push(
    { label: 'Version', value: String(h.version) },
    { label: 'Bits', value: String(h.bits) },
    { label: 'Nonce', value: String(h.nonce) },
    { label: 'Transaction root', value: String(h.tx_root), mono: true },
    { label: 'State root', value: String(h.state_root), mono: true },
    { label: 'Header wire', value: String(b.header_wire), mono: true },
  );
  return out;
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
        </div>
        <FactList :facts="facts" grid />
        <LotusCopyField label="Block ID" :value="String(block.block_id)" monospace />
        <div class="explorer-hero__nav">
          <UiButton v-if="prevId" :to="'/block/' + prevId" flat dense no-caps label="← Previous block" />
          <UiButton v-if="nextHeight" :to="'/block/' + nextHeight" flat dense no-caps label="Next block →" />
        </div>
      </UiCard>
      <section v-if="minerMessage.length" class="explorer-panel miner-message" data-testid="miner-message">
        <h3 class="explorer-panel__title">Coinbase message</h3>
        <p v-for="(text, i) in minerMessage" :key="i"><CoinbaseMessage class="miner-message-text" :text="text" /></p>
        <p class="explorer-muted">Public block data. The author is unverified.</p>
      </section>
      <RecordMount :nodes="transactionNodes" />
      <details class="explorer-panel explorer-technical record-details" data-testid="block-details">
        <summary>Details</summary>
        <FactList :facts="detailFacts" />
        <p v-if="totals" class="explorer-muted">Totals can include both Lotus amounts and token units.</p>
      </details>
    </template>
  </div>
</template>
