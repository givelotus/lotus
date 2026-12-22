<script setup>
defineProps({
  address: { type: String, required: true },
  leadingChars: { type: Number, default: 6 },
  trailingChars: { type: Number, default: 8 },
});
</script>

<template>
  <code v-if="address.length > leadingChars + trailingChars" class="compact-address" :title="address"><span class="address-start">{{ address.slice(0, leadingChars) }}</span><span class="address-middle">{{ address.slice(leadingChars, -trailingChars) }}</span><span class="address-end">{{ address.slice(-trailingChars) }}</span></code>
  <code v-else class="compact-address" :title="address">{{ address }}</code>
</template>

<style scoped>
.compact-address {
  display: flex;
  direction: ltr;
  inline-size: 100%;
  min-inline-size: 0;
  max-inline-size: 100%;
  overflow: hidden;
  white-space: nowrap;
  -webkit-user-select: all;
  user-select: all;
  cursor: pointer;
  font: 0.8rem/1.6 ui-monospace, monospace;
}
.address-middle {
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.address-start,
.address-end {
  flex-shrink: 0;
}
</style>
