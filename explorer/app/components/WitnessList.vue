<script setup lang="ts">
// The public witnesses of one input: where each part is in the raw data.
import { onMounted, useTemplateRef } from 'vue';
import { object, type ObjectValue, type RecordView } from '~~/src/client';
import type { Fact } from '~/components/FactList.vue';
import { useRecordPages, withCursor } from '~/composables/useRecordPages';
import { grouped } from '~/utils/coin-facts';

const props = defineProps<{ view: RecordView; route: string }>();
const emit = defineEmits<{ error: [error: unknown] }>();
const pages = useRecordPages();
const fail = (error: unknown) => { if (!props.view.signal.aborted) emit('error', error); };

// The button that asked for this list is gone, so keyboard focus moves here.
const root = useTemplateRef('root');
onMounted(() => root.value!.focus());
onMounted(() => pages.start(cursor => props.view.get(withCursor(props.route, cursor)).then(env => env.data)).catch(fail));

const bytes = (ref: ObjectValue) => grouped(ref.length) + ' bytes from byte ' + grouped(ref.offset);
function part(label: string, table: ObjectValue): Fact[] {
  if (table.count === '0') return [];
  const inline = (table.inline ?? []) as (string | ObjectValue)[];
  return [{ label, value: grouped(table.count) + ' in ' + bytes(object(table.table_ref)) },
    ...inline.map((entry, i): Fact => typeof entry === 'string' ? { label: label + ' ' + i, value: entry, mono: true } : { label: label + ' ' + i, value: bytes(entry) })];
}
const facts = (witness: ObjectValue): Fact[] => [
  { label: 'Script', value: bytes(object(witness.script)) },
  ...part('Arguments', object(witness.arguments)),
  ...part('Siblings', object(witness.siblings)),
];
</script>

<template>
  <div ref="root" class="witnesses" role="status" tabindex="-1">
    <FactList v-for="witness in pages.items.value" :key="String(witness.witness_index)" :facts="facts(witness)" layout="line" :aria-label="'Witness ' + witness.witness_index" />
    <MoreButton :pages="pages" @error="fail" />
  </div>
</template>
