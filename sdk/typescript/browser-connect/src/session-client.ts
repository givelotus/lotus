import { validateAuthNonce } from './challenge.js'
import {
  ANNOUNCE_COUPON_DROP_METHOD,
  COUPON_DROP_MAX_ROTATION_INDEX,
  ORIGIN_DROP_ADDRESS_METHOD,
  type AnnounceCouponDropRequest,
  type AnnounceCouponDropResponse,
  type CouponTokenBundle,
  type OriginDropAddressOptions,
  type OriginDropAddressRequest,
  type OriginDropAddressResponse,
} from './coupon-drops.js'
import {
  AUTH_MAX_LIFETIME_MS,
  formatUtcTimestamp,
  parseTimestamp,
  validateAssetIdentifier,
  validateCaip2ChainId,
  validateCommitmentHex,
  validateContractCallIntent,
  validateRequestedChains,
  validateRequestedCustomerInfo,
  validateSessionAllowancePayload,
  validateSignMessageParams,
  validateSignMessageResult,
} from './protocol.js'
import {
  ALLOWED_AUTH_ACTIONS,
  BROWSER_CONNECT_PROTOCOL,
  BrowserConnectError,
  type BrowserConnectSession,
  type BrowserConnectWindowTarget,
  type BurnIntentPayload,
  type BurnOptions,
  type CallContractOptions,
  type ConnectWalletOptions,
  type ContractCallIntentPayload,
  type FulfillIntentOptions,
  type HandshakeAck,
  type PaymentIntentPayload,
  type PayOptions,
  type RequestOptions,
  type SessionAllowanceOptions,
  type SessionAllowanceRevokeResult,
  type SessionAllowanceStatus,
  type WalletAuthenticateAction,
  type WalletAuthenticateOptions,
  type WalletAuthenticateRequest,
  type WalletAuthenticateResult,
  type WalletFulfillIntentRequest,
  type WalletFulfillIntentResult,
  type WalletRequestSessionAllowanceRequest,
  type WalletSignMessageOptions,
  type WalletSignMessageRequest,
  type WalletSignMessageResult,
} from './types.js'
import { isTrustedPortEvent } from './wallet-transport.js'

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 3_000
const DEFAULT_REQUEST_TIMEOUT_MS = 90_000
const DEFAULT_AUTH_TTL_MS = 5 * 60_000
const MAX_MEMO_CHARS = 140
const MAX_STATEMENT_CHARS = 280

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

function normalizeAmountAtoms(
  value: bigint | string | number | undefined,
  options: { allowZero?: boolean; label?: string } = {},
): bigint {
  const allowZero = options.allowZero === true
  const label = options.label ?? 'Payment'
  if (typeof value === 'bigint') {
    if (allowZero ? value < 0n : value <= 0n) {
      throw new BrowserConnectError(
        'INVALID_REQUEST',
        allowZero
          ? `${label} amount must be zero or greater.`
          : `${label} amount must be greater than zero.`,
      )
    }
    return value
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || (allowZero ? value < 0 : value <= 0)) {
      throw new BrowserConnectError(
        'INVALID_REQUEST',
        allowZero
          ? `Numeric ${label.toLowerCase()} amount must be a non-negative safe integer in base units.`
          : `Numeric ${label.toLowerCase()} amount must be a positive safe integer in base units.`,
      )
    }
    return BigInt(value)
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = BigInt(value.trim())
    if (allowZero ? parsed < 0n : parsed <= 0n) {
      throw new BrowserConnectError(
        'INVALID_REQUEST',
        allowZero
          ? `${label} amount must be zero or greater.`
          : `${label} amount must be greater than zero.`,
      )
    }
    return parsed
  }
  throw new BrowserConnectError(
    'INVALID_REQUEST',
    allowZero
      ? `${label} amount (amount or amountAtoms) must be a non-negative integer in chain base units.`
      : `${label} amount (amount or amountAtoms) must be a positive integer in chain base units.`,
  )
}

function buildAuthenticateRequest(
  id: string,
  options: WalletAuthenticateOptions,
): WalletAuthenticateRequest {
  let nonce: string
  try {
    nonce = validateAuthNonce(options.nonce)
  } catch (err) {
    throw new BrowserConnectError(
      'INVALID_REQUEST',
      err instanceof Error ? err.message : 'Invalid authentication nonce.',
    )
  }

  const nowMs = Math.floor(Date.now() / 1000) * 1000
  const issuedAt = options.issuedAt ?? formatUtcTimestamp(nowMs)
  let issuedAtMs: number
  try {
    issuedAtMs = parseTimestamp(issuedAt)
  } catch {
    throw new BrowserConnectError('INVALID_REQUEST', 'issuedAt must be a valid RFC 3339 timestamp.')
  }

  const expiresAt = options.expiresAt ?? formatUtcTimestamp(issuedAtMs + DEFAULT_AUTH_TTL_MS)
  let expiresAtMs: number
  try {
    expiresAtMs = parseTimestamp(expiresAt)
  } catch {
    throw new BrowserConnectError(
      'INVALID_REQUEST',
      'expiresAt must be a valid RFC 3339 timestamp.',
    )
  }
  if (expiresAtMs <= issuedAtMs || expiresAtMs - issuedAtMs > AUTH_MAX_LIFETIME_MS) {
    throw new BrowserConnectError(
      'INVALID_REQUEST',
      'expiresAt must be after issuedAt and within 10 minutes.',
    )
  }

  const action: WalletAuthenticateAction = options.action ?? 'login'
  if (!ALLOWED_AUTH_ACTIONS.includes(action)) {
    throw new BrowserConnectError(
      'INVALID_REQUEST',
      `Unsupported authentication action: ${String(action)}`,
    )
  }

  if (options.statement !== undefined && options.statement.length > MAX_STATEMENT_CHARS) {
    throw new BrowserConnectError(
      'INVALID_REQUEST',
      `Authentication statement must be at most ${MAX_STATEMENT_CHARS} characters.`,
    )
  }

  let requestedChains: readonly string[] | undefined
  let requestedCustomerInfo: ReturnType<typeof validateRequestedCustomerInfo>
  try {
    requestedChains = validateRequestedChains(options.requestedChains)
    requestedCustomerInfo = validateRequestedCustomerInfo(options.requestedCustomerInfo)
  } catch (err) {
    throw new BrowserConnectError(
      'INVALID_REQUEST',
      err instanceof Error ? err.message : 'Invalid request fields.',
    )
  }

  return {
    protocol: BROWSER_CONNECT_PROTOCOL,
    id,
    method: 'wallet_authenticate',
    nonce,
    issuedAt,
    expiresAt,
    action,
    ...(options.statement !== undefined ? { statement: options.statement } : {}),
    ...(requestedChains !== undefined ? { requestedChains } : {}),
    ...(requestedCustomerInfo !== undefined ? { requestedCustomerInfo } : {}),
  }
}

function buildPaymentIntent(options: PayOptions): PaymentIntentPayload {
  const recipient = (options.recipient ?? options.to ?? '').trim()
  if (recipient.length === 0) {
    throw new BrowserConnectError(
      'INVALID_REQUEST',
      'Payment recipient (to or recipient) is required.',
    )
  }
  const amountAtoms = normalizeAmountAtoms(options.amountAtoms ?? options.amount)
  if (options.memo !== undefined && options.memo.length > MAX_MEMO_CHARS) {
    throw new BrowserConnectError(
      'INVALID_REQUEST',
      `Payment memo must be at most ${MAX_MEMO_CHARS} characters.`,
    )
  }
  let asset: string | undefined
  if (options.asset !== undefined) {
    try {
      asset = validateAssetIdentifier(options.asset, options.caip2)
    } catch (err) {
      throw new BrowserConnectError(
        'INVALID_REQUEST',
        err instanceof Error ? err.message : 'Invalid payment asset identifier.',
      )
    }
  }

  const intent: PaymentIntentPayload = {
    kind: 'payment',
    recipient,
    amountAtoms,
  }
  if (asset !== undefined) intent.asset = asset
  if (options.memo !== undefined) intent.memo = options.memo
  if (options.orderId !== undefined) intent.orderId = options.orderId
  if (options.expiresAt !== undefined) intent.expiresAt = options.expiresAt
  if (options.acceptedCouponTokenIds !== undefined) {
    intent.acceptedCouponTokenIds = [...options.acceptedCouponTokenIds]
  }
  if (options.couponDiscountXpi !== undefined) {
    intent.couponDiscountXpi = options.couponDiscountXpi
  }
  return intent
}

function buildBurnIntent(options: BurnOptions): BurnIntentPayload {
  let asset: string | undefined
  if (options.asset !== undefined) {
    try {
      asset = validateAssetIdentifier(options.asset, options.caip2)
    } catch (err) {
      throw new BrowserConnectError(
        'INVALID_REQUEST',
        err instanceof Error ? err.message : 'Invalid burn asset identifier.',
      )
    }
  }
  let commitmentHex: string | undefined
  if (options.commitmentHex !== undefined) {
    try {
      commitmentHex = validateCommitmentHex(options.commitmentHex)
    } catch (err) {
      throw new BrowserConnectError(
        'INVALID_REQUEST',
        err instanceof Error ? err.message : 'Invalid burn commitmentHex.',
      )
    }
  }
  const allowZero = commitmentHex !== undefined && asset === undefined
  const rawAmount = options.amountAtoms ?? options.amount ?? (allowZero ? 0n : undefined)
  const amountAtoms = normalizeAmountAtoms(rawAmount, { allowZero, label: 'Burn' })
  if (options.memo !== undefined && options.memo.length > MAX_MEMO_CHARS) {
    throw new BrowserConnectError(
      'INVALID_REQUEST',
      `Burn memo must be at most ${MAX_MEMO_CHARS} characters.`,
    )
  }

  const intent: BurnIntentPayload = {
    kind: 'burn',
    amountAtoms,
  }
  if (asset !== undefined) intent.asset = asset
  if (commitmentHex !== undefined) intent.commitmentHex = commitmentHex
  if (options.memo !== undefined) intent.memo = options.memo
  if (options.orderId !== undefined) intent.orderId = options.orderId
  if (options.expiresAt !== undefined) intent.expiresAt = options.expiresAt
  return intent
}

function buildContractCallIntent(options: CallContractOptions): ContractCallIntentPayload {
  let validated
  try {
    validated = validateContractCallIntent(
      {
        kind: 'contractCall',
        artifact: options.artifact,
        method: options.method,
        ...(options.args !== undefined ? { args: options.args } : {}),
        ...(options.contractInputs !== undefined ? { contractInputs: options.contractInputs } : {}),
        ...(options.reads !== undefined ? { reads: options.reads } : {}),
        ...(options.outputs !== undefined ? { outputs: options.outputs } : {}),
        ...(options.lock !== undefined ? { lock: options.lock } : {}),
        ...(options.maxFeeAtoms !== undefined ? { maxFeeAtoms: options.maxFeeAtoms } : {}),
        ...(options.tradePreview !== undefined ? { tradePreview: options.tradePreview } : {}),
        ...(options.memo !== undefined ? { memo: options.memo } : {}),
        ...(options.orderId !== undefined ? { orderId: options.orderId } : {}),
        ...(options.expiresAt !== undefined ? { expiresAt: options.expiresAt } : {}),
      },
      options.caip2,
    )
  } catch (err) {
    throw new BrowserConnectError(
      'INVALID_REQUEST',
      err instanceof Error ? err.message : 'Invalid contractCall intent.',
    )
  }
  const intent: ContractCallIntentPayload = {
    kind: 'contractCall',
    artifact: validated.artifact,
    method: validated.method,
    args: { ...validated.args },
  }
  if (validated.contractInputs !== undefined) {
    intent.contractInputs = validated.contractInputs.map((input) => ({
      prevTxid: input.prevTxid,
      prevIndex: input.prevIndex,
      sequence: input.sequence,
      ...(input.coin !== undefined
        ? {
            coin: {
              value: input.coin.value,
              ...(input.coin.branches !== undefined ? { branches: [...input.coin.branches] } : {}),
              ...(input.coin.paths !== undefined
                ? { paths: input.coin.paths.map((p) => [...p]) }
                : {}),
              ...(input.coin.recipient !== undefined ? { recipient: input.coin.recipient } : {}),
              ...(input.coin.asset !== undefined ? { asset: input.coin.asset } : {}),
              ...(input.coin.stateRoot !== undefined ? { stateRoot: input.coin.stateRoot } : {}),
              ...(input.coin.burn !== undefined ? { burn: input.coin.burn } : {}),
            },
          }
        : {}),
    }))
  }
  if (validated.reads !== undefined) {
    intent.reads = validated.reads.map((read) => ({
      prevTxid: read.prevTxid,
      prevIndex: read.prevIndex,
    }))
  }
  if (validated.outputs !== undefined) {
    intent.outputs = validated.outputs.map((out) => ({
      value: out.value,
      ...(out.branches !== undefined ? { branches: [...out.branches] } : {}),
      ...(out.paths !== undefined ? { paths: out.paths.map((p) => [...p]) } : {}),
      ...(out.recipient !== undefined ? { recipient: out.recipient } : {}),
      ...(out.asset !== undefined ? { asset: out.asset } : {}),
      ...(out.stateRoot !== undefined ? { stateRoot: out.stateRoot } : {}),
      ...(out.burn !== undefined ? { burn: out.burn } : {}),
    }))
  }
  if (validated.lock !== undefined) intent.lock = validated.lock
  if (validated.maxFeeAtoms !== undefined) intent.maxFeeAtoms = validated.maxFeeAtoms
  if (validated.tradePreview !== undefined) intent.tradePreview = { ...validated.tradePreview }
  if (validated.memo !== undefined) intent.memo = validated.memo
  if (validated.orderId !== undefined) intent.orderId = validated.orderId
  if (validated.expiresAt !== undefined) intent.expiresAt = validated.expiresAt
  return intent
}

function buildFulfillIntentRequest(
  id: string,
  options: FulfillIntentOptions,
): WalletFulfillIntentRequest {
  let validatedAllowance: ReturnType<typeof validateSessionAllowancePayload> | undefined
  try {
    validateCaip2ChainId(options.caip2)
    validateRequestedCustomerInfo(options.requestedCustomerInfo)
    if (options.sessionAllowance !== undefined) {
      validatedAllowance = validateSessionAllowancePayload(
        options.sessionAllowance,
        Date.now(),
        { requireScopedContractCall: true },
      )
      if (validatedAllowance.caip2 !== undefined && validatedAllowance.caip2 !== options.caip2) {
        throw new Error(
          `Session allowance caip2 "${validatedAllowance.caip2}" does not match request caip2 "${options.caip2}".`,
        )
      }
    }
  } catch (err) {
    throw new BrowserConnectError(
      'INVALID_REQUEST',
      err instanceof Error
        ? err.message
        : 'A valid CAIP-2 chain identifier (caip2) is required.',
    )
  }
  const request: WalletFulfillIntentRequest = {
    protocol: BROWSER_CONNECT_PROTOCOL,
    id,
    method: 'wallet_fulfillIntent',
    caip2: options.caip2,
    intent: options.intent,
  }
  if (options.broadcast !== undefined) request.broadcast = options.broadcast
  if (options.requestedCustomerInfo !== undefined) {
    request.requestedCustomerInfo = options.requestedCustomerInfo
  }
  if (validatedAllowance !== undefined) {
    request.sessionAllowance = {
      ...(validatedAllowance.caip2 !== undefined ? { caip2: validatedAllowance.caip2 } : {}),
      maxPerTxAtoms: validatedAllowance.maxPerTxAtoms,
      ...(validatedAllowance.maxPerCallAtoms !== undefined
        ? { maxPerCallAtoms: validatedAllowance.maxPerCallAtoms }
        : {}),
      maxTotalAtoms: validatedAllowance.maxTotalAtoms,
      allowedKinds: [...validatedAllowance.allowedKinds],
      ...(validatedAllowance.allowedContractRoots !== undefined
        ? { allowedContractRoots: [...validatedAllowance.allowedContractRoots] }
        : {}),
      ...(validatedAllowance.allowedBranchRoots !== undefined
        ? { allowedBranchRoots: [...validatedAllowance.allowedBranchRoots] }
        : {}),
      ...(validatedAllowance.allowedMethods !== undefined
        ? { allowedMethods: [...validatedAllowance.allowedMethods] }
        : {}),
      expiresAt: validatedAllowance.expiresAt,
      ...(validatedAllowance.label !== undefined ? { label: validatedAllowance.label } : {}),
    }
  }
  return request
}

function buildRequestSessionAllowanceRequest(
  id: string,
  options: SessionAllowanceOptions,
): WalletRequestSessionAllowanceRequest {
  let validated
  try {
    validated = validateSessionAllowancePayload({
      ...(options.caip2 !== undefined ? { caip2: options.caip2 } : {}),
      maxPerTxAtoms: options.maxPerTxAtoms,
      ...(options.maxPerCallAtoms !== undefined
        ? { maxPerCallAtoms: options.maxPerCallAtoms }
        : {}),
      maxTotalAtoms: options.maxTotalAtoms,
      allowedKinds: options.allowedKinds,
      ...(options.allowedContractRoots !== undefined
        ? { allowedContractRoots: options.allowedContractRoots }
        : {}),
      ...(options.allowedBranchRoots !== undefined
        ? { allowedBranchRoots: options.allowedBranchRoots }
        : {}),
      ...(options.allowedMethods !== undefined
        ? { allowedMethods: options.allowedMethods }
        : {}),
      ...(options.expiresAt !== undefined ? { expiresAt: options.expiresAt } : {}),
      ...(options.label !== undefined ? { label: options.label } : {}),
    })
  } catch (err) {
    throw new BrowserConnectError(
      'INVALID_REQUEST',
      err instanceof Error ? err.message : 'Invalid session allowance request.',
    )
  }
  return {
    protocol: BROWSER_CONNECT_PROTOCOL,
    id,
    method: 'wallet_requestSessionAllowance',
    ...(validated.caip2 !== undefined ? { caip2: validated.caip2 } : {}),
    maxPerTxAtoms: validated.maxPerTxAtoms,
    ...(validated.maxPerCallAtoms !== undefined
      ? { maxPerCallAtoms: validated.maxPerCallAtoms }
      : {}),
    maxTotalAtoms: validated.maxTotalAtoms,
    allowedKinds: [...validated.allowedKinds],
    ...(validated.allowedContractRoots !== undefined
      ? { allowedContractRoots: [...validated.allowedContractRoots] }
      : {}),
    ...(validated.allowedBranchRoots !== undefined
      ? { allowedBranchRoots: [...validated.allowedBranchRoots] }
      : {}),
    ...(validated.allowedMethods !== undefined
      ? { allowedMethods: [...validated.allowedMethods] }
      : {}),
    expiresAt: validated.expiresAt,
    ...(validated.label !== undefined ? { label: validated.label } : {}),
  }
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

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

/**
 * Establish a stealth `browser-connect/1` `MessageChannel` session with a
 * compliant browser wallet extension.
 */
export function connectWallet(options: ConnectWalletOptions = {}): Promise<BrowserConnectSession> {
  const targetWindow = resolveWindowTarget(options)
  const timeoutMs = options.timeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS
  const defaultRequestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
  const targetOrigin = options.origin ?? targetWindow.location.origin
  const requestedChains = options.requestedChains ?? []

  let channel: MessageChannel
  try {
    channel = options.createMessageChannel ? options.createMessageChannel() : new MessageChannel()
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

  return new Promise<BrowserConnectSession>((resolveHandshake, rejectHandshake) => {
    let handshakeComplete = false
    let isClosed = false
    const pending = new Map<string, PendingRequest>()
    const closeListeners = new Set<(reason?: string) => void>()

    const cleanupPort = () => {
      try {
        port.onmessage = null
        port.onmessageerror = null
        port.close()
      } catch {
        // Ignore already-closed port errors.
      }
    }

    const notifyPeerClosed = () => {
      try {
        port.postMessage({ protocol: BROWSER_CONNECT_PROTOCOL, type: 'connection-closed' })
      } catch {
        // Ignore already-closed port errors.
      }
    }

    const closeSession = (reason?: string, { notifyPeer = true } = {}) => {
      if (isClosed) return
      isClosed = true
      for (const [id, entry] of pending) {
        clearTimeout(entry.timer)
        pending.delete(id)
        entry.reject(
          new BrowserConnectError(
            'CONNECTION_CLOSED',
            reason ?? 'Wallet connection closed before completing the request.',
          ),
        )
      }
      if (notifyPeer) {
        notifyPeerClosed()
      }
      cleanupPort()
      for (const listener of closeListeners) {
        try {
          listener(reason)
        } catch {
          // Isolate listener errors.
        }
      }
      closeListeners.clear()
    }

    const handshakeTimer = setTimeout(() => {
      if (handshakeComplete || isClosed) return
      isClosed = true
      notifyPeerClosed()
      cleanupPort()
      rejectHandshake(
        new BrowserConnectError(
          'HANDSHAKE_TIMEOUT',
          'Timed out waiting for a browser-connect/1 wallet handshake-ack. Ensure the wallet extension is installed and invoked from a user gesture.',
        ),
      )
    }, timeoutMs)

    const createSession = (metadata: HandshakeAck): BrowserConnectSession => {
      const request = <TResult = unknown>(
        payload: Record<string, unknown>,
        reqOptions?: RequestOptions,
      ): Promise<TResult> => {
        if (isClosed) {
          return Promise.reject(
            new BrowserConnectError('CONNECTION_CLOSED', 'Wallet session is closed.'),
          )
        }
        const id =
          typeof payload.id === 'string' && payload.id.length > 0
            ? payload.id
            : generateRequestId()
        const envelope = {
          ...payload,
          protocol: BROWSER_CONNECT_PROTOCOL,
          id,
        }
        const reqTimeoutMs = reqOptions?.timeoutMs ?? defaultRequestTimeoutMs

        return new Promise<TResult>((resolve, reject) => {
          const timer = setTimeout(() => {
            pending.delete(id)
            reject(
              new BrowserConnectError(
                'REQUEST_TIMEOUT',
                `Wallet request "${String(payload.method ?? 'unknown')}" timed out after ${reqTimeoutMs}ms.`,
              ),
            )
          }, reqTimeoutMs)

          pending.set(id, {
            resolve: resolve as (value: unknown) => void,
            reject,
            timer,
          })

          try {
            port.postMessage(envelope)
          } catch (err) {
            clearTimeout(timer)
            pending.delete(id)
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

      const fulfillIntentMethod = (
        intentOptions: FulfillIntentOptions,
      ): Promise<WalletFulfillIntentResult> => {
        const id = generateRequestId()
        const req = buildFulfillIntentRequest(id, intentOptions)
        return request<WalletFulfillIntentResult>(req as unknown as Record<string, unknown>, {
          timeoutMs: intentOptions.timeoutMs,
        })
      }

      return {
        protocol: BROWSER_CONNECT_PROTOCOL,
        metadata,
        get closed() {
          return isClosed
        },
        request,
        authenticate(authOptions: WalletAuthenticateOptions): Promise<WalletAuthenticateResult> {
          const id = generateRequestId()
          const req = buildAuthenticateRequest(id, authOptions)
          return request<WalletAuthenticateResult>(req as unknown as Record<string, unknown>, {
            timeoutMs: authOptions.timeoutMs,
          })
        },
        async signMessage(signOptions: WalletSignMessageOptions): Promise<WalletSignMessageResult> {
          let params
          try {
            params = validateSignMessageParams({
              message: signOptions.message,
              ...(signOptions.address !== undefined ? { address: signOptions.address } : {}),
              ...(signOptions.network !== undefined ? { network: signOptions.network } : {}),
            })
          } catch (err) {
            throw new BrowserConnectError(
              'INVALID_REQUEST',
              err instanceof Error ? err.message : 'Invalid wallet_signMessage options.',
              err,
            )
          }
          const req: WalletSignMessageRequest = {
            protocol: BROWSER_CONNECT_PROTOCOL,
            id: generateRequestId(),
            method: 'wallet_signMessage',
            params,
          }
          const raw = await request<unknown>(req as unknown as Record<string, unknown>, {
            timeoutMs: signOptions.timeoutMs,
          })
          try {
            return validateSignMessageResult(raw)
          } catch (err) {
            throw new BrowserConnectError(
              'INVALID_RESPONSE',
              err instanceof Error ? err.message : 'Invalid wallet_signMessage response.',
              raw,
            )
          }
        },
        pay(payOptions: PayOptions): Promise<WalletFulfillIntentResult> {
          const intent = buildPaymentIntent(payOptions)
          return fulfillIntentMethod({
            caip2: payOptions.caip2,
            intent,
            broadcast: payOptions.broadcast,
            requestedCustomerInfo: payOptions.requestedCustomerInfo,
            sessionAllowance: payOptions.sessionAllowance,
            timeoutMs: payOptions.timeoutMs,
          })
        },
        burn(burnOptions: BurnOptions): Promise<WalletFulfillIntentResult> {
          const intent = buildBurnIntent(burnOptions)
          return fulfillIntentMethod({
            caip2: burnOptions.caip2,
            intent,
            broadcast: burnOptions.broadcast,
            requestedCustomerInfo: burnOptions.requestedCustomerInfo,
            sessionAllowance: burnOptions.sessionAllowance,
            timeoutMs: burnOptions.timeoutMs,
          })
        },
        callContract(callOptions: CallContractOptions): Promise<WalletFulfillIntentResult> {
          const intent = buildContractCallIntent(callOptions)
          return fulfillIntentMethod({
            caip2: callOptions.caip2,
            intent,
            broadcast: callOptions.broadcast,
            requestedCustomerInfo: callOptions.requestedCustomerInfo,
            sessionAllowance: callOptions.sessionAllowance,
            timeoutMs: callOptions.timeoutMs,
          })
        },
        fulfillIntent: fulfillIntentMethod,
        requestAllowance(allowanceOptions: SessionAllowanceOptions): Promise<SessionAllowanceStatus> {
          const id = generateRequestId()
          const req = buildRequestSessionAllowanceRequest(id, allowanceOptions)
          return request<SessionAllowanceStatus>(req as unknown as Record<string, unknown>, {
            timeoutMs: allowanceOptions.timeoutMs,
          })
        },
        revokeAllowance(reqOptions?: RequestOptions): Promise<SessionAllowanceRevokeResult> {
          const id = generateRequestId()
          return request<SessionAllowanceRevokeResult>(
            {
              protocol: BROWSER_CONNECT_PROTOCOL,
              id,
              method: 'wallet_revokeSessionAllowance',
            },
            reqOptions,
          )
        },
        getAllowanceStatus(reqOptions?: RequestOptions): Promise<SessionAllowanceStatus> {
          const id = generateRequestId()
          return request<SessionAllowanceStatus>(
            {
              protocol: BROWSER_CONNECT_PROTOCOL,
              id,
              method: 'wallet_getSessionAllowanceStatus',
            },
            reqOptions,
          )
        },
        getOriginDropAddress(
          dropOptions: OriginDropAddressOptions = {},
        ): Promise<OriginDropAddressResponse> {
          if (dropOptions.caip2 !== undefined) {
            try {
              validateCaip2ChainId(dropOptions.caip2)
            } catch (err) {
              throw new BrowserConnectError(
                'INVALID_REQUEST',
                err instanceof Error ? err.message : 'Invalid caip2 chain identifier.',
              )
            }
          }
          if (
            dropOptions.rotationIndex !== undefined &&
            (!Number.isSafeInteger(dropOptions.rotationIndex) ||
              dropOptions.rotationIndex < 0 ||
              dropOptions.rotationIndex > COUPON_DROP_MAX_ROTATION_INDEX)
          ) {
            throw new BrowserConnectError(
              'INVALID_REQUEST',
              `rotationIndex must be an integer in 0..${COUPON_DROP_MAX_ROTATION_INDEX}.`,
            )
          }
          const req: OriginDropAddressRequest = {
            protocol: BROWSER_CONNECT_PROTOCOL,
            id: generateRequestId(),
            method: ORIGIN_DROP_ADDRESS_METHOD,
            ...(dropOptions.caip2 !== undefined ? { caip2: dropOptions.caip2 } : {}),
            ...(dropOptions.rotationIndex !== undefined
              ? { rotationIndex: dropOptions.rotationIndex }
              : {}),
          }
          return request<OriginDropAddressResponse>(
            req as unknown as Record<string, unknown>,
            { timeoutMs: dropOptions.timeoutMs },
          )
        },
        announceCouponDrop(
          bundle: CouponTokenBundle,
          reqOptions?: RequestOptions,
        ): Promise<AnnounceCouponDropResponse> {
          if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) {
            throw new BrowserConnectError(
              'INVALID_REQUEST',
              'Coupon bundle must be an object.',
            )
          }
          const req: AnnounceCouponDropRequest = {
            protocol: BROWSER_CONNECT_PROTOCOL,
            id: generateRequestId(),
            method: ANNOUNCE_COUPON_DROP_METHOD,
            bundle,
          }
          return request<AnnounceCouponDropResponse>(
            req as unknown as Record<string, unknown>,
            { timeoutMs: reqOptions?.timeoutMs },
          )
        },
        close() {
          closeSession('Session closed by client.')
        },
        onClose(callback: (reason?: string) => void): () => void {
          if (isClosed) {
            callback('Session already closed.')
            return () => {}
          }
          closeListeners.add(callback)
          return () => {
            closeListeners.delete(callback)
          }
        },
      }
    }

    port.onmessage = (event: MessageEvent) => {
      if (!isTrustedPortEvent(event)) return
      const data = event?.data as Record<string, unknown> | undefined
      if (!data || data.protocol !== BROWSER_CONNECT_PROTOCOL) return

      if (!handshakeComplete) {
        if (data.type === 'handshake-ack') {
          handshakeComplete = true
          clearTimeout(handshakeTimer)
          resolveHandshake(createSession(data as HandshakeAck))
          return
        }
        if (data.type === 'handshake-error') {
          clearTimeout(handshakeTimer)
          isClosed = true
          cleanupPort()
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
          isClosed = true
          cleanupPort()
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
        closeSession('Wallet closed the connection.', { notifyPeer: false })
        return
      }

      if (typeof data.id === 'string') {
        const entry = pending.get(data.id)
        if (!entry) return
        clearTimeout(entry.timer)
        pending.delete(data.id)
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
      }
    }

    port.onmessageerror = () => {
      if (!handshakeComplete) {
        clearTimeout(handshakeTimer)
        isClosed = true
        cleanupPort()
        rejectHandshake(
          new BrowserConnectError(
            'INVALID_RESPONSE',
            'Failed to deserialize wallet handshake message.',
          ),
        )
      } else {
        closeSession('MessagePort deserialization error.')
      }
    }

    if (typeof port.start === 'function') {
      port.start()
    }

    try {
      targetWindow.postMessage(
        {
          protocol: BROWSER_CONNECT_PROTOCOL,
          type: 'handshake-init',
          requestedChains,
        },
        targetOrigin,
        [channel.port2],
      )
    } catch (err) {
      clearTimeout(handshakeTimer)
      isClosed = true
      cleanupPort()
      rejectHandshake(
        new BrowserConnectError(
          'UNSUPPORTED_ENVIRONMENT',
          'Failed to post browser-connect/1 handshake-init message.',
          err,
        ),
      )
    }
  })
}

/**
 * One-shot helper: open a stealth `browser-connect/1` session, run
 * `wallet_authenticate`, and close the session.
 */
export async function authenticate(
  options: WalletAuthenticateOptions & ConnectWalletOptions,
): Promise<WalletAuthenticateResult> {
  const session = await connectWallet({
    timeoutMs: options.timeoutMs,
    requestTimeoutMs: options.requestTimeoutMs,
    origin: options.origin,
    requestedChains: options.requestedChains,
    targetWindow: options.targetWindow,
    createMessageChannel: options.createMessageChannel,
  })
  try {
    return await session.authenticate(options)
  } finally {
    session.close()
  }
}

/**
 * One-shot helper: open a stealth `browser-connect/1` session, run
 * `wallet_signMessage` (`lotus-chain-bound-compact-ecdsa-v1`), and close the session.
 */
export async function signMessage(
  options: WalletSignMessageOptions & ConnectWalletOptions,
): Promise<WalletSignMessageResult> {
  const session = await connectWallet({
    timeoutMs: options.timeoutMs,
    requestTimeoutMs: options.requestTimeoutMs,
    origin: options.origin,
    requestedChains: options.requestedChains,
    targetWindow: options.targetWindow,
    createMessageChannel: options.createMessageChannel,
  })
  try {
    return await session.signMessage(options)
  } finally {
    session.close()
  }
}

/**
 * One-shot helper: open a stealth `browser-connect/1` session, submit a
 * chain-agnostic payment intent (`wallet_fulfillIntent` with `kind: "payment"`),
 * and close the session.
 */
export async function pay(
  options: PayOptions & ConnectWalletOptions,
): Promise<WalletFulfillIntentResult> {
  const session = await connectWallet({
    timeoutMs: options.timeoutMs,
    requestTimeoutMs: options.requestTimeoutMs,
    origin: options.origin,
    requestedChains: options.requestedChains ?? [options.caip2],
    targetWindow: options.targetWindow,
    createMessageChannel: options.createMessageChannel,
  })
  try {
    return await session.pay(options)
  } finally {
    session.close()
  }
}

/**
 * One-shot helper: open a stealth `browser-connect/1` session, submit a
 * native burn intent (`wallet_fulfillIntent` with `kind: "burn"`),
 * and close the session.
 */
export async function burn(
  options: BurnOptions & ConnectWalletOptions,
): Promise<WalletFulfillIntentResult> {
  const session = await connectWallet({
    timeoutMs: options.timeoutMs,
    requestTimeoutMs: options.requestTimeoutMs,
    origin: options.origin,
    requestedChains: options.requestedChains ?? [options.caip2],
    targetWindow: options.targetWindow,
    createMessageChannel: options.createMessageChannel,
  })
  try {
    return await session.burn(options)
  } finally {
    session.close()
  }
}

/**
 * One-shot helper: open a stealth `browser-connect/1` session, submit a
 * general Lotus smart-contract call intent (`wallet_fulfillIntent` with
 * `kind: "contractCall"`), and close the session.
 */
export async function callContract(
  options: CallContractOptions & ConnectWalletOptions,
): Promise<WalletFulfillIntentResult> {
  const session = await connectWallet({
    timeoutMs: options.timeoutMs,
    requestTimeoutMs: options.requestTimeoutMs,
    origin: options.origin,
    requestedChains: options.requestedChains ?? [options.caip2],
    targetWindow: options.targetWindow,
    createMessageChannel: options.createMessageChannel,
  })
  try {
    return await session.callContract(options)
  } finally {
    session.close()
  }
}

/**
 * One-shot helper: open a stealth `browser-connect/1` session, submit a
 * `wallet_fulfillIntent` request, and close the session.
 */
export async function fulfillIntent(
  options: FulfillIntentOptions & ConnectWalletOptions,
): Promise<WalletFulfillIntentResult> {
  const session = await connectWallet({
    timeoutMs: options.timeoutMs,
    requestTimeoutMs: options.requestTimeoutMs,
    origin: options.origin,
    requestedChains: options.requestedChains ?? [options.caip2],
    targetWindow: options.targetWindow,
    createMessageChannel: options.createMessageChannel,
  })
  try {
    return await session.fulfillIntent(options)
  } finally {
    session.close()
  }
}

/**
 * One-shot helper: request a scoped session allowance (`wallet_requestSessionAllowance`)
 * bound by the wallet to the verified caller origin.
 */
export async function requestSessionAllowance(
  options: SessionAllowanceOptions & ConnectWalletOptions,
): Promise<SessionAllowanceStatus> {
  const session = await connectWallet({
    timeoutMs: options.timeoutMs,
    requestTimeoutMs: options.requestTimeoutMs,
    origin: options.origin,
    requestedChains: options.requestedChains ?? (options.caip2 ? [options.caip2] : undefined),
    targetWindow: options.targetWindow,
    createMessageChannel: options.createMessageChannel,
  })
  try {
    return await session.requestAllowance(options)
  } finally {
    session.close()
  }
}

/**
 * One-shot helper: revoke the active scoped session allowance for the caller origin.
 */
export async function revokeSessionAllowance(
  options: RequestOptions & ConnectWalletOptions = {},
): Promise<SessionAllowanceRevokeResult> {
  const session = await connectWallet({
    timeoutMs: options.timeoutMs,
    requestTimeoutMs: options.requestTimeoutMs,
    origin: options.origin,
    requestedChains: options.requestedChains,
    targetWindow: options.targetWindow,
    createMessageChannel: options.createMessageChannel,
  })
  try {
    return await session.revokeAllowance({ timeoutMs: options.timeoutMs })
  } finally {
    session.close()
  }
}

/**
 * One-shot helper: query remaining budget, tx count, and expiry for the caller origin's
 * scoped session allowance.
 */
export async function getSessionAllowanceStatus(
  options: RequestOptions & ConnectWalletOptions = {},
): Promise<SessionAllowanceStatus> {
  const session = await connectWallet({
    timeoutMs: options.timeoutMs,
    requestTimeoutMs: options.requestTimeoutMs,
    origin: options.origin,
    requestedChains: options.requestedChains,
    targetWindow: options.targetWindow,
    createMessageChannel: options.createMessageChannel,
  })
  try {
    return await session.getAllowanceStatus({ timeoutMs: options.timeoutMs })
  } finally {
    session.close()
  }
}

/**
 * One-shot helper: passively query the user's opt-in unlinkable per-origin
 * Lotus coupon drop address (`origin_drop_address`) without triggering a popup.
 */
export async function getOriginDropAddress(
  options: OriginDropAddressOptions & ConnectWalletOptions = {},
): Promise<OriginDropAddressResponse> {
  const session = await connectWallet({
    timeoutMs: options.timeoutMs,
    requestTimeoutMs: options.requestTimeoutMs,
    origin: options.origin,
    requestedChains: options.requestedChains ?? (options.caip2 ? [options.caip2] : undefined),
    targetWindow: options.targetWindow,
    createMessageChannel: options.createMessageChannel,
  })
  try {
    return await session.getOriginDropAddress({
      caip2: options.caip2,
      rotationIndex: options.rotationIndex,
      timeoutMs: options.timeoutMs,
    })
  } finally {
    session.close()
  }
}

/**
 * One-shot helper: hand the wallet a verifiable `lotus/token-bundle/1`
 * coupon bundle (`announce_coupon_drop`) after dropping a coupon to the
 * site's per-origin drop address.
 */
export async function announceCouponDrop(
  bundle: CouponTokenBundle,
  options: RequestOptions & ConnectWalletOptions = {},
): Promise<AnnounceCouponDropResponse> {
  const session = await connectWallet({
    timeoutMs: options.timeoutMs,
    requestTimeoutMs: options.requestTimeoutMs,
    origin: options.origin,
    requestedChains: options.requestedChains,
    targetWindow: options.targetWindow,
    createMessageChannel: options.createMessageChannel,
  })
  try {
    return await session.announceCouponDrop(bundle, { timeoutMs: options.timeoutMs })
  } finally {
    session.close()
  }
}
