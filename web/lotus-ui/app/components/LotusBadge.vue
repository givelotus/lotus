<script setup lang="ts">
export type LotusBadgeVariant =
  | "neutral"
  | "accent"
  | "success"
  | "warning"
  | "danger"
  | "info"
  | "rose";

export type LotusBadgeSize = "sm" | "md";

withDefaults(
  defineProps<{
    variant?: LotusBadgeVariant;
    size?: LotusBadgeSize;
    dot?: boolean;
  }>(),
  {
    variant: "neutral",
    size: "md",
    dot: false,
  },
);
</script>

<template>
  <span
    class="lotus-badge"
    :class="[`lotus-badge--${variant}`, `lotus-badge--${size}`]"
  >
    <span v-if="dot" class="lotus-badge__dot" aria-hidden="true" />
    <slot />
  </span>
</template>

<style scoped>
.lotus-badge {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  width: fit-content;
  gap: 0.375rem;
  border-radius: var(--lotus-radius-pill, 9999px);
  border: 1px solid transparent;
  font-family: var(--lotus-font-sans, sans-serif);
  font-weight: var(--lotus-weight-semibold, 600);
  line-height: 1.2;
  white-space: nowrap;
}

.lotus-badge--sm {
  font-size: var(--lotus-text-xs, 0.75rem);
  padding: 0.15rem 0.5rem;
}

.lotus-badge--md {
  font-size: var(--lotus-text-xs, 0.75rem);
  padding: 0.25rem 0.65rem;
}

.lotus-badge__dot {
  width: 0.45rem;
  height: 0.45rem;
  border-radius: 9999px;
  background-color: currentColor;
  flex-shrink: 0;
}

.lotus-badge--neutral {
  background-color: var(--lotus-surface-subtle, #f6f3f8);
  color: var(--lotus-ink-secondary, #4b4252);
  border-color: var(--lotus-border, #ddd5e0);
}

.lotus-badge--accent {
  background-color: var(--lotus-accent-bg, #f7eefa);
  color: var(--lotus-accent-text, var(--ui-accent-text));
  border-color: var(--lotus-accent-border, #d9b3e3);
}

.lotus-badge--success {
  background-color: var(--lotus-success-bg, #eaf4ef);
  color: var(--lotus-success-text, #1f513b);
  border-color: var(--lotus-success-border, #b7dbc9);
}

.lotus-badge--warning {
  background-color: var(--lotus-warning-bg, #fef3c7);
  color: var(--lotus-warning-text, #92400e);
  border-color: var(--lotus-warning-border, #f59e0b);
}

.lotus-badge--danger {
  background-color: var(--lotus-danger-bg, #fee2e2);
  color: var(--lotus-danger-text, #991b1b);
  border-color: var(--lotus-danger-border, #fca5a5);
}

.lotus-badge--info {
  background-color: var(--lotus-info-bg, #ebf5fc);
  color: var(--lotus-info-text, #114f7c);
  border-color: var(--lotus-info-border, #a6d1f0);
}

.lotus-badge--rose {
  background-color: var(--lotus-rose-bg, #f9eff1);
  color: var(--lotus-rose-text, #8f3d4d);
  border-color: var(--lotus-rose-border, #e5c2c9);
}
</style>
