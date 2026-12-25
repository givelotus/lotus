<script setup>
import { computed } from 'vue';
import NetworkApprovalBadge from './NetworkApprovalBadge.vue';

const props = defineProps({
  origin: { type: String, required: true },
  unverifiedOrigin: { type: Boolean, default: false },
  title: { type: String, default: 'Sign message with Vase' },
  subjectLabel: { type: String, default: 'Signing address' },
  notice: { type: String, default: '' },
  address: { type: String, required: true },
  network: { type: String, default: 'testnet' },
  networkBadge: { type: Object, default: null },
  message: { type: String, required: true },
  responseMode: { type: String, default: 'message-channel' },
  busy: { type: Boolean, default: false },
  errorMessage: { type: String, default: '' },
});

const emit = defineEmits(['approve', 'cancel']);

const networkLabel = computed(() => {
  if (props.network === 'mainnet') return 'Lotus';
  if (props.network === 'regtest') return 'Lotus regtest';
  return 'Lotus testnet';
});

const transportBadge = computed(() => (
  props.responseMode === 'message-channel' ? 'Extension' : 'Same device'
));
</script>

<template>
  <section class="msg-approval" aria-label="Approve message signature">
    <header class="msg-approval-header">
      <NetworkApprovalBadge :network="network" :badge="networkBadge" />
      <div class="msg-badge-row">
        <span
          class="msg-origin-badge"
          :class="{ 'is-unverified': unverifiedOrigin }"
          :title="unverifiedOrigin ? 'Unverified claimed site origin' : 'Verified site origin'"
        >{{ unverifiedOrigin ? `Unverified: ${origin}` : origin }}</span>
        <span class="msg-transport-badge">{{ transportBadge }}</span>
      </div>
      <h2>{{ title }}</h2>
    </header>

    <div class="msg-approval-body">
      <div
        v-if="unverifiedOrigin"
        role="alert"
        class="msg-unverified-warning"
        data-testid="unverified-origin-warning"
      >
        <strong>Unverified site:</strong> Vase could not verify that this request really comes from
        <strong>{{ origin }}</strong>. Do not approve unless you trust the link or QR code you opened.
      </div>

      <div class="msg-card">
        <h3>{{ subjectLabel }}</h3>
        <code class="msg-address" data-testid="sign-message-address">{{ address }}</code>
      </div>

      <div class="msg-card">
        <h3>Message to sign</h3>
        <pre class="msg-text" data-testid="sign-message-text">{{ message }}</pre>
      </div>

      <p class="small muted msg-notice">
        {{
          notice ||
          `Signing this message proves you control this Lotus address on ${networkLabel}. It does not move funds or authorize a transaction.`
        }}
      </p>
    </div>

    <footer class="msg-approval-footer">
      <p v-if="errorMessage" role="alert" class="error">{{ errorMessage }}</p>
      <div class="actions msg-actions">
        <button type="button" data-testid="sign-message-approve" :disabled="busy" @click="emit('approve')">
          {{ busy ? 'Signing…' : 'Approve & sign' }}
        </button>
        <button type="button" class="secondary" data-testid="sign-message-reject" :disabled="busy" @click="emit('cancel')">
          Reject
        </button>
      </div>
    </footer>
  </section>
</template>

<style scoped>
.msg-approval {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.msg-approval-header {
  flex-shrink: 0;
  display: grid;
  gap: 0.25rem;
  padding: var(--approval-pad-top, 0) var(--approval-pad-x, 0) 0.55rem;
}
.msg-approval-header h2 {
  margin: 0;
  font-size: 1.15rem;
  line-height: 1.25;
}
.msg-badge-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem;
}
.msg-origin-badge,
.msg-origin-badge.is-unverified {
  background: rgba(245, 158, 11, 0.18);
  border: 1px solid rgba(245, 158, 11, 0.55);
  color: #fbbf24;
}
.msg-unverified-warning {
  padding: 0.7rem 0.85rem;
  border-radius: 0.75rem;
  border: 1px solid rgba(245, 158, 11, 0.55);
  background: rgba(245, 158, 11, 0.14);
  font-size: 0.84rem;
  line-height: 1.4;
}
.msg-transport-badge,
.msg-network-badge {
  display: inline-block;
  width: fit-content;
  padding: 0.16rem 0.55rem;
  border-radius: 999px;
  font-size: 0.78rem;
  font-weight: 600;
  background: var(--surface-subtle, rgba(127, 127, 127, 0.14));
}
.msg-origin-badge.is-unverified {
  background: rgba(245, 158, 11, 0.18);
  border: 1px solid rgba(245, 158, 11, 0.55);
  color: #fbbf24;
}
.msg-unverified-warning {
  padding: 0.7rem 0.85rem;
  border-radius: 0.75rem;
  border: 1px solid rgba(245, 158, 11, 0.55);
  background: rgba(245, 158, 11, 0.14);
  font-size: 0.84rem;
  line-height: 1.4;
}
.msg-transport-badge,
.msg-network-badge {
  font-size: 0.72rem;
  opacity: 0.88;
}
.msg-approval-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  padding: 0 var(--approval-pad-x, 0) 0.65rem;
}
.msg-card {
  display: grid;
  gap: 0.35rem;
  padding: 0.7rem 0.8rem;
  border-radius: 0.75rem;
  border: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.24));
}
.msg-card h3 {
  margin: 0;
  font-size: 0.85rem;
  opacity: 0.82;
}
.msg-address {
  display: block;
  font-size: 0.78rem;
  overflow-wrap: anywhere;
  word-break: break-all;
}
.msg-text {
  margin: 0;
  max-height: 14rem;
  overflow-y: auto;
  padding: 0.55rem 0.65rem;
  border-radius: 0.5rem;
  background: var(--surface-subtle, rgba(127, 127, 127, 0.1));
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.78rem;
  line-height: 1.45;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.msg-notice {
  margin: 0;
}
.msg-approval-footer {
  flex-shrink: 0;
  display: grid;
  gap: 0.5rem;
  padding: 0.6rem var(--approval-pad-x, 0) max(var(--approval-pad-bottom, 0px), env(safe-area-inset-bottom));
  border-top: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.09));
  background: var(--bg-surface, #131822);
}
.msg-actions {
  margin-top: 0;
  display: flex;
  gap: 0.65rem;
}
.msg-actions > button {
  flex: 1 1 0;
}
</style>
