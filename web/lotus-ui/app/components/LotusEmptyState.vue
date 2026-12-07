<script setup lang="ts">
withDefaults(
  defineProps<{
    title: string;
    description?: string;
    icon?: string;
  }>(),
  {
    description: undefined,
    icon: undefined,
  },
);
</script>

<template>
  <div class="lotus-empty" role="status">
    <div v-if="$slots.icon || icon" class="lotus-empty__icon" aria-hidden="true">
      <slot name="icon">{{ icon }}</slot>
    </div>
    <h3 class="lotus-empty__title">{{ title }}</h3>
    <p v-if="description" class="lotus-empty__description">{{ description }}</p>
    <div v-if="$slots.default" class="lotus-empty__content">
      <slot />
    </div>
    <div v-if="$slots.action" class="lotus-empty__action">
      <slot name="action" />
    </div>
  </div>
</template>

<style scoped>
.lotus-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: var(--lotus-space-2, 0.5rem);
  padding: var(--lotus-space-10, 2.5rem) var(--lotus-space-6, 1.5rem);
  border-radius: var(--lotus-radius-lg, 0.875rem);
  border: 1px dashed var(--lotus-border-strong, #beb2c4);
  background-color: var(--lotus-surface-subtle, #f6f3f8);
  color: var(--lotus-ink, #221c25);
}

.lotus-empty__icon {
  font-size: 2rem;
  line-height: 1;
  margin-bottom: var(--lotus-space-1, 0.25rem);
}

.lotus-empty__title {
  margin: 0;
  font-size: var(--lotus-text-lg, 1.125rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-ink, #221c25);
}

.lotus-empty__description {
  margin: 0;
  max-width: 30rem;
  font-size: var(--lotus-text-sm, 0.875rem);
  color: var(--lotus-ink-muted, #62586a);
}

.lotus-empty__action {
  margin-top: var(--lotus-space-3, 0.75rem);
}
</style>
