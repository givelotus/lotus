<script setup lang="ts">
import {
  TabsContent,
  TabsList,
  TabsRoot,
  TabsTrigger,
} from "reka-ui";
import type { LotusTabItem } from "../../src/types";

const props = withDefaults(
  defineProps<{
    items: LotusTabItem[];
    modelValue?: string;
    defaultValue?: string;
    orientation?: "horizontal" | "vertical";
    ariaLabel?: string;
    /** Keep hidden tabs in the page, so that what was typed in them stays. */
    keepMounted?: boolean;
  }>(),
  {
    modelValue: undefined,
    defaultValue: undefined,
    orientation: "horizontal",
    ariaLabel: undefined,
    keepMounted: false,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

const fallbackDefault = props.defaultValue ?? props.items[0]?.value;
</script>

<template>
  <TabsRoot
    :model-value="modelValue"
    :default-value="modelValue === undefined ? fallbackDefault : undefined"
    :orientation="orientation"
    :unmount-on-hide="!keepMounted"
    class="lotus-tabs"
    :class="`lotus-tabs--${orientation}`"
    @update:model-value="(val) => emit('update:modelValue', String(val))"
  >
    <TabsList class="lotus-tabs__list" :aria-label="ariaLabel">
      <TabsTrigger
        v-for="item in items"
        :key="item.value"
        :value="item.value"
        :disabled="item.disabled"
        class="lotus-tabs__trigger"
      >
        <span>{{ item.label }}</span>
        <span v-if="item.badge !== undefined" class="lotus-tabs__badge">
          {{ item.badge }}
        </span>
      </TabsTrigger>
    </TabsList>

    <TabsContent
      v-for="item in items"
      :key="item.value"
      :value="item.value"
      class="lotus-tabs__content"
    >
      <slot :name="`tab-${item.value}`" :item="item" />
    </TabsContent>
    <slot />
  </TabsRoot>
</template>

<style scoped>
.lotus-tabs {
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-4, 1rem);
}

.lotus-tabs--vertical {
  flex-direction: row;
  align-items: flex-start;
}

.lotus-tabs__list {
  display: inline-flex;
  flex-wrap: wrap;
  gap: var(--lotus-space-1, 0.25rem);
  padding: 0.25rem;
  border-radius: var(--lotus-radius-md, 0.625rem);
  background-color: var(--lotus-surface-subtle, #f6f3f8);
  border: 1px solid var(--lotus-border, #ddd5e0);
}

.lotus-tabs--vertical .lotus-tabs__list {
  flex-direction: column;
}

.lotus-tabs__trigger {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.45rem 0.9rem;
  border: 1px solid transparent;
  border-radius: var(--lotus-radius-sm, 0.375rem);
  background: transparent;
  color: var(--lotus-ink-muted, #62586a);
  font-family: var(--lotus-font-sans, sans-serif);
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-semibold, 600);
  cursor: pointer;
  transition: background-color 150ms ease, color 150ms ease, border-color 150ms ease;
}

.lotus-tabs__trigger:hover:not(:disabled) {
  color: var(--lotus-ink, #221c25);
}

.lotus-tabs__trigger[data-state="active"] {
  background-color: var(--lotus-surface, #ffffff);
  color: var(--lotus-accent-text, var(--ui-accent-text));
  border-color: var(--lotus-border, #ddd5e0);
  box-shadow: var(--lotus-shadow-sm, 0 1px 2px rgba(34, 28, 37, 0.06));
}

.lotus-tabs__trigger:focus-visible {
  outline: var(--lotus-focus-ring, 2px solid #1768a1);
  outline-offset: var(--lotus-focus-offset, 2px);
}

.lotus-tabs__trigger:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.lotus-tabs__badge {
  font-size: var(--lotus-text-xs, 0.75rem);
  padding: 0.05rem 0.4rem;
  border-radius: var(--lotus-radius-pill, 9999px);
  background-color: var(--lotus-accent-bg, #f7eefa);
  color: var(--lotus-accent-text, var(--ui-accent-text));
}

.lotus-tabs__content {
  flex: 1 1 auto;
  outline: none;
}

.lotus-tabs__content:focus-visible {
  outline: var(--lotus-focus-ring, 2px solid #1768a1);
  outline-offset: var(--lotus-focus-offset, 2px);
}
</style>
