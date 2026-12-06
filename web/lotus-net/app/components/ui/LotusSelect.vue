<script setup lang="ts">
import {
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectItemText,
  SelectPortal,
  SelectRoot,
  SelectTrigger,
  SelectValue,
  SelectViewport,
} from 'reka-ui'

export interface LotusSelectOption {
  readonly value: string
  readonly label: string
}

const props = withDefaults(defineProps<{
  modelValue: string
  options: readonly LotusSelectOption[]
  ariaLabel: string
  id?: string
  tone?: 'light' | 'dark'
  fullWidth?: boolean
}>(), {
  tone: 'light',
  fullWidth: false,
})

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

function onUpdate(val: unknown) {
  if (typeof val === 'string') {
    emit('update:modelValue', val)
  }
}
</script>

<template>
  <SelectRoot :model-value="props.modelValue" @update:model-value="onUpdate">
    <SelectTrigger
      :id="props.id"
      class="lotus-select-trigger"
      :class="[`tone-${props.tone}`, { 'full-width': props.fullWidth }]"
      :aria-label="props.ariaLabel"
    >
      <SelectValue class="lotus-select-value" />
      <svg class="lotus-select-chevron" viewBox="0 0 12 8" width="12" height="8" aria-hidden="true">
        <path fill="currentColor" d="M1.41.59 6 5.17 10.59.59 12 2 6 8 0 2z" />
      </svg>
    </SelectTrigger>
    <SelectPortal>
      <SelectContent
        class="lotus-select-content"
        :class="`tone-${props.tone}`"
        position="popper"
        :side-offset="6"
        align="start"
      >
        <SelectViewport class="lotus-select-viewport">
          <SelectItem
            v-for="opt in props.options"
            :key="opt.value"
            :value="opt.value"
            class="lotus-select-item"
          >
            <SelectItemText>{{ opt.label }}</SelectItemText>
            <SelectItemIndicator class="lotus-select-check" aria-hidden="true">✓</SelectItemIndicator>
          </SelectItem>
        </SelectViewport>
      </SelectContent>
    </SelectPortal>
  </SelectRoot>
</template>

<style scoped>
.lotus-select-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.65rem;
  min-block-size: 2.75rem;
  padding: 0 0.85rem;
  border-radius: 0.65rem;
  border: 1px solid #d8c8dc;
  font: inherit;
  font-size: 0.92rem;
  font-weight: 600;
  line-height: 1.2;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}

.lotus-select-trigger.full-width {
  display: flex;
  inline-size: 100%;
}

.lotus-select-trigger.tone-light {
  background: #ffffff;
  color: #271f28;
  border-color: #e4d7e7;
}

.lotus-select-trigger.tone-light:hover {
  border-color: #69007f;
  background: #f1e5f2;
}

.lotus-select-trigger.tone-dark {
  background: #331e40;
  color: #f8edf9;
  border-color: #674775;
}

.lotus-select-trigger.tone-dark:hover {
  background: #422752;
  border-color: #e2c7ea;
}

.lotus-select-trigger:focus-visible {
  outline: 3px solid #1768a1;
  outline-offset: 2px;
}

.lotus-select-value {
  overflow: hidden;
  text-overflow: ellipsis;
}

.lotus-select-chevron {
  flex: none;
  opacity: 0.8;
}
</style>

<style>
.lotus-select-content {
  z-index: 120;
  min-inline-size: max(var(--reka-select-trigger-width), 10.5rem);
  max-block-size: min(20rem, var(--reka-select-content-available-height));
  overflow: hidden;
  border-radius: 0.75rem;
  border: 1px solid #d8c8dc;
  box-shadow: 0 12px 30px -10px rgba(39, 31, 40, 0.28);
}

.lotus-select-content.tone-light {
  background: #ffffff;
  color: #271f28;
}

.lotus-select-content.tone-dark {
  background: #2f1b3b;
  border-color: #674775;
  color: #f8edf9;
}

.lotus-select-viewport {
  padding: 0.35rem;
  overflow-y: auto;
}

.lotus-select-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  min-block-size: 2.35rem;
  padding: 0.35rem 0.75rem;
  border-radius: 0.5rem;
  font-size: 0.92rem;
  font-weight: 600;
  line-height: 1.25;
  cursor: pointer;
  outline: none;
  user-select: none;
}

.lotus-select-content.tone-light .lotus-select-item[data-highlighted] {
  background: #f1e5f2;
  color: #69007f;
}

.lotus-select-content.tone-dark .lotus-select-item[data-highlighted] {
  background: #482a59;
  color: #ffffff;
}

.lotus-select-check {
  font-weight: 800;
  color: #69007f;
}

.lotus-select-content.tone-dark .lotus-select-check {
  color: #e2c7ea;
}
</style>
