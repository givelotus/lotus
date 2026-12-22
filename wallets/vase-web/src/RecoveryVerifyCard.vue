<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import {
  inspectRecoveryBackupInput,
  verifyRecoveryBackup,
} from './recovery-verify.js';

const MAX_SHARE_FIELDS = 10;

const props = defineProps({
  checkpoint: { type: String, required: true },
  expectedSeed: { type: Object, default: null },
  chainId: { type: String, default: '' },
  disabled: { type: Boolean, default: false },
});

const drawerOpen = ref(false);
const entries = ref(['']);
const verificationResult = ref(null);

const hasAnyInput = computed(() => entries.value.some((entry) => entry.trim().length > 0));
const isMultiShare = computed(() => entries.value.length > 1);
const canAddShare = computed(() => entries.value.length < MAX_SHARE_FIELDS);

const liveInspection = computed(() =>
  inspectRecoveryBackupInput({
    input: entries.value,
    checkpoint: props.checkpoint,
    chainId: props.chainId,
  }),
);

function clear() {
  entries.value = [''];
  verificationResult.value = null;
}

function onDrawerToggle(event) {
  const open = Boolean(event?.target?.open);
  drawerOpen.value = open;
  if (!open) clear();
}

function updateEntry(index, value) {
  entries.value[index] = value;
  verificationResult.value = null;
}

function addShareField() {
  if (!canAddShare.value) return;
  entries.value = [...entries.value, ''];
  verificationResult.value = null;
}

function removeShareField(index) {
  if (entries.value.length <= 1) return;
  entries.value = entries.value.filter((_, idx) => idx !== index);
  verificationResult.value = null;
}

function runVerification() {
  if (props.disabled) return;
  verificationResult.value = verifyRecoveryBackup({
    input: entries.value,
    checkpoint: props.checkpoint,
    expectedSeed: props.expectedSeed,
    chainId: props.chainId,
  });
}

watch(
  () => props.expectedSeed,
  () => {
    clear();
  },
);

onBeforeUnmount(() => {
  clear();
});

defineExpose({ clear });
</script>

<template>
  <section class="wallet-setting verify-backup-section" aria-labelledby="verify-recovery-heading">
    <details
      class="verify-backup-drawer"
      data-testid="verify-recovery-drawer"
      :open="drawerOpen"
      @toggle="onDrawerToggle"
    >
      <summary id="verify-recovery-heading" data-testid="verify-recovery-toggle">
        <span class="verify-summary-copy">
          <strong>Verify my Recovery Code</strong>
          <span class="small muted">Test your backup without changing this wallet</span>
        </span>
      </summary>

      <div class="verify-backup-body">
        <p class="small muted">
          Paste or type your Recovery Code (or Recovery Shares if split). This check is read-only and never saves, logs, or alters your wallet.
        </p>

        <form class="verify-backup-form" @submit.prevent="runVerification">
          <div
            v-for="(entry, index) in entries"
            :key="index"
            class="verify-entry-field"
          >
            <div class="verify-entry-header">
              <label :for="`verify-recovery-input-${index}`">
                {{ isMultiShare ? `Recovery Share ${index + 1}` : 'Recovery Code or Recovery Shares' }}
              </label>
              <button
                v-if="isMultiShare"
                type="button"
                class="text-button verify-remove-share"
                :data-testid="`verify-recovery-remove-share-${index}`"
                :disabled="disabled"
                @click="removeShareField(index)"
              >
                Remove
              </button>
            </div>
            <textarea
              :id="`verify-recovery-input-${index}`"
              :value="entry"
              :rows="isMultiShare ? 2 : 3"
              maxlength="1629"
              autocomplete="off"
              autocapitalize="off"
              autocorrect="off"
              spellcheck="false"
              data-lpignore="true"
              data-1p-ignore="true"
              :data-testid="index === 0 ? 'verify-recovery-input' : `verify-recovery-share-input-${index}`"
              :placeholder="
                isMultiShare
                  ? `Paste Recovery Share ${index + 1}`
                  : 'ms10vases… or paste Recovery Shares (one per line)'
              "
              :disabled="disabled"
              @input="updateEntry(index, $event.target.value)"
            ></textarea>
          </div>

          <div class="verify-share-controls">
            <button
              v-if="canAddShare"
              type="button"
              class="text-button verify-add-share"
              data-testid="verify-recovery-add-share"
              :disabled="disabled"
              @click="addShareField"
            >
              + Add Recovery Share
            </button>
          </div>

          <p
            v-if="!verificationResult && liveInspection.state === 'incomplete'"
            role="status"
            class="verify-status is-incomplete"
            data-testid="verify-recovery-progress"
          >
            {{ liveInspection.message }}
          </p>

          <div class="actions verify-actions">
            <button
              type="submit"
              class="secondary"
              data-testid="verify-recovery-submit"
              :disabled="disabled || !hasAnyInput"
            >
              Verify
            </button>
            <button
              v-if="hasAnyInput || verificationResult || isMultiShare"
              type="button"
              class="text-button"
              data-testid="verify-recovery-clear"
              :disabled="disabled"
              @click="clear"
            >
              Clear
            </button>
          </div>
        </form>

        <p
          v-if="verificationResult"
          :role="verificationResult.matched ? 'status' : 'alert'"
          class="verify-status"
          :class="{
            'is-match': verificationResult.status === 'match',
            'is-mismatch': verificationResult.status === 'mismatch',
            'is-incomplete': verificationResult.status === 'incomplete',
            'is-invalid':
              verificationResult.status === 'invalid' ||
              verificationResult.status === 'empty' ||
              verificationResult.status === 'locked',
          }"
          data-testid="verify-recovery-result"
        >
          {{ verificationResult.message }}
        </p>
      </div>
    </details>
  </section>
</template>

<style scoped>
.verify-backup-drawer {
  display: grid;
  gap: 0.75rem;
}
.verify-backup-drawer > summary {
  cursor: pointer;
  list-style: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}
.verify-backup-drawer > summary::-webkit-details-marker {
  display: none;
}
.verify-backup-drawer > summary::after {
  content: '▾';
  font-size: 0.9rem;
  color: var(--text-muted, #9ca3af);
  transition: transform 0.15s ease;
}
.verify-backup-drawer[open] > summary::after {
  transform: rotate(180deg);
}
.verify-summary-copy {
  display: grid;
  gap: 0.15rem;
}
.verify-backup-body {
  display: grid;
  gap: 0.75rem;
  padding-top: 0.25rem;
}
.verify-backup-body > p {
  margin: 0;
}
.verify-backup-form {
  display: grid;
  gap: 0.65rem;
}
.verify-entry-field {
  display: grid;
  gap: 0.3rem;
}
.verify-entry-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}
.verify-entry-header label {
  margin: 0;
  font-size: 0.88rem;
  font-weight: 600;
}
.verify-entry-field textarea {
  resize: vertical;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.86rem;
}
.verify-share-controls {
  display: flex;
  align-items: center;
}
.verify-add-share,
.verify-remove-share {
  min-height: 32px;
  padding: 0.15rem 0.35rem;
  font-size: 0.84rem;
}
.verify-actions {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  flex-wrap: wrap;
}
.verify-status {
  margin: 0;
  padding: 0.6rem 0.8rem;
  border-radius: 0.65rem;
  font-size: 0.9rem;
  font-weight: 600;
  border: 1px solid transparent;
}
.verify-status.is-match {
  background: rgba(16, 185, 129, 0.14);
  border-color: rgba(52, 211, 153, 0.45);
  color: #34d399;
}
.verify-status.is-mismatch,
.verify-status.is-invalid {
  background: rgba(239, 68, 68, 0.14);
  border-color: rgba(248, 113, 113, 0.45);
  color: #fca5a5;
}
.verify-status.is-incomplete {
  background: rgba(56, 189, 248, 0.12);
  border-color: rgba(56, 189, 248, 0.35);
  color: #7dd3fc;
}
</style>
