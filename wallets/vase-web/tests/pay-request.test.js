import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  LOTUS_MAX_MONEY,
  LOTUS_REGTEST,
  encodeLotusKeyhashAddress,
  lotusKeyhash,
  lotusTestnetDescriptor,
} from '@givelotus/nakamoto/lotus';
import { gcm } from '@noble/ciphers/aes';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { buildShareablePaymentRequestUrl, extractPaymentRequestHash } from '../src/pay-request.js';
import { formatAtomsInput, parseLiveAmount, validatePaymentRequest } from '../src/live-payment.js';
import {
  buildPaymentCallbackRedirectUrl,
  parseLotusPaymentUri,
  parseSendEntryLocation,
  parseSendPaymentIntent,
  parseUniversalLink,
  paymentReturnOrigins,
  rememberSubmittedReceipt,
  submittedReceipt,
} from '../src/payment-intent.js';
import {
  PAYREQ_CIPHER_VERSION,
  PAYREQ_KIND_CODE_PAYMENT_RECEIPT,
  PAYREQ_KIND_CODE_PAYMENT_REQUEST,
  PayreqUnsupportedVersionError,
  cborDecode,
  cborEncode,
  createPaymentReceiptEnvelope,
  createPaymentRequestEnvelope,
  decodePayreqEnvelopeCbor,
  encodePaymentCodeAddress,
  decryptPayreqEnvelope,
  decryptPayreqEnvelopeBytes,
  encodePayreqEnvelopeCbor,
  encryptPayreqEnvelope,
  encryptPayreqEnvelopeBytes,
  generatePayreqId,
  payreqTopicHashHex,
  verifyPayreqInboxAuthHeaders,
} from '../src/rapture-cbor.js';
import {
  acknowledgePayreqItem,
  blockSender,
  fetchPayreqInbox,
  getBlockedSenders,
  getContactAllowlistToken,
  ingestDecryptedInboxItems,
  isSenderBlocked,
  issueContactAllowlistToken,
  removeContactAllowlistToken,
  saveContactAllowlistToken,
  sendPaymentReceipt,
  sendPaymentRequest,
  unblockSender,
} from '../src/payreq-inbox.js';
import { getPaymentNote } from '../src/notes.js';

function makeAddress(chain, scalar) {
  const key = new Uint8Array(32);
  key[31] = scalar;
  return encodeLotusKeyhashAddress(chain, lotusKeyhash(schnorr.getPublicKey(key)));
}

test('extractPaymentRequestHash parses #pay and #amount and ignores label/memo phishing params', () => {
  const addr = makeAddress(LOTUS_REGTEST, 7);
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
  const regtestAddr = makeAddress(LOTUS_REGTEST, 11);
  const testnetChain = lotusTestnetDescriptor('lotus-testnet-check', '11'.repeat(32));
  const testnetAddr = makeAddress(testnetChain, 11);

  const valid = validatePaymentRequest({ recipient: regtestAddr.toUpperCase(), amount: '3.250000' }, LOTUS_REGTEST);
  assert.deepEqual(valid, { recipient: regtestAddr, amount: '3.25', amountAtoms: 3_250_000n });

  const noAmount = validatePaymentRequest({ recipient: regtestAddr, amount: '' }, LOTUS_REGTEST);
  assert.deepEqual(noAmount, { recipient: regtestAddr, amount: '', amountAtoms: undefined });

  assert.throws(() => validatePaymentRequest({ recipient: 'not-an-address', amount: '1' }, LOTUS_REGTEST), /valid Lotus regtest address/);
  assert.throws(() => validatePaymentRequest({ recipient: testnetAddr, amount: '1' }, LOTUS_REGTEST), /valid Lotus regtest address/);
  assert.throws(() => validatePaymentRequest({ recipient: regtestAddr, amount: '1.1234567' }, LOTUS_REGTEST), /up to six decimal places/);
  assert.throws(() => validatePaymentRequest({ recipient: regtestAddr, amount: '0' }, LOTUS_REGTEST), /positive amount/);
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

const checkoutRecipient = makeAddress(LOTUS_REGTEST, 17);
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

function makeMemoryStorage() {
  const data = new Map();
  return {
    getItem: key => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, String(value)); },
    removeItem: key => { data.delete(key); },
  };
}

function makePaymentKeys(seedByte) {
  const scanSecret = new Uint8Array(32).fill(seedByte);
  const spendSecret = new Uint8Array(32).fill(seedByte + 100);
  return {
    scanSecret,
    spendSecret,
    code: {
      scanPublicKey: schnorr.getPublicKey(scanSecret),
      spendPublicKey: schnorr.getPublicKey(spendSecret),
    },
  };
}

test('Rapture deterministic CBOR codec round-trips primitives and enforces canonical rules', () => {
  const rawBytes = Uint8Array.from([0xde, 0xad, 0xbe, 0xef]);
  const sample = new Map([
    [11, new Map([[1, 999_999_999_999], [0, 123]])],
    [0, 0],
    [2, 23],
    [3, 24],
    [4, 65535],
    [5, 1_765_260_000],
    [6, -1],
    [7, -100_000],
    [8, rawBytes],
    [9, 'Lotus XPI 🪷'],
    [10, [true, false, null, 'ok', 42]],
  ]);
  const encoded = cborEncode(sample);
  const decoded = cborDecode(encoded);
  assert.ok(decoded instanceof Map);
  assert.deepEqual([...decoded.keys()], [0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.equal(decoded.get(0), 0);
  assert.equal(decoded.get(2), 23);
  assert.equal(decoded.get(3), 24);
  assert.equal(decoded.get(4), 65535);
  assert.equal(decoded.get(5), 1_765_260_000);
  assert.equal(decoded.get(6), -1);
  assert.equal(decoded.get(7), -100_000);
  assert.deepEqual(decoded.get(8), rawBytes);
  assert.equal(decoded.get(9), 'Lotus XPI 🪷');
  assert.deepEqual(decoded.get(10), [true, false, null, 'ok', 42]);
  assert.equal(decoded.get(11).get(0), 123);
  assert.equal(decoded.get(11).get(1), 999_999_999_999);

  // Different insertion order -> identical deterministic bytes.
  const a = cborEncode(new Map([[5, 'b'], [0, 'a'], [2, 'c']]));
  const b = cborEncode(new Map([[0, 'a'], [2, 'c'], [5, 'b']]));
  assert.deepEqual(a, b);

  // Rejects empty, truncated, trailing, non-canonical, float, indefinite, tag, unsorted/dup/non-uint keys.
  assert.throws(() => cborDecode(new Uint8Array(0)));
  assert.throws(() => cborDecode(Uint8Array.from([0x44, 0x01, 0x02])));
  assert.throws(() => cborDecode(Uint8Array.from([0x01, 0x02])));
  assert.throws(() => cborDecode(Uint8Array.from([0x18, 0x05])));
  assert.throws(() => cborDecode(Uint8Array.from([0xfa, 0x3f, 0x80, 0x00, 0x00])));
  assert.throws(() => cborDecode(Uint8Array.from([0x9f, 0xff])));
  assert.throws(() => cborDecode(Uint8Array.from([0xc1, 0x00])));
  assert.throws(() => cborDecode(Uint8Array.from([0xa2, 0x02, 0x00, 0x01, 0x00])));
  assert.throws(() => cborDecode(Uint8Array.from([0xa2, 0x01, 0x00, 0x01, 0x00])));
  assert.throws(() => cborEncode({ k: 1 }));
  assert.throws(() => cborEncode(new Map([[-1, 1]])));
  assert.throws(() => cborDecode(Uint8Array.from([0xa1, 0x61, 0x61, 0x01])));
});

test('Rapture CBOR v1 ECIES envelopes match Dart wire format and verify sealed-sender BIP-340 signatures', () => {
  const recipient = makePaymentKeys(51);
  const sender = makePaymentKeys(52);
  const imposter = makePaymentKeys(53);
  const senderCode = encodePaymentCodeAddress('rxpi', sender.code);
  const idHex = generatePayreqId();
  const txidHex = Array.from({ length: 32 }, (_, i) => (i + 1).toString(16).padStart(2, '0')).join('');
  const createdAt = new Date('2026-12-09T11:00:00.000Z');

  // 1. Signed payment_request
  const reqEnv = createPaymentRequestEnvelope({
    id: idHex,
    amountSats: 12_500_000,
    replyDestination: senderCode,
    memo: 'Dinner split',
    tag: 'Expense',
    sender: { name: 'Alice', paymentCode: senderCode },
    createdAt,
  });
  assert.equal(reqEnv.stamp, '');
  const reqBlob = encryptPayreqEnvelopeBytes({
    envelope: reqEnv,
    recipientXOnlyPubkey: recipient.code.scanPublicKey,
    senderSecretKey: sender.scanSecret,
  });
  assert.equal(reqBlob[0], PAYREQ_CIPHER_VERSION);
  assert.ok(reqBlob[1] === 0x02 || reqBlob[1] === 0x03);

  const reqDecoded = decryptPayreqEnvelopeBytes({
    blob: reqBlob,
    recipientSecretKey: recipient.scanSecret,
    recipientXOnlyPubkey: recipient.code.scanPublicKey,
  });
  assert.equal(reqDecoded.v, 1);
  assert.equal(reqDecoded.minReaderVersion, 1);
  assert.equal(reqDecoded.kindCode, PAYREQ_KIND_CODE_PAYMENT_REQUEST);
  assert.equal(reqDecoded.id, idHex);
  assert.equal(reqDecoded.sender.name, 'Alice');
  assert.equal(reqDecoded.sender.paymentCode, senderCode);
  assert.equal(reqDecoded.body.amountSats, 12_500_000);
  assert.equal(reqDecoded.body.memo, 'Dinner split');
  assert.equal(reqDecoded.body.tag, 'Expense');
  assert.equal(reqDecoded.senderVerified, true);

  // Tampered ciphertext must fail authentication.
  const tampered = reqBlob.slice();
  tampered[tampered.length - 1] ^= 0x01;
  assert.throws(() => decryptPayreqEnvelopeBytes({
    blob: tampered,
    recipientSecretKey: recipient.scanSecret,
    recipientXOnlyPubkey: recipient.code.scanPublicKey,
  }), /authenticate/);

  // Forged sealed-sender signature (signed by imposter claiming senderCode) sets senderVerified=false.
  const forgedB64 = encryptPayreqEnvelope({
    envelope: reqEnv,
    recipientXOnlyPubkey: recipient.code.scanPublicKey,
    senderSecretKey: imposter.scanSecret,
  });
  const forgedDecoded = decryptPayreqEnvelope({
    ciphertextBase64: forgedB64,
    recipientSecretKey: recipient.scanSecret,
    recipientXOnlyPubkey: recipient.code.scanPublicKey,
  });
  assert.equal(forgedDecoded.senderVerified, false);

  // 2. payment_receipt: verify exact outer framing {0,1,2,3,4} & inner 0-indexed primitives.
  const receiptEnv = createPaymentReceiptEnvelope({
    id: idHex,
    amountSats: 42_000_000,
    txid: txidHex,
    note: 'Thanks for hosting!',
    tag: 'Gift',
    replyDestination: senderCode,
    sender: { name: 'Alice', paymentCode: senderCode },
    createdAt,
  });
  const receiptCbor = encodePayreqEnvelopeCbor(receiptEnv, { senderSecretKey: sender.scanSecret });
  const outerMap = cborDecode(receiptCbor);
  assert.deepEqual([...outerMap.keys()], [0, 1, 2, 3, 4]);
  assert.equal(outerMap.get(0), PAYREQ_KIND_CODE_PAYMENT_RECEIPT);
  assert.equal(outerMap.get(1), 1);
  assert.equal(outerMap.get(2), 1);
  assert.equal(outerMap.get(4).length, 64);

  const innerMap = cborDecode(outerMap.get(3));
  assert.equal(innerMap.get(0).length, 16);
  assert.deepEqual([...innerMap.get(1).keys()], [0, 1]);
  assert.equal(innerMap.get(1).get(0), Math.floor(createdAt.getTime() / 1000));
  assert.equal(innerMap.get(1).get(1), 0);
  const bodyMap = innerMap.get(5);
  assert.equal(bodyMap.get(0), 42_000_000);
  assert.equal(bodyMap.get(4).length, 32);

  const receiptDecoded = decodePayreqEnvelopeCbor(receiptCbor);
  assert.equal(receiptDecoded.kind, 'payment_receipt');
  assert.equal(receiptDecoded.body.txid, txidHex);
  assert.equal(receiptDecoded.body.memo, 'Thanks for hosting!');
  assert.equal(receiptDecoded.senderVerified, true);

  // 3. min_reader_version rejection & additive unknown key tolerance.
  const futureInner = cborEncode(new Map([
    [0, new Uint8Array(16).fill(7)],
    [1, new Map([[0, 1_765_260_000], [1, 0]])],
    [2, new Map([[0, 1_765_864_800], [1, 0]])],
    [5, new Map([[0, 5_000_000], [77, 'future-field']])],
    [99, 'future-payload-field'],
  ]));
  const unsupportedOuter = cborEncode(new Map([[0, 1], [1, 2], [2, 2], [3, futureInner]]));
  assert.throws(() => decodePayreqEnvelopeCbor(unsupportedOuter), PayreqUnsupportedVersionError);

  const tolerantOuter = cborEncode(new Map([[0, 99], [1, 2], [2, 1], [3, futureInner]]));
  const tolerantDecoded = decodePayreqEnvelopeCbor(tolerantOuter);
  assert.equal(tolerantDecoded.kind, 'kind_99');
  assert.equal(tolerantDecoded.body.amountSats, 5_000_000);
});

test('Payment messages preserve safe amount bytes and enforce the Lotus payment limit', () => {
  const options = {
    id: '0123456789abcdef'.repeat(2),
    createdAt: new Date('2026-12-09T11:00:00.000Z'),
    replyDestination: 'dest',
    txid: 'ab'.repeat(32),
  };
  const fixtures = [
    [
      createPaymentRequestEnvelope,
      'a4000101010201035835a400500123456789abcdef0123456789abcdef01a2001a6b1934b0010002a2001a6b226f30010005a2001a00bebc20036464657374',
    ],
    [
      createPaymentReceiptEnvelope,
      'a4000201010201035858a400500123456789abcdef0123456789abcdef01a2001a6b1934b0010002a2001a6b226f30010005a3001a00bebc20036464657374045820' + options.txid,
    ],
  ];

  for (const [createEnvelope, safeWire] of fixtures) {
    const makeEnvelope = (amountSats) => createEnvelope({ ...options, amountSats });
    for (const amount of [12_500_000, 12_500_000n]) {
      const envelope = makeEnvelope(amount);
      assert.equal(envelope.body.amountSats, 12_500_000);
      const bytes = encodePayreqEnvelopeCbor(envelope);
      assert.equal(Buffer.from(bytes).toString('hex'), safeWire);
      assert.equal(decodePayreqEnvelopeCbor(bytes).body.amountSats, 12_500_000);
    }
    for (const amount of [Number.MAX_SAFE_INTEGER, LOTUS_MAX_MONEY]) {
      const bytes = encodePayreqEnvelopeCbor(makeEnvelope(amount));
      assert.equal(decodePayreqEnvelopeCbor(bytes).body.amountSats, amount);
    }

    const valid = makeEnvelope(1);
    const outer = cborDecode(encodePayreqEnvelopeCbor(valid));
    const inner = cborDecode(outer.get(3));
    for (const amount of [Number.MAX_SAFE_INTEGER + 1, LOTUS_MAX_MONEY + 1n, 0, '1']) {
      assert.throws(() => makeEnvelope(amount), RangeError);
      assert.throws(() => encodePayreqEnvelopeCbor({
        ...valid, body: { ...valid.body, amountSats: amount },
      }), RangeError);
      // Unsafe JS numbers cannot be encoded, but peers can send exact CBOR integers.
      if (amount === Number.MAX_SAFE_INTEGER + 1) continue;
      inner.get(5).set(0, amount);
      outer.set(3, cborEncode(inner));
      assert.throws(() => decodePayreqEnvelopeCbor(cborEncode(outer)), RangeError);
    }
  }

  const largeRequest = createPaymentRequestEnvelope({
    id: '00112233445566778899aabbccddeeff',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    amountSats: 9_007_199_254_740_993n,
    replyDestination: 'target',
  });
  const dartWire = 'a400010101020103583ba4005000112233445566778899aabbccddeeff01a2001a6955b900010002a2001a695ef380010005a2001b00200000000000010366746172676574';
  assert.equal(Buffer.from(encodePayreqEnvelopeCbor(largeRequest)).toString('hex'), dartWire);
  assert.equal(decodePayreqEnvelopeCbor(Buffer.from(dartWire, 'hex')).body.amountSats, largeRequest.body.amountSats);
});

test('Encrypted legacy JSON accepts canonical decimal amounts without rounding', async () => {
  const { scanSecret, code: { scanPublicKey } } = makePaymentKeys(64);
  const ephemeralPubkey = secp256k1.getPublicKey(new Uint8Array(32).fill(11), true);
  const sharedX = secp256k1.getSharedSecret(scanSecret, ephemeralPubkey, true).subarray(1, 33);
  const key = hkdf(sha256, sharedX, ephemeralPubkey,
    Buffer.from(`lotus/payreq/v1:ecies-aes256gcm:${Buffer.from(scanPublicKey).toString('hex')}`), 32);
  const header = Buffer.concat([Buffer.from([PAYREQ_CIPHER_VERSION]), ephemeralPubkey]);
  const aad = Buffer.concat([header, scanPublicKey]);
  const txid = 'ab'.repeat(32);
  let nonceIndex = 0;
  const decryptLegacy = (kind, amountSats) => {
    const nonce = Buffer.alloc(12);
    nonce.writeUInt32BE(++nonceIndex, 8);
    const json = Buffer.from(JSON.stringify({
      v: 1,
      kind,
      id: kind,
      createdAt: '2026-01-01T00:00:00Z',
      expiresAt: '2026-01-08T00:00:00Z',
      body: { amountSats, txid, memo: 'Dinner', replyDestination: 'target' },
    }));
    return decryptPayreqEnvelopeBytes({
      blob: Buffer.concat([header, nonce, gcm(key, nonce, aad).encrypt(json)]),
      recipientSecretKey: scanSecret,
      recipientXOnlyPubkey: scanPublicKey,
    });
  };

  const items = [];
  for (const kind of ['payment_request', 'payment_receipt']) {
    assert.equal(decryptLegacy(kind, 53).body.amountSats, 53);
    assert.equal(decryptLegacy(kind, '53').body.amountSats, 53);
    assert.equal(decryptLegacy(kind, String(LOTUS_MAX_MONEY)).body.amountSats, LOTUS_MAX_MONEY);
    items.push({ envelope: decryptLegacy(kind, '9007199254740993') });
    for (const invalid of ['01', ' 1', '1\n', '+1', '1.0', '1e3', '0x2', '0',
      String(LOTUS_MAX_MONEY + 1n), Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(() => decryptLegacy(kind, invalid), RangeError);
    }
  }
  const storage = makeMemoryStorage();
  const checkpoint = 'aa'.repeat(32);
  const ingested = await ingestDecryptedInboxItems({ items, storage, checkpoint });
  assert.deepEqual(ingested.items.map(item => item.amountSats), [9_007_199_254_740_993n, 9_007_199_254_740_993n]);
  assert.equal(getPaymentNote(checkpoint, txid, storage), 'Dinner');
});

test('Blind inbox HTTP client preserves large amounts through authenticated delivery, notes, and blocklist auto-delete', async () => {
  const recipient = makePaymentKeys(61);
  const sender = makePaymentKeys(62);
  const recipientCode = encodePaymentCodeAddress('rxpi', recipient.code);
  const senderCode = encodePaymentCodeAddress('rxpi', sender.code);
  const expectedTopic = payreqTopicHashHex(recipient.code.scanPublicKey);
  const storage = makeMemoryStorage();
  const checkpoint = 'aa'.repeat(32);
  const requestAmount = 9_007_199_254_740_993n;
  const paymentAmount = 9_007_199_254_740_997n;

  // Mock relay verifying canonical /api/v1/payreq/* paths and BIP-340 auth headers.
  const storedItems = [];
  const seenRequests = [];
  const fetchImpl = async (url, init = {}) => {
    const method = init.method || 'GET';
    const parsedUrl = new URL(url);
    seenRequests.push({ method, path: parsedUrl.pathname, headers: init.headers || {} });

    if (method === 'POST' && parsedUrl.pathname === '/api/v1/payreq/tokens') {
      const body = JSON.parse(init.body);
      assert.equal(body.topicHash, expectedTopic);
      assert.equal(verifyPayreqInboxAuthHeaders(init.headers, { topicHashHex: expectedTopic }), true);
      return {
        ok: true,
        status: 201,
        json: async () => ({
          contactToken: 'tok_allowlist_123',
          topicHash: expectedTopic,
          expiresAt: '2027-12-09T00:00:00Z',
        }),
      };
    }

    if (method === 'POST' && parsedUrl.pathname === '/api/v1/payreq/inbox') {
      const body = JSON.parse(init.body);
      assert.equal(body.topicHash, expectedTopic);
      assert.equal('X-Lotus-Stamp' in (init.headers || {}), false);
      const id = `item-${storedItems.length + 1}`;
      storedItems.push({ id, ciphertext: body.ciphertext });
      return {
        ok: true,
        status: 201,
        json: async () => ({ id, expiresAt: '2026-12-16T00:00:00Z' }),
      };
    }

    if (method === 'GET' && parsedUrl.pathname === `/api/v1/payreq/inbox/${expectedTopic}`) {
      assert.equal(verifyPayreqInboxAuthHeaders(init.headers, { topicHashHex: expectedTopic }), true);
      return {
        ok: true,
        status: 200,
        json: async () => ({ topicHash: expectedTopic, items: [...storedItems] }),
      };
    }

    if (method === 'DELETE' && parsedUrl.pathname.startsWith(`/api/v1/payreq/inbox/${expectedTopic}/`)) {
      assert.equal(verifyPayreqInboxAuthHeaders(init.headers, { topicHashHex: expectedTopic }), true);
      const id = parsedUrl.pathname.split('/').pop();
      const idx = storedItems.findIndex(item => item.id === id);
      if (idx >= 0) storedItems.splice(idx, 1);
      return {
        ok: true,
        status: 200,
        json: async () => ({ deleted: true, id }),
      };
    }

    return { ok: false, status: 404, json: async () => ({ error: 'not found' }) };
  };

  // 1. Issue contact allowlist token via POST /api/v1/payreq/tokens
  const issued = await issueContactAllowlistToken({
    serverOrigin: 'https://wallet.lotus.net',
    keys: recipient,
    fetchImpl,
  });
  assert.equal(issued.contactToken, 'tok_allowlist_123');
  assert.equal(saveContactAllowlistToken(checkpoint, recipientCode, issued, storage), true);
  assert.equal(getContactAllowlistToken(checkpoint, recipientCode, storage), 'tok_allowlist_123');

  // 2. Bounce payment_request & payment_receipt with contact token header
  const reqRes = await sendPaymentRequest({
    serverOrigin: 'https://wallet.lotus.net',
    recipientPaymentCode: recipientCode,
    amountSats: requestAmount,
    replyDestination: senderCode,
    memo: 'Coffee',
    senderName: 'Alice',
    senderPaymentCode: senderCode,
    senderSecretKey: sender.scanSecret,
    contactToken: issued.contactToken,
    fetchImpl,
  });
  assert.equal(reqRes.id, 'item-1');
  assert.equal(seenRequests[1].headers['X-Lotus-Contact-Token'], 'tok_allowlist_123');

  const txid = 'cd'.repeat(32);
  const receiptRes = await sendPaymentReceipt({
    serverOrigin: 'https://wallet.lotus.net',
    recipientPaymentCode: recipientCode,
    amountSats: paymentAmount,
    txid,
    note: 'Lunch thanks!',
    senderName: 'Alice',
    senderPaymentCode: senderCode,
    senderSecretKey: sender.scanSecret,
    fetchImpl,
  });
  assert.equal(receiptRes.id, 'item-2');

  // 3. Pull inbox & ingest: Needs Action (payment_request), Updates (payment_receipt + auto-saved note)
  const fetched = await fetchPayreqInbox({
    serverOrigin: 'https://wallet.lotus.net',
    keys: recipient,
    fetchImpl,
  });
  assert.equal(fetched.length, 2);
  assert.equal(fetched[0].envelope.body.amountSats, requestAmount);
  assert.equal(fetched[1].envelope.body.amountSats, paymentAmount);

  const malformed = fetched.map(({ id, envelope }) => ({
    id,
    envelope: { ...envelope, body: { ...envelope.body, amountSats: Number.MAX_SAFE_INTEGER + 1 } },
  }));
  const rejected = await ingestDecryptedInboxItems({ items: malformed, checkpoint, storage });
  assert.deepEqual(rejected.items, []);
  assert.equal(getPaymentNote(checkpoint, txid, storage), '');

  const ingested = await ingestDecryptedInboxItems({
    items: fetched,
    checkpoint,
    storage,
  });
  assert.equal(ingested.blockedIds.length, 0);
  assert.equal(ingested.items.length, 2);
  assert.equal(ingested.items[0].section, 'needsAction');
  assert.equal(ingested.items[0].amountSats, requestAmount);
  assert.equal(formatAtomsInput(ingested.items[0].amountSats), '9007199254.740993');
  assert.equal(ingested.items[0].senderVerified, true);
  assert.equal(ingested.items[1].section, 'updates');
  assert.equal(ingested.items[1].amountSats, paymentAmount);
  assert.equal(ingested.items[1].senderVerified, true);
  assert.equal(getPaymentNote(checkpoint, txid, storage), 'Lunch thanks!');

  // 4. Local sender blocklist silently drops & auto-deletes from server
  blockSender(checkpoint, senderCode, storage);
  assert.equal(isSenderBlocked(checkpoint, senderCode, storage), true);
  assert.deepEqual(getBlockedSenders(checkpoint, storage), [senderCode.toLowerCase()]);

  const deletedRemoteIds = [];
  const afterBlock = await ingestDecryptedInboxItems({
    items: fetched,
    checkpoint,
    storage,
    onRemoteDelete: async (item) => {
      deletedRemoteIds.push(item.id);
      await acknowledgePayreqItem({
        serverOrigin: 'https://wallet.lotus.net',
        keys: recipient,
        id: item.id,
        fetchImpl,
      });
    },
  });
  assert.equal(afterBlock.items.length, 0);
  assert.deepEqual(afterBlock.blockedIds, ['item-1', 'item-2']);
  assert.deepEqual(deletedRemoteIds, ['item-1', 'item-2']);
  assert.equal(storedItems.length, 0);

  unblockSender(checkpoint, senderCode, storage);
  assert.equal(isSenderBlocked(checkpoint, senderCode, storage), false);
  assert.equal(removeContactAllowlistToken(checkpoint, recipientCode, storage), true);
  assert.equal(getContactAllowlistToken(checkpoint, recipientCode, storage), '');

  // 5. Shareable fallback URL builder
  const shareUrl = buildShareablePaymentRequestUrl({
    to: checkoutRecipient,
    amountAtoms: 2_500_000n,
    memo: 'Lunch',
  });
  assert.equal(shareUrl, `https://xpi.cash/s?to=${checkoutRecipient}&amount=2.5&memo=Lunch`);
});

test('parseUniversalLink parses xpi.cash/{s,a,p}, wallet.lotus.net/{send,auth,pair}, lotus:, lotus-auth:, and raw addresses/payment codes', () => {
  const paymentCode = `xpi1z${'q'.repeat(111)}`;
  const now = Date.parse('2026-12-08T00:01:00Z');

  // 1. xpi.cash/s & wallet.lotus.net/send
  const shortSend = parseUniversalLink(`https://xpi.cash/s?to=${paymentCode}&amount=25.5`, { now });
  assert.equal(shortSend.kind, 'send');
  assert.equal(shortSend.recipient, paymentCode);
  assert.equal(shortSend.recipientKind, 'payment-code');
  assert.equal(shortSend.amount, '25.5');

  const fullSend = parseUniversalLink(`https://wallet.lotus.net/send?to=${checkoutRecipient}&amount=1.25`, { now });
  assert.equal(fullSend.kind, 'send');
  assert.equal(fullSend.recipient, checkoutRecipient);
  assert.equal(fullSend.recipientKind, 'address');
  assert.equal(fullSend.amount, '1.25');

  // 2. xpi.cash/a, wallet.lotus.net/auth, and lotus-auth://auth/v1
  const authQuery = 'v=1&action=login&origin=https%3A%2F%2Flotus.net&nonce=0123456789abcdef0123456789abcdef'
    + '&issuedAt=2026-12-08T00%3A00%3A00Z&expiresAt=2026-12-08T00%3A05%3A00Z'
    + '&callback=https%3A%2F%2Flotus.net%2Fapi%2Fv1%2Fauth%2Fverify&state=st_9f8e7d6c5b4a3210';
  const shortAuth = parseUniversalLink(`https://xpi.cash/a?${authQuery}&responseMode=post`, { now });
  assert.equal(shortAuth.kind, 'auth');
  assert.equal(shortAuth.action, 'login');
  assert.equal(shortAuth.origin, 'https://lotus.net');
  assert.equal(shortAuth.responseMode, 'post');

  const fullAuth = parseUniversalLink(`https://wallet.lotus.net/auth?${authQuery}`, { now });
  assert.equal(fullAuth.kind, 'auth');
  assert.equal(fullAuth.responseMode, 'fragment');

  const schemeAuth = parseUniversalLink(`lotus-auth://auth/v1?${authQuery}`, { now });
  assert.equal(schemeAuth.kind, 'auth');
  assert.equal(schemeAuth.responseMode, 'post');

  // 3. xpi.cash/p, wallet.lotus.net/pair, and vase-pair:v1
  const session = '0123456789abcdef0123456789abcdef';
  const shortPair = parseUniversalLink(`https://xpi.cash/p?v=1&scheme=vase-pair:v1&session=${session}&bouncer=https%3A%2F%2Fwallet.lotus.net`, { now });
  assert.equal(shortPair.kind, 'pair');
  assert.equal(shortPair.session, session);
  assert.equal(shortPair.bouncer, 'https://wallet.lotus.net');

  const fullPair = parseUniversalLink(`https://wallet.lotus.net/pair?v=1&scheme=vase-pair:v1&session=${session}`, { now });
  assert.equal(fullPair.kind, 'pair');
  assert.equal(fullPair.session, session);

  const schemePair = parseUniversalLink(`vase-pair:v1?s=${session}&b=https%3A%2F%2Fwallet.lotus.net`, { now });
  assert.equal(schemePair.kind, 'pair');
  assert.equal(schemePair.session, session);

  // 4. lotus: URI and raw payment code / address
  const lotusUri = parseUniversalLink(`lotus:${paymentCode}?amount=3`, { now });
  assert.equal(lotusUri.kind, 'send');
  assert.equal(lotusUri.recipient, paymentCode);
  assert.equal(lotusUri.amount, '3');

  const rawCode = parseUniversalLink(paymentCode, { now });
  assert.equal(rawCode.kind, 'send');
  assert.equal(rawCode.recipientKind, 'payment-code');
  assert.equal(rawCode.amount, '');

  const rawAddr = parseUniversalLink(checkoutRecipient, { now });
  assert.equal(rawAddr.kind, 'send');
  assert.equal(rawAddr.recipientKind, 'address');

  // 5. Fail-closed rejections
  assert.throws(
    () => parseUniversalLink(`https://xpi.cash/a?${authQuery.replace('lotus.net%2Fapi', 'evil.com%2Fapi')}`, { now }),
    (err) => err.code === 'CALLBACK_REJECTED',
  );
  assert.throws(
    () => parseUniversalLink(`https://xpi.cash/a?${authQuery}`, { now: Date.parse('2026-12-08T00:06:00Z') }),
    (err) => err.code === 'EXPIRED_REQUEST',
  );
  assert.throws(
    () => parseUniversalLink(`https://xpi.cash/p?v=1&scheme=vase-pair:v1&session=${session}&pin=123456`, { now }),
    (err) => err.code === 'INVALID_REQUEST',
  );
  assert.throws(
    () => parseUniversalLink(`https://xpi.cash/s?to=${checkoutRecipient}&address=${paymentCode}`, { now }),
    (err) => err.code === 'INVALID_REQUEST',
  );
});

test('parseSendEntryLocation supports browser-connect /send universal links, preserves legacy return links, and builds callback redirects', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const boobyOrigin = 'https://lotus-samples.lotus-net.workers.dev';
  const boobyCallback = `${boobyOrigin}/blue-footed-booby/`;
  const chainId = 'bip122:73385671f9a3af0b0f7d2d31b8756ab5';

  // 1. Exact blue-footed-booby / browser-connect universal-link shape on wallet.lotus.net/send
  const boobyUrl = new URL('https://wallet.lotus.net/send');
  boobyUrl.searchParams.set('to', checkoutRecipient);
  boobyUrl.searchParams.set('amount', '25');
  boobyUrl.searchParams.set('chainId', chainId);
  boobyUrl.searchParams.set('memo', 'Blue-Footed Booby Print');
  boobyUrl.searchParams.set('callback', boobyCallback);
  boobyUrl.searchParams.set('origin', boobyOrigin);
  boobyUrl.searchParams.set('state', 'st_booby_12345678');
  boobyUrl.searchParams.set('responseMode', 'fragment');
  boobyUrl.searchParams.set('intentId', 'order-booby-01');
  boobyUrl.searchParams.set('expiresAt', '2026-12-10T12:15:00Z');

  const parsedBooby = parseSendEntryLocation(
    { href: boobyUrl.toString(), search: boobyUrl.search, hostname: boobyUrl.hostname },
    { returnOrigins: allowed, now },
  );
  assert.equal(parsedBooby.source, 'universal-link');
  assert.equal(parsedBooby.recipient, checkoutRecipient);
  assert.equal(parsedBooby.amount, '25');
  assert.equal(parsedBooby.chainId, chainId);
  assert.equal(parsedBooby.memo, 'Blue-Footed Booby Print');
  assert.equal(parsedBooby.origin, boobyOrigin);
  assert.equal(parsedBooby.callback, boobyCallback);
  assert.equal(parsedBooby.state, 'st_booby_12345678');
  assert.equal(parsedBooby.responseMode, 'fragment');
  assert.equal(parsedBooby.intentId, 'order-booby-01');

  // 2. Callback redirect URL construction: fragment mode vs query mode + cancel error
  const txid = 'ef'.repeat(32);
  const fragOk = buildPaymentCallbackRedirectUrl(parsedBooby, { status: 'ok', txid });
  assert.ok(fragOk.startsWith(`${boobyCallback}#`));
  const fragParams = new URLSearchParams(new URL(fragOk).hash.slice(1));
  assert.equal(fragParams.get('status'), 'ok');
  assert.equal(fragParams.get('txid'), txid);
  assert.equal(fragParams.get('state'), 'st_booby_12345678');
  assert.equal(fragParams.get('intentId'), 'order-booby-01');

  const queryBoobyUrl = new URL(boobyUrl.toString());
  queryBoobyUrl.searchParams.set('responseMode', 'query');
  const parsedQueryBooby = parseSendEntryLocation(
    { href: queryBoobyUrl.toString(), search: queryBoobyUrl.search, hostname: queryBoobyUrl.hostname },
    { returnOrigins: allowed, now },
  );
  assert.equal(parsedQueryBooby.responseMode, 'query');
  const queryOk = buildPaymentCallbackRedirectUrl(parsedQueryBooby, { status: 'ok', txid });
  const queryUrl = new URL(queryOk);
  assert.equal(queryUrl.hash, '');
  assert.equal(queryUrl.searchParams.get('status'), 'ok');
  assert.equal(queryUrl.searchParams.get('txid'), txid);
  assert.equal(queryUrl.searchParams.get('state'), 'st_booby_12345678');

  const fragCancel = buildPaymentCallbackRedirectUrl(parsedBooby, {
    status: 'error',
    error: 'user_rejected',
  });
  const cancelParams = new URLSearchParams(new URL(fragCancel).hash.slice(1));
  assert.equal(cancelParams.get('status'), 'error');
  assert.equal(cancelParams.get('error'), 'user_rejected');
  assert.equal(cancelParams.get('state'), 'st_booby_12345678');

  // 3. Legacy /send?to=...&amount=...&return=... still works identically
  const legacyUrl = `https://wallet.lotus.net/send?to=${checkoutRecipient}&amount=1.234567&return=${encodeURIComponent(shopReceipt)}`;
  const parsedLegacy = parseSendEntryLocation(legacyUrl, { returnOrigins: allowed, now });
  assert.equal(parsedLegacy.source, 'intent');
  assert.equal(parsedLegacy.recipient, checkoutRecipient);
  assert.equal(parsedLegacy.amount, '1.234567');
  assert.equal(parsedLegacy.returnTo.href, shopReceipt);

  // 4. Malformed / untrusted callback (origin mismatch) fails closed
  const evilUrl = new URL(boobyUrl.toString());
  evilUrl.searchParams.set('callback', 'https://evil.example/steal');
  assert.throws(
    () =>
      parseSendEntryLocation(
        { href: evilUrl.toString(), search: evilUrl.search, hostname: evilUrl.hostname },
        { returnOrigins: allowed, now },
      ),
    (err) => err.code === 'CALLBACK_REJECTED',
  );
  assert.equal(
    buildPaymentCallbackRedirectUrl({
      origin: boobyOrigin,
      callback: 'https://evil.example/steal',
      state: 'st_123',
      responseMode: 'fragment',
    }, { status: 'ok', txid }),
    null,
  );
});

test('recipient-only payment-code /send links parse cleanly and apply immediately on unlock', () => {
  const paymentCode =
    'txpi1z3l6c3cse4w3azkftkhacmuazxv2yd7dmwm597vc657lv20yyh6h745l53dkq0ag6ncc0rwkd944an2sqy20k0lag9gluptah7gd87ucexy8hr4h';
  const sendUrl = new URL(`https://wallet.lotus.net/send?to=${paymentCode}`);
  const parsed = parseSendEntryLocation({
    href: sendUrl.href,
    search: sendUrl.search,
    hostname: sendUrl.hostname,
  });
  assert.equal(parsed.kind, 'send');
  assert.equal(parsed.source, 'universal-link');
  assert.equal(parsed.recipient, paymentCode);
  assert.equal(parsed.recipientKind, 'payment-code');
  assert.equal(parsed.amount, '');

  const liveMain = readFileSync(new URL('../src/live-main.js', import.meta.url), 'utf8');
  assert.match(liveMain, /readOneTimeLinks\(location, history/);
  const handoffs = readFileSync(new URL('../src/entry-handoffs.js', import.meta.url), 'utf8');
  assert.match(handoffs, /links\.paymentEntry = parseSendEntry\(locationLike, historyLike/);

  const walletAccess = readFileSync(new URL('../src/WalletAccess.vue', import.meta.url), 'utf8');
  assert.match(walletAccess, /shouldInvalidateSendOnPageHide\(props\.paymentEntry\?\.request, location\.pathname\)/);

  const liveWallet = readFileSync(new URL('../src/LiveWallet.vue', import.meta.url), 'utf8');
  assert.match(liveWallet, /if \(props\.paymentRequest && isRecipientOnlyPaymentRequest\(props\.paymentRequest\)\) \{\s*applyRecipientOnlyPaymentRequest\(props\.paymentRequest\);/);
});

test('payment requests made by the node wallet are readable', () => {
  const { requests } = JSON.parse(readFileSync(new URL('../../node-pwa/test/fixtures/payment_uris.json', import.meta.url), 'utf8'));
  for (const { request, uri, qr, atoms } of requests) {
    for (const text of [uri, qr]) {
      const { recipient, amount } = parseLotusPaymentUri(text);
      assert.equal(recipient.toLowerCase(), request.address);
      assert.equal(amount === '' ? null : String(parseLiveAmount(amount)), atoms);
    }
  }
});
