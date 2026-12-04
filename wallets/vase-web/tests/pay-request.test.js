import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LOTUS_V2_REGTEST, encodeLotusV2KeyhashAddress, lotusV2Keyhash, lotusV2TestnetDescriptor,
} from '@frank/nakamoto/lotus-v2';
import { schnorr } from '@noble/curves/secp256k1';
import { extractPaymentRequestHash } from '../src/pay-request.js';
import { formatAtomsInput, parseLiveAmount, validatePaymentRequest } from '../src/live-payment.js';

function makeAddress(chain, scalar) {
  const key = new Uint8Array(32);
  key[31] = scalar;
  return encodeLotusV2KeyhashAddress(chain, lotusV2Keyhash(schnorr.getPublicKey(key)));
}

test('extractPaymentRequestHash parses #pay and #amount and ignores label/memo phishing params', () => {
  const addr = makeAddress(LOTUS_V2_REGTEST, 7);
  const parsed = extractPaymentRequestHash(
    `#pay=${addr}&amount=12.5&label=Trusted+Support&memo=Urgent+security+deposit&extra=ignored`,
  );
  assert.deepEqual(parsed, { recipient: addr, amount: '12.5' });
  assert.equal(Object.hasOwn(parsed, 'label'), false);
  assert.equal(Object.hasOwn(parsed, 'memo'), false);
  assert.equal(Object.hasOwn(parsed, 'extra'), false);

  assert.deepEqual(extractPaymentRequestHash(`#pay=${addr}`), { recipient: addr, amount: '' });
  assert.equal(extractPaymentRequestHash('#payments'), null);
  assert.equal(extractPaymentRequestHash(`#payments=${'a'.repeat(64)}`), null);
  assert.equal(extractPaymentRequestHash('#pay='), null);
  assert.equal(extractPaymentRequestHash('#pay=%20%20&amount=5'), null);
  assert.equal(extractPaymentRequestHash(''), null);
  assert.equal(extractPaymentRequestHash(null), null);
});

test('validatePaymentRequest validates recipient network and amount and rejects invalid addresses', () => {
  const regtestAddr = makeAddress(LOTUS_V2_REGTEST, 11);
  const testnetChain = lotusV2TestnetDescriptor('lotus-v2-testnet-check', '11'.repeat(32));
  const testnetAddr = makeAddress(testnetChain, 11);

  const valid = validatePaymentRequest({ recipient: regtestAddr.toUpperCase(), amount: '3.250000' }, LOTUS_V2_REGTEST);
  assert.deepEqual(valid, { recipient: regtestAddr, amount: '3.25', amountAtoms: 3_250_000n });

  const noAmount = validatePaymentRequest({ recipient: regtestAddr, amount: '' }, LOTUS_V2_REGTEST);
  assert.deepEqual(noAmount, { recipient: regtestAddr, amount: '', amountAtoms: undefined });

  assert.throws(() => validatePaymentRequest({ recipient: 'not-an-address', amount: '1' }, LOTUS_V2_REGTEST), /valid Lotus regtest address/);
  assert.throws(() => validatePaymentRequest({ recipient: testnetAddr, amount: '1' }, LOTUS_V2_REGTEST), /valid Lotus regtest address/);
  assert.throws(() => validatePaymentRequest({ recipient: regtestAddr, amount: '1.1234567' }, LOTUS_V2_REGTEST), /up to six decimal places/);
  assert.throws(() => validatePaymentRequest({ recipient: regtestAddr, amount: '0' }, LOTUS_V2_REGTEST), /positive amount/);
});

test('formatAtomsInput formats atoms cleanly and round-trips with parseLiveAmount', () => {
  for (const [atoms, expected] of [
    [1_000_000n, '1'],
    [1_500_000n, '1.5'],
    [1_234_567n, '1.234567'],
    [546n, '0.000546'],
    [999_780n, '0.99978'],
  ]) {
    const formatted = formatAtomsInput(atoms);
    assert.equal(formatted, expected);
    assert.equal(parseLiveAmount(formatted), atoms);
  }
  assert.equal(formatAtomsInput(0n), '0');
  assert.throws(() => formatAtomsInput(-1n), /non-negative/);
});
