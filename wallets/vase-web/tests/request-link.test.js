import assert from 'node:assert/strict';
import test from 'node:test';
import {
  UNIVERSAL_PAYMENT_LINK_BASE,
  createPaymentRequestLink,
  createUniversalPaymentLink,
  splitBillAmount,
} from '../src/request-link.js';
import { extractPaymentRequestHash } from '../src/pay-request.js';

test('payment request link includes an exact optional XPI amount', () => {
  const link = createPaymentRequestLink('txpi1sample', '25.000001');
  assert.deepEqual(extractPaymentRequestHash(link), { recipient: 'txpi1sample', amount: '25.000001' });
  assert.deepEqual(extractPaymentRequestHash(createPaymentRequestLink('txpi1sample')), { recipient: 'txpi1sample', amount: '' });
});

test('universal payment link encodes https://xpi.cash/s?to=<dest>[&amount=<xpi>] for payment codes and addresses', () => {
  const paymentCode = `xpi1z${'q'.repeat(111)}`;
  const directAddr = `xpi1p${'q'.repeat(58)}`;
  assert.equal(UNIVERSAL_PAYMENT_LINK_BASE, 'https://xpi.cash/s');
  assert.equal(
    createUniversalPaymentLink(paymentCode),
    `https://xpi.cash/s?to=${paymentCode}`,
  );
  assert.equal(
    createUniversalPaymentLink(paymentCode, '12.500000'),
    `https://xpi.cash/s?to=${paymentCode}&amount=12.5`,
  );
  assert.equal(
    createUniversalPaymentLink(directAddr, '0.000001'),
    `https://xpi.cash/s?to=${directAddr}&amount=0.000001`,
  );
  assert.throws(() => createUniversalPaymentLink('   '), /required/);
  assert.throws(() => createUniversalPaymentLink(paymentCode, '0'), /positive/);
});

test('bill splits use integer base units and reject invalid divisors', () => {
  assert.equal(splitBillAmount('10', 4), 2500000n);
  assert.equal(splitBillAmount('1', 3), 333333n);
  assert.equal(1000000n % 3n, 1n);
  assert.throws(() => splitBillAmount('1', 0), /people/);
  assert.throws(() => splitBillAmount('0.000001', 2), /too small/);
});
