<script setup>
// Shown in a page that was open when a network opened. The page stays on the
// network it loaded on until the person reloads it here.
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { UiBanner, UiButton } from '@givelotus/ui';

defineProps({
  // The network that opened, and the one this page is on.
  opened: { type: Object, required: true },
  current: { type: Object, default: null },
  // Something is in progress that a reload would interrupt.
  locked: { type: Boolean, default: false },
});
defineEmits(['reload', 'stay']);
const title = network => (network.rpcNetwork === 'main' ? 'Lotus mainnet' : network.name);

// The wallet under this notice is sized to the viewport. It is told how much
// of the viewport the notice takes, so the two together still fit.
const banner = ref(null);
let sizes;
onMounted(() => {
  const element = banner.value?.$el;
  if (!element || typeof ResizeObserver !== 'function') return;
  sizes = new ResizeObserver(() => {
    document.documentElement.style.setProperty('--vase-notice-block', `${element.offsetHeight}px`);
  });
  sizes.observe(element);
});
onBeforeUnmount(() => {
  sizes?.disconnect();
  document.documentElement.style.removeProperty('--vase-notice-block');
});
</script>

<template>
  <UiBanner ref="banner" class="network-open-notice" tone="info" dense inline-actions data-testid="network-open-notice">
    {{ title(opened) }} is open. Reload to switch.
    <template #action>
      <UiButton label="Reload" size="sm" no-caps data-testid="network-open-reload" :disabled="locked" @click="$emit('reload')" />
      <UiButton v-if="current" :label="`Stay on ${title(current)}`" size="sm" flat no-caps data-testid="network-open-stay"
        :disabled="locked" @click="$emit('stay')" />
    </template>
  </UiBanner>
</template>
