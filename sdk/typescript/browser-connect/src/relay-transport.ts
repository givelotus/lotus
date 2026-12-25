// End-to-end encrypted WebSocket relay transport (`lotus-relay/v1`)
// implementing `ClientWalletTransport` (docs/lotus/wallet-relay-connect.md).

import { type ClientTransportEvent, type ClientWalletTransport } from './client-transport.js'
import {
  domainAttestedOrigin,
  type OriginAttestation,
  unverifiedRelayedOrigin,
} from './origin-attestation.js'
import {
  base64UrlDecode,
  buildRelayPairingUri,
  bytesToHex,
  computeRelayAckAuth,
  computeX25519SharedSecret,
  decryptRelayEnvelope,
  DEFAULT_PAIRING_URI_BASE,
  DEFAULT_RELAY_HOST,
  derivePairingKeys,
  deriveSessionKeys,
  DIRECTION_D2W,
  DIRECTION_W2D,
  encryptRelayEnvelope,
  generateSymKey,
  generateX25519KeyPair,
  getX25519PublicKey,
  hexToBytes,
  MAX_EPOCH,
  type PairingKeys,
  parseWireEnvelopeHeader,
  RATCHET_MAX_EPOCH_MS,
  RATCHET_MAX_MESSAGES,
  ratchetDirectionalKey,
  RELAY_PROTOCOL_VERSION,
  RelayChunkAssembler,
  RelayCryptoError,
  type RelayUrlValidationOptions,
  ReplayWindow,
  type SessionKeySchedule,
  splitRelayPayloadIntoChunks,
  utf8Bytes,
  validateRelayUrl,
  zeroize,
} from './relay-crypto.js'
import {
  BROWSER_CONNECT_PROTOCOL,
  BrowserConnectError,
  type HandshakeAck,
  type RequestOptions,
} from './types.js'

const DEFAULT_RELAY_HANDSHAKE_TIMEOUT_MS = 120_000
const DEFAULT_RELAY_REQUEST_TIMEOUT_MS = 90_000
const DEFAULT_PING_INTERVAL_MS = 25_000
const DEFAULT_RATCHET_GRACE_MS = 30_000
const DEFAULT_PUBLISH_TTL_SEC = 300
const DEFAULT_RECONNECT_BASE_DELAY_MS = 250
const DEFAULT_RECONNECT_MAX_DELAY_MS = 10_000
const DEFAULT_MAX_RECONNECT_WINDOW_MS = 15 * 60 * 1000
const MAX_EPOCH_JUMP = 64

const textDecoder = new TextDecoder('utf-8', { fatal: true })

export interface RelayWebSocketLike {
  readonly readyState: number
  onopen: ((event: unknown) => void) | null
  onmessage: ((event: { readonly data: unknown }) => void) | null
  onerror: ((event: unknown) => void) | null
  onclose: ((event: { readonly code?: number; readonly reason?: string }) => void) | null
  send(data: string): void
  close(code?: number, reason?: string): void
}

export interface RelayDomainAttestationProof {
  readonly origin: string
  readonly keyId: string
  readonly signature: string
  readonly challenge?: string
}

export interface RelayDappMetadata {
  readonly name?: string
  readonly icon?: string
  readonly url?: string
}

export interface RelaySessionProposePayload {
  readonly type: 'session_propose'
  readonly version: typeof RELAY_PROTOCOL_VERSION
  readonly dappPub: string
  readonly claimedOrigin: string
  readonly requestedChains: readonly string[]
  readonly requestedMethods: readonly string[]
  readonly domainAttestation?: RelayDomainAttestationProof
  readonly metadata?: RelayDappMetadata
}

export interface RelaySessionSettlePayload {
  readonly type: 'session_settle'
  readonly version: typeof RELAY_PROTOCOL_VERSION
  readonly walletPub: string
  readonly approvedChains: readonly string[]
  readonly approvedMethods: readonly string[]
  readonly accounts?: readonly string[]
  readonly allowance?: Record<string, unknown>
  readonly walletId?: string
  readonly name?: string
  readonly icon?: string
}

export interface RelayTransportOptions extends RelayUrlValidationOptions {
  /** Relay host or full `wss://` URL (default: `relay.lotus.net`). */
  readonly relayUrl?: string
  /** Optional base URL for pairing URI (default: `https://xpi.cash/w`). */
  readonly pairingUriBaseUrl?: string
  /** Optional pre-generated 32-byte `symKey`; if omitted, generated synchronously via `crypto.getRandomValues`. */
  readonly symKey?: Uint8Array
  /** Optional deterministic X25519 private key (32 bytes) for testing. */
  readonly dappPrivateKey?: Uint8Array
  /** Claimed dapp origin (defaults to `window.location.origin` when in a browser, else `""`). */
  readonly claimedOrigin?: string
  readonly requestedChains?: readonly string[]
  readonly requestedMethods?: readonly string[]
  readonly metadata?: RelayDappMetadata
  readonly domainAttestation?: RelayDomainAttestationProof
  readonly handshakeTimeoutMs?: number
  readonly requestTimeoutMs?: number
  readonly pingIntervalMs?: number
  readonly reconnectBaseDelayMs?: number
  readonly reconnectMaxDelayMs?: number
  readonly maxReconnectWindowMs?: number
  readonly ratchetMaxMessages?: number
  readonly ratchetMaxEpochMs?: number
  readonly ratchetGraceMs?: number
  readonly now?: () => number
  readonly createWebSocket?: (url: string) => RelayWebSocketLike
}

interface PendingRelayRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

interface InboundEpochKey {
  key: Uint8Array
  graceTimer?: ReturnType<typeof setTimeout>
}

function generateId(prefix = 'req'): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}-${globalThis.crypto.randomUUID()}`
  }
  const bytes = new Uint8Array(12)
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256)
    }
  }
  return `${prefix}-${bytesToHex(bytes)}`
}

function serializeRelayJson(value: unknown): string {
  return JSON.stringify(value, (_key, val: unknown) =>
    typeof val === 'bigint' ? val.toString(10) : val,
  )
}

function extractErrorMessage(error: unknown, fallback: string): string {
  if (typeof error === 'string' && error.trim().length > 0) return error
  if (error && typeof error === 'object' && 'message' in error) {
    const msg = (error as { message?: unknown }).message
    if (typeof msg === 'string' && msg.trim().length > 0) return msg
  }
  return fallback
}

function unrefTimer(timer: unknown): void {
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    const fn = (timer as { unref?: unknown }).unref
    if (typeof fn === 'function') {
      fn.call(timer)
    }
  }
}

function defaultClaimedOrigin(): string {
  if (typeof window !== 'undefined' && typeof window.location?.origin === 'string') {
    return window.location.origin
  }
  return ''
}

function defaultCreateWebSocket(url: string): RelayWebSocketLike {
  if (typeof globalThis.WebSocket !== 'function') {
    throw new BrowserConnectError(
      'UNSUPPORTED_ENVIRONMENT',
      'WebSocket is not available in this environment.',
    )
  }
  return new globalThis.WebSocket(url) as unknown as RelayWebSocketLike
}

/**
 * Dapp-side `lotus-relay/v1` transport implementing `ClientWalletTransport`.
 *
 * Key properties:
 * - Generates `symKey` and `pairingUri` **synchronously** in the constructor so
 *   calling `window.open` / navigating to `https://xpi.cash/w#...` stays within
 *   Safari's synchronous click/tap gesture window.
 * - Enforces relay URL allowlist (rejects `ws://` non-localhost & private IPs).
 * - Performs PSK-bound X25519 + HKDF-SHA256 + AES-256-GCM handshake, rotates
 *   from `pairTopic` to `sessionTopic`, unsubscribes from `pairTopic`, and
 *   zeroizes `symKey`, pairing keys, ephemeral X25519 private key, and `ss`.
 * - Enforces reflection rejection, 64-bit sliding replay window, duplicate-`seq`
 *   immediate session kill switch, symmetric key ratchet, and 256B bucket padding.
 */
export class RelayTransport implements ClientWalletTransport {
  readonly relayHost: string
  readonly relayOrigin: string
  readonly relayWsUrl: string
  readonly isDefaultRelay: boolean
  readonly pairingUri: string
  readonly pairTopic: string
  readonly claimedOrigin: string

  private readonly requestedChains: readonly string[]
  private readonly requestedMethods: readonly string[]
  private readonly dappMetadata: RelayDappMetadata | undefined
  private readonly domainAttestation: RelayDomainAttestationProof | undefined
  private readonly handshakeTimeoutMs: number
  private readonly defaultRequestTimeoutMs: number
  private readonly pingIntervalMs: number
  private readonly reconnectBaseDelayMs: number
  private readonly reconnectMaxDelayMs: number
  private readonly maxReconnectWindowMs: number
  private readonly ratchetMaxMessages: number
  private readonly ratchetMaxEpochMs: number
  private readonly ratchetGraceMs: number
  private readonly now: () => number
  private readonly createWebSocket: (url: string) => RelayWebSocketLike

  // Pairing-phase secrets (zeroized immediately upon session_settle or close).
  private symKey: Uint8Array | undefined
  private pairingKeys: PairingKeys | undefined
  private dappPriv: Uint8Array | undefined
  private dappPub: Uint8Array | undefined

  // Session-phase state (populated after session_settle, zeroized on close).
  private sessionTopicBytes: Uint8Array | undefined
  private activeSessionTopic: string | undefined
  private activeSasCode: string | undefined
  private outboundKey: Uint8Array | undefined
  private outboundEpoch = 0
  private outboundSeq = 0n
  private outboundEpochStartedAt = 0
  private outboundEpochMsgCount = 0

  private readonly inboundEpochKeys = new Map<number, InboundEpochKey>()
  private highestInboundEpoch = 0
  private relayAuthKey: Uint8Array | undefined
  private readonly replayWindow = new ReplayWindow()
  private readonly chunkAssembler = new RelayChunkAssembler()

  private ws: RelayWebSocketLike | undefined
  private pingTimer: ReturnType<typeof setInterval> | undefined
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined
  private reconnectAttempt = 0
  private reconnectWindowStartedAt: number | undefined
  private readonly outboundQueue: Array<Record<string, unknown>> = []
  private lifecycleListenersAttached = false
  private isClosed = false
  private handshakeComplete = false
  private ackMetadata: HandshakeAck | undefined
  private attestation: OriginAttestation
  private connectPromise: Promise<HandshakeAck> | undefined
  private resolveHandshake: ((ack: HandshakeAck) => void) | undefined
  private rejectHandshake: ((err: Error) => void) | undefined
  private handshakeTimer: ReturnType<typeof setTimeout> | undefined

  private readonly pending = new Map<string, PendingRelayRequest>()
  private readonly listeners = new Set<(event: ClientTransportEvent) => void>()

  constructor(options: RelayTransportOptions = {}) {
    const validated = validateRelayUrl(options.relayUrl ?? DEFAULT_RELAY_HOST, {
      allowInsecureLocalhost: options.allowInsecureLocalhost,
    })
    this.relayHost = validated.host
    this.relayOrigin = validated.origin
    this.relayWsUrl = validated.wsUrl
    this.isDefaultRelay = validated.isDefaultRelay

    // Synchronous symKey generation (never async, safe before Safari tap gesture).
    const symKey = options.symKey ? new Uint8Array(options.symKey) : generateSymKey()
    this.symKey = symKey
    this.pairingKeys = derivePairingKeys(symKey)
    this.pairTopic = this.pairingKeys.pairTopic
    this.pairingUri = buildRelayPairingUri({
      symKey,
      relayHost: this.relayHost,
      baseUrl: options.pairingUriBaseUrl ?? DEFAULT_PAIRING_URI_BASE,
      allowInsecureLocalhost: options.allowInsecureLocalhost,
    })

    if (options.dappPrivateKey) {
      this.dappPriv = new Uint8Array(options.dappPrivateKey)
      this.dappPub = getX25519PublicKey(this.dappPriv)
    }

    this.claimedOrigin = options.claimedOrigin ?? defaultClaimedOrigin()
    this.requestedChains = [...(options.requestedChains ?? [])]
    this.requestedMethods = [
      ...(options.requestedMethods ?? ['wallet_authenticate', 'wallet_fulfillIntent']),
    ]
    this.dappMetadata = options.metadata
    this.domainAttestation = options.domainAttestation
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? DEFAULT_RELAY_HANDSHAKE_TIMEOUT_MS
    this.defaultRequestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_RELAY_REQUEST_TIMEOUT_MS
    this.pingIntervalMs = options.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS
    this.reconnectBaseDelayMs = Math.max(
      0,
      options.reconnectBaseDelayMs ?? DEFAULT_RECONNECT_BASE_DELAY_MS,
    )
    this.reconnectMaxDelayMs = Math.max(
      this.reconnectBaseDelayMs,
      options.reconnectMaxDelayMs ?? DEFAULT_RECONNECT_MAX_DELAY_MS,
    )
    this.maxReconnectWindowMs = Math.max(
      0,
      options.maxReconnectWindowMs ?? DEFAULT_MAX_RECONNECT_WINDOW_MS,
    )
    this.ratchetMaxMessages = options.ratchetMaxMessages ?? RATCHET_MAX_MESSAGES
    this.ratchetMaxEpochMs = options.ratchetMaxEpochMs ?? RATCHET_MAX_EPOCH_MS
    this.ratchetGraceMs = options.ratchetGraceMs ?? DEFAULT_RATCHET_GRACE_MS
    this.now = options.now ?? (() => Date.now())
    this.createWebSocket = options.createWebSocket ?? defaultCreateWebSocket

    this.attestation = options.domainAttestation
      ? domainAttestedOrigin(options.domainAttestation.origin, options.domainAttestation.keyId)
      : unverifiedRelayedOrigin(this.pairTopic, this.claimedOrigin || undefined)
  }

  get originAttestation(): OriginAttestation {
    return this.attestation
  }

  get closed(): boolean {
    return this.isClosed
  }

  get metadata(): HandshakeAck | undefined {
    return this.ackMetadata
  }

  get sessionTopic(): string | undefined {
    return this.activeSessionTopic
  }

  get sasCode(): string | undefined {
    return this.activeSasCode
  }

  get dappPublicKeyHex(): string | undefined {
    return this.dappPub ? bytesToHex(this.dappPub) : undefined
  }

  private emit(event: ClientTransportEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        // Isolate listener errors.
      }
    }
  }

  private sendFrame(frame: Record<string, unknown>): void {
    if (!this.ws || this.ws.readyState !== 1) return
    this.ws.send(JSON.stringify(frame))
  }

  private zeroizePairingSecrets(): void {
    zeroize(this.symKey)
    this.symKey = undefined
    if (this.pairingKeys) {
      zeroize(this.pairingKeys.kPairD2W)
      zeroize(this.pairingKeys.kPairW2D)
      zeroize(this.pairingKeys.kPairRelayAuth)
      this.pairingKeys = undefined
    }
    zeroize(this.dappPriv)
    this.dappPriv = undefined
  }

  private zeroizeSessionSecrets(): void {
    zeroize(this.outboundKey)
    this.outboundKey = undefined
    for (const entry of this.inboundEpochKeys.values()) {
      if (entry.graceTimer) clearTimeout(entry.graceTimer)
      zeroize(entry.key)
    }
    this.inboundEpochKeys.clear()
    zeroize(this.relayAuthKey)
    this.relayAuthKey = undefined
    this.replayWindow.clear()
  }

  private killForSecurityViolation(code: string, message: string): void {
    this.emit({ type: 'security_violation', code, message })
    this.closeInternal(message, { notifyPeer: false })
  }

  private readonly onVisibilityChange = (): void => {
    if (
      typeof globalThis.document !== 'undefined' &&
      globalThis.document.visibilityState === 'visible'
    ) {
      this.triggerImmediateReconnect()
    }
  }

  private readonly onWindowOnline = (): void => {
    this.triggerImmediateReconnect()
  }

  private attachLifecycleListeners(): void {
    if (this.lifecycleListenersAttached || this.isClosed) return
    this.lifecycleListenersAttached = true
    if (typeof globalThis.document?.addEventListener === 'function') {
      globalThis.document.addEventListener('visibilitychange', this.onVisibilityChange)
    }
    if (typeof globalThis.window?.addEventListener === 'function') {
      globalThis.window.addEventListener('online', this.onWindowOnline)
    }
  }

  private detachLifecycleListeners(): void {
    if (!this.lifecycleListenersAttached) return
    this.lifecycleListenersAttached = false
    if (typeof globalThis.document?.removeEventListener === 'function') {
      globalThis.document.removeEventListener('visibilitychange', this.onVisibilityChange)
    }
    if (typeof globalThis.window?.removeEventListener === 'function') {
      globalThis.window.removeEventListener('online', this.onWindowOnline)
    }
  }

  private stopHeartbeat(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer)
      this.pingTimer = undefined
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = undefined
    }
  }

  private detachSocket(sock: RelayWebSocketLike): void {
    sock.onopen = null
    sock.onmessage = null
    sock.onerror = null
    sock.onclose = null
  }

  private handleTransientSocketDrop(sock: RelayWebSocketLike): void {
    if (this.isClosed || sock !== this.ws) return
    this.detachSocket(sock)
    this.ws = undefined
    this.stopHeartbeat()
    if (sock.readyState === 0 || sock.readyState === 1) {
      try {
        sock.close(1000, 'reconnecting')
      } catch {
        // Ignore already-closed WebSocket.
      }
    }
    if (!this.handshakeComplete) return
    this.scheduleReconnect()
  }

  private scheduleReconnect(): void {
    if (this.isClosed || !this.handshakeComplete || this.ws || this.reconnectTimer) return
    if (this.maxReconnectWindowMs <= 0) {
      this.closeInternal('Relay WebSocket closed.', { notifyPeer: false })
      return
    }
    const nowMs = this.now()
    if (this.reconnectWindowStartedAt === undefined) {
      this.reconnectWindowStartedAt = nowMs
    }
    if (nowMs - this.reconnectWindowStartedAt >= this.maxReconnectWindowMs) {
      this.closeInternal('Relay reconnect window exhausted.', { notifyPeer: false })
      return
    }
    const delayMs = Math.min(
      this.reconnectMaxDelayMs,
      this.reconnectBaseDelayMs * 2 ** this.reconnectAttempt,
    )
    this.reconnectAttempt += 1
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined
      this.openReconnectSocket()
    }, delayMs)
    unrefTimer(this.reconnectTimer)
  }

  private triggerImmediateReconnect(): void {
    if (this.isClosed || !this.handshakeComplete) return
    if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) return
    this.clearReconnectTimer()
    this.reconnectAttempt = 0
    this.openReconnectSocket()
  }

  private openReconnectSocket(): void {
    if (this.isClosed || !this.handshakeComplete || this.ws || !this.activeSessionTopic) return
    if (
      this.reconnectWindowStartedAt !== undefined &&
      this.now() - this.reconnectWindowStartedAt >= this.maxReconnectWindowMs
    ) {
      this.closeInternal('Relay reconnect window exhausted.', { notifyPeer: false })
      return
    }

    let ws: RelayWebSocketLike
    try {
      ws = this.createWebSocket(this.relayWsUrl)
    } catch {
      this.scheduleReconnect()
      return
    }
    this.ws = ws

    ws.onopen = () => {
      if (this.isClosed || this.ws !== ws || !this.activeSessionTopic) return
      this.reconnectAttempt = 0
      this.reconnectWindowStartedAt = undefined
      this.sendFrame({
        type: 'subscribe',
        id: generateId('sub'),
        topic: this.activeSessionTopic,
        afterSeq: 0,
      })
      this.startHeartbeat()
      while (
        this.outboundQueue.length > 0 &&
        this.ws === ws &&
        ws.readyState === 1 &&
        !this.isClosed
      ) {
        const frame = this.outboundQueue.shift()
        if (frame) this.sendFrame(frame)
      }
    }

    ws.onmessage = event => {
      if (this.ws !== ws) return
      void this.handleRawSocketMessage(event.data).catch(() => {
        // Malformed frames are dropped; security violations trigger kill switch explicitly.
      })
    }

    ws.onerror = () => {
      this.handleTransientSocketDrop(ws)
    }

    ws.onclose = () => {
      this.handleTransientSocketDrop(ws)
    }
  }

  private closeInternal(reason?: string, { notifyPeer = true } = {}): void {
    if (this.isClosed) return
    this.isClosed = true

    if (this.handshakeTimer) {
      clearTimeout(this.handshakeTimer)
      this.handshakeTimer = undefined
    }
    this.stopHeartbeat()
    this.clearReconnectTimer()
    this.detachLifecycleListeners()
    this.outboundQueue.length = 0

    if (notifyPeer && this.handshakeComplete && this.ws && this.ws.readyState === 1) {
      // Best-effort encrypted connection-closed notification before tearing down.
      void this.sendEncryptedSessionPayload({
        protocol: BROWSER_CONNECT_PROTOCOL,
        type: 'connection-closed',
      }).catch(() => {})
    }

    if (this.ws && this.ws.readyState === 1) {
      if (this.activeSessionTopic) {
        this.sendFrame({
          type: 'unsubscribe',
          id: generateId('unsub'),
          topic: this.activeSessionTopic,
        })
      } else {
        this.sendFrame({
          type: 'unsubscribe',
          id: generateId('unsub'),
          topic: this.pairTopic,
        })
      }
    }

    if (this.rejectHandshake && !this.handshakeComplete) {
      const reject = this.rejectHandshake
      this.rejectHandshake = undefined
      this.resolveHandshake = undefined
      reject(
        new BrowserConnectError(
          'CONNECTION_CLOSED',
          reason ?? 'Relay connection closed before handshake completed.',
        ),
      )
    }

    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer)
      this.pending.delete(id)
      entry.reject(
        new BrowserConnectError(
          'CONNECTION_CLOSED',
          reason ?? 'Relay session closed before completing the request.',
        ),
      )
    }

    this.zeroizePairingSecrets()
    this.zeroizeSessionSecrets()

    if (this.ws) {
      const sock = this.ws
      this.ws = undefined
      sock.onopen = null
      sock.onmessage = null
      sock.onerror = null
      sock.onclose = null
      try {
        sock.close(1000, reason ?? 'closed')
      } catch {
        // Ignore already-closed WebSocket.
      }
    }

    this.emit({ type: 'closed', reason })
    this.listeners.clear()
  }

  connect(): Promise<HandshakeAck> {
    if (this.handshakeComplete && this.ackMetadata) {
      return Promise.resolve(this.ackMetadata)
    }
    if (this.connectPromise) {
      return this.connectPromise
    }
    if (this.isClosed) {
      return Promise.reject(
        new BrowserConnectError('CONNECTION_CLOSED', 'Relay transport is closed.'),
      )
    }

    this.connectPromise = new Promise<HandshakeAck>((resolve, reject) => {
      this.resolveHandshake = resolve
      this.rejectHandshake = reject

      this.handshakeTimer = setTimeout(() => {
        if (this.handshakeComplete || this.isClosed) return
        const err = new BrowserConnectError(
          'HANDSHAKE_TIMEOUT',
          'Timed out waiting for wallet session_settle over relay.',
        )
        const rejectFn = this.rejectHandshake
        this.rejectHandshake = undefined
        this.resolveHandshake = undefined
        this.closeInternal(err.message, { notifyPeer: false })
        rejectFn?.(err)
      }, this.handshakeTimeoutMs)

      let ws: RelayWebSocketLike
      try {
        ws = this.createWebSocket(this.relayWsUrl)
      } catch (err) {
        clearTimeout(this.handshakeTimer)
        this.handshakeTimer = undefined
        this.rejectHandshake = undefined
        this.resolveHandshake = undefined
        this.closeInternal('Failed to open relay WebSocket.', { notifyPeer: false })
        reject(
          err instanceof BrowserConnectError
            ? err
            : new BrowserConnectError('CONNECTION_CLOSED', 'Failed to open relay WebSocket.', err),
        )
        return
      }
      this.ws = ws

      ws.onopen = () => {
        if (this.ws !== ws || this.isClosed) return
        void this.handleSocketOpen().catch(err => {
          const rejectFn = this.rejectHandshake
          this.rejectHandshake = undefined
          this.resolveHandshake = undefined
          this.closeInternal(
            err instanceof Error ? err.message : 'Failed to publish session_propose.',
            { notifyPeer: false },
          )
          rejectFn?.(
            err instanceof BrowserConnectError
              ? err
              : new BrowserConnectError(
                  'CONNECTION_CLOSED',
                  err instanceof Error ? err.message : 'Relay handshake failed.',
                  err,
                ),
          )
        })
      }

      ws.onmessage = event => {
        if (this.ws !== ws) return
        void this.handleRawSocketMessage(event.data).catch(() => {
          // Malformed frames are dropped; security violations trigger kill switch explicitly.
        })
      }

      ws.onerror = () => {
        if (this.ws !== ws || this.isClosed) return
        if (!this.handshakeComplete) {
          const rejectFn = this.rejectHandshake
          this.rejectHandshake = undefined
          this.resolveHandshake = undefined
          this.closeInternal('Relay WebSocket error during handshake.', { notifyPeer: false })
          rejectFn?.(
            new BrowserConnectError(
              'CONNECTION_CLOSED',
              'Relay WebSocket error during handshake.',
            ),
          )
          return
        }
        this.handleTransientSocketDrop(ws)
      }

      ws.onclose = closeEvent => {
        if (this.ws !== ws || this.isClosed) return
        if (!this.handshakeComplete) {
          this.closeInternal(
            closeEvent?.reason || 'Relay WebSocket closed.',
            { notifyPeer: false },
          )
          return
        }
        this.handleTransientSocketDrop(ws)
      }
    })

    return this.connectPromise
  }

  private async handleSocketOpen(): Promise<void> {
    if (this.isClosed || !this.pairingKeys) return

    // Subscribe to pairTopic first so we never miss a fast session_settle.
    this.sendFrame({
      type: 'subscribe',
      id: generateId('sub'),
      topic: this.pairTopic,
      afterSeq: 0,
    })

    if (!this.dappPriv || !this.dappPub) {
      const kp = generateX25519KeyPair()
      this.dappPriv = kp.privateKey
      this.dappPub = kp.publicKey
    }

    const propose: RelaySessionProposePayload = {
      type: 'session_propose',
      version: RELAY_PROTOCOL_VERSION,
      dappPub: bytesToHex(this.dappPub),
      claimedOrigin: this.claimedOrigin,
      requestedChains: this.requestedChains,
      requestedMethods: this.requestedMethods,
      ...(this.domainAttestation ? { domainAttestation: this.domainAttestation } : {}),
      ...(this.dappMetadata ? { metadata: this.dappMetadata } : {}),
    }

    const encrypted = await encryptRelayEnvelope({
      key: this.pairingKeys.kPairD2W,
      topicBytes: this.pairingKeys.pairTopicBytes,
      direction: DIRECTION_D2W,
      epoch: 0,
      seq: 0n,
      plaintext: utf8Bytes(JSON.stringify(propose)),
    })

    if (this.isClosed) return

    this.sendFrame({
      type: 'publish',
      id: generateId('pub'),
      topic: this.pairTopic,
      payload: encrypted.wireEnvelopeBase64Url,
      ttlSec: DEFAULT_PUBLISH_TTL_SEC,
    })

    this.startHeartbeat()
  }

  private startHeartbeat(): void {
    if (this.pingTimer) clearInterval(this.pingTimer)
    this.pingTimer = setInterval(() => {
      if (this.isClosed) return
      this.sendFrame({ type: 'ping', ts: this.now() })
    }, this.pingIntervalMs)
    unrefTimer(this.pingTimer)
  }

  private async handleRawSocketMessage(raw: unknown): Promise<void> {
    if (this.isClosed || typeof raw !== 'string') return
    let frame: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
      frame = parsed as Record<string, unknown>
    } catch {
      return
    }

    if (frame.type !== 'message') return
    const topic = frame.topic
    const payloadB64 = frame.payload
    const relaySeq = frame.relaySeq
    if (typeof topic !== 'string' || typeof payloadB64 !== 'string') return

    let wireEnvelope: Uint8Array
    try {
      wireEnvelope = base64UrlDecode(payloadB64)
    } catch {
      return
    }

    if (!this.handshakeComplete && topic === this.pairTopic) {
      await this.handlePairingMessage(wireEnvelope, relaySeq)
      return
    }

    if (this.handshakeComplete && topic === this.activeSessionTopic) {
      await this.handleSessionMessage(wireEnvelope, relaySeq)
    }
  }

  private async handlePairingMessage(
    wireEnvelope: Uint8Array,
    relaySeq: unknown,
  ): Promise<void> {
    if (!this.pairingKeys || !this.symKey || !this.dappPriv || !this.dappPub) return

    let header
    try {
      header = parseWireEnvelopeHeader(wireEnvelope)
    } catch {
      return
    }

    // Ignore our own reflected session_propose (direction 0x01).
    if (header.direction !== DIRECTION_W2D) return

    let decrypted
    try {
      decrypted = await decryptRelayEnvelope({
        key: this.pairingKeys.kPairW2D,
        topicBytes: this.pairingKeys.pairTopicBytes,
        expectedDirection: DIRECTION_W2D,
        wireEnvelope,
      })
    } catch {
      return
    }

    let settle: RelaySessionSettlePayload
    try {
      const parsed: unknown = JSON.parse(textDecoder.decode(decrypted.plaintext))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
      settle = parsed as RelaySessionSettlePayload
    } catch {
      return
    }

    if (
      settle.type !== 'session_settle' ||
      settle.version !== RELAY_PROTOCOL_VERSION ||
      typeof settle.walletPub !== 'string' ||
      !/^[0-9a-fA-F]{64}$/.test(settle.walletPub)
    ) {
      return
    }

    // Ack pairing delivery before tearing down pairTopic.
    if (typeof relaySeq === 'number' || typeof relaySeq === 'bigint') {
      this.sendFrame({
        type: 'ack',
        topic: this.pairTopic,
        relaySeq: Number(relaySeq),
        auth: computeRelayAckAuth(
          this.pairingKeys.kPairRelayAuth,
          this.pairingKeys.pairTopicBytes,
          relaySeq,
        ),
      })
    }

    let ss: Uint8Array
    let schedule: SessionKeySchedule
    try {
      const walletPubBytes = hexToBytes(settle.walletPub)
      ss = computeX25519SharedSecret(this.dappPriv, walletPubBytes)
      schedule = deriveSessionKeys({
        symKey: this.symKey,
        sharedSecret: ss,
        pairTopicBytes: this.pairingKeys.pairTopicBytes,
        dappPub: this.dappPub,
        walletPub: walletPubBytes,
        relayOrigin: this.relayOrigin,
        claimedOrigin: this.claimedOrigin,
      })
    } catch (err) {
      const rejectFn = this.rejectHandshake
      this.rejectHandshake = undefined
      this.resolveHandshake = undefined
      const msg =
        err instanceof RelayCryptoError
          ? err.message
          : 'Failed to derive relay session keys.'
      this.closeInternal(msg, { notifyPeer: false })
      rejectFn?.(new BrowserConnectError('HANDSHAKE_REJECTED', msg, err))
      return
    }

    // Zeroize shared secret immediately after key schedule derivation.
    zeroize(ss)

    // Activate session keys & rotate to sessionTopic.
    this.sessionTopicBytes = schedule.sessionTopicBytes
    this.activeSessionTopic = schedule.sessionTopic
    this.activeSasCode = schedule.sasCode
    this.outboundKey = schedule.kD2W
    this.outboundEpoch = 0
    this.outboundSeq = 0n
    this.outboundEpochStartedAt = this.now()
    this.outboundEpochMsgCount = 0

    this.inboundEpochKeys.set(0, { key: schedule.kW2D })
    this.highestInboundEpoch = 0
    this.relayAuthKey = schedule.kRelayAuth

    // Update originAttestation with the real sessionTopic as sessionId when unverified.
    if (this.attestation.kind === 'unverified-relayed') {
      this.attestation = unverifiedRelayedOrigin(
        schedule.sessionTopic,
        this.claimedOrigin || undefined,
      )
    }

    // Mandatory topic rotation: subscribe to sessionTopic, unsubscribe from pairTopic,
    // and zeroize all pairing-phase secrets + ephemeral X25519 private key.
    this.sendFrame({
      type: 'subscribe',
      id: generateId('sub'),
      topic: schedule.sessionTopic,
      afterSeq: 0,
    })
    this.sendFrame({
      type: 'unsubscribe',
      id: generateId('unsub'),
      topic: this.pairTopic,
    })
    this.zeroizePairingSecrets()

    this.handshakeComplete = true
    this.attachLifecycleListeners()
    if (this.handshakeTimer) {
      clearTimeout(this.handshakeTimer)
      this.handshakeTimer = undefined
    }

    const ack: HandshakeAck = {
      protocol: BROWSER_CONNECT_PROTOCOL,
      type: 'handshake-ack',
      supportedChains: Array.isArray(settle.approvedChains) ? [...settle.approvedChains] : [],
      methods: Array.isArray(settle.approvedMethods) ? [...settle.approvedMethods] : [],
      ...(settle.walletId ? { walletId: settle.walletId } : {}),
      ...(settle.name ? { name: settle.name } : {}),
      ...(settle.icon ? { icon: settle.icon } : {}),
      ...(settle.accounts ? { accounts: [...settle.accounts] } : {}),
      ...(settle.allowance ? { allowance: settle.allowance } : {}),
      sessionTopic: schedule.sessionTopic,
      sasCode: schedule.sasCode,
    }
    this.ackMetadata = ack

    this.emit({
      type: 'connected',
      metadata: ack,
      sasCode: schedule.sasCode,
      sessionTopic: schedule.sessionTopic,
    })

    const resolveFn = this.resolveHandshake
    this.resolveHandshake = undefined
    this.rejectHandshake = undefined
    resolveFn?.(ack)
  }

  private getOrDeriveInboundKey(targetEpoch: number): Uint8Array | undefined {
    const existing = this.inboundEpochKeys.get(targetEpoch)
    if (existing) return existing.key

    if (targetEpoch < this.highestInboundEpoch) {
      // Past grace window or already zeroized.
      return undefined
    }
    if (targetEpoch > MAX_EPOCH || targetEpoch - this.highestInboundEpoch > MAX_EPOCH_JUMP) {
      return undefined
    }

    const currentEntry = this.inboundEpochKeys.get(this.highestInboundEpoch)
    if (!currentEntry || !this.sessionTopicBytes) return undefined

    let key = currentEntry.key
    for (let ep = this.highestInboundEpoch + 1; ep <= targetEpoch; ep += 1) {
      key = ratchetDirectionalKey({
        currentKey: key,
        sessionTopicBytes: this.sessionTopicBytes,
        direction: DIRECTION_W2D,
        nextEpoch: ep,
      })
      this.inboundEpochKeys.set(ep, { key })
    }

    // Schedule grace-window zeroization for older epoch keys.
    for (const [ep, entry] of this.inboundEpochKeys) {
      if (ep < targetEpoch && !entry.graceTimer) {
        const timer = setTimeout(() => {
          zeroize(entry.key)
          this.inboundEpochKeys.delete(ep)
          this.replayWindow.pruneEpochsBefore(ep + 1)
        }, this.ratchetGraceMs)
        unrefTimer(timer)
        entry.graceTimer = timer
      }
    }

    this.highestInboundEpoch = targetEpoch
    return key
  }

  private async handleSessionMessage(
    wireEnvelope: Uint8Array,
    relaySeq: unknown,
  ): Promise<void> {
    if (!this.sessionTopicBytes || !this.activeSessionTopic || !this.relayAuthKey) return

    let header
    try {
      header = parseWireEnvelopeHeader(wireEnvelope)
    } catch {
      return
    }

    // Reflection defense (spec §5.1): dapp ONLY accepts DIRECTION_W2D (0x02).
    if (header.direction !== DIRECTION_W2D) {
      return
    }

    // 64-bit sliding replay window + duplicate-seq kill switch (spec §5.2-5.3).
    const verdict = this.replayWindow.checkBeforeDecrypt(header.epoch, header.seq, wireEnvelope)
    if (verdict === 'duplicate_identical') {
      // Benign relay redelivery on reconnect before ack: ack & silently ignore.
      if (typeof relaySeq === 'number' || typeof relaySeq === 'bigint') {
        this.sendFrame({
          type: 'ack',
          topic: this.activeSessionTopic,
          relaySeq: Number(relaySeq),
          auth: computeRelayAckAuth(this.relayAuthKey, this.sessionTopicBytes, relaySeq),
        })
      }
      return
    }
    if (verdict === 'kill_conflict') {
      this.killForSecurityViolation(
        'DUPLICATE_SEQ_CONFLICT',
        `Conflicting wire envelope for (epoch=${header.epoch}, seq=${header.seq.toString()}): terminating session immediately.`,
      )
      return
    }
    if (verdict === 'reject_replay') {
      return
    }

    const decryptKey = this.getOrDeriveInboundKey(header.epoch)
    if (!decryptKey) return

    let decrypted
    try {
      decrypted = await decryptRelayEnvelope({
        key: decryptKey,
        topicBytes: this.sessionTopicBytes,
        expectedDirection: DIRECTION_W2D,
        wireEnvelope,
      })
    } catch {
      return
    }

    // Commit to replay window ONLY after AES-256-GCM auth & padding validation pass.
    this.replayWindow.commitAccepted(header.epoch, header.seq, wireEnvelope)

    if (typeof relaySeq === 'number' || typeof relaySeq === 'bigint') {
      this.sendFrame({
        type: 'ack',
        topic: this.activeSessionTopic,
        relaySeq: Number(relaySeq),
        auth: computeRelayAckAuth(this.relayAuthKey, this.sessionTopicBytes, relaySeq),
      })
    }

    let data: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(textDecoder.decode(decrypted.plaintext))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
      data = parsed as Record<string, unknown>
    } catch {
      return
    }

    const chunked = this.chunkAssembler.feed(data, this.now())
    if (chunked !== null) {
      if (!chunked.complete) return
      data = chunked.payload
    }

    if (data.type === 'connection-closed') {
      this.closeInternal('Wallet closed the relay session.', { notifyPeer: false })
      return
    }

    if (typeof data.id === 'string') {
      const entry = this.pending.get(data.id)
      if (!entry) {
        this.emit({ type: 'message', data })
        return
      }
      clearTimeout(entry.timer)
      this.pending.delete(data.id)
      if (data.error !== undefined && data.error !== null) {
        entry.reject(
          new BrowserConnectError(
            'WALLET_ERROR',
            extractErrorMessage(data.error, 'Wallet rejected the request.'),
            data.error,
          ),
        )
      } else {
        entry.resolve(data.result)
      }
      return
    }

    this.emit({ type: 'message', data })
  }

  private maybeRatchetOutbound(): void {
    if (!this.outboundKey || !this.sessionTopicBytes) return
    const elapsed = this.now() - this.outboundEpochStartedAt
    if (
      this.outboundEpochMsgCount >= this.ratchetMaxMessages ||
      elapsed >= this.ratchetMaxEpochMs
    ) {
      const nextEpoch = this.outboundEpoch + 1
      if (nextEpoch > MAX_EPOCH) {
        this.closeInternal('Relay epoch counter exhausted; re-pairing required.', {
          notifyPeer: false,
        })
        throw new BrowserConnectError(
          'CONNECTION_CLOSED',
          'Relay epoch counter exhausted; re-pairing required.',
        )
      }
      const prevKey = this.outboundKey
      this.outboundKey = ratchetDirectionalKey({
        currentKey: prevKey,
        sessionTopicBytes: this.sessionTopicBytes,
        direction: DIRECTION_D2W,
        nextEpoch,
      })
      zeroize(prevKey)
      this.outboundEpoch = nextEpoch
      this.outboundSeq = 0n
      this.outboundEpochStartedAt = this.now()
      this.outboundEpochMsgCount = 0
    }
  }

  private async sendSingleEncryptedSessionFrame(plaintext: Uint8Array): Promise<void> {
    if (this.isClosed || !this.handshakeComplete || !this.outboundKey || !this.sessionTopicBytes || !this.activeSessionTopic) {
      throw new BrowserConnectError('CONNECTION_CLOSED', 'Relay session is not connected.')
    }
    this.maybeRatchetOutbound()
    const seq = this.outboundSeq
    this.outboundSeq += 1n
    this.outboundEpochMsgCount += 1

    const encrypted = await encryptRelayEnvelope({
      key: this.outboundKey,
      topicBytes: this.sessionTopicBytes,
      direction: DIRECTION_D2W,
      epoch: this.outboundEpoch,
      seq,
      plaintext,
    })

    if (this.isClosed) {
      throw new BrowserConnectError('CONNECTION_CLOSED', 'Relay WebSocket is not open.')
    }

    const frame = {
      type: 'publish',
      id: generateId('pub'),
      topic: this.activeSessionTopic,
      payload: encrypted.wireEnvelopeBase64Url,
      ttlSec: DEFAULT_PUBLISH_TTL_SEC,
    }
    if (this.ws && this.ws.readyState === 1) {
      this.sendFrame(frame)
    } else {
      this.outboundQueue.push(frame)
    }
  }

  private async sendEncryptedSessionPayload(payload: Record<string, unknown>): Promise<void> {
    const jsonText = serializeRelayJson(payload)
    const chunks = splitRelayPayloadIntoChunks(jsonText, generateId('chk'))
    if (!chunks) {
      await this.sendSingleEncryptedSessionFrame(utf8Bytes(jsonText))
      return
    }
    for (const chunk of chunks) {
      await this.sendSingleEncryptedSessionFrame(utf8Bytes(JSON.stringify(chunk)))
    }
  }

  request<TResult = unknown>(
    payload: Record<string, unknown>,
    reqOptions?: RequestOptions,
  ): Promise<TResult> {
    if (this.isClosed || !this.handshakeComplete) {
      return Promise.reject(
        new BrowserConnectError('CONNECTION_CLOSED', 'Relay session is closed or not connected.'),
      )
    }

    const id =
      typeof payload.id === 'string' && payload.id.length > 0 ? payload.id : generateId('rpc')
    const envelope = {
      ...payload,
      protocol: BROWSER_CONNECT_PROTOCOL,
      id,
    }
    const reqTimeoutMs = reqOptions?.timeoutMs ?? this.defaultRequestTimeoutMs

    return new Promise<TResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(
          new BrowserConnectError(
            'REQUEST_TIMEOUT',
            `Wallet request "${String(payload.method ?? 'unknown')}" timed out after ${reqTimeoutMs}ms.`,
          ),
        )
      }, reqTimeoutMs)

      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      })

      void this.sendEncryptedSessionPayload(envelope).catch(err => {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(
          err instanceof BrowserConnectError
            ? err
            : new BrowserConnectError(
                'CONNECTION_CLOSED',
                'Failed to publish encrypted relay request.',
                err,
              ),
        )
      })
    })
  }

  onEvent(listener: (event: ClientTransportEvent) => void): () => void {
    if (this.isClosed) {
      listener({ type: 'closed', reason: 'Session already closed.' })
      return () => {}
    }
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  close(reason = 'Session closed by client.'): void {
    this.closeInternal(reason, { notifyPeer: true })
  }
}
