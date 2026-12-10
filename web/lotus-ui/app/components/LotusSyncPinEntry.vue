<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { normalizePinDigits } from "../../src/utils/wallet";

const props = withDefaults(
  defineProps<{
    modelValue?: string;
    length?: number;
    label?: string;
    disabled?: boolean;
    error?: string;
    shakeKey?: number;
    autofocus?: boolean;
  }>(),
  {
    modelValue: "",
    length: 6,
    label: "6-digit pairing PIN",
    disabled: false,
    error: "",
    shakeKey: 0,
    autofocus: false,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: string];
  complete: [value: string];
}>();

const slotCount = computed(() => Math.max(1, Math.trunc(props.length)));
const inputRefs = ref<Array<HTMLInputElement | null>>([]);
const shaking = ref(false);
let shakeTimer: ReturnType<typeof setTimeout> | undefined;

const digits = computed<string[]>(() => {
  const normalized = normalizePinDigits(props.modelValue, slotCount.value);
  return Array.from({ length: slotCount.value }, (_, index) => normalized[index] ?? "");
});

function triggerShake() {
  shaking.value = false;
  if (shakeTimer) clearTimeout(shakeTimer);
  void nextTick(() => {
    shaking.value = true;
    shakeTimer = setTimeout(() => {
      shaking.value = false;
    }, 360);
  });
}

watch(
  () => [props.error, props.shakeKey] as const,
  ([err, key], [prevErr, prevKey]) => {
    if (err && (err !== prevErr || key !== prevKey)) {
      triggerShake();
    }
  },
);

function setInputRef(el: unknown, index: number) {
  inputRefs.value[index] = el instanceof HTMLInputElement ? el : null;
}

function focusSlot(index: number) {
  const clamped = Math.max(0, Math.min(slotCount.value - 1, index));
  const target = inputRefs.value[clamped];
  if (target) {
    target.focus();
    target.select();
  }
}

function commitSlots(nextSlots: string[], focusIndex?: number) {
  const joined = nextSlots.join("").slice(0, slotCount.value);
  emit("update:modelValue", joined);
  if (joined.length === slotCount.value) {
    emit("complete", joined);
  }
  if (focusIndex !== undefined) {
    void nextTick(() => focusSlot(focusIndex));
  }
}

function onInput(index: number, event: Event) {
  if (props.disabled) return;
  const target = event.target as HTMLInputElement | null;
  const raw = target?.value ?? "";
  const cleaned = normalizePinDigits(raw, slotCount.value);

  const next = [...digits.value];
  if (!cleaned) {
    next[index] = "";
    commitSlots(next);
    return;
  }

  if (cleaned.length > 1) {
    // Handle mobile autofill or multi-character input into a single slot.
    const start = cleaned.length >= slotCount.value ? 0 : index;
    for (let offset = 0; offset < cleaned.length && start + offset < slotCount.value; offset++) {
      next[start + offset] = cleaned[offset]!;
    }
    const nextFocus = Math.min(slotCount.value - 1, start + cleaned.length);
    if (target) target.value = next[index] ?? "";
    commitSlots(next, nextFocus);
    return;
  }

  next[index] = cleaned[0]!;
  if (target) target.value = next[index]!;
  commitSlots(next, index < slotCount.value - 1 ? index + 1 : index);
}

function onPaste(index: number, event: ClipboardEvent) {
  if (props.disabled) return;
  const text = event.clipboardData?.getData("text") ?? "";
  const cleaned = normalizePinDigits(text, slotCount.value);
  if (!cleaned) {
    event.preventDefault();
    return;
  }
  event.preventDefault();
  const next = [...digits.value];
  const start = cleaned.length >= slotCount.value ? 0 : index;
  for (let offset = 0; offset < cleaned.length && start + offset < slotCount.value; offset++) {
    next[start + offset] = cleaned[offset]!;
  }
  const nextFocus = Math.min(slotCount.value - 1, start + cleaned.length);
  commitSlots(next, nextFocus);
}

function onKeydown(index: number, event: KeyboardEvent) {
  if (props.disabled) return;
  if (event.key === "Backspace") {
    event.preventDefault();
    const next = [...digits.value];
    if (next[index]) {
      next[index] = "";
      commitSlots(next, index);
    } else if (index > 0) {
      next[index - 1] = "";
      commitSlots(next, index - 1);
    }
    return;
  }
  if (event.key === "Delete") {
    event.preventDefault();
    const next = [...digits.value];
    if (next[index]) {
      next[index] = "";
      commitSlots(next, index);
    }
    return;
  }
  if (event.key === "ArrowLeft") {
    event.preventDefault();
    if (index > 0) focusSlot(index - 1);
    return;
  }
  if (event.key === "ArrowRight") {
    event.preventDefault();
    if (index < slotCount.value - 1) focusSlot(index + 1);
    return;
  }
  if (event.key === "Home") {
    event.preventDefault();
    focusSlot(0);
    return;
  }
  if (event.key === "End") {
    event.preventDefault();
    focusSlot(slotCount.value - 1);
  }
}

onMounted(() => {
  if (props.autofocus && !props.disabled) {
    focusSlot(0);
  }
});
</script>

<template>
  <div class="lotus-pin" :class="{ 'lotus-pin--error': Boolean(error), 'lotus-pin--shake': shaking }">
    <div class="lotus-pin__group" role="group" :aria-label="label">
      <input
        v-for="(digit, index) in digits"
        :key="index"
        :ref="(el) => setInputRef(el, index)"
        class="lotus-pin__slot lotus-tabular"
        :class="{ 'lotus-pin__slot--filled': Boolean(digit) }"
        type="text"
        inputmode="numeric"
        pattern="[0-9]*"
        autocomplete="one-time-code"
        maxlength="6"
        :value="digit"
        :disabled="disabled"
        :aria-label="`${label}, digit ${index + 1} of ${slotCount}`"
        :aria-invalid="error ? 'true' : undefined"
        @input="onInput(index, $event)"
        @paste="onPaste(index, $event)"
        @keydown="onKeydown(index, $event)"
        @focus="($event.target as HTMLInputElement)?.select?.()"
      >
    </div>
    <p v-if="error" class="lotus-pin__error" role="alert">{{ error }}</p>
  </div>
</template>

<style scoped>
.lotus-pin {
  display: inline-flex;
  flex-direction: column;
  gap: var(--lotus-space-2, 0.5rem);
  max-width: 100%;
  font-family: var(--lotus-font-sans, sans-serif);
}

.lotus-pin__group {
  display: inline-flex;
  align-items: center;
  gap: var(--lotus-space-2, 0.5rem);
  flex-wrap: nowrap;
}

.lotus-pin__slot {
  width: 2.75rem;
  height: 3.25rem;
  padding: 0;
  text-align: center;
  font-family: var(--lotus-font-mono, monospace);
  font-size: var(--lotus-text-xl, 1.25rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-ink-primary, #221c25);
  background-color: var(--lotus-surface-paper, #ffffff);
  border: 1.5px solid var(--lotus-border-strong, #beb2c4);
  border-radius: var(--lotus-radius-md, 0.625rem);
  box-shadow: var(--lotus-shadow-sm, 0 1px 2px rgba(34, 28, 37, 0.06));
  transition: border-color 140ms ease, background-color 140ms ease, box-shadow 140ms ease;
}

.lotus-pin__slot--filled {
  border-color: var(--lotus-accent-primary, var(--ui-primary));
  background-color: var(--lotus-accent-bg, #f7eefa);
}

.lotus-pin__slot:focus-visible {
  outline: var(--lotus-focus-ring, 2px solid #1768a1);
  outline-offset: var(--lotus-focus-offset, 2px);
  border-color: var(--lotus-accent-primary, var(--ui-primary));
}

.lotus-pin__slot:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.lotus-pin--error .lotus-pin__slot {
  border-color: var(--lotus-danger, #b91c1c);
  background-color: var(--lotus-danger-bg, #fee2e2);
  color: var(--lotus-danger-text, #991b1b);
}

.lotus-pin__error {
  margin: 0;
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-medium, 500);
  color: var(--lotus-danger-text, #991b1b);
}

.lotus-pin--shake .lotus-pin__group {
  animation: lotus-pin-shake 320ms cubic-bezier(0.36, 0.07, 0.19, 0.97) both;
}

@keyframes lotus-pin-shake {
  10%, 90% { transform: translateX(-2px); }
  20%, 80% { transform: translateX(4px); }
  30%, 50%, 70% { transform: translateX(-6px); }
  40%, 60% { transform: translateX(6px); }
}

@media (prefers-reduced-motion: reduce) {
  .lotus-pin--shake .lotus-pin__group {
    animation: none;
  }
}
</style>
