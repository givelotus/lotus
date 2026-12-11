<script setup>
import { computed } from 'vue';

const props = defineProps({
  modelValue: { type: String, required: true },
  options: { type: Array, required: true },
  ariaLabel: { type: String, required: true },
  variant: { type: String, default: 'primary' },
  disabled: { type: Boolean, default: false },
});

const emit = defineEmits(['update:modelValue']);

const activeIndex = computed(() => {
  const index = props.options.findIndex((option) => option.value === props.modelValue);
  return index >= 0 ? index : 0;
});

const trackStyle = computed(() => ({
  '--seg-count': String(Math.max(1, props.options.length)),
  '--seg-index': String(activeIndex.value),
}));

function select(option) {
  if (props.disabled || option.disabled) return;
  if (option.value !== props.modelValue) {
    emit('update:modelValue', option.value);
  }
}
</script>

<template>
  <div
    class="segmented-pill"
    :class="{ 'is-sub': variant === 'sub' }"
    role="tablist"
    :aria-label="ariaLabel"
    :style="trackStyle"
  >
    <span class="segmented-pill-thumb" aria-hidden="true"></span>
    <button
      v-for="option in options"
      :key="option.value"
      type="button"
      role="tab"
      class="segmented-pill-btn"
      :class="{ active: option.value === modelValue }"
      :aria-selected="option.value === modelValue"
      :disabled="disabled || Boolean(option.disabled)"
      :data-testid="option.testId"
      @click="select(option)"
    >{{ option.label }}</button>
  </div>
</template>

<style scoped>
.segmented-pill {
  --seg-pad: 4px;
  --seg-count: 2;
  --seg-index: 0;
  position: relative;
  display: grid;
  grid-template-columns: repeat(var(--seg-count), minmax(0, 1fr));
  padding: var(--seg-pad);
  border-radius: 999px;
  background: var(--bg-input);
  border: 1px solid var(--border-subtle);
}
.segmented-pill-thumb {
  position: absolute;
  top: var(--seg-pad);
  bottom: var(--seg-pad);
  left: var(--seg-pad);
  width: calc((100% - (var(--seg-pad) * 2)) / var(--seg-count));
  border-radius: 999px;
  background: var(--accent);
  transform: translateX(calc(var(--seg-index) * 100%));
  transition: transform 200ms cubic-bezier(0.22, 1, 0.36, 1);
  pointer-events: none;
}
.segmented-pill-btn {
  position: relative;
  z-index: 1;
  min-height: 38px;
  min-width: 0;
  padding: .4rem .75rem;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--text-secondary);
  font-size: .9rem;
  font-weight: 650;
  box-shadow: none;
  transition: color 160ms ease;
}
.segmented-pill-btn:hover:not(:disabled) {
  background: transparent;
  transform: none;
  box-shadow: none;
  color: var(--text-primary);
}
.segmented-pill-btn:active:not(:disabled) {
  transform: none;
  box-shadow: none;
}
.segmented-pill-btn.active,
.segmented-pill-btn.active:hover:not(:disabled) {
  color: #0b0e14;
}

.segmented-pill.is-sub {
  --seg-pad: 3px;
  background: var(--bg-surface-elevated);
}
.segmented-pill.is-sub .segmented-pill-thumb {
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
}
.segmented-pill.is-sub .segmented-pill-btn {
  min-height: 32px;
  font-size: .84rem;
}
.segmented-pill.is-sub .segmented-pill-btn.active,
.segmented-pill.is-sub .segmented-pill-btn.active:hover:not(:disabled) {
  color: var(--text-primary);
}
</style>
