<script setup lang="ts">
// Vue-native generic record view (the vanilla `render()`). Every value is
// rendered through text interpolation; chain data never reaches v-html.
import { computed } from 'vue';
import type { Json, ObjectValue } from '~~/src/client';
import { formatFieldLabel } from '~~/src/records';
import { jsonLinkPrefix } from '~/utils/legacy-render';
import { legacyToPath } from '~/utils/routes';

defineOptions({ name: 'JsonView' });

const props = withDefaults(defineProps<{ value: Json; fieldKey?: string; parent?: ObjectValue }>(), {
  fieldKey: '',
  parent: undefined,
});

const kind = computed(() => props.value === null ? 'null' : Array.isArray(props.value) ? 'array' : typeof props.value === 'object' ? 'object' : 'scalar');
const entries = computed(() => kind.value === 'object' ? Object.entries(props.value as ObjectValue) : []);
const text = computed(() => {
  if (props.fieldKey === 'reward_basis' && props.value === 'native_coinbase_payout') return 'Gross native coinbase payout (testnet reference)';
  if (props.fieldKey === 'reward_basis' && props.value === 'native_coinbase_payout_share') return 'Share of native coinbase payout';
  return String(props.value);
});
const href = computed(() => {
  const prefix = jsonLinkPrefix(props.fieldKey, props.parent);
  const value = props.value;
  if (!prefix || typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) return null;
  if (prefix === '/blocks/' && /^0{64}$/.test(value)) return null;
  return legacyToPath(prefix + value);
});
const mono = computed(() => props.fieldKey.includes('wire') || props.fieldKey.includes('hex'));
</script>

<template>
  <span v-if="kind === 'null'">Unknown / not applicable</span>
  <ol v-else-if="kind === 'array'" class="json-view__list">
    <li v-if="!(value as Json[]).length">No records on this page.</li>
    <li v-for="(item, index) in (value as Json[])" :key="index"><JsonView :value="item" /></li>
  </ol>
  <dl v-else-if="kind === 'object'" class="json-view__fields">
    <template v-for="[key, item] in entries" :key="key">
      <dt>{{ formatFieldLabel(key) }}</dt>
      <dd><JsonView :value="item" :field-key="key" :parent="(value as ObjectValue)" /></dd>
    </template>
  </dl>
  <NuxtLink v-else-if="href" :to="href" class="mono">{{ text }}</NuxtLink>
  <code v-else-if="mono">{{ text }}</code>
  <span v-else>{{ text }}</span>
</template>
