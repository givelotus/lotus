// SLIP-0013 hardened per-origin BIP-340 identity derivation and Schnorr signing
// for `browser-connect-auth/1` (docs/lotus/browser-connect.md).
//
// Hardened BIP-32 ("Bitcoin seed", il >= n and zero-scalar rejection) and
// BIP-340 Schnorr are implemented directly on pinned `@noble/curves@1.9.1`
// and `@noble/hashes@1.8.0` with zero external HD dependencies.

import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js'
import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha256.js'
import { sha512 } from '@noble/hashes/sha512.js'

import {
  type AuthAction,
  authChallengeDigest,
  BROWSER_CONNECT_AUTH_SCHEME,
  type CustomerInfoPayload,
  normalizeOrigin,
  validateChainAddresses,
  validateCustomerInfo,
  type WalletAuthenticateResult,
} from './protocol.js'

const encoder = new TextEncoder()
const BIP32_MASTER_KEY = Uint8Array.from([
  0x42, 0x69, 0x74, 0x63, 0x6f, 0x69, 0x6e, 0x20, 0x73, 0x65, 0x65, 0x64, // "Bitcoin seed"
])
const HARDENED_OFFSET = 0x80000000
const SECP256K1_N = secp256k1.CURVE.n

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

function bytesToBigInt(bytes: Uint8Array): bigint {
  let value = 0n
  for (let i = 0; i < bytes.length; i += 1) {
    value = (value << 8n) | BigInt(bytes[i]!)
  }
  return value
}

function bigIntToBytes32(value: bigint): Uint8Array {
  const out = new Uint8Array(32)
  let remaining = value
  for (let i = 31; i >= 0; i -= 1) {
    out[i] = Number(remaining & 0xffn)
    remaining >>= 8n
  }
  return out
}

/**
 * BIP-32 hardened child scalar addition: `(parent + il) mod n`.
 * Rejects `il >= n` and zero child scalar per BIP-32.
 */
export function bip32HardenedChildScalar(parent: bigint, il: bigint): bigint {
  if (parent <= 0n || parent >= SECP256K1_N) {
    throw new Error('Invalid parent private scalar.')
  }
  if (il < 0n || il >= SECP256K1_N) {
    throw new Error('Invalid BIP-32 child tweak (il >= n).')
  }
  const child = (parent + il) % SECP256K1_N
  if (child === 0n) {
    throw new Error('Invalid BIP-32 child key (zero scalar).')
  }
  return child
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
  if (!Number.isSafeInteger(index) || index < 0 || index > 0xffffffff) {
    throw new RangeError('SLIP-0013 index must be an unsigned 32-bit integer.')
  }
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

/**
 * Derive the per-origin SLIP-0013 BIP-340 keypair directly from a 16..64-byte
 * raw master seed (`root32` 32-byte Codex32 root or 64-byte BIP-39 seed).
 */
export function deriveSlip13Identity(
  seed: Uint8Array,
  origin: string,
  index = 0,
): Slip13IdentityKey {
  if (!(seed instanceof Uint8Array) || seed.length < 16 || seed.length > 64) {
    throw new TypeError('Master seed must be 16..64 bytes.')
  }
  const { origin: canonical, indices, path } = slip13DerivationPath(origin, index)
  const seedCopy = Uint8Array.from(seed)
  let masterMac: Uint8Array | undefined
  let currentKeyBytes: Uint8Array = new Uint8Array(0)
  let currentChainCode: Uint8Array = new Uint8Array(0)
  try {
    masterMac = hmac(sha512, BIP32_MASTER_KEY, seedCopy)
    seedCopy.fill(0)
    const masterLeft = masterMac.subarray(0, 32)
    let scalar = bytesToBigInt(masterLeft)
    if (scalar === 0n || scalar >= SECP256K1_N) {
      throw new Error('Invalid BIP-32 master key.')
    }
    currentKeyBytes = bigIntToBytes32(scalar)
    currentChainCode = Uint8Array.from(masterMac.subarray(32, 64))
    masterMac.fill(0)
    masterMac = undefined

    const data = new Uint8Array(37)
    const dataView = new DataView(data.buffer)
    try {
      for (const child of indices) {
        data[0] = 0x00
        data.set(currentKeyBytes, 1)
        dataView.setUint32(33, (child + HARDENED_OFFSET) >>> 0, false)
        const childMac: Uint8Array = hmac(sha512, currentChainCode, data)
        try {
          const il = bytesToBigInt(childMac.subarray(0, 32))
          scalar = bip32HardenedChildScalar(scalar, il)
          const nextKey = bigIntToBytes32(scalar)
          const nextChainCode: Uint8Array = Uint8Array.from(childMac.subarray(32, 64))
          currentKeyBytes.fill(0)
          currentChainCode.fill(0)
          currentKeyBytes = nextKey
          currentChainCode = nextChainCode
        } finally {
          childMac.fill(0)
        }
      }
    } finally {
      data.fill(0)
    }

    const secret = Uint8Array.from(currentKeyBytes)
    const pubkey = toHex(schnorr.getPublicKey(secret))
    return Object.freeze({
      origin: canonical,
      index,
      path,
      pubkey,
      secret,
      dispose: () => secret.fill(0),
    })
  } finally {
    seedCopy.fill(0)
    masterMac?.fill(0)
    currentKeyBytes.fill(0)
    currentChainCode.fill(0)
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
  /** Optional wallet-supplied chain addresses (covered canonically by the BIP-340 signature). */
  readonly chainAddresses?: Readonly<Record<string, string>>
  /** Optional unauthenticated wallet-supplied customer info (outside the BIP-340 signature). */
  readonly customerInfo?: Readonly<CustomerInfoPayload>
}

/** Sign a `browser-connect-auth/1` challenge with the origin's SLIP-0013 BIP-340 key. */
export function signAuthChallenge(input: SignAuthChallengeInput): WalletAuthenticateResult {
  const action = input.action ?? 'login'
  const chainAddresses = validateChainAddresses(input.chainAddresses)
  const customerInfo = validateCustomerInfo(input.customerInfo)
  if (input.aux !== undefined && (!(input.aux instanceof Uint8Array) || input.aux.length !== 32)) {
    throw new TypeError('BIP-340 auxiliary randomness must be exactly 32 bytes.')
  }
  const key = deriveSlip13Identity(input.seed, input.origin, input.index ?? 0)
  try {
    const digest = authChallengeDigest({
      origin: key.origin,
      nonce: input.nonce,
      issuedAt: input.issuedAt,
      expiresAt: input.expiresAt,
      action,
      ...(chainAddresses === undefined ? {} : { chainAddresses }),
    })
    const aux = input.aux ?? crypto.getRandomValues(new Uint8Array(32))
    const sig = schnorr.sign(digest, key.secret, aux)
    return Object.freeze({
      scheme: BROWSER_CONNECT_AUTH_SCHEME,
      pubkey: key.pubkey,
      signature: toHex(sig),
      origin: key.origin,
      nonce: input.nonce,
      issuedAt: input.issuedAt,
      expiresAt: input.expiresAt,
      action,
      ...(chainAddresses === undefined ? {} : { chainAddresses }),
      ...(customerInfo === undefined ? {} : { customerInfo }),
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
  readonly chainAddresses?: Readonly<Record<string, string>>
}): boolean {
  if (typeof result.pubkey !== 'string' || !/^[0-9a-f]{64}$/.test(result.pubkey)) return false
  if (typeof result.signature !== 'string' || !/^[0-9a-f]{128}$/.test(result.signature)) return false
  try {
    const chainAddresses = validateChainAddresses(result.chainAddresses)
    const digest = authChallengeDigest({
      origin: result.origin,
      nonce: result.nonce,
      issuedAt: result.issuedAt,
      expiresAt: result.expiresAt,
      action: result.action ?? 'login',
      ...(chainAddresses === undefined ? {} : { chainAddresses }),
    })
    return schnorr.verify(fromHex(result.signature), digest, fromHex(result.pubkey))
  } catch {
    return false
  }
}
