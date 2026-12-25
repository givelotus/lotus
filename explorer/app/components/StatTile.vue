<script setup lang="ts">
// `to` links the value and `detailTo` the detail line, for example a metric's
// chart and the block it was read from.
defineProps<{ label: string; value?: string; detail?: string; to?: string; detailTo?: string }>();
</script>

<template>
  <UiCard class="stat-tile" bordered flat>
    <span class="stat-tile__label">{{ label }}</span>
    <strong class="stat-tile__value lotus-tabular">
      <NuxtLink v-if="to" :to="to" class="stat-tile__link"><slot>{{ value ?? '—' }}</slot></NuxtLink>
      <slot v-else>{{ value ?? '—' }}</slot>
    </strong>
    <NuxtLink v-if="detailTo && detail" :to="detailTo" class="stat-tile__detail stat-tile__link">{{ detail }}</NuxtLink>
    <span v-else class="stat-tile__detail">{{ detail || '\u00a0' }}</span>
  </UiCard>
</template>
