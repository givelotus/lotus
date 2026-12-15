<script setup lang="ts">
defineProps<{ label: string; value?: string; detail?: string }>();
</script>

<template>
  <UiCard class="stat-tile" bordered flat>
    <span class="stat-tile__label">{{ label }}</span>
    <strong class="stat-tile__value lotus-tabular"><slot>{{ value ?? '—' }}</slot></strong>
    <span v-if="detail" class="stat-tile__detail">{{ detail }}</span>
  </UiCard>
</template>
