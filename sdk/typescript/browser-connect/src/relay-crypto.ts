// Cryptographic primitives, pairing URI codec, relay URL allowlist,
// 256-byte bucket padding, AES-256-GCM framing, symmetric key ratchet,
// and 64-bit sliding replay window for `lotus-relay/v1`
// (docs/lotus/wallet-relay-connect.md).

import { ed25519, x25519 } from '@noble/curves/ed25519.js'
import { extract as hkdfExtract, hkdf } from '@noble/hashes/hkdf.js'
import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha256.js'

export const RELAY_PROTOCOL = 'lotus-relay/v1' as const
export const RELAY_PROTOCOL_VERSION = 1 as const
export const DEFAULT_RELAY_HOST = 'relay.lotus.net' as const
export const DEFAULT_RELAY_ORIGIN = 'wss://relay.lotus.net' as const
export const DEFAULT_RELAY_WS_PATH = '/api/v1/relay/ws' as const
export const DEFAULT_PAIRING_URI_BASE = 'https://xpi.cash/w' as const

export const DIRECTION_D2W = 0x01 as const
export const DIRECTION_W2D = 0x02 as const
export type RelayDirection = typeof DIRECTION_D2W | typeof DIRECTION_W2D

export const WIRE_ENVELOPE_VERSION = 0x01 as const
export const PADDING_BUCKET_BYTES = 256 as const
export const MAX_PLAINTEXT_BYTES = 65_531 as const
export const MAX_WIRE_FRAME_BYTES = 65_536 as const
export const RATCHET_MAX_MESSAGES = 100 as const
export const RATCHET_MAX_EPOCH_MS = 300_000 as const
export const MAX_EPOCH = 0xffffff as const
export const REPLAY_WINDOW_SIZE = 64 as const

const BASE64URL_32B_RE = /^[A-Za-z0-9_-]{43}$/
const ZERO_SALT_32 = new Uint8Array(32)
const textEncoder = new TextEncoder()

export type RelayCryptoErrorCode =
  | 'INVALID_KEY_LENGTH'
  | 'INVALID_PAIRING_URI'
  | 'INVALID_RELAY_URL'
  | 'LOW_ORDER_POINT'
  | 'INVALID_PADDING'
  | 'INVALID_ENVELOPE'
  | 'DIRECTION_MISMATCH'
  | 'DECRYPTION_FAILED'
  | 'EPOCH_OVERFLOW'
  | 'CRYPTO_UNAVAILABLE'

export class RelayCryptoError extends Error {
  readonly code: RelayCryptoErrorCode

  constructor(code: RelayCryptoErrorCode, message: string) {
    super(message)
    this.name = 'RelayCryptoError'
    this.code = code
  }
}

export function utf8Bytes(text: string): Uint8Array {
  return textEncoder.encode(text)
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0')
  }
  return out
}

export function hexToBytes(hex: string): Uint8Array {
  if (typeof hex !== 'string' || hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
    throw new RelayCryptoError('INVALID_ENVELOPE', 'Invalid hexadecimal byte string.')
  }
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

export function concatBytes(...parts: readonly Uint8Array[]): Uint8Array {
  let total = 0
  for (const part of parts) total += part.length
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

export function uint16Be(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
    throw new RelayCryptoError('INVALID_ENVELOPE', `uint16 out of range: ${value}`)
  }
  return Uint8Array.from([(value >>> 8) & 0xff, value & 0xff])
}

export function uint24Be(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffff) {
    throw new RelayCryptoError('INVALID_ENVELOPE', `uint24 out of range: ${value}`)
  }
  return Uint8Array.from([(value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff])
}

export function uint32Be(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new RelayCryptoError('INVALID_ENVELOPE', `uint32 out of range: ${value}`)
  }
  return Uint8Array.from([
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  ])
}

export function uint64Be(value: bigint | number): Uint8Array {
  const big = typeof value === 'bigint' ? value : BigInt(value)
  if (big < 0n || big > 0xffffffffffffffffn) {
    throw new RelayCryptoError('INVALID_ENVELOPE', `uint64 out of range: ${String(value)}`)
  }
  const out = new Uint8Array(8)
  let rem = big
  for (let i = 7; i >= 0; i -= 1) {
    out[i] = Number(rem & 0xffn)
    rem >>= 8n
  }
  return out
}

export function readUint24Be(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset]! << 16) | (bytes[offset + 1]! << 8) | bytes[offset + 2]!) >>> 0
}

export function readUint32Be(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>>
    0
  )
}

export function readUint64Be(bytes: Uint8Array, offset: number): bigint {
  let out = 0n
  for (let i = 0; i < 8; i += 1) {
    out = (out << 8n) | BigInt(bytes[offset + i]!)
  }
  return out
}

export function lenPrefixedUtf8(text: string): Uint8Array {
  const bytes = utf8Bytes(text)
  return concatBytes(uint16Be(bytes.length), bytes)
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length))
    binary += String.fromCharCode(...chunk)
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

export function base64UrlDecode(encoded: string): Uint8Array {
  if (typeof encoded !== 'string' || !/^[A-Za-z0-9_-]*$/.test(encoded)) {
    throw new RelayCryptoError('INVALID_ENVELOPE', 'Invalid base64url encoding.')
  }
  const rem = encoded.length % 4
  if (rem === 1) {
    throw new RelayCryptoError('INVALID_ENVELOPE', 'Invalid base64url length.')
  }
  const padded = encoded.replace(/-/g, '+').replace(/_/g, '/') + (rem === 0 ? '' : '='.repeat(4 - rem))
  const binary = atob(padded)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

/** Overwrite sensitive byte buffers in place. */
export function zeroize(buffer: Uint8Array | undefined | null): void {
  if (buffer && buffer.length > 0) {
    buffer.fill(0)
  }
}

export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i]! ^ b[i]!
  }
  return diff === 0
}

export function isAllZero32(bytes: Uint8Array): boolean {
  if (bytes.length !== 32) return false
  let acc = 0
  for (let i = 0; i < 32; i += 1) {
    acc |= bytes[i]!
  }
  return acc === 0
}

function require32Bytes(bytes: Uint8Array, label: string): void {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 32) {
    throw new RelayCryptoError('INVALID_KEY_LENGTH', `${label} must be exactly 32 bytes.`)
  }
}

function getWebCrypto(): Crypto {
  const c = globalThis.crypto
  if (!c || typeof c.getRandomValues !== 'function' || !c.subtle) {
    throw new RelayCryptoError(
      'CRYPTO_UNAVAILABLE',
      'WebCrypto (crypto.getRandomValues + crypto.subtle) is required for lotus-relay/v1.',
    )
  }
  return c
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

/**
 * Synchronously generate a 32-byte pairing pre-shared key (`symKey`).
 * MUST be callable synchronously before a click/tap gesture so Safari's
 * popup / Universal Link gesture gate is never tripped.
 */
export function generateSymKey(): Uint8Array {
  const c = globalThis.crypto
  if (!c || typeof c.getRandomValues !== 'function') {
    throw new RelayCryptoError(
      'CRYPTO_UNAVAILABLE',
      'crypto.getRandomValues is required to generate symKey synchronously.',
    )
  }
  const symKey = new Uint8Array(32)
  c.getRandomValues(symKey)
  return symKey
}

// ---------------------------------------------------------------------------
// Relay URL allowlist & SSRF defenses (spec §2.3)
// ---------------------------------------------------------------------------

export interface RelayUrlValidationOptions {
  /**
   * Explicitly allow `ws://localhost:<port>`, `ws://127.0.0.1:<port>`, or
   * `ws://[::1]:<port>` for local development. Default: `false`.
   */
  readonly allowInsecureLocalhost?: boolean
}

export interface ValidatedRelayUrl {
  readonly host: string
  readonly origin: string
  readonly wsUrl: string
  readonly isDefaultRelay: boolean
}

function isIpv4LiteralOrNumeric(hostname: string): boolean {
  // Standard dotted quad, hex/octal/shorthand IPv4, or single integer IP.
  if (/^\d+$/.test(hostname)) return true
  if (/^0x[0-9a-f]+$/i.test(hostname)) return true
  const parts = hostname.split('.')
  if (parts.length >= 2 && parts.length <= 4) {
    if (parts.every(p => /^(?:0x[0-9a-f]+|0[0-7]*|\d+)$/i.test(p))) {
      return true
    }
  }
  return false
}

function parseDottedIpv4(hostname: string): [number, number, number, number] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname)
  if (!match) return null
  const octets = [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    Number(match[4]),
  ] as const
  if (octets.some(o => o < 0 || o > 255)) return null
  return [octets[0], octets[1], octets[2], octets[3]]
}

function isDisallowedIpv4(octets: [number, number, number, number]): boolean {
  const [a, b] = octets
  if (a === 0) return true // 0.0.0.0/8
  if (a === 10) return true // RFC 1918 10.0.0.0/8
  if (a === 127) return true // Loopback 127.0.0.0/8
  if (a === 169 && b === 254) return true // Link-local 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true // RFC 1918 172.16.0.0/12
  if (a === 192 && b === 168) return true // RFC 1918 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT 100.64.0.0/10
  return false
}

function isIpv6Literal(hostname: string): boolean {
  return hostname.startsWith('[') || hostname.includes(':')
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]' || lower === '::1'
}

/**
 * Validate a relay host (`relay.lotus.net`) or full WebSocket URL
 * (`wss://relay.lotus.net/api/v1/relay/ws`) against the spec §2.3 allowlist.
 *
 * Rejects:
 * - non-`wss://` schemes (unless `allowInsecureLocalhost` is true AND loopback)
 * - embedded credentials (`user:pass@host`)
 * - raw IPv4 / IPv6 literals (outside explicit dev loopback)
 * - RFC 1918, RFC 4193, link-local, CGNAT, loopback, `.local`, `.internal`
 */
export function validateRelayUrl(
  urlOrHost: string,
  options: RelayUrlValidationOptions = {},
): ValidatedRelayUrl {
  const raw = typeof urlOrHost === 'string' ? urlOrHost.trim() : ''
  if (!raw) {
    throw new RelayCryptoError('INVALID_RELAY_URL', 'Relay host or URL must be non-empty.')
  }
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw)
  let parsed: URL
  try {
    if (hasScheme) {
      parsed = new URL(raw)
    } else {
      // Check if raw looks like localhost:<port> with allowInsecureLocalhost
      const lowerRaw = raw.toLowerCase()
      const useWs =
        options.allowInsecureLocalhost === true &&
        (lowerRaw === 'localhost' ||
          lowerRaw.startsWith('localhost:') ||
          lowerRaw === '127.0.0.1' ||
          lowerRaw.startsWith('127.0.0.1:') ||
          lowerRaw === '[::1]' ||
          lowerRaw.startsWith('[::1]:'))
      parsed = new URL(`${useWs ? 'ws' : 'wss'}://${raw}`)
    }
  } catch {
    throw new RelayCryptoError('INVALID_RELAY_URL', `Malformed relay URL: "${raw}".`)
  }

  if (parsed.username || parsed.password) {
    throw new RelayCryptoError('INVALID_RELAY_URL', 'Relay URL must not include credentials.')
  }

  const protocol = parsed.protocol.toLowerCase()
  const hostname = parsed.hostname.toLowerCase()

  if (!hostname) {
    throw new RelayCryptoError('INVALID_RELAY_URL', 'Relay URL is missing a hostname.')
  }

  const loopback = isLoopbackHost(hostname)

  if (protocol === 'ws:') {
    if (!options.allowInsecureLocalhost || !loopback) {
      throw new RelayCryptoError(
        'INVALID_RELAY_URL',
        'Insecure ws:// relay URLs are forbidden except for explicit localhost development.',
      )
    }
  } else if (protocol !== 'wss:') {
    throw new RelayCryptoError(
      'INVALID_RELAY_URL',
      `Relay URL must use wss:// (got "${parsed.protocol}").`,
    )
  }

  if (loopback) {
    if (!options.allowInsecureLocalhost) {
      throw new RelayCryptoError(
        'INVALID_RELAY_URL',
        'Loopback relay hosts require allowInsecureLocalhost: true.',
      )
    }
  } else {
    if (isIpv6Literal(hostname)) {
      throw new RelayCryptoError('INVALID_RELAY_URL', 'Raw IPv6 relay addresses are not allowed.')
    }
    const ipv4 = parseDottedIpv4(hostname)
    if (ipv4 !== null) {
      if (isDisallowedIpv4(ipv4)) {
        throw new RelayCryptoError(
          'INVALID_RELAY_URL',
          `Private/reserved IPv4 relay address is not allowed: "${hostname}".`,
        )
      }
      throw new RelayCryptoError('INVALID_RELAY_URL', 'Raw IPv4 relay addresses are not allowed.')
    }
    if (isIpv4LiteralOrNumeric(hostname)) {
      throw new RelayCryptoError('INVALID_RELAY_URL', 'Numeric IP relay addresses are not allowed.')
    }
    if (
      hostname === 'localhost.localdomain' ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal') ||
      hostname.endsWith('.localhost')
    ) {
      throw new RelayCryptoError(
        'INVALID_RELAY_URL',
        `Local/internal relay hostname is not allowed: "${hostname}".`,
      )
    }
    if (!hostname.includes('.') || hostname.startsWith('.') || hostname.endsWith('.')) {
      throw new RelayCryptoError(
        'INVALID_RELAY_URL',
        `Relay hostname must be a valid public domain: "${hostname}".`,
      )
    }
  }

  const origin = `${protocol}//${parsed.host}`
  const path =
    parsed.pathname === '' || parsed.pathname === '/' ? DEFAULT_RELAY_WS_PATH : parsed.pathname
  const wsUrl = `${origin}${path}${parsed.search}`

  return Object.freeze({
    host: parsed.host,
    origin,
    wsUrl,
    isDefaultRelay: protocol === 'wss:' && parsed.host.toLowerCase() === DEFAULT_RELAY_HOST,
  })
}

// ---------------------------------------------------------------------------
// Fragment pairing URI builder & parser (spec §2.1)
// ---------------------------------------------------------------------------

export interface BuildRelayPairingUriOptions extends RelayUrlValidationOptions {
  readonly symKey: Uint8Array
  readonly relayHost?: string
  readonly baseUrl?: string
}

export function buildRelayPairingUri(options: BuildRelayPairingUriOptions): string {
  require32Bytes(options.symKey, 'symKey')
  const validatedRelay = validateRelayUrl(options.relayHost ?? DEFAULT_RELAY_HOST, {
    allowInsecureLocalhost: options.allowInsecureLocalhost,
  })
  const baseUrl = options.baseUrl ?? DEFAULT_PAIRING_URI_BASE
  let parsedBase: URL
  try {
    parsedBase = new URL(baseUrl)
  } catch {
    throw new RelayCryptoError('INVALID_PAIRING_URI', `Invalid pairing base URL: "${baseUrl}".`)
  }
  if (parsedBase.protocol !== 'https:') {
    throw new RelayCryptoError('INVALID_PAIRING_URI', 'Pairing base URL must use https://.')
  }
  const keyB64 = base64UrlEncode(options.symKey)
  const cleanBase = `${parsedBase.origin}${parsedBase.pathname}`
  return `${cleanBase}#v=${RELAY_PROTOCOL_VERSION}&k=${keyB64}&r=${encodeURIComponent(validatedRelay.host)}`
}

export interface ParsedRelayPairingUri {
  readonly version: typeof RELAY_PROTOCOL_VERSION
  readonly symKey: Uint8Array
  readonly symKeyBase64Url: string
  readonly relayHost: string
  readonly relayOrigin: string
  readonly relayWsUrl: string
  readonly isDefaultRelay: boolean
}

export function parseRelayPairingUri(
  uriOrFragment: string,
  options: RelayUrlValidationOptions = {},
): ParsedRelayPairingUri {
  if (typeof uriOrFragment !== 'string' || uriOrFragment.trim().length === 0) {
    throw new RelayCryptoError('INVALID_PAIRING_URI', 'Pairing URI must be a non-empty string.')
  }
  let fragment: string
  const trimmed = uriOrFragment.trim()
  if (trimmed.startsWith('#')) {
    fragment = trimmed.slice(1)
  } else if (trimmed.includes('#')) {
    const hashIndex = trimmed.indexOf('#')
    fragment = trimmed.slice(hashIndex + 1)
  } else {
    throw new RelayCryptoError(
      'INVALID_PAIRING_URI',
      'Pairing URI must carry parameters in the # fragment.',
    )
  }

  const params = new URLSearchParams(fragment)
  const versionRaw = params.get('v')
  if (versionRaw !== String(RELAY_PROTOCOL_VERSION)) {
    throw new RelayCryptoError(
      'INVALID_PAIRING_URI',
      `Unsupported relay pairing version: "${String(versionRaw)}".`,
    )
  }

  const keyRaw = params.get('k')
  if (!keyRaw || !BASE64URL_32B_RE.test(keyRaw)) {
    throw new RelayCryptoError(
      'INVALID_PAIRING_URI',
      'Pairing URI parameter "k" must be a 43-character unpadded base64url 32-byte key.',
    )
  }
  const symKey = base64UrlDecode(keyRaw)
  require32Bytes(symKey, 'symKey')

  const relayHostRaw = params.get('r') ?? DEFAULT_RELAY_HOST
  const validatedRelay = validateRelayUrl(relayHostRaw, options)

  return {
    version: RELAY_PROTOCOL_VERSION,
    symKey,
    symKeyBase64Url: keyRaw,
    relayHost: validatedRelay.host,
    relayOrigin: validatedRelay.origin,
    relayWsUrl: validatedRelay.wsUrl,
    isDefaultRelay: validatedRelay.isDefaultRelay,
  }
}

// ---------------------------------------------------------------------------
// Pairing-phase keys & X25519 + PSK-bound session key schedule (spec §4.2-4.5)
// ---------------------------------------------------------------------------

export interface PairingKeys {
  readonly pairTopicBytes: Uint8Array
  readonly pairTopic: string
  readonly kPairD2W: Uint8Array
  readonly kPairW2D: Uint8Array
  readonly kPairRelayAuth: Uint8Array
}

export function derivePairingKeys(symKey: Uint8Array): PairingKeys {
  require32Bytes(symKey, 'symKey')
  const pairTopicBytes = sha256(concatBytes(utf8Bytes('lotus-relay/v1/pair-topic'), symKey))
  const pairTopic = bytesToHex(pairTopicBytes)
  const kPairD2W = hkdf(sha256, symKey, ZERO_SALT_32, utf8Bytes('lotus-relay/v1/pair-d2w'), 32)
  const kPairW2D = hkdf(sha256, symKey, ZERO_SALT_32, utf8Bytes('lotus-relay/v1/pair-w2d'), 32)
  const kPairRelayAuth = hkdf(
    sha256,
    symKey,
    ZERO_SALT_32,
    utf8Bytes('lotus-relay/v1/pair-relay-auth'),
    32,
  )
  return {
    pairTopicBytes,
    pairTopic,
    kPairD2W,
    kPairW2D,
    kPairRelayAuth,
  }
}

export interface X25519KeyPair {
  readonly privateKey: Uint8Array
  readonly publicKey: Uint8Array
}

export function generateX25519KeyPair(): X25519KeyPair {
  const privateKey = x25519.utils.randomPrivateKey()
  const publicKey = x25519.getPublicKey(privateKey)
  return { privateKey, publicKey }
}

export function getX25519PublicKey(privateKey: Uint8Array): Uint8Array {
  require32Bytes(privateKey, 'X25519 privateKey')
  return x25519.getPublicKey(privateKey)
}

/**
 * Compute X25519 shared secret with mandatory RFC 7748 §6.1 all-zero check.
 * Aborts with `RelayCryptoError('LOW_ORDER_POINT', ...)` if `ss == 0^32`.
 */
export function computeX25519SharedSecret(
  privateKey: Uint8Array,
  peerPublicKey: Uint8Array,
): Uint8Array {
  require32Bytes(privateKey, 'X25519 privateKey')
  require32Bytes(peerPublicKey, 'X25519 peerPublicKey')
  let ss: Uint8Array
  try {
    ss = x25519.getSharedSecret(privateKey, peerPublicKey)
  } catch {
    throw new RelayCryptoError(
      'LOW_ORDER_POINT',
      'X25519 shared secret is all-zero (low-order peer public key rejected).',
    )
  }
  if (isAllZero32(ss)) {
    zeroize(ss)
    throw new RelayCryptoError(
      'LOW_ORDER_POINT',
      'X25519 shared secret is all-zero (low-order peer public key rejected).',
    )
  }
  return ss
}

export interface TranscriptParams {
  readonly pairTopicBytes: Uint8Array
  readonly dappPub: Uint8Array
  readonly walletPub: Uint8Array
  readonly relayOrigin: string
  readonly claimedOrigin: string
}

export function buildTranscriptInput(params: TranscriptParams): Uint8Array {
  require32Bytes(params.pairTopicBytes, 'pairTopicBytes')
  require32Bytes(params.dappPub, 'dappPub')
  require32Bytes(params.walletPub, 'walletPub')
  return concatBytes(
    utf8Bytes('lotus-relay/v1/transcript'),
    params.pairTopicBytes,
    params.dappPub,
    params.walletPub,
    lenPrefixedUtf8(params.relayOrigin),
    lenPrefixedUtf8(params.claimedOrigin),
  )
}

export function formatSasCode(kSas: Uint8Array): string {
  if (!(kSas instanceof Uint8Array) || kSas.length !== 8) {
    throw new RelayCryptoError('INVALID_KEY_LENGTH', 'kSas must be exactly 8 bytes.')
  }
  const sasInt = readUint64Be(kSas, 0) % 1_000_000n
  return sasInt.toString(10).padStart(6, '0')
}

export interface SessionKeyScheduleParams extends TranscriptParams {
  readonly symKey: Uint8Array
  readonly sharedSecret: Uint8Array
}

export interface SessionKeySchedule {
  readonly transcriptInput: Uint8Array
  readonly transcriptHash: Uint8Array
  readonly prk: Uint8Array
  readonly sessionTopicBytes: Uint8Array
  readonly sessionTopic: string
  readonly kD2W: Uint8Array
  readonly kW2D: Uint8Array
  readonly kSas: Uint8Array
  readonly sasCode: string
  readonly kRelayAuth: Uint8Array
}

export function deriveSessionKeys(params: SessionKeyScheduleParams): SessionKeySchedule {
  require32Bytes(params.symKey, 'symKey')
  require32Bytes(params.sharedSecret, 'sharedSecret')
  if (isAllZero32(params.sharedSecret)) {
    throw new RelayCryptoError('LOW_ORDER_POINT', 'Shared secret must not be all-zero.')
  }

  const transcriptInput = buildTranscriptInput(params)
  const transcriptHash = sha256(transcriptInput)
  const prk = hkdfExtract(sha256, params.sharedSecret, params.symKey)

  const sessionTopicBytes = hkdf(
    sha256,
    params.sharedSecret,
    params.symKey,
    concatBytes(utf8Bytes('lotus-relay/v1/session-topic'), transcriptHash),
    32,
  )
  const kD2W = hkdf(
    sha256,
    params.sharedSecret,
    params.symKey,
    concatBytes(utf8Bytes('lotus-relay/v1/k-d2w'), transcriptHash),
    32,
  )
  const kW2D = hkdf(
    sha256,
    params.sharedSecret,
    params.symKey,
    concatBytes(utf8Bytes('lotus-relay/v1/k-w2d'), transcriptHash),
    32,
  )
  const kSas = hkdf(
    sha256,
    params.sharedSecret,
    params.symKey,
    concatBytes(utf8Bytes('lotus-relay/v1/k-sas'), transcriptHash),
    8,
  )
  const kRelayAuth = hkdf(
    sha256,
    params.sharedSecret,
    params.symKey,
    concatBytes(utf8Bytes('lotus-relay/v1/relay-auth'), transcriptHash),
    32,
  )

  return {
    transcriptInput,
    transcriptHash,
    prk,
    sessionTopicBytes,
    sessionTopic: bytesToHex(sessionTopicBytes),
    kD2W,
    kW2D,
    kSas,
    sasCode: formatSasCode(kSas),
    kRelayAuth,
  }
}

export interface RatchetKeyParams {
  readonly currentKey: Uint8Array
  readonly sessionTopicBytes: Uint8Array
  readonly direction: RelayDirection
  readonly nextEpoch: number
}

export function ratchetDirectionalKey(params: RatchetKeyParams): Uint8Array {
  require32Bytes(params.currentKey, 'currentKey')
  require32Bytes(params.sessionTopicBytes, 'sessionTopicBytes')
  if (!Number.isInteger(params.nextEpoch) || params.nextEpoch < 1 || params.nextEpoch > MAX_EPOCH) {
    throw new RelayCryptoError('EPOCH_OVERFLOW', `Ratchet epoch out of range: ${params.nextEpoch}`)
  }
  const info = concatBytes(
    utf8Bytes('lotus-relay/v1/ratchet'),
    Uint8Array.from([params.direction]),
    uint24Be(params.nextEpoch),
  )
  return hkdf(sha256, params.currentKey, params.sessionTopicBytes, info, 32)
}

export function computeRelayAckAuth(
  relayAuthKey: Uint8Array,
  topicBytes: Uint8Array,
  relaySeq: bigint | number,
): string {
  require32Bytes(relayAuthKey, 'relayAuthKey')
  require32Bytes(topicBytes, 'topicBytes')
  const mac = hmac(
    sha256,
    relayAuthKey,
    concatBytes(utf8Bytes('lotus-relay/v1/ack'), topicBytes, uint64Be(relaySeq)),
  )
  return base64UrlEncode(mac)
}

// ---------------------------------------------------------------------------
// 256-byte bucket padding & AES-256-GCM wire envelope (spec §4.6)
// ---------------------------------------------------------------------------

export function padPlaintext(plaintext: Uint8Array): Uint8Array {
  if (plaintext.length > MAX_PLAINTEXT_BYTES) {
    throw new RelayCryptoError(
      'INVALID_PADDING',
      `Plaintext exceeds max ${MAX_PLAINTEXT_BYTES} bytes.`,
    )
  }
  const totalUnpadded = 4 + plaintext.length
  const paddedLen = Math.max(
    PADDING_BUCKET_BYTES,
    Math.ceil(totalUnpadded / PADDING_BUCKET_BYTES) * PADDING_BUCKET_BYTES,
  )
  const padded = new Uint8Array(paddedLen)
  padded.set(uint32Be(plaintext.length), 0)
  padded.set(plaintext, 4)
  // Trailing bytes are already 0x00.
  return padded
}

export function unpadPlaintext(padded: Uint8Array): Uint8Array {
  if (padded.length < PADDING_BUCKET_BYTES || padded.length % PADDING_BUCKET_BYTES !== 0) {
    throw new RelayCryptoError(
      'INVALID_PADDING',
      `Padded plaintext length must be a positive multiple of ${PADDING_BUCKET_BYTES}.`,
    )
  }
  const payloadLen = readUint32Be(padded, 0)
  if (4 + payloadLen > padded.length || payloadLen > MAX_PLAINTEXT_BYTES) {
    throw new RelayCryptoError('INVALID_PADDING', 'Padded plaintext length prefix is out of bounds.')
  }
  for (let i = 4 + payloadLen; i < padded.length; i += 1) {
    if (padded[i] !== 0) {
      throw new RelayCryptoError('INVALID_PADDING', 'Non-zero trailing padding byte detected.')
    }
  }
  return padded.slice(4, 4 + payloadLen)
}

export function buildNonce(
  direction: RelayDirection,
  epoch: number,
  seq: bigint | number,
): Uint8Array {
  if (direction !== DIRECTION_D2W && direction !== DIRECTION_W2D) {
    throw new RelayCryptoError('INVALID_ENVELOPE', `Invalid relay direction byte: ${direction}`)
  }
  return concatBytes(Uint8Array.from([direction]), uint24Be(epoch), uint64Be(seq))
}

export function buildAad(topicBytes: Uint8Array, nonce: Uint8Array): Uint8Array {
  require32Bytes(topicBytes, 'topicBytes')
  if (nonce.length !== 12) {
    throw new RelayCryptoError('INVALID_ENVELOPE', 'Nonce must be exactly 12 bytes.')
  }
  return concatBytes(topicBytes, nonce)
}

export interface ParsedWireEnvelopeHeader {
  readonly version: number
  readonly direction: RelayDirection
  readonly epoch: number
  readonly seq: bigint
  readonly nonce: Uint8Array
  readonly ciphertextAndTag: Uint8Array
}

export function parseWireEnvelopeHeader(wireEnvelope: Uint8Array): ParsedWireEnvelopeHeader {
  // Minimum size: 1B version + 12B nonce + 256B padded plaintext + 16B GCM tag = 285 bytes
  if (wireEnvelope.length < 1 + 12 + PADDING_BUCKET_BYTES + 16) {
    throw new RelayCryptoError('INVALID_ENVELOPE', 'Wire envelope is shorter than minimum length.')
  }
  if (wireEnvelope.length > MAX_WIRE_FRAME_BYTES) {
    throw new RelayCryptoError('INVALID_ENVELOPE', 'Wire envelope exceeds maximum frame size.')
  }
  const version = wireEnvelope[0]!
  if (version !== WIRE_ENVELOPE_VERSION) {
    throw new RelayCryptoError(
      'INVALID_ENVELOPE',
      `Unsupported wire envelope version: ${version}.`,
    )
  }
  const dirByte = wireEnvelope[1]!
  if (dirByte !== DIRECTION_D2W && dirByte !== DIRECTION_W2D) {
    throw new RelayCryptoError('INVALID_ENVELOPE', `Invalid direction byte: ${dirByte}.`)
  }
  const nonce = wireEnvelope.subarray(1, 13)
  const epoch = readUint24Be(wireEnvelope, 2)
  const seq = readUint64Be(wireEnvelope, 5)
  const ciphertextAndTag = wireEnvelope.subarray(13)
  return {
    version,
    direction: dirByte,
    epoch,
    seq,
    nonce,
    ciphertextAndTag,
  }
}

export interface EncryptEnvelopeParams {
  readonly key: Uint8Array
  readonly topicBytes: Uint8Array
  readonly direction: RelayDirection
  readonly epoch: number
  readonly seq: bigint | number
  readonly plaintext: Uint8Array
}

export interface EncryptedEnvelopeResult {
  readonly nonce: Uint8Array
  readonly aad: Uint8Array
  readonly paddedPlaintext: Uint8Array
  readonly ciphertextAndTag: Uint8Array
  readonly wireEnvelope: Uint8Array
  readonly wireEnvelopeBase64Url: string
}

export async function encryptRelayEnvelope(
  params: EncryptEnvelopeParams,
): Promise<EncryptedEnvelopeResult> {
  require32Bytes(params.key, 'AES-256-GCM key')
  require32Bytes(params.topicBytes, 'topicBytes')
  const { subtle } = getWebCrypto()

  const paddedPlaintext = padPlaintext(params.plaintext)
  const nonce = buildNonce(params.direction, params.epoch, params.seq)
  const aad = buildAad(params.topicBytes, nonce)

  const cryptoKey = await subtle.importKey(
    'raw',
    toArrayBuffer(params.key),
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  )
  const ctBuf = await subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(nonce),
      additionalData: toArrayBuffer(aad),
      tagLength: 128,
    },
    cryptoKey,
    toArrayBuffer(paddedPlaintext),
  )
  const ciphertextAndTag = new Uint8Array(ctBuf)
  const wireEnvelope = concatBytes(Uint8Array.from([WIRE_ENVELOPE_VERSION]), nonce, ciphertextAndTag)
  if (wireEnvelope.length > MAX_WIRE_FRAME_BYTES) {
    throw new RelayCryptoError('INVALID_ENVELOPE', 'Encrypted wire envelope exceeds 64 KiB limit.')
  }
  return {
    nonce,
    aad,
    paddedPlaintext,
    ciphertextAndTag,
    wireEnvelope,
    wireEnvelopeBase64Url: base64UrlEncode(wireEnvelope),
  }
}

export interface DecryptEnvelopeParams {
  readonly key: Uint8Array
  readonly topicBytes: Uint8Array
  readonly expectedDirection: RelayDirection
  readonly wireEnvelope: Uint8Array
}

export interface DecryptedEnvelopeResult {
  readonly version: number
  readonly direction: RelayDirection
  readonly epoch: number
  readonly seq: bigint
  readonly plaintext: Uint8Array
}

export async function decryptRelayEnvelope(
  params: DecryptEnvelopeParams,
): Promise<DecryptedEnvelopeResult> {
  require32Bytes(params.key, 'AES-256-GCM key')
  require32Bytes(params.topicBytes, 'topicBytes')
  const header = parseWireEnvelopeHeader(params.wireEnvelope)
  if (header.direction !== params.expectedDirection) {
    throw new RelayCryptoError(
      'DIRECTION_MISMATCH',
      `Reflected or wrong-direction envelope: expected 0x0${params.expectedDirection}, got 0x0${header.direction}.`,
    )
  }

  const { subtle } = getWebCrypto()
  const aad = buildAad(params.topicBytes, header.nonce)
  const cryptoKey = await subtle.importKey(
    'raw',
    toArrayBuffer(params.key),
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  )

  let plainBuf: ArrayBuffer
  try {
    plainBuf = await subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(header.nonce),
        additionalData: toArrayBuffer(aad),
        tagLength: 128,
      },
      cryptoKey,
      toArrayBuffer(header.ciphertextAndTag),
    )
  } catch {
    throw new RelayCryptoError('DECRYPTION_FAILED', 'AES-256-GCM authentication failed.')
  }

  const plaintext = unpadPlaintext(new Uint8Array(plainBuf))
  return {
    version: header.version,
    direction: header.direction,
    epoch: header.epoch,
    seq: header.seq,
    plaintext,
  }
}

// ---------------------------------------------------------------------------
// 64-bit sliding replay window + duplicate-seq kill switch (spec §5)
// ---------------------------------------------------------------------------

export type ReplayCheckVerdict =
  | 'accept'
  | 'duplicate_identical'
  | 'kill_conflict'
  | 'reject_replay'

interface EpochReplayState {
  highestSeq: bigint
  windowMask: bigint
  digests: Map<bigint, string>
}

const MASK_64 = 0xffffffffffffffffn

export class ReplayWindow {
  private readonly epochs = new Map<number, EpochReplayState>()

  checkBeforeDecrypt(epoch: number, seq: bigint, wireEnvelope: Uint8Array): ReplayCheckVerdict {
    if (seq < 0n) return 'reject_replay'
    const state = this.epochs.get(epoch)
    if (!state || state.highestSeq < 0n) {
      return 'accept'
    }

    const existingDigest = state.digests.get(seq)
    if (existingDigest !== undefined) {
      const incomingDigest = bytesToHex(sha256(wireEnvelope))
      return incomingDigest === existingDigest ? 'duplicate_identical' : 'kill_conflict'
    }

    if (seq <= state.highestSeq) {
      const delta = state.highestSeq - seq
      if (delta >= BigInt(REPLAY_WINDOW_SIZE)) {
        return 'reject_replay'
      }
      if (((state.windowMask >> delta) & 1n) === 1n) {
        // Seen in bitmask without matching digest -> conflict.
        return 'kill_conflict'
      }
    }

    return 'accept'
  }

  /**
   * Commit `(epoch, seq)` ONLY after AES-256-GCM authentication and padding
   * validation succeed.
   */
  commitAccepted(epoch: number, seq: bigint, wireEnvelope: Uint8Array): void {
    let state = this.epochs.get(epoch)
    if (!state) {
      state = { highestSeq: -1n, windowMask: 0n, digests: new Map() }
      this.epochs.set(epoch, state)
    }

    const digest = bytesToHex(sha256(wireEnvelope))
    if (state.highestSeq < 0n) {
      state.highestSeq = seq
      state.windowMask = 1n
    } else if (seq > state.highestSeq) {
      const shift = seq - state.highestSeq
      if (shift >= BigInt(REPLAY_WINDOW_SIZE)) {
        state.windowMask = 1n
      } else {
        state.windowMask = ((state.windowMask << shift) | 1n) & MASK_64
      }
      state.highestSeq = seq
    } else {
      const delta = state.highestSeq - seq
      if (delta < BigInt(REPLAY_WINDOW_SIZE)) {
        state.windowMask |= 1n << delta
      }
    }

    state.digests.set(seq, digest)

    // Prune digests outside the 64-message window.
    const minRetained = state.highestSeq - BigInt(REPLAY_WINDOW_SIZE) + 1n
    if (minRetained > 0n) {
      for (const seenSeq of state.digests.keys()) {
        if (seenSeq < minRetained) {
          state.digests.delete(seenSeq)
        }
      }
    }
  }

  /** Drop tracking for epochs older than `minEpoch`. */
  pruneEpochsBefore(minEpoch: number): void {
    for (const ep of this.epochs.keys()) {
      if (ep < minEpoch) {
        this.epochs.delete(ep)
      }
    }
  }

  clear(): void {
    this.epochs.clear()
  }
}

// ---------------------------------------------------------------------------
// Domain attestation helpers (spec §6.1)
// ---------------------------------------------------------------------------

export function buildDomainAttestationPayload(params: {
  readonly pairTopicBytes: Uint8Array
  readonly dappPub: Uint8Array
  readonly origin: string
}): Uint8Array {
  require32Bytes(params.pairTopicBytes, 'pairTopicBytes')
  require32Bytes(params.dappPub, 'dappPub')
  return concatBytes(
    utf8Bytes('lotus-relay/v1/domain-attest'),
    params.pairTopicBytes,
    params.dappPub,
    lenPrefixedUtf8(params.origin),
  )
}

export function verifyDomainAttestationSignature(params: {
  readonly pairTopicBytes: Uint8Array
  readonly dappPub: Uint8Array
  readonly origin: string
  readonly publicKey: Uint8Array
  readonly signature: Uint8Array
}): boolean {
  if (params.publicKey.length !== 32 || params.signature.length !== 64) {
    return false
  }
  const msg = buildDomainAttestationPayload({
    pairTopicBytes: params.pairTopicBytes,
    dappPub: params.dappPub,
    origin: params.origin,
  })
  try {
    return ed25519.verify(params.signature, msg, params.publicKey)
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// Transparent application-layer chunking for session payloads > 32 KiB
// Keeps every WebSocket frame strictly under the 65,536-byte relay frame limit.
// ---------------------------------------------------------------------------

export const RELAY_CHUNK_TYPE = 'lotus_relay_chunk_v1' as const
/** Max raw UTF-8 bytes per chunk slice (24 KiB -> ~32 KiB base64url -> ~44 KiB wire frame, well under 64 KiB WS limit). */
export const RELAY_CHUNK_MAX_SLICE_BYTES = 24_576 as const
/** Payloads up to this raw UTF-8 byte length are sent as a single unchunked frame. */
export const RELAY_SINGLE_FRAME_MAX_BYTES = 32_768 as const
export const RELAY_CHUNK_MAX_TOTAL = 256 as const
export const RELAY_CHUNK_MAX_ASSEMBLED_BYTES =
  RELAY_CHUNK_MAX_SLICE_BYTES * RELAY_CHUNK_MAX_TOTAL
const RELAY_CHUNK_ID_RE = /^[A-Za-z0-9_-]{1,80}$/
const RELAY_CHUNK_TTL_MS = 60_000
const RELAY_CHUNK_MAX_PENDING_GROUPS = 16
const chunkTextDecoder = new TextDecoder('utf-8', { fatal: true })

export interface RelayChunkFrame {
  readonly type: typeof RELAY_CHUNK_TYPE
  readonly chunkId: string
  readonly index: number
  readonly total: number
  readonly data: string
}

/**
 * Splits a serialized JSON payload into chunk frames when its UTF-8 byte length
 * exceeds `RELAY_SINGLE_FRAME_MAX_BYTES`. Returns `null` when it fits in a
 * single standard frame (100% backwards-compatible).
 */
export function splitRelayPayloadIntoChunks(
  jsonText: string,
  chunkId: string,
): RelayChunkFrame[] | null {
  const bytes = utf8Bytes(jsonText)
  if (bytes.length <= RELAY_SINGLE_FRAME_MAX_BYTES) {
    return null
  }
  if (bytes.length > RELAY_CHUNK_MAX_ASSEMBLED_BYTES) {
    throw new RelayCryptoError(
      'INVALID_PADDING',
      `Relay payload (${bytes.length} bytes) exceeds max chunked size (${RELAY_CHUNK_MAX_ASSEMBLED_BYTES} bytes).`,
    )
  }
  if (!RELAY_CHUNK_ID_RE.test(chunkId)) {
    throw new RelayCryptoError('INVALID_ENVELOPE', 'Invalid relay chunkId.')
  }
  const total = Math.ceil(bytes.length / RELAY_CHUNK_MAX_SLICE_BYTES)
  const frames: RelayChunkFrame[] = []
  for (let index = 0; index < total; index += 1) {
    const start = index * RELAY_CHUNK_MAX_SLICE_BYTES
    const end = Math.min(start + RELAY_CHUNK_MAX_SLICE_BYTES, bytes.length)
    frames.push({
      type: RELAY_CHUNK_TYPE,
      chunkId,
      index,
      total,
      data: base64UrlEncode(bytes.subarray(start, end)),
    })
  }
  return frames
}

interface PendingChunkGroup {
  readonly total: number
  readonly createdAt: number
  readonly parts: Map<number, Uint8Array>
  totalBytes: number
}

export type RelayChunkFeedResult =
  | null
  | { readonly complete: false }
  | { readonly complete: true; readonly payload: Record<string, unknown> }

/**
 * Stateful reassembler for `lotus_relay_chunk_v1` session frames.
 * Bounded by max concurrent groups, max total chunks, max assembled bytes, and TTL.
 */
export class RelayChunkAssembler {
  private readonly groups = new Map<string, PendingChunkGroup>()

  clear(): void {
    this.groups.clear()
  }

  feed(data: Record<string, unknown>, nowMs: number = Date.now()): RelayChunkFeedResult {
    if (data.type !== RELAY_CHUNK_TYPE) {
      return null
    }
    for (const [id, group] of this.groups.entries()) {
      if (nowMs - group.createdAt > RELAY_CHUNK_TTL_MS) {
        this.groups.delete(id)
      }
    }

    const chunkId = data.chunkId
    const index = data.index
    const total = data.total
    const encoded = data.data
    if (
      typeof chunkId !== 'string' ||
      !RELAY_CHUNK_ID_RE.test(chunkId) ||
      typeof total !== 'number' ||
      !Number.isInteger(total) ||
      total < 2 ||
      total > RELAY_CHUNK_MAX_TOTAL ||
      typeof index !== 'number' ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= total ||
      typeof encoded !== 'string' ||
      encoded.length === 0
    ) {
      return { complete: false }
    }

    let slice: Uint8Array
    try {
      slice = base64UrlDecode(encoded)
    } catch {
      return { complete: false }
    }
    if (slice.length === 0 || slice.length > RELAY_CHUNK_MAX_SLICE_BYTES) {
      return { complete: false }
    }

    let group = this.groups.get(chunkId)
    if (!group) {
      if (this.groups.size >= RELAY_CHUNK_MAX_PENDING_GROUPS) {
        const oldestKey = this.groups.keys().next().value
        if (oldestKey !== undefined) this.groups.delete(oldestKey)
      }
      group = { total, createdAt: nowMs, parts: new Map(), totalBytes: 0 }
      this.groups.set(chunkId, group)
    } else if (group.total !== total) {
      this.groups.delete(chunkId)
      return { complete: false }
    }

    if (!group.parts.has(index)) {
      if (group.totalBytes + slice.length > RELAY_CHUNK_MAX_ASSEMBLED_BYTES) {
        this.groups.delete(chunkId)
        return { complete: false }
      }
      group.parts.set(index, slice)
      group.totalBytes += slice.length
    }

    if (group.parts.size < group.total) {
      return { complete: false }
    }

    this.groups.delete(chunkId)
    const assembled = new Uint8Array(group.totalBytes)
    let offset = 0
    for (let i = 0; i < group.total; i += 1) {
      const part = group.parts.get(i)
      if (!part) return { complete: false }
      assembled.set(part, offset)
      offset += part.length
    }

    try {
      const parsed: unknown = JSON.parse(chunkTextDecoder.decode(assembled))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { complete: false }
      }
      return { complete: true, payload: parsed as Record<string, unknown> }
    } catch {
      return { complete: false }
    }
  }
}
