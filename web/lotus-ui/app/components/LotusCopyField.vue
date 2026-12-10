<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { truncateAddress } from "../../src/utils/format";

const props = withDefaults(
  defineProps<{
    value: string;
    label?: string;
    copyLabel?: string;
    copiedLabel?: string;
    truncate?: boolean;
    monospace?: boolean;
  }>(),
  {
    label: undefined,
    copyLabel: "Copy",
    copiedLabel: "Copied",
    truncate: false,
    monospace: true,
  },
);

const emit = defineEmits<{
  copied: [value: string];
}>();

const copied = ref(false);
let resetTimer: ReturnType<typeof setTimeout> | undefined;

const displayValue = computed(() =>
  props.truncate ? truncateAddress(props.value) : props.value,
);

async function handleCopy() {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(props.value);
    }
    copied.value = true;
    emit("copied", props.value);
    if (resetTimer) clearTimeout(resetTimer);
    resetTimer = setTimeout(() => {
      copied.value = false;
    }, 2000);
  } catch {
    copied.value = false;
  }
}

onBeforeUnmount(() => {
  if (resetTimer) clearTimeout(resetTimer);
});
</script>

<template>
  <div class="lotus-copy-field">
    <span v-if="label" class="lotus-copy-field__label">{{ label }}</span>
    <div class="lotus-copy-field__row">
      <code
        class="lotus-copy-field__value"
        :class="{
          'lotus-copy-field__value--mono': monospace,
          'lotus-copy-field__value--truncate': truncate,
        }"
        :title="value"
      >
        {{ displayValue }}
      </code>
      <button
        type="button"
        class="lotus-copy-field__btn"
        :aria-label="copied ? copiedLabel : copyLabel"
        @click="handleCopy"
      >
        {{ copied ? copiedLabel : copyLabel }}
      </button>
    </div>
    <span class="lotus-sr-only" role="status" aria-live="polite">
      {{ copied ? copiedLabel : "" }}
    </span>
  </div>
</template>

<style scoped>
.lotus-copy-field {
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-1, 0.25rem);
  width: 100%;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
}

.lotus-copy-field__label {
  font-size: var(--lotus-text-xs, 0.75rem);
  font-weight: var(--lotus-weight-semibold, 600);
  color: var(--lotus-ink-muted, #62586a);
}

.lotus-copy-field__row {
  display: flex;
  align-items: center;
  gap: var(--lotus-space-2, 0.5rem);
  padding: 0.375rem 0.5rem 0.375rem 0.75rem;
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
  background-color: var(--lotus-surface-subtle, #f6f3f8);
  width: 100%;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
}

.lotus-copy-field__value {
  flex: 1 1 auto;
  min-width: 0;
  overflow-wrap: anywhere;
  word-break: break-word;
  white-space: normal;
  font-size: var(--lotus-text-sm, 0.875rem);
  line-height: 1.4;
  color: var(--lotus-ink, #221c25);
  background: transparent;
}

.lotus-copy-field__value--truncate {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  overflow-wrap: normal;
  word-break: normal;
}

.lotus-copy-field__value--mono {
  font-family: var(--lotus-font-mono, monospace);
}

.lotus-copy-field__btn {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 2.25rem;
  padding: 0.375rem 0.75rem;
  border-radius: var(--lotus-radius-sm, 0.375rem);
  border: 1px solid var(--lotus-border-strong, #beb2c4);
  background-color: var(--lotus-surface, #ffffff);
  color: var(--lotus-ink, #221c25);
  font-family: var(--lotus-font-sans, sans-serif);
  font-size: var(--lotus-text-xs, 0.75rem);
  font-weight: var(--lotus-weight-semibold, 600);
  cursor: pointer;
  transition: background-color 150ms ease, border-color 150ms ease;
}

.lotus-copy-field__btn:hover {
  background-color: var(--lotus-accent-bg, #f7eefa);
  border-color: var(--lotus-accent, var(--ui-accent));
  color: var(--lotus-accent-text, var(--ui-accent-text));
}

.lotus-copy-field__btn:focus-visible {
  outline: var(--lotus-focus-ring, 2px solid #1768a1);
  outline-offset: var(--lotus-focus-offset, 2px);
}
</style>
