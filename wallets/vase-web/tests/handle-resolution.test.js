import assert from 'node:assert/strict';
import test from 'node:test';
import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import {
  LOTUS_V2_REGTEST, encodeLotusV2KeyhashAddress, lotusV2Keyhash,
} from '@frank/nakamoto/lotus-v2';
import { canonicalHandleMessage, resolveVaseHandle, verifyHandleRecord } from '../src/handle-resolution.js';

const bytesToHex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
const privateKey = Uint8Array.from({ length: 32 }, (_, index) => index === 31 ? 7 : 0);
const publicKey = secp256k1.getPublicKey(privateKey, true);
const address = encodeLotusV2KeyhashAddress(LOTUS_V2_REGTEST, lotusV2Keyhash(publicKey.slice(1)));

function signedRecord({ handle = 'alice', paymentCode = address, paymentAddress, version = 1, der = false } = {}) {
  const record = {
    ...(version === 2 && { version }),
    handle,
    payment_code: paymentCode,
    ...(version === 2 && { payment_address: paymentAddress ?? address }),
    pubkey_hex: bytesToHex(publicKey),
    seq: 9,
    timestamp: 1_800_000_000,
  };
  const digest = sha256(new TextEncoder().encode(canonicalHandleMessage(record)));
  const signature = secp256k1.sign(digest, privateKey);
  record.signature_hex = bytesToHex(der ? signature.toDERRawBytes() : signature.toCompactRawBytes());
  return record;
}

test('verifies signed compact and DER handle records before returning a chain-validated address', () => {
  for (const record of [signedRecord(), signedRecord({ der: true })]) {
    const result = verifyHandleRecord(record, '@Alice', LOTUS_V2_REGTEST);
    assert.equal(result.handle, 'alice');
    assert.equal(result.address, address);
    assert.equal(result.seq, 9);
  }
});

test('verifies version 2 signatures bind the separate Lotus address while retaining the payment code', () => {
  const record = signedRecord({ version: 2, paymentCode: 'PM8T-reusable-code' });
  const result = verifyHandleRecord(record, 'alice', LOTUS_V2_REGTEST);
  assert.equal(result.version, 2);
  assert.equal(result.address, address);

  const substituted = { ...record, payment_address: `${address.slice(0, -1)}q` };
  assert.throws(() => verifyHandleRecord(substituted, 'alice', LOTUS_V2_REGTEST), /signature verification/);
});

test('accepts a signed type-2 payment-code address through the wallet network parser', () => {
  const paymentCodeAddress = 'txpi1paymentcodeaddressfixture';
  const record = signedRecord({ paymentCode: paymentCodeAddress });
  const result = verifyHandleRecord(record, 'alice', LOTUS_V2_REGTEST, raw =>
    raw === paymentCodeAddress ? { raw } : undefined);
  assert.equal(result.address, paymentCodeAddress);
});

test('rejects tampered signatures and mismatched handles', () => {
  const tampered = signedRecord();
  const firstSignatureByte = Number.parseInt(tampered.signature_hex.slice(0, 2), 16) ^ 1;
  tampered.signature_hex = `${firstSignatureByte.toString(16).padStart(2, '0')}${tampered.signature_hex.slice(2)}`;
  assert.throws(() => verifyHandleRecord(tampered, 'alice', LOTUS_V2_REGTEST), /signature verification/);

  const mismatched = signedRecord({ handle: 'bob' });
  assert.throws(() => verifyHandleRecord(mismatched, 'alice', LOTUS_V2_REGTEST), /different handle/);
});

test('explains that legacy reusable payment codes are not directly payable by Vase Web', () => {
  const record = signedRecord({ paymentCode: 'PM8T-silent-payment-code' });
  assert.throws(() => verifyHandleRecord(record, 'alice', LOTUS_V2_REGTEST), /reusable payment code that Vase Web cannot pay/);
});

test('resolves through the configured API and reports network errors safely', async () => {
  const record = signedRecord();
  let requestedUrl;
  const result = await resolveVaseHandle('@alice', {
    apiUrl: 'https://handles.example',
    chain: LOTUS_V2_REGTEST,
    fetchImpl: async (url, options) => {
      requestedUrl = url;
      assert.equal(options.credentials, 'omit');
      assert.equal(options.cache, 'no-store');
      return new Response(JSON.stringify(record), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  assert.equal(requestedUrl.href, 'https://handles.example/v1/handles/alice');
  assert.equal(result.address, address);

  await assert.rejects(resolveVaseHandle('alice', {
    apiUrl: 'https://handles.example',
    chain: LOTUS_V2_REGTEST,
    fetchImpl: async () => { throw new Error('offline'); },
  }), /Could not reach the Vase handle directory/);
});
