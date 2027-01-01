<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { formatGroupedAmount, parsePastedAmount } from './send-amount.js';
import {
  DEFAULT_ORACLE_ORIGIN,
  convertAtomsToAvu,
  convertAtomsToUsd,
  convertAvuToAtoms,
  convertUsdToAtoms,
  fetchOracleRates,
} from './price-reference.js';
import {
  CALC_UNITS,
  calcBackspace,
  calcClear,
  calcDigit,
  calcEquals,
  calcOp,
  convertCalcDisplayToXpiAtoms,
  createCalcState,
  evaluateCalcState,
  formatCalcAtoms,
  formatSecondaryConversions,
  nextCalcUnit,
  parseCalcAtoms,
  setCalcValue,
} from './rpn-calc.js';

const amount = defineModel({ type: String, required: true });
const props = defineProps({
  disabled: Boolean,
  canMax: Boolean,
  overBalance: Boolean,
  oracleRate: { type: Object, default: null },
  oracleOrigin: { type: String, default: DEFAULT_ORACLE_ORIGIN },
  autoFetchRate: { type: Boolean, default: true },
});
const emit = defineEmits(['max', 'unit-change', 'paste-fallback']);

const UNIT_PREF_KEY = 'vase.calc.unit.v1';

function readSavedUnit() {
  try {
    const saved = globalThis.localStorage?.getItem(UNIT_PREF_KEY);
    if (saved && CALC_UNITS.includes(saved)) return saved;
  } catch {
    // Storage unavailable (private mode / SSR).
  }
  return 'XPI';
}

function savePreferredUnit(nextUnit) {
  try {
    if (CALC_UNITS.includes(nextUnit)) {
      globalThis.localStorage?.setItem(UNIT_PREF_KEY, nextUnit);
    }
  } catch {
    // Ignore storage write failures.
  }
}

const unit = ref(readSavedUnit());
const calc = ref(createCalcState(amount.value));
const fetchedRate = ref(null);
const pasteHint = ref('');
let pasteHintTimer = null;
let internalSync = false;

function showPasteHint(message) {
  pasteHint.value = message;
  if (pasteHintTimer) clearTimeout(pasteHintTimer);
  pasteHintTimer = setTimeout(() => {
    pasteHint.value = '';
    pasteHintTimer = null;
  }, 2600);
}

function clearPasteHint() {
  pasteHint.value = '';
  if (pasteHintTimer) {
    clearTimeout(pasteHintTimer);
    pasteHintTimer = null;
  }
}

const activeRate = computed(() => props.oracleRate ?? fetchedRate.value);
const evaluated = computed(() => evaluateCalcState(calc.value));
const secondaryConversion = computed(() =>
  formatSecondaryConversions(evaluated.value, unit.value, activeRate.value),
);

function formatGroupedNumericString(raw) {
  return formatGroupedAmount(raw, { empty: '0', signed: true });
}

const heroDisplay = computed(() => {
  const val = formatGroupedNumericString(evaluated.value.value || '0');
  if (unit.value === 'USD') return `$${val} USD`;
  return `${val} ${unit.value}`;
});

const expressionDisplay = computed(() => {
  if (!evaluated.value.isExpression) return '';
  return evaluated.value.expression;
});

const conversionError = computed(() => {
  if (evaluated.value.error) return evaluated.value.error;
  if (unit.value === 'XPI') return '';
  if (evaluated.value.atoms === null) return '';
  const numeric = evaluated.value.numericValue;
  if (typeof numeric !== 'number' || !Number.isFinite(numeric) || numeric <= 0) return '';
  const rate = activeRate.value;
  if (!rate || rate.xpiAvailable === false) return '';
  const xpiAtoms = convertCalcDisplayToXpiAtoms(evaluated.value, unit.value, rate);
  if (xpiAtoms === null) {
    return 'Amount exceeds maximum XPI — switch to XPI to enter directly.';
  }
  return '';
});

function formatConvertedForInput(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return '0';
  return value.toFixed(6).replace(/\.?0+$/, '') || '0';
}

function syncModelFromCalc(nextState, targetUnit = unit.value) {
  const evalRes = evaluateCalcState(nextState);
  const xpiAtoms = convertCalcDisplayToXpiAtoms(evalRes, targetUnit, activeRate.value);
  internalSync = true;
  if (xpiAtoms === null || xpiAtoms <= 0n) {
    amount.value = '';
  } else {
    amount.value = formatCalcAtoms(xpiAtoms);
  }
  queueMicrotask(() => { internalSync = false; });
}

watch(amount, (val) => {
  if (internalSync) return;
  const trimmed = String(val ?? '').trim();
  if (unit.value === 'XPI') {
    const current = evaluated.value;
    if (trimmed !== (current.value === '0' ? '' : current.value)) {
      calc.value = setCalcValue(trimmed);
    }
    return;
  }
  const atoms = parseCalcAtoms(trimmed);
  if (atoms === null || atoms <= 0n) {
    calc.value = calcClear();
    return;
  }
  const rate = activeRate.value;
  if (unit.value === 'AVU') {
    const avu = convertAtomsToAvu(atoms, rate);
    if (avu !== null) {
      calc.value = setCalcValue(formatConvertedForInput(avu));
      return;
    }
  } else if (unit.value === 'USD') {
    const usd = convertAtomsToUsd(atoms, rate);
    if (usd !== null) {
      calc.value = setCalcValue(formatConvertedForInput(usd));
      return;
    }
  }
  // If oracle rate is unavailable when an external XPI amount arrives (e.g. Max),
  // switch back to XPI so the exact XPI amount is preserved without distortion.
  unit.value = 'XPI';
  calc.value = setCalcValue(trimmed);
  emit('unit-change', 'XPI');
});

watch(activeRate, () => {
  if (unit.value !== 'XPI') {
    syncModelFromCalc(calc.value, unit.value);
  }
});

function isEditableElement(el) {
  if (!el || typeof el !== 'object') return false;
  const tag = String(el.tagName ?? '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(el.isContentEditable);
}

function onWindowKeydown(event) {
  if (props.disabled || event.defaultPrevented) return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (isEditableElement(event.target) || isEditableElement(document.activeElement)) return;

  const key = event.key;
  if (key >= '0' && key <= '9') {
    event.preventDefault();
    onDigit(key);
    return;
  }
  if (key === '.' || key === ',') {
    event.preventDefault();
    onDigit('.');
    return;
  }
  if (key === '+') {
    event.preventDefault();
    onOp('+');
    return;
  }
  if (key === '-') {
    event.preventDefault();
    onOp('−');
    return;
  }
  if (key === '*' || key === 'x' || key === 'X') {
    event.preventDefault();
    onOp('×');
    return;
  }
  if (key === '/') {
    event.preventDefault();
    onOp('÷');
    return;
  }
  if (key === 'Backspace' || key === 'Delete') {
    event.preventDefault();
    onBackspace();
    return;
  }
  if (key === 'Escape' || key === 'c' || key === 'C') {
    event.preventDefault();
    onClear();
    return;
  }
  if (key === '=' || (key === 'Enter' && evaluated.value.isExpression)) {
    event.preventDefault();
    onEquals();
  }
}

function onWindowPaste(event) {
  if (props.disabled || event.defaultPrevented) return;
  if (isEditableElement(event.target) || isEditableElement(document.activeElement)) return;
  const parsed = parsePastedAmount(event.clipboardData?.getData('text/plain') ?? '');
  if (parsed) {
    event.preventDefault();
    clearPasteHint();
    commit(setCalcValue(parsed));
  }
}

async function onPasteButton() {
  if (props.disabled) return;
  clearPasteHint();
  try {
    if (!navigator.clipboard?.readText) {
      emit('paste-fallback');
      showPasteHint('Tap amount above to paste');
      return;
    }
    const raw = await navigator.clipboard.readText();
    const parsed = parsePastedAmount(raw);
    if (parsed) {
      commit(setCalcValue(parsed));
      return;
    }
    showPasteHint(raw.trim() ? 'Clipboard is not a numeric amount' : 'Clipboard is empty');
  } catch {
    emit('paste-fallback');
    showPasteHint('Tap amount above to paste');
  }
}

function focusCalculatorDisplay() {
  if (document.activeElement && isEditableElement(document.activeElement)) {
    document.activeElement.blur?.();
  }
}

onMounted(async () => {
  window.addEventListener('keydown', onWindowKeydown);
  window.addEventListener('paste', onWindowPaste);
  if (props.oracleRate || !props.autoFetchRate) return;
  try {
    fetchedRate.value = await fetchOracleRates(props.oracleOrigin);
  } catch {
    // Graceful offline fallback: calculator remains usable in XPI without blocking.
  }
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onWindowKeydown);
  window.removeEventListener('paste', onWindowPaste);
  if (pasteHintTimer) clearTimeout(pasteHintTimer);
});

function commit(next) {
  clearPasteHint();
  calc.value = next;
  syncModelFromCalc(next, unit.value);
}

function onDigit(key) {
  if (props.disabled) return;
  commit(calcDigit(calc.value, key));
}

function onOp(op) {
  if (props.disabled) return;
  commit(calcOp(calc.value, op));
}

function onBackspace() {
  if (props.disabled) return;
  commit(calcBackspace(calc.value));
}

function onClear() {
  if (props.disabled) return;
  commit(calcClear());
}

function onEquals() {
  if (props.disabled) return;
  commit(calcEquals(calc.value));
}

function resolveCurrentXpiAtoms(evalRes, currentUnit, rate) {
  const direct = convertCalcDisplayToXpiAtoms(evalRes, currentUnit, rate);
  if (direct !== null) return direct;
  const numeric = evalRes?.numericValue;
  if (typeof numeric !== 'number' || !Number.isFinite(numeric) || numeric <= 0) return null;
  if (currentUnit === 'XPI') return parseCalcAtoms(evalRes.value);
  if (currentUnit === 'AVU') return convertAvuToAtoms(numeric, rate);
  if (currentUnit === 'USD') return convertUsdToAtoms(numeric, rate);
  return null;
}

function onCycleUnit() {
  if (props.disabled) return;
  const prevUnit = unit.value;
  const currentXpiAtoms = resolveCurrentXpiAtoms(evaluated.value, prevUnit, activeRate.value);
  const nextUnit = nextCalcUnit(prevUnit);
  unit.value = nextUnit;
  savePreferredUnit(nextUnit);
  emit('unit-change', nextUnit);

  if (currentXpiAtoms !== null && currentXpiAtoms > 0n) {
    if (nextUnit === 'XPI') {
      commit(setCalcValue(formatCalcAtoms(currentXpiAtoms)));
      return;
    }
    const rate = activeRate.value;
    if (nextUnit === 'AVU') {
      const avu = convertAtomsToAvu(currentXpiAtoms, rate);
      if (avu !== null) {
        commit(setCalcValue(formatConvertedForInput(avu)));
        return;
      }
    } else if (nextUnit === 'USD') {
      const usd = convertAtomsToUsd(currentXpiAtoms, rate);
      if (usd !== null) {
        commit(setCalcValue(formatConvertedForInput(usd)));
        return;
      }
    }
  }
  syncModelFromCalc(calc.value, nextUnit);
}
</script>

<template>
  <section class="calc-keypad" aria-label="Amount calculator">
    <div class="calc-display" tabindex="0" @click="focusCalculatorDisplay">
      <div class="calc-hero" :class="{ 'calc-hero--over': overBalance }" data-testid="calculator-result" aria-live="polite">
        {{ heroDisplay }}
      </div>
      <div
        class="calc-expression"
        :class="{ 'calc-expression--error': Boolean(conversionError || overBalance) }"
        :role="(conversionError || overBalance) ? 'alert' : 'status'"
        data-testid="calculator-expression"
        aria-label="Calculator expression"
        aria-live="polite"
      >
        <span class="calc-expression-text">{{ conversionError || (overBalance ? 'Exceeds spendable balance' : (pasteHint || expressionDisplay)) || '\u00A0' }}</span>
      </div>
      <div
        class="calc-secondary"
        :class="{ 'calc-secondary--unavailable': secondaryConversion.unavailable }"
        data-testid="calculator-secondary"
        aria-live="polite"
      >
        <span v-if="secondaryConversion.text">{{ secondaryConversion.text }}</span>
        <span v-else>&nbsp;</span>
        <span v-if="secondaryConversion.stale && secondaryConversion.text" class="calc-stale-badge">Stale</span>
      </div>
    </div>

    <div class="calc-util-row">
      <button
        type="button"
        class="calc-util-btn calc-unit-btn"
        :disabled="disabled"
        :aria-label="`Cycle input unit (${CALC_UNITS.join(' ⇄ ')}), current ${unit}`"
        data-testid="calculator-unit-toggle"
        @click="onCycleUnit"
      >
        <span class="calc-unit-active">{{ unit }}</span>
        <span class="calc-unit-hint" aria-hidden="true">⇄ {{ nextCalcUnit(unit) }}</span>
      </button>
      <button
        type="button"
        class="calc-util-btn calc-paste-btn"
        :disabled="disabled"
        aria-label="Paste amount from clipboard"
        data-testid="calculator-paste-btn"
        @click="onPasteButton"
      >Paste</button>
      <button
        type="button"
        class="calc-util-btn calc-max-btn"
        :disabled="disabled || !canMax"
        @click="emit('max')"
      >Max</button>
    </div>

    <div class="calc-grid">
      <button type="button" class="calc-key" :disabled="disabled" @click="onDigit('7')">7</button>
      <button type="button" class="calc-key" :disabled="disabled" @click="onDigit('8')">8</button>
      <button type="button" class="calc-key" :disabled="disabled" @click="onDigit('9')">9</button>
      <button type="button" class="calc-key calc-op" :disabled="disabled" aria-label="Divide" @click="onOp('÷')">÷</button>

      <button type="button" class="calc-key" :disabled="disabled" @click="onDigit('4')">4</button>
      <button type="button" class="calc-key" :disabled="disabled" @click="onDigit('5')">5</button>
      <button type="button" class="calc-key" :disabled="disabled" @click="onDigit('6')">6</button>
      <button type="button" class="calc-key calc-op" :disabled="disabled" aria-label="Multiply" @click="onOp('×')">×</button>

      <button type="button" class="calc-key" :disabled="disabled" @click="onDigit('1')">1</button>
      <button type="button" class="calc-key" :disabled="disabled" @click="onDigit('2')">2</button>
      <button type="button" class="calc-key" :disabled="disabled" @click="onDigit('3')">3</button>
      <button type="button" class="calc-key calc-op" :disabled="disabled" aria-label="Subtract" @click="onOp('−')">−</button>

      <button type="button" class="calc-key" :disabled="disabled" aria-label="Decimal point" @click="onDigit('.')">.</button>
      <button type="button" class="calc-key" :disabled="disabled" @click="onDigit('0')">0</button>
      <button type="button" class="calc-key calc-back" :disabled="disabled" aria-label="Backspace" @click="onBackspace">&lt;</button>
      <button type="button" class="calc-key calc-op" :disabled="disabled" aria-label="Add" @click="onOp('+')">+</button>

      <button type="button" class="calc-key calc-ac" :disabled="disabled" aria-label="Clear" @click="onClear">AC</button>
      <button type="button" class="calc-key calc-equals" :disabled="disabled" aria-label="Equals" @click="onEquals">=</button>
    </div>
  </section>
</template>

<style scoped>
.calc-keypad {
  display: grid;
  gap: .35rem;
  margin-top: .1rem;
}
.calc-display {
  display: grid;
  gap: .15rem;
  padding: .45rem .65rem .35rem;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.025);
  border: 1px solid var(--border-subtle);
  text-align: right;
}
.calc-hero {
  font-size: 1.85rem;
  line-height: 1.15;
  font-weight: 750;
  font-variant-numeric: tabular-nums;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.calc-expression {
  display: flex;
  align-items: center;
  height: 26px;
  min-height: 26px;
  font-size: .85rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--text-secondary);
  overflow-x: auto;
  overflow-y: hidden;
  white-space: nowrap;
  scrollbar-width: none;
}
.calc-expression::-webkit-scrollbar {
  display: none;
}
.calc-hero--over {
  color: #f87171;
}
.calc-expression--error {
  color: #fca5a5;
}
.calc-expression-text {
  flex: 0 0 auto;
  margin-left: auto;
}
.calc-secondary {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: .4rem;
  height: 20px;
  min-height: 20px;
  white-space: nowrap;
  overflow: hidden;
  font-size: .78rem;
  font-variant-numeric: tabular-nums;
  color: var(--text-secondary);
}
.calc-secondary--unavailable {
  color: #fcd34d;
}
.calc-stale-badge {
  padding: .05rem .35rem;
  border-radius: 999px;
  font-size: .68rem;
  font-weight: 650;
  background: rgba(251, 191, 36, 0.16);
  color: #fde68a;
}
.calc-util-row {
  display: grid;
  grid-template-columns: 1fr auto auto;
  gap: .35rem;
}
.calc-util-btn {
  min-height: 36px;
  padding: .25rem .75rem;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: rgba(255, 255, 255, 0.04);
  color: var(--text-secondary);
  font-size: .8rem;
  font-weight: 650;
  box-shadow: none;
  touch-action: manipulation;
  user-select: none;
  -webkit-user-select: none;
  -webkit-tap-highlight-color: transparent;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}
.calc-util-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.09);
  color: var(--text-primary);
  border-color: var(--border-strong);
}
.calc-unit-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: .4rem;
}
.calc-unit-active {
  color: var(--text-primary);
  font-weight: 750;
}
.calc-unit-hint {
  opacity: .75;
  font-size: .75rem;
}
.calc-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: .35rem;
}
.calc-key {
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
  touch-action: manipulation;
  user-select: none;
  -webkit-user-select: none;
  -webkit-tap-highlight-color: transparent;
  transition: background-color 100ms ease, transform 80ms ease;
}
.calc-key:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.1);
}
.calc-key:active:not(:disabled) {
  transform: scale(0.96);
  background: rgba(255, 255, 255, 0.15);
}
.calc-op {
  background: rgba(232, 93, 153, 0.12);
  color: #f472b6;
  font-size: 1.4rem;
  font-weight: 700;
}
.calc-op:hover:not(:disabled) {
  background: rgba(232, 93, 153, 0.22);
  color: #fbcfe8;
}
.calc-back,
.calc-ac {
  font-size: 1.05rem;
  color: var(--text-secondary);
}
.calc-equals {
  grid-column: span 3;
  background: rgba(232, 93, 153, 0.22);
  border-color: rgba(232, 93, 153, 0.42);
  color: #fff;
  font-size: 1.4rem;
  font-weight: 750;
}
.calc-equals:hover:not(:disabled) {
  background: rgba(232, 93, 153, 0.34);
}
@media (max-height: 860px), (max-width: 640px) {
  .calc-keypad { gap: .24rem; margin-top: 0; }
  .calc-display { gap: .06rem; padding: .3rem .55rem .24rem; border-radius: 10px; }
  .calc-hero { font-size: 1.4rem; line-height: 1.12; }
  .calc-expression { height: 18px; min-height: 18px; font-size: .75rem; }
  .calc-secondary { height: 18px; min-height: 18px; font-size: .72rem; }
  .calc-util-row { gap: .25rem; }
  .calc-util-btn { min-height: 32px; padding: .18rem .6rem; font-size: .76rem; border-radius: 8px; }
  .calc-grid { gap: .24rem; }
  .calc-key { min-height: 36px; padding: .16rem; border-radius: 9px; font-size: 1.05rem; }
  .calc-op, .calc-equals { font-size: 1.18rem; }
  .calc-back, .calc-ac { font-size: .92rem; }
}
:global(html[data-ext-mode="sidebar"]) .calc-keypad,
:global(html[data-ext-mode="sidepanel"]) .calc-keypad,
:global(html[data-ext-mode="popup"]) .calc-keypad { gap: .22rem; margin-top: 0; }
:global(html[data-ext-mode="sidebar"]) .calc-display,
:global(html[data-ext-mode="sidepanel"]) .calc-display,
:global(html[data-ext-mode="popup"]) .calc-display { gap: .05rem; padding: .28rem .5rem .22rem; border-radius: 10px; }
:global(html[data-ext-mode="sidebar"]) .calc-hero,
:global(html[data-ext-mode="sidepanel"]) .calc-hero,
:global(html[data-ext-mode="popup"]) .calc-hero { font-size: 1.35rem; line-height: 1.1; }
:global(html[data-ext-mode="sidebar"]) .calc-expression,
:global(html[data-ext-mode="sidepanel"]) .calc-expression,
:global(html[data-ext-mode="popup"]) .calc-expression { height: 18px; min-height: 18px; font-size: .75rem; }
:global(html[data-ext-mode="sidebar"]) .calc-secondary,
:global(html[data-ext-mode="sidepanel"]) .calc-secondary,
:global(html[data-ext-mode="popup"]) .calc-secondary { min-height: 16px; font-size: .72rem; }
:global(html[data-ext-mode="sidebar"]) .calc-util-row,
:global(html[data-ext-mode="sidepanel"]) .calc-util-row,
:global(html[data-ext-mode="popup"]) .calc-util-row { gap: .25rem; }
:global(html[data-ext-mode="sidebar"]) .calc-util-btn,
:global(html[data-ext-mode="sidepanel"]) .calc-util-btn,
:global(html[data-ext-mode="popup"]) .calc-util-btn { min-height: 30px; padding: .15rem .55rem; font-size: .75rem; border-radius: 8px; }
:global(html[data-ext-mode="sidebar"]) .calc-grid,
:global(html[data-ext-mode="sidepanel"]) .calc-grid,
:global(html[data-ext-mode="popup"]) .calc-grid { gap: .22rem; }
:global(html[data-ext-mode="sidebar"]) .calc-key,
:global(html[data-ext-mode="sidepanel"]) .calc-key,
:global(html[data-ext-mode="popup"]) .calc-key { min-height: 34px; padding: .15rem; border-radius: 9px; font-size: 1.02rem; }
:global(html[data-ext-mode="sidebar"]) .calc-op,
:global(html[data-ext-mode="sidepanel"]) .calc-op,
:global(html[data-ext-mode="popup"]) .calc-op,
:global(html[data-ext-mode="sidebar"]) .calc-equals,
:global(html[data-ext-mode="sidepanel"]) .calc-equals,
:global(html[data-ext-mode="popup"]) .calc-equals { font-size: 1.15rem; }
:global(html[data-ext-mode="sidebar"]) .calc-back,
:global(html[data-ext-mode="sidepanel"]) .calc-back,
:global(html[data-ext-mode="popup"]) .calc-back,
:global(html[data-ext-mode="sidebar"]) .calc-ac,
:global(html[data-ext-mode="sidepanel"]) .calc-ac,
:global(html[data-ext-mode="popup"]) .calc-ac { font-size: .9rem; }
</style>
