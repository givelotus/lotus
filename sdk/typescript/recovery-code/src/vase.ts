import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'
import {
  GF32_ALPHABET,
  validateMasterPayload,
  type RecoveryCodeErrorCode,
} from './gf32-recovery-shares.js'
import {
  decodeRecoveryCode,
  encodeRecoveryCode,
  generateRecoveryIdentifier,
  recoverRecoveryCodeFromPool,
  splitRecoveryCode,
  validateRecoveryCodeChecksum,
  type RecoveryCodeShare,
} from './recovery-code.js'

export const VASE_RECOVERY_IDENTIFIER = 'vase'
export const VASE_MAX_POOL_TOKENS = 64
export const VASE_MAX_TOKEN_LENGTH = 180
export const VASE_CHECKPOINT_PATTERN = /^[0-9a-f]{64}$/

const SHARE_INDICES = Array.from(GF32_ALPHABET).filter(index => index !== 's')
const VASE_SEED_BYTES = 32
const VASE_PAYLOAD_BYTES = 64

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

export interface VaseRecoverySharePreset {
  readonly threshold: 2 | 3 | 5 | 6
  readonly count: number
  readonly label: string
}

export const VASE_RECOVERY_SHARE_PRESETS: readonly VaseRecoverySharePreset[] =
  Object.freeze([
    Object.freeze({ threshold: 2, count: 3, label: '2 of 3' }),
    Object.freeze({ threshold: 3, count: 5, label: '3 of 5' }),
    Object.freeze({ threshold: 5, count: 7, label: '5 of 7' }),
    Object.freeze({ threshold: 6, count: 10, label: '6 of 10' }),
  ])

/** Alias matching `vase-web/src/recovery-code.js`. */
export const RECOVERY_SHARE_PRESETS = VASE_RECOVERY_SHARE_PRESETS

export function nextRecoverySharePresetIndex(currentIndex: number): number {
  const index = Number.isInteger(currentIndex) ? currentIndex : 0
  const len = VASE_RECOVERY_SHARE_PRESETS.length
  return (((index + 1) % len) + len) % len
}

export type VaseRecoveryErrorCode =
  | RecoveryCodeErrorCode
  | 'invalid-seed'
  | 'invalid-checkpoint'
  | 'wrong-network'
  | 'too-many-tokens'

export interface VaseRecoveryError {
  readonly code: VaseRecoveryErrorCode
}

export type VaseRecoveryResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: VaseRecoveryError }

export interface ParsedVaseRecoveryPayload {
  readonly seed: Uint8Array
  readonly checkpoint: string
}

export interface EncodeVaseRecoverySharesInput {
  readonly seed: Uint8Array
  readonly checkpoint: string
  readonly threshold: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9
  readonly count: number
  readonly randomBytes: (length: number) => Uint8Array
  /** Optional explicit 4-char Bech32 identifier; defaults to a fresh random generation ID. */
  readonly identifier?: string
}

export interface DecodeVaseRecoveryOptions {
  /**
   * Optional 64-hex network checkpoint to enforce. When omitted (e.g. cross-wallet
   * import into Rapture), extracts `{ seed, checkpoint }` directly from a valid
   * `ms10vases...` code or 64-byte Vase threshold share set.
   */
  readonly expectedCheckpoint?: string
}

export interface DecodedVaseRecovery {
  readonly seed: Uint8Array
  readonly checkpoint: string
  readonly threshold: RecoveryCodeShare['threshold']
  readonly identifier: string
  readonly usedCount: number
}

export interface VaseRecoveryInspection {
  readonly state: 'empty' | 'valid' | 'incomplete' | 'invalid'
  readonly kind: 'code' | 'shares' | null
  readonly threshold: number | null
  readonly entered: number
  readonly identifier: string | null
  readonly message: string
}

function fail<T>(code: VaseRecoveryErrorCode): VaseRecoveryResult<T> {
  return { ok: false, error: { code } }
}

function snapshotExactUint8Array(
  value: unknown,
  expectedLength: number,
): Uint8Array | null {
  try {
    if (
      typeof TYPED_ARRAY_LENGTH_GETTER !== 'function' ||
      typeof TYPED_ARRAY_TAG_GETTER !== 'function' ||
      Reflect.apply(TYPED_ARRAY_TAG_GETTER, value, []) !== 'Uint8Array'
    ) {
      return null
    }
    const length = Reflect.apply(TYPED_ARRAY_LENGTH_GETTER, value, [])
    if (length !== expectedLength) return null
    const copied = new Uint8Array(length)
    Reflect.apply(UINT8_ARRAY_SET, copied, [value])
    return copied
  } catch {
    return null
  }
}

function constantTimeEqualBytes(left: Uint8Array, right: Uint8Array): boolean {
  let diff = left.length ^ right.length
  const len = Math.max(left.length, right.length)
  for (let i = 0; i < len; i += 1) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0)
  }
  return diff === 0
}

function isFrankMasterPayload(payload: Uint8Array): boolean {
  const checked = validateMasterPayload(payload)
  if (!checked.ok) return false
  checked.value.fill(0)
  return true
}

/**
 * Return `true` iff `text` is a checksum-valid single (`k = 0`, `s`-index)
 * 64-byte Vase `ms10vases...` Recovery Code. Zeroizes temporary decoded bytes.
 */
export function isVaseRecoveryCode(text: string): boolean {
  if (typeof text !== 'string') return false
  const trimmed = text.trim()
  if (trimmed.length !== 127 || !/^ms10vases/i.test(trimmed)) return false
  const decoded = decodeRecoveryCode(trimmed)
  if (!decoded.ok) return false
  const { threshold, identifier, index, payload, seed } = decoded.value
  try {
    return (
      threshold === 0 &&
      identifier === VASE_RECOVERY_IDENTIFIER &&
      index === 's' &&
      seed !== null &&
      seed.length === VASE_PAYLOAD_BYTES
    )
  } finally {
    payload.fill(0)
    seed?.fill(0)
  }
}

/** Construct Vase's 64-byte `seed32 || checkpoint32` recovery payload. */
export function createVaseRecoveryPayload(
  seed: Uint8Array,
  checkpoint: string,
): VaseRecoveryResult<Uint8Array> {
  const ownedSeed = snapshotExactUint8Array(seed, VASE_SEED_BYTES)
  if (ownedSeed === null) return fail('invalid-seed')
  if (
    typeof checkpoint !== 'string' ||
    !VASE_CHECKPOINT_PATTERN.test(checkpoint)
  ) {
    ownedSeed.fill(0)
    return fail('invalid-checkpoint')
  }
  const checkpointBytes = hexToBytes(checkpoint)
  try {
    const payload = new Uint8Array(VASE_PAYLOAD_BYTES)
    payload.set(ownedSeed, 0)
    payload.set(checkpointBytes, VASE_SEED_BYTES)
    return { ok: true, value: payload }
  } finally {
    ownedSeed.fill(0)
    checkpointBytes.fill(0)
  }
}

/** Parse a 64-byte Vase payload into an owned 32-byte `seed` and 64-hex `checkpoint`. */
export function parseVaseRecoveryPayload(
  payload: Uint8Array,
  expectedCheckpoint?: string,
): VaseRecoveryResult<ParsedVaseRecoveryPayload> {
  const owned = snapshotExactUint8Array(payload, VASE_PAYLOAD_BYTES)
  if (owned === null) return fail('unsupported-length')
  try {
    if (expectedCheckpoint !== undefined) {
      if (
        typeof expectedCheckpoint !== 'string' ||
        !VASE_CHECKPOINT_PATTERN.test(expectedCheckpoint)
      ) {
        return fail('invalid-checkpoint')
      }
      const expectedBytes = hexToBytes(expectedCheckpoint)
      const matches = constantTimeEqualBytes(
        owned.subarray(VASE_SEED_BYTES),
        expectedBytes,
      )
      expectedBytes.fill(0)
      if (!matches) return fail('wrong-network')
    }
    const checkpoint = bytesToHex(owned.subarray(VASE_SEED_BYTES))
    const seed = owned.slice(0, VASE_SEED_BYTES)
    return { ok: true, value: { seed, checkpoint } }
  } finally {
    owned.fill(0)
  }
}

/** Encode a single threshold-0 `ms10vases...` Vase Recovery Code. */
export function encodeVaseRecoveryCode(
  seed: Uint8Array,
  checkpoint: string,
): VaseRecoveryResult<string> {
  const payload = createVaseRecoveryPayload(seed, checkpoint)
  if (!payload.ok) return payload
  try {
    return encodeRecoveryCode({
      threshold: 0,
      identifier: VASE_RECOVERY_IDENTIFIER,
      index: 's',
      secret: payload.value,
    })
  } finally {
    payload.value.fill(0)
  }
}

/** Encode threshold Vase Recovery Shares (`k = 2..9`) of the 64-byte network-bound seed. */
export function encodeVaseRecoveryShares(
  input: EncodeVaseRecoverySharesInput,
): VaseRecoveryResult<readonly string[]> {
  let seed: Uint8Array
  let checkpoint: string
  let threshold: EncodeVaseRecoverySharesInput['threshold']
  let count: number
  let randomBytes: (length: number) => Uint8Array
  let explicitIdentifier: string | undefined
  try {
    seed = input.seed
    checkpoint = input.checkpoint
    threshold = input.threshold
    count = input.count
    randomBytes = input.randomBytes
    explicitIdentifier = input.identifier
  } catch {
    return fail('bad-format')
  }
  if (
    typeof threshold !== 'number' ||
    !Number.isInteger(threshold) ||
    threshold < 2 ||
    threshold > 9 ||
    typeof count !== 'number' ||
    !Number.isInteger(count) ||
    count < threshold ||
    count > SHARE_INDICES.length
  ) {
    return fail('invalid-threshold')
  }
  if (typeof randomBytes !== 'function') return fail('rng-failed')

  const payload = createVaseRecoveryPayload(seed, checkpoint)
  if (!payload.ok) return payload

  try {
    let identifier = explicitIdentifier
    if (identifier === undefined) {
      const generated = generateRecoveryIdentifier(randomBytes)
      if (!generated.ok) return generated
      identifier = generated.value
    }
    return splitRecoveryCode({
      threshold,
      identifier,
      indices: SHARE_INDICES.slice(0, count),
      secret: payload.value,
      randomBytes,
    })
  } finally {
    payload.value.fill(0)
  }
}

/**
 * Decode a single `ms10vases...` Vase Recovery Code or a whitespace-separated
 * pool of Vase Recovery Shares (including mixed generations, legacy `'vase'`
 * identifier splits, or extra shares). Fails closed on conflicting wallets.
 */
export function decodeVaseRecoveryInput(
  text: string,
  options?: DecodeVaseRecoveryOptions,
): VaseRecoveryResult<DecodedVaseRecovery> {
  if (
    typeof text !== 'string' ||
    text.length > VASE_MAX_POOL_TOKENS * (VASE_MAX_TOKEN_LENGTH + 1)
  ) {
    return fail('bad-format')
  }
  const expectedCheckpoint = options?.expectedCheckpoint
  let expectedBytes: Uint8Array | null = null
  if (expectedCheckpoint !== undefined) {
    if (
      typeof expectedCheckpoint !== 'string' ||
      !VASE_CHECKPOINT_PATTERN.test(expectedCheckpoint)
    ) {
      return fail('invalid-checkpoint')
    }
    expectedBytes = hexToBytes(expectedCheckpoint)
  }

  try {
    const tokens = text.trim().split(/\s+/).filter(Boolean)
    if (tokens.length === 0) return fail('insufficient-shares')
    if (
      tokens.length > VASE_MAX_POOL_TOKENS ||
      tokens.some(token => token.length > VASE_MAX_TOKEN_LENGTH)
    ) {
      return fail('too-many-tokens')
    }

    // Without an expectedCheckpoint, single k=0 codes must carry the 'vase' identifier
    // (`ms10vases...`) rather than an unrelated BIP-93 `ms10...` identifier.
    if (expectedBytes === null) {
      for (const token of tokens) {
        if (/^ms10/i.test(token) && !/^ms10vases/i.test(token)) {
          const probe = decodeRecoveryCode(token)
          if (probe.ok) {
            const badId = probe.value.identifier !== VASE_RECOVERY_IDENTIFIER
            probe.value.payload.fill(0)
            probe.value.seed?.fill(0)
            if (badId) return fail('invalid-identifier')
          }
        }
      }
    }

    let wrongNetwork = false
    const recovered = recoverRecoveryCodeFromPool(tokens, {
      validateSecret(secret) {
        if (!(secret instanceof Uint8Array) || secret.length !== VASE_PAYLOAD_BYTES) {
          return false
        }
        if (expectedBytes !== null) {
          if (
            !constantTimeEqualBytes(
              secret.subarray(VASE_SEED_BYTES),
              expectedBytes,
            )
          ) {
            wrongNetwork = true
            return false
          }
          return true
        }
        // In checkpoint-less cross-wallet import mode, reject frozen Frank master payloads
        // so `R || SHA-256("frank/master-validation/v1" || 0x00 || R)` shares are not
        // misinterpreted as `seed || checkpoint`.
        if (isFrankMasterPayload(secret)) return false
        return true
      },
    })

    if (!recovered.ok) {
      if (recovered.error.code === 'conflicting-wallets') {
        return fail('conflicting-wallets')
      }
      if (wrongNetwork) return fail('wrong-network')
      return fail(recovered.error.code)
    }

    const {
      secret,
      payloadSymbols,
      threshold,
      identifier,
      usedCount,
    } = recovered.value
    try {
      if (threshold === 0 && identifier !== VASE_RECOVERY_IDENTIFIER) {
        return fail('invalid-identifier')
      }
      const parsed = parseVaseRecoveryPayload(secret, expectedCheckpoint)
      if (!parsed.ok) return parsed
      return {
        ok: true,
        value: {
          seed: parsed.value.seed,
          checkpoint: parsed.value.checkpoint,
          threshold,
          identifier,
          usedCount,
        },
      }
    } finally {
      secret.fill(0)
      payloadSymbols.fill(0)
    }
  } finally {
    expectedBytes?.fill(0)
  }
}

/**
 * Incrementally inspect a Vase Recovery Code (`k = 0`) or threshold Recovery
 * Shares (`k = 2..9`) for live checksum validation and threshold auto-detection.
 * Never retains decoded secret bytes.
 */
export function inspectVaseRecoveryInput(
  text: string,
  checkpoint = '',
): VaseRecoveryInspection {
  if (typeof text !== 'string') {
    return {
      state: 'empty',
      kind: null,
      threshold: null,
      entered: 0,
      identifier: null,
      message: '',
    }
  }
  const trimmed = text.trim()
  if (!trimmed) {
    return {
      state: 'empty',
      kind: null,
      threshold: null,
      entered: 0,
      identifier: null,
      message: '',
    }
  }
  if (text.length > VASE_MAX_POOL_TOKENS * (VASE_MAX_TOKEN_LENGTH + 1)) {
    return {
      state: 'invalid',
      kind: null,
      threshold: null,
      entered: 0,
      identifier: null,
      message: `Enter a valid Recovery Code or up to ${VASE_MAX_POOL_TOKENS} Recovery Shares.`,
    }
  }
  const tokens = trimmed.split(/\s+/).filter(Boolean)
  if (
    tokens.length > VASE_MAX_POOL_TOKENS ||
    tokens.some(token => token.length > VASE_MAX_TOKEN_LENGTH)
  ) {
    return {
      state: 'invalid',
      kind: null,
      threshold: null,
      entered: tokens.length,
      identifier: null,
      message: `Enter a valid Recovery Code or up to ${VASE_MAX_POOL_TOKENS} Recovery Shares.`,
    }
  }

  const checkNetwork =
    typeof checkpoint === 'string' && VASE_CHECKPOINT_PATTERN.test(checkpoint)
  const expectedBytes = checkNetwork ? hexToBytes(checkpoint) : null

  try {
    let wrongNetwork = false
    const poolResult = recoverRecoveryCodeFromPool(tokens, {
      validateSecret(secret) {
        if (
          !(secret instanceof Uint8Array) ||
          secret.length !== VASE_PAYLOAD_BYTES
        ) {
          return false
        }
        if (
          expectedBytes !== null &&
          !constantTimeEqualBytes(
            secret.subarray(VASE_SEED_BYTES),
            expectedBytes,
          )
        ) {
          wrongNetwork = true
          return false
        }
        return true
      },
    })
    if (poolResult.ok) {
      const {
        secret,
        payloadSymbols,
        threshold,
        identifier: groupId,
        usedCount,
      } = poolResult.value
      secret.fill(0)
      payloadSymbols.fill(0)
      if (threshold === 0) {
        return {
          state: 'valid',
          kind: 'code',
          threshold: 0,
          entered: usedCount,
          identifier: groupId,
          message: 'Valid Recovery Code',
        }
      }
      return {
        state: 'valid',
        kind: 'shares',
        threshold,
        entered: usedCount,
        identifier: groupId,
        message: `${usedCount} of ${threshold} Recovery Shares ready (ID ${groupId})`,
      }
    }
    if (poolResult.error.code === 'conflicting-wallets') {
      return {
        state: 'invalid',
        kind: 'shares',
        threshold: null,
        entered: tokens.length,
        identifier: null,
        message: 'Conflicting recovery shares from different wallets.',
      }
    }
    if (wrongNetwork) {
      return {
        state: 'invalid',
        kind: tokens.length === 1 ? 'code' : 'shares',
        threshold: null,
        entered: tokens.length,
        identifier: null,
        message: 'This code belongs to a different Lotus test network.',
      }
    }

    if (tokens.length === 1) {
      const token = tokens[0]!
      if (!validateRecoveryCodeChecksum(token)) {
        return {
          state: 'invalid',
          kind: null,
          threshold: null,
          entered: 1,
          identifier: null,
          message: 'Invalid Recovery Code checksum.',
        }
      }
      const decoded = decodeRecoveryCode(token)
      if (!decoded.ok) {
        return {
          state: 'invalid',
          kind: null,
          threshold: null,
          entered: 1,
          identifier: null,
          message: 'Invalid Recovery Code format.',
        }
      }
      const {
        threshold,
        identifier: groupId,
        index,
        seed,
        payload,
      } = decoded.value
      try {
        if (threshold >= 2 && threshold <= 9 && index !== 's') {
          return {
            state: 'incomplete',
            kind: 'shares',
            threshold,
            entered: 1,
            identifier: groupId,
            message: `1 of ${threshold} Recovery Shares entered (ID ${groupId})`,
          }
        }
        return {
          state: 'invalid',
          kind: null,
          threshold,
          entered: 1,
          identifier: groupId,
          message: 'Invalid Recovery Code format.',
        }
      } finally {
        seed?.fill(0)
        payload.fill(0)
      }
    }

    for (let i = 0; i < tokens.length; i += 1) {
      if (!validateRecoveryCodeChecksum(tokens[i]!)) {
        return {
          state: 'invalid',
          kind: 'shares',
          threshold: null,
          entered: tokens.length,
          identifier: null,
          message: `Share ${i + 1} has an invalid checksum.`,
        }
      }
    }

    const parsed: {
      threshold: RecoveryCodeShare['threshold']
      identifier: string
      index: string
      payloadLength: number
    }[] = []
    for (let i = 0; i < tokens.length; i += 1) {
      const decoded = decodeRecoveryCode(tokens[i]!)
      if (!decoded.ok) {
        return {
          state: 'invalid',
          kind: 'shares',
          threshold: null,
          entered: tokens.length,
          identifier: null,
          message: `Share ${i + 1} has an invalid format.`,
        }
      }
      const {
        threshold,
        identifier: groupId,
        index,
        seed,
        payload,
      } = decoded.value
      parsed.push({
        threshold,
        identifier: groupId,
        index,
        payloadLength: payload.length,
      })
      seed?.fill(0)
      payload.fill(0)
    }

    const first = parsed[0]!
    if (first.threshold < 2 || first.threshold > 9) {
      return {
        state: 'invalid',
        kind: 'shares',
        threshold: first.threshold,
        entered: tokens.length,
        identifier: first.identifier,
        message: 'Invalid Recovery Share threshold.',
      }
    }

    const seenIndices = new Set<string>()
    for (const share of parsed) {
      if (
        share.threshold !== first.threshold ||
        share.identifier !== first.identifier ||
        share.payloadLength !== first.payloadLength
      ) {
        return {
          state: 'invalid',
          kind: 'shares',
          threshold: first.threshold,
          entered: tokens.length,
          identifier: first.identifier,
          message: `Mismatched share ID "${share.identifier}" (expected ID ${first.identifier}).`,
        }
      }
      if (share.index === 's') {
        return {
          state: 'invalid',
          kind: 'shares',
          threshold: first.threshold,
          entered: tokens.length,
          identifier: first.identifier,
          message: 'Unexpected secret share index "s".',
        }
      }
      if (seenIndices.has(share.index)) {
        return {
          state: 'invalid',
          kind: 'shares',
          threshold: first.threshold,
          entered: tokens.length,
          identifier: first.identifier,
          message: `Duplicate share index "${share.index}".`,
        }
      }
      seenIndices.add(share.index)
    }

    if (tokens.length < first.threshold) {
      return {
        state: 'incomplete',
        kind: 'shares',
        threshold: first.threshold,
        entered: tokens.length,
        identifier: first.identifier,
        message: `${tokens.length} of ${first.threshold} Recovery Shares entered (ID ${first.identifier})`,
      }
    }

    return {
      state: 'invalid',
      kind: 'shares',
      threshold: first.threshold,
      entered: tokens.length,
      identifier: first.identifier,
      message: 'Shares do not match or cannot be combined.',
    }
  } finally {
    expectedBytes?.fill(0)
  }
}

/**
 * Constant-time check that a pasted Vase Recovery Code or Recovery Shares
 * recover `expectedSeed` for `checkpoint`.
 */
export function verifyVaseRecoveryMatchesSeed(
  text: string,
  checkpoint: string,
  expectedSeed: Uint8Array,
): boolean {
  const ownedExpected = snapshotExactUint8Array(expectedSeed, VASE_SEED_BYTES)
  if (ownedExpected === null) return false
  let recoveredSeed: Uint8Array | undefined
  try {
    const decoded = decodeVaseRecoveryInput(text, {
      expectedCheckpoint: checkpoint,
    })
    if (!decoded.ok) return false
    recoveredSeed = decoded.value.seed
    return constantTimeEqualBytes(recoveredSeed, ownedExpected)
  } catch {
    return false
  } finally {
    ownedExpected.fill(0)
    recoveredSeed?.fill(0)
  }
}
