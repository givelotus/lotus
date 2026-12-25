import { schnorr } from '@noble/curves/secp256k1.js'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'

import { buildAuthChallenge, normalizeAuthOrigin, validateAuthNonce } from './challenge.js'
import {
  BROWSER_CONNECT_AUTH_TAG,
  type CustomerInfoPayload,
  parseTimestamp,
  taggedHash,
  validateChainAddresses,
  validateCustomerInfo,
} from './protocol.js'
import {
  ALLOWED_AUTH_ACTIONS,
  type AuthChallengeParams,
  type WalletAuthenticateAction,
  type WalletAuthenticateResponse,
  type WalletAuthenticateResult,
} from './types.js'

export {
  ALLOWED_AUTH_ACTIONS,
  BROWSER_CONNECT_AUTH_TAG,
  buildAuthChallenge,
  normalizeAuthOrigin,
  taggedHash,
  validateAuthNonce,
}
export type {
  AuthChallengeParams,
  CustomerInfoPayload,
  WalletAuthenticateAction,
  WalletAuthenticateResponse,
  WalletAuthenticateResult,
}

const LOWER_HEX_64_RE = /^[0-9a-f]{64}$/
const LOWER_HEX_128_RE = /^[0-9a-f]{128}$/

export type VerifyAuthErrorCode =
  | 'INVALID_SCHEME'
  | 'INVALID_PUBKEY'
  | 'INVALID_SIGNATURE_FORMAT'
  | 'ORIGIN_MISMATCH'
  | 'NONCE_MISMATCH'
  | 'ACTION_MISMATCH'
  | 'TIMESTAMP_MISMATCH'
  | 'INVALID_CHALLENGE'
  | 'EXPIRED'
  | 'SIGNATURE_INVALID'

export interface VerifyAuthExpected {
  /** Expected canonical relying-party origin (e.g. `"https://lotus.net"`). */
  origin: string
  /** Expected single-use server challenge nonce. */
  nonce?: string
  /** Expected authentication action (`"login" | "signup" | "link"`). */
  action?: WalletAuthenticateAction
  /** Optional exact `issuedAt` string issued by the server. */
  issuedAt?: string
  /** Optional exact `expiresAt` string issued by the server. */
  expiresAt?: string
  /** Current verification timestamp (unix ms or `Date`, defaults to `Date.now()`). */
  now?: number | Date
}

export type VerifyAuthResult =
  | {
      ok: true
      pubkey: string
      origin: string
      nonce: string
      issuedAt: string
      expiresAt: string
      action: WalletAuthenticateAction
      digestHex: string
      /** Optional wallet-supplied chain addresses covered by the BIP-340 signature. */
      chainAddresses?: Readonly<Record<string, string>>
      /** Optional UNAUTHENTICATED, wallet-supplied customer info outside the BIP-340 signature. */
      customerInfo?: Readonly<CustomerInfoPayload>
    }
  | {
      ok: false
      code: VerifyAuthErrorCode
      error: string
    }

/**
 * Compute the 32-byte `browser-connect-auth/1` BIP-340 tagged challenge digest.
 */
export function hashAuthChallenge(params: AuthChallengeParams): Uint8Array {
  return taggedHash(BROWSER_CONNECT_AUTH_TAG, buildAuthChallenge(params))
}

/**
 * Compute the lowercase hex string of `hashAuthChallenge(params)`.
 */
export function hashAuthChallengeHex(params: AuthChallengeParams): string {
  return bytesToHex(hashAuthChallenge(params))
}

function unwrapResult(
  input: WalletAuthenticateResponse | WalletAuthenticateResult,
): WalletAuthenticateResult {
  if (input && typeof input === 'object' && 'result' in input && input.result) {
    return input.result
  }
  return input as WalletAuthenticateResult
}

/**
 * Verify a `wallet_authenticate` (`browser-connect-auth/1`) response:
 * - validates scheme, hex encodings, origin match, nonce/action/timestamp bindings
 * - validates nonce regex/entropy and freshness (`expiresAt > issuedAt`, `<= 10m`, `now <= expiresAt`)
 * - verifies the BIP-340 Schnorr signature over the tagged challenge digest.
 */
export function verifyAuthResponse(
  response: WalletAuthenticateResponse | WalletAuthenticateResult,
  expected: VerifyAuthExpected,
): VerifyAuthResult {
  const result = unwrapResult(response)
  if (!result || typeof result !== 'object') {
    return { ok: false, code: 'INVALID_CHALLENGE', error: 'Authentication response is missing.' }
  }

  if (result.scheme !== BROWSER_CONNECT_AUTH_TAG) {
    return {
      ok: false,
      code: 'INVALID_SCHEME',
      error: `Expected scheme "${BROWSER_CONNECT_AUTH_TAG}", received "${String(result.scheme)}".`,
    }
  }

  if (typeof result.pubkey !== 'string' || !LOWER_HEX_64_RE.test(result.pubkey)) {
    return {
      ok: false,
      code: 'INVALID_PUBKEY',
      error: 'Public key must be a 64-character lowercase hex BIP-340 x-only key.',
    }
  }

  if (typeof result.signature !== 'string' || !LOWER_HEX_128_RE.test(result.signature)) {
    return {
      ok: false,
      code: 'INVALID_SIGNATURE_FORMAT',
      error: 'Signature must be a 128-character lowercase hex BIP-340 Schnorr signature.',
    }
  }

  let expectedOrigin: string
  let responseOrigin: string
  try {
    expectedOrigin = normalizeAuthOrigin(expected.origin)
    responseOrigin = normalizeAuthOrigin(result.origin)
  } catch (err) {
    return {
      ok: false,
      code: 'ORIGIN_MISMATCH',
      error: err instanceof Error ? err.message : 'Invalid authentication origin.',
    }
  }

  if (responseOrigin !== expectedOrigin) {
    return {
      ok: false,
      code: 'ORIGIN_MISMATCH',
      error: `Origin mismatch: expected "${expectedOrigin}", got "${responseOrigin}".`,
    }
  }

  if (expected.nonce !== undefined && result.nonce !== expected.nonce) {
    return {
      ok: false,
      code: 'NONCE_MISMATCH',
      error: 'Authentication nonce does not match expected challenge.',
    }
  }

  if (expected.action !== undefined && result.action !== expected.action) {
    return {
      ok: false,
      code: 'ACTION_MISMATCH',
      error: `Action mismatch: expected "${expected.action}", got "${String(result.action)}".`,
    }
  }

  if (expected.issuedAt !== undefined && result.issuedAt !== expected.issuedAt) {
    return {
      ok: false,
      code: 'TIMESTAMP_MISMATCH',
      error: 'Authentication issuedAt does not match expected challenge.',
    }
  }

  if (expected.expiresAt !== undefined && result.expiresAt !== expected.expiresAt) {
    return {
      ok: false,
      code: 'TIMESTAMP_MISMATCH',
      error: 'Authentication expiresAt does not match expected challenge.',
    }
  }

  let digest: Uint8Array
  let expiresAtMs: number
  let chainAddresses: Readonly<Record<string, string>> | undefined
  let customerInfo: Readonly<CustomerInfoPayload> | undefined
  try {
    expiresAtMs = parseTimestamp(result.expiresAt)
    chainAddresses = validateChainAddresses(result.chainAddresses)
    customerInfo = validateCustomerInfo(result.customerInfo)
    digest = hashAuthChallenge({
      origin: responseOrigin,
      nonce: result.nonce,
      issuedAt: result.issuedAt,
      expiresAt: result.expiresAt,
      action: result.action,
      ...(chainAddresses === undefined ? {} : { chainAddresses }),
    })
  } catch (err) {
    return {
      ok: false,
      code: 'INVALID_CHALLENGE',
      error: err instanceof Error ? err.message : 'Invalid authentication challenge.',
    }
  }

  const nowMs =
    expected.now instanceof Date
      ? expected.now.getTime()
      : typeof expected.now === 'number'
        ? expected.now
        : Date.now()
  if (nowMs > expiresAtMs) {
    return {
      ok: false,
      code: 'EXPIRED',
      error: 'Authentication challenge has expired.',
    }
  }

  let valid: boolean
  try {
    valid = schnorr.verify(hexToBytes(result.signature), digest, hexToBytes(result.pubkey))
  } catch {
    valid = false
  }

  if (!valid) {
    return {
      ok: false,
      code: 'SIGNATURE_INVALID',
      error: 'BIP-340 Schnorr signature verification failed.',
    }
  }

  return {
    ok: true,
    pubkey: result.pubkey,
    origin: responseOrigin,
    nonce: result.nonce,
    issuedAt: result.issuedAt,
    expiresAt: result.expiresAt,
    action: result.action,
    digestHex: bytesToHex(digest),
    ...(chainAddresses === undefined ? {} : { chainAddresses }),
    ...(customerInfo === undefined ? {} : { customerInfo }),
  }
}
