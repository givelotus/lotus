import {
  codex32SymbolsToBytes,
  decodeCodex32,
} from './bip93-codex32.js'
import {
  interpolateGf32Symbols,
  validateMasterPayload,
  type Codex32ErrorCode,
} from './gf32-recovery-shares.js'

/**
 * Maximum number of threshold-sized subsets examined for a single backup group.
 * Keeps worst-case search latency bounded well below a second while ensuring
 * `maxSharesForThreshold(k)` is always at least `k + 2` (so 1-2 bad shares can
 * always be isolated).
 */
export const MAX_SHARE_SEARCH_SUBSETS = 5_000

/** The most shares of one backup set with this threshold that search will examine. */
export function maxSharesForThreshold(threshold: number): number {
  let count = threshold + 2
  while (
    count < 31 &&
    combinations(count + 1, threshold) <= MAX_SHARE_SEARCH_SUBSETS
  ) {
    count += 1
  }
  return count
}

/**
 * Per-share classification produced by `searchRecoveryShares`:
 * - `supports`: lies on the polynomial of each candidate listed in `candidates`
 * - `inconsistent`: shares a group with the primary/recovered set, but lies on no valid split
 * - `different-set`: belongs to another incomplete or unrecovered backup set
 * - `duplicate`: repeats an earlier share in the same group and index
 * - `invalid`: failed decoding or carried a non-share header (`code` explains why)
 */
export type ShareSearchStatus =
  | 'supports'
  | 'inconsistent'
  | 'different-set'
  | 'duplicate'
  | 'invalid'

/** Public metadata about one supplied share; never contains share payload or secret bytes. */
export interface ShareSearchVerdict {
  readonly position: number
  readonly identifier: string | null
  readonly index: string | null
  readonly status: ShareSearchStatus
  readonly candidates: readonly number[]
  readonly code: Codex32ErrorCode | null
}

/** Public count for an incomplete, checksum-valid backup group. */
export interface InsufficientShareSet {
  readonly identifier: string
  readonly required: number
  readonly available: number
}

export interface DecodedSearchShare<
  TMeta = undefined,
  TTag extends string = string,
> {
  readonly identifier: string
  readonly threshold: number
  readonly index: string
  /** Owned GF(32) payload symbols; `searchRecoveryShares` zeroizes this buffer on exit. */
  readonly payload: Uint8Array
  /** Optional format tag preserved on reconstructed candidates (defaults to `'codex32'`). */
  readonly tag?: TTag
  /** Optional backup-set grouping key; defaults to `${tag}/${identifier}/${threshold}/${payload.length}`. */
  readonly group?: string
  readonly metadata?: TMeta
}

export type DecodeSearchShareResult<
  TMeta = undefined,
  TTag extends string = string,
> =
  | { readonly ok: true; readonly value: DecodedSearchShare<TMeta, TTag> }
  | {
      readonly ok: false
      readonly error: {
        readonly code: Codex32ErrorCode
        readonly identifier?: string
        readonly index?: string
      }
    }

/** One valid secret found among the supplied shares. Caller owns and must wipe `secret`. */
export interface FoundShareSecret<TTag extends string = string> {
  readonly tag: TTag
  readonly secret: Uint8Array
  /** Input positions (in supplied order) of every share lying on this candidate's split. */
  readonly supporting: readonly number[]
}

export type ShareSearchErrorCode =
  | Codex32ErrorCode
  | 'not-valid-secret'
  | 'too-many-shares'

export interface ShareSearchError {
  readonly code: ShareSearchErrorCode
  readonly shares?: readonly ShareSearchVerdict[]
  readonly maxShares?: number
  readonly insufficientSets?: readonly InsufficientShareSet[]
}

export interface ShareSearchMatch<TTag extends string = string> {
  readonly candidates: readonly FoundShareSecret<TTag>[]
  readonly shares: readonly ShareSearchVerdict[]
  readonly insufficientSets: readonly InsufficientShareSet[]
}

export type ShareSearchResult<TTag extends string = string> =
  | { readonly ok: true; readonly value: ShareSearchMatch<TTag> }
  | { readonly ok: false; readonly error: ShareSearchError }

export interface ShareSearchOptions<
  TMeta = undefined,
  TTag extends string = 'codex32',
> {
  /**
   * Optional custom share decoder for application-specific framing.
   * Defaults to strict BIP-93 `decodeCodex32` (rejecting `k = 0` and `s`-index strings).
   */
  readonly decodeShare?: (
    text: string,
    position: number,
  ) => DecodeSearchShareResult<TMeta, TTag>
  /**
   * Optional custom symbol-to-secret validator/extractor. Receives interpolated `'s'`-index
   * GF(32) symbols and the group's leading decoded share, returning an owned secret byte
   * array when valid or `null` when invalid.
   */
  readonly reconstructSecret?: (
    symbols: Uint8Array,
    firstShare: DecodedSearchShare<TMeta, TTag>,
  ) => Uint8Array | null
  /**
   * Optional predicate validating reconstructed byte payloads when `reconstructSecret` is
   * omitted. Defaults to checking the frozen 64-byte master validation payload
   * (`validateMasterPayload`).
   */
  readonly validateSecret?: (
    secret: Uint8Array,
    firstShare: DecodedSearchShare<TMeta, TTag>,
  ) => boolean
}

interface SearchEntry<TMeta, TTag extends string> {
  readonly tag: TTag
  readonly position: number
  readonly identifier: string
  readonly threshold: number
  readonly index: string
  readonly payload: Uint8Array
  readonly group: string
  readonly decoded: DecodedSearchShare<TMeta, TTag>
}

function defaultDecodeShare<TMeta, TTag extends string>(
  text: string,
): DecodeSearchShareResult<TMeta, TTag> {
  const decoded = decodeCodex32(text)
  if (!decoded.ok) return decoded
  const share = decoded.value
  share.seed?.fill(0)
  if (share.index === 's' || share.threshold === 0) {
    share.payload.fill(0)
    return {
      ok: false,
      error: {
        code: 'invalid-index',
        identifier: share.identifier,
        index: share.index,
      },
    }
  }
  return {
    ok: true,
    value: {
      identifier: share.identifier,
      threshold: share.threshold,
      index: share.index,
      payload: share.payload,
      tag: 'codex32' as TTag,
    },
  }
}

function defaultValidateMasterSecret(secret: Uint8Array): boolean {
  if (secret.length !== 64) return false
  const validated = validateMasterPayload(secret)
  if (!validated.ok) return false
  validated.value.fill(0)
  return true
}

function snapshotShareInputs(values: unknown): string[] | null {
  try {
    if (!Array.isArray(values)) return null
    const length = values.length
    if (!Number.isSafeInteger(length) || length < 0 || length > 1024) {
      return null
    }
    const copied = new Array<string>(length)
    for (let i = 0; i < length; i += 1) {
      const item = values[i]
      if (typeof item !== 'string') return null
      copied[i] = item
    }
    return copied
  } catch {
    return null
  }
}

/**
 * Bounded multi-candidate subset search across threshold recovery shares.
 *
 * - Groups shares by backup set and never mixes shares across different groups.
 * - Examines every `threshold`-sized subset up to `maxSharesForThreshold(threshold)`
 *   shares per group (`MAX_SHARE_SEARCH_SUBSETS = 5_000`), returning `'too-many-shares'`
 *   with `maxShares` before searching if any group exceeds its bound.
 * - Exposes ALL distinct valid reconstructed secrets (including crossing polynomials
 *   from insider share-forgery through a seen share) without silently preferring the
 *   largest group.
 * - Zeroizes all intermediate buffers in `finally` and never embeds share strings or
 *   secret bytes in verdicts or errors.
 */
export function searchRecoveryShares<
  TMeta = undefined,
  TTag extends string = 'codex32',
>(
  shares: readonly string[],
  options?: ShareSearchOptions<TMeta, TTag>,
): ShareSearchResult<TTag> {
  const inputs = snapshotShareInputs(shares)
  if (inputs === null) {
    return { ok: false, error: { code: 'bad-format' } }
  }

  const decodeShare = options?.decodeShare ?? defaultDecodeShare<TMeta, TTag>
  const customReconstruct = options?.reconstructSecret
  const validateSecret = options?.validateSecret ?? defaultValidateMasterSecret

  const status = new Array<ShareSearchStatus>(inputs.length).fill('inconsistent')
  const codes = new Array<Codex32ErrorCode | null>(inputs.length).fill(null)
  const candidatesOf = inputs.map((): number[] => [])
  const headers = new Array<{ identifier: string; index: string } | null>(
    inputs.length,
  ).fill(null)
  const entries: SearchEntry<TMeta, TTag>[] = []
  const foundSecrets: {
    tag: TTag
    secret: Uint8Array
    supporting: number[]
  }[] = []

  const reconstructSubset = (
    subset: readonly SearchEntry<TMeta, TTag>[],
  ): Uint8Array | null => {
    const first = subset[0]
    if (first === undefined) return null
    const symbols = interpolateGf32Symbols(subset, 's')
    if (!symbols.ok) return null
    if (customReconstruct) {
      try {
        return customReconstruct(symbols.value, first.decoded)
      } finally {
        symbols.value.fill(0)
      }
    }
    const bytes = codex32SymbolsToBytes(symbols.value)
    symbols.value.fill(0)
    if (!bytes.ok) return null
    let valid: boolean
    try {
      valid = validateSecret(bytes.value, first.decoded) === true
    } catch {
      valid = false
    }
    if (!valid) {
      bytes.value.fill(0)
      return null
    }
    return bytes.value
  }

  try {
    const seen = new Map<string, SearchEntry<TMeta, TTag>[]>()
    inputs.forEach((text, position) => {
      let decoded: DecodeSearchShareResult<TMeta, TTag>
      try {
        decoded = decodeShare(text, position)
      } catch {
        status[position] = 'invalid'
        codes[position] = 'bad-format'
        return
      }
      if (!decoded.ok) {
        if (
          typeof decoded.error.identifier === 'string' &&
          typeof decoded.error.index === 'string'
        ) {
          headers[position] = {
            identifier: decoded.error.identifier,
            index: decoded.error.index,
          }
        }
        status[position] = 'invalid'
        codes[position] = decoded.error.code
        return
      }
      const share = decoded.value
      headers[position] = { identifier: share.identifier, index: share.index }
      if (
        share.index === 's' ||
        !Number.isInteger(share.threshold) ||
        share.threshold < 1 ||
        share.threshold > 9
      ) {
        share.payload.fill(0)
        status[position] = 'invalid'
        codes[position] =
          share.index === 's' || share.threshold === 0
            ? 'invalid-index'
            : 'invalid-threshold'
        return
      }
      const tag = (share.tag ?? 'codex32') as TTag
      const group =
        share.group ??
        `${tag}/${share.identifier}/${share.threshold}/${share.payload.length}`
      const sameIndex = seen.get(`${group}/${share.index}`) ?? []
      if (sameIndex.some(other => constantTimeEqual(other.payload, share.payload))) {
        share.payload.fill(0)
        status[position] = 'duplicate'
        return
      }
      const entry: SearchEntry<TMeta, TTag> = {
        tag,
        position,
        identifier: share.identifier,
        threshold: share.threshold,
        index: share.index,
        payload: share.payload,
        group,
        decoded: share,
      }
      sameIndex.push(entry)
      seen.set(`${group}/${share.index}`, sameIndex)
      entries.push(entry)
    })

    const groups = new Map<string, SearchEntry<TMeta, TTag>[]>()
    for (const entry of entries) {
      const members = groups.get(entry.group) ?? []
      members.push(entry)
      groups.set(entry.group, members)
    }

    // Largest set first; ties keep the order the user entered them.
    const ordered = [...groups.values()].sort((a, b) => b.length - a.length)
    const insufficientSets: InsufficientShareSet[] = ordered.flatMap(members => {
      const first = members[0]!
      const available = new Set(members.map(member => member.index)).size
      return available < first.threshold
        ? [
            Object.freeze({
              identifier: first.identifier,
              required: first.threshold,
              available,
            }),
          ]
        : []
    })

    const primary = ordered[0]
    for (const members of ordered) {
      const threshold = members[0]?.threshold ?? 0
      const limit = maxSharesForThreshold(threshold)
      if (members.length > limit) {
        return {
          ok: false,
          error: {
            code: 'too-many-shares',
            maxShares: limit,
          },
        }
      }
    }

    const searched = new Set<string>()
    for (const members of ordered) {
      const threshold = members[0]?.threshold ?? 0
      if (new Set(members.map(member => member.index)).size < threshold) {
        continue
      }
      searched.add(members[0]?.group ?? '')
      searchGroup(members, threshold, reconstructSubset, found => {
        const known = foundSecrets.findIndex(
          other =>
            other.tag === found.tag &&
            constantTimeEqual(other.secret, found.secret),
        )
        if (known >= 0) {
          const existing = foundSecrets[known]!
          existing.supporting.push(
            ...found.supporting.filter(
              position => !existing.supporting.includes(position),
            ),
          )
          found.secret.fill(0)
          return known
        }
        foundSecrets.push(found)
        return foundSecrets.length - 1
      })
    }

    foundSecrets.forEach((found, candidate) => {
      for (const position of found.supporting) {
        candidatesOf[position]?.push(candidate)
        status[position] = 'supports'
      }
    })

    const withCandidate = new Set(
      foundSecrets.flatMap(found =>
        found.supporting.map(
          position => entries.find(e => e.position === position)?.group,
        ),
      ),
    )

    for (const entry of entries) {
      if (status[entry.position] === 'supports') continue
      status[entry.position] =
        entry.group === primary?.[0]?.group || withCandidate.has(entry.group)
          ? 'inconsistent'
          : 'different-set'
    }

    const verdicts: ShareSearchVerdict[] = inputs.map((_text, position) =>
      Object.freeze({
        position,
        identifier: headers[position]?.identifier ?? null,
        index: headers[position]?.index ?? null,
        status: status[position] ?? 'invalid',
        candidates: Object.freeze(
          status[position] === 'supports' ? candidatesOf[position] ?? [] : [],
        ),
        code: codes[position] ?? null,
      }),
    )

    const frozenInsufficient = Object.freeze(insufficientSets)

    if (foundSecrets.length === 0) {
      return {
        ok: false,
        error: {
          code: failureCode(searched.size > 0, status, codes, groups.size),
          shares: Object.freeze(verdicts),
          insufficientSets: frozenInsufficient,
        },
      }
    }

    const result: ShareSearchMatch<TTag> = Object.freeze({
      candidates: Object.freeze(
        foundSecrets.map(found =>
          Object.freeze({
            tag: found.tag,
            secret: found.secret,
            supporting: Object.freeze([...found.supporting]),
          }),
        ),
      ),
      shares: Object.freeze(verdicts),
      insufficientSets: frozenInsufficient,
    })
    foundSecrets.length = 0 // ownership transferred to caller
    return { ok: true, value: result }
  } finally {
    for (const entry of entries) entry.payload.fill(0)
    for (const found of foundSecrets) found.secret.fill(0)
  }
}

function failureCode(
  anySetReachedThreshold: boolean,
  status: readonly ShareSearchStatus[],
  codes: readonly (Codex32ErrorCode | null)[],
  groupCount: number,
): ShareSearchErrorCode {
  if (anySetReachedThreshold) return 'not-valid-secret'
  const invalid = codes.find(code => code !== null)
  if (invalid) return invalid
  if (status.includes('duplicate')) return 'duplicate-share'
  if (groupCount > 1) return 'inconsistent-share'
  return 'insufficient-shares'
}

function searchGroup<TMeta, TTag extends string>(
  members: readonly SearchEntry<TMeta, TTag>[],
  threshold: number,
  reconstruct: (
    subset: readonly SearchEntry<TMeta, TTag>[],
  ) => Uint8Array | null,
  report: (found: {
    tag: TTag
    secret: Uint8Array
    supporting: number[]
  }) => number,
): void {
  const supporters: Set<SearchEntry<TMeta, TTag>>[] = []
  const picks = Array.from({ length: threshold }, (_, i) => i)
  for (;;) {
    const subset = picks.map(pick => members[pick]!)
    if (
      new Set(subset.map(entry => entry.index)).size === subset.length &&
      !supporters.some(set => subset.every(entry => set.has(entry)))
    ) {
      const secret = reconstruct(subset)
      if (secret) {
        const supporting = members.filter(entry => liesOn(subset, entry))
        const candidate = report({
          tag: subset[0]!.tag,
          secret,
          supporting: supporting.map(entry => entry.position),
        })
        supporters[candidate] = new Set(supporting)
      }
    }
    let slot = threshold - 1
    while (slot >= 0 && picks[slot] === members.length - threshold + slot) {
      slot -= 1
    }
    if (slot < 0) return
    picks[slot] = (picks[slot] ?? 0) + 1
    for (let next = slot + 1; next < threshold; next += 1) {
      picks[next] = (picks[next - 1] ?? 0) + 1
    }
  }
}

function liesOn<TMeta, TTag extends string>(
  subset: readonly SearchEntry<TMeta, TTag>[],
  entry: SearchEntry<TMeta, TTag>,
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

function combinations(n: number, k: number): number {
  let result = 1
  for (let i = 1; i <= k; i += 1) {
    result = (result * (n - k + i)) / i
    if (result > Number.MAX_SAFE_INTEGER / 64) return Infinity
  }
  return Math.round(result)
}

function constantTimeEqual(left: Uint8Array, right: Uint8Array): boolean {
  let difference = left.length ^ right.length
  const length = Math.max(left.length, right.length)
  for (let index = 0; index < length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0)
  }
  return difference === 0
}
