import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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
import { AuthVerificationError, verifyAuth } from '../dist/server.js'
import { verifyAuthResponse } from '../dist/verify.js'

const SHARED_VECTORS = JSON.parse(
  readFileSync(new URL('../vectors/auth.json', import.meta.url), 'utf8'),
).vectors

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

describe('SLIP-0013 + BIP-340 golden vectors & inline hardened BIP-32', () => {
  for (const vec of SHARED_VECTORS) {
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
        ...(vec.chainAddresses ? { chainAddresses: vec.chainAddresses } : {}),
      }
      assert.equal(formatAuthChallenge(fields), vec.canonicalChallenge)
      assert.equal(toHex(authChallengeDigest(fields)), vec.digest)

      const signed = signAuthChallenge({ seed, ...fields, aux: new Uint8Array(32) })
      assert.equal(signed.scheme, BROWSER_CONNECT_AUTH_SCHEME)
      assert.equal(signed.pubkey, vec.pubkey)
      assert.equal(signed.signature, vec.signature)
      assert.equal(verifyAuthSignature(signed), true)

      const now = Date.parse('2026-12-08T00:02:00Z')
      const challenge = {
        origin: vec.origin,
        nonce: vec.nonce,
        issuedAt: vec.issuedAt,
        expiresAt: vec.expiresAt,
        action: vec.action,
      }
      const verifiedServer = verifyAuth({
        result: JSON.stringify(signed),
        challenge,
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

      // Tampering with chainAddresses after signing must fail all three verifiers.
      const tampered = vec.chainAddresses
        ? {
            ...signed,
            chainAddresses: {
              ...vec.chainAddresses,
              'eip155:1': '0x000000000000000000000000000000000000bEEF',
            },
          }
        : {
            ...signed,
            chainAddresses: {
              'eip155:1': '0x000000000000000000000000000000000000bEEF',
            },
          }
      assert.equal(verifyAuthSignature(tampered), false)
      assert.throws(
        () => verifyAuth({ result: JSON.stringify(tampered), challenge, origin: vec.origin, now }),
        err => err instanceof AuthVerificationError && err.code === 'signature_invalid',
      )
      const tamperedStateless = verifyAuthResponse(tampered, {
        origin: vec.origin,
        nonce: vec.nonce,
        action: vec.action,
        now,
      })
      assert.equal(tamperedStateless.ok, false)
      if (!tamperedStateless.ok) {
        assert.equal(tamperedStateless.code, 'SIGNATURE_INVALID')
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
