<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { formatSasCode } from './relay-pairing.js';
import { defaultRelaySessionManager } from './relay-wallet-session.js';

const emit = defineEmits(['revoke']);
const sessions = ref([]);
let unsubscribe = null;

function refresh() {
  sessions.value = defaultRelaySessionManager.listActiveSessions();
}

function isDomainVerified(entry) {
  return entry?.attestation?.kind === 'domain-attested';
}

function displayLabel(entry) {
  if (entry?.dappMetadata?.name) return entry.dappMetadata.name;
  if (entry?.attestation?.kind === 'domain-attested') return entry.attestation.origin;
  if (entry?.claimedOrigin) return entry.claimedOrigin;
  return 'Remote app';
}

async function revoke(entry) {
  await defaultRelaySessionManager.revokeSession(entry.sessionId, 'user_revoked');
  emit('revoke', entry.sessionId);
}

onMounted(() => {
  refresh();
  unsubscribe = defaultRelaySessionManager.subscribe((next) => {
    sessions.value = next;
  });
});

onBeforeUnmount(() => {
  unsubscribe?.();
  unsubscribe = null;
});
</script>

<template>
  <section
    v-if="sessions.length > 0"
    class="relay-session-banner"
    aria-label="Active remote connections"
    data-testid="relay-session-banner"
  >
    <div
      v-for="entry in sessions"
      :key="entry.sessionId"
      class="relay-session-item"
      :class="isDomainVerified(entry) ? 'relay-verified' : 'relay-unverified'"
      data-testid="relay-session-item"
    >
      <div class="relay-session-info">
        <div class="relay-session-header">
          <strong>{{ displayLabel(entry) }}</strong>
          <span
            v-if="isDomainVerified(entry)"
            class="relay-badge relay-badge-verified"
            data-testid="relay-verified-badge"
          >
            Verified domain
          </span>
          <span
            v-else
            class="relay-badge relay-badge-unverified"
            data-testid="relay-unverified-badge"
          >
            Unverified remote site
          </span>
        </div>
        <div class="relay-session-meta small muted">
          <span v-if="entry.sasCode" class="relay-sas mono" data-testid="relay-sas-code">
            SAS {{ formatSasCode(entry.sasCode) }}
          </span>
          <span v-if="entry.claimedOrigin" class="mono"> · {{ entry.claimedOrigin }}</span>
        </div>
      </div>
      <button
        type="button"
        class="secondary relay-session-revoke"
        data-testid="relay-session-revoke"
        @click="revoke(entry)"
      >
        Revoke
      </button>
    </div>
  </section>
</template>

<style scoped>
.relay-session-banner {
  display: grid;
  gap: 0.5rem;
  margin-bottom: 0.75rem;
}
.relay-session-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.65rem 0.85rem;
  border-radius: 0.65rem;
  border: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.28));
  background: var(--surface-subtle, rgba(127, 127, 127, 0.08));
}
.relay-session-item.relay-unverified {
  border-color: rgba(245, 158, 11, 0.55);
  background: rgba(245, 158, 11, 0.1);
}
.relay-session-item.relay-verified {
  border-color: rgba(34, 197, 94, 0.45);
  background: rgba(34, 197, 94, 0.08);
}
.relay-session-info {
  display: grid;
  gap: 0.2rem;
  min-width: 0;
}
.relay-session-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem;
}
.relay-badge {
  display: inline-flex;
  align-items: center;
  padding: 0.12rem 0.45rem;
  border-radius: 999px;
  font-size: 0.75rem;
  font-weight: 600;
}
.relay-badge-verified {
  background: rgba(34, 197, 94, 0.2);
  color: #4ade80;
}
.relay-badge-unverified {
  background: rgba(245, 158, 11, 0.22);
  color: #fbbf24;
}
.relay-sas {
  font-weight: 600;
  letter-spacing: 0.04em;
}
.relay-session-revoke {
  flex-shrink: 0;
  padding: 0.35rem 0.7rem;
  font-size: 0.85rem;
}
</style>
