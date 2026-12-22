<script setup lang="ts">
import {
  AccordionContent,
  AccordionHeader,
  AccordionItem,
  AccordionRoot,
  AccordionTrigger,
} from "reka-ui";
import type { LotusAccordionItem } from "../../src/types";

withDefaults(
  defineProps<{
    items: LotusAccordionItem[];
    type?: "single" | "multiple";
    collapsible?: boolean;
    modelValue?: string | string[];
    defaultValue?: string | string[];
  }>(),
  {
    type: "single",
    collapsible: true,
    modelValue: undefined,
    defaultValue: undefined,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: string | string[] | undefined];
}>();
</script>

<template>
  <AccordionRoot
    :type="type"
    :collapsible="type === 'single' ? collapsible : undefined"
    :model-value="modelValue"
    :default-value="modelValue === undefined ? defaultValue : undefined"
    class="lotus-accordion"
    @update:model-value="(val) => emit('update:modelValue', val)"
  >
    <AccordionItem
      v-for="item in items"
      :key="item.value"
      :value="item.value"
      :disabled="item.disabled"
      class="lotus-accordion__item"
    >
      <AccordionHeader class="lotus-accordion__header">
        <AccordionTrigger class="lotus-accordion__trigger">
          <span class="lotus-accordion__title">{{ item.title }}</span>
          <svg
            class="lotus-accordion__chevron"
            viewBox="0 0 24 24"
            width="18"
            height="18"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <path d="m6 9 6 6 6-6" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </AccordionTrigger>
      </AccordionHeader>

      <AccordionContent class="lotus-accordion__content">
        <div class="lotus-accordion__body">
          <slot :name="`item-${item.value}`" :item="item">
            <slot name="content" :item="item">
              {{ item.content }}
            </slot>
          </slot>
        </div>
      </AccordionContent>
    </AccordionItem>
  </AccordionRoot>
</template>

<style scoped>
.lotus-accordion {
  display: flex;
  flex-direction: column;
  border-radius: var(--lotus-radius-lg, 0.875rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
  background-color: var(--lotus-surface, #ffffff);
  overflow: hidden;
}

.lotus-accordion__item + .lotus-accordion__item {
  border-top: 1px solid var(--lotus-border-subtle, #eae4ed);
}

.lotus-accordion__header {
  margin: 0;
  display: flex;
}

.lotus-accordion__trigger {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--lotus-space-3, 0.75rem);
  width: 100%;
  padding: var(--lotus-space-4, 1rem) var(--lotus-space-5, 1.25rem);
  border: none;
  background: transparent;
  color: var(--lotus-ink, #221c25);
  font-family: var(--lotus-font-sans, sans-serif);
  font-size: var(--lotus-text-base, 1rem);
  font-weight: var(--lotus-weight-semibold, 600);
  text-align: left;
  cursor: pointer;
  transition: background-color 150ms ease, color 150ms ease;
}

.lotus-accordion__trigger:hover:not(:disabled) {
  background-color: var(--lotus-surface-subtle, #f6f3f8);
}

.lotus-accordion__trigger:focus-visible {
  outline: var(--lotus-focus-ring, 2px solid #1768a1);
  outline-offset: -2px;
}

.lotus-accordion__trigger:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.lotus-accordion__chevron {
  flex-shrink: 0;
  color: var(--lotus-ink-muted, #62586a);
  transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
}

.lotus-accordion__trigger[data-state="open"] .lotus-accordion__chevron {
  transform: rotate(180deg);
  color: var(--lotus-accent-text, var(--ui-accent-text));
}

.lotus-accordion__content {
  overflow: hidden;
  color: var(--lotus-ink-secondary, #4b4252);
  font-size: var(--lotus-text-sm, 0.875rem);
  line-height: var(--lotus-leading-relaxed, 1.65);
}

.lotus-accordion__body {
  padding: 0 var(--lotus-space-5, 1.25rem) var(--lotus-space-4, 1rem);
}
</style>
