<script setup lang="ts">
import { onBeforeUnmount, ref } from "vue";

const props = withDefaults(
  defineProps<{
    src?: string;
    alt?: string;
    title?: string;
    caption?: string;
    amount?: string;
    size?: number;
    copyValue?: string;
    copyLabel?: string;
    copiedLabel?: string;
  }>(),
  {
    src: undefined,
    alt: "Lotus payment QR code",
    title: undefined,
    caption: undefined,
    amount: undefined,
    size: 220,
    copyValue: undefined,
    copyLabel: "Copy",
    copiedLabel: "Copied ✓",
  },
);

const emit = defineEmits<{
  copied: [value: string];
}>();

const copied = ref(false);
let resetTimer: ReturnType<typeof setTimeout> | undefined;

async function handleCopy() {
  if (!props.copyValue) return;
  const trimmed = props.copyValue.trim();
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(trimmed);
    }
    copied.value = true;
    emit("copied", trimmed);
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
  <figure class="lotus-payment-qr">
    <div v-if="title || amount" class="lotus-payment-qr__header">
      <h3 v-if="title" class="lotus-payment-qr__title">{{ title }}</h3>
      <p v-if="amount" class="lotus-payment-qr__amount lotus-tabular">{{ amount }}</p>
    </div>

    <div
      class="lotus-payment-qr__frame"
      :style="{ width: `${size}px`, height: `${size}px` }"
    >
      <slot>
        <img
          v-if="src"
          :src="src"
          :alt="alt"
          :width="size"
          :height="size"
          class="lotus-payment-qr__img"
          decoding="async"
        >
      </slot>
    </div>

    <figcaption v-if="caption || $slots.caption" class="lotus-payment-qr__caption">
      <slot name="caption">{{ caption }}</slot>
    </figcaption>

    <div v-if="$slots.actions || copyValue" class="lotus-payment-qr__actions">
      <slot name="actions">
        <button
          v-if="copyValue"
          type="button"
          class="lotus-payment-qr__copy"
          :class="{ 'lotus-payment-qr__copy--done': copied }"
          @click="handleCopy"
        >
          {{ copied ? copiedLabel : copyLabel }}
        </button>
      </slot>
    </div>

    <span class="lotus-sr-only" role="status" aria-live="polite">
      {{ copied ? copiedLabel : "" }}
    </span>
  </figure>
</template>

<style scoped>
.lotus-payment-qr {
  margin: 0;
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  gap: var(--lotus-space-3, 0.75rem);
  padding: var(--lotus-space-5, 1.25rem);
  border-radius: var(--lotus-radius-xl, 1.25rem);
  border: 1px solid var(--lotus-border-default, #ddd5e0);
  background-color: var(--lotus-surface-paper, #ffffff);
  color: var(--lotus-ink-primary, #221c25);
  box-shadow: var(--lotus-shadow-sm, 0 1px 2px rgba(34, 28, 37, 0.06));
  font-family: var(--lotus-font-sans, sans-serif);
  max-width: 100%;
  box-sizing: border-box;
}

.lotus-payment-qr__header {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--lotus-space-1, 0.25rem);
  text-align: center;
}

.lotus-payment-qr__title {
  margin: 0;
  font-size: var(--lotus-text-base, 1rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-ink-primary, #221c25);
}

.lotus-payment-qr__amount {
  margin: 0;
  font-size: var(--lotus-text-lg, 1.125rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-accent-text, var(--ui-accent-text));
}

/* Always keep a crisp light quiet-zone around the QR code for dark-mode scan reliability. */
.lotus-payment-qr__frame {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--lotus-space-3, 0.75rem);
  border-radius: var(--lotus-radius-lg, 0.875rem);
  background-color: #ffffff;
  border: 2px solid var(--lotus-border-default, #ddd5e0);
  box-shadow: var(--lotus-shadow-sm, 0 1px 2px rgba(34, 28, 37, 0.06));
  box-sizing: content-box;
  max-width: 100%;
}

.lotus-payment-qr__img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  image-rendering: pixelated;
}

.lotus-payment-qr__caption {
  margin: 0;
  text-align: center;
  font-size: var(--lotus-text-sm, 0.875rem);
  color: var(--lotus-ink-muted, #62586a);
  max-width: 28ch;
  overflow-wrap: anywhere;
}

.lotus-payment-qr__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: var(--lotus-space-2, 0.5rem);
  width: 100%;
}

.lotus-payment-qr__copy {
  padding: 0.45rem 1rem;
  border-radius: var(--lotus-radius-pill, 9999px);
  border: 1px solid var(--lotus-border-strong, #beb2c4);
  background-color: var(--lotus-surface-subtle, #f6f3f8);
  color: var(--lotus-ink-primary, #221c25);
  font-family: var(--lotus-font-sans, sans-serif);
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-semibold, 600);
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
}

.lotus-payment-qr__copy:hover {
  background-color: var(--lotus-accent-bg, #f7eefa);
  border-color: var(--lotus-accent-primary, var(--ui-primary));
  color: var(--lotus-accent-text, var(--ui-accent-text));
}

.lotus-payment-qr__copy:focus-visible {
  outline: var(--lotus-focus-ring, 2px solid #1768a1);
  outline-offset: var(--lotus-focus-offset, 2px);
}

.lotus-payment-qr__copy--done {
  background-color: var(--lotus-success-bg, #eaf4ef);
  border-color: var(--lotus-success-border, #b7dbc9);
  color: var(--lotus-success-text, #1f513b);
}
</style>
