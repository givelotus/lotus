<script setup lang="ts">
import { computed, shallowRef } from 'vue';
import { useRoute } from 'vue-router';
import { findOutput, object, type ObjectValue } from '~~/src/client';
import { amount, outputBadges, waitingBadges } from '~~/src/records';
import type { Fact } from '~/components/FactList.vue';
import { useExplorer } from '~/composables/useExplorer';
import { usePageLoad } from '~/composables/usePageLoad';
import { ValidationError } from '~/utils/legacy-render';
import { grouped, outputFacts } from '~/utils/coin-facts';

const route = useRoute();
const txid = computed(() => String(route.params.txid ?? ''));
const outIdx = computed(() => String(route.params.outIdx ?? ''));
useHead(() => ({ title: 'Output ' + outIdx.value + ' · Lotus Explorer' }));
const output = shallowRef<ObjectValue | null>(null);
const explorer = useExplorer();

usePageLoad(() => txid.value + ':' + outIdx.value, async ({ pinned, client }) => {
  if (!/^[0-9a-f]{64}$/.test(txid.value) || !/^(?:0|[1-9][0-9]{0,9})$/.test(outIdx.value) || BigInt(outIdx.value) > 4294967295n) {
    throw new ValidationError('Enter the transaction ID, a colon, and the output number.');
  }
  output.value = await findOutput(pinned, client, txid.value, outIdx.value);
}, () => { output.value = null; });

const view = computed(() => {
  const record = output.value;
  if (!record) return null;
  const created = record.creation ? object(record.creation) : null;
  const { hashes, short } = outputFacts(record, explorer.addressFormat);
  const id = String(record.txid);
  const tiles: Fact[] = [
    { label: 'Amount', value: amount(record) },
    { label: 'Output', value: grouped(record.out_idx) },
    created ? { label: 'Created in block', value: grouped(created.height), to: '/block/' + String(created.block_id) } : { label: 'Created in block', value: 'None yet' },
    ...short,
  ];
  const branches = record.branches as string[];
  const facts: Fact[] = [
    { label: 'Transaction', value: id, to: '/tx/' + id, mono: true },
    ...hashes,
    // The address above encodes the root; here is the root itself.
    ...hashes.some(fact => fact.label === 'Address') ? [{ label: 'Branch root', value: branches[0]!, to: '/branches?root=' + branches[0], mono: true }] : [],
    ...created ? [{ label: 'Wire hash', value: String(created.txhash), mono: true }] : [],
  ];
  const waiting = record.tx_status === 'unconfirmed' || record.tx_status === 'frozen' ? waitingBadges(record.tx_status) : [];
  const api = created ? '/outputs/' + id + '/' + String(record.out_idx) : '/transactions/by-id/' + id + '/pending/outputs?cursor=' + String(record.out_idx);
  return { badges: [...waiting, ...outputBadges(record)], tiles, facts, api };
});
</script>

<template>
  <div class="explorer-page record-page">
    <h2 class="explorer-page__title">Output</h2>
    <template v-if="view">
      <UiCard class="explorer-panel explorer-hero" bordered flat data-testid="output-hero">
        <RecordMount class="badges" :nodes="view.badges" />
        <FactList :facts="view.tiles" layout="tiles" />
        <FactList :facts="view.facts" />
      </UiCard>
      <RawData :links="[['Output', view.api]]" />
    </template>
  </div>
</template>
