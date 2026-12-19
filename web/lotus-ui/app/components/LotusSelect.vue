<script setup lang="ts">
import { computed, ref } from "vue";
import {
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectItemIndicator,
  SelectItemText,
  SelectLabel,
  SelectPortal,
  SelectRoot,
  SelectTrigger,
  SelectValue,
  SelectViewport,
} from "reka-ui";
import type { LotusSelectOption } from "../../src/types";

const props = withDefaults(
  defineProps<{
    options: LotusSelectOption[];
    modelValue?: string;
    defaultValue?: string;
    placeholder?: string;
    disabled?: boolean;
    ariaLabel?: string;
    name?: string;
  }>(),
  {
    modelValue: undefined,
    defaultValue: undefined,
    placeholder: "Select an option",
    disabled: false,
    ariaLabel: undefined,
    name: undefined,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

const internalValue = ref<string | undefined>(props.defaultValue);

const activeValue = computed(() =>
  props.modelValue !== undefined ? props.modelValue : internalValue.value,
);

const selectedLabel = computed(() => {
  const val = activeValue.value;
  if (val === undefined) return "";
  return props.options.find((opt) => opt.value === val)?.label ?? "";
});

function onUpdateModelValue(val: unknown) {
  const next = String(val);
  internalValue.value = next;
  emit("update:modelValue", next);
}

const groupedOptions = computed(() => {
  const groups = new Map<string, LotusSelectOption[]>();
  for (const opt of props.options) {
    const key = opt.group ?? "";
    const existing = groups.get(key) ?? [];
    existing.push(opt);
    groups.set(key, existing);
  }
  return Array.from(groups.entries());
});
</script>

<template>
  <SelectRoot
    :model-value="modelValue"
    :default-value="modelValue === undefined ? defaultValue : undefined"
    :disabled="disabled"
    :name="name"
    @update:model-value="onUpdateModelValue"
  >
    <SelectTrigger class="lotus-select__trigger" :aria-label="ariaLabel">
      <SelectValue :placeholder="placeholder" class="lotus-select__value">
        {{ selectedLabel || placeholder }}
      </SelectValue>
      <svg
        class="lotus-select__chevron"
        viewBox="0 0 24 24"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        aria-hidden="true"
      >
        <path d="m6 9 6 6 6-6" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </SelectTrigger>

    <SelectPortal>
      <SelectContent class="lotus-select__content" position="popper" :side-offset="6">
        <SelectViewport class="lotus-select__viewport">
          <template v-for="[groupName, groupItems] in groupedOptions" :key="groupName">
            <SelectGroup v-if="groupName">
              <SelectLabel class="lotus-select__group-label">
                {{ groupName }}
              </SelectLabel>
              <SelectItem
                v-for="opt in groupItems"
                :key="opt.value"
                :value="opt.value"
                :disabled="opt.disabled"
                class="lotus-select__item"
              >
                <SelectItemText>{{ opt.label }}</SelectItemText>
                <SelectItemIndicator class="lotus-select__check" aria-hidden="true">
                  ✓
                </SelectItemIndicator>
              </SelectItem>
            </SelectGroup>
            <template v-else>
              <SelectItem
                v-for="opt in groupItems"
                :key="opt.value"
                :value="opt.value"
                :disabled="opt.disabled"
                class="lotus-select__item"
              >
                <SelectItemText>{{ opt.label }}</SelectItemText>
                <SelectItemIndicator class="lotus-select__check" aria-hidden="true">
                  ✓
                </SelectItemIndicator>
              </SelectItem>
            </template>
          </template>
        </SelectViewport>
      </SelectContent>
    </SelectPortal>
  </SelectRoot>
</template>

<style>
.lotus-select__trigger {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--lotus-space-3, 0.75rem);
  min-width: 11rem;
  min-height: 2.75rem;
  padding: 0.45rem 0.85rem;
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
  background-color: var(--lotus-surface, #ffffff);
  color: var(--lotus-ink, #221c25);
  font-family: var(--lotus-font-sans, sans-serif);
  font-size: var(--lotus-text-sm, 0.875rem);
  cursor: pointer;
  transition: border-color 150ms ease, background-color 150ms ease;
}

.lotus-select__trigger:hover:not(:disabled) {
  border-color: var(--lotus-border-strong, #beb2c4);
}

.lotus-select__trigger:focus-visible {
  outline: var(--lotus-focus-ring, 2px solid #1768a1);
  outline-offset: var(--lotus-focus-offset, 2px);
}

.lotus-select__trigger:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.lotus-select__trigger[data-placeholder] {
  color: var(--lotus-ink-muted, #62586a);
}

.lotus-select__value {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.lotus-select__chevron {
  flex-shrink: 0;
  color: var(--lotus-ink-muted, #62586a);
}

.lotus-select__content {
  z-index: var(--lotus-z-dropdown, 50);
  min-width: var(--reka-select-trigger-width, 11rem);
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
  background-color: var(--lotus-surface-elevated, #ffffff);
  color: var(--lotus-ink, #221c25);
  box-shadow: var(--lotus-shadow-md, 0 6px 20px rgba(34, 28, 37, 0.1));
  overflow: hidden;
  font-family: var(--lotus-font-sans, sans-serif);
}

.lotus-select__viewport {
  padding: 0.3rem;
}

.lotus-select__group-label {
  padding: 0.35rem 0.65rem;
  font-size: var(--lotus-text-xs, 0.75rem);
  font-weight: var(--lotus-weight-semibold, 600);
  color: var(--lotus-ink-muted, #62586a);
}

.lotus-select__item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--lotus-space-2, 0.5rem);
  padding: 0.45rem 0.65rem;
  border-radius: var(--lotus-radius-sm, 0.375rem);
  font-size: var(--lotus-text-sm, 0.875rem);
  color: var(--lotus-ink, #221c25);
  cursor: pointer;
  outline: none;
  user-select: none;
}

.lotus-select__item[data-highlighted] {
  background-color: var(--lotus-accent-bg, #f7eefa);
  color: var(--lotus-accent-text, var(--ui-accent-text));
}

.lotus-select__item[data-disabled] {
  opacity: 0.45;
  cursor: not-allowed;
}

.lotus-select__check {
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-accent-text, var(--ui-accent-text));
}

@media (max-width: 1180px) {
  .lotus-select__item {
    min-height: 2.75rem;
  }
}
</style>
