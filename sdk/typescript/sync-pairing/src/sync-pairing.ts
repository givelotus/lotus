import { gcm } from '@noble/ciphers/aes.js'
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha512 } from '@noble/hashes/sha512.js'
import {
  bytesToHex,
  concatBytes,
  hexToBytes,
  randomBytes,
  utf8ToBytes,
} from '@noble/hashes/utils.js'
import {
  bytesEqual,
  calculateGenerator,
  confirmationTag,
  deriveIsk,
  lvCat,
  sampleScalar,
  scalarMult,
  scalarMultVfy,
} from './cpace.ts'
import { isWalletStateBundleFramed } from './wallet-state-bundle.ts'

/**
 * PIN-authenticated encrypted bundle transfer for cross-device Lotus / Vase
 * pairing. The side holding the account (the sender) shows a random 6-digit
 * PIN; the other side (the receiver) enters it or scans a pairing QR URI.
 * Both sides run CPace (CPACE-RISTR255-SHA512) with the PIN as the password,
 * so a passive observer learns nothing to test PINs offline. The sender
 * encrypts the bundle with AES-256-GCM (or XChaCha20-Poly1305) ONLY after the
 * receiver proves it derived the same key; a wrong PIN receives no ciphertext.
 *
 * Application domain separation (`appDomain`, e.g. `"vase-pair/v1"`) is
 * mandatory and NEVER defaults to a shared cross-app value. `appDomain` is
 * bound into:
 *   1. CPace channel identifier `CI` and role associated data (`ADa`, `ADb`)
 *   2. HKDF-SHA512 salt (`${appDomain}|` || sid) and info (`${appDomain}|bundle`)
 *   3. AEAD associated data (`${appDomain}|` || sid || Ya || Yb)
 *
 *   receiver -> sender  pair-hello
 *   sender   -> receiver  { sid, Ya }                    (fresh sid and ya)
 *   receiver -> sender  pair-confirm { sid, Yb, Tb }
 *   sender   -> receiver  { Ta, nonce, ciphertext }      (only when Tb checks)
 *
 * Each wrong PIN rotates the sender's PIN, limiting an attacker to one online
 * guess per PIN, and the session terminates after SYNC_PAIRING_MAX_FAILURES.
 *
 * Keep SyncSenderState in volatile memory only (never in persistent storage).
 */

export const SYNC_PAIRING_TTL_MS = 2 * 60_000
export const SYNC_PAIRING_MAX_FAILURES = 3
export const SYNC_PIN_DIGITS = 6
export const DEFAULT_PAIRING_CIPHER: SyncPairingCipher = 'aes-256-gcm'

export type SyncPairingCipher = 'aes-256-gcm' | 'xchacha20-poly1305'

const SID_BYTES = 16
const POINT_BYTES = 32
const TAG_BYTES = 64
const AES_GCM_NONCE_BYTES = 12
const XCHACHA_NONCE_BYTES = 24

/**
 * Validates a mandatory application domain separator (e.g. `"vase-pair/v1"`).
 * Throws if empty or containing whitespace/control characters.
 */
export function requireAppDomain(appDomain: string): string {
  if (typeof appDomain !== 'string') {
    throw new Error('appDomain is required for pairing domain separation')
  }
  const trimmed = appDomain.trim()
  if (!trimmed || trimmed.length > 128 || /[\s|]/.test(trimmed)) {
    throw new Error(
      'Invalid appDomain: must be a non-empty string (<=128 chars) without whitespace or "|"',
    )
  }
  return trimmed
}

function domainContext(appDomain: string) {
  const domain = requireAppDomain(appDomain)
  return {
    domain,
    ci: lvCat(
      utf8ToBytes(domain),
      utf8ToBytes('A_sender'),
      utf8ToBytes('B_receiver'),
    ),
    adSender: utf8ToBytes(`${domain}:sender`),
    adReceiver: utf8ToBytes(`${domain}:receiver`),
    saltPrefix: utf8ToBytes(`${domain}|`),
    bundleInfo: utf8ToBytes(`${domain}|bundle`),
  }
}

/** Derives the 32-byte AEAD bundle key bound to `appDomain` in both HKDF salt and info. */
export function deriveBundleKey(
  appDomain: string,
  sid: Uint8Array,
  isk: Uint8Array,
): Uint8Array {
  const ctx = domainContext(appDomain)
  return hkdf(
    sha512,
    isk,
    concatBytes(ctx.saltPrefix, sid),
    ctx.bundleInfo,
    32,
  )
}

/** Builds the AEAD associated data (`${appDomain}|` || sid || Ya || Yb). */
export function buildBundleAad(
  appDomain: string,
  sid: Uint8Array,
  Ya: Uint8Array,
  Yb: Uint8Array,
): Uint8Array {
  const ctx = domainContext(appDomain)
  return concatBytes(ctx.saltPrefix, sid, Ya, Yb)
}

function nonceLengthFor(cipher: SyncPairingCipher): number {
  return cipher === 'xchacha20-poly1305'
    ? XCHACHA_NONCE_BYTES
    : AES_GCM_NONCE_BYTES
}

function encryptBundle(
  cipher: SyncPairingCipher,
  key: Uint8Array,
  nonce: Uint8Array,
  aad: Uint8Array,
  plaintext: Uint8Array,
): Uint8Array {
  return cipher === 'xchacha20-poly1305'
    ? xchacha20poly1305(key, nonce, aad).encrypt(plaintext)
    : gcm(key, nonce, aad).encrypt(plaintext)
}

function decryptBundle(
  cipher: SyncPairingCipher,
  key: Uint8Array,
  nonce: Uint8Array,
  aad: Uint8Array,
  ciphertext: Uint8Array,
): Uint8Array {
  return cipher === 'xchacha20-poly1305'
    ? xchacha20poly1305(key, nonce, aad).decrypt(ciphertext)
    : gcm(key, nonce, aad).decrypt(ciphertext)
}

export type SyncPairingFailure =
  | 'pin-mismatch'
  | 'expired'
  | 'no-sender'
  | 'stale'
  | 'failed'
  /** Receiver only: this side already has an account, so it takes none. */
  | 'has-account'

export type SyncHelloReply =
  | { ok: true; sid: string; Ya: string }
  | { ok: false; reason: SyncPairingFailure }

export interface SyncConfirmRequest {
  sid: string
  Yb: string
  Tb: string
}

export type SyncConfirmReply =
  | { ok: true; Ta: string; nonce: string; ciphertext: string }
  | { ok: false; reason: SyncPairingFailure }

export type SyncPairingBundlePayload = Record<string, unknown> | Uint8Array

export interface SyncSenderState {
  pin: string
  bundle: SyncPairingBundlePayload
  createdAt: number
  failures: number
  /** Mandatory application domain separator (e.g. `"vase-pair/v1"`). */
  appDomain: string
  cipher: SyncPairingCipher
  /** The pending exchange: the latest hello's sid and ephemeral scalar. */
  attempt: { sid: string; ya: string; Ya: string } | null
}

/** What happened to the sender on a confirm, for its UI. */
export type SyncSenderOutcome =
  | 'sent'
  | 'new-pin'
  | 'ended'
  | 'expired'
  | 'stale'

export interface CreateSyncSenderOptions {
  /** Mandatory application domain separator (e.g. `"vase-pair/v1"`). */
  appDomain: string
  now?: number
  pin?: string
  cipher?: SyncPairingCipher
}

export interface SyncPairingCryptoOptions {
  /** Mandatory application domain separator (e.g. `"vase-pair/v1"`). */
  appDomain: string
  cipher?: SyncPairingCipher
}

export interface SyncReceiverPending {
  sid: Uint8Array
  Ya: Uint8Array
  Yb: Uint8Array
  isk: Uint8Array
  appDomain: string
  cipher: SyncPairingCipher
}

/** A uniform 6-digit PIN from crypto.getRandomValues (rejection sampling, no modulo bias). */
export function generateSyncPin(): string {
  const range = 10 ** SYNC_PIN_DIGITS
  const limit = Math.floor(0x1_0000_0000 / range) * range
  const word = new Uint32Array(1)
  for (;;) {
    globalThis.crypto.getRandomValues(word)
    if (word[0]! < limit) {
      return String(word[0]! % range).padStart(SYNC_PIN_DIGITS, '0')
    }
  }
}

/** Digits only, exactly SYNC_PIN_DIGITS of them, or null. */
export function normalizeSyncPin(raw: string): string | null {
  const digits = String(raw ?? '').replace(/\s+/g, '')
  return new RegExp(`^\\d{${SYNC_PIN_DIGITS}}$`).test(digits) ? digits : null
}

/** Formats a 6-digit PIN as `123 456` for human verification. */
export function formatDisplayPin(pin: string): string {
  const normalized = normalizeSyncPin(pin)
  if (!normalized) return pin
  return `${normalized.slice(0, 3)} ${normalized.slice(3)}`
}

export function createSyncSender(
  bundle: SyncPairingBundlePayload,
  options: CreateSyncSenderOptions,
): SyncSenderState {
  const appDomain = requireAppDomain(options.appDomain)
  const normalizedPin =
    options.pin !== undefined ? normalizeSyncPin(options.pin) : null
  return {
    pin: normalizedPin ?? generateSyncPin(),
    bundle,
    createdAt: options.now ?? Date.now(),
    failures: 0,
    appDomain,
    cipher: options.cipher ?? DEFAULT_PAIRING_CIPHER,
    attempt: null,
  }
}

export function syncSenderExpired(
  state: SyncSenderState,
  now = Date.now(),
): boolean {
  return now - state.createdAt > SYNC_PAIRING_TTL_MS
}

function generator(pin: string, ci: Uint8Array, sid: Uint8Array) {
  return calculateGenerator(utf8ToBytes(pin), ci, sid)
}

function hexBytes(value: unknown, length: number): Uint8Array | null {
  if (typeof value !== 'string' || value.length !== length * 2) return null
  try {
    return hexToBytes(value)
  } catch {
    return null
  }
}

/** Starts an exchange: a fresh sid and ephemeral scalar for this attempt. */
export function syncSenderHello(
  state: SyncSenderState,
  now = Date.now(),
): { state: SyncSenderState | null; reply: SyncHelloReply } {
  if (syncSenderExpired(state, now)) {
    return { state: null, reply: { ok: false, reason: 'expired' } }
  }
  const ctx = domainContext(state.appDomain)
  const sid = randomBytes(SID_BYTES)
  const ya = sampleScalar()
  const Ya = scalarMult(ya, generator(state.pin, ctx.ci, sid))
  const attempt = {
    sid: bytesToHex(sid),
    ya: bytesToHex(ya),
    Ya: bytesToHex(Ya),
  }
  return {
    state: { ...state, attempt },
    reply: { ok: true, sid: attempt.sid, Ya: attempt.Ya },
  }
}

/**
 * Checks the receiver's key confirmation. Only when it holds does the sender
 * encrypt the bundle; the session then ends (the bundle goes out once).
 */
export function syncSenderConfirm(
  state: SyncSenderState,
  request: unknown,
  now = Date.now(),
): {
  state: SyncSenderState | null
  reply: SyncConfirmReply
  outcome: SyncSenderOutcome
} {
  if (syncSenderExpired(state, now)) {
    return {
      state: null,
      reply: { ok: false, reason: 'expired' },
      outcome: 'expired',
    }
  }
  const req = (request ?? {}) as Partial<SyncConfirmRequest>
  const attempt = state.attempt
  if (!attempt || req.sid !== attempt.sid) {
    return { state, reply: { ok: false, reason: 'stale' }, outcome: 'stale' }
  }

  const ctx = domainContext(state.appDomain)
  const sid = hexToBytes(attempt.sid)
  const Ya = hexToBytes(attempt.Ya)
  const Yb = hexBytes(req.Yb, POINT_BYTES)
  const Tb = hexBytes(req.Tb, TAG_BYTES)
  const K = Yb ? scalarMultVfy(hexToBytes(attempt.ya), Yb) : null
  const isk =
    K && Yb ? deriveIsk(sid, K, Ya, ctx.adSender, Yb, ctx.adReceiver) : null
  const confirmed =
    isk &&
    Yb &&
    Tb &&
    bytesEqual(Tb, confirmationTag(sid, isk, Yb, ctx.adReceiver))

  if (!confirmed || !isk || !Yb) {
    const failures = state.failures + 1
    const ended = failures >= SYNC_PAIRING_MAX_FAILURES
    return {
      state: ended
        ? null
        : { ...state, pin: generateSyncPin(), failures, attempt: null },
      reply: { ok: false, reason: 'pin-mismatch' },
      outcome: ended ? 'ended' : 'new-pin',
    }
  }

  const nonce = randomBytes(nonceLengthFor(state.cipher))
  const plaintext =
    state.bundle instanceof Uint8Array
      ? state.bundle
      : utf8ToBytes(JSON.stringify(state.bundle))
  const ciphertext = encryptBundle(
    state.cipher,
    deriveBundleKey(ctx.domain, sid, isk),
    nonce,
    buildBundleAad(ctx.domain, sid, Ya, Yb),
    plaintext,
  )
  return {
    state: null,
    reply: {
      ok: true,
      Ta: bytesToHex(confirmationTag(sid, isk, Ya, ctx.adSender)),
      nonce: bytesToHex(nonce),
      ciphertext: bytesToHex(ciphertext),
    },
    outcome: 'sent',
  }
}

export type SyncPairingSend = (
  type: 'pair-hello' | 'pair-confirm',
  payload?: SyncConfirmRequest,
) => Promise<unknown>

export type SyncReceiveResult =
  | { ok: true; bundle: SyncPairingBundlePayload }
  | { ok: false; reason: SyncPairingFailure }

function failureOf(reply: unknown): SyncPairingFailure {
  const reason = (reply as { reason?: unknown } | null)?.reason
  return reason === 'pin-mismatch' ||
    reason === 'expired' ||
    reason === 'no-sender' ||
    reason === 'stale'
    ? reason
    : 'failed'
}

/**
 * Pure receiver step 1: given the sender's `pair-hello` reply, the 6-digit
 * PIN, and mandatory `appDomain`, derives the ephemeral key share `Yb`,
 * shared session key `ISK`, and receiver confirmation tag `Tb`.
 */
export function syncReceiverCreateConfirm(
  pin: string,
  hello: SyncHelloReply | null | undefined,
  options: SyncPairingCryptoOptions,
):
  | { ok: true; request: SyncConfirmRequest; pending: SyncReceiverPending }
  | { ok: false; reason: SyncPairingFailure } {
  const appDomain = requireAppDomain(options.appDomain)
  if (!hello || hello.ok !== true) {
    return { ok: false, reason: failureOf(hello) }
  }
  const normalizedPin = normalizeSyncPin(pin)
  if (!normalizedPin) return { ok: false, reason: 'failed' }

  const sid = hexBytes(hello.sid, SID_BYTES)
  const Ya = hexBytes(hello.Ya, POINT_BYTES)
  if (!sid || !Ya) return { ok: false, reason: 'failed' }

  const cipher = options.cipher ?? DEFAULT_PAIRING_CIPHER
  const ctx = domainContext(appDomain)

  const yb = sampleScalar()
  const Yb = scalarMult(yb, generator(normalizedPin, ctx.ci, sid))
  const K = scalarMultVfy(yb, Ya)
  if (!K) return { ok: false, reason: 'failed' }

  const isk = deriveIsk(sid, K, Ya, ctx.adSender, Yb, ctx.adReceiver)
  const Tb = confirmationTag(sid, isk, Yb, ctx.adReceiver)

  return {
    ok: true,
    request: {
      sid: bytesToHex(sid),
      Yb: bytesToHex(Yb),
      Tb: bytesToHex(Tb),
    },
    pending: { sid, Ya, Yb, isk, appDomain, cipher },
  }
}

/**
 * Pure receiver step 2: verifies the sender's confirmation tag `Ta` and
 * decrypts the AEAD-protected JSON bundle bound to `pending.appDomain`.
 */
export function syncReceiverDecrypt(
  pending: SyncReceiverPending,
  reply: SyncConfirmReply | null | undefined,
): SyncReceiveResult {
  if (!reply || reply.ok !== true) {
    return { ok: false, reason: failureOf(reply) }
  }
  const ctx = domainContext(pending.appDomain)
  const Ta = hexBytes(reply.Ta, TAG_BYTES)
  const nonce = hexBytes(reply.nonce, nonceLengthFor(pending.cipher))
  if (
    !Ta ||
    !nonce ||
    typeof reply.ciphertext !== 'string' ||
    !bytesEqual(
      Ta,
      confirmationTag(pending.sid, pending.isk, pending.Ya, ctx.adSender),
    )
  ) {
    return { ok: false, reason: 'failed' }
  }
  try {
    const plaintext = decryptBundle(
      pending.cipher,
      deriveBundleKey(ctx.domain, pending.sid, pending.isk),
      nonce,
      buildBundleAad(ctx.domain, pending.sid, pending.Ya, pending.Yb),
      hexToBytes(reply.ciphertext),
    )
    if (isWalletStateBundleFramed(plaintext)) {
      return { ok: true, bundle: plaintext }
    }
    const bundle: unknown = JSON.parse(new TextDecoder().decode(plaintext))
    if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) {
      return { ok: false, reason: 'failed' }
    }
    return { ok: true, bundle: bundle as Record<string, unknown> }
  } catch {
    return { ok: false, reason: 'failed' }
  }
}

/** The receiver side: runs the exchange with `pin` and returns the decrypted bundle. */
export async function receiveSyncBundle(
  pin: string,
  send: SyncPairingSend,
  options: SyncPairingCryptoOptions,
): Promise<SyncReceiveResult> {
  // Fail fast if appDomain is missing/invalid before touching the transport.
  requireAppDomain(options.appDomain)
  const hello = (await send('pair-hello')) as SyncHelloReply | null
  const step1 = syncReceiverCreateConfirm(pin, hello, options)
  if (!step1.ok) return step1

  const reply = (await send(
    'pair-confirm',
    step1.request,
  )) as SyncConfirmReply | null
  return syncReceiverDecrypt(step1.pending, reply)
}
