<script setup>
import { computed, ref, watch } from 'vue';
import {
  CONTACT_LABEL_MAX_LENGTH,
  CONTACT_NOTES_MAX_LENGTH,
  detectContactAddressKind,
} from './contacts.js';

const props = defineProps({
  initialAddress: { type: String, default: '' },
  initialName: { type: String, default: '' },
  initialNotes: { type: String, default: '' },
  addressPlaceholder: { type: String, default: 'xpi1… or payment code' },
  errorMessage: { type: String, default: '' },
  busy: { type: Boolean, default: false },
  canPay: { type: Boolean, default: true },
  heading: { type: String, default: '' },
});

const emit = defineEmits(['save', 'save-and-pay', 'cancel']);

const address = ref(props.initialAddress);
const name = ref(props.initialName);
const notes = ref(props.initialNotes);
const pasteError = ref('');

watch(() => [props.initialAddress, props.initialName, props.initialNotes], ([nextAddr, nextName, nextNotes]) => {
  address.value = nextAddr ?? '';
  name.value = nextName ?? '';
  notes.value = nextNotes ?? '';
  pasteError.value = '';
});

const addressKind = computed(() => detectContactAddressKind(address.value));

const badgeLabel = computed(() => {
  if (addressKind.value === 'payment-code') return 'Payment code';
  if (addressKind.value === 'address') return 'Address';
  return '';
});

const canSubmit = computed(() => (
  !props.busy && address.value.trim().length > 0 && name.value.trim().length > 0
));

async function pasteAddress() {
  pasteError.value = '';
  try {
    if (!navigator.clipboard?.readText) {
      pasteError.value = 'Clipboard paste is unavailable in this browser.';
      return;
    }
    const text = (await navigator.clipboard.readText()).trim();
    if (!text) {
      pasteError.value = 'Clipboard is empty.';
      return;
    }
    address.value = text;
  } catch {
    pasteError.value = 'Clipboard access denied. Paste directly into the field.';
  }
}

function payload() {
  return {
    address: address.value.trim(),
    label: name.value.trim(),
    notes: notes.value.trim(),
  };
}

function submitSave() {
  if (!canSubmit.value) return;
  emit('save', payload());
}

function submitSaveAndPay() {
  if (!canSubmit.value || !props.canPay) return;
  emit('save-and-pay', payload());
}
</script>

<template>
  <form class="contact-editor" @submit.prevent="submitSave">
    <h3 v-if="heading" class="contact-editor-heading">{{ heading }}</h3>

    <div class="contact-editor-field">
      <div class="contact-editor-label-row">
        <label for="contact-editor-address">Payment code or address</label>
        <span
          v-if="badgeLabel"
          class="contact-type-pill"
          :class="{ 'contact-type-pill--code': addressKind === 'payment-code' }"
          role="status"
        >
          {{ badgeLabel }}
        </span>
      </div>
      <div class="contact-address-input-row">
        <input
          id="contact-editor-address"
          v-model="address"
          type="text"
          spellcheck="false"
          autocomplete="off"
          autocapitalize="off"
          :placeholder="addressPlaceholder"
          :disabled="busy"
          required
        >
        <button
          type="button"
          class="secondary contact-paste-btn"
          :disabled="busy"
          @click="pasteAddress"
        >
          Paste
        </button>
      </div>
      <p v-if="pasteError" role="status" class="small muted contact-paste-hint">{{ pasteError }}</p>
    </div>

    <div class="contact-editor-field">
      <label for="contact-editor-name">Name</label>
      <input
        id="contact-editor-name"
        v-model="name"
        type="text"
        :maxlength="CONTACT_LABEL_MAX_LENGTH"
        autocomplete="off"
        placeholder="e.g. Alex, Coffee Shop"
        :disabled="busy"
        required
      >
    </div>

    <div class="contact-editor-field">
      <label for="contact-editor-notes">Notes <span class="muted">(optional)</span></label>
      <textarea
        id="contact-editor-notes"
        v-model="notes"
        rows="3"
        :maxlength="CONTACT_NOTES_MAX_LENGTH"
        placeholder="Private notes stored on this device…"
        :disabled="busy"
      ></textarea>
    </div>

    <p v-if="errorMessage" role="alert" class="error small">{{ errorMessage }}</p>

    <footer class="contact-editor-footer">
      <button type="button" class="secondary" :disabled="busy" @click="emit('cancel')">Cancel</button>
      <button type="submit" class="secondary" :disabled="!canSubmit">Save</button>
      <button
        type="button"
        class="contact-save-pay-btn"
        :disabled="!canSubmit || !canPay"
        @click="submitSaveAndPay"
      >
        Save &amp; Pay
      </button>
    </footer>
  </form>
</template>

<style scoped>
.contact-editor {
  display: grid;
  gap: .85rem;
  padding: .95rem;
  border: 1px solid var(--border-subtle);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.03);
}
.contact-editor-heading {
  margin: 0;
  font-size: 1rem;
}
.contact-editor-field {
  display: grid;
  gap: .35rem;
}
.contact-editor-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: .5rem;
}
.contact-editor-label-row label,
.contact-editor-field > label {
  margin: 0;
  font-size: .88rem;
  font-weight: 600;
}
.contact-address-input-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: .45rem;
  align-items: stretch;
}
.contact-paste-btn {
  white-space: nowrap;
  padding-inline: .85rem;
}
.contact-paste-hint {
  margin: 0;
}
.contact-editor textarea {
  resize: vertical;
  min-block-size: 4.5rem;
}
.contact-type-pill {
  display: inline-flex;
  align-items: center;
  padding: .15rem .55rem;
  border-radius: 999px;
  font-size: .75rem;
  font-weight: 600;
  background: rgba(255, 255, 255, 0.1);
  color: var(--text-label, inherit);
}
.contact-type-pill--code {
  background: rgba(232, 67, 147, 0.2);
  color: #f472b6;
}
.contact-editor-footer {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: .5rem;
  margin-top: .2rem;
}
.contact-save-pay-btn {
  font-weight: 600;
}
</style>
