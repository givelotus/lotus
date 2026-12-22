<script setup lang="ts">
import { computed, shallowRef } from 'vue';
import { useRoute } from 'vue-router';
import { outputCard } from '~~/src/records';
import { usePageLoad } from '~/composables/usePageLoad';
import { ValidationError, loadSection, renderJson } from '~/utils/legacy-render';

const route = useRoute();
const txid = computed(() => String(route.params.txid ?? ''));
const outIdx = computed(() => String(route.params.outIdx ?? ''));
const validTxid = computed(() => /^[0-9a-f]{64}$/.test(txid.value));
useHead(() => ({ title: 'Output ' + outIdx.value + ' · Lotus Explorer' }));
const nodes = shallowRef<Node[]>([]);

usePageLoad(() => txid.value + ':' + outIdx.value, async ({ pinned }) => {
  if (!validTxid.value || !/^(?:0|[1-9][0-9]{0,9})$/.test(outIdx.value) || BigInt(outIdx.value) > 4294967295n) {
    throw new ValidationError('Enter the transaction ID, a colon, and the output number.');
  }
  const { element } = await loadSection(pinned, 'Output', '/outputs/' + txid.value + '/' + outIdx.value, {
    presentation: data => [outputCard(data, renderJson(data))],
  });
  nodes.value = [element];
}, () => { nodes.value = []; });
</script>

<template>
  <div class="explorer-page">
    <h2 class="explorer-page__title">Historical output</h2>
    <UiButton v-if="validTxid" :to="'/tx/' + txid" flat no-caps label="← Transaction" />
    <RecordMount :nodes="nodes" />
  </div>
</template>
