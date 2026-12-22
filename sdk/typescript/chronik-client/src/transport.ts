import {
  ChronikBroadcastRefusedError,
  ChronikError,
  ChronikHttpError,
  ChronikQuorumError,
  ChronikStaleSnapshotError,
  type QuorumNodeOutcome,
} from './errors.js'
import type { ChronikCoreHashOrder } from './hex.js'

export type ChronikStrategy = 'failover' | 'random' | 'quorum'
export type ChronikBroadcastStrategy = 'failover' | 'fanout'
export type ChronikTransportMode = 'protobuf' | 'gateway'

export interface ChronikClientConfig {
  /**
   * Wire transport for Lotus index & explorer reads.
   * - `'protobuf'` (default): binary Protobuf directly against a Chronik node.
   * - `'gateway'`: JSON against an Explorer gateway (`/api/v1/explorer/*`),
   *   normalizing byte-reversed text hashes to digest order.
   */
  readonly transport?: ChronikTransportMode
  /**
   * Byte order for standalone hash text (HTTP URL path selectors, core decoded hashes, and
   * WebSocket string IDs). Defaults to `'reverse-native'` (`d77e93ddce`+); pass `'native'`
   * for `preview.7` nodes. All configured nodes must use the same order. Binary Protobuf
   * `bytes` fields on native index routes always stay raw digest bytes.
   */
  readonly coreHashOrder?: ChronikCoreHashOrder
  /** Single Chronik base URL (e.g. "https://chronik.example/chronik"). */
  readonly baseUrl?: string
  /** Multiple Chronik base URLs for failover, random sampling, or quorum verification. */
  readonly urls?: readonly string[]
  /** Multi-node read strategy. Defaults to 'failover'. */
  readonly strategy?: ChronikStrategy
  /** Required agreeing nodes for 'quorum' strategy (1 <= quorum <= urls.length). Defaults to strict majority. */
  readonly quorum?: number
  /** Broadcast strategy for broadcastTx/broadcastTxs. Defaults to 'failover'. Never single-node random drop. */
  readonly broadcastStrategy?: ChronikBroadcastStrategy
  /** Custom fetch implementation (defaults to globalThis.fetch). */
  readonly fetch?: typeof fetch
  /** Custom WebSocket constructor (defaults to globalThis.WebSocket). */
  readonly WebSocket?: typeof WebSocket
  /** Extra headers sent with every HTTP request. */
  readonly headers?: Readonly<Record<string, string>>
  /** Per-request timeout in milliseconds (optional). */
  readonly timeoutMs?: number
  /** Number of retries on HTTP 502/503 transient index_unavailable responses. Defaults to 4. */
  readonly maxTransientRetries?: number
  /** Base delay in ms for 502/503 retries (multiplied by attempt). Defaults to 25. */
  readonly retryBaseDelayMs?: number
  /** Injectable RNG in [0, 1) for deterministic testing of 'random' strategy. */
  readonly rng?: () => number
}

export interface DecodedErrorPayload {
  readonly code?: string
  readonly message: string
  readonly details?: unknown
}

export interface RequestOptions {
  readonly signal?: AbortSignal
  /** Pin this request to a specific normalized node URL (used for snapshot pagination). */
  readonly pinnedNodeUrl?: string
  /** Override strategy for this single request. */
  readonly strategy?: ChronikStrategy
  /** Extra headers for this request. */
  readonly headers?: Readonly<Record<string, string>>
}

export interface RawHttpResponse {
  readonly url: string
  readonly status: number
  readonly contentType: string
  readonly bytes: Uint8Array
}

export interface DecodedNodeResult<T> {
  readonly url: string
  readonly value: T
}

export const PROTOBUF_CONTENT_TYPE = 'application/x-protobuf'
export const JSON_CONTENT_TYPE = 'application/json'

export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) {
    throw new TypeError('Chronik base URL must not be empty')
  }
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new TypeError(`Chronik base URL must start with http:// or https://: ${raw}`)
  }
  return trimmed
}

export function deriveWsUrl(baseUrl: string): string {
  const normalized = normalizeBaseUrl(baseUrl)
  if (/^https:\/\//i.test(normalized)) {
    return `wss://${normalized.slice('https://'.length)}/ws`
  }
  return `ws://${normalized.slice('http://'.length)}/ws`
}

export function resolveUrls(
  input: string | readonly string[] | ChronikClientConfig,
): readonly string[] {
  let rawUrls: readonly string[]
  if (typeof input === 'string') {
    rawUrls = [input]
  } else if (Array.isArray(input)) {
    rawUrls = input
  } else {
    const cfg = input as ChronikClientConfig
    if (cfg.urls && cfg.urls.length > 0) {
      rawUrls = cfg.urls
    } else if (cfg.baseUrl) {
      rawUrls = [cfg.baseUrl]
    } else {
      throw new TypeError('ChronikClient requires baseUrl or non-empty urls')
    }
  }
  if (rawUrls.length === 0) {
    throw new TypeError('ChronikClient requires at least one URL')
  }
  const seen = new Set<string>()
  const normalized: string[] = []
  for (const raw of rawUrls) {
    const u = normalizeBaseUrl(raw)
    if (!seen.has(u)) {
      seen.add(u)
      normalized.push(u)
    }
  }
  return normalized
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    signal?.throwIfAborted()
    return Promise.resolve()
  }
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Aborted'))
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason ?? new Error('Aborted'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function isFailoverEligible(err: unknown): boolean {
  if (err instanceof ChronikStaleSnapshotError) return false
  if (err instanceof ChronikBroadcastRefusedError) return false
  if (err instanceof ChronikHttpError) {
    // 4xx client errors (400, 404, 409, 413, 422) are definitive protocol responses.
    // 408 / 429 / 5xx are node-side transient errors eligible for failover.
    return err.status >= 500 || err.status === 408 || err.status === 429
  }
  // Network/abort errors: don't failover if caller aborted
  if (err instanceof Error && err.name === 'AbortError') return false
  return true
}

export class ChronikTransport {
  readonly urls: readonly string[]
  readonly strategy: ChronikStrategy
  readonly quorum: number
  readonly broadcastStrategy: ChronikBroadcastStrategy
  readonly fetchImpl: typeof fetch
  readonly wsImpl?: typeof WebSocket
  readonly headers: Readonly<Record<string, string>>
  readonly timeoutMs?: number
  readonly maxTransientRetries: number
  readonly retryBaseDelayMs: number
  readonly rng: () => number

  constructor(config: ChronikClientConfig) {
    this.urls = resolveUrls(config)
    this.strategy = config.strategy ?? 'failover'
    const defaultQuorum =
      this.urls.length <= 1 ? 1 : Math.floor(this.urls.length / 2) + 1
    this.quorum = config.quorum ?? defaultQuorum
    if (
      !Number.isInteger(this.quorum) ||
      this.quorum < 1 ||
      this.quorum > this.urls.length
    ) {
      throw new RangeError(
        `quorum must be an integer between 1 and ${this.urls.length}, got ${this.quorum}`,
      )
    }
    this.broadcastStrategy = config.broadcastStrategy ?? 'failover'
    const fetchFn = config.fetch ?? globalThis.fetch
    if (typeof fetchFn !== 'function') {
      throw new Error('No fetch implementation available')
    }
    // A browser's fetch throws "Illegal invocation" when called as a method
    // of another object, so never invoke it through this transport.
    this.fetchImpl = (input, init) => fetchFn(input, init)
    this.wsImpl = config.WebSocket ?? globalThis.WebSocket
    this.headers = { ...(config.headers ?? {}) }
    this.timeoutMs = config.timeoutMs
    this.maxTransientRetries = config.maxTransientRetries ?? 4
    this.retryBaseDelayMs = config.retryBaseDelayMs ?? 25
    this.rng = config.rng ?? Math.random
  }

  pickNodeUrl(strategy?: ChronikStrategy): string {
    const mode = strategy ?? this.strategy
    if (mode === 'random' && this.urls.length > 1) {
      const idx = Math.floor(this.rng() * this.urls.length) % this.urls.length
      return this.urls[idx]!
    }
    return this.urls[0]!
  }

  private orderedUrls(strategy: ChronikStrategy): string[] {
    if (strategy === 'random' && this.urls.length > 1) {
      const copy = [...this.urls]
      // Fisher-Yates shuffle using injectable rng
      for (let i = copy.length - 1; i > 0; i -= 1) {
        const j = Math.floor(this.rng() * (i + 1)) % (i + 1)
        const tmp = copy[i]!
        copy[i] = copy[j]!
        copy[j] = tmp
      }
      return copy
    }
    return [...this.urls]
  }

  async fetchSingleNode(
    baseUrl: string,
    path: string,
    init: {
      method: 'GET' | 'POST'
      body?: Uint8Array | string
      headers?: Readonly<Record<string, string>>
      signal?: AbortSignal
      decodeError?: (resp: RawHttpResponse) => DecodedErrorPayload | undefined
    },
  ): Promise<RawHttpResponse> {
    const fullUrl = `${baseUrl}${path}`
    const mergedHeaders: Record<string, string> = {
      accept: PROTOBUF_CONTENT_TYPE,
      ...this.headers,
      ...(init.headers ?? {}),
    }
    if (init.body !== undefined && !mergedHeaders['content-type']) {
      mergedHeaders['content-type'] = PROTOBUF_CONTENT_TYPE
    }

    const executeOnce = async (): Promise<RawHttpResponse> => {
      let controller: AbortController | undefined
      let timeoutId: ReturnType<typeof setTimeout> | undefined
      let signal = init.signal

      if (this.timeoutMs !== undefined && this.timeoutMs > 0) {
        controller = new AbortController()
        if (init.signal) {
          if (init.signal.aborted) {
            controller.abort(init.signal.reason)
          } else {
            init.signal.addEventListener(
              'abort',
              () => controller!.abort(init.signal!.reason),
              { once: true },
            )
          }
        }
        timeoutId = setTimeout(
          () => controller!.abort(new Error(`Chronik request timed out after ${this.timeoutMs}ms`)),
          this.timeoutMs,
        )
        signal = controller.signal
      }

      try {
        const fetchInit: RequestInit = {
          method: init.method,
          headers: mergedHeaders,
          ...(init.body !== undefined
            ? {
                body:
                  typeof init.body === 'string'
                    ? init.body
                    : Uint8Array.from(init.body),
              }
            : {}),
          ...(signal ? { signal } : {}),
        }
        const response = await this.fetchImpl(fullUrl, fetchInit)
        const contentType = (
          response.headers.get('content-type') ?? ''
        )
          .split(';')[0]!
          .trim()
          .toLowerCase()
        const bytes = new Uint8Array(await response.arrayBuffer())
        return {
          url: baseUrl,
          status: response.status,
          contentType,
          bytes,
        }
      } finally {
        if (timeoutId !== undefined) clearTimeout(timeoutId)
      }
    }

    let resp = await executeOnce()
    for (
      let attempt = 1;
      (resp.status === 502 || resp.status === 503) &&
      attempt <= this.maxTransientRetries;
      attempt += 1
    ) {
      await sleepAbortable(this.retryBaseDelayMs * attempt, init.signal)
      resp = await executeOnce()
    }

    if (resp.status >= 200 && resp.status < 300) {
      return resp
    }

    const decoded = init.decodeError?.(resp)
    const code = decoded?.code
    const msg =
      decoded?.message ||
      `Chronik ${init.method} ${path} failed: HTTP ${resp.status}`

    if (
      resp.status === 409 &&
      (code === 'stale_snapshot' || code === 'StaleSnapshot')
    ) {
      throw new ChronikStaleSnapshotError(msg, {
        path,
        url: baseUrl,
        details: decoded?.details,
      })
    }

    throw new ChronikHttpError(msg, {
      status: resp.status,
      code,
      path,
      url: baseUrl,
      details: decoded?.details,
    })
  }

  /**
   * Execute a read request using the configured strategy (failover, random, or quorum)
   * or against a pinned node URL.
   */
  async read<T>(params: {
    path: string
    method?: 'GET' | 'POST'
    body?: Uint8Array | string
    headers?: Readonly<Record<string, string>>
    decode: (bytes: Uint8Array, url: string) => T
    canonicalKey?: (value: T) => string
    decodeError?: (resp: RawHttpResponse) => DecodedErrorPayload | undefined
    options?: RequestOptions
  }): Promise<DecodedNodeResult<T>> {
    const method = params.method ?? 'GET'
    const opts = params.options
    const mergedRequestHeaders =
      params.headers || opts?.headers
        ? { ...(params.headers ?? {}), ...(opts?.headers ?? {}) }
        : undefined

    if (opts?.pinnedNodeUrl) {
      const pinned = normalizeBaseUrl(opts.pinnedNodeUrl)
      const resp = await this.fetchSingleNode(pinned, params.path, {
        method,
        body: params.body,
        headers: mergedRequestHeaders,
        signal: opts.signal,
        decodeError: params.decodeError,
      })
      return { url: pinned, value: params.decode(resp.bytes, pinned) }
    }

    const mode = opts?.strategy ?? this.strategy

    if (mode === 'quorum' && this.urls.length > 1) {
      return this.readQuorum({
        path: params.path,
        method,
        body: params.body,
        headers: mergedRequestHeaders,
        decode: params.decode,
        canonicalKey: params.canonicalKey,
        decodeError: params.decodeError,
        options: opts,
      })
    }

    const candidates = this.orderedUrls(mode)
    let lastError: unknown
    for (const baseUrl of candidates) {
      try {
        const resp = await this.fetchSingleNode(baseUrl, params.path, {
          method,
          body: params.body,
          headers: mergedRequestHeaders,
          signal: opts?.signal,
          decodeError: params.decodeError,
        })
        return { url: baseUrl, value: params.decode(resp.bytes, baseUrl) }
      } catch (err) {
        lastError = err
        if (!isFailoverEligible(err)) {
          throw err
        }
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new ChronikError(`All Chronik nodes failed for ${params.path}`, {
          path: params.path,
          cause: lastError,
        })
  }

  private async readQuorum<T>(params: {
    path: string
    method: 'GET' | 'POST'
    body?: Uint8Array | string
    headers?: Readonly<Record<string, string>>
    decode: (bytes: Uint8Array, url: string) => T
    canonicalKey?: (value: T) => string
    decodeError?: (resp: RawHttpResponse) => DecodedErrorPayload | undefined
    options?: RequestOptions
  }): Promise<DecodedNodeResult<T>> {
    const required = this.quorum
    const outcomes: QuorumNodeOutcome[] = []
    const buckets = new Map<string, DecodedNodeResult<T>[]>()

    const settled = await Promise.all(
      this.urls.map(async baseUrl => {
        try {
          const resp = await this.fetchSingleNode(baseUrl, params.path, {
            method: params.method,
            body: params.body,
            headers: params.headers,
            signal: params.options?.signal,
            decodeError: params.decodeError,
          })
          const value = params.decode(resp.bytes, baseUrl)
          const key = params.canonicalKey
            ? params.canonicalKey(value)
            : stableCanonicalKey(resp.bytes)
          return { ok: true as const, url: baseUrl, value, key }
        } catch (err) {
          return { ok: false as const, url: baseUrl, error: err }
        }
      }),
    )

    for (const entry of settled) {
      if (entry.ok) {
        outcomes.push({
          url: entry.url,
          ok: true,
          canonicalKey: entry.key,
        })
        const list = buckets.get(entry.key) ?? []
        list.push({ url: entry.url, value: entry.value })
        buckets.set(entry.key, list)
      } else {
        outcomes.push({
          url: entry.url,
          ok: false,
          error: entry.error,
        })
      }
    }

    for (const [, matches] of buckets) {
      if (matches.length >= required) {
        return matches[0]!
      }
    }

    // If all nodes returned the exact same non-failover HTTP error (e.g. 404), rethrow it
    const httpErrors = outcomes
      .filter(
        (o): o is QuorumNodeOutcome & { error: ChronikHttpError } =>
          !o.ok && o.error instanceof ChronikHttpError && !isFailoverEligible(o.error),
      )
    if (httpErrors.length >= required) {
      const byStatus = new Map<number, ChronikHttpError[]>()
      for (const e of httpErrors) {
        const list = byStatus.get(e.error.status) ?? []
        list.push(e.error)
        byStatus.set(e.error.status, list)
      }
      for (const [, errs] of byStatus) {
        if (errs.length >= required) {
          throw errs[0]!
        }
      }
    }

    throw new ChronikQuorumError(
      `Chronik quorum failed for ${params.path}: required ${required} of ${this.urls.length} agreeing nodes`,
      {
        required,
        total: this.urls.length,
        outcomes,
        path: params.path,
      },
    )
  }

  /**
   * Broadcast a transaction/batch using failover or fanout (never single-node random drop).
   */
  async broadcast<T>(params: {
    path: string
    body: Uint8Array
    decode: (bytes: Uint8Array, url: string) => T
    decodeError?: (resp: RawHttpResponse) => DecodedErrorPayload | undefined
    strategy?: ChronikBroadcastStrategy
    options?: RequestOptions
  }): Promise<DecodedNodeResult<T>> {
    const mode = params.strategy ?? this.broadcastStrategy
    if (params.options?.pinnedNodeUrl) {
      const pinned = normalizeBaseUrl(params.options.pinnedNodeUrl)
      const resp = await this.fetchSingleNode(pinned, params.path, {
        method: 'POST',
        body: params.body,
        headers: params.options.headers,
        signal: params.options.signal,
        decodeError: params.decodeError,
      })
      return { url: pinned, value: params.decode(resp.bytes, pinned) }
    }

    if (mode === 'fanout' && this.urls.length > 1) {
      const results = await Promise.allSettled(
        this.urls.map(async baseUrl => {
          const resp = await this.fetchSingleNode(baseUrl, params.path, {
            method: 'POST',
            body: params.body,
            headers: params.options?.headers,
            signal: params.options?.signal,
            decodeError: params.decodeError,
          })
          return { url: baseUrl, value: params.decode(resp.bytes, baseUrl) }
        }),
      )
      for (const r of results) {
        if (r.status === 'fulfilled') return r.value
      }
      const firstRejected = results.find(
        (r): r is PromiseRejectedResult => r.status === 'rejected',
      )
      throw firstRejected?.reason instanceof Error
        ? firstRejected.reason
        : new ChronikError(`Broadcast fan-out failed for ${params.path}`, {
            path: params.path,
          })
    }

    // Failover: ordered traversal across all configured URLs
    let lastError: unknown
    for (const baseUrl of this.urls) {
      try {
        const resp = await this.fetchSingleNode(baseUrl, params.path, {
          method: 'POST',
          body: params.body,
          headers: params.options?.headers,
          signal: params.options?.signal,
          decodeError: params.decodeError,
        })
        return { url: baseUrl, value: params.decode(resp.bytes, baseUrl) }
      } catch (err) {
        lastError = err
        if (!isFailoverEligible(err)) {
          throw err
        }
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new ChronikError(`Broadcast failover failed for ${params.path}`, {
          path: params.path,
          cause: lastError,
        })
  }
}

export function stableCanonicalKey(value: unknown): string {
  return JSON.stringify(value, (_key, v) => {
    if (typeof v === 'bigint') return `${v.toString()}n`
    if (v instanceof Uint8Array) {
      let hex = ''
      for (let i = 0; i < v.length; i += 1) {
        hex += v[i]!.toString(16).padStart(2, '0')
      }
      return `0x${hex}`
    }
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const sorted: Record<string, unknown> = {}
      for (const k of Object.keys(v as Record<string, unknown>).sort()) {
        sorted[k] = (v as Record<string, unknown>)[k]
      }
      return sorted
    }
    return v
  })
}
