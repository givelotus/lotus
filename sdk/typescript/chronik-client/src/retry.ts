/**
 * Transient `stale_snapshot` retry helpers for snapshot-pinned Lotus Chronik reads.
 */
import { ChronikStaleSnapshotError } from './errors.js'

export const DEFAULT_SNAPSHOT_RETRY_DELAYS_MS: readonly number[] = Object.freeze([
  250,
  375,
  500,
])

export interface SnapshotRetryOptions {
  /** Maximum number of retry attempts after the initial try. Default `3`. */
  readonly maxRetries?: number
  /** Backoff delays in milliseconds between retry attempts. Default `[250, 375, 500]`. */
  readonly delaysMs?: readonly number[]
  /** Optional `AbortSignal` to cancel retries and sleep delays. */
  readonly signal?: AbortSignal
  /** Test seam: custom async sleep function. */
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}

/**
 * Returns true only for transient Chronik snapshot-advanced / `stale_snapshot` errors
 * caused by a routine new block arriving mid-scan.
 * Genuine chain, genesis, or checkpoint mismatches MUST return false.
 */
export function isTransientSnapshotError(error: unknown): boolean {
  if (error instanceof ChronikStaleSnapshotError) return true
  if (!error || typeof error !== 'object') return false
  const candidate = error as {
    name?: unknown
    code?: unknown
    message?: unknown
    error?: unknown
  }
  if (candidate.name === 'ChronikStaleSnapshotError' || candidate.name === 'LotusSnapshotExpired') {
    return true
  }
  if (candidate.code === 'stale_snapshot' || candidate.code === 'StaleSnapshot') return true
  if (
    candidate.error &&
    typeof candidate.error === 'object' &&
    (candidate.error as { code?: unknown }).code === 'stale_snapshot'
  ) {
    return true
  }
  const message = typeof candidate.message === 'string' ? candidate.message : ''
  return /stale_snapshot|confirmed index snapshot expired|snapshot expired/i.test(message)
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    signal?.throwIfAborted()
    return Promise.resolve()
  }
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason)
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Runs an async read/sync operation, retrying transient `stale_snapshot` errors
 * with short backoff so routine block advances do not interrupt wallet reads.
 */
export async function runWithSnapshotRetry<T>(
  operation: (attempt: number) => Promise<T>,
  options: SnapshotRetryOptions = {},
): Promise<T> {
  const {
    maxRetries = 3,
    delaysMs = DEFAULT_SNAPSHOT_RETRY_DELAYS_MS,
    signal,
    sleep = defaultSleep,
  } = options
  const safeMaxRetries = Number.isInteger(maxRetries) && maxRetries >= 0 ? maxRetries : 3

  for (let attempt = 1; ; attempt += 1) {
    signal?.throwIfAborted()
    try {
      return await operation(attempt)
    } catch (error) {
      signal?.throwIfAborted()
      if (!isTransientSnapshotError(error) || attempt > safeMaxRetries) {
        throw error
      }
      const delay =
        Array.isArray(delaysMs) && delaysMs.length > 0
          ? (delaysMs[Math.min(attempt - 1, delaysMs.length - 1)] ?? 250)
          : 250
      await sleep(delay, signal)
    }
  }
}
