// Wallet side of `browser-connect/1` transports: hosted Web Vase popup and
// extension MessagePort.

import {
  AUTH_METHODS,
  BROWSER_CONNECT_AUTH_SCHEME,
  BROWSER_CONNECT_PROTOCOL,
  normalizeOrigin,
} from './protocol.ts'
import { type AuthWalletOptions, handleAuthRequest } from './wallet.ts'

export function handshakeAck() {
  return {
    protocol: BROWSER_CONNECT_PROTOCOL,
    type: 'handshake-ack',
    methods: [...AUTH_METHODS],
    authTag: BROWSER_CONNECT_AUTH_SCHEME,
  }
}

export function isHandshakeInit(data: unknown): boolean {
  const message = data as { protocol?: unknown; type?: unknown }
  return message?.protocol === BROWSER_CONNECT_PROTOCOL && message.type === 'handshake-init'
}

export interface ServeAuthPortOptions extends AuthWalletOptions {
  readonly verifiedOrigin: string
  readonly onClose?: () => void
  readonly single?: boolean
}

export function serveAuthPort(port: MessagePort, options: ServeAuthPortOptions): () => void {
  const controller = new AbortController()
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    controller.abort()
    try {
      port.close()
    } catch {
      // already closed
    }
    options.onClose?.()
  }
  let origin: string
  try {
    origin = normalizeOrigin(options.verifiedOrigin)
  } catch {
    port.postMessage({
      protocol: BROWSER_CONNECT_PROTOCOL,
      type: 'handshake-error',
      error: { code: 'origin_mismatch', message: 'This website cannot use Sign in with Vase.' },
    })
    close()
    return close
  }
  let busy = false
  port.onmessage = async ({ data }) => {
    if (closed || busy) return
    busy = true
    const response = await handleAuthRequest(data, { verifiedOrigin: origin, signal: controller.signal }, options)
    if (!closed) port.postMessage(response)
    busy = false
    if (options.single !== false) close()
  }
  port.onmessageerror = close
  port.start()
  port.postMessage(handshakeAck())
  return close
}

export function acceptOpenerHandshake(
  win: Window,
  onHandshake: (handshake: { origin: string; port: MessagePort; requestedChains: readonly unknown[] }) => void,
): () => void {
  const opener = win.opener as Window | null
  if (!opener) return () => {}
  const onMessage = (event: MessageEvent) => {
    if (event.source !== opener || event.ports.length !== 1 || !isHandshakeInit(event.data)) return
    win.removeEventListener('message', onMessage)
    const chains = Array.isArray(event.data.requestedChains) ? event.data.requestedChains : []
    onHandshake({ origin: event.origin, port: event.ports[0]!, requestedChains: chains })
  }
  win.addEventListener('message', onMessage)
  opener.postMessage({ protocol: BROWSER_CONNECT_PROTOCOL, type: 'wallet-ready' }, '*')
  return () => win.removeEventListener('message', onMessage)
}
