<script setup lang="ts">
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  DialogTrigger,
} from "reka-ui";

export type LotusDialogSize = "sm" | "md" | "lg" | "drawer";

withDefaults(
  defineProps<{
    open?: boolean;
    defaultOpen?: boolean;
    title: string;
    description?: string;
    size?: LotusDialogSize;
    closeLabel?: string;
    modal?: boolean;
    zIndex?: number;
  }>(),
  {
    open: undefined,
    defaultOpen: false,
    description: undefined,
    size: "md",
    closeLabel: "Close dialog",
    modal: true,
    zIndex: undefined,
  },
);

const emit = defineEmits<{
  "update:open": [open: boolean];
}>();
</script>

<template>
  <DialogRoot
    :open="open"
    :default-open="open === undefined ? defaultOpen : undefined"
    :modal="modal"
    @update:open="(val) => emit('update:open', val)"
  >
    <DialogTrigger v-if="$slots.trigger" as-child>
      <slot name="trigger" />
    </DialogTrigger>

    <DialogPortal>
      <DialogOverlay
        class="lotus-dialog__overlay"
        :style="zIndex !== undefined ? { zIndex: String(zIndex) } : undefined"
      />
      <DialogContent
        class="lotus-dialog__content"
        :class="`lotus-dialog__content--${size}`"
        :style="zIndex !== undefined ? { zIndex: String(zIndex + 1) } : undefined"
      >
        <div class="lotus-dialog__header">
          <div class="lotus-dialog__headings">
            <DialogTitle class="lotus-dialog__title">{{ title }}</DialogTitle>
            <DialogDescription v-if="description" class="lotus-dialog__description">
              {{ description }}
            </DialogDescription>
          </div>
          <DialogClose class="lotus-dialog__close" :aria-label="closeLabel">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <path d="M18 6 6 18M6 6l12 12" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </DialogClose>
        </div>

        <div class="lotus-dialog__body">
          <slot />
        </div>

        <div v-if="$slots.footer" class="lotus-dialog__footer">
          <slot name="footer" />
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style>
.lotus-dialog__overlay {
  position: fixed;
  inset: 0;
  z-index: var(--lotus-z-modal, 60);
  background-color: var(--lotus-surface-overlay, rgba(24, 20, 29, 0.56));
  backdrop-filter: blur(2px);
}

.lotus-dialog__content {
  position: fixed;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  z-index: var(--lotus-z-modal, 60);
  display: flex;
  flex-direction: column;
  width: min(92vw, 32rem);
  max-height: 85vh;
  border-radius: var(--lotus-radius-xl, 1.25rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
  background-color: var(--lotus-surface-elevated, #ffffff);
  color: var(--lotus-ink, #221c25);
  box-shadow: var(--lotus-shadow-lg, 0 16px 40px rgba(34, 28, 37, 0.16));
  overflow: hidden;
  font-family: var(--lotus-font-sans, sans-serif);
}

.lotus-dialog__content--sm {
  width: min(92vw, 24rem);
}

.lotus-dialog__content--md {
  width: min(92vw, 34rem);
}

.lotus-dialog__content--lg {
  width: min(94vw, 48rem);
}

.lotus-dialog__content--drawer {
  top: 0;
  right: 0;
  left: auto;
  bottom: 0;
  transform: none;
  width: min(88vw, 22rem);
  max-height: 100vh;
  border-radius: 0;
  border-top: none;
  border-right: none;
  border-bottom: none;
}

.lotus-dialog__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--lotus-space-3, 0.75rem);
  padding: var(--lotus-space-5, 1.25rem) var(--lotus-space-6, 1.5rem);
  border-bottom: 1px solid var(--lotus-border-subtle, #eae4ed);
}

.lotus-dialog__headings {
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-1, 0.25rem);
}

.lotus-dialog__title {
  margin: 0;
  font-size: var(--lotus-text-lg, 1.125rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-ink, #221c25);
}

.lotus-dialog__description {
  margin: 0;
  font-size: var(--lotus-text-sm, 0.875rem);
  color: var(--lotus-ink-muted, #62586a);
}

.lotus-dialog__close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 2rem;
  height: 2rem;
  border-radius: var(--lotus-radius-pill, 9999px);
  border: 1px solid transparent;
  background: transparent;
  color: var(--lotus-ink-muted, #62586a);
  cursor: pointer;
  flex-shrink: 0;
}

.lotus-dialog__close:hover {
  background-color: var(--lotus-surface-subtle, #f6f3f8);
  color: var(--lotus-ink, #221c25);
}

.lotus-dialog__close:focus-visible {
  outline: var(--lotus-focus-ring, 2px solid #1768a1);
  outline-offset: var(--lotus-focus-offset, 2px);
}

.lotus-dialog__body {
  padding: var(--lotus-space-5, 1.25rem) var(--lotus-space-6, 1.5rem);
  overflow-y: auto;
  flex: 1 1 auto;
}

.lotus-dialog__footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--lotus-space-2, 0.5rem);
  padding: var(--lotus-space-4, 1rem) var(--lotus-space-6, 1.5rem);
  border-top: 1px solid var(--lotus-border-subtle, #eae4ed);
  background-color: var(--lotus-surface-subtle, #f6f3f8);
}
</style>
