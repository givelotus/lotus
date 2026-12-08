import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BROWSER_CONNECT_AUTH_TAG,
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
