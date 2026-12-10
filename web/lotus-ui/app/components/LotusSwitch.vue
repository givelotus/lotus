<script setup lang="ts">
import { useId } from "vue";
import { SwitchRoot, SwitchThumb } from "reka-ui";

const props = withDefaults(
  defineProps<{
    modelValue?: boolean;
    defaultValue?: boolean;
    label?: string;
    description?: string;
    disabled?: boolean;
    id?: string;
    name?: string;
  }>(),
  {
    modelValue: undefined,
    defaultValue: false,
    label: undefined,
    description: undefined,
    disabled: false,
    id: undefined,
    name: undefined,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
}>();

const fallbackId = useId();
const controlId = props.id ?? fallbackId;
</script>

<template>
  <div class="lotus-switch-row" :class="{ 'lotus-switch-row--disabled': disabled }">
    <SwitchRoot
      :id="controlId"
      :model-value="modelValue"
      :default-value="modelValue === undefined ? defaultValue : undefined"
      :disabled="disabled"
      :name="name"
      class="lotus-switch"
      @update:model-value="(val) => emit('update:modelValue', Boolean(val))"
    >
      <SwitchThumb class="lotus-switch__thumb" />
    </SwitchRoot>

    <div v-if="label || description || $slots.default" class="lotus-switch__text">
      <label :for="controlId" class="lotus-switch__label">
        <slot>{{ label }}</slot>
      </label>
      <p v-if="description" class="lotus-switch__description">{{ description }}</p>
    </div>
  </div>
</template>

<style scoped>
.lotus-switch-row {
  display: inline-flex;
  align-items: flex-start;
  gap: var(--lotus-space-3, 0.75rem);
}

.lotus-switch-row--disabled {
  opacity: 0.55;
}

.lotus-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 2.75rem;
  height: 1.5rem;
  padding: 0.125rem;
  border-radius: var(--lotus-radius-pill, 9999px);
  border: 1px solid var(--lotus-border-strong, #beb2c4);
  background-color: var(--lotus-surface-muted, #efebf2);
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 160ms ease, border-color 160ms ease;
}

.lotus-switch[data-state="checked"] {
  background-color: var(--lotus-accent, var(--ui-accent));
  border-color: var(--lotus-accent, var(--ui-accent));
}

.lotus-switch:focus-visible {
  outline: var(--lotus-focus-ring, 2px solid #1768a1);
  outline-offset: var(--lotus-focus-offset, 2px);
}

.lotus-switch:disabled {
  cursor: not-allowed;
}

.lotus-switch__thumb {
  display: block;
  width: 1.125rem;
  height: 1.125rem;
  border-radius: var(--lotus-radius-pill, 9999px);
  background-color: var(--lotus-surface, #ffffff);
  box-shadow: var(--lotus-shadow-sm, 0 1px 2px rgba(34, 28, 37, 0.16));
  transform: translateX(0);
  transition: transform 160ms cubic-bezier(0.22, 1, 0.36, 1);
}

.lotus-switch[data-state="checked"] .lotus-switch__thumb {
  transform: translateX(1.25rem);
}

.lotus-switch__text {
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
}

.lotus-switch__label {
  font-family: var(--lotus-font-sans, sans-serif);
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-semibold, 600);
  color: var(--lotus-ink, #221c25);
  cursor: pointer;
}

.lotus-switch__description {
  margin: 0;
  font-size: var(--lotus-text-xs, 0.75rem);
  color: var(--lotus-ink-muted, #62586a);
}
</style>
