<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import { useRoute } from 'vue-router';
import { addressHistory, type AddressEvent, type AddressHistoryResult } from '~~/src/address-watches';
import { rootAddress } from '~~/src/address-codec';
import { decodeAddressForView, renderQrSvg } from '~~/src/address-view';
import { nativeTickerForHrp } from '~~/src/network-base';
import { ApiError } from '~~/src/client';
import { usePageLoad } from '~/composables/usePageLoad';
import { useExplorer } from '~/composables/useExplorer';
import { ValidationError } from '~/utils/legacy-render';
import { shortHash } from '~/utils/format';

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

usePageLoad(() => raw.value, async ({ pinned, signal }) => {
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
const waitingNote = computed(() => {
  const delta = history.value?.pendingDelta ?? 0n;
  return delta === 0n ? 'no change' : (delta > 0n ? '+' : '−') + formatAtoms(delta < 0n ? -delta : delta);
});

function formatAtoms(atoms: bigint): string {
  const whole = atoms / 1_000_000n;
  const frac = (atoms % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  const ticker = nativeTickerForHrp(decoded.value?.hrp || explorer.state.config.watchHrp);
  return whole.toString() + (frac ? '.' + frac : '') + ' ' + ticker;
}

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

const statusLabel = (event: AddressEvent) => event.status === 'confirmed' ? (event.height ? 'Block ' + event.height : 'Confirmed')
  : event.status === 'frozen' ? 'Waiting for a block · Frozen by Snowstorm' : 'Waiting for a block';
const columns = [
  { key: 'direction', label: 'Direction', width: '7rem' },
  { key: 'amount', label: 'Amount', numeric: true },
  { key: 'status', label: 'Status' },
  { key: 'txid', label: 'Transaction' },
];
const rows = computed(() => (history.value?.events ?? []).map((event, index) => ({
  key: event.txid + ':' + (event.inputIndex ?? event.outIdx) + ':' + event.direction + ':' + index,
  direction: event.direction,
  amount: event.amount,
  status: statusLabel(event),
  txid: event.txid,
})));
</script>

<template>
  <div class="explorer-page">
    <h2 class="explorer-page__title">Address</h2>
    <template v-if="decoded && history">
      <UiCard class="explorer-panel address-hero" bordered flat data-testid="address-hero">
        <div class="address-hero__main">
          <UiBadge class="address-hero__network" :label="networkLabel" rounded outline />
          <LotusAddressPill :value="decoded.address" kind="address" />
          <LotusCopyField v-if="outputForm" label="Shown on outputs as" :value="outputForm" monospace data-testid="output-form" />
          <div class="stat-grid">
            <StatTile label="Current balance">
              <LotusAmount :atoms="history.confirmedBalance" :max-decimals="6" />
            </StatTile>
            <StatTile v-if="history.pendingCount" label="Balance with waiting payments" :detail="waitingNote" data-testid="waiting-balance">
              <LotusAmount :atoms="history.confirmedBalance + history.pendingDelta" :max-decimals="6" />
            </StatTile>
            <StatTile label="Total received">
              <LotusAmount :atoms="history.totalReceived" :max-decimals="6" />
            </StatTile>
            <StatTile label="Unspent outputs" :value="history.utxoCount + (history.utxoCount === 1 ? ' UTXO' : ' UTXOs')" />
          </div>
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
        <LotusPaymentQr :size="184" :copy-value="decoded.address" copy-label="Copy address" caption="Scan to pay this address">
          <RecordMount :nodes="qr" />
        </LotusPaymentQr>
      </UiCard>
      <p v-if="history.truncated" class="explorer-muted">Showing the first 12 pages of branch history. Totals reflect loaded records only.</p>
      <UiCard class="explorer-panel" bordered flat>
        <h3 class="explorer-panel__title">Activity ({{ history.events.length }})</h3>
        <LotusTable :columns="columns" :rows="rows" row-key="key" empty-text="No confirmed or pending activity found for this address.">
          <template #cell-direction="{ row }">
            <UiBadge :label="row.direction === 'in' ? 'Received' : 'Sent'" :color="row.direction === 'in' ? 'positive' : 'negative'" rounded outline />
          </template>
          <template #cell-amount="{ row }">
            <LotusAmount :atoms="row.amount as bigint" :max-decimals="6" />
          </template>
          <template #cell-txid="{ row }">
            <NuxtLink :to="'/tx/' + row.txid" class="mono" :title="String(row.txid)">{{ shortHash(String(row.txid)) }}</NuxtLink>
          </template>
        </LotusTable>
      </UiCard>
    </template>
  </div>
</template>
