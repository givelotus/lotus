<template>
  <div
    class="lotus-amount-input"
    :class="{
      'lotus-amount-input--over-balance': isOverBalance,
      'lotus-amount-input--disabled': disabled,
    }"
    data-lotus-amount-input
    :data-over-balance="isOverBalance ? 'true' : undefined"
  >
    <div class="lotus-amount-input__control">
      <input
        :id="inputId"
        ref="inputEl"
        class="lotus-amount-input__native lotus-tabular"
        type="text"
        inputmode="decimal"
        autocomplete="off"
        autocorrect="off"
        spellcheck="false"
        :name="name"
        :placeholder="placeholder"
        :disabled="disabled"
        :readonly="readonly"
        :aria-label="ariaLabel"
        :aria-invalid="isOverBalance ? 'true' : undefined"
        :aria-describedby="isOverBalance && overBalanceLabel ? messageId : undefined"
        :value="display"
        @input="onInput"
        @keydown.enter="emit('enter', $event)"
        @focus="emit('focus', $event)"
        @blur="emit('blur', $event)"
      />
      <span v-if="showUnit" class="lotus-amount-input__unit" data-lotus-amount-input-unit>
        <slot name="unit">{{ unit }}</slot>
      </span>
    </div>
    <p
      v-if="isOverBalance && overBalanceLabel"
      :id="messageId"
      class="lotus-amount-input__message"
      role="alert"
    >
      {{ overBalanceLabel }}
    </p>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { parseAtoms, xpiStringToAtoms } from '../../src/utils/format'
import {
  formatAmountDisplay,
  getAmountSeparators,
  normalizeAmountModel,
  sanitizeAmountInput,
} from '../../src/utils/amount-input'

const props = withDefaults(
  defineProps<{
    /** Canonical decimal amount in XPI (`"1234.5"`). Numbers are accepted and normalized. */
    modelValue?: string | number | null
    /** BCP 47 locale for grouping/decimal display. Defaults to the browser locale, else `en-US`. */
    locale?: string
    /** Maximum fractional digits (0..6). */
    maxDecimals?: number
    /** Maximum integer digits accepted (guards huge overflow input). */
    maxIntegerDigits?: number
    /** Spendable balance in raw atoms. Entering more than this flips the red over-balance state. */
    balanceAtoms?: bigint | number | string
    /** Explicit over-balance override. When set it wins over `balanceAtoms`. */
    overBalance?: boolean
    /** Optional visible message shown beneath the input while over balance. */
    overBalanceLabel?: string
    unit?: string
    showUnit?: boolean
    placeholder?: string
    id?: string
    name?: string
    ariaLabel?: string
    disabled?: boolean
    readonly?: boolean
  }>(),
  {
    modelValue: '',
    locale: undefined,
    maxDecimals: 6,
    maxIntegerDigits: 21,
    balanceAtoms: undefined,
    overBalance: undefined,
    overBalanceLabel: undefined,
    unit: 'XPI',
    showUnit: true,
    placeholder: '0',
    id: undefined,
    name: undefined,
    ariaLabel: undefined,
    disabled: false,
    readonly: false,
  },
)

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
  /** Exact amount in atoms (`null` while empty). */
  (e: 'update:atoms', value: bigint | null): void
  (e: 'update:overBalance', value: boolean): void
  (e: 'enter', event: KeyboardEvent): void
  (e: 'focus', event: FocusEvent): void
  (e: 'blur', event: FocusEvent): void
}>()

const inputEl = ref<HTMLInputElement | null>(null)
const generatedId = useId()
const inputId = computed(() => props.id ?? `lotus-amount-input-${generatedId}`)
const messageId = computed(() => `${inputId.value}-message`)

const resolvedLocale = computed(
  () =>
    props.locale ??
    (typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en-US'),
)

const sanitizeOptions = computed(() => ({
  locale: resolvedLocale.value,
  maxDecimals: props.maxDecimals,
  maxIntegerDigits: props.maxIntegerDigits,
}))

const canonical = computed(() => normalizeAmountModel(props.modelValue, sanitizeOptions.value))
const display = computed(() => formatAmountDisplay(canonical.value, resolvedLocale.value))
const atoms = computed(() => xpiStringToAtoms(canonical.value))

const isOverBalance = computed(() => {
  if (props.overBalance !== undefined) return props.overBalance
  if (props.balanceAtoms === undefined || atoms.value === null) return false
  return atoms.value > parseAtoms(props.balanceAtoms)
})

watch(
  isOverBalance,
  (value) => {
    emit('update:overBalance', value)
  },
  { immediate: false },
)

function significantBefore(text: string, caret: number, decimal: string): number {
  let count = 0
  for (const ch of text.slice(0, caret)) {
    if ((ch >= '0' && ch <= '9') || ch === decimal || ch === '.') count += 1
  }
  return count
}

function caretForCount(text: string, count: number, decimal: string): number {
  if (count <= 0) return 0
  let seen = 0
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!
    if ((ch >= '0' && ch <= '9') || ch === decimal) seen += 1
    if (seen >= count) return i + 1
  }
  return text.length
}

function onInput(event: Event) {
  const el = event.target as HTMLInputElement
  const raw = el.value
  const caret = el.selectionStart ?? raw.length
  const decimal = getAmountSeparators(resolvedLocale.value).decimal
  const count = significantBefore(raw, caret, decimal)

  const next = sanitizeAmountInput(raw, sanitizeOptions.value)
  const nextDisplay = formatAmountDisplay(next, resolvedLocale.value)

  // Always force the native value back to the formatted display so rejected
  // characters (letters, extra separators) never linger when the model is unchanged.
  el.value = nextDisplay
  const pos = caretForCount(nextDisplay, count, decimal)
  if (typeof document !== 'undefined' && document.activeElement === el) {
    el.setSelectionRange(pos, pos)
  }

  if (next !== canonical.value) {
    emit('update:modelValue', next)
    emit('update:atoms', xpiStringToAtoms(next))
  }
}

defineExpose({
  focus: () => inputEl.value?.focus(),
  blur: () => inputEl.value?.blur(),
})
</script>

<style scoped>
.lotus-amount-input {
  display: grid;
  gap: 0.35rem;
  min-width: 0;
}

.lotus-amount-input__control {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  min-width: 0;
  padding: 0.5rem 0.65rem 0.5rem 1rem;
  border: 1px solid var(--lotus-border-default);
  border-radius: var(--lotus-radius-pill, 9999px);
  background: var(--lotus-surface-subtle);
  color: var(--lotus-ink-primary);
  transition:
    border-color 140ms ease,
    box-shadow 140ms ease;
}

.lotus-amount-input__control:focus-within {
  border-color: var(--lotus-accent-primary);
  box-shadow: 0 0 0 1px var(--lotus-accent-primary);
}

.lotus-amount-input__native {
  flex: 1 1 auto;
  min-width: 0;
  width: 100%;
  padding: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: var(--lotus-text-2xl, 1.5rem);
  font-weight: var(--lotus-weight-semibold, 600);
  line-height: var(--lotus-leading-tight, 1.15);
  text-align: start;
  font-variant-numeric: tabular-nums;
  font-feature-settings: 'tnum' 1;
}

.lotus-amount-input__native::placeholder {
  color: var(--lotus-ink-muted);
  opacity: 0.7;
}

.lotus-amount-input__unit {
  flex: 0 0 auto;
  padding: 0.2rem 0.7rem;
  border-radius: var(--lotus-radius-pill, 9999px);
  background: var(--lotus-accent-bg);
  border: 1px solid var(--lotus-accent-border);
  color: var(--lotus-accent-text);
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-semibold, 600);
  letter-spacing: 0.02em;
}

.lotus-amount-input--over-balance .lotus-amount-input__control {
  border-color: var(--lotus-danger);
}

.lotus-amount-input--over-balance .lotus-amount-input__control:focus-within {
  box-shadow: 0 0 0 1px var(--lotus-danger);
}

.lotus-amount-input--over-balance .lotus-amount-input__native {
  color: var(--lotus-danger-text);
}

.lotus-amount-input__message {
  margin: 0;
  padding-inline: 1rem;
  font-size: var(--lotus-text-xs, 0.75rem);
  color: var(--lotus-danger-text);
}

.lotus-amount-input--disabled {
  opacity: 0.6;
}
</style>
