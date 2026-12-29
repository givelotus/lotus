<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ApiError, decimal, hash, object, type Envelope, type Json, type ObjectValue, type PinnedView } from '~~/src/client';
import { amount, appendCoinbaseData, formatRelativeAge, hasNormalizedCoinbaseSelector, inputAmount, inputCard, inputSource, link, nativeAmount, outputBadges, outputCard, transactionFinalityBadge, transactionStatusLabel } from '~~/src/records';
import { coinbaseMessages } from '~~/src/miner-message';
import type { Fact } from '~/components/FactList.vue';
import { blockTimeUtc, formatBytes, shortHash } from '~/utils/format';
import { outputAddress } from '~~/src/address-watches';
import { nativeHrp } from '~~/src/network-base';
import { observeTransaction, watchTransactionButton } from '~~/src/watches';
import { WatchEvents } from '~~/src/watch-events';
import { usePageLoad } from '~/composables/usePageLoad';
import { useExplorer } from '~/composables/useExplorer';
import { ValidationError, domButton, loadSection, renderJson, verifyWireDetails } from '~/utils/legacy-render';
import { transactionApiRoute } from '~/utils/routes';
import { loadCoinbaseData } from '~/utils/coinbase-data-loader';

const route = useRoute();
const router = useRouter();
const explorer = useExplorer();
const txid = computed(() => String(route.params.txid ?? ''));
const byHash = computed(() => route.query.by === 'hash');
useHead(() => ({ title: 'Transaction ' + txid.value.slice(0, 12) + '… · Lotus Explorer' }));

const tx = shallowRef<ObjectValue | null>(null);
const blockTime = ref<Json | null>(null);
const statusNodes = shallowRef<Node[]>([]);
const watchNodes = shallowRef<Node[]>([]);
const inputs = shallowRef<ObjectValue[]>([]);
const outputs = shallowRef<ObjectValue[]>([]);
const inputsNext = ref<string | null>(null);
const outputsNext = ref<string | null>(null);
const inputCards = shallowRef<Node[]>([]);
const outputCards = shallowRef<Node[]>([]);
const messages = shallowRef<{ label: string; texts: string[] }[]>([]);
const wireNodes = shallowRef<Node[]>([]);
const pending = ref<{ id: string; status: string } | null>(null);
const pendingWatch = shallowRef<Node[]>([]);
const wireLabel = ref('');
let transaction: ObjectValue | null = null;
let normalizedCoinbase = false;
let view: PinnedView | undefined;

function reset() {
  tx.value = null;
  blockTime.value = null;
  statusNodes.value = [];
  watchNodes.value = [];
  inputs.value = [];
  outputs.value = [];
  inputsNext.value = null;
  outputsNext.value = null;
  inputCards.value = [];
  outputCards.value = [];
  messages.value = [];
  wireNodes.value = [];
  pending.value = null;
  pendingWatch.value = [];
  wireLabel.value = '';
  transaction = null;
}

async function showPending(id: string, signal: AbortSignal): Promise<boolean> {
  const client = explorer.requireClient();
  const observed = await client.pendingTransaction(id, signal);
  if (!observed) return false;
  pending.value = { id, status: transactionStatusLabel(observed.tx_status) };
  const watches = explorer.transactionWatches;
  if (watches) {
    pendingWatch.value = [watchTransactionButton(watches, id)];
    let revision = 0;
    const reload = async () => {
      const current = ++revision;
      const received = await observeTransaction(client, watches.scope, id, signal);
      if (signal.aborted || current !== revision || !pending.value) return;
      pending.value.status = received.kind === 'unavailable' ? 'Status unavailable'
        : received.kind === 'missing' ? 'Absent from the current indexed chain'
          : transactionStatusLabel(received.kind);
    };
    // Live SSE watch feed: status pushes for this txid while the page is open.
    const track = new WatchEvents(signal).track(event => {
      if (event.txid && event.txid !== id) return;
      if (event.kind === 'refresh') { void reload(); return; }
      revision++;
      if (pending.value) pending.value.status = transactionStatusLabel(event.status);
    }, () => void reload());
    track({ txids: [id] });
  }
  return true;
}

/** Items of one page, checking that the continuation advances. */
function pageItems(data: ObjectValue, previous: string | null): { items: ObjectValue[]; next: string | null } {
  const next = data.next_cursor;
  if (typeof data.exhausted !== 'boolean' || !(next === null || typeof next === 'string') || (!data.exhausted && next === null)) {
    throw new Error('Invalid page continuation');
  }
  if (next !== null && next === previous) throw new Error('Nonadvancing cursor');
  return { items: (data.items as Json[]).map(object), next };
}

function withCursor(route: string, cursor: string | null) {
  return cursor === null ? route : route + '?cursor=' + encodeURIComponent(cursor);
}

async function loadInputs(pinned: PinnedView, data: ObjectValue, cursor: string | null) {
  const id = hash(data.txid), route = '/transactions/by-id/' + id;
  const blockHeight = String(object(data.location).height);
  const env = await pinned.get(withCursor(route + '/inputs', cursor));
  pinned.signal.throwIfAborted();
  const { items, next } = pageItems(env.data, cursor);
  const onError = (error: unknown) => load.reportSecondary(error);
  const cards = items.map(input => {
    const index = decimal(input.input_index, 4294967295n);
    const witness = domButton('Witnesses: input ' + index, () => {
      loadSection(pinned, 'Public witnesses for input ' + index, route + '/witnesses?input_index=' + index, { onError })
        .then(({ element }) => { wireNodes.value = [...wireNodes.value, element]; }, onError);
    });
    return inputCard(input, renderJson(input), witness, blockHeight, true);
  });
  const found: { label: string; texts: string[] }[] = [];
  await Promise.all(items.map(async (input, i) => {
    if (input.kind !== 'coinbase' && input.kind !== 'legacy_coinbase') return;
    try {
      const hex = await loadCoinbaseData(pinned, data, input);
      if (hex === null) return;
      const label = input.kind === 'legacy_coinbase' ? 'Input script' : 'Coinbase data';
      appendCoinbaseData(cards[i]!, hex, label, false);
      const texts = coinbaseMessages(hex);
      if (texts.length) found.push({ label: input.kind === 'legacy_coinbase' ? 'Message' : 'Coinbase message', texts });
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) throw error;
      onError(error);
    }
  }));
  if (items.some(hasNormalizedCoinbaseSelector)) normalizedCoinbase = true;
  inputs.value = [...inputs.value, ...items];
  inputCards.value = [...inputCards.value, ...cards];
  messages.value = [...messages.value, ...found];
  inputsNext.value = next;
}

async function loadOutputs(pinned: PinnedView, data: ObjectValue, cursor: string | null) {
  const id = hash(data.txid);
  const env = await pinned.get(withCursor('/transactions/by-id/' + id + '/outputs', cursor));
  pinned.signal.throwIfAborted();
  const { items, next } = pageItems(env.data, cursor);
  outputs.value = [...outputs.value, ...items];
  outputCards.value = [...outputCards.value, ...items.map(output => {
    const index = decimal(output.out_idx, 4294967295n);
    return outputCard(output, renderJson(output), link('/outputs/' + id + '/' + index, 'Output ' + index), true);
  })];
  outputsNext.value = next;
}

const loadingMore = ref(false);
async function more(kind: 'inputs' | 'outputs') {
  const pinned = view, data = tx.value;
  if (!pinned || !data || loadingMore.value) return;
  loadingMore.value = true;
  try {
    if (kind === 'inputs') await loadInputs(pinned, data, inputsNext.value);
    else await loadOutputs(pinned, data, outputsNext.value);
  } catch (error) {
    if (!pinned.signal.aborted) load.reportSecondary(error);
  } finally {
    loadingMore.value = false;
  }
}

const load = usePageLoad(() => route.fullPath, async ({ pinned, client, signal }) => {
  view = pinned;
  const apiRoute = transactionApiRoute(txid.value, byHash.value);
  if (!apiRoute) throw new ValidationError('Check the transaction ID. Copy it again from your wallet.');
  let env: Envelope;
  try {
    env = await pinned.get(apiRoute);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 404) throw error;
    const isPending = !byHash.value && await showPending(txid.value, signal).catch(pendingErr => {
      signal.throwIfAborted();
      if (route.query.auto === '1') return false;
      throw pendingErr;
    });
    if (isPending) return;
    if (route.query.auto === '1') {
      try {
        await client.request('/blocks/' + txid.value, signal);
        signal.throwIfAborted();
        await router.replace('/block/' + txid.value);
        return;
      } catch (blockErr) {
        signal.throwIfAborted();
        if (!(blockErr instanceof ApiError && blockErr.status === 404)) throw blockErr;
      }
    }
    throw error;
  }
  pinned.signal.throwIfAborted();
  const data = env.data;
  const id = hash(data.txid);
  normalizedCoinbase = false;
  const location = object(data.location);
  const [block] = await Promise.all([
    pinned.get('/blocks/' + hash(location.block_id)).then(b => b.data.time as Json, (error: unknown) => {
      if (error instanceof ApiError && error.status === 409) throw error;
      load.reportSecondary(error);
      return null;
    }),
    loadInputs(pinned, data, null),
    loadOutputs(pinned, data, null),
  ]);
  transaction = data;
  tx.value = data;
  blockTime.value = block;
  statusNodes.value = [transactionFinalityBadge(data)];
  watchNodes.value = explorer.transactionWatches ? [watchTransactionButton(explorer.transactionWatches, id)] : [];
  wireNodes.value = [];
  wireLabel.value = normalizedCoinbase ? 'Inspect indexed transaction wire' : 'Inspect exact transaction wire';
}, reset);

const isCoinbase = computed(() => inputs.value.some(input => input.kind === 'coinbase' || input.kind === 'legacy_coinbase'));
const location = computed(() => tx.value ? object(tx.value.location) : null);

// At a glance. Exact values stay on hover.
const facts = computed<Fact[]>(() => {
  const data = tx.value, loc = location.value;
  if (!data || !loc) return [];
  const out: Fact[] = [{ label: 'Block', value: '#' + String(loc.height), to: '/block/' + String(loc.block_id) }];
  if (blockTime.value !== null) out.push({ label: 'Time', value: blockTimeUtc(blockTime.value), detail: formatRelativeAge(blockTime.value), title: String(blockTime.value) + ' Unix seconds' });
  out.push(
    { label: 'Inputs', value: Number(data.input_count).toLocaleString('en-US') },
    { label: 'Outputs', value: Number(data.output_count).toLocaleString('en-US') },
  );
  if (outputsNext.value === null && outputs.value.every(output => !output.has_token)) {
    const total = outputs.value.reduce((sum, output) => sum + BigInt(String(output.value)), 0n);
    out.push({ label: 'Output total', value: nativeAmount(total.toString()) });
  }
  const accounting = data.accounting && typeof data.accounting === 'object' && !Array.isArray(data.accounting) ? data.accounting as ObjectValue : {};
  out.push({ label: 'Fee', value: isCoinbase.value ? 'Coinbase' : accounting.availability === 'known' && typeof accounting.fee_atoms === 'string' ? nativeAmount(accounting.fee_atoms) : 'Unknown' });
  out.push({ label: 'Size', value: formatBytes(data.wire_size), title: String(data.wire_size) + ' bytes' });
  return out;
});

// Everything else, each value once.
const detailFacts = computed<Fact[]>(() => {
  const data = tx.value;
  if (!data) return [];
  const accounting = data.accounting && typeof data.accounting === 'object' && !Array.isArray(data.accounting) ? data.accounting as ObjectValue : {};
  const loc = object(data.location);
  return [
    { label: 'Block ID', value: String(loc.block_id), mono: true },
    { label: 'Transaction index', value: String(loc.tx_index) },
    { label: 'Wire hash', value: String(data.txhash), mono: true },
    { label: 'Lock', value: String(data.lock) },
    { label: 'Finality', value: String(data.finality) },
    { label: 'Accounting', value: String(accounting.availability) },
    { label: 'Core available', value: String(data.core_available) },
    { label: 'Wire available', value: String(data.wire_available) },
    { label: 'Witness available', value: String(data.witness_available) },
  ];
});

const inputColumns = [
  { key: 'input_index', label: 'Input', numeric: true, width: '4.5rem' },
  { key: 'source', label: 'Source' },
  { key: 'amount', label: 'Amount', numeric: true },
];
const outputColumns = [
  { key: 'out_idx', label: 'Output', numeric: true, width: '4.5rem' },
  { key: 'value', label: 'Amount', numeric: true },
  { key: 'state', label: 'Status' },
  { key: 'branch', label: 'Address / branch root' },
];
const blockHeight = computed(() => location.value ? String(location.value.height) : undefined);
function addressOf(output: ObjectValue) {
  return outputAddress(output, explorer.state.config.watchHrp || nativeHrp(), explorer.state.config.hashOrder);
}
function branchOf(output: ObjectValue) {
  const branches = output.branches as string[];
  return branches.length ? { root: branches[0]!, more: branches.length - 1 } : null;
}

async function inspectWire(offset = '0') {
  const pinned = view;
  const tx = transaction;
  if (!pinned || !tx) return;
  try {
    const title = (normalizedCoinbase ? 'Indexed wire bytes at ' : 'Exact wire bytes at ') + offset;
    const { env, element } = await loadSection(pinned, title,
      '/transactions/by-id/' + hash(tx.txid) + '/wire?offset=' + offset + '&length=32768', {
        presentation: data => { verifyWireDetails(tx, data); return [renderJson(data)]; },
      });
    const extra: Node[] = [element];
    if (env.data.next_offset !== null) {
      const next = decimal(env.data.next_offset);
      if (BigInt(next) <= BigInt(offset)) throw new Error('Nonadvancing wire offset');
      const more = domButton('Next wire chunk', () => { more.remove(); void inspectWire(next); });
      extra.push(more);
    }
    wireNodes.value = [...wireNodes.value, ...extra];
  } catch (error) {
    load.reportSecondary(error);
  }
}
</script>

<template>
  <div class="explorer-page">
    <h2 class="explorer-page__title">Transaction</h2>
    <UiCard v-if="pending" class="explorer-panel explorer-hero" bordered flat data-testid="pending-transaction">
      <h3 class="explorer-panel__title" aria-live="polite">{{ pending.status }}</h3>
      <LotusCopyField label="Transaction ID" :value="pending.id" monospace />
      <RecordMount :nodes="pendingWatch" />
    </UiCard>
    <template v-if="tx">
      <UiCard class="explorer-panel explorer-hero" bordered flat data-testid="tx-hero">
        <RecordMount :nodes="statusNodes" />
        <dl v-for="(message, i) in messages" :key="i" class="record-messages" data-testid="coinbase-text">
          <div class="fact">
            <dt>{{ message.label }}</dt>
            <dd v-for="(text, j) in message.texts" :key="j" class="record-message"><CoinbaseMessage class="coinbase-data-text" :text="text" /></dd>
          </div>
        </dl>
        <FactList :facts="facts" grid />
        <LotusCopyField label="Transaction ID" :value="String(tx.txid)" monospace />
        <RecordMount :nodes="watchNodes" />
      </UiCard>
      <UiCard class="explorer-panel" bordered flat data-testid="tx-inputs">
        <h3 class="explorer-panel__title">Inputs</h3>
        <LotusTable class="record-table" :columns="inputColumns" :rows="inputs" row-key="input_index" empty-text="No inputs.">
          <template #cell-source="{ row }"><RecordMount :nodes="[inputSource(row, blockHeight)]" /></template>
          <template #cell-amount="{ row }">{{ inputAmount(row) ?? '—' }}</template>
        </LotusTable>
        <div v-if="inputsNext" class="explorer-more">
          <UiButton outline rounded no-caps data-next-page :loading="loadingMore" :disabled="loadingMore" label="Load next page" @click="more('inputs')" />
        </div>
      </UiCard>
      <UiCard class="explorer-panel" bordered flat data-testid="tx-outputs">
        <h3 class="explorer-panel__title">Outputs</h3>
        <LotusTable class="record-table" :columns="outputColumns" :rows="outputs" row-key="out_idx" empty-text="No outputs.">
          <template #cell-out_idx="{ row }"><NuxtLink :to="'/output/' + tx.txid + '/' + row.out_idx">{{ row.out_idx }}</NuxtLink></template>
          <template #cell-value="{ row }">{{ amount(row) }}</template>
          <template #cell-state="{ row }"><RecordMount :nodes="outputBadges(row, true)" /></template>
          <template #cell-branch="{ row }">
            <NuxtLink v-if="addressOf(row)" class="mono" :to="'/address/' + addressOf(row)" :title="addressOf(row)!">{{ shortHash(addressOf(row)!, 12, 6) }}</NuxtLink>
            <template v-else-if="branchOf(row)">
              <NuxtLink class="mono" :to="'/branches?root=' + branchOf(row)!.root" :title="branchOf(row)!.root">{{ shortHash(branchOf(row)!.root, 8, 6) }}</NuxtLink>
              <span v-if="branchOf(row)!.more"> +{{ branchOf(row)!.more }}</span>
            </template>
            <template v-else>—</template>
          </template>
        </LotusTable>
        <div v-if="outputsNext" class="explorer-more">
          <UiButton outline rounded no-caps data-next-page :loading="loadingMore" :disabled="loadingMore" label="Load next page" @click="more('outputs')" />
        </div>
      </UiCard>
      <section class="explorer-panel explorer-technical record-details" data-testid="tx-details">
        <h3 class="explorer-panel__title">Details</h3>
        <FactList :facts="detailFacts" />
        <h4>Inputs</h4>
        <RecordMount :nodes="inputCards" />
        <h4>Outputs</h4>
        <RecordMount :nodes="outputCards" />
        <UiButton v-if="wireLabel" outline rounded no-caps :label="wireLabel" @click="inspectWire()" />
        <RecordMount :nodes="wireNodes" />
      </section>
    </template>
  </div>
</template>
