<script setup>
import { computed, reactive, ref, watch } from 'vue';
import {
  CUSTOMER_INFO_FIELDS,
  normalizeCustomerInfo,
  pickRequestedCustomerInfo,
  validateCustomerInfo,
} from './customer-profile.js';
import NetworkApprovalBadge from './NetworkApprovalBadge.vue';

const props = defineProps({
  origin: { type: String, required: true },
  network: { type: String, default: '' },
  caip2: { type: String, default: '' },
  networkBadge: { type: Object, default: null },
  action: { type: String, default: 'login' },
  responseMode: { type: String, default: 'fragment' },
  callback: { type: String, default: '' },
  statement: { type: String, default: '' },
  destinationKind: { type: String, default: 'address' },
  payoutDestination: { type: String, default: '' },
  requestedChains: { type: Array, default: () => [] },
  requestedCustomerInfo: { type: Object, default: null },
  savedProfile: { type: Object, default: null },
  deliveryState: { type: String, default: 'idle' },
  busy: { type: Boolean, default: false },
  errorMessage: { type: String, default: '' },
});

const emit = defineEmits(['approve', 'cancel', 'done']);

const actionTitle = computed(() => {
  if (props.action === 'signup') return 'Create account with Vase';
  if (props.action === 'link') return 'Link Lotus wallet';
  if (props.action === 'payout') return 'Share payout destination';
  if (props.action === 'login+payout') return 'Sign in & share payout destination';
  return 'Sign in with Vase';
});

const primaryButtonLabel = computed(() => {
  if (props.busy || props.deliveryState === 'posting') {
    return props.responseMode === 'post' ? 'Sending approval…' : 'Approving…';
  }
  if (props.action === 'signup') return 'Create account';
  if (props.action === 'link') return 'Link wallet';
  if (props.action === 'payout') return 'Share destination';
  if (props.action === 'login+payout') return 'Sign in & share';
  return 'Sign in';
});

const transportNotice = computed(() => {
  if (props.responseMode === 'post') {
    return 'Cross-device sign-in: approving here completes sign-in in the requesting browser.';
  }
  if (props.responseMode === 'message-channel') {
    return 'Direct browser connection via private MessageChannel.';
  }
  return 'Returns to the requesting site after approval.';
});

const transportBadge = computed(() => {
  if (props.responseMode === 'post') return 'Cross-device';
  if (props.responseMode === 'message-channel') return 'Extension';
  return 'Same device';
});

const requestedFields = computed(() => {
  const fields = props.requestedCustomerInfo?.fields;
  if (!Array.isArray(fields)) return [];
  return fields.filter(field => CUSTOMER_INFO_FIELDS.includes(field));
});

const requiredFields = computed(() => {
  const req = props.requestedCustomerInfo?.required;
  if (!Array.isArray(req)) return [];
  return req.filter(field => requestedFields.value.includes(field));
});

const effectiveCaip2 = computed(() => (
  props.caip2
  || (Array.isArray(props.requestedChains) ? props.requestedChains.find((c) => typeof c === 'string' && c.startsWith('bip122:')) ?? '' : '')
));
const hasRequestedInfo = computed(() => requestedFields.value.length > 0);
const hasPayoutScope = computed(() => (
  props.action === 'payout'
  || props.action === 'login+payout'
  || Boolean(props.payoutDestination)
  || (Array.isArray(props.requestedChains) && props.requestedChains.length > 0)
));
const isDelivered = computed(() => props.deliveryState === 'delivered');

const editing = ref(false);
const validationError = ref('');

const draft = reactive({
  name: '',
  email: '',
  phone: '',
  shippingAddress: {
    line1: '',
    line2: '',
    city: '',
    region: '',
    postalCode: '',
    country: '',
  },
});

watch(() => props.savedProfile, (profile) => {
  const normalized = normalizeCustomerInfo(profile);
  draft.name = normalized.name ?? '';
  draft.email = normalized.email ?? '';
  draft.phone = normalized.phone ?? '';
  draft.shippingAddress.line1 = normalized.shippingAddress?.line1 ?? '';
  draft.shippingAddress.line2 = normalized.shippingAddress?.line2 ?? '';
  draft.shippingAddress.city = normalized.shippingAddress?.city ?? '';
  draft.shippingAddress.region = normalized.shippingAddress?.region ?? '';
  draft.shippingAddress.postalCode = normalized.shippingAddress?.postalCode ?? '';
  draft.shippingAddress.country = normalized.shippingAddress?.country ?? '';
  if (hasRequestedInfo.value && !validateCustomerInfo(draft, requiredFields.value).valid) {
    editing.value = true;
  }
}, { immediate: true });

function submitAuth() {
  validationError.value = '';
  if (!hasRequestedInfo.value) {
    emit('approve', { customerInfo: undefined, responseMode: props.responseMode });
    return;
  }
  const picked = pickRequestedCustomerInfo(draft, requestedFields.value);
  const check = validateCustomerInfo(picked, requiredFields.value);
  if (!check.valid) {
    editing.value = true;
    validationError.value = Object.values(check.errors)[0] ?? 'Complete the required fields.';
    return;
  }
  emit('approve', {
    customerInfo: pickRequestedCustomerInfo(check.normalized, requestedFields.value),
    responseMode: props.responseMode,
  });
}
</script>

<template>
  <section class="auth-approval" aria-label="Approve Vase sign-in">
    <header class="auth-approval-header">
      <NetworkApprovalBadge :network="network" :caip2="effectiveCaip2" :badge="networkBadge" />
      <div class="auth-badge-row">
        <span class="auth-origin-badge" title="Verified site origin">{{ origin }}</span>
        <span class="auth-transport-badge">{{ transportBadge }}</span>
      </div>
      <h2>{{ actionTitle }}</h2>
    </header>

    <template v-if="isDelivered">
      <div class="auth-approval-body">
        <div class="auth-delivered-card" role="status">
          <p class="auth-statement">Approved for <strong>{{ origin }}</strong>.</p>
          <p class="small muted">
            {{ responseMode === 'post'
              ? 'Your signed proof was delivered. You can return to the requesting browser now.'
              : 'Authentication completed.' }}
          </p>
        </div>
      </div>

      <footer class="auth-approval-footer">
        <div class="actions auth-actions">
          <button type="button" @click="emit('done')">Done</button>
        </div>
      </footer>
    </template>

    <template v-else>
      <div class="auth-approval-body">
        <div class="auth-summary-card">
          <p v-if="statement" class="auth-statement">{{ statement }}</p>
          <p class="small muted">
            Vase derives a unique, unlinkable sign-in key for <strong>{{ origin }}</strong> only.
            No password, recovery code, or Lotus balance is shared.
          </p>
          <p class="small muted auth-transport-note">{{ transportNotice }}</p>
        </div>

        <div v-if="hasPayoutScope" class="auth-scope-card">
          <h3>Requested payout destination</h3>
          <p class="small muted">
            {{ destinationKind === 'payment-code'
              ? 'Reusable Lotus payment code for receiving payouts.'
              : 'Fresh origin-isolated Lotus receiving address.' }}
          </p>
          <code v-if="payoutDestination" class="auth-payout-preview">{{ payoutDestination }}</code>
        </div>

        <div v-if="hasRequestedInfo" class="auth-customer-card">
          <div class="auth-customer-header">
            <div>
              <h3>Shared with this site only (off-chain)</h3>
              <p class="small muted">Never written to the Lotus blockchain.</p>
            </div>
            <button type="button" class="text-button" :disabled="busy" @click="editing = !editing">
              {{ editing ? 'Done' : 'Edit' }}
            </button>
          </div>
          <div v-if="editing" class="auth-customer-form">
            <div v-if="requestedFields.includes('name')" class="auth-field">
              <label for="auth-name">Full name</label>
              <input id="auth-name" v-model="draft.name" type="text" autocomplete="name" :disabled="busy">
            </div>
            <div v-if="requestedFields.includes('email')" class="auth-field">
              <label for="auth-email">Email</label>
              <input id="auth-email" v-model="draft.email" type="email" autocomplete="email" :disabled="busy">
            </div>
            <div v-if="requestedFields.includes('phone')" class="auth-field">
              <label for="auth-phone">Phone</label>
              <input id="auth-phone" v-model="draft.phone" type="tel" autocomplete="tel" :disabled="busy">
            </div>
            <div v-if="requestedFields.includes('shippingAddress')" class="auth-field">
              <label for="auth-ship-line1">Address line 1</label>
              <input id="auth-ship-line1" v-model="draft.shippingAddress.line1" type="text" autocomplete="address-line1" :disabled="busy">
              <label for="auth-ship-city">City</label>
              <input id="auth-ship-city" v-model="draft.shippingAddress.city" type="text" autocomplete="address-level2" :disabled="busy">
              <label for="auth-ship-postal">Postal code</label>
              <input id="auth-ship-postal" v-model="draft.shippingAddress.postalCode" type="text" autocomplete="postal-code" :disabled="busy">
              <label for="auth-ship-country">Country (2-letter code)</label>
              <input id="auth-ship-country" v-model="draft.shippingAddress.country" type="text" maxlength="2" autocomplete="country" :disabled="busy">
            </div>
          </div>
        </div>

        <slot />
      </div>

      <footer class="auth-approval-footer">
        <p v-if="validationError || errorMessage" role="alert" class="error">
          {{ validationError || errorMessage }}
        </p>

        <div class="actions auth-actions">
          <button type="button" :disabled="busy || deliveryState === 'posting'" @click="submitAuth">
            {{ primaryButtonLabel }}
          </button>
          <button type="button" class="secondary" :disabled="busy || deliveryState === 'posting'" @click="emit('cancel')">
            Cancel
          </button>
        </div>
      </footer>
    </template>
  </section>
</template>

<style scoped>
.auth-approval {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.auth-approval-header {
  flex-shrink: 0;
  display: grid;
  gap: 0.25rem;
  padding: var(--approval-pad-top, 0) var(--approval-pad-x, 0) 0.55rem;
}
.auth-approval-header h2 {
  margin: 0;
  font-size: 1.15rem;
  line-height: 1.25;
}
.auth-badge-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem;
}
.auth-origin-badge,
.auth-transport-badge {
  display: inline-block;
  width: fit-content;
  padding: 0.16rem 0.55rem;
  border-radius: 999px;
  font-size: 0.78rem;
  font-weight: 600;
  background: var(--surface-subtle, rgba(127, 127, 127, 0.14));
}
.auth-transport-badge {
  font-size: 0.72rem;
  opacity: 0.88;
}
.auth-approval-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  padding: 0 var(--approval-pad-x, 0) 0.65rem;
}
.auth-summary-card,
.auth-scope-card,
.auth-customer-card,
.auth-delivered-card {
  display: grid;
  gap: 0.45rem;
  padding: 0.7rem 0.8rem;
  border-radius: 0.75rem;
  border: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.24));
}
.auth-statement {
  margin: 0;
  font-weight: 500;
}
.auth-transport-note {
  margin: 0;
}
.auth-scope-card h3 {
  margin: 0;
  font-size: 0.9rem;
}
.auth-payout-preview {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.8rem;
}
.auth-customer-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 0.5rem;
}
.auth-customer-header h3 {
  margin: 0;
  font-size: 0.9rem;
}
.auth-customer-form,
.auth-field {
  display: grid;
  gap: 0.45rem;
}
.auth-approval-footer {
  flex-shrink: 0;
  display: grid;
  gap: 0.5rem;
  padding: 0.6rem var(--approval-pad-x, 0) max(var(--approval-pad-bottom, 0px), env(safe-area-inset-bottom));
  border-top: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.09));
  background: var(--bg-surface, #131822);
}
.auth-actions {
  margin-top: 0;
  display: flex;
  gap: 0.65rem;
}
.auth-actions > button {
  flex: 1 1 0;
}
</style>
