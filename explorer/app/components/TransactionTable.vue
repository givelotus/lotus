<script setup lang="ts">
// A table of transactions. When the list changes, a row that stays keeps its
// place and its fee, which is read when the row is seen.
import { shallowRef, watch } from 'vue';
import type { Client, ObjectValue } from '~~/src/client';
import { blockTransactions, fillFees, setTransactionRows } from '~~/src/records';

const props = defineProps<{
  items: readonly ObjectValue[];
  client: Client;
  /** Ends the reading of fees. */
  signal: AbortSignal;
  showBlockColumn?: boolean;
}>();
const table = shallowRef<HTMLElement>();
watch([() => props.items, () => props.signal], ([items, signal], [, signalBefore]) => {
  const options = { showBlockColumn: props.showBlockColumn };
  if (table.value?.tagName === 'TABLE' && signal === signalBefore) setTransactionRows(table.value, items, options);
  else table.value = blockTransactions(items, options);
  fillFees(table.value, props.client, signal);
}, { immediate: true });
</script>

<template>
  <RecordMount :nodes="table ? [table] : []" />
</template>
