<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import { useRoute } from 'vue-router';
import { hash, object, type ObjectValue, type RecordView } from '~~/src/client';
import type { Fact } from '~/components/FactList.vue';
import { usePageLoad } from '~/composables/usePageLoad';
import { useRecordPages, withCursor } from '~/composables/useRecordPages';
import { ValidationError } from '~/utils/legacy-render';
import { grouped } from '~/utils/coin-facts';

const route = useRoute();
const id = computed(() => String(route.params.id ?? ''));
useHead(() => ({ title: 'Token ' + id.value.slice(0, 12) + '… · Lotus Explorer' }));
const token = shallowRef<ObjectValue | null>(null);
const events = useRecordPages(), outputs = useRecordPages();
const unspentOnly = ref(false);
let view: RecordView;

const outputsRoute = computed(() => '/assets/' + id.value + '/outputs?view=' + (unspentOnly.value ? 'unspent' : 'history'));
const startOutputs = () => {
  const api = outputsRoute.value;
  return outputs.start(cursor => view.get(withCursor(api, cursor)).then(env => env.data));
};
const load = usePageLoad(() => id.value, async ({ pinned }) => {
  if (!/^[0-9a-f]{64}$/.test(id.value)) throw new ValidationError('Enter the 64-character token ID.');
  view = pinned;
  const { data } = await pinned.get('/assets/' + id.value);
  await Promise.all([
    events.start(cursor => pinned.get(withCursor('/assets/' + hash(data.token_id) + '/events', cursor)).then(env => env.data)),
    startOutputs(),
  ]);
  token.value = data;
}, () => { token.value = null; });
const paging = (error: unknown) => load.reportSecondary(error);
watch(unspentOnly, () => { if (token.value) startOutputs().catch(paging); });

const place = (at: ObjectValue): Fact => ({ label: 'Block', value: grouped(at.height), to: '/block/' + String(at.block_id) });
const facts = computed<Fact[]>(() => {
  const t = token.value;
  if (!t) return [];
  return [{ ...place(object(t.first_seen)), label: 'First seen in block' }, { label: 'Events', value: grouped(t.event_count) }, { label: 'Outputs', value: grouped(t.output_count) }];
});
const ids = computed<Fact[]>(() => {
  const first = String(object(token.value!.first_seen).txid);
  return [{ label: 'Token ID', value: id.value, mono: true }, { label: 'First seen in transaction', value: first, to: '/tx/' + first, mono: true }];
});
const AMOUNTS = [['minted_units', 'Minted'], ['spent_units', 'Spent'], ['output_units', 'Paid out'], ['explicit_burn_units', 'Burned'], ['implicit_burn_units', 'Lost, not paid out']] as const;
const eventFacts = (event: ObjectValue): Fact[] => [
  place(object(event.location)),
  ...AMOUNTS.filter(([key]) => event[key] !== '0').map(([key, label]) => ({ label, value: grouped(event[key]) })),
  ...event.has_mint_input === true && event.minted_units === '0' ? [{ label: 'Mint input', value: 'Yes' }] : [],
];
const eventTx = (event: ObjectValue): Fact => {
  const txid = String(object(event.location).txid);
  return { label: 'Transaction', value: txid, to: '/tx/' + txid, mono: true };
};
const createdIn = (output: ObjectValue): Fact[] => [place(object(output.creation))];
const rawLinks = computed(() => [['Token', '/assets/' + id.value], ['Events', '/assets/' + id.value + '/events'], ['Outputs', outputsRoute.value]] as const);
</script>

<template>
  <div class="explorer-page record-page">
    <h2 class="explorer-page__title">Native token</h2>
    <template v-if="token">
      <UiCard class="explorer-panel explorer-hero" bordered flat data-testid="token-hero">
        <FactList :facts="facts" layout="tiles" />
        <FactList :facts="ids" />
        <p class="explorer-muted">Amounts are whole units. The name, decimals, issuer, mint limit and supply are not known, and the first use seen here does not prove who issued the token.</p>
      </UiCard>
      <UiCard class="explorer-panel" bordered flat data-testid="token-events">
        <h3 class="explorer-panel__title">Events</h3>
        <ul class="record-list">
          <li v-for="event in events.items.value" :key="String(object(event.location).txid)" class="coin">
            <FactList :facts="eventFacts(event)" layout="line" />
            <FactList :facts="[eventTx(event)]" layout="rows" />
          </li>
        </ul>
        <MoreButton :pages="events" @error="paging" />
      </UiCard>
      <UiCard class="explorer-panel" bordered flat data-testid="token-outputs">
        <div class="explorer-hero__top">
          <h3 class="explorer-panel__title">Outputs</h3>
          <UiCheckbox v-model="unspentOnly" label="Unspent only" />
        </div>
        <ul class="record-list">
          <CoinCard v-for="output in outputs.items.value" :key="output.txid + ':' + output.out_idx" :record="output" standalone :omit="id" :extra-short="createdIn(output)" />
        </ul>
        <p v-if="!outputs.items.value.length" class="explorer-muted">{{ unspentOnly ? 'No unspent outputs.' : 'No outputs.' }}</p>
        <MoreButton :pages="outputs" @error="paging" />
      </UiCard>
      <RawData :links="rawLinks" />
    </template>
  </div>
</template>
