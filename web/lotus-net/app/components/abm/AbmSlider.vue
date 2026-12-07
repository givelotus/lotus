<script setup lang="ts">
import { computed, useId } from "vue";
import {
  SliderRange,
  SliderRoot,
  SliderThumb,
  SliderTrack,
} from "reka-ui";

const props = withDefaults(
  defineProps<{
    modelValue: number;
    min: number;
    max: number;
    step?: number;
    label: string;
    displayValue: string;
    unit?: string;
    hint?: string;
    id?: string;
    disabled?: boolean;
  }>(),
  {
    step: 1,
    unit: undefined,
    hint: undefined,
    id: undefined,
    disabled: false,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: number];
}>();

const fallbackId = useId();
const controlId = computed(() => props.id ?? fallbackId);
const labelId = computed(() => `${controlId.value}-label`);
const hintId = computed(() => `${controlId.value}-hint`);

const sliderModel = computed(() => [props.modelValue]);

const formattedReadout = computed(() =>
  props.unit ? `${props.displayValue}${props.unit}` : props.displayValue,
);

function handleUpdate(values: number[] | undefined) {
  if (!Array.isArray(values) || values.length === 0) return;
  const next = values[0];
  if (typeof next === "number" && Number.isFinite(next)) {
    emit("update:modelValue", next);
  }
}
</script>

<template>
  <div
    class="abm-slider"
    :class="{ 'abm-slider--disabled': disabled }"
  >
    <div class="abm-slider__header">
      <label :id="labelId" :for="controlId" class="abm-slider__label">
        {{ label }}
      </label>
      <output :for="controlId" class="abm-slider__value">
        <span>{{ displayValue }}</span><span v-if="unit" class="abm-slider__unit">{{ unit }}</span>
      </output>
    </div>

    <SliderRoot
      :id="controlId"
      :model-value="sliderModel"
      :min="min"
      :max="max"
      :step="step"
      :disabled="disabled"
      class="abm-slider__root"
      @update:model-value="handleUpdate"
    >
      <SliderTrack class="abm-slider__track">
        <SliderRange class="abm-slider__range" />
      </SliderTrack>
      <SliderThumb
        class="abm-slider__thumb"
        :aria-labelledby="labelId"
        :aria-describedby="hint ? hintId : undefined"
        :aria-valuetext="formattedReadout"
      />
    </SliderRoot>

    <p v-if="hint" :id="hintId" class="abm-slider__hint">
      {{ hint }}
    </p>
  </div>
</template>

<style scoped>
.abm-slider {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  min-width: 0;
}

.abm-slider--disabled {
  opacity: 0.55;
}

.abm-slider__header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--lotus-space-3, 0.75rem);
  min-width: 0;
}

.abm-slider__label {
  font-family: var(--lotus-font-sans, sans-serif);
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-semibold, 600);
  color: var(--lotus-ink, #221c25);
  line-height: 1.35;
  min-width: 0;
  overflow-wrap: anywhere;
}

.abm-slider__value {
  flex-shrink: 0;
  font-family: var(--lotus-font-mono, ui-monospace, monospace);
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-bold, 700);
  font-variant-numeric: tabular-nums;
  font-feature-settings: "tnum" 1;
  color: var(--lotus-accent-text, var(--purple, #6b0080));
  background-color: var(--lotus-accent-bg, #f7eefa);
  border: 1px solid var(--lotus-accent-border, #d9b3e3);
  border-radius: var(--lotus-radius-sm, 0.375rem);
  padding: 0.1rem 0.45rem;
  line-height: 1.3;
  white-space: nowrap;
}

.abm-slider__unit {
  margin-left: 0.1rem;
  opacity: 0.85;
}

.abm-slider__root {
  position: relative;
  display: flex;
  align-items: center;
  width: 100%;
  min-height: 44px;
  user-select: none;
  touch-action: none;
  cursor: pointer;
}

.abm-slider--disabled .abm-slider__root {
  cursor: not-allowed;
}

.abm-slider__track {
  position: relative;
  flex-grow: 1;
  height: 0.4375rem;
  border-radius: var(--lotus-radius-pill, 9999px);
  background-color: var(--lotus-surface-muted, #efebf2);
  border: 1px solid var(--lotus-border, #ddd5e0);
  overflow: hidden;
}

.abm-slider__range {
  position: absolute;
  height: 100%;
  border-radius: var(--lotus-radius-pill, 9999px);
  background-color: var(--lotus-accent, var(--purple, #6b0080));
}

.abm-slider__thumb {
  display: block;
  width: 1.375rem;
  height: 1.375rem;
  border-radius: var(--lotus-radius-pill, 9999px);
  background-color: var(--lotus-surface, #ffffff);
  border: 2.5px solid var(--lotus-accent, var(--purple, #6b0080));
  box-shadow: var(--lotus-shadow-sm, 0 1px 2px rgba(34, 28, 37, 0.14));
  transition:
    transform 120ms ease,
    box-shadow 120ms ease,
    border-color 120ms ease;
}

.abm-slider__thumb:hover {
  transform: scale(1.08);
  border-color: var(--lotus-accent-hover, #510063);
  box-shadow: var(--lotus-shadow-md, 0 4px 12px rgba(107, 0, 128, 0.2));
}

.abm-slider__thumb:focus-visible {
  outline: var(--lotus-focus-ring, 2px solid #1768a1);
  outline-offset: var(--lotus-focus-offset, 2px);
}

.abm-slider__hint {
  margin: 0;
  font-family: var(--lotus-font-sans, sans-serif);
  font-size: var(--lotus-text-xs, 0.75rem);
  line-height: 1.45;
  color: var(--lotus-ink-muted, #62586a);
  overflow-wrap: anywhere;
}
</style>
