import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  CALC_UNITS,
  calcBackspace,
  calcClear,
  calcDigit,
  calcEquals,
  calcInputKey,
  calcOp,
  convertCalcDisplayToXpiAtoms,
  createCalcState,
  evaluateCalcState,
  formatCalcAtoms,
  formatSecondaryConversions,
  nextCalcUnit,
  parseCalcAtoms,
  setCalcExpression,
} from '../src/rpn-calc.js';

test('infix calculator uses standard operator precedence (×/÷ before +/−) and exact rational math', () => {
  let s = setCalcExpression('2+5*3');
  let ev = evaluateCalcState(s);
  assert.equal(ev.expression, '2 + 5 × 3');
  assert.equal(ev.value, '17');
  assert.equal(ev.atoms, 17_000_000n);
  assert.equal(ev.error, '');

  // Pressing = collapses to 17 and is idempotent
  s = calcEquals(s);
  ev = evaluateCalcState(s);
  assert.equal(ev.expression, '17');
  assert.equal(ev.value, '17');
  assert.equal(ev.isExpression, false);
  s = calcEquals(calcEquals(s));
  assert.equal(evaluateCalcState(s).value, '17');

  // Chained: 8 - 2 + 3 * 4 => 18
  const chained = evaluateCalcState(setCalcExpression('8-2+3*4'));
  assert.equal(chained.expression, '8 − 2 + 3 × 4');
  assert.equal(chained.value, '18');
  assert.equal(chained.atoms, 18_000_000n);

  // Exact intermediate rational: 1 / 3 * 3 => 1 (no float drift)
  const exact = evaluateCalcState(setCalcExpression('1/3*3'));
  assert.equal(exact.value, '1');
  assert.equal(exact.atoms, 1_000_000n);
  assert.equal(exact.error, '');

  // Single base unit precision preserved
  const tiny = evaluateCalcState(setCalcExpression('1.000001-1'));
  assert.equal(tiny.value, '0.000001');
  assert.equal(tiny.atoms, 1n);
});

test('infix calculator key entry, operator replacement, < backspace, and AC clear work cleanly', () => {
  let s = createCalcState();
  for (const k of ['8', '+', '*', '2']) s = calcInputKey(s, k);
  assert.equal(evaluateCalcState(s).expression, '8 × 2');
  assert.equal(evaluateCalcState(s).value, '16');
  assert.equal(evaluateCalcState(s).atoms, 16_000_000n);

  // Backspace '<' removes '2', leaving trailing operator with preview hero '8' and no error
  s = calcInputKey(s, '<');
  let ev = evaluateCalcState(s);
  assert.equal(ev.expression, '8 ×');
  assert.equal(ev.value, '8');
  assert.equal(ev.atoms, null);
  assert.equal(ev.incomplete, true);
  assert.equal(ev.error, '');

  // Backspace again removes '×' -> '8'
  s = calcBackspace(s);
  ev = evaluateCalcState(s);
  assert.equal(ev.expression, '8');
  assert.equal(ev.value, '8');
  assert.equal(ev.atoms, 8_000_000n);
  assert.equal(ev.error, '');

  // AC resets to 0
  s = calcInputKey(s, 'AC');
  assert.deepEqual(s, calcClear());
  assert.equal(evaluateCalcState(s).value, '0');
  assert.equal(evaluateCalcState(s).atoms, 0n);

  // Typing a digit right after = starts a fresh operand
  s = calcInputKey(calcEquals(setCalcExpression('4+5')), '3');
  assert.equal(evaluateCalcState(s).value, '3');
  assert.equal(evaluateCalcState(s).expression, '3');

  // Typing an operator right after = continues from the result
  s = calcOp(calcEquals(setCalcExpression('4+5')), '+');
  s = calcDigit(s, '1');
  assert.equal(evaluateCalcState(s).expression, '9 + 1');
  assert.equal(evaluateCalcState(s).value, '10');
});

test('unpayable expressions report clean errors without exposing stale atoms', () => {
  for (const expr of ['8/0', '1/3', '0.000001/2', '2-8']) {
    const ev = evaluateCalcState(setCalcExpression(expr));
    assert.equal(ev.atoms, null, `expected null atoms for ${expr}`);
    assert.ok(ev.error.length > 0, `expected error for ${expr}`);
  }
  // Trailing operator is an incomplete expression, not an error — expression stays visible
  const incomplete = evaluateCalcState(setCalcExpression('8+'));
  assert.equal(incomplete.atoms, null);
  assert.equal(incomplete.incomplete, true);
  assert.equal(incomplete.error, '');
  assert.equal(incomplete.expression, '8 +');
  // Recoverable intermediate: 2 - 8 + 10 => 4
  const recovered = evaluateCalcState(setCalcExpression('2-8+10'));
  assert.equal(recovered.atoms, 4_000_000n);
  assert.equal(recovered.error, '');

  // Exact parse/format roundtrip
  assert.equal(parseCalcAtoms('1.000001'), 1_000_001n);
  assert.equal(formatCalcAtoms(1_000_001n), '1.000001');
});

test('3-mode XPI ⇄ AVU ⇄ USD unit cycle converts USD -> AVU -> XPI and formats secondary display', () => {
  assert.deepEqual(CALC_UNITS, ['XPI', 'AVU', 'USD']);
  assert.equal(nextCalcUnit('XPI'), 'AVU');
  assert.equal(nextCalcUnit('AVU'), 'USD');
  assert.equal(nextCalcUnit('USD'), 'XPI');

  const rate = {
    avuPerUsd: 6.25,
    avuPerXpi: 0.125,
    xpiPerAvu: 8,
    usdPerXpi: 0.02,
    xpiAvailable: true,
    stale: false,
  };

  // USD mode: $10 -> 62.5 AVU -> 500 XPI
  const tenEval = evaluateCalcState(createCalcState('10'));
  assert.equal(convertCalcDisplayToXpiAtoms(tenEval, 'USD', rate), 500_000_000n);
  const usdSecondary = formatSecondaryConversions(tenEval, 'USD', rate);
  assert.equal(usdSecondary.text, '≈ 62.50 AVU · 500 XPI');
  assert.equal(usdSecondary.unavailable, false);
  assert.equal(usdSecondary.stale, false);

  // AVU mode: 62.5 AVU -> 500 XPI, $10.00
  const avuEval = evaluateCalcState(createCalcState('62.5'));
  assert.equal(convertCalcDisplayToXpiAtoms(avuEval, 'AVU', rate), 500_000_000n);
  const avuSecondary = formatSecondaryConversions(avuEval, 'AVU', rate);
  assert.equal(avuSecondary.text, '≈ 500 XPI · $10.00');

  // XPI mode: 500 XPI -> 62.50 AVU · $10.00
  const xpiEval = evaluateCalcState(createCalcState('500'));
  assert.equal(convertCalcDisplayToXpiAtoms(xpiEval, 'XPI', rate), 500_000_000n);
  const xpiSecondary = formatSecondaryConversions(xpiEval, 'XPI', rate);
  assert.equal(xpiSecondary.text, '≈ 62.50 AVU · $10.00');

  // When xpiAvailable is false, never fabricate XPI amounts
  const unavailableRate = { ...rate, avuPerXpi: null, xpiPerAvu: null, usdPerXpi: null, xpiAvailable: false, stale: true };
  assert.equal(convertCalcDisplayToXpiAtoms(tenEval, 'USD', unavailableRate), null);
  assert.equal(convertCalcDisplayToXpiAtoms(avuEval, 'AVU', unavailableRate), null);
  const unavailSecondary = formatSecondaryConversions(tenEval, 'USD', unavailableRate);
  assert.equal(unavailSecondary.unavailable, true);
  assert.equal(unavailSecondary.stale, true);
  assert.match(unavailSecondary.text, /XPI rate unavailable/);
});

test('AmountCalculator.vue aligns with Dart Vase infix layout without RPN STACK/Enter/Swap', () => {
  const source = readFileSync(new URL('../src/AmountCalculator.vue', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /STACK:/i);
  assert.doesNotMatch(source, /Enter ↵/);
  assert.doesNotMatch(source, /Swap ⇅/);
  assert.match(source, /data-testid="calculator-result"/);
  assert.match(source, /data-testid="calculator-expression"/);
  assert.match(source, /data-testid="calculator-unit-toggle"/);
  assert.match(source, />AC<\/button>/);
  assert.match(source, />=<\/button>/);
  assert.match(source, />&lt;<\/button>/);
});
