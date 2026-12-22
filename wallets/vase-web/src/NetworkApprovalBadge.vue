<script setup>
import { computed } from 'vue';
import { getNetworkBadge } from './network-routing.js';

const props = defineProps({
  network: { type: String, default: '' },
  caip2: { type: String, default: '' },
  badge: { type: Object, default: null },
});

const resolvedBadge = computed(() => (
  props.badge
  || getNetworkBadge(props.network)
  || getNetworkBadge(props.caip2)
  || null
));
</script>

<template>
  <div
    v-if="resolvedBadge"
    class="network-approval-badge"
    :class="`network-approval-badge--${resolvedBadge.tone}`"
    :data-network="resolvedBadge.id"
    data-testid="approval-network-badge"
    role="status"
    :aria-label="`Network: ${resolvedBadge.label}`"
  >
    <span class="network-approval-badge-dot" aria-hidden="true" />
    <span class="network-approval-badge-label">{{ resolvedBadge.label }}</span>
  </div>
</template>

<style scoped>
.network-approval-badge {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  width: fit-content;
  max-width: 100%;
  padding: 0.28rem 0.68rem;
  border-radius: 999px;
  font-size: 0.74rem;
  font-weight: 700;
  letter-spacing: 0.03em;
  line-height: 1.25;
  border: 1px solid transparent;
}

.network-approval-badge-dot {
  width: 0.5rem;
  height: 0.5rem;
  border-radius: 999px;
  flex-shrink: 0;
}

/* Mainnet: unmistakable emerald/gold real-funds treatment */
.network-approval-badge--mainnet {
  background: linear-gradient(90deg, rgba(16, 185, 129, 0.22), rgba(245, 197, 66, 0.2));
  border-color: rgba(16, 185, 129, 0.6);
  color: #6ee7b7;
}

.network-approval-badge--mainnet .network-approval-badge-dot {
  background: #10b981;
  box-shadow: 0 0 0 2px rgba(245, 197, 66, 0.45);
}

/* Testnet: unmistakable amber play-money warning treatment */
.network-approval-badge--testnet {
  background: rgba(245, 158, 11, 0.18);
  border-color: rgba(245, 158, 11, 0.6);
  color: #fcd34d;
}

.network-approval-badge--testnet .network-approval-badge-dot {
  background: #f59e0b;
  box-shadow: 0 0 0 2px rgba(245, 158, 11, 0.35);
}

/* Regtest: local dev treatment */
.network-approval-badge--regtest {
  background: rgba(148, 163, 184, 0.18);
  border-color: rgba(148, 163, 184, 0.5);
  color: #cbd5e1;
}

.network-approval-badge--regtest .network-approval-badge-dot {
  background: #94a3b8;
}
</style>
