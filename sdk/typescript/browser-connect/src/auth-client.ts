// Browser client for relying parties: `browser-connect/1` `wallet_authenticate`
// and `wallet_disconnect` (C5, C6, C7).

import {
  type AuthAction,
  BROWSER_CONNECT_AUTH_SCHEME,
  BROWSER_CONNECT_PROTOCOL,
  createLotusAuthUri,
  createWalletConnectMessages,
  isWalletConnectErrorCode,
  normalizeOrigin,
  parseTimestamp,
  type RequestedCustomerInfo,
  validateChainAddresses,
  validateCustomerInfo,
  validateNonce,
  validateRequestedChains,
  validateRequestedCustomerInfo,
  validateSignMessageParams,
  validateSignMessageResult,
  validateStatement,
  type WalletAuthenticateResult,
  type WalletConnectErrorCode,
  type WalletSignMessageParams,
  type WalletSignMessageResult,
} from './protocol.js'
import { assertExactObject } from './strict-json.js'
import { isTrustedPortEvent } from './wallet-transport.js'

export { createLotusAuthUri, createWalletConnectMessages }
export type { WalletConnectErrorCode }

export type WalletConnectTransport = 'extension' | 'web'

export class WalletConnectClientError extends Error {
  readonly code: WalletConnectErrorCode
  constructor(code: WalletConnectErrorCode, message?: string, walletName?: string) {
    const messages = createWalletConnectMessages(walletName)
    super(message ?? messages[code])
    this.name = 'WalletConnectClientError'
    this.code = code
  }
}

export interface WalletOffer {
  readonly walletId: string
  readonly name: string
  readonly icon?: string
  readonly methods?: readonly string[]
}

export interface WalletAuthChallengeInput {
  readonly nonce: string
  readonly issuedAt: string
  readonly expiresAt: string
  readonly action?: AuthAction
  readonly statement?: string
}

export interface WalletAuthOptions {
  /**
   * Server-issued challenge object, or an async factory invoked AFTER the
   * synchronous click-gated probe / `window.open` so popup blockers never fire.
   */
  readonly challenge:
    | WalletAuthChallengeInput
    | (() => WalletAuthChallengeInput | Promise<WalletAuthChallengeInput>)
  /** Default: `'auto'` (synchronous extension probe -> web popup if no extension). */
  readonly transport?: WalletConnectTransport | 'auto'
  /**
   * Hosted wallet base URL (e.g. `https://wallet.example`).
   * REQUIRED whenever `transport` is `'web'` or `'auto'` (no silent default fallback).
   */
  readonly walletUrl?: string
  /** Optional wallet brand name for error copy (`createWalletConnectMessages(walletName)`). */
  readonly walletName?: string
  /** Optional preferred extension `walletId` when multiple extensions are installed. */
  readonly preferredWalletId?: string
  /**
   * Optional chooser callback invoked when multiple co-installed extensions reply
   * with `handshake-offer`. Return the chosen offer (or its `walletId`), or `null` to cancel.
   */
  readonly selectWallet?: (
    offers: readonly WalletOffer[],
  ) => WalletOffer | string | null | Promise<WalletOffer | string | null>
  /** Discovery window in ms to collect `handshake-offer` replies (default 80 ms). */
  readonly offerTimeoutMs?: number
  readonly requestedChains?: readonly string[]
  readonly requestedCustomerInfo?: RequestedCustomerInfo
  readonly signal?: AbortSignal
}

export interface WalletDisconnectOptions {
  readonly transport?: WalletConnectTransport | 'auto'
  readonly walletUrl?: string
  readonly walletName?: string
  readonly preferredWalletId?: string
  readonly selectWallet?: WalletAuthOptions['selectWallet']
  readonly offerTimeoutMs?: number
  readonly signal?: AbortSignal
}

export interface WalletSignMessageClientOptions {
  /**
   * Message payload (or async factory invoked AFTER the synchronous click-gated
   * extension probe / `window.open` so user activation and popup blockers stay happy).
   */
  readonly params:
    | WalletSignMessageParams
    | (() => WalletSignMessageParams | Promise<WalletSignMessageParams>)
  readonly transport?: WalletConnectTransport | 'auto'
  readonly walletUrl?: string
  readonly walletName?: string
  readonly preferredWalletId?: string
  readonly selectWallet?: WalletAuthOptions['selectWallet']
  readonly offerTimeoutMs?: number
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
}

interface PortSession {
  readonly port: MessagePort
  readonly close: (opts?: { readonly keepPopupOpen?: boolean }) => void
  readonly methods: readonly string[]
  readonly closed?: Promise<never>
}

interface BrowserWindowLike {
  readonly top: unknown
  readonly location: { readonly origin: string }
  readonly navigator?: { readonly userActivation?: { readonly isActive?: boolean } }
  dispatchEvent?(event: Event): boolean
  open(url?: string, target?: string, features?: string): PopupWindowLike | null
  postMessage(message: unknown, targetOrigin: string, transfer?: Transferable[]): void
  addEventListener(type: string, listener: (event: MessageEvent) => void): void
  removeEventListener(type: string, listener: (event: MessageEvent) => void): void
}

interface PopupWindowLike {
  readonly closed: boolean
  close(): void
  postMessage(message: unknown, targetOrigin: string, transfer?: Transferable[]): void
}

function getWindow(messages: Readonly<Record<WalletConnectErrorCode, string>>): BrowserWindowLike {
  const win = (globalThis as { window?: BrowserWindowLike }).window
  if (!win || typeof win !== 'object') {
    throw new WalletConnectClientError('unavailable', messages.unavailable)
  }
  return win
}

function newId(): string {
  const bytes = new Uint8Array(12)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

function walletConnectUrl(
  walletUrl: string,
  expectedOrigin: string,
  requestedChains?: readonly string[],
): { readonly origin: string; readonly connectUrl: string } {
  let url: URL
  try {
    url = new URL(walletUrl)
  } catch {
    throw new WalletConnectClientError('invalid_request', 'Invalid walletUrl.')
  }
  const normalizedWalletOrigin = normalizeOrigin(url.origin)
  const base = url.href.endsWith('/') ? url.href : `${url.href}/`
  const connect = new URL('connect', base)
  // Unauthenticated delivery hint ONLY (never trusted for auth; C5).
  connect.hash = `origin=${encodeURIComponent(expectedOrigin)}`
  // The chains the site asks for, in its order, so the wallet page can load
  // on one of them. A wallet that does not know this key ignores it.
  if (requestedChains?.length) {
    connect.hash += `&chains=${requestedChains.map(encodeURIComponent).join(',')}`
  }
  return { origin: normalizedWalletOrigin, connectUrl: connect.href }
}

function mapErrorField(rawError: unknown, walletName?: string): WalletConnectClientError {
  if (typeof rawError === 'object' && rawError !== null) {
    const rec = rawError as { code?: unknown; message?: unknown }
    const code: WalletConnectErrorCode = isWalletConnectErrorCode(rec.code)
      ? rec.code
      : 'invalid_request'
    return new WalletConnectClientError(
      code,
      typeof rec.message === 'string' ? rec.message : undefined,
      walletName,
    )
  }
  if (typeof rawError === 'string') {
    const lower = rawError.toLowerCase()
    if (lower.includes('unsupported') && lower.includes('account')) {
      return new WalletConnectClientError('account_unsupported', rawError, walletName)
    }
    if (lower.includes('declined') || lower.includes('rejected')) {
      return new WalletConnectClientError('user_rejected', rawError, walletName)
    }
    if (lower.includes('cancelled') || lower.includes('canceled')) {
      return new WalletConnectClientError('window_closed', rawError, walletName)
    }
    if (lower.includes('expired')) return new WalletConnectClientError('expired', rawError, walletName)
    if (lower.includes('locked')) return new WalletConnectClientError('wallet_locked', rawError, walletName)
    if (lower.includes('origin')) return new WalletConnectClientError('origin_mismatch', rawError, walletName)
    if (lower.includes('busy')) return new WalletConnectClientError('busy', rawError, walletName)
    return new WalletConnectClientError('invalid_request', rawError, walletName)
  }
  return new WalletConnectClientError('invalid_request', undefined, walletName)
}

function attachNavigationAbort(
  win: BrowserWindowLike,
  outerSignal?: AbortSignal,
): { readonly signal: AbortSignal; readonly cleanup: () => void } {
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  if (outerSignal?.aborted) {
    controller.abort()
  } else {
    outerSignal?.addEventListener('abort', onAbort, { once: true })
  }
  const navEvents = ['pagehide', 'popstate', 'hashchange'] as const
  for (const evt of navEvents) {
    win.addEventListener(evt, onAbort)
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      outerSignal?.removeEventListener('abort', onAbort)
      for (const evt of navEvents) {
        win.removeEventListener(evt, onAbort)
      }
    },
  }
}

function waitForAck(
  port: MessagePort,
  timeoutMs: number | undefined,
  signal: AbortSignal,
  walletName?: string,
): Promise<readonly string[]> {
  return new Promise<readonly string[]>((resolve, reject) => {
    if (signal.aborted) {
      reject(new WalletConnectClientError('disconnected', undefined, walletName))
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const done = (fn: () => void) => {
      if (timer !== undefined) clearTimeout(timer)
      port.removeEventListener('message', onMessage)
      signal.removeEventListener('abort', onAbort)
      fn()
    }
    const onAbort = () =>
      done(() => reject(new WalletConnectClientError('disconnected', undefined, walletName)))
    const onMessage = (event: MessageEvent) => {
      if (!isTrustedPortEvent(event)) return
      const { data } = event
      if (data?.protocol !== BROWSER_CONNECT_PROTOCOL) return
      if (data.type === 'handshake-ack') {
        const methods: string[] = Array.isArray(data.methods) ? data.methods : []
        if (!methods.includes('wallet_authenticate')) {
          done(() =>
            reject(new WalletConnectClientError('unsupported_method', undefined, walletName)),
          )
        } else {
          done(() => resolve(methods))
        }
      } else if (data.type === 'handshake-error') {
        done(() => reject(mapErrorField(data.error, walletName)))
      }
    }
    port.addEventListener('message', onMessage)
    signal.addEventListener('abort', onAbort, { once: true })
    if (timeoutMs !== undefined) {
      timer = setTimeout(
        () => done(() => reject(new WalletConnectClientError('unavailable', undefined, walletName))),
        timeoutMs,
      )
    }
  })
}

function handshakeInitMessage(requestedChains?: readonly string[], targetWalletId?: string) {
  return {
    protocol: BROWSER_CONNECT_PROTOCOL,
    type: 'handshake-init' as const,
    ...(targetWalletId ? { targetWalletId } : {}),
    requestedChains: requestedChains ? [...requestedChains] : [],
  }
}

function discoverExtensions(
  win: BrowserWindowLike,
  expectedOrigin: string,
  requestedChains: readonly string[] | undefined,
  options: {
    readonly preferredWalletId?: string
    readonly offerTimeoutMs?: number
    readonly signal: AbortSignal
    readonly walletName?: string
  },
): Promise<readonly WalletOffer[]> {
  const discoveryId = newId()
  const timeoutMs = options.offerTimeoutMs ?? 80
  return new Promise<readonly WalletOffer[]>((resolve, reject) => {
    if (options.signal.aborted) {
      reject(new WalletConnectClientError('disconnected', undefined, options.walletName))
      return
    }
    const offers = new Map<string, WalletOffer>()
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      win.removeEventListener('message', onMessage)
      options.signal.removeEventListener('abort', onAbort)
      fn()
    }
    const onAbort = () =>
      finish(() =>
        reject(new WalletConnectClientError('disconnected', undefined, options.walletName)),
      )
    const onMessage = (event: MessageEvent) => {
      if (event.isTrusted !== true) return
      if (event.source !== win || event.origin !== expectedOrigin) return
      const data = event.data as {
        protocol?: unknown
        type?: unknown
        discoveryId?: unknown
        walletId?: unknown
        name?: unknown
        icon?: unknown
        methods?: unknown
      }
      if (
        data?.protocol !== BROWSER_CONNECT_PROTOCOL ||
        data.type !== 'handshake-offer' ||
        data.discoveryId !== discoveryId ||
        typeof data.walletId !== 'string' ||
        data.walletId.length === 0 ||
        typeof data.name !== 'string' ||
        data.name.length === 0
      ) {
        return
      }
      const offer: WalletOffer = Object.freeze({
        walletId: data.walletId,
        name: data.name,
        ...(typeof data.icon === 'string' && data.icon.length > 0 ? { icon: data.icon } : {}),
        ...(Array.isArray(data.methods)
          ? { methods: Object.freeze(data.methods.filter((m): m is string => typeof m === 'string')) }
          : {}),
      })
      offers.set(offer.walletId, offer)
      if (options.preferredWalletId && offer.walletId === options.preferredWalletId) {
        finish(() => resolve([offer]))
      }
    }
    const timer = setTimeout(() => finish(() => resolve([...offers.values()])), timeoutMs)
    win.addEventListener('message', onMessage)
    options.signal.addEventListener('abort', onAbort, { once: true })
    win.postMessage(
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        type: 'handshake-discover',
        discoveryId,
        requestedChains: requestedChains ? [...requestedChains] : [],
      },
      expectedOrigin,
    )
  })
}

async function openExtension(
  win: BrowserWindowLike,
  expectedOrigin: string,
  options: {
    readonly requestedChains?: readonly string[]
    readonly preferredWalletId?: string
    readonly selectWallet?: WalletAuthOptions['selectWallet']
    readonly offerTimeoutMs?: number
    readonly signal: AbortSignal
    readonly walletName?: string
  },
  ackTimeoutMs = 500,
): Promise<PortSession> {
  const offers = await discoverExtensions(win, expectedOrigin, options.requestedChains, {
    preferredWalletId: options.preferredWalletId,
    offerTimeoutMs: options.offerTimeoutMs,
    signal: options.signal,
    walletName: options.walletName,
  })

  let targetWalletId: string | undefined
  if (offers.length === 1) {
    targetWalletId = offers[0]!.walletId
  } else if (offers.length > 1) {
    const preferred = options.preferredWalletId
      ? offers.find(o => o.walletId === options.preferredWalletId)
      : undefined
    if (preferred) {
      targetWalletId = preferred.walletId
    } else if (options.selectWallet) {
      const picked = await options.selectWallet(offers)
      if (picked === null || picked === undefined) {
        throw new WalletConnectClientError('user_rejected', undefined, options.walletName)
      }
      const chosenId = typeof picked === 'string' ? picked : picked.walletId
      if (!offers.some(o => o.walletId === chosenId)) {
        throw new WalletConnectClientError('invalid_request', 'Selected wallet is not available.', options.walletName)
      }
      targetWalletId = chosenId
    } else {
      targetWalletId = offers[0]!.walletId
    }
  }

  const channel = new MessageChannel()
  channel.port1.start()
  // Transfer port2 ONLY to the targeted extension (never during handshake-discover).
  win.postMessage(
    handshakeInitMessage(options.requestedChains, targetWalletId),
    expectedOrigin,
    [channel.port2],
  )
  try {
    const methods = await waitForAck(channel.port1, ackTimeoutMs, options.signal, options.walletName)
    return {
      port: channel.port1,
      close: () => channel.port1.close(),
      methods,
    }
  } catch (error) {
    channel.port1.close()
    throw error
  }
}

async function openWebWithPopup(
  win: BrowserWindowLike,
  popup: PopupWindowLike,
  walletOrigin: string,
  requestedChains: readonly string[] | undefined,
  signal: AbortSignal,
  walletName?: string,
): Promise<PortSession> {
  let watch: ReturnType<typeof setInterval> | undefined
  const closedWatch = new Promise<never>((_, reject) => {
    watch = setInterval(() => {
      if (popup.closed) {
        clearInterval(watch)
        reject(new WalletConnectClientError('window_closed', undefined, walletName))
      }
    }, 100)
  })
  closedWatch.catch(() => {})
  const stopWatch = () => {
    if (watch !== undefined) clearInterval(watch)
  }

  let port: MessagePort | undefined
  try {
    let onMessage: ((event: MessageEvent) => void) | undefined
    let onAbort: (() => void) | undefined
    await Promise.race([
      closedWatch,
      new Promise<void>((resolve, reject) => {
        if (signal.aborted) {
          reject(new WalletConnectClientError('disconnected', undefined, walletName))
          return
        }
        onMessage = (event: MessageEvent) => {
          if (event.isTrusted !== true) return
          if (event.source !== popup || event.origin !== walletOrigin) return
          if (
            event.data?.protocol === BROWSER_CONNECT_PROTOCOL &&
            event.data.type === 'wallet-ready'
          ) {
            resolve()
          }
        }
        onAbort = () =>
          reject(new WalletConnectClientError('disconnected', undefined, walletName))
        win.addEventListener('message', onMessage)
        signal.addEventListener('abort', onAbort, { once: true })
      }),
    ]).finally(() => {
      if (onMessage) win.removeEventListener('message', onMessage)
      if (onAbort) signal.removeEventListener('abort', onAbort)
    })

    const channel = new MessageChannel()
    port = channel.port1
    port.start()
    popup.postMessage(handshakeInitMessage(requestedChains), walletOrigin, [channel.port2])
    const methods = await Promise.race([
      closedWatch,
      waitForAck(port, undefined, signal, walletName),
    ])
    return {
      port,
      methods,
      closed: closedWatch,
      close: (opts?: { readonly keepPopupOpen?: boolean }) => {
        stopWatch()
        port?.close()
        // C5/C6: on 'account_unsupported', stop polling and close MessagePort
        // WITHOUT calling popup.close() so recovery guidance stays visible.
        if (!opts?.keepPopupOpen && !popup.closed) {
          popup.close()
        }
      },
    }
  } catch (error) {
    stopWatch()
    port?.close()
    if (!popup.closed) popup.close()
    throw error
  }
}

function call<R>(
  session: PortSession,
  envelope: Record<string, unknown>,
  deadline: number | undefined,
  signal: AbortSignal,
  walletName?: string,
): Promise<R> {
  const id = envelope.id as string
  return new Promise<R>((resolve, reject) => {
    if (signal.aborted) {
      reject(new WalletConnectClientError('disconnected', undefined, walletName))
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      session.port.removeEventListener('message', onMessage)
      signal.removeEventListener('abort', onAbort)
      fn()
    }
    const onAbort = () =>
      finish(() => reject(new WalletConnectClientError('disconnected', undefined, walletName)))
    const onMessage = (event: MessageEvent) => {
      if (!isTrustedPortEvent(event)) return
      const { data } = event
      if (data?.protocol !== BROWSER_CONNECT_PROTOCOL) return
      if (data.type === 'connection-closed') {
        return finish(() =>
          reject(new WalletConnectClientError('disconnected', undefined, walletName)),
        )
      }
      if (data.id !== id) return
      if (data.error) finish(() => reject(mapErrorField(data.error, walletName)))
      else finish(() => resolve(data.result as R))
    }
    session.port.addEventListener('message', onMessage)
    signal.addEventListener('abort', onAbort, { once: true })
    session.closed?.catch(err => finish(() => reject(err)))
    if (deadline !== undefined) {
      timer = setTimeout(
        () => finish(() => reject(new WalletConnectClientError('expired', undefined, walletName))),
        Math.max(0, deadline - Date.now()) + 2000,
      )
    }
    session.port.postMessage(envelope)
  })
}

function checkResult(
  raw: unknown,
  expectedOrigin: string,
  expectedChallenge: WalletAuthChallengeInput,
  walletName?: string,
): WalletAuthenticateResult {
  let rec: Record<string, unknown>
  try {
    rec = assertExactObject(
      raw,
      {
        required: ['scheme', 'pubkey', 'signature', 'origin', 'nonce', 'issuedAt', 'expiresAt', 'action'],
        optional: ['chainAddresses', 'customerInfo'],
      },
      'walletAuthResult',
    )
  } catch {
    throw new WalletConnectClientError('invalid_request', undefined, walletName)
  }
  const expectedAction = expectedChallenge.action ?? 'login'
  if (
    rec.scheme !== BROWSER_CONNECT_AUTH_SCHEME ||
    typeof rec.pubkey !== 'string' ||
    !/^[0-9a-f]{64}$/.test(rec.pubkey) ||
    typeof rec.signature !== 'string' ||
    !/^[0-9a-f]{128}$/.test(rec.signature) ||
    rec.origin !== expectedOrigin ||
    rec.nonce !== expectedChallenge.nonce ||
    rec.issuedAt !== expectedChallenge.issuedAt ||
    rec.expiresAt !== expectedChallenge.expiresAt ||
    rec.action !== expectedAction
  ) {
    throw new WalletConnectClientError(
      'invalid_request',
      'The wallet returned an authentication result that does not match this challenge.',
      walletName,
    )
  }
  let chainAddresses: Readonly<Record<string, string>> | undefined
  let customerInfo: ReturnType<typeof validateCustomerInfo>
  try {
    chainAddresses = validateChainAddresses(rec.chainAddresses)
    customerInfo = validateCustomerInfo(rec.customerInfo)
  } catch {
    throw new WalletConnectClientError('invalid_request', undefined, walletName)
  }
  return Object.freeze({
    scheme: BROWSER_CONNECT_AUTH_SCHEME,
    pubkey: rec.pubkey,
    signature: rec.signature,
    origin: rec.origin,
    nonce: rec.nonce,
    issuedAt: rec.issuedAt,
    expiresAt: rec.expiresAt,
    action: expectedAction,
    ...(chainAddresses === undefined ? {} : { chainAddresses }),
    ...(customerInfo === undefined ? {} : { customerInfo }),
  })
}

interface SyncGatePlan {
  readonly win: BrowserWindowLike
  readonly expectedOrigin: string
  readonly mode: WalletConnectTransport
  readonly popup?: PopupWindowLike
  readonly walletOrigin?: string
}

/**
 * Synchronous pre-await gate (C5, C7):
 * 1. Enforce `window.top === window`, canonical `window.location.origin`,
 *    and `navigator.userActivation?.isActive`.
 * 2. Require explicit `walletUrl` whenever `'web'` or `'auto'` fallback can trigger.
 * 3. Run synchronous click-only cancelable DOM probe (`new Event('browser-connect:probe', { cancelable: true })`).
 * 4. If using web popup, call `window.open(..., '', ...)` synchronously BEFORE any `await`.
 */
function runSyncEntryGate(options: {
  readonly transport?: WalletConnectTransport | 'auto'
  readonly walletUrl?: string
  readonly walletName?: string
  readonly requestedChains?: readonly string[]
}): SyncGatePlan {
  const messages = createWalletConnectMessages(options.walletName)
  const win = getWindow(messages)
  if (win.top !== win) {
    throw new WalletConnectClientError('origin_mismatch', messages.origin_mismatch, options.walletName)
  }
  let expectedOrigin: string
  try {
    expectedOrigin = normalizeOrigin(win.location?.origin)
  } catch {
    throw new WalletConnectClientError('origin_mismatch', messages.origin_mismatch, options.walletName)
  }
  if (
    typeof win.navigator?.userActivation?.isActive === 'boolean' &&
    !win.navigator.userActivation.isActive
  ) {
    throw new WalletConnectClientError(
      'invalid_request',
      'Wallet sign-in must be triggered directly from a user click.',
      options.walletName,
    )
  }

  const transport = options.transport ?? 'auto'
  if ((transport === 'web' || transport === 'auto') && !options.walletUrl) {
    throw new WalletConnectClientError(
      'invalid_request',
      'walletUrl is required when using web or auto transport.',
      options.walletName,
    )
  }

  let hasExtension = false
  if (transport !== 'web') {
    const probeEvent = new Event('browser-connect:probe', { cancelable: true })
    hasExtension = typeof win.dispatchEvent === 'function' ? !win.dispatchEvent(probeEvent) : false
  }

  if (transport === 'extension') {
    if (!hasExtension) {
      throw new WalletConnectClientError('unavailable', messages.unavailable, options.walletName)
    }
    return { win, expectedOrigin, mode: 'extension' }
  }

  if (transport === 'auto' && hasExtension) {
    return { win, expectedOrigin, mode: 'extension' }
  }

  // Web popup transport (or 'auto' fallback when !hasExtension):
  // Open synchronously before any await using empty target '' (never 'vase-connect').
  const { origin: walletOrigin, connectUrl } = walletConnectUrl(
    options.walletUrl!,
    expectedOrigin,
    options.requestedChains,
  )
  const popup = win.open(connectUrl, '', 'popup,width=440,height=720')
  if (!popup) {
    throw new WalletConnectClientError('popup_blocked', messages.popup_blocked, options.walletName)
  }
  return { win, expectedOrigin, mode: 'web', popup, walletOrigin }
}

function validateChallengeInput(
  challenge: WalletAuthChallengeInput,
  walletName?: string,
): WalletAuthChallengeInput {
  try {
    validateNonce(challenge.nonce)
    const issued = parseTimestamp(challenge.issuedAt)
    const expires = parseTimestamp(challenge.expiresAt)
    if (expires <= issued) throw new Error('expiresAt must be after issuedAt.')
    if (challenge.statement !== undefined) validateStatement(challenge.statement)
  } catch (error) {
    throw new WalletConnectClientError(
      'invalid_request',
      error instanceof Error ? error.message : undefined,
      walletName,
    )
  }
  return challenge
}

/**
 * Request a `browser-connect/1` `wallet_authenticate` proof from an installed
 * extension or hosted `/connect` web wallet. MUST be called directly inside a
 * user click handler (synchronous probe + `window.open` occur before any `await`).
 */
export async function requestWalletAuth(
  options: WalletAuthOptions,
): Promise<WalletAuthenticateResult> {
  // Validate static request fields synchronously before opening any popup.
  let requestedChains: readonly string[] | undefined
  let requestedCustomerInfo: RequestedCustomerInfo | undefined
  try {
    requestedChains = validateRequestedChains(options.requestedChains)
    requestedCustomerInfo = validateRequestedCustomerInfo(options.requestedCustomerInfo)
  } catch (error) {
    throw new WalletConnectClientError(
      'invalid_request',
      error instanceof Error ? error.message : undefined,
      options.walletName,
    )
  }

  const plan = runSyncEntryGate({ ...options, requestedChains })
  const nav = attachNavigationAbort(plan.win, options.signal)

  let session: PortSession | undefined
  let keepPopupOpen = false
  try {
    const sessionPromise =
      plan.mode === 'extension'
        ? openExtension(plan.win, plan.expectedOrigin, {
            requestedChains,
            preferredWalletId: options.preferredWalletId,
            selectWallet: options.selectWallet,
            offerTimeoutMs: options.offerTimeoutMs,
            signal: nav.signal,
            walletName: options.walletName,
          })
        : openWebWithPopup(
            plan.win,
            plan.popup!,
            plan.walletOrigin!,
            requestedChains,
            nav.signal,
            options.walletName,
          )

    const challengePromise = Promise.resolve().then(() =>
      typeof options.challenge === 'function' ? options.challenge() : options.challenge,
    )

    const [openedSession, rawChallenge] = await Promise.all([sessionPromise, challengePromise])
    session = openedSession
    const resolvedChallenge = validateChallengeInput(rawChallenge, options.walletName)
    const deadline = parseTimestamp(resolvedChallenge.expiresAt)

    const result = await call<WalletAuthenticateResult>(
      session,
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: newId(),
        method: 'wallet_authenticate',
        nonce: resolvedChallenge.nonce,
        issuedAt: resolvedChallenge.issuedAt,
        expiresAt: resolvedChallenge.expiresAt,
        action: resolvedChallenge.action ?? 'login',
        ...(resolvedChallenge.statement ? { statement: resolvedChallenge.statement } : {}),
        ...(requestedChains?.length ? { requestedChains: [...requestedChains] } : {}),
        ...(requestedCustomerInfo ? { requestedCustomerInfo } : {}),
      },
      deadline,
      nav.signal,
      options.walletName,
    )
    return checkResult(result, plan.expectedOrigin, resolvedChallenge, options.walletName)
  } catch (error) {
    if (error instanceof WalletConnectClientError && error.code === 'account_unsupported') {
      keepPopupOpen = true
    }
    throw error
  } finally {
    nav.cleanup()
    if (session) {
      session.close({ keepPopupOpen })
    } else if (plan.popup && !keepPopupOpen && !plan.popup.closed) {
      plan.popup.close()
    }
  }
}

/** Revoke remembered sign-in consent for this origin in the user's wallet. */
export async function disconnectWallet(options: WalletDisconnectOptions = {}): Promise<void> {
  const plan = runSyncEntryGate(options)
  const nav = attachNavigationAbort(plan.win, options.signal)

  let session: PortSession | undefined
  try {
    session =
      plan.mode === 'extension'
        ? await openExtension(plan.win, plan.expectedOrigin, {
            preferredWalletId: options.preferredWalletId,
            selectWallet: options.selectWallet,
            offerTimeoutMs: options.offerTimeoutMs,
            signal: nav.signal,
            walletName: options.walletName,
          })
        : await openWebWithPopup(
            plan.win,
            plan.popup!,
            plan.walletOrigin!,
            undefined,
            nav.signal,
            options.walletName,
          )
    await call(
      session,
      { protocol: BROWSER_CONNECT_PROTOCOL, id: newId(), method: 'wallet_disconnect' },
      Date.now() + 60_000,
      nav.signal,
      options.walletName,
    )
  } finally {
    nav.cleanup()
    if (session) {
      session.close()
    } else if (plan.popup && !plan.popup.closed) {
      plan.popup.close()
    }
  }
}

/**
 * Request a `browser-connect/1` `wallet_signMessage` (`lotus-chain-bound-compact-ecdsa-v1`)
 * signature from an installed extension or hosted `/connect` web wallet.
 * MUST be called directly inside a user click handler so the synchronous
 * extension probe runs while `navigator.userActivation.isActive` is true.
 */
export async function requestWalletSignMessage(
  options: WalletSignMessageClientOptions,
): Promise<WalletSignMessageResult> {
  if (typeof options.params !== 'function') {
    try {
      validateSignMessageParams(options.params)
    } catch (error) {
      throw new WalletConnectClientError(
        'invalid_request',
        error instanceof Error ? error.message : undefined,
        options.walletName,
      )
    }
  }

  const plan = runSyncEntryGate(options)
  const nav = attachNavigationAbort(plan.win, options.signal)

  let session: PortSession | undefined
  let keepPopupOpen = false
  try {
    const sessionPromise =
      plan.mode === 'extension'
        ? openExtension(plan.win, plan.expectedOrigin, {
            preferredWalletId: options.preferredWalletId,
            selectWallet: options.selectWallet,
            offerTimeoutMs: options.offerTimeoutMs,
            signal: nav.signal,
            walletName: options.walletName,
          })
        : openWebWithPopup(
            plan.win,
            plan.popup!,
            plan.walletOrigin!,
            undefined,
            nav.signal,
            options.walletName,
          )

    const paramsPromise = Promise.resolve().then(() =>
      typeof options.params === 'function' ? options.params() : options.params,
    )

    const [openedSession, rawParams] = await Promise.all([sessionPromise, paramsPromise])
    session = openedSession

    if (
      Array.isArray(session.methods) &&
      session.methods.length > 0 &&
      !session.methods.includes('wallet_signMessage')
    ) {
      throw new WalletConnectClientError(
        'unsupported_method',
        undefined,
        options.walletName,
      )
    }

    let validatedParams
    try {
      validatedParams = validateSignMessageParams(rawParams)
    } catch (error) {
      throw new WalletConnectClientError(
        'invalid_request',
        error instanceof Error ? error.message : undefined,
        options.walletName,
      )
    }

    const timeoutMs =
      typeof options.timeoutMs === 'number' && options.timeoutMs > 0
        ? options.timeoutMs
        : 90_000
    const rawResult = await call<unknown>(
      session,
      {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: newId(),
        method: 'wallet_signMessage',
        params: validatedParams,
      },
      Date.now() + timeoutMs,
      nav.signal,
      options.walletName,
    )
    let result: WalletSignMessageResult
    try {
      result = validateSignMessageResult(rawResult)
    } catch (error) {
      throw new WalletConnectClientError(
        'invalid_request',
        error instanceof Error ? error.message : undefined,
        options.walletName,
      )
    }
    if (validatedParams.address && result.address !== validatedParams.address) {
      throw new WalletConnectClientError(
        'invalid_request',
        'Wallet returned a signature for a different address than requested.',
        options.walletName,
      )
    }
    return result
  } catch (error) {
    if (error instanceof WalletConnectClientError && error.code === 'account_unsupported') {
      keepPopupOpen = true
    }
    throw error
  } finally {
    nav.cleanup()
    if (session) {
      session.close({ keepPopupOpen })
    } else if (plan.popup && !keepPopupOpen && !plan.popup.closed) {
      plan.popup.close()
    }
  }
}
