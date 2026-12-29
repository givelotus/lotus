<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { hash, object, PinnedView, type Json, type ObjectValue } from '~~/src/client';
import { rootAddress } from '~~/src/address-codec';
import type { Fact } from '~/components/FactList.vue';
import { usePageLoad } from '~/composables/usePageLoad';
import { useRecordPages } from '~/composables/useRecordPages';
import { useExplorer } from '~/composables/useExplorer';
import { ValidationError, parseBranchForm } from '~/utils/legacy-render';
import { transactionStatusLabel } from '~~/src/records';
import { grouped } from '~/utils/coin-facts';

useHead({ title: 'Branch inspector · Lotus Explorer' });
const route = useRoute();
const router = useRouter();
const explorer = useExplorer();

const roots = ref(typeof route.query.root === 'string' ? route.query.root : '');
const positions = ref('[]');
const unspent = ref(route.query.unspent === '1');
const includeBurn = ref(true);
const sampling = ref(false);
const confirmed = useRecordPages();
const waiting = shallowRef<ObjectValue[]>([]);
/** The API request the matches answer. */
const shown = shallowRef<{ route: string; payload: ObjectValue } | null>(null);
/** Submitted query (form submissions with positions are not representable in the URL). */
const submitted = shallowRef<{ route: string; payload: ObjectValue } | null>(null);
const submission = ref(0);

const queryKey = computed(() => {
  const root = route.query.root;
  return (typeof root === 'string' ? root : '') + '|' + (route.query.unspent === '1' ? 'u' : '') + '|' + submission.value;
});

const load = usePageLoad(queryKey, async ({ pinned }) => {
  let request = submitted.value;
  if (!request) {
    const root = route.query.root;
    if (typeof root !== 'string') { shown.value = null; return; }
    if (!/^[0-9a-f]{64}$/.test(root)) throw new ValidationError('Enter a 64-character lowercase hex ID.');
    roots.value = root;
    request = route.query.unspent === '1'
      ? { route: '/branches/utxos', payload: { any_branch: [hash(root)], page_size: '25' } }
      : { route: '/branches/outputs', payload: { any_branch: [hash(root)], page_size: '25', include_burn: true } };
  }
  submitted.value = null;
  const { route: api, payload } = request;
  let pending: ObjectValue[] = [];
  await confirmed.start(async cursor => {
    const env = await pinned.get(api, cursor === null ? payload : { ...payload, cursor });
    if (cursor === null) pending = ((env.data.unconfirmed_items ?? []) as Json[]).map(object);
    return env.data;
  });
  waiting.value = pending;
  shown.value = request;
}, () => { shown.value = null; });

/** The one branch root asked for, which every match then has. */
const onlyRoot = computed(() => {
  const roots = shown.value?.payload.any_branch as string[] | undefined;
  return roots?.length === 1 && !(shown.value!.payload.positions as Json[] | undefined)?.length ? roots[0] : undefined;
});
const summary = computed<Fact[]>(() => {
  const root = onlyRoot.value;
  if (!root) return [];
  const { hrp, hashOrder } = explorer.addressFormat, address = rootAddress(root, hrp, hashOrder);
  return [{ label: 'Branch root', value: root, mono: true }, { label: 'Address', value: address, to: '/address/' + address, mono: true }];
});
const groups = computed(() => [
  { title: 'In a block', items: confirmed.items.value },
  { title: 'Waiting for a block', items: waiting.value },
].filter(group => group.items.length));
function matchFacts(match: ObjectValue): Fact[] {
  const record = object(match.record), at = record.creation ? object(record.creation) : null;
  return [
    ...at ? [{ label: 'Block', value: grouped(at.height), to: '/block/' + String(at.block_id) }] : [],
    ...record.tx_status === 'frozen' ? [{ label: 'Status', value: transactionStatusLabel('frozen') }] : [],
    ...(record.branches as Json[]).length > 1 ? [{ label: 'Matching branches', value: (match.matching_positions as string[]).join(', ') }] : [],
  ];
}
const paging = (error: unknown) => load.reportSecondary(error);

function submit() {
  try {
    submitted.value = parseBranchForm({ roots: roots.value, positions: positions.value, unspent: unspent.value, includeBurn: includeBurn.value },
      explorer.addressWatches, explorer.state.config.resetBranch, explorer.state.config.hashOrder);
    submission.value++;
  } catch (error) {
    explorer.setNotice({ message: error instanceof Error ? error.message : String(error), error: true });
  }
}

async function trySample() {
  sampling.value = true;
  explorer.setNotice({ message: 'Finding latest block coinbase branch…', error: false });
  const controller = new AbortController();
  try {
    const view = new PinnedView(explorer.requireClient(), controller.signal);
    const blocksEnv = await view.get('/blocks?page_size=1');
    const latest = (blocksEnv.data.items as Json[])[0];
    if (!latest) throw new ValidationError('No indexed blocks are available yet.');
    const txsEnv = await view.get('/blocks/' + hash(object(latest).block_id) + '/transactions?page_size=1');
    const firstTx = (txsEnv.data.items as Json[])[0];
    if (!firstTx) throw new ValidationError('No transactions found in the latest block.');
    const outsEnv = await view.get('/transactions/by-id/' + hash(object(firstTx).txid) + '/outputs?page_size=1');
    const firstOut = (outsEnv.data.items as Json[])[0];
    const branches = firstOut ? (object(firstOut).branches as Json[]) : [];
    const sampleRoot = typeof branches[0] === 'string' ? hash(branches[0]) : '';
    if (!sampleRoot) throw new ValidationError('Latest block coinbase output has no indexed branch root.');
    roots.value = sampleRoot;
    positions.value = '[]';
    explorer.setNotice(null);
    void router.replace({ path: '/branches', query: { root: sampleRoot, ...(unspent.value ? { unspent: '1' } : {}) } });
  } catch (error) {
    explorer.reportError(error, '/branches', false);
  } finally {
    sampling.value = false;
  }
}
</script>

<template>
  <div class="explorer-page record-page">
    <h2 class="explorer-page__title">Branch inspector</h2>
    <UiCard class="explorer-panel" bordered flat>
      <form class="branch-form" data-testid="branch-form" @submit.prevent="submit">
        <UiInput
          v-model="roots"
          type="textarea"
          :rows="2"
          label="Lotus address or 64-hex branch root (whitespace separated for multiple)"
          placeholder="Paste a txpi1… / xpi1… address or 64-hex branch root"
          hide-bottom-space
        />
        <UiInput
          v-model="positions"
          type="textarea"
          :rows="2"
          label='Position predicates (AND): [{"position":0,"roots":["64 lowercase hex"]}] (numeric or string position)'
          hide-bottom-space
        />
        <p class="explorer-muted">Roots use the active network's hex order. Each path is an ordered list of zero-based branch positions.</p>
        <div class="branch-options">
          <UiCheckbox v-model="unspent" label="Unspent only" />
          <UiCheckbox v-model="includeBurn" label="Include burns in history" :disabled="unspent" />
        </div>
        <div class="branch-actions">
          <UiButton type="submit" color="primary" unelevated rounded no-caps label="Query branch index" />
          <UiButton outline rounded no-caps :loading="sampling" :disabled="sampling" label="Try latest block coinbase" @click="trySample" />
        </div>
      </form>
    </UiCard>
    <LotusEmptyState v-if="!shown" title="Query the branch index to see matching outputs." />
    <template v-else>
      <UiCard v-if="summary.length" class="explorer-panel" bordered flat><FactList :facts="summary" /></UiCard>
      <LotusEmptyState v-if="!groups.length" title="No outputs match." />
      <UiCard v-for="group in groups" :key="group.title" class="explorer-panel" bordered flat>
        <h3 class="explorer-panel__title">{{ group.title }}</h3>
        <ul class="record-list">
          <CoinCard
            v-for="match in group.items"
            :key="object(match.record).txid + ':' + object(match.record).out_idx"
            :record="object(match.record)"
            standalone
            :omit="onlyRoot"
            :extra-short="matchFacts(match)"
          />
        </ul>
        <MoreButton v-if="group.items === confirmed.items.value" :pages="confirmed" @error="paging" />
      </UiCard>
    </template>
  </div>
</template>
