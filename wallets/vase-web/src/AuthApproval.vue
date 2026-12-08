<script setup>
import { computed, reactive, ref, watch } from 'vue';
import {
  CUSTOMER_INFO_FIELDS,
  normalizeCustomerInfo,
  pickRequestedCustomerInfo,
  validateCustomerInfo,
} from './customer-profile.js';

const props = defineProps({
  origin: { type: String, required: true },
  action: { type: String, default: 'login' },
  statement: { type: String, default: '' },
  requestedCustomerInfo: { type: Object, default: null },
  savedProfile: { type: Object, default: null },
  busy: { type: Boolean, default: false },
  errorMessage: { type: String, default: '' },
});

const emit = defineEmits(['approve', 'cancel']);

const actionTitle = computed(() => {
  if (props.action === 'signup') return 'Create account with Vase';
  if (props.action === 'link') return 'Link Lotus wallet';
  return 'Sign in with Vase';
});

const primaryButtonLabel = computed(() => {
  if (props.action === 'signup') return 'Create account';
  if (props.action === 'link') return 'Link wallet';
  return 'Sign in';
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

const hasRequestedInfo = computed(() => requestedFields.value.length > 0);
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
    emit('approve', { customerInfo: undefined });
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
  });
}
</script>

<template>
  <section class="auth-approval" aria-label="Approve Vase sign-in">
    <header class="auth-approval-header">
      <span class="auth-origin-badge" title="Verified site origin">{{ origin }}</span>
      <h2>{{ actionTitle }}</h2>
    </header>

    <div class="auth-summary-card">
      <p v-if="statement" class="auth-statement">{{ statement }}</p>
      <p class="small muted">
        Vase derives a unique, unlinkable sign-in key for <strong>{{ origin }}</strong> only.
        No password, recovery code, or Lotus balance is shared.
      </p>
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
      </div>
    </div>

    <p v-if="validationError || errorMessage" role="alert" class="error">
      {{ validationError || errorMessage }}
    </p>

    <div class="actions auth-actions">
      <button type="button" :disabled="busy" @click="submitAuth">
        {{ primaryButtonLabel }}
      </button>
      <button type="button" class="secondary" :disabled="busy" @click="emit('cancel')">
        Cancel
      </button>
    </div>
  </section>
</template>

<style scoped>
.auth-approval {
  display: grid;
  gap: 1rem;
}
.auth-approval-header {
  display: grid;
  gap: 0.35rem;
}
.auth-origin-badge {
  display: inline-block;
  width: fit-content;
  padding: 0.2rem 0.6rem;
  border-radius: 999px;
  font-size: 0.8rem;
  font-weight: 600;
  background: var(--surface-subtle, rgba(127, 127, 127, 0.14));
}
.auth-summary-card,
.auth-customer-card {
  display: grid;
  gap: 0.55rem;
  padding: 0.9rem;
  border-radius: 0.75rem;
  border: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.24));
}
.auth-statement {
  margin: 0;
  font-weight: 500;
}
.auth-customer-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 0.5rem;
}
.auth-customer-header h3 {
  margin: 0;
  font-size: 0.92rem;
}
.auth-customer-form,
.auth-field {
  display: grid;
  gap: 0.45rem;
}
.auth-actions {
  display: flex;
  gap: 0.65rem;
}
</style>
