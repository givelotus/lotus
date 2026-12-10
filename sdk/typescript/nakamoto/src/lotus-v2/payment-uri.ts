// BIP-21 payment request URIs for Lotus (`lotus:` and `xpi:`,
// docs/lotus/addresses.md "URI and QR").
//
//   lotus:<address-or-payment-code>[?amount=<decimal XPI>&label=...&message=...]
//   xpi:<address-or-payment-code>[?amount=<decimal XPI>&label=...&message=...]
//   XPI:<UPPERCASE-ADDRESS>   (alphanumeric QR mode when no query parameters)
//
// Browser-safe and VM-safe: pure-JS UTF-8 and RFC 3986 percent-encoding with
// zero reliance on URL, URLSearchParams, TextEncoder, TextDecoder, or Buffer.

import type { LotusV2ChainDescriptor, NetworkKind } from '../chain/types.js'
import {
  decodeLotusV2Address,
  decodeLotusV2RawAddress,
  isLotusV2AddressHrp,
  type LotusV2AddressError,
  type LotusV2AddressHrp,
  type LotusV2Destination,
} from './address.js'
import { lotusMessageBytes } from './message.js'
import { LOTUS_V2_MAX_MONEY } from './transaction.js'

/** Atom decimals per native Lotus XPI (1 XPI = 10^6 atoms). */
export const LOTUS_V2_DECIMALS = 6
export const LOTUS_V2_ATOMS_PER_XPI = 1_000_000n
export const LOTUS_PAYMENT_URI_MAX_BYTES = 2048
export const LOTUS_PAYMENT_URI_SCHEMES = Object.freeze([
  'lotus',
  'xpi',
] as const)

export type LotusPaymentUriScheme = 'lotus' | 'xpi'
export type LotusPaymentUriRawScheme =
  | 'lotus'
  | 'xpi'
  | 'web+lotus'
  | 'web+xpi'
  | ''
export type LotusPaymentRecipientKind = 'address' | 'payment-code'

export type LotusPaymentUriErrorCode =
  | 'empty-uri'
  | 'uri-too-long'
  | 'forbidden-characters'
  | 'missing-scheme'
  | 'unsupported-scheme'
  | 'authority-not-allowed'
  | 'invalid-address'
  | 'empty-query'
  | 'invalid-parameter'
  | 'duplicate-parameter'
  | 'unsupported-required-parameter'
  | 'invalid-encoding'
  | 'invalid-amount'

export interface LotusPaymentUriFailure {
  readonly code: LotusPaymentUriErrorCode
  readonly message: string
  readonly parameter?: string
  readonly addressError?: LotusV2AddressError
}

export class LotusPaymentUriError extends Error {
  readonly code: LotusPaymentUriErrorCode
  readonly parameter?: string
  readonly addressError?: LotusV2AddressError

  constructor(failure: LotusPaymentUriFailure) {
    super(failure.message)
    this.name = 'LotusPaymentUriError'
    this.code = failure.code
    this.parameter = failure.parameter
    this.addressError = failure.addressError
  }
}

export interface LotusPaymentUri {
  /** Normalized payment URI scheme (`'lotus'`, `'xpi'`, or `''` when bare). */
  readonly scheme: LotusPaymentUriScheme | ''
  /** Original lowercased scheme prefix before `web+` normalization. */
  readonly rawScheme: LotusPaymentUriRawScheme
  /** Canonical lowercase Lotus v2 address (`xpi1...`, `txpi1...`, `rxpi1...`). */
  readonly address: string
  /** `'payment-code'` for type-2 descriptors; `'address'` for type-0/1 destinations. */
  readonly recipientKind: LotusPaymentRecipientKind
  readonly hrp: LotusV2AddressHrp
  readonly network: NetworkKind
  readonly destination: LotusV2Destination
  /** Exact payment amount in atoms (`10^-6` XPI), or `undefined` if omitted. */
  readonly amountAtoms?: bigint
  /** Canonical normalized decimal XPI amount (e.g. `'1.25'`), or `undefined` if omitted. */
  readonly amount?: string
  /** Optional decoded BIP-21 recipient label. */
  readonly label?: string
  /** Optional decoded BIP-21 payment message/note. */
  readonly message?: string
  /** Frozen own-key map of all query parameters present on the URI. */
  readonly params: Readonly<Record<string, string>>
}

export type LotusPaymentUriResult =
  | { readonly ok: true; readonly value: LotusPaymentUri }
  | { readonly ok: false; readonly error: LotusPaymentUriFailure }

export interface LotusPaymentUriOptions {
  /** Validate destination against a specific Lotus v2 chain descriptor. */
  readonly chain?: LotusV2ChainDescriptor
  /** Known chain descriptors when distinguishing `wrong-network` vs `network-not-defined`. */
  readonly knownChains?: readonly LotusV2ChainDescriptor[]
  /** Validate destination against an expected HRP (`'xpi' | 'txpi' | 'rxpi'`). */
  readonly expectedHrp?: LotusV2AddressHrp | string
  /** Accept a bare Lotus v2 address or payment code with no `lotus:`/`xpi:` scheme (default: `false`). */
  readonly allowBare?: boolean
  /** Optional strict allowlist of accepted query parameter names (e.g. `['amount']`). */
  readonly allowedParams?: readonly string[]
}

export interface LotusPaymentUriInput {
  readonly address: string
  readonly amountAtoms?: bigint
  readonly amount?: string
  readonly label?: string
  readonly message?: string
  readonly params?: Readonly<Record<string, string | undefined>>
}

export interface FormatLotusPaymentUriOptions {
  /** Scheme to emit (default: `'lotus'`). */
  readonly scheme?: LotusPaymentUriScheme
  /** Emit uppercase `<SCHEME>:<ADDRESS>` when there are no query parameters (alphanumeric QR mode). */
  readonly qr?: boolean
  /** Optional chain descriptor to validate `address` against. */
  readonly chain?: LotusV2ChainDescriptor
  /** Optional expected HRP (`'xpi' | 'txpi' | 'rxpi'`) to validate `address` against. */
  readonly expectedHrp?: LotusV2AddressHrp | string
}

const AMOUNT_RE = /^([0-9]{1,13})(?:\.([0-9]{1,6}))?$/
const PARAM_NAME_RE = /^[A-Za-z][A-Za-z0-9-]*$/
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const RESERVED_LOWER_KEYS = new Set(['amount', 'label', 'message'])
const HEX_DIGITS = '0123456789ABCDEF'

function hasForbiddenUriChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code <= 0x20 || code === 0x7f || code === 0x23) return true
  }
  return false
}

function fail(
  code: LotusPaymentUriErrorCode,
  message: string,
  extra?: {
    readonly parameter?: string
    readonly addressError?: LotusV2AddressError
  },
): LotusPaymentUriResult {
  return {
    ok: false,
    error: {
      code,
      message,
      ...(extra?.parameter !== undefined ? { parameter: extra.parameter } : {}),
      ...(extra?.addressError !== undefined
        ? { addressError: extra.addressError }
        : {}),
    },
  }
}

/** True when `input` starts with a Lotus BIP-21 scheme (`lotus:`, `xpi:`, `web+lotus:`, `web+xpi:`). */
export function hasLotusPaymentUriScheme(input: string): boolean {
  return (
    typeof input === 'string' && /^(?:web\+)?(?:lotus|xpi):/i.test(input.trim())
  )
}

/**
 * Parse an exact unsigned decimal XPI string (`1..13` whole digits, optional
 * `.` with `1..6` fractional digits) into positive atoms within `LOTUS_V2_MAX_MONEY`.
 */
export function parseLotusXpiToAtoms(amount: string): bigint {
  if (typeof amount !== 'string') {
    throw new LotusPaymentUriError({
      code: 'invalid-amount',
      message: 'Expected an exact decimal XPI amount.',
    })
  }
  const match = AMOUNT_RE.exec(amount)
  if (!match) {
    throw new LotusPaymentUriError({
      code: 'invalid-amount',
      message: 'Enter an amount in XPI with up to six decimal places.',
    })
  }
  const whole = match[1] ?? '0'
  const fraction = (match[2] ?? '').padEnd(LOTUS_V2_DECIMALS, '0')
  const atoms = BigInt(whole) * LOTUS_V2_ATOMS_PER_XPI + BigInt(fraction)
  if (atoms <= 0n || atoms > LOTUS_V2_MAX_MONEY) {
    throw new LotusPaymentUriError({
      code: 'invalid-amount',
      message: 'XPI amount is outside the valid Lotus payment range.',
    })
  }
  return atoms
}

/** Format non-negative integer atoms (`0 <= atoms <= LOTUS_V2_MAX_MONEY`) as canonical decimal XPI. */
export function formatLotusAtomsToXpi(atoms: bigint): string {
  if (typeof atoms !== 'bigint' || atoms < 0n || atoms > LOTUS_V2_MAX_MONEY) {
    throw new RangeError(
      'Atoms must be a non-negative bigint within LOTUS_V2_MAX_MONEY',
    )
  }
  const whole = atoms / LOTUS_V2_ATOMS_PER_XPI
  const fraction = (atoms % LOTUS_V2_ATOMS_PER_XPI)
    .toString()
    .padStart(LOTUS_V2_DECIMALS, '0')
    .replace(/0+$/, '')
  return fraction.length > 0 ? `${whole}.${fraction}` : `${whole}`
}

function isUnreservedByte(byte: number): boolean {
  return (
    (byte >= 0x41 && byte <= 0x5a) || // A-Z
    (byte >= 0x61 && byte <= 0x7a) || // a-z
    (byte >= 0x30 && byte <= 0x39) || // 0-9
    byte === 0x2d || // -
    byte === 0x2e || // .
    byte === 0x5f || // _
    byte === 0x7e // ~
  )
}

function percentEncode(text: string): string {
  const bytes = lotusMessageBytes(text)
  let out = ''
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i] ?? 0
    if (isUnreservedByte(b)) {
      out += String.fromCharCode(b)
    } else {
      out += `%${HEX_DIGITS.charAt((b >> 4) & 0x0f)}${HEX_DIGITS.charAt(
        b & 0x0f,
      )}`
    }
  }
  return out
}

function hexNibble(code: number): number {
  if (code >= 0x30 && code <= 0x39) return code - 0x30
  if (code >= 0x41 && code <= 0x46) return code - 0x41 + 10
  if (code >= 0x61 && code <= 0x66) return code - 0x61 + 10
  return -1
}

function decodeUtf8Fatal(bytes: Uint8Array): string | null {
  let out = ''
  let i = 0
  while (i < bytes.length) {
    const b0 = bytes[i] ?? 0
    if (b0 < 0x80) {
      out += String.fromCharCode(b0)
      i += 1
      continue
    }
    if (b0 >= 0xc2 && b0 <= 0xdf) {
      if (i + 1 >= bytes.length) return null
      const b1 = bytes[i + 1] ?? 0
      if ((b1 & 0xc0) !== 0x80) return null
      const cp = ((b0 & 0x1f) << 6) | (b1 & 0x3f)
      out += String.fromCharCode(cp)
      i += 2
      continue
    }
    if (b0 >= 0xe0 && b0 <= 0xef) {
      if (i + 2 >= bytes.length) return null
      const b1 = bytes[i + 1] ?? 0
      const b2 = bytes[i + 2] ?? 0
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) return null
      if (b0 === 0xe0 && b1 < 0xa0) return null
      if (b0 === 0xed && b1 > 0x9f) return null
      const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f)
      out += String.fromCharCode(cp)
      i += 3
      continue
    }
    if (b0 >= 0xf0 && b0 <= 0xf4) {
      if (i + 3 >= bytes.length) return null
      const b1 = bytes[i + 1] ?? 0
      const b2 = bytes[i + 2] ?? 0
      const b3 = bytes[i + 3] ?? 0
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80)
        return null
      if (b0 === 0xf0 && b1 < 0x90) return null
      if (b0 === 0xf4 && b1 > 0x8f) return null
      const cp =
        ((b0 & 0x07) << 18) |
        ((b1 & 0x3f) << 12) |
        ((b2 & 0x3f) << 6) |
        (b3 & 0x3f)
      const offset = cp - 0x10000
      out += String.fromCharCode(
        0xd800 + (offset >> 10),
        0xdc00 + (offset & 0x3ff),
      )
      i += 4
      continue
    }
    return null
  }
  return out
}

function percentDecodeQueryValue(raw: string): string | null {
  const bytes: number[] = []
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw.charCodeAt(i)
    if (ch === 0x25) {
      if (i + 2 >= raw.length) return null
      const hi = hexNibble(raw.charCodeAt(i + 1))
      const lo = hexNibble(raw.charCodeAt(i + 2))
      if (hi < 0 || lo < 0) return null
      bytes.push((hi << 4) | lo)
      i += 2
    } else if (ch === 0x2b) {
      bytes.push(0x20)
    } else if (ch < 0x80) {
      bytes.push(ch)
    } else {
      let slice = raw.charAt(i)
      if (ch >= 0xd800 && ch <= 0xdbff) {
        const next = raw.charCodeAt(i + 1)
        if (!(next >= 0xdc00 && next <= 0xdfff)) return null
        slice += raw.charAt(i + 1)
        i += 1
      } else if (ch >= 0xdc00 && ch <= 0xdfff) {
        return null
      }
      const utf8 = lotusMessageBytes(slice)
      for (let j = 0; j < utf8.length; j += 1) bytes.push(utf8[j] ?? 0)
    }
  }
  return decodeUtf8Fatal(Uint8Array.from(bytes))
}

function resolveDestination(
  rawAddress: string,
  options: LotusPaymentUriOptions | undefined,
):
  | {
      readonly ok: true
      readonly address: string
      readonly hrp: LotusV2AddressHrp
      readonly network: NetworkKind
      readonly destination: LotusV2Destination
    }
  | { readonly ok: false; readonly error: LotusV2AddressError } {
  if (options?.chain !== undefined) {
    const decoded = decodeLotusV2Address(
      options.chain,
      rawAddress,
      options.knownChains ?? [options.chain],
    )
    if (!decoded.ok) return decoded
    const raw = decodeLotusV2RawAddress(rawAddress, options.expectedHrp)
    if (!raw.ok) return raw
    return {
      ok: true,
      address: raw.value.address,
      hrp: raw.value.hrp,
      network: raw.value.network,
      destination: decoded.value,
    }
  }
  const raw = decodeLotusV2RawAddress(rawAddress, options?.expectedHrp)
  if (!raw.ok) return raw
  return {
    ok: true,
    address: raw.value.address,
    hrp: raw.value.hrp,
    network: raw.value.network,
    destination: raw.value.destination,
  }
}

/**
 * Non-throwing BIP-21 parser for `lotus:` and `xpi:` (`web+lotus:`, `web+xpi:`)
 * payment URIs (and bare addresses when `options.allowBare === true`).
 */
export function decodeLotusPaymentUri(
  input: string,
  options?: LotusPaymentUriOptions,
): LotusPaymentUriResult {
  if (typeof input !== 'string') {
    return fail('empty-uri', 'Lotus payment URI must be a string.')
  }
  if (
    options?.expectedHrp !== undefined &&
    !isLotusV2AddressHrp(options.expectedHrp)
  ) {
    throw new Error(`addresses.md assigns no prefix ${options.expectedHrp}`)
  }
  const trimmed = input.trim()
  if (trimmed.length === 0) {
    return fail('empty-uri', 'Paste a valid Lotus payment URI or address.')
  }
  let utf8Length: number
  try {
    utf8Length = lotusMessageBytes(trimmed).length
  } catch {
    return fail(
      'invalid-encoding',
      'Lotus payment URI contains invalid UTF-16 surrogate characters.',
    )
  }
  if (utf8Length > LOTUS_PAYMENT_URI_MAX_BYTES) {
    return fail(
      'uri-too-long',
      `Lotus payment URI exceeds ${LOTUS_PAYMENT_URI_MAX_BYTES} bytes.`,
    )
  }
  if (hasForbiddenUriChar(trimmed)) {
    return fail(
      'forbidden-characters',
      'Lotus payment URI must not contain fragments, spaces, or control characters.',
    )
  }

  let scheme: LotusPaymentUriScheme | '' = ''
  let rawScheme: LotusPaymentUriRawScheme = ''
  let rest = trimmed

  const colon = trimmed.indexOf(':')
  if (colon < 0) {
    if (!options?.allowBare) {
      return fail(
        'missing-scheme',
        'Lotus payment URI requires a lotus: or xpi: scheme.',
      )
    }
  } else {
    const candidate = trimmed.slice(0, colon).toLowerCase()
    if (candidate === 'lotus' || candidate === 'web+lotus') {
      scheme = 'lotus'
      rawScheme = candidate
    } else if (candidate === 'xpi' || candidate === 'web+xpi') {
      scheme = 'xpi'
      rawScheme = candidate
    } else {
      return fail(
        'unsupported-scheme',
        `Unsupported Lotus payment URI scheme: ${candidate || '<empty>'}.`,
      )
    }
    rest = trimmed.slice(colon + 1)
    if (rest.startsWith('//')) {
      return fail(
        'authority-not-allowed',
        'Lotus payment URIs must not include a // authority component.',
      )
    }
  }

  const q = rest.indexOf('?')
  const addressPart = q < 0 ? rest : rest.slice(0, q)
  if (addressPart.length === 0) {
    return fail(
      'invalid-address',
      'Lotus payment URI is missing a destination address.',
      {
        addressError: { code: 'unknown-prefix' },
      },
    )
  }

  const resolved = resolveDestination(addressPart, options)
  if (!resolved.ok) {
    return fail('invalid-address', 'Invalid Lotus destination address.', {
      addressError: resolved.error,
    })
  }

  const params: Record<string, string> = {}
  let amountAtoms: bigint | undefined
  let amount: string | undefined
  let label: string | undefined
  let message: string | undefined

  if (q >= 0) {
    const query = rest.slice(q + 1)
    if (query.length === 0) {
      return fail('empty-query', 'Lotus payment URI has an empty query string.')
    }
    const allowedSet =
      options?.allowedParams !== undefined
        ? new Set(options.allowedParams)
        : null
    const seenLower = new Set<string>()
    const segments = query.split('&')
    for (let i = 0; i < segments.length; i += 1) {
      const segment = segments[i] ?? ''
      if (segment.length === 0) {
        return fail(
          'invalid-parameter',
          'Empty query parameter in Lotus payment URI.',
        )
      }
      const eq = segment.indexOf('=')
      if (eq < 1) {
        return fail(
          'invalid-parameter',
          'Malformed query parameter in Lotus payment URI.',
        )
      }
      const key = segment.slice(0, eq)
      if (!PARAM_NAME_RE.test(key) || FORBIDDEN_KEYS.has(key)) {
        return fail(
          'invalid-parameter',
          `Invalid payment parameter name: ${key}.`,
          { parameter: key },
        )
      }
      const lowerKey = key.toLowerCase()
      if (seenLower.has(lowerKey)) {
        return fail(
          'duplicate-parameter',
          `Duplicate payment parameter: ${key}.`,
          { parameter: key },
        )
      }
      seenLower.add(lowerKey)

      if (lowerKey.startsWith('req-')) {
        return fail(
          'unsupported-required-parameter',
          `Unsupported required BIP-21 parameter: ${key}.`,
          { parameter: key },
        )
      }
      if (RESERVED_LOWER_KEYS.has(lowerKey) && key !== lowerKey) {
        return fail(
          'invalid-parameter',
          `Reserved BIP-21 parameter "${lowerKey}" must be lowercase.`,
          { parameter: key },
        )
      }
      if (allowedSet !== null && !allowedSet.has(key)) {
        return fail(
          'invalid-parameter',
          `Disallowed payment parameter: ${key}.`,
          { parameter: key },
        )
      }

      const rawValue = segment.slice(eq + 1)
      if (key === 'amount') {
        try {
          amountAtoms = parseLotusXpiToAtoms(rawValue)
          amount = formatLotusAtomsToXpi(amountAtoms)
          params.amount = amount
        } catch (err) {
          return fail(
            'invalid-amount',
            err instanceof Error ? err.message : 'Invalid XPI amount.',
            { parameter: 'amount' },
          )
        }
      } else {
        const decodedValue = percentDecodeQueryValue(rawValue)
        if (decodedValue === null) {
          return fail(
            'invalid-encoding',
            `Invalid percent-encoding in parameter "${key}".`,
            { parameter: key },
          )
        }
        params[key] = decodedValue
        if (key === 'label') label = decodedValue
        else if (key === 'message') message = decodedValue
      }
    }
  }

  const recipientKind: LotusPaymentRecipientKind =
    resolved.destination.type === 2 ? 'payment-code' : 'address'

  return {
    ok: true,
    value: Object.freeze({
      scheme,
      rawScheme,
      address: resolved.address,
      recipientKind,
      hrp: resolved.hrp,
      network: resolved.network,
      destination: resolved.destination,
      ...(amountAtoms !== undefined ? { amountAtoms } : {}),
      ...(amount !== undefined ? { amount } : {}),
      ...(label !== undefined ? { label } : {}),
      ...(message !== undefined ? { message } : {}),
      params: Object.freeze(params),
    }),
  }
}

/**
 * Parse a `lotus:` or `xpi:` (`web+lotus:`, `web+xpi:`) BIP-21 payment URI,
 * throwing {@link LotusPaymentUriError} on malformed input.
 */
export function parseLotusPaymentUri(
  input: string,
  options?: LotusPaymentUriOptions,
): LotusPaymentUri {
  const result = decodeLotusPaymentUri(input, options)
  if (!result.ok) throw new LotusPaymentUriError(result.error)
  return result.value
}

/**
 * Format a canonical `lotus:` or `xpi:` BIP-21 payment URI.
 * When `options.qr === true` and no query parameters are present, emits
 * uppercase `<SCHEME>:<ADDRESS>` for compact alphanumeric QR encoding.
 */
export function formatLotusPaymentUri(
  request: LotusPaymentUriInput,
  options?: FormatLotusPaymentUriOptions,
): string {
  const scheme = options?.scheme ?? 'lotus'
  if (scheme !== 'lotus' && scheme !== 'xpi') {
    throw new LotusPaymentUriError({
      code: 'unsupported-scheme',
      message: `Unsupported Lotus payment URI scheme: ${String(scheme)}.`,
    })
  }
  const rawAddress =
    typeof request?.address === 'string' ? request.address.trim() : ''
  const resolved = resolveDestination(rawAddress, {
    chain: options?.chain,
    expectedHrp: options?.expectedHrp,
  })
  if (!resolved.ok) {
    throw new LotusPaymentUriError({
      code: 'invalid-address',
      message: 'Invalid Lotus destination address.',
      addressError: resolved.error,
    })
  }

  let formattedAmount: string | undefined
  if (request.amountAtoms !== undefined) {
    if (
      typeof request.amountAtoms !== 'bigint' ||
      request.amountAtoms <= 0n ||
      request.amountAtoms > LOTUS_V2_MAX_MONEY
    ) {
      throw new LotusPaymentUriError({
        code: 'invalid-amount',
        message: 'XPI amount is outside the valid Lotus payment range.',
        parameter: 'amount',
      })
    }
    formattedAmount = formatLotusAtomsToXpi(request.amountAtoms)
    if (request.amount !== undefined && request.amount !== '') {
      const fromText = parseLotusXpiToAtoms(request.amount)
      if (fromText !== request.amountAtoms) {
        throw new LotusPaymentUriError({
          code: 'invalid-amount',
          message: 'amount and amountAtoms disagree.',
          parameter: 'amount',
        })
      }
    }
  } else if (request.amount !== undefined && request.amount !== '') {
    const atoms = parseLotusXpiToAtoms(request.amount)
    formattedAmount = formatLotusAtomsToXpi(atoms)
  }

  const queryParts: string[] = []
  const seenLower = new Set<string>()
  if (formattedAmount !== undefined) {
    queryParts.push(`amount=${formattedAmount}`)
    seenLower.add('amount')
  }
  if (request.label !== undefined && request.label !== '') {
    queryParts.push(`label=${percentEncode(request.label)}`)
    seenLower.add('label')
  }
  if (request.message !== undefined && request.message !== '') {
    queryParts.push(`message=${percentEncode(request.message)}`)
    seenLower.add('message')
  }
  if (request.params !== undefined) {
    for (const key of Object.keys(request.params)) {
      const val = request.params[key]
      if (val === undefined || val === '') continue
      if (!PARAM_NAME_RE.test(key) || FORBIDDEN_KEYS.has(key)) {
        throw new LotusPaymentUriError({
          code: 'invalid-parameter',
          message: `Invalid payment parameter name: ${key}.`,
          parameter: key,
        })
      }
      const lowerKey = key.toLowerCase()
      if (lowerKey.startsWith('req-')) {
        throw new LotusPaymentUriError({
          code: 'unsupported-required-parameter',
          message: `Unsupported required BIP-21 parameter: ${key}.`,
          parameter: key,
        })
      }
      if (RESERVED_LOWER_KEYS.has(lowerKey) || seenLower.has(lowerKey)) {
        throw new LotusPaymentUriError({
          code: 'duplicate-parameter',
          message: `Duplicate payment parameter: ${key}.`,
          parameter: key,
        })
      }
      seenLower.add(lowerKey)
      queryParts.push(`${key}=${percentEncode(val)}`)
    }
  }

  if (queryParts.length === 0 && options?.qr === true) {
    return `${scheme.toUpperCase()}:${resolved.address.toUpperCase()}`
  }
  const suffix = queryParts.length > 0 ? `?${queryParts.join('&')}` : ''
  return `${scheme}:${resolved.address}${suffix}`
}
