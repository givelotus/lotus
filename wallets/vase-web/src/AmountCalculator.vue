<script setup>
import { computed, ref, watch } from 'vue';
import {
  createRpnState,
  formatCalcAtoms,
  formatRpnTape,
  rpnApplyOp,
  rpnBackspace,
  rpnDigit,
  rpnEnter,
  rpnSwap,
} from './rpn-calc.js';

const amount = defineModel({ type: String, required: true });
const props = defineProps({
  disabled: Boolean,
  canMax: Boolean,
});
const emit = defineEmits(['max']);

const rpn = ref(createRpnState(amount.value));
let internalSync = false;

watch(amount, (val) => {
  if (internalSync) return;
  const trimmed = String(val ?? '').trim();
  if (trimmed !== rpn.value.entry) {
    const nextTape = (rpn.value.replaceOnDigit || rpn.value.liftOnDigit)
      ? rpn.value.stack.map(formatCalcAtoms)
      : rpn.value.tape;
    rpn.value = {
      ...rpn.value,
      entry: trimmed,
      replaceOnDigit: false,
      liftOnDigit: false,
      tape: nextTape,
      error: '',
    };
  }
});

function commit(next) {
  rpn.value = next;
  internalSync = true;
  amount.value = next.entry === '0' ? '' : next.entry;
  queueMicrotask(() => { internalSync = false; });
}

function onDigit(key) {
  if (props.disabled) return;
  commit(rpnDigit(rpn.value, key));
}

function onBackspace() {
  if (props.disabled) return;
  commit(rpnBackspace(rpn.value));
}

function onEnter() {
  if (props.disabled) return;
  commit(rpnEnter(rpn.value));
}

function onSwap() {
  if (props.disabled) return;
  commit(rpnSwap(rpn.value));
}

function onOp(op) {
  if (props.disabled) return;
  commit(rpnApplyOp(rpn.value, op));
}

const tapeText = computed(() => formatRpnTape(rpn.value));
</script>

<template>
  <section class="rpn-keypad" aria-label="RPN amount calculator">
    <div
      class="rpn-tape"
      :class="{ 'rpn-tape--error': Boolean(rpn.error), 'rpn-tape--empty': !rpn.error && !tapeText }"
      :role="rpn.error ? 'alert' : 'status'"
      aria-label="Calculator expression"
      aria-live="polite"
    >
      <span class="rpn-tape-text">{{ rpn.error || tapeText || '\u00A0' }}</span>
    </div>
    <div class="rpn-util-row">
      <button type="button" class="rpn-util-btn rpn-enter-btn" :disabled="disabled" @click="onEnter">Enter ↵</button>
      <button type="button" class="rpn-util-btn" :disabled="disabled || !rpn.stack.length" aria-label="Swap X and Y" @click="onSwap">Swap ⇅</button>
      <button type="button" class="rpn-util-btn rpn-max-btn" :disabled="disabled || !canMax" @click="emit('max')">Max</button>
    </div>
    <div class="rpn-grid">
      <button type="button" class="rpn-key" :disabled="disabled" @click="onDigit('7')">7</button>
      <button type="button" class="rpn-key" :disabled="disabled" @click="onDigit('8')">8</button>
      <button type="button" class="rpn-key" :disabled="disabled" @click="onDigit('9')">9</button>
      <button type="button" class="rpn-key rpn-op" :disabled="disabled" aria-label="Divide" @click="onOp('÷')">÷</button>

      <button type="button" class="rpn-key" :disabled="disabled" @click="onDigit('4')">4</button>
      <button type="button" class="rpn-key" :disabled="disabled" @click="onDigit('5')">5</button>
      <button type="button" class="rpn-key" :disabled="disabled" @click="onDigit('6')">6</button>
      <button type="button" class="rpn-key rpn-op" :disabled="disabled" aria-label="Multiply" @click="onOp('×')">×</button>

      <button type="button" class="rpn-key" :disabled="disabled" @click="onDigit('1')">1</button>
      <button type="button" class="rpn-key" :disabled="disabled" @click="onDigit('2')">2</button>
      <button type="button" class="rpn-key" :disabled="disabled" @click="onDigit('3')">3</button>
      <button type="button" class="rpn-key rpn-op" :disabled="disabled" aria-label="Subtract" @click="onOp('−')">−</button>

      <button type="button" class="rpn-key" :disabled="disabled" aria-label="Decimal point" @click="onDigit('.')">.</button>
      <button type="button" class="rpn-key" :disabled="disabled" @click="onDigit('0')">0</button>
      <button type="button" class="rpn-key rpn-back" :disabled="disabled" aria-label="Backspace" @click="onBackspace">⌫</button>
      <button type="button" class="rpn-key rpn-op" :disabled="disabled" aria-label="Add" @click="onOp('+')">+</button>
    </div>
  </section>
</template>

<style scoped>
.rpn-keypad {
  display: grid;
  gap: .35rem;
  margin-top: .1rem;
}
.rpn-tape {
  display: flex;
  align-items: center;
  height: 30px;
  min-height: 30px;
  padding: 0 .65rem;
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid var(--border-subtle);
  font-size: .82rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--text-secondary);
  overflow-x: auto;
  overflow-y: hidden;
  white-space: nowrap;
  scrollbar-width: none;
}
.rpn-tape::-webkit-scrollbar {
  display: none;
}
.rpn-tape--error {
  justify-content: center;
  color: #fca5a5;
  border-color: rgba(252, 165, 165, 0.3);
  background: rgba(252, 165, 165, 0.06);
}
.rpn-tape--empty {
  background: rgba(255, 255, 255, 0.015);
}
.rpn-tape-text {
  flex: 0 0 auto;
  margin-left: auto;
}
.rpn-tape--error .rpn-tape-text {
  margin-left: 0;
}
.rpn-util-row {
  display: grid;
  grid-template-columns: 1.35fr 1fr .85fr;
  gap: .35rem;
}
.rpn-util-btn {
  min-height: 36px;
  padding: .25rem .45rem;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: rgba(255, 255, 255, 0.04);
  color: var(--text-secondary);
  font-size: .8rem;
  font-weight: 650;
  box-shadow: none;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}
.rpn-util-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.09);
  color: var(--text-primary);
  border-color: var(--border-strong);
}
.rpn-enter-btn {
  background: rgba(232, 93, 153, 0.14);
  border-color: rgba(232, 93, 153, 0.34);
  color: #f9a8d4;
}
.rpn-enter-btn:hover:not(:disabled) {
  background: rgba(232, 93, 153, 0.22);
  color: #fff;
}
.rpn-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: .35rem;
}
.rpn-key {
  min-height: 46px;
  padding: .3rem;
  border-radius: 12px;
  border: 1px solid transparent;
  background: rgba(255, 255, 255, 0.045);
  color: var(--text-primary);
  font-size: 1.24rem;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  box-shadow: none;
  transition: background-color 100ms ease, transform 80ms ease;
}
.rpn-key:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.1);
}
.rpn-key:active:not(:disabled) {
  transform: scale(0.96);
  background: rgba(255, 255, 255, 0.15);
}
.rpn-op {
  background: rgba(232, 93, 153, 0.12);
  color: #f472b6;
  font-size: 1.4rem;
  font-weight: 700;
}
.rpn-op:hover:not(:disabled) {
  background: rgba(232, 93, 153, 0.22);
  color: #fbcfe8;
}
.rpn-back {
  font-size: 1.15rem;
  color: var(--text-secondary);
}
</style>
