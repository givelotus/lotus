<script setup lang="ts">
import { computed, onMounted, shallowRef, watch } from 'vue';
import { ApiError, PinnedView, hash, object, type Client, type Json } from '~~/src/client';
import { networkFigures } from '~~/src/mining-cost';
import MiningCostForm, { type NetworkAtBlock } from '~/components/MiningCostForm.vue';
import { useExplorer } from '~/composables/useExplorer';
import { useLiveFeed } from '~/composables/useLiveFeed';
import { usePageLoad } from '~/composables/usePageLoad';

useHead({ title: 'Mining cost · Lotus Explorer' });
const explorer = useExplorer();
const network = shallowRef<NetworkAtBlock | null>(null);
/** The block `network` was read at. */
let blockId: string | undefined;

async function read(client: Client, signal: AbortSignal) {
  // The same figures as the rest of the site: /stats has the last day's hashrate.
  const pinned = new PinnedView(client, signal);
  const [stats, latest] = await Promise.all([new PinnedView(client, signal).get('/stats'), pinned.get('/blocks?page_size=1')]);
  const block = (latest.data.items as Json[]).map(object)[0];
  if (!block) return;
  const id = hash(block.block_id);
  // /stats can still answer for the block before. Then nothing changes yet.
  if (stats.snapshot.tip !== id) return;
  const tip = await pinned.get('/blocks/' + id);
  const figures = networkFigures(Number(object(tip.data.header).bits), String(stats.data.hashrate_hs), String(object(stats.data.rewards).miner_atoms));
  signal.throwIfAborted();
  if (!figures) return;
  network.value = { ...figures, height: String(block.height) };
  blockId = id;
}

const load = usePageLoad(() => 'mining', async ({ client, signal }) => {
  try {
    await read(client, signal);
  } catch (failure) {
    signal.throwIfAborted();
    if (failure instanceof ApiError && failure.status === 409) throw failure;
  }
});

const feed = useLiveFeed();
const connected = computed(() => feed.status.value === 'connected');
let refreshing: AbortController | undefined;
// The server repeats its state every 12 seconds. So this also catches a block
// that came while the stream was down, and tries again when a read failed or
// found /stats and the newest block apart.
watch(() => feed.snapshot.value?.server_time_ms, async () => {
  const announced = feed.snapshot.value?.block_id;
  if (!announced || announced === blockId || refreshing || load.loading.value) return;
  const own = refreshing = new AbortController();
  await read(explorer.requireClient(), own.signal).catch(() => { /* The last figures stay. */ });
  if (refreshing === own) refreshing = undefined;
});
function stop() {
  feed.disconnectStream();
  refreshing?.abort();
  refreshing = undefined;
}
onMounted(() => watch(load.current, here => here ? feed.connectStream() : stop(), { immediate: true, flush: 'sync' }));

await load.settled;
</script>

<template>
  <div class="explorer-page">
    <h2 class="explorer-page__title">Mining cost</h2>
    <UiCard class="explorer-panel" bordered flat>
      <MiningCostForm :network="network" :connected="connected" />
    </UiCard>
  </div>
</template>
