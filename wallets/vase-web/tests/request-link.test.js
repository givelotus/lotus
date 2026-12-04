import assert from 'node:assert/strict';
import test from 'node:test';
import { createPaymentRequestLink, splitBillAmount } from '../src/request-link.js';
import { extractPaymentRequestHash } from '../src/pay-request.js';

test('payment request link includes an exact optional XPI amount', () => {
  const link = createPaymentRequestLink('txpi1sample', '25.000001');
  assert.deepEqual(extractPaymentRequestHash(link), { recipient: 'txpi1sample', amount: '25.000001' });
  assert.deepEqual(extractPaymentRequestHash(createPaymentRequestLink('txpi1sample')), { recipient: 'txpi1sample', amount: '' });
});

test('bill splits use integer base units and reject invalid divisors', () => {
  assert.equal(splitBillAmount('10', 4), 2500000n);
  assert.equal(splitBillAmount('1', 3), 333333n);
  assert.equal(1000000n % 3n, 1n);
  assert.throws(() => splitBillAmount('1', 0), /people/);
  assert.throws(() => splitBillAmount('0.000001', 2), /too small/);
});
