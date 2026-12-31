<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import type { Fact } from '~/components/FactList.vue';
import { estimateMiningCost, exampleMiner, networkPayout, type MiningInputs, type NetworkFigures } from '~~/src/mining-cost';
import { nativeTicker } from '~~/src/network-base';
import { grouped } from '~/utils/coin-facts';

type Key = keyof MiningInputs;
export type NetworkAtBlock = NetworkFigures & { height: string };
/** `connected`: the next block brings new figures. */
const props = defineProps<{ network: NetworkAtBlock | null; connected: boolean }>();

const ticker = nativeTicker();
const fields: { key: Key; label: string; live?: boolean }[] = [
  { key: 'wallWatts', label: 'Miner’s power use (W)' },
  { key: 'minerGigahashes', label: 'Miner hashrate (GH/s)' },
  { key: 'networkGigahashes', label: 'Network hashrate (GH/s)', live: true },
  { key: 'networkPayoutPerHour', label: `Paid to all miners (${ticker} per hour)`, live: true },
  { key: 'electricityDollarsPerKwh', label: 'Electricity price (USD per kWh)' },
];

/** The reader's own numbers. NaN: not a number. */
const typed = reactive<Partial<Record<Key, { text: string; number: number }>>>({});
/** The field with the cursor in it: a new block does not move its digits. */
const held = ref<{ key: Key; text: string; height?: string } | null>(null);

/** Read out to a screen reader: the results once the reader pauses, never for a new block. */
const announced = ref('');
let pause: ReturnType<typeof setTimeout> | undefined;
watch(() => props.network, () => { announced.value = ''; });
onBeforeUnmount(() => clearTimeout(pause));

const ready = (value: number | undefined) => value !== undefined && Number.isFinite(value) ? String(value) : '';
function value(key: Key): number {
  if (typed[key]) return typed[key].number;
  if (held.value?.key === key && held.value.text) return Number(held.value.text);
  return filledIn(key);
}
function filledIn(key: Key): number {
  if (key !== 'networkGigahashes' && key !== 'networkPayoutPerHour') return exampleMiner[key];
  if (!props.network) return NaN;
  return key === 'networkGigahashes' ? props.network.networkGigahashes : networkPayout(value('networkGigahashes'), props.network);
}
const text = (key: Key) => held.value?.key === key ? held.value.text : typed[key]?.text ?? ready(filledIn(key));

function hint(key: Key): string {
  if (typed[key]) return 'Your number. Empty it for the live one.';
  if (key === 'networkPayoutPerHour' && typed.networkGigahashes) return 'From your network hashrate';
  const height = (held.value?.key === key && held.value.height) || props.network?.height;
  if (!height) return 'No live number right now';
  return (props.connected ? 'Live · block ' : 'Block ') + grouped(height);
}

function onInput(key: Key, live: boolean | undefined, event: Event) {
  const { value: raw, valueAsNumber, validity } = event.target as HTMLInputElement;
  if (held.value) held.value.text = raw;
  // The browser also reports text it can't read, like "1e", as empty.
  if (live && !raw && !validity.badInput) delete typed[key];
  else typed[key] = { text: raw, number: valueAsNumber };
  announced.value = '';
  clearTimeout(pause);
  pause = setTimeout(() => {
    announced.value = 'facts' in estimate.value ? estimate.value.facts.map(({ label, value: figure }) => label + ': ' + figure).join('. ') : estimate.value.error;
  }, 1000);
}

const estimate = computed<{ facts: Fact[] } | { error: string }>(() => {
  try {
    const cost = estimateMiningCost(Object.fromEntries(fields.map(({ key }) => [key, value(key)])) as Record<Key, number>);
    const number = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 6 });
    const dollars = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumSignificantDigits: 6 });
    return { facts: [
      { label: 'Expected mining earnings', value: number.format(cost.expectedXpiPerHour) + ` ${ticker} per hour` },
      { label: `Energy per ${ticker}`, value: number.format(cost.kwhPerXpi) + ' kWh (AVU)' },
      { label: `Electricity cost per ${ticker}`, value: dollars.format(cost.dollarsPerXpi) },
    ] };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
});
</script>

<template>
  <form class="mining-cost" @submit.prevent>
    <h3 class="explorer-panel__title">Electricity cost per {{ ticker }}</h3>
    <div class="mining-cost__fields">
      <!-- The native event: UiInput's own turns "1." into "1" while it is typed. -->
      <UiInput
        v-for="field in fields"
        :key="field.key"
        :label="field.label"
        :name="field.key"
        type="number"
        min="0"
        step="any"
        :model-value="text(field.key)"
        :placeholder="field.live ? ready(filledIn(field.key)) : undefined"
        :hint="field.live ? hint(field.key) : undefined"
        @focus="held = { key: field.key, text: text(field.key), height: network?.height }"
        @blur="held = null"
        @input="onInput(field.key, field.live, $event)"
      />
    </div>
    <FactList v-if="'facts' in estimate" class="mining-cost__result" :facts="estimate.facts" layout="tiles" />
    <p v-else class="mining-cost__result">{{ estimate.error }}</p>
    <p class="visually-hidden" role="status">{{ announced }}</p>
    <p class="explorer-muted">
      Filled in for an example miner, the network’s hashrate over the last day, today’s difficulty and the
      <a href="https://www.eia.gov/electricity/monthly/epm_table_grapher.php?t=table_5_06_a">average U.S. home electricity price (EIA, September 2026)</a>.
    </p>
  </form>
</template>
