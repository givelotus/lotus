<script setup lang="ts">
// Label/value list for record pages. `grid` lays facts out as tiles (the top
// of a page); otherwise one row per fact (the folded details). Values are
// text-interpolated; `mono` values get a copy control.
export interface Fact {
  label: string;
  value: string;
  /** Second line, e.g. the relative age under a date. */
  detail?: string;
  /** Exact form of a formatted value, shown on hover. */
  title?: string;
  to?: string;
  mono?: boolean;
}
defineProps<{ facts: readonly Fact[]; grid?: boolean }>();
</script>

<template>
  <dl :class="grid ? 'fact-grid' : 'fact-rows'">
    <div v-for="fact in facts" :key="fact.label" class="fact">
      <dt>{{ fact.label }}</dt>
      <dd>
        <LotusCopyField v-if="fact.mono" :value="fact.value" monospace />
        <template v-else>
          <NuxtLink v-if="fact.to" :to="fact.to" :title="fact.title">{{ fact.value }}</NuxtLink>
          <span v-else :title="fact.title" class="lotus-tabular">{{ fact.value }}</span>
          <span v-if="fact.detail" class="fact__detail">{{ fact.detail }}</span>
        </template>
      </dd>
    </div>
  </dl>
</template>
