<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ApiError, decimal, hash, object, type Envelope, type Json, type ObjectValue, type PinnedView } from '~~/src/client';
import { appendCoinbaseData, hasNormalizedCoinbaseSelector, inputCard, link, node, outputCard, transactionStatusLabel, transactionSummary } from '~~/src/records';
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

const overviewNodes = shallowRef<Node[]>([]);
const flowNodes = shallowRef<Node[]>([]);
const wireNodes = shallowRef<Node[]>([]);
const pending = ref<{ id: string; status: string } | null>(null);
const pendingWatch = shallowRef<Node[]>([]);
const wireLabel = ref('');
let transaction: ObjectValue | null = null;
let normalizedCoinbase = false;
let view: PinnedView | undefined;

function reset() {
  overviewNodes.value = [];
  flowNodes.value = [];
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
  const overview = node('section');
  overview.append(node('h3', 'Overview'), ...transactionSummary(data, renderJson(data)));
  if (explorer.transactionWatches) overview.append(watchTransactionButton(explorer.transactionWatches, id));
  const txRoute = '/transactions/by-id/' + id;
  const blockHeight = String(object(data.location).height);
  const inputs = document.createElement('div');
  const outputs = document.createElement('div');
  const onError = (error: unknown) => load.reportSecondary(error);
  const coinbaseCards: [ObjectValue, HTMLElement][] = [];
  const [inputPage] = await Promise.all([
    loadSection(pinned, 'Inputs', txRoute + '/inputs', {
      onError,
      presentation: page => (page.items as Json[]).map(item => {
        const input = object(item), index = decimal(input.input_index, 4294967295n);
        const witness = domButton('Witnesses: input ' + index, () => {
          loadSection(pinned, 'Public witnesses for input ' + index, txRoute + '/witnesses?input_index=' + index, { onError })
            .then(({ element }) => { wireNodes.value = [...wireNodes.value, element]; }, onError);
        });
        const card = inputCard(input, renderJson(input), witness, blockHeight);
        if (input.kind === 'coinbase' || input.kind === 'legacy_coinbase') coinbaseCards.push([input, card]);
        return card;
      }),
    }, inputs),
    loadSection(pinned, 'Amounts in this transaction', txRoute + '/outputs', {
      onError,
      presentation: page => (page.items as Json[]).map(item => {
        const output = object(item), index = decimal(output.out_idx, 4294967295n);
        return outputCard(output, renderJson(output), link('/outputs/' + id + '/' + index, 'Output ' + index));
      }),
    }, outputs),
  ]);
  await Promise.all(coinbaseCards.map(async ([input, card]) => {
    try {
      const hex = await loadCoinbaseData(pinned, data, input);
      if (hex !== null) appendCoinbaseData(card, hex, input.kind === 'legacy_coinbase' ? 'Input script' : 'Coinbase data');
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) throw error;
      onError(error);
    }
  }));
  const flowGrid = node('div');
  flowGrid.className = 'tx-flow-grid';
  const arrow = node('div', '→');
  arrow.className = 'tx-flow-arrow';
  arrow.setAttribute('aria-hidden', 'true');
  outputs.firstElementChild?.classList.add('tx-flow-col-outputs');
  inputs.firstElementChild?.classList.add('tx-flow-col-inputs');
  flowGrid.append(...outputs.childNodes, arrow, ...inputs.childNodes);
  normalizedCoinbase = (inputPage.env.data.items as Json[]).some(item => hasNormalizedCoinbaseSelector(object(item)));
  transaction = data;
  overviewNodes.value = [overview];
  flowNodes.value = [flowGrid];
  wireNodes.value = [];
  wireLabel.value = normalizedCoinbase ? 'Inspect indexed transaction wire' : 'Inspect exact transaction wire';
}, reset);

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
    <RecordMount :nodes="overviewNodes" />
    <RecordMount :nodes="flowNodes" />
    <UiButton v-if="wireLabel" outline rounded no-caps :label="wireLabel" @click="inspectWire()" />
    <RecordMount :nodes="wireNodes" />
  </div>
</template>
