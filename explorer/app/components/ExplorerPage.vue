<script setup lang="ts">
// The content area of every page: one width, then the title (with the page's own
// controls beside it), the network tabs or a link back below it, then the content.
defineProps<{ title?: string; tabs?: boolean }>();
</script>

<template>
  <div class="explorer-page">
    <div v-if="title" class="explorer-page__header">
      <h2 class="explorer-page__title">{{ title }}</h2>
      <slot name="controls" />
    </div>
    <NetworkTabs v-if="tabs" />
    <slot name="back" />
    <slot />
  </div>
</template>
