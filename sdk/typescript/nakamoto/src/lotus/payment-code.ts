// Experimental Lotus payment-code address and notification protocol.
// Type 2 is an address-level descriptor; it is never a spend destination.

import { concatBytes, reverseBytes } from '../bytes.js'
import type { LotusRpcGenesisByteOrder } from '../chain/lotus-signing.generated.js'
import type { LotusChainDescriptor } from '../chain/types.js'
import { ecdh, tweakAddPrivateKey, tweakAddPublicKey } from '../curve.js'
import { privateKeyFromSecretBytes, publicFromPrivate } from '../keys.js'
import type { PrivateKey } from '../constructors.js'
import { deriveHdPath, hdPrivateFromSeed } from '../hd.js'
import { blake3Hash } from './hash.js'
import { decodeLotusAddress, encodeLotusAddress } from './address.js'
import {
  normalizeLotusCoinStatus,
  spendableLotusBranchItems,
  type LotusCoinStatus,
} from './branch-coins.js'
import { lotusBranchLeaf } from './hash.js'
import { lotusKeyhash, lotusKeyhashProgram } from './template.js'
import { lotusMoneyRange, type LotusOutput } from './transaction.js'

const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n

export interface LotusPaymentCode {
  readonly scanPublicKey: Uint8Array
  readonly spendPublicKey: Uint8Array
}

export interface LotusPaymentCodeKeys {
  readonly code: LotusPaymentCode
  /** Even-Y normalized BIP32 children. Keep these only in the encrypted wallet. */
  readonly scanSecret: Uint8Array
  readonly spendSecret: Uint8Array
}

export const LOTUS_PAYMENT_CODE_ROOT_PATH = "m/44'/10605'/0'/2'"

export interface LotusPaymentCodeNetworkBinding {
  readonly chainId: string
  readonly genesis: string
  /** Standalone hash order used by Chronik Proto3 JSON (`Accept: application/json`). Defaults to `'reverse-native'`. */
  readonly rpcGenesisByteOrder?: LotusRpcGenesisByteOrder
}

export interface PaymentCodeFetchResponse {
  readonly ok: boolean
  readonly status: number
  json(): Promise<unknown>
}

export interface LotusPaymentCodeRecoveryTarget {
  readonly ephemeralPublicKey: Uint8Array
  readonly destinationKey: Uint8Array
  readonly destinationRoot: Uint8Array
  readonly destinationAddress: string
}

export interface LotusPaymentCodeDiscoveredTarget
  extends LotusPaymentCodeRecoveryTarget {
  /** Burn outpoint that carried this target's ephemeral notification. */
  readonly notificationOutpoint: string
}

export interface LotusPaymentCodeOutputs {
  /** Zero-value, unspendable burn used only to discover the payment. */
  readonly notification: LotusOutput
  /** Ordinary type-1 keyhash output spendable by the payment-code recipient. */
  readonly payment: LotusOutput
  readonly destinationAddress: string
}

export interface LotusPaymentCodeRecoveryOptions {
  /** Previously recognized burn outpoints from the same wallet and code. */
  readonly knownNotificationOutpoints?: readonly string[]
  /** Override the Chronik Proto3 JSON standalone hash order (defaults to `binding.rpcGenesisByteOrder ?? 'reverse-native'`). */
  readonly rpcGenesisByteOrder?: LotusRpcGenesisByteOrder
}

export type PaymentCodeFetch = (
  input: string,
  init?: {
    method?: string
    headers?: Record<string, string>
    body?: string
  },
) => Promise<PaymentCodeFetchResponse>

function ascii(text: string): Uint8Array {
  return Uint8Array.from(text, char => char.charCodeAt(0))
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

function fromHex(text: string): Uint8Array {
  if (!/^(?:[0-9a-f]{2})+$/.test(text)) throw new TypeError('invalid hex')
  return Uint8Array.from(text.match(/../g) ?? [], b => Number.parseInt(b, 16))
}

function bytes32(value: bigint): Uint8Array {
  const result = new Uint8Array(32)
  for (let i = 31; i >= 0; i -= 1) {
    result[i] = Number(value & 255n)
    value >>= 8n
  }
  return result
}

function assertBytes32(bytes: Uint8Array, label: string): void {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 32)
    throw new RangeError(`${label} must be 32 bytes`)
}

function wipeHdKey(hd: {
  readonly privateKey: { readonly bytes: Uint8Array }
  readonly chainCode: Uint8Array
}): void {
  hd.privateKey.bytes.fill(0)
  hd.chainCode.fill(0)
}

/** Type-2 address payload: scan x-only key || spend x-only key (64 bytes). */
export function encodeLotusPaymentCodeAddress(
  chain: LotusChainDescriptor,
  code: LotusPaymentCode,
): string {
  assertBytes32(code.scanPublicKey, 'scanPublicKey')
  assertBytes32(code.spendPublicKey, 'spendPublicKey')
  const payload = new Uint8Array(64)
  payload.set(code.scanPublicKey)
  payload.set(code.spendPublicKey, 32)
  return encodeLotusAddress(chain, 2, payload)
}

export function decodeLotusPaymentCodeAddress(
  chain: LotusChainDescriptor,
  address: string,
): LotusPaymentCode {
  const decoded = decodeLotusAddress(chain, address)
  if (!decoded.ok || decoded.value.type !== 2)
    throw new TypeError('invalid Lotus payment-code address')
  return {
    scanPublicKey: decoded.value.scanPublicKey,
    spendPublicKey: decoded.value.spendPublicKey,
  }
}

function chainContext(
  chain: LotusChainDescriptor,
  binding: LotusPaymentCodeNetworkBinding,
): Uint8Array {
  if (
    binding.chainId !== chain.chainId ||
    binding.genesis !== chain.genesisHash ||
    !/^[0-9a-f]{64}$/.test(binding.genesis)
  )
    throw new TypeError(
      'payment-code network binding does not match the chain descriptor',
    )
  const id = fromHex(chain.chainId)
  return concatBytes([
    ascii('Lotus/payment-code/network/1\0'),
    id,
    fromHex(binding.genesis),
  ])
}

function evenScalar(secret: Uint8Array): Uint8Array {
  assertBytes32(secret, 'secret')
  const key = privateKeyFromSecretBytes(secret, true)
  if (!key.ok) throw new RangeError('invalid secp256k1 secret')
  try {
    const pub = publicFromPrivate(key.value)
    if (!pub.ok) throw new RangeError('invalid public key')
    if (pub.value.compressed[0] === 2) return Uint8Array.from(secret)
    let n = N - BigInt(`0x${hex(secret)}`)
    const out = new Uint8Array(32)
    for (let i = 31; i >= 0; i -= 1) {
      out[i] = Number(n & 255n)
      n >>= 8n
    }
    return out
  } finally {
    key.value.bytes.fill(0)
  }
}

function publicX(secret: Uint8Array): Uint8Array {
  const normalized = evenScalar(secret)
  const key = privateKeyFromSecretBytes(normalized, true)
  normalized.fill(0)
  if (!key.ok) throw new RangeError('invalid secret')
  const pub = publicFromPrivate(key.value)
  key.value.bytes.fill(0)
  if (!pub.ok) throw new RangeError('invalid public key')
  return Uint8Array.from(pub.value.xOnly)
}

function sharedPoint(secret: Uint8Array, publicXOnly: Uint8Array): Uint8Array {
  assertBytes32(publicXOnly, 'publicXOnly')
  const normalized = evenScalar(secret)
  const key = privateKeyFromSecretBytes(normalized, true)
  normalized.fill(0)
  if (!key.ok) throw new RangeError('invalid secret')
  const point = ecdh(key.value, concatBytes([Uint8Array.of(2), publicXOnly]))
  key.value.bytes.fill(0)
  if (!point.ok) throw new RangeError('ECDH failed')
  return point.value.point
}

function tweak(
  chain: LotusChainDescriptor,
  binding: LotusPaymentCodeNetworkBinding,
  shared: Uint8Array,
): Uint8Array {
  const context = chainContext(chain, binding)
  for (let counter = 0; counter <= 0xffffffff; counter += 1) {
    const digest = blake3Hash(
      concatBytes([
        ascii('Lotus/payment-code/tweak/1\0'),
        context,
        shared,
        Uint8Array.of(
          (counter >>> 24) & 255,
          (counter >>> 16) & 255,
          (counter >>> 8) & 255,
          counter & 255,
        ),
      ]),
    )
    const scalar = BigInt(`0x${hex(digest)}`) % N
    if (scalar !== 0n) return bytes32(scalar)
  }
  throw new Error('could not derive a nonzero payment-code tweak')
}

export function lotusPaymentCodePublicKeys(
  scanSecret: Uint8Array,
  spendSecret: Uint8Array,
): LotusPaymentCode {
  return {
    scanPublicKey: publicX(scanSecret),
    spendPublicKey: publicX(spendSecret),
  }
}

/** Derive both payment-code keys from the wallet's recovery seed using BIP32. */
export function deriveLotusPaymentCodeKeys(
  seed: Uint8Array,
  account = 0,
): LotusPaymentCodeKeys {
  if (!Number.isSafeInteger(account) || account < 0 || account > 0x7fffffff)
    throw new RangeError(
      'payment-code account must be a nonnegative BIP32 index',
    )
  const master = hdPrivateFromSeed(seed)
  if (!master.ok)
    throw new RangeError(`could not derive BIP32 master: ${master.error.code}`)
  try {
    const accountPath = `m/44'/10605'/${account}'/2'`
    const paymentRoot = deriveHdPath(master.value, accountPath)
    if (!paymentRoot.ok)
      throw new RangeError(
        `could not derive payment-code root: ${paymentRoot.error.code}`,
      )
    try {
      const scan = deriveHdPath(paymentRoot.value, "m/0'")
      if (!scan.ok)
        throw new RangeError(
          `could not derive payment-code scan key: ${scan.error.code}`,
        )
      try {
        const spend = deriveHdPath(paymentRoot.value, "m/1'")
        if (!spend.ok)
          throw new RangeError(
            `could not derive payment-code spend key: ${spend.error.code}`,
          )
        try {
          const scanSecret = evenScalar(scan.value.privateKey.bytes)
          const spendSecret = evenScalar(spend.value.privateKey.bytes)
          return {
            code: lotusPaymentCodePublicKeys(scanSecret, spendSecret),
            scanSecret,
            spendSecret,
          }
        } finally {
          wipeHdKey(spend.value)
        }
      } finally {
        wipeHdKey(scan.value)
      }
    } finally {
      wipeHdKey(paymentRoot.value)
    }
  } finally {
    wipeHdKey(master.value)
  }
}

export function lotusPaymentCodeNotificationTag(
  chain: LotusChainDescriptor,
  binding: LotusPaymentCodeNetworkBinding,
): Uint8Array {
  return blake3Hash(
    concatBytes([
      ascii('Lotus/payment-code/notify/1\0'),
      chainContext(chain, binding),
    ]),
  )
}

/** Recognition tag is keyed by ECDH and changes with each fresh ephemeral key. */
export function lotusPaymentCodeRecognitionTag(
  chain: LotusChainDescriptor,
  binding: LotusPaymentCodeNetworkBinding,
  shared: Uint8Array,
): Uint8Array {
  if (shared.length !== 33)
    throw new RangeError('shared point must be compressed')
  return blake3Hash(
    concatBytes([
      ascii('Lotus/payment-code/recognize/1\0'),
      chainContext(chain, binding),
      shared,
    ]),
  )
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false
  let diff = 0
  for (let i = 0; i < left.length; i += 1)
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0)
  return diff === 0
}

/** The sender uses a fresh scalar for every notification/payment. */
export function createLotusPaymentCodePayment(
  chain: LotusChainDescriptor,
  binding: LotusPaymentCodeNetworkBinding,
  code: LotusPaymentCode,
  ephemeralSecret: Uint8Array,
): {
  notificationBranches: readonly Uint8Array[]
  destinationKey: Uint8Array
  destinationRoot: Uint8Array
  destinationAddress: string
} {
  assertBytes32(code.scanPublicKey, 'scanPublicKey')
  assertBytes32(code.spendPublicKey, 'spendPublicKey')
  const ephemeral = evenScalar(ephemeralSecret)
  const eKey = privateKeyFromSecretBytes(ephemeral, true)
  ephemeral.fill(0)
  if (!eKey.ok) throw new RangeError('invalid ephemeral secret')
  try {
    const ePub = publicFromPrivate(eKey.value)
    if (!ePub.ok) throw new RangeError('invalid ephemeral public key')
    const shared = sharedPoint(eKey.value.bytes, code.scanPublicKey)
    try {
      const tweakBytes = tweak(chain, binding, shared)
      const tweaked = tweakAddPublicKey(code.spendPublicKey, tweakBytes)
      tweakBytes.fill(0)
      if (!tweaked.ok) throw new RangeError('invalid payment tweak')
      const destinationKey = tweaked.value.slice(1)
      const destinationRoot = lotusBranchLeaf(
        chain,
        lotusKeyhashProgram(lotusKeyhash(destinationKey)),
      )
      return {
        notificationBranches: [
          lotusPaymentCodeNotificationTag(chain, binding),
          Uint8Array.from(ePub.value.xOnly),
          lotusPaymentCodeRecognitionTag(chain, binding, shared),
        ],
        destinationKey,
        destinationRoot,
        destinationAddress: encodeLotusAddress(
          chain,
          1,
          lotusKeyhash(destinationKey),
        ),
      }
    } finally {
      shared.fill(0)
    }
  } finally {
    eKey.value.bytes.fill(0)
  }
}

/**
 * Build the two consensus outputs needed for a payment-code transfer.
 * Callers still construct, fee, sign, and broadcast the enclosing transaction.
 * The ephemeral secret must be freshly generated for every call and never reused.
 */
export function createLotusPaymentCodeOutputs(
  chain: LotusChainDescriptor,
  binding: LotusPaymentCodeNetworkBinding,
  code: LotusPaymentCode,
  ephemeralSecret: Uint8Array,
  amount: bigint,
): LotusPaymentCodeOutputs {
  if (!lotusMoneyRange(amount) || amount === 0n)
    throw new RangeError('payment-code amount must be positive and in range')
  const payment = createLotusPaymentCodePayment(
    chain,
    binding,
    code,
    ephemeralSecret,
  )
  return {
    notification: {
      value: 0n,
      burn: true,
      branches: payment.notificationBranches,
      paths: [],
    },
    payment: {
      value: amount,
      branches: [payment.destinationRoot],
      paths: [[0]],
    },
    destinationAddress: payment.destinationAddress,
  }
}

/** The receiver scans the notification marker, then checks each E and derives the same key. */
export function recoverLotusPaymentCodeKey(
  chain: LotusChainDescriptor,
  binding: LotusPaymentCodeNetworkBinding,
  code: LotusPaymentCode,
  scanSecret: Uint8Array,
  spendSecret: Uint8Array,
  ephemeralXOnly: Uint8Array,
): Uint8Array {
  const spendKey = recoverLotusPaymentCodeSpendKey(
    chain,
    binding,
    code,
    scanSecret,
    spendSecret,
    ephemeralXOnly,
  )
  try {
    return publicX(spendKey.bytes)
  } finally {
    spendKey.bytes.fill(0)
  }
}

/** Derive the one-time private signing key; keep it transient and wipe its bytes after use. */
export function recoverLotusPaymentCodeSpendKey(
  chain: LotusChainDescriptor,
  binding: LotusPaymentCodeNetworkBinding,
  code: LotusPaymentCode,
  scanSecret: Uint8Array,
  spendSecret: Uint8Array,
  ephemeralXOnly: Uint8Array,
): PrivateKey {
  assertBytes32(code.scanPublicKey, 'scanPublicKey')
  assertBytes32(code.spendPublicKey, 'spendPublicKey')
  assertBytes32(ephemeralXOnly, 'ephemeralXOnly')
  if (
    !equalBytes(publicX(scanSecret), code.scanPublicKey) ||
    !equalBytes(publicX(spendSecret), code.spendPublicKey)
  )
    throw new TypeError(
      'payment-code private keys do not match the supplied code',
    )
  const shared = sharedPoint(scanSecret, ephemeralXOnly)
  try {
    const spendBytes = evenScalar(spendSecret)
    const spend = privateKeyFromSecretBytes(spendBytes, true)
    spendBytes.fill(0)
    if (!spend.ok) throw new RangeError('invalid spend secret')
    const tweakBytes = tweak(chain, binding, shared)
    const tweaked = tweakAddPrivateKey(spend.value, tweakBytes)
    tweakBytes.fill(0)
    spend.value.bytes.fill(0)
    if (!tweaked.ok) throw new RangeError('invalid private payment tweak')
    const normalizedBytes = evenScalar(tweaked.value.bytes)
    tweaked.value.bytes.fill(0)
    const normalized = privateKeyFromSecretBytes(normalizedBytes, true)
    normalizedBytes.fill(0)
    if (!normalized.ok) throw new RangeError('invalid normalized spend key')
    const actual = publicX(normalized.value.bytes)
    const expectedTweak = tweak(chain, binding, shared)
    const expected = tweakAddPublicKey(code.spendPublicKey, expectedTweak)
    expectedTweak.fill(0)
    if (!expected.ok || hex(expected.value.slice(1)) !== hex(actual)) {
      normalized.value.bytes.fill(0)
      throw new Error('recovered payment-code spend key mismatch')
    }
    return normalized.value
  } finally {
    shared.fill(0)
  }
}

export function recoverLotusPaymentCodeTarget(
  chain: LotusChainDescriptor,
  binding: LotusPaymentCodeNetworkBinding,
  code: LotusPaymentCode,
  scanSecret: Uint8Array,
  spendSecret: Uint8Array,
  ephemeralPublicKey: Uint8Array,
): LotusPaymentCodeRecoveryTarget {
  assertBytes32(code.scanPublicKey, 'scanPublicKey')
  assertBytes32(code.spendPublicKey, 'spendPublicKey')
  assertBytes32(ephemeralPublicKey, 'ephemeralPublicKey')
  if (
    !equalBytes(publicX(scanSecret), code.scanPublicKey) ||
    !equalBytes(publicX(spendSecret), code.spendPublicKey)
  )
    throw new TypeError(
      'payment-code private keys do not match the supplied code',
    )
  const destinationKey = recoverLotusPaymentCodeKey(
    chain,
    binding,
    code,
    scanSecret,
    spendSecret,
    ephemeralPublicKey,
  )
  const destinationRoot = lotusBranchLeaf(
    chain,
    lotusKeyhashProgram(lotusKeyhash(destinationKey)),
  )
  return {
    ephemeralPublicKey: Uint8Array.from(ephemeralPublicKey),
    destinationKey,
    destinationRoot,
    destinationAddress: encodeLotusAddress(
      chain,
      1,
      lotusKeyhash(destinationKey),
    ),
  }
}

interface BranchHistoryResult {
  readonly items: readonly BranchHistoryItem[]
  readonly unconfirmedItems: readonly BranchHistoryItem[]
  readonly snapshotToken: string
}

type BranchHistoryItem = Record<string, unknown> & {
  readonly record?: Record<string, unknown> & {
    readonly tx_status?: LotusCoinStatus
  }
}

const DEFAULT_PAYMENT_CODE_HASH_ORDER: LotusRpcGenesisByteOrder =
  'reverse-native'

function resolveHashOrder(
  binding: LotusPaymentCodeNetworkBinding,
  options?: { readonly rpcGenesisByteOrder?: LotusRpcGenesisByteOrder },
): LotusRpcGenesisByteOrder {
  return (
    options?.rpcGenesisByteOrder ??
    binding.rpcGenesisByteOrder ??
    DEFAULT_PAYMENT_CODE_HASH_ORDER
  )
}

function decodeHash32Hex(
  value: unknown,
  hashOrder: LotusRpcGenesisByteOrder,
): string | null {
  const raw = decodeBytes32Hex(value)
  if (raw === null) return null
  return hashOrder === 'reverse-native' ? hex(reverseBytes(fromHex(raw))) : raw
}

function encodeHash32Base64(
  digestHex: string,
  hashOrder: LotusRpcGenesisByteOrder,
): string {
  const raw = fromHex(digestHex)
  return bytesToBase64(hashOrder === 'reverse-native' ? reverseBytes(raw) : raw)
}

function normalizeLocationHashes(
  value: unknown,
  hashOrder: LotusRpcGenesisByteOrder,
): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const loc = value as Record<string, unknown>
  const out: Record<string, unknown> = { ...loc }
  for (const field of ['block_id', 'txid', 'txhash'] as const) {
    if (field in out) {
      const normalized = decodeHash32Hex(out[field], hashOrder)
      if (normalized !== null) out[field] = normalized
    }
  }
  return out
}

function normalizeRecordHashes(
  record: Record<string, unknown>,
  hashOrder: LotusRpcGenesisByteOrder,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...record }
  for (const field of ['txid', 'token_id', 'state_root'] as const) {
    if (field in out) {
      const normalized = decodeHash32Hex(out[field], hashOrder)
      if (normalized !== null) out[field] = normalized
    }
  }
  if (Array.isArray(out.branches)) {
    out.branches = out.branches.map(
      branch => decodeHash32Hex(branch, hashOrder) ?? branch,
    )
  }
  if (out.creation && typeof out.creation === 'object') {
    out.creation = normalizeLocationHashes(out.creation, hashOrder)
  }
  if (out.spend && typeof out.spend === 'object' && !Array.isArray(out.spend)) {
    const spend = out.spend as Record<string, unknown>
    out.spend =
      spend.transaction && typeof spend.transaction === 'object'
        ? {
            ...spend,
            transaction: normalizeLocationHashes(spend.transaction, hashOrder),
          }
        : spend
  }
  if (
    out.unconfirmed_spend &&
    typeof out.unconfirmed_spend === 'object' &&
    !Array.isArray(out.unconfirmed_spend)
  ) {
    const spend = out.unconfirmed_spend as Record<string, unknown>
    const txid = decodeHash32Hex(spend.txid, hashOrder)
    if (txid !== null) out.unconfirmed_spend = { ...spend, txid }
  }
  return out
}

function branchHistoryItem(
  item: BranchHistoryItem,
  absent: LotusCoinStatus,
  hashOrder: LotusRpcGenesisByteOrder,
): BranchHistoryItem {
  if (!item.record) return item
  const txStatus = normalizeLotusCoinStatus(item.record.tx_status, absent)
  if ((txStatus === 'confirmed') !== (absent === 'confirmed'))
    throw new Error(
      'Chronik returned a transaction in the wrong branch-history list',
    )
  return {
    ...item,
    record: {
      ...normalizeRecordHashes(item.record, hashOrder),
      tx_status: txStatus,
    },
  }
}

const B64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function bytesToBase64(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!
    const hasB = i + 1 < bytes.length
    const hasC = i + 2 < bytes.length
    const b = hasB ? bytes[i + 1]! : 0
    const c = hasC ? bytes[i + 2]! : 0
    const triple = (a << 16) | (b << 8) | c
    out += B64_ALPHABET[(triple >>> 18) & 63]
    out += B64_ALPHABET[(triple >>> 12) & 63]
    out += hasB ? B64_ALPHABET[(triple >>> 6) & 63] : '='
    out += hasC ? B64_ALPHABET[triple & 63] : '='
  }
  return out
}

function base64ToBytes(text: string): Uint8Array | null {
  if (text.length === 0 || text.length % 4 !== 0) return null
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return null
  const pad = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0
  const out = new Uint8Array((text.length / 4) * 3 - pad)
  let offset = 0
  for (let i = 0; i < text.length; i += 4) {
    const v0 = B64_ALPHABET.indexOf(text[i]!)
    const v1 = B64_ALPHABET.indexOf(text[i + 1]!)
    const v2 = text[i + 2] === '=' ? 0 : B64_ALPHABET.indexOf(text[i + 2]!)
    const v3 = text[i + 3] === '=' ? 0 : B64_ALPHABET.indexOf(text[i + 3]!)
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) return null
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3
    if (offset < out.length) out[offset++] = (triple >>> 16) & 255
    if (offset < out.length) out[offset++] = (triple >>> 8) & 255
    if (offset < out.length) out[offset++] = triple & 255
  }
  return out
}

function decodeBytes32Hex(value: unknown): string | null {
  if (typeof value !== 'string') return null
  if (/^[0-9a-fA-F]{64}$/.test(value)) return value.toLowerCase()
  const decoded = base64ToBytes(value)
  if (!decoded || decoded.length !== 32) return null
  return hex(decoded)
}

async function verifyChronikBinding(
  apiBase: string,
  chain: LotusChainDescriptor,
  binding: LotusPaymentCodeNetworkBinding,
  fetcher: PaymentCodeFetch,
  hashOrder: LotusRpcGenesisByteOrder,
): Promise<string> {
  chainContext(chain, binding)
  const base = apiBase.replace(/\/+$/, '')
  const statusResponse = await fetcher(`${base}/status`, {
    headers: { accept: 'application/json' },
  })
  if (!statusResponse.ok)
    throw new Error(`Chronik status failed: HTTP ${statusResponse.status}`)
  const status = (await statusResponse.json()) as {
    ready?: boolean
    binding?: { chain_id: string; genesis: string }
    capabilities?: { branches?: boolean; outputs?: boolean }
  }
  if (
    status.ready !== true ||
    status.capabilities?.branches !== true ||
    status.capabilities.outputs !== true ||
    !status.binding ||
    decodeBytes32Hex(status.binding.chain_id) !== binding.chainId ||
    decodeHash32Hex(status.binding.genesis, hashOrder) !== binding.genesis
  )
    throw new Error('Chronik belongs to a different Lotus chain')
  return `${base}/branches/outputs`
}

async function fetchBranchHistory(
  url: string,
  roots: readonly string[],
  fetcher: PaymentCodeFetch,
  hashOrder: LotusRpcGenesisByteOrder,
  snapshotToken?: string,
  includeBurn = true,
): Promise<BranchHistoryResult> {
  let cursor: string | null = null
  const seenCursors = new Set<string>()
  const items: BranchHistoryItem[] = []
  const unconfirmedItems: BranchHistoryItem[] = []
  let pinnedToken = snapshotToken
  do {
    const query = pinnedToken
      ? `?snapshot_token=${encodeURIComponent(pinnedToken)}`
      : ''
    const response = await fetcher(`${url}${query}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'accept': 'application/json',
      },
      body: JSON.stringify({
        any_branch: roots.map(root => encodeHash32Base64(root, hashOrder)),
        page_size: 100,
        include_burn: includeBurn,
        ...(cursor ? { cursor } : {}),
      }),
    })
    if (!response.ok)
      throw new Error(
        `Chronik payment-code scan failed: HTTP ${response.status}`,
      )
    const page = (await response.json()) as {
      snapshot_token?: string
      items?: BranchHistoryItem[]
      unconfirmed_items?: BranchHistoryItem[]
      next_cursor?: string | null
      exhausted?: boolean
    }
    if (pinnedToken !== undefined && page.snapshot_token !== pinnedToken)
      throw new Error('Chronik changed the pinned payment-code scan snapshot')
    if (!Array.isArray(page.items) || typeof page.exhausted !== 'boolean')
      throw new Error('Chronik returned an invalid branch-history page')
    const pending = page.unconfirmed_items ?? []
    if (!Array.isArray(pending) || (cursor && pending.length !== 0))
      throw new Error(
        'Chronik returned an invalid unconfirmed branch-history page',
      )
    if (!pinnedToken) {
      if (
        typeof page.snapshot_token !== 'string' ||
        page.snapshot_token.length === 0
      )
        throw new Error('Chronik omitted the payment-code scan snapshot token')
      pinnedToken = page.snapshot_token
    }
    items.push(
      ...page.items.map(item =>
        branchHistoryItem(item, 'confirmed', hashOrder),
      ),
    )
    unconfirmedItems.push(
      ...pending.map(item => branchHistoryItem(item, 'unconfirmed', hashOrder)),
    )
    const nextCursor =
      typeof page.next_cursor === 'string' && page.next_cursor.length > 0
        ? page.next_cursor
        : null
    cursor = page.exhausted ? null : nextCursor
    if (!page.exhausted && !cursor)
      throw new Error('Chronik page omitted its continuation cursor')
    if (cursor) {
      if (seenCursors.has(cursor))
        throw new Error('Chronik repeated a payment-code scan cursor')
      seenCursors.add(cursor)
    }
  } while (cursor)
  if (!pinnedToken) throw new Error('Chronik scan did not establish a snapshot')
  return { items, unconfirmedItems, snapshotToken: pinnedToken }
}

/** Scan generic notification burns, recognize this code locally, then query matching output branches. */
export async function fetchLotusPaymentCodeRecovery(
  apiBase: string,
  chain: LotusChainDescriptor,
  binding: LotusPaymentCodeNetworkBinding,
  code: LotusPaymentCode,
  scanSecret: Uint8Array,
  spendSecret: Uint8Array,
  fetcher: PaymentCodeFetch,
  options: LotusPaymentCodeRecoveryOptions = {},
): Promise<{
  readonly targets: readonly LotusPaymentCodeDiscoveredTarget[]
  /** Recognized targets in the current mempool view; refresh and discard on each scan. */
  readonly pendingTargets: readonly (LotusPaymentCodeDiscoveredTarget & {
    readonly txStatus: Exclude<LotusCoinStatus, 'confirmed'>
  })[]
  readonly outputs: readonly Record<string, unknown>[]
  readonly spendableOutputs: readonly Record<string, unknown>[]
  /** Complete recognized outpoint set at this snapshot; replace persisted state only on success. */
  readonly activeNotificationOutpoints: readonly string[]
  readonly snapshotToken: string
}> {
  assertBytes32(code.scanPublicKey, 'scanPublicKey')
  assertBytes32(code.spendPublicKey, 'spendPublicKey')
  if (
    !equalBytes(publicX(scanSecret), code.scanPublicKey) ||
    !equalBytes(publicX(spendSecret), code.spendPublicKey)
  )
    throw new TypeError(
      'payment-code private keys do not match the supplied code',
    )
  const hashOrder = resolveHashOrder(binding, options)
  const url = await verifyChronikBinding(
    apiBase,
    chain,
    binding,
    fetcher,
    hashOrder,
  )
  const marker = hex(lotusPaymentCodeNotificationTag(chain, binding))
  const notifications = await fetchBranchHistory(
    url,
    [marker],
    fetcher,
    hashOrder,
  )
  const targets: LotusPaymentCodeDiscoveredTarget[] = []
  const pendingTargets: (LotusPaymentCodeDiscoveredTarget & {
    readonly txStatus: Exclude<LotusCoinStatus, 'confirmed'>
  })[] = []
  const seen = new Set<string>()
  const known = new Set(
    (options.knownNotificationOutpoints ?? []).map(entry =>
      entry.toLowerCase(),
    ),
  )
  const activeNotificationOutpoints = new Set<string>()
  for (const item of [
    ...notifications.items,
    ...notifications.unconfirmedItems,
  ]) {
    const record = item.record
    if (
      !record ||
      record.is_burn !== true ||
      !Array.isArray(record.branches) ||
      record.branches.length !== 3 ||
      decodeBytes32Hex(record.branches[0]) !== marker
    )
      continue
    const ephemeralHex = decodeBytes32Hex(record.branches[1])
    const recognitionHex = decodeBytes32Hex(record.branches[2])
    if (!ephemeralHex || !recognitionHex) continue
    const outpoint = paymentCodeOutpoint(record.txid, record.out_idx)
    if (!outpoint) continue
    const txStatus = record.tx_status ?? 'confirmed'
    if (txStatus === 'confirmed' && known.has(outpoint)) {
      activeNotificationOutpoints.add(outpoint)
      continue
    }
    let ephemeral: Uint8Array
    let recognition: Uint8Array
    try {
      ephemeral = fromHex(ephemeralHex)
      recognition = fromHex(recognitionHex)
    } catch {
      continue
    }
    if (ephemeral.length !== 32 || recognition.length !== 32) continue
    const key = hex(ephemeral)
    let shared: Uint8Array
    try {
      shared = sharedPoint(scanSecret, ephemeral)
    } catch {
      // A malformed/unrelated indexed ephemeral point must not block wallet recovery.
      continue
    }
    let recognized: boolean
    try {
      recognized = equalBytes(
        recognition,
        lotusPaymentCodeRecognitionTag(chain, binding, shared),
      )
    } finally {
      shared.fill(0)
    }
    if (!recognized) continue
    if (!seen.has(key)) {
      const target = recoverLotusPaymentCodeTarget(
        chain,
        binding,
        code,
        scanSecret,
        spendSecret,
        ephemeral,
      )
      seen.add(key)
      const discovered = { ...target, notificationOutpoint: outpoint }
      if (txStatus === 'confirmed') targets.push(discovered)
      else pendingTargets.push({ ...discovered, txStatus })
    }
    if (txStatus === 'confirmed') activeNotificationOutpoints.add(outpoint)
  }
  const confirmedOutputs: BranchHistoryItem[] = []
  const pendingOutputs: BranchHistoryItem[] = []
  const destinationRoots = [
    ...new Set(
      [...targets, ...pendingTargets].map(target =>
        hex(target.destinationRoot),
      ),
    ),
  ]
  for (let offset = 0; offset < destinationRoots.length; offset += 32) {
    const roots = destinationRoots.slice(offset, offset + 32)
    const requested = new Set(roots)
    const history = await fetchBranchHistory(
      url,
      roots,
      fetcher,
      hashOrder,
      notifications.snapshotToken,
      false,
    )
    const matches = (item: BranchHistoryItem): boolean => {
      const record = item.record
      return (
        record?.is_burn !== true &&
        Array.isArray(record?.branches) &&
        record.branches.some(root => {
          const decoded = decodeBytes32Hex(root)
          return decoded !== null && requested.has(decoded)
        })
      )
    }
    confirmedOutputs.push(...history.items.filter(matches))
    pendingOutputs.push(...history.unconfirmedItems.filter(matches))
  }
  return {
    targets,
    pendingTargets,
    outputs: [...confirmedOutputs, ...pendingOutputs],
    spendableOutputs: spendableLotusBranchItems(
      confirmedOutputs,
      pendingOutputs,
      item =>
        item.record && {
          ...item.record,
          txid: decodeBytes32Hex(item.record.txid),
        },
    ),
    activeNotificationOutpoints: [...activeNotificationOutpoints].sort(),
    snapshotToken: notifications.snapshotToken,
  }
}

function paymentCodeOutpoint(txid: unknown, outIndex: unknown): string | null {
  const txidHex = decodeBytes32Hex(txid)
  if (!txidHex) return null
  const index =
    typeof outIndex === 'number'
      ? Number.isSafeInteger(outIndex) &&
        outIndex >= 0 &&
        outIndex <= 0xffffffff
        ? String(outIndex)
        : null
      : typeof outIndex === 'string' && /^(0|[1-9][0-9]*)$/.test(outIndex)
      ? outIndex
      : null
  if (index === null || BigInt(index) > 0xffffffffn) return null
  return `${txidHex}:${index}`
}

/** Hex is kept at the Chronik boundary; this read-only query explicitly includes burns. */
export async function fetchLotusPaymentNotifications(
  apiBase: string,
  chain: LotusChainDescriptor,
  binding: LotusPaymentCodeNetworkBinding,
  fetcher: PaymentCodeFetch,
  options?: { readonly rpcGenesisByteOrder?: LotusRpcGenesisByteOrder },
): Promise<readonly Record<string, unknown>[]> {
  const hashOrder = resolveHashOrder(binding, options)
  const url = await verifyChronikBinding(
    apiBase,
    chain,
    binding,
    fetcher,
    hashOrder,
  )
  const marker = hex(lotusPaymentCodeNotificationTag(chain, binding))
  return (await fetchBranchHistory(url, [marker], fetcher, hashOrder)).items
}
