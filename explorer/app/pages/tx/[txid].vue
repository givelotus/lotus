<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ApiError, PendingView, PinnedView, decimal, findOutput, hash, object, type Client, type Envelope, type Json, type ObjectValue, type PendingTransaction, type RecordView } from '~~/src/client';
import { amount, appendCoinbaseData, formatFeeRate, formatRelativeAge, hasNormalizedCoinbaseSelector, inputAmount, inputCard, inputSource, link, nativeAmount, outputBadges, outputCard, transactionFinalityBadge, waitingBadges } from '~~/src/records';
import { coinbaseMessages } from '~~/src/miner-message';
import CoinOwner from '~/components/CoinOwner.vue';
import type { Fact } from '~/components/FactList.vue';
import { blockTimeUtc, formatBytes, shortHash } from '~/utils/format';
import { watchTransactionButton } from '~~/src/watches';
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
/** Set until the confirmed page loads: `mined` once a block has it, `gone` when it is neither waiting nor in a block. */
const pending = ref<{ status: PendingTransaction['tx_status']; mined?: boolean; gone: boolean; replacedBy: string | null } | null>(null);
const wireLabel = ref('');
let transaction: ObjectValue | null = null;
let normalizedCoinbase = false;
let view: RecordView | undefined;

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
  wireLabel.value = '';
  transaction = null;
}

function showStatus(status: PendingTransaction['tx_status']) {
  pending.value = { status, gone: false, replacedBy: null };
  statusNodes.value = waitingBadges(status);
}

/**
 * Follows a waiting transaction until the page is left or loaded again: the
 * watch feed says when something changes, and a look every 30 seconds stands in
 * for it while it is not connected.
 */
function follow(client: Client, id: string, signal: AbortSignal) {
  const events = new WatchEvents(signal);
  const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  let latest = 0;
  // The server reuses a reading for 5 seconds, and a block reaches the index a
  // moment after its announcement. So after a change, look more than once, and
  // after a block took the transaction, until the index has it.
  let minedAt = 0;
  const look = async (changed: boolean) => {
    const current = ++latest;
    const stopped = () => signal.aborted || current !== latest;
    let missing = 0;
    for (let tries = 0; tries < 4 || minedAt; tries++) {
      if (tries) await pause(Math.min(1000 * 2 ** tries, 30_000));
      if (stopped()) return;
      const waiting = await client.pendingTransaction(id, signal).catch(() => undefined);
      if (stopped()) return;
      if (waiting) {
        if (Date.now() - minedAt < 6000) continue; // Read before the block.
        minedAt = missing = 0;
        showStatus(waiting.tx_status);
        if (!changed) return;
      } else if (waiting === null) {
        const confirmed = await client.request('/transactions/by-id/' + id, signal).then(() => true,
          (error: unknown) => error instanceof ApiError && error.status === 404 ? false : undefined);
        if (stopped()) return;
        if (confirmed) { void load.reload(); return; }
        if (confirmed === false && ++missing > 1 && !minedAt) break;
      }
    }
    if (missing < 2 || !pending.value) return;
    pending.value = { ...pending.value, mined: false, gone: true };
    statusNodes.value = [];
    const replacedBy = await replacement(client, id, signal);
    if (!stopped() && pending.value) pending.value = { ...pending.value, replacedBy };
  };
  events.track(event => {
    if (event.txid && event.txid !== id) return;
    if (event.kind === 'status' && event.status !== 'confirmed') { minedAt = 0; latest++; showStatus(event.status); return; }
    if (event.kind === 'status') {
      minedAt = Date.now();
      if (pending.value) pending.value = { ...pending.value, mined: true, gone: false, replacedBy: null };
      statusNodes.value = [];
    } else if (event.txid) minedAt = 0; // It left its block or the node's waiting ones.
    void look(true);
  }, () => void look(false))({ txids: [id] });
  const fallback = () => { if (!document.hidden && !events.connected) void look(false); };
  const timer = setInterval(fallback, 30_000);
  document.addEventListener('visibilitychange', fallback);
  signal.addEventListener('abort', () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', fallback);
  }, { once: true });
}

/** The transaction that spent one of this one's coins instead, if any. */
async function replacement(client: Client, id: string, signal: AbortSignal): Promise<string | null> {
  const pinned = new PinnedView(client, signal);
  for (const input of inputs.value.filter(input => /spend$/.test(String(input.kind))).slice(0, 10)) {
    const coin = await findOutput(pinned, client, String(input.prev_txid), String(input.prev_index)).catch(() => null);
    const spend = coin?.spend ? object(object(coin.spend).transaction) : coin?.unconfirmed_spend ? object(coin.unconfirmed_spend) : null;
    if (spend && spend.txid !== id) return String(spend.txid);
  }
  return null;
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

async function loadInputs(pinned: RecordView, data: ObjectValue, cursor: string | null) {
  const id = hash(data.txid), route = '/transactions/by-id/' + id;
  const blockHeight = data.location ? String(object(data.location).height) : undefined;
  const env = await pinned.get(withCursor(route + '/inputs', cursor));
  pinned.signal.throwIfAborted();
  const { items, next } = pageItems(env.data, cursor);
  const onError = (error: unknown) => load.reportSecondary(error);
  const cards = items.map(input => {
    const index = decimal(input.input_index, 4294967295n);
    const witness = pending.value ? undefined : domButton('Witnesses: input ' + index, () => {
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
  const first = cursor === null;
  inputs.value = first ? items : [...inputs.value, ...items];
  inputCards.value = first ? cards : [...inputCards.value, ...cards];
  messages.value = first ? found : [...messages.value, ...found];
  inputsNext.value = next;
}

async function loadOutputs(pinned: RecordView, data: ObjectValue, cursor: string | null) {
  const id = hash(data.txid);
  const env = await pinned.get(withCursor('/transactions/by-id/' + id + '/outputs', cursor));
  pinned.signal.throwIfAborted();
  const { items, next } = pageItems(env.data, cursor);
  const cards = items.map(output => {
    const index = decimal(output.out_idx, 4294967295n);
    return outputCard(output, renderJson(output), link('/outputs/' + id + '/' + index, 'Output ' + index), true);
  });
  outputs.value = cursor === null ? items : [...outputs.value, ...items];
  outputCards.value = cursor === null ? cards : [...outputCards.value, ...cards];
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
  const apiRoute = transactionApiRoute(txid.value, byHash.value);
  if (!apiRoute) throw new ValidationError('Check the transaction ID. Copy it again from your wallet.');
  let env: Envelope;
  try {
    env = await pinned.get(apiRoute);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 404) throw error;
    // An ID from the search box may also be a block's, so look there before failing.
    let unread: unknown;
    const waiting = byHash.value ? null : await client.pendingTransaction(txid.value, signal).catch((pendingError: unknown) => {
      signal.throwIfAborted();
      if (route.query.auto !== '1') throw pendingError;
      unread = pendingError;
      return null;
    });
    if (waiting) {
      showStatus(waiting.tx_status);
      const data = waiting.data && { ...waiting.data, txid: waiting.txid, txhash: null };
      if (data) {
        view = new PendingView(client, signal, waiting.txid);
        await Promise.all([loadInputs(view, data, null), loadOutputs(view, data, null)]);
        signal.throwIfAborted();
      }
      show(data ?? { txid: waiting.txid });
      wireLabel.value = data?.wire_available ? 'Show raw data' : '';
      follow(client, waiting.txid, signal);
      return;
    }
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
    throw unread ?? error;
  }
  view = pinned;
  pending.value = null;
  pinned.signal.throwIfAborted();
  const data = env.data;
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
  show(data);
  blockTime.value = block;
  statusNodes.value = [transactionFinalityBadge(data)];
  wireLabel.value = normalizedCoinbase ? 'Show raw data as indexed' : 'Show raw data';
}, reset);

function show(data: ObjectValue) {
  transaction = data;
  tx.value = data;
  watchNodes.value = explorer.transactionWatches ? [watchTransactionButton(explorer.transactionWatches, hash(data.txid))] : [];
  wireNodes.value = [];
}

const isCoinbase = computed(() => inputs.value.some(input => input.kind === 'coinbase' || input.kind === 'legacy_coinbase'));
const location = computed(() => tx.value?.location ? object(tx.value.location) : null);

// At a glance. Exact values stay on hover.
const facts = computed<Fact[]>(() => {
  const data = tx.value, loc = location.value;
  if (!data?.input_count) return [];
  const time = (label: string, seconds: Json) => ({ label, value: blockTimeUtc(seconds), detail: formatRelativeAge(seconds), title: String(seconds) + ' Unix seconds' });
  const out: Fact[] = [loc ? { label: 'Block', value: '#' + String(loc.height), to: '/block/' + String(loc.block_id) } : { label: 'Block', value: pending.value?.mined ? 'Just mined' : 'None yet' }];
  if (loc && blockTime.value !== null) out.push(time('Time', blockTime.value));
  if (!loc && data.time_first_seen) out.push(time('First seen', data.time_first_seen));
  out.push(
    { label: 'Inputs', value: Number(data.input_count).toLocaleString('en-US') },
    { label: 'Outputs', value: Number(data.output_count).toLocaleString('en-US') },
  );
  const totals = data.totals ? object(data.totals) : {};
  if (totals.output_atoms) out.push({ label: 'Output total', value: nativeAmount(totals.output_atoms) });
  else if (outputsNext.value === null && outputs.value.every(output => !output.has_token)) {
    const total = outputs.value.reduce((sum, output) => sum + BigInt(String(output.value)), 0n);
    out.push({ label: 'Output total', value: nativeAmount(total.toString()) });
  }
  out.push({ label: 'Fee', value: isCoinbase.value ? 'Coinbase' : totals.fee_atoms ? nativeAmount(totals.fee_atoms) : 'Unknown' });
  if (totals.fee_atoms) out.push({ label: 'Fee rate', value: formatFeeRate(String(BigInt(String(totals.fee_atoms)) * 1000n / BigInt(String(data.wire_size)))) });
  out.push({ label: 'Size', value: formatBytes(data.wire_size), title: String(data.wire_size) + ' bytes' });
  return out;
});

// Everything else, each value once.
const detailFacts = computed<Fact[]>(() => {
  const data = tx.value, loc = location.value;
  if (!data?.input_count) return [];
  if (!loc) return [{ label: 'Lock', value: String(data.lock) }, { label: 'Wire available', value: String(data.wire_available) }];
  const accounting = data.accounting ? object(data.accounting) : {};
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
  { key: 'address', label: 'Address / branch root' },
  { key: 'amount', label: 'Amount', numeric: true },
];
const outputColumns = [
  { key: 'out_idx', label: 'Output', numeric: true, width: '4.5rem' },
  { key: 'value', label: 'Amount', numeric: true },
  { key: 'state', label: 'Status' },
  { key: 'branch', label: 'Address / branch root' },
];
const blockHeight = computed(() => location.value ? String(location.value.height) : undefined);
/** The coin an input spends, when the record has it. */
function coinOf(input: ObjectValue): ObjectValue | null {
  const resolved = input.resolved_coin ? object(input.resolved_coin) : {};
  return resolved.output ? object(resolved.output) : null;
}

async function inspectWire(offset = '0') {
  const pinned = view;
  const tx = transaction;
  if (!pinned || !tx) return;
  try {
    const title = (normalizedCoinbase ? 'Raw data as indexed' : 'Raw data') + (offset === '0' ? '' : ', from byte ' + offset);
    const { env, element } = await loadSection(pinned, title,
      '/transactions/by-id/' + hash(tx.txid) + '/wire?offset=' + offset + '&length=32768', {
        presentation: data => { verifyWireDetails(tx, data); return [renderJson(data)]; },
      });
    const extra: Node[] = [element];
    if (env.data.next_offset !== null) {
      const next = decimal(env.data.next_offset);
      if (BigInt(next) <= BigInt(offset)) throw new Error('Nonadvancing wire offset');
      const more = domButton('Show more raw data', () => {
        wireNodes.value = wireNodes.value.filter(node => node !== more);
        void inspectWire(next);
      });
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
    <template v-if="tx">
      <UiCard class="explorer-panel explorer-hero" bordered flat data-testid="tx-hero">
        <div aria-live="polite" data-testid="tx-status">
          <RecordMount v-if="statusNodes.length" class="tx-status" :nodes="statusNodes" />
          <p v-if="pending?.mined" data-testid="tx-mined">This transaction was just mined. Its block will show here in a moment.</p>
          <p v-else-if="pending?.gone" data-testid="tx-gone">
            This transaction is no longer waiting, and it is not in a block.
            <template v-if="pending.replacedBy">Another transaction spent its coins: <NuxtLink class="mono" :to="'/tx/' + pending.replacedBy" :title="pending.replacedBy">{{ shortHash(pending.replacedBy, 8, 6) }}</NuxtLink></template>
          </p>
        </div>
        <dl v-for="(message, i) in messages" :key="i" class="record-messages" data-testid="coinbase-text">
          <div class="fact">
            <dt>{{ message.label }}</dt>
            <dd v-for="(text, j) in message.texts" :key="j" class="record-message"><CoinbaseMessage class="coinbase-data-text" :text="text" /></dd>
          </div>
        </dl>
        <FactList v-if="facts.length" :facts="facts" grid />
        <LotusCopyField label="Transaction ID" :value="String(tx.txid)" monospace />
        <RecordMount :nodes="watchNodes" />
      </UiCard>
      <template v-if="facts.length">
      <UiCard class="explorer-panel" bordered flat data-testid="tx-inputs">
        <h3 class="explorer-panel__title">Inputs</h3>
        <LotusTable class="record-table" :columns="inputColumns" :rows="inputs" row-key="input_index" empty-text="No inputs.">
          <template #cell-source="{ row }"><RecordMount :nodes="[inputSource(row, blockHeight)]" /></template>
          <template #cell-address="{ row }"><CoinOwner :coin="coinOf(row)" /></template>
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
            <CoinOwner :coin="row" />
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
    </template>
  </div>
</template>
