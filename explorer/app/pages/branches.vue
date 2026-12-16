<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { hash, object, PinnedView, type Json, type ObjectValue } from '~~/src/client';
import { usePageLoad } from '~/composables/usePageLoad';
import { useExplorer } from '~/composables/useExplorer';
import { ValidationError, branchOutputs, loadSection, parseBranchForm } from '~/utils/legacy-render';

useHead({ title: 'Branch inspector · Lotus Explorer' });
const route = useRoute();
const router = useRouter();
const explorer = useExplorer();

const roots = ref(typeof route.query.root === 'string' ? route.query.root : '');
const positions = ref('[]');
const unspent = ref(route.query.unspent === '1');
const includeBurn = ref(true);
const sampling = ref(false);
const nodes = shallowRef<Node[]>([]);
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
    if (typeof root !== 'string') { nodes.value = []; return; }
    if (!/^[0-9a-f]{64}$/.test(root)) throw new ValidationError('Enter a 64-character lowercase hex ID.');
    roots.value = root;
    request = route.query.unspent === '1'
      ? { route: '/branches/utxos', payload: { any_branch: [hash(root)], page_size: '25' } }
      : { route: '/branches/outputs', payload: { any_branch: [hash(root)], page_size: '25', include_burn: true } };
  }
  submitted.value = null;
  const { element } = await loadSection(pinned, 'Matching outputs', request.route, {
    payload: request.payload,
    presentation: branchOutputs,
    onError: error => load.reportSecondary(error),
  });
  nodes.value = [element];
}, () => { nodes.value = []; });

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
  <div class="explorer-page">
    <h2 class="explorer-page__title">Public branch / path inspector</h2>
    <UiCard class="explorer-panel" bordered flat>
      <p class="explorer-muted">
        Inspect UTXOs and outputs locked to a Lotus receiving address (<code>xpi1…</code> / <code>txpi1…</code>) or 64-hex MAST branch root.
        OR within root sets; AND across positions on the same output. Roots do not prove ownership. Hidden scripts, hidden leaves and unknown proof positions remain unknown.
      </p>
      <form class="branch-form" data-testid="branch-form" @submit.prevent="submit">
        <UiInput
          v-model="roots"
          type="textarea"
          :rows="2"
          label="Lotus address or 64-hex branch root (whitespace separated for multiple)"
          placeholder="Paste a txpi1… / xpi1… address or 64-hex branch root"
          hide-bottom-space
        />
        <details class="branch-advanced">
          <summary>Advanced: position predicates (AND)</summary>
          <p class="explorer-muted">Roots use the active network's hex order. Each path is an ordered list of zero-based branch positions.</p>
          <UiInput
            v-model="positions"
            type="textarea"
            :rows="3"
            label='Position predicates (AND): [{"position":0,"roots":["64 lowercase hex"]}] (numeric or string position)'
            hide-bottom-space
          />
        </details>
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
    <LotusEmptyState v-if="!nodes.length" title="Query the branch index to see matching outputs." />
    <RecordMount v-else :nodes="nodes" />
  </div>
</template>
