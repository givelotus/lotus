// browser-connect/1 Core primitive 3: `wallet_authenticate` (`browser-connect-auth/1`)
// (docs/lotus/browser-connect.md).

import { blake3 } from '@noble/hashes/blake3.js'
import { sha256 } from '@noble/hashes/sha256.js'
import {
  CONTRACT_APPROVAL_TEMPLATES,
  UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
  computeNftAuctionStateRoot,
  isNativeCurrencyLookalike,
  metadataHashOfMintScript,
  scriptPushes32ByteConstant,
  verifyKnownContractTemplate,
  type ContractApprovalTemplate,
  type ContractTemplateCandidate,
  type KnownContractTemplateKind,
  type VerifiedKnownContractTemplate,
} from './contract-templates.js'
import {
  LOTUS_REGTEST_CAIP2,
  LOTUS_TESTNET_CAIP2,
} from './lotus-networks.generated.js'

export {
  CONTRACT_APPROVAL_TEMPLATES,
  UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
  computeNftAuctionStateRoot,
  isNativeCurrencyLookalike,
  scriptPushes32ByteConstant,
  verifyKnownContractTemplate,
  type ContractApprovalTemplate,
  type ContractTemplateCandidate,
  type KnownContractTemplateKind,
  type VerifiedKnownContractTemplate,
}

import {
  assertExactObject,
  assertPlainRecord,
  DEFAULT_MAX_JSON_BYTES,
  parseStrictJson,
  StrictJsonError,
} from './strict-json.js'

export const BROWSER_CONNECT_PROTOCOL = 'browser-connect/1' as const
export const BROWSER_CONNECT_AUTH_SCHEME = 'browser-connect-auth/1' as const
export const BROWSER_CONNECT_AUTH_TAG = BROWSER_CONNECT_AUTH_SCHEME
export const LOTUS_MESSAGE_SIGNING_SCHEME = 'lotus-chain-bound-compact-ecdsa-v1' as const
export const SIGN_MESSAGE_METHOD = 'wallet_signMessage' as const
export const LOTUS_APP_SECRET_SCHEME = 'lotus-slip13-app-secret-v1' as const
export const DERIVE_APP_SECRET_METHOD = 'wallet_deriveAppSecret' as const
export const APP_SECRET_DOMAIN_MAX_BYTES = 128
export const APP_SECRET_CONTEXT_MAX_BYTES = 512
export const LOTUS_DATA_SIG_SCHEME = 'lotus-slip13-bip340-datasig-v1' as const
export const SIGN_DATA_SIG_METHOD = 'wallet_signDataSig' as const
export const LOTUS_MESSAGE_SIGNING_NETWORKS = Object.freeze([
  'mainnet',
  'testnet',
  'regtest',
] as const)
export type WalletSignMessageNetwork = (typeof LOTUS_MESSAGE_SIGNING_NETWORKS)[number]
export const SIGN_MESSAGE_MAX_BYTES = 65_536

export {
  LOTUS_MAINNET_CAIP2,
  LOTUS_MAINNET_RPC_GENESIS_BYTE_ORDER,
  LOTUS_REGTEST_CAIP2,
  LOTUS_REGTEST_RPC_GENESIS_BYTE_ORDER,
  LOTUS_TESTNET_CAIP2,
  LOTUS_TESTNET_RPC_GENESIS_BYTE_ORDER,
  type LotusRpcGenesisByteOrder,
} from './lotus-networks.generated.js'

export const CAIP2_CHAINS = Object.freeze({
  LOTUS_TESTNET: LOTUS_TESTNET_CAIP2,
  LOTUS_REGTEST: LOTUS_REGTEST_CAIP2,
  BITCOIN_MAINNET: 'bip122:000000000019d6689c085ae165831e93',
  ETHEREUM_MAINNET: 'eip155:1',
  SOLANA_MAINNET: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
} as const)

export const AUTH_METHODS = Object.freeze([
  'wallet_authenticate',
  'wallet_disconnect',
] as const)
export type AuthMethod = (typeof AUTH_METHODS)[number]

export const AUTH_ACTIONS = Object.freeze(['login', 'signup', 'link'] as const)
export type AuthAction = (typeof AUTH_ACTIONS)[number]
export type WalletAuthenticateAction = AuthAction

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

export const AUTH_NONCE_RE = /^[A-Za-z0-9_-]{32,128}$/
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{1,80}$/
const RFC3339_UTC_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?Z$/
const CAIP2_RE = /^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,64}$/
// eslint-disable-next-line no-control-regex
const FORBIDDEN_TEXT_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/
const DEPRECATED_CAIP2_SHORTHANDS: ReadonlySet<string> = new Set(['bip122:lotus'])

export type WalletConnectProtocolErrorCode =
  | 'user_rejected'
  | 'expired'
  | 'wallet_locked'
  | 'origin_mismatch'
  | 'invalid_request'
  | 'unsupported_method'
  | 'unauthorized'
  | 'disconnected'
  | 'account_unsupported'
  | 'busy'

export type WalletConnectErrorCode =
  | WalletConnectProtocolErrorCode
  | 'unavailable'
  | 'popup_blocked'
  | 'window_closed'

/**
 * Create branded user-facing messages for all `WalletConnectErrorCode` values
 * without hardcoding any single wallet brand. A code does not say what was asked
 * for, so these fit every request; `declinedError` names it.
 */
export function createWalletConnectMessages(
  walletName = 'your wallet',
): Readonly<Record<WalletConnectErrorCode, string>> {
  const brand = walletName.trim() || 'your wallet'
  return Object.freeze({
    user_rejected: `The request was declined in ${brand}.`,
    expired: 'The request expired. Please try again.',
    wallet_locked: `${brand} is locked. Unlock ${brand} and try again.`,
    origin_mismatch: 'This request does not belong to this website.',
    invalid_request: `${brand} could not read this request.`,
    unsupported_method: `This version of ${brand} does not support that request.`,
    unauthorized: `This website is not signed in to ${brand}.`,
    disconnected: `The connection to ${brand} closed.`,
    account_unsupported: `This ${brand} account does not support browser sign-in yet. Follow the recovery steps in ${brand} and try again.`,
    busy: `Another request is already in progress in ${brand}.`,
    unavailable: `${brand} was not found. Install or open ${brand} and try again.`,
    popup_blocked: `Your browser blocked the ${brand} window. Allow pop-ups for this site and try again.`,
    window_closed: `The ${brand} window was closed before the request was finished.`,
  })
}

export const WALLET_CONNECT_ERROR_MESSAGES: Readonly<Record<WalletConnectErrorCode, string>> =
  createWalletConnectMessages()

export const WALLET_CONNECT_PROTOCOL_ERROR_CODES: readonly WalletConnectProtocolErrorCode[] =
  Object.freeze([
    'user_rejected',
    'expired',
    'wallet_locked',
    'origin_mismatch',
    'invalid_request',
    'unsupported_method',
    'unauthorized',
    'disconnected',
    'account_unsupported',
    'busy',
  ] as const)

export const WALLET_CONNECT_ERROR_CODES: readonly WalletConnectErrorCode[] = Object.freeze([
  ...WALLET_CONNECT_PROTOCOL_ERROR_CODES,
  'unavailable',
  'popup_blocked',
  'window_closed',
] as const)

export class WalletConnectError extends Error {
  readonly code: WalletConnectProtocolErrorCode
  constructor(code: WalletConnectProtocolErrorCode, message?: string) {
    super(message ?? WALLET_CONNECT_ERROR_MESSAGES[code])
    this.name = 'WalletConnectError'
    this.code = code
  }
  toJSON(): { code: WalletConnectProtocolErrorCode; message: string } {
    return { code: this.code, message: this.message }
  }
}

/** The error for a person's "no": it tells the site whether they declined a sign-in, a payment or something else. */
export function declinedError(request: unknown, walletName = 'your wallet'): WalletConnectError {
  const { method, intent } = (request ?? {}) as { method?: unknown; intent?: { kind?: unknown } }
  const what =
    method === 'wallet_authenticate'
      ? 'sign-in request'
      : method === 'wallet_fulfillIntent' && intent?.kind === 'payment'
        ? 'payment'
        : 'request'
  return new WalletConnectError('user_rejected', `The ${what} was declined in ${walletName}.`)
}

export function isWalletConnectProtocolErrorCode(
  code: unknown,
): code is WalletConnectProtocolErrorCode {
  return (
    typeof code === 'string' &&
    (WALLET_CONNECT_PROTOCOL_ERROR_CODES as readonly string[]).includes(code)
  )
}

export function isWalletConnectErrorCode(code: unknown): code is WalletConnectErrorCode {
  return (
    typeof code === 'string' &&
    (WALLET_CONNECT_ERROR_CODES as readonly string[]).includes(code)
  )
}

const invalid = (message?: string) => new WalletConnectError('invalid_request', message)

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
  if (typeof input !== 'string' || input.length === 0 || input.length > 255) {
    throw invalid('Invalid origin.')
  }
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw invalid('Invalid origin.')
  }
  const eligible =
    url.protocol === 'https:' ||
    (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))
  if (!eligible || url.origin === 'null' || url.origin !== input) {
    throw invalid('Sign in requires an HTTPS website or a local development address.')
  }
  return url.origin
}

export function originDomain(origin: string): string {
  return new URL(normalizeOrigin(origin)).host
}

/**
 * Validate a canonical CAIP-2 chain identifier (rejecting deprecated shorthands
 * such as `bip122:lotus`).
 */
export function validateCaip2ChainId(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !CAIP2_RE.test(value) ||
    DEPRECATED_CAIP2_SHORTHANDS.has(value)
  ) {
    throw invalid(`Invalid or deprecated CAIP-2 chain identifier: ${String(value)}`)
  }
  return value
}

/**
 * Format a Unix millisecond timestamp as a canonical integer-second RFC 3339
 * UTC timestamp (`YYYY-MM-DDTHH:MM:SSZ`).
 */
export function formatUtcTimestamp(ms: number): string {
  if (!Number.isFinite(ms)) throw invalid('Invalid timestamp.')
  const wholeSecondsMs = Math.floor(ms / 1000) * 1000
  const iso = new Date(wholeSecondsMs).toISOString()
  return iso.replace('.000Z', 'Z')
}

/**
 * Parse a strict RFC 3339 UTC timestamp string with 0..6 fractional digits
 * (e.g. `2026-12-08T00:00:00Z` or `2026-12-08T00:00:00.123456Z`).
 * Rejects integer timestamps, timezone offsets, and invalid calendar dates.
 */
export function parseTimestamp(value: unknown): number {
  if (typeof value !== 'string') throw invalid('Invalid timestamp.')
  const match = RFC3339_UTC_RE.exec(value)
  if (!match) throw invalid('Invalid timestamp.')
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])
  const frac = match[7] ?? ''
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    throw invalid('Invalid timestamp.')
  }
  const baseMs = Date.UTC(year, month - 1, day, hour, minute, second)
  const check = new Date(baseMs)
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute ||
    check.getUTCSeconds() !== second
  ) {
    throw invalid('Invalid calendar timestamp.')
  }
  const subMs = frac.length > 0 ? Number(frac.padEnd(3, '0').slice(0, 3)) : 0
  return baseMs + subMs
}

export function validateNonce(value: unknown): string {
  if (typeof value !== 'string' || !AUTH_NONCE_RE.test(value)) {
    throw invalid('Invalid nonce.')
  }
  return value
}

export function validateStatement(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > AUTH_STATEMENT_MAX_LENGTH ||
    value.trim() !== value ||
    FORBIDDEN_TEXT_RE.test(value)
  ) {
    throw invalid('Invalid statement.')
  }
  return value
}

export interface CustomerShippingAddress {
  readonly line1: string
  readonly line2?: string
  readonly city: string
  readonly region?: string
  readonly postalCode: string
  readonly country: string
}

export interface CustomerInfoPayload {
  readonly name?: string
  readonly email?: string
  readonly phone?: string
  readonly shippingAddress?: CustomerShippingAddress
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
  readonly chainAddresses?: Readonly<Record<string, string>>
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
  /**
   * Optional wallet-supplied chain addresses (`caip2 -> address`).
   * Covered canonically by the BIP-340 challenge signature when present.
   */
  readonly chainAddresses?: Readonly<Record<string, string>>
  /**
   * Optional UNAUTHENTICATED, wallet-supplied customer profile metadata
   * (`CUSTOMER_INFO_FIELDS` allowlist). Not covered by the 5-field BIP-340 challenge signature.
   */
  readonly customerInfo?: Readonly<CustomerInfoPayload>
}

export type BrowserConnectResponse<R = unknown> =
  | { readonly protocol: typeof BROWSER_CONNECT_PROTOCOL; readonly id: string; readonly result: R }
  | {
      readonly protocol: typeof BROWSER_CONNECT_PROTOCOL
      readonly id: string
      readonly error: { readonly code: WalletConnectProtocolErrorCode; readonly message: string }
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

export function formatChainAddressLines(
  chainAddresses?: Readonly<Record<string, string>>,
): string[] {
  const validated = validateChainAddresses(chainAddresses)
  if (validated === undefined) return []
  const sortedKeys = Object.keys(validated).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  return sortedKeys.map(chainId => `chainAddress:${chainId}=${validated[chainId]}`)
}

export function formatAuthChallenge(fields: AuthChallengeFields): string {
  const origin = normalizeOrigin(fields.origin)
  const nonce = validateNonce(fields.nonce)
  const issued = parseTimestamp(fields.issuedAt)
  const expires = parseTimestamp(fields.expiresAt)
  if (expires <= issued) throw invalid('Expiration must be after issue time.')
  if (expires - issued > AUTH_MAX_LIFETIME_MS) {
    throw invalid('Sign-in requests may last at most 10 minutes.')
  }
  const action = fields.action ?? 'login'
  if (!(AUTH_ACTIONS as readonly string[]).includes(action)) {
    throw invalid('Invalid authentication action.')
  }
  return [
    BROWSER_CONNECT_AUTH_SCHEME,
    `origin:${origin}`,
    `nonce:${nonce}`,
    `issuedAt:${fields.issuedAt}`,
    `expiresAt:${fields.expiresAt}`,
    `action:${action}`,
    ...formatChainAddressLines(fields.chainAddresses),
  ].join('\n')
}

export function authChallengeDigest(fields: AuthChallengeFields): Uint8Array {
  return taggedHash(BROWSER_CONNECT_AUTH_SCHEME, formatAuthChallenge(fields))
}

function validateTextField(value: unknown, maxLen: number, label: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maxLen ||
    FORBIDDEN_TEXT_RE.test(value)
  ) {
    throw invalid(`Invalid ${label}.`)
  }
  return value
}

/**
 * Validate optional `chainAddresses` (`caip2 -> address`).
 * Rejects deprecated shorthands (e.g. `bip122:lotus`), untrimmed addresses, and non-plain records.
 */
export function validateChainAddresses(
  input: unknown,
): Readonly<Record<string, string>> | undefined {
  if (input === undefined) return undefined
  let record: Record<string, unknown>
  try {
    record = assertPlainRecord(input, 'chainAddresses')
  } catch (err) {
    throw invalid(err instanceof Error ? err.message : 'Invalid chainAddresses.')
  }
  const keys = Object.keys(record)
  if (keys.length === 0 || keys.length > 16) {
    throw invalid('chainAddresses must contain between 1 and 16 entries.')
  }
  const out: Record<string, string> = Object.create(null)
  for (const chainId of keys) {
    validateCaip2ChainId(chainId)
    const address = validateTextField(record[chainId], 256, `chainAddresses[${chainId}]`)
    if (address.trim() !== address) {
      throw invalid(`Invalid chainAddresses[${chainId}].`)
    }
    out[chainId] = address
  }
  return Object.freeze(out)
}

/**
 * Validate optional unauthenticated `customerInfo` strictly against
 * `CUSTOMER_INFO_FIELDS` own-key allowlist.
 */
export function validateCustomerInfo(
  input: unknown,
): Readonly<CustomerInfoPayload> | undefined {
  if (input === undefined) return undefined
  let record: Record<string, unknown>
  try {
    record = assertExactObject(
      input,
      { optional: CUSTOMER_INFO_FIELDS },
      'customerInfo',
    )
  } catch (err) {
    throw invalid(err instanceof Error ? err.message : 'Invalid customerInfo.')
  }
  const out: {
    name?: string
    email?: string
    phone?: string
    shippingAddress?: CustomerShippingAddress
  } = {}
  if (record.name !== undefined) out.name = validateTextField(record.name, 256, 'customerInfo.name')
  if (record.email !== undefined) out.email = validateTextField(record.email, 256, 'customerInfo.email')
  if (record.phone !== undefined) out.phone = validateTextField(record.phone, 64, 'customerInfo.phone')
  if (record.shippingAddress !== undefined) {
    let addr: Record<string, unknown>
    try {
      addr = assertExactObject(
        record.shippingAddress,
        {
          required: ['line1', 'city', 'postalCode', 'country'],
          optional: ['line2', 'region'],
        },
        'customerInfo.shippingAddress',
      )
    } catch (err) {
      throw invalid(err instanceof Error ? err.message : 'Invalid shippingAddress.')
    }
    out.shippingAddress = Object.freeze({
      line1: validateTextField(addr.line1, 256, 'shippingAddress.line1'),
      ...(addr.line2 !== undefined
        ? { line2: validateTextField(addr.line2, 256, 'shippingAddress.line2') }
        : {}),
      city: validateTextField(addr.city, 128, 'shippingAddress.city'),
      ...(addr.region !== undefined
        ? { region: validateTextField(addr.region, 128, 'shippingAddress.region') }
        : {}),
      postalCode: validateTextField(addr.postalCode, 32, 'shippingAddress.postalCode'),
      country: validateTextField(addr.country, 64, 'shippingAddress.country'),
    })
  }
  return Object.freeze(out)
}

export function validateRequestedCustomerInfo(
  input: unknown,
): RequestedCustomerInfo | undefined {
  if (input === undefined) return undefined
  let rec: Record<string, unknown>
  try {
    rec = assertExactObject(
      input,
      { required: ['fields'], optional: ['required'] },
      'requestedCustomerInfo',
    )
  } catch (err) {
    throw invalid(err instanceof Error ? err.message : 'Invalid requestedCustomerInfo.')
  }
  if (!Array.isArray(rec.fields) || rec.fields.length === 0) {
    throw invalid('requestedCustomerInfo.fields must be a non-empty array.')
  }
  const fieldSet = new Set<string>()
  for (const field of rec.fields) {
    if (typeof field !== 'string' || !(CUSTOMER_INFO_FIELDS as readonly string[]).includes(field)) {
      throw invalid('Unsupported customer info field.')
    }
    if (fieldSet.has(field)) {
      throw invalid('Duplicate customer info field.')
    }
    fieldSet.add(field)
  }
  let requiredList: readonly CustomerInfoField[] | undefined
  if (rec.required !== undefined) {
    if (!Array.isArray(rec.required)) {
      throw invalid('Invalid requestedCustomerInfo.required.')
    }
    const reqSet = new Set<string>()
    for (const field of rec.required) {
      if (typeof field !== 'string' || !fieldSet.has(field)) {
        throw invalid('Required customer info field must be included in requested fields.')
      }
      if (reqSet.has(field)) {
        throw invalid('Duplicate required customer info field.')
      }
      reqSet.add(field)
    }
    if (rec.required.length > 0) {
      requiredList = Object.freeze([...(rec.required as CustomerInfoField[])])
    }
  }
  return Object.freeze({
    fields: Object.freeze([...(rec.fields as CustomerInfoField[])]),
    ...(requiredList ? { required: requiredList } : {}),
  })
}

export function validateRequestedChains(input: unknown): readonly string[] | undefined {
  if (input === undefined) return undefined
  if (!Array.isArray(input) || input.length > 8) {
    throw invalid('Invalid requestedChains.')
  }
  if (input.length === 0) return undefined
  const seen = new Set<string>()
  const out: string[] = []
  for (const chain of input) {
    const valid = validateCaip2ChainId(chain)
    if (seen.has(valid)) throw invalid('Duplicate chain in requestedChains.')
    seen.add(valid)
    out.push(valid)
  }
  return Object.freeze(out)
}

/**
 * Validate a `browser-connect/1` `wallet_authenticate` or `wallet_disconnect`
 * request. Accepts a plain object OR raw UTF-8 JSON (`string | Uint8Array`),
 * parsed via `parseStrictJson` and checked against strict own-key allowlists.
 */
export function validateAuthRequest(
  input: unknown,
  now: number = Date.now(),
  maxBytes: number = DEFAULT_MAX_JSON_BYTES,
): BrowserConnectAuthRequest {
  let rawObj: unknown = input
  if (typeof input === 'string' || input instanceof Uint8Array) {
    try {
      rawObj = parseStrictJson(input, maxBytes)
    } catch (err) {
      throw invalid(err instanceof StrictJsonError ? err.message : 'Malformed JSON request.')
    }
  }
  let base: Record<string, unknown>
  try {
    base = assertPlainRecord(rawObj, 'authRequest')
  } catch (err) {
    throw invalid(err instanceof Error ? err.message : undefined)
  }
  if (
    base.protocol !== BROWSER_CONNECT_PROTOCOL ||
    typeof base.id !== 'string' ||
    !REQUEST_ID_RE.test(base.id) ||
    typeof base.method !== 'string'
  ) {
    throw invalid()
  }
  if (base.method === 'wallet_disconnect') {
    try {
      assertExactObject(base, { required: ['protocol', 'id', 'method'] }, 'wallet_disconnect')
    } catch (err) {
      throw invalid(err instanceof Error ? err.message : undefined)
    }
    return Object.freeze({
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: base.id,
      method: 'wallet_disconnect',
    })
  }
  if (base.method !== 'wallet_authenticate') {
    throw new WalletConnectError('unsupported_method')
  }
  let rec: Record<string, unknown>
  try {
    rec = assertExactObject(
      base,
      {
        required: ['protocol', 'id', 'method', 'nonce', 'issuedAt', 'expiresAt'],
        optional: ['action', 'statement', 'requestedChains', 'requestedCustomerInfo'],
      },
      'wallet_authenticate',
    )
  } catch (err) {
    throw invalid(err instanceof Error ? err.message : undefined)
  }
  const nonce = validateNonce(rec.nonce)
  const issued = parseTimestamp(rec.issuedAt)
  const expires = parseTimestamp(rec.expiresAt)
  if (expires <= issued || expires - issued > AUTH_MAX_LIFETIME_MS) {
    throw invalid('Sign-in requests may last at most 10 minutes.')
  }
  if (issued > now + AUTH_FUTURE_SKEW_MS) {
    throw invalid('The sign-in request is dated in the future.')
  }
  if (expires <= now) {
    throw new WalletConnectError('expired')
  }
  const action = rec.action === undefined ? 'login' : rec.action
  if (typeof action !== 'string' || !(AUTH_ACTIONS as readonly string[]).includes(action)) {
    throw invalid('Invalid authentication action.')
  }
  const statement = rec.statement === undefined ? undefined : validateStatement(rec.statement)
  const requestedChains = validateRequestedChains(rec.requestedChains)
  const requestedCustomerInfo = validateRequestedCustomerInfo(rec.requestedCustomerInfo)
  return Object.freeze({
    protocol: BROWSER_CONNECT_PROTOCOL,
    id: rec.id as string,
    method: 'wallet_authenticate',
    nonce,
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

export function errorResponse(
  id: string,
  error: unknown,
  walletName?: string,
): BrowserConnectResponse<never> {
  const messages = walletName ? createWalletConnectMessages(walletName) : WALLET_CONNECT_ERROR_MESSAGES
  const failure =
    error instanceof WalletConnectError
      ? error
      : new WalletConnectError('invalid_request', messages.invalid_request)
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

function validateCallbackUrl(
  callback: unknown,
  origin: string,
  allowLoopbackHttp: boolean,
): string {
  if (typeof callback !== 'string' || callback.length === 0 || callback.length > 1024) {
    throw invalid('Invalid callback URL.')
  }
  let url: URL
  try {
    url = new URL(callback)
  } catch {
    throw invalid('Invalid callback URL.')
  }
  if (url.username || url.password || url.hash) {
    throw invalid('Callback URL must not include credentials or a fragment.')
  }
  const schemeOk = url.protocol === 'https:' || (allowLoopbackHttp && isLoopbackOrigin(url.origin))
  if (!schemeOk || url.origin !== origin) {
    throw new WalletConnectError(
      'origin_mismatch',
      'The callback URL must match the website origin over HTTPS.',
    )
  }
  return url.href
}

function validateUriFieldLists(
  requestedFields: readonly string[] | undefined,
  requiredFields: readonly string[] | undefined,
): {
  readonly requestedFields?: readonly CustomerInfoField[]
  readonly requiredFields?: readonly CustomerInfoField[]
} {
  if (requiredFields && requiredFields.length > 0 && (!requestedFields || requestedFields.length === 0)) {
    throw invalid('requiredFields requires requestedFields.')
  }
  if (!requestedFields || requestedFields.length === 0) {
    return {}
  }
  const validated = validateRequestedCustomerInfo({
    fields: requestedFields,
    ...(requiredFields && requiredFields.length > 0 ? { required: requiredFields } : {}),
  })!
  return {
    requestedFields: validated.fields,
    ...(validated.required ? { requiredFields: validated.required } : {}),
  }
}

/** Build a `lotus-auth://auth/v1?...` URI for mobile QR or deep-link auth. */
export function createLotusAuthUri(params: LotusAuthUriParams): string {
  const origin = normalizeOrigin(params.origin)
  const action = params.action ?? 'login'
  formatAuthChallenge({
    origin,
    nonce: params.nonce,
    issuedAt: params.issuedAt,
    expiresAt: params.expiresAt,
    action,
  })
  const callback = validateCallbackUrl(params.callback, origin, isLoopbackOrigin(origin))
  const chains = validateRequestedChains(params.requestedChains)
  const fields = validateUriFieldLists(params.requestedFields, params.requiredFields)
  const search = new URLSearchParams()
  search.set('origin', origin)
  search.set('nonce', params.nonce)
  search.set('issuedAt', params.issuedAt)
  search.set('expiresAt', params.expiresAt)
  search.set('action', action)
  search.set('callback', callback)
  if (params.statement !== undefined) {
    search.set('statement', validateStatement(params.statement))
  }
  if (chains?.length) search.set('requestedChains', chains.join(','))
  if (fields.requestedFields?.length) search.set('requestedFields', fields.requestedFields.join(','))
  if (fields.requiredFields?.length) search.set('requiredFields', fields.requiredFields.join(','))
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
  if (parsed.protocol !== 'lotus-auth:' || parsed.host !== 'auth' || parsed.pathname !== '/v1') {
    throw invalid('Unsupported lotus-auth URI.')
  }
  const origin = normalizeOrigin(parsed.searchParams.get('origin'))
  const allowLoopback = options.allowLoopbackHttp === true && isLoopbackOrigin(origin)
  const callback = validateCallbackUrl(parsed.searchParams.get('callback'), origin, allowLoopback)
  const nonce = parsed.searchParams.get('nonce') ?? ''
  const issuedAt = parsed.searchParams.get('issuedAt') ?? ''
  const expiresAt = parsed.searchParams.get('expiresAt') ?? ''
  const action = (parsed.searchParams.get('action') ?? 'login') as AuthAction
  const statement = parsed.searchParams.get('statement') ?? undefined
  const chainsRaw = parsed.searchParams.get('requestedChains')
  const requestedChains = chainsRaw !== null ? chainsRaw.split(',').filter(Boolean) : undefined
  if (chainsRaw !== null && (!requestedChains || requestedChains.length === 0)) {
    throw invalid('Invalid requestedChains.')
  }
  const fieldsRaw = parsed.searchParams.get('requestedFields')
  const requiredRaw = parsed.searchParams.get('requiredFields')
  const rawRequestedFields = fieldsRaw !== null ? fieldsRaw.split(',').filter(Boolean) : undefined
  const rawRequiredFields = requiredRaw !== null ? requiredRaw.split(',').filter(Boolean) : undefined
  if (fieldsRaw !== null && (!rawRequestedFields || rawRequestedFields.length === 0)) {
    throw invalid('Invalid requestedFields.')
  }
  if (requiredRaw !== null && (!rawRequiredFields || rawRequiredFields.length === 0)) {
    throw invalid('Invalid requiredFields.')
  }
  const validatedFields = validateUriFieldLists(rawRequestedFields, rawRequiredFields)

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
      ...(validatedFields.requestedFields
        ? {
            requestedCustomerInfo: {
              fields: validatedFields.requestedFields,
              ...(validatedFields.requiredFields
                ? { required: validatedFields.requiredFields }
                : {}),
            },
          }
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
    ...(validatedFields.requestedFields === undefined
      ? {}
      : { requestedFields: validatedFields.requestedFields }),
    ...(validatedFields.requiredFields === undefined
      ? {}
      : { requiredFields: validatedFields.requiredFields }),
  })
}

export const LOTUS_TOKEN_CAIP19_NAMESPACE = 'lrc20' as const
export const LOTUS_TOKEN_ID_RE = /^[0-9a-fA-F]{64}$/
export const BURN_COMMITMENT_HEX_RE = /^[0-9a-fA-F]{64}$/
export const ZERO_TOKEN_ID =
  '0000000000000000000000000000000000000000000000000000000000000000' as const

const CAIP19_NAMESPACE_RE = /^[-a-z0-9]{3,8}$/
const CAIP19_REFERENCE_RE = /^[-.%a-zA-Z0-9]{1,128}$/
const LOTUS_TOKEN_CAIP19_NAMESPACES: ReadonlySet<string> = new Set(['lrc20', 'token', 'lotus'])
const MAX_INTENT_MEMO_LENGTH = 140
const MAX_INTENT_ORDER_ID_LENGTH = 128
const CONTRACT_IDENTIFIER_RE = /^[A-Za-z_][A-Za-z_0-9]{0,63}$/
const HEX_32_RE = /^[0-9a-fA-F]{64}$/
const MAX_CONTRACT_INPUTS = 16
const MAX_TOTAL_INPUTS = 256
const MAX_CONTRACT_OUTPUTS = 64
const MAX_U32 = 0xffffffff
const MAX_U64 = (1n << 64n) - 1n
// The node's output bounds (C09): branches per output, paths per output; a
// path holds at most MAX_OUTPUT_BRANCHES indices, each below it.
const MAX_OUTPUT_BRANCHES = 4
const MAX_OUTPUT_PATHS = 6

export const SESSION_ALLOWANCE_ALLOWED_KINDS = Object.freeze([
  'payment',
  'burn',
  'contractCall',
] as const)
export type SessionAllowanceKind = (typeof SESSION_ALLOWANCE_ALLOWED_KINDS)[number]
export const SESSION_ALLOWANCE_DEFAULT_TTL_MS = 60 * 60 * 1000
export const SESSION_ALLOWANCE_MAX_TTL_MS = 24 * 60 * 60 * 1000
export const SESSION_ALLOWANCE_MAX_BRANCH_ROOTS = 32
export const SESSION_ALLOWANCE_MAX_METHODS = 32
export const SESSION_ALLOWANCE_MAX_LABEL_LENGTH = 80

export const TRADE_PREVIEW_ROUTE_LABELS = Object.freeze([
  'AMM',
  'Limit Book',
  'Cross-Chain',
] as const)
export type TradePreviewRouteLabel = (typeof TRADE_PREVIEW_ROUTE_LABELS)[number]

export const TRADE_PREVIEW_PREDICTION_SIDES = Object.freeze(['YES', 'NO'] as const)
export type TradePreviewPredictionSide = (typeof TRADE_PREVIEW_PREDICTION_SIDES)[number]

export const TRADE_PREVIEW_PREDICTION_ACTIONS = Object.freeze(['buy', 'sell', 'redeem'] as const)
export type TradePreviewPredictionAction = (typeof TRADE_PREVIEW_PREDICTION_ACTIONS)[number]

export interface ValidatedSwapTradePreview {
  readonly kind: 'swap'
  readonly payAsset: string
  readonly payAmountAtoms: string
  readonly payDisplay: string
  readonly receiveAsset: string
  readonly receiveAmountAtoms: string
  readonly receiveMinAtoms: string
  readonly receiveDisplay: string
  readonly slippageBps: number
  readonly poolFeeBps: number
  readonly routeLabel: TradePreviewRouteLabel
  readonly verifiedToken?: boolean
  readonly safetySummary?: string
}

export interface ValidatedPredictionTradePreview {
  readonly kind: 'prediction'
  readonly marketTitle: string
  readonly side: TradePreviewPredictionSide
  readonly action: TradePreviewPredictionAction
  readonly priceCents: number
  readonly costAtoms: string
  readonly maxPayoutAtoms: string
  readonly resolvesAtUnix: number
  readonly oracleName: string
  readonly refundAfterUnix: number
}

export type ValidatedContractCallTradePreview =
  | ValidatedSwapTradePreview
  | ValidatedPredictionTradePreview

export interface ValidatedSessionAllowancePayload {
  readonly caip2?: string
  readonly maxPerTxAtoms: bigint
  readonly maxPerCallAtoms?: bigint
  readonly maxTotalAtoms: bigint
  readonly allowedKinds: readonly SessionAllowanceKind[]
  readonly allowedContractRoots?: readonly string[]
  readonly allowedBranchRoots?: readonly string[]
  readonly allowedMethods?: readonly string[]
  readonly expiresAt: number
  readonly label?: string
}

export interface ValidatedSessionAllowanceRequest extends ValidatedSessionAllowancePayload {
  readonly protocol: typeof BROWSER_CONNECT_PROTOCOL
  readonly id: string
  readonly method: 'wallet_requestSessionAllowance'
}

export interface ValidatedSessionAllowanceControlRequest {
  readonly protocol: typeof BROWSER_CONNECT_PROTOCOL
  readonly id: string
  readonly method: 'wallet_revokeSessionAllowance' | 'wallet_getSessionAllowanceStatus'
}

export interface ParsedCaip19Asset {
  readonly raw: string
  readonly chainId: string
  readonly namespace: string
  readonly reference: string
}

export interface ParsedLotusTokenAsset {
  readonly tokenId: string
  readonly caip19?: string
  readonly chainId?: string
  readonly namespace?: string
}

export interface ValidatedPaymentIntent {
  readonly kind: 'payment'
  readonly recipient: string
  readonly amountAtoms: bigint
  readonly asset?: string
  readonly memo?: string
  readonly orderId?: string
  readonly expiresAt?: number
  readonly acceptedCouponTokenIds?: readonly string[]
  readonly couponDiscountXpi?: string
}

export interface ValidatedBurnIntent {
  readonly kind: 'burn'
  readonly amountAtoms: bigint
  readonly asset?: string
  readonly commitmentHex?: string
  readonly memo?: string
  readonly orderId?: string
  readonly expiresAt?: number
}

export interface ValidatedContractCallOutput {
  readonly value: bigint
  readonly branches?: readonly string[]
  readonly paths?: readonly (readonly number[])[]
  readonly recipient?: string
  readonly asset?: string
  readonly stateRoot?: string
  readonly burn?: boolean
}

/** One contract invocation: the artifact, the method it calls and its arguments. */
export interface ValidatedContractCallWitness {
  readonly artifact: Record<string, unknown>
  readonly method: string
  readonly args: Record<string, bigint | boolean | number | string | Uint8Array | null>
}

/** How a contract input is spent: a path of the coin and one witness per branch on it. */
export interface ValidatedContractCallSpend {
  readonly path: readonly number[]
  readonly witnesses: readonly ValidatedContractCallWitness[]
}

export interface ValidatedContractCallInput {
  readonly prevTxid: string
  readonly prevIndex: number
  readonly sequence: number
  readonly coin?: ValidatedContractCallOutput
  /** Absent: the input runs the intent's top-level artifact, method and args alone. */
  readonly spend?: ValidatedContractCallSpend
}

export interface ValidatedContractCallRead {
  readonly prevTxid: string
  readonly prevIndex: number
}

export interface ValidatedGetFundingOutpointRequest {
  readonly protocol: typeof BROWSER_CONNECT_PROTOCOL
  readonly id: string
  readonly method: 'wallet_getFundingOutpoint'
  readonly caip2: string
  readonly minAtoms?: bigint
}

export interface ValidatedContractCallIntent {
  readonly kind: 'contractCall'
  readonly artifact: Record<string, unknown>
  readonly method: string
  readonly args: Record<string, bigint | boolean | number | string | Uint8Array | null>
  readonly contractInputs?: readonly ValidatedContractCallInput[]
  readonly mintInputs?: readonly ValidatedContractCallWitness[]
  readonly requiredWalletOutpoints?: readonly ValidatedContractCallRead[]
  readonly reads?: readonly ValidatedContractCallRead[]
  readonly outputs?: readonly ValidatedContractCallOutput[]
  readonly lock?: bigint
  readonly maxFeeAtoms?: bigint
  readonly tradePreview?: ValidatedContractCallTradePreview
  readonly tokenMetadata?: readonly Record<string, unknown>[]
  readonly memo?: string
  readonly orderId?: string
  readonly expiresAt?: number
}

export interface ValidatedFulfillIntentRequest {
  readonly protocol: typeof BROWSER_CONNECT_PROTOCOL
  readonly id: string
  readonly method: 'wallet_fulfillIntent'
  readonly caip2: string
  readonly broadcast: boolean
  readonly intent:
    | ValidatedPaymentIntent
    | ValidatedBurnIntent
    | ValidatedContractCallIntent
    | Record<string, unknown>
  readonly requestedCustomerInfo?: RequestedCustomerInfo
  readonly sessionAllowance?: ValidatedSessionAllowancePayload
}

/**
 * Validate a canonical CAIP-19 asset identifier (`<caip2>/<namespace>:<reference>`).
 * When `expectedCaip2` is provided, rejects cross-chain asset identifiers.
 */
export function validateCaip19AssetId(
  value: unknown,
  expectedCaip2?: string,
): ParsedCaip19Asset {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256 || value.trim() !== value) {
    throw invalid('Invalid CAIP-19 asset identifier.')
  }
  const slashIdx = value.indexOf('/')
  if (slashIdx <= 0 || value.indexOf('/', slashIdx + 1) !== -1) {
    throw invalid('CAIP-19 asset identifier must have the form <caip2>/<namespace>:<reference>.')
  }
  const chainId = validateCaip2ChainId(value.slice(0, slashIdx))
  if (expectedCaip2 !== undefined && chainId !== expectedCaip2) {
    throw invalid(`CAIP-19 asset chain "${chainId}" does not match request caip2 "${expectedCaip2}".`)
  }
  const assetPart = value.slice(slashIdx + 1)
  const colonIdx = assetPart.indexOf(':')
  if (colonIdx <= 0 || assetPart.indexOf(':', colonIdx + 1) !== -1) {
    throw invalid('CAIP-19 asset part must have the form <namespace>:<reference>.')
  }
  const namespace = assetPart.slice(0, colonIdx)
  const reference = assetPart.slice(colonIdx + 1)
  if (!CAIP19_NAMESPACE_RE.test(namespace) || !CAIP19_REFERENCE_RE.test(reference)) {
    throw invalid('Invalid CAIP-19 asset namespace or reference.')
  }
  return Object.freeze({ raw: value, chainId, namespace, reference })
}

/**
 * Format a canonical CAIP-19 asset URI for a Lotus native LRC-20 token:
 * `<caip2>/lrc20:<64-hex-tokenId>`.
 */
export function formatLotusTokenCaip19(caip2: string, tokenId: string): string {
  const validChain = validateCaip2ChainId(caip2)
  if (typeof tokenId !== 'string' || !LOTUS_TOKEN_ID_RE.test(tokenId)) {
    throw invalid('Lotus tokenId must be a 64-character hex string.')
  }
  const normalized = tokenId.toLowerCase()
  if (normalized === ZERO_TOKEN_ID) {
    throw invalid('Lotus tokenId must be non-zero.')
  }
  return `${validChain}/${LOTUS_TOKEN_CAIP19_NAMESPACE}:${normalized}`
}

/**
 * Parse a Lotus native token identifier from either a CAIP-19 URI
 * (`<caip2>/lrc20:<64-hex>` / `<caip2>/token:<64-hex>` / `<caip2>/lotus:<64-hex>`)
 * or a raw 64-hex non-zero tokenId. Rejects zero tokenIds and cross-chain mismatches.
 */
export function parseLotusTokenAsset(
  value: unknown,
  expectedCaip2?: string,
): ParsedLotusTokenAsset {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw invalid('Invalid Lotus token asset identifier.')
  }
  if (value.includes('/')) {
    const parsed = validateCaip19AssetId(value, expectedCaip2)
    if (!LOTUS_TOKEN_CAIP19_NAMESPACES.has(parsed.namespace)) {
      throw invalid(`Unsupported Lotus token CAIP-19 namespace: ${parsed.namespace}`)
    }
    if (!LOTUS_TOKEN_ID_RE.test(parsed.reference)) {
      throw invalid('Lotus token CAIP-19 reference must be a 64-character hex tokenId.')
    }
    const tokenId = parsed.reference.toLowerCase()
    if (tokenId === ZERO_TOKEN_ID) {
      throw invalid('Lotus tokenId must be non-zero.')
    }
    return Object.freeze({
      tokenId,
      caip19: `${parsed.chainId}/${parsed.namespace}:${tokenId}`,
      chainId: parsed.chainId,
      namespace: parsed.namespace,
    })
  }
  if (!LOTUS_TOKEN_ID_RE.test(value)) {
    throw invalid('Lotus token asset must be a CAIP-19 URI or a 64-character hex tokenId.')
  }
  const tokenId = value.toLowerCase()
  if (tokenId === ZERO_TOKEN_ID) {
    throw invalid('Lotus tokenId must be non-zero.')
  }
  return Object.freeze({ tokenId })
}

/**
 * Validate an optional `asset` field on chain-agnostic `payment` or `burn` intents.
 * Accepts either a canonical CAIP-19 asset ID (matching `expectedCaip2` when given)
 * or a raw 64-hex non-zero Lotus tokenId (normalized to lowercase).
 */
export function validateAssetIdentifier(value: unknown, expectedCaip2?: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw invalid('Asset identifier must be a non-empty string without surrounding whitespace.')
  }
  if (value.includes('/')) {
    const parsed = validateCaip19AssetId(value, expectedCaip2)
    if (LOTUS_TOKEN_CAIP19_NAMESPACES.has(parsed.namespace)) {
      return parseLotusTokenAsset(value, expectedCaip2).caip19!
    }
    return parsed.raw
  }
  return parseLotusTokenAsset(value, expectedCaip2).tokenId
}

/**
 * Validate a 32-byte (64-character hex) `IS_BURN` content-hash commitment and
 * normalize it to lowercase hex.
 */
export function validateCommitmentHex(value: unknown): string {
  if (typeof value !== 'string' || !BURN_COMMITMENT_HEX_RE.test(value)) {
    throw invalid('Burn commitmentHex must be a 64-character hex string (32 bytes).')
  }
  return value.toLowerCase()
}

function parseIntentAmountAtoms(value: unknown, allowZero: boolean, label: string): bigint {
  let atoms: bigint | null = null
  if (typeof value === 'bigint') {
    atoms = value
  } else if (typeof value === 'number' && Number.isSafeInteger(value)) {
    atoms = BigInt(value)
  } else if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    atoms = BigInt(value.trim())
  }
  if (atoms === null || (allowZero ? atoms < 0n : atoms <= 0n)) {
    throw invalid(
      allowZero
        ? `${label} amountAtoms must be a non-negative integer in base units.`
        : `${label} amountAtoms must be a positive integer in base units.`,
    )
  }
  return atoms
}

function validateIntentCommonMetadata(
  obj: Record<string, unknown>,
  label: string,
  now: number,
): { memo?: string; orderId?: string; expiresAt?: number } {
  let memo: string | undefined
  if (obj.memo !== undefined) {
    if (
      typeof obj.memo !== 'string' ||
      obj.memo.length > MAX_INTENT_MEMO_LENGTH ||
      FORBIDDEN_TEXT_RE.test(obj.memo)
    ) {
      throw invalid(`${label} memo must be a single-line string of at most ${MAX_INTENT_MEMO_LENGTH} characters.`)
    }
    memo = obj.memo
  }
  let orderId: string | undefined
  if (obj.orderId !== undefined) {
    if (
      typeof obj.orderId !== 'string' ||
      obj.orderId.length === 0 ||
      obj.orderId.length > MAX_INTENT_ORDER_ID_LENGTH ||
      FORBIDDEN_TEXT_RE.test(obj.orderId)
    ) {
      throw invalid(`${label} orderId must be a string of 1..${MAX_INTENT_ORDER_ID_LENGTH} characters.`)
    }
    orderId = obj.orderId
  }
  let expiresAt: number | undefined
  if (obj.expiresAt !== undefined) {
    if (typeof obj.expiresAt !== 'number' || !Number.isFinite(obj.expiresAt)) {
      throw invalid(`Invalid ${label.toLowerCase()} expiresAt.`)
    }
    if (obj.expiresAt <= now) {
      throw new WalletConnectError('expired', `${label} quote has expired.`)
    }
    expiresAt = obj.expiresAt
  }
  return { memo, orderId, expiresAt }
}

/**
 * Validate a `kind: 'payment'` intent payload (native currency or CAIP-19 / tokenId asset).
 */
export function validatePaymentIntent(
  intent: unknown,
  expectedCaip2?: string,
  now = Date.now(),
): ValidatedPaymentIntent {
  const obj = assertPlainRecord(intent, 'Invalid payment intent.')
  if (obj.kind !== 'payment') {
    throw invalid('Payment intent must have kind: "payment".')
  }
  if (typeof obj.recipient !== 'string' || obj.recipient.trim().length === 0) {
    throw invalid('Missing payment recipient.')
  }
  const recipient = obj.recipient.trim()
  const amountAtoms = parseIntentAmountAtoms(obj.amountAtoms, false, 'Payment')
  const asset =
    obj.asset !== undefined ? validateAssetIdentifier(obj.asset, expectedCaip2) : undefined
  const { memo, orderId, expiresAt } = validateIntentCommonMetadata(obj, 'Payment', now)
  let acceptedCouponTokenIds: readonly string[] | undefined
  if (obj.acceptedCouponTokenIds !== undefined) {
    if (
      !Array.isArray(obj.acceptedCouponTokenIds) ||
      obj.acceptedCouponTokenIds.length === 0 ||
      obj.acceptedCouponTokenIds.length > 32
    ) {
      throw invalid('Payment acceptedCouponTokenIds must be an array of 1..32 64-hex token IDs.')
    }
    const seen = new Set<string>()
    const normalized: string[] = []
    for (const rawId of obj.acceptedCouponTokenIds) {
      if (typeof rawId !== 'string' || !HEX_32_RE.test(rawId.toLowerCase())) {
        throw invalid('Payment acceptedCouponTokenIds entries must be 64-character hex strings.')
      }
      const lower = rawId.toLowerCase()
      if (!seen.has(lower)) {
        seen.add(lower)
        normalized.push(lower)
      }
    }
    acceptedCouponTokenIds = Object.freeze(normalized)
  }
  let couponDiscountXpi: string | undefined
  if (obj.couponDiscountXpi !== undefined) {
    if (typeof obj.couponDiscountXpi !== 'string') {
      throw invalid('Payment couponDiscountXpi must be a string.')
    }
    const trimmed = obj.couponDiscountXpi.trim()
    // eslint-disable-next-line no-control-regex
    if (trimmed.length === 0 || trimmed.length > 32 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
      throw invalid('Payment couponDiscountXpi must be 1..32 printable characters.')
    }
    couponDiscountXpi = trimmed
  }
  return Object.freeze({
    kind: 'payment',
    recipient,
    amountAtoms,
    ...(asset !== undefined ? { asset } : {}),
    ...(memo !== undefined ? { memo } : {}),
    ...(orderId !== undefined ? { orderId } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    ...(acceptedCouponTokenIds !== undefined ? { acceptedCouponTokenIds } : {}),
    ...(couponDiscountXpi !== undefined ? { couponDiscountXpi } : {}),
  })
}

/**
 * Validate a `kind: 'burn'` intent payload (`IS_BURN` native XPI or token burn,
 * with optional 32-byte `commitmentHex`).
 * Zero-value (`0n`) burns are permitted only for native currency commitments
 * (when `commitmentHex` is set and `asset` is omitted).
 */
export function validateBurnIntent(
  intent: unknown,
  expectedCaip2?: string,
  now = Date.now(),
): ValidatedBurnIntent {
  const obj = assertPlainRecord(intent, 'Invalid burn intent.')
  if (obj.kind !== 'burn') {
    throw invalid('Burn intent must have kind: "burn".')
  }
  const asset =
    obj.asset !== undefined ? validateAssetIdentifier(obj.asset, expectedCaip2) : undefined
  const commitmentHex =
    obj.commitmentHex !== undefined ? validateCommitmentHex(obj.commitmentHex) : undefined
  const allowZero = commitmentHex !== undefined && asset === undefined
  const rawAmount = obj.amountAtoms !== undefined ? obj.amountAtoms : allowZero ? 0n : undefined
  const amountAtoms = parseIntentAmountAtoms(rawAmount, allowZero, 'Burn')
  const { memo, orderId, expiresAt } = validateIntentCommonMetadata(obj, 'Burn', now)
  return Object.freeze({
    kind: 'burn',
    amountAtoms,
    ...(asset !== undefined ? { asset } : {}),
    ...(commitmentHex !== undefined ? { commitmentHex } : {}),
    ...(memo !== undefined ? { memo } : {}),
    ...(orderId !== undefined ? { orderId } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
  })
}

function validateHex32(value: unknown, label: string): string {
  if (typeof value !== 'string' || !HEX_32_RE.test(value)) {
    throw invalid(`${label} must be a 64-character hex string (32 bytes).`)
  }
  return value.toLowerCase()
}

function validateU32(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > MAX_U32) {
    throw invalid(`${label} must be a 32-bit unsigned integer.`)
  }
  return value
}

function validateContractCallOutput(
  raw: unknown,
  expectedCaip2: string | undefined,
  label: string,
): ValidatedContractCallOutput {
  const obj = assertPlainRecord(raw, `Invalid ${label}.`)
  const value = parseIntentAmountAtoms(obj.value, true, label)
  let branches: readonly string[] | undefined
  if (obj.branches !== undefined) {
    if (!Array.isArray(obj.branches) || obj.branches.length === 0 || obj.branches.length > MAX_OUTPUT_BRANCHES) {
      throw invalid(`${label} branches must be an array of 1..${MAX_OUTPUT_BRANCHES} 32-byte hex roots.`)
    }
    branches = Object.freeze(
      obj.branches.map((entry, idx) => validateHex32(entry, `${label}.branches[${idx}]`)),
    )
  }
  let recipient: string | undefined
  if (obj.recipient !== undefined) {
    if (typeof obj.recipient !== 'string' || obj.recipient.trim().length === 0) {
      throw invalid(`${label} recipient must be a non-empty string.`)
    }
    recipient = obj.recipient.trim()
  }
  if (!branches && !recipient) {
    throw invalid(`${label} must specify either branches or recipient.`)
  }
  let paths: readonly (readonly number[])[] | undefined
  if (obj.paths !== undefined) {
    if (!Array.isArray(obj.paths) || obj.paths.length > MAX_OUTPUT_PATHS) {
      throw invalid(`${label} paths must be an array of at most ${MAX_OUTPUT_PATHS} branch paths.`)
    }
    paths = Object.freeze(
      obj.paths.map((path, pathIdx) => {
        if (!Array.isArray(path) || path.length === 0 || path.length > MAX_OUTPUT_BRANCHES) {
          throw invalid(`${label}.paths[${pathIdx}] must be a non-empty array of branch indices.`)
        }
        return Object.freeze(
          path.map((idx) => {
            if (typeof idx !== 'number' || !Number.isSafeInteger(idx) || idx < 0 || idx >= MAX_OUTPUT_BRANCHES) {
              throw invalid(`${label}.paths[${pathIdx}] contains an invalid branch index.`)
            }
            return idx
          }),
        )
      }),
    )
  }
  const rawAsset = obj.asset ?? obj.tokenId
  const asset =
    rawAsset !== undefined ? validateAssetIdentifier(rawAsset, expectedCaip2) : undefined
  const stateRoot =
    obj.stateRoot !== undefined ? validateHex32(obj.stateRoot, `${label}.stateRoot`) : undefined
  if (obj.burn !== undefined && typeof obj.burn !== 'boolean') {
    throw invalid(`${label}.burn must be a boolean.`)
  }
  return Object.freeze({
    value,
    ...(branches !== undefined ? { branches } : {}),
    ...(paths !== undefined ? { paths } : {}),
    ...(recipient !== undefined ? { recipient } : {}),
    ...(asset !== undefined ? { asset } : {}),
    ...(stateRoot !== undefined ? { stateRoot } : {}),
    ...(obj.burn !== undefined ? { burn: obj.burn } : {}),
  })
}

type ContractCallArgs = Record<string, bigint | boolean | number | string | Uint8Array | null>

/**
 * Validate one contract invocation: a `lotus/contract-artifact/2` artifact,
 * the method it calls and that method's arguments. The intent's top-level
 * `artifact`/`method`/`args` and every witness of a `spend` share this rule.
 */
function validateContractCallWitness(
  obj: Record<string, unknown>,
  label: string,
): ValidatedContractCallWitness {
  const rawArtifact = obj.artifact
  if (
    rawArtifact === null ||
    typeof rawArtifact !== 'object' ||
    Array.isArray(rawArtifact) ||
    (Object.getPrototypeOf(rawArtifact) !== Object.prototype &&
      Object.getPrototypeOf(rawArtifact) !== null)
  ) {
    throw invalid(`${label} artifact must be a plain object.`)
  }
  const artifact = rawArtifact as Record<string, unknown>
  if (Object.prototype.hasOwnProperty.call(artifact, '__proto__') || Object.prototype.hasOwnProperty.call(artifact, 'prototype')) {
    throw invalid(`Forbidden prototype key in ${label} artifact.`)
  }
  if (
    Object.prototype.hasOwnProperty.call(artifact, 'constructor') &&
    !Array.isArray(artifact.constructor)
  ) {
    throw invalid(`${label} artifact constructor must be an array.`)
  }
  if (artifact.schema !== 'lotus/contract-artifact/2') {
    throw invalid(`${label} artifact must have schema "lotus/contract-artifact/2".`)
  }
  if (typeof artifact.contract !== 'string' || !CONTRACT_IDENTIFIER_RE.test(artifact.contract)) {
    throw invalid(`${label} artifact has an invalid contract name.`)
  }
  if (!Array.isArray(artifact.methods) || artifact.methods.length === 0) {
    throw invalid(`${label} artifact must declare at least one method.`)
  }
  const policy = assertPlainRecord(artifact.policy, `${label} artifact is missing policy.`)
  validateHex32(policy.root, `${label} artifact.policy.root`)

  if (typeof obj.method !== 'string' || !CONTRACT_IDENTIFIER_RE.test(obj.method)) {
    throw invalid(`${label} method must be a valid identifier.`)
  }

  const args: ContractCallArgs = {}
  if (obj.args !== undefined) {
    const rawArgs = assertPlainRecord(obj.args, `${label} args must be a plain object.`)
    for (const [key, value] of Object.entries(rawArgs)) {
      if (!CONTRACT_IDENTIFIER_RE.test(key)) {
        throw invalid(`Invalid ${label} argument name: ${key}`)
      }
      if (
        value === null ||
        typeof value === 'bigint' ||
        typeof value === 'boolean' ||
        typeof value === 'string' ||
        value instanceof Uint8Array
      ) {
        args[key] = value
      } else if (typeof value === 'number' && Number.isSafeInteger(value)) {
        args[key] = value
      } else {
        throw invalid(`Unsupported ${label} argument value for "${key}".`)
      }
    }
  }
  return Object.freeze({ artifact, method: obj.method, args })
}

/**
 * Validate a contract input's `spend`: the path of the spent coin it takes
 * (strictly increasing branch indices) and one witness per branch on that
 * path, witness `j` invoking branch `path[j]` (transactions.md, spend inputs).
 */
function validateContractCallSpend(raw: unknown, label: string): ValidatedContractCallSpend {
  const obj = assertPlainRecord(raw, `Invalid ${label}.`)
  const rawPath = obj.path
  if (!Array.isArray(rawPath) || rawPath.length === 0 || rawPath.length > MAX_OUTPUT_BRANCHES) {
    throw invalid(`${label}.path must be an array of 1..${MAX_OUTPUT_BRANCHES} branch indices.`)
  }
  const path = Object.freeze(
    rawPath.map((idx, pos) => {
      if (
        typeof idx !== 'number' ||
        !Number.isSafeInteger(idx) ||
        idx < 0 ||
        idx >= MAX_OUTPUT_BRANCHES ||
        (pos > 0 && idx <= (rawPath[pos - 1] as number))
      ) {
        throw invalid(`${label}.path must hold strictly increasing branch indices below ${MAX_OUTPUT_BRANCHES}.`)
      }
      return idx
    }),
  )
  if (!Array.isArray(obj.witnesses)) {
    throw invalid(`${label}.witnesses must be an array.`)
  }
  if (obj.witnesses.length !== path.length) {
    throw invalid(
      `${label} has ${obj.witnesses.length} witnesses for a path of ${path.length} branches; it needs one witness per branch.`,
    )
  }
  const witnesses = Object.freeze(
    obj.witnesses.map((entry, idx) => {
      const witnessLabel = `${label}.witnesses[${idx}]`
      let witness: Record<string, unknown>
      try {
        witness = assertPlainRecord(entry, `Invalid ${witnessLabel}.`)
      } catch {
        throw invalid(`Invalid ${witnessLabel}: expected a plain object.`)
      }
      return validateContractCallWitness(witness, witnessLabel)
    }),
  )
  return Object.freeze({ path, witnesses })
}

function validateContractCallInput(
  raw: unknown,
  expectedCaip2: string | undefined,
  index: number,
): ValidatedContractCallInput {
  const label = `contractInputs[${index}]`
  const obj = assertPlainRecord(raw, `Invalid ${label}.`)
  const prevTxid = validateHex32(obj.prevTxid, `${label}.prevTxid`)
  const prevIndex = validateU32(obj.prevIndex, `${label}.prevIndex`)
  const sequence =
    obj.sequence !== undefined ? validateU32(obj.sequence, `${label}.sequence`) : MAX_U32
  const coin =
    obj.coin !== undefined
      ? validateContractCallOutput(obj.coin, expectedCaip2, `${label}.coin`)
      : undefined
  const spend =
    obj.spend !== undefined ? validateContractCallSpend(obj.spend, `${label}.spend`) : undefined
  return Object.freeze({
    prevTxid,
    prevIndex,
    sequence,
    ...(coin !== undefined ? { coin } : {}),
    ...(spend !== undefined ? { spend } : {}),
  })
}

function validateContractCallRead(raw: unknown, index: number): ValidatedContractCallRead {
  const label = `reads[${index}]`
  let obj: Record<string, unknown>
  try {
    obj = assertPlainRecord(raw, `Invalid ${label}.`)
  } catch (err) {
    throw invalid(err instanceof Error ? err.message : `Invalid ${label}.`)
  }
  const prevTxid = validateHex32(obj.prevTxid, `${label}.prevTxid`)
  const prevIndex = validateU32(obj.prevIndex, `${label}.prevIndex`)
  return Object.freeze({ prevTxid, prevIndex })
}

function validatePreviewText(
  value: unknown,
  label: string,
  maxLength: number,
): string {
  if (
    typeof value !== 'string' ||
    value.trim().length === 0 ||
    value.length > maxLength ||
    FORBIDDEN_TEXT_RE.test(value)
  ) {
    throw invalid(`${label} must be a single-line string of 1..${maxLength} characters.`)
  }
  return value.trim()
}

function validateBps(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 10_000) {
    throw invalid(`${label} must be an integer between 0 and 10000 basis points.`)
  }
  return value
}

function validateUnixSeconds(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw invalid(`${label} must be a positive integer Unix timestamp in seconds.`)
  }
  return value
}

/**
 * Validate structured market trade preview metadata attached to a `contractCall`
 * intent (`kind: 'swap'` or `kind: 'prediction'`).
 */
export function validateContractCallTradePreview(
  preview: unknown,
): ValidatedContractCallTradePreview {
  const obj = assertPlainRecord(preview, 'Invalid contractCall tradePreview.')
  if (obj.kind === 'swap') {
    const payAsset = validatePreviewText(obj.payAsset, 'tradePreview.payAsset', 128)
    const payAmountAtoms = parseIntentAmountAtoms(
      obj.payAmountAtoms,
      false,
      'tradePreview.payAmountAtoms',
    )
    const payDisplay = validatePreviewText(obj.payDisplay, 'tradePreview.payDisplay', 80)
    const receiveAsset = validatePreviewText(obj.receiveAsset, 'tradePreview.receiveAsset', 128)
    const receiveAmountAtoms = parseIntentAmountAtoms(
      obj.receiveAmountAtoms,
      false,
      'tradePreview.receiveAmountAtoms',
    )
    const receiveMinAtoms = parseIntentAmountAtoms(
      obj.receiveMinAtoms,
      true,
      'tradePreview.receiveMinAtoms',
    )
    if (receiveMinAtoms > receiveAmountAtoms) {
      throw invalid('tradePreview.receiveMinAtoms cannot exceed tradePreview.receiveAmountAtoms.')
    }
    const receiveDisplay = validatePreviewText(
      obj.receiveDisplay,
      'tradePreview.receiveDisplay',
      80,
    )
    const slippageBps = validateBps(obj.slippageBps, 'tradePreview.slippageBps')
    const poolFeeBps = validateBps(obj.poolFeeBps, 'tradePreview.poolFeeBps')
    if (
      typeof obj.routeLabel !== 'string' ||
      !(TRADE_PREVIEW_ROUTE_LABELS as readonly string[]).includes(obj.routeLabel)
    ) {
      throw invalid(
        `tradePreview.routeLabel must be one of: ${TRADE_PREVIEW_ROUTE_LABELS.join(', ')}.`,
      )
    }
    const routeLabel = obj.routeLabel as TradePreviewRouteLabel
    if (obj.verifiedToken !== undefined && typeof obj.verifiedToken !== 'boolean') {
      throw invalid('tradePreview.verifiedToken must be a boolean.')
    }
    const safetySummary =
      obj.safetySummary !== undefined
        ? validatePreviewText(obj.safetySummary, 'tradePreview.safetySummary', 160)
        : undefined
    return Object.freeze({
      kind: 'swap',
      payAsset,
      payAmountAtoms: payAmountAtoms.toString(),
      payDisplay,
      receiveAsset,
      receiveAmountAtoms: receiveAmountAtoms.toString(),
      receiveMinAtoms: receiveMinAtoms.toString(),
      receiveDisplay,
      slippageBps,
      poolFeeBps,
      routeLabel,
      ...(obj.verifiedToken !== undefined ? { verifiedToken: obj.verifiedToken } : {}),
      ...(safetySummary !== undefined ? { safetySummary } : {}),
    })
  }

  if (obj.kind === 'prediction') {
    const marketTitle = validatePreviewText(obj.marketTitle, 'tradePreview.marketTitle', 160)
    if (
      typeof obj.side !== 'string' ||
      !(TRADE_PREVIEW_PREDICTION_SIDES as readonly string[]).includes(obj.side)
    ) {
      throw invalid('tradePreview.side must be "YES" or "NO".')
    }
    const side = obj.side as TradePreviewPredictionSide
    if (
      typeof obj.action !== 'string' ||
      !(TRADE_PREVIEW_PREDICTION_ACTIONS as readonly string[]).includes(obj.action)
    ) {
      throw invalid('tradePreview.action must be "buy", "sell", or "redeem".')
    }
    const action = obj.action as TradePreviewPredictionAction
    if (
      typeof obj.priceCents !== 'number' ||
      !Number.isFinite(obj.priceCents) ||
      obj.priceCents < 0 ||
      obj.priceCents > 100
    ) {
      throw invalid('tradePreview.priceCents must be a finite number between 0 and 100.')
    }
    const costAtoms = parseIntentAmountAtoms(
      obj.costAtoms,
      action === 'redeem',
      'tradePreview.costAtoms',
    )
    const maxPayoutAtoms = parseIntentAmountAtoms(
      obj.maxPayoutAtoms,
      false,
      'tradePreview.maxPayoutAtoms',
    )
    const resolvesAtUnix = validateUnixSeconds(obj.resolvesAtUnix, 'tradePreview.resolvesAtUnix')
    const oracleName = validatePreviewText(obj.oracleName, 'tradePreview.oracleName', 80)
    const refundAfterUnix = validateUnixSeconds(obj.refundAfterUnix, 'tradePreview.refundAfterUnix')
    if (refundAfterUnix < resolvesAtUnix) {
      throw invalid('tradePreview.refundAfterUnix must be greater than or equal to resolvesAtUnix.')
    }
    return Object.freeze({
      kind: 'prediction',
      marketTitle,
      side,
      action,
      priceCents: obj.priceCents,
      costAtoms: costAtoms.toString(),
      maxPayoutAtoms: maxPayoutAtoms.toString(),
      resolvesAtUnix,
      oracleName,
      refundAfterUnix,
    })
  }

  throw invalid('tradePreview.kind must be "swap" or "prediction".')
}

/**
 * Validate a `kind: 'contractCall'` intent payload for invoking a compiled
 * `lotus/contract-artifact/2` smart contract method.
 */
export function validateContractCallIntent(
  intent: unknown,
  expectedCaip2?: string,
  now = Date.now(),
): ValidatedContractCallIntent {
  const obj = assertPlainRecord(intent, 'Invalid contractCall intent.')
  if (obj.kind !== 'contractCall') {
    throw invalid('Contract call intent must have kind: "contractCall".')
  }
  const { artifact, method, args } = validateContractCallWitness(obj, 'Contract call')

  let contractInputs: readonly ValidatedContractCallInput[] | undefined
  if (obj.contractInputs !== undefined) {
    if (!Array.isArray(obj.contractInputs) || obj.contractInputs.length > MAX_CONTRACT_INPUTS) {
      throw invalid(`contractInputs must be an array of at most ${MAX_CONTRACT_INPUTS} inputs.`)
    }
    contractInputs = Object.freeze(
      obj.contractInputs.map((entry, idx) => validateContractCallInput(entry, expectedCaip2, idx)),
    )
  }

  let mintInputs: readonly ValidatedContractCallWitness[] | undefined
  if (obj.mintInputs !== undefined) {
    if (!Array.isArray(obj.mintInputs) || obj.mintInputs.length > MAX_CONTRACT_INPUTS) {
      throw invalid(`mintInputs must be an array of at most ${MAX_CONTRACT_INPUTS} inputs.`)
    }
    if (obj.mintInputs.length > 0) {
      mintInputs = Object.freeze(
        obj.mintInputs.map((entry, idx) => validateContractCallWitness(entry, `mintInputs[${idx}]`)),
      )
    }
  }

  let requiredWalletOutpoints: readonly ValidatedContractCallRead[] | undefined
  if (obj.requiredWalletOutpoints !== undefined) {
    if (
      !Array.isArray(obj.requiredWalletOutpoints) ||
      obj.requiredWalletOutpoints.length > MAX_CONTRACT_INPUTS
    ) {
      throw invalid(
        `requiredWalletOutpoints must be an array of at most ${MAX_CONTRACT_INPUTS} outpoints.`,
      )
    }
    if (obj.requiredWalletOutpoints.length > 0) {
      requiredWalletOutpoints = Object.freeze(
        obj.requiredWalletOutpoints.map((entry, idx) => validateContractCallRead(entry, idx)),
      )
    }
  }

  let reads: readonly ValidatedContractCallRead[] | undefined
  if (obj.reads !== undefined) {
    if (!Array.isArray(obj.reads)) {
      throw invalid('reads must be an array.')
    }
    if (
      (contractInputs?.length ?? 0) +
        (mintInputs?.length ?? 0) +
        (requiredWalletOutpoints?.length ?? 0) +
        obj.reads.length >
      MAX_TOTAL_INPUTS
    ) {
      throw invalid(
        `contractInputs, mintInputs, requiredWalletOutpoints, and reads cannot exceed ${MAX_TOTAL_INPUTS} total inputs.`,
      )
    }
    if (obj.reads.length > 0) {
      reads = Object.freeze(
        obj.reads.map((entry, idx) => validateContractCallRead(entry, idx)),
      )
    }
  }

  const seenOutpoints = new Set<string>()
  for (let idx = 0; idx < (contractInputs?.length ?? 0); idx++) {
    const input = contractInputs![idx]!
    const key = `${input.prevTxid}:${input.prevIndex}`
    if (seenOutpoints.has(key)) {
      throw invalid(`Duplicate outpoint ${key} in contractInputs[${idx}].`)
    }
    seenOutpoints.add(key)
  }
  for (let idx = 0; idx < (requiredWalletOutpoints?.length ?? 0); idx++) {
    const reqOut = requiredWalletOutpoints![idx]!
    const key = `${reqOut.prevTxid}:${reqOut.prevIndex}`
    if (seenOutpoints.has(key)) {
      throw invalid(
        `Duplicate outpoint ${key} in requiredWalletOutpoints[${idx}] (outpoints must be unique across inputs).`,
      )
    }
    seenOutpoints.add(key)
  }
  for (let idx = 0; idx < (reads?.length ?? 0); idx++) {
    const read = reads![idx]!
    const key = `${read.prevTxid}:${read.prevIndex}`
    if (seenOutpoints.has(key)) {
      throw invalid(
        `Duplicate outpoint ${key} in reads[${idx}] (outpoints must be unique across contractInputs, requiredWalletOutpoints, and reads).`,
      )
    }
    seenOutpoints.add(key)
  }

  let outputs: readonly ValidatedContractCallOutput[] | undefined
  if (obj.outputs !== undefined) {
    if (!Array.isArray(obj.outputs) || obj.outputs.length > MAX_CONTRACT_OUTPUTS) {
      throw invalid(`outputs must be an array of at most ${MAX_CONTRACT_OUTPUTS} outputs.`)
    }
    outputs = Object.freeze(
      obj.outputs.map((entry, idx) =>
        validateContractCallOutput(entry, expectedCaip2, `outputs[${idx}]`),
      ),
    )
  }

  let lock: bigint | undefined
  if (obj.lock !== undefined) {
    lock = parseIntentAmountAtoms(obj.lock, true, 'Contract call lock')
    if (lock > MAX_U64) {
      throw invalid('Contract call lock must fit in uint64.')
    }
  }

  let maxFeeAtoms: bigint | undefined
  if (obj.maxFeeAtoms !== undefined) {
    maxFeeAtoms = parseIntentAmountAtoms(obj.maxFeeAtoms, true, 'Contract call maxFeeAtoms')
  }

  const tradePreview =
    obj.tradePreview !== undefined ? validateContractCallTradePreview(obj.tradePreview) : undefined

  let tokenMetadata: readonly Record<string, unknown>[] | undefined
  if (obj.tokenMetadata !== undefined) {
    if (!Array.isArray(obj.tokenMetadata)) {
      throw invalid('tokenMetadata must be an array.')
    }
    if (obj.tokenMetadata.length > 0) {
      tokenMetadata = Object.freeze(
        obj.tokenMetadata.map((entry, idx) =>
          assertPlainRecord(entry, `Invalid tokenMetadata[${idx}] entry.`),
        ),
      )
    }
  }

  const { memo, orderId, expiresAt } = validateIntentCommonMetadata(obj, 'Contract call', now)
  return Object.freeze({
    kind: 'contractCall',
    artifact,
    method,
    args,
    ...(contractInputs !== undefined ? { contractInputs } : {}),
    ...(mintInputs !== undefined ? { mintInputs } : {}),
    ...(requiredWalletOutpoints !== undefined ? { requiredWalletOutpoints } : {}),
    ...(reads !== undefined ? { reads } : {}),
    ...(outputs !== undefined ? { outputs } : {}),
    ...(lock !== undefined ? { lock } : {}),
    ...(maxFeeAtoms !== undefined ? { maxFeeAtoms } : {}),
    ...(tradePreview !== undefined ? { tradePreview } : {}),
    ...(tokenMetadata !== undefined ? { tokenMetadata } : {}),
    ...(memo !== undefined ? { memo } : {}),
    ...(orderId !== undefined ? { orderId } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
  })
}

/**
 * Validate a `wallet_fulfillIntent` request envelope and standardized intents
 * (`payment`, `burn`, and `contractCall`).
 */
export function validateFulfillIntentRequest(
  request: unknown,
  now = Date.now(),
): ValidatedFulfillIntentRequest {
  const obj = assertPlainRecord(request, 'Invalid request envelope.')
  if (
    obj.protocol !== BROWSER_CONNECT_PROTOCOL ||
    typeof obj.id !== 'string' ||
    !REQUEST_ID_RE.test(obj.id)
  ) {
    throw invalid('Invalid request envelope.')
  }
  if (obj.method !== 'wallet_fulfillIntent') {
    throw new WalletConnectError('unsupported_method', 'Unsupported method.')
  }
  const caip2 = validateCaip2ChainId(obj.caip2)
  if (obj.broadcast !== undefined && typeof obj.broadcast !== 'boolean') {
    throw invalid('broadcast must be a boolean.')
  }
  const rawIntent = assertPlainRecord(obj.intent, 'Missing intent payload.')
  let intent:
    | ValidatedPaymentIntent
    | ValidatedBurnIntent
    | ValidatedContractCallIntent
    | Record<string, unknown> = rawIntent
  if (rawIntent.kind === 'payment') {
    intent = validatePaymentIntent(rawIntent, caip2, now)
  } else if (rawIntent.kind === 'burn') {
    intent = validateBurnIntent(rawIntent, caip2, now)
  } else if (rawIntent.kind === 'contractCall') {
    intent = validateContractCallIntent(rawIntent, caip2, now)
  }
  const requestedCustomerInfo = validateRequestedCustomerInfo(obj.requestedCustomerInfo)
  let sessionAllowance: ValidatedSessionAllowancePayload | undefined
  if (obj.sessionAllowance !== undefined) {
    sessionAllowance = validateSessionAllowancePayload(obj.sessionAllowance, now, {
      requireScopedContractCall: true,
    })
    if (sessionAllowance.caip2 !== undefined && sessionAllowance.caip2 !== caip2) {
      throw invalid(
        `Session allowance caip2 "${sessionAllowance.caip2}" does not match request caip2 "${caip2}".`,
      )
    }
  }
  return Object.freeze({
    protocol: BROWSER_CONNECT_PROTOCOL,
    id: obj.id,
    method: 'wallet_fulfillIntent',
    caip2,
    broadcast: obj.broadcast !== false,
    intent,
    ...(requestedCustomerInfo !== undefined ? { requestedCustomerInfo } : {}),
    ...(sessionAllowance !== undefined ? { sessionAllowance } : {}),
  })
}

/**
 * Validate a scoped session allowance payload (caps, allowed intent kinds,
 * optional 32-byte MAST branch roots, TTL <= 24h, and optional label).
 * Caller `origin` is NEVER trusted from payload and must always be bound by the wallet.
 */
export function validateSessionAllowancePayload(
  payload: unknown,
  now = Date.now(),
  options: { requireScopedContractCall?: boolean } = {},
): ValidatedSessionAllowancePayload {
  const obj = assertPlainRecord(payload, 'Invalid session allowance request.')
  const caip2 = obj.caip2 !== undefined ? validateCaip2ChainId(obj.caip2) : undefined
  const maxPerTxAtoms = parseIntentAmountAtoms(obj.maxPerTxAtoms, false, 'Allowance maxPerTxAtoms')
  const maxTotalAtoms = parseIntentAmountAtoms(obj.maxTotalAtoms, false, 'Allowance maxTotalAtoms')
  if (maxPerTxAtoms > maxTotalAtoms) {
    throw invalid('Allowance maxPerTxAtoms cannot exceed maxTotalAtoms.')
  }
  let maxPerCallAtoms: bigint | undefined
  if (obj.maxPerCallAtoms !== undefined) {
    maxPerCallAtoms = parseIntentAmountAtoms(
      obj.maxPerCallAtoms,
      false,
      'Allowance maxPerCallAtoms',
    )
    if (maxPerCallAtoms > maxTotalAtoms) {
      throw invalid('Allowance maxPerCallAtoms cannot exceed maxTotalAtoms.')
    }
  }
  if (!Array.isArray(obj.allowedKinds) || obj.allowedKinds.length === 0) {
    throw invalid('Allowance allowedKinds must be a non-empty array.')
  }
  const seenKinds = new Set<SessionAllowanceKind>()
  for (const kind of obj.allowedKinds) {
    if (
      typeof kind !== 'string' ||
      !(SESSION_ALLOWANCE_ALLOWED_KINDS as readonly string[]).includes(kind)
    ) {
      throw invalid(`Unsupported session allowance kind: ${String(kind)}`)
    }
    seenKinds.add(kind as SessionAllowanceKind)
  }
  const allowedKinds = Object.freeze([...seenKinds])

  let allowedContractRoots: readonly string[] | undefined
  if (obj.allowedContractRoots !== undefined) {
    if (
      !Array.isArray(obj.allowedContractRoots) ||
      obj.allowedContractRoots.length === 0 ||
      obj.allowedContractRoots.length > SESSION_ALLOWANCE_MAX_BRANCH_ROOTS
    ) {
      throw invalid(
        `allowedContractRoots must be a non-empty array of at most ${SESSION_ALLOWANCE_MAX_BRANCH_ROOTS} 32-byte hex roots.`,
      )
    }
    const seenContractRoots = new Set<string>()
    for (let i = 0; i < obj.allowedContractRoots.length; i++) {
      seenContractRoots.add(
        validateHex32(obj.allowedContractRoots[i], `allowedContractRoots[${i}]`),
      )
    }
    allowedContractRoots = Object.freeze([...seenContractRoots])
  }

  let allowedBranchRoots: readonly string[] | undefined
  if (obj.allowedBranchRoots !== undefined) {
    if (
      !Array.isArray(obj.allowedBranchRoots) ||
      obj.allowedBranchRoots.length === 0 ||
      obj.allowedBranchRoots.length > SESSION_ALLOWANCE_MAX_BRANCH_ROOTS
    ) {
      throw invalid(
        `allowedBranchRoots must be a non-empty array of at most ${SESSION_ALLOWANCE_MAX_BRANCH_ROOTS} 32-byte hex roots.`,
      )
    }
    const seenRoots = new Set<string>()
    for (let i = 0; i < obj.allowedBranchRoots.length; i++) {
      seenRoots.add(validateHex32(obj.allowedBranchRoots[i], `allowedBranchRoots[${i}]`))
    }
    allowedBranchRoots = Object.freeze([...seenRoots])
  }

  let allowedMethods: readonly string[] | undefined
  if (obj.allowedMethods !== undefined) {
    if (
      !Array.isArray(obj.allowedMethods) ||
      obj.allowedMethods.length === 0 ||
      obj.allowedMethods.length > SESSION_ALLOWANCE_MAX_METHODS
    ) {
      throw invalid(
        `allowedMethods must be a non-empty array of at most ${SESSION_ALLOWANCE_MAX_METHODS} method identifiers.`,
      )
    }
    const seenMethods = new Set<string>()
    for (let i = 0; i < obj.allowedMethods.length; i++) {
      const m = obj.allowedMethods[i]
      if (typeof m !== 'string' || !CONTRACT_IDENTIFIER_RE.test(m)) {
        throw invalid(`allowedMethods[${i}] must be a valid contract method identifier.`)
      }
      seenMethods.add(m)
    }
    allowedMethods = Object.freeze([...seenMethods])
  }

  if (options.requireScopedContractCall && seenKinds.has('contractCall')) {
    const hasRoots =
      (allowedContractRoots !== undefined && allowedContractRoots.length > 0) ||
      (allowedBranchRoots !== undefined && allowedBranchRoots.length > 0)
    if (!hasRoots) {
      throw invalid(
        'Session allowance including contractCall must specify non-empty allowedContractRoots or allowedBranchRoots.',
      )
    }
    if (!allowedMethods || allowedMethods.length === 0) {
      throw invalid(
        'Session allowance including contractCall must specify non-empty allowedMethods.',
      )
    }
  }

  let expiresAt: number
  if (obj.expiresAt !== undefined) {
    if (typeof obj.expiresAt !== 'number' || !Number.isFinite(obj.expiresAt)) {
      throw invalid('Invalid session allowance expiresAt.')
    }
    if (obj.expiresAt <= now) {
      throw new WalletConnectError('expired', 'Session allowance expiresAt is in the past.')
    }
    if (obj.expiresAt - now > SESSION_ALLOWANCE_MAX_TTL_MS) {
      throw invalid(
        `Session allowance expiresAt cannot exceed ${SESSION_ALLOWANCE_MAX_TTL_MS / 3_600_000} hours from now.`,
      )
    }
    expiresAt = Math.floor(obj.expiresAt)
  } else {
    expiresAt = Math.floor(now + SESSION_ALLOWANCE_DEFAULT_TTL_MS)
  }

  let label: string | undefined
  if (obj.label !== undefined) {
    if (
      typeof obj.label !== 'string' ||
      obj.label.trim().length === 0 ||
      obj.label.length > SESSION_ALLOWANCE_MAX_LABEL_LENGTH ||
      FORBIDDEN_TEXT_RE.test(obj.label)
    ) {
      throw invalid(
        `Allowance label must be a single-line string of 1..${SESSION_ALLOWANCE_MAX_LABEL_LENGTH} characters.`,
      )
    }
    label = obj.label.trim()
  }

  return Object.freeze({
    ...(caip2 !== undefined ? { caip2 } : {}),
    maxPerTxAtoms,
    ...(maxPerCallAtoms !== undefined ? { maxPerCallAtoms } : {}),
    maxTotalAtoms,
    allowedKinds,
    ...(allowedContractRoots !== undefined ? { allowedContractRoots } : {}),
    ...(allowedBranchRoots !== undefined ? { allowedBranchRoots } : {}),
    ...(allowedMethods !== undefined ? { allowedMethods } : {}),
    expiresAt,
    ...(label !== undefined ? { label } : {}),
  })
}

/**
 * Validate a `wallet_requestSessionAllowance` request envelope (or a raw
 * `SessionAllowanceRequest` payload when called without envelope fields? No:
 * enforces the full `browser-connect/1` envelope when `protocol` / `method` is present,
 * and also validates raw payloads cleanly).
 */
export function validateSessionAllowanceRequest(
  request: unknown,
  now = Date.now(),
): ValidatedSessionAllowanceRequest {
  const obj = assertPlainRecord(request, 'Invalid request envelope.')
  if (
    obj.protocol !== BROWSER_CONNECT_PROTOCOL ||
    typeof obj.id !== 'string' ||
    !REQUEST_ID_RE.test(obj.id)
  ) {
    throw invalid('Invalid request envelope.')
  }
  if (obj.method !== 'wallet_requestSessionAllowance') {
    throw new WalletConnectError('unsupported_method', 'Unsupported method.')
  }
  const validated = validateSessionAllowancePayload(obj, now)
  return Object.freeze({
    protocol: BROWSER_CONNECT_PROTOCOL,
    id: obj.id,
    method: 'wallet_requestSessionAllowance',
    ...validated,
  })
}

/**
 * Validate `wallet_revokeSessionAllowance` or `wallet_getSessionAllowanceStatus` envelopes.
 */
export function validateSessionAllowanceControlRequest(
  request: unknown,
): ValidatedSessionAllowanceControlRequest {
  const obj = assertPlainRecord(request, 'Invalid request envelope.')
  if (
    obj.protocol !== BROWSER_CONNECT_PROTOCOL ||
    typeof obj.id !== 'string' ||
    !REQUEST_ID_RE.test(obj.id)
  ) {
    throw invalid('Invalid request envelope.')
  }
  if (
    obj.method !== 'wallet_revokeSessionAllowance' &&
    obj.method !== 'wallet_getSessionAllowanceStatus'
  ) {
    throw new WalletConnectError('unsupported_method', 'Unsupported method.')
  }
  return Object.freeze({
    protocol: BROWSER_CONNECT_PROTOCOL,
    id: obj.id,
    method: obj.method,
  })
}

export interface SessionAllowanceGrantLike {
  readonly origin?: string
  readonly caip2?: string
  /** Relayed session binding: sessionTopic / sessionId (required for `unverified-relayed`). */
  readonly sessionId?: string
  /** Relayed session binding: 64-hex ephemeral `dappPub` (required for `unverified-relayed`). */
  readonly dappPub?: string
  readonly maxPerTxAtoms: bigint | string | number
  readonly maxPerCallAtoms?: bigint | string | number
  readonly maxTotalAtoms: bigint | string | number
  readonly allowedKinds: readonly SessionAllowanceKind[]
  readonly allowedContractRoots?: readonly string[]
  readonly allowedBranchRoots?: readonly string[]
  readonly allowedMethods?: readonly string[]
  readonly expiresAt: number
}

export interface SessionAllowanceMatchContext {
  /** Current wall-clock time in epoch milliseconds (defaults to `Date.now()`). */
  readonly now?: number
  /** Cumulative atoms already spent under this grant (defaults to `0n`). */
  readonly spentTotalAtoms?: bigint | string | number
  /** Optional remaining budget override (enforced alongside `maxTotalAtoms - spentTotalAtoms`). */
  readonly remainingAtoms?: bigint | string | number
  /** Optional CAIP-2 chain ID of the incoming request (must match `grant.caip2` when set). */
  readonly caip2?: string
  /** Optional verified caller origin of the incoming request (must match `grant.origin` when set). */
  readonly origin?: string
  /** Optional origin attestation trust level for relayed / browser-attested isolation. */
  readonly originAttestation?:
    | { readonly kind: 'browser-attested'; readonly origin: string }
    | { readonly kind: 'domain-attested'; readonly origin: string; readonly keyId: string }
    | { readonly kind: 'unverified-relayed'; readonly claimedOrigin?: string; readonly sessionId: string }
  /** Optional active relayed session ID (must match `grant.sessionId`). */
  readonly sessionId?: string
  /** Optional active relayed ephemeral `dappPub` (must match `grant.dappPub`). */
  readonly dappPub?: string
  /** Optional explicit total spend atoms for this intent (computed from intent if omitted). */
  readonly spendAtoms?: bigint | string | number
}

export interface SessionAllowanceMatchResult {
  readonly allowed: boolean
  readonly reason?: string
}

function tryParseNonNegativeAtoms(value: unknown): bigint | null {
  if (typeof value === 'bigint') return value >= 0n ? value : null
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    return BigInt(value.trim())
  }
  return null
}

function normalizeRootAllowlist(roots: readonly string[] | undefined): Set<string> | null {
  if (!Array.isArray(roots) || roots.length === 0) return null
  const out = new Set<string>()
  for (const r of roots) {
    if (typeof r !== 'string' || !HEX_32_RE.test(r)) return null
    out.add(r.toLowerCase())
  }
  return out
}

function computeIntentSpendAtoms(
  intent: Record<string, unknown>,
  explicitSpendAtoms: unknown,
): bigint | null {
  if (explicitSpendAtoms !== undefined) {
    return tryParseNonNegativeAtoms(explicitSpendAtoms)
  }
  if (intent.kind === 'payment' || intent.kind === 'burn') {
    return tryParseNonNegativeAtoms(intent.amountAtoms)
  }
  if (intent.kind === 'contractCall') {
    let total = 0n
    if (Array.isArray(intent.outputs)) {
      for (const out of intent.outputs) {
        if (typeof out !== 'object' || out === null || Array.isArray(out)) return null
        const v = tryParseNonNegativeAtoms((out as Record<string, unknown>).value)
        if (v === null) return null
        total += v
      }
    }
    if (intent.maxFeeAtoms !== undefined) {
      const fee = tryParseNonNegativeAtoms(intent.maxFeeAtoms)
      if (fee === null) return null
      total += fee
    }
    if (
      intent.tradePreview !== undefined &&
      typeof intent.tradePreview === 'object' &&
      intent.tradePreview !== null &&
      !Array.isArray(intent.tradePreview)
    ) {
      const preview = intent.tradePreview as Record<string, unknown>
      if (preview.kind === 'swap') {
        const pay = tryParseNonNegativeAtoms(preview.payAmountAtoms)
        if (pay === null) return null
        if (pay > total) total = pay
      } else if (preview.kind === 'prediction') {
        const cost = tryParseNonNegativeAtoms(preview.costAtoms)
        if (cost === null) return null
        if (cost > total) total = cost
      }
    }
    return total
  }
  return null
}

/** Validate a `wallet_getFundingOutpoint` request. */
export function validateGetFundingOutpointRequest(
  request: unknown,
): ValidatedGetFundingOutpointRequest {
  const obj = assertPlainRecord(request, 'Invalid wallet_getFundingOutpoint request.')
  if (obj.protocol !== BROWSER_CONNECT_PROTOCOL) {
    throw invalid('Unsupported protocol.')
  }
  if (typeof obj.id !== 'string' || !REQUEST_ID_RE.test(obj.id)) {
    throw invalid('Invalid request id.')
  }
  if (obj.method !== 'wallet_getFundingOutpoint') {
    throw invalid('Unsupported method.')
  }
  const caip2 = validateCaip2ChainId(obj.caip2)
  const minAtoms =
    obj.minAtoms !== undefined
      ? parseIntentAmountAtoms(obj.minAtoms, true, 'minAtoms')
      : undefined
  return Object.freeze({
    protocol: BROWSER_CONNECT_PROTOCOL,
    id: obj.id,
    method: 'wallet_getFundingOutpoint',
    caip2,
    ...(minAtoms !== undefined ? { minAtoms } : {}),
  })
}

/**
 * Every (artifact, method) pair a `contractCall` would run: the top-level one,
 * each witness of each `contractInputs[i].spend`, and each `mintInputs[i]`.
 * Returns `null` when the inputs are not shaped as arrays of plain objects.
 */
function collectContractCallInvocations(
  intentObj: Record<string, unknown>,
): { artifact: unknown; method: unknown }[] | null {
  const out: { artifact: unknown; method: unknown }[] = [
    { artifact: intentObj.artifact, method: intentObj.method },
  ]
  const inputs = intentObj.contractInputs
  if (inputs !== undefined) {
    if (!Array.isArray(inputs)) return null
    for (const input of inputs) {
      if (typeof input !== 'object' || input === null || Array.isArray(input)) return null
      const spend = (input as Record<string, unknown>).spend
      if (spend === undefined) continue
      if (typeof spend !== 'object' || spend === null || Array.isArray(spend)) return null
      const witnesses = (spend as Record<string, unknown>).witnesses
      if (!Array.isArray(witnesses)) return null
      for (const witness of witnesses) {
        if (typeof witness !== 'object' || witness === null || Array.isArray(witness)) return null
        const w = witness as Record<string, unknown>
        out.push({ artifact: w.artifact, method: w.method })
      }
    }
  }
  const mintInputs = intentObj.mintInputs
  if (mintInputs !== undefined) {
    if (!Array.isArray(mintInputs)) return null
    for (const mint of mintInputs) {
      if (typeof mint !== 'object' || mint === null || Array.isArray(mint)) return null
      const m = mint as Record<string, unknown>
      out.push({ artifact: m.artifact, method: m.method })
    }
  }
  return out
}

/** The reason a grant does not cover this artifact and method, or `null` when it does. */
function checkContractInvocationScope(
  grant: SessionAllowanceGrantLike,
  rawArtifact: unknown,
  method: unknown,
): string | null {
  if (
    rawArtifact === null ||
    typeof rawArtifact !== 'object' ||
    Array.isArray(rawArtifact) ||
    Object.prototype.hasOwnProperty.call(rawArtifact, '__proto__') ||
    Object.prototype.hasOwnProperty.call(rawArtifact, 'prototype')
  ) {
    return 'Invalid contractCall artifact.'
  }
  const artifact = rawArtifact as Record<string, unknown>
  if (artifact.schema !== 'lotus/contract-artifact/2') {
    return 'Unsupported contractCall artifact schema.'
  }
  const policy = artifact.policy
  if (policy === null || typeof policy !== 'object' || Array.isArray(policy)) {
    return 'Contract artifact is missing policy.'
  }
  const rawRoot = (policy as Record<string, unknown>).root
  if (typeof rawRoot !== 'string' || !HEX_32_RE.test(rawRoot)) {
    return 'Contract artifact policy.root must be a 32-byte hex root.'
  }
  const artifactRoot = rawRoot.toLowerCase()

  const hasContractRoots = grant.allowedContractRoots !== undefined
  const hasBranchRoots = grant.allowedBranchRoots !== undefined
  if (!hasContractRoots && !hasBranchRoots) {
    return 'Contract call session allowance must specify allowedContractRoots or allowedBranchRoots.'
  }
  if (hasContractRoots) {
    const contractRootSet = normalizeRootAllowlist(grant.allowedContractRoots)
    if (!contractRootSet || !contractRootSet.has(artifactRoot)) {
      return `Contract root "${artifactRoot}" is not in allowedContractRoots.`
    }
  }
  if (hasBranchRoots) {
    const branchRootSet = normalizeRootAllowlist(grant.allowedBranchRoots)
    if (!branchRootSet || !branchRootSet.has(artifactRoot)) {
      return `Contract root "${artifactRoot}" is not in allowedBranchRoots.`
    }
  }

  if (typeof method !== 'string' || !CONTRACT_IDENTIFIER_RE.test(method)) {
    return 'Invalid contractCall method name.'
  }
  if (!Array.isArray(grant.allowedMethods) || grant.allowedMethods.length === 0) {
    return 'Contract call session allowance must specify non-empty allowedMethods.'
  }
  if (!grant.allowedMethods.includes(method)) {
    return `Contract method "${method}" is not in allowedMethods.`
  }
  return null
}

/**
 * Strictly verify whether an incoming intent is permitted under an active
 * `SessionAllowanceGrant`, returning `{ allowed, reason }`.
 *
 * Security invariants enforced:
 * - Rejects expired grants (`now >= grant.expiresAt`) and expired intents.
 * - Rejects origin or CAIP-2 mismatches when provided.
 * - Rejects any `contractCall` with an artifact that is missing/invalid, whose
 *   `artifact.policy.root` is not in the grant's contract-root allowlist
 *   (`allowedContractRoots` / `allowedBranchRoots`), or whose `method` is not
 *   in `allowedMethods`. This holds for the top-level artifact and for every
 *   witness of every `contractInputs[i].spend`. Unscoped `contractCall` grants are NEVER permitted.
 * - Enforces `maxPerTxAtoms`, `maxPerCallAtoms`, and remaining `maxTotalAtoms`.
 */
export function checkSessionAllowanceScope(
  grant: SessionAllowanceGrantLike | null | undefined,
  intent: unknown,
  context: SessionAllowanceMatchContext = {},
): SessionAllowanceMatchResult {
  if (typeof grant !== 'object' || grant === null || Array.isArray(grant)) {
    return Object.freeze({ allowed: false, reason: 'Missing or invalid session allowance grant.' })
  }
  if (typeof intent !== 'object' || intent === null || Array.isArray(intent)) {
    return Object.freeze({ allowed: false, reason: 'Missing or invalid intent payload.' })
  }
  const now = context.now ?? Date.now()
  if (typeof grant.expiresAt !== 'number' || !Number.isFinite(grant.expiresAt) || now >= grant.expiresAt) {
    return Object.freeze({ allowed: false, reason: 'Session allowance grant has expired.' })
  }

  // Hard security invariants for `unverified-relayed` origins (lotus-relay/v1 §6.2):
  // 1. Never share browser-attested per-origin allowances.
  // 2. Bind strictly to `(sessionId, dappPub)`.
  // 3. Forbid silent `payment` or `burn` allowances.
  if (context.originAttestation?.kind === 'unverified-relayed') {
    if (!grant.sessionId || !grant.dappPub) {
      return Object.freeze({
        allowed: false,
        reason: 'Unverified relayed sessions cannot reuse browser-attested per-origin allowances.',
      })
    }
    if (grant.sessionId !== context.originAttestation.sessionId) {
      return Object.freeze({
        allowed: false,
        reason: 'Relayed session allowance sessionId does not match active session.',
      })
    }
    if (!context.dappPub || grant.dappPub.toLowerCase() !== context.dappPub.toLowerCase()) {
      return Object.freeze({
        allowed: false,
        reason: 'Relayed session allowance dappPub does not match active session.',
      })
    }
  } else if (grant.sessionId !== undefined) {
    // A session-bound relayed grant must never be reused by a different or non-relayed session.
    const activeSessionId =
      context.sessionId ??
      (context.originAttestation && 'sessionId' in context.originAttestation
        ? context.originAttestation.sessionId
        : undefined)
    if (!activeSessionId || grant.sessionId !== activeSessionId) {
      return Object.freeze({
        allowed: false,
        reason: 'Session-bound allowance does not match active session.',
      })
    }
    if (
      grant.dappPub !== undefined &&
      (!context.dappPub || grant.dappPub.toLowerCase() !== context.dappPub.toLowerCase())
    ) {
      return Object.freeze({
        allowed: false,
        reason: 'Session-bound allowance dappPub does not match active session.',
      })
    }
  }

  if (
    context.origin !== undefined &&
    grant.origin !== undefined &&
    context.origin !== grant.origin
  ) {
    return Object.freeze({ allowed: false, reason: 'Caller origin does not match grant origin.' })
  }
  if (grant.caip2 !== undefined && context.caip2 !== undefined && context.caip2 !== grant.caip2) {
    return Object.freeze({ allowed: false, reason: 'Request caip2 does not match grant caip2.' })
  }

  const intentObj = intent as Record<string, unknown>
  if (
    intentObj.expiresAt !== undefined &&
    (typeof intentObj.expiresAt !== 'number' ||
      !Number.isFinite(intentObj.expiresAt) ||
      intentObj.expiresAt <= now)
  ) {
    return Object.freeze({ allowed: false, reason: 'Intent quote has expired.' })
  }

  const kind = intentObj.kind
  if (
    context.originAttestation?.kind === 'unverified-relayed' &&
    (kind === 'payment' || kind === 'burn')
  ) {
    return Object.freeze({
      allowed: false,
      reason: `Silent "${kind}" allowances are forbidden on unverified relayed origins.`,
    })
  }
  if (
    typeof kind !== 'string' ||
    !Array.isArray(grant.allowedKinds) ||
    !(grant.allowedKinds as readonly string[]).includes(kind)
  ) {
    return Object.freeze({
      allowed: false,
      reason: `Intent kind "${String(kind)}" is not permitted by this session allowance.`,
    })
  }

  if (kind === 'contractCall') {
    const invocations = collectContractCallInvocations(intentObj)
    if (invocations === null) {
      return Object.freeze({ allowed: false, reason: 'Invalid contractCall contractInputs.' })
    }
    for (const invocation of invocations) {
      const denied = checkContractInvocationScope(grant, invocation.artifact, invocation.method)
      if (denied !== null) {
        return Object.freeze({ allowed: false, reason: denied })
      }
    }
  }

  const maxPerTxAtoms = tryParseNonNegativeAtoms(grant.maxPerTxAtoms)
  const maxTotalAtoms = tryParseNonNegativeAtoms(grant.maxTotalAtoms)
  if (maxPerTxAtoms === null || maxPerTxAtoms <= 0n || maxTotalAtoms === null || maxTotalAtoms <= 0n) {
    return Object.freeze({ allowed: false, reason: 'Invalid session allowance caps.' })
  }
  if (maxPerTxAtoms > maxTotalAtoms) {
    return Object.freeze({
      allowed: false,
      reason: 'Grant maxPerTxAtoms exceeds maxTotalAtoms.',
    })
  }

  let maxPerCallAtoms: bigint | undefined
  if (grant.maxPerCallAtoms !== undefined) {
    const parsed = tryParseNonNegativeAtoms(grant.maxPerCallAtoms)
    if (parsed === null || parsed <= 0n || parsed > maxTotalAtoms) {
      return Object.freeze({ allowed: false, reason: 'Invalid grant maxPerCallAtoms.' })
    }
    maxPerCallAtoms = parsed
  }

  const spendAtoms = computeIntentSpendAtoms(intentObj, context.spendAtoms)
  if (spendAtoms === null) {
    return Object.freeze({ allowed: false, reason: 'Unable to determine intent spend atoms.' })
  }

  if (spendAtoms > maxPerTxAtoms) {
    return Object.freeze({
      allowed: false,
      reason: `Intent spend (${spendAtoms.toString()}) exceeds maxPerTxAtoms (${maxPerTxAtoms.toString()}).`,
    })
  }
  if (maxPerCallAtoms !== undefined && spendAtoms > maxPerCallAtoms) {
    return Object.freeze({
      allowed: false,
      reason: `Intent spend (${spendAtoms.toString()}) exceeds maxPerCallAtoms (${maxPerCallAtoms.toString()}).`,
    })
  }

  const spentTotalAtoms =
    context.spentTotalAtoms !== undefined
      ? tryParseNonNegativeAtoms(context.spentTotalAtoms)
      : 0n
  if (spentTotalAtoms === null) {
    return Object.freeze({ allowed: false, reason: 'Invalid spentTotalAtoms.' })
  }
  let remainingAtoms = maxTotalAtoms - spentTotalAtoms
  if (context.remainingAtoms !== undefined) {
    const explicitRemaining = tryParseNonNegativeAtoms(context.remainingAtoms)
    if (explicitRemaining === null) {
      return Object.freeze({ allowed: false, reason: 'Invalid remainingAtoms.' })
    }
    if (explicitRemaining < remainingAtoms) {
      remainingAtoms = explicitRemaining
    }
  }
  if (remainingAtoms < 0n || spendAtoms > remainingAtoms) {
    return Object.freeze({
      allowed: false,
      reason: `Intent spend (${spendAtoms.toString()}) exceeds remaining session allowance (${remainingAtoms < 0n ? '0' : remainingAtoms.toString()}).`,
    })
  }

  return Object.freeze({ allowed: true })
}

/**
 * Boolean predicate wrapper over {@link checkSessionAllowanceScope}.
 * Strictly returns `false` for any `contractCall` whose artifact root is not in
 * `allowedContractRoots` / `allowedBranchRoots`, whose method is not in
 * `allowedMethods`, or whose spend exceeds `maxPerCallAtoms`, `maxPerTxAtoms`,
 * remaining allowance cap, or grant `expiresAt`.
 */
export function matchesSessionAllowanceScope(
  grant: SessionAllowanceGrantLike | null | undefined,
  intent: unknown,
  context: SessionAllowanceMatchContext = {},
): boolean {
  return checkSessionAllowanceScope(grant, intent, context).allowed
}

// ---------------------------------------------------------------------------
// Application message signing (`wallet_signMessage`, `lotus-chain-bound-compact-ecdsa-v1`)
// ---------------------------------------------------------------------------

const SIGN_MESSAGE_BASE64_RE = /^[A-Za-z0-9+/]{87}=$/
const SIGN_MESSAGE_PUBKEY_HEX_RE = /^[0-9a-f]{64}$/
const SIGN_MESSAGE_ADDRESS_RE = /^(?:xpi|txpi|rxpi)1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{61}$/i

export interface WalletSignMessageParams {
  readonly address?: string
  readonly message: string
  readonly network?: WalletSignMessageNetwork | string
}

export interface WalletSignMessageRequest {
  readonly protocol: typeof BROWSER_CONNECT_PROTOCOL
  readonly id: string
  readonly method: typeof SIGN_MESSAGE_METHOD
  readonly params: WalletSignMessageParams
}

export interface ValidatedSignMessageParams {
  readonly address?: string
  readonly message: string
  readonly network?: WalletSignMessageNetwork
}

export interface ValidatedSignMessageRequest {
  readonly protocol: typeof BROWSER_CONNECT_PROTOCOL
  readonly id: string
  readonly method: typeof SIGN_MESSAGE_METHOD
  readonly params: ValidatedSignMessageParams
}

export interface WalletSignMessageResult {
  readonly signature: string
  readonly address: string
  readonly pubkey: string
  readonly scheme: typeof LOTUS_MESSAGE_SIGNING_SCHEME
}

export function validateSignMessageParams(value: unknown): ValidatedSignMessageParams {
  let obj: Record<string, unknown>
  try {
    obj = assertExactObject(value, {
      required: ['message'],
      optional: ['address', 'network'],
    })
  } catch {
    throw invalid('Invalid wallet_signMessage params.')
  }

  // Exact UTF-8 preservation per docs/lotus/message-signing.md:
  // never trim, normalize, or alter line endings of `message`.
  if (typeof obj.message !== 'string') {
    throw invalid('wallet_signMessage params.message must be a string.')
  }
  const messageBytes = new TextEncoder().encode(obj.message)
  if (messageBytes.byteLength > SIGN_MESSAGE_MAX_BYTES) {
    throw invalid(`wallet_signMessage params.message exceeds ${SIGN_MESSAGE_MAX_BYTES} bytes.`)
  }

  let address: string | undefined
  if (obj.address !== undefined) {
    if (typeof obj.address !== 'string') {
      throw invalid('wallet_signMessage params.address must be a string.')
    }
    const trimmed = obj.address.trim()
    if (!trimmed || trimmed.length > 128 || !SIGN_MESSAGE_ADDRESS_RE.test(trimmed)) {
      throw invalid('wallet_signMessage params.address must be a valid Lotus address.')
    }
    address = trimmed.toLowerCase()
  }

  let network: WalletSignMessageNetwork | undefined
  if (obj.network !== undefined) {
    if (typeof obj.network !== 'string') {
      throw invalid('wallet_signMessage params.network must be a string.')
    }
    const normalizedNet = obj.network.trim().toLowerCase()
    if (!(LOTUS_MESSAGE_SIGNING_NETWORKS as readonly string[]).includes(normalizedNet)) {
      throw invalid('wallet_signMessage params.network must be mainnet, testnet, or regtest.')
    }
    network = normalizedNet as WalletSignMessageNetwork
  }

  return Object.freeze({
    message: obj.message,
    ...(address !== undefined ? { address } : {}),
    ...(network !== undefined ? { network } : {}),
  })
}

export function validateSignMessageRequest(request: unknown): ValidatedSignMessageRequest {
  let envelope: Record<string, unknown>
  try {
    envelope = assertExactObject(request, {
      required: ['protocol', 'id', 'method', 'params'],
    })
  } catch {
    throw invalid('Invalid wallet_signMessage request envelope.')
  }
  if (envelope.protocol !== BROWSER_CONNECT_PROTOCOL) {
    throw invalid('Invalid protocol.')
  }
  if (typeof envelope.id !== 'string' || !REQUEST_ID_RE.test(envelope.id)) {
    throw invalid('Invalid request id.')
  }
  if (envelope.method !== SIGN_MESSAGE_METHOD) {
    throw new WalletConnectError('unsupported_method')
  }
  const params = validateSignMessageParams(envelope.params)
  return Object.freeze({
    protocol: BROWSER_CONNECT_PROTOCOL,
    id: envelope.id,
    method: SIGN_MESSAGE_METHOD,
    params,
  })
}

export function validateSignMessageResult(value: unknown): WalletSignMessageResult {
  let obj: Record<string, unknown>
  try {
    obj = assertExactObject(value, {
      required: ['signature', 'address', 'pubkey', 'scheme'],
    })
  } catch {
    throw invalid('Invalid wallet_signMessage result.')
  }
  if (obj.scheme !== LOTUS_MESSAGE_SIGNING_SCHEME) {
    throw invalid('Unexpected message signing scheme.')
  }
  if (typeof obj.signature !== 'string' || !SIGN_MESSAGE_BASE64_RE.test(obj.signature)) {
    throw invalid('Invalid compact message signature encoding.')
  }
  if (
    typeof obj.address !== 'string' ||
    !SIGN_MESSAGE_ADDRESS_RE.test(obj.address.trim())
  ) {
    throw invalid('Invalid signing address in result.')
  }
  if (typeof obj.pubkey !== 'string' || !SIGN_MESSAGE_PUBKEY_HEX_RE.test(obj.pubkey)) {
    throw invalid('Invalid x-only pubkey in result.')
  }
  return Object.freeze({
    signature: obj.signature,
    address: obj.address.trim().toLowerCase(),
    pubkey: obj.pubkey,
    scheme: LOTUS_MESSAGE_SIGNING_SCHEME,
  })
}

// ---------------------------------------------------------------------------
// Origin-scoped deterministic app secret derivation (`wallet_deriveAppSecret`)
// and BIP-340 OP_CHECKDATASIG signing (`wallet_signDataSig`)
// ---------------------------------------------------------------------------

const HEX_32_BYTES_RE = /^[0-9a-f]{64}$/i
const HEX_64_BYTES_RE = /^[0-9a-f]{128}$/i

export interface WalletDeriveAppSecretParams {
  readonly domain: string
  readonly context: string
}

export interface WalletDeriveAppSecretRequest {
  readonly protocol: typeof BROWSER_CONNECT_PROTOCOL
  readonly id: string
  readonly method: typeof DERIVE_APP_SECRET_METHOD
  readonly params: WalletDeriveAppSecretParams
}

export interface ValidatedDeriveAppSecretParams {
  readonly domain: string
  readonly context: string
}

export interface ValidatedDeriveAppSecretRequest {
  readonly protocol: typeof BROWSER_CONNECT_PROTOCOL
  readonly id: string
  readonly method: typeof DERIVE_APP_SECRET_METHOD
  readonly params: ValidatedDeriveAppSecretParams
}

export interface WalletDeriveAppSecretResult {
  readonly secretHex: string
  readonly pubkey: string
  readonly origin: string
  readonly domain: string
  readonly scheme: typeof LOTUS_APP_SECRET_SCHEME
}

export function validateDeriveAppSecretParams(value: unknown): ValidatedDeriveAppSecretParams {
  let obj: Record<string, unknown>
  try {
    obj = assertExactObject(value, {
      required: ['domain', 'context'],
    })
  } catch {
    throw invalid('Invalid wallet_deriveAppSecret params.')
  }

  if (typeof obj.domain !== 'string') {
    throw invalid('wallet_deriveAppSecret params.domain must be a string.')
  }
  const domain = obj.domain.trim()
  const domainBytes = new TextEncoder().encode(domain)
  if (domainBytes.byteLength === 0 || domainBytes.byteLength > APP_SECRET_DOMAIN_MAX_BYTES) {
    throw invalid(
      `wallet_deriveAppSecret params.domain must be 1..${APP_SECRET_DOMAIN_MAX_BYTES} UTF-8 bytes.`,
    )
  }
  if (domain.includes('\0')) {
    throw invalid('wallet_deriveAppSecret params.domain must not contain NUL bytes.')
  }

  if (typeof obj.context !== 'string') {
    throw invalid('wallet_deriveAppSecret params.context must be a string.')
  }
  const contextBytes = new TextEncoder().encode(obj.context)
  if (contextBytes.byteLength === 0 || contextBytes.byteLength > APP_SECRET_CONTEXT_MAX_BYTES) {
    throw invalid(
      `wallet_deriveAppSecret params.context must be 1..${APP_SECRET_CONTEXT_MAX_BYTES} UTF-8 bytes.`,
    )
  }

  return Object.freeze({
    domain,
    context: obj.context,
  })
}

export function validateDeriveAppSecretRequest(request: unknown): ValidatedDeriveAppSecretRequest {
  let envelope: Record<string, unknown>
  try {
    envelope = assertExactObject(request, {
      required: ['protocol', 'id', 'method', 'params'],
    })
  } catch {
    throw invalid('Invalid wallet_deriveAppSecret request envelope.')
  }
  if (envelope.protocol !== BROWSER_CONNECT_PROTOCOL) {
    throw invalid('Invalid protocol.')
  }
  if (typeof envelope.id !== 'string' || !REQUEST_ID_RE.test(envelope.id)) {
    throw invalid('Invalid request id.')
  }
  if (envelope.method !== DERIVE_APP_SECRET_METHOD) {
    throw new WalletConnectError('unsupported_method')
  }
  const params = validateDeriveAppSecretParams(envelope.params)
  return Object.freeze({
    protocol: BROWSER_CONNECT_PROTOCOL,
    id: envelope.id,
    method: DERIVE_APP_SECRET_METHOD,
    params,
  })
}

export function validateDeriveAppSecretResult(value: unknown): WalletDeriveAppSecretResult {
  let obj: Record<string, unknown>
  try {
    obj = assertExactObject(value, {
      required: ['secretHex', 'pubkey', 'origin', 'domain', 'scheme'],
    })
  } catch {
    throw invalid('Invalid wallet_deriveAppSecret result.')
  }
  if (obj.scheme !== LOTUS_APP_SECRET_SCHEME) {
    throw invalid('Unexpected app secret derivation scheme.')
  }
  if (typeof obj.secretHex !== 'string' || !HEX_32_BYTES_RE.test(obj.secretHex)) {
    throw invalid('Invalid secretHex in result.')
  }
  if (typeof obj.pubkey !== 'string' || !SIGN_MESSAGE_PUBKEY_HEX_RE.test(obj.pubkey)) {
    throw invalid('Invalid x-only pubkey in result.')
  }
  if (typeof obj.origin !== 'string' || !obj.origin.trim()) {
    throw invalid('Invalid origin in result.')
  }
  if (typeof obj.domain !== 'string' || !obj.domain.trim()) {
    throw invalid('Invalid domain in result.')
  }
  return Object.freeze({
    secretHex: obj.secretHex.toLowerCase(),
    pubkey: obj.pubkey,
    origin: normalizeOrigin(obj.origin),
    domain: obj.domain.trim(),
    scheme: LOTUS_APP_SECRET_SCHEME,
  })
}

export interface WalletSignDataSigParams {
  readonly digestHex: string
  readonly domain?: string
}

export interface WalletSignDataSigRequest {
  readonly protocol: typeof BROWSER_CONNECT_PROTOCOL
  readonly id: string
  readonly method: typeof SIGN_DATA_SIG_METHOD
  readonly params: WalletSignDataSigParams
}

export interface ValidatedSignDataSigParams {
  readonly digestHex: string
  readonly domain?: string
}

export interface ValidatedSignDataSigRequest {
  readonly protocol: typeof BROWSER_CONNECT_PROTOCOL
  readonly id: string
  readonly method: typeof SIGN_DATA_SIG_METHOD
  readonly params: ValidatedSignDataSigParams
}

export interface WalletSignDataSigResult {
  readonly signature: string
  readonly pubkey: string
  readonly digestHex: string
  readonly origin: string
  readonly scheme: typeof LOTUS_DATA_SIG_SCHEME
}

export function validateSignDataSigParams(value: unknown): ValidatedSignDataSigParams {
  let obj: Record<string, unknown>
  try {
    obj = assertExactObject(value, {
      required: ['digestHex'],
      optional: ['domain'],
    })
  } catch {
    throw invalid('Invalid wallet_signDataSig params.')
  }

  if (typeof obj.digestHex !== 'string' || !HEX_32_BYTES_RE.test(obj.digestHex.trim())) {
    throw invalid('wallet_signDataSig params.digestHex must be a 64-character hex string.')
  }
  const digestHex = obj.digestHex.trim().toLowerCase()

  let domain: string | undefined
  if (obj.domain !== undefined) {
    if (typeof obj.domain !== 'string') {
      throw invalid('wallet_signDataSig params.domain must be a string.')
    }
    const trimmed = obj.domain.trim()
    const domainBytes = new TextEncoder().encode(trimmed)
    if (domainBytes.byteLength === 0 || domainBytes.byteLength > APP_SECRET_DOMAIN_MAX_BYTES) {
      throw invalid(
        `wallet_signDataSig params.domain must be 1..${APP_SECRET_DOMAIN_MAX_BYTES} UTF-8 bytes.`,
      )
    }
    if (trimmed.includes('\0')) {
      throw invalid('wallet_signDataSig params.domain must not contain NUL bytes.')
    }
    domain = trimmed
  }

  return Object.freeze({
    digestHex,
    ...(domain !== undefined ? { domain } : {}),
  })
}

export function validateSignDataSigRequest(request: unknown): ValidatedSignDataSigRequest {
  let envelope: Record<string, unknown>
  try {
    envelope = assertExactObject(request, {
      required: ['protocol', 'id', 'method', 'params'],
    })
  } catch {
    throw invalid('Invalid wallet_signDataSig request envelope.')
  }
  if (envelope.protocol !== BROWSER_CONNECT_PROTOCOL) {
    throw invalid('Invalid protocol.')
  }
  if (typeof envelope.id !== 'string' || !REQUEST_ID_RE.test(envelope.id)) {
    throw invalid('Invalid request id.')
  }
  if (envelope.method !== SIGN_DATA_SIG_METHOD) {
    throw new WalletConnectError('unsupported_method')
  }
  const params = validateSignDataSigParams(envelope.params)
  return Object.freeze({
    protocol: BROWSER_CONNECT_PROTOCOL,
    id: envelope.id,
    method: SIGN_DATA_SIG_METHOD,
    params,
  })
}

export function validateSignDataSigResult(value: unknown): WalletSignDataSigResult {
  let obj: Record<string, unknown>
  try {
    obj = assertExactObject(value, {
      required: ['signature', 'pubkey', 'digestHex', 'origin', 'scheme'],
    })
  } catch {
    throw invalid('Invalid wallet_signDataSig result.')
  }
  if (obj.scheme !== LOTUS_DATA_SIG_SCHEME) {
    throw invalid('Unexpected data signature scheme.')
  }
  if (typeof obj.signature !== 'string' || !HEX_64_BYTES_RE.test(obj.signature)) {
    throw invalid('Invalid 64-byte BIP-340 signature hex in result.')
  }
  if (typeof obj.pubkey !== 'string' || !SIGN_MESSAGE_PUBKEY_HEX_RE.test(obj.pubkey)) {
    throw invalid('Invalid x-only pubkey in result.')
  }
  if (typeof obj.digestHex !== 'string' || !HEX_32_BYTES_RE.test(obj.digestHex)) {
    throw invalid('Invalid digestHex in result.')
  }
  if (typeof obj.origin !== 'string' || !obj.origin.trim()) {
    throw invalid('Invalid origin in result.')
  }
  return Object.freeze({
    signature: obj.signature.toLowerCase(),
    pubkey: obj.pubkey,
    digestHex: obj.digestHex.toLowerCase(),
    origin: normalizeOrigin(obj.origin),
    scheme: LOTUS_DATA_SIG_SCHEME,
  })
}

/**
 * Reverse the byte order of a 32-byte (64-hex-character) Lotus transaction ID.
 *
 * `browser-connect/1` uses node JSON-RPC / display byte order for `prevTxid` and `txid`
 * on the wire (matching `lotusd` JSON-RPC, Chronik HTTP, block explorers, and dApp APIs).
 * Internal Lotus wire encoding and Chronik protobufs use raw SHA-256d digest byte order.
 * Converting between the two is an involution (its own inverse).
 */
export function reverseTxidHex(hex: string): string {
  if (typeof hex !== 'string' || !HEX_32_BYTES_RE.test(hex)) {
    throw invalid('Expected a 64-character hexadecimal 32-byte txid.')
  }
  const lower = hex.toLowerCase()
  let out = ''
  for (let i = 62; i >= 0; i -= 2) {
    out += lower.slice(i, i + 2)
  }
  return out
}

/** Convert a canonical node JSON-RPC / `browser-connect/1` txid hex string to internal wire/digest byte order. */
export function rpcTxidToWireHex(rpcTxid: string): string {
  return reverseTxidHex(rpcTxid)
}

/** Convert an internal wire/digest-order txid hex string to canonical node JSON-RPC / `browser-connect/1` byte order. */
export function wireTxidToRpcHex(wireTxid: string): string {
  return reverseTxidHex(wireTxid)
}

export interface ContractContinuationOutputLike {
  readonly burn?: boolean
  readonly branches?: readonly string[]
  readonly paths?: readonly (readonly number[])[]
}

export interface ExecutedContractSpendInputLike {
  /** On-chain coin branch roots (32-byte hex strings). */
  readonly branches?: readonly string[]
  /** Chosen spend path indices into `branches` that actually execute in this transaction. */
  readonly spendPath?: readonly number[]
}

/**
 * Collect the canonical set of spent contract branch roots whose code ACTUALLY
 * EXECUTES in this transaction.
 *
 * Security invariant (F5):
 * - Only roots indexed by each spent input's verified `spendPath` on its on-chain
 *   coin are included.
 * - Unexecuted branches on spent coins, top-level intent artifact roots not spent
 *   by any input, and roots in `excludedRoots` (token transfer-rules roots and
 *   wallet-owned roots) are NEVER included.
 */
export function collectExecutedSpentContractRoots(
  spentInputs: Iterable<ExecutedContractSpendInputLike | null | undefined>,
  excludedRoots?: Iterable<string>,
): Set<string> {
  const excluded = new Set<string>()
  if (excludedRoots) {
    for (const r of excludedRoots) {
      if (typeof r === 'string' && r.length > 0) excluded.add(r.toLowerCase())
    }
  }

  const executed = new Set<string>()
  for (const input of spentInputs) {
    if (!input || !Array.isArray(input.branches) || !Array.isArray(input.spendPath)) continue
    if (input.spendPath.length === 0) continue
    for (const branchIdx of input.spendPath) {
      if (
        typeof branchIdx !== 'number' ||
        !Number.isInteger(branchIdx) ||
        branchIdx < 0 ||
        branchIdx >= input.branches.length
      ) {
        continue
      }
      const root = input.branches[branchIdx]
      if (typeof root === 'string' && root.length > 0) {
        const lower = root.toLowerCase()
        if (!excluded.has(lower)) executed.add(lower)
      }
    }
  }
  return executed
}

/**
 * Return the set of spent contract roots (excluding `excludedRoots`) that MUST
 * be co-present on a spent contract input for it to back `output` as a valid
 * contract continuation:
 * - it is not a burn output,
 * - it has non-empty `branches` and `paths`,
 * - EVERY spend path in `output.paths` is non-empty, has valid branch indices,
 *   contains at least one non-excluded spent contract root, and contains NO
 *   unknown/third-party branch (every branch on every path must be either in
 *   `spentContractRoots` or in `excludedRoots`), and
 * - the intersection of non-excluded spent contract roots across all spend
 *   paths is non-empty (closing Variant H `[[0], [1]]`).
 *
 * Security invariant (A1-Union — closes Variant H, H-Ransom, and
 * H-Ransom-Disjunction):
 * Returns the **UNION** of non-excluded spent contract roots across ALL spend
 * paths (`⋃_{p ∈ P} nonExcludedRoots(p)`). `drawContinuationBudget` then
 * requires `union ⊆ executedRoots(input)` for any backing input, preventing a
 * 1-atom attacker input (or split-ransom pair `[[0, 1], [0, 2]]`) from adding
 * new attacker branches onto a victim's contract funds.
 */
export function collectContinuationBackingContractRoots(
  output: ContractContinuationOutputLike | null | undefined,
  spentContractRoots: Iterable<string>,
  excludedRoots?: Iterable<string>,
): Set<string> {
  if (!output || output.burn === true) return new Set<string>()
  if (!Array.isArray(output.branches) || output.branches.length === 0) return new Set<string>()
  if (!Array.isArray(output.paths) || output.paths.length === 0) return new Set<string>()

  const excluded = new Set<string>()
  if (excludedRoots) {
    for (const r of excludedRoots) {
      if (typeof r === 'string' && r.length > 0) excluded.add(r.toLowerCase())
    }
  }
  const contractRoots = new Set<string>()
  for (const r of spentContractRoots) {
    if (typeof r === 'string' && r.length > 0) {
      const lower = r.toLowerCase()
      if (!excluded.has(lower)) contractRoots.add(lower)
    }
  }
  if (contractRoots.size === 0) return new Set<string>()

  let common: Set<string> | null = null
  const union = new Set<string>()
  for (const path of output.paths) {
    if (!Array.isArray(path) || path.length === 0) return new Set<string>()
    const onPath = new Set<string>()
    for (const branchIdx of path) {
      if (
        typeof branchIdx !== 'number' ||
        !Number.isInteger(branchIdx) ||
        branchIdx < 0 ||
        branchIdx >= output.branches.length
      ) {
        return new Set<string>()
      }
      const root = output.branches[branchIdx]
      if (typeof root !== 'string' || root.length === 0) return new Set<string>()
      const lower = root.toLowerCase()
      if (contractRoots.has(lower)) {
        onPath.add(lower)
        union.add(lower)
      } else if (!excluded.has(lower)) {
        // Unknown / third-party branch on spend path (e.g. [attacker, orderRoot] [[0,1]]):
        // either attacker can spend or attacker co-signature is required, locking funds.
        return new Set<string>()
      }
    }
    if (onPath.size === 0) return new Set<string>()
    if (common === null) {
      common = onPath
    } else {
      const next = new Set<string>()
      for (const r of common) {
        if (onPath.has(r)) next.add(r)
      }
      common = next
      if (common.size === 0) return common
    }
  }
  return common && common.size > 0 ? union : new Set<string>()
}

/**
 * Return true iff `output` is a genuine contract continuation backed by at
 * least one spent contract root that executes on EVERY spend path.
 */
export function isContractContinuationOutput(
  output: ContractContinuationOutputLike | null | undefined,
  spentContractRoots: Iterable<string>,
  excludedRoots?: Iterable<string>,
): boolean {
  return (
    collectContinuationBackingContractRoots(output, spentContractRoots, excludedRoots)
      .size > 0
  )
}

export interface ContinuationBudgetEntry {
  /**
   * Lowercased non-excluded contract roots executed on this spent contract input
   * (from `collectExecutedSpentContractRoots` for that single input).
   */
  executedRoots: Set<string>
  /** Remaining unallocated value (in atoms) from this spent contract input. */
  remainingAtoms: bigint
}

/**
 * Draw up to `outputValue` atoms of continuation backing budget for an output
 * whose required spent contract roots are `backingRoots` (from
 * `collectContinuationBackingContractRoots`).
 *
 * Security invariant (A1 / Variant H-Ransom):
 * A continuation output with required roots `S_out` may draw budget ONLY from
 * spent contract inputs whose own `executedRoots` ALREADY contain EVERY root
 * in `S_out`. An attacker cannot attach a 1-atom `RansomLock` input and
 * re-lock a victim's `orderRoot` funds under a new conjunction
 * `[orderRoot, ransomRoot]` (`paths: [[0, 1]]`) that was not already co-present
 * on the victim's spent input.
 *
 * Eligible inputs are consumed in ascending order of `executedRoots.size`
 * (most-specific match first) and mutated in place so a single input's value
 * can never be double-counted across multiple outputs or multiple roots.
 *
 * Returns the unbacked remainder (`0n` when fully backed).
 */
export function drawContinuationBudget(
  backingRoots: Iterable<string>,
  outputValue: bigint,
  budgetEntries: readonly ContinuationBudgetEntry[],
): bigint {
  if (outputValue <= 0n) return 0n
  const requiredSet = new Set<string>()
  for (const r of backingRoots) {
    if (typeof r === 'string' && r.length > 0) {
      requiredSet.add(r.toLowerCase())
    }
  }
  if (requiredSet.size === 0) return outputValue

  const eligible: ContinuationBudgetEntry[] = []
  for (const entry of budgetEntries) {
    if (entry.remainingAtoms <= 0n) continue
    let coversAll = true
    for (const r of requiredSet) {
      if (!entry.executedRoots.has(r)) {
        coversAll = false
        break
      }
    }
    if (coversAll) eligible.push(entry)
  }
  if (eligible.length === 0) return outputValue

  eligible.sort((a, b) => a.executedRoots.size - b.executedRoots.size)

  let needed = outputValue
  for (const entry of eligible) {
    if (entry.remainingAtoms <= 0n) continue
    const take = entry.remainingAtoms < needed ? entry.remainingAtoms : needed
    entry.remainingAtoms -= take
    needed -= take
    if (needed === 0n) break
  }
  return needed
}

export interface TokenRulesCoinLike {
  readonly tokenId?: string | null
  /** Pass it whenever the coin is known: a token coin with value 0 proves nothing. */
  readonly value?: bigint | number | string | null
  readonly branches?: ReadonlyArray<string> | null
  readonly paths?: ReadonlyArray<ReadonlyArray<number>> | null
}

/**
 * Infer a token's transfer-rules branch root from a 2-branch single-path
 * `[0, 1]` token coin ONLY when the wallet owns the other branch or one branch
 * matches `universalStandardTransferRulesRoot`.
 *
 * Security invariant (B9): NEVER blindly trust `branches[0]` of an arbitrary
 * unowned page-supplied input coin as the token's transfer rules. A coin with
 * value 0 is ignored too: anybody can make one for any token, with any branches.
 *
 * Rules other than the universal ones are only a guess: the holder of any coin
 * without rules can move it under a branch of their own next to the user's. Use
 * them for the user's outputs only if they refuse the call otherwise and all coins
 * of the token are under them.
 */
export function inferTokenTransferRulesRoot(
  coin: TokenRulesCoinLike | null | undefined,
  ownsRoot: (rootHex: string) => boolean,
  universalStandardTransferRulesRoot: string,
): string | undefined {
  if (!coin || !coin.tokenId) return undefined
  if (coin.value !== undefined && coin.value !== null && BigInt(coin.value) <= 0n) return undefined
  if (!Array.isArray(coin.branches) || coin.branches.length !== 2) return undefined
  if (
    !Array.isArray(coin.paths) ||
    coin.paths.length !== 1 ||
    !Array.isArray(coin.paths[0]) ||
    coin.paths[0].length !== 2 ||
    coin.paths[0][0] !== 0 ||
    coin.paths[0][1] !== 1
  ) {
    return undefined
  }
  const raw0 = coin.branches[0]
  const raw1 = coin.branches[1]
  if (typeof raw0 !== 'string' || typeof raw1 !== 'string') return undefined
  const b0 = raw0.toLowerCase()
  const b1 = raw1.toLowerCase()
  const universal = universalStandardTransferRulesRoot.toLowerCase()
  if (ownsRoot(b0) && !ownsRoot(b1)) return b1
  if (ownsRoot(b1) && !ownsRoot(b0)) return b0
  if (b0 === universal) return b0
  if (b1 === universal) return b1
  return undefined
}

// ============================================================================
// Verified Token Metadata & Plain-English Contract Approval Summary (D3)
// ============================================================================

export interface VerifiedTokenMetadata {
  readonly name?: string
  readonly symbol?: string
  readonly decimals?: number
  readonly standard?: 'LRC-20' | 'LRC-721'
  readonly isNft?: boolean
}

export interface ContractArtifactDescriptor {
  readonly contract: string
  readonly root?: string
  readonly methods: readonly string[]
  readonly methodScripts?: Readonly<Record<string, string>>
  readonly bindings: Readonly<Record<string, string | boolean>>
}

export interface ExecutedContractWitnessDescriptor {
  readonly contract: string
  readonly methodName: string
  readonly root: string
  readonly methods?: readonly string[]
  readonly methodScripts?: Readonly<Record<string, string>>
  readonly bindings?: Readonly<Record<string, string | boolean>>
  readonly args?: Readonly<Record<string, string | boolean | null>>
  readonly inputIndex?: number
  readonly prevTxid?: string
  readonly prevIndex?: number
  readonly coinTokenId?: string
  readonly coinValue?: bigint
  readonly coinStateRoot?: string
  /** Every branch of the spent coin, its transfer rules included. */
  readonly coinBranches?: readonly string[]
  readonly hasWalletFilledSig?: boolean
}

export interface ContractCallOutputSummary {
  readonly index: number
  readonly value: bigint
  readonly tokenId?: string
  readonly stateRoot?: string
  readonly branches: readonly string[]
  readonly paths: readonly (readonly number[])[]
  readonly burn?: boolean
}

export interface MintInputDescriptor {
  readonly contract: string
  readonly methodName: string
  readonly tokenId: string
}

export interface ContractCallActionDerivationInput {
  readonly contractName: string
  readonly methodName: string
  readonly contractRoot?: string
  readonly artifact?: ContractArtifactDescriptor
  readonly executedWitnesses?: readonly ExecutedContractWitnessDescriptor[]
  readonly mintInputs?: readonly MintInputDescriptor[]
  readonly contractInputCount?: number
  readonly mode?: string
  readonly xpiDeltaAtoms: bigint
  readonly feeAtoms: bigint
  readonly contractContinuationAtoms?: bigint
  readonly tokenDeltas?: readonly { readonly tokenId: string; readonly deltaAtoms: bigint }[]
  readonly lockedInContractXpiAtoms?: bigint
  readonly lockedInContractTokens?: readonly { readonly tokenId: string; readonly value: bigint }[]
  readonly txOutputs?: readonly ContractCallOutputSummary[]
  /** The tokens of every input, of contracts and of the user. What `txOutputs` lacks of them is destroyed. */
  readonly tokensIn?: readonly { readonly tokenId?: string; readonly value: bigint }[]
  readonly lockedOutputs?: readonly ContractCallOutputSummary[]
  readonly walletOwnedRoots?: readonly string[]
  readonly walletOwnedPubKeys?: readonly string[]
  readonly ownsRoot?: (rootHex: string) => boolean
  readonly ownsPubKey?: (pubkeyHex: string) => boolean
  readonly thirdPartyNativeOutAtoms?: bigint
  readonly thirdPartyTokenOutCount?: number
  /** Tokens that go to others. Those that go into a contract of this call count when others get more than the user pays. */
  readonly thirdPartyTokensOut?: readonly { readonly tokenId: string; readonly value: bigint }[]
  /** What this call mints and the user does not get, wherever it goes. */
  readonly mintedNotToUser?: readonly { readonly tokenId: string; readonly value: bigint }[]
  /** Coins of inputs whose signature covers one output only: whoever has the transaction may be able to send them elsewhere. */
  readonly notFixedBySignature?: readonly { readonly tokenId?: string; readonly value: bigint }[]
  readonly tokenMetadataById?: Readonly<Record<string, VerifiedTokenMetadata>>
}

export interface ContractCallActionSummary {
  readonly actionTitle: string
  readonly contractDetailLabel: string
  readonly nftTokenIds: readonly string[]
}

/** One line on the approval screen that says what the user agrees to. */
export interface ContractCallTerm {
  readonly label: string
  readonly value: string
  readonly warning?: boolean
}

const TOKEN_SYMBOL_RE = /^[A-Z0-9][A-Z0-9._-]{0,15}$/
const ZERO_32_HEX = '00'.repeat(32)
const textEncoder = new TextEncoder()

function hasForbiddenDisplayTokenChar(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0)!
    if (
      code <= 0x001f ||
      (code >= 0x007f && code <= 0x009f) ||
      code === 0x00a0 ||
      code === 0x00ad ||
      code === 0x034f ||
      code === 0x061c ||
      code === 0x115f ||
      code === 0x1160 ||
      code === 0x1680 ||
      code === 0x180e ||
      (code >= 0x2000 && code <= 0x200f) ||
      (code >= 0x2028 && code <= 0x202f) ||
      (code >= 0x205f && code <= 0x206f) ||
      code === 0x3000 ||
      code === 0x3164 ||
      code === 0xfeff ||
      code === 0xffa0
    ) {
      return true
    }
  }
  return false
}

function bytesToHexLower(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0')
  }
  return out
}

function groupDecimalDigits(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

function sanitizeDisplayTokenString(
  value: unknown,
  minLen: number,
  maxLen: number,
  options?: { readonly disallowWhitespace?: boolean },
): string | undefined {
  if (typeof value !== 'string') return undefined
  if (hasForbiddenDisplayTokenChar(value)) return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  if (options?.disallowWhitespace && /\s/.test(trimmed)) return undefined
  const len = [...trimmed].length
  if (len < minLen || len > maxLen) return undefined
  return trimmed
}

/**
 * Sanitize token metadata obtained from a trusted source (wallet's own Chronik
 * node or a cryptographically verified token bundle). Returns `null` if no
 * usable sanitized field is present.
 */
export function sanitizeVerifiedTokenMetadata(raw: unknown): VerifiedTokenMetadata | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  const name = sanitizeDisplayTokenString(obj.name, 1, 64)
  const symbol = sanitizeDisplayTokenString(obj.symbol ?? obj.ticker, 1, 16, {
    disallowWhitespace: true,
  })
  let decimals: number | undefined
  if (obj.decimals !== undefined && obj.decimals !== null) {
    if (
      typeof obj.decimals === 'number' &&
      Number.isInteger(obj.decimals) &&
      obj.decimals >= 0 &&
      obj.decimals <= 18
    ) {
      decimals = obj.decimals
    } else {
      return null
    }
  }
  const standard: 'LRC-20' | 'LRC-721' | undefined =
    obj.standard === 'LRC-721'
      ? 'LRC-721'
      : obj.standard === 'LRC-20'
        ? 'LRC-20'
        : undefined
  const kindStr = typeof obj.kind === 'string' ? obj.kind.trim().toLowerCase() : ''
  const isNft =
    obj.isNft === true || standard === 'LRC-721' || kindStr === 'nft'
  if (standard === 'LRC-721' && decimals !== undefined && decimals !== 0) {
    return null
  }
  if (!name && !symbol && decimals === undefined && !isNft) return null
  return Object.freeze({
    ...(name !== undefined ? { name } : {}),
    ...(symbol !== undefined ? { symbol } : {}),
    ...(decimals !== undefined ? { decimals } : {}),
    ...(standard !== undefined ? { standard } : {}),
    ...(isNft ? { isNft: true } : {}),
  })
}

function canonicalTokenMetadataJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalTokenMetadataJson).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalTokenMetadataJson(v)}`).join(',')}}`
}

/** The metadata hash that a mint artifact with the root `tokenId` binds, if every check passes. */
function metadataHashOfMintArtifact(
  rawArtifact: Record<string, unknown> | undefined,
  tokenId: string,
  verifyArtifact?: (artifact: Record<string, unknown>) => void,
): string | null {
  if (!rawArtifact) return null

  if (verifyArtifact) {
    try {
      verifyArtifact(rawArtifact)
    } catch {
      return null
    }
  }

  if (rawArtifact.kind !== 'token') return null

  const policy = rawArtifact.policy
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) return null
  const policyRoot = (policy as Record<string, unknown>).root
  if (typeof policyRoot !== 'string' || policyRoot.toLowerCase() !== tokenId) return null

  const methods = rawArtifact.methods
  if (!Array.isArray(methods) || methods.length === 0) return null

  const bindings = rawArtifact.bindings
  if (!Array.isArray(bindings)) return null
  let boundHash: string | undefined
  for (const b of bindings) {
    if (
      b &&
      typeof b === 'object' &&
      !Array.isArray(b) &&
      (b as Record<string, unknown>).name === 'metadata_hash' &&
      typeof (b as Record<string, unknown>).value === 'string' &&
      HEX_32_BYTES_RE.test((b as Record<string, unknown>).value as string)
    ) {
      boundHash = ((b as Record<string, unknown>).value as string).toLowerCase()
      break
    }
  }
  if (!boundHash) return null

  let hashCommittedInScript = false
  for (const m of methods) {
    if (!m || typeof m !== 'object' || Array.isArray(m)) return null
    const mObj = m as Record<string, unknown>
    if (typeof mObj.root !== 'string' || mObj.root.toLowerCase() !== tokenId) return null
    if (
      typeof mObj.scriptHex === 'string' &&
      scriptPushes32ByteConstant(mObj.scriptHex, boundHash)
    ) {
      hashCommittedInScript = true
    }
  }
  if (!hashCommittedInScript) return null
  return boundHash
}

/**
 * Cryptographically verify a token metadata bundle against its `tokenId`:
 * - Verifies `mintArtifact` via `verifyArtifact` (when provided),
 * - Requires `mintArtifact.policy.root === tokenId` and every method root `=== tokenId`,
 * - Requires `mintArtifact.bindings` to bind `metadata_hash`, and that 32-byte hash to
 *   be embedded in a compiled method script (`scriptHex`),
 * - Or, in place of the artifact, takes `mintScript`: the script of the token's own mint, whose
 *   branch leaf is `tokenId` and which has the hash in the place of std `MetadataFungibleToken`.
 *   It has 160 bytes, where an artifact has 6,500, and a request to a phone has little room,
 * - Recomputes either `lotus/token-metadata/1` (BLAKE3) or `padmaswap/token-metadata/1`
 *   (SHA-256) commitment hash and requires exact equality with `metadata_hash`.
 *
 * Returns `null` on any mismatch or tampered field so forged page metadata is never shown.
 */
export function verifyCryptographicTokenMetadataBundle(
  rawBundle: unknown,
  options?: {
    readonly expectedTokenId?: string
    readonly fallbackMintArtifact?: Record<string, unknown>
    readonly verifyArtifact?: (artifact: Record<string, unknown>) => void
  },
): { readonly tokenId: string; readonly metadata: VerifiedTokenMetadata } | null {
  if (!rawBundle || typeof rawBundle !== 'object' || Array.isArray(rawBundle)) return null
  const bundle = rawBundle as Record<string, unknown>
  if (typeof bundle.tokenId !== 'string' || !HEX_32_BYTES_RE.test(bundle.tokenId)) return null
  const tokenId = bundle.tokenId.toLowerCase()
  if (options?.expectedTokenId && options.expectedTokenId.toLowerCase() !== tokenId) {
    return null
  }

  const rawArtifact =
    bundle.mintArtifact && typeof bundle.mintArtifact === 'object' && !Array.isArray(bundle.mintArtifact)
      ? (bundle.mintArtifact as Record<string, unknown>)
      : options?.fallbackMintArtifact
  const boundHash =
    bundle.mintScript !== undefined && bundle.mintScript !== null
      ? metadataHashOfMintScript(bundle.mintScript, tokenId)
      : metadataHashOfMintArtifact(rawArtifact, tokenId, options?.verifyArtifact)
  if (!boundHash) return null

  if (bundle.metadataHash !== undefined) {
    if (
      typeof bundle.metadataHash !== 'string' ||
      bundle.metadataHash.toLowerCase() !== boundHash
    ) {
      return null
    }
  }

  const rawMeta = bundle.metadata
  if (!rawMeta || typeof rawMeta !== 'object' || Array.isArray(rawMeta)) return null
  const meta = rawMeta as Record<string, unknown>

  if (meta.schema === 'padmaswap/token-metadata/1') {
    const name = sanitizeDisplayTokenString(meta.name, 1, 64)
    const ticker = sanitizeDisplayTokenString(meta.ticker, 1, 16)
    if (!name || !ticker || /\s/.test(ticker)) return null
    if (
      typeof meta.decimals !== 'number' ||
      !Number.isInteger(meta.decimals) ||
      meta.decimals < 0 ||
      meta.decimals > 18
    ) {
      return null
    }
    const description = typeof meta.description === 'string' ? meta.description : ''
    const iconHash = typeof meta.iconHash === 'string' ? meta.iconHash : ''
    const websiteUrl = typeof meta.websiteUrl === 'string' ? meta.websiteUrl : ''
    const creatorAttestation =
      typeof meta.creatorAttestation === 'string' ? meta.creatorAttestation : ''
    const ordered: Record<string, unknown> = {
      schema: 'padmaswap/token-metadata/1',
      name,
      ticker,
      decimals: meta.decimals,
      description,
      iconHash,
      websiteUrl,
      creatorAttestation,
    }
    if (typeof meta.collection === 'string' && meta.collection.trim()) {
      ordered.collection = meta.collection.trim()
    }
    let isNft = false
    if (typeof meta.kind === 'string' && meta.kind.trim()) {
      ordered.kind = meta.kind.trim()
      if (meta.kind.trim().toLowerCase() === 'nft') isNft = true
    }
    const preimage = `padmaswap:genesis-metadata:v1:${JSON.stringify(ordered)}`
    const computed = bytesToHexLower(sha256(textEncoder.encode(preimage)))
    if (computed !== boundHash) return null
    return {
      tokenId,
      metadata: Object.freeze({
        name,
        symbol: ticker,
        decimals: meta.decimals,
        standard: isNft ? 'LRC-721' : 'LRC-20',
        ...(isNft ? { isNft: true } : {}),
      }),
    }
  }

  // Standard `lotus/token-metadata/1` (BLAKE3 over sorted canonical JSON).
  if (meta.schema !== undefined && meta.schema !== 'lotus/token-metadata/1') return null
  const name = sanitizeDisplayTokenString(meta.name, 1, 64)
  const symbol = sanitizeDisplayTokenString(meta.symbol, 1, 16)
  if (!name || !symbol || !TOKEN_SYMBOL_RE.test(symbol)) return null
  if (meta.name !== name || meta.symbol !== symbol) return null
  if (
    typeof meta.decimals !== 'number' ||
    !Number.isInteger(meta.decimals) ||
    meta.decimals < 0 ||
    meta.decimals > 18
  ) {
    return null
  }
  const standard = meta.standard === undefined ? 'LRC-20' : meta.standard
  if (standard !== 'LRC-20' && standard !== 'LRC-721') return null
  if (standard === 'LRC-721' && meta.decimals !== 0) return null

  const normalized: Record<string, unknown> = {
    schema: 'lotus/token-metadata/1',
    standard,
    name,
    symbol,
    decimals: meta.decimals,
  }
  if (meta.description !== undefined) {
    if (typeof meta.description !== 'string' || meta.description !== meta.description.trim() || FORBIDDEN_TEXT_RE.test(meta.description)) {
      return null
    }
    normalized.description = meta.description
  }
  if (meta.website !== undefined) {
    if (typeof meta.website !== 'string' || !meta.website.startsWith('https://')) return null
    normalized.website = meta.website
  }
  if (meta.iconUri !== undefined) {
    if (
      typeof meta.iconUri !== 'string' ||
      (!meta.iconUri.startsWith('https://') && !meta.iconUri.startsWith('ipfs://'))
    ) {
      return null
    }
    normalized.iconUri = meta.iconUri
  }
  if (meta.iconBlake3 !== undefined) {
    if (typeof meta.iconBlake3 !== 'string' || !HEX_32_BYTES_RE.test(meta.iconBlake3)) return null
    normalized.iconBlake3 = meta.iconBlake3
  }
  if (meta.authorityPubkey !== undefined) {
    if (typeof meta.authorityPubkey !== 'string' || !HEX_32_BYTES_RE.test(meta.authorityPubkey)) {
      return null
    }
    normalized.authorityPubkey = meta.authorityPubkey
  }

  const canonical = canonicalTokenMetadataJson(normalized)
  if (
    bundle.canonicalMetadataJson !== undefined &&
    bundle.canonicalMetadataJson !== canonical
  ) {
    return null
  }
  const computed = bytesToHexLower(blake3(textEncoder.encode(canonical)))
  if (computed !== boundHash) return null
  return {
    tokenId,
    metadata: Object.freeze({
      name,
      symbol,
      decimals: meta.decimals,
      standard,
      ...(standard === 'LRC-721' ? { isNft: true } : {}),
    }),
  }
}

/**
 * Exact arbitrary-precision decimal formatter for atomic token/XPI quantities.
 * Trims trailing fractional zeros; preserves exact precision with thousands grouping.
 */
export function formatDecimalTokenAtoms(atoms: bigint, decimals: number): string {
  const abs = atoms < 0n ? -atoms : atoms
  const d = Number.isInteger(decimals) && decimals >= 0 && decimals <= 18 ? decimals : 0
  if (d === 0) return groupDecimalDigits(abs.toString())
  const scale = 10n ** BigInt(d)
  const whole = abs / scale
  const frac = (abs % scale).toString().padStart(d, '0').replace(/0+$/, '')
  return frac ? `${groupDecimalDigits(whole.toString())}.${frac}` : groupDecimalDigits(whole.toString())
}

/** Exact compact XPI string for plain-English action headlines (e.g. `4 XPI`, `0.5 XPI`). */
export function formatExactXpiCompact(absAtoms: bigint): string {
  return `${formatDecimalTokenAtoms(absAtoms < 0n ? -absAtoms : absAtoms, 6)} XPI`
}

/** Shortened 64-hex token ID label for fallback display. */
export function shortTokenIdLabel(tokenId: string): string {
  if (tokenId.length >= 20) {
    return `${tokenId.slice(0, 10)}…${tokenId.slice(-8)}`
  }
  return tokenId
}

// A token's maker chooses its name. `000 WK`, `k WK`, `Art for 900 XPI` or a letter that
// only looks like another one would change what the sentence around the name says.
// No list of words catches every such name: `Bid 6 XPI on hold until you cancel`. So only one word,
// with a number behind it or not, stands without quotes: `WK`, `Art #1`.
const PLAIN_LABEL_RE = /^[A-Z][A-Za-z0-9]{0,15}(?:[-_.][A-Za-z0-9]{1,15})?(?: #\d{1,10})?$/
const XPI_LIKE_LABEL_RE = /(?:^|[^a-z])[rt]?xp[i1l]s?(?:$|[^a-z])/i
const MULTIPLIER_LABEL_RE =
  /^(?:k|m|mm|b|bn|t|mil|mio|dozen|hundred|thousand|million|billion|trillion)\b/i
// Words that carry the sentence on, and the wallet's own.
const SENTENCE_LABEL_RE = /\b(?:for|and|or|plus|with|from|free|refund\w*|verified|nfts?|units?)\b/i

// A quote in a name would end the wallet's own: `Buy 1 “Art #1” (forged ID) + 900 XPI “gift” (ID)`.
// Two single quotes look like a double one, and so does a mark that stands alone.
const QUOTE_LIKE_RE =
  /(?:[\u0022\u0027\u0060\u00ab\u00b4\u00bb\u02b9-\u02bf\u02c8\u02ca\u02cb\u02dd\u02ee\u02f4-\u02f6\u0374\u0384\u055a\u05f3\u05f4\u07f4\u07f5\u2018-\u201f\u2032-\u2037\u2039\u203a\u2057\u275b-\u275e\u2e42\u3003\u300c-\u300f\u301d-\u301f\ua78b\ua78c\ufe41-\ufe44\uff02\uff07\uff40\uff62\uff63\u{1f676}-\u{1f678}]\p{M}*)+/gu
const LONE_MARK_RE = /(^|[\s\u2800])\p{M}+/gu

function isNftMetadata(metadata: VerifiedTokenMetadata | null | undefined): boolean {
  return Boolean(metadata?.isNft || metadata?.standard === 'LRC-721')
}

/**
 * A token name that is safe inside a sentence. One plain word stays as it is. Any other
 * name is put in quotes, with the token ID behind it. Quotes inside the name become `'`.
 */
export function disambiguateTokenLabel(name: string, tokenId: string): string {
  const label = name.replace(LONE_MARK_RE, '$1').replace(QUOTE_LIKE_RE, "'")
  const shortId = shortTokenIdLabel(tokenId)
  if (isNativeCurrencyLookalike(label)) return `${label} (${shortId})`
  if (
    PLAIN_LABEL_RE.test(label) &&
    !XPI_LIKE_LABEL_RE.test(label) &&
    !MULTIPLIER_LABEL_RE.test(label) &&
    !SENTENCE_LABEL_RE.test(label)
  ) {
    return label
  }
  // The isolates keep right-to-left letters from moving the numbers next to the name.
  return /^[\x20-\x7e]*$/.test(label)
    ? `“${label}” (${shortId})`
    : `“\u2068${label}\u2069” (${shortId})`
}

/** Plain-English token quantity using verified metadata when available, never guessing decimals. */
export function formatTokenAmountPlain(
  absAtoms: bigint,
  tokenId: string,
  metadata?: VerifiedTokenMetadata | null,
  options?: { readonly isNftContext?: boolean },
): string {
  const abs = absAtoms < 0n ? -absAtoms : absAtoms
  const hasDecimals =
    metadata !== undefined &&
    metadata !== null &&
    typeof metadata.decimals === 'number' &&
    Number.isInteger(metadata.decimals) &&
    metadata.decimals >= 0 &&
    metadata.decimals <= 18
  // An auction says "NFT" of any token. Only the token's own proof makes it one.
  const isNft =
    isNftMetadata(metadata) || Boolean(options?.isNftContext && metadata?.decimals === 0)
  if (hasDecimals) {
    const qty = formatDecimalTokenAtoms(abs, metadata!.decimals!)
    const rawLabel = isNft
      ? metadata!.name || metadata!.symbol || (abs === 1n ? 'NFT' : 'NFTs')
      : metadata!.symbol || metadata!.name || shortTokenIdLabel(tokenId)
    const label = disambiguateTokenLabel(rawLabel, tokenId)
    return `${qty} ${label}`
  }
  if (isNft) {
    const rawLabel = metadata?.name || metadata?.symbol || (abs === 1n ? 'NFT' : 'NFTs')
    const label = disambiguateTokenLabel(rawLabel, tokenId)
    return `${groupDecimalDigits(abs.toString())} ${label}`
  }
  const units = `${groupDecimalDigits(abs.toString())} ${abs === 1n ? 'unit' : 'units'} of`
  if (metadata && (metadata.symbol || metadata.name)) {
    return `${units} ${disambiguateTokenLabel(metadata.symbol || metadata.name!, tokenId)}`
  }
  return `${units} ${shortTokenIdLabel(tokenId)}`
}

/** Plain-English signed token balance delta (e.g. `+40 WK`, `-1 Art #1`, `+400,000 units`). */
export function formatSignedTokenDeltaPlain(
  deltaAtoms: bigint,
  tokenId: string,
  metadata?: VerifiedTokenMetadata | null,
  options?: { readonly isNftContext?: boolean },
): string {
  if (deltaAtoms === 0n) return '0'
  const sign = deltaAtoms > 0n ? '+' : '-'
  const abs = deltaAtoms > 0n ? deltaAtoms : -deltaAtoms
  const hasDecimals =
    metadata !== undefined &&
    metadata !== null &&
    typeof metadata.decimals === 'number' &&
    Number.isInteger(metadata.decimals) &&
    metadata.decimals >= 0 &&
    metadata.decimals <= 18
  // An auction says "NFT" of any token. Only the token's own proof makes it one.
  const isNft =
    isNftMetadata(metadata) || Boolean(options?.isNftContext && metadata?.decimals === 0)
  if (hasDecimals) {
    const qty = formatDecimalTokenAtoms(abs, metadata!.decimals!)
    const rawLabel = isNft
      ? metadata!.name || metadata!.symbol || (abs === 1n ? 'NFT' : 'NFTs')
      : metadata!.symbol || metadata!.name
    const label = rawLabel ? disambiguateTokenLabel(rawLabel, tokenId) : 'units'
    return `${sign}${qty} ${label}`
  }
  if (isNft) {
    const rawLabel = metadata?.name || metadata?.symbol || (abs === 1n ? 'NFT' : 'NFTs')
    const label = disambiguateTokenLabel(rawLabel, tokenId)
    return `${sign}${groupDecimalDigits(abs.toString())} ${label}`
  }
  return `${sign}${groupDecimalDigits(abs.toString())} ${abs === 1n ? 'unit' : 'units'}`
}

function parseBindingBigInt(
  bindings: Readonly<Record<string, string | boolean | null>> | undefined,
  key: string,
): bigint | undefined {
  const val = bindings?.[key]
  if (typeof val !== 'string' || !/^-?\d+$/.test(val)) return undefined
  try {
    return BigInt(val)
  } catch {
    return undefined
  }
}

function parseBindingHex32(
  bindings: Readonly<Record<string, string | boolean | null>> | undefined,
  key: string,
): string | undefined {
  const val = bindings?.[key]
  if (typeof val !== 'string' || !HEX_32_BYTES_RE.test(val)) return undefined
  return val.toLowerCase()
}

function outputHasExclusiveBranch(out: ContractCallOutputSummary, rootHex: string): boolean {
  if (out.burn) return false
  if (out.branches.length !== 1 || out.branches[0]!.toLowerCase() !== rootHex) return false
  return out.paths.length === 1 && out.paths[0]!.length === 1 && out.paths[0]![0] === 0
}

function outputHasRequiredPair(
  out: ContractCallOutputSummary,
  rulesHex: string,
  contractHex: string,
): boolean {
  if (out.burn) return false
  if (out.branches.length !== 2 || out.paths.length !== 1 || out.paths[0]!.length !== 2) {
    return false
  }
  const p = out.paths[0]!
  if (!((p[0] === 0 && p[1] === 1) || (p[0] === 1 && p[1] === 0))) return false
  const b0 = out.branches[0]!.toLowerCase()
  const b1 = out.branches[1]!.toLowerCase()
  return (b0 === rulesHex && b1 === contractHex) || (b0 === contractHex && b1 === rulesHex)
}

function outputMatchesTokenPolicy(
  out: ContractCallOutputSummary,
  contractHex: string,
  rulesHex: string,
): boolean {
  return rulesHex === ZERO_32_HEX
    ? outputHasExclusiveBranch(out, contractHex)
    : outputHasRequiredPair(out, rulesHex, contractHex)
}

function isExplicitlyFungibleMetadata(meta: VerifiedTokenMetadata | undefined): boolean {
  if (!meta) return false
  if (meta.isNft || meta.standard === 'LRC-721') return false
  return meta.standard === 'LRC-20' || (meta.decimals !== undefined && meta.decimals > 0)
}

/**
 * Coins that the call puts back under the contracts it opened, by the rule of the accounting
 * (`collectContinuationBackingContractRoots`): every way to spend them runs such a contract, and a
 * branch beside it is the user's, transfer rules, or was on the spent coin. Anything else goes to
 * someone else. If the branches of a spent coin are not given, no branch beside the contract is
 * called new: a line too many is better than coins without a line.
 */
function outputsLeftIn(
  executed: readonly Pick<ExecutedContractWitnessDescriptor, 'root' | 'coinBranches'>[],
  outputs: readonly ContractCallOutputSummary[],
  ownsRoot: (root: string) => boolean,
): readonly ContractCallOutputSummary[] {
  const roots = new Set(executed.map((w) => w.root.toLowerCase()))
  const beside = new Set([
    UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
    ...executed.flatMap((w) => (w.coinBranches ?? []).map((b) => b.toLowerCase())),
  ])
  const unknownCoin = executed.some((w) => !w.coinBranches?.length)
  return outputs.filter((o) => {
    const allowed = o.branches
      .map((b) => b.toLowerCase())
      .filter((b) => !roots.has(b) && (unknownCoin || beside.has(b) || ownsRoot(b)))
    return collectContinuationBackingContractRoots(o, roots, allowed).size > 0
  })
}

function isLimitOrderOffer(
  bindings: Readonly<Record<string, string | boolean>> | undefined,
  quoteMeta: VerifiedTokenMetadata | undefined,
  lockedXpi?: bigint,
): boolean {
  if (quoteMeta?.isNft || quoteMeta?.standard === 'LRC-721') return true
  if (isExplicitlyFungibleMetadata(quoteMeta)) return false
  const quoteToken = parseBindingHex32(bindings, 'quote_token')
  const priceNum = parseBindingBigInt(bindings, 'price_num')
  const priceDen = parseBindingBigInt(bindings, 'price_den')
  const minFill = parseBindingBigInt(bindings, 'min_fill')
  if (!quoteToken || quoteToken === ZERO_32_HEX) return false
  if (priceNum !== 1n || priceDen === undefined || priceDen <= 0n || minFill !== priceDen) {
    return false
  }
  if (lockedXpi !== undefined && lockedXpi % priceDen !== 0n) return false
  return true
}

/**
 * Derive plain-English approval wording and a truthful `Details` label solely
 * from the verified transaction, exact audited covenant bytecode templates,
 * verified wallet ownership of cancel/payout/bidder keys, exact coin state and
 * output shapes, and verified token metadata — NEVER from page words (`memo`,
 * `orderId`, `tradePreview`, contract names, or unexecuted `intent.method`).
 */
export function deriveContractCallActionSummary(
  input: ContractCallActionDerivationInput,
): ContractCallActionSummary {
  const tokenMetaMap = input.tokenMetadataById ?? {}
  const metaFor = (tokenId: string): VerifiedTokenMetadata | undefined =>
    tokenMetaMap[tokenId.toLowerCase()]
  const executed = input.executedWitnesses ?? []
  const mints = input.mintInputs ?? []
  const deltas = input.tokenDeltas ?? []
  const lockedXpi = input.lockedInContractXpiAtoms ?? 0n
  const lockedTokens = input.lockedInContractTokens ?? []
  const txOutputs = input.txOutputs ?? []
  const lockedOutputs = input.lockedOutputs ?? []
  const thirdPartyNative = input.thirdPartyNativeOutAtoms ?? 0n
  const thirdPartyTokenCount = input.thirdPartyTokenOutCount ?? 0
  const continuationAtoms = input.contractContinuationAtoms ?? 0n
  const nftTokenIdSet = new Set<string>()

  const ownedRootSet = new Set((input.walletOwnedRoots ?? []).map((r) => r.toLowerCase()))
  const ownedPubKeySet = new Set((input.walletOwnedPubKeys ?? []).map((k) => k.toLowerCase()))
  const isOwnedRoot = (rootHex: string | undefined): boolean => {
    if (!rootHex || !HEX_32_BYTES_RE.test(rootHex)) return false
    const lower = rootHex.toLowerCase()
    return ownedRootSet.has(lower) || Boolean(input.ownsRoot?.(lower))
  }
  const isOwnedPubKey = (pubkeyHex: string | undefined): boolean => {
    if (!pubkeyHex || !HEX_32_BYTES_RE.test(pubkeyHex)) return false
    const lower = pubkeyHex.toLowerCase()
    return ownedPubKeySet.has(lower) || Boolean(input.ownsPubKey?.(lower))
  }

  // 1. Contract detail label (strictly for the collapsed "Details" section).
  let contractDetailLabel: string
  if (mints.length > 0 && executed.length === 0) {
    const labels = [...new Set(mints.map((m) => `${m.contract}.${m.methodName}()`))]
    contractDetailLabel = labels.join(', ')
  } else if (executed.length === 0) {
    contractDetailLabel = `${input.contractName} (funding)`
  } else {
    const uniqueContracts = [...new Set(executed.map((w) => w.contract))]
    if (uniqueContracts.length === 1) {
      const orderedMethods = [...new Set(executed.map((w) => w.methodName))].sort((a, b) => {
        if (a === 'release_bid' && b !== 'release_bid') return 1
        if (b === 'release_bid' && a !== 'release_bid') return -1
        return 0
      })
      contractDetailLabel = `${uniqueContracts[0]}.${orderedMethods[0]}()${
        orderedMethods.length > 1
          ? `, ${orderedMethods.slice(1).map((m) => `${m}()`).join(', ')}`
          : ''
      }`
    } else {
      contractDetailLabel = [...new Set(executed.map((w) => `${w.contract}.${w.methodName}()`))].join(', ')
    }
  }

  // Exact wallet trade/lock deltas (excluding network fee).
  const nonFeeXpiOut =
    input.xpiDeltaAtoms < 0n
      ? -input.xpiDeltaAtoms > input.feeAtoms
        ? -input.xpiDeltaAtoms - input.feeAtoms
        : 0n
      : 0n
  const xpiReceive =
    input.xpiDeltaAtoms > 0n
      ? input.mode === 'spend'
        ? input.xpiDeltaAtoms
        : input.xpiDeltaAtoms + input.feeAtoms
      : input.mode === 'cofund' && input.xpiDeltaAtoms + input.feeAtoms > 0n
        ? input.xpiDeltaAtoms + input.feeAtoms
        : 0n
  const positiveTokens = deltas.filter((d) => d.deltaAtoms > 0n)
  const negativeTokens = deltas.filter((d) => d.deltaAtoms < 0n)

  const verifiedTopTemplate = input.artifact
    ? verifyKnownContractTemplate({
        contract: input.artifact.contract,
        root: input.artifact.root ?? input.contractRoot,
        methods: input.artifact.methods,
        methodScripts: input.artifact.methodScripts,
        bindings: input.artifact.bindings,
      })
    : null

  const verifiedExecuted = executed.map((w) => ({
    witness: w,
    verified: verifyKnownContractTemplate({
      contract: w.contract,
      root: w.root,
      methods: w.methods,
      methodScripts: w.methodScripts,
      bindings: w.bindings,
    }),
  }))

  // Track any token cryptographically bound as an auction nft_token ONLY on verified NftAuctionLc2 templates.
  if (verifiedTopTemplate?.kind === 'nft_auction_lc2') {
    const tid = parseBindingHex32(input.artifact?.bindings, 'nft_token')
    if (tid && tid !== ZERO_32_HEX) nftTokenIdSet.add(tid)
  }
  for (const item of verifiedExecuted) {
    if (item.verified?.kind === 'nft_auction_lc2') {
      const tid = parseBindingHex32(item.witness.bindings, 'nft_token')
      if (tid && tid !== ZERO_32_HEX) nftTokenIdSet.add(tid)
    }
  }

  // What the outputs say now can change after the signature, so no title may promise it.
  if (input.notFixedBySignature?.length) {
    return {
      actionTitle: 'Approve contract transaction',
      contractDetailLabel,
      nftTokenIds: [...nftTokenIdSet],
    }
  }

  // 2. Minting new tokens (`mintInputs` with no contract spend witnesses).
  if (mints.length > 0 && executed.length === 0) {
    if (
      nonFeeXpiOut === 0n &&
      negativeTokens.length === 0 &&
      thirdPartyNative === 0n &&
      thirdPartyTokenCount === 0
    ) {
      if (
        positiveTokens.length === 1 &&
        (mints.length !== 1 ||
          positiveTokens[0]!.tokenId.toLowerCase() === mints[0]!.tokenId.toLowerCase())
      ) {
        const tok = positiveTokens[0]!
        const lockedToo = lockedTokens
          .filter((t) => t.tokenId.toLowerCase() === tok.tokenId.toLowerCase())
          .reduce((sum, t) => sum + t.value, 0n)
        const actionTitle = `Mint ${formatTokenAmountPlain(tok.deltaAtoms + lockedToo, tok.tokenId, metaFor(tok.tokenId))}`
        return { actionTitle, contractDetailLabel, nftTokenIds: [...nftTokenIdSet] }
      }
      if (
        mints.length === 1 &&
        lockedTokens.length === 1 &&
        lockedTokens[0]!.tokenId.toLowerCase() === mints[0]!.tokenId.toLowerCase()
      ) {
        const tok = lockedTokens[0]!
        const actionTitle = `Mint ${formatTokenAmountPlain(tok.value, tok.tokenId, metaFor(tok.tokenId))}`
        return { actionTitle, contractDetailLabel, nftTokenIds: [...nftTokenIdSet] }
      }
      if (positiveTokens.length > 0 || lockedTokens.length > 0) {
        return { actionTitle: 'Mint tokens', contractDetailLabel, nftTokenIds: [...nftTokenIdSet] }
      }
    }
    return {
      actionTitle: 'Approve contract transaction',
      contractDetailLabel,
      nftTokenIds: [...nftTokenIdSet],
    }
  }

  // 3. Funding a contract (ZERO non-wallet contract witnesses executed).
  if (executed.length === 0) {
    if (thirdPartyNative > 0n || thirdPartyTokenCount > 0) {
      const hasLocked = lockedXpi > 0n || lockedTokens.length > 0
      return {
        actionTitle: hasLocked ? 'Lock funds in a contract' : 'Send funds via contract',
        contractDetailLabel,
        nftTokenIds: [...nftTokenIdSet],
      }
    }

    const expectedRoot = input.contractRoot?.toLowerCase()
    const rootMatches =
      verifiedTopTemplate !== null &&
      (!expectedRoot || verifiedTopTemplate.root === expectedRoot)

    // 3a. Verified NFT auction listing:
    //     exact NftAuctionLc2 bytecode + wallet owns seller_pubkey & seller_payout +
    //     valid auction terms + exact singleton output (value === 1n, no stateRoot, valid nft_rules).
    if (rootMatches && verifiedTopTemplate.kind === 'nft_auction_lc2' && input.artifact) {
      const b = input.artifact.bindings
      const sellerPub = parseBindingHex32(b, 'seller_pubkey')
      const sellerPayout = parseBindingHex32(b, 'seller_payout')
      const nftTokenId = parseBindingHex32(b, 'nft_token')
      const nftRules = parseBindingHex32(b, 'nft_rules')
      const auctionKind = parseBindingBigInt(b, 'auction_kind')
      const startPrice = parseBindingBigInt(b, 'start_price')
      const reservePrice = parseBindingBigInt(b, 'reserve_price')
      const minIncrement = parseBindingBigInt(b, 'min_increment')
      const startTime = parseBindingBigInt(b, 'start_time')
      const endTime = parseBindingBigInt(b, 'end_time')
      const settleDelay = parseBindingBigInt(b, 'settle_delay')

      const validRules =
        nftRules === ZERO_32_HEX || nftRules === UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT
      const validTerms =
        reservePrice !== undefined &&
        reservePrice > 0n &&
        startTime !== undefined &&
        endTime !== undefined &&
        endTime > startTime &&
        ((auctionKind === 0n &&
          minIncrement !== undefined &&
          minIncrement > 0n &&
          settleDelay !== undefined &&
          settleDelay >= 1n &&
          settleDelay <= 65535n) ||
          (auctionKind === 1n && startPrice !== undefined && startPrice >= reservePrice))

      const out = lockedOutputs.length === 1 ? lockedOutputs[0] : undefined
      if (
        nftTokenId &&
        nftTokenId !== ZERO_32_HEX &&
        validRules &&
        validTerms &&
        isOwnedPubKey(sellerPub) &&
        isOwnedRoot(sellerPayout) &&
        out &&
        !out.burn &&
        (!out.stateRoot || out.stateRoot.toLowerCase() === ZERO_32_HEX) &&
        out.tokenId?.toLowerCase() === nftTokenId &&
        out.value === 1n &&
        outputMatchesTokenPolicy(out, verifiedTopTemplate.root, nftRules) &&
        lockedXpi === 0n &&
        lockedTokens.length === 1 &&
        lockedTokens[0]!.tokenId.toLowerCase() === nftTokenId &&
        lockedTokens[0]!.value === 1n &&
        nonFeeXpiOut === 0n &&
        negativeTokens.length === 1 &&
        negativeTokens[0]!.tokenId.toLowerCase() === nftTokenId &&
        negativeTokens[0]!.deltaAtoms === -1n &&
        positiveTokens.length === 0
      ) {
        nftTokenIdSet.add(nftTokenId)
        const item = formatTokenAmountPlain(1n, nftTokenId, metaFor(nftTokenId), {
          isNftContext: true,
        })
        return {
          actionTitle: `Put ${item} up for auction`,
          contractDetailLabel,
          nftTokenIds: [...nftTokenIdSet],
        }
      }
    }

    // 3b. Verified Limit Order / NFT Offer creation:
    //     exact IndexedLimitOrder bytecode + wallet owns maker & maker_payout +
    //     valid pricing & quote_rules + exact single stateless locked output >= min_fill.
    if (rootMatches && verifiedTopTemplate.kind === 'indexed_limit_order' && input.artifact) {
      const b = input.artifact.bindings
      const maker = parseBindingHex32(b, 'maker')
      const makerPayout = parseBindingHex32(b, 'maker_payout')
      const quoteToken = parseBindingHex32(b, 'quote_token')
      const quoteRules = parseBindingHex32(b, 'quote_rules')
      const priceNum = parseBindingBigInt(b, 'price_num')
      const priceDen = parseBindingBigInt(b, 'price_den')
      const minFill = parseBindingBigInt(b, 'min_fill')

      const validQuoteRules =
        quoteToken !== undefined &&
        quoteRules !== undefined &&
        (quoteToken === ZERO_32_HEX
          ? quoteRules === ZERO_32_HEX
          : quoteRules === ZERO_32_HEX || quoteRules === UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT)
      const validPricing =
        priceNum !== undefined &&
        priceNum > 0n &&
        priceDen !== undefined &&
        priceDen > 0n &&
        minFill !== undefined &&
        minFill > 0n

      const out = lockedOutputs.length === 1 ? lockedOutputs[0] : undefined
      if (
        validQuoteRules &&
        validPricing &&
        isOwnedPubKey(maker) &&
        isOwnedRoot(makerPayout) &&
        out &&
        !out.burn &&
        (!out.stateRoot || out.stateRoot.toLowerCase() === ZERO_32_HEX) &&
        out.value > 0n &&
        out.value >= minFill
      ) {
        if (
          !out.tokenId &&
          quoteToken !== ZERO_32_HEX &&
          lockedXpi === out.value &&
          lockedTokens.length === 0 &&
          nonFeeXpiOut === lockedXpi &&
          negativeTokens.length === 0 &&
          positiveTokens.length === 0 &&
          outputHasExclusiveBranch(out, verifiedTopTemplate.root)
        ) {
          const quoteMeta = metaFor(quoteToken)
          const noun = isLimitOrderOffer(b, quoteMeta, lockedXpi) ? 'an offer' : 'a buy order'
          return {
            actionTitle: `Lock ${formatExactXpiCompact(lockedXpi)} in ${noun}`,
            contractDetailLabel,
            nftTokenIds: [...nftTokenIdSet],
          }
        }
        if (
          out.tokenId &&
          out.tokenId.toLowerCase() !== quoteToken &&
          lockedXpi === 0n &&
          lockedTokens.length === 1 &&
          lockedTokens[0]!.tokenId.toLowerCase() === out.tokenId.toLowerCase() &&
          lockedTokens[0]!.value === out.value &&
          nonFeeXpiOut === 0n &&
          negativeTokens.length === 1 &&
          negativeTokens[0]!.tokenId.toLowerCase() === out.tokenId.toLowerCase() &&
          negativeTokens[0]!.deltaAtoms === -out.value &&
          positiveTokens.length === 0 &&
          (outputHasExclusiveBranch(out, verifiedTopTemplate.root) ||
            outputHasRequiredPair(
              out,
              UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
              verifiedTopTemplate.root,
            ))
        ) {
          const tid = out.tokenId.toLowerCase()
          const item = formatTokenAmountPlain(out.value, tid, metaFor(tid))
          return {
            actionTitle: `Lock ${item} in a sell order`,
            contractDetailLabel,
            nftTokenIds: [...nftTokenIdSet],
          }
        }
      }
    }

    // 3c. Unknown, foreign-controlled, or invalid contract in fund mode: never claim a specific action!
    return {
      actionTitle: 'Lock funds in a contract',
      contractDetailLabel,
      nftTokenIds: [...nftTokenIdSet],
    }
  }

  // 4. Executing contract witnesses (`executed.length > 0`).
  const nonHelperItems = verifiedExecuted.filter((item) => item.witness.methodName !== 'release_bid')
  const helperItems = verifiedExecuted.filter((item) => item.witness.methodName === 'release_bid')

  // 4a. Verified NFT Auction execution (bid, dutch_buy, settle, cancel).
  if (
    nonHelperItems.length === 1 &&
    helperItems.length <= 1 &&
    verifiedExecuted.every((item) => item.verified?.kind === 'nft_auction_lc2')
  ) {
    const primaryItem = nonHelperItems[0]!
    const primary = primaryItem.witness
    const root = primaryItem.verified!.root
    const helper = helperItems[0]?.witness
    const sameRoot = !helper || helperItems[0]!.verified!.root === root

    const b = primary.bindings
    const sellerPub = parseBindingHex32(b, 'seller_pubkey')
    const nftTokenId = parseBindingHex32(b, 'nft_token')
    const nftRules = parseBindingHex32(b, 'nft_rules')
    const auctionKind = parseBindingBigInt(b, 'auction_kind')
    const reservePrice = parseBindingBigInt(b, 'reserve_price')
    const minIncrement = parseBindingBigInt(b, 'min_increment')
    const startTime = parseBindingBigInt(b, 'start_time')
    const endTime = parseBindingBigInt(b, 'end_time')
    const settleDelay = parseBindingBigInt(b, 'settle_delay')

    const validNftCoin =
      sameRoot &&
      nftTokenId !== undefined &&
      nftTokenId !== ZERO_32_HEX &&
      nftRules !== undefined &&
      primary.inputIndex === 0 &&
      primary.coinTokenId?.toLowerCase() === nftTokenId &&
      primary.coinValue === 1n
    const validHelperCoin =
      !helper ||
      (helper.inputIndex === 1 &&
        !helper.coinTokenId &&
        helper.coinValue !== undefined &&
        helper.coinValue > 0n &&
        (!primary.prevTxid || !helper.prevTxid || helper.prevTxid.toLowerCase() === primary.prevTxid.toLowerCase()) &&
        (primary.prevIndex === undefined || primary.prevIndex === 0))

    if (validNftCoin && validHelperCoin) {
      nftTokenIdSet.add(nftTokenId)
      const nftMeta = metaFor(nftTokenId)
      // The auction sells one atom. Of a token with decimals that is next to nothing: "0.0001 WK".
      // A name without a number reads like a part of the sentence: "Bid 6 XPI on Credit".
      const nftName = nftMeta?.name || nftMeta?.symbol
      const nftLabel =
        isNftMetadata(nftMeta) && nftName && !nftMeta?.decimals && /#\d+$/.test(nftName)
          ? disambiguateTokenLabel(nftName, nftTokenId)
          : formatTokenAmountPlain(1n, nftTokenId, nftMeta, { isNftContext: true })
      const outputAt = (idx: number): ContractCallOutputSummary | undefined =>
        txOutputs.find((o) => o.index === idx)

      if (primary.methodName === 'bid') {
        const prevBid = parseBindingBigInt(primary.args, 'prev_bid')
        const prevBidder = parseBindingHex32(primary.args, 'prev_bidder')
        const newBid = parseBindingBigInt(primary.args, 'new_bid')
        const newBidder = parseBindingHex32(primary.args, 'new_bidder')
        const validEnglish =
          auctionKind === 0n &&
          reservePrice !== undefined &&
          reservePrice > 0n &&
          minIncrement !== undefined &&
          minIncrement > 0n &&
          startTime !== undefined &&
          endTime !== undefined &&
          endTime > startTime &&
          settleDelay !== undefined &&
          settleDelay >= 1n &&
          settleDelay <= 65535n
        const nextState =
          newBid !== undefined && newBidder ? computeNftAuctionStateRoot(newBid, newBidder) : null
        const prevStateOk =
          prevBid === 0n
            ? (!primary.coinStateRoot || primary.coinStateRoot.toLowerCase() === ZERO_32_HEX) &&
              !helper
            : prevBid !== undefined &&
              prevBid > 0n &&
              prevBidder !== undefined &&
              Boolean(helper) &&
              helper!.coinValue === prevBid &&
              newBid !== undefined &&
              minIncrement !== undefined &&
              newBid >= prevBid + minIncrement &&
              primary.coinStateRoot?.toLowerCase() ===
                computeNftAuctionStateRoot(prevBid, prevBidder)
        const out0 = outputAt(0)
        const out1 = outputAt(1)
        const out2 = prevBid !== undefined && prevBid > 0n ? outputAt(2) : undefined
        const refundOutOk =
          prevBid === 0n ||
          (out2 !== undefined &&
            !out2.burn &&
            !out2.tokenId &&
            (!out2.stateRoot || out2.stateRoot.toLowerCase() === ZERO_32_HEX) &&
            out2.value === prevBid &&
            prevBidder !== undefined &&
            outputHasExclusiveBranch(out2, prevBidder))
        const expectedNonFeeXpiOut =
          newBid !== undefined
            ? prevBid !== undefined && prevBid > 0n && isOwnedRoot(prevBidder)
              ? newBid - prevBid
              : newBid
            : -1n

        if (
          validEnglish &&
          prevStateOk &&
          refundOutOk &&
          newBid !== undefined &&
          newBid >= reservePrice &&
          newBidder !== undefined &&
          newBidder !== ZERO_32_HEX &&
          newBidder !== root &&
          newBidder !== nftRules &&
          isOwnedRoot(newBidder) &&
          nextState !== null &&
          out0 !== undefined &&
          !out0.burn &&
          out0.tokenId?.toLowerCase() === nftTokenId &&
          out0.value === 1n &&
          out0.stateRoot?.toLowerCase() === nextState &&
          outputMatchesTokenPolicy(out0, root, nftRules) &&
          out1 !== undefined &&
          !out1.burn &&
          !out1.tokenId &&
          (!out1.stateRoot || out1.stateRoot.toLowerCase() === ZERO_32_HEX) &&
          out1.value === newBid &&
          outputHasExclusiveBranch(out1, root) &&
          continuationAtoms === newBid &&
          nonFeeXpiOut > 0n &&
          nonFeeXpiOut === expectedNonFeeXpiOut &&
          negativeTokens.length === 0 &&
          positiveTokens.length === 0
        ) {
          return {
            actionTitle: `Bid ${formatExactXpiCompact(newBid)} on ${nftLabel}`,
            contractDetailLabel,
            nftTokenIds: [...nftTokenIdSet],
          }
        }
      } else if (primary.methodName === 'dutch_buy') {
        const buyer = parseBindingHex32(primary.args, 'buyer')
        const recv = positiveTokens.find((t) => t.tokenId.toLowerCase() === nftTokenId)
        if (
          auctionKind === 1n &&
          !helper &&
          (!primary.coinStateRoot || primary.coinStateRoot.toLowerCase() === ZERO_32_HEX) &&
          isOwnedRoot(buyer) &&
          recv &&
          recv.deltaAtoms === 1n &&
          positiveTokens.length === 1 &&
          negativeTokens.length === 0 &&
          nonFeeXpiOut > 0n &&
          (reservePrice === undefined || nonFeeXpiOut >= reservePrice)
        ) {
          const item = formatTokenAmountPlain(1n, nftTokenId, nftMeta, { isNftContext: true })
          return {
            actionTitle: `Buy ${item} for ${formatExactXpiCompact(nonFeeXpiOut)}`,
            contractDetailLabel,
            nftTokenIds: [...nftTokenIdSet],
          }
        }
      } else if (primary.methodName === 'settle') {
        const highestBid = parseBindingBigInt(primary.args, 'highest_bid')
        const highestBidder = parseBindingHex32(primary.args, 'highest_bidder')
        const settleStateOk =
          auctionKind === 0n &&
          Boolean(helper) &&
          highestBid !== undefined &&
          highestBid > 0n &&
          highestBidder !== undefined &&
          helper!.coinValue === highestBid &&
          primary.coinStateRoot?.toLowerCase() ===
            computeNftAuctionStateRoot(highestBid, highestBidder)
        if (settleStateOk) {
          const recv = positiveTokens.find((t) => t.tokenId.toLowerCase() === nftTokenId)
          if (
            recv &&
            recv.deltaAtoms === 1n &&
            positiveTokens.length === 1 &&
            negativeTokens.length === 0 &&
            nonFeeXpiOut === 0n &&
            xpiReceive === 0n
          ) {
            const item = formatTokenAmountPlain(1n, nftTokenId, nftMeta, { isNftContext: true })
            return {
              actionTitle: `Claim ${item} from auction`,
              contractDetailLabel,
              nftTokenIds: [...nftTokenIdSet],
            }
          }
          if (
            xpiReceive > 0n &&
            positiveTokens.length === 0 &&
            negativeTokens.length === 0 &&
            nonFeeXpiOut === 0n
          ) {
            return {
              actionTitle: `Settle auction and receive ${formatExactXpiCompact(xpiReceive)}`,
              contractDetailLabel,
              nftTokenIds: [...nftTokenIdSet],
            }
          }
          if (
            nonFeeXpiOut === 0n &&
            xpiReceive === 0n &&
            negativeTokens.length === 0 &&
            positiveTokens.length === 0
          ) {
            return {
              actionTitle: `Settle auction for ${nftLabel}`,
              contractDetailLabel,
              nftTokenIds: [...nftTokenIdSet],
            }
          }
        }
      } else if (primary.methodName === 'cancel') {
        const recv = positiveTokens.find((t) => t.tokenId.toLowerCase() === nftTokenId)
        if (
          !helper &&
          (!primary.coinStateRoot || primary.coinStateRoot.toLowerCase() === ZERO_32_HEX) &&
          isOwnedPubKey(sellerPub) &&
          recv &&
          recv.deltaAtoms === 1n &&
          positiveTokens.length === 1 &&
          negativeTokens.length === 0 &&
          nonFeeXpiOut === 0n &&
          xpiReceive === 0n
        ) {
          const item = formatTokenAmountPlain(1n, nftTokenId, nftMeta, { isNftContext: true })
          return {
            actionTitle: `Cancel auction and reclaim ${item}`,
            contractDetailLabel,
            nftTokenIds: [...nftTokenIdSet],
          }
        }
      }
    }
  }

  // 4b. Verified Limit Order / Offer execution (fill, cancel).
  if (verifiedExecuted.every((item) => item.verified?.kind === 'indexed_limit_order')) {
    const primary = verifiedExecuted[0]!.witness
    const quoteToken = parseBindingHex32(primary.bindings, 'quote_token')
    const quoteMeta = quoteToken && quoteToken !== ZERO_32_HEX ? metaFor(quoteToken) : undefined
    const isOfferContract = isLimitOrderOffer(primary.bindings, quoteMeta)

    if (executed.every((w) => w.methodName === 'fill')) {
      if (nonFeeXpiOut > 0n && positiveTokens.length === 1 && negativeTokens.length === 0) {
        const tok = positiveTokens[0]!
        const item = formatTokenAmountPlain(tok.deltaAtoms, tok.tokenId, metaFor(tok.tokenId))
        return {
          actionTitle: `Buy ${item} for ${formatExactXpiCompact(nonFeeXpiOut)}`,
          contractDetailLabel,
          nftTokenIds: [...nftTokenIdSet],
        }
      }
      if (xpiReceive > 0n && negativeTokens.length === 1 && positiveTokens.length === 0) {
        const tok = negativeTokens[0]!
        const isNftSale = Boolean(isOfferContract && tok.deltaAtoms === -1n)
        if (isNftSale) nftTokenIdSet.add(tok.tokenId.toLowerCase())
        const item = formatTokenAmountPlain(-tok.deltaAtoms, tok.tokenId, metaFor(tok.tokenId), {
          isNftContext: isNftSale,
        })
        return {
          actionTitle: `Sell ${item} for ${formatExactXpiCompact(xpiReceive)}`,
          contractDetailLabel,
          nftTokenIds: [...nftTokenIdSet],
        }
      }
      if (negativeTokens.length === 1 && positiveTokens.length === 1 && nonFeeXpiOut === 0n) {
        const payTok = negativeTokens[0]!
        const recvTok = positiveTokens[0]!
        return {
          actionTitle: `Swap ${formatTokenAmountPlain(-payTok.deltaAtoms, payTok.tokenId, metaFor(payTok.tokenId))} for ${formatTokenAmountPlain(recvTok.deltaAtoms, recvTok.tokenId, metaFor(recvTok.tokenId))}`,
          contractDetailLabel,
          nftTokenIds: [...nftTokenIdSet],
        }
      }
    } else if (
      executed.every(
        (w) =>
          w.methodName === 'cancel' && isOwnedPubKey(parseBindingHex32(w.bindings, 'maker')),
      )
    ) {
      const noun = isOfferContract ? 'offer' : 'order'
      const reclaim = (amount: string): string =>
        outputsLeftIn(executed, txOutputs, isOwnedRoot).length > 0
          ? `Take ${amount} out of an ${noun}`
          : `Cancel ${noun} and reclaim ${amount}`
      if (
        xpiReceive > 0n &&
        nonFeeXpiOut === 0n &&
        negativeTokens.length === 0 &&
        positiveTokens.length === 0
      ) {
        return {
          actionTitle: reclaim(formatExactXpiCompact(xpiReceive)),
          contractDetailLabel,
          nftTokenIds: [...nftTokenIdSet],
        }
      }
      if (
        positiveTokens.length === 1 &&
        nonFeeXpiOut === 0n &&
        negativeTokens.length === 0 &&
        xpiReceive === 0n
      ) {
        const tok = positiveTokens[0]!
        return {
          actionTitle: reclaim(
            formatTokenAmountPlain(tok.deltaAtoms, tok.tokenId, metaFor(tok.tokenId)),
          ),
          contractDetailLabel,
          nftTokenIds: [...nftTokenIdSet],
        }
      }
    }
  }

  // 4c. Generic asset-flow fallback for other executed contracts (AMM swap, Vault, HTLC, etc.).
  // Never assert a Buy/Sell/Swap when a cancel method is mixed in, or when a multi-contract
  // transaction combines a wallet-signed witness with an outflow (e.g. bid on fake A + cancel B).
  // Nor when the user's signature opens an unknown contract: what comes out was the user's own.
  const uniqueExecutedRoots = new Set(executed.map((w) => w.root.toLowerCase()))
  const blockTradeInference =
    executed.some((w) => w.methodName === 'cancel') ||
    verifiedExecuted.some((item) => !item.verified && item.witness.hasWalletFilledSig) ||
    (executed.some((w) => w.hasWalletFilledSig) &&
      uniqueExecutedRoots.size > 1 &&
      (nonFeeXpiOut > 0n || negativeTokens.length > 0))

  if (!blockTradeInference) {
    if (nonFeeXpiOut > 0n && positiveTokens.length === 1 && negativeTokens.length === 0) {
      const tok = positiveTokens[0]!
      return {
        actionTitle: `Buy ${formatTokenAmountPlain(tok.deltaAtoms, tok.tokenId, metaFor(tok.tokenId))} for ${formatExactXpiCompact(nonFeeXpiOut)}`,
        contractDetailLabel,
        nftTokenIds: [...nftTokenIdSet],
      }
    }
    if (xpiReceive > 0n && negativeTokens.length === 1 && positiveTokens.length === 0) {
      const tok = negativeTokens[0]!
      return {
        actionTitle: `Sell ${formatTokenAmountPlain(-tok.deltaAtoms, tok.tokenId, metaFor(tok.tokenId))} for ${formatExactXpiCompact(xpiReceive)}`,
        contractDetailLabel,
        nftTokenIds: [...nftTokenIdSet],
      }
    }
    if (negativeTokens.length === 1 && positiveTokens.length === 1 && nonFeeXpiOut === 0n) {
      const payTok = negativeTokens[0]!
      const recvTok = positiveTokens[0]!
      return {
        actionTitle: `Swap ${formatTokenAmountPlain(-payTok.deltaAtoms, payTok.tokenId, metaFor(payTok.tokenId))} for ${formatTokenAmountPlain(recvTok.deltaAtoms, recvTok.tokenId, metaFor(recvTok.tokenId))}`,
        contractDetailLabel,
        nftTokenIds: [...nftTokenIdSet],
      }
    }
  }
  if (nonFeeXpiOut === 0n && negativeTokens.length === 0) {
    if (xpiReceive > 0n && positiveTokens.length === 0) {
      return {
        actionTitle: `Receive ${formatExactXpiCompact(xpiReceive)} from contract`,
        contractDetailLabel,
        nftTokenIds: [...nftTokenIdSet],
      }
    }
    if (positiveTokens.length === 1 && xpiReceive === 0n) {
      const tok = positiveTokens[0]!
      return {
        actionTitle: `Receive ${formatTokenAmountPlain(tok.deltaAtoms, tok.tokenId, metaFor(tok.tokenId))} from contract`,
        contractDetailLabel,
        nftTokenIds: [...nftTokenIdSet],
      }
    }
  }
  if (
    (nonFeeXpiOut > 0n || negativeTokens.length > 0) &&
    positiveTokens.length === 0 &&
    xpiReceive === 0n &&
    (continuationAtoms > 0n || lockedXpi > 0n || lockedTokens.length > 0)
  ) {
    return {
      actionTitle: 'Lock funds in a contract',
      contractDetailLabel,
      nftTokenIds: [...nftTokenIdSet],
    }
  }
  return {
    actionTitle: 'Approve contract transaction',
    contractDetailLabel,
    nftTokenIds: [...nftTokenIdSet],
  }
}

/** Titles that do not say what the user pays and gets. */
const UNNAMED_ACTION_TITLES: ReadonlySet<string> = new Set([
  'Approve contract transaction',
  'Lock funds in a contract',
  'Send funds via contract',
  'Mint tokens',
])

/** `2026-12-31 08:05 UTC`, the same in every wallet, whatever the language of the phone. */
function formatUnixTimeUtc(seconds: bigint): string {
  if (seconds < 0n) return 'before 1970'
  if (seconds > 253_402_300_799n) return 'after the year 9999'
  return `${new Date(Number(seconds) * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

function formatDurationPlain(seconds: bigint): string {
  const up = (unit: bigint): bigint => (seconds + unit - 1n) / unit
  if (seconds >= 172_800n) return `${up(86_400n)} days`
  if (seconds >= 7_200n) return `${up(3_600n)} hours`
  return `${up(60n)} minutes`
}

/**
 * The terms the user agrees to, read from the verified contract and transaction and never
 * from the page: what an own order pays, the prices and times of an auction, which NFT a
 * bid is for, coins that go to someone else or stay for sale, and coins that the
 * transaction destroys. `actionTitle` is the title of the same call.
 */
export function deriveContractCallTerms(
  input: ContractCallActionDerivationInput,
  actionTitle?: string,
): readonly ContractCallTerm[] {
  const terms: ContractCallTerm[] = []
  const executed = input.executedWitnesses ?? []
  const deltas = input.tokenDeltas ?? []
  const metaFor = (tokenId: string): VerifiedTokenMetadata | undefined =>
    input.tokenMetadataById?.[tokenId]
  const owns = (
    hex: string | undefined,
    list: readonly string[] | undefined,
    check: ((hex: string) => boolean) | undefined,
  ): boolean =>
    hex !== undefined &&
    ((list ?? []).some((h) => h.toLowerCase() === hex) || Boolean(check?.(hex)))
  const ownsRoot = (root: string | undefined): boolean =>
    owns(root, input.walletOwnedRoots, input.ownsRoot)
  const ownsBoth = (pubkey: string | undefined, root: string | undefined): boolean =>
    owns(pubkey, input.walletOwnedPubKeys, input.ownsPubKey) && ownsRoot(root)
  const auctionEnd = (b: Readonly<Record<string, string | boolean>> | undefined): void => {
    const endTime = parseBindingBigInt(b, 'end_time')
    const settleDelay = parseBindingBigInt(b, 'settle_delay')
    if (endTime === undefined || settleDelay === undefined) return
    terms.push(
      { label: 'Ends', value: formatUnixTimeUtc(endTime) },
      {
        label: 'Paid out after the last bid stood for',
        value: formatDurationPlain(settleDelay * 512n),
      },
    )
  }

  const b = input.artifact?.bindings
  const top =
    executed.length === 0 && input.artifact
      ? verifyKnownContractTemplate({
          ...input.artifact,
          root: input.artifact.root ?? input.contractRoot,
        })
      : null

  if (
    top?.kind === 'indexed_limit_order' &&
    ownsBoth(parseBindingHex32(b, 'maker'), parseBindingHex32(b, 'maker_payout'))
  ) {
    const quoteToken = parseBindingHex32(b, 'quote_token')
    const quoteRules = parseBindingHex32(b, 'quote_rules')
    const priceNum = parseBindingBigInt(b, 'price_num') ?? 0n
    const priceDen = parseBindingBigInt(b, 'price_den') ?? 0n
    const lockedXpi = input.lockedInContractXpiAtoms ?? 0n
    const lockedTokens = input.lockedInContractTokens ?? []
    const locked =
      lockedTokens.length === 0
        ? lockedXpi
        : lockedTokens.length === 1 && lockedXpi === 0n
          ? lockedTokens[0]!.value
          : 0n
    if (
      quoteToken !== undefined &&
      (quoteRules === ZERO_32_HEX || quoteRules === UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT) &&
      priceNum > 0n &&
      priceDen > 0n &&
      locked > 0n &&
      // Nobody can take less than the smallest part.
      locked >= (parseBindingBigInt(b, 'min_fill') ?? 0n)
    ) {
      const receive = (locked * priceNum + priceDen - 1n) / priceDen
      const label = 'You get when all of it is taken'
      if (quoteToken === ZERO_32_HEX) {
        terms.push({ label, value: formatExactXpiCompact(receive) })
      } else {
        terms.push(
          { label, value: formatTokenAmountPlain(receive, quoteToken, metaFor(quoteToken)) },
          { label: 'ID of the token you get', value: shortTokenIdLabel(quoteToken) },
        )
      }
    }
  }

  // The auction can only sell, or give back, exactly one unit of its own NFT.
  if (
    top?.kind === 'nft_auction_lc2' &&
    input.lockedInContractTokens?.length === 1 &&
    input.lockedInContractTokens[0]!.value === 1n &&
    input.lockedInContractTokens[0]!.tokenId.toLowerCase() === parseBindingHex32(b, 'nft_token') &&
    ownsBoth(parseBindingHex32(b, 'seller_pubkey'), parseBindingHex32(b, 'seller_payout'))
  ) {
    const kind = parseBindingBigInt(b, 'auction_kind')
    const startPrice = parseBindingBigInt(b, 'start_price')
    const reserve = parseBindingBigInt(b, 'reserve_price')
    const startTime = parseBindingBigInt(b, 'start_time')
    const endTime = parseBindingBigInt(b, 'end_time')
    if (reserve !== undefined && startTime !== undefined && endTime !== undefined) {
      if (kind === 0n) {
        terms.push(
          { label: 'Lowest price you may get', value: formatExactXpiCompact(reserve) },
          {
            label: 'Each new bid must be higher by at least',
            value: formatExactXpiCompact(parseBindingBigInt(b, 'min_increment') ?? 0n),
          },
          { label: 'Bids from', value: formatUnixTimeUtc(startTime) },
        )
        auctionEnd(b)
      } else if (kind === 1n && startPrice !== undefined) {
        terms.push(
          { label: 'Price at the start', value: formatExactXpiCompact(startPrice) },
          { label: 'Lowest price you may get', value: formatExactXpiCompact(reserve) },
          { label: 'Price falls from', value: formatUnixTimeUtc(startTime) },
          { label: 'Lowest price is reached', value: formatUnixTimeUtc(endTime) },
        )
      }
    }
  }

  // The NFT of a bid or a settlement stays in the auction, so no balance line names it.
  const auction = executed.find(
    (w) => w.coinTokenId && verifyKnownContractTemplate(w)?.kind === 'nft_auction_lc2',
  )
  const nft = auction?.coinTokenId?.toLowerCase()
  if (auction && nft && nft === parseBindingHex32(auction.bindings, 'nft_token')) {
    if (!deltas.some((d) => d.deltaAtoms !== 0n && d.tokenId.toLowerCase() === nft)) {
      terms.push({
        label: isNftMetadata(metaFor(nft)) ? 'NFT ID' : 'ID of the token',
        value: shortTokenIdLabel(nft),
      })
    }
    if (auction.methodName === 'bid') auctionEnd(auction.bindings)
  }

  const outputs = input.txOutputs ?? []
  const addAmounts = (
    label: string,
    xpiAtoms: bigint,
    tokens: ReadonlyMap<string, bigint>,
    warning = true,
  ): void => {
    const add = (value: string): void => {
      terms.push({ label, value, ...(warning ? { warning } : {}) })
    }
    if (xpiAtoms > 0n) add(formatExactXpiCompact(xpiAtoms))
    for (const [id, atoms] of tokens) {
      if (atoms <= 0n) continue
      const amount = formatTokenAmountPlain(atoms, id, metaFor(id), { isNftContext: id === nft })
      const shortId = shortTokenIdLabel(id)
      add(amount.includes(shortId) ? amount : `${amount} (${shortId})`)
    }
  }
  const sumTokens = (
    list: readonly { readonly tokenId?: string; readonly value: bigint }[],
  ): Map<string, bigint> => {
    const sums = new Map<string, bigint>()
    for (const { tokenId, value } of list) {
      const id = tokenId?.toLowerCase()
      if (id) sums.set(id, (sums.get(id) ?? 0n) + value)
    }
    return sums
  }
  const sumXpi = (list: readonly { readonly tokenId?: string; readonly value: bigint }[]): bigint =>
    list.reduce((sum, o) => (o.tokenId ? sum : sum + o.value), 0n)

  const open = input.notFixedBySignature ?? []
  addAmounts('May still be sent to someone else after you approve', sumXpi(open), sumTokens(open))

  // A named trade already says its whole price.
  const isNamedTrade =
    actionTitle !== undefined &&
    !UNNAMED_ACTION_TITLES.has(actionTitle) &&
    !actionTitle.startsWith('Receive ')
  const known = executed.map((w) => ({ w, kind: verifyKnownContractTemplate(w)?.kind }))
  const left = outputsLeftIn(
    known
      .filter(({ w, kind }) => kind === 'indexed_limit_order' && w.methodName === 'cancel')
      .map(({ w }) => w),
    outputs,
    ownsRoot,
  )
  addAmounts('Not cancelled, can still be bought', sumXpi(left), sumTokens(left))
  // An unknown contract may now obey somebody else: its new state is the page's choice.
  const kept = outputsLeftIn(
    known.filter(({ w, kind }) => !kind && (w.hasWalletFilledSig || !isNamedTrade)).map(({ w }) => w),
    outputs,
    ownsRoot,
  )
  addAmounts(
    'Stays in the contract. Vase cannot tell who can take it',
    sumXpi(kept),
    sumTokens(kept),
  )

  // New tokens that are locked at once never show up in the user's balance.
  if (executed.length === 0) {
    const minted = sumTokens(input.lockedInContractTokens ?? [])
    for (const d of deltas) {
      const id = d.tokenId.toLowerCase()
      if (d.deltaAtoms < 0n && minted.has(id)) minted.set(id, minted.get(id)! + d.deltaAtoms)
    }
    addAmounts('New tokens that go into a contract, not to you', 0n, minted)
  } else {
    // A page can hide a mint of the user's own token in a trade. The title names only the trade.
    addAmounts('New tokens that do not go to you', 0n, sumTokens(input.mintedNotToUser ?? []))
  }

  // To pay someone else is ordinary, so this line is no warning. The title of a named trade says
  // what the user pays, so there it stands only when others get more than that.
  let xpiToOthers = input.thirdPartyNativeOutAtoms ?? 0n
  const tokensToOthers = sumTokens(input.thirdPartyTokensOut ?? [])
  if (executed.length > 0) {
    for (const [id, atoms] of sumTokens(input.mintedNotToUser ?? [])) {
      tokensToOthers.set(id, (tokensToOthers.get(id) ?? 0n) - atoms)
    }
  }
  if (executed.length > 0 && isNamedTrade) {
    if (xpiToOthers <= -input.xpiDeltaAtoms - input.feeAtoms) xpiToOthers = 0n
    for (const { tokenId, deltaAtoms } of deltas) {
      const id = tokenId.toLowerCase()
      if ((tokensToOthers.get(id) ?? 0n) <= -deltaAtoms) tokensToOthers.delete(id)
    }
  }
  addAmounts('Goes to someone else or to another contract', xpiToOthers, tokensToOthers, false)

  // What is burned, or goes in and does not come out, is gone for ever.
  if (outputs.length > 0) {
    const burned = outputs.filter((o) => o.burn)
    const atomsOut = sumTokens(outputs)
    const destroyed = sumTokens(burned)
    for (const [id, atoms] of sumTokens(input.tokensIn ?? [])) {
      const missing = atoms - (atomsOut.get(id) ?? 0n)
      if (missing > 0n) destroyed.set(id, (destroyed.get(id) ?? 0n) + missing)
    }
    addAmounts('Destroyed for ever', sumXpi(burned), destroyed)
  }
  return terms
}

/**
 * Resolve plain-English approval display fields from a `contractCall` summary
 * object (used by UI approval sheets, including when a summary was constructed
 * directly without precomputed `actionTitle`).
 */
export function resolveContractCallApprovalDisplay(
  summary: {
    readonly contractName?: string
    readonly methodName?: string
    readonly actionTitle?: string
    readonly contractDetailLabel?: string
    readonly contractInputCount?: number
    readonly mintInputCount?: number
    readonly mode?: string
    readonly xpiDeltaAtoms?: bigint
    readonly feeAtoms?: bigint
    readonly contractContinuationAtoms?: bigint
    readonly tokenDeltas?: readonly { readonly tokenId: string; readonly deltaAtoms: bigint }[]
    readonly tokenMetadataById?: Readonly<Record<string, VerifiedTokenMetadata>>
    readonly nftTokenIds?: readonly string[]
  } | null | undefined,
): ContractCallActionSummary {
  if (!summary) {
    return {
      actionTitle: 'Approve contract transaction',
      contractDetailLabel: '',
      nftTokenIds: [],
    }
  }
  if (typeof summary.actionTitle === 'string' && summary.actionTitle.trim()) {
    const isFunding =
      summary.mode === 'fund' ||
      ((summary.contractInputCount ?? 0) === 0 && (summary.mintInputCount ?? 0) === 0)
    const fallbackDetail = summary.contractName
      ? isFunding
        ? `${summary.contractName} (funding)`
        : `${summary.contractName}.${summary.methodName ?? ''}()`
      : ''
    return {
      actionTitle: summary.actionTitle.trim(),
      contractDetailLabel:
        typeof summary.contractDetailLabel === 'string' && summary.contractDetailLabel.trim()
          ? summary.contractDetailLabel.trim()
          : fallbackDetail,
      nftTokenIds: Array.isArray(summary.nftTokenIds) ? summary.nftTokenIds : [],
    }
  }
  const contractName = summary.contractName ?? 'Contract'
  const methodName = summary.methodName ?? 'call'
  const isFunding =
    summary.mode === 'fund' ||
    (summary.contractInputCount === 0 && (summary.mintInputCount ?? 0) === 0) ||
    (summary.contractInputCount === undefined &&
      (summary.contractContinuationAtoms ?? 0n) > 0n &&
      (summary.xpiDeltaAtoms ?? 0n) < 0n)
  return deriveContractCallActionSummary({
    contractName,
    methodName,
    executedWitnesses: isFunding
      ? []
      : [{ contract: contractName, methodName, root: '' }],
    mintInputs: [],
    contractInputCount: summary.contractInputCount ?? (isFunding ? 0 : 1),
    mode: summary.mode ?? (isFunding ? 'fund' : 'spend'),
    xpiDeltaAtoms: summary.xpiDeltaAtoms ?? 0n,
    feeAtoms: summary.feeAtoms ?? 0n,
    contractContinuationAtoms: summary.contractContinuationAtoms ?? 0n,
    tokenDeltas: summary.tokenDeltas ?? [],
    lockedInContractXpiAtoms: isFunding ? (summary.contractContinuationAtoms ?? 0n) : 0n,
    tokenMetadataById: summary.tokenMetadataById,
  })
}
