// Wallet side of `browser-connect/1` transports: hosted web `/connect` popup
// and browser extension `MessagePort` (C5, C6, C7).

import {
  browserAttestedOrigin,
  type OriginAttestation,
} from './origin-attestation.js'
import {
  AUTH_METHODS,
  BROWSER_CONNECT_AUTH_SCHEME,
  BROWSER_CONNECT_PROTOCOL,
  createWalletConnectMessages,
  errorResponse,
  normalizeOrigin,
  WalletConnectError,
} from './protocol.js'
import { type AuthWalletOptions, handleAuthRequest } from './wallet.js'

export interface HandshakeAckOptions {
  readonly walletId?: string
  readonly name?: string
  readonly icon?: string
  readonly supportedChains?: readonly string[]
  readonly methods?: readonly string[]
}

export function handshakeAck(options: HandshakeAckOptions = {}) {
  return {
    protocol: BROWSER_CONNECT_PROTOCOL,
    type: 'handshake-ack' as const,
    methods: [...(options.methods ?? AUTH_METHODS)],
    authTag: BROWSER_CONNECT_AUTH_SCHEME,
    ...(options.walletId ? { walletId: options.walletId } : {}),
    ...(options.name ? { name: options.name } : {}),
    ...(options.icon ? { icon: options.icon } : {}),
    ...(options.supportedChains ? { supportedChains: [...options.supportedChains] } : {}),
  }
}

export interface WalletOfferPayload {
  readonly protocol: typeof BROWSER_CONNECT_PROTOCOL
  readonly type: 'handshake-offer'
  readonly discoveryId: string
  readonly walletId: string
  readonly name: string
  readonly icon?: string
  readonly methods: readonly string[]
}

/** Build a `handshake-offer` reply to `handshake-discover` for multi-extension disambiguation. */
export function handshakeOffer(params: {
  readonly discoveryId: string
  readonly walletId: string
  readonly name: string
  readonly icon?: string
  readonly methods?: readonly string[]
}): WalletOfferPayload {
  return Object.freeze({
    protocol: BROWSER_CONNECT_PROTOCOL,
    type: 'handshake-offer' as const,
    discoveryId: params.discoveryId,
    walletId: params.walletId,
    name: params.name,
    ...(params.icon ? { icon: params.icon } : {}),
    methods: Object.freeze([...(params.methods ?? AUTH_METHODS)]),
  })
}

export function isHandshakeDiscover(
  data: unknown,
): data is {
  readonly protocol: typeof BROWSER_CONNECT_PROTOCOL
  readonly type: 'handshake-discover'
  readonly discoveryId: string
  readonly requestedChains?: readonly unknown[]
} {
  if (typeof data !== 'object' || data === null) return false
  const msg = data as { protocol?: unknown; type?: unknown; discoveryId?: unknown }
  return (
    msg.protocol === BROWSER_CONNECT_PROTOCOL &&
    msg.type === 'handshake-discover' &&
    typeof msg.discoveryId === 'string' &&
    msg.discoveryId.length > 0 &&
    msg.discoveryId.length <= 128
  )
}

export function isHandshakeInit(data: unknown, walletId?: string): boolean {
  if (typeof data !== 'object' || data === null) return false
  const message = data as { protocol?: unknown; type?: unknown; targetWalletId?: unknown }
  if (message.protocol !== BROWSER_CONNECT_PROTOCOL || message.type !== 'handshake-init') {
    return false
  }
  if (
    walletId !== undefined &&
    typeof message.targetWalletId === 'string' &&
    message.targetWalletId.length > 0
  ) {
    return message.targetWalletId === walletId
  }
  return true
}

/**
 * Enforce `event.isTrusted === true` in all browser/extension/worker contexts
 * and on mock ports. Node.js's built-in `worker_threads` `MessagePort` always
 * emits `isTrusted === false` even on genuine `postMessage()` calls, so relax
 * strictly when running in Node (no `document`, `process.versions.node` present)
 * on a native `MessagePort` target.
 */
export function isTrustedPortEvent(event: MessageEvent): boolean {
  if (event.isTrusted === true) return true
  const isNodeRuntime =
    typeof document === 'undefined' &&
    typeof globalThis === 'object' &&
    typeof (globalThis as { process?: { versions?: { node?: string } } }).process?.versions?.node ===
      'string'
  if (isNodeRuntime && typeof MessagePort !== 'undefined' && event.target instanceof MessagePort) {
    return true
  }
  return false
}

export interface ServeAuthPortCloseInfo {
  readonly reason: 'complete' | 'account_unsupported' | 'origin_mismatch' | 'closed' | 'message_error'
  /**
   * True when the host approval / `/connect` window MUST stay open (e.g.
   * `'account_unsupported'` recovery UX per C5/C6) instead of auto-closing.
   */
  readonly keepWindowOpen: boolean
}

export interface ServeAuthPortOptions extends AuthWalletOptions {
  readonly verifiedOrigin?: string
  readonly originAttestation?: OriginAttestation
  readonly onClose?: (info?: ServeAuthPortCloseInfo) => void
  readonly onAccountUnsupported?: (error: { readonly code: 'account_unsupported'; readonly message: string }) => void
  readonly single?: boolean
  readonly ackOptions?: HandshakeAckOptions
}

function extractId(data: unknown): string {
  if (typeof data !== 'object' || data === null) return ''
  const id = (data as { id?: unknown }).id
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : ''
}

export function serveAuthPort(port: MessagePort, options: ServeAuthPortOptions): () => void {
  const messages = createWalletConnectMessages(options.walletName)
  const controller = new AbortController()
  let closed = false
  const close = (
    info: ServeAuthPortCloseInfo = { reason: 'closed', keepWindowOpen: false },
  ) => {
    if (closed) return
    closed = true
    controller.abort()
    try {
      port.close()
    } catch {
      // already closed
    }
    options.onClose?.(info)
  }

  let attestation: OriginAttestation
  try {
    if (options.originAttestation) {
      const att = options.originAttestation
      if (att.kind === 'browser-attested') {
        attestation = browserAttestedOrigin(att.origin)
      } else if (att.kind === 'domain-attested') {
        attestation = Object.freeze({
          kind: 'domain-attested' as const,
          origin: normalizeOrigin(att.origin),
          keyId: att.keyId,
        })
      } else {
        const claimed =
          att.claimedOrigin !== undefined ? normalizeOrigin(att.claimedOrigin) : undefined
        attestation = Object.freeze({
          kind: 'unverified-relayed' as const,
          ...(claimed !== undefined ? { claimedOrigin: claimed } : {}),
          sessionId: att.sessionId,
        })
      }
    } else if (typeof options.verifiedOrigin === 'string') {
      attestation = browserAttestedOrigin(options.verifiedOrigin)
    } else {
      throw new Error('Missing origin attestation.')
    }
  } catch {
    port.postMessage({
      protocol: BROWSER_CONNECT_PROTOCOL,
      type: 'handshake-error',
      error: { code: 'origin_mismatch', message: messages.origin_mismatch },
    })
    close({ reason: 'origin_mismatch', keepWindowOpen: false })
    return () => close()
  }

  let busy = false
  port.onmessage = async (event: MessageEvent) => {
    if (!isTrustedPortEvent(event)) return
    const { data } = event
    if (closed) return
    if (busy) {
      // C5: return explicit errorResponse on concurrent busy/pending messages
      // instead of silently dropping them.
      port.postMessage(
        errorResponse(
          extractId(data),
          new WalletConnectError('busy', messages.busy),
          options.walletName,
        ),
      )
      return
    }
    busy = true
    try {
      const response = await handleAuthRequest(
        data,
        { originAttestation: attestation, signal: controller.signal },
        options,
      )
      const isAccountUnsupported =
        'error' in response && response.error.code === 'account_unsupported'
      if (!closed) {
        port.postMessage(response)
      }
      if (isAccountUnsupported && 'error' in response) {
        options.onAccountUnsupported?.({
          code: 'account_unsupported',
          message: response.error.message,
        })
      }
      if (options.single !== false) {
        // Yield a tick so the client port receives the posted message before
        // closing the port / letting the host window close.
        const closeInfo: ServeAuthPortCloseInfo = isAccountUnsupported
          ? { reason: 'account_unsupported', keepWindowOpen: true }
          : { reason: 'complete', keepWindowOpen: false }
        setTimeout(() => close(closeInfo), 0)
      }
    } finally {
      busy = false
    }
  }
  port.onmessageerror = () => close({ reason: 'message_error', keepWindowOpen: false })
  port.start()
  port.postMessage(handshakeAck(options.ackOptions))
  return () => close({ reason: 'closed', keepWindowOpen: false })
}

/**
 * Parse and validate the `#origin=<encoded>` unauthenticated delivery hint from
 * a `/connect` popup URL hash. Returns `undefined` if missing or invalid.
 */
export function parseOriginDeliveryHint(hash: string | undefined): string | undefined {
  if (typeof hash !== 'string' || hash.length === 0) return undefined
  const stripped = hash.startsWith('#') ? hash.slice(1) : hash
  if (!stripped) return undefined
  const params = new URLSearchParams(stripped)
  const rawOrigin = params.get('origin')
  if (!rawOrigin) return undefined
  try {
    return normalizeOrigin(rawOrigin)
  } catch {
    return undefined
  }
}

export interface OpenerHandshakeWindow {
  readonly top: unknown
  readonly opener: {
    postMessage(message: unknown, targetOrigin: string): void
  } | null
  readonly location: { readonly hash: string }
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void
  removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void
}

/**
 * Accept a `browser-connect/1` `MessagePort` handshake from `window.opener`
 * inside a hosted `/connect` popup window (C5):
 * - Fails closed unless `win.top === win` (never runs in an iframe).
 * - Requires a valid `#origin=<encoded>` delivery hint (zero `'*'` wildcard `postMessage`).
 * - Validates `event.isTrusted === true && event.source === opener && event.ports.length === 1 && normalizeOrigin(event.origin) === hintOrigin`.
 */
export function acceptOpenerHandshake(
  win: OpenerHandshakeWindow,
  onHandshake: (handshake: {
    origin: string
    originAttestation: Extract<OriginAttestation, { kind: 'browser-attested' }>
    port: MessagePort
    requestedChains: readonly unknown[]
  }) => void,
): () => void {
  if (win.top !== win) return () => {}
  const opener = win.opener
  if (!opener) return () => {}
  const hintOrigin = parseOriginDeliveryHint(win.location?.hash)
  if (!hintOrigin) return () => {}

  const onMessage = (event: MessageEvent) => {
    if (event.isTrusted !== true) return
    if (event.source !== opener) return
    if (!event.ports || event.ports.length !== 1) return
    let verifiedOrigin: string
    try {
      verifiedOrigin = normalizeOrigin(event.origin)
    } catch {
      return
    }
    if (verifiedOrigin !== hintOrigin) return
    if (!isHandshakeInit(event.data)) return
    win.removeEventListener('message', onMessage)
    const chains = Array.isArray((event.data as { requestedChains?: unknown }).requestedChains)
      ? ((event.data as { requestedChains: unknown[] }).requestedChains)
      : []
    onHandshake({
      origin: verifiedOrigin,
      originAttestation: browserAttestedOrigin(verifiedOrigin),
      port: event.ports[0]!,
      requestedChains: chains,
    })
  }
  win.addEventListener('message', onMessage)
  // Targeted postMessage to hintOrigin ONLY — never wildcard '*'.
  opener.postMessage({ protocol: BROWSER_CONNECT_PROTOCOL, type: 'wallet-ready' }, hintOrigin)
  return () => win.removeEventListener('message', onMessage)
}
