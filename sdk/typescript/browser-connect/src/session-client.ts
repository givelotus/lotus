import { validateAuthNonce } from './challenge.js'
import {
  type ClientWalletTransport,
  MessagePortTransport,
} from './client-transport.js'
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
  validateDeriveAppSecretParams,
  validateDeriveAppSecretResult,
  validateSignDataSigParams,
  validateSignDataSigResult,
  validateSignMessageParams,
  validateSignMessageResult,
} from './protocol.js'
import {
  ALLOWED_AUTH_ACTIONS,
  BROWSER_CONNECT_PROTOCOL,
  BrowserConnectError,
  DEFAULT_NO_WALLET_EXTENSION_MESSAGE,
  NoWalletExtensionError,
  type BrowserConnectSession,
  type BurnIntentPayload,
  type BurnOptions,
  type CallContractOptions,
  type ConnectWalletOptions,
  type ContractCallIntentPayload,
  type FulfillIntentOptions,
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
  type WalletDeriveAppSecretOptions,
  type WalletDeriveAppSecretRequest,
  type WalletDeriveAppSecretResult,
  type WalletSignDataSigOptions,
  type WalletSignDataSigRequest,
  type WalletSignDataSigResult,
  type WalletSignMessageOptions,
  type WalletSignMessageRequest,
  type WalletSignMessageResult,
} from './types.js'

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
        ...(options.mintInputs !== undefined ? { mintInputs: options.mintInputs } : {}),
        ...(options.requiredWalletOutpoints !== undefined
          ? { requiredWalletOutpoints: options.requiredWalletOutpoints }
          : {}),
        ...(options.reads !== undefined ? { reads: options.reads } : {}),
        ...(options.outputs !== undefined ? { outputs: options.outputs } : {}),
        ...(options.lock !== undefined ? { lock: options.lock } : {}),
        ...(options.maxFeeAtoms !== undefined ? { maxFeeAtoms: options.maxFeeAtoms } : {}),
        ...(options.tradePreview !== undefined ? { tradePreview: options.tradePreview } : {}),
        ...(options.tokenMetadata !== undefined ? { tokenMetadata: options.tokenMetadata } : {}),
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
      ...(input.spend !== undefined
        ? {
            spend: {
              path: [...input.spend.path],
              witnesses: input.spend.witnesses.map((w) => ({
                artifact: w.artifact,
                method: w.method,
                args: { ...w.args },
              })),
            },
          }
        : {}),
    }))
  }
  if (validated.mintInputs !== undefined) {
    intent.mintInputs = validated.mintInputs.map((mint) => ({
      artifact: mint.artifact,
      method: mint.method,
      args: { ...mint.args },
    }))
  }
  if (validated.requiredWalletOutpoints !== undefined) {
    intent.requiredWalletOutpoints = validated.requiredWalletOutpoints.map((reqOut) => ({
      prevTxid: reqOut.prevTxid,
      prevIndex: reqOut.prevIndex,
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
  if (validated.tokenMetadata !== undefined) {
    intent.tokenMetadata = validated.tokenMetadata.map((entry) => ({ ...entry }))
  }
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

/**
 * Wrap any `ClientWalletTransport` (such as `MessagePortTransport` or
 * `RelayTransport`) in a `BrowserConnectSession`, connecting the transport
 * if not already connected.
 */
export async function createSessionFromTransport(
  transport: ClientWalletTransport,
  options: { requestTimeoutMs?: number } = {},
): Promise<BrowserConnectSession> {
  const defaultRequestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
  const metadata = await transport.connect()

  const request = <TResult = unknown>(
    payload: Record<string, unknown>,
    reqOptions?: RequestOptions,
  ): Promise<TResult> => {
    const timeoutMs = reqOptions?.timeoutMs ?? defaultRequestTimeoutMs
    return transport.request<TResult>(payload, { timeoutMs })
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
    originAttestation: transport.originAttestation,
    get closed() {
      return transport.closed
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
    async deriveAppSecret(
      deriveOptions: WalletDeriveAppSecretOptions,
    ): Promise<WalletDeriveAppSecretResult> {
      let params
      try {
        params = validateDeriveAppSecretParams({
          domain: deriveOptions.domain,
          context: deriveOptions.context,
        })
      } catch (err) {
        throw new BrowserConnectError(
          'INVALID_REQUEST',
          err instanceof Error ? err.message : 'Invalid wallet_deriveAppSecret options.',
          err,
        )
      }
      const req: WalletDeriveAppSecretRequest = {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: generateRequestId(),
        method: 'wallet_deriveAppSecret',
        params,
      }
      const raw = await request<unknown>(req as unknown as Record<string, unknown>, {
        timeoutMs: deriveOptions.timeoutMs,
      })
      try {
        return validateDeriveAppSecretResult(raw)
      } catch (err) {
        throw new BrowserConnectError(
          'INVALID_RESPONSE',
          err instanceof Error ? err.message : 'Invalid wallet_deriveAppSecret response.',
          raw,
        )
      }
    },
    async signDataSig(
      dataSigOptions: WalletSignDataSigOptions,
    ): Promise<WalletSignDataSigResult> {
      let params
      try {
        params = validateSignDataSigParams({
          digestHex: dataSigOptions.digestHex,
          ...(dataSigOptions.domain !== undefined ? { domain: dataSigOptions.domain } : {}),
        })
      } catch (err) {
        throw new BrowserConnectError(
          'INVALID_REQUEST',
          err instanceof Error ? err.message : 'Invalid wallet_signDataSig options.',
          err,
        )
      }
      const req: WalletSignDataSigRequest = {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: generateRequestId(),
        method: 'wallet_signDataSig',
        params,
      }
      const raw = await request<unknown>(req as unknown as Record<string, unknown>, {
        timeoutMs: dataSigOptions.timeoutMs,
      })
      try {
        return validateSignDataSigResult(raw)
      } catch (err) {
        throw new BrowserConnectError(
          'INVALID_RESPONSE',
          err instanceof Error ? err.message : 'Invalid wallet_signDataSig response.',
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
    getFundingOutpoint(
      fundingOptions: { caip2: string; minAtoms?: bigint | string | number; timeoutMs?: number },
    ): Promise<{ txid: string; vout: number; valueAtoms: string }> {
      try {
        validateCaip2ChainId(fundingOptions.caip2)
      } catch (err) {
        throw new BrowserConnectError(
          'INVALID_REQUEST',
          err instanceof Error ? err.message : 'Invalid caip2 chain identifier.',
        )
      }
      const id = generateRequestId()
      return request<{ txid: string; vout: number; valueAtoms: string }>(
        {
          protocol: BROWSER_CONNECT_PROTOCOL,
          id,
          method: 'wallet_getFundingOutpoint',
          caip2: fundingOptions.caip2,
          ...(fundingOptions.minAtoms !== undefined
            ? { minAtoms: String(fundingOptions.minAtoms) }
            : {}),
        },
        { timeoutMs: fundingOptions.timeoutMs },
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
      transport.close('Session closed by client.')
    },
    onClose(callback: (reason?: string) => void): () => void {
      if (transport.closed) {
        callback('Session already closed.')
        return () => {}
      }
      return transport.onEvent(event => {
        if (event.type === 'closed') {
          callback(event.reason)
        }
      })
    },
  }
}

/**
 * Establish a `browser-connect/1` session over a stealth `MessageChannel`
 * (default) or a supplied `ClientWalletTransport` (such as `RelayTransport`).
 */
export async function connectWallet(options: ConnectWalletOptions = {}): Promise<BrowserConnectSession> {
  if (options.session && !options.session.closed) {
    return options.session
  }
  const transport = options.transport ?? new MessagePortTransport(options)
  try {
    return await createSessionFromTransport(transport, {
      requestTimeoutMs: options.requestTimeoutMs,
    })
  } catch (err) {
    const isExtensionTimeout =
      transport instanceof MessagePortTransport &&
      err instanceof BrowserConnectError &&
      err.code === 'HANDSHAKE_TIMEOUT'
    if (!isExtensionTimeout) {
      throw err
    }
    const noExtensionErr = new NoWalletExtensionError(
      DEFAULT_NO_WALLET_EXTENSION_MESSAGE,
      err,
    )
    const fallback = options.onNoExtension ?? options.relayFallback
    if (fallback) {
      const fallbackSession = await fallback(noExtensionErr)
      if (fallbackSession) {
        return fallbackSession
      }
    }
    throw noExtensionErr
  }
}

async function withSession<T>(
  options: ConnectWalletOptions,
  defaultRequestedChains: string[] | undefined,
  run: (session: BrowserConnectSession) => Promise<T>,
): Promise<T> {
  if (options.session && !options.session.closed) {
    // Reuse active persistent session (e.g. relayed session) without closing it.
    return await run(options.session)
  }
  const session = await connectWallet({
    timeoutMs: options.timeoutMs,
    requestTimeoutMs: options.requestTimeoutMs,
    origin: options.origin,
    requestedChains: options.requestedChains ?? defaultRequestedChains,
    targetWindow: options.targetWindow,
    createMessageChannel: options.createMessageChannel,
    transport: options.transport,
    onNoExtension: options.onNoExtension,
    relayFallback: options.relayFallback,
  })
  try {
    return await run(session)
  } finally {
    // Only close ephemeral sessions created by this one-shot call.
    if (!options.transport) {
      session.close()
    }
  }
}

/**
 * One-shot helper: run `wallet_authenticate`.
 * Reuses `options.session` without closing it when provided; otherwise opens
 * an ephemeral `browser-connect/1` session and closes it in `finally`.
 */
export async function authenticate(
  options: WalletAuthenticateOptions & ConnectWalletOptions,
): Promise<WalletAuthenticateResult> {
  return await withSession(options, undefined, session => session.authenticate(options))
}

/**
 * One-shot helper: run `wallet_signMessage` (`lotus-chain-bound-compact-ecdsa-v1`).
 * Reuses `options.session` without closing it when provided.
 */
export async function signMessage(
  options: WalletSignMessageOptions & ConnectWalletOptions,
): Promise<WalletSignMessageResult> {
  return await withSession(options, undefined, session => session.signMessage(options))
}

/**
 * One-shot helper: derive a deterministic domain-separated 32-byte application secret
 * from the wallet's origin-scoped SLIP-13 identity (`wallet_deriveAppSecret`).
 * Reuses `options.session` without closing it when provided.
 */
export async function deriveAppSecret(
  options: WalletDeriveAppSecretOptions & ConnectWalletOptions,
): Promise<WalletDeriveAppSecretResult> {
  return await withSession(options, undefined, session => session.deriveAppSecret(options))
}

/**
 * One-shot helper: produce a deterministic 64-byte BIP-340 Schnorr signature
 * (`OP_CHECKDATASIG`, alg 0) under the wallet's origin-scoped SLIP-13 identity
 * (`wallet_signDataSig`). Reuses `options.session` without closing it when provided.
 */
export async function signDataSig(
  options: WalletSignDataSigOptions & ConnectWalletOptions,
): Promise<WalletSignDataSigResult> {
  return await withSession(options, undefined, session => session.signDataSig(options))
}

/**
 * One-shot helper: submit a chain-agnostic payment intent (`wallet_fulfillIntent`
 * with `kind: "payment"`). Reuses `options.session` without closing it when provided.
 */
export async function pay(
  options: PayOptions & ConnectWalletOptions,
): Promise<WalletFulfillIntentResult> {
  return await withSession(options, [options.caip2], session => session.pay(options))
}

/**
 * One-shot helper: submit a native burn intent (`wallet_fulfillIntent` with
 * `kind: "burn"`). Reuses `options.session` without closing it when provided.
 */
export async function burn(
  options: BurnOptions & ConnectWalletOptions,
): Promise<WalletFulfillIntentResult> {
  return await withSession(options, [options.caip2], session => session.burn(options))
}

/**
 * One-shot helper: submit a general Lotus smart-contract call intent
 * (`wallet_fulfillIntent` with `kind: "contractCall"`). Reuses `options.session`
 * without closing it when provided.
 */
export async function callContract(
  options: CallContractOptions & ConnectWalletOptions,
): Promise<WalletFulfillIntentResult> {
  return await withSession(options, [options.caip2], session => session.callContract(options))
}

/**
 * One-shot helper: submit a `wallet_fulfillIntent` request.
 * Reuses `options.session` without closing it when provided.
 */
export async function fulfillIntent(
  options: FulfillIntentOptions & ConnectWalletOptions,
): Promise<WalletFulfillIntentResult> {
  return await withSession(options, [options.caip2], session => session.fulfillIntent(options))
}

/**
 * One-shot helper: request a scoped session allowance (`wallet_requestSessionAllowance`)
 * bound by the wallet to the verified caller origin or relayed session.
 */
export async function requestSessionAllowance(
  options: SessionAllowanceOptions & ConnectWalletOptions,
): Promise<SessionAllowanceStatus> {
  return await withSession(
    options,
    options.caip2 ? [options.caip2] : undefined,
    session => session.requestAllowance(options),
  )
}

/**
 * One-shot helper: revoke the active scoped session allowance.
 */
export async function revokeSessionAllowance(
  options: RequestOptions & ConnectWalletOptions = {},
): Promise<SessionAllowanceRevokeResult> {
  return await withSession(options, undefined, session =>
    session.revokeAllowance({ timeoutMs: options.timeoutMs }),
  )
}

/**
 * One-shot helper: query remaining budget, tx count, and expiry for the active
 * scoped session allowance.
 */
export async function getSessionAllowanceStatus(
  options: RequestOptions & ConnectWalletOptions = {},
): Promise<SessionAllowanceStatus> {
  return await withSession(options, undefined, session =>
    session.getAllowanceStatus({ timeoutMs: options.timeoutMs }),
  )
}

/**
 * One-shot helper: passively query the user's opt-in unlinkable per-origin
 * Lotus coupon drop address (`origin_drop_address`) without triggering a popup.
 */
export async function getOriginDropAddress(
  options: OriginDropAddressOptions & ConnectWalletOptions = {},
): Promise<OriginDropAddressResponse> {
  return await withSession(
    options,
    options.caip2 ? [options.caip2] : undefined,
    session =>
      session.getOriginDropAddress({
        caip2: options.caip2,
        rotationIndex: options.rotationIndex,
        timeoutMs: options.timeoutMs,
      }),
  )
}

/**
 * One-shot helper: hand the wallet a verifiable `lotus/token-bundle/1`
 * coupon bundle (`announce_coupon_drop`).
 */
export async function announceCouponDrop(
  bundle: CouponTokenBundle,
  options: RequestOptions & ConnectWalletOptions = {},
): Promise<AnnounceCouponDropResponse> {
  return await withSession(options, undefined, session =>
    session.announceCouponDrop(bundle, { timeoutMs: options.timeoutMs }),
  )
}
