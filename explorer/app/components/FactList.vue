<script setup lang="ts">
// Label/value list for record pages. Values are text-interpolated; `mono`
// values show in full with a copy button.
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
/**
 * `tiles`: the top of a page, label over value. `line`: a run of short facts.
 * `rows`: one per line, labels aligned. Otherwise a grid as wide as the page.
 */
defineProps<{ facts: readonly Fact[]; layout?: 'tiles' | 'line' | 'rows' }>();
</script>

<template>
  <dl :class="'facts facts--' + (layout ?? 'grid')">
    <div v-for="fact in facts" :key="fact.label" class="fact" :class="{ 'fact--mono': fact.mono }">
      <dt>{{ fact.label }}</dt>
      <dd>
        <HashValue v-if="fact.mono" :value="fact.value" :label="fact.label" :to="fact.to" />
        <template v-else>
          <NuxtLink v-if="fact.to" :to="fact.to" :title="fact.title">{{ fact.value }}</NuxtLink>
          <span v-else :title="fact.title" class="lotus-tabular">{{ fact.value }}</span>
          <span v-if="fact.detail" class="fact__detail">{{ fact.detail }}</span>
        </template>
      </dd>
    </div>
  </dl>
</template>
