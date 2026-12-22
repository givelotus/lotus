/**
 * Cross-Chain Atomic Swap RPCs (`browser-connect/1` extension).
 *
 * Provides typed client helpers, validation, and external-wallet fallback types
 * for multi-chain atomic swaps across Lotus and external networks:
 *
 * HTLC methods (SHA-256 hash-locked swaps across UTXO, EVM, and Solana):
 * - `lotus_getMultiChainAccounts`
 * - `lotus_htlcPrepareSecret`
 * - `lotus_htlcCreateLock`
 * - `lotus_htlcClaim`
 * - `lotus_htlcRefund`
 * - `lotus_htlcGetStatus`
 *
 * Scriptless Schnorr adaptor methods (`XpiAdaptorSwap` on Schnorr UTXO chains:
 * `lotus`, `bitcoin`, `bitcoincash`, `ecash`, `dogecoin`):
 * - `lotus_adaptorPreparePoint`
 * - `lotus_adaptorPreSign`
 * - `lotus_adaptorComplete`
 *
 * When a connected wallet does not support a cross-chain method or chain
 * (`METHOD_NOT_FOUND` / `-32601` / `CROSS_CHAIN_UNSUPPORTED` / `V2_1_UNSUPPORTED`),
 * helpers throw a typed {@link CrossChainUnsupportedError} (`code = 'CROSS_CHAIN_UNSUPPORTED'`)
 * so market frontends can fall back cleanly to external wallets (`evm` via EIP-1193 / MetaMask
 * or `solana` via Wallet Standard / Phantom).
 */

import { sha256 } from '@noble/hashes/sha256.js'
import { BROWSER_CONNECT_PROTOCOL } from './protocol.js'
import { BrowserConnectError, type BrowserConnectSession } from './types.js'

export const CROSS_CHAIN_PROTOCOL_VERSION = '2.1' as const

export const DEFAULT_CROSS_CHAIN_RPC_TIMEOUT_MS = 90_000

/** Minimum safe timelock safety margin between initiator (`T_A`) and responder (`T_B`): 4 hours. */
export const MIN_SWAP_TIMELOCK_MARGIN_SECONDS = 14_400

/** Standard BIP-65 CLTV Unix timestamp threshold (`500_000_000`, distinguishes timestamps from heights). */
export const MIN_CLTV_TIMESTAMP_UNIX = 500_000_000

export const CROSS_CHAIN_RPC_METHODS = Object.freeze({
  GET_MULTI_CHAIN_ACCOUNTS: 'lotus_getMultiChainAccounts',
  HTLC_PREPARE_SECRET: 'lotus_htlcPrepareSecret',
  HTLC_CREATE_LOCK: 'lotus_htlcCreateLock',
  HTLC_CLAIM: 'lotus_htlcClaim',
  HTLC_REFUND: 'lotus_htlcRefund',
  HTLC_GET_STATUS: 'lotus_htlcGetStatus',
  ADAPTOR_PREPARE_POINT: 'lotus_adaptorPreparePoint',
  ADAPTOR_PRE_SIGN: 'lotus_adaptorPreSign',
  ADAPTOR_COMPLETE: 'lotus_adaptorComplete',
} as const)

export type CrossChainRpcMethod =
  (typeof CROSS_CHAIN_RPC_METHODS)[keyof typeof CROSS_CHAIN_RPC_METHODS]

export const SCHNORR_UTXO_CHAINS = Object.freeze([
  'lotus',
  'bitcoin',
  'bitcoincash',
  'ecash',
  'dogecoin',
] as const)

export type SchnorrUtxoChain = (typeof SCHNORR_UTXO_CHAINS)[number]

export const EXTERNAL_WALLET_CHAINS = Object.freeze(['evm', 'solana'] as const)

export type ExternalWalletChain = (typeof EXTERNAL_WALLET_CHAINS)[number]

export const CROSS_CHAIN_NETWORKS = Object.freeze([
  ...SCHNORR_UTXO_CHAINS,
  ...EXTERNAL_WALLET_CHAINS,
] as const)

export type CrossChainNetwork = (typeof CROSS_CHAIN_NETWORKS)[number]

export type ExternalWalletStandard = 'eip-1193' | 'solana-wallet-standard'

/**
 * Minimal EIP-1193 provider shape (e.g. MetaMask, Rabby, Coinbase Wallet)
 * for EVM legs when the connected Lotus wallet only handles UTXO chains.
 */
export interface Eip1193Provider {
  request<T = unknown>(args: {
    method: string
    params?: readonly unknown[] | Record<string, unknown>
  }): Promise<T>
  on?(event: string, listener: (...args: unknown[]) => void): void
  removeListener?(event: string, listener: (...args: unknown[]) => void): void
}

/**
 * Minimal Solana Wallet Standard account shape.
 */
export interface SolanaWalletStandardAccount {
  readonly address: string
  readonly publicKey: Uint8Array
  readonly chains: readonly string[]
  readonly features: readonly string[]
}

/**
 * Minimal Solana Wallet Standard / Phantom provider shape for Solana legs
 * when the connected Lotus wallet only handles UTXO chains.
 */
export interface SolanaExternalWalletProvider {
  readonly name?: string
  readonly publicKey?: { toBase58(): string; toBytes(): Uint8Array } | null
  readonly accounts?: readonly SolanaWalletStandardAccount[]
  connect?(): Promise<{ publicKey: { toBase58(): string; toBytes(): Uint8Array } } | void>
  disconnect?(): Promise<void>
  signAndSendTransaction?<T = unknown>(transaction: T): Promise<{ signature: string }>
  signTransaction?<T = unknown>(transaction: T): Promise<T>
}

export interface ExternalWalletFallbackDescriptor {
  readonly chain: ExternalWalletChain
  readonly standard: ExternalWalletStandard
  readonly suggestedWallets: readonly string[]
  readonly reason: string
}

export function isSchnorrUtxoChain(chain: string): chain is SchnorrUtxoChain {
  return (SCHNORR_UTXO_CHAINS as readonly string[]).includes(chain)
}

export function isExternalWalletFallbackChain(chain: string): chain is ExternalWalletChain {
  return (EXTERNAL_WALLET_CHAINS as readonly string[]).includes(chain)
}

/**
 * Returns external-wallet fallback metadata for non-UTXO chains (`evm` via EIP-1193 / MetaMask,
 * `solana` via Wallet Standard / Phantom), or `null` for UTXO chains.
 */
export function getExternalWalletFallback(
  chain: CrossChainNetwork,
  reason?: string,
): ExternalWalletFallbackDescriptor | null {
  if (chain === 'evm') {
    return Object.freeze({
      chain: 'evm',
      standard: 'eip-1193',
      suggestedWallets: Object.freeze(['MetaMask', 'Rabby', 'Coinbase Wallet']),
      reason:
        reason ??
        'Connected Lotus wallet handles UTXO chains only; connect an EIP-1193 wallet (e.g. MetaMask) for the EVM leg.',
    })
  }
  if (chain === 'solana') {
    return Object.freeze({
      chain: 'solana',
      standard: 'solana-wallet-standard',
      suggestedWallets: Object.freeze(['Phantom', 'Solflare', 'Backpack']),
      reason:
        reason ??
        'Connected Lotus wallet handles UTXO chains only; connect a Solana Wallet Standard wallet (e.g. Phantom) for the Solana leg.',
    })
  }
  return null
}

export interface MultiChainAccount {
  chain: CrossChainNetwork
  /** Canonical CAIP-2 chain identifier (e.g. `bip122:...`, `eip155:8453`). */
  caip2: string
  /** Canonical address on the target chain. */
  address: string
  /** Optional compressed secp256k1 or Ed25519 public key hex (used in UTXO HTLC / adaptor scripts). */
  publicKeyHex?: string
  /** Optional wallet label (e.g. `rapture`, `vase`). */
  walletName?: string
}

export interface HtlcTerms {
  swapId: string
  chain: CrossChainNetwork
  caip2: string
  /** 32-byte lowercase hex `H = SHA256(S)` (single SHA-256 across all chains). */
  hashLockHex: string
  /** Principal amount in atomic base units encoded as a decimal string. */
  amountAtoms: string
  /** Optional ERC-20 address, SPL mint, or LRC-20 tokenId; omitted for native asset. */
  assetAddressOrTokenId?: string
  senderAddress: string
  recipientAddress: string
  /** Required for UTXO HTLC scripts (`lotus`, `bitcoin`, `bitcoincash`, `ecash`, `dogecoin`). */
  senderPubkeyHex?: string
  /** Required for UTXO HTLC scripts (`lotus`, `bitcoin`, `bitcoincash`, `ecash`, `dogecoin`). */
  recipientPubkeyHex?: string
  /** Absolute Unix timestamp in seconds (`T_A` or `T_B`, `>= 500_000_000` for CLTV). */
  refundTimeUnix: number
  /** Optional EVM HTLC contract address or Solana escrow program ID. */
  contractOrProgramAddress?: string
}

export interface HtlcSecretPreparation {
  swapId: string
  /** 32-byte lowercase hex `H = SHA256(S)`. */
  hashLockHex: string
  /** Optional 32-byte lowercase hex preimage `S` when `exportPreimage` was requested. */
  preimageHex?: string
  algorithm: 'sha256'
}

export interface HtlcLockReceipt {
  swapId: string
  chain: CrossChainNetwork
  caip2: string
  txid: string
  lockId: string
  hashLockHex: string
  refundTimeUnix: number
  amountAtoms: string
  broadcasted: boolean
  /** Optional compiled HTLC script / redeemScript hex (UTXO chains). */
  scriptHex?: string
}

export interface HtlcClaimReceipt {
  swapId: string
  chain: CrossChainNetwork
  caip2: string
  txid: string
  lockId: string
  preimageHex: string
  hashLockHex: string
  broadcasted: boolean
}

export interface HtlcRefundReceipt {
  swapId: string
  chain: CrossChainNetwork
  caip2: string
  txid: string
  lockId: string
  refundedAtUnix: number
  broadcasted: boolean
}

export type HtlcLockState = 'none' | 'open' | 'claimed' | 'refunded' | 'expired'

export interface HtlcStatusResult {
  swapId: string
  chain: CrossChainNetwork
  caip2: string
  lockId: string
  state: HtlcLockState
  confirmations: number
  txid?: string
  claimTxid?: string
  refundTxid?: string
  revealedPreimageHex?: string
}

export interface GetMultiChainAccountsParams {
  chains?: readonly CrossChainNetwork[]
}

export interface HtlcPrepareSecretParams {
  swapId: string
  exportPreimage?: boolean
}

export interface HtlcCreateLockParams {
  terms: HtlcTerms
  broadcast?: boolean
}

export interface HtlcClaimParams {
  swapId: string
  chain: CrossChainNetwork
  caip2: string
  lockId: string
  hashLockHex: string
  preimageHex: string
  recipientAddress?: string
  broadcast?: boolean
}

export interface HtlcRefundParams {
  swapId: string
  chain: CrossChainNetwork
  caip2: string
  lockId: string
  refundAddress?: string
  broadcast?: boolean
}

export interface HtlcGetStatusParams {
  swapId: string
  chain: CrossChainNetwork
  caip2: string
  lockId: string
}

export interface AdaptorPreparePointParams {
  swapId: string
  chain?: SchnorrUtxoChain
  caip2?: string
  /** Optional: export 32-byte secret adaptor scalar `t` (omit when wallet holds `t` internally). */
  exportSecretScalar?: boolean
}

export interface AdaptorPointPreparation {
  swapId: string
  /** 33-byte compressed secp256k1 adaptor point `T = t * G` (66 lowercase hex chars, `02`/`03` prefix). */
  adaptorPointHex: string
  /** Optional 32-byte lowercase hex secret scalar `t` when `exportSecretScalar` was requested. */
  secretScalarHex?: string
  curve: 'secp256k1'
}

export interface AdaptorPreSignParams {
  swapId: string
  chain: SchnorrUtxoChain
  caip2: string
  lockId: string
  /** 32-byte lowercase hex sighash to pre-sign under Schnorr adaptor point `T`. */
  sighashHex: string
  /** 33-byte compressed secp256k1 adaptor point `T = t * G`. */
  adaptorPointHex: string
  /** Optional counterparty compressed or x-only secp256k1 public key hex. */
  counterpartyPubkeyHex?: string
  /** Optional absolute Unix refund timelock in seconds (`>= 500_000_000`). */
  refundTimeUnix?: number
}

export interface AdaptorPreSignature {
  swapId: string
  chain: SchnorrUtxoChain
  caip2: string
  lockId: string
  /** Hex-encoded Schnorr adaptor pre-signature `(R', s')`. */
  preSignatureHex: string
  adaptorPointHex: string
  signerPubkeyHex: string
}

export interface AdaptorCompleteParams {
  swapId: string
  chain: SchnorrUtxoChain
  caip2: string
  lockId: string
  /** Hex-encoded Schnorr adaptor pre-signature `(R', s')`. */
  preSignatureHex: string
  /** 33-byte compressed secp256k1 adaptor point `T = t * G`. */
  adaptorPointHex: string
  /** Optional 32-byte secret scalar `t` (when completing directly from secret scalar). */
  secretScalarHex?: string
  /** Optional finalized signature observed on-chain (when extracting `t` from counterparty claim). */
  completedSignatureHex?: string
  broadcast?: boolean
}

export interface AdaptorCompleteReceipt {
  swapId: string
  chain: SchnorrUtxoChain
  caip2: string
  lockId: string
  txid: string
  completedSignatureHex: string
  /** Optional 32-byte lowercase hex secret scalar `t` extracted from `(s_complete - s')`. */
  extractedSecretScalarHex?: string
  broadcasted: boolean
}

export interface CrossChainRpcOptions {
  caip2?: string
  requestId?: string
  timeoutMs?: number
  signal?: AbortSignal
}

export type CrossChainRpcTarget = MessagePort | Pick<BrowserConnectSession, 'request'>

export interface CrossChainRpcRequest<TMethod extends CrossChainRpcMethod, TParams> {
  protocol: typeof BROWSER_CONNECT_PROTOCOL
  id: string
  method: TMethod
  caip2?: string
  params: TParams
}

export type CrossChainErrorCode =
  | 'CROSS_CHAIN_UNSUPPORTED'
  | 'UNSAFE_TIMELOCK'
  | 'INVALID_PREIMAGE'
  | 'INVALID_HASH_LOCK'
  | 'INVALID_ADAPTOR_POINT'
  | 'INVALID_TERMS'
  | 'WALLET_ERROR'
  | 'INVALID_RESPONSE'
  | 'TIMEOUT'
  | 'ABORTED'

export class LotusConnectCrossChainError extends Error {
  readonly code: CrossChainErrorCode
  readonly method?: string
  readonly chain?: CrossChainNetwork
  readonly walletCode?: string | number

  constructor(
    code: CrossChainErrorCode,
    message: string,
    details?: { method?: string; chain?: CrossChainNetwork; walletCode?: string | number },
  ) {
    super(message)
    this.name = 'LotusConnectCrossChainError'
    this.code = code
    this.method = details?.method
    this.chain = details?.chain
    this.walletCode = details?.walletCode
  }
}

/**
 * Typed error thrown whenever a connected wallet does not support a cross-chain
 * atomic swap RPC method or target chain (e.g. a UTXO-only wallet asked for an
 * `evm` or `solana` leg). Market frontends catch this error and fall back to
 * external wallets (EIP-1193 / MetaMask or Solana Wallet Standard / Phantom).
 */
export class CrossChainUnsupportedError extends LotusConnectCrossChainError {
  override readonly code = 'CROSS_CHAIN_UNSUPPORTED' as const
  readonly fallback: ExternalWalletFallbackDescriptor | null

  constructor(
    message: string,
    details?: {
      method?: string
      chain?: CrossChainNetwork
      walletCode?: string | number
    },
  ) {
    super('CROSS_CHAIN_UNSUPPORTED', message, details)
    this.name = 'CrossChainUnsupportedError'
    this.fallback = details?.chain ? getExternalWalletFallback(details.chain, message) : null
  }
}

export function isCrossChainUnsupportedError(error: unknown): error is CrossChainUnsupportedError {
  return (
    error instanceof CrossChainUnsupportedError ||
    (error instanceof LotusConnectCrossChainError && error.code === 'CROSS_CHAIN_UNSUPPORTED')
  )
}

const HEX_64_RE = /^[0-9a-fA-F]{64}$/
const COMPRESSED_PUBKEY_HEX_RE = /^(?:02|03)[0-9a-fA-F]{64}$/
const HEX_EVEN_RE = /^(?:[0-9a-fA-F]{2})+$/
const DECIMAL_INT_RE = /^[0-9]+$/
const ACCEPTED_RESPONSE_PROTOCOLS = new Set<string>([BROWSER_CONNECT_PROTOCOL, 'lotus-connect/1'])

function normalizeHex(hex: string): string {
  return hex.startsWith('0x') || hex.startsWith('0X')
    ? hex.slice(2).toLowerCase()
    : hex.toLowerCase()
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return bytes
}

function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, '0')
  }
  return out
}

function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

function generateRpcId(): string {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
  ) {
    return globalThis.crypto.randomUUID()
  }
  return `bc-cc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function isUnsupportedErrorCode(code: string | number | undefined): boolean {
  if (code === -32601) return true
  if (typeof code === 'string') {
    const upper = code.toUpperCase()
    return (
      upper === 'METHOD_NOT_FOUND' ||
      upper === 'UNSUPPORTED_METHOD' ||
      upper === 'CROSS_CHAIN_UNSUPPORTED' ||
      upper === 'UNSUPPORTED_CHAIN' ||
      upper === 'V2_1_UNSUPPORTED'
    )
  }
  return false
}

function extractWalletErrorCode(details: unknown): string | number | undefined {
  if (details && typeof details === 'object' && 'code' in details) {
    const code = (details as { code?: unknown }).code
    if (typeof code === 'string' || typeof code === 'number') {
      return code
    }
  }
  return undefined
}

function isSessionTarget(
  target: CrossChainRpcTarget,
): target is Pick<BrowserConnectSession, 'request'> {
  return typeof (target as Pick<BrowserConnectSession, 'request'>).request === 'function'
}

/**
 * Enforces atomic swap timelock safety margins:
 * - Both `initiatorRefundTimeUnix` (`T_A`) and `responderRefundTimeUnix` (`T_B`)
 *   must be valid Unix timestamps (`>= 500_000_000` for CLTV).
 * - When `options.nowUnix` is supplied, `T_B` must be strictly in the future.
 * - `T_A >= T_B + max(14_400, options.minMarginSeconds)` (4-hour minimum safety margin).
 */
export function assertSafeSwapTimelocks(
  initiatorRefundTimeUnix: number,
  responderRefundTimeUnix: number,
  options: { nowUnix?: number; minMarginSeconds?: number } = {},
): void {
  if (
    typeof initiatorRefundTimeUnix !== 'number' ||
    !Number.isSafeInteger(initiatorRefundTimeUnix) ||
    initiatorRefundTimeUnix < MIN_CLTV_TIMESTAMP_UNIX
  ) {
    throw new LotusConnectCrossChainError(
      'UNSAFE_TIMELOCK',
      `initiatorRefundTimeUnix (T_A) must be a Unix timestamp >= ${MIN_CLTV_TIMESTAMP_UNIX}.`,
    )
  }
  if (
    typeof responderRefundTimeUnix !== 'number' ||
    !Number.isSafeInteger(responderRefundTimeUnix) ||
    responderRefundTimeUnix < MIN_CLTV_TIMESTAMP_UNIX
  ) {
    throw new LotusConnectCrossChainError(
      'UNSAFE_TIMELOCK',
      `responderRefundTimeUnix (T_B) must be a Unix timestamp >= ${MIN_CLTV_TIMESTAMP_UNIX}.`,
    )
  }
  if (options.nowUnix !== undefined) {
    if (typeof options.nowUnix !== 'number' || !Number.isFinite(options.nowUnix)) {
      throw new LotusConnectCrossChainError(
        'UNSAFE_TIMELOCK',
        'options.nowUnix must be a finite Unix timestamp in seconds.',
      )
    }
    if (responderRefundTimeUnix <= options.nowUnix) {
      throw new LotusConnectCrossChainError(
        'UNSAFE_TIMELOCK',
        `responderRefundTimeUnix (${responderRefundTimeUnix}) is already expired at nowUnix (${options.nowUnix}).`,
      )
    }
  }
  const requestedMargin = options.minMarginSeconds ?? MIN_SWAP_TIMELOCK_MARGIN_SECONDS
  if (
    typeof requestedMargin !== 'number' ||
    !Number.isSafeInteger(requestedMargin) ||
    requestedMargin < MIN_SWAP_TIMELOCK_MARGIN_SECONDS
  ) {
    throw new LotusConnectCrossChainError(
      'UNSAFE_TIMELOCK',
      `Swap timelock margin must be at least ${MIN_SWAP_TIMELOCK_MARGIN_SECONDS} seconds (4 hours).`,
    )
  }
  const actualMargin = initiatorRefundTimeUnix - responderRefundTimeUnix
  if (actualMargin < requestedMargin) {
    throw new LotusConnectCrossChainError(
      'UNSAFE_TIMELOCK',
      `Unsafe swap timelock margin: T_A - T_B = ${actualMargin}s, minimum required is ${requestedMargin}s (4h).`,
    )
  }
}

/**
 * Boolean convenience wrapper over {@link assertSafeSwapTimelocks}.
 */
export function isSafeSwapTimelocks(
  initiatorRefundTimeUnix: number,
  responderRefundTimeUnix: number,
  options: { nowUnix?: number; minMarginSeconds?: number } = {},
): boolean {
  try {
    assertSafeSwapTimelocks(initiatorRefundTimeUnix, responderRefundTimeUnix, options)
    return true
  } catch {
    return false
  }
}

/**
 * Computes single SHA-256 over a hex-encoded byte sequence (`H = SHA256(S)`),
 * returning 64 lowercase hex characters. Uses WebCrypto `crypto.subtle` when
 * available and falls back to `@noble/hashes/sha256`.
 */
export async function computeSha256Hex(preimageHex: string): Promise<string> {
  if (typeof preimageHex !== 'string') {
    throw new LotusConnectCrossChainError(
      'INVALID_PREIMAGE',
      'preimageHex must be a non-empty hex string',
    )
  }
  const normalized = normalizeHex(preimageHex.trim())
  if (!HEX_EVEN_RE.test(normalized)) {
    throw new LotusConnectCrossChainError(
      'INVALID_PREIMAGE',
      'preimageHex must be a valid even-length hexadecimal string',
    )
  }

  const bytes = hexToBytes(normalized)

  if (
    typeof globalThis.crypto !== 'undefined' &&
    globalThis.crypto.subtle &&
    typeof globalThis.crypto.subtle.digest === 'function'
  ) {
    const buffer = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer
    const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer)
    return bytesToHex(new Uint8Array(digest))
  }

  return bytesToHex(sha256(bytes))
}

/**
 * Verifies that `preimageHex` is a canonical 32-byte (64 hex char) secret `S`
 * whose single SHA-256 digest equals the 32-byte `hashLockHex` (`H = SHA256(S)`).
 */
export async function verifyHtlcPreimage(
  preimageHex: string,
  hashLockHex: string,
): Promise<boolean> {
  if (typeof preimageHex !== 'string' || typeof hashLockHex !== 'string') {
    return false
  }
  const normPreimage = normalizeHex(preimageHex.trim())
  const normHashLock = normalizeHex(hashLockHex.trim())
  if (!HEX_64_RE.test(normPreimage) || !HEX_64_RE.test(normHashLock)) {
    return false
  }
  const computed = await computeSha256Hex(normPreimage)
  return constantTimeEqualHex(computed, normHashLock)
}

function assertValidHtlcTerms(terms: HtlcTerms): void {
  if (!terms || typeof terms !== 'object') {
    throw new LotusConnectCrossChainError('INVALID_TERMS', 'HTLC terms must be an object')
  }
  if (typeof terms.swapId !== 'string' || terms.swapId.trim().length === 0) {
    throw new LotusConnectCrossChainError('INVALID_TERMS', 'terms.swapId must be a non-empty string')
  }
  if (!(CROSS_CHAIN_NETWORKS as readonly string[]).includes(terms.chain)) {
    throw new LotusConnectCrossChainError(
      'INVALID_TERMS',
      `Unsupported cross-chain network: ${String(terms.chain)}`,
    )
  }
  const normHash = normalizeHex(String(terms.hashLockHex ?? ''))
  if (!HEX_64_RE.test(normHash)) {
    throw new LotusConnectCrossChainError(
      'INVALID_HASH_LOCK',
      'terms.hashLockHex must be a 32-byte (64 hex character) SHA-256 hash',
    )
  }
  if (
    typeof terms.amountAtoms !== 'string' ||
    !DECIMAL_INT_RE.test(terms.amountAtoms) ||
    BigInt(terms.amountAtoms) <= 0n
  ) {
    throw new LotusConnectCrossChainError(
      'INVALID_TERMS',
      'terms.amountAtoms must be a positive decimal integer string',
    )
  }
  if (
    typeof terms.refundTimeUnix !== 'number' ||
    !Number.isSafeInteger(terms.refundTimeUnix) ||
    terms.refundTimeUnix < MIN_CLTV_TIMESTAMP_UNIX
  ) {
    throw new LotusConnectCrossChainError(
      'INVALID_TERMS',
      `terms.refundTimeUnix must be a Unix timestamp >= ${MIN_CLTV_TIMESTAMP_UNIX} seconds`,
    )
  }
  if (
    typeof terms.senderAddress !== 'string' ||
    terms.senderAddress.trim().length === 0 ||
    typeof terms.recipientAddress !== 'string' ||
    terms.recipientAddress.trim().length === 0
  ) {
    throw new LotusConnectCrossChainError(
      'INVALID_TERMS',
      'terms.senderAddress and terms.recipientAddress must be non-empty strings',
    )
  }
}

function assertValidCompressedAdaptorPoint(
  adaptorPointHex: string,
  method: CrossChainRpcMethod,
  chain?: CrossChainNetwork,
): string {
  const normalized = normalizeHex(String(adaptorPointHex ?? '').trim())
  if (!COMPRESSED_PUBKEY_HEX_RE.test(normalized)) {
    throw new LotusConnectCrossChainError(
      'INVALID_ADAPTOR_POINT',
      'adaptorPointHex must be a 33-byte compressed secp256k1 point (66 hex chars starting with 02 or 03)',
      { method, chain },
    )
  }
  return normalized
}

function assertSchnorrUtxoChain(
  chain: string,
  method: CrossChainRpcMethod,
): asserts chain is SchnorrUtxoChain {
  if (!isSchnorrUtxoChain(chain)) {
    if (isExternalWalletFallbackChain(chain)) {
      throw new CrossChainUnsupportedError(
        `Scriptless Schnorr adaptor method "${method}" is only supported on Schnorr UTXO chains (${SCHNORR_UTXO_CHAINS.join(', ')}); use SHA-256 HTLC with external wallet fallback for "${chain}".`,
        { method, chain },
      )
    }
    throw new LotusConnectCrossChainError(
      'INVALID_TERMS',
      `Unsupported Schnorr UTXO chain "${chain}" for ${method}.`,
      { method },
    )
  }
}

async function sendCrossChainRpc<TMethod extends CrossChainRpcMethod, TParams, TResult>(
  target: CrossChainRpcTarget,
  method: TMethod,
  params: TParams,
  options: CrossChainRpcOptions = {},
  chain?: CrossChainNetwork,
): Promise<TResult> {
  if (options.signal?.aborted) {
    throw new LotusConnectCrossChainError('ABORTED', `Wallet RPC ${method} was aborted`, {
      method,
      chain,
    })
  }

  const id = options.requestId ?? generateRpcId()
  const timeoutMs = Math.max(1, options.timeoutMs ?? DEFAULT_CROSS_CHAIN_RPC_TIMEOUT_MS)

  if (isSessionTarget(target)) {
    try {
      const result = await target.request<TResult>(
        {
          id,
          method,
          ...(options.caip2 !== undefined ? { caip2: options.caip2 } : {}),
          params,
        },
        { timeoutMs },
      )
      if (result === undefined) {
        throw new LotusConnectCrossChainError(
          'INVALID_RESPONSE',
          `Wallet response for ${method} missing result payload`,
          { method, chain },
        )
      }
      return result
    } catch (err) {
      if (err instanceof LotusConnectCrossChainError) throw err
      if (err instanceof BrowserConnectError) {
        if (err.code === 'REQUEST_TIMEOUT') {
          throw new LotusConnectCrossChainError('TIMEOUT', err.message, { method, chain })
        }
        const walletCode = extractWalletErrorCode(err.details)
        if (isUnsupportedErrorCode(walletCode)) {
          throw new CrossChainUnsupportedError(
            `Connected wallet does not support cross-chain method "${method}"${chain ? ` for chain "${chain}"` : ''}`,
            { method, chain, walletCode },
          )
        }
        throw new LotusConnectCrossChainError('WALLET_ERROR', err.message, {
          method,
          chain,
          walletCode,
        })
      }
      throw new LotusConnectCrossChainError(
        'WALLET_ERROR',
        err instanceof Error ? err.message : `Wallet rejected ${method}`,
        { method, chain },
      )
    }
  }

  const port = target
  const request: CrossChainRpcRequest<TMethod, TParams> = {
    protocol: BROWSER_CONNECT_PROTOCOL,
    id,
    method,
    ...(options.caip2 !== undefined ? { caip2: options.caip2 } : {}),
    params,
  }

  return new Promise<TResult>((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const cleanup = (): void => {
      port.removeEventListener('message', onMessage)
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      options.signal?.removeEventListener('abort', onAbort)
    }

    const fail = (err: LotusConnectCrossChainError): void => {
      if (settled) return
      settled = true
      cleanup()
      reject(err)
    }

    const onAbort = (): void => {
      fail(
        new LotusConnectCrossChainError('ABORTED', `Wallet RPC ${method} was aborted`, {
          method,
          chain,
        }),
      )
    }

    const onMessage = (event: MessageEvent): void => {
      if (settled) return
      const data = event.data
      if (data === null || typeof data !== 'object') {
        return
      }
      const msg = data as {
        protocol?: string
        id?: string
        result?: TResult
        error?: { code?: string | number; message?: string } | string
      }
      if (!msg.protocol || !ACCEPTED_RESPONSE_PROTOCOLS.has(msg.protocol) || msg.id !== request.id) {
        return
      }

      if (msg.error !== undefined && msg.error !== null) {
        const errCode = typeof msg.error === 'object' ? msg.error.code : undefined
        const errMsg =
          typeof msg.error === 'string'
            ? msg.error
            : msg.error.message || `Wallet rejected ${method}`
        if (isUnsupportedErrorCode(errCode)) {
          fail(
            new CrossChainUnsupportedError(
              `Connected wallet does not support cross-chain method "${method}"${chain ? ` for chain "${chain}"` : ''}`,
              { method, chain, walletCode: errCode },
            ),
          )
          return
        }
        fail(
          new LotusConnectCrossChainError('WALLET_ERROR', errMsg, {
            method,
            chain,
            walletCode: errCode,
          }),
        )
        return
      }

      if (msg.result === undefined) {
        fail(
          new LotusConnectCrossChainError(
            'INVALID_RESPONSE',
            `Wallet response for ${method} missing result payload`,
            { method, chain },
          ),
        )
        return
      }

      settled = true
      cleanup()
      resolve(msg.result)
    }

    port.addEventListener('message', onMessage)
    port.start()
    options.signal?.addEventListener('abort', onAbort, { once: true })

    timer = setTimeout(() => {
      fail(
        new LotusConnectCrossChainError(
          'TIMEOUT',
          `Timed out waiting for wallet response to ${method} after ${timeoutMs}ms`,
          { method, chain },
        ),
      )
    }, timeoutMs)

    try {
      port.postMessage(request)
    } catch (err) {
      fail(
        new LotusConnectCrossChainError(
          'WALLET_ERROR',
          err instanceof Error ? err.message : `Failed to post ${method} to MessagePort`,
          { method, chain },
        ),
      )
    }
  })
}

/**
 * Fetches multi-chain addresses and public keys from a cross-chain capable
 * wallet (`lotus_getMultiChainAccounts`).
 */
export async function getMultiChainAccounts(
  target: CrossChainRpcTarget,
  params: GetMultiChainAccountsParams = {},
  options: CrossChainRpcOptions = {},
): Promise<MultiChainAccount[]> {
  const raw = await sendCrossChainRpc<
    typeof CROSS_CHAIN_RPC_METHODS.GET_MULTI_CHAIN_ACCOUNTS,
    GetMultiChainAccountsParams,
    { accounts?: MultiChainAccount[] } | MultiChainAccount[]
  >(target, CROSS_CHAIN_RPC_METHODS.GET_MULTI_CHAIN_ACCOUNTS, params, options)

  const list = Array.isArray(raw) ? raw : raw?.accounts
  if (!Array.isArray(list)) {
    throw new LotusConnectCrossChainError(
      'INVALID_RESPONSE',
      'lotus_getMultiChainAccounts response missing accounts array',
      { method: CROSS_CHAIN_RPC_METHODS.GET_MULTI_CHAIN_ACCOUNTS },
    )
  }
  return list
}

/**
 * Requests the wallet to generate a fresh 32-byte preimage `S` and return
 * `H = SHA256(S)` (`lotus_htlcPrepareSecret`).
 */
export async function htlcPrepareSecret(
  target: CrossChainRpcTarget,
  params: HtlcPrepareSecretParams,
  options: CrossChainRpcOptions = {},
): Promise<HtlcSecretPreparation> {
  if (typeof params.swapId !== 'string' || params.swapId.trim().length === 0) {
    throw new LotusConnectCrossChainError('INVALID_TERMS', 'swapId must be a non-empty string', {
      method: CROSS_CHAIN_RPC_METHODS.HTLC_PREPARE_SECRET,
    })
  }

  const result = await sendCrossChainRpc<
    typeof CROSS_CHAIN_RPC_METHODS.HTLC_PREPARE_SECRET,
    HtlcPrepareSecretParams,
    Partial<HtlcSecretPreparation>
  >(target, CROSS_CHAIN_RPC_METHODS.HTLC_PREPARE_SECRET, params, options)

  const hashLockHex =
    typeof result.hashLockHex === 'string' ? normalizeHex(result.hashLockHex) : ''
  if (!HEX_64_RE.test(hashLockHex)) {
    throw new LotusConnectCrossChainError(
      'INVALID_RESPONSE',
      'lotus_htlcPrepareSecret response missing valid 32-byte hashLockHex',
      { method: CROSS_CHAIN_RPC_METHODS.HTLC_PREPARE_SECRET },
    )
  }

  const preimageHex =
    typeof result.preimageHex === 'string' ? normalizeHex(result.preimageHex) : undefined
  if (preimageHex !== undefined) {
    const valid = await verifyHtlcPreimage(preimageHex, hashLockHex)
    if (!valid) {
      throw new LotusConnectCrossChainError(
        'INVALID_PREIMAGE',
        'Wallet returned preimageHex whose SHA-256 does not match hashLockHex',
        { method: CROSS_CHAIN_RPC_METHODS.HTLC_PREPARE_SECRET },
      )
    }
  }

  return {
    swapId: typeof result.swapId === 'string' ? result.swapId : params.swapId,
    hashLockHex,
    ...(preimageHex !== undefined ? { preimageHex } : {}),
    algorithm: 'sha256',
  }
}

/**
 * Instructs the wallet to create, sign, and optionally broadcast an HTLC lock
 * transaction (`lotus_htlcCreateLock`).
 */
export async function htlcCreateLock(
  target: CrossChainRpcTarget,
  params: HtlcCreateLockParams,
  options: CrossChainRpcOptions = {},
): Promise<HtlcLockReceipt> {
  assertValidHtlcTerms(params.terms)

  const normalizedParams: HtlcCreateLockParams = {
    terms: {
      ...params.terms,
      hashLockHex: normalizeHex(params.terms.hashLockHex),
    },
    broadcast: params.broadcast ?? true,
  }

  const result = await sendCrossChainRpc<
    typeof CROSS_CHAIN_RPC_METHODS.HTLC_CREATE_LOCK,
    HtlcCreateLockParams,
    Partial<HtlcLockReceipt>
  >(
    target,
    CROSS_CHAIN_RPC_METHODS.HTLC_CREATE_LOCK,
    normalizedParams,
    {
      ...options,
      caip2: options.caip2 ?? params.terms.caip2,
    },
    params.terms.chain,
  )

  if (
    typeof result.txid !== 'string' ||
    result.txid.length === 0 ||
    typeof result.lockId !== 'string' ||
    result.lockId.length === 0
  ) {
    throw new LotusConnectCrossChainError(
      'INVALID_RESPONSE',
      'lotus_htlcCreateLock response missing txid or lockId',
      { method: CROSS_CHAIN_RPC_METHODS.HTLC_CREATE_LOCK, chain: params.terms.chain },
    )
  }

  return {
    swapId: result.swapId ?? normalizedParams.terms.swapId,
    chain: result.chain ?? normalizedParams.terms.chain,
    caip2: result.caip2 ?? normalizedParams.terms.caip2,
    txid: result.txid,
    lockId: result.lockId,
    hashLockHex: result.hashLockHex ?? normalizedParams.terms.hashLockHex,
    refundTimeUnix:
      typeof result.refundTimeUnix === 'number'
        ? result.refundTimeUnix
        : normalizedParams.terms.refundTimeUnix,
    amountAtoms: result.amountAtoms ?? normalizedParams.terms.amountAtoms,
    broadcasted:
      typeof result.broadcasted === 'boolean'
        ? result.broadcasted
        : (normalizedParams.broadcast ?? true),
    ...(typeof result.scriptHex === 'string' ? { scriptHex: result.scriptHex } : {}),
  }
}

/**
 * Verifies `SHA256(preimageHex) === hashLockHex` locally and instructs the
 * wallet to claim an open HTLC (`lotus_htlcClaim`).
 */
export async function htlcClaim(
  target: CrossChainRpcTarget,
  params: HtlcClaimParams,
  options: CrossChainRpcOptions = {},
): Promise<HtlcClaimReceipt> {
  const valid = await verifyHtlcPreimage(params.preimageHex, params.hashLockHex)
  if (!valid) {
    throw new LotusConnectCrossChainError(
      'INVALID_PREIMAGE',
      'Preimage does not match hashLockHex under SHA-256',
      { method: CROSS_CHAIN_RPC_METHODS.HTLC_CLAIM, chain: params.chain },
    )
  }

  const normalizedParams: HtlcClaimParams = {
    ...params,
    preimageHex: normalizeHex(params.preimageHex),
    hashLockHex: normalizeHex(params.hashLockHex),
    broadcast: params.broadcast ?? true,
  }

  const result = await sendCrossChainRpc<
    typeof CROSS_CHAIN_RPC_METHODS.HTLC_CLAIM,
    HtlcClaimParams,
    Partial<HtlcClaimReceipt>
  >(
    target,
    CROSS_CHAIN_RPC_METHODS.HTLC_CLAIM,
    normalizedParams,
    {
      ...options,
      caip2: options.caip2 ?? params.caip2,
    },
    params.chain,
  )

  if (typeof result.txid !== 'string' || result.txid.length === 0) {
    throw new LotusConnectCrossChainError(
      'INVALID_RESPONSE',
      'lotus_htlcClaim response missing valid txid',
      { method: CROSS_CHAIN_RPC_METHODS.HTLC_CLAIM, chain: params.chain },
    )
  }

  return {
    swapId: result.swapId ?? normalizedParams.swapId,
    chain: result.chain ?? normalizedParams.chain,
    caip2: result.caip2 ?? normalizedParams.caip2,
    txid: result.txid,
    lockId: result.lockId ?? normalizedParams.lockId,
    preimageHex: result.preimageHex ?? normalizedParams.preimageHex,
    hashLockHex: result.hashLockHex ?? normalizedParams.hashLockHex,
    broadcasted:
      typeof result.broadcasted === 'boolean'
        ? result.broadcasted
        : (normalizedParams.broadcast ?? true),
  }
}

/**
 * Instructs the wallet to refund an expired HTLC lock (`lotus_htlcRefund`).
 */
export async function htlcRefund(
  target: CrossChainRpcTarget,
  params: HtlcRefundParams,
  options: CrossChainRpcOptions = {},
): Promise<HtlcRefundReceipt> {
  if (typeof params.lockId !== 'string' || params.lockId.trim().length === 0) {
    throw new LotusConnectCrossChainError('INVALID_TERMS', 'lockId must be a non-empty string', {
      method: CROSS_CHAIN_RPC_METHODS.HTLC_REFUND,
      chain: params.chain,
    })
  }

  const normalizedParams: HtlcRefundParams = {
    ...params,
    broadcast: params.broadcast ?? true,
  }

  const result = await sendCrossChainRpc<
    typeof CROSS_CHAIN_RPC_METHODS.HTLC_REFUND,
    HtlcRefundParams,
    Partial<HtlcRefundReceipt>
  >(
    target,
    CROSS_CHAIN_RPC_METHODS.HTLC_REFUND,
    normalizedParams,
    {
      ...options,
      caip2: options.caip2 ?? params.caip2,
    },
    params.chain,
  )

  if (typeof result.txid !== 'string' || result.txid.length === 0) {
    throw new LotusConnectCrossChainError(
      'INVALID_RESPONSE',
      'lotus_htlcRefund response missing valid txid',
      { method: CROSS_CHAIN_RPC_METHODS.HTLC_REFUND, chain: params.chain },
    )
  }

  return {
    swapId: result.swapId ?? normalizedParams.swapId,
    chain: result.chain ?? normalizedParams.chain,
    caip2: result.caip2 ?? normalizedParams.caip2,
    txid: result.txid,
    lockId: result.lockId ?? normalizedParams.lockId,
    refundedAtUnix:
      typeof result.refundedAtUnix === 'number'
        ? result.refundedAtUnix
        : Math.floor(Date.now() / 1000),
    broadcasted:
      typeof result.broadcasted === 'boolean'
        ? result.broadcasted
        : (normalizedParams.broadcast ?? true),
  }
}

/**
 * Queries the current HTLC lock state from the wallet (`lotus_htlcGetStatus`).
 */
export async function htlcGetStatus(
  target: CrossChainRpcTarget,
  params: HtlcGetStatusParams,
  options: CrossChainRpcOptions = {},
): Promise<HtlcStatusResult> {
  const result = await sendCrossChainRpc<
    typeof CROSS_CHAIN_RPC_METHODS.HTLC_GET_STATUS,
    HtlcGetStatusParams,
    Partial<HtlcStatusResult>
  >(
    target,
    CROSS_CHAIN_RPC_METHODS.HTLC_GET_STATUS,
    params,
    {
      ...options,
      caip2: options.caip2 ?? params.caip2,
    },
    params.chain,
  )

  const state = result.state
  if (
    state !== 'none' &&
    state !== 'open' &&
    state !== 'claimed' &&
    state !== 'refunded' &&
    state !== 'expired'
  ) {
    throw new LotusConnectCrossChainError(
      'INVALID_RESPONSE',
      `lotus_htlcGetStatus returned invalid lock state: ${String(state)}`,
      { method: CROSS_CHAIN_RPC_METHODS.HTLC_GET_STATUS, chain: params.chain },
    )
  }

  return {
    swapId: result.swapId ?? params.swapId,
    chain: result.chain ?? params.chain,
    caip2: result.caip2 ?? params.caip2,
    lockId: result.lockId ?? params.lockId,
    state,
    confirmations:
      typeof result.confirmations === 'number' && Number.isFinite(result.confirmations)
        ? result.confirmations
        : 0,
    ...(typeof result.txid === 'string' ? { txid: result.txid } : {}),
    ...(typeof result.claimTxid === 'string' ? { claimTxid: result.claimTxid } : {}),
    ...(typeof result.refundTxid === 'string' ? { refundTxid: result.refundTxid } : {}),
    ...(typeof result.revealedPreimageHex === 'string'
      ? { revealedPreimageHex: normalizeHex(result.revealedPreimageHex) }
      : {}),
  }
}

/**
 * Requests the wallet to generate a fresh secp256k1 adaptor secret `t` and
 * return its compressed public point `T = t * G` (`lotus_adaptorPreparePoint`)
 * for scriptless Schnorr `XpiAdaptorSwap` swaps.
 */
export async function adaptorPreparePoint(
  target: CrossChainRpcTarget,
  params: AdaptorPreparePointParams,
  options: CrossChainRpcOptions = {},
): Promise<AdaptorPointPreparation> {
  if (typeof params.swapId !== 'string' || params.swapId.trim().length === 0) {
    throw new LotusConnectCrossChainError('INVALID_TERMS', 'swapId must be a non-empty string', {
      method: CROSS_CHAIN_RPC_METHODS.ADAPTOR_PREPARE_POINT,
    })
  }
  if (params.chain !== undefined) {
    assertSchnorrUtxoChain(params.chain, CROSS_CHAIN_RPC_METHODS.ADAPTOR_PREPARE_POINT)
  }

  const result = await sendCrossChainRpc<
    typeof CROSS_CHAIN_RPC_METHODS.ADAPTOR_PREPARE_POINT,
    AdaptorPreparePointParams,
    Partial<AdaptorPointPreparation>
  >(
    target,
    CROSS_CHAIN_RPC_METHODS.ADAPTOR_PREPARE_POINT,
    params,
    {
      ...options,
      ...(params.caip2 !== undefined ? { caip2: options.caip2 ?? params.caip2 } : {}),
    },
    params.chain,
  )

  const adaptorPointHex = assertValidCompressedAdaptorPoint(
    result.adaptorPointHex ?? '',
    CROSS_CHAIN_RPC_METHODS.ADAPTOR_PREPARE_POINT,
    params.chain,
  )

  let secretScalarHex: string | undefined
  if (result.secretScalarHex !== undefined) {
    const normalizedScalar = normalizeHex(String(result.secretScalarHex).trim())
    if (!HEX_64_RE.test(normalizedScalar)) {
      throw new LotusConnectCrossChainError(
        'INVALID_RESPONSE',
        'lotus_adaptorPreparePoint returned invalid 32-byte secretScalarHex',
        { method: CROSS_CHAIN_RPC_METHODS.ADAPTOR_PREPARE_POINT, chain: params.chain },
      )
    }
    secretScalarHex = normalizedScalar
  }

  return {
    swapId: typeof result.swapId === 'string' ? result.swapId : params.swapId,
    adaptorPointHex,
    ...(secretScalarHex !== undefined ? { secretScalarHex } : {}),
    curve: 'secp256k1',
  }
}

/**
 * Instructs the wallet to produce a Schnorr adaptor pre-signature locked to
 * `adaptorPointHex` (`lotus_adaptorPreSign`) on a supported Schnorr UTXO chain.
 */
export async function adaptorPreSign(
  target: CrossChainRpcTarget,
  params: AdaptorPreSignParams,
  options: CrossChainRpcOptions = {},
): Promise<AdaptorPreSignature> {
  if (typeof params.swapId !== 'string' || params.swapId.trim().length === 0) {
    throw new LotusConnectCrossChainError('INVALID_TERMS', 'swapId must be a non-empty string', {
      method: CROSS_CHAIN_RPC_METHODS.ADAPTOR_PRE_SIGN,
    })
  }
  assertSchnorrUtxoChain(params.chain, CROSS_CHAIN_RPC_METHODS.ADAPTOR_PRE_SIGN)
  if (typeof params.lockId !== 'string' || params.lockId.trim().length === 0) {
    throw new LotusConnectCrossChainError('INVALID_TERMS', 'lockId must be a non-empty string', {
      method: CROSS_CHAIN_RPC_METHODS.ADAPTOR_PRE_SIGN,
      chain: params.chain,
    })
  }
  const sighashHex = normalizeHex(String(params.sighashHex ?? '').trim())
  if (!HEX_64_RE.test(sighashHex)) {
    throw new LotusConnectCrossChainError(
      'INVALID_TERMS',
      'sighashHex must be a 32-byte (64 hex character) sighash',
      { method: CROSS_CHAIN_RPC_METHODS.ADAPTOR_PRE_SIGN, chain: params.chain },
    )
  }
  const adaptorPointHex = assertValidCompressedAdaptorPoint(
    params.adaptorPointHex,
    CROSS_CHAIN_RPC_METHODS.ADAPTOR_PRE_SIGN,
    params.chain,
  )
  if (
    params.refundTimeUnix !== undefined &&
    (!Number.isSafeInteger(params.refundTimeUnix) || params.refundTimeUnix < MIN_CLTV_TIMESTAMP_UNIX)
  ) {
    throw new LotusConnectCrossChainError(
      'UNSAFE_TIMELOCK',
      `refundTimeUnix must be a Unix timestamp >= ${MIN_CLTV_TIMESTAMP_UNIX} seconds`,
      { method: CROSS_CHAIN_RPC_METHODS.ADAPTOR_PRE_SIGN, chain: params.chain },
    )
  }

  const normalizedParams: AdaptorPreSignParams = {
    ...params,
    sighashHex,
    adaptorPointHex,
    ...(params.counterpartyPubkeyHex !== undefined
      ? { counterpartyPubkeyHex: normalizeHex(params.counterpartyPubkeyHex.trim()) }
      : {}),
  }

  const result = await sendCrossChainRpc<
    typeof CROSS_CHAIN_RPC_METHODS.ADAPTOR_PRE_SIGN,
    AdaptorPreSignParams,
    Partial<AdaptorPreSignature>
  >(
    target,
    CROSS_CHAIN_RPC_METHODS.ADAPTOR_PRE_SIGN,
    normalizedParams,
    {
      ...options,
      caip2: options.caip2 ?? params.caip2,
    },
    params.chain,
  )

  const preSignatureHex =
    typeof result.preSignatureHex === 'string' ? normalizeHex(result.preSignatureHex.trim()) : ''
  const signerPubkeyHex =
    typeof result.signerPubkeyHex === 'string' ? normalizeHex(result.signerPubkeyHex.trim()) : ''
  if (!HEX_EVEN_RE.test(preSignatureHex) || !HEX_EVEN_RE.test(signerPubkeyHex)) {
    throw new LotusConnectCrossChainError(
      'INVALID_RESPONSE',
      'lotus_adaptorPreSign response missing valid preSignatureHex or signerPubkeyHex',
      { method: CROSS_CHAIN_RPC_METHODS.ADAPTOR_PRE_SIGN, chain: params.chain },
    )
  }

  return {
    swapId: result.swapId ?? normalizedParams.swapId,
    chain: result.chain ?? normalizedParams.chain,
    caip2: result.caip2 ?? normalizedParams.caip2,
    lockId: result.lockId ?? normalizedParams.lockId,
    preSignatureHex,
    adaptorPointHex: result.adaptorPointHex
      ? assertValidCompressedAdaptorPoint(
          result.adaptorPointHex,
          CROSS_CHAIN_RPC_METHODS.ADAPTOR_PRE_SIGN,
          params.chain,
        )
      : adaptorPointHex,
    signerPubkeyHex,
  }
}

/**
 * Completes a Schnorr adaptor pre-signature using the adaptor secret `t` (or
 * extracts `t` from an on-chain completed signature) and optionally broadcasts
 * the finalized spend (`lotus_adaptorComplete`).
 */
export async function adaptorComplete(
  target: CrossChainRpcTarget,
  params: AdaptorCompleteParams,
  options: CrossChainRpcOptions = {},
): Promise<AdaptorCompleteReceipt> {
  if (typeof params.swapId !== 'string' || params.swapId.trim().length === 0) {
    throw new LotusConnectCrossChainError('INVALID_TERMS', 'swapId must be a non-empty string', {
      method: CROSS_CHAIN_RPC_METHODS.ADAPTOR_COMPLETE,
    })
  }
  assertSchnorrUtxoChain(params.chain, CROSS_CHAIN_RPC_METHODS.ADAPTOR_COMPLETE)
  if (typeof params.lockId !== 'string' || params.lockId.trim().length === 0) {
    throw new LotusConnectCrossChainError('INVALID_TERMS', 'lockId must be a non-empty string', {
      method: CROSS_CHAIN_RPC_METHODS.ADAPTOR_COMPLETE,
      chain: params.chain,
    })
  }
  const preSignatureHex = normalizeHex(String(params.preSignatureHex ?? '').trim())
  if (!HEX_EVEN_RE.test(preSignatureHex)) {
    throw new LotusConnectCrossChainError(
      'INVALID_TERMS',
      'preSignatureHex must be a valid hex string',
      { method: CROSS_CHAIN_RPC_METHODS.ADAPTOR_COMPLETE, chain: params.chain },
    )
  }
  const adaptorPointHex = assertValidCompressedAdaptorPoint(
    params.adaptorPointHex,
    CROSS_CHAIN_RPC_METHODS.ADAPTOR_COMPLETE,
    params.chain,
  )

  let secretScalarHex: string | undefined
  if (params.secretScalarHex !== undefined) {
    secretScalarHex = normalizeHex(params.secretScalarHex.trim())
    if (!HEX_64_RE.test(secretScalarHex)) {
      throw new LotusConnectCrossChainError(
        'INVALID_TERMS',
        'secretScalarHex must be a 32-byte (64 hex character) scalar',
        { method: CROSS_CHAIN_RPC_METHODS.ADAPTOR_COMPLETE, chain: params.chain },
      )
    }
  }

  let completedSignatureHex: string | undefined
  if (params.completedSignatureHex !== undefined) {
    completedSignatureHex = normalizeHex(params.completedSignatureHex.trim())
    if (!HEX_EVEN_RE.test(completedSignatureHex)) {
      throw new LotusConnectCrossChainError(
        'INVALID_TERMS',
        'completedSignatureHex must be a valid hex string',
        { method: CROSS_CHAIN_RPC_METHODS.ADAPTOR_COMPLETE, chain: params.chain },
      )
    }
  }

  const normalizedParams: AdaptorCompleteParams = {
    ...params,
    preSignatureHex,
    adaptorPointHex,
    ...(secretScalarHex !== undefined ? { secretScalarHex } : {}),
    ...(completedSignatureHex !== undefined ? { completedSignatureHex } : {}),
    broadcast: params.broadcast ?? true,
  }

  const result = await sendCrossChainRpc<
    typeof CROSS_CHAIN_RPC_METHODS.ADAPTOR_COMPLETE,
    AdaptorCompleteParams,
    Partial<AdaptorCompleteReceipt>
  >(
    target,
    CROSS_CHAIN_RPC_METHODS.ADAPTOR_COMPLETE,
    normalizedParams,
    {
      ...options,
      caip2: options.caip2 ?? params.caip2,
    },
    params.chain,
  )

  const resSig =
    typeof result.completedSignatureHex === 'string'
      ? normalizeHex(result.completedSignatureHex.trim())
      : ''
  if (typeof result.txid !== 'string' || result.txid.length === 0 || !HEX_EVEN_RE.test(resSig)) {
    throw new LotusConnectCrossChainError(
      'INVALID_RESPONSE',
      'lotus_adaptorComplete response missing valid txid or completedSignatureHex',
      { method: CROSS_CHAIN_RPC_METHODS.ADAPTOR_COMPLETE, chain: params.chain },
    )
  }

  const extractedSecretScalarHex =
    typeof result.extractedSecretScalarHex === 'string'
      ? normalizeHex(result.extractedSecretScalarHex.trim())
      : undefined
  if (extractedSecretScalarHex !== undefined && !HEX_64_RE.test(extractedSecretScalarHex)) {
    throw new LotusConnectCrossChainError(
      'INVALID_RESPONSE',
      'lotus_adaptorComplete returned invalid 32-byte extractedSecretScalarHex',
      { method: CROSS_CHAIN_RPC_METHODS.ADAPTOR_COMPLETE, chain: params.chain },
    )
  }

  return {
    swapId: result.swapId ?? normalizedParams.swapId,
    chain: result.chain ?? normalizedParams.chain,
    caip2: result.caip2 ?? normalizedParams.caip2,
    lockId: result.lockId ?? normalizedParams.lockId,
    txid: result.txid,
    completedSignatureHex: resSig,
    ...(extractedSecretScalarHex !== undefined ? { extractedSecretScalarHex } : {}),
    broadcasted:
      typeof result.broadcasted === 'boolean'
        ? result.broadcasted
        : (normalizedParams.broadcast ?? true),
  }
}
