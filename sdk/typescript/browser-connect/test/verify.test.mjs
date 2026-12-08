import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BROWSER_CONNECT_AUTH_TAG,
  buildAuthChallenge,
  hashAuthChallenge,
  hashAuthChallengeHex,
  verifyAuthResponse,
} from '../dist/verify.js';

// Canonical test vector from docs/lotus/browser-connect.md
const CANONICAL_VECTOR = {
  origin: 'https://lotus.net',
  nonce: '0123456789abcdef0123456789abcdef',
  issuedAt: '2026-12-08T00:00:00Z',
  expiresAt: '2026-12-08T00:05:00Z',
  action: 'login',
  pubkey: '879b1e70626977cf301ad180701d88b6a93e6bc23ba9ee3cb578b262fb5a931a',
  challengeDigestHex: 'f4cabba396ba0e43a446965cbb6cdc69135b6097125502bcd9fc6034395a0978',
  signature:
    'c065e3f7d2b1dda7d0fa10f6f6d4a877610dd25233b9e6303ac8e89af660b5c86b1f691b14be533f029bd184cea9cc661cf927fc0626d799aa5cf9f59eab5d2f',
  now: Date.parse('2026-12-08T00:02:00Z'),
};

describe('browser-connect-auth/1 verification', () => {
  it('reproduces the exact canonical challenge string and tagged digest from docs/lotus/browser-connect.md', () => {
    const challenge = buildAuthChallenge({
      origin: CANONICAL_VECTOR.origin,
      nonce: CANONICAL_VECTOR.nonce,
      issuedAt: CANONICAL_VECTOR.issuedAt,
      expiresAt: CANONICAL_VECTOR.expiresAt,
      action: CANONICAL_VECTOR.action,
    });

    assert.equal(
      challenge,
      [
        'browser-connect-auth/1',
        'origin:https://lotus.net',
        'nonce:0123456789abcdef0123456789abcdef',
        'issuedAt:2026-12-08T00:00:00Z',
        'expiresAt:2026-12-08T00:05:00Z',
        'action:login',
      ].join('\n'),
    );

    const digestBytes = hashAuthChallenge(CANONICAL_VECTOR);
    assert.equal(digestBytes.byteLength, 32);
    assert.equal(hashAuthChallengeHex(CANONICAL_VECTOR), CANONICAL_VECTOR.challengeDigestHex);
  });

  it('verifies the canonical BIP-340 Schnorr signature vector (both raw result and full response envelope)', () => {
    const authResult = {
      scheme: BROWSER_CONNECT_AUTH_TAG,
      pubkey: CANONICAL_VECTOR.pubkey,
      signature: CANONICAL_VECTOR.signature,
      origin: CANONICAL_VECTOR.origin,
      nonce: CANONICAL_VECTOR.nonce,
      issuedAt: CANONICAL_VECTOR.issuedAt,
      expiresAt: CANONICAL_VECTOR.expiresAt,
      action: CANONICAL_VECTOR.action,
    };

    const verifiedDirect = verifyAuthResponse(authResult, {
      origin: CANONICAL_VECTOR.origin,
      nonce: CANONICAL_VECTOR.nonce,
      action: CANONICAL_VECTOR.action,
      now: CANONICAL_VECTOR.now,
    });
    assert.equal(verifiedDirect.ok, true);
    if (verifiedDirect.ok) {
      assert.equal(verifiedDirect.pubkey, CANONICAL_VECTOR.pubkey);
      assert.equal(verifiedDirect.digestHex, CANONICAL_VECTOR.challengeDigestHex);
    }

    const verifiedEnvelope = verifyAuthResponse(
      { protocol: 'browser-connect/1', id: 'req-1', result: authResult },
      { origin: 'https://lotus.net/', now: CANONICAL_VECTOR.now },
    );
    assert.equal(verifiedEnvelope.ok, true);
  });

  it('rejects expired challenges, mismatched origins, mismatched nonces, weak nonces, and tampered signatures', () => {
    const baseResult = {
      scheme: BROWSER_CONNECT_AUTH_TAG,
      pubkey: CANONICAL_VECTOR.pubkey,
      signature: CANONICAL_VECTOR.signature,
      origin: CANONICAL_VECTOR.origin,
      nonce: CANONICAL_VECTOR.nonce,
      issuedAt: CANONICAL_VECTOR.issuedAt,
      expiresAt: CANONICAL_VECTOR.expiresAt,
      action: CANONICAL_VECTOR.action,
    };

    // Expired
    const expired = verifyAuthResponse(baseResult, {
      origin: CANONICAL_VECTOR.origin,
      now: Date.parse('2026-12-08T00:05:01Z'),
    });
    assert.equal(expired.ok, false);
    if (!expired.ok) assert.equal(expired.code, 'EXPIRED');

    // Origin mismatch
    const wrongOrigin = verifyAuthResponse(baseResult, {
      origin: 'https://evil.example',
      now: CANONICAL_VECTOR.now,
    });
    assert.equal(wrongOrigin.ok, false);
    if (!wrongOrigin.ok) assert.equal(wrongOrigin.code, 'ORIGIN_MISMATCH');

    // Nonce mismatch
    const wrongNonce = verifyAuthResponse(baseResult, {
      origin: CANONICAL_VECTOR.origin,
      nonce: 'fedcba9876543210fedcba9876543210',
      now: CANONICAL_VECTOR.now,
    });
    assert.equal(wrongNonce.ok, false);
    if (!wrongNonce.ok) assert.equal(wrongNonce.code, 'NONCE_MISMATCH');

    // Low-entropy nonce
    const weakNonce = verifyAuthResponse(
      { ...baseResult, nonce: '0'.repeat(32) },
      { origin: CANONICAL_VECTOR.origin, now: CANONICAL_VECTOR.now },
    );
    assert.equal(weakNonce.ok, false);
    if (!weakNonce.ok) assert.equal(weakNonce.code, 'INVALID_CHALLENGE');

    // expiresAt <= issuedAt
    const invertedTimestamps = verifyAuthResponse(
      { ...baseResult, expiresAt: CANONICAL_VECTOR.issuedAt },
      { origin: CANONICAL_VECTOR.origin, now: CANONICAL_VECTOR.now },
    );
    assert.equal(invertedTimestamps.ok, false);
    if (!invertedTimestamps.ok) assert.equal(invertedTimestamps.code, 'INVALID_CHALLENGE');

    // Tampered signature (flip last hex char)
    const tamperedSig =
      CANONICAL_VECTOR.signature.slice(0, -1) +
      (CANONICAL_VECTOR.signature.endsWith('f') ? 'e' : 'f');
    const badSig = verifyAuthResponse(
      { ...baseResult, signature: tamperedSig },
      { origin: CANONICAL_VECTOR.origin, now: CANONICAL_VECTOR.now },
    );
    assert.equal(badSig.ok, false);
    if (!badSig.ok) assert.equal(badSig.code, 'SIGNATURE_INVALID');
  });
});
