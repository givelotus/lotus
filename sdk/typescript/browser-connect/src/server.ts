// Server-side `browser-connect-auth/1` (`wallet_authenticate`) challenge
// issuance, verification, and optional QR callback+poll session store.
//
// Normative order:
// 1. Pre-parse and validate `input.result` ONCE (strict JSON, own-key allowlist,
//    aligned nonce regex, canonical origin & timestamp format).
// 2. Atomically consume the single-use challenge from `ChallengeStore` BEFORE
//    evaluating the BIP-340 Schnorr signature so replays, races, and oracle
//    retries against a single nonce are impossible.

import { sha256 } from '@noble/hashes/sha256.js'

import { verifyAuthSignature } from './identity.js'
import {
  AUTH_ACTIONS,
  AUTH_DEFAULT_TTL_MS,
  AUTH_MAX_LIFETIME_MS,
  AUTH_NONCE_RE,
  type AuthAction,
  BROWSER_CONNECT_AUTH_SCHEME,
  createLotusAuthUri,
  type CustomerInfoField,
  type CustomerInfoPayload,
  formatUtcTimestamp,
  normalizeOrigin,
  parseLotusAuthUri,
  parseTimestamp,
  validateChainAddresses,
  validateCustomerInfo,
  validateStatement,
} from './protocol.js'
import {
  assertExactObject,
  DEFAULT_MAX_JSON_BYTES,
  parseStrictJson,
  StrictJsonError,
} from './strict-json.js'

export { createLotusAuthUri, DEFAULT_MAX_JSON_BYTES, parseLotusAuthUri, parseStrictJson, StrictJsonError }

const utf8Encoder = new TextEncoder()

export interface AuthChallenge {
  readonly origin: string
  readonly nonce: string
  readonly issuedAt: string
  readonly expiresAt: string
  readonly action: AuthAction
  readonly statement?: string
}

export interface CreateAuthChallengeOptions {
  readonly origin: string
  readonly action?: AuthAction
  /** Lifetime in ms; default 5 minutes, at most 10 minutes. */
  readonly ttlMs?: number
  readonly statement?: string
  readonly now?: number
}

function randomBase64Url(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength)
  crypto.getRandomValues(bytes)
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i]! ^ b[i]!
  }
  return diff === 0
}

function hashSecret(secret: string): Uint8Array {
  return sha256(utf8Encoder.encode(secret))
}

/**
 * Issue a fresh single-use 256-bit challenge with canonical integer-second
 * RFC 3339 `Z` timestamps. Persist in `ChallengeStore` before sending.
 */
export function createAuthChallenge(options: CreateAuthChallengeOptions): AuthChallenge {
  const now = options.now ?? Date.now()
  const ttl = options.ttlMs ?? AUTH_DEFAULT_TTL_MS
  if (!Number.isInteger(ttl) || ttl <= 0 || ttl > AUTH_MAX_LIFETIME_MS) {
    throw new RangeError('ttlMs must be an integer between 1 ms and 10 minutes.')
  }
  const action = options.action ?? 'login'
  if (!(AUTH_ACTIONS as readonly string[]).includes(action)) {
    throw new RangeError(`Unsupported action: ${String(action)}`)
  }
  const statement =
    options.statement === undefined ? undefined : validateStatement(options.statement)

  const issuedMs = Math.floor(now / 1000) * 1000
  const ttlSeconds = Math.max(1, Math.ceil(ttl / 1000))
  const expiresMs = issuedMs + ttlSeconds * 1000
  if (expiresMs - issuedMs > AUTH_MAX_LIFETIME_MS) {
    throw new RangeError('ttlMs must not exceed 10 minutes.')
  }

  return Object.freeze({
    origin: normalizeOrigin(options.origin),
    nonce: randomBase64Url(32),
    issuedAt: formatUtcTimestamp(issuedMs),
    expiresAt: formatUtcTimestamp(expiresMs),
    action,
    ...(statement === undefined ? {} : { statement }),
  })
}

export interface ChallengeStore {
  put(key: string, challenge: AuthChallenge): void | Promise<void>
  take(key: string): AuthChallenge | undefined | Promise<AuthChallenge | undefined>
}

export class MemoryChallengeStore implements ChallengeStore {
  readonly #entries = new Map<string, AuthChallenge>()
  put(key: string, challenge: AuthChallenge): void {
    this.#prune()
    this.#entries.set(key, challenge)
  }
  take(key: string): AuthChallenge | undefined {
    this.#prune()
    const challenge = this.#entries.get(key)
    this.#entries.delete(key)
    return challenge
  }
  get size(): number {
    return this.#entries.size
  }
  #prune(): void {
    const now = Date.now()
    for (const [key, challenge] of this.#entries) {
      if (parseTimestamp(challenge.expiresAt) <= now) this.#entries.delete(key)
    }
  }
}

export type AuthFailureCode =
  | 'payload_invalid'
  | 'origin_mismatch'
  | 'challenge_unknown'
  | 'challenge_mismatch'
  | 'expired'
  | 'unauthenticated_link'
  | 'signature_invalid'
  | 'poll_unauthorized'

export class AuthVerificationError extends Error {
  readonly code: AuthFailureCode
  constructor(code: AuthFailureCode, message: string) {
    super(message)
    this.name = 'AuthVerificationError'
    this.code = code
  }
}

function fail(code: AuthFailureCode, message: string): never {
  throw new AuthVerificationError(code, message)
}

export interface VerifyAuthInput {
  /** Parsed object OR raw UTF-8 JSON (`string | Uint8Array`), validated via `parseStrictJson`. */
  readonly result: unknown
  /** Already atomically consumed from the server's store. */
  readonly challenge: AuthChallenge | undefined
  /** Relying party's own canonical origin from server configuration. */
  readonly origin: string
  /** Must be true when `action === 'link'` (spec §Authentication session lifecycle). */
  readonly authenticatedSession?: boolean
  readonly now?: number
  /** Max UTF-8 byte size when `result` is raw JSON (`string | Uint8Array`). Default 4096. */
  readonly maxBytes?: number
}

export interface VerifiedAuth {
  /** Canonical RP subject tuple `(origin, pubkey)`. */
  readonly subject: { readonly origin: string; readonly pubkey: string }
  readonly origin: string
  readonly pubkey: string
  readonly action: AuthAction
  readonly nonce: string
  readonly issuedAt: string
  readonly expiresAt: string
  /**
   * Optional UNAUTHENTICATED, wallet-supplied chain addresses (`caip2 -> address`).
   * Not covered by the 5-field BIP-340 challenge signature.
   */
  readonly chainAddresses?: Readonly<Record<string, string>>
  /**
   * Optional UNAUTHENTICATED, wallet-supplied customer profile metadata
   * (`CUSTOMER_INFO_FIELDS` allowlist). Not covered by the 5-field BIP-340 challenge signature.
   */
  readonly customerInfo?: Readonly<CustomerInfoPayload>
}

interface ParsedPayload {
  readonly pubkey: string
  readonly signature: string
  readonly origin: string
  readonly nonce: string
  readonly issuedAt: string
  readonly expiresAt: string
  readonly action: AuthAction
  readonly chainAddresses?: Readonly<Record<string, string>>
  readonly customerInfo?: Readonly<CustomerInfoPayload>
}

function parseResultPayload(
  input: unknown,
  maxBytes: number = DEFAULT_MAX_JSON_BYTES,
): ParsedPayload {
  let rawObj: unknown = input
  if (typeof input === 'string' || input instanceof Uint8Array) {
    try {
      rawObj = parseStrictJson(input, maxBytes)
    } catch (err) {
      fail('payload_invalid', err instanceof StrictJsonError ? err.message : 'Malformed JSON proof.')
    }
  }
  let rec: Record<string, unknown>
  try {
    rec = assertExactObject(
      rawObj,
      {
        required: ['scheme', 'pubkey', 'signature', 'origin', 'nonce', 'issuedAt', 'expiresAt'],
        optional: ['action', 'chainAddresses', 'customerInfo'],
      },
      'authResult',
    )
  } catch (err) {
    fail('payload_invalid', err instanceof Error ? err.message : 'Invalid sign-in proof.')
  }
  if (rec.scheme !== BROWSER_CONNECT_AUTH_SCHEME) {
    fail('payload_invalid', 'Unsupported authentication scheme.')
  }
  if (typeof rec.pubkey !== 'string' || !/^[0-9a-f]{64}$/.test(rec.pubkey)) {
    fail('payload_invalid', 'Invalid public key.')
  }
  if (typeof rec.signature !== 'string' || !/^[0-9a-f]{128}$/.test(rec.signature)) {
    fail('payload_invalid', 'Invalid signature encoding.')
  }
  if (typeof rec.nonce !== 'string' || !AUTH_NONCE_RE.test(rec.nonce)) {
    fail('payload_invalid', 'Invalid nonce.')
  }
  if (
    typeof rec.origin !== 'string' ||
    typeof rec.issuedAt !== 'string' ||
    typeof rec.expiresAt !== 'string'
  ) {
    fail('payload_invalid', 'Missing challenge fields.')
  }
  const action = rec.action === undefined ? 'login' : rec.action
  if (typeof action !== 'string' || !(AUTH_ACTIONS as readonly string[]).includes(action)) {
    fail('payload_invalid', 'Invalid action.')
  }
  let normalizedOrigin: string
  let issuedMs: number
  let expiresMs: number
  let chainAddresses: Readonly<Record<string, string>> | undefined
  let customerInfo: Readonly<CustomerInfoPayload> | undefined
  try {
    normalizedOrigin = normalizeOrigin(rec.origin)
    issuedMs = parseTimestamp(rec.issuedAt)
    expiresMs = parseTimestamp(rec.expiresAt)
    chainAddresses = validateChainAddresses(rec.chainAddresses)
    customerInfo = validateCustomerInfo(rec.customerInfo)
  } catch (err) {
    return fail(
      'payload_invalid',
      err instanceof Error ? err.message : 'Malformed challenge fields.',
    )
  }
  if (expiresMs <= issuedMs || expiresMs - issuedMs > AUTH_MAX_LIFETIME_MS) {
    fail('payload_invalid', 'Invalid challenge lifetime.')
  }
  return {
    pubkey: rec.pubkey,
    signature: rec.signature,
    origin: normalizedOrigin,
    nonce: rec.nonce,
    issuedAt: rec.issuedAt,
    expiresAt: rec.expiresAt,
    action: action as AuthAction,
    ...(chainAddresses === undefined ? {} : { chainAddresses }),
    ...(customerInfo === undefined ? {} : { customerInfo }),
  }
}

function verifyParsedAuth(
  payload: ParsedPayload,
  expectedOrigin: string,
  challenge: AuthChallenge | undefined,
  authenticatedSession: boolean | undefined,
  now: number,
): VerifiedAuth {
  if (payload.origin !== expectedOrigin) {
    fail('origin_mismatch', 'The sign-in proof was made for another website.')
  }
  if (challenge === undefined) {
    return fail('challenge_unknown', 'This sign-in request is unknown or was already used.')
  }
  if (
    challenge.origin !== expectedOrigin ||
    challenge.nonce !== payload.nonce ||
    challenge.issuedAt !== payload.issuedAt ||
    challenge.expiresAt !== payload.expiresAt ||
    challenge.action !== payload.action
  ) {
    fail('challenge_mismatch', 'The proof does not match the issued challenge.')
  }
  if (parseTimestamp(payload.expiresAt) <= now) {
    fail('expired', 'The sign-in request expired.')
  }
  if (payload.action === 'link' && !authenticatedSession) {
    fail('unauthenticated_link', 'Linking a wallet requires an active signed-in session.')
  }
  if (!verifyAuthSignature(payload)) {
    fail('signature_invalid', 'The sign-in signature did not verify.')
  }
  return Object.freeze({
    subject: Object.freeze({ origin: expectedOrigin, pubkey: payload.pubkey }),
    origin: expectedOrigin,
    pubkey: payload.pubkey,
    action: payload.action,
    nonce: payload.nonce,
    issuedAt: payload.issuedAt,
    expiresAt: payload.expiresAt,
    ...(payload.chainAddresses === undefined ? {} : { chainAddresses: payload.chainAddresses }),
    ...(payload.customerInfo === undefined ? {} : { customerInfo: payload.customerInfo }),
  })
}

/**
 * Verify a `wallet_authenticate` result against an already-consumed challenge.
 * Accepts either a parsed object or raw UTF-8 JSON (`string | Uint8Array`).
 */
export function verifyAuth(input: VerifyAuthInput): VerifiedAuth {
  const now = input.now ?? Date.now()
  const expectedOrigin = normalizeOrigin(input.origin)
  const payload = parseResultPayload(input.result, input.maxBytes)
  return verifyParsedAuth(payload, expectedOrigin, input.challenge, input.authenticatedSession, now)
}

/**
 * Pre-parse `input.result` ONCE (validating strict JSON and aligned `AUTH_NONCE_RE`),
 * atomically consume the challenge from `store` BEFORE evaluating the BIP-340
 * signature, and verify without re-parsing raw JSON.
 */
export async function verifyAuthWithStore(
  input: Omit<VerifyAuthInput, 'challenge'> & {
    readonly store: ChallengeStore
    readonly key: (nonce: string) => string
  },
): Promise<VerifiedAuth> {
  const now = input.now ?? Date.now()
  const expectedOrigin = normalizeOrigin(input.origin)
  const payload = parseResultPayload(input.result, input.maxBytes)
  if (payload.origin !== expectedOrigin) {
    fail('origin_mismatch', 'The sign-in proof was made for another website.')
  }
  const challenge = await input.store.take(input.key(payload.nonce))
  return verifyParsedAuth(payload, expectedOrigin, challenge, input.authenticatedSession, now)
}

// ---------------------------------------------------------------------------
// Optional QR callback + poll session helper (`QrSessionStore`, C4/C20)
// ---------------------------------------------------------------------------

export interface CreateQrSessionOptions extends CreateAuthChallengeOptions {
  /** Same-origin HTTPS callback URL where the mobile wallet POSTs the signed proof. */
  readonly callback: string
  readonly requestedChains?: readonly string[]
  readonly requestedFields?: readonly CustomerInfoField[]
  readonly requiredFields?: readonly CustomerInfoField[]
  /** Single-use completion token TTL after mobile callback succeeds (default 60s, max 5m). */
  readonly completionTtlMs?: number
}

export interface QrSessionStartResult {
  /** Non-secret polling identifier for the initiating browser tab. */
  readonly sessionId: string
  /**
   * Server-generated initiating-browser secret (store in desktop-only `HttpOnly`
   * pending-session cookie or initiating tab memory; NEVER encode into `lotus-auth://`).
   */
  readonly pollToken: string
  readonly challenge: AuthChallenge
  /** `lotus-auth://auth/v1?...` URI for QR / deep-link display (never contains `pollToken`). */
  readonly uri: string
}

export type QrSessionStatus =
  | { readonly status: 'pending' }
  | { readonly status: 'completed'; readonly completionToken: string }
  | { readonly status: 'expired' }

export interface QrSessionStore {
  createSession(options: CreateQrSessionOptions): QrSessionStartResult | Promise<QrSessionStartResult>
  /**
   * Called by the RP's `POST callback` endpoint (authenticated solely via
   * single-use `nonce` + BIP-340 proof; no desktop cookie or `pollToken` required).
   */
  completeFromCallback(input: {
    readonly result: unknown
    readonly origin: string
    readonly authenticatedSession?: boolean
    readonly now?: number
    readonly maxBytes?: number
  }): Promise<VerifiedAuth>
  /**
   * Called by the initiating desktop browser's `GET poll` endpoint.
   * Requires the desktop-private `pollToken` (never placed in `lotus-auth://`).
   */
  poll(input: {
    readonly sessionId: string
    readonly pollToken: string
    readonly now?: number
  }): QrSessionStatus | Promise<QrSessionStatus>
  /**
   * Atomically redeem the single-use `completionToken` together with the
   * initiating browser's `pollToken` to obtain the `VerifiedAuth` and mint the
   * desktop RP's `HttpOnly` session cookie.
   */
  redeem(input: {
    readonly sessionId: string
    readonly pollToken: string
    readonly completionToken: string
    readonly now?: number
  }): VerifiedAuth | Promise<VerifiedAuth>
}

interface QrSessionRecord {
  readonly sessionId: string
  readonly pollTokenHash: Uint8Array
  readonly challengeExpiresMs: number
  readonly completionTtlMs: number
  challenge?: AuthChallenge
  completionToken?: string
  completionTokenHash?: Uint8Array
  completionExpiresMs?: number
  verified?: VerifiedAuth
}

const DEFAULT_COMPLETION_TTL_MS = 60_000
const MAX_COMPLETION_TTL_MS = 5 * 60_000

/**
 * In-memory `QrSessionStore` implementing C4/C20 shoulder-surfing protection:
 * - `lotus-auth://` QR URI carries only the standard challenge + callback (never `pollToken`).
 * - `POST callback` is cookie-free and authenticates solely via `nonce` + BIP-340 proof.
 * - `GET poll` and `redeem` require the initiating browser's server-generated `pollToken`.
 */
export class MemoryQrSessionStore implements QrSessionStore {
  readonly #bySessionId = new Map<string, QrSessionRecord>()
  readonly #byNonce = new Map<string, QrSessionRecord>()

  createSession(options: CreateQrSessionOptions): QrSessionStartResult {
    const now = options.now ?? Date.now()
    this.#prune(now)
    const completionTtlMs = options.completionTtlMs ?? DEFAULT_COMPLETION_TTL_MS
    if (!Number.isInteger(completionTtlMs) || completionTtlMs <= 0 || completionTtlMs > MAX_COMPLETION_TTL_MS) {
      throw new RangeError('completionTtlMs must be an integer between 1 ms and 5 minutes.')
    }
    const challenge = createAuthChallenge(options)
    const uri = createLotusAuthUri({
      origin: challenge.origin,
      nonce: challenge.nonce,
      issuedAt: challenge.issuedAt,
      expiresAt: challenge.expiresAt,
      action: challenge.action,
      callback: options.callback,
      ...(challenge.statement === undefined ? {} : { statement: challenge.statement }),
      ...(options.requestedChains === undefined ? {} : { requestedChains: options.requestedChains }),
      ...(options.requestedFields === undefined ? {} : { requestedFields: options.requestedFields }),
      ...(options.requiredFields === undefined ? {} : { requiredFields: options.requiredFields }),
    })
    const sessionId = randomBase64Url(24)
    const pollToken = randomBase64Url(32)
    const record: QrSessionRecord = {
      sessionId,
      pollTokenHash: hashSecret(pollToken),
      challengeExpiresMs: parseTimestamp(challenge.expiresAt),
      completionTtlMs,
      challenge,
    }
    this.#bySessionId.set(sessionId, record)
    this.#byNonce.set(challenge.nonce, record)
    return Object.freeze({ sessionId, pollToken, challenge, uri })
  }

  async completeFromCallback(input: {
    readonly result: unknown
    readonly origin: string
    readonly authenticatedSession?: boolean
    readonly now?: number
    readonly maxBytes?: number
  }): Promise<VerifiedAuth> {
    const now = input.now ?? Date.now()
    this.#prune(now)
    const expectedOrigin = normalizeOrigin(input.origin)
    const payload = parseResultPayload(input.result, input.maxBytes)
    if (payload.origin !== expectedOrigin) {
      fail('origin_mismatch', 'The sign-in proof was made for another website.')
    }
    // Atomically consume the pending challenge by nonce BEFORE BIP-340 check.
    const record = this.#byNonce.get(payload.nonce)
    this.#byNonce.delete(payload.nonce)
    const challenge = record?.challenge
    if (record) {
      record.challenge = undefined
    }
    try {
      const verified = verifyParsedAuth(
        payload,
        expectedOrigin,
        challenge,
        input.authenticatedSession,
        now,
      )
      if (!record) {
        return fail('challenge_unknown', 'This sign-in request is unknown or was already used.')
      }
      const completionToken = randomBase64Url(32)
      record.completionToken = completionToken
      record.completionTokenHash = hashSecret(completionToken)
      record.completionExpiresMs = now + record.completionTtlMs
      record.verified = verified
      return verified
    } catch (error) {
      if (record) {
        this.#bySessionId.delete(record.sessionId)
      }
      throw error
    }
  }

  poll(input: {
    readonly sessionId: string
    readonly pollToken: string
    readonly now?: number
  }): QrSessionStatus {
    const now = input.now ?? Date.now()
    this.#prune(now)
    if (typeof input.sessionId !== 'string' || typeof input.pollToken !== 'string' || input.pollToken.length === 0) {
      fail('poll_unauthorized', 'Missing QR session credentials.')
    }
    const record = this.#bySessionId.get(input.sessionId)
    if (!record) {
      return Object.freeze({ status: 'expired' as const })
    }
    if (!constantTimeEqual(hashSecret(input.pollToken), record.pollTokenHash)) {
      fail('poll_unauthorized', 'Invalid QR session poll token.')
    }
    if (record.completionToken && record.verified && record.completionExpiresMs !== undefined) {
      if (record.completionExpiresMs <= now) {
        this.#bySessionId.delete(record.sessionId)
        return Object.freeze({ status: 'expired' as const })
      }
      return Object.freeze({ status: 'completed' as const, completionToken: record.completionToken })
    }
    if (record.challengeExpiresMs <= now || !record.challenge) {
      this.#bySessionId.delete(record.sessionId)
      return Object.freeze({ status: 'expired' as const })
    }
    return Object.freeze({ status: 'pending' as const })
  }

  redeem(input: {
    readonly sessionId: string
    readonly pollToken: string
    readonly completionToken: string
    readonly now?: number
  }): VerifiedAuth {
    const now = input.now ?? Date.now()
    this.#prune(now)
    if (
      typeof input.sessionId !== 'string' ||
      typeof input.pollToken !== 'string' ||
      typeof input.completionToken !== 'string' ||
      input.pollToken.length === 0 ||
      input.completionToken.length === 0
    ) {
      fail('poll_unauthorized', 'Missing QR completion credentials.')
    }
    const record = this.#bySessionId.get(input.sessionId)
    if (!record) {
      return fail('challenge_unknown', 'QR session is unknown, expired, or already redeemed.')
    }
    if (!constantTimeEqual(hashSecret(input.pollToken), record.pollTokenHash)) {
      fail('poll_unauthorized', 'Invalid QR session poll token.')
    }
    if (!record.completionTokenHash || !record.verified || record.completionExpiresMs === undefined) {
      return fail('challenge_unknown', 'QR session has not completed.')
    }
    if (record.completionExpiresMs <= now) {
      this.#bySessionId.delete(record.sessionId)
      return fail('expired', 'QR session completion token expired.')
    }
    if (!constantTimeEqual(hashSecret(input.completionToken), record.completionTokenHash)) {
      fail('poll_unauthorized', 'Invalid QR completion token.')
    }
    // Single-use atomic consumption on redemption.
    this.#bySessionId.delete(record.sessionId)
    return record.verified
  }

  get size(): number {
    return this.#bySessionId.size
  }

  #prune(now: number): void {
    for (const [id, record] of this.#bySessionId) {
      const deadline =
        record.completionExpiresMs !== undefined
          ? record.completionExpiresMs
          : record.challengeExpiresMs
      if (deadline <= now) {
        this.#bySessionId.delete(id)
        if (record.challenge) {
          this.#byNonce.delete(record.challenge.nonce)
        }
      }
    }
  }
}
