/**
 * Cross-Chain Atomic Swap RPCs (`browser-connect/1` extension).
 *
 * Provides typed client helpers, validation, and external-wallet fallback types
 * for multi-chain atomic swaps across Lotus and external networks:
 *
 * HTLC methods (SHA-256 hash-locked swaps across UTXO, EVM, and Solana):
 * - `lotus_getMultiChainAccounts`
 * - `lotus_htlcPrepareSecret` (the wallet chooses the swap id and keeps the preimage)
 * - `lotus_htlcCreateLock`
 * - `lotus_htlcClaim` (the preimage is optional: the initiator's wallet holds it)
 * - `lotus_htlcRefund`
 * - `lotus_htlcGetStatus`
 *
 * The HTLC rule lives here and nowhere else: SHA-256 over exactly 32 bytes,
 * refund by Unix time, the timelock margin, the confirmation depth table, the
 * per-step deadlines and the Bitcoin-family script. Its vectors are
 * `vectors/htlc.json`.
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
  /**
   * For the lock of the initiator: the chain and the refund time (`T_B`) of the lock that the other
   * side will make. Without them the wallet cannot tell its user until when to claim.
   */
  responderChain?: CrossChainNetwork
  responderRefundTimeUnix?: number
  /** For the lock of the initiator: the amount of that other lock. Without it the wallet cannot warn that a claim costs more than it brings. */
  counterpartyAmountAtoms?: string
  /** Optional EVM HTLC contract address or Solana escrow program ID. */
  contractOrProgramAddress?: string
}

/** The lock of the other side. The wallet derives its address from these terms and looks it up itself. */
export interface HtlcCounterpartyTerms {
  chain: CrossChainNetwork
  hashLockHex: string
  amountAtoms: string
  senderPubkeyHex: string
  recipientPubkeyHex: string
  refundTimeUnix: number
  /** `txid:vout` of the lock, if the page knows it. */
  lockId?: string
}

/**
 * The wallet's answer to `lotus_htlcPrepareSecret`. The wallet chose `swapId`
 * (random, kept in its swap ledger and backup) and keeps the preimage `S`; the
 * page receives only the hash.
 */
export interface HtlcSecretPreparation {
  /** Wallet-chosen swap id; the page passes it back in later calls. */
  swapId: string
  /** 32-byte lowercase hex `H = SHA256(S)`. */
  hashLockHex: string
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
  /** For `claimed` and `refunded`: true once the spend is in a block. Until then nobody has the coins. */
  spendConfirmed: boolean
  txid?: string
  claimTxid?: string
  refundTxid?: string
  revealedPreimageHex?: string
}

export interface GetMultiChainAccountsParams {
  chains?: readonly CrossChainNetwork[]
}

/**
 * `lotus_htlcPrepareSecret` parameters. The wallet chooses the swap id and
 * keeps the preimage, so the page can neither name the id nor ask for the
 * secret.
 */
export interface HtlcPrepareSecretParams {
  /** The chain of the swap's other leg, when the wallet needs it to derive keys. */
  chain?: CrossChainNetwork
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
  /**
   * Omitted by the initiator, whose wallet holds the preimage. The responder
   * passes the 32-byte preimage it read from the initiator's claim on chain.
   */
  preimageHex?: string
  /** The lock to claim. The wallet refuses the claim of an initiator without it. */
  counterparty?: HtlcCounterpartyTerms
  recipientAddress?: string
  broadcast?: boolean
}

export interface HtlcRefundParams {
  swapId: string
  chain: CrossChainNetwork
  caip2: string
  lockId: string
  /** The user's own lock, for a wallet that lost its record of the swap. */
  terms?: {
    hashLockHex: string
    amountAtoms: string
    recipientPubkeyHex: string
    refundTimeUnix: number
    /** Omitted for the wallet's own account key. */
    senderPubkeyHex?: string
  }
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
const SWAP_ID_RE = /^[A-Za-z0-9_-]{1,128}$/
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
 * Verifies that `preimageHex` is exactly {@link HTLC_PREIMAGE_BYTES} bytes
 * (64 hex characters) and that its single SHA-256 digest equals the 32-byte
 * `hashLockHex` (`H = SHA256(S)`). Any other length is refused.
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

// ---------------------------------------------------------------------------
// The HTLC rule (one place for every chain)
//
// SHA-256 over a preimage of exactly 32 bytes; refund by Unix time; a minimum
// timelock margin; a confirmation depth per chain for a counterparty lock; and
// one deadline per swap step computed from the two timeouts and the depth
// table. The std HTLC, Vase's HTLC and Rapture's eCash HTLC are tested against
// the vectors in `vectors/htlc.json` (exported as
// `@givelotus/browser-connect/vectors/htlc.json`).
// ---------------------------------------------------------------------------

/** The hash lock is single SHA-256 on every chain. */
export const HTLC_HASH_ALGORITHM = 'sha256' as const

/** A preimage is exactly 32 bytes on every chain, enforced in script. */
export const HTLC_PREIMAGE_BYTES = 32

/** How long a chain takes to bury a lock, and how far its lock clock trails the wall clock. */
export interface HtlcChainDepth {
  /** Confirmations a counterparty lock (or a claim) needs before it counts. */
  readonly confirmations: number
  /** Target block interval in seconds. */
  readonly blockIntervalSeconds: number
  /**
   * How far the clock a time lock is checked against trails the wall clock:
   * median time past on UTXO chains (about six blocks), the block timestamp on
   * EVM and Solana.
   */
  readonly lockClockLagSeconds: number
}

/**
 * Confirmation depth per chain for a counterparty lock. A lock seen only in
 * the mempool never counts. On Lotus a lock in a finalized block
 * (`TX_FINALIZED`) also meets the depth.
 */
export const HTLC_CHAIN_DEPTHS: Readonly<Record<CrossChainNetwork, HtlcChainDepth>> = Object.freeze({
  lotus: Object.freeze({ confirmations: 6, blockIntervalSeconds: 120, lockClockLagSeconds: 720 }),
  bitcoin: Object.freeze({ confirmations: 6, blockIntervalSeconds: 600, lockClockLagSeconds: 3_600 }),
  bitcoincash: Object.freeze({ confirmations: 6, blockIntervalSeconds: 600, lockClockLagSeconds: 3_600 }),
  ecash: Object.freeze({ confirmations: 6, blockIntervalSeconds: 600, lockClockLagSeconds: 3_600 }),
  dogecoin: Object.freeze({ confirmations: 40, blockIntervalSeconds: 60, lockClockLagSeconds: 360 }),
  evm: Object.freeze({ confirmations: 64, blockIntervalSeconds: 12, lockClockLagSeconds: 12 }),
  solana: Object.freeze({ confirmations: 32, blockIntervalSeconds: 1, lockClockLagSeconds: 1 }),
})

function chainDepth(chain: CrossChainNetwork): HtlcChainDepth {
  if (!(CROSS_CHAIN_NETWORKS as readonly string[]).includes(chain)) {
    throw new LotusConnectCrossChainError(
      'INVALID_TERMS',
      `Unsupported cross-chain network: ${String(chain)}`,
    )
  }
  return HTLC_CHAIN_DEPTHS[chain]
}

/**
 * Whether a counterparty lock (or a claim) has reached the chain's required
 * depth. `finalized` is the node's finality flag; only Lotus honours it.
 */
export function meetsHtlcConfirmationDepth(
  chain: CrossChainNetwork,
  confirmations: number,
  options: { finalized?: boolean } = {},
): boolean {
  const depth = chainDepth(chain)
  if (chain === 'lotus' && options.finalized === true) return true
  return Number.isSafeInteger(confirmations) && confirmations >= depth.confirmations
}

/** Seconds a chain needs to include a transaction and bury it to its depth. */
function secondsToDepth(depth: HtlcChainDepth): number {
  return (depth.confirmations + 1) * depth.blockIntervalSeconds
}

/**
 * One swap step's window, compared with `chain`'s lock clock (median time
 * past on UTXO chains, which runs behind the wall clock). The step is open
 * while `opensAt <= clock < closesAt`; a missing bound is unbounded.
 */
export interface SwapStepWindow {
  readonly chain: CrossChainNetwork
  readonly opensAt?: number
  readonly closesAt?: number
}

/**
 * The deadline of every step of a two-chain HTLC swap. The initiator holds the
 * secret and locks on `initiatorChain` until `T_A`; the responder locks on
 * `responderChain` until `T_B`, with `T_A - T_B >= requiredMarginSeconds`.
 */
export interface SwapDeadlines {
  readonly initiatorChain: CrossChainNetwork
  readonly responderChain: CrossChainNetwork
  /** `w_claim`: time the initiator's claim needs to reach depth on the responder's chain. */
  readonly claimWindowSeconds: number
  /** `w_lock`: `w_claim` plus the time the responder's lock needs to reach depth. */
  readonly lockWindowSeconds: number
  /** The margin this pair of chains needs: at least {@link MIN_SWAP_TIMELOCK_MARGIN_SECONDS}. */
  readonly requiredMarginSeconds: number
  /** The responder locks only if the initiator's lock reached depth before `T_B - w_lock`. */
  readonly responderLock: SwapStepWindow
  /** The initiator claims only before `T_B - w_claim`. */
  readonly initiatorClaim: SwapStepWindow
  /** The responder's wallet refunds as soon as `T_B` passes unclaimed. */
  readonly responderRefund: SwapStepWindow
  /** The responder claims with the revealed preimage before `T_A` less its own depth time. */
  readonly responderClaim: SwapStepWindow
  /** The initiator refunds once `T_A` passes unclaimed. */
  readonly initiatorRefund: SwapStepWindow
}

/**
 * Turns the two timeouts and the depth table into one deadline per swap step.
 * Throws `UNSAFE_TIMELOCK` when the timeouts are not Unix times or their
 * margin is below what the pair of chains needs.
 */
export function computeSwapDeadlines(params: {
  initiatorChain: CrossChainNetwork
  responderChain: CrossChainNetwork
  initiatorRefundTimeUnix: number
  responderRefundTimeUnix: number
}): SwapDeadlines {
  const { initiatorChain, responderChain } = params
  const a = chainDepth(initiatorChain)
  const b = chainDepth(responderChain)
  const claimWindowSeconds = secondsToDepth(b)
  const lockWindowSeconds = claimWindowSeconds + secondsToDepth(b)
  const responderClaimWindow = secondsToDepth(a)
  // The responder claims on A after the initiator claimed on B, whose clock
  // may run ahead of A's by the difference of their lags.
  const requiredMarginSeconds = Math.max(
    MIN_SWAP_TIMELOCK_MARGIN_SECONDS,
    responderClaimWindow + Math.max(0, b.lockClockLagSeconds - a.lockClockLagSeconds),
  )
  const tA = params.initiatorRefundTimeUnix
  const tB = params.responderRefundTimeUnix
  assertSafeSwapTimelocks(tA, tB, { minMarginSeconds: requiredMarginSeconds })
  return Object.freeze({
    initiatorChain,
    responderChain,
    claimWindowSeconds,
    lockWindowSeconds,
    requiredMarginSeconds,
    responderLock: Object.freeze({ chain: responderChain, closesAt: tB - lockWindowSeconds }),
    initiatorClaim: Object.freeze({ chain: responderChain, closesAt: tB - claimWindowSeconds }),
    responderRefund: Object.freeze({ chain: responderChain, opensAt: tB }),
    responderClaim: Object.freeze({ chain: initiatorChain, closesAt: tA - responderClaimWindow }),
    initiatorRefund: Object.freeze({ chain: initiatorChain, opensAt: tA }),
  })
}

/** Whether a step is open at `lockClockUnix`, the step chain's median time past. */
export function isSwapStepOpen(step: SwapStepWindow, lockClockUnix: number): boolean {
  if (!Number.isFinite(lockClockUnix)) return false
  if (step.opensAt !== undefined && lockClockUnix < step.opensAt) return false
  if (step.closesAt !== undefined && lockClockUnix >= step.closesAt) return false
  return true
}

/** Bitcoin-family chains whose HTLC is the script of {@link buildBitcoinFamilyHtlcScript}. */
export const BITCOIN_FAMILY_HTLC_CHAINS = Object.freeze([
  'bitcoin',
  'bitcoincash',
  'ecash',
  'dogecoin',
] as const)

export type BitcoinFamilyHtlcChain = (typeof BITCOIN_FAMILY_HTLC_CHAINS)[number]

const OP_IF = 0x63
const OP_ELSE = 0x67
const OP_ENDIF = 0x68
const OP_DROP = 0x75
const OP_EQUALVERIFY = 0x88
const OP_SIZE = 0x82
const OP_SHA256 = 0xa8
const OP_CHECKSIG = 0xac
const OP_CHECKLOCKTIMEVERIFY = 0xb1

/** Minimal CScriptNum encoding of a non-negative integer. */
function encodeScriptNum(value: number): Uint8Array {
  const out: number[] = []
  let v = value
  while (v > 0) {
    out.push(v & 0xff)
    v = Math.floor(v / 256)
  }
  if (out.length > 0 && (out[out.length - 1]! & 0x80) !== 0) out.push(0)
  return Uint8Array.from(out)
}

/** A direct push of 1..75 bytes, the only size this script needs. */
function pushBytes(bytes: Uint8Array): number[] {
  return [bytes.length, ...bytes]
}

/**
 * Builds the HTLC script for Bitcoin-family chains (the P2WSH witness script
 * on Bitcoin, the P2SH redeem script elsewhere):
 *
 * ```
 * OP_IF
 *   OP_SIZE 32 OP_EQUALVERIFY OP_SHA256 <H> OP_EQUALVERIFY <recipient_pk> OP_CHECKSIG
 * OP_ELSE
 *   <refund_time> OP_CHECKLOCKTIMEVERIFY OP_DROP <sender_pk> OP_CHECKSIG
 * OP_ENDIF
 * ```
 *
 * `OP_SIZE 32 OP_EQUALVERIFY` refuses a preimage of any other length, so a
 * secret that would open a lock on a chain without the check cannot open this
 * one. The refund time is a Unix time (`>= 500_000_000`).
 */
export function buildBitcoinFamilyHtlcScript(params: {
  hashLockHex: string
  recipientPubkeyHex: string
  senderPubkeyHex: string
  refundTimeUnix: number
}): Uint8Array {
  const hash = normalizeHex(String(params.hashLockHex ?? '').trim())
  if (!HEX_64_RE.test(hash)) {
    throw new LotusConnectCrossChainError(
      'INVALID_HASH_LOCK',
      'hashLockHex must be a 32-byte (64 hex character) SHA-256 hash',
    )
  }
  const recipient = normalizeHex(String(params.recipientPubkeyHex ?? '').trim())
  const sender = normalizeHex(String(params.senderPubkeyHex ?? '').trim())
  if (!COMPRESSED_PUBKEY_HEX_RE.test(recipient) || !COMPRESSED_PUBKEY_HEX_RE.test(sender)) {
    throw new LotusConnectCrossChainError(
      'INVALID_TERMS',
      'recipientPubkeyHex and senderPubkeyHex must be 33-byte compressed secp256k1 keys',
    )
  }
  const refund = params.refundTimeUnix
  if (
    typeof refund !== 'number' ||
    !Number.isSafeInteger(refund) ||
    refund < MIN_CLTV_TIMESTAMP_UNIX ||
    refund > 0xffffffff
  ) {
    throw new LotusConnectCrossChainError(
      'INVALID_TERMS',
      `refundTimeUnix must be a Unix time in [${MIN_CLTV_TIMESTAMP_UNIX}, 4294967295]`,
    )
  }
  return Uint8Array.from([
    OP_IF,
    OP_SIZE,
    ...pushBytes(encodeScriptNum(HTLC_PREIMAGE_BYTES)),
    OP_EQUALVERIFY,
    OP_SHA256,
    ...pushBytes(hexToBytes(hash)),
    OP_EQUALVERIFY,
    ...pushBytes(hexToBytes(recipient)),
    OP_CHECKSIG,
    OP_ELSE,
    ...pushBytes(encodeScriptNum(refund)),
    OP_CHECKLOCKTIMEVERIFY,
    OP_DROP,
    ...pushBytes(hexToBytes(sender)),
    OP_CHECKSIG,
    OP_ENDIF,
  ])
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
 * Asks the wallet to start a swap (`lotus_htlcPrepareSecret`): it chooses a
 * fresh swap id, generates and keeps a 32-byte preimage `S`, and returns the
 * id and `H = SHA256(S)`. A response that carries a preimage is refused, so
 * the page never holds one.
 */
export async function htlcPrepareSecret(
  target: CrossChainRpcTarget,
  params: HtlcPrepareSecretParams = {},
  options: CrossChainRpcOptions = {},
): Promise<HtlcSecretPreparation> {
  const method = CROSS_CHAIN_RPC_METHODS.HTLC_PREPARE_SECRET
  if (params.chain !== undefined && !(CROSS_CHAIN_NETWORKS as readonly string[]).includes(params.chain)) {
    throw new LotusConnectCrossChainError(
      'INVALID_TERMS',
      `Unsupported cross-chain network: ${String(params.chain)}`,
      { method },
    )
  }
  // Only the known field goes on the wire: a page cannot smuggle a swap id or
  // a request for the preimage through this call.
  const wireParams: HtlcPrepareSecretParams = params.chain !== undefined ? { chain: params.chain } : {}
  const result = await sendCrossChainRpc<
    typeof method,
    HtlcPrepareSecretParams,
    Record<string, unknown>
  >(target, method, wireParams, options, params.chain)

  if ('preimageHex' in result || 'preimage' in result) {
    throw new LotusConnectCrossChainError(
      'INVALID_RESPONSE',
      'lotus_htlcPrepareSecret response must not carry the preimage; the wallet keeps it',
      { method },
    )
  }
  const swapId = result.swapId
  if (typeof swapId !== 'string' || !SWAP_ID_RE.test(swapId)) {
    throw new LotusConnectCrossChainError(
      'INVALID_RESPONSE',
      'lotus_htlcPrepareSecret response missing a wallet-chosen swapId (1..128 characters of [A-Za-z0-9_-])',
      { method },
    )
  }
  const hashLockHex =
    typeof result.hashLockHex === 'string' ? normalizeHex(result.hashLockHex) : ''
  if (!HEX_64_RE.test(hashLockHex)) {
    throw new LotusConnectCrossChainError(
      'INVALID_RESPONSE',
      'lotus_htlcPrepareSecret response missing valid 32-byte hashLockHex',
      { method },
    )
  }
  return { swapId, hashLockHex, algorithm: 'sha256' }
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
 * Instructs the wallet to claim an open HTLC (`lotus_htlcClaim`). The
 * initiator omits `preimageHex` and its wallet uses the preimage it kept. A
 * supplied preimage (the responder's, read from chain) must be 32 bytes with
 * `SHA256(preimage) === hashLockHex`, checked here before the request is sent.
 */
export async function htlcClaim(
  target: CrossChainRpcTarget,
  params: HtlcClaimParams,
  options: CrossChainRpcOptions = {},
): Promise<HtlcClaimReceipt> {
  const hashLockHex = normalizeHex(String(params.hashLockHex ?? '').trim())
  if (!HEX_64_RE.test(hashLockHex)) {
    throw new LotusConnectCrossChainError(
      'INVALID_HASH_LOCK',
      'hashLockHex must be a 32-byte (64 hex character) SHA-256 hash',
      { method: CROSS_CHAIN_RPC_METHODS.HTLC_CLAIM, chain: params.chain },
    )
  }
  if (params.preimageHex !== undefined) {
    const valid = await verifyHtlcPreimage(params.preimageHex, hashLockHex)
    if (!valid) {
      throw new LotusConnectCrossChainError(
        'INVALID_PREIMAGE',
        'Preimage must be 32 bytes whose SHA-256 is hashLockHex',
        { method: CROSS_CHAIN_RPC_METHODS.HTLC_CLAIM, chain: params.chain },
      )
    }
  }

  const { preimageHex, ...rest } = params
  const normalizedParams: HtlcClaimParams = {
    ...rest,
    ...(preimageHex !== undefined ? { preimageHex: normalizeHex(preimageHex.trim()) } : {}),
    hashLockHex,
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
    spendConfirmed: result.spendConfirmed === true,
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
