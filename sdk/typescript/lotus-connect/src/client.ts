// Browser client for relying parties: `browser-connect/1` `wallet_authenticate`.
//
//   const challenge = await (await fetch('/api/auth/vase/challenge', { method: 'POST' })).json()
//   const result = await requestVaseAuth({ challenge })
//   await fetch('/api/auth/vase/verify', { method: 'POST', body: JSON.stringify(result) })

import {
  type AuthAction,
  BROWSER_CONNECT_AUTH_SCHEME,
  BROWSER_CONNECT_PROTOCOL,
  createLotusAuthUri,
  isLotusConnectErrorCode,
  LOTUS_CONNECT_ERROR_MESSAGES,
  type LotusConnectErrorCode,
  type RequestedCustomerInfo,
  type WalletAuthenticateResult,
} from './protocol.ts'

export { createLotusAuthUri }

export type VaseTransport = 'extension' | 'web'

export type VaseClientErrorCode =
  | LotusConnectErrorCode
  | 'unavailable'
  | 'popup_blocked'
  | 'window_closed'

const CLIENT_MESSAGES: Record<'unavailable' | 'popup_blocked' | 'window_closed', string> = {
  unavailable: 'Vase was not found. Install or open Vase and try again.',
  popup_blocked: 'Your browser blocked the Vase window. Allow pop-ups for this site and try again.',
  window_closed: 'The Vase window was closed before signing in.',
}

export class VaseClientError extends Error {
  readonly code: VaseClientErrorCode
  constructor(code: VaseClientErrorCode, message?: string) {
    super(message ?? (code in CLIENT_MESSAGES
      ? CLIENT_MESSAGES[code as keyof typeof CLIENT_MESSAGES]
      : LOTUS_CONNECT_ERROR_MESSAGES[code as LotusConnectErrorCode]))
    this.name = 'VaseClientError'
    this.code = code
  }
}

export const DEFAULT_VASE_WEB_URL = 'https://wallet.lotus.net'

export interface VaseAuthChallengeInput {
  readonly nonce: string
  readonly issuedAt: string
  readonly expiresAt: string
  readonly action?: AuthAction
  readonly statement?: string
}

export interface VaseAuthOptions {
  readonly challenge: VaseAuthChallengeInput
  /** Default: 'extension' if it answers quickly, otherwise 'web'. */
  readonly transport?: VaseTransport | 'auto'
  /** Web Vase base URL. */
  readonly walletUrl?: string
  readonly requestedChains?: readonly string[]
  readonly requestedCustomerInfo?: RequestedCustomerInfo
  readonly signal?: AbortSignal
}

interface PortSession {
  readonly port: MessagePort
  readonly close: () => void
  readonly methods: readonly string[]
  readonly closed?: Promise<never>
}

function newId(): string {
  const bytes = new Uint8Array(12)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

function walletOriginOf(walletUrl: string): { origin: string; connectUrl: string } {
  const url = new URL(walletUrl)
  const base = url.href.endsWith('/') ? url.href : `${url.href}/`
  return { origin: url.origin, connectUrl: new URL('connect', base).href }
}

function mapErrorField(rawError: unknown): VaseClientError {
  if (typeof rawError === 'object' && rawError !== null) {
    const rec = rawError as { code?: unknown; message?: unknown }
    const code = isLotusConnectErrorCode(rec.code) ? rec.code : 'invalid_request'
    return new VaseClientError(code, typeof rec.message === 'string' ? rec.message : undefined)
  }
  if (typeof rawError === 'string') {
    const lower = rawError.toLowerCase()
    if (lower.includes('declined')) return new VaseClientError('user_rejected', rawError)
    if (lower.includes('cancelled') || lower.includes('canceled')) return new VaseClientError('window_closed', rawError)
    if (lower.includes('expired')) return new VaseClientError('expired', rawError)
    if (lower.includes('locked')) return new VaseClientError('wallet_locked', rawError)
    if (lower.includes('origin')) return new VaseClientError('origin_mismatch', rawError)
    return new VaseClientError('invalid_request', rawError)
  }
  return new VaseClientError('invalid_request')
}

function waitForAck(port: MessagePort, timeoutMs: number | undefined, signal?: AbortSignal) {
  return new Promise<readonly string[]>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const done = (fn: () => void) => {
      if (timer !== undefined) clearTimeout(timer)
      port.removeEventListener('message', onMessage)
      signal?.removeEventListener('abort', onAbort)
      fn()
    }
    const onAbort = () => done(() => reject(new VaseClientError('disconnected')))
    const onMessage = ({ data }: MessageEvent) => {
      if (data?.protocol !== BROWSER_CONNECT_PROTOCOL) return
      if (data.type === 'handshake-ack') {
        const methods: string[] = Array.isArray(data.methods) ? data.methods : []
        if (!methods.includes('wallet_authenticate'))
          done(() => reject(new VaseClientError('unsupported_method')))
        else done(() => resolve(methods))
      } else if (data.type === 'handshake-error') {
        done(() => reject(mapErrorField(data.error)))
      }
    }
    port.addEventListener('message', onMessage)
    signal?.addEventListener('abort', onAbort, { once: true })
    if (timeoutMs !== undefined) timer = setTimeout(() => done(() => reject(new VaseClientError('unavailable'))), timeoutMs)
  })
}

function handshakeMessage(requestedChains?: readonly string[]) {
  return {
    protocol: BROWSER_CONNECT_PROTOCOL,
    type: 'handshake-init',
    requestedChains: requestedChains ? [...requestedChains] : [],
  }
}

async function openExtension(requestedChains?: readonly string[], signal?: AbortSignal, ackTimeoutMs = 500): Promise<PortSession> {
  const channel = new MessageChannel()
  channel.port1.start()
  window.postMessage(handshakeMessage(requestedChains), window.location.origin, [channel.port2])
  try {
    const methods = await waitForAck(channel.port1, ackTimeoutMs, signal)
    return { port: channel.port1, close: () => channel.port1.close(), methods }
  } catch (error) {
    channel.port1.close()
    throw error
  }
}

async function openWeb(walletUrl: string, requestedChains?: readonly string[], signal?: AbortSignal): Promise<PortSession> {
  const { origin, connectUrl } = walletOriginOf(walletUrl)
  const popup = window.open(connectUrl, 'vase-connect', 'popup,width=440,height=720')
  if (!popup) throw new VaseClientError('popup_blocked')
  let watch: ReturnType<typeof setInterval> | undefined
  const closedWatch = new Promise<never>((_, reject) => {
    watch = setInterval(() => {
      if (popup.closed) {
        clearInterval(watch)
        reject(new VaseClientError('window_closed'))
      }
    }, 300)
  })
  closedWatch.catch(() => {})
  const stopWatch = () => clearInterval(watch)
  let port: MessagePort | undefined
  try {
    let onMessage: ((event: MessageEvent) => void) | undefined
    let onAbort: (() => void) | undefined
    await Promise.race([
      closedWatch,
      new Promise<void>((resolve, reject) => {
        onMessage = (event: MessageEvent) => {
          if (event.source !== popup || event.origin !== origin) return
          if (event.data?.protocol === BROWSER_CONNECT_PROTOCOL && event.data.type === 'wallet-ready') resolve()
        }
        onAbort = () => reject(new VaseClientError('disconnected'))
        window.addEventListener('message', onMessage)
        signal?.addEventListener('abort', onAbort, { once: true })
      }),
    ]).finally(() => {
      if (onMessage) window.removeEventListener('message', onMessage)
      if (onAbort) signal?.removeEventListener('abort', onAbort)
    })
    const channel = new MessageChannel()
    port = channel.port1
    port.start()
    popup.postMessage(handshakeMessage(requestedChains), origin, [channel.port2])
    const methods = await Promise.race([closedWatch, waitForAck(port, undefined, signal)])
    return {
      port,
      methods,
      closed: closedWatch,
      close: () => {
        stopWatch()
        port?.close()
        if (!popup.closed) popup.close()
      },
    }
  } catch (error) {
    stopWatch()
    port?.close()
    if (!popup.closed) popup.close()
    throw error
  }
}

function call<R>(session: PortSession, envelope: Record<string, unknown>, deadline: number | undefined, signal?: AbortSignal): Promise<R> {
  const id = envelope.id as string
  return new Promise<R>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      session.port.removeEventListener('message', onMessage)
      signal?.removeEventListener('abort', onAbort)
      fn()
    }
    const onAbort = () => finish(() => reject(new VaseClientError('disconnected')))
    const onMessage = ({ data }: MessageEvent) => {
      if (data?.protocol !== BROWSER_CONNECT_PROTOCOL) return
      if (data.type === 'connection-closed') return finish(() => reject(new VaseClientError('disconnected')))
      if (data.id !== id) return
      if (data.error) finish(() => reject(mapErrorField(data.error)))
      else finish(() => resolve(data.result as R))
    }
    session.port.addEventListener('message', onMessage)
    signal?.addEventListener('abort', onAbort, { once: true })
    session.closed?.catch(err => finish(() => reject(err)))
    if (deadline !== undefined)
      timer = setTimeout(() => finish(() => reject(new VaseClientError('expired'))), Math.max(0, deadline - Date.now()) + 2000)
    session.port.postMessage(envelope)
  })
}

async function open(options: {
  transport?: VaseTransport | 'auto'
  walletUrl?: string
  requestedChains?: readonly string[]
  signal?: AbortSignal
}) {
  const transport = options.transport ?? 'auto'
  if (transport === 'extension') return openExtension(options.requestedChains, options.signal)
  const walletUrl = options.walletUrl ?? DEFAULT_VASE_WEB_URL
  if (transport === 'web') return openWeb(walletUrl, options.requestedChains, options.signal)
  try {
    return await openExtension(options.requestedChains, options.signal, 250)
  } catch (error) {
    if (!(error instanceof VaseClientError) || error.code !== 'unavailable') throw error
    return openWeb(walletUrl, options.requestedChains, options.signal)
  }
}

function checkResult(result: WalletAuthenticateResult): WalletAuthenticateResult {
  if (
    result?.scheme !== BROWSER_CONNECT_AUTH_SCHEME ||
    typeof result.pubkey !== 'string' || !/^[0-9a-f]{64}$/.test(result.pubkey) ||
    typeof result.signature !== 'string' || !/^[0-9a-f]{128}$/.test(result.signature) ||
    typeof result.origin !== 'string' ||
    typeof result.nonce !== 'string' ||
    typeof result.issuedAt !== 'string' ||
    typeof result.expiresAt !== 'string'
  ) {
    throw new VaseClientError('invalid_request', 'Vase returned an unexpected answer.')
  }
  return result
}

/**
 * Ask Vase for a `browser-connect/1` `wallet_authenticate` proof.
 * Call within a user gesture (click handler).
 */
export async function requestVaseAuth(options: VaseAuthOptions): Promise<WalletAuthenticateResult> {
  const session = await open(options)
  try {
    const deadline = Date.parse(options.challenge.expiresAt)
    const result = await call<WalletAuthenticateResult>(
      session,
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: newId(),
        method: 'wallet_authenticate',
        nonce: options.challenge.nonce,
        issuedAt: options.challenge.issuedAt,
        expiresAt: options.challenge.expiresAt,
        action: options.challenge.action ?? 'login',
        ...(options.challenge.statement ? { statement: options.challenge.statement } : {}),
        ...(options.requestedChains?.length ? { requestedChains: [...options.requestedChains] } : {}),
        ...(options.requestedCustomerInfo ? { requestedCustomerInfo: options.requestedCustomerInfo } : {}),
      },
      Number.isFinite(deadline) ? deadline : undefined,
      options.signal,
    )
    return checkResult(result)
  } finally {
    session.close()
  }
}

/** Revoke remembered sign-in consent for this origin in Vase. */
export async function disconnectVase(options: {
  transport?: VaseTransport | 'auto'
  walletUrl?: string
  signal?: AbortSignal
} = {}): Promise<void> {
  const session = await open(options)
  try {
    await call(
      session,
      { protocol: BROWSER_CONNECT_PROTOCOL, id: newId(), method: 'wallet_disconnect' },
      Date.now() + 60_000,
      options.signal,
    )
  } finally {
    session.close()
  }
}
