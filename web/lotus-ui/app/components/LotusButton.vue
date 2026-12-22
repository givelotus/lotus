<script setup lang="ts">
import { computed } from "vue";
import { Primitive } from "reka-ui";

export type LotusButtonVariant =
  | "primary"
  | "secondary"
  | "outline"
  | "ghost"
  | "danger";

export type LotusButtonSize = "sm" | "md" | "lg";

const props = withDefaults(
  defineProps<{
    variant?: LotusButtonVariant;
    size?: LotusButtonSize;
    as?: string;
    asChild?: boolean;
    href?: string;
    type?: "button" | "submit" | "reset";
    disabled?: boolean;
    loading?: boolean;
    block?: boolean;
  }>(),
  {
    variant: "primary",
    size: "md",
    as: undefined,
    asChild: false,
    href: undefined,
    type: "button",
    disabled: false,
    loading: false,
    block: false,
  },
);

const resolvedAs = computed(() => props.as ?? (props.href ? "a" : "button"));
const isButtonElement = computed(
  () => !props.asChild && resolvedAs.value === "button",
);
const isDisabled = computed(() => props.disabled || props.loading);
</script>

<template>
  <Primitive
    :as="resolvedAs"
    :as-child="asChild"
    :href="href"
    :type="isButtonElement ? type : undefined"
    :disabled="isButtonElement ? isDisabled : undefined"
    :aria-disabled="!isButtonElement && isDisabled ? 'true' : undefined"
    :aria-busy="loading ? 'true' : undefined"
    class="lotus-btn"
    :class="[
      `lotus-btn--${variant}`,
      `lotus-btn--${size}`,
      { 'lotus-btn--block': block, 'lotus-btn--loading': loading },
    ]"
  >
    <span v-if="loading" class="lotus-btn__spinner" aria-hidden="true" />
    <slot />
  </Primitive>
</template>

<style scoped>
.lotus-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--lotus-space-2, 0.5rem);
  font-family: var(--lotus-font-sans, sans-serif);
  font-weight: var(--lotus-weight-semibold, 600);
  line-height: 1.2;
  text-decoration: none;
  border-radius: var(--lotus-radius-pill, 9999px);
  border: 1px solid transparent;
  cursor: pointer;
  transition:
    background-color 150ms ease,
    border-color 150ms ease,
    color 150ms ease,
    box-shadow 150ms ease,
    opacity 150ms ease;
  white-space: nowrap;
  user-select: none;
}

.lotus-btn:focus-visible {
  outline: var(--lotus-focus-ring, 2px solid #1768a1);
  outline-offset: var(--lotus-focus-offset, 2px);
}

.lotus-btn:disabled,
.lotus-btn[aria-disabled="true"] {
  opacity: 0.55;
  cursor: not-allowed;
  pointer-events: none;
}

.lotus-btn--block {
  width: 100%;
}

/* Sizes */
.lotus-btn--sm {
  font-size: var(--lotus-text-sm, 0.875rem);
  padding: 0.4rem 0.875rem;
  min-height: 2rem;
}

.lotus-btn--md {
  font-size: var(--lotus-text-sm, 0.875rem);
  padding: 0.6rem 1.25rem;
  min-height: 2.5rem;
}

.lotus-btn--lg {
  font-size: var(--lotus-text-base, 1rem);
  padding: 0.75rem 1.5rem;
  min-height: 2.875rem;
}

/* Variants */
.lotus-btn--primary {
  background-color: var(--lotus-accent, var(--ui-accent));
  color: var(--lotus-on-accent, #ffffff);
}

.lotus-btn--primary:hover:not(:disabled) {
  background-color: var(--lotus-accent-hover, #510063);
}

.lotus-btn--secondary {
  background-color: var(--lotus-surface-subtle, #f6f3f8);
  color: var(--lotus-ink, #221c25);
  border-color: var(--lotus-border, #ddd5e0);
}

.lotus-btn--secondary:hover:not(:disabled) {
  background-color: var(--lotus-surface-muted, #efebf2);
  border-color: var(--lotus-border-strong, #beb2c4);
}

.lotus-btn--outline {
  background-color: transparent;
  color: var(--lotus-accent-text, var(--ui-accent-text));
  border-color: var(--lotus-accent-border, #d9b3e3);
}

.lotus-btn--outline:hover:not(:disabled) {
  background-color: var(--lotus-accent-bg, #f7eefa);
  border-color: var(--lotus-accent, var(--ui-accent));
}

.lotus-btn--ghost {
  background-color: transparent;
  color: var(--lotus-ink, #221c25);
}

.lotus-btn--ghost:hover:not(:disabled) {
  background-color: var(--lotus-surface-subtle, #f6f3f8);
}

.lotus-btn--danger {
  background-color: var(--lotus-danger, #b91c1c);
  color: #ffffff;
}

.lotus-btn--danger:hover:not(:disabled) {
  filter: brightness(0.92);
}

.lotus-btn__spinner {
  width: 0.9em;
  height: 0.9em;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: 9999px;
  animation: lotus-spin 0.7s linear infinite;
}

@keyframes lotus-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
