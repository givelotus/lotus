// Lotus typed addresses (Lotus repository docs/lotus/addresses.md).
//
// `<hrp> "1" <type> <payload: 52 symbols> <checksum: 8 symbols>`: the cashaddr
// alphabet and 40-bit BCH generator, no prefix expansion, no final xor, and a
// per-network checksum constant. Type 0 carries an explicit branch root; type 1
// carries the BLAKE3 keyhash of an x-only key and expands to the keyhash
// program. Type 2 is a non-spendable payment-code descriptor (scan || spend
// x-only keys); types 3-31 remain rejected.

import { concatBytes } from '../bytes.js'
import { polymod40 } from '../cashaddr.js'
import type { LotusChainDescriptor, NetworkKind } from '../chain/types.js'
import { isSec1PublicKey } from '../keys.js'
import { blake3Hash, lengthPrefixed, lotusBranchLeaf } from './hash.js'
import { lotusKeyhashProgram } from './template.js'

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'
const BODY_SYMBOLS = 61
const PAYLOAD_SYMBOLS = 52
const PAYMENT_CODE_SYMBOLS = 103
const BRANCH_LEAF_PREFIX = Uint8Array.from('Lotus/v2/branch\0\0', c =>
  c.charCodeAt(0),
)

export type LotusAddressHrp = 'xpi' | 'txpi' | 'rxpi'

/**
 * Every prefix addresses.md assigns, with its checksum constant. Used only to
 * classify a string: a well-formed address of a network nakamoto has no
 * descriptor for is `network-not-defined`, not malformed.
 */
export const LOTUS_ADDRESS_PREFIXES: Readonly<
  Record<
    LotusAddressHrp,
    { readonly network: NetworkKind; readonly checksumConstant: bigint }
  >
> &
  Readonly<
    Record<
      string,
      | { readonly network: NetworkKind; readonly checksumConstant: bigint }
      | undefined
    >
  > = Object.freeze({
  xpi: Object.freeze({
    network: 'mainnet' as const,
    checksumConstant: 0xb70061479en,
  }),
  txpi: Object.freeze({
    network: 'testnet' as const,
    checksumConstant: 0xadda0f1635n,
  }),
  rxpi: Object.freeze({
    network: 'regtest' as const,
    checksumConstant: 0x8172b45d63n,
  }),
})

/** Network name (`NetworkKind` or node RPC `main`/`test`/`regtest`) -> Lotus HRP. */
export const LOTUS_HRP_BY_NETWORK: Readonly<{
  readonly mainnet: 'xpi'
  readonly testnet: 'txpi'
  readonly regtest: 'rxpi'
  readonly main: 'xpi'
  readonly test: 'txpi'
}> = Object.freeze({
  mainnet: 'xpi',
  testnet: 'txpi',
  regtest: 'rxpi',
  main: 'xpi',
  test: 'txpi',
})

/** The spec's rejection reasons (addresses.md "Decoding, in order"), kebab-cased. */
export type LotusAddressErrorCode =
  | 'mixed-case'
  | 'unknown-prefix'
  | 'bad-length'
  | 'bad-character'
  | 'bad-checksum'
  | 'unknown-version'
  | 'nonzero-padding'
  | 'wrong-network'
  | 'network-not-defined'
  | 'invalid-payment-code-key'

export interface LotusAddressError {
  readonly code: LotusAddressErrorCode
  /** For `wrong-network` and `network-not-defined`: the network the prefix names. */
  readonly network?: NetworkKind
}

export type LotusAddressResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: LotusAddressError }

/** Decoded address contents; selector 2 is a non-spendable payment-code descriptor. */
export type LotusDestination =
  | { readonly type: 0; readonly root: Uint8Array }
  | {
      readonly type: 1
      readonly keyhash: Uint8Array
      readonly program: Uint8Array
      readonly root: Uint8Array
    }
  | {
      readonly type: 2
      readonly scanPublicKey: Uint8Array
      readonly spendPublicKey: Uint8Array
    }

/** Decoded Lotus address keyed by HRP (without requiring a chain descriptor). */
export interface LotusDecodedRawAddress {
  readonly hrp: LotusAddressHrp
  readonly network: NetworkKind
  /** Canonical lowercase address string. */
  readonly address: string
  readonly destination: LotusDestination
}

export interface LotusDecodedPaymentCode {
  readonly hrp: LotusAddressHrp
  readonly network: NetworkKind
  /** Canonical lowercase payment-code string (`xpi1z...`, `txpi1z...`, `rxpi1z...`). */
  readonly address: string
  readonly scanPublicKey: Uint8Array
  readonly spendPublicKey: Uint8Array
}

const REASON_STRINGS: Readonly<Record<LotusAddressErrorCode, string>> =
  Object.freeze({
    'mixed-case': 'mixed case',
    'unknown-prefix': 'unknown prefix',
    'bad-length': 'bad length',
    'bad-character': 'bad character',
    'bad-checksum': 'bad checksum',
    'unknown-version': 'unknown version',
    'nonzero-padding': 'nonzero padding',
    'wrong-network': 'wrong network',
    'network-not-defined': 'network not defined',
    'invalid-payment-code-key': 'invalid payment-code key',
  })

/** Exact reference rejection reason string from `docs/lotus/addresses.md`. */
export function lotusAddressReason(code: LotusAddressErrorCode): string {
  return REASON_STRINGS[code]
}

/** True when `value` is one of the spec's assigned Lotus HRPs (`xpi`, `txpi`, `rxpi`). */
export function isLotusAddressHrp(value: unknown): value is LotusAddressHrp {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(LOTUS_ADDRESS_PREFIXES, value)
  )
}

/** True when `input` visually starts with a Lotus HRP and `1` separator (for UI hints). */
export function looksLikeLotusAddress(input: string): boolean {
  return typeof input === 'string' && /^(?:r|t)?xpi1/i.test(input.trim())
}

function fail<T>(
  code: LotusAddressErrorCode,
  network?: NetworkKind,
): LotusAddressResult<T> {
  return { ok: false, error: network ? { code, network } : { code } }
}

function bytesToBigint(bytes: Uint8Array): bigint {
  let value = 0n
  for (const byte of bytes) value = (value << 8n) | BigInt(byte)
  return value
}

function defaultBranchLeaf(script: Uint8Array): Uint8Array {
  return blake3Hash(concatBytes([BRANCH_LEAF_PREFIX, lengthPrefixed(script)]))
}

/**
 * The checksum constant of `hrp`. The spec's table is the source; a
 * descriptor that uses the prefix must carry the same constant, or the
 * descriptor is wrong and decoding refuses to guess which one is meant.
 */
function checksumConstant(
  hrp: string,
  prefix: { readonly checksumConstant: bigint },
  descriptors: readonly LotusChainDescriptor[],
): bigint {
  for (const descriptor of descriptors)
    if (
      descriptor.address.hrp === hrp &&
      descriptor.address.checksumConstant !== prefix.checksumConstant
    )
      throw new Error(
        `Lotus descriptor ${descriptor.protocolId} disagrees with addresses.md on the ${hrp} checksum constant`,
      )
  return prefix.checksumConstant
}

function encodeRawWithCheck(
  hrp: string,
  type: 0 | 1 | 2,
  payload: Uint8Array,
  descriptors: readonly LotusChainDescriptor[],
): string {
  if (type !== 0 && type !== 1 && type !== 2)
    throw new RangeError(`address type ${String(type)} is not supported`)
  if (!isLotusAddressHrp(hrp))
    throw new Error(`addresses.md assigns no prefix ${hrp}`)
  const expectedLength = type === 2 ? 64 : 32
  if (!(payload instanceof Uint8Array) || payload.length !== expectedLength)
    throw new RangeError(
      `Lotus address type ${type} payloads are ${expectedLength} bytes`,
    )
  if (
    type === 2 &&
    (!isSec1PublicKey(Uint8Array.from([2, ...payload.slice(0, 32)])) ||
      !isSec1PublicKey(Uint8Array.from([2, ...payload.slice(32)])))
  )
    throw new RangeError(
      'payment-code keys must be valid x-only secp256k1 keys',
    )
  let p = bytesToBigint(payload) << BigInt(type === 2 ? 3 : 4)
  const payloadSymbols = type === 2 ? PAYMENT_CODE_SYMBOLS : PAYLOAD_SYMBOLS
  const groups: number[] = []
  for (let i = 0; i < payloadSymbols; i += 1) {
    groups.unshift(Number(p & 31n))
    p >>= 5n
  }
  const data = [type, ...groups]
  const prefix = LOTUS_ADDRESS_PREFIXES[hrp]
  const mod =
    polymod40([...data, 0, 0, 0, 0, 0, 0, 0, 0]) ^
    checksumConstant(hrp, prefix, descriptors)
  for (let i = 0; i < 8; i += 1)
    data.push(Number((mod >> BigInt(5 * (7 - i))) & 31n))
  return `${hrp}1${data.map(d => CHARSET[d]).join('')}`
}

/**
 * Encode a type-0/1 spend address or type-2 payment-code descriptor directly
 * by HRP (`xpi`, `txpi`, `rxpi`), without requiring a chain descriptor.
 */
export function encodeLotusRawAddress(
  hrp: LotusAddressHrp | string,
  type: 0 | 1 | 2,
  payload: Uint8Array,
): string {
  return encodeRawWithCheck(hrp, type, payload, [])
}

/** Encode a type-1 keyhash address directly by HRP (`xpi`, `txpi`, `rxpi`). */
export function encodeLotusRawKeyhashAddress(
  hrp: LotusAddressHrp | string,
  keyhash: Uint8Array,
): string {
  return encodeLotusRawAddress(hrp, 1, keyhash)
}

/** Encode a type-0/1 spend address or a type-2 payment-code descriptor on `chain`. */
export function encodeLotusAddress(
  chain: LotusChainDescriptor,
  type: 0 | 1 | 2,
  payload: Uint8Array,
): string {
  if (type !== 2 && !chain.address.types.includes(type))
    throw new RangeError(`address type ${type} is not supported`)
  return encodeRawWithCheck(chain.address.hrp, type, payload, [chain])
}

/** Type-1 address of a 32-byte keyhash. */
export function encodeLotusKeyhashAddress(
  chain: LotusChainDescriptor,
  keyhash: Uint8Array,
): string {
  return encodeLotusAddress(chain, 1, keyhash)
}

interface ParsedBody {
  readonly hrp: LotusAddressHrp
  readonly network: NetworkKind
  readonly address: string
  readonly type: 0 | 1 | 2
  readonly payload: Uint8Array
}

function parseRawBody(
  input: string,
  descriptors: readonly LotusChainDescriptor[],
): LotusAddressResult<ParsedBody> {
  if (typeof input !== 'string') return fail('unknown-prefix')
  if (input !== input.toLowerCase() && input !== input.toUpperCase())
    return fail('mixed-case')
  const text = input.toLowerCase()
  const split = text.lastIndexOf('1')
  if (split < 0) return fail('unknown-prefix')
  const hrp = text.slice(0, split)
  if (!isLotusAddressHrp(hrp)) return fail('unknown-prefix')
  const prefix = LOTUS_ADDRESS_PREFIXES[hrp]
  const body = text.slice(split + 1)
  if (
    body.length !== BODY_SYMBOLS &&
    body.length !== 1 + PAYMENT_CODE_SYMBOLS + 8
  )
    return fail('bad-length')
  const symbols = [...body].map(ch => CHARSET.indexOf(ch))
  if (symbols.some(s => s < 0)) return fail('bad-character')
  if (polymod40(symbols) !== checksumConstant(hrp, prefix, descriptors))
    return fail('bad-checksum')
  const type = symbols[0]
  if (type !== 0 && type !== 1 && type !== 2) return fail('unknown-version')
  const paymentCode = type === 2
  const payloadSymbols = paymentCode ? PAYMENT_CODE_SYMBOLS : PAYLOAD_SYMBOLS
  if (body.length !== 1 + payloadSymbols + 8) return fail('bad-length')
  let p = 0n
  for (const s of symbols.slice(1, 1 + payloadSymbols)) p = p * 32n + BigInt(s)
  const paddingBits = paymentCode ? 3n : 4n
  if ((p & ((1n << paddingBits) - 1n)) !== 0n) return fail('nonzero-padding')
  p >>= paddingBits
  const payload = new Uint8Array(paymentCode ? 64 : 32)
  for (let i = payload.length - 1; i >= 0; i -= 1) {
    payload[i] = Number(p & 255n)
    p >>= 8n
  }
  if (
    type === 2 &&
    (!isSec1PublicKey(Uint8Array.from([2, ...payload.slice(0, 32)])) ||
      !isSec1PublicKey(Uint8Array.from([2, ...payload.slice(32)])))
  )
    return fail('invalid-payment-code-key')
  return {
    ok: true,
    value: {
      hrp,
      network: prefix.network,
      address: text,
      type,
      payload,
    },
  }
}

/**
 * Decode a Lotus address or payment code directly by HRP (`xpi`, `txpi`, `rxpi`)
 * in the exact spec order of `docs/lotus/addresses.md`. If `expectedHrp` is
 * supplied, network mismatch is checked only after all format/checksum checks pass.
 */
export function decodeLotusRawAddress(
  input: string,
  expectedHrp?: LotusAddressHrp | string,
): LotusAddressResult<LotusDecodedRawAddress> {
  if (expectedHrp !== undefined && !isLotusAddressHrp(expectedHrp))
    throw new Error(`addresses.md assigns no prefix ${expectedHrp}`)
  const parsed = parseRawBody(input, [])
  if (!parsed.ok) return parsed
  const { hrp, network, address, type, payload } = parsed.value
  if (expectedHrp !== undefined && hrp !== expectedHrp) {
    return fail('wrong-network', network)
  }
  let destination: LotusDestination
  if (type === 2) {
    destination = {
      type: 2,
      scanPublicKey: payload.slice(0, 32),
      spendPublicKey: payload.slice(32),
    }
  } else if (type === 0) {
    destination = { type: 0, root: payload }
  } else {
    const program = lotusKeyhashProgram(payload)
    destination = {
      type: 1,
      keyhash: payload,
      program,
      root: defaultBranchLeaf(program),
    }
  }
  return {
    ok: true,
    value: {
      hrp,
      network,
      address,
      destination,
    },
  }
}

/** Encode a type-2 payment-code descriptor directly by HRP (`xpi`, `txpi`, `rxpi`). */
export function encodeLotusPaymentCodeByHrp(
  hrp: LotusAddressHrp | string,
  code: {
    readonly scanPublicKey: Uint8Array
    readonly spendPublicKey: Uint8Array
  },
): string {
  if (
    !(code.scanPublicKey instanceof Uint8Array) ||
    code.scanPublicKey.length !== 32
  )
    throw new RangeError('scanPublicKey must be 32 bytes')
  if (
    !(code.spendPublicKey instanceof Uint8Array) ||
    code.spendPublicKey.length !== 32
  )
    throw new RangeError('spendPublicKey must be 32 bytes')
  const payload = new Uint8Array(64)
  payload.set(code.scanPublicKey)
  payload.set(code.spendPublicKey, 32)
  return encodeLotusRawAddress(hrp, 2, payload)
}

/** Decode a type-2 payment-code descriptor directly by HRP (`xpi`, `txpi`, `rxpi`). */
export function decodeLotusPaymentCodeByHrp(
  input: string,
  expectedHrp?: LotusAddressHrp | string,
): LotusAddressResult<LotusDecodedPaymentCode> {
  const decoded = decodeLotusRawAddress(input, expectedHrp)
  if (!decoded.ok) return decoded
  if (decoded.value.destination.type !== 2) return fail('unknown-version')
  return {
    ok: true,
    value: {
      hrp: decoded.value.hrp,
      network: decoded.value.network,
      address: decoded.value.address,
      scanPublicKey: decoded.value.destination.scanPublicKey,
      spendPublicKey: decoded.value.destination.spendPublicKey,
    },
  }
}

/**
 * Decode an address for `chain`, in the spec's order: prefix, length,
 * alphabet, checksum (under the string's own prefix), version, padding. Only
 * a string that decodes completely under another known prefix is
 * `network-not-defined` (nakamoto has no descriptor for it) or
 * `wrong-network`; a corrupted one is `bad-checksum` whatever its prefix.
 */
export function decodeLotusAddress(
  chain: LotusChainDescriptor,
  input: string,
  known: readonly LotusChainDescriptor[] = [chain],
): LotusAddressResult<LotusDestination> {
  const parsed = parseRawBody(input, [chain, ...known])
  if (!parsed.ok) return parsed
  const { hrp, network, type, payload } = parsed.value
  if (type !== 2 && !chain.address.types.includes(type))
    return fail('unknown-version')
  // Network is a caller-side check after a successful decode against the
  // string's own prefix (Lotus coordinator ruling, 2026-11-19).
  if (hrp !== chain.address.hrp) {
    const defined = known.some(c => c.address.hrp === hrp)
    return fail(defined ? 'wrong-network' : 'network-not-defined', network)
  }
  if (type === 2) {
    return {
      ok: true,
      value: {
        type: 2,
        scanPublicKey: payload.slice(0, 32),
        spendPublicKey: payload.slice(32),
      },
    }
  }
  if (type === 0) return { ok: true, value: { type: 0, root: payload } }
  const program = lotusKeyhashProgram(payload)
  return {
    ok: true,
    value: {
      type: 1,
      keyhash: payload,
      program,
      root: lotusBranchLeaf(chain, program),
    },
  }
}
