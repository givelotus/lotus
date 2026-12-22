import { sanitizeRelayBaseUrl } from './sync-bundle.ts'
import {
  createSyncSender,
  generateSyncPin,
  normalizeSyncPin,
  receiveSyncBundle,
  requireAppDomain,
  SYNC_PAIRING_TTL_MS,
  syncSenderConfirm,
  syncSenderHello,
  type SyncConfirmRequest,
  type SyncPairingBundlePayload,
  type SyncPairingCipher,
  type SyncPairingFailure,
  type SyncReceiveResult,
} from './sync-pairing.ts'

export const LOTUS_PAIR_QR_SCHEME = 'lotus-pair:v1'
export const LOTUS_DEVICE_PAIR_PROTOCOL = 'lotus-device-pair-v1'
export const CROSS_DEVICE_POLL_INTERVAL_MS = 1_000
export const DEFAULT_RELAY_PAIRING_PATH = '/pairing/v1'
export const DEFAULT_UNIVERSAL_PAIR_ORIGIN = 'https://xpi.cash'
export const DEFAULT_VASE_PAIR_BOUNCER_ORIGIN = 'https://wallet.lotus.net'
export const SESSION_ID_HEX_REGEX = /^[0-9a-f]{32}$/

/** Injectable rendezvous transport implemented by `RelayPairingClient` or custom transports. */
export interface PairingTransport {
  createSession(signal?: AbortSignal): Promise<{ sessionId: string; expiresInSecs: number }>
  postMessage(
    sessionId: string,
    body: {
      role: CrossDevicePairingRole
      kind: 'pair-hello' | 'hello-reply' | 'pair-confirm' | 'confirm-reply'
      envelope: unknown
    },
    signal?: AbortSignal,
  ): Promise<{ seq: number; status: number }>
  pollMessages(
    sessionId: string,
    role: CrossDevicePairingRole,
    after: number,
    signal?: AbortSignal,
  ): Promise<{ messages: RelayPairingMessage[]; status: number }>
  deleteSession(sessionId: string): Promise<void>
}

const QR_URI_SCHEME_PREFIX_REGEX = /^([a-zA-Z][a-zA-Z0-9+.:/-]{0,127})\?/
const FORBIDDEN_PAIR_URL_SECRET_PARAMS = ['p', 'pin', 'secret', 'seed', 'password']

export interface ParsedUniversalPairUrl {
  sessionId: string
  relayBaseUrl?: string
  scheme?: string
}

export type ParseUniversalPairUrlResult =
  | { ok: true; value: ParsedUniversalPairUrl }
  | {
      ok: false
      reason: 'domain-mismatch'
      expectedScheme: string
      actualScheme: string
      message: string
    }
  | {
      ok: false
      reason: 'secret-in-url' | 'invalid'
      message: string
    }

export type CrossDevicePairingRole = 'sender' | 'receiver'
export type CrossDeviceQrHostRole = 's' | 'r'

export type CrossDevicePairingPhase =
  | 'waiting'
  | 'verifying'
  | 'sending'
  | 'receiving'
  | 'paired'
  | 'pin-mismatch'
  | 'expired'
  | 'ended'
  | 'cancelled'
  | 'failed'

export interface ParsedPairingCode {
  sessionId: string
  pin: string
  /** Matched URI scheme when parsed from a QR URI. */
  scheme?: string
  /** Which side created the QR code: 'r' = new device (receiver), 's' = signed-in device (sender). */
  host?: CrossDeviceQrHostRole
  relayBaseUrl?: string
}

export type ParsePairingCodeResult =
  | { ok: true; value: ParsedPairingCode }
  | {
      ok: false
      reason: 'domain-mismatch'
      expectedScheme: string
      actualScheme: string
      message: string
    }
  | {
      ok: false
      reason: 'invalid'
      message: string
    }

export interface RelayPairingMessage {
  seq: number
  role: CrossDevicePairingRole
  kind: 'pair-hello' | 'hello-reply' | 'pair-confirm' | 'confirm-reply'
  envelope: unknown
}

export type FetchLike = typeof fetch

export interface ParsePairingCodeOptions {
  /**
   * Mandatory expected QR URI scheme (e.g. `'vase-pair/v1'` or `'vase-pair:v1'`).
   * Never defaults to a shared cross-app scheme so cross-app QR scans reject immediately.
   */
  scheme: string
}

export interface RelayPairingClientOptions {
  fetchImpl?: FetchLike
  /** Path prefix on the relay server. Defaults to `'/pairing/v1'`. */
  pathPrefix?: string
}

function requirePairingScheme(scheme: string): string {
  if (typeof scheme !== 'string') {
    throw new Error('scheme is required for pairing QR domain separation')
  }
  const trimmed = scheme.trim()
  if (!trimmed || trimmed.length > 128 || /[\s?&]/.test(trimmed)) {
    throw new Error(
      'Invalid pairing QR URI scheme: must be a non-empty string without whitespace, "?", or "&"',
    )
  }
  return trimmed
}

/**
 * Returns true when `raw` is a Lotus Universal Link for device pairing
 * (`https://xpi.cash/p?...`, `https://xpi.cash/pair?...`, or
 * `https://wallet.lotus.net/pair?...`).
 */
export function isUniversalPairUrl(raw: string): boolean {
  const trimmed = String(raw ?? '').trim()
  if (!trimmed || trimmed.length > 1024) return false
  const lower = trimmed.toLowerCase()
  return (
    lower.startsWith(`${DEFAULT_UNIVERSAL_PAIR_ORIGIN}/p?`) ||
    lower.startsWith(`${DEFAULT_UNIVERSAL_PAIR_ORIGIN}/pair?`) ||
    lower.startsWith(`${DEFAULT_VASE_PAIR_BOUNCER_ORIGIN}/pair?`)
  )
}

/**
 * Builds a zero-secret short Universal Link for device pairing
 * (`https://xpi.cash/p?v=1&s=<32-hex>[&b=<custom-server>]`).
 * Never embeds the 6-digit PIN or any wallet secret in the URL.
 * Byte-for-byte compatible with Dart Vase's `buildShortUniversalPairUrl`.
 */
export function encodeUniversalPairUrl(input: {
  sessionId: string
  bouncerUrl?: string
  origin?: string
}): string {
  const sessionId = String(input.sessionId ?? '').trim().toLowerCase()
  if (!SESSION_ID_HEX_REGEX.test(sessionId)) {
    throw new Error('Pairing sessionId must be 32 lowercase hex characters')
  }
  const cleanOrigin = (input.origin ?? DEFAULT_UNIVERSAL_PAIR_ORIGIN)
    .trim()
    .replace(/\/+$/, '')
  const path = cleanOrigin === DEFAULT_UNIVERSAL_PAIR_ORIGIN ? '/p' : '/pair'
  const params = new URLSearchParams()
  params.set('v', '1')
  params.set('s', sessionId)
  const cleanBouncer = sanitizeRelayBaseUrl(input.bouncerUrl)
  if (cleanBouncer && cleanBouncer !== DEFAULT_VASE_PAIR_BOUNCER_ORIGIN) {
    params.set('b', cleanBouncer)
  }
  return `${cleanOrigin}${path}?${params.toString()}`
}

/**
 * Parses a zero-secret Lotus Universal Link for device pairing
 * (`https://xpi.cash/p?...`, `https://xpi.cash/pair?...`, or
 * `https://wallet.lotus.net/pair?...`).
 * Enforces the zero-secret invariant (rejects URLs containing `p`/`pin`/`secret`/`seed`).
 */
export function parseUniversalPairUrl(
  raw: string,
  options?: { scheme?: string },
): ParseUniversalPairUrlResult {
  const trimmed = String(raw ?? '').trim()
  if (!isUniversalPairUrl(trimmed)) {
    return { ok: false, reason: 'invalid', message: 'Not a Lotus universal pairing link' }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, reason: 'invalid', message: 'Malformed pairing URL' }
  }
  if (parsed.hash) {
    return { ok: false, reason: 'invalid', message: 'Pairing URL must not contain a fragment' }
  }
  for (const forbidden of FORBIDDEN_PAIR_URL_SECRET_PARAMS) {
    if (parsed.searchParams.has(forbidden)) {
      return {
        ok: false,
        reason: 'secret-in-url',
        message: 'Pairing link must not embed a PIN or secret in the URL',
      }
    }
  }
  const version = parsed.searchParams.get('v')
  if (version !== null && version !== '1') {
    return { ok: false, reason: 'invalid', message: `Unsupported pairing link version: ${version}` }
  }
  const actualScheme = parsed.searchParams.get('scheme')?.trim()
  if (actualScheme && options?.scheme && actualScheme !== options.scheme) {
    return {
      ok: false,
      reason: 'domain-mismatch',
      expectedScheme: options.scheme,
      actualScheme,
      message: `Pairing QR domain mismatch: expected "${options.scheme}", got "${actualScheme}"`,
    }
  }
  const sessionId = (
    parsed.searchParams.get('s') ??
    parsed.searchParams.get('session') ??
    ''
  )
    .trim()
    .toLowerCase()
  if (!SESSION_ID_HEX_REGEX.test(sessionId)) {
    return { ok: false, reason: 'invalid', message: 'Pairing link is missing a valid 32-hex session ID' }
  }
  const rawBouncer =
    parsed.searchParams.get('b') ??
    parsed.searchParams.get('bouncer') ??
    parsed.searchParams.get('r') ??
    undefined
  const relayBaseUrl = rawBouncer ? sanitizeRelayBaseUrl(rawBouncer) : undefined
  if (rawBouncer && !relayBaseUrl) {
    return { ok: false, reason: 'invalid', message: 'Pairing link contains an invalid server URL' }
  }
  return {
    ok: true,
    value: {
      sessionId,
      ...(relayBaseUrl ? { relayBaseUrl } : {}),
      ...(actualScheme ? { scheme: actualScheme } : {}),
    },
  }
}

/** Encodes a pairing session into a compact domain-separated QR URI (`<scheme>?...`). */
export function encodePairingQrUri(input: {
  scheme: string
  sessionId: string
  pin: string
  host: CrossDeviceQrHostRole
  relayBaseUrl?: string
}): string {
  const scheme = requirePairingScheme(input.scheme)
  const params = new URLSearchParams()
  params.set('s', input.sessionId)
  params.set('p', input.pin)
  params.set('m', input.host)
  const relay = sanitizeRelayBaseUrl(input.relayBaseUrl)
  if (relay) {
    params.set('r', relay)
  }
  return `${scheme}?${params.toString()}`
}

/** Formats a copyable manual pairing code (`<sessionId>-<pin>`). */
export function formatManualPairingCode(
  sessionId: string,
  pin: string,
): string {
  return `${sessionId}-${pin}`
}

/**
 * Parses a QR URI, combined manual code, or separate sessionId + PIN, returning
 * a structured result that explicitly distinguishes cross-app `domain-mismatch`
 * from malformed inputs.
 */
export function parsePairingCodeResult(
  rawCode: string,
  options: ParsePairingCodeOptions & { separatePin?: string },
): ParsePairingCodeResult {
  const expectedScheme = requirePairingScheme(options.scheme)
  const trimmed = String(rawCode ?? '').trim()
  if (!trimmed || trimmed.length > 1024) {
    return { ok: false, reason: 'invalid', message: 'Empty or oversized pairing code' }
  }

  if (isUniversalPairUrl(trimmed)) {
    const universal = parseUniversalPairUrl(trimmed, { scheme: expectedScheme })
    if (!universal.ok) {
      if (universal.reason === 'domain-mismatch') {
        return universal
      }
      return { ok: false, reason: 'invalid', message: universal.message }
    }
    const pin = normalizeSyncPin(options.separatePin ?? '')
    if (!pin) {
      return {
        ok: false,
        reason: 'invalid',
        message: 'Enter the 6-digit PIN shown on the sending device',
      }
    }
    return {
      ok: true,
      value: {
        sessionId: universal.value.sessionId,
        pin,
        scheme: universal.value.scheme ?? expectedScheme,
        ...(universal.value.relayBaseUrl
          ? { relayBaseUrl: universal.value.relayBaseUrl }
          : {}),
      },
    }
  }

  const schemeMatch = QR_URI_SCHEME_PREFIX_REGEX.exec(trimmed)
  if (schemeMatch) {
    const actualScheme = schemeMatch[1]!
    if (actualScheme !== expectedScheme) {
      return {
        ok: false,
        reason: 'domain-mismatch',
        expectedScheme,
        actualScheme,
        message: `Pairing QR domain mismatch: expected "${expectedScheme}", got "${actualScheme}"`,
      }
    }
    const queryStr = trimmed.slice(actualScheme.length + 1)
    const params = new URLSearchParams(queryStr)
    const sessionId = (params.get('s') ?? '').trim().toLowerCase()
    const pin = normalizeSyncPin(params.get('p') ?? options.separatePin ?? '')
    if (!SESSION_ID_HEX_REGEX.test(sessionId) || !pin) {
      return {
        ok: false,
        reason: 'invalid',
        message: 'Pairing QR URI is missing a valid sessionId or 6-digit PIN',
      }
    }
    const hostParam = params.get('m')
    const host: CrossDeviceQrHostRole | undefined =
      hostParam === 'r' || hostParam === 's' ? hostParam : undefined
    const relayBaseUrl = sanitizeRelayBaseUrl(params.get('r') ?? undefined)
    return {
      ok: true,
      value: {
        sessionId,
        pin,
        scheme: actualScheme,
        ...(host ? { host } : {}),
        ...(relayBaseUrl ? { relayBaseUrl } : {}),
      },
    }
  }

  // Combined `<32-hex>[-: ]<6-digits>`
  const combinedMatch = /^([0-9a-fA-F]{32})[\s:-]+(\d{6})$/.exec(trimmed)
  if (combinedMatch) {
    const sessionId = combinedMatch[1]!.toLowerCase()
    const pin = normalizeSyncPin(combinedMatch[2]!)
    if (pin) return { ok: true, value: { sessionId, pin } }
  }

  // Session ID alone with separate PIN input
  const lower = trimmed.toLowerCase()
  if (SESSION_ID_HEX_REGEX.test(lower)) {
    const pin = normalizeSyncPin(options.separatePin ?? '')
    if (pin) return { ok: true, value: { sessionId: lower, pin } }
  }

  return { ok: false, reason: 'invalid', message: 'Unrecognized pairing code format' }
}

/**
 * Convenience wrapper around `parsePairingCodeResult` returning the parsed code
 * or `null` on invalid input / domain mismatch.
 */
export function parsePairingCode(
  rawCode: string,
  options: ParsePairingCodeOptions & { separatePin?: string },
): ParsedPairingCode | null {
  const res = parsePairingCodeResult(rawCode, options)
  return res.ok ? res.value : null
}

/** Quick check for QR camera scanners. Requires the caller's expected `scheme`. */
export function isCrossDevicePairingQr(
  raw: string,
  options: ParsePairingCodeOptions,
): boolean {
  return parsePairingCodeResult(raw, options).ok
}

export class RelayPairingClient {
  readonly relayBaseUrl: string
  readonly pathPrefix: string
  private readonly fetchImpl: FetchLike

  constructor(
    relayBaseUrl: string,
    fetchOrOptions?: FetchLike | RelayPairingClientOptions,
  ) {
    const clean = sanitizeRelayBaseUrl(relayBaseUrl)
    if (!clean) {
      throw new Error('Invalid pairing relay base URL')
    }
    this.relayBaseUrl = clean
    const opts: RelayPairingClientOptions =
      typeof fetchOrOptions === 'function'
        ? { fetchImpl: fetchOrOptions }
        : (fetchOrOptions ?? {})
    const rawPrefix = opts.pathPrefix ?? DEFAULT_RELAY_PAIRING_PATH
    this.pathPrefix =
      '/' + rawPrefix.replace(/^\/+/, '').replace(/\/+$/, '')
    this.fetchImpl =
      opts.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
  }

  private sessionsUrl(): string {
    return `${this.relayBaseUrl}${this.pathPrefix}/sessions`
  }

  async createSession(
    signal?: AbortSignal,
  ): Promise<{ sessionId: string; expiresInSecs: number }> {
    const res = await this.fetchImpl(this.sessionsUrl(), {
      method: 'POST',
      headers: { Accept: 'application/json' },
      signal,
    })
    if (!res.ok) {
      throw new Error(`Failed to create pairing session (${res.status})`)
    }
    const data = (await res.json()) as {
      session_id?: unknown
      expires_in_secs?: unknown
    }
    if (
      typeof data?.session_id !== 'string' ||
      !SESSION_ID_HEX_REGEX.test(data.session_id)
    ) {
      throw new Error('Relay returned malformed pairing session id')
    }
    const expiresInSecs =
      typeof data.expires_in_secs === 'number' && data.expires_in_secs > 0
        ? data.expires_in_secs
        : Math.round(SYNC_PAIRING_TTL_MS / 1000)
    return { sessionId: data.session_id, expiresInSecs }
  }

  async postMessage(
    sessionId: string,
    body: {
      role: CrossDevicePairingRole
      kind: 'pair-hello' | 'hello-reply' | 'pair-confirm' | 'confirm-reply'
      envelope: unknown
    },
    signal?: AbortSignal,
  ): Promise<{ seq: number; status: number }> {
    const res = await this.fetchImpl(
      `${this.sessionsUrl()}/${encodeURIComponent(sessionId)}/messages`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(body),
        signal,
      },
    )
    if (!res.ok) {
      return { seq: 0, status: res.status }
    }
    const data = (await res.json().catch(() => ({}))) as { seq?: unknown }
    return {
      seq: typeof data.seq === 'number' ? data.seq : 0,
      status: res.status,
    }
  }

  async pollMessages(
    sessionId: string,
    role: CrossDevicePairingRole,
    after: number,
    signal?: AbortSignal,
  ): Promise<{ messages: RelayPairingMessage[]; status: number }> {
    const res = await this.fetchImpl(
      `${this.sessionsUrl()}/${encodeURIComponent(
        sessionId,
      )}/messages?role=${role}&after=${after}`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal,
      },
    )
    if (!res.ok) {
      return { messages: [], status: res.status }
    }
    const data = (await res.json().catch(() => ({}))) as {
      messages?: unknown
    }
    const messages = Array.isArray(data?.messages)
      ? (data.messages as RelayPairingMessage[])
      : []
    return { messages, status: res.status }
  }

  async deleteSession(sessionId: string): Promise<void> {
    try {
      await this.fetchImpl(
        `${this.sessionsUrl()}/${encodeURIComponent(sessionId)}`,
        { method: 'DELETE' },
      )
    } catch {
      // Best-effort cleanup; server TTL guarantees expiry.
    }
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve()
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function waitForMessageKind(
  client: RelayPairingClient,
  sessionId: string,
  role: CrossDevicePairingRole,
  expectedKind: RelayPairingMessage['kind'],
  state: { lastSeq: number },
  options: {
    deadlineMs: number
    pollIntervalMs: number
    signal?: AbortSignal
  },
): Promise<
  | { ok: true; message: RelayPairingMessage }
  | { ok: false; reason: 'expired' | 'cancelled' | 'failed' }
> {
  while (!options.signal?.aborted) {
    if (Date.now() > options.deadlineMs) {
      return { ok: false, reason: 'expired' }
    }
    let poll: { messages: RelayPairingMessage[]; status: number }
    try {
      poll = await client.pollMessages(
        sessionId,
        role,
        state.lastSeq,
        options.signal,
      )
    } catch {
      if (options.signal?.aborted) return { ok: false, reason: 'cancelled' }
      return { ok: false, reason: 'failed' }
    }
    if (poll.status === 404) {
      return { ok: false, reason: 'expired' }
    }
    if (poll.status >= 400 && poll.status !== 429) {
      return { ok: false, reason: 'failed' }
    }
    for (const msg of poll.messages) {
      if (typeof msg.seq === 'number' && msg.seq > state.lastSeq) {
        state.lastSeq = msg.seq
      }
      if (msg.kind === expectedKind) {
        return { ok: true, message: msg }
      }
    }
    await sleep(options.pollIntervalMs, options.signal)
  }
  return { ok: false, reason: 'cancelled' }
}

/**
 * Runs the **receiver** side of cross-device CPace pairing over the relay
 * rendezvous. Requires `appDomain` for mandatory cryptographic domain separation.
 */
export async function receiveAccountOverRelay(options: {
  client: RelayPairingClient
  sessionId: string
  pin: string
  /** Mandatory application domain separator (e.g. `"vase-pair/v1"`). */
  appDomain: string
  cipher?: SyncPairingCipher
  signal?: AbortSignal
  pollIntervalMs?: number
  timeoutMs?: number
  onPhase?: (phase: CrossDevicePairingPhase) => void
}): Promise<SyncReceiveResult> {
  const appDomain = requireAppDomain(options.appDomain)
  const pollIntervalMs = options.pollIntervalMs ?? CROSS_DEVICE_POLL_INTERVAL_MS
  const deadlineMs = Date.now() + (options.timeoutMs ?? SYNC_PAIRING_TTL_MS)
  const cursor = { lastSeq: 0 }

  options.onPhase?.('waiting')

  const result = await receiveSyncBundle(
    options.pin,
    async (
      type: 'pair-hello' | 'pair-confirm',
      payload?: SyncConfirmRequest,
    ) => {
      if (options.signal?.aborted) {
        return { ok: false, reason: 'expired' as SyncPairingFailure }
      }
      if (type === 'pair-confirm') {
        options.onPhase?.('verifying')
      }
      const post = await options.client.postMessage(
        options.sessionId,
        {
          role: 'receiver',
          kind: type,
          envelope: payload ?? {},
        },
        options.signal,
      )
      if (post.status === 404) {
        return { ok: false, reason: 'expired' as SyncPairingFailure }
      }
      if (post.status >= 400) {
        return { ok: false, reason: 'failed' as SyncPairingFailure }
      }

      const expectedReplyKind =
        type === 'pair-hello' ? 'hello-reply' : 'confirm-reply'
      const waited = await waitForMessageKind(
        options.client,
        options.sessionId,
        'receiver',
        expectedReplyKind,
        cursor,
        {
          deadlineMs,
          pollIntervalMs,
          signal: options.signal,
        },
      )
      if (!waited.ok) {
        return {
          ok: false,
          reason:
            waited.reason === 'expired'
              ? ('expired' as SyncPairingFailure)
              : ('failed' as SyncPairingFailure),
        }
      }
      if (expectedReplyKind === 'confirm-reply') {
        options.onPhase?.('receiving')
      }
      return waited.message.envelope
    },
    { appDomain, cipher: options.cipher },
  )

  if (result.ok) {
    options.onPhase?.('paired')
    void options.client.deleteSession(options.sessionId)
  } else if (options.signal?.aborted) {
    options.onPhase?.('cancelled')
  } else if (result.reason === 'pin-mismatch') {
    options.onPhase?.('pin-mismatch')
  } else if (result.reason === 'expired') {
    options.onPhase?.('expired')
  } else {
    options.onPhase?.('failed')
  }

  return result
}

export interface CrossDeviceSenderResult {
  ok: boolean
  phase: CrossDevicePairingPhase
}

/**
 * Runs the **sender** side of cross-device CPace pairing over the relay
 * rendezvous. Requires `appDomain` for mandatory cryptographic domain separation.
 * Encrypts and sends `bundle` ONLY after the receiver proves knowledge of `pin`
 * under the same `appDomain`.
 */
export async function sendAccountOverRelay(options: {
  client: RelayPairingClient
  sessionId: string
  pin: string
  bundle: SyncPairingBundlePayload
  /** Mandatory application domain separator (e.g. `"vase-pair/v1"`). */
  appDomain: string
  cipher?: SyncPairingCipher
  signal?: AbortSignal
  pollIntervalMs?: number
  timeoutMs?: number
  onPhase?: (phase: CrossDevicePairingPhase) => void
  onNewPin?: (pin: string) => void
}): Promise<CrossDeviceSenderResult> {
  const appDomain = requireAppDomain(options.appDomain)
  const pollIntervalMs = options.pollIntervalMs ?? CROSS_DEVICE_POLL_INTERVAL_MS
  const deadlineMs = Date.now() + (options.timeoutMs ?? SYNC_PAIRING_TTL_MS)
  let state = createSyncSender(options.bundle, {
    appDomain,
    now: Date.now(),
    pin: options.pin,
    cipher: options.cipher,
  })
  const cursor = { lastSeq: 0 }

  options.onPhase?.('waiting')

  while (!options.signal?.aborted) {
    if (Date.now() > deadlineMs) {
      options.onPhase?.('expired')
      void options.client.deleteSession(options.sessionId)
      return { ok: false, phase: 'expired' }
    }

    let poll: { messages: RelayPairingMessage[]; status: number }
    try {
      poll = await options.client.pollMessages(
        options.sessionId,
        'sender',
        cursor.lastSeq,
        options.signal,
      )
    } catch {
      if (options.signal?.aborted) {
        options.onPhase?.('cancelled')
        return { ok: false, phase: 'cancelled' }
      }
      options.onPhase?.('failed')
      return { ok: false, phase: 'failed' }
    }

    if (poll.status === 404) {
      options.onPhase?.('expired')
      return { ok: false, phase: 'expired' }
    }
    if (poll.status >= 400 && poll.status !== 429) {
      options.onPhase?.('failed')
      return { ok: false, phase: 'failed' }
    }

    for (const msg of poll.messages) {
      if (typeof msg.seq === 'number' && msg.seq > cursor.lastSeq) {
        cursor.lastSeq = msg.seq
      }
      if (msg.kind === 'pair-hello') {
        options.onPhase?.('verifying')
        const next = syncSenderHello(state)
        await options.client.postMessage(
          options.sessionId,
          {
            role: 'sender',
            kind: 'hello-reply',
            envelope: next.reply,
          },
          options.signal,
        )
        if (!next.state) {
          options.onPhase?.('expired')
          void options.client.deleteSession(options.sessionId)
          return { ok: false, phase: 'expired' }
        }
        state = next.state
      } else if (msg.kind === 'pair-confirm') {
        options.onPhase?.('sending')
        const next = syncSenderConfirm(state, msg.envelope)
        await options.client.postMessage(
          options.sessionId,
          {
            role: 'sender',
            kind: 'confirm-reply',
            envelope: next.reply,
          },
          options.signal,
        )
        if (next.outcome === 'sent') {
          options.onPhase?.('paired')
          return { ok: true, phase: 'paired' }
        }
        if (next.outcome === 'new-pin' && next.state) {
          state = next.state
          options.onPhase?.('pin-mismatch')
          options.onNewPin?.(state.pin)
          continue
        }
        if (next.outcome === 'stale') {
          continue
        }
        const terminalPhase: CrossDevicePairingPhase =
          next.outcome === 'expired' ? 'expired' : 'ended'
        options.onPhase?.(terminalPhase)
        void options.client.deleteSession(options.sessionId)
        return { ok: false, phase: terminalPhase }
      }
    }

    await sleep(pollIntervalMs, options.signal)
  }

  options.onPhase?.('cancelled')
  return { ok: false, phase: 'cancelled' }
}

/** Creates a new relay pairing session + random 6-digit PIN for either host role. */
export async function startCrossDevicePairingSession(options: {
  client: RelayPairingClient
  host: CrossDeviceQrHostRole
  /** Mandatory QR URI scheme (e.g. `"vase-pair/v1"` or `"vase-pair:v1"`). */
  scheme: string
  signal?: AbortSignal
}): Promise<{
  sessionId: string
  pin: string
  scheme: string
  qrUri: string
  universalPairUrl: string
  manualCode: string
  expiresInSecs: number
}> {
  const scheme = requirePairingScheme(options.scheme)
  const { sessionId, expiresInSecs } = await options.client.createSession(
    options.signal,
  )
  const pin = generateSyncPin()
  const qrUri = encodePairingQrUri({
    scheme,
    sessionId,
    pin,
    host: options.host,
    relayBaseUrl: options.client.relayBaseUrl,
  })
  const universalPairUrl = encodeUniversalPairUrl({
    sessionId,
    bouncerUrl: options.client.relayBaseUrl,
  })
  const manualCode = formatManualPairingCode(sessionId, pin)
  return {
    sessionId,
    pin,
    scheme,
    qrUri,
    universalPairUrl,
    manualCode,
    expiresInSecs,
  }
}
