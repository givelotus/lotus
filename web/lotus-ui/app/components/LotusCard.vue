<script setup lang="ts">
export type LotusCardVariant = "default" | "subtle" | "outlined" | "elevated";
export type LotusCardPadding = "none" | "sm" | "md" | "lg";

withDefaults(
  defineProps<{
    as?: string;
    variant?: LotusCardVariant;
    padding?: LotusCardPadding;
  }>(),
  {
    as: "section",
    variant: "default",
    padding: "md",
  },
);
</script>

<template>
  <component
    :is="as"
    class="lotus-card"
    :class="[`lotus-card--${variant}`, `lotus-card--pad-${padding}`]"
  >
    <div v-if="$slots.header" class="lotus-card__header">
      <slot name="header" />
    </div>
    <div class="lotus-card__body">
      <slot />
    </div>
    <div v-if="$slots.footer" class="lotus-card__footer">
      <slot name="footer" />
    </div>
  </component>
</template>

<style scoped>
.lotus-card {
  display: flex;
  flex-direction: column;
  border-radius: var(--lotus-radius-lg, 0.875rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
  background-color: var(--lotus-surface, #ffffff);
  color: var(--lotus-ink, #221c25);
  overflow: hidden;
}

.lotus-card--subtle {
  background-color: var(--lotus-surface-subtle, #f6f3f8);
}

.lotus-card--outlined {
  background-color: transparent;
  border-color: var(--lotus-border-strong, #beb2c4);
}

.lotus-card--elevated {
  background-color: var(--lotus-surface-elevated, #ffffff);
  box-shadow: var(--lotus-shadow-md, 0 6px 20px rgba(34, 28, 37, 0.1));
}

.lotus-card--pad-none .lotus-card__header,
.lotus-card--pad-none .lotus-card__body,
.lotus-card--pad-none .lotus-card__footer {
  padding: 0;
}

.lotus-card--pad-sm .lotus-card__header,
.lotus-card--pad-sm .lotus-card__body,
.lotus-card--pad-sm .lotus-card__footer {
  padding: var(--lotus-space-3, 0.75rem) var(--lotus-space-4, 1rem);
}

.lotus-card--pad-md .lotus-card__header,
.lotus-card--pad-md .lotus-card__body,
.lotus-card--pad-md .lotus-card__footer {
  padding: var(--lotus-space-4, 1rem) var(--lotus-space-5, 1.25rem);
}

.lotus-card--pad-lg .lotus-card__header,
.lotus-card--pad-lg .lotus-card__body,
.lotus-card--pad-lg .lotus-card__footer {
  padding: var(--lotus-space-6, 1.5rem);
}

.lotus-card__header {
  border-bottom: 1px solid var(--lotus-border-subtle, #eae4ed);
}

.lotus-card__footer {
  border-top: 1px solid var(--lotus-border-subtle, #eae4ed);
  background-color: var(--lotus-surface-subtle, #f6f3f8);
}
</style>
