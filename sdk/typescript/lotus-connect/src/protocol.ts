// browser-connect/1 Core primitive 3: `wallet_authenticate` (`browser-connect-auth/1`)
// (docs/lotus/browser-connect.md).

import { sha256 } from '@noble/hashes/sha256.js'

export const BROWSER_CONNECT_PROTOCOL = 'browser-connect/1'
export const BROWSER_CONNECT_AUTH_SCHEME = 'browser-connect-auth/1'

export const AUTH_METHODS = Object.freeze([
  'wallet_authenticate',
  'wallet_disconnect',
] as const)
export type AuthMethod = (typeof AUTH_METHODS)[number]

export const AUTH_ACTIONS = Object.freeze(['login', 'signup', 'link'] as const)
export type AuthAction = (typeof AUTH_ACTIONS)[number]

export const CUSTOMER_INFO_FIELDS = Object.freeze([
  'name',
  'email',
  'phone',
  'shippingAddress',
] as const)
export type CustomerInfoField = (typeof CUSTOMER_INFO_FIELDS)[number]

export const AUTH_DEFAULT_TTL_MS = 5 * 60 * 1000
export const AUTH_MAX_LIFETIME_MS = 10 * 60 * 1000
export const AUTH_FUTURE_SKEW_MS = 60 * 1000
export const AUTH_STATEMENT_MAX_LENGTH = 280
export const GRANT_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000

export type LotusConnectErrorCode =
  | 'user_rejected'
  | 'expired'
  | 'wallet_locked'
  | 'origin_mismatch'
  | 'invalid_request'
  | 'unsupported_method'
  | 'unauthorized'
  | 'disconnected'

export const LOTUS_CONNECT_ERROR_MESSAGES: Readonly<Record<LotusConnectErrorCode, string>> =
  Object.freeze({
    user_rejected: 'The sign-in request was declined in Vase.',
    expired: 'The sign-in request expired. Please try again.',
    wallet_locked: 'Vase is locked. Unlock Vase and try again.',
    origin_mismatch: 'This sign-in request does not belong to this website.',
    invalid_request: 'Vase could not read this sign-in request.',
    unsupported_method: 'This version of Vase does not support that request.',
    unauthorized: 'This website is not signed in to Vase.',
    disconnected: 'The connection to Vase closed.',
  })

export const LOTUS_CONNECT_ERROR_CODES = Object.freeze(
  Object.keys(LOTUS_CONNECT_ERROR_MESSAGES) as LotusConnectErrorCode[],
)

export class LotusConnectError extends Error {
  readonly code: LotusConnectErrorCode
  constructor(code: LotusConnectErrorCode, message?: string) {
    super(message ?? LOTUS_CONNECT_ERROR_MESSAGES[code])
    this.name = 'LotusConnectError'
    this.code = code
  }
  toJSON(): { code: LotusConnectErrorCode; message: string } {
    return { code: this.code, message: this.message }
  }
}

export function isLotusConnectErrorCode(code: unknown): code is LotusConnectErrorCode {
  return typeof code === 'string' && (LOTUS_CONNECT_ERROR_CODES as string[]).includes(code)
}

const invalid = (message?: string) => new LotusConnectError('invalid_request', message)

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

export function isLoopbackOrigin(origin: string): boolean {
  try {
    const url = new URL(origin)
    return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)
  } catch {
    return false
  }
}

export function normalizeOrigin(input: unknown): string {
  if (typeof input !== 'string' || input.length === 0 || input.length > 255)
    throw invalid('Invalid origin.')
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw invalid('Invalid origin.')
  }
  const eligible =
    url.protocol === 'https:' ||
    (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))
  if (!eligible || url.origin === 'null' || url.origin !== input)
    throw invalid('Sign in requires an HTTPS website or a local development address.')
  return url.origin
}

export function originDomain(origin: string): string {
  return new URL(normalizeOrigin(origin)).host
}

const NONCE = /^[A-Za-z0-9_-]{16,256}$/
const REQUEST_ID = /^[A-Za-z0-9_-]{1,80}$/
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/
const FORBIDDEN_STATEMENT = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/

export function parseTimestamp(value: unknown): number {
  if (typeof value !== 'string' || !TIMESTAMP.test(value)) throw invalid('Invalid timestamp.')
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) throw invalid('Invalid timestamp.')
  const round = new Date(ms).toISOString()
  if (round !== value && round.replace('.000Z', 'Z') !== value) throw invalid('Invalid timestamp.')
  return ms
}

export interface RequestedCustomerInfo {
  readonly fields: readonly CustomerInfoField[]
  readonly required?: readonly CustomerInfoField[]
}

export interface AuthChallengeFields {
  readonly origin: string
  readonly nonce: string
  readonly issuedAt: string
  readonly expiresAt: string
  readonly action?: AuthAction
}

export interface WalletAuthenticateRequest {
  readonly protocol: typeof BROWSER_CONNECT_PROTOCOL
  readonly id: string
  readonly method: 'wallet_authenticate'
  readonly nonce: string
  readonly issuedAt: string
  readonly expiresAt: string
  readonly action: AuthAction
  readonly statement?: string
  readonly requestedChains?: readonly string[]
  readonly requestedCustomerInfo?: RequestedCustomerInfo
}

export interface WalletDisconnectRequest {
  readonly protocol: typeof BROWSER_CONNECT_PROTOCOL
  readonly id: string
  readonly method: 'wallet_disconnect'
}

export type BrowserConnectAuthRequest = WalletAuthenticateRequest | WalletDisconnectRequest

export interface WalletAuthenticateResult {
  readonly scheme: typeof BROWSER_CONNECT_AUTH_SCHEME
  readonly pubkey: string
  readonly signature: string
  readonly origin: string
  readonly nonce: string
  readonly issuedAt: string
  readonly expiresAt: string
  readonly action: AuthAction
  readonly chainAddresses?: Readonly<Record<string, string>>
  readonly customerInfo?: Readonly<Record<string, unknown>>
}

export type BrowserConnectResponse<R = unknown> =
  | { readonly protocol: typeof BROWSER_CONNECT_PROTOCOL; readonly id: string; readonly result: R }
  | {
      readonly protocol: typeof BROWSER_CONNECT_PROTOCOL
      readonly id: string
      readonly error: { readonly code: LotusConnectErrorCode; readonly message: string }
    }

const encoder = new TextEncoder()

export function taggedHash(tag: string, message: string | Uint8Array): Uint8Array {
  const tagDigest = sha256(encoder.encode(tag))
  const payload = typeof message === 'string' ? encoder.encode(message) : message
  const input = new Uint8Array(tagDigest.length * 2 + payload.length)
  input.set(tagDigest, 0)
  input.set(tagDigest, tagDigest.length)
  input.set(payload, tagDigest.length * 2)
  return sha256(input)
}

export function formatAuthChallenge(fields: AuthChallengeFields): string {
  const origin = normalizeOrigin(fields.origin)
  if (typeof fields.nonce !== 'string' || !NONCE.test(fields.nonce)) throw invalid('Invalid nonce.')
  const issued = parseTimestamp(fields.issuedAt)
  const expires = parseTimestamp(fields.expiresAt)
  if (expires <= issued) throw invalid('Expiration must be after issue time.')
  const action = fields.action ?? 'login'
  if (!(AUTH_ACTIONS as readonly string[]).includes(action)) throw invalid('Invalid authentication action.')
  return [
    BROWSER_CONNECT_AUTH_SCHEME,
    `origin:${origin}`,
    `nonce:${fields.nonce}`,
    `issuedAt:${fields.issuedAt}`,
    `expiresAt:${fields.expiresAt}`,
    `action:${action}`,
  ].join('\n')
}

export function authChallengeDigest(fields: AuthChallengeFields): Uint8Array {
  return taggedHash(BROWSER_CONNECT_AUTH_SCHEME, formatAuthChallenge(fields))
}

function validateRequestedCustomerInfo(input: unknown): RequestedCustomerInfo | undefined {
  if (input === undefined) return undefined
  if (typeof input !== 'object' || input === null || Array.isArray(input))
    throw invalid('Invalid requestedCustomerInfo.')
  const rec = input as Record<string, unknown>
  if (!Array.isArray(rec.fields)) throw invalid('Invalid requestedCustomerInfo.fields.')
  for (const field of rec.fields) {
    if (typeof field !== 'string' || !(CUSTOMER_INFO_FIELDS as readonly string[]).includes(field))
      throw invalid('Unsupported customer info field.')
  }
  if (rec.required !== undefined) {
    if (!Array.isArray(rec.required)) throw invalid('Invalid requestedCustomerInfo.required.')
    for (const field of rec.required) {
      if (typeof field !== 'string' || !rec.fields.includes(field))
        throw invalid('Required customer info field must be requested.')
    }
  }
  return Object.freeze({
    fields: Object.freeze([...(rec.fields as CustomerInfoField[])]),
    ...(rec.required ? { required: Object.freeze([...(rec.required as CustomerInfoField[])]) } : {}),
  })
}

export function validateAuthRequest(
  input: unknown,
  now: number = Date.now(),
): BrowserConnectAuthRequest {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw invalid()
  const rec = input as Record<string, unknown>
  if (rec.protocol !== BROWSER_CONNECT_PROTOCOL || typeof rec.id !== 'string' || !REQUEST_ID.test(rec.id))
    throw invalid()
  if (typeof rec.method !== 'string') throw invalid()
  if (rec.method === 'wallet_disconnect') {
    return Object.freeze({ protocol: BROWSER_CONNECT_PROTOCOL, id: rec.id, method: 'wallet_disconnect' })
  }
  if (rec.method !== 'wallet_authenticate') throw new LotusConnectError('unsupported_method')
  if (typeof rec.nonce !== 'string' || !NONCE.test(rec.nonce)) throw invalid('Invalid nonce.')
  const issued = parseTimestamp(rec.issuedAt)
  const expires = parseTimestamp(rec.expiresAt)
  if (expires <= issued || expires - issued > AUTH_MAX_LIFETIME_MS)
    throw invalid('Sign-in requests may last at most 10 minutes.')
  if (issued > now + AUTH_FUTURE_SKEW_MS) throw invalid('The sign-in request is dated in the future.')
  if (expires <= now) throw new LotusConnectError('expired')
  const action = rec.action === undefined ? 'login' : rec.action
  if (typeof action !== 'string' || !(AUTH_ACTIONS as readonly string[]).includes(action))
    throw invalid('Invalid authentication action.')
  let statement: string | undefined
  if (rec.statement !== undefined) {
    if (
      typeof rec.statement !== 'string' ||
      rec.statement.length === 0 ||
      rec.statement.length > AUTH_STATEMENT_MAX_LENGTH ||
      rec.statement.trim() !== rec.statement ||
      FORBIDDEN_STATEMENT.test(rec.statement)
    )
      throw invalid('Invalid statement.')
    statement = rec.statement
  }
  let requestedChains: readonly string[] | undefined
  if (rec.requestedChains !== undefined) {
    if (!Array.isArray(rec.requestedChains) || !rec.requestedChains.every(c => typeof c === 'string' && c.length > 0))
      throw invalid('Invalid requestedChains.')
    if (rec.requestedChains.length > 0) requestedChains = Object.freeze([...rec.requestedChains])
  }
  const requestedCustomerInfo = validateRequestedCustomerInfo(rec.requestedCustomerInfo)
  return Object.freeze({
    protocol: BROWSER_CONNECT_PROTOCOL,
    id: rec.id,
    method: 'wallet_authenticate',
    nonce: rec.nonce,
    issuedAt: rec.issuedAt as string,
    expiresAt: rec.expiresAt as string,
    action: action as AuthAction,
    ...(statement === undefined ? {} : { statement }),
    ...(requestedChains === undefined ? {} : { requestedChains }),
    ...(requestedCustomerInfo === undefined ? {} : { requestedCustomerInfo }),
  })
}

export function successResponse<R>(id: string, result: R): BrowserConnectResponse<R> {
  return Object.freeze({ protocol: BROWSER_CONNECT_PROTOCOL, id, result })
}

export function errorResponse(id: string, error: unknown): BrowserConnectResponse<never> {
  const failure =
    error instanceof LotusConnectError ? error : new LotusConnectError('invalid_request')
  return Object.freeze({
    protocol: BROWSER_CONNECT_PROTOCOL,
    id,
    error: Object.freeze({ code: failure.code, message: failure.message }),
  })
}

export interface LotusAuthUriParams {
  readonly origin: string
  readonly nonce: string
  readonly issuedAt: string
  readonly expiresAt: string
  readonly action?: AuthAction
  readonly callback: string
  readonly statement?: string
  readonly requestedChains?: readonly string[]
  readonly requestedFields?: readonly CustomerInfoField[]
  readonly requiredFields?: readonly CustomerInfoField[]
}

function validateCallbackUrl(callback: unknown, origin: string, allowLoopbackHttp: boolean): string {
  if (typeof callback !== 'string' || callback.length === 0 || callback.length > 1024)
    throw invalid('Invalid callback URL.')
  let url: URL
  try {
    url = new URL(callback)
  } catch {
    throw invalid('Invalid callback URL.')
  }
  const schemeOk = url.protocol === 'https:' || (allowLoopbackHttp && isLoopbackOrigin(url.origin))
  if (!schemeOk || url.origin !== origin)
    throw new LotusConnectError('origin_mismatch', 'The callback URL must match the website origin over HTTPS.')
  return url.href
}

/** Build a `lotus-auth://auth/v1?...` URI for mobile QR or deep-link auth. */
export function createLotusAuthUri(params: LotusAuthUriParams): string {
  const origin = normalizeOrigin(params.origin)
  const action = params.action ?? 'login'
  formatAuthChallenge({ origin, nonce: params.nonce, issuedAt: params.issuedAt, expiresAt: params.expiresAt, action })
  const callback = validateCallbackUrl(params.callback, origin, isLoopbackOrigin(origin))
  const search = new URLSearchParams()
  search.set('origin', origin)
  search.set('nonce', params.nonce)
  search.set('issuedAt', params.issuedAt)
  search.set('expiresAt', params.expiresAt)
  search.set('action', action)
  search.set('callback', callback)
  if (params.statement !== undefined) {
    if (
      params.statement.length === 0 ||
      params.statement.length > AUTH_STATEMENT_MAX_LENGTH ||
      params.statement.trim() !== params.statement ||
      FORBIDDEN_STATEMENT.test(params.statement)
    )
      throw invalid('Invalid statement.')
    search.set('statement', params.statement)
  }
  if (params.requestedChains?.length) search.set('requestedChains', params.requestedChains.join(','))
  if (params.requestedFields?.length) search.set('requestedFields', params.requestedFields.join(','))
  if (params.requiredFields?.length) search.set('requiredFields', params.requiredFields.join(','))
  return `lotus-auth://auth/v1?${search.toString()}`
}

export interface ParsedLotusAuthUri {
  readonly origin: string
  readonly nonce: string
  readonly issuedAt: string
  readonly expiresAt: string
  readonly action: AuthAction
  readonly callback: string
  readonly statement?: string
  readonly requestedChains?: readonly string[]
  readonly requestedFields?: readonly CustomerInfoField[]
  readonly requiredFields?: readonly CustomerInfoField[]
}

/** Parse and validate a `lotus-auth://auth/v1?...` URI. */
export function parseLotusAuthUri(
  uri: unknown,
  options: { readonly allowLoopbackHttp?: boolean; readonly now?: number } = {},
): ParsedLotusAuthUri {
  if (typeof uri !== 'string' || uri.length > 4096) throw invalid('Invalid lotus-auth URI.')
  let parsed: URL
  try {
    parsed = new URL(uri)
  } catch {
    throw invalid('Invalid lotus-auth URI.')
  }
  if (parsed.protocol !== 'lotus-auth:' || parsed.host !== 'auth' || parsed.pathname !== '/v1')
    throw invalid('Unsupported lotus-auth URI.')
  const origin = normalizeOrigin(parsed.searchParams.get('origin'))
  const allowLoopback = options.allowLoopbackHttp === true && isLoopbackOrigin(origin)
  const callback = validateCallbackUrl(parsed.searchParams.get('callback'), origin, allowLoopback)
  const nonce = parsed.searchParams.get('nonce') ?? ''
  const issuedAt = parsed.searchParams.get('issuedAt') ?? ''
  const expiresAt = parsed.searchParams.get('expiresAt') ?? ''
  const action = (parsed.searchParams.get('action') ?? 'login') as AuthAction
  const statement = parsed.searchParams.get('statement') ?? undefined
  const chainsRaw = parsed.searchParams.get('requestedChains')
  const requestedChains = chainsRaw ? chainsRaw.split(',').filter(Boolean) : undefined
  const fieldsRaw = parsed.searchParams.get('requestedFields')
  const requiredRaw = parsed.searchParams.get('requiredFields')
  const requestedFields = fieldsRaw ? (fieldsRaw.split(',').filter(Boolean) as CustomerInfoField[]) : undefined
  const requiredFields = requiredRaw ? (requiredRaw.split(',').filter(Boolean) as CustomerInfoField[]) : undefined

  validateAuthRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'uri',
      method: 'wallet_authenticate',
      nonce,
      issuedAt,
      expiresAt,
      action,
      ...(statement === undefined ? {} : { statement }),
      ...(requestedChains === undefined ? {} : { requestedChains }),
      ...(requestedFields
        ? { requestedCustomerInfo: { fields: requestedFields, ...(requiredFields ? { required: requiredFields } : {}) } }
        : {}),
    },
    options.now ?? Date.now(),
  )

  return Object.freeze({
    origin,
    nonce,
    issuedAt,
    expiresAt,
    action,
    callback,
    ...(statement === undefined ? {} : { statement }),
    ...(requestedChains === undefined ? {} : { requestedChains: Object.freeze(requestedChains) }),
    ...(requestedFields === undefined ? {} : { requestedFields: Object.freeze(requestedFields) }),
    ...(requiredFields === undefined ? {} : { requiredFields: Object.freeze(requiredFields) }),
  })
}
