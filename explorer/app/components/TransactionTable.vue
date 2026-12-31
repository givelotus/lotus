<script setup lang="ts">
// A table of transactions that grows by a page at a time. A fee is read when its row is seen.
import { shallowRef, watch } from 'vue';
import type { Client, ObjectValue } from '~~/src/client';
import { appendTransactionRows, blockTransactions, fillFees } from '~~/src/records';

const props = defineProps<{
  items: readonly ObjectValue[];
  client: Client;
  /** Ends the reading of fees. */
  signal: AbortSignal;
  showBlockColumn?: boolean;
}>();
const table = shallowRef<HTMLElement>();
watch([() => props.items, () => props.signal], ([items, signal], [before, signalBefore]) => {
  const options = { showBlockColumn: props.showBlockColumn };
  if (table.value?.tagName === 'TABLE' && signal === signalBefore && before!.every((tx, i) => tx.txid === items[i]?.txid)) {
    appendTransactionRows(table.value, items.slice(before!.length), options);
  } else table.value = blockTransactions([...items], options);
  fillFees(table.value, props.client, signal);
}, { immediate: true });
</script>

<template>
  <RecordMount :nodes="table ? [table] : []" />
</template>
