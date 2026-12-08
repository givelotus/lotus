import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createRpnState,
  formatCalcAtoms,
  formatRpnTape,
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
  assert.deepEqual(s.tape, ['10', '4', '⇅']);
  assert.equal(formatRpnTape(s), '10 4 ⇅');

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

test('RPN expression tape tracks full expression and resets cleanly on fresh entry', () => {
  let s = createRpnState();
  assert.equal(formatRpnTape(s), '');

  s = rpnDigit(s, '5');
  s = rpnDigit(s, '9');
  assert.equal(formatRpnTape(s), '');

  s = rpnEnter(s);
  assert.deepEqual(s.stack, [59_000_000n]);
  assert.deepEqual(s.tape, ['59']);
  assert.equal(s.entry, '59');
  assert.equal(s.replaceOnDigit, true);
  assert.equal(formatRpnTape(s), '59');

  s = rpnDigit(s, '2');
  assert.equal(s.entry, '2');
  assert.equal(s.replaceOnDigit, false);
  assert.equal(formatRpnTape(s), '59 2');

  s = rpnApplyOp(s, '+');
  assert.deepEqual(s.stack, []);
  assert.equal(s.entry, '61');
  assert.deepEqual(s.tape, ['59', '2', '+']);
  assert.equal(s.replaceOnDigit, true);
  assert.equal(formatRpnTape(s), '59 2 + = 61');

  // Pressing Enter after a result keeps the tape and lets the user chain another op
  let chained = rpnEnter(s);
  assert.deepEqual(chained.stack, [61_000_000n]);
  assert.deepEqual(chained.tape, ['59', '2', '+']);
  assert.equal(formatRpnTape(chained), '59 2 +');

  chained = rpnDigit(chained, '3');
  assert.equal(formatRpnTape(chained), '59 2 + 3');

  chained = rpnApplyOp(chained, '×');
  assert.equal(chained.entry, '183');
  assert.deepEqual(chained.tape, ['59', '2', '+', '3', '×']);
  assert.equal(formatRpnTape(chained), '59 2 + 3 × = 183');

  // Typing a fresh digit right after a completed expression resets the old tape
  const fresh = rpnDigit(s, '4');
  assert.deepEqual(fresh.tape, []);
  assert.deepEqual(fresh.stack, []);
  assert.equal(fresh.entry, '4');
  assert.equal(formatRpnTape(fresh), '');
});

test('RPN backspace deletes one symbol at a time across numbers, Enter, and operators', () => {
  // Build: 59 Enter 2 + Enter 3 × => 59 2 + 3 × = 183
  let s = createRpnState();
  for (const ch of ['5', '9']) s = rpnDigit(s, ch);
  s = rpnEnter(s);
  s = rpnDigit(s, '2');
  s = rpnApplyOp(s, '+');
  s = rpnEnter(s);
  s = rpnDigit(s, '3');
  s = rpnApplyOp(s, '×');
  assert.equal(formatRpnTape(s), '59 2 + 3 × = 183');
  assert.equal(s.entry, '183');

  // Delete × -> restores 59 2 + 3 with entry '3' and stack [61]
  s = rpnBackspace(s);
  assert.equal(s.entry, '3');
  assert.deepEqual(s.stack, [61_000_000n]);
  assert.equal(formatRpnTape(s), '59 2 + 3');

  // Delete '3' -> entry '' with tape 59 2 +
  s = rpnBackspace(s);
  assert.equal(s.entry, '');
  assert.deepEqual(s.stack, [61_000_000n]);
  assert.equal(formatRpnTape(s), '59 2 +');

  // Delete Enter after 59 2 + -> restores 59 2 + = 61
  s = rpnBackspace(s);
  assert.equal(s.entry, '61');
  assert.deepEqual(s.stack, []);
  assert.equal(formatRpnTape(s), '59 2 + = 61');

  // Delete + -> restores 59 2 with entry '2' and stack [59]
  s = rpnBackspace(s);
  assert.equal(s.entry, '2');
  assert.deepEqual(s.stack, [59_000_000n]);
  assert.equal(formatRpnTape(s), '59 2');

  // Delete '2' -> entry '' with tape 59
  s = rpnBackspace(s);
  assert.equal(s.entry, '');
  assert.deepEqual(s.stack, [59_000_000n]);
  assert.equal(formatRpnTape(s), '59');

  // Delete Enter -> pops 59 into editable entry
  s = rpnBackspace(s);
  assert.equal(s.entry, '59');
  assert.deepEqual(s.stack, []);
  assert.equal(formatRpnTape(s), '');

  // Delete '9', then '5' -> empty
  s = rpnBackspace(s);
  assert.equal(s.entry, '5');
  s = rpnBackspace(s);
  assert.equal(s.entry, '');
  assert.deepEqual(s.tape, []);
  assert.deepEqual(s.stack, []);

  // Also verify single-symbol deletion through −, ÷, and ⇅
  let ops = createRpnState('20');
  ops = rpnEnter(ops);
  ops = rpnDigit(ops, '5');
  ops = rpnApplyOp(ops, '−');
  assert.equal(formatRpnTape(ops), '20 5 − = 15');
  ops = rpnBackspace(ops);
  assert.equal(formatRpnTape(ops), '20 5');
  assert.equal(ops.entry, '5');

  ops = rpnApplyOp(ops, '÷');
  assert.equal(formatRpnTape(ops), '20 5 ÷ = 4');
  ops = rpnBackspace(ops);
  assert.equal(formatRpnTape(ops), '20 5');
  assert.equal(ops.entry, '5');

  ops = rpnSwap(ops);
  assert.equal(formatRpnTape(ops), '20 5 ⇅');
  assert.equal(ops.entry, '20');
  ops = rpnBackspace(ops);
  assert.equal(formatRpnTape(ops), '20 5');
  assert.equal(ops.entry, '5');
  assert.deepEqual(ops.stack, [20_000_000n]);
});
