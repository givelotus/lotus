import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  BROWSER_CONNECT_AUTH_SCHEME,
  authChallengeDigest,
  bip32HardenedChildScalar,
  deriveSlip13Identity,
  formatAuthChallenge,
  signAuthChallenge,
  slip13DerivationPath,
  verifyAuthSignature,
} from '../dist/index.js'
import { verifyAuth } from '../dist/server.js'
import { verifyAuthResponse } from '../dist/verify.js'

function fromHex(hex) {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

function toHex(bytes) {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

const VECTORS = [
  {
    name: 'Vector 1: 64-byte BIP-39 master seed',
    seed: '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f',
    origin: 'https://lotus.net',
    index: 0,
    path: "m/13'/2057342934'/2109982340'/2052321508'/1513634846'",
    privkey: '6e9935fdabc0e86ef493979b3466a0e68c3ee8b1625bf84b4e985c512c7c8919',
    pubkey: '879b1e70626977cf301ad180701d88b6a93e6bc23ba9ee3cb578b262fb5a931a',
    nonce: '0123456789abcdef0123456789abcdef',
    issuedAt: '2026-12-08T00:00:00Z',
    expiresAt: '2026-12-08T00:05:00Z',
    action: 'login',
    digest: 'f4cabba396ba0e43a446965cbb6cdc69135b6097125502bcd9fc6034395a0978',
    signature:
      'c065e3f7d2b1dda7d0fa10f6f6d4a877610dd25233b9e6303ac8e89af660b5c86b1f691b14be533f029bd184cea9cc661cf927fc0626d799aa5cf9f59eab5d2f',
  },
  {
    name: 'Vector 2: 32-byte root32 master seed (Codex32 / cross-wallet parity)',
    seed: '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f',
    origin: 'https://example.org',
    index: 0,
    path: "m/13'/1487562129'/1744981026'/2145194563'/2089401305'",
    privkey: '5625fa4f6c532fba755a3013e48ad20c37804f5e09d65de555b2ad6d52976903',
    pubkey: 'afbbb2a2f08df17c870ca2ad8edea6e0a7c6a5b1c0cda94b588dbb7534bc7d8e',
    nonce: 'r0ot32_Test-Nonce_0123456789abcdef012345678',
    issuedAt: '2026-12-08T00:00:00Z',
    expiresAt: '2026-12-08T00:05:00Z',
    action: 'login',
    digest: 'dea092c32ade201e1d0406e345bfa4e358c9230e7a45a3d97f48e9d19eda51e6',
    signature:
      'b48f6341eb49ee75b823f36ed396cc4e0695b313c7f272016bd460f063405f726992242034ba8bd8570db3678411ff6d6fed06fad16be6962e999b9f043f5ce3',
  },
]

describe('SLIP-0013 + BIP-340 golden vectors & inline hardened BIP-32', () => {
  for (const vec of VECTORS) {
    it(`reproduces ${vec.name} byte-for-byte`, () => {
      const seed = fromHex(vec.seed)
      const pathInfo = slip13DerivationPath(vec.origin, vec.index)
      assert.equal(pathInfo.path, vec.path)

      const identity = deriveSlip13Identity(seed, vec.origin, vec.index)
      try {
        assert.equal(toHex(identity.secret), vec.privkey)
        assert.equal(identity.pubkey, vec.pubkey)
      } finally {
        identity.dispose()
      }
      // dispose() must wipe the private key bytes
      assert.ok(identity.secret.every(b => b === 0))

      const fields = {
        origin: vec.origin,
        nonce: vec.nonce,
        issuedAt: vec.issuedAt,
        expiresAt: vec.expiresAt,
        action: vec.action,
      }
      assert.equal(
        formatAuthChallenge(fields),
        [
          BROWSER_CONNECT_AUTH_SCHEME,
          `origin:${vec.origin}`,
          `nonce:${vec.nonce}`,
          `issuedAt:${vec.issuedAt}`,
          `expiresAt:${vec.expiresAt}`,
          `action:${vec.action}`,
        ].join('\n'),
      )
      assert.equal(toHex(authChallengeDigest(fields)), vec.digest)

      const signed = signAuthChallenge({ seed, ...fields, aux: new Uint8Array(32) })
      assert.equal(signed.scheme, BROWSER_CONNECT_AUTH_SCHEME)
      assert.equal(signed.pubkey, vec.pubkey)
      assert.equal(signed.signature, vec.signature)
      assert.equal(verifyAuthSignature(signed), true)

      const now = Date.parse('2026-12-08T00:02:00Z')
      const verifiedServer = verifyAuth({
        result: JSON.stringify(signed),
        challenge: {
          origin: vec.origin,
          nonce: vec.nonce,
          issuedAt: vec.issuedAt,
          expiresAt: vec.expiresAt,
          action: vec.action,
        },
        origin: vec.origin,
        now,
      })
      assert.equal(verifiedServer.pubkey, vec.pubkey)

      const verifiedStateless = verifyAuthResponse(signed, {
        origin: vec.origin,
        nonce: vec.nonce,
        action: vec.action,
        now,
      })
      assert.equal(verifiedStateless.ok, true)
      if (verifiedStateless.ok) {
        assert.equal(verifiedStateless.digestHex, vec.digest)
      }
    })
  }

  it('enforces BIP-32 scalar bounds (il >= n and zero child scalar rejection)', () => {
    const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n
    assert.throws(() => bip32HardenedChildScalar(1n, N), /il >= n/)
    assert.throws(() => bip32HardenedChildScalar(1n, N + 1n), /il >= n/)
    assert.throws(() => bip32HardenedChildScalar(1n, N - 1n), /zero scalar/)
    assert.throws(() => bip32HardenedChildScalar(0n, 1n), /Invalid parent/)
    assert.equal(bip32HardenedChildScalar(1n, 2n), 3n)
  })

  it('rejects out-of-range seed lengths and produces distinct keys across origins and indices', () => {
    assert.throws(() => deriveSlip13Identity(new Uint8Array(15), 'https://lotus.net'), TypeError)
    assert.throws(() => deriveSlip13Identity(new Uint8Array(65), 'https://lotus.net'), TypeError)

    const seed = new Uint8Array(32).fill(0x42)
    const k1 = deriveSlip13Identity(seed, 'https://a.example', 0)
    const k2 = deriveSlip13Identity(seed, 'https://b.example', 0)
    const k3 = deriveSlip13Identity(seed, 'https://a.example', 1)
    try {
      assert.notEqual(k1.pubkey, k2.pubkey)
      assert.notEqual(k1.pubkey, k3.pubkey)
      assert.notEqual(k2.pubkey, k3.pubkey)
    } finally {
      k1.dispose()
      k2.dispose()
      k3.dispose()
    }
  })
})
