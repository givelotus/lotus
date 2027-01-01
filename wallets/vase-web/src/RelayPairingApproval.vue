<script setup>
import { computed } from 'vue';
import { formatSasCode } from './relay-pairing.js';

const props = defineProps({
  proposal: {
    type: Object,
    required: true,
  },
  busy: {
    type: Boolean,
    default: false,
  },
});

const emit = defineEmits(['approve', 'cancel']);

const isDomainVerified = computed(
  () => props.proposal?.attestation?.kind === 'domain-attested',
);

const displayOrigin = computed(() => {
  if (isDomainVerified.value) return props.proposal.attestation.origin;
  return props.proposal?.claimedOrigin || 'Unknown remote site';
});

const formattedSas = computed(() => formatSasCode(props.proposal?.sasCode || ''));
</script>

<template>
  <section class="relay-pairing-approval" data-testid="relay-pairing-approval">
    <h1>Connect remote app</h1>

    <div
      v-if="isDomainVerified"
      class="relay-trust-callout relay-trust-verified"
      data-testid="relay-approval-verified-badge"
    >
      <strong>Verified domain</strong>
      <p class="small">
        {{ displayOrigin }} verified via <code>/.well-known/lotus-connect.json</code>.
      </p>
    </div>

    <div
      v-else
      class="relay-trust-callout relay-trust-unverified"
      role="alert"
      data-testid="relay-approval-unverified-warning"
    >
      <strong>Unverified remote site</strong>
      <p class="small">
        This app connected over a relay and its domain identity could not be verified.
        It will not share your existing site permissions or silent payment budgets.
      </p>
    </div>

    <div
      v-if="proposal && !proposal.isDefaultRelay"
      class="relay-trust-callout relay-trust-unverified"
      role="alert"
      data-testid="relay-custom-relay-warning"
    >
      <strong>Custom relay server</strong>
      <p class="small mono">{{ proposal.relayHost }}</p>
    </div>

    <dl class="payment-details">
      <div class="recipient">
        <dt>{{ proposal?.metadata?.name ? 'Name from the site' : 'App' }}</dt>
        <dd class="mono">{{ proposal?.metadata?.name || displayOrigin }}</dd>
      </div>
      <div v-if="proposal?.claimedOrigin" class="recipient">
        <dt>Claimed origin</dt>
        <dd class="mono">{{ proposal.claimedOrigin }}</dd>
      </div>
      <div class="recipient">
        <dt>Verification code (SAS)</dt>
        <dd class="mono relay-sas-large" data-testid="relay-approval-sas">
          {{ formattedSas }}
        </dd>
      </div>
      <div v-if="proposal?.requestedMethods?.length" class="recipient">
        <dt>Requested methods</dt>
        <dd class="mono small">{{ proposal.requestedMethods.join(', ') }}</dd>
      </div>
    </dl>

    <p class="small muted">
      Confirm the 6-digit verification code above matches the code shown in the requesting app before approving.
    </p>

    <div class="actions">
      <button
        type="button"
        data-testid="relay-approval-approve"
        :disabled="busy"
        @click="emit('approve')"
      >
        {{ busy ? 'Connecting…' : 'Approve connection' }}
      </button>
      <button
        type="button"
        class="secondary"
        data-testid="relay-approval-cancel"
        :disabled="busy"
        @click="emit('cancel')"
      >
        Reject
      </button>
    </div>
  </section>
</template>

<style scoped>
.relay-pairing-approval {
  display: grid;
  gap: 0.9rem;
}
.relay-trust-callout {
  padding: 0.75rem 0.9rem;
  border-radius: 0.65rem;
  border: 1px solid transparent;
  display: grid;
  gap: 0.25rem;
}
.relay-trust-verified {
  border-color: rgba(34, 197, 94, 0.5);
  background: rgba(34, 197, 94, 0.1);
}
.relay-trust-unverified {
  border-color: rgba(245, 158, 11, 0.6);
  background: rgba(245, 158, 11, 0.12);
}
.relay-sas-large {
  font-size: 1.25rem;
  font-weight: 700;
  letter-spacing: 0.1em;
}
</style>
