// Experimental Lotus payment-code address and notification protocol.
// Type 2 is an address-level descriptor; it is never a spend destination.

import { concatBytes } from '../bytes.js'
import type { LotusV2ChainDescriptor } from '../chain/types.js'
import { ecdh, tweakAddPrivateKey, tweakAddPublicKey } from '../curve.js'
import { privateKeyFromSecretBytes, publicFromPrivate } from '../keys.js'
import { deriveHdPath, hdPrivateFromSeed } from '../hd.js'
import { blake3Hash } from './hash.js'
import { decodeLotusV2Address, encodeLotusV2Address } from './address.js'
import { lotusV2BranchLeaf } from './hash.js'
import { lotusV2Keyhash, lotusV2KeyhashProgram } from './template.js'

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

/** Type-2 address payload: scan x-only key || spend x-only key (64 bytes). */
export function encodeLotusPaymentCodeAddress(
  chain: LotusV2ChainDescriptor,
  code: LotusPaymentCode,
): string {
  const payload = new Uint8Array(64)
  payload.set(code.scanPublicKey)
  payload.set(code.spendPublicKey, 32)
  return encodeLotusV2Address(chain, 2, payload)
}

export function decodeLotusPaymentCodeAddress(
  chain: LotusV2ChainDescriptor,
  address: string,
): LotusPaymentCode {
  const decoded = decodeLotusV2Address(chain, address)
  if (!decoded.ok || decoded.value.type !== 2)
    throw new TypeError('invalid Lotus payment-code address')
  return {
    scanPublicKey: decoded.value.scanPublicKey,
    spendPublicKey: decoded.value.spendPublicKey,
  }
}

function chainContext(
  chain: LotusV2ChainDescriptor,
  binding: LotusPaymentCodeNetworkBinding,
): Uint8Array {
  if (
    binding.chainId !== chain.chainId ||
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
  if (secret.length !== 32) throw new RangeError('secret must be 32 bytes')
  const key = privateKeyFromSecretBytes(secret, true)
  if (!key.ok) throw new RangeError('invalid secp256k1 secret')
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
}

function publicX(secret: Uint8Array): Uint8Array {
  const key = privateKeyFromSecretBytes(evenScalar(secret), true)
  if (!key.ok) throw new RangeError('invalid secret')
  const pub = publicFromPrivate(key.value)
  if (!pub.ok) throw new RangeError('invalid public key')
  return Uint8Array.from(pub.value.xOnly)
}

function sharedPoint(secret: Uint8Array, publicXOnly: Uint8Array): Uint8Array {
  const key = privateKeyFromSecretBytes(evenScalar(secret), true)
  if (!key.ok) throw new RangeError('invalid secret')
  const point = ecdh(key.value, concatBytes([Uint8Array.of(2), publicXOnly]))
  if (!point.ok) throw new RangeError('ECDH failed')
  return point.value.point
}

function tweak(
  chain: LotusV2ChainDescriptor,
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
  const accountPath = `m/44'/10605'/${account}'/2'`
  const paymentRoot = deriveHdPath(master.value, accountPath)
  if (!paymentRoot.ok)
    throw new RangeError(
      `could not derive payment-code root: ${paymentRoot.error.code}`,
    )
  const scan = deriveHdPath(paymentRoot.value, "m/0'")
  if (!scan.ok)
    throw new RangeError(
      `could not derive payment-code scan key: ${scan.error.code}`,
    )
  const spend = deriveHdPath(paymentRoot.value, "m/1'")
  if (!spend.ok)
    throw new RangeError(
      `could not derive payment-code spend key: ${spend.error.code}`,
    )
  const scanSecret = evenScalar(scan.value.privateKey.bytes)
  const spendSecret = evenScalar(spend.value.privateKey.bytes)
  return {
    code: lotusPaymentCodePublicKeys(scanSecret, spendSecret),
    scanSecret,
    spendSecret,
  }
}

export function lotusPaymentCodeNotificationTag(
  chain: LotusV2ChainDescriptor,
  binding: LotusPaymentCodeNetworkBinding,
  code: LotusPaymentCode,
): Uint8Array {
  return blake3Hash(
    concatBytes([
      ascii('Lotus/payment-code/notify/1\0'),
      chainContext(chain, binding),
      code.scanPublicKey,
      code.spendPublicKey,
    ]),
  )
}

/** The sender uses a fresh scalar for every notification/payment. */
export function createLotusPaymentCodePayment(
  chain: LotusV2ChainDescriptor,
  binding: LotusPaymentCodeNetworkBinding,
  code: LotusPaymentCode,
  ephemeralSecret: Uint8Array,
): {
  notificationBranches: readonly Uint8Array[]
  destinationKey: Uint8Array
  destinationRoot: Uint8Array
  destinationAddress: string
} {
  const ephemeral = evenScalar(ephemeralSecret)
  const eKey = privateKeyFromSecretBytes(ephemeral, true)
  if (!eKey.ok) throw new RangeError('invalid ephemeral secret')
  const ePub = publicFromPrivate(eKey.value)
  if (!ePub.ok) throw new RangeError('invalid ephemeral public key')
  const shared = sharedPoint(ephemeral, code.scanPublicKey)
  const tweaked = tweakAddPublicKey(
    code.spendPublicKey,
    tweak(chain, binding, shared),
  )
  if (!tweaked.ok) throw new RangeError('invalid payment tweak')
  const destinationKey = tweaked.value.slice(1)
  const destinationRoot = lotusV2BranchLeaf(
    chain,
    lotusV2KeyhashProgram(lotusV2Keyhash(destinationKey)),
  )
  return {
    notificationBranches: [
      lotusPaymentCodeNotificationTag(chain, binding, code),
      ePub.value.xOnly,
    ],
    destinationKey,
    destinationRoot,
    destinationAddress: encodeLotusV2Address(
      chain,
      1,
      lotusV2Keyhash(destinationKey),
    ),
  }
}

/** The receiver scans the notification marker, then checks each E and derives the same key. */
export function recoverLotusPaymentCodeKey(
  chain: LotusV2ChainDescriptor,
  binding: LotusPaymentCodeNetworkBinding,
  code: LotusPaymentCode,
  scanSecret: Uint8Array,
  spendSecret: Uint8Array,
  ephemeralXOnly: Uint8Array,
): Uint8Array {
  const shared = sharedPoint(scanSecret, ephemeralXOnly)
  const spend = privateKeyFromSecretBytes(evenScalar(spendSecret), true)
  if (!spend.ok) throw new RangeError('invalid spend secret')
  const tweaked = tweakAddPrivateKey(spend.value, tweak(chain, binding, shared))
  if (!tweaked.ok) throw new RangeError('invalid private payment tweak')
  return publicX(tweaked.value.bytes)
}

export function recoverLotusPaymentCodeTarget(
  chain: LotusV2ChainDescriptor,
  binding: LotusPaymentCodeNetworkBinding,
  code: LotusPaymentCode,
  scanSecret: Uint8Array,
  spendSecret: Uint8Array,
  ephemeralPublicKey: Uint8Array,
): LotusPaymentCodeRecoveryTarget {
  if (
    hex(publicX(scanSecret)) !== hex(code.scanPublicKey) ||
    hex(publicX(spendSecret)) !== hex(code.spendPublicKey)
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
  const destinationRoot = lotusV2BranchLeaf(
    chain,
    lotusV2KeyhashProgram(lotusV2Keyhash(destinationKey)),
  )
  return {
    ephemeralPublicKey: Uint8Array.from(ephemeralPublicKey),
    destinationKey,
    destinationRoot,
    destinationAddress: encodeLotusV2Address(
      chain,
      1,
      lotusV2Keyhash(destinationKey),
    ),
  }
}

interface BranchHistoryResult {
  readonly items: readonly Record<string, unknown>[]
  readonly snapshotToken: string
}

async function verifyChronikBinding(
  apiBase: string,
  binding: LotusPaymentCodeNetworkBinding,
  fetcher: PaymentCodeFetch,
): Promise<string> {
  const statusResponse = await fetcher(
    `${apiBase.replace(/\/$/, '')}/v2/explorer/v1/status`,
  )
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
    status.binding.chain_id !== binding.chainId ||
    status.binding.genesis !== binding.genesis
  )
    throw new Error('Chronik belongs to a different Lotus chain')
  return `${apiBase.replace(/\/$/, '')}/v2/explorer/v1/branches/outputs`
}

async function fetchBranchHistory(
  url: string,
  roots: readonly string[],
  fetcher: PaymentCodeFetch,
  snapshotToken?: string,
): Promise<BranchHistoryResult> {
  let cursor: string | null = null
  const items: Record<string, unknown>[] = []
  let pinnedToken = snapshotToken
  do {
    const query = pinnedToken
      ? `?snapshot_token=${encodeURIComponent(pinnedToken)}`
      : ''
    const response = await fetcher(`${url}${query}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        any_branch: roots,
        page_size: '100',
        include_burn: true,
        ...(cursor ? { cursor } : {}),
      }),
    })
    if (!response.ok)
      throw new Error(
        `Chronik payment-code scan failed: HTTP ${response.status}`,
      )
    const envelope = (await response.json()) as {
      snapshot_token?: string
      data?: {
        items?: Record<string, unknown>[]
        next_cursor?: string | null
        exhausted?: boolean
      }
    }
    if (
      snapshotToken !== undefined &&
      envelope.snapshot_token !== snapshotToken
    )
      throw new Error('Chronik changed the pinned payment-code scan snapshot')
    const page = envelope.data
    if (
      !page ||
      !Array.isArray(page.items) ||
      typeof page.exhausted !== 'boolean'
    )
      throw new Error('Chronik returned an invalid branch-history page')
    if (!pinnedToken) {
      if (
        typeof envelope.snapshot_token !== 'string' ||
        envelope.snapshot_token.length === 0
      )
        throw new Error('Chronik omitted the payment-code scan snapshot token')
      pinnedToken = envelope.snapshot_token
    }
    items.push(...page.items)
    cursor = page.exhausted ? null : page.next_cursor ?? null
    if (!page.exhausted && !cursor)
      throw new Error('Chronik page omitted its continuation cursor')
  } while (cursor)
  if (!pinnedToken) throw new Error('Chronik scan did not establish a snapshot')
  return { items, snapshotToken: pinnedToken }
}

/** Recover notification records, then query only branches derived from their ephemeral keys. */
export async function fetchLotusPaymentCodeRecovery(
  apiBase: string,
  chain: LotusV2ChainDescriptor,
  binding: LotusPaymentCodeNetworkBinding,
  code: LotusPaymentCode,
  scanSecret: Uint8Array,
  spendSecret: Uint8Array,
  fetcher: PaymentCodeFetch,
): Promise<{
  readonly targets: readonly LotusPaymentCodeRecoveryTarget[]
  readonly outputs: readonly Record<string, unknown>[]
  readonly snapshotToken: string
}> {
  const url = await verifyChronikBinding(apiBase, binding, fetcher)
  const marker = hex(lotusPaymentCodeNotificationTag(chain, binding, code))
  const notifications = await fetchBranchHistory(url, [marker], fetcher)
  const targets: LotusPaymentCodeRecoveryTarget[] = []
  const seen = new Set<string>()
  for (const item of notifications.items) {
    const record = item.record as
      | { is_burn?: boolean; branches?: readonly string[] }
      | undefined
    if (
      !record ||
      record.is_burn !== true ||
      !Array.isArray(record.branches) ||
      record.branches.length !== 2 ||
      record.branches[0] !== marker
    )
      continue
    const ephemeral = fromHex(record.branches[1] ?? '')
    if (ephemeral.length !== 32) continue
    const key = hex(ephemeral)
    if (seen.has(key)) continue
    seen.add(key)
    targets.push(
      recoverLotusPaymentCodeTarget(
        chain,
        binding,
        code,
        scanSecret,
        spendSecret,
        ephemeral,
      ),
    )
  }
  const outputs: Record<string, unknown>[] = []
  for (let offset = 0; offset < targets.length; offset += 32) {
    const roots = targets
      .slice(offset, offset + 32)
      .map(target => hex(target.destinationRoot))
    if (roots.length === 0) break
    const history = await fetchBranchHistory(
      url,
      roots,
      fetcher,
      notifications.snapshotToken,
    )
    outputs.push(...history.items)
  }
  return { targets, outputs, snapshotToken: notifications.snapshotToken }
}

/** Hex is kept at the Chronik boundary; this read-only query explicitly includes burns. */
export async function fetchLotusPaymentNotifications(
  apiBase: string,
  chain: LotusV2ChainDescriptor,
  binding: LotusPaymentCodeNetworkBinding,
  code: LotusPaymentCode,
  fetcher: PaymentCodeFetch,
): Promise<readonly Record<string, unknown>[]> {
  const url = await verifyChronikBinding(apiBase, binding, fetcher)
  const marker = hex(lotusPaymentCodeNotificationTag(chain, binding, code))
  return (await fetchBranchHistory(url, [marker], fetcher)).items
}
