// Server-side `browser-connect-auth/1` (`wallet_authenticate`) challenge
// issuance and verification (docs/lotus/browser-connect.md:686-722).
//
// Normative order: atomically consume the single-use challenge BEFORE
// evaluating the BIP-340 Schnorr signature so replays, races, and oracle
// retries against a single nonce are impossible.

import { verifyAuthSignature } from './identity.ts'
import {
  AUTH_ACTIONS,
  AUTH_DEFAULT_TTL_MS,
  AUTH_MAX_LIFETIME_MS,
  AUTH_STATEMENT_MAX_LENGTH,
  type AuthAction,
  BROWSER_CONNECT_AUTH_SCHEME,
  normalizeOrigin,
  parseTimestamp,
} from './protocol.ts'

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

function randomNonce(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** Issue a fresh single-use 256-bit challenge. Persist in `ChallengeStore` before sending. */
export function createAuthChallenge(options: CreateAuthChallengeOptions): AuthChallenge {
  const now = options.now ?? Date.now()
  const ttl = options.ttlMs ?? AUTH_DEFAULT_TTL_MS
  if (!Number.isInteger(ttl) || ttl <= 0 || ttl > AUTH_MAX_LIFETIME_MS)
    throw new RangeError('ttlMs must be between 1 ms and 10 minutes')
  const action = options.action ?? 'login'
  if (!(AUTH_ACTIONS as readonly string[]).includes(action))
    throw new RangeError(`Unsupported action: ${String(action)}`)
  if (
    options.statement !== undefined &&
    (typeof options.statement !== 'string' ||
      options.statement.length === 0 ||
      options.statement.length > AUTH_STATEMENT_MAX_LENGTH)
  ) {
    throw new RangeError('Invalid statement')
  }
  return Object.freeze({
    origin: normalizeOrigin(options.origin),
    nonce: randomNonce(),
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttl).toISOString(),
    action,
    ...(options.statement === undefined ? {} : { statement: options.statement }),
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
    for (const [key, challenge] of this.#entries)
      if (parseTimestamp(challenge.expiresAt) <= now) this.#entries.delete(key)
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

export class AuthVerificationError extends Error {
  readonly code: AuthFailureCode
  constructor(code: AuthFailureCode, message: string) {
    super(message)
    this.name = 'AuthVerificationError'
    this.code = code
  }
}

const fail = (code: AuthFailureCode, message: string): never => {
  throw new AuthVerificationError(code, message)
}

export interface VerifyAuthInput {
  readonly result: unknown
  /** Already atomically consumed from the server's store. */
  readonly challenge: AuthChallenge | undefined
  /** Relying party's own canonical origin from server configuration. */
  readonly origin: string
  /** Must be true when `action === 'link'` (spec §Authentication session lifecycle). */
  readonly authenticatedSession?: boolean
  readonly now?: number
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
}

interface ParsedPayload {
  readonly pubkey: string
  readonly signature: string
  readonly origin: string
  readonly nonce: string
  readonly issuedAt: string
  readonly expiresAt: string
  readonly action: AuthAction
}

function parseResultPayload(input: unknown): ParsedPayload {
  if (typeof input !== 'object' || input === null || Array.isArray(input))
    fail('payload_invalid', 'Missing sign-in proof.')
  const rec = input as Record<string, unknown>
  if (rec.scheme !== BROWSER_CONNECT_AUTH_SCHEME)
    fail('payload_invalid', 'Unsupported authentication scheme.')
  if (typeof rec.pubkey !== 'string' || !/^[0-9a-f]{64}$/.test(rec.pubkey))
    fail('payload_invalid', 'Invalid public key.')
  if (typeof rec.signature !== 'string' || !/^[0-9a-f]{128}$/.test(rec.signature))
    fail('payload_invalid', 'Invalid signature encoding.')
  if (typeof rec.nonce !== 'string' || rec.nonce.length < 16 || rec.nonce.length > 256)
    fail('payload_invalid', 'Invalid nonce.')
  if (typeof rec.origin !== 'string' || typeof rec.issuedAt !== 'string' || typeof rec.expiresAt !== 'string')
    fail('payload_invalid', 'Missing challenge fields.')
  const action = rec.action ?? 'login'
  if (typeof action !== 'string' || !(AUTH_ACTIONS as readonly string[]).includes(action))
    fail('payload_invalid', 'Invalid action.')
  let normalizedOrigin: string
  try {
    normalizedOrigin = normalizeOrigin(rec.origin)
    parseTimestamp(rec.issuedAt)
    parseTimestamp(rec.expiresAt)
  } catch {
    return fail('payload_invalid', 'Malformed challenge fields.')
  }
  return {
    pubkey: rec.pubkey as string,
    signature: rec.signature as string,
    origin: normalizedOrigin,
    nonce: rec.nonce as string,
    issuedAt: rec.issuedAt as string,
    expiresAt: rec.expiresAt as string,
    action: action as AuthAction,
  }
}

/**
 * Verify a `wallet_authenticate` result against an already-consumed challenge.
 * Enforces origin, challenge equality, expiry, `link` session requirement,
 * and BIP-340 Schnorr signature verification.
 */
export function verifyAuth(input: VerifyAuthInput): VerifiedAuth {
  const now = input.now ?? Date.now()
  const expectedOrigin = normalizeOrigin(input.origin)
  const payload = parseResultPayload(input.result)
  if (payload.origin !== expectedOrigin)
    fail('origin_mismatch', 'The sign-in proof was made for another website.')
  const challenge = input.challenge
  if (challenge === undefined)
    return fail('challenge_unknown', 'This sign-in request is unknown or was already used.')
  if (
    challenge.origin !== expectedOrigin ||
    challenge.nonce !== payload.nonce ||
    challenge.issuedAt !== payload.issuedAt ||
    challenge.expiresAt !== payload.expiresAt ||
    challenge.action !== payload.action
  ) {
    fail('challenge_mismatch', 'The proof does not match the issued challenge.')
  }
  if (parseTimestamp(payload.expiresAt) <= now)
    fail('expired', 'The sign-in request expired.')
  if (payload.action === 'link' && !input.authenticatedSession)
    fail('unauthenticated_link', 'Linking a wallet requires an active signed-in session.')
  if (!verifyAuthSignature(payload))
    fail('signature_invalid', 'The sign-in signature did not verify.')
  return Object.freeze({
    subject: Object.freeze({ origin: expectedOrigin, pubkey: payload.pubkey }),
    origin: expectedOrigin,
    pubkey: payload.pubkey,
    action: payload.action,
    nonce: payload.nonce,
    issuedAt: payload.issuedAt,
    expiresAt: payload.expiresAt,
  })
}

/**
 * Atomically consume the challenge from `store` BEFORE evaluating the BIP-340
 * signature (per `docs/lotus/browser-connect.md:697-701`).
 */
export async function verifyAuthWithStore(
  input: Omit<VerifyAuthInput, 'challenge'> & {
    readonly store: ChallengeStore
    readonly key: (nonce: string) => string
  },
): Promise<VerifiedAuth> {
  const payload = parseResultPayload(input.result)
  const expectedOrigin = normalizeOrigin(input.origin)
  if (payload.origin !== expectedOrigin)
    fail('origin_mismatch', 'The sign-in proof was made for another website.')
  const challenge = await input.store.take(input.key(payload.nonce))
  return verifyAuth({ ...input, challenge })
}
