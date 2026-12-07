import assert from 'node:assert/strict';
import test from 'node:test';
import { formatGroupedExactXpi, formatWholeXpi, formatWholeXpiParts } from '../src/display-xpi.js';

test('formatWholeXpi hides insignificant decimals on balances >= 1 XPI and floors toward zero', () => {
  assert.equal(formatWholeXpi(0n), '0 XPI');
  assert.equal(formatWholeXpi(2_628_116_345_151n), '2,628,116 XPI');
  assert.equal(formatWholeXpi(459_901_680_199n), '459,901 XPI');
  assert.equal(formatWholeXpi(4_998_895_175n), '4,998 XPI');
  assert.equal(formatWholeXpi(1_999_999n), '1 XPI');
  assert.deepEqual(formatWholeXpiParts(2_628_116_345_151n), { amount: '2,628,116', unit: 'XPI' });
});

test('formatWholeXpi preserves sub-1-XPI decimals so small amounts never display as 0 XPI', () => {
  assert.equal(formatWholeXpi(500_000n), '0.50 XPI');
  assert.equal(formatWholeXpi(1n), '0.000001 XPI');
  assert.equal(formatWholeXpi(-250_000n), '-0.25 XPI');
});

test('formatGroupedExactXpi preserves full on-chain precision with thousands separators', () => {
  assert.equal(formatGroupedExactXpi(2_628_116_345_151n), '2,628,116.345151 XPI');
  assert.equal(formatGroupedExactXpi(459_901_680_199n), '459,901.680199 XPI');
  assert.equal(formatGroupedExactXpi(0n), '0.00 XPI');
});
