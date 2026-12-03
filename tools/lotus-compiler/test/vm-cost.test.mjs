import assert from 'node:assert/strict';
import test from 'node:test';
import { staticInvocationCu } from '../dist/vm-cost.js';

function instructionCost(scriptHex, initialSizes = []) {
  const script = Buffer.from(scriptHex, 'hex');
  return staticInvocationCu(script, initialSizes, 0, 0) - BigInt(script.length);
}

test('CHECKDATASIG charges the immediately preceding literal selector', () => {
  const operands = [64, 32, 32];
  for (const [literal, price] of [
    ['00', 210n], ['4e', 620n], ['4f', 49_400n], ['50', 210n],
    ['51', 49_400n], ['4d', 49_400n], ['1001000000000000000000000000000000', 620n],
  ]) {
    assert.equal(instructionCost(literal + 'bd', operands), instructionCost(literal) + price, literal);
  }
  assert.equal(instructionCost('bd', [...operands, 16]), 49_400n);
  assert.equal(instructionCost('0060bd', operands), instructionCost('0060') + 49_400n);
  assert.equal(instructionCost('7900bd'), instructionCost('7900') + 210n);
});

test('Merkle charges a fixed base and priced, bounded proof steps', () => {
  for (const [op, leafAndKey] of [['c0', [32]], ['c1', [32, 32]]]) {
    for (const [literal, step] of [['00', 2n], ['4e', 2n], ['4f', 2n], ['50', 4n], ['51', 4n]]) {
      assert.equal(instructionCost(literal + op, [...leafAndKey, 95]),
        instructionCost(literal) + 3n + 2n * step, op + literal);
    }
    assert.equal(instructionCost(op, [...leafAndKey, 0, 16]), 3n);
    assert.equal(instructionCost(op, [...leafAndKey, 64, 16]), 11n);
  }
  assert.equal(instructionCost('c0', [32, 8192, 16]), 3n + 64n * 4n);
  assert.equal(instructionCost('c1', [32, 32, 8192, 16]), 3n + 256n * 4n);
  assert.equal(instructionCost('7900c0'), instructionCost('7900') + 3n + 64n * 2n);
  assert.equal(instructionCost('7900c1'), instructionCost('7900') + 3n + 256n * 2n);
});

test('loop fallback keeps literal selectors with worst-case sizes', () => {
  // A body that changes stack height uses worst-case sizes. Its ZERO and
  // DROP each cost 81 cu at those sizes. Loop setup and close total 5 cu.
  assert.equal(instructionCost('4e6900bd6a', [64, 32, 32]), 5n + 81n + 210n);
  assert.equal(instructionCost('4e6900c0796a', [32]), 5n + 81n + (3n + 64n * 2n) + 81n);
});

test('the byte rate rounds the combined operand and result sizes once', () => {
  assert.equal(instructionCost('7a', [32]), 2n);
});
