import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createRpnState,
  formatCalcAtoms,
  parseCalcAtoms,
  rpnApplyOp,
  rpnBackspace,
  rpnClear,
  rpnDigit,
  rpnEnter,
  rpnSwap,
} from '../src/rpn-calc.js';

test('RPN stack evaluates +, −, ×, ÷ with exact 6-decimal atom precision', () => {
  let s = createRpnState();
  s = rpnDigit(s, '2');
  s = rpnDigit(s, '5');
  s = rpnEnter(s);
  assert.deepEqual(s.stack, [25_000_000n]);
  assert.equal(s.entry, '25');

  // 25 Enter 3 × => 75
  s = rpnDigit(s, '3');
  assert.equal(s.entry, '3');
  s = rpnApplyOp(s, '×');
  assert.deepEqual(s.stack, []);
  assert.equal(s.entry, '75');

  // 75 Enter 15 + => 90
  s = rpnEnter(s);
  s = rpnDigit(s, '1');
  s = rpnDigit(s, '5');
  s = rpnApplyOp(s, '+');
  assert.equal(s.entry, '90');

  // 90 Enter 4 ÷ => 22.5
  s = rpnEnter(s);
  s = rpnDigit(s, '4');
  s = rpnApplyOp(s, '÷');
  assert.equal(s.entry, '22.5');

  // 22.5 Enter 2.5 − => 20
  s = rpnEnter(s);
  s = rpnDigit(s, '2');
  s = rpnDigit(s, '.');
  s = rpnDigit(s, '5');
  s = rpnApplyOp(s, '−');
  assert.equal(s.entry, '20');
});

test('RPN swap, backspace, clear, and error guards work safely', () => {
  let s = createRpnState('10');
  s = rpnEnter(s);
  s = rpnDigit(s, '4');
  s = rpnSwap(s);
  assert.equal(s.entry, '10');
  assert.deepEqual(s.stack, [4_000_000n]);

  // Negative subtraction blocked cleanly
  const neg = rpnApplyOp(s, '−');
  assert.match(neg.error, /negative/i);
  assert.equal(neg.entry, '10');

  // Divide by zero blocked cleanly
  const zero = rpnApplyOp({ ...s, entry: '0' }, '÷');
  assert.match(zero.error, /zero/i);

  // Backspace pops stack when entry is empty
  const popped = rpnBackspace({ ...s, entry: '', replaceOnDigit: false });
  assert.equal(popped.entry, '4');
  assert.deepEqual(popped.stack, []);

  // Exact atom conversion without float loss
  assert.equal(parseCalcAtoms('1.000001'), 1_000_001n);
  assert.equal(formatCalcAtoms(1_000_001n), '1.000001');
  assert.deepEqual(rpnClear(), createRpnState(''));
});
