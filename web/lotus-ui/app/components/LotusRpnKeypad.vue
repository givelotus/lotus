<script setup lang="ts">
import { computed } from "vue";
import {
  formatLotusRpnTape,
  type LotusRpnOperator,
  type LotusRpnState,
} from "../../src/utils/wallet";

const props = withDefaults(
  defineProps<{
    state?: LotusRpnState;
    tape?: string;
    error?: string;
    disabled?: boolean;
    canSwap?: boolean;
    canMax?: boolean;
    showMax?: boolean;
    showClear?: boolean;
    label?: string;
    enterLabel?: string;
    swapLabel?: string;
    maxLabel?: string;
    clearLabel?: string;
  }>(),
  {
    state: undefined,
    tape: undefined,
    error: undefined,
    disabled: false,
    canSwap: undefined,
    canMax: false,
    showMax: true,
    showClear: false,
    label: "RPN amount calculator",
    enterLabel: "Enter ↵",
    swapLabel: "Swap ⇅",
    maxLabel: "Max",
    clearLabel: "Clear",
  },
);

const emit = defineEmits<{
  digit: [key: string];
  operator: [op: LotusRpnOperator];
  enter: [];
  swap: [];
  backspace: [];
  clear: [];
  max: [];
}>();

const resolvedTape = computed(() =>
  props.tape !== undefined ? props.tape : formatLotusRpnTape(props.state),
);

const resolvedError = computed(() =>
  props.error !== undefined ? props.error : (props.state?.error ?? ""),
);

const swapEnabled = computed(() =>
  props.canSwap !== undefined ? props.canSwap : Boolean(props.state?.stack.length),
);

function onDigit(key: string) {
  if (props.disabled) return;
  emit("digit", key);
}

function onOperator(op: LotusRpnOperator) {
  if (props.disabled) return;
  emit("operator", op);
}
</script>

<template>
  <section class="lotus-rpn" :aria-label="label">
    <div
      class="lotus-rpn__tape lotus-tabular"
      :class="{
        'lotus-rpn__tape--error': Boolean(resolvedError),
        'lotus-rpn__tape--empty': !resolvedError && !resolvedTape,
      }"
      :role="resolvedError ? 'alert' : 'status'"
      aria-label="Calculator expression"
      aria-live="polite"
    >
      <span class="lotus-rpn__tape-text">{{ resolvedError || resolvedTape || "\u00A0" }}</span>
    </div>

    <div
      class="lotus-rpn__util-row"
      :class="{ 'lotus-rpn__util-row--four': showMax && showClear, 'lotus-rpn__util-row--two': !showMax && !showClear }"
    >
      <button
        type="button"
        class="lotus-rpn__util-btn lotus-rpn__enter-btn"
        :disabled="disabled"
        @click="emit('enter')"
      >
        {{ enterLabel }}
      </button>
      <button
        type="button"
        class="lotus-rpn__util-btn"
        :disabled="disabled || !swapEnabled"
        aria-label="Swap X and Y"
        @click="emit('swap')"
      >
        {{ swapLabel }}
      </button>
      <button
        v-if="showClear"
        type="button"
        class="lotus-rpn__util-btn"
        :disabled="disabled"
        @click="emit('clear')"
      >
        {{ clearLabel }}
      </button>
      <button
        v-if="showMax"
        type="button"
        class="lotus-rpn__util-btn lotus-rpn__max-btn"
        :disabled="disabled || !canMax"
        @click="emit('max')"
      >
        {{ maxLabel }}
      </button>
    </div>

    <div class="lotus-rpn__grid">
      <button type="button" class="lotus-rpn__key lotus-tabular" :disabled="disabled" @click="onDigit('7')">7</button>
      <button type="button" class="lotus-rpn__key lotus-tabular" :disabled="disabled" @click="onDigit('8')">8</button>
      <button type="button" class="lotus-rpn__key lotus-tabular" :disabled="disabled" @click="onDigit('9')">9</button>
      <button type="button" class="lotus-rpn__key lotus-rpn__op" :disabled="disabled" aria-label="Divide" @click="onOperator('÷')">÷</button>

      <button type="button" class="lotus-rpn__key lotus-tabular" :disabled="disabled" @click="onDigit('4')">4</button>
      <button type="button" class="lotus-rpn__key lotus-tabular" :disabled="disabled" @click="onDigit('5')">5</button>
      <button type="button" class="lotus-rpn__key lotus-tabular" :disabled="disabled" @click="onDigit('6')">6</button>
      <button type="button" class="lotus-rpn__key lotus-rpn__op" :disabled="disabled" aria-label="Multiply" @click="onOperator('×')">×</button>

      <button type="button" class="lotus-rpn__key lotus-tabular" :disabled="disabled" @click="onDigit('1')">1</button>
      <button type="button" class="lotus-rpn__key lotus-tabular" :disabled="disabled" @click="onDigit('2')">2</button>
      <button type="button" class="lotus-rpn__key lotus-tabular" :disabled="disabled" @click="onDigit('3')">3</button>
      <button type="button" class="lotus-rpn__key lotus-rpn__op" :disabled="disabled" aria-label="Subtract" @click="onOperator('−')">−</button>

      <button type="button" class="lotus-rpn__key" :disabled="disabled" aria-label="Decimal point" @click="onDigit('.')">.</button>
      <button type="button" class="lotus-rpn__key lotus-tabular" :disabled="disabled" @click="onDigit('0')">0</button>
      <button type="button" class="lotus-rpn__key lotus-rpn__back" :disabled="disabled" aria-label="Backspace" @click="emit('backspace')">⌫</button>
      <button type="button" class="lotus-rpn__key lotus-rpn__op" :disabled="disabled" aria-label="Add" @click="onOperator('+')">+</button>
    </div>
  </section>
</template>

<style scoped>
.lotus-rpn {
  display: grid;
  gap: var(--lotus-space-2, 0.5rem);
  font-family: var(--lotus-font-sans, sans-serif);
}

.lotus-rpn__tape {
  display: flex;
  align-items: center;
  height: 2.125rem;
  min-height: 2.125rem;
  padding: 0 var(--lotus-space-3, 0.75rem);
  border-radius: var(--lotus-radius-md, 0.625rem);
  background-color: var(--lotus-surface-subtle, #f6f3f8);
  border: 1px solid var(--lotus-border-subtle, #eae4ed);
  font-family: var(--lotus-font-mono, monospace);
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-semibold, 600);
  color: var(--lotus-ink-secondary, #4b4252);
  overflow-x: auto;
  overflow-y: hidden;
  white-space: nowrap;
  scrollbar-width: none;
}

.lotus-rpn__tape::-webkit-scrollbar {
  display: none;
}

.lotus-rpn__tape--error {
  justify-content: center;
  color: var(--lotus-danger-text, #991b1b);
  border-color: var(--lotus-danger-border, #fca5a5);
  background-color: var(--lotus-danger-bg, #fee2e2);
}

.lotus-rpn__tape--empty {
  background-color: var(--lotus-surface-bg, #faf9f6);
}

.lotus-rpn__tape-text {
  flex: 0 0 auto;
  margin-left: auto;
}

.lotus-rpn__tape--error .lotus-rpn__tape-text {
  margin-left: 0;
}

.lotus-rpn__util-row {
  display: grid;
  grid-template-columns: 1.35fr 1fr 0.85fr;
  gap: var(--lotus-space-2, 0.5rem);
}

.lotus-rpn__util-row--two {
  grid-template-columns: 1.35fr 1fr;
}

.lotus-rpn__util-row--four {
  grid-template-columns: 1.25fr 1fr 0.85fr 0.85fr;
}

.lotus-rpn__util-btn {
  min-height: 2.25rem;
  padding: var(--lotus-space-1, 0.25rem) var(--lotus-space-2, 0.5rem);
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid var(--lotus-border-default, #ddd5e0);
  background-color: var(--lotus-surface-subtle, #f6f3f8);
  color: var(--lotus-ink-secondary, #4b4252);
  font-family: var(--lotus-font-sans, sans-serif);
  font-size: var(--lotus-text-xs, 0.75rem);
  font-weight: var(--lotus-weight-semibold, 600);
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}

.lotus-rpn__util-btn:hover:not(:disabled) {
  background-color: var(--lotus-surface-muted, #efebf2);
  color: var(--lotus-ink-primary, #221c25);
  border-color: var(--lotus-border-strong, #beb2c4);
}

.lotus-rpn__util-btn:focus-visible,
.lotus-rpn__key:focus-visible {
  outline: var(--lotus-focus-ring, 2px solid #1768a1);
  outline-offset: var(--lotus-focus-offset, 2px);
}

.lotus-rpn__util-btn:disabled,
.lotus-rpn__key:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.lotus-rpn__enter-btn {
  background-color: var(--lotus-accent-bg, #f7eefa);
  border-color: var(--lotus-accent-border, #d9b3e3);
  color: var(--lotus-accent-text, var(--ui-accent-text));
}

.lotus-rpn__enter-btn:hover:not(:disabled) {
  background-color: var(--lotus-accent-primary, var(--ui-primary));
  border-color: var(--lotus-accent-primary, var(--ui-primary));
  color: var(--lotus-ink-on-accent, #ffffff);
}

.lotus-rpn__grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--lotus-space-2, 0.5rem);
}

.lotus-rpn__key {
  min-height: 2.875rem;
  padding: var(--lotus-space-1, 0.25rem);
  border-radius: var(--lotus-radius-lg, 0.875rem);
  border: 1px solid var(--lotus-border-subtle, #eae4ed);
  background-color: var(--lotus-surface-paper, #ffffff);
  color: var(--lotus-ink-primary, #221c25);
  font-family: var(--lotus-font-sans, sans-serif);
  font-size: var(--lotus-text-xl, 1.25rem);
  font-weight: var(--lotus-weight-semibold, 600);
  cursor: pointer;
  transition: background-color 100ms ease, transform 80ms ease, border-color 100ms ease;
}

.lotus-rpn__key:hover:not(:disabled) {
  background-color: var(--lotus-surface-subtle, #f6f3f8);
  border-color: var(--lotus-border-default, #ddd5e0);
}

.lotus-rpn__key:active:not(:disabled) {
  transform: scale(0.96);
  background-color: var(--lotus-surface-muted, #efebf2);
}

.lotus-rpn__op {
  background-color: var(--lotus-accent-bg, #f7eefa);
  border-color: var(--lotus-accent-border, #d9b3e3);
  color: var(--lotus-accent-text, var(--ui-accent-text));
  font-size: var(--lotus-text-2xl, 1.5rem);
  font-weight: var(--lotus-weight-bold, 700);
}

.lotus-rpn__op:hover:not(:disabled) {
  background-color: var(--lotus-accent-primary, var(--ui-primary));
  border-color: var(--lotus-accent-primary, var(--ui-primary));
  color: var(--lotus-ink-on-accent, #ffffff);
}

.lotus-rpn__back {
  font-size: var(--lotus-text-lg, 1.125rem);
  color: var(--lotus-ink-secondary, #4b4252);
}
</style>
