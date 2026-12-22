import {
  codex32SecretPayloadSymbols,
  codex32SymbolsToBytes,
  decodeCodex32,
  encodeCodex32,
  interpolateCodex32Symbols,
  recoverCodex32,
  recoverCodex32Exact,
  splitCodex32,
  validateCodex32Checksum,
  type Codex32Share,
  type EncodeCodex32Input,
  type RecoveredCodex32,
  type SplitCodex32Input,
} from './bip93-codex32.js'
import {
  GF32_ALPHABET,
  interpolateGf32Symbols,
  type Codex32Result,
  type RecoveryCodeError,
  type RecoveryCodeErrorCode,
  type RecoveryCodeResult,
} from './gf32-recovery-shares.js'

export type { RecoveryCodeError, RecoveryCodeErrorCode, RecoveryCodeResult }

export type RecoveryCodeShare = Codex32Share
export type EncodeRecoveryCodeInput = EncodeCodex32Input
export type SplitRecoveryCodeInput = SplitCodex32Input
export type RecoveredRecoveryCode = RecoveredCodex32

export const encodeRecoveryCode = encodeCodex32
export const decodeRecoveryCode = decodeCodex32
export const validateRecoveryCodeChecksum = validateCodex32Checksum
export const recoveryCodeSecretPayloadSymbols = codex32SecretPayloadSymbols
export const interpolateRecoveryCodeSymbols = interpolateCodex32Symbols
export const recoveryCodeSymbolsToBytes = codex32SymbolsToBytes
export const splitRecoveryCode = splitCodex32
export const recoverRecoveryCodeExact = recoverCodex32Exact
export const recoverRecoveryCode = recoverCodex32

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

const CHARSET = GF32_ALPHABET
const SECRET_INDEX = 's'
const DEFAULT_MAX_COMBINATIONS_PER_GROUP = 128
const MAX_COMBINATIONS_CAP = 5_000
const MAX_POOL_INPUTS = 128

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

function fail<T>(code: RecoveryCodeErrorCode): RecoveryCodeResult<T> {
  return { ok: false, error: { code } }
}

/**
 * Generate a random 4-character Bech32 generation ID (20 bits of entropy) for
 * a new Recovery Share split so repeated splits of the same wallet never mix.
 */
export function generateRecoveryIdentifier(
  randomBytes: (length: number) => Uint8Array,
): Codex32Result<string> {
  if (typeof randomBytes !== 'function') {
    return { ok: false, error: { code: 'rng-failed' } }
  }
  let owned: Uint8Array | null = null
  try {
    const supplied = randomBytes(4)
    if (
      typeof TYPED_ARRAY_LENGTH_GETTER !== 'function' ||
      typeof TYPED_ARRAY_TAG_GETTER !== 'function' ||
      Reflect.apply(TYPED_ARRAY_TAG_GETTER, supplied, []) !== 'Uint8Array' ||
      Reflect.apply(TYPED_ARRAY_LENGTH_GETTER, supplied, []) !== 4
    ) {
      return { ok: false, error: { code: 'rng-failed' } }
    }
    owned = new Uint8Array(4)
    Reflect.apply(UINT8_ARRAY_SET, owned, [supplied])
    let identifier = ''
    for (let i = 0; i < 4; i += 1) {
      identifier += CHARSET[(owned[i] ?? 0) & 31] ?? ''
    }
    return { ok: true, value: identifier }
  } catch {
    return { ok: false, error: { code: 'rng-failed' } }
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
        const bytes = codex32SymbolsToBytes(symbols.value)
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
            const bytes = codex32SymbolsToBytes(symbols.value)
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
