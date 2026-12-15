<script setup lang="ts">
import { computed, shallowRef } from 'vue';
import { useRoute } from 'vue-router';
import { outputCard } from '~~/src/records';
import { usePageLoad } from '~/composables/usePageLoad';
import { ValidationError, loadSection, renderJson } from '~/utils/legacy-render';

const route = useRoute();
const txid = computed(() => String(route.params.txid ?? ''));
const index = computed(() => String(route.params.index ?? ''));
useHead(() => ({ title: 'Output ' + index.value + ' · Lotus Explorer' }));
const nodes = shallowRef<Node[]>([]);

usePageLoad(() => txid.value + ':' + index.value, async ({ pinned }) => {
  if (!/^[0-9a-f]{64}$/.test(txid.value) || !/^[0-9]{1,10}$/.test(index.value)) {
    throw new ValidationError('Enter the transaction ID, a colon, and the output number.');
  }
  const { element } = await loadSection(pinned, 'Output', '/outputs/' + txid.value + '/' + index.value, {
    presentation: data => [outputCard(data, renderJson(data))],
  });
  nodes.value = [element];
}, () => { nodes.value = []; });
</script>

<template>
  <div class="explorer-page">
    <h2 class="explorer-page__title">Historical output</h2>
    <UiButton :to="'/tx/' + txid" flat dense no-caps label="← Transaction" />
    <RecordMount :nodes="nodes" />
  </div>
</template>
