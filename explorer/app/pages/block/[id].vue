<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import { useRoute } from 'vue-router';
import { ApiError, hash, object, type Json, type ObjectValue } from '~~/src/client';
import { blockTransactions, compactNativeAmount, formatRelativeAge, nativeAmount } from '~~/src/records';
import { difficultyFromBits } from '~~/src/block-header';
import { significant } from '~~/src/analytics';
import type { Fact } from '~/components/FactList.vue';
import { usePageLoad } from '~/composables/usePageLoad';
import { ValidationError, loadSection } from '~/utils/legacy-render';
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
      const el = blockTransactions((data.items as Json[]).map(object));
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
  for (const [label, atoms] of t ? [['Amount spent', t.spent_atoms], ['Amount sent', t.sent_atoms], ['Amount burned', t.burned_atoms]] as const : []) {
    if (atoms !== '0') out.push({ label, value: nativeAmount(atoms) });
  }
  out.push({ label: 'Version', value: String(header.value.version) }, { label: 'Bits', value: String(header.value.bits) }, { label: 'Nonce', value: String(header.value.nonce) });
  return out;
});

const hashes = computed<Fact[]>(() => {
  const b = block.value;
  if (!b) return [];
  const h = header.value;
  const out: Fact[] = [{ label: 'Block ID', value: String(b.block_id), mono: true }];
  if (prevId.value) out.push({ label: 'Previous block', value: prevId.value, to: '/block/' + prevId.value, mono: true });
  out.push(
    { label: 'Transaction root', value: String(h.tx_root), mono: true },
    { label: 'State root', value: String(h.state_root), mono: true },
    { label: 'Header bytes', value: String(b.header_wire), mono: true },
  );
  return out;
});
const nextHeight = computed(() => {
  const height = block.value?.height;
  if (block.value?.confirmations === '1') return null; // the tip
  return typeof height === 'string' && /^[0-9]+$/.test(height) ? (BigInt(height) + 1n).toString() : null;
});
</script>

<template>
  <div class="explorer-page record-page">
    <h2 class="explorer-page__title">Block</h2>
    <template v-if="block">
      <UiCard class="explorer-panel explorer-hero" bordered flat data-testid="block-hero">
        <div class="explorer-hero__top">
          <strong class="explorer-hero__height lotus-tabular">#{{ block.height }}</strong>
          <UiBadge :label="block.finality === 'finalized' ? 'Finalized' : 'Confirmed'" :color="block.finality === 'finalized' ? 'positive' : 'primary'" rounded outline />
          <div class="explorer-hero__nav">
            <UiButton v-if="prevId" :to="'/block/' + prevId" flat dense no-caps label="← Previous block" />
            <UiButton v-if="nextHeight" :to="'/block/' + nextHeight" flat dense no-caps label="Next block →" />
          </div>
        </div>
        <FactList :facts="facts" layout="tiles" />
        <FactList :facts="hashes" data-testid="block-details" />
        <p v-if="totals && totals.sent_atoms !== '0'" class="explorer-muted">The amounts spent and sent also count the units of any tokens moved.</p>
      </UiCard>
      <section v-if="minerMessage.length" class="explorer-panel miner-message" data-testid="miner-message">
        <h3 class="explorer-panel__title">Coinbase message</h3>
        <p v-for="(text, i) in minerMessage" :key="i"><CoinbaseMessage class="miner-message-text" :text="text" /></p>
      </section>
      <RecordMount :nodes="transactionNodes" />
      <RawData :links="[['Block', '/blocks/' + block.block_id], ['Transactions', '/blocks/' + block.block_id + '/transactions']]" />
    </template>
  </div>
</template>
