import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LOTUS_V2_REGTEST, encodeLotusV2KeyhashAddress, lotusV2Keyhash, lotusV2TestnetDescriptor,
} from '@frank/nakamoto/lotus-v2';
import { schnorr } from '@noble/curves/secp256k1';
import { extractPaymentRequestHash } from '../src/pay-request.js';
import { formatAtomsInput, parseLiveAmount, validatePaymentRequest } from '../src/live-payment.js';
import {
  parseLotusPaymentUri, parseSendPaymentIntent, paymentReturnOrigins, rememberSubmittedReceipt, submittedReceipt,
} from '../src/payment-intent.js';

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

const checkoutRecipient = makeAddress(LOTUS_V2_REGTEST, 17);
const checkoutToken = Buffer.alloc(32, 200).toString('base64url');
const shopReceipt = 'https://shop.example/r/' + checkoutToken;
const localReceipt = 'http://localhost:4173/r/' + checkoutToken;
const allowed = paymentReturnOrigins('https://shop.example, http://localhost:4173');
const query = (extra = '') => `?to=${checkoutRecipient}&amount=1.234567${extra}`;

test('checkout intent accepts an exact decimal and only a canonical configured receipt', () => {
  for (const [href, origin] of [[shopReceipt, 'https://shop.example'], [localReceipt, 'http://localhost:4173']]) {
    const request = parseSendPaymentIntent(query(`&return=${encodeURIComponent(href)}`), false, allowed);
    assert.deepEqual(request, { recipient: checkoutRecipient, amount: '1.234567', returnTo: { href, origin }, source: 'intent' });
    assert.ok(Object.isFrozen(request) && Object.isFrozen(request.returnTo));
  }
  const request = parseSendPaymentIntent(query(), false, allowed);
  assert.equal(request.returnTo, undefined);
  assert.throws(() => parseSendPaymentIntent(query(), true, allowed), /Open the payment link again/);
  assert.throws(() => parseSendPaymentIntent('', false, allowed), /Open the payment link again/);
});

test('checkout rejects duplicate, unknown or malformed fields and invalid exact amounts', () => {
  for (const extra of [`&to=${checkoutRecipient}`, '&amount=1', '&return=a&return=b', '&memo=Urgent', '&%74o=x', '&&', '&']) {
    assert.throws(() => parseSendPaymentIntent(query(extra), false, allowed), /Invalid payment link fields/);
  }
  assert.throws(() => parseSendPaymentIntent(query('&return=%E0'), false, allowed), /Invalid payment link encoding/);
  for (const amount of ['', '-1', 'NaN', 'Infinity', '1e3', '1.0000001', '0.000000', '1%0A', '1+', '4611686018427.387905']) {
    assert.throws(() => parseSendPaymentIntent(`?to=${checkoutRecipient}&amount=${amount}`, false, allowed), /amount/);
  }
});

test('checkout rejects lookalike origins, executable or ambiguous receipt URLs', () => {
  const path = `/r/${checkoutToken}`;
  for (const malicious of [
    'javascript:alert(1)', 'data:text/html,hello', '//shop.example' + path, '/r/' + checkoutToken,
    'https://shop.example.evil.example' + path, 'https://evil.example' + path,
    'https://user:pass@shop.example' + path, 'https://shop.example:444' + path,
    'https://shop.example.' + path, 'https://shop.example:443' + path, 'https://shop.example\\' + path,
    'https://shop.example/else/../r/' + checkoutToken, 'https://shop.example/%72/' + checkoutToken,
    shopReceipt + '/', shopReceipt + '?return=bad', shopReceipt + '#fragment', `${shopReceipt} `,
    'http://127.0.0.1:4173' + path, 'http://localHost:4173' + path, 'http://localhost:9999' + path,
    'https://shop.example/r/short', 'https://shop.example/r/' + 't'.repeat(129), shopReceipt + '=',
    'https://shop.example/r/' + checkoutToken.slice(0, 42),
    'https://shop.example/r/' + checkoutToken.slice(0, 42) + 'B',
  ]) {
    assert.throws(() => parseSendPaymentIntent(query(`&return=${encodeURIComponent(malicious)}`), false, allowed), /receipt site/);
  }
  assert.throws(() => parseSendPaymentIntent(query(`&return=${encodeURIComponent(shopReceipt)}`), false, paymentReturnOrigins()), /receipt site/);
  assert.throws(() => paymentReturnOrigins('http://shop.example'), /exact HTTPS/);
  assert.throws(() => paymentReturnOrigins('http://127.0.0.1:4173'), /literal localhost/);
  assert.throws(() => paymentReturnOrigins('https://shop.example/'), /exact HTTPS/);
});

test('paste and scan accept a Lotus payment URI with an exact decimal amount', () => {
  assert.deepEqual(parseLotusPaymentUri(`\nlotus:${checkoutRecipient}?amount=1.020001\n`), {
    recipient: checkoutRecipient, amount: '1.020001',
  });
  assert.deepEqual(parseLotusPaymentUri(`LOTUS:${checkoutRecipient}?amount=1`), { recipient: checkoutRecipient, amount: '1' });
  assert.deepEqual(parseLotusPaymentUri(`lotus:${checkoutRecipient}`), { recipient: checkoutRecipient, amount: '' });
  assert.equal(parseLotusPaymentUri(checkoutRecipient), null);
  for (const bad of [
    `lotus:${checkoutRecipient}?`, `lotus://${checkoutRecipient}?amount=1`,
    `lotus:${checkoutRecipient}?amount=1&amount=2`, `lotus:${checkoutRecipient}?amount=1&return=evil`,
    `lotus:${checkoutRecipient}?amount=1#`, `lotus:${checkoutRecipient}?amount=1e6`,
  ]) {
    assert.throws(() => parseLotusPaymentUri(bad));
  }
});

test('offline fallback accepts only a locally acknowledged transaction ID', () => {
  const records = new Map();
  const storage = {
    setItem: (key, value) => records.set(key, value),
    getItem: key => records.get(key),
  };
  const txid = 'a1'.repeat(32);
  const forged = 'b2'.repeat(32);
  assert.equal(submittedReceipt(`#payments=${txid}`, storage), null);
  assert.equal(rememberSubmittedReceipt(txid, storage), true);
  assert.deepEqual([...records.values()], [txid]);
  assert.equal(submittedReceipt(`#payments=${txid}`, storage), txid);
  assert.equal(submittedReceipt(`#payments=${forged}`, storage), null);
  assert.equal(rememberSubmittedReceipt(txid, { setItem() { throw new Error('denied'); } }), false);
});
