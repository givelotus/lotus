<script setup lang="ts">
// One input or output of a transaction, in as few lines as its facts need:
// what it is and how much, then its hashes at full width.
import { computed } from 'vue';
import type { ObjectValue } from '~~/src/client';
import { amount, inputAmount, inputBadges, outputBadges } from '~~/src/records';
import type { Fact } from '~/components/FactList.vue';
import { inputFacts, outputFacts } from '~/utils/coin-facts';
import { useExplorer } from '~/composables/useExplorer';

const props = defineProps<{
  record: ObjectValue;
  input?: boolean;
  /** Height of the block an input's transaction is in. */
  blockHeight?: string;
  /** Names an output by its transaction, for lists across transactions. */
  standalone?: boolean;
  /** A branch root or token ID the page shows above. */
  omit?: string;
  extraHashes?: readonly Fact[];
  extraShort?: readonly Fact[];
}>();
const explorer = useExplorer();
const badges = computed(() => props.input ? inputBadges(props.record, props.blockHeight) : outputBadges(props.record, props.standalone ? 'list' : 'transaction'));
const value = computed(() => props.input ? inputAmount(props.record) : amount(props.record));
const index = computed(() => String(props.input ? props.record.input_index : props.record.out_idx));
const route = computed(() => '/output/' + String(props.record.txid) + '/' + index.value);
const facts = computed(() => {
  const format = explorer.addressFormat;
  const { hashes, short } = props.input ? inputFacts(props.record, format, props.blockHeight) : outputFacts(props.record, format, props.omit);
  const self: Fact[] = props.standalone ? [{ label: 'Output', value: String(props.record.txid) + ':' + index.value, to: route.value, mono: true }] : [];
  return { hashes: [...self, ...hashes, ...props.extraHashes ?? []], short: [...props.extraShort ?? [], ...short] };
});
</script>

<template>
  <li class="coin" :data-coin="(input ? 'input-' : 'output-') + index">
    <div class="coin__head">
      <template v-if="!standalone">
        <span v-if="input" class="coin__index"><span class="visually-hidden">Input </span>{{ index }}</span>
        <NuxtLink v-else :to="route" class="coin__index"><span class="visually-hidden">Output </span>{{ index }}</NuxtLink>
      </template>
      <RecordMount v-if="badges.length" class="badges" :nodes="badges" />
      <FactList v-if="facts.short.length" :facts="facts.short" layout="line" />
      <slot name="action" />
      <strong v-if="value" class="coin__amount lotus-tabular">{{ value }}</strong>
    </div>
    <FactList v-if="facts.hashes.length" :facts="facts.hashes" layout="rows" />
    <slot />
  </li>
</template>
