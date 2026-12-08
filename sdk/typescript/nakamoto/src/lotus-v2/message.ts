// Lotus application message signing (`lotus-chain-bound-compact-ecdsa-v1`,
// docs/lotus/message-signing.md).
//
//   preimage = CompactSize(22) || "Lotus Signed Message:\n" || 0x01
//              || ChainID[32] || CompactSize(len(message)) || message
//   digest   = SHA256(SHA256(preimage))
//   proof    = header || r || s, header = 27 + recovery_id + 4 (31..34)
//
// The proof binds a type-1 address: BLAKE3(x-only(recovered key)) equals the
// address payload. It is not a transaction signature and never authorizes a
// spend. Nonces follow libsecp256k1's recoverable signer: RFC 6979 with the
// 16-byte algorithm personalization "ECDSA+Recovery  " appended to the key
// material, so signatures are byte-identical to lotusd's `signmessage`.

import { secp256k1 } from '@noble/curves/secp256k1.js'
import { sha256 } from '@noble/hashes/sha256.js'

import { concatBytes, isPlainBytes } from '../bytes.js'
import type { LotusV2ChainDescriptor } from '../chain/types.js'
import { SECP256K1_N } from '../secp256k1.js'
import { encodeVarint } from '../varint.js'
import { decodeLotusV2Address, encodeLotusV2KeyhashAddress } from './address.js'
import { lotusV2Keyhash } from './template.js'
import { lotusV2ChainIdBytes } from './transaction.js'

/** The scheme identifier reported by discovery and wallet capability lists. */
export const LOTUS_MESSAGE_SIGNING_SCHEME = 'lotus-chain-bound-compact-ecdsa-v1'

const MAGIC = asciiBytes('Lotus Signed Message:\n')
const VERSION = 0x01
const RECOVERY_PERSONALIZATION = asciiBytes('ECDSA+Recovery  ')
const HALF_ORDER = SECP256K1_N >> 1n

export type LotusMessageVerifyCode =
  | 'address-invalid'
  | 'address-wrong-network'
  | 'address-not-keyhash'
  | 'signature-malformed'
  | 'signature-header'
  | 'signature-high-s'
  | 'signature-invalid'
  | 'not-signed'

export type LotusMessageVerifyResult =
  | { readonly ok: true; readonly keyhash: Uint8Array }
  | { readonly ok: false; readonly code: LotusMessageVerifyCode }

export interface LotusMessageSignature {
  /** The 65-byte compact proof. */
  readonly bytes: Uint8Array
  /** Canonical padded RFC 4648 Base64 of `bytes` (88 characters). */
  readonly base64: string
}

function asciiBytes(text: string): Uint8Array {
  return Uint8Array.from(text, c => c.charCodeAt(0))
}

/** Exact UTF-8 bytes. No trimming, normalization or line-ending conversion. */
export function lotusMessageBytes(message: string | Uint8Array): Uint8Array {
  if (isPlainBytes(message)) return Uint8Array.from(message)
  if (typeof message !== 'string')
    throw new TypeError('message must be text or bytes')
  const out: number[] = []
  for (let i = 0; i < message.length; i += 1) {
    let code = message.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = message.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff))
        throw new RangeError('message contains an unpaired surrogate')
      code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00)
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw new RangeError('message contains an unpaired surrogate')
    }
    if (code < 0x80) out.push(code)
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 63))
    else if (code < 0x10000)
      out.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 63),
        0x80 | (code & 63),
      )
    else
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 63),
        0x80 | ((code >> 6) & 63),
        0x80 | (code & 63),
      )
  }
  return Uint8Array.from(out)
}

function compactSize(length: number): Uint8Array {
  const encoded = encodeVarint(BigInt(length))
  if (!encoded.ok) throw new RangeError('message is too long')
  return encoded.value
}

/** The chain-bound preimage defined by message-signing.md. */
export function lotusMessagePreimage(
  chain: LotusV2ChainDescriptor,
  message: string | Uint8Array,
): Uint8Array {
  const bytes = lotusMessageBytes(message)
  return concatBytes([
    compactSize(MAGIC.length),
    MAGIC,
    Uint8Array.of(VERSION),
    lotusV2ChainIdBytes(chain),
    compactSize(bytes.length),
    bytes,
  ])
}

/** SHA256d of the preimage, in raw digest order. */
export function lotusMessageDigest(
  chain: LotusV2ChainDescriptor,
  message: string | Uint8Array,
): Uint8Array {
  return sha256(sha256(lotusMessagePreimage(chain, message)))
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function toBase64(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0
    const b = bytes[i + 1]
    const c = bytes[i + 2]
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0)
    out += B64.charAt((n >> 18) & 63) + B64.charAt((n >> 12) & 63)
    out += b === undefined ? '=' : B64.charAt((n >> 6) & 63)
    out += c === undefined ? '=' : B64.charAt(n & 63)
  }
  return out
}

/** Strict canonical padded Base64; anything else is `null`. */
function fromCanonicalBase64(text: string): Uint8Array | null {
  if (typeof text !== 'string' || text.length % 4 !== 0) return null
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return null
  const pad = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0
  const out = new Uint8Array((text.length / 4) * 3 - pad)
  let o = 0
  for (let i = 0; i < text.length; i += 4) {
    let n = 0
    for (let j = 0; j < 4; j += 1) {
      const ch = text.charAt(i + j)
      n = (n << 6) | (ch === '=' ? 0 : B64.indexOf(ch))
    }
    if (o < out.length) out[o++] = (n >> 16) & 255
    if (o < out.length) out[o++] = (n >> 8) & 255
    if (o < out.length) out[o++] = n & 255
  }
  return toBase64(out) === text ? out : null
}

/**
 * Sign `message` with a 32-byte secp256k1 secret. The caller keeps ownership
 * of `secret`; this function does not retain it.
 */
export function signLotusMessage(
  chain: LotusV2ChainDescriptor,
  secret: Uint8Array,
  message: string | Uint8Array,
): LotusMessageSignature {
  if (!isPlainBytes(secret) || secret.length !== 32)
    throw new RangeError('secret must be 32 bytes')
  const digest = lotusMessageDigest(chain, message)
  const signature = secp256k1.sign(digest, secret, {
    lowS: true,
    extraEntropy: RECOVERY_PERSONALIZATION,
  })
  if (
    signature.hasHighS() ||
    (signature.recovery !== 0 && signature.recovery !== 1)
  )
    throw new Error('signature-invalid')
  const bytes = new Uint8Array(65)
  bytes[0] = 31 + signature.recovery
  bytes.set(signature.toCompactRawBytes(), 1)
  return Object.freeze({ bytes, base64: toBase64(bytes) })
}

/** The x-only public key of `secret`, as used by the type-1 template. */
export function lotusXOnlyPublicKey(secret: Uint8Array): Uint8Array {
  if (!isPlainBytes(secret) || secret.length !== 32)
    throw new RangeError('secret must be 32 bytes')
  return secp256k1.getPublicKey(secret, true).slice(1)
}

/** The type-1 address controlled by `secret` on `chain`. */
export function lotusKeyhashAddressOfSecret(
  chain: LotusV2ChainDescriptor,
  secret: Uint8Array,
): string {
  return encodeLotusV2KeyhashAddress(
    chain,
    lotusV2Keyhash(lotusXOnlyPublicKey(secret)),
  )
}

/**
 * Recover the type-1 keyhash a canonical proof commits to, or a failure code.
 * Only native headers 31..34, low-S and canonical Base64 are accepted.
 */
export function recoverLotusMessageKeyhash(
  chain: LotusV2ChainDescriptor,
  signature: string | Uint8Array,
  message: string | Uint8Array,
): LotusMessageVerifyResult {
  const bytes =
    typeof signature === 'string'
      ? fromCanonicalBase64(signature)
      : isPlainBytes(signature)
      ? signature
      : null
  if (bytes === null || bytes.length !== 65)
    return { ok: false, code: 'signature-malformed' }
  const header = bytes[0] ?? 0
  if (header < 31 || header > 34) return { ok: false, code: 'signature-header' }
  let r = 0n
  let s = 0n
  bytes.forEach((byte, i) => {
    if (i >= 33) s = (s << 8n) | BigInt(byte)
    else if (i >= 1) r = (r << 8n) | BigInt(byte)
  })
  if (r === 0n || s === 0n || r >= SECP256K1_N || s >= SECP256K1_N)
    return { ok: false, code: 'signature-invalid' }
  if (s > HALF_ORDER) return { ok: false, code: 'signature-high-s' }
  let digest: Uint8Array
  try {
    digest = lotusMessageDigest(chain, message)
  } catch {
    return { ok: false, code: 'signature-invalid' }
  }
  try {
    const point = new secp256k1.Signature(r, s)
      .addRecoveryBit(header - 31)
      .recoverPublicKey(digest)
    const xOnly = point.toRawBytes(true).slice(1)
    return { ok: true, keyhash: lotusV2Keyhash(xOnly) }
  } catch {
    return { ok: false, code: 'signature-invalid' }
  }
}

/**
 * Verify a proof for a canonical lowercase type-1 address on `chain`.
 * `signature` is the canonical Base64 text (or the 65 raw bytes).
 */
export function verifyLotusMessage(
  chain: LotusV2ChainDescriptor,
  address: string,
  signature: string | Uint8Array,
  message: string | Uint8Array,
): LotusMessageVerifyResult {
  if (typeof address !== 'string' || address !== address.toLowerCase())
    return { ok: false, code: 'address-invalid' }
  const decoded = decodeLotusV2Address(chain, address)
  if (!decoded.ok) {
    return {
      ok: false,
      code:
        decoded.error.code === 'wrong-network' ||
        decoded.error.code === 'network-not-defined'
          ? 'address-wrong-network'
          : 'address-invalid',
    }
  }
  if (decoded.value.type !== 1)
    return { ok: false, code: 'address-not-keyhash' }
  const recovered = recoverLotusMessageKeyhash(chain, signature, message)
  if (!recovered.ok) return recovered
  const expected = decoded.value.keyhash
  let difference = expected.length ^ recovered.keyhash.length
  expected.forEach((byte, i) => {
    difference |= byte ^ (recovered.keyhash[i] ?? 0)
  })
  return difference === 0 ? recovered : { ok: false, code: 'not-signed' }
}
