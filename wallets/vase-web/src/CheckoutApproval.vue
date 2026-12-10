<script setup>
import { computed, reactive, ref, watch } from 'vue';
import {
  CUSTOMER_INFO_FIELDS,
  normalizeCustomerInfo,
  pickRequestedCustomerInfo,
  validateCustomerInfo,
} from './customer-profile.js';
import { formatGroupedExactXpi } from './display-xpi.js';

const props = defineProps({
  kind: { type: String, default: 'payment' },
  origin: { type: String, required: true },
  recipient: { type: String, default: '' },
  amountAtoms: { type: BigInt, required: true },
  feeAtoms: { type: BigInt, default: 0n },
  asset: { type: String, default: '' },
  tokenId: { type: String, default: '' },
  commitmentHex: { type: String, default: '' },
  memo: { type: String, default: '' },
  orderId: { type: String, default: '' },
  broadcast: { type: Boolean, default: true },
  requestedCustomerInfo: { type: Object, default: null },
  savedProfile: { type: Object, default: null },
  busy: { type: Boolean, default: false },
  errorMessage: { type: String, default: '' },
});

const emit = defineEmits(['approve', 'cancel']);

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

const hasRequestedInfo = computed(() => requestedFields.value.length > 0);
const isBurn = computed(() => props.kind === 'burn');
const isToken = computed(() => Boolean(props.tokenId || props.asset));
const totalAtoms = computed(() => (isToken.value ? props.feeAtoms : props.amountAtoms + props.feeAtoms));
const displayTokenLabel = computed(() => {
  if (props.tokenId && props.tokenId.length >= 20) {
    return `${props.tokenId.slice(0, 10)}…${props.tokenId.slice(-8)}`;
  }
  return props.tokenId || props.asset;
});
const displayCommitment = computed(() => {
  if (!props.commitmentHex) return '';
  return props.commitmentHex.length >= 24
    ? `${props.commitmentHex.slice(0, 12)}…${props.commitmentHex.slice(-8)}`
    : props.commitmentHex;
});
const formattedAmount = computed(() => {
  if (isToken.value) {
    return `${props.amountAtoms.toLocaleString('en-US')} token atoms`;
  }
  return formatGroupedExactXpi(props.amountAtoms);
});
const approvalHeading = computed(() => {
  if (isBurn.value) {
    return isToken.value ? 'Approve Lotus token burn' : 'Approve Lotus burn';
  }
  return isToken.value ? 'Approve Lotus token payment' : 'Approve Lotus payment';
});
const primaryButtonLabel = computed(() => {
  if (isBurn.value) {
    return hasRequestedInfo.value ? 'Burn & Share' : 'Burn';
  }
  return hasRequestedInfo.value ? 'Pay & Share' : 'Pay';
});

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

const editing = ref(false);
const validationError = ref('');

function syncFromProfile(profile) {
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
}

watch(() => props.savedProfile, (profile) => {
  syncFromProfile(profile);
  if (hasRequestedInfo.value) {
    const check = validateCustomerInfo(draft, requiredFields.value);
    if (!check.valid) editing.value = true;
  }
}, { immediate: true });

function formatAddress(addr) {
  if (!addr) return 'Not set';
  const parts = [
    addr.line1,
    addr.line2,
    [addr.city, addr.region, addr.postalCode].filter(Boolean).join(', '),
    addr.country,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Not set';
}

const fieldLabels = {
  name: 'Full name',
  email: 'Email',
  phone: 'Phone',
  shippingAddress: 'Shipping address',
};

function submitApproval() {
  validationError.value = '';
  if (!hasRequestedInfo.value) {
    emit('approve', { customerInfo: undefined });
    return;
  }
  const picked = pickRequestedCustomerInfo(draft, requestedFields.value);
  const check = validateCustomerInfo(picked, requiredFields.value);
  if (!check.valid) {
    editing.value = true;
    validationError.value = Object.values(check.errors)[0] ?? 'Complete the required checkout fields.';
    return;
  }
  emit('approve', {
    customerInfo: pickRequestedCustomerInfo(check.normalized, requestedFields.value),
  });
}
</script>

<template>
  <section class="checkout-approval" :aria-label="approvalHeading">
    <header class="checkout-approval-header">
      <span class="checkout-origin-badge" title="Verified requesting origin">{{ origin }}</span>
      <h2>{{ approvalHeading }}</h2>
    </header>

    <div class="checkout-summary-card">
      <p v-if="isBurn" class="small checkout-burn-note">
        {{
          amountAtoms > 0n
            ? 'Burned funds are permanently destroyed on the Lotus blockchain.'
            : 'Creates an immutable zero-value Lotus burn commitment on-chain.'
        }}
      </p>
      <div class="checkout-row">
        <span class="muted">{{ isBurn ? 'Burn amount' : 'Amount' }}</span>
        <strong>{{ formattedAmount }}</strong>
      </div>
      <div v-if="isToken" class="checkout-row">
        <span class="muted">Token</span>
        <span class="mono checkout-recipient" :title="tokenId || asset">{{ displayTokenLabel }}</span>
      </div>
      <div v-if="isBurn && commitmentHex" class="checkout-row">
        <span class="muted">Commitment</span>
        <span class="mono checkout-recipient" :title="commitmentHex">{{ displayCommitment }}</span>
      </div>
      <div class="checkout-row">
        <span class="muted">Network fee</span>
        <span>{{ formatGroupedExactXpi(feeAtoms) }}</span>
      </div>
      <div v-if="!isToken" class="checkout-row checkout-row--total">
        <span>Total</span>
        <strong>{{ formatGroupedExactXpi(totalAtoms) }}</strong>
      </div>
      <div v-if="memo" class="checkout-row">
        <span class="muted">Memo</span>
        <span>{{ memo }}</span>
      </div>
      <div v-if="orderId" class="checkout-row">
        <span class="muted">Order</span>
        <span class="mono">{{ orderId }}</span>
      </div>
      <div v-if="!isBurn && recipient" class="checkout-row">
        <span class="muted">Recipient</span>
        <span class="mono checkout-recipient">{{ recipient }}</span>
      </div>
      <p class="small muted checkout-broadcast-note">
        {{ broadcast ? 'Vase signs and broadcasts this Lotus transaction.' : 'Vase signs this Lotus transaction and returns it to the requesting site to broadcast.' }}
      </p>
    </div>

    <div v-if="hasRequestedInfo" class="checkout-customer-card">
      <div class="checkout-customer-header">
        <div>
          <h3>Shared with this merchant only (off-chain)</h3>
          <p class="small muted">Never written to the Lotus blockchain.</p>
        </div>
        <button type="button" class="text-button" :disabled="busy" @click="editing = !editing">
          {{ editing ? 'Done' : 'Edit' }}
        </button>
      </div>

      <div v-if="!editing" class="checkout-customer-preview">
        <div v-for="field in requestedFields" :key="field" class="checkout-row">
          <span class="muted">
            {{ fieldLabels[field] }}<span v-if="requiredFields.includes(field)"> *</span>
          </span>
          <span>
            {{ field === 'shippingAddress' ? formatAddress(draft.shippingAddress) : (draft[field] || 'Not set') }}
          </span>
        </div>
      </div>

      <div v-else class="checkout-customer-form">
        <div v-if="requestedFields.includes('name')" class="checkout-field">
          <label for="checkout-name">Full name</label>
          <input id="checkout-name" v-model="draft.name" type="text" autocomplete="name" :disabled="busy">
        </div>
        <div v-if="requestedFields.includes('email')" class="checkout-field">
          <label for="checkout-email">Email</label>
          <input id="checkout-email" v-model="draft.email" type="email" autocomplete="email" :disabled="busy">
        </div>
        <div v-if="requestedFields.includes('phone')" class="checkout-field">
          <label for="checkout-phone">Phone</label>
          <input id="checkout-phone" v-model="draft.phone" type="tel" autocomplete="tel" :disabled="busy">
        </div>
        <fieldset v-if="requestedFields.includes('shippingAddress')" class="checkout-address-fieldset">
          <legend>Shipping address</legend>
          <input v-model="draft.shippingAddress.line1" type="text" placeholder="Street address" autocomplete="address-line1" :disabled="busy">
          <input v-model="draft.shippingAddress.line2" type="text" placeholder="Apt, suite (optional)" autocomplete="address-line2" :disabled="busy">
          <div class="checkout-address-grid">
            <input v-model="draft.shippingAddress.city" type="text" placeholder="City" autocomplete="address-level2" :disabled="busy">
            <input v-model="draft.shippingAddress.region" type="text" placeholder="State / Region" autocomplete="address-level1" :disabled="busy">
          </div>
          <div class="checkout-address-grid">
            <input v-model="draft.shippingAddress.postalCode" type="text" placeholder="Postal code" autocomplete="postal-code" :disabled="busy">
            <input v-model="draft.shippingAddress.country" type="text" maxlength="2" placeholder="Country (US)" autocomplete="country" :disabled="busy">
          </div>
        </fieldset>
      </div>
    </div>

    <p v-if="validationError || errorMessage" role="alert" class="error">
      {{ validationError || errorMessage }}
    </p>

    <div class="actions checkout-actions">
      <button type="button" :disabled="busy" @click="submitApproval">
        {{ primaryButtonLabel }}
      </button>
      <button type="button" class="secondary" :disabled="busy" @click="emit('cancel')">
        Cancel
      </button>
    </div>
  </section>
</template>

<style scoped>
.checkout-approval {
  display: grid;
  gap: 1rem;
}
.checkout-approval-header {
  display: grid;
  gap: 0.35rem;
}
.checkout-origin-badge {
  display: inline-block;
  width: fit-content;
  padding: 0.2rem 0.6rem;
  border-radius: 999px;
  font-size: 0.8rem;
  font-weight: 600;
  background: var(--surface-subtle, rgba(127, 127, 127, 0.14));
}
.checkout-summary-card,
.checkout-customer-card {
  display: grid;
  gap: 0.6rem;
  padding: 0.9rem;
  border-radius: 0.75rem;
  border: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.24));
}
.checkout-row {
  display: flex;
  justify-content: space-between;
  gap: 0.75rem;
  align-items: baseline;
  font-size: 0.92rem;
}
.checkout-row--total {
  padding-top: 0.45rem;
  border-top: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.24));
}
.checkout-recipient {
  overflow-wrap: anywhere;
  text-align: right;
  max-width: 65%;
}
.checkout-broadcast-note {
  margin: 0.25rem 0 0;
}
.checkout-burn-note {
  margin: 0;
  padding: 0.5rem 0.65rem;
  border-radius: 0.5rem;
  background: rgba(217, 119, 6, 0.14);
  color: inherit;
}
.checkout-customer-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 0.5rem;
}
.checkout-customer-header h3 {
  margin: 0;
  font-size: 0.92rem;
}
.checkout-customer-form,
.checkout-field,
.checkout-address-fieldset {
  display: grid;
  gap: 0.45rem;
}
.checkout-address-fieldset {
  border: 0;
  padding: 0;
  margin: 0;
}
.checkout-address-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.45rem;
}
.checkout-actions {
  display: flex;
  gap: 0.65rem;
}
</style>
