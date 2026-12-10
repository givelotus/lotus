import {
  GF32_ALPHABET,
  interpolateGf32Symbols,
  type RecoveryCodeError,
  type RecoveryCodeErrorCode,
  type RecoveryCodeResult,
} from './gf32-recovery-shares.ts'

export type { RecoveryCodeError, RecoveryCodeErrorCode, RecoveryCodeResult }

const CHARSET = GF32_ALPHABET
const SECRET_INDEX = 's'
const REGULAR_CHECKSUM_LENGTH = 13
const LONG_CHECKSUM_LENGTH = 15
const SUPPORTED_SECRET_BYTES = new Set([16, 20, 24, 28, 32, 64])
const SUPPORTED_PAYLOAD_GROUPS = new Set([26, 32, 39, 45, 52, 103])
const MAX_STRING_LENGTH = 127
const POLYMOD_INITIAL = 0x23181b3n
const POLYMOD_RESIDUE = 0x10ce0795c2fd1e62an
const GENERATORS = [
  0x19dc500ce73fde210n,
  0x1bfae00def77fe529n,
  0x1fbd920fffe7bee52n,
  0x1739640bdeee3fdadn,
  0x07729a039cfc75f5an,
] as const
const LONG_POLYMOD_RESIDUE = 0x43381e570bf4798ab26n
const LONG_GENERATORS = [
  0x3d59d273535ea62d897n,
  0x7a9becb6361c6c51507n,
  0x543f9b7e6c38d8a2a0en,
  0x0c577eaeccf1990d13cn,
  0x1887f74f8dc71b10651n,
] as const
const TYPED_ARRAY_PROTOTYPE = Object.getPrototypeOf(Uint8Array.prototype)
const TYPED_ARRAY_LENGTH_GETTER = Object.getOwnPropertyDescriptor(
  TYPED_ARRAY_PROTOTYPE,
  'length',
)?.get
const TYPED_ARRAY_TAG_GETTER = Object.getOwnPropertyDescriptor(
  TYPED_ARRAY_PROTOTYPE,
  Symbol.toStringTag,
)?.get
const UINT8_ARRAY_SET = Uint8Array.prototype.set

export interface RecoveryCodeShare {
  readonly threshold: 0 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9
  readonly identifier: string
  readonly index: string
  /** Raw GF(32) payload symbols. Shares are not themselves seed bytes. */
  readonly payload: Uint8Array
  /** Present only for the secret index `s` after canonical padding checks. */
  readonly seed: Uint8Array | null
}

export interface EncodeRecoveryCodeInput {
  readonly threshold: RecoveryCodeShare['threshold']
  readonly identifier: string
  /** Raw seed bytes are only encodable at the secret index `s`. */
  readonly index: string
  readonly secret: Uint8Array
}

export interface SplitRecoveryCodeInput {
  readonly threshold: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9
  readonly identifier: string
  readonly indices: readonly string[]
  readonly secret: Uint8Array
  readonly randomBytes: (length: number) => Uint8Array
}

export interface RecoveredRecoveryCode {
  readonly secret: Uint8Array
  /** Complete interpolated field symbols, including the final residual bits. */
  readonly payloadSymbols: Uint8Array
}

export type PoolShareStatus = 'supports' | 'unused' | 'duplicate' | 'invalid'

export interface PoolShareVerdict {
  readonly inputIndex: number
  readonly status: PoolShareStatus
  readonly identifier?: string
  readonly threshold?: RecoveryCodeShare['threshold']
  readonly index?: string
  readonly errorCode?: RecoveryCodeErrorCode
}

export interface RecoverRecoveryCodePoolOptions {
  readonly validateSecret?: (secret: Uint8Array) => boolean
  readonly maxCombinationsPerGroup?: number
}

export interface RecoveredRecoveryCodePool {
  readonly secret: Uint8Array
  /** Complete interpolated field symbols, including the final residual bits. */
  readonly payloadSymbols: Uint8Array
  readonly identifier: string
  readonly threshold: RecoveryCodeShare['threshold']
  readonly usedCount: number
  readonly ignoredCount: number
  readonly shares: readonly PoolShareVerdict[]
}

const DEFAULT_MAX_COMBINATIONS_PER_GROUP = 128
const MAX_COMBINATIONS_CAP = 5_000
const MAX_POOL_INPUTS = 128

function fail<T>(code: RecoveryCodeErrorCode): RecoveryCodeResult<T> {
  return { ok: false, error: { code } }
}

function valueOf(character: string): number {
  return CHARSET.indexOf(character)
}

function validIdentifier(identifier: string): boolean {
  if (identifier.length !== 4) return false
  for (const character of identifier) {
    if (valueOf(character) < 0) return false
  }
  return true
}

function validIndex(index: string): boolean {
  return index.length === 1 && valueOf(index) >= 0
}

function snapshotSecret(value: unknown): RecoveryCodeResult<Uint8Array> {
  try {
    if (
      typeof TYPED_ARRAY_LENGTH_GETTER !== 'function' ||
      typeof TYPED_ARRAY_TAG_GETTER !== 'function' ||
      Reflect.apply(TYPED_ARRAY_TAG_GETTER, value, []) !== 'Uint8Array'
    ) {
      return fail('bad-format')
    }
    const length = Reflect.apply(TYPED_ARRAY_LENGTH_GETTER, value, [])
    if (typeof length !== 'number' || !SUPPORTED_SECRET_BYTES.has(length)) {
      return fail('unsupported-length')
    }
    const copied = new Uint8Array(length)
    Reflect.apply(UINT8_ARRAY_SET, copied, [value])
    return { ok: true, value: copied }
  } catch {
    return fail('bad-format')
  }
}

function snapshotStrings(
  values: unknown,
  minimumLength: number,
): RecoveryCodeResult<string[]> {
  try {
    if (!Array.isArray(values)) return fail('bad-format')
    const length = values.length
    if (
      !Number.isSafeInteger(length) ||
      length < minimumLength ||
      length > 31
    ) {
      return fail('insufficient-shares')
    }
    const copied = new Array<string>(length)
    for (let index = 0; index < length; index += 1) {
      const value = values[index]
      if (typeof value !== 'string') return fail('bad-format')
      copied[index] = value
    }
    return { ok: true, value: copied }
  } catch {
    return fail('bad-format')
  }
}

function polymod(values: readonly number[]): bigint {
  let checksum = POLYMOD_INITIAL
  for (const value of values) {
    const top = checksum >> 60n
    checksum = ((checksum & 0x0fffffffffffffffn) << 5n) ^ BigInt(value)
    for (let index = 0; index < GENERATORS.length; index += 1) {
      if (((top >> BigInt(index)) & 1n) !== 0n) {
        checksum ^= GENERATORS[index] ?? 0n
      }
    }
  }
  return checksum
}

function checksum(values: readonly number[]): number[] {
  const checksumLength =
    values.length + REGULAR_CHECKSUM_LENGTH + 5 <= 93
      ? REGULAR_CHECKSUM_LENGTH
      : LONG_CHECKSUM_LENGTH
  if (checksumLength === LONG_CHECKSUM_LENGTH) return longChecksum(values)
  const residue =
    polymod([
      ...values,
      ...new Array<number>(REGULAR_CHECKSUM_LENGTH).fill(0),
    ]) ^ POLYMOD_RESIDUE
  const out = new Array<number>(REGULAR_CHECKSUM_LENGTH)
  for (let index = 0; index < REGULAR_CHECKSUM_LENGTH; index += 1) {
    const shift = BigInt(5 * (REGULAR_CHECKSUM_LENGTH - 1 - index))
    out[index] = Number((residue >> shift) & 31n)
  }
  return out
}

function longPolymod(
  values: readonly number[],
  initial = POLYMOD_INITIAL,
): bigint {
  let checksum = initial
  for (const value of values) {
    const top = checksum >> 70n
    checksum = ((checksum & 0x3fffffffffffffffffn) << 5n) ^ BigInt(value)
    for (let index = 0; index < LONG_GENERATORS.length; index += 1) {
      if (((top >> BigInt(index)) & 1n) !== 0n) {
        checksum ^= LONG_GENERATORS[index] ?? 0n
      }
    }
  }
  return checksum
}

function longChecksum(values: readonly number[]): number[] {
  const residue =
    longPolymod([
      ...values,
      ...new Array<number>(LONG_CHECKSUM_LENGTH).fill(0),
    ]) ^ LONG_POLYMOD_RESIDUE
  const out = new Array<number>(LONG_CHECKSUM_LENGTH)
  for (let index = 0; index < LONG_CHECKSUM_LENGTH; index += 1) {
    const shift = BigInt(5 * (LONG_CHECKSUM_LENGTH - 1 - index))
    out[index] = Number((residue >> shift) & 31n)
  }
  return out
}

function checksumLengthForEncodedLength(length: number): number | null {
  const expandedLength = length + 2
  if (expandedLength <= 93) return REGULAR_CHECKSUM_LENGTH
  if (expandedLength >= 96 && expandedLength <= 1023) {
    return LONG_CHECKSUM_LENGTH
  }
  return null
}

function supportedEncodedLength(length: number): boolean {
  return [48, 54, 61, 67, 74, 127].includes(length)
}

function validChecksum(values: readonly number[], checksumLength: number) {
  return checksumLength === REGULAR_CHECKSUM_LENGTH
    ? polymod(values) === POLYMOD_RESIDUE
    : longPolymod(values) === LONG_POLYMOD_RESIDUE
}

function bytesToGroups(bytes: Uint8Array): number[] {
  const groups: number[] = []
  let accumulator = 0
  let bits = 0
  for (const byte of bytes) {
    accumulator = (accumulator << 8) | byte
    bits += 8
    while (bits >= 5) {
      bits -= 5
      groups.push((accumulator >> bits) & 31)
      accumulator &= (1 << bits) - 1
    }
  }
  if (bits > 0) groups.push((accumulator << (5 - bits)) & 31)
  return groups
}

function groupsToBytes(groups: readonly number[]): RecoveryCodeResult<Uint8Array> {
  const output: number[] = []
  let accumulator = 0
  let bits = 0
  for (const group of groups) {
    accumulator = (accumulator << 5) | group
    bits += 5
    while (bits >= 8) {
      bits -= 8
      output.push((accumulator >> bits) & 0xff)
      accumulator &= (1 << bits) - 1
    }
  }
  // BIP-93 regular strings deliberately discard the residual 0-4 bits. They
  // are not padding and need not be zero (official vectors 6-8 exercise this).
  if (!SUPPORTED_SECRET_BYTES.has(output.length)) {
    return fail('unsupported-length')
  }
  return { ok: true, value: new Uint8Array(output) }
}

function parseThreshold(character: string): RecoveryCodeShare['threshold'] | null {
  if (character === '0') return 0
  const parsed = Number(character)
  if (!Number.isInteger(parsed) || parsed < 2 || parsed > 9) return null
  return parsed as RecoveryCodeShare['threshold']
}

function encodeGroups(
  threshold: RecoveryCodeShare['threshold'],
  identifier: string,
  index: string,
  payload: readonly number[],
): RecoveryCodeResult<string> {
  const prefix = `${threshold}${identifier}${index}`
  const values = [...prefix.split('').map(valueOf), ...payload]
  let check: number[] | null = null
  try {
    check = checksum(values)
    const result = `ms1${values
      .map(value => CHARSET[value] ?? '')
      .join('')}${check.map(value => CHARSET[value] ?? '').join('')}`
    if (result.length > MAX_STRING_LENGTH) return fail('unsupported-length')
    return { ok: true, value: result }
  } finally {
    values.fill(0)
    check?.fill(0)
  }
}

/** Encode a pinned BIP-93 secret, including the 64-byte long form. */
export function encodeRecoveryCode(
  input: EncodeRecoveryCodeInput,
): RecoveryCodeResult<string> {
  let threshold: RecoveryCodeShare['threshold']
  let identifier: string
  let index: string
  let secret: Uint8Array | null = null
  try {
    const secretSnapshot = snapshotSecret(input.secret)
    if (!secretSnapshot.ok) return secretSnapshot
    secret = secretSnapshot.value
    threshold = input.threshold
    identifier = input.identifier
    index = input.index
  } catch {
    secret?.fill(0)
    return fail('bad-format')
  }
  if (secret === null) return fail('bad-format')
  let groups: number[] | null = null
  try {
    if (
      typeof threshold !== 'number' ||
      parseThreshold(`${threshold}`) !== threshold
    ) {
      return fail('invalid-threshold')
    }
    if (typeof identifier !== 'string') return fail('invalid-identifier')
    if (typeof index !== 'string') return fail('invalid-index')
    if (!validIdentifier(identifier)) return fail('invalid-identifier')
    if (!validIndex(index)) return fail('invalid-index')
    // This public API encodes raw seed bytes, which are only meaningful at the
    // secret index. Threshold shares use the internal symbol encoder in split().
    if (index !== SECRET_INDEX) return fail('invalid-index')
    groups = bytesToGroups(secret)
    return encodeGroups(threshold, identifier, index, groups)
  } finally {
    secret.fill(0)
    groups?.fill(0)
  }
}

/** Strictly decode one uniformly-cased pinned BIP-93 Codex32 string. */
export function decodeRecoveryCode(text: string): RecoveryCodeResult<RecoveryCodeShare> {
  const checksumLength =
    typeof text === 'string'
      ? checksumLengthForEncodedLength(text.length)
      : null
  if (
    typeof text !== 'string' ||
    text.length > MAX_STRING_LENGTH ||
    checksumLength === null ||
    !supportedEncodedLength(text.length) ||
    (text !== text.toLowerCase() && text !== text.toUpperCase())
  ) {
    return fail(
      checksumLength === null || !supportedEncodedLength(text.length)
        ? 'unsupported-length'
        : 'bad-format',
    )
  }
  const canonical = text.toLowerCase()
  if (!canonical.startsWith('ms1')) return fail('bad-format')
  const data = canonical.slice(3)
  if (data.length < 6 + checksumLength) return fail('bad-format')
  const values: number[] = []
  for (const character of data) {
    const value = valueOf(character)
    if (value < 0) return fail('bad-format')
    values.push(value)
  }
  if (!validChecksum(values, checksumLength)) return fail('bad-checksum')
  const threshold = parseThreshold(data[0] ?? '')
  if (threshold === null) return fail('invalid-threshold')
  const identifier = data.slice(1, 5)
  if (!validIdentifier(identifier)) return fail('invalid-identifier')
  const index = data[5] ?? ''
  if (!validIndex(index) || (threshold === 0 && index !== SECRET_INDEX)) {
    return fail('invalid-index')
  }
  const payload = values.slice(6, -checksumLength)
  if (!SUPPORTED_PAYLOAD_GROUPS.has(payload.length)) {
    return fail('unsupported-length')
  }
  let seed: Uint8Array | null = null
  if (index === SECRET_INDEX) {
    const decoded = groupsToBytes(payload)
    if (!decoded.ok) return decoded
    seed = decoded.value
  }
  return {
    ok: true,
    value: {
      threshold,
      identifier,
      index,
      payload: new Uint8Array(payload),
      seed,
    },
  }
}

/** Check the pinned regular or long Codex32 checksum framing. */
export function validateRecoveryCodeChecksum(text: string): boolean {
  if (typeof text !== 'string') return false
  const checksumLength = checksumLengthForEncodedLength(text.length)
  if (checksumLength === null) return false
  if (text !== text.toLowerCase() && text !== text.toUpperCase()) return false
  const canonical = text.toLowerCase()
  if (!canonical.startsWith('ms1')) return false
  const values: number[] = []
  for (const character of canonical.slice(3)) {
    const value = valueOf(character)
    if (value < 0) return false
    values.push(value)
  }
  return (
    values.length >= checksumLength && validChecksum(values, checksumLength)
  )
}

/**
 * Return the complete canonical GF(32) payload for a secret without creating
 * an encoded `s`-index backup string. Signup ceremonies use this to compare
 * all payload symbols, including the residual bits that byte recovery drops.
 */
export function recoveryCodeSecretPayloadSymbols(
  secretValue: Uint8Array,
): RecoveryCodeResult<Uint8Array> {
  const snapshot = snapshotSecret(secretValue)
  if (!snapshot.ok) return snapshot
  const secret = snapshot.value
  let groups: number[] | null = null
  try {
    groups = bytesToGroups(secret)
    return { ok: true, value: new Uint8Array(groups) }
  } finally {
    secret.fill(0)
    groups?.fill(0)
  }
}

// GF(32), represented in the Codex32 alphabet's five-bit values, reduced by
// x^5 + x^3 + 1. Addition is XOR.
function multiply(left: number, right: number): number {
  let a = left
  let b = right
  let result = 0
  for (let bit = 0; bit < 5; bit += 1) {
    if ((b & 1) !== 0) result ^= a
    b >>= 1
    a <<= 1
    if ((a & 0x20) !== 0) a ^= 0x29
  }
  return result & 31
}

function inverse(value: number): number {
  if (value === 0) throw new Error('zero has no inverse')
  let result = 1
  for (let exponent = 0; exponent < 30; exponent += 1) {
    result = multiply(result, value)
  }
  return result
}

function evaluate(coefficients: readonly number[], x: number): number {
  let result = 0
  for (let index = coefficients.length - 1; index >= 0; index -= 1) {
    result = multiply(result, x) ^ (coefficients[index] ?? 0)
  }
  return result
}

function interpolateAt(
  points: readonly { readonly x: number; readonly y: number }[],
  target: number,
): number {
  let output = 0
  for (let current = 0; current < points.length; current += 1) {
    const point = points[current]
    if (point === undefined) continue
    let numerator = 1
    let denominator = 1
    for (let other = 0; other < points.length; other += 1) {
      if (other === current) continue
      const otherPoint = points[other]
      if (otherPoint === undefined) continue
      numerator = multiply(numerator, target ^ otherPoint.x)
      denominator = multiply(denominator, point.x ^ otherPoint.x)
    }
    output ^= multiply(point.y, multiply(numerator, inverse(denominator)))
  }
  return output
}

/**
 * Interpolate the payload symbols at any index from decoded shares. With exactly the
 * threshold number of shares of one split this yields the share (or, at `s`, the secret)
 * that split has at that index, so it also answers whether a further share belongs to the
 * same split. The caller supplies shares of one header; indices must be distinct.
 */
export function interpolateRecoveryCodeSymbols(
  shares: readonly Pick<RecoveryCodeShare, 'index' | 'payload'>[],
  targetIndex: string,
): RecoveryCodeResult<Uint8Array> {
  if (!Array.isArray(shares) || shares.length < 2)
    return fail('wrong-share-count')
  return interpolateGf32Symbols(shares, targetIndex)
}

/** Convert interpolated secret-index payload symbols to seed bytes. */
export function recoveryCodeSymbolsToBytes(
  symbols: Uint8Array,
): RecoveryCodeResult<Uint8Array> {
  if (!(symbols instanceof Uint8Array)) return fail('bad-format')
  return groupsToBytes(Array.from(symbols))
}

/**
 * Split seed bytes with BIP-93's GF(32) threshold construction. This is not a
 * generic Shamir API: identifiers, indices, encoding, and field are Codex32.
 */
export function splitRecoveryCode(
  input: SplitRecoveryCodeInput,
): RecoveryCodeResult<readonly string[]> {
  let secret: Uint8Array | null = null
  let threshold: SplitRecoveryCodeInput['threshold']
  let identifier: string
  let indices: string[] | null
  let randomBytes: SplitRecoveryCodeInput['randomBytes']
  try {
    const secretSnapshot = snapshotSecret(input.secret)
    if (!secretSnapshot.ok) return secretSnapshot
    secret = secretSnapshot.value
    threshold = input.threshold
    identifier = input.identifier
    const indicesSnapshot = snapshotStrings(
      input.indices,
      typeof threshold === 'number' &&
        Number.isInteger(threshold) &&
        threshold >= 2 &&
        threshold <= 9
        ? threshold
        : 0,
    )
    if (!indicesSnapshot.ok) {
      secret.fill(0)
      return indicesSnapshot
    }
    indices = indicesSnapshot.value
    randomBytes = input.randomBytes
  } catch {
    secret?.fill(0)
    return fail('bad-format')
  }
  if (secret === null || indices === null) {
    secret?.fill(0)
    return fail('bad-format')
  }
  let random: Uint8Array | null = null
  let secretGroups: number[] | null = null
  let shareGroups: number[][] | null = null
  try {
    if (
      typeof threshold !== 'number' ||
      !Number.isInteger(threshold) ||
      threshold < 2 ||
      threshold > 9
    ) {
      return fail('invalid-threshold')
    }
    if (typeof identifier !== 'string') return fail('invalid-identifier')
    if (!validIdentifier(identifier)) return fail('invalid-identifier')
    const seen = new Set<string>()
    for (const index of indices) {
      if (!validIndex(index) || index === SECRET_INDEX) {
        return fail('invalid-index')
      }
      if (seen.has(index)) return fail('duplicate-share')
      seen.add(index)
    }
    secretGroups = bytesToGroups(secret)
    const randomLength = secretGroups.length * (threshold - 1)
    if (typeof randomBytes !== 'function') return fail('rng-failed')
    let suppliedRandom: Uint8Array
    try {
      suppliedRandom = randomBytes(randomLength)
      if (
        !(suppliedRandom instanceof Uint8Array) ||
        suppliedRandom.length !== randomLength
      ) {
        return fail('rng-failed')
      }
      random = new Uint8Array(suppliedRandom)
    } catch {
      return fail('rng-failed')
    }
    const secretX = valueOf(SECRET_INDEX)
    shareGroups = indices.map(
      () => new Array<number>(secretGroups?.length ?? 0),
    )
    for (let column = 0; column < secretGroups.length; column += 1) {
      const shiftedCoefficients = [secretGroups[column] ?? 0]
      for (let degree = 1; degree < threshold; degree += 1) {
        shiftedCoefficients.push(
          (random[column * (threshold - 1) + degree - 1] ?? 0) & 31,
        )
      }
      for (let share = 0; share < indices.length; share += 1) {
        const x = valueOf(indices[share] ?? '') ^ secretX
        const columns = shareGroups[share]
        if (columns !== undefined) {
          columns[column] = evaluate(shiftedCoefficients, x)
        }
      }
      shiftedCoefficients.fill(0)
    }
    const encoded: string[] = []
    for (let share = 0; share < indices.length; share += 1) {
      const groups = shareGroups[share]
      if (groups === undefined) return fail('bad-format')
      const item = encodeGroups(
        threshold,
        identifier,
        indices[share] ?? '',
        groups,
      )
      if (!item.ok) return item
      encoded.push(item.value)
    }
    return { ok: true, value: encoded }
  } finally {
    secret.fill(0)
    secretGroups?.fill(0)
    random?.fill(0)
    for (const groups of shareGroups ?? []) groups.fill(0)
  }
}

/** Recover seed bytes from exactly the threshold number of consistent shares. */
export function recoverRecoveryCodeExact(
  encodedShares: readonly string[],
): RecoveryCodeResult<RecoveredRecoveryCode> {
  const snapshot = snapshotStrings(encodedShares, 1)
  if (!snapshot.ok) return snapshot
  const snapshots = snapshot.value
  const parsed: RecoveryCodeShare[] = []
  let secretGroups: number[] | null = null
  try {
    for (const encoded of snapshots) {
      const share = decodeRecoveryCode(encoded)
      if (!share.ok) return share
      parsed.push(share.value)
    }
    const first = parsed[0]
    if (first === undefined || first.threshold === 0) {
      return fail('invalid-threshold')
    }
    if (parsed.length !== first.threshold) return fail('wrong-share-count')
    const seen = new Set<string>()
    for (const share of parsed) {
      if (share.index === SECRET_INDEX) return fail('invalid-index')
      if (seen.has(share.index)) return fail('duplicate-share')
      seen.add(share.index)
      if (
        share.threshold !== first.threshold ||
        share.identifier !== first.identifier ||
        share.payload.length !== first.payload.length
      ) {
        return fail('inconsistent-share')
      }
    }
    const groupRows = parsed.map(share => share.payload)
    secretGroups = new Array<number>(groupRows[0]?.length ?? 0)
    const target = valueOf(SECRET_INDEX)
    for (let column = 0; column < secretGroups.length; column += 1) {
      secretGroups[column] = interpolateAt(
        parsed.map((share, row) => ({
          x: valueOf(share.index),
          y: groupRows[row]?.[column] ?? 0,
        })),
        target,
      )
    }
    const recovered = groupsToBytes(secretGroups)
    if (!recovered.ok) return recovered
    return {
      ok: true,
      value: {
        secret: recovered.value,
        payloadSymbols: new Uint8Array(secretGroups),
      },
    }
  } finally {
    secretGroups?.fill(0)
    for (const share of parsed) {
      share.payload.fill(0)
      share.seed?.fill(0)
    }
  }
}

/** Backwards-compatible byte-only recovery. Prefer recoverRecoveryCodeExact. */
export function recoverRecoveryCode(
  encodedShares: readonly string[],
): RecoveryCodeResult<Uint8Array> {
  const recovered = recoverRecoveryCodeExact(encodedShares)
  if (!recovered.ok) return recovered
  const secret = new Uint8Array(recovered.value.secret)
  recovered.value.secret.fill(0)
  recovered.value.payloadSymbols.fill(0)
  return { ok: true, value: secret }
}

/**
 * Generate a random 4-character Bech32 generation ID (20 bits of entropy) for
 * a new Recovery Share split so repeated splits of the same wallet never mix.
 */
export function generateRecoveryIdentifier(
  randomBytes: (length: number) => Uint8Array,
): RecoveryCodeResult<string> {
  if (typeof randomBytes !== 'function') return fail('rng-failed')
  let owned: Uint8Array | null = null
  try {
    const supplied = randomBytes(4)
    if (
      typeof TYPED_ARRAY_LENGTH_GETTER !== 'function' ||
      typeof TYPED_ARRAY_TAG_GETTER !== 'function' ||
      Reflect.apply(TYPED_ARRAY_TAG_GETTER, supplied, []) !== 'Uint8Array' ||
      Reflect.apply(TYPED_ARRAY_LENGTH_GETTER, supplied, []) !== 4
    ) {
      return fail('rng-failed')
    }
    owned = new Uint8Array(4)
    Reflect.apply(UINT8_ARRAY_SET, owned, [supplied])
    let identifier = ''
    for (let i = 0; i < 4; i += 1) {
      identifier += CHARSET[(owned[i] ?? 0) & 31] ?? ''
    }
    return { ok: true, value: identifier }
  } catch {
    return fail('rng-failed')
  } finally {
    owned?.fill(0)
  }
}

function constantTimeEqual(left: Uint8Array, right: Uint8Array): boolean {
  let difference = left.length ^ right.length
  const length = Math.max(left.length, right.length)
  for (let index = 0; index < length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0)
  }
  return difference === 0
}

function liesOn(
  subset: readonly Pick<RecoveryCodeShare, 'index' | 'payload'>[],
  entry: Pick<RecoveryCodeShare, 'index' | 'payload'>,
): boolean {
  if (subset.includes(entry)) return true
  const expected = interpolateGf32Symbols(subset, entry.index)
  if (!expected.ok) return false
  try {
    return constantTimeEqual(expected.value, entry.payload)
  } finally {
    expected.value.fill(0)
  }
}

function snapshotPoolStrings(values: unknown): RecoveryCodeResult<string[]> {
  try {
    if (!Array.isArray(values)) return fail('bad-format')
    const length = values.length
    if (!Number.isSafeInteger(length) || length < 1 || length > MAX_POOL_INPUTS) {
      return fail('insufficient-shares')
    }
    const copied = new Array<string>(length)
    for (let index = 0; index < length; index += 1) {
      const value = values[index]
      if (typeof value !== 'string') return fail('bad-format')
      copied[index] = value
    }
    return { ok: true, value: copied }
  } catch {
    return fail('bad-format')
  }
}

interface PoolEntry {
  readonly verdictIndex: number
  readonly inputIndex: number
  readonly threshold: RecoveryCodeShare['threshold']
  readonly identifier: string
  readonly index: string
  readonly payload: Uint8Array
  readonly seed: Uint8Array | null
}

interface PoolCandidate {
  readonly secret: Uint8Array
  readonly payloadSymbols: Uint8Array
  readonly identifier: string
  readonly threshold: RecoveryCodeShare['threshold']
  readonly supportingVerdictIndices: number[]
}

/**
 * Recover a secret from a mixed pool of Recovery Codes and/or multi-generation
 * Recovery Shares.
 *
 * - Skips blank lines and tracks malformed/bad-checksum inputs cleanly.
 * - Deduplicates identical share strings.
 * - Supports a single `k=0` (`s`-index) Recovery Code directly.
 * - Groups threshold shares by `(identifier, threshold, payload.length)` and
 *   never mixes shares across different groups.
 * - For groups with more shares than `threshold`, searches bounded
 *   `threshold`-sized subsets (capped by `maxCombinationsPerGroup`, default 128)
 *   and verifies either `validateSecret(secret)` (when provided) or polynomial
 *   consistency across remaining shares in the group.
 * - If multiple complete groups recover the exact same secret bytes, succeeds;
 *   if two valid groups recover different secrets, fails closed with
 *   `'conflicting-wallets'`.
 * - Zeroizes all intermediate buffers in `finally`.
 */
export function recoverRecoveryCodeFromPool(
  encodedShares: readonly string[],
  options?: RecoverRecoveryCodePoolOptions,
): RecoveryCodeResult<RecoveredRecoveryCodePool> {
  const snapshot = snapshotPoolStrings(encodedShares)
  if (!snapshot.ok) return snapshot
  const snapshots = snapshot.value

  const validateSecret =
    typeof options?.validateSecret === 'function'
      ? options.validateSecret
      : undefined
  const rawMaxCombinations = options?.maxCombinationsPerGroup
  const maxCombinations =
    typeof rawMaxCombinations === 'number' &&
    Number.isSafeInteger(rawMaxCombinations) &&
    rawMaxCombinations >= 1
      ? Math.min(rawMaxCombinations, MAX_COMBINATIONS_CAP)
      : DEFAULT_MAX_COMBINATIONS_PER_GROUP

  const verdicts: {
    inputIndex: number
    status: PoolShareStatus
    identifier?: string
    threshold?: RecoveryCodeShare['threshold']
    index?: string
    errorCode?: RecoveryCodeErrorCode
  }[] = []
  const allEntries: PoolEntry[] = []
  const singleCodes: PoolEntry[] = []
  const groups = new Map<string, PoolEntry[]>()
  const seenByGroupIndex = new Map<string, PoolEntry[]>()
  const winners: PoolCandidate[] = []
  let transferred = false
  let firstErrorCode: RecoveryCodeErrorCode | null = null
  let reachedQuorum = false

  const checkSecret = (secret: Uint8Array): boolean => {
    if (!validateSecret) return true
    try {
      return validateSecret(secret) === true
    } catch {
      return false
    }
  }

  const recordCandidate = (candidate: PoolCandidate): boolean => {
    const existing = winners[0]
    if (existing === undefined) {
      winners.push(candidate)
      return true
    }
    if (constantTimeEqual(existing.secret, candidate.secret)) {
      for (const idx of candidate.supportingVerdictIndices) {
        if (!existing.supportingVerdictIndices.includes(idx)) {
          existing.supportingVerdictIndices.push(idx)
        }
      }
      candidate.secret.fill(0)
      candidate.payloadSymbols.fill(0)
      return true
    }
    candidate.secret.fill(0)
    candidate.payloadSymbols.fill(0)
    return false
  }

  try {
    for (let inputIndex = 0; inputIndex < snapshots.length; inputIndex += 1) {
      const trimmed = (snapshots[inputIndex] ?? '').trim()
      if (trimmed.length === 0) continue

      const decoded = decodeRecoveryCode(trimmed)
      if (!decoded.ok) {
        verdicts.push({
          inputIndex,
          status: 'invalid',
          errorCode: decoded.error.code,
        })
        if (firstErrorCode === null) firstErrorCode = decoded.error.code
        continue
      }

      const share = decoded.value
      if (share.threshold === 0) {
        if (share.index !== SECRET_INDEX || share.seed === null) {
          share.payload.fill(0)
          share.seed?.fill(0)
          verdicts.push({
            inputIndex,
            status: 'invalid',
            identifier: share.identifier,
            threshold: share.threshold,
            index: share.index,
            errorCode: 'invalid-index',
          })
          if (firstErrorCode === null) firstErrorCode = 'invalid-index'
          continue
        }
        const isDup = singleCodes.some(
          other =>
            other.identifier === share.identifier &&
            constantTimeEqual(other.payload, share.payload),
        )
        if (isDup) {
          share.payload.fill(0)
          share.seed.fill(0)
          verdicts.push({
            inputIndex,
            status: 'duplicate',
            identifier: share.identifier,
            threshold: 0,
            index: share.index,
          })
          continue
        }
        const verdictIndex = verdicts.length
        verdicts.push({
          inputIndex,
          status: 'unused',
          identifier: share.identifier,
          threshold: 0,
          index: share.index,
        })
        const entry: PoolEntry = {
          verdictIndex,
          inputIndex,
          threshold: 0,
          identifier: share.identifier,
          index: share.index,
          payload: share.payload,
          seed: share.seed,
        }
        allEntries.push(entry)
        singleCodes.push(entry)
        continue
      }

      if (share.index === SECRET_INDEX) {
        share.payload.fill(0)
        share.seed?.fill(0)
        verdicts.push({
          inputIndex,
          status: 'invalid',
          identifier: share.identifier,
          threshold: share.threshold,
          index: share.index,
          errorCode: 'invalid-index',
        })
        if (firstErrorCode === null) firstErrorCode = 'invalid-index'
        continue
      }

      const groupKey = `${share.identifier}/${share.threshold}/${share.payload.length}`
      const indexKey = `${groupKey}/${share.index}`
      const sameIndex = seenByGroupIndex.get(indexKey) ?? []
      if (sameIndex.some(other => constantTimeEqual(other.payload, share.payload))) {
        share.payload.fill(0)
        share.seed?.fill(0)
        verdicts.push({
          inputIndex,
          status: 'duplicate',
          identifier: share.identifier,
          threshold: share.threshold,
          index: share.index,
        })
        continue
      }

      const verdictIndex = verdicts.length
      verdicts.push({
        inputIndex,
        status: 'unused',
        identifier: share.identifier,
        threshold: share.threshold,
        index: share.index,
      })
      const entry: PoolEntry = {
        verdictIndex,
        inputIndex,
        threshold: share.threshold,
        identifier: share.identifier,
        index: share.index,
        payload: share.payload,
        seed: share.seed,
      }
      sameIndex.push(entry)
      seenByGroupIndex.set(indexKey, sameIndex)
      allEntries.push(entry)
      const members = groups.get(groupKey) ?? []
      members.push(entry)
      groups.set(groupKey, members)
    }

    if (verdicts.length === 0) return fail('insufficient-shares')

    // 1. Evaluate any single k=0 Recovery Codes.
    for (const entry of singleCodes) {
      reachedQuorum = true
      if (entry.seed === null) continue
      const secretCopy = new Uint8Array(entry.seed)
      if (!checkSecret(secretCopy)) {
        secretCopy.fill(0)
        continue
      }
      const payloadCopy = new Uint8Array(entry.payload)
      const ok = recordCandidate({
        secret: secretCopy,
        payloadSymbols: payloadCopy,
        identifier: entry.identifier,
        threshold: 0,
        supportingVerdictIndices: [entry.verdictIndex],
      })
      if (!ok) return fail('conflicting-wallets')
    }

    // 2. Evaluate threshold groups (largest first; ties preserve input order).
    const orderedGroups = [...groups.values()].sort(
      (a, b) => b.length - a.length,
    )
    for (const members of orderedGroups) {
      const first = members[0]
      if (first === undefined) continue
      const threshold = first.threshold
      if (threshold < 2) continue
      const distinctIndices = new Set(members.map(member => member.index)).size
      if (distinctIndices < threshold) continue

      reachedQuorum = true

      if (members.length === threshold) {
        const symbols = interpolateGf32Symbols(members, SECRET_INDEX)
        if (!symbols.ok) continue
        const bytes = groupsToBytes(Array.from(symbols.value))
        if (!bytes.ok) {
          symbols.value.fill(0)
          continue
        }
        if (!checkSecret(bytes.value)) {
          symbols.value.fill(0)
          bytes.value.fill(0)
          continue
        }
        const ok = recordCandidate({
          secret: bytes.value,
          payloadSymbols: symbols.value,
          identifier: first.identifier,
          threshold,
          supportingVerdictIndices: members.map(member => member.verdictIndex),
        })
        if (!ok) return fail('conflicting-wallets')
        continue
      }

      // Bounded subset search when members.length > threshold.
      const supporters: Set<PoolEntry>[] = []
      const picks = Array.from({ length: threshold }, (_, i) => i)
      let combinationsTried = 0
      for (;;) {
        if (combinationsTried >= maxCombinations) break
        const subset = picks.map(pick => members[pick]!)
        const uniqueInSubset = new Set(subset.map(entry => entry.index)).size
        if (
          uniqueInSubset === threshold &&
          !supporters.some(set => subset.every(entry => set.has(entry)))
        ) {
          combinationsTried += 1
          const symbols = interpolateGf32Symbols(subset, SECRET_INDEX)
          if (symbols.ok) {
            const bytes = groupsToBytes(Array.from(symbols.value))
            if (!bytes.ok) {
              symbols.value.fill(0)
            } else if (validateSecret) {
              if (checkSecret(bytes.value)) {
                const supporting = members.filter(entry => liesOn(subset, entry))
                supporters.push(new Set(supporting))
                const ok = recordCandidate({
                  secret: bytes.value,
                  payloadSymbols: symbols.value,
                  identifier: first.identifier,
                  threshold,
                  supportingVerdictIndices: supporting.map(
                    entry => entry.verdictIndex,
                  ),
                })
                if (!ok) return fail('conflicting-wallets')
              } else {
                symbols.value.fill(0)
                bytes.value.fill(0)
              }
            } else {
              // Without validateSecret, require polynomial consistency against
              // at least one additional share in the group.
              const supporting = members.filter(entry => liesOn(subset, entry))
              if (supporting.length > threshold) {
                supporters.push(new Set(supporting))
                const ok = recordCandidate({
                  secret: bytes.value,
                  payloadSymbols: symbols.value,
                  identifier: first.identifier,
                  threshold,
                  supportingVerdictIndices: supporting.map(
                    entry => entry.verdictIndex,
                  ),
                })
                if (!ok) return fail('conflicting-wallets')
              } else {
                symbols.value.fill(0)
                bytes.value.fill(0)
              }
            }
          }
        }
        let slot = threshold - 1
        while (slot >= 0 && picks[slot] === members.length - threshold + slot) {
          slot -= 1
        }
        if (slot < 0) break
        picks[slot] = (picks[slot] ?? 0) + 1
        for (let next = slot + 1; next < threshold; next += 1) {
          picks[next] = (picks[next - 1] ?? 0) + 1
        }
      }
    }

    const winner = winners[0]
    if (winner === undefined) {
      if (reachedQuorum) return fail('inconsistent-share')
      if (firstErrorCode !== null) return fail(firstErrorCode)
      if (
        verdicts.some(verdict => verdict.status === 'duplicate') &&
        groups.size <= 1
      ) {
        return fail('duplicate-share')
      }
      if (groups.size > 1) return fail('inconsistent-share')
      return fail('insufficient-shares')
    }

    for (const verdictIndex of winner.supportingVerdictIndices) {
      const verdict = verdicts[verdictIndex]
      if (verdict !== undefined) verdict.status = 'supports'
    }

    const frozenVerdicts: PoolShareVerdict[] = verdicts.map(verdict => {
      const out: {
        inputIndex: number
        status: PoolShareStatus
        identifier?: string
        threshold?: RecoveryCodeShare['threshold']
        index?: string
        errorCode?: RecoveryCodeErrorCode
      } = {
        inputIndex: verdict.inputIndex,
        status: verdict.status,
      }
      if (verdict.identifier !== undefined) out.identifier = verdict.identifier
      if (verdict.threshold !== undefined) out.threshold = verdict.threshold
      if (verdict.index !== undefined) out.index = verdict.index
      if (verdict.errorCode !== undefined) out.errorCode = verdict.errorCode
      return Object.freeze(out)
    })

    const usedCount = frozenVerdicts.filter(v => v.status === 'supports').length
    const ignoredCount = frozenVerdicts.length - usedCount

    const result: RecoveredRecoveryCodePool = {
      secret: winner.secret,
      payloadSymbols: winner.payloadSymbols,
      identifier: winner.identifier,
      threshold: winner.threshold,
      usedCount,
      ignoredCount,
      shares: Object.freeze(frozenVerdicts),
    }
    transferred = true
    return { ok: true, value: result }
  } finally {
    for (const entry of allEntries) {
      entry.payload.fill(0)
      entry.seed?.fill(0)
    }
    if (!transferred) {
      for (const candidate of winners) {
        candidate.secret.fill(0)
        candidate.payloadSymbols.fill(0)
      }
    }
  }
}
