import assert from 'node:assert/strict';
import { test } from 'node:test';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import {
  BROWSER_CONNECT_AUTH_TAG,
  authChallengeDigest,
  canonicalAuthChallenge,
  deriveSlip13Keypair,
  normalizeAuthOrigin,
  signAuthChallenge,
  slip13DerivationPath,
  verifyAuthChallenge,
} from '../src/slip13-auth.js';

const seed = new Uint8Array(32).fill(0x42);

test('SLIP-0013 derivation is deterministic per origin and unlinkable across origins', () => {
  const pathA = slip13DerivationPath('https://lotus.net');
  const pathA2 = slip13DerivationPath('https://lotus.net/citizens/');
  assert.equal(pathA.path, pathA2.path);
  assert.match(pathA.path, /^m\/13'\/\d+'\/\d+'\/\d+'\/\d+'$/);

  const kpLotus = deriveSlip13Keypair(seed, 'https://lotus.net');
  const kpShop = deriveSlip13Keypair(seed, 'https://shop.lotus.net');
  const kpLotusIdx1 = deriveSlip13Keypair(seed, 'https://lotus.net', 1);

  assert.match(kpLotus.publicKeyHex, /^[0-9a-f]{64}$/);
  assert.notEqual(kpLotus.publicKeyHex, kpShop.publicKeyHex);
  assert.notEqual(kpLotus.publicKeyHex, kpLotusIdx1.publicKeyHex);

  kpLotus.privateKey.fill(0);
  kpShop.privateKey.fill(0);
  kpLotusIdx1.privateKey.fill(0);
});

test('normalizeAuthOrigin enforces HTTPS or localhost HTTP', () => {
  assert.equal(normalizeAuthOrigin('https://lotus.net/citizens'), 'https://lotus.net');
  assert.equal(normalizeAuthOrigin('http://localhost:3000/login'), 'http://localhost:3000');
  assert.throws(() => normalizeAuthOrigin('http://evil.com'));
  assert.throws(() => normalizeAuthOrigin('javascript:alert(1)'));
});

test('canonicalAuthChallenge matches exact browser-connect-auth/1 6-line format', () => {
  const canonical = canonicalAuthChallenge({
    origin: 'https://lotus.net',
    nonce: '0123456789abcdef0123456789abcdef',
    issuedAt: '2026-12-08T00:00:00Z',
    expiresAt: '2026-12-08T00:05:00Z',
    action: 'login',
  });
  assert.equal(
    canonical,
    [
      'browser-connect-auth/1',
      'origin:https://lotus.net',
      'nonce:0123456789abcdef0123456789abcdef',
      'issuedAt:2026-12-08T00:00:00Z',
      'expiresAt:2026-12-08T00:05:00Z',
      'action:login',
    ].join('\n'),
  );
});

test('signAuthChallenge and verifyAuthChallenge enforce origin, nonce, and expiry binding', () => {
  const challenge = {
    origin: 'https://lotus.net',
    nonce: 'fedcba9876543210fedcba9876543210',
    issuedAt: '2026-12-08T00:00:00Z',
    expiresAt: '2026-12-08T00:05:00Z',
    action: 'login',
  };
  const now = Date.parse('2026-12-08T00:01:00Z');
  const signed = signAuthChallenge({ seed, ...challenge, now });

  assert.equal(signed.scheme, BROWSER_CONNECT_AUTH_TAG);
  assert.match(signed.pubkey, /^[0-9a-f]{64}$/);
  assert.match(signed.signature, /^[0-9a-f]{128}$/);
  assert.equal(verifyAuthChallenge(signed), true);

  // Origin phishing replay must fail
  assert.equal(verifyAuthChallenge({ ...signed, origin: 'https://evil.com' }), false);
  // Nonce tampering must fail
  assert.equal(verifyAuthChallenge({ ...signed, nonce: '00000000000000000000000000000000' }), false);
  // Action tampering must fail
  assert.equal(verifyAuthChallenge({ ...signed, action: 'signup' }), false);

  // Expired challenge must be rejected on sign
  assert.throws(() => signAuthChallenge({
    seed,
    ...challenge,
    now: Date.parse('2026-12-08T00:06:00Z'),
  }));
});

test('browser-connect-auth/1 canonical test vector matches docs/lotus/browser-connect.md', () => {
  const vectorSeed = hexToBytes(
    '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f'
    + '202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f',
  );
  const origin = 'https://lotus.net';
  const index = 0;
  const nonce = '0123456789abcdef0123456789abcdef';
  const issuedAt = '2026-12-08T00:00:00Z';
  const expiresAt = '2026-12-08T00:05:00Z';
  const action = 'login';

  const expectedPath = "m/13'/2057342934'/2109982340'/2052321508'/1513634846'";
  const expectedPrivkey = '6e9935fdabc0e86ef493979b3466a0e68c3ee8b1625bf84b4e985c512c7c8919';
  const expectedPubkey = '879b1e70626977cf301ad180701d88b6a93e6bc23ba9ee3cb578b262fb5a931a';
  const expectedDigest = 'f4cabba396ba0e43a446965cbb6cdc69135b6097125502bcd9fc6034395a0978';
  const expectedSig = 'c065e3f7d2b1dda7d0fa10f6f6d4a877610dd25233b9e6303ac8e89af660b5c86b1f691b14be533f029bd184cea9cc661cf927fc0626d799aa5cf9f59eab5d2f';

  const derivedPath = slip13DerivationPath(origin, index);
  assert.equal(derivedPath.path, expectedPath);

  const kp = deriveSlip13Keypair(vectorSeed, origin, index);
  try {
    assert.equal(kp.path, expectedPath);
    assert.equal(bytesToHex(kp.privateKey), expectedPrivkey);
    assert.equal(kp.publicKeyHex, expectedPubkey);

    const canonical = canonicalAuthChallenge({
      origin,
      nonce,
      issuedAt,
      expiresAt,
      action,
    });
    assert.equal(
      canonical,
      [
        'browser-connect-auth/1',
        'origin:https://lotus.net',
        'nonce:0123456789abcdef0123456789abcdef',
        'issuedAt:2026-12-08T00:00:00Z',
        'expiresAt:2026-12-08T00:05:00Z',
        'action:login',
      ].join('\n'),
    );

    const digest = authChallengeDigest({
      origin,
      nonce,
      issuedAt,
      expiresAt,
      action,
    });
    assert.equal(bytesToHex(digest), expectedDigest);

    // Deterministic BIP-340 Schnorr signing with 32-byte zero aux_rand
    const sigHex = bytesToHex(schnorr.sign(digest, kp.privateKey, new Uint8Array(32)));
    assert.equal(sigHex, expectedSig);

    assert.equal(
      verifyAuthChallenge({
        pubkey: expectedPubkey,
        signature: expectedSig,
        origin,
        nonce,
        issuedAt,
        expiresAt,
        action,
      }),
      true,
    );
  } finally {
    kp.privateKey.fill(0);
  }
});
