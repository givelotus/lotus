/**
 * Per-Origin Coupon Drops (`browser-connect/1` extension).
 *
 * Enables pages to passively request an unlinkable, deterministically derived
 * per-origin Lotus receive address (SLIP-0013) and hand Vase a verifiable
 * `lotus/token-bundle/1` coupon bundle directly — zero centralized registry,
 * zero interactive popups, and zero cross-site address linkability.
 */
import { blake3 } from '@noble/hashes/blake3.js'
import { deriveSlip13Identity, type Slip13IdentityKey } from './identity.js'
import {
  BROWSER_CONNECT_PROTOCOL,
  isLoopbackOrigin,
  normalizeOrigin,
} from './protocol.js'

export const ORIGIN_DROP_ADDRESS_METHOD = 'origin_drop_address' as const
export const ANNOUNCE_COUPON_DROP_METHOD = 'announce_coupon_drop' as const

export const COUPON_TOKEN_METADATA_SCHEMA = 'lotus/token-metadata/1' as const
export const COUPON_TOKEN_BUNDLE_SCHEMA = 'lotus/token-bundle/1' as const

/**
 * Domain-separated SLIP-0013 index base (`'CPN\0'`) so per-origin coupon drop
 * addresses are cryptographically unlinkable from both other origins and the
 * site's `browser-connect-auth/1` login key (`index = 0`).
 */
export const COUPON_DROP_SLIP13_INDEX_OFFSET = 0x43504e00
export const COUPON_DROP_MAX_ROTATION_INDEX = 0x00ffffff

const HEX_32_RE = /^[0-9a-f]{64}$/
const SYMBOL_RE = /^[A-Z0-9][A-Z0-9._-]{0,15}$/
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/

const encoder = new TextEncoder()

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function assertCleanString(
  value: unknown,
  field: string,
  minLen: number,
  maxLen: number,
): string {
  if (typeof value !== 'string') throw new Error(`${field} must be a string.`)
  if (value !== value.trim()) {
    throw new Error(`${field} must not have leading or trailing whitespace.`)
  }
  if (CONTROL_CHAR_RE.test(value)) {
    throw new Error(`${field} must not contain control characters.`)
  }
  const len = [...value].length
  if (len < minLen || len > maxLen) {
    throw new Error(`${field} length must be ${minLen}..${maxLen} characters.`)
  }
  return value
}

export interface OriginDropAddressRequest {
  readonly protocol: typeof BROWSER_CONNECT_PROTOCOL
  readonly id: string
  readonly method: typeof ORIGIN_DROP_ADDRESS_METHOD
  /** Optional CAIP-2 chain identifier (defaults to the wallet's active Lotus network). */
  readonly caip2?: string
  /** Optional non-negative rotation index (defaults to the wallet's active rotation for this origin). */
  readonly rotationIndex?: number
}

export interface OriginDropAddressOptions {
  readonly caip2?: string
  readonly rotationIndex?: number
  readonly timeoutMs?: number
}

export interface OriginDropAddressResponse {
  /** Verified caller origin bound by the wallet. */
  readonly origin: string
  /** Unlinkable per-origin Lotus receive address (`xpi1...` / `txpi1...` / `rxpi1...`), or `""` when disabled. */
  readonly address: string
  /** Active SLIP-0013 rotation index for this origin. */
  readonly rotationIndex: number
  /** Whether the user has opted in to sharing a per-origin drop address with this origin. */
  readonly enabled: boolean
}

export interface CouponTokenMetadata {
  readonly schema?: typeof COUPON_TOKEN_METADATA_SCHEMA
  readonly standard?: 'LRC-20' | 'LRC-721'
  readonly name: string
  readonly symbol: string
  readonly decimals: number
  readonly description?: string
  readonly website?: string
  readonly iconUri?: string
  readonly iconBlake3?: string
  readonly authorityPubkey?: string
}

export interface ValidatedCouponTokenMetadata {
  readonly schema: typeof COUPON_TOKEN_METADATA_SCHEMA
  readonly standard: 'LRC-20' | 'LRC-721'
  readonly name: string
  readonly symbol: string
  readonly decimals: number
  readonly description?: string
  readonly website?: string
  readonly iconUri?: string
  readonly iconBlake3?: string
  readonly authorityPubkey?: string
}

export interface CouponTokenBundle {
  readonly schema?: typeof COUPON_TOKEN_BUNDLE_SCHEMA
  readonly tokenId: string
  readonly metadataHash: string
  readonly metadata: CouponTokenMetadata
  readonly canonicalMetadataJson?: string
  readonly transferRulesRoot?: string
  readonly discountLabel?: string
  readonly expiresAt?: number
}

export interface AnnounceCouponDropRequest {
  readonly protocol: typeof BROWSER_CONNECT_PROTOCOL
  readonly id: string
  readonly method: typeof ANNOUNCE_COUPON_DROP_METHOD
  readonly bundle: CouponTokenBundle
}

export interface AnnounceCouponDropResponse {
  readonly accepted: boolean
  readonly origin: string
  readonly tokenId: string
  readonly reason?: string
}

export interface CouponRedemptionSpec {
  /** Optional list of 64-hex coupon token IDs accepted by the merchant for this payment. */
  acceptedCouponTokenIds?: string[]
  /** Optional human-readable XPI discount label (e.g. `"5 XPI"` or `"10%"`). */
  couponDiscountXpi?: string
}

export type CouponBundleVerificationResult =
  | {
      readonly ok: true
      readonly origin: string
      readonly tokenId: string
      readonly metadataHash: string
      readonly metadata: ValidatedCouponTokenMetadata
      readonly canonicalMetadataJson: string
      readonly discountLabel?: string
      readonly expiresAt?: number
    }
  | {
      readonly ok: false
      readonly reason: string
    }

function canonicalJsonValue(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJsonValue).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJsonValue(v)}`).join(',')}}`
}

/**
 * Validate `lotus/token-metadata/1` fields with exact parity to
 * `tools/lotus-compiler/src/token-metadata.ts`.
 */
export function validateCouponTokenMetadata(
  input: CouponTokenMetadata,
): ValidatedCouponTokenMetadata {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Token metadata must be an object.')
  }
  if (input.schema !== undefined && input.schema !== COUPON_TOKEN_METADATA_SCHEMA) {
    throw new Error(`Unsupported token metadata schema: ${String(input.schema)}`)
  }
  const name = assertCleanString(input.name, 'name', 1, 64)
  const symbol = assertCleanString(input.symbol, 'symbol', 1, 16)
  if (!SYMBOL_RE.test(symbol)) {
    throw new Error('symbol must match /^[A-Z0-9][A-Z0-9._-]{0,15}$/.')
  }
  if (!Number.isInteger(input.decimals) || input.decimals < 0 || input.decimals > 18) {
    throw new Error('decimals must be an integer between 0 and 18.')
  }
  const standard = input.standard ?? 'LRC-20'
  if (standard !== 'LRC-20' && standard !== 'LRC-721') {
    throw new Error('standard must be "LRC-20" or "LRC-721".')
  }
  if (standard === 'LRC-721' && input.decimals !== 0) {
    throw new Error('LRC-721 metadata requires decimals === 0.')
  }

  const out: Record<string, unknown> = {
    schema: COUPON_TOKEN_METADATA_SCHEMA,
    standard,
    name,
    symbol,
    decimals: input.decimals,
  }

  if (input.description !== undefined) {
    out.description = assertCleanString(input.description, 'description', 1, 512)
  }
  if (input.website !== undefined) {
    const uri = assertCleanString(input.website, 'website', 8, 256)
    let parsed: URL
    try {
      parsed = new URL(uri)
    } catch {
      throw new Error('website must be a valid URL.')
    }
    const isHttps = parsed.protocol === 'https:'
    const isDevLoopback = parsed.protocol === 'http:' && isLoopbackOrigin(parsed.origin)
    if (!isHttps && !isDevLoopback) {
      throw new Error('website must use https:// (or http://localhost for development).')
    }
    out.website = uri
  }
  if (input.iconUri !== undefined) {
    const uri = assertCleanString(input.iconUri, 'iconUri', 7, 256)
    if (!uri.startsWith('https://') && !uri.startsWith('ipfs://')) {
      throw new Error('iconUri must use https:// or ipfs://.')
    }
    out.iconUri = uri
  }
  if (input.iconBlake3 !== undefined) {
    if (typeof input.iconBlake3 !== 'string' || !HEX_32_RE.test(input.iconBlake3)) {
      throw new Error('iconBlake3 must be 64 lowercase hex characters.')
    }
    out.iconBlake3 = input.iconBlake3
  }
  if (input.authorityPubkey !== undefined) {
    if (typeof input.authorityPubkey !== 'string' || !HEX_32_RE.test(input.authorityPubkey)) {
      throw new Error('authorityPubkey must be 64 lowercase hex characters.')
    }
    out.authorityPubkey = input.authorityPubkey
  }

  return Object.freeze(out) as unknown as ValidatedCouponTokenMetadata
}

/**
 * Produce canonical deterministic JSON for `lotus/token-metadata/1`
 * (byte-for-byte compatible with `tools/lotus-compiler/src/token-metadata.ts`).
 */
export function canonicalizeCouponMetadata(input: CouponTokenMetadata): string {
  const validated = validateCouponTokenMetadata(input)
  return canonicalJsonValue(validated)
}

/**
 * Compute `BLAKE3(canonical_json)` for `lotus/token-metadata/1`.
 */
export function hashCouponMetadata(input: CouponTokenMetadata): string {
  const canonical = canonicalizeCouponMetadata(input)
  return toHex(blake3(encoder.encode(canonical)))
}

/**
 * Pure verifier for a merchant-announced `lotus/token-bundle/1` coupon bundle:
 * 1. Validates `tokenId`, `metadataHash`, and `lotus/token-metadata/1` fields.
 * 2. Verifies `BLAKE3(canonical_json) === bundle.metadataHash`.
 * 3. Verifies `bundle.metadata.website` matches the browser-attested `origin`.
 * 4. Optionally checks `expiresAt` against `now` when supplied.
 */
export function verifyCouponBundleForOrigin(
  bundle: CouponTokenBundle,
  origin: string,
  now?: number,
): CouponBundleVerificationResult {
  let canonicalOrigin: string
  try {
    canonicalOrigin = normalizeOrigin(origin)
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : 'Invalid caller origin.',
    }
  }

  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) {
    return { ok: false, reason: 'Coupon bundle must be an object.' }
  }
  if (bundle.schema !== undefined && bundle.schema !== COUPON_TOKEN_BUNDLE_SCHEMA) {
    return {
      ok: false,
      reason: `Expected bundle schema "${COUPON_TOKEN_BUNDLE_SCHEMA}", got "${String(bundle.schema)}".`,
    }
  }
  if (typeof bundle.tokenId !== 'string' || !HEX_32_RE.test(bundle.tokenId.toLowerCase())) {
    return { ok: false, reason: 'Coupon tokenId must be 64 hex characters.' }
  }
  if (
    typeof bundle.metadataHash !== 'string' ||
    !HEX_32_RE.test(bundle.metadataHash.toLowerCase())
  ) {
    return { ok: false, reason: 'Coupon metadataHash must be 64 hex characters.' }
  }

  let metadata: ValidatedCouponTokenMetadata
  let canonicalMetadataJson: string
  try {
    metadata = validateCouponTokenMetadata(bundle.metadata)
    canonicalMetadataJson = canonicalJsonValue(metadata)
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : 'Invalid coupon token metadata.',
    }
  }

  if (
    bundle.canonicalMetadataJson !== undefined &&
    bundle.canonicalMetadataJson !== canonicalMetadataJson
  ) {
    return {
      ok: false,
      reason: 'canonicalMetadataJson does not match canonicalized metadata.',
    }
  }

  const expectedHash = bundle.metadataHash.toLowerCase()
  const computedHash = toHex(blake3(encoder.encode(canonicalMetadataJson)))
  if (computedHash !== expectedHash) {
    return {
      ok: false,
      reason: `metadataHash mismatch: expected ${computedHash}, got ${expectedHash}.`,
    }
  }

  if (!metadata.website) {
    return {
      ok: false,
      reason: 'Coupon metadata.website is required to bind the bundle to the merchant origin.',
    }
  }

  let websiteOrigin: string
  try {
    websiteOrigin = normalizeOrigin(new URL(metadata.website).origin)
  } catch {
    return { ok: false, reason: 'Coupon metadata.website has an invalid origin.' }
  }

  if (websiteOrigin !== canonicalOrigin) {
    return {
      ok: false,
      reason: `Coupon metadata.website origin (${websiteOrigin}) does not match caller origin (${canonicalOrigin}).`,
    }
  }

  let discountLabel: string | undefined
  if (bundle.discountLabel !== undefined) {
    try {
      discountLabel = assertCleanString(bundle.discountLabel, 'discountLabel', 1, 64)
    } catch (err) {
      return {
        ok: false,
        reason: err instanceof Error ? err.message : 'Invalid discountLabel.',
      }
    }
  }

  let expiresAt: number | undefined
  if (bundle.expiresAt !== undefined) {
    if (
      typeof bundle.expiresAt !== 'number' ||
      !Number.isSafeInteger(bundle.expiresAt) ||
      bundle.expiresAt <= 0
    ) {
      return { ok: false, reason: 'Coupon expiresAt must be a positive unix timestamp in ms.' }
    }
    if (now !== undefined && bundle.expiresAt <= now) {
      return { ok: false, reason: 'Coupon has already expired.' }
    }
    expiresAt = bundle.expiresAt
  }

  return Object.freeze({
    ok: true,
    origin: canonicalOrigin,
    tokenId: bundle.tokenId.toLowerCase(),
    metadataHash: computedHash,
    metadata,
    canonicalMetadataJson,
    ...(discountLabel !== undefined ? { discountLabel } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
  })
}

/**
 * Derive a deterministic, unlinkable per-origin SLIP-0013 keypair for passive
 * coupon drops (`m/13'/a'/b'/c'/d'` using index `0x43504e00 + rotationIndex`).
 * Call `key.dispose()` as soon as the address/pubkey has been derived.
 */
export function deriveSlip13OriginDropKey(
  seed: Uint8Array,
  origin: string,
  rotationIndex = 0,
): Slip13IdentityKey {
  if (
    !Number.isSafeInteger(rotationIndex) ||
    rotationIndex < 0 ||
    rotationIndex > COUPON_DROP_MAX_ROTATION_INDEX
  ) {
    throw new RangeError(
      `Coupon drop rotationIndex must be an integer in 0..${COUPON_DROP_MAX_ROTATION_INDEX}.`,
    )
  }
  const index = (COUPON_DROP_SLIP13_INDEX_OFFSET + rotationIndex) >>> 0
  return deriveSlip13Identity(seed, origin, index)
}
