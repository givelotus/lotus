// Transport abstraction for `browser-connect/1` client sessions:
// `ClientWalletTransport` interface + `MessagePortTransport` wrapping the
// stealth `MessageChannel` / `MessagePort` flow.

import { browserAttestedOrigin, type OriginAttestation } from './origin-attestation.js'
import {
  BROWSER_CONNECT_PROTOCOL,
  BrowserConnectError,
  type BrowserConnectWindowTarget,
  type ConnectWalletOptions,
  type HandshakeAck,
  type RequestOptions,
} from './types.js'
import { isTrustedPortEvent } from './wallet-transport.js'

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 3_000
const DEFAULT_REQUEST_TIMEOUT_MS = 90_000

export type ClientTransportEvent =
  | { readonly type: 'connected'; readonly metadata: HandshakeAck; readonly sasCode?: string; readonly sessionTopic?: string }
  | { readonly type: 'closed'; readonly reason?: string }
  | { readonly type: 'message'; readonly data: Record<string, unknown> }
  | { readonly type: 'security_violation'; readonly code: string; readonly message: string }

export interface ClientWalletTransport {
  readonly originAttestation: OriginAttestation
  readonly closed: boolean
  readonly metadata: HandshakeAck | undefined
  connect(): Promise<HandshakeAck>
  request<TResult = unknown>(
    payload: Record<string, unknown>,
    options?: RequestOptions,
  ): Promise<TResult>
  onEvent(listener: (event: ClientTransportEvent) => void): () => void
  close(reason?: string): void
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

function generateRequestId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  const bytes = new Uint8Array(16)
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256)
    }
  }
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

function extractErrorMessage(error: unknown, fallback: string): string {
  if (typeof error === 'string' && error.trim().length > 0) return error
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message.trim().length > 0) return message
  }
  return fallback
}

function resolveWindowTarget(options: ConnectWalletOptions): BrowserConnectWindowTarget {
  if (options.targetWindow) return options.targetWindow
  if (typeof window === 'undefined' || typeof window.postMessage !== 'function') {
    throw new BrowserConnectError(
      'UNSUPPORTED_ENVIRONMENT',
      'browser-connect/1 requires a browser window with MessageChannel support.',
    )
  }
  return window
}

/**
 * Stealth `MessageChannel` / `MessagePort` implementation of `ClientWalletTransport`.
 * Preserves the exact `handshake-init` -> `handshake-ack` / `handshake-error` and
 * `connection-closed` semantics of `browser-connect/1`.
 */
export class MessagePortTransport implements ClientWalletTransport {
  readonly originAttestation: OriginAttestation
  private readonly options: ConnectWalletOptions
  private readonly targetWindow: BrowserConnectWindowTarget
  private readonly targetOrigin: string
  private readonly timeoutMs: number
  private readonly defaultRequestTimeoutMs: number
  private readonly requestedChains: string[]
  private readonly pending = new Map<string, PendingRequest>()
  private readonly listeners = new Set<(event: ClientTransportEvent) => void>()

  private port: MessagePort | undefined
  private handshakeComplete = false
  private isClosed = false
  private ackMetadata: HandshakeAck | undefined
  private connectPromise: Promise<HandshakeAck> | undefined

  constructor(options: ConnectWalletOptions = {}) {
    this.options = options
    this.targetWindow = resolveWindowTarget(options)
    this.targetOrigin = options.origin ?? this.targetWindow.location.origin
    this.timeoutMs = options.timeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS
    this.defaultRequestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    this.requestedChains = options.requestedChains ?? []
    this.originAttestation = browserAttestedOrigin(this.targetOrigin)
  }

  get closed(): boolean {
    return this.isClosed
  }

  get metadata(): HandshakeAck | undefined {
    return this.ackMetadata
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

  private cleanupPort(): void {
    const port = this.port
    if (!port) return
    try {
      port.onmessage = null
      port.onmessageerror = null
      port.close()
    } catch {
      // Ignore already-closed port errors.
    }
  }

  private notifyPeerClosed(): void {
    const port = this.port
    if (!port) return
    try {
      port.postMessage({ protocol: BROWSER_CONNECT_PROTOCOL, type: 'connection-closed' })
    } catch {
      // Ignore already-closed port errors.
    }
  }

  private closeInternal(reason?: string, { notifyPeer = true } = {}): void {
    if (this.isClosed) return
    this.isClosed = true
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer)
      this.pending.delete(id)
      entry.reject(
        new BrowserConnectError(
          'CONNECTION_CLOSED',
          reason ?? 'Wallet connection closed before completing the request.',
        ),
      )
    }
    if (notifyPeer) {
      this.notifyPeerClosed()
    }
    this.cleanupPort()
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
        new BrowserConnectError('CONNECTION_CLOSED', 'Wallet transport is closed.'),
      )
    }

    let channel: MessageChannel
    try {
      channel = this.options.createMessageChannel
        ? this.options.createMessageChannel()
        : new MessageChannel()
    } catch (err) {
      return Promise.reject(
        new BrowserConnectError(
          'UNSUPPORTED_ENVIRONMENT',
          'MessageChannel is not available in this environment.',
          err,
        ),
      )
    }

    const port = channel.port1
    this.port = port

    this.connectPromise = new Promise<HandshakeAck>((resolveHandshake, rejectHandshake) => {
      const handshakeTimer = setTimeout(() => {
        if (this.handshakeComplete || this.isClosed) return
        this.isClosed = true
        this.notifyPeerClosed()
        this.cleanupPort()
        rejectHandshake(
          new BrowserConnectError(
            'HANDSHAKE_TIMEOUT',
            'Timed out waiting for a browser-connect/1 wallet handshake-ack. Ensure the wallet extension is installed and invoked from a user gesture.',
          ),
        )
      }, this.timeoutMs)

      port.onmessage = (event: MessageEvent) => {
        if (!isTrustedPortEvent(event)) return
        const data = event?.data as Record<string, unknown> | undefined
        if (!data || data.protocol !== BROWSER_CONNECT_PROTOCOL) return

        if (!this.handshakeComplete) {
          if (data.type === 'handshake-ack') {
            this.handshakeComplete = true
            clearTimeout(handshakeTimer)
            const ack = data as HandshakeAck
            this.ackMetadata = ack
            this.emit({ type: 'connected', metadata: ack })
            resolveHandshake(ack)
            return
          }
          if (data.type === 'handshake-error') {
            clearTimeout(handshakeTimer)
            this.isClosed = true
            this.cleanupPort()
            rejectHandshake(
              new BrowserConnectError(
                'HANDSHAKE_REJECTED',
                extractErrorMessage(data.error, 'Wallet rejected the browser-connect/1 handshake.'),
                data.error,
              ),
            )
            return
          }
          if (data.type === 'connection-closed') {
            clearTimeout(handshakeTimer)
            this.isClosed = true
            this.cleanupPort()
            rejectHandshake(
              new BrowserConnectError(
                'CONNECTION_CLOSED',
                'Wallet closed the connection during handshake.',
              ),
            )
            return
          }
          return
        }

        if (data.type === 'connection-closed') {
          this.closeInternal('Wallet closed the connection.', { notifyPeer: false })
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

      port.onmessageerror = () => {
        if (!this.handshakeComplete) {
          clearTimeout(handshakeTimer)
          this.isClosed = true
          this.cleanupPort()
          rejectHandshake(
            new BrowserConnectError(
              'INVALID_RESPONSE',
              'Failed to deserialize wallet handshake message.',
            ),
          )
        } else {
          this.closeInternal('MessagePort deserialization error.')
        }
      }

      if (typeof port.start === 'function') {
        port.start()
      }

      try {
        this.targetWindow.postMessage(
          {
            protocol: BROWSER_CONNECT_PROTOCOL,
            type: 'handshake-init',
            requestedChains: this.requestedChains,
          },
          this.targetOrigin,
          [channel.port2],
        )
      } catch (err) {
        clearTimeout(handshakeTimer)
        this.isClosed = true
        this.cleanupPort()
        rejectHandshake(
          new BrowserConnectError(
            'UNSUPPORTED_ENVIRONMENT',
            'Failed to post browser-connect/1 handshake-init message.',
            err,
          ),
        )
      }
    })

    return this.connectPromise
  }

  request<TResult = unknown>(
    payload: Record<string, unknown>,
    reqOptions?: RequestOptions,
  ): Promise<TResult> {
    if (this.isClosed || !this.port) {
      return Promise.reject(
        new BrowserConnectError('CONNECTION_CLOSED', 'Wallet session is closed.'),
      )
    }
    const id =
      typeof payload.id === 'string' && payload.id.length > 0 ? payload.id : generateRequestId()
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

      try {
        this.port!.postMessage(envelope)
      } catch (err) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(
          new BrowserConnectError(
            'CONNECTION_CLOSED',
            'Failed to send request over MessagePort.',
            err,
          ),
        )
      }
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
