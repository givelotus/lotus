import {
  AUTH_ACTIONS,
  BROWSER_CONNECT_AUTH_TAG,
  BROWSER_CONNECT_PROTOCOL,
  CAIP2_CHAINS,
  LOTUS_APP_SECRET_SCHEME,
  LOTUS_DATA_SIG_SCHEME,
  LOTUS_MESSAGE_SIGNING_SCHEME,
  type CustomerInfoField,
  type CustomerInfoPayload,
  type CustomerShippingAddress,
  type RequestedCustomerInfo,
  type WalletAuthenticateAction,
  type WalletAuthenticateRequest,
  type WalletAuthenticateResult,
  type WalletDeriveAppSecretParams,
  type WalletDeriveAppSecretRequest,
  type WalletDeriveAppSecretResult,
  type WalletSignDataSigParams,
  type WalletSignDataSigRequest,
  type WalletSignDataSigResult,
  type WalletSignMessageNetwork,
  type WalletSignMessageParams,
  type WalletSignMessageRequest,
  type WalletSignMessageResult,
} from './protocol.js'

export {
  BROWSER_CONNECT_AUTH_TAG,
  BROWSER_CONNECT_PROTOCOL,
  CAIP2_CHAINS,
  LOTUS_APP_SECRET_SCHEME,
  LOTUS_DATA_SIG_SCHEME,
  LOTUS_MESSAGE_SIGNING_SCHEME,
  type CustomerInfoField,
  type CustomerInfoPayload,
  type CustomerShippingAddress,
  type RequestedCustomerInfo,
  type WalletAuthenticateAction,
  type WalletAuthenticateRequest,
  type WalletAuthenticateResult,
  type WalletDeriveAppSecretParams,
  type WalletDeriveAppSecretRequest,
  type WalletDeriveAppSecretResult,
  type WalletSignDataSigParams,
  type WalletSignDataSigRequest,
  type WalletSignDataSigResult,
  type WalletSignMessageNetwork,
  type WalletSignMessageParams,
  type WalletSignMessageRequest,
  type WalletSignMessageResult,
}

export const ALLOWED_AUTH_ACTIONS = AUTH_ACTIONS

export const NO_WALLET_EXTENSION_ERROR_CODE = 'NO_WALLET_EXTENSION' as const

export const DEFAULT_NO_WALLET_EXTENSION_MESSAGE =
  'Timed out waiting for a browser-connect/1 wallet handshake-ack. No wallet extension responded — connect via Web Vase / Mobile QR relay or install the Vase browser extension.'

export type BrowserConnectErrorCode =
  | 'UNSUPPORTED_ENVIRONMENT'
  | 'HANDSHAKE_TIMEOUT'
  | 'NO_WALLET_EXTENSION'
  | 'HANDSHAKE_REJECTED'
  | 'REQUEST_TIMEOUT'
  | 'CONNECTION_CLOSED'
  | 'WALLET_ERROR'
  | 'INVALID_REQUEST'
  | 'INVALID_RESPONSE'

export class BrowserConnectError extends Error {
  readonly code: BrowserConnectErrorCode
  readonly details?: unknown

  constructor(code: BrowserConnectErrorCode, message: string, details?: unknown) {
    super(message)
    this.name = 'BrowserConnectError'
    this.code = code
    this.details = details
  }
}

/**
 * Typed error thrown by `connectWallet()` when browser-extension discovery /
 * `handshake-ack` times out without a wallet responding.
 */
export class NoWalletExtensionError extends BrowserConnectError {
  override readonly code = NO_WALLET_EXTENSION_ERROR_CODE

  constructor(
    message: string = DEFAULT_NO_WALLET_EXTENSION_MESSAGE,
    details?: unknown,
  ) {
    super(NO_WALLET_EXTENSION_ERROR_CODE, message, details)
    this.name = 'NoWalletExtensionError'
    Object.setPrototypeOf(this, NoWalletExtensionError.prototype)
  }
}

/** Type guard for {@link NoWalletExtensionError} (safe across ESM/CJS boundaries). */
export function isNoWalletExtensionError(err: unknown): err is NoWalletExtensionError {
  if (err instanceof NoWalletExtensionError) {
    return true
  }
  if (typeof err !== 'object' || err === null) {
    return false
  }
  const candidate = err as { name?: unknown; code?: unknown }
  return (
    candidate.code === NO_WALLET_EXTENSION_ERROR_CODE &&
    (candidate.name === 'NoWalletExtensionError' || err instanceof Error)
  )
}

export interface HandshakeInitMessage {
  protocol: typeof BROWSER_CONNECT_PROTOCOL
  type: 'handshake-init'
  requestedChains: string[]
  targetWalletId?: string
}

export interface HandshakeAck {
  protocol: typeof BROWSER_CONNECT_PROTOCOL
  type: 'handshake-ack'
  supportedChains?: string[]
  profile?: string
  methods?: string[]
  authTag?: string
  walletId?: string
  name?: string
  icon?: string
  [key: string]: unknown
}

export interface AuthChallengeParams {
  origin: string
  nonce: string
  issuedAt: string
  expiresAt: string
  action?: WalletAuthenticateAction
  chainAddresses?: Readonly<Record<string, string>>
}

export interface WalletAuthenticateOptions {
  nonce: string
  issuedAt?: string
  expiresAt?: string
  action?: WalletAuthenticateAction
  statement?: string
  requestedChains?: string[]
  requestedCustomerInfo?: RequestedCustomerInfo
  timeoutMs?: number
}

export interface WalletAuthenticateResponse {
  protocol: typeof BROWSER_CONNECT_PROTOCOL
  id: string
  result: WalletAuthenticateResult
}

export interface WalletSignMessageOptions {
  /** Optional Lotus type-1 address to sign for; if omitted, the wallet uses its active receiving address. */
  address?: string
  /** Exact UTF-8 message string to sign (no trimming or normalization). */
  message: string
  /** Optional Lotus network (`mainnet`, `testnet`, or `regtest`) to enforce chain binding. */
  network?: WalletSignMessageNetwork
  /** Per-request timeout in milliseconds. */
  timeoutMs?: number
}

export interface WalletDeriveAppSecretOptions {
  /** Domain separation tag (1..128 UTF-8 bytes, e.g. `"parlor/ludo-dice/v1"`). */
  domain: string
  /** Per-action / per-table context string (1..512 UTF-8 bytes). */
  context: string
  /** Per-request timeout in milliseconds. */
  timeoutMs?: number
}

export interface WalletSignDataSigOptions {
  /** 32-byte digest as a 64-character hex string. */
  digestHex: string
  /** Optional domain separation tag mixed into deterministic BIP-340 aux_rand. */
  domain?: string
  /** Per-request timeout in milliseconds. */
  timeoutMs?: number
}

export interface WalletSignMessageResponse {
  protocol: typeof BROWSER_CONNECT_PROTOCOL
  id: string
  result: WalletSignMessageResult
}

import { type ClientWalletTransport } from './client-transport.js'
import { type OriginAttestation } from './origin-attestation.js'
import {
  type AnnounceCouponDropResponse,
  type CouponRedemptionSpec,
  type CouponTokenBundle,
  type OriginDropAddressOptions,
  type OriginDropAddressResponse,
} from './coupon-drops.js'

export type { ClientWalletTransport, OriginAttestation }

export interface PaymentIntentPayload extends CouponRedemptionSpec {
  kind: 'payment'
  recipient: string
  amountAtoms: bigint
  asset?: string
  memo?: string
  orderId?: string
  expiresAt?: number
}

export interface BurnIntentPayload {
  kind: 'burn'
  amountAtoms: bigint
  asset?: string
  commitmentHex?: string
  memo?: string
  orderId?: string
  expiresAt?: number
}

export type ContractCallArgValue =
  | bigint
  | boolean
  | number
  | string
  | Uint8Array
  | null

export interface ContractCallOutputSpec {
  /** Output value in atoms (native XPI or token units). */
  value: bigint | string | number
  /** Locking branch roots (64-char hex strings). Either `branches` or `recipient` must be supplied. */
  branches?: string[]
  /** Allowed branch path combinations (defaults to `[[0]]` for non-burn outputs, `[]` for burns). */
  paths?: number[][]
  /** Optional Lotus Bech32m address (wallet resolves to `branches: [root], paths: [[0]]`). */
  recipient?: string
  /** Optional CAIP-19 asset or 64-hex token ID for native LRC-20 token outputs. */
  asset?: string
  /** Optional 64-hex tokenId (alias for `asset`). */
  tokenId?: string
  /** Optional 64-hex state root commitment. */
  stateRoot?: string
  /** Whether this is a provable `IS_BURN` output. */
  burn?: boolean
}

export interface ContractCallInputSpec {
  /** Previous transaction ID (64-char hex). */
  prevTxid: string
  /** Output index in the previous transaction (u32). */
  prevIndex: number
  /** Input sequence number (defaults to `0xffffffff`). */
  sequence?: number
  /** Resolved covenant UTXO being spent (optional when resolved by the wallet from Chronik). */
  coin?: ContractCallOutputSpec
  /**
   * How this input is spent. Absent, the input runs the intent's top-level
   * `artifact`, `method` and `args` on its single-branch path.
   */
  spend?: ContractCallSpendSpec
}

/** One contract invocation inside a {@link ContractCallSpendSpec}. */
export interface ContractCallWitnessSpec {
  /** `lotus/contract-artifact/2` JSON of the branch this witness invokes. */
  artifact: Record<string, unknown>
  /** Method name declared by that artifact. */
  method: string
  /** Method arguments; `null` is a wallet-filled Signature slot. */
  args?: Record<string, ContractCallArgValue>
}

/** The path a contract input takes and one witness per branch on it. */
export interface ContractCallSpendSpec {
  /** Branch indices of one of the spent coin's paths, strictly increasing (1..4 of 0..3). */
  path: number[]
  /** Exactly `path.length` witnesses; witness `j` invokes branch `path[j]`. */
  witnesses: ContractCallWitnessSpec[]
}

export interface ContractCallReadSpec {
  /** Previous transaction ID of a coin read without spending (64-char hex). */
  prevTxid: string
  /** Output index in the previous transaction (u32). */
  prevIndex: number
}

/** One token mint input (`kind: 'mint'`) invoking a `token` artifact's mint method. */
export interface ContractCallMintInputSpec {
  /** Compiled `lotus/contract-artifact/2` JSON of the `token` mint policy. */
  artifact: Record<string, unknown>
  /** Mint method name declared by that artifact. */
  method: string
  /** Method arguments (`null` for wallet-filled signature slots). */
  args?: Record<string, ContractCallArgValue>
}

export interface WalletGetFundingOutpointOptions {
  /** CAIP-2 chain identifier (e.g. `lotus:regtest`). */
  caip2: string
  /** Optional minimum native value in atoms to prefer when selecting a coin. */
  minAtoms?: bigint | string | number
  /** Per-request timeout in milliseconds. */
  timeoutMs?: number
}

export interface WalletGetFundingOutpointResult {
  readonly txid: string
  readonly vout: number
  readonly valueAtoms: string
}

export type TradeRouteLabel = 'AMM' | 'Limit Book' | 'Cross-Chain'

export type PredictionSide = 'YES' | 'NO'

export type PredictionAction = 'buy' | 'sell' | 'redeem'

export interface SwapTradePreview {
  kind: 'swap'
  /** Asset being spent (symbol, tokenId, or CAIP-19 identifier). */
  payAsset: string
  /** Amount being spent in atomic base units (decimal string, bigint, or safe integer). */
  payAmountAtoms: bigint | string | number
  /** Human-readable spend summary (e.g. `10,000 XPI`). */
  payDisplay: string
  /** Asset being received (symbol, tokenId, or CAIP-19 identifier). */
  receiveAsset: string
  /** Expected output amount in atomic base units. */
  receiveAmountAtoms: bigint | string | number
  /** Minimum acceptable output amount in atomic base units after slippage. */
  receiveMinAtoms: bigint | string | number
  /** Human-readable receive summary (e.g. `~420.50 TOKEN`). */
  receiveDisplay: string
  /** Slippage tolerance in basis points (`0..10000`). */
  slippageBps: number
  /** Liquidity pool / venue fee in basis points (`0..10000`). */
  poolFeeBps: number
  /** Execution venue route label. */
  routeLabel: TradeRouteLabel
  /** Whether the output token matches verified standard transfer rules. */
  verifiedToken?: boolean
  /** Optional plain-English safety summary (e.g. `No freeze · No transfer tax`). */
  safetySummary?: string
}

export interface PredictionTradePreview {
  kind: 'prediction'
  /** Human-readable market question/title. */
  marketTitle: string
  /** Binary outcome side (`YES` or `NO`). */
  side: PredictionSide
  /** Market action (`buy`, `sell`, or `redeem`). */
  action: PredictionAction
  /** Share price in cents (`0..100`). */
  priceCents: number
  /** Total cost in atomic base units (`0` allowed for `redeem`). */
  costAtoms: bigint | string | number
  /** Maximum payout in atomic base units if the position wins. */
  maxPayoutAtoms: bigint | string | number
  /** Market resolution timestamp in Unix seconds. */
  resolvesAtUnix: number
  /** Name of the resolving oracle or quorum. */
  oracleName: string
  /** Unconditional timeout refund timestamp in Unix seconds (`>= resolvesAtUnix`). */
  refundAfterUnix: number
}

export type ContractCallTradePreview = SwapTradePreview | PredictionTradePreview

export interface ContractCallIntentPayload {
  kind: 'contractCall'
  /** Compiled `lotus/contract-artifact/2` JSON object (with optional `semantics`). */
  artifact: Record<string, unknown>
  /** Contract method name to invoke. */
  method: string
  /** Named method arguments (`null` for wallet-filled `Signature` slots). */
  args?: Record<string, ContractCallArgValue>
  /** Existing covenant UTXO(s) to spend (optional for deploy/fund calls). */
  contractInputs?: ContractCallInputSpec[]
  /** Token mint inputs (`kind: 'mint'`) to attach to the transaction. */
  mintInputs?: ContractCallMintInputSpec[]
  /** Specific wallet UTXO outpoints that MUST be spent as funding inputs (e.g. singleton genesis). */
  requiredWalletOutpoints?: ContractCallReadSpec[]
  /** Read-only inputs (input kind 05) inspected without spending. */
  reads?: ContractCallReadSpec[]
  /** Explicit outputs required by the contract call. */
  outputs?: ContractCallOutputSpec[]
  /** Optional transaction locktime (uint64 / bigint). */
  lock?: bigint
  /** Optional maximum fee in atoms enforced by the wallet before signing. */
  maxFeeAtoms?: bigint
  /** Optional structured market trade preview metadata rendered by wallet approval sheets. */
  tradePreview?: ContractCallTradePreview
  /** Optional cryptographically verifiable token metadata bundles (`mintArtifact` + canonical metadata). */
  tokenMetadata?: readonly Record<string, unknown>[]
  /** Optional off-chain summary (max 140 chars). */
  memo?: string
  /** Optional off-chain reference ID. */
  orderId?: string
  /** Optional unix ms quote expiry deadline. */
  expiresAt?: number
}

export type WalletIntentPayload =
  | PaymentIntentPayload
  | BurnIntentPayload
  | ContractCallIntentPayload
  | Record<string, unknown>

export interface CallContractOptions {
  caip2: string
  /** Compiled `lotus/contract-artifact/2` JSON object (with optional `semantics`). */
  artifact: Record<string, unknown>
  /** Contract method name to invoke. */
  method: string
  /** Named method arguments (`null` for wallet-filled `Signature` slots). */
  args?: Record<string, ContractCallArgValue>
  /** Existing covenant UTXO(s) to spend (optional for deploy/fund calls). */
  contractInputs?: ContractCallInputSpec[]
  /** Token mint inputs (`kind: 'mint'`) to attach to the transaction. */
  mintInputs?: ContractCallMintInputSpec[]
  /** Specific wallet UTXO outpoints that MUST be spent as funding inputs (e.g. singleton genesis). */
  requiredWalletOutpoints?: ContractCallReadSpec[]
  /** Read-only inputs (input kind 05) inspected without spending. */
  reads?: ContractCallReadSpec[]
  /** Explicit outputs required by the contract call. */
  outputs?: ContractCallOutputSpec[]
  /** Optional transaction locktime (uint64). */
  lock?: bigint | string | number
  /** Optional maximum fee in atoms enforced by the wallet before signing. */
  maxFeeAtoms?: bigint | string | number
  /** Optional structured market trade preview metadata rendered by wallet approval sheets. */
  tradePreview?: ContractCallTradePreview
  /** Optional cryptographically verifiable token metadata bundles (`mintArtifact` + canonical metadata). */
  tokenMetadata?: readonly Record<string, unknown>[]
  /** Optional off-chain summary (max 140 chars). */
  memo?: string
  /** Optional off-chain reference ID. */
  orderId?: string
  /** Optional unix ms quote expiry deadline. */
  expiresAt?: number
  /** Whether the wallet broadcasts the finalized transaction (default `true`). */
  broadcast?: boolean
  /** Optional off-chain customer profile fields requested at approval. */
  requestedCustomerInfo?: RequestedCustomerInfo
  /** Optional scoped session allowance to grant atomically after this transaction succeeds. */
  sessionAllowance?: SessionAllowanceRequest
  /** Per-request timeout in milliseconds. */
  timeoutMs?: number
}

export interface BurnOptions {
  caip2: string
  /** Amount in chain base units / atoms (alias for `amountAtoms`). Defaults to `0n` when `commitmentHex` is provided for a native commitment-only burn. */
  amount?: bigint | string | number
  /** Amount in chain base units / atoms (spec field name). */
  amountAtoms?: bigint | string | number
  /** Optional CAIP-19 asset or 64-hex token ID; omit for native currency. */
  asset?: string
  /** Optional 32-byte (64-hex) content-hash commitment written to the `IS_BURN` output branch. */
  commitmentHex?: string
  /** Optional off-chain summary (max 140 chars). */
  memo?: string
  /** Optional off-chain reference ID. */
  orderId?: string
  /** Optional unix ms quote expiry deadline. */
  expiresAt?: number
  /** Whether the wallet broadcasts the finalized transaction (default `true`). */
  broadcast?: boolean
  /** Optional off-chain customer profile fields requested at approval. */
  requestedCustomerInfo?: RequestedCustomerInfo
  /** Optional scoped session allowance to grant atomically after this transaction succeeds. */
  sessionAllowance?: SessionAllowanceRequest
  /** Per-request timeout in milliseconds. */
  timeoutMs?: number
}

export interface PayOptions {
  caip2: string
  /** Destination address (alias for `recipient`). */
  to?: string
  /** Destination address (spec field name). */
  recipient?: string
  /** Amount in chain base units / atoms (alias for `amountAtoms`). */
  amount?: bigint | string | number
  /** Amount in chain base units / atoms (spec field name). */
  amountAtoms?: bigint | string | number
  /** Optional CAIP-19 asset or token ID; omit for native currency. */
  asset?: string
  /** Optional off-chain order summary (max 140 chars). */
  memo?: string
  /** Optional off-chain merchant order reference. */
  orderId?: string
  /** Optional unix ms quote expiry deadline. */
  expiresAt?: number
  /** Whether the wallet broadcasts the finalized transaction (default `true`). */
  broadcast?: boolean
  /** Optional off-chain customer profile fields requested at checkout. */
  requestedCustomerInfo?: RequestedCustomerInfo
  /** Optional scoped session allowance to grant atomically after this payment succeeds. */
  sessionAllowance?: SessionAllowanceRequest
  /** Optional list of 64-hex coupon token IDs accepted by the merchant for this payment. */
  acceptedCouponTokenIds?: string[]
  /** Optional human-readable XPI discount label shown when a matching coupon is applied. */
  couponDiscountXpi?: string
  /** Per-request timeout in milliseconds. */
  timeoutMs?: number
}

export type SessionAllowanceIntentKind = 'payment' | 'burn' | 'contractCall'

export interface SessionAllowanceRequest {
  /** Optional CAIP-2 chain identifier scoping this allowance. */
  caip2?: string
  /** Hard cap in atoms per individual transaction. */
  maxPerTxAtoms: bigint | string | number
  /** Optional hard cap in atoms per individual `contractCall` invocation. */
  maxPerCallAtoms?: bigint | string | number
  /** Hard cumulative cap in atoms across the session. */
  maxTotalAtoms: bigint | string | number
  /** Intent kinds eligible for silent execution while inside budget. */
  allowedKinds: SessionAllowanceIntentKind[]
  /** Optional allowlist of 32-byte (64-hex) contract policy roots for `contractCall`. */
  allowedContractRoots?: string[]
  /** Optional allowlist of 32-byte (64-hex) MAST branch roots for `contractCall`. */
  allowedBranchRoots?: string[]
  /** Optional allowlist of contract method names for `contractCall`. */
  allowedMethods?: string[]
  /** Optional epoch ms expiry (clamped/enforced by wallet to <= 24h). */
  expiresAt?: number
  /** Optional human-readable reason shown in the 1-time approval screen (max 80 chars). */
  label?: string
}

export interface SessionAllowanceOptions extends SessionAllowanceRequest {
  /** Per-request timeout in milliseconds. */
  timeoutMs?: number
}

export interface SessionAllowanceGrant {
  /** Verified caller origin bound by the wallet (never taken from payload). */
  origin: string
  caip2?: string
  maxPerTxAtoms: bigint
  maxPerCallAtoms?: bigint | string
  maxTotalAtoms: bigint
  allowedKinds: readonly SessionAllowanceIntentKind[]
  allowedContractRoots?: readonly string[]
  allowedBranchRoots?: readonly string[]
  allowedMethods?: readonly string[]
  grantedAt: number
  expiresAt: number
  label?: string
}

export interface SessionAllowanceStatus {
  active: boolean
  origin: string
  grant?: SessionAllowanceGrant
  spentTotalAtoms: bigint
  remainingAtoms: bigint
  txCount: number
  expiresAt?: number
}

export interface SessionAllowanceRevokeResult {
  revoked: boolean
  origin?: string
}

export interface WalletRequestSessionAllowanceRequest {
  protocol: typeof BROWSER_CONNECT_PROTOCOL
  id: string
  method: 'wallet_requestSessionAllowance'
  caip2?: string
  maxPerTxAtoms: bigint
  maxPerCallAtoms?: bigint
  maxTotalAtoms: bigint
  allowedKinds: SessionAllowanceIntentKind[]
  allowedContractRoots?: string[]
  allowedBranchRoots?: string[]
  allowedMethods?: string[]
  expiresAt?: number
  label?: string
}

export interface FulfillIntentOptions {
  caip2: string
  intent: WalletIntentPayload
  broadcast?: boolean
  requestedCustomerInfo?: RequestedCustomerInfo
  sessionAllowance?: SessionAllowanceRequest
  timeoutMs?: number
}

export interface WalletFulfillIntentRequest {
  protocol: typeof BROWSER_CONNECT_PROTOCOL
  id: string
  method: 'wallet_fulfillIntent'
  caip2: string
  broadcast?: boolean
  requestedCustomerInfo?: RequestedCustomerInfo
  sessionAllowance?: SessionAllowanceRequest
  intent: WalletIntentPayload
}

export interface WalletFulfillIntentResult {
  txid?: string
  txhash?: string
  rawTx?: Uint8Array | string
  broadcast?: boolean
  customerInfo?: CustomerInfoPayload
  sessionAllowance?: SessionAllowanceStatus
  /** Selected 64-hex coupon token ID when the user toggled a matching coupon at checkout. */
  redeemedCouponTokenId?: string
}

export interface WalletFulfillIntentResponse {
  protocol: typeof BROWSER_CONNECT_PROTOCOL
  id: string
  result: WalletFulfillIntentResult
}

export interface BrowserConnectWindowTarget {
  location: { origin: string }
  postMessage(message: unknown, targetOrigin: string, transfer?: Transferable[]): void
}

/** Alias for {@link BrowserConnectSession}. */
export type WalletSession = BrowserConnectSession

/**
 * Callback invoked by `connectWallet()` when no browser wallet extension responds
 * (`NoWalletExtensionError`). Return a fallback `BrowserConnectSession` (for example
 * created from a `RelayTransport`) to resolve seamlessly, or return `null` / `void`
 * (e.g. after opening a Web Vase / Mobile QR modal) to rethrow `NoWalletExtensionError`.
 */
export type NoExtensionFallback = (
  err: NoWalletExtensionError,
) => Promise<BrowserConnectSession | null | void> | BrowserConnectSession | null | void

export interface ConnectWalletOptions {
  /** Handshake timeout in milliseconds (default `3000`). */
  timeoutMs?: number
  /** Default per-request timeout in milliseconds (default `90000`). */
  requestTimeoutMs?: number
  /** Target origin for `window.postMessage` (defaults to `window.location.origin`). */
  origin?: string
  /** Optional CAIP-2 chains advertised during `handshake-init`. */
  requestedChains?: string[]
  /** Optional window override for testing or custom frames. */
  targetWindow?: BrowserConnectWindowTarget
  /** Optional `MessageChannel` factory override for testing. */
  createMessageChannel?: () => MessageChannel
  /** Optional pre-configured `ClientWalletTransport` (e.g. `RelayTransport` or `MessagePortTransport`). */
  transport?: ClientWalletTransport
  /**
   * Optional active persistent `BrowserConnectSession` (e.g. a relayed session).
   * When passed to one-shot helpers (`authenticate`, `pay`, `callContract`, etc.),
   * the helper reuses this session and does NOT close it in `finally`.
   */
  session?: BrowserConnectSession
  /**
   * Optional fallback invoked when browser-extension `handshake-ack` times out.
   * If it returns a `BrowserConnectSession`, `connectWallet()` resolves with that session;
   * if it returns `null` or `void`, `NoWalletExtensionError` is rethrown.
   */
  onNoExtension?: NoExtensionFallback
  /** Alias for `onNoExtension`. */
  relayFallback?: NoExtensionFallback
}

export interface RequestOptions {
  timeoutMs?: number
}

export interface BrowserConnectSession {
  readonly protocol: typeof BROWSER_CONNECT_PROTOCOL
  readonly metadata: HandshakeAck
  readonly closed: boolean
  readonly originAttestation?: OriginAttestation
  request<TResult = unknown>(
    payload: Record<string, unknown>,
    options?: RequestOptions,
  ): Promise<TResult>
  authenticate(options: WalletAuthenticateOptions): Promise<WalletAuthenticateResult>
  signMessage(options: WalletSignMessageOptions): Promise<WalletSignMessageResult>
  deriveAppSecret(options: WalletDeriveAppSecretOptions): Promise<WalletDeriveAppSecretResult>
  signDataSig(options: WalletSignDataSigOptions): Promise<WalletSignDataSigResult>
  pay(options: PayOptions): Promise<WalletFulfillIntentResult>
  burn(options: BurnOptions): Promise<WalletFulfillIntentResult>
  callContract(options: CallContractOptions): Promise<WalletFulfillIntentResult>
  fulfillIntent(options: FulfillIntentOptions): Promise<WalletFulfillIntentResult>
  requestAllowance(options: SessionAllowanceOptions): Promise<SessionAllowanceStatus>
  revokeAllowance(options?: RequestOptions): Promise<SessionAllowanceRevokeResult>
  getAllowanceStatus(options?: RequestOptions): Promise<SessionAllowanceStatus>
  getFundingOutpoint(
    options: WalletGetFundingOutpointOptions,
  ): Promise<WalletGetFundingOutpointResult>
  getOriginDropAddress(options?: OriginDropAddressOptions): Promise<OriginDropAddressResponse>
  announceCouponDrop(
    bundle: CouponTokenBundle,
    options?: RequestOptions,
  ): Promise<AnnounceCouponDropResponse>
  close(): void
  onClose(callback: (reason?: string) => void): () => void
}
