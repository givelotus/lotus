import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatXpi, makeReceipt, preparePayment, profile, receiveAddress, recipientAddress } from '../src/profile.js';
import { caip2, chainId, intentKind, method, protocol, supportedHandshake, validateRequest } from '../src/protocol.js';

const payment = {
  recipient: recipientAddress,
  amountAtoms: profile.observed_payment.send_atoms,
  feeAtoms: profile.observed_payment.fee_atoms,
  totalAtoms: profile.observed_payment.total_debit_atoms,
};
const request = {
  protocol, method, id: 'test', caip2, broadcast: false,
  intent: { kind: intentKind, chainId, profile: profile.profile, recipient: recipientAddress, amount: '1' },
};

test('pinned payment and deterministic local receipt use exact atom values', () => {
  assert.deepEqual(preparePayment(` ${recipientAddress}\n`, '1.000000'), payment);
  assert.equal(formatXpi(payment.feeAtoms), '0.287 XPI');
  assert.equal(formatXpi(payment.totalAtoms), '1.287 XPI');
  assert.equal(formatXpi(1), '0.000001 XPI');
  assert.equal(formatXpi(0), '0.00 XPI');
  assert.deepEqual(makeReceipt(payment, 1), {
    ...payment, id: 'vase-practice-preview-0001', profile: profile.profile,
    network: 'regtest', status: 'simulated', broadcast: false,
  });
});

test('invalid amounts, recipients and insufficient funds fail closed', () => {
  assert.throws(() => preparePayment('', ''), /Enter an amount in XPI and a recipient address\./);
  assert.throws(() => preparePayment('   ', '   '), /Enter an amount in XPI and a recipient address\./);
  for (const amount of ['0', '0.00', '-1', '-0.5']) {
    assert.throws(() => preparePayment(recipientAddress, amount), /Enter a positive amount in XPI\./);
  }
  for (const amount of ['', '1e0', '1,00', '0.0000001', '1.0000000', 'Infinity']) {
    assert.throws(
      () => preparePayment(recipientAddress, amount),
      /Enter an amount in XPI with up to six decimal places\./,
    );
  }
  for (const amount of ['1.1', '2']) {
    assert.throws(
      () => preparePayment(recipientAddress, amount),
      /The practice example payment sends exactly 1 XPI\./,
    );
  }
  for (const amount of ['100', '26']) {
    assert.throws(() => preparePayment(recipientAddress, amount), /Amount exceeds available balance\./);
  }
  assert.throws(
    () => preparePayment(recipientAddress.replace(/^rxpi/, 'xpi'), '1'),
    /Enter a valid Lotus practice address\./,
  );
  assert.throws(() => preparePayment('secret words', '1'), /Enter a valid Lotus practice address\./);
  assert.throws(() => preparePayment(receiveAddress, '1'), /Use the example practice recipient for this preview\./);
  assert.throws(
    () => preparePayment(recipientAddress, '1', payment.totalAtoms - 1),
    /Amount exceeds available balance\./,
  );
});

test('extension constrains the method, network, intent and broadcasting', () => {
  assert.equal(supportedHandshake({ requestedChains: [caip2] }), true);
  assert.equal(supportedHandshake({ requestedChains: [caip2, 'eip155:1'] }), false);
  assert.deepEqual(validateRequest(request), payment);
  for (const changes of [
    { method: 'wallet_requestSession' }, { method: 'wallet_signMessage' },
    { caip2: 'eip155:1' }, { intent: { ...request.intent, chainId: '1'.repeat(64) } },
    { intent: { ...request.intent, kind: 'lotus-v2-psbt' } },
    { intent: { ...request.intent, profile: 'other' } }, { broadcast: true }, { broadcast: undefined },
    { id: '<html>' }, { id: null },
  ]) {
    assert.throws(() => validateRequest({ ...request, ...changes }));
  }
});
