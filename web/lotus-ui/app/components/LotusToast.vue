<script setup lang="ts">
import {
  ToastAction,
  ToastClose,
  ToastDescription,
  ToastProvider,
  ToastRoot,
  ToastTitle,
  ToastViewport,
} from "reka-ui";

export type LotusToastVariant = "info" | "success" | "warning" | "danger";

withDefaults(
  defineProps<{
    open?: boolean;
    title: string;
    description?: string;
    variant?: LotusToastVariant;
    duration?: number;
    actionLabel?: string;
    closeLabel?: string;
  }>(),
  {
    open: false,
    description: undefined,
    variant: "info",
    duration: 5000,
    actionLabel: undefined,
    closeLabel: "Dismiss notification",
  },
);

const emit = defineEmits<{
  "update:open": [open: boolean];
  action: [];
}>();
</script>

<template>
  <ToastProvider :duration="duration">
    <ToastRoot
      :open="open"
      class="lotus-toast"
      :class="`lotus-toast--${variant}`"
      @update:open="(val) => emit('update:open', val)"
    >
      <div class="lotus-toast__body">
        <ToastTitle class="lotus-toast__title">{{ title }}</ToastTitle>
        <ToastDescription v-if="description" class="lotus-toast__description">
          {{ description }}
        </ToastDescription>
      </div>

      <div class="lotus-toast__actions">
        <ToastAction
          v-if="actionLabel"
          :alt-text="actionLabel"
          class="lotus-toast__action"
          @click="emit('action')"
        >
          {{ actionLabel }}
        </ToastAction>
        <ToastClose class="lotus-toast__close" :aria-label="closeLabel">
          ×
        </ToastClose>
      </div>
    </ToastRoot>
    <ToastViewport class="lotus-toast__viewport" />
  </ToastProvider>
</template>

<style>
.lotus-toast__viewport {
  position: fixed;
  bottom: 0;
  right: 0;
  z-index: var(--lotus-z-toast, 70);
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-2, 0.5rem);
  width: min(92vw, 24rem);
  padding: var(--lotus-space-4, 1rem);
  margin: 0;
  list-style: none;
  outline: none;
}

.lotus-toast {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--lotus-space-3, 0.75rem);
  padding: var(--lotus-space-4, 1rem);
  border-radius: var(--lotus-radius-lg, 0.875rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
  background-color: var(--lotus-surface-elevated, #ffffff);
  color: var(--lotus-ink, #221c25);
  box-shadow: var(--lotus-shadow-lg, 0 16px 40px rgba(34, 28, 37, 0.16));
  font-family: var(--lotus-font-sans, sans-serif);
}

.lotus-toast--success {
  border-color: var(--lotus-success-border, #b7dbc9);
  background-color: var(--lotus-success-bg, #eaf4ef);
  color: var(--lotus-success-text, #1f513b);
}

.lotus-toast--warning {
  border-color: var(--lotus-warning-border, #f59e0b);
  background-color: var(--lotus-warning-bg, #fef3c7);
  color: var(--lotus-warning-text, #92400e);
}

.lotus-toast--danger {
  border-color: var(--lotus-danger-border, #fca5a5);
  background-color: var(--lotus-danger-bg, #fee2e2);
  color: var(--lotus-danger-text, #991b1b);
}

.lotus-toast--info {
  border-color: var(--lotus-info-border, #a6d1f0);
  background-color: var(--lotus-info-bg, #ebf5fc);
  color: var(--lotus-info-text, #114f7c);
}

.lotus-toast__body {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
}

.lotus-toast__title {
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-bold, 700);
}

.lotus-toast__description {
  font-size: var(--lotus-text-xs, 0.75rem);
  opacity: 0.9;
}

.lotus-toast__actions {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  flex-shrink: 0;
}

.lotus-toast__action {
  padding: 0.25rem 0.6rem;
  border-radius: var(--lotus-radius-sm, 0.375rem);
  border: 1px solid currentColor;
  background: transparent;
  color: inherit;
  font-size: var(--lotus-text-xs, 0.75rem);
  font-weight: var(--lotus-weight-semibold, 600);
  cursor: pointer;
}

.lotus-toast__close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.5rem;
  height: 1.5rem;
  border: none;
  border-radius: var(--lotus-radius-pill, 9999px);
  background: transparent;
  color: inherit;
  font-size: 1.1rem;
  cursor: pointer;
}
</style>
