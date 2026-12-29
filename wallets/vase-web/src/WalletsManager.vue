<template>
  <section class="wallets-manager" data-testid="wallets-manager">
    <div class="wallets-summary-card">
      <div class="wallets-summary-top">
        <div>
          <span class="wallets-eyebrow">Combined balance ({{ wallets.length }} {{ wallets.length === 1 ? 'wallet' : 'wallets' }})</span>
          <strong class="wallets-total-amount" data-testid="wallets-combined-balance">
            {{ loading ? 'Syncing…' : formatXpi(combinedBalance.spendable) }}
          </strong>
          <p v-if="combinedBalance.immature > 0n" class="small muted wallets-immature-note">
            + {{ formatXpi(combinedBalance.immature) }} maturing
          </p>
        </div>
        <button
          type="button"
          class="secondary wallets-refresh-btn"
          :disabled="loading || busy"
          @click="$emit('refresh')"
        >
          {{ loading ? 'Refreshing…' : 'Refresh all' }}
        </button>
      </div>

      <div class="wallets-toggle-row">
        <UiSwitch
          :model-value="mergedView"
          :disabled="wallets.length < 2 || busy"
          label="Merged wallet view"
          description="Show combined balance and merged history across all wallets, and spend across multiple wallets in one transaction."
          data-testid="merged-wallet-toggle"
          @update:model-value="$emit('update:mergedView', $event)"
        />
      </div>

      <div v-if="defaultReceiveSummary" class="wallets-receive-banner" data-testid="default-receive-banner">
        <span class="wallets-receive-label">Default receive wallet:</span>
        <strong>{{ defaultReceiveSummary.label }}</strong>
        <span v-if="defaultReceiveSummary.shortAddress" class="small muted">{{ defaultReceiveSummary.shortAddress }}</span>
      </div>
    </div>

    <p v-if="statusMessage" class="wallets-status" role="status">{{ statusMessage }}</p>
    <p v-if="errorMessage" class="error small" role="alert">{{ errorMessage }}</p>

    <div v-if="!canManage" class="wallets-empty-card">
      <p class="small muted">Sign in to your Lotus account under Account &amp; Security to view balances across all your cloud wallets, enable Merged wallet view, or choose a default receive wallet.</p>
      <button type="button" class="secondary" @click="$emit('open-account')">Open Account &amp; Security</button>
    </div>

    <div v-else class="wallets-list-card">
      <div class="wallets-list-header">
        <h3>Wallets on this Lotus account</h3>
        <button type="button" class="secondary wallets-manage-link" @click="$emit('open-account')">
          Create or rename wallet
        </button>
      </div>

      <p v-if="!wallets.length" class="small muted">No cloud wallets found on this network yet.</p>

      <ul v-else class="wallets-rows">
        <li
          v-for="item in wallets"
          :key="item.walletId"
          class="wallet-row"
          :class="{ 'is-active': item.isActive, 'is-receive': item.isDefaultReceive }"
          data-testid="wallets-manager-row"
        >
          <div class="wallet-row-main">
            <div class="wallet-row-heading">
              <strong class="wallet-row-name" :title="item.defaultAddress || item.walletId">{{ item.label }}</strong>
              <span v-if="item.isActive" class="wallet-pill is-active">Active</span>
              <span v-if="item.isDefaultReceive" class="wallet-pill is-receive" data-testid="wallet-default-receive-badge">Default receive</span>
            </div>
            <p class="small muted wallet-row-sub" :title="item.defaultAddress || item.walletId">
              {{ item.shortAddress || item.walletId.slice(0, 8) }} · rev {{ item.revision }}
              <template v-if="item.paymentCode"> · Pay code</template>
            </p>
          </div>

          <div class="wallet-row-balance">
            <strong v-if="item.loading" class="small muted">Syncing…</strong>
            <strong v-else-if="item.error" class="small muted">Unavailable</strong>
            <template v-else>
              <strong>{{ formatXpi(item.spendable) }}</strong>
              <span v-if="item.immature > 0n" class="small muted">+ {{ formatXpi(item.immature) }} maturing</span>
            </template>
          </div>

          <div class="wallet-row-actions">
            <button
              v-if="!item.isDefaultReceive"
              type="button"
              class="secondary"
              data-testid="wallet-set-default-receive"
              :disabled="busy"
              @click="$emit('set-default-receive', item.walletId)"
            >
              Set as default receive
            </button>
            <button
              v-if="!item.isActive"
              type="button"
              class="secondary"
              data-testid="wallet-switch-btn"
              :disabled="busy"
              @click="$emit('switch-wallet', item.backup)"
            >
              Switch
            </button>
            <button
              v-if="!item.isDefaultReceive && !item.loading && !item.error && item.spendable > 0n"
              type="button"
              class="secondary"
              data-testid="wallet-consolidate-btn"
              :disabled="busy || consolidatingId === item.walletId"
              @click="$emit('consolidate-wallet', item.walletId)"
            >
              {{ consolidatingId === item.walletId ? 'Consolidating…' : 'Sweep to default' }}
            </button>
          </div>
        </li>
      </ul>
    </div>
  </section>
</template>

<script setup>
import { computed } from 'vue';
import { UiSwitch } from '@givelotus/ui';

const props = defineProps({
  wallets: { type: Array, default: () => [] },
  combinedBalance: {
    type: Object,
    default: () => ({ spendable: 0n, immature: 0n, total: 0n }),
  },
  mergedView: { type: Boolean, default: false },
  canManage: { type: Boolean, default: false },
  loading: { type: Boolean, default: false },
  busy: { type: Boolean, default: false },
  consolidatingId: { type: String, default: '' },
  statusMessage: { type: String, default: '' },
  errorMessage: { type: String, default: '' },
  formatXpi: { type: Function, required: true },
});

defineEmits([
  'update:mergedView',
  'set-default-receive',
  'switch-wallet',
  'consolidate-wallet',
  'refresh',
  'open-account',
]);

const defaultReceiveSummary = computed(() =>
  props.wallets.find((item) => item.isDefaultReceive)
  || props.wallets.find((item) => item.isActive)
  || null,
);
</script>

<style scoped>
.wallets-manager {
  display: grid;
  gap: 1rem;
}

.wallets-summary-card,
.wallets-list-card,
.wallets-empty-card {
  border: 1px solid var(--border, rgba(255, 255, 255, 0.1));
  border-radius: 14px;
  background: var(--surface, rgba(255, 255, 255, 0.03));
  padding: 1rem 1.1rem;
  display: grid;
  gap: 0.9rem;
}

.wallets-summary-top {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 0.75rem;
  flex-wrap: wrap;
}

.wallets-eyebrow {
  display: block;
  font-size: 0.75rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted, #94a3b8);
}

.wallets-total-amount {
  display: block;
  font-size: 1.65rem;
  line-height: 1.2;
  margin-top: 0.2rem;
}

.wallets-immature-note {
  margin: 0.25rem 0 0;
}

.wallets-toggle-row {
  padding-top: 0.75rem;
  border-top: 1px solid var(--border, rgba(255, 255, 255, 0.08));
}

.wallets-receive-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.45rem;
  padding: 0.6rem 0.75rem;
  border-radius: 10px;
  background: rgba(232, 93, 153, 0.08);
  border: 1px solid rgba(232, 93, 153, 0.22);
  font-size: 0.85rem;
}

.wallets-receive-label {
  color: var(--muted, #94a3b8);
}

.wallets-status {
  margin: 0;
  padding: 0.6rem 0.8rem;
  border-radius: 10px;
  background: rgba(52, 211, 153, 0.12);
  border: 1px solid rgba(52, 211, 153, 0.3);
  color: #6ee7b7;
  font-size: 0.85rem;
}

.wallets-list-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.75rem;
  flex-wrap: wrap;
}

.wallets-list-header h3 {
  margin: 0;
  font-size: 1rem;
}

.wallets-rows {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 0.7rem;
}

.wallet-row {
  border: 1px solid var(--border, rgba(255, 255, 255, 0.08));
  border-radius: 12px;
  padding: 0.8rem 0.9rem;
  display: grid;
  gap: 0.6rem;
}

.wallet-row.is-active {
  border-color: rgba(52, 211, 153, 0.35);
  background: rgba(52, 211, 153, 0.05);
}

.wallet-row-heading {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  flex-wrap: wrap;
}

.wallet-row-name {
  font-size: 0.96rem;
}

.wallet-row-sub {
  margin: 0.2rem 0 0;
  word-break: break-all;
}

.wallet-pill {
  font-size: 0.7rem;
  font-weight: 700;
  padding: 0.12rem 0.48rem;
  border-radius: 999px;
}

.wallet-pill.is-active {
  background: rgba(52, 211, 153, 0.18);
  color: #6ee7b7;
}

.wallet-pill.is-receive {
  background: rgba(232, 93, 153, 0.18);
  color: #f472b6;
}

.wallet-row-balance {
  display: flex;
  align-items: baseline;
  gap: 0.5rem;
  flex-wrap: wrap;
}

.wallet-row-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
}

.wallet-row-actions button,
.wallets-refresh-btn,
.wallets-manage-link {
  width: auto;
  padding: 0.4rem 0.75rem;
  font-size: 0.82rem;
}
</style>
