<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, useTemplateRef } from 'vue';
import { useRouter } from 'vue-router';
import { ApiError, PendingView, PinnedView, decimal, findOutput, hash, object, readAtTip, type Client, type Envelope, type Json, type ObjectValue, type PendingTransaction, type RecordView } from '~~/src/client';
import { copyButton, formatFeeRate, formatRelativeAge, hasNormalizedCoinbaseSelector, nativeAmount, transactionFinalityBadge, waitingBadges } from '~~/src/records';
import { coinbaseMessages } from '~~/src/miner-message';
import type { Fact } from '~/components/FactList.vue';
import { blockTimeUtc, formatBytes, shortHash } from '~/utils/format';
import { grouped } from '~/utils/coin-facts';
import { watchTransactionButton } from '~~/src/watches';
import { WatchEvents } from '~~/src/watch-events';
import { usePageLoad } from '~/composables/usePageLoad';
import { useExplorer } from '~/composables/useExplorer';
import { useRecordPages } from '~/composables/useRecordPages';
import { ValidationError, verifyWireDetails } from '~/utils/legacy-render';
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
const inputPages = useRecordPages('inputs'), outputPages = useRecordPages('outputs');
const inputs = inputPages.items, outputs = outputPages.items;
/** Coinbase data of the inputs that have it, by input index. */
const coinbaseData = shallowRef<Record<string, Fact>>({});
/** Inputs whose witnesses are shown. */
const witnesses = ref<string[]>([]);
const messages = shallowRef<{ label: string; texts: string[] }[]>([]);
/** The parts of the transaction's bytes shown so far. */
const wire = shallowRef<{ offset: string; hex: string; copy: Node[] }[]>([]);
const wireNext = ref<string | null>(null);
/** Set until the confirmed page loads: `mined` once a block has it, `gone` when it is neither waiting nor in a block. */
const pending = ref<{ status: PendingTransaction['tx_status']; mined?: boolean; gone: boolean; replacedBy: string | null } | null>(null);
const wireLabel = ref('');
const view = shallowRef<RecordView | null>(null);
let normalizedCoinbase = false;

function reset() {
  tx.value = null;
  blockTime.value = null;
  statusNodes.value = [];
  watchNodes.value = [];
  inputPages.reset();
  outputPages.reset();
  coinbaseData.value = {};
  witnesses.value = [];
  messages.value = [];
  wire.value = [];
  pending.value = null;
  wireLabel.value = '';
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

async function readInputs(pinned: RecordView, data: ObjectValue, cursor: string | null): Promise<ObjectValue> {
  const env = await pinned.get('/transactions/by-id/' + hash(data.txid) + '/inputs' + (cursor === null ? '' : '?cursor=' + encodeURIComponent(cursor)));
  pinned.signal.throwIfAborted();
  const found: { label: string; texts: string[] }[] = [];
  const raw: Record<string, Fact> = {};
  await Promise.all((env.data.items as Json[]).map(object).map(async input => {
    if (hasNormalizedCoinbaseSelector(input)) normalizedCoinbase = true;
    if (input.kind !== 'coinbase' && input.kind !== 'legacy_coinbase') return;
    const legacy = input.kind === 'legacy_coinbase';
    try {
      const hex = await loadCoinbaseData(pinned, data, input);
      if (hex === null) return;
      raw[String(input.input_index)] = { label: legacy ? 'Script' : 'Data', value: hex || '(empty)', mono: hex !== '' };
      const texts = coinbaseMessages(hex);
      if (texts.length) found.push({ label: legacy ? 'Message' : 'Coinbase message', texts });
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) throw error;
      load.reportSecondary(error);
    }
  }));
  messages.value = cursor === null ? found : [...messages.value, ...found];
  coinbaseData.value = cursor === null ? raw : { ...coinbaseData.value, ...raw };
  return env.data;
}

function loadCoins(pinned: RecordView, data: ObjectValue) {
  view.value = pinned;
  normalizedCoinbase = false;
  return Promise.all([
    inputPages.start(pinned, (from, cursor) => readInputs(from, data, cursor)),
    outputPages.start(pinned, '/transactions/by-id/' + hash(data.txid) + '/outputs'),
  ]);
}
const reportPaging = (error: unknown) => { if (!view.value?.signal.aborted) load.reportSecondary(error); };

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
        await loadCoins(new PendingView(client, signal, waiting.txid), data);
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
  pinned.signal.throwIfAborted();
  const data = env.data;
  const location = object(data.location);
  const [block] = await Promise.all([
    pinned.get('/blocks/' + hash(location.block_id)).then(b => b.data.time as Json, (error: unknown) => {
      if (error instanceof ApiError && error.status === 409) throw error;
      load.reportSecondary(error);
      return null;
    }),
    loadCoins(pinned, data),
  ]);
  pending.value = null;
  show(data);
  blockTime.value = block;
  statusNodes.value = [transactionFinalityBadge(data)];
  wireLabel.value = normalizedCoinbase ? 'Show raw data as indexed' : 'Show raw data';
}, reset);

function show(data: ObjectValue) {
  tx.value = data;
  watchNodes.value = explorer.transactionWatches ? [watchTransactionButton(explorer.transactionWatches, hash(data.txid))] : [];
  wire.value = [];
  wireNext.value = null;
  witnesses.value = [];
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
    { label: 'Inputs', value: grouped(data.input_count) },
    { label: 'Outputs', value: grouped(data.output_count) },
  );
  const totals = data.totals ? object(data.totals) : {};
  if (totals.output_atoms) out.push({ label: 'Output total', value: nativeAmount(totals.output_atoms) });
  else if (outputPages.next.value === null) {
    const total = outputs.value.filter(output => !output.has_token).reduce((sum, output) => sum + BigInt(String(output.value)), 0n);
    out.push({ label: 'Output total', value: nativeAmount(total.toString()) });
  }
  out.push({ label: 'Fee', value: isCoinbase.value ? 'Coinbase' : totals.fee_atoms ? nativeAmount(totals.fee_atoms) : 'Unknown' });
  if (totals.fee_atoms) out.push({ label: 'Fee rate', value: formatFeeRate(String(BigInt(String(totals.fee_atoms)) * 1000n / BigInt(String(data.wire_size)))) });
  out.push({ label: 'Size', value: formatBytes(data.wire_size), title: String(data.wire_size) + ' bytes' });
  if (loc) out.push({ label: 'Position in block', value: grouped(loc.tx_index) });
  if (data.lock !== '0') out.push({ label: 'Lock', value: String(data.lock) });
  return out;
});

/** The tokens it moved, one by one: units of one are never added to another's, or to XPI. */
const tokens = computed(() => ((tx.value?.tokens ?? []) as Json[]).map(object).map(token => ({ id: String(token.token_id), units: grouped(token.units) })));

const hashes = computed<Fact[]>(() => {
  const data = tx.value, loc = location.value;
  if (!data) return [];
  const out: Fact[] = [{ label: 'Transaction ID', value: String(data.txid), mono: true }];
  if (loc) {
    out.push(
      { label: 'Wire hash', value: String(data.txhash), mono: true },
      { label: 'Block ID', value: String(loc.block_id), to: '/block/' + String(loc.block_id), mono: true },
    );
  }
  return out;
});

/** Inputs beside outputs when that is no taller than two columns of each, one above the other. */
const beside = computed(() => {
  const i = Number(tx.value?.input_count), o = Number(tx.value?.output_count);
  return Math.max(i, o) <= Math.ceil(i / 2) + Math.ceil(o / 2) + 1;
});
const blockHeight = computed(() => location.value ? String(location.value.height) : undefined);
const apiRoute = computed(() => '/transactions/by-id/' + String(tx.value?.txid) + (location.value ? '' : '/pending'));
const rawLinks = computed(() => [['Transaction', apiRoute.value], ['Inputs', apiRoute.value + '/inputs'], ['Outputs', apiRoute.value + '/outputs']] as const);
/** A waiting transaction's witnesses are only in its raw data. */
const witnessCount = (input: ObjectValue) => location.value && input.witness_count ? Number(input.witness_count) : 0;

const wireParts = useTemplateRef<HTMLElement[]>('wireParts');
async function inspectWire(offset = '0') {
  const pinned = view.value, data = tx.value;
  if (!pinned || !data) return;
  try {
    const env = await readAtTip(pinned, tip => tip.get('/transactions/by-id/' + hash(data.txid) + '/wire?offset=' + offset + '&length=32768'));
    pinned.signal.throwIfAborted();
    verifyWireDetails(data, env.data);
    const next = env.data.next_offset === null ? null : decimal(env.data.next_offset);
    if (next !== null && BigInt(next) <= BigInt(offset)) throw new Error('Nonadvancing wire offset');
    const hex = String(env.data.bytes_hex);
    wire.value = [...offset === '0' ? [] : wire.value, { offset, hex, copy: [copyButton(hex, 'raw data')] }];
    wireNext.value = next;
    // The button may be gone, so keyboard focus moves to what it showed.
    await nextTick();
    wireParts.value?.at(-1)?.focus();
  } catch (error) {
    reportPaging(error);
  }
}
const wireTitle = (offset: string) => (normalizedCoinbase ? 'Raw data as indexed' : 'Raw data') + (offset === '0' ? '' : ', from byte ' + offset);

await load.settled;
</script>

<template>
  <div class="explorer-page record-page">
    <h2 class="explorer-page__title">Transaction</h2>
    <template v-if="tx">
      <UiCard class="explorer-panel explorer-hero" bordered flat data-testid="tx-hero">
        <div class="explorer-hero__top">
          <div aria-live="polite" data-testid="tx-status">
            <RecordMount v-if="statusNodes.length" class="badges" :nodes="statusNodes" />
            <p v-if="pending?.mined" data-testid="tx-mined">This transaction was just mined. Its block will show here in a moment.</p>
            <p v-else-if="pending?.gone" data-testid="tx-gone">
              This transaction is no longer waiting, and it is not in a block.
              <template v-if="pending.replacedBy">Another transaction spent its coins: <NuxtLink class="mono" :to="'/tx/' + pending.replacedBy" :title="pending.replacedBy">{{ shortHash(pending.replacedBy, 8, 6) }}</NuxtLink></template>
            </p>
          </div>
          <RecordMount :nodes="watchNodes" />
        </div>
        <dl v-for="(message, i) in messages" :key="i" class="record-messages" data-testid="coinbase-text">
          <div class="fact">
            <dt>{{ message.label }}</dt>
            <dd v-for="(text, j) in message.texts" :key="j" class="record-message"><CoinbaseMessage class="coinbase-data-text" :text="text" /></dd>
          </div>
        </dl>
        <FactList v-if="facts.length" :facts="facts" layout="tiles" />
        <FactList :facts="hashes" />
      </UiCard>
      <template v-if="facts.length">
        <UiCard v-if="tokens.length" class="explorer-panel" bordered flat data-testid="tx-tokens">
          <h3 class="explorer-panel__title">Tokens moved</h3>
          <ul class="record-list token-rows">
            <li v-for="token in tokens" :key="token.id" class="coin coin__head">
              <HashValue :value="token.id" label="Token ID" :to="'/token/' + token.id" />
              <strong class="coin__amount lotus-tabular">{{ token.units }} units</strong>
            </li>
          </ul>
        </UiCard>
        <div class="coin-panels" :class="{ 'coin-panels--beside': beside }">
          <UiCard class="explorer-panel" bordered flat data-testid="tx-inputs">
            <h3 class="explorer-panel__title">Inputs</h3>
            <ul class="record-list">
              <CoinCard
                v-for="row in inputs"
                :key="String(row.input_index)"
                :record="row"
                input
                :block-height="blockHeight"
                :extra-hashes="coinbaseData[String(row.input_index)] ? [coinbaseData[String(row.input_index)]!] : []"
              >
                <template v-if="witnessCount(row) && !witnesses.includes(String(row.input_index))" #action>
                  <button type="button" class="link-button" :aria-label="'Show witness of input ' + row.input_index" @click="witnesses = [...witnesses, String(row.input_index)]">Show witness</button>
                </template>
                <WitnessList v-if="view && witnesses.includes(String(row.input_index))" :view="view" :route="'/transactions/by-id/' + tx.txid + '/witnesses?input_index=' + row.input_index" @error="reportPaging" />
              </CoinCard>
            </ul>
            <MoreButton :pages="inputPages" only-button />
          </UiCard>
          <UiCard class="explorer-panel" bordered flat data-testid="tx-outputs">
            <h3 class="explorer-panel__title">Outputs</h3>
            <ul class="record-list">
              <CoinCard v-for="row in outputs" :key="String(row.out_idx)" :record="row" />
            </ul>
            <MoreButton :pages="outputPages" />
          </UiCard>
        </div>
        <UiCard v-if="wire.length" class="explorer-panel wire-panel" bordered flat data-testid="tx-wire">
          <div v-for="part in wire" :key="part.offset" ref="wireParts" tabindex="-1">
            <div class="explorer-hero__top"><h3 class="explorer-panel__title">{{ wireTitle(part.offset) }}</h3><RecordMount :nodes="part.copy" /></div>
            <code>{{ part.hex }}</code>
          </div>
        </UiCard>
        <div class="record-foot">
          <UiButton v-if="wireLabel && !wire.length" outline rounded no-caps :label="wireLabel" @click="inspectWire()" />
          <UiButton v-if="wire.length && wireNext" outline rounded no-caps label="Show more raw data" @click="inspectWire(wireNext)" />
          <RawData :links="rawLinks" />
        </div>
      </template>
    </template>
  </div>
</template>
