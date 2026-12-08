// SLIP-0013 hardened per-origin BIP-340 identity derivation and Schnorr signing
// for `browser-connect-auth/1` (docs/lotus/browser-connect.md).

import { sha256 } from '@noble/hashes/sha256.js'
import { privateKeyFromBytes } from '@givelotus/nakamoto/constructors'
import { signSchnorr, verifySchnorr } from '@givelotus/nakamoto/curve'
import { deriveHdPath, hdPrivateFromSeed, hdPublicFromPrivate } from '@givelotus/nakamoto/hd'

import {
  type AuthAction,
  authChallengeDigest,
  BROWSER_CONNECT_AUTH_SCHEME,
  normalizeOrigin,
  type WalletAuthenticateResult,
} from './protocol.ts'

const encoder = new TextEncoder()

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

export interface Slip13PathInfo {
  readonly origin: string
  readonly index: number
  readonly indices: readonly [13, number, number, number, number]
  readonly path: string
}

/**
 * Deterministic SLIP-0013 hardened derivation path for `(origin, index)`:
 *   digest = SHA256(u32_le(index) || UTF8(origin))
 *   m / 13' / a' / b' / c' / d'
 */
export function slip13DerivationPath(origin: string, index = 0): Slip13PathInfo {
  if (!Number.isSafeInteger(index) || index < 0 || index > 0xffffffff)
    throw new RangeError('SLIP-0013 index must be an unsigned 32-bit integer.')
  const canonical = normalizeOrigin(origin)
  const originBytes = encoder.encode(canonical)
  const preimage = new Uint8Array(4 + originBytes.length)
  new DataView(preimage.buffer).setUint32(0, index >>> 0, true)
  preimage.set(originBytes, 4)
  const digest = sha256(preimage)
  const view = new DataView(digest.buffer, digest.byteOffset, digest.byteLength)
  const a = view.getUint32(0, true) & 0x7fffffff
  const b = view.getUint32(4, true) & 0x7fffffff
  const c = view.getUint32(8, true) & 0x7fffffff
  const d = view.getUint32(12, true) & 0x7fffffff
  return Object.freeze({
    origin: canonical,
    index,
    indices: Object.freeze([13, a, b, c, d] as const),
    path: `m/13'/${a}'/${b}'/${c}'/${d}'`,
  })
}

export interface Slip13IdentityKey {
  readonly origin: string
  readonly index: number
  readonly path: string
  /** 32-byte BIP-340 x-only public key (64 lowercase hex chars). */
  readonly pubkey: string
  /** Private copy of the 32-byte secret scalar. Call `dispose()` when done. */
  readonly secret: Uint8Array
  dispose(): void
}

/** Derive the per-origin SLIP-0013 BIP-340 keypair from a 16..64-byte master seed. */
export function deriveSlip13Identity(seed: Uint8Array, origin: string, index = 0): Slip13IdentityKey {
  if (!(seed instanceof Uint8Array) || seed.length < 16 || seed.length > 64)
    throw new TypeError('Master seed must be 16..64 bytes.')
  const { origin: canonical, path } = slip13DerivationPath(origin, index)
  const seedCopy = Uint8Array.from(seed)
  const master = hdPrivateFromSeed(seedCopy)
  seedCopy.fill(0)
  if (!master.ok) throw new Error('Invalid wallet seed.')
  try {
    const derived = deriveHdPath(master.value, path)
    if (!derived.ok) throw new Error('Could not derive sign-in identity.')
    const pub = hdPublicFromPrivate(derived.value)
    const secret = Uint8Array.from(derived.value.privateKey.bytes)
    derived.value.privateKey.bytes.fill(0)
    if (!pub.ok) {
      secret.fill(0)
      throw new Error('Could not derive sign-in public key.')
    }
    const pubkey = toHex(pub.value.publicKey.subarray(1, 33))
    return Object.freeze({
      origin: canonical,
      index,
      path,
      pubkey,
      secret,
      dispose: () => secret.fill(0),
    })
  } finally {
    master.value.privateKey.bytes.fill(0)
  }
}

export interface SignAuthChallengeInput {
  readonly seed: Uint8Array
  readonly origin: string
  readonly nonce: string
  readonly issuedAt: string
  readonly expiresAt: string
  readonly action?: AuthAction
  readonly index?: number
  /** Optional 32-byte BIP-340 auxiliary randomness (deterministic tests use 32 zero bytes). */
  readonly aux?: Uint8Array
}

/** Sign a `browser-connect-auth/1` challenge with the origin's SLIP-0013 BIP-340 key. */
export function signAuthChallenge(input: SignAuthChallengeInput): WalletAuthenticateResult {
  const action = input.action ?? 'login'
  const key = deriveSlip13Identity(input.seed, input.origin, input.index ?? 0)
  try {
    const digest = authChallengeDigest({
      origin: key.origin,
      nonce: input.nonce,
      issuedAt: input.issuedAt,
      expiresAt: input.expiresAt,
      action,
    })
    const aux = input.aux ?? crypto.getRandomValues(new Uint8Array(32))
    const priv = privateKeyFromBytes(key.secret, true)
    if (!priv.ok) throw new Error('Invalid derived private key.')
    const sig = signSchnorr(priv.value, digest, aux)
    if (!sig.ok) throw new Error('Could not sign authentication challenge.')
    return Object.freeze({
      scheme: BROWSER_CONNECT_AUTH_SCHEME,
      pubkey: key.pubkey,
      signature: toHex(sig.value),
      origin: key.origin,
      nonce: input.nonce,
      issuedAt: input.issuedAt,
      expiresAt: input.expiresAt,
      action,
    })
  } finally {
    key.dispose()
  }
}

/** Verify a `browser-connect-auth/1` BIP-340 Schnorr signature. */
export function verifyAuthSignature(result: {
  readonly pubkey: string
  readonly signature: string
  readonly origin: string
  readonly nonce: string
  readonly issuedAt: string
  readonly expiresAt: string
  readonly action?: AuthAction
}): boolean {
  if (typeof result.pubkey !== 'string' || !/^[0-9a-f]{64}$/.test(result.pubkey)) return false
  if (typeof result.signature !== 'string' || !/^[0-9a-f]{128}$/.test(result.signature)) return false
  try {
    const digest = authChallengeDigest({
      origin: result.origin,
      nonce: result.nonce,
      issuedAt: result.issuedAt,
      expiresAt: result.expiresAt,
      action: result.action ?? 'login',
    })
    const verified = verifySchnorr(fromHex(result.signature), digest, fromHex(result.pubkey))
    return verified.ok && verified.value === true
  } catch {
    return false
  }
}
