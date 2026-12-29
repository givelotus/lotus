<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import { useRoute } from 'vue-router';
import { findOutput } from '~~/src/client';
import { node, outputCard } from '~~/src/records';
import { outputAddress } from '~~/src/address-watches';
import { nativeHrp } from '~~/src/network-base';
import { useExplorer } from '~/composables/useExplorer';
import { usePageLoad } from '~/composables/usePageLoad';
import { ValidationError, renderJson } from '~/utils/legacy-render';

const route = useRoute();
const txid = computed(() => String(route.params.txid ?? ''));
const outIdx = computed(() => String(route.params.outIdx ?? ''));
const validTxid = computed(() => /^[0-9a-f]{64}$/.test(txid.value));
useHead(() => ({ title: 'Output ' + outIdx.value + ' · Lotus Explorer' }));
const nodes = shallowRef<Node[]>([]);
const explorer = useExplorer();
const address = ref<string | null>(null);

usePageLoad(() => txid.value + ':' + outIdx.value, async ({ pinned, client }) => {
  if (!validTxid.value || !/^(?:0|[1-9][0-9]{0,9})$/.test(outIdx.value) || BigInt(outIdx.value) > 4294967295n) {
    throw new ValidationError('Enter the transaction ID, a colon, and the output number.');
  }
  const output = await findOutput(pinned, client, txid.value, outIdx.value);
  const section = node('section');
  section.append(node('h3', 'Output'), outputCard(output, renderJson(output)));
  address.value = outputAddress(output, explorer.state.config.watchHrp || nativeHrp(), explorer.state.config.hashOrder);
  nodes.value = [section];
}, () => { nodes.value = []; address.value = null; });
</script>

<template>
  <div class="explorer-page">
    <h2 class="explorer-page__title">Output</h2>
    <UiButton v-if="validTxid" :to="'/tx/' + txid" flat no-caps label="← Transaction" />
    <FactList v-if="address" :facts="[{ label: 'Address', value: address, to: '/address/' + address }]" />
    <RecordMount :nodes="nodes" />
  </div>
</template>
