<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import { addressHistory, type AddressEvent, type AddressHistoryResult } from '~~/src/address-watches';
import { rootAddress } from '~~/src/address-codec';
import { decodeAddressForView, renderQrSvg } from '~~/src/address-view';
import { nativeTickerForHrp } from '~~/src/network-base';
import { nativeAmount } from '~~/src/records';
import type { Fact } from '~/components/FactList.vue';
import { ApiError } from '~~/src/client';
import { usePageLoad } from '~/composables/usePageLoad';
import { useExplorer } from '~/composables/useExplorer';
import { ValidationError } from '~/utils/legacy-render';
import { shortHash } from '~/utils/format';
import { grouped } from '~/utils/coin-facts';

const route = useRoute();
const explorer = useExplorer();
const raw = computed(() => {
  const value = String(route.params.addr ?? '');
  try { return decodeURIComponent(value); } catch { return value; }
});
useHead(() => ({ title: 'Address ' + shortHash(raw.value, 12, 6) + ' · Lotus Explorer' }));

const decoded = ref<{ address: string; root: string; hrp: 'xpi' | 'txpi' | 'rxpi' } | null>(null);
const history = shallowRef<AddressHistoryResult | null>(null);
const qr = shallowRef<Node[]>([]);
const watchStatus = ref('');
const watched = ref(false);

const load = usePageLoad(() => raw.value, async ({ pinned, signal }) => {
  let view;
  try {
    view = decodeAddressForView(raw.value, explorer.addressWatches, explorer.state.config.resetBranch, explorer.state.config.hashOrder);
  } catch (error) {
    throw new ValidationError(error instanceof Error ? error.message : 'Enter a valid Lotus receiving address.');
  }
  let result: AddressHistoryResult;
  try {
    result = await addressHistory(pinned, view.root);
  } catch (error) {
    if (error instanceof ApiError || signal.aborted) throw error;
    throw new ValidationError(error instanceof Error ? error.message : 'Enter a valid Lotus receiving address.');
  }
  decoded.value = view;
  history.value = result;
  qr.value = [renderQrSvg(view.address, 'QR code for ' + view.address)];
  watched.value = canWatch.value && Boolean(explorer.addressWatches?.list().includes(view.address));
  watchStatus.value = '';
}, () => { decoded.value = null; history.value = null; qr.value = []; });

/** The form outputs show, when the page is open at the other one. */
const outputForm = computed(() => {
  if (!decoded.value) return null;
  const form = rootAddress(decoded.value.root, decoded.value.hrp, explorer.state.config.hashOrder);
  return form === decoded.value.address ? null : form;
});
const networkLabel = computed(() => decoded.value?.hrp === 'txpi' ? 'Lotus Testnet' : decoded.value?.hrp === 'rxpi' ? 'Lotus Regtest' : 'Lotus Mainnet');
const canWatch = computed(() => Boolean(decoded.value && explorer.addressWatches && explorer.addressWatches.hrp === decoded.value.hrp));
const change = (delta: bigint, format: (size: bigint) => string, end = '') =>
  delta === 0n ? 'no change' : (delta > 0n ? '+' : '−') + format(delta < 0n ? -delta : delta) + end;

const formatAtoms = (atoms: bigint) => nativeAmount(atoms.toString(), nativeTickerForHrp(decoded.value?.hrp));

function toggleWatch() {
  const store = explorer.addressWatches;
  const address = decoded.value?.address;
  if (!store || !address || !canWatch.value) return;
  try {
    if (store.list().includes(address)) {
      store.remove(address);
      watchStatus.value = 'Removed from watch list.';
    } else {
      store.add(address);
      watchStatus.value = 'Added to watch list.';
    }
    watched.value = store.list().includes(address);
  } catch (error) {
    watchStatus.value = error instanceof Error ? error.message : String(error);
  }
}

const tiles = computed<Fact[]>(() => {
  const h = history.value;
  if (!h) return [];
  return [
    { label: 'Current balance', value: formatAtoms(h.confirmedBalance) },
    ...h.pendingCount ? [{ label: 'Balance with waiting payments', value: formatAtoms(h.confirmedBalance + h.pendingDelta), detail: change(h.pendingDelta, formatAtoms) }] : [],
    { label: 'Total received', value: formatAtoms(h.totalReceived),
      detail: h.pendingReceived ? change(h.pendingReceived, formatAtoms, ' waiting') : undefined },
    { label: 'Unspent outputs', value: h.utxoCount.toLocaleString('en-US'),
      detail: h.pendingCount ? change(BigInt(h.pendingUtxos), size => size.toLocaleString('en-US'), ' waiting') : undefined },
    ...h.totalBurned ? [{ label: 'Burned', value: formatAtoms(h.totalBurned) }] : [],
  ];
});
const names = computed<Fact[]>(() => [
  { label: 'Address', value: decoded.value!.address, mono: true },
  ...outputForm.value ? [{ label: 'Shown on outputs as', value: outputForm.value, mono: true }] : [],
]);
const directions = {
  in: { label: 'Received', color: 'positive' },
  out: { label: 'Sent', color: 'negative' },
  burn: { label: 'Burned', color: 'negative' },
} as const;
const eventFacts = (event: AddressEvent): Fact[] => event.height ? [{ label: 'Block', value: grouped(event.height), to: '/block/' + event.height }]
  : [{ label: 'Status', value: event.status === 'confirmed' ? 'Confirmed' : event.status === 'frozen' ? 'Waiting for a block · Frozen by Snowstorm' : 'Waiting for a block' }];

await load.settled;
</script>

<template>
  <ExplorerPage title="Address">
    <template v-if="decoded && history">
      <UiCard class="explorer-panel address-hero" bordered flat data-testid="address-hero">
        <div class="address-hero__main">
          <UiBadge class="address-hero__network" :label="networkLabel" rounded outline />
          <FactList :facts="tiles" layout="tiles" />
          <FactList :facts="names" layout="rows" />
          <div class="address-hero__actions">
            <UiTooltip :content="canWatch ? undefined : 'Address watches require browser storage on a pinned network.'" :disabled="canWatch">
              <UiButton
                :outline="watched"
                :unelevated="!watched"
                color="primary"
                rounded
                no-caps
                :disabled="!canWatch"
                :aria-pressed="canWatch ? String(watched) : undefined"
                :label="watched ? 'Watching address' : 'Watch this address'"
                @click="toggleWatch"
              />
            </UiTooltip>
            <UiButton :to="'/branches?root=' + decoded.root" flat rounded no-caps label="Inspect MAST branch" />
            <span class="explorer-muted" role="status">{{ watchStatus }}</span>
          </div>
        </div>
        <LotusPaymentQr :size="148" caption="Scan to pay this address">
          <RecordMount :nodes="qr" />
        </LotusPaymentQr>
      </UiCard>
      <p v-if="history.truncated" class="explorer-muted">Showing the first 12 pages of branch history. Totals reflect loaded records only.</p>
      <UiCard class="explorer-panel" bordered flat data-testid="address-activity">
        <h3 class="explorer-panel__title">Activity ({{ history.events.length }})</h3>
        <p v-if="!history.events.length" class="explorer-muted">No confirmed or waiting activity found for this address.</p>
        <ul v-else class="record-list">
          <li v-for="(event, i) in history.events" :key="i" class="coin">
            <div class="coin__head">
              <UiBadge v-bind="directions[event.direction]" rounded outline />
              <NuxtLink :to="'/tx/' + event.txid" class="mono" :title="event.txid" :aria-label="'Transaction ' + event.txid">{{ shortHash(event.txid) }}</NuxtLink>
              <FactList :facts="eventFacts(event)" layout="line" />
              <strong class="coin__amount lotus-tabular">{{ formatAtoms(event.amount) }}</strong>
            </div>
          </li>
        </ul>
      </UiCard>
    </template>
  </ExplorerPage>
</template>
