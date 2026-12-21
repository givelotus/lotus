<script setup>
// Shown in a page that was open when a network opened. The page stays on the
// network it loaded on until the person reloads it here.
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
</script>

<template>
  <UiBanner class="network-open-notice" tone="info" dense inline-actions data-testid="network-open-notice">
    {{ title(opened) }} is open. Reload to switch.
    <template #action>
      <UiButton label="Reload" size="sm" no-caps data-testid="network-open-reload" :disabled="locked" @click="$emit('reload')" />
      <UiButton v-if="current" :label="`Stay on ${title(current)}`" size="sm" flat no-caps data-testid="network-open-stay"
        :disabled="locked" @click="$emit('stay')" />
    </template>
  </UiBanner>
</template>
