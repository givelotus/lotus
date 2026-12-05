// Lotus native PSBT profile 1 (docs/lotus-v2/psbt.md).
// This is a transport/schema codec, not a trusted-state validator or signer.
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { cryptoBackend } from '../backend.js'
import { concatBytes } from '../bytes.js'
import type { LotusV2ChainDescriptor } from '../chain/types.js'
import { decodeVarint, encodeVarint } from '../varint.js'
import {
  decodeLotusV2CoinOutput,
  type LotusV2Coin,
  isLotusV2LegacyCoin,
  lotusV2LegacyTemplate,
} from './legacy.js'
import {
  decodeLotusV2Transaction,
  encodeLotusV2Transaction,
  type LotusV2Transaction,
  type LotusV2Input,
} from './transaction.js'

export const LOTUS_NATIVE_PSBT_VERSION = 0x4c560001
export const LOTUS_NATIVE_PSBT_MAX_BYTES = 16_777_216
const MAGIC = Uint8Array.of(0x70, 0x73, 0x62, 0x74, 0xff)
const VENDOR = Uint8Array.of(108, 111, 116, 117, 115, 45, 118, 50)
const MAX_KEY = 1024
const MAX_VALUE = 8_388_608
const MAX_ENTRIES = 4096

export interface LotusNativePsbtEntry {
  readonly key: Uint8Array
  readonly value: Uint8Array
}
export type LotusNativePsbtMap = readonly LotusNativePsbtEntry[]
export interface LotusNativePsbtMaps {
  readonly global: LotusNativePsbtMap
  readonly inputs: readonly LotusNativePsbtMap[]
  readonly outputs: readonly LotusNativePsbtMap[]
}
export interface LotusNativePsbtCoin {
  readonly txid: Uint8Array
  readonly index: number
  readonly output: LotusV2Coin
  readonly height: bigint
  readonly parentMtp: bigint
  readonly coinbase: boolean
  readonly feePerOutput: bigint
  readonly expirationHeight: bigint
}
export interface LotusNativePsbtRequest {
  readonly witness: number
  readonly argument: number
  readonly scheme: 0 | 1 | 2
  readonly mode: 0 | 1 | 2
  readonly publicKey: Uint8Array
  readonly signature?: Uint8Array
}
export interface LotusNativePsbtProof {
  readonly bitmap: Uint8Array
  /** Deepest-first siblings. Neither this proof nor its supplied root is authenticated. */
  readonly siblings: readonly Uint8Array[]
}
export interface LotusNativePsbtKeyOrigin {
  readonly publicKey: Uint8Array
  readonly fingerprint: Uint8Array
  readonly path: readonly number[]
}
export interface LotusNativePsbtInput {
  readonly coin?: LotusNativePsbtCoin
  readonly arguments: ReadonlyMap<number, readonly Uint8Array[]>
  readonly finalArguments: ReadonlyMap<number, readonly Uint8Array[]>
  readonly requests: readonly LotusNativePsbtRequest[]
  readonly proof?: LotusNativePsbtProof
  readonly keyOrigins: readonly LotusNativePsbtKeyOrigin[]
}
export interface LotusNativePsbt extends LotusNativePsbtMaps {
  readonly version: typeof LOTUS_NATIVE_PSBT_VERSION
  readonly chainId: Uint8Array
  readonly transaction: LotusV2Transaction
  readonly utxoRoot?: Uint8Array
  readonly inputDetails: readonly LotusNativePsbtInput[]
  readonly outputKeyOrigins: readonly (readonly LotusNativePsbtKeyOrigin[])[]
  /** No validated header, snapshot or membership proof is implied by parsing. */
  readonly coinAuthentication: 'not-checked'
}
export class LotusNativePsbtError extends Error {
  constructor(reason: string) {
    super('Lotus native PSBT: ' + reason)
    this.name = 'LotusNativePsbtError'
  }
}
function check(value: unknown, reason: string): asserts value {
  if (!value) throw new LotusNativePsbtError(reason)
}
function cmp(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++)
    if (a[i] !== b[i]) return a[i] - b[i]
  return a.length - b.length
}
function eq(a: Uint8Array, b: Uint8Array): boolean {
  return cmp(a, b) === 0
}
function hex(b: Uint8Array): string {
  return Array.from(b, x => x.toString(16).padStart(2, '0')).join('')
}
function unhex(s: string): Uint8Array {
  check(s.length % 2 === 0 && /^[0-9a-f]*$/i.test(s), 'invalid hex')
  const a = new Uint8Array(s.length / 2)
  for (let i = 0; i < a.length; i++)
    a[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16)
  return a
}
function cs(n: number): Uint8Array {
  const v = encodeVarint(BigInt(n))
  check(v.ok, 'invalid CompactSize')
  return v.value
}
function le(a: Uint8Array): bigint {
  let v = 0n
  for (let i = a.length - 1; i >= 0; i--) v = v * 256n + BigInt(a[i])
  return v
}
class Cursor {
  private i = 0
  constructor(private readonly bytes: Uint8Array) {}
  get remaining(): number {
    return this.bytes.length - this.i
  }
  read(n: number): Uint8Array {
    check(
      Number.isSafeInteger(n) && n >= 0 && n <= this.remaining,
      'truncated field',
    )
    const v = this.bytes.slice(this.i, this.i + n)
    this.i += n
    return v
  }
  compact(): bigint {
    const v = decodeVarint(this.bytes, this.i)
    check(v.ok, 'invalid CompactSize')
    this.i = v.value.next
    return v.value.value
  }
  count(max: number): number {
    const n = this.compact()
    check(n <= BigInt(max), 'length or count exceeds profile limit')
    return Number(n)
  }
  vector(max: number): Uint8Array {
    return this.read(this.count(max))
  }
  done(): void {
    check(this.remaining === 0, 'trailing field bytes')
  }
}
export function lotusNativePsbtKey(
  subtype: number,
  keydata: Uint8Array = new Uint8Array(),
): Uint8Array {
  check(Number.isSafeInteger(subtype) && subtype >= 0, 'invalid subtype')
  return concatBytes([
    Uint8Array.of(0xfc),
    cs(VENDOR.length),
    VENDOR,
    cs(subtype),
    keydata,
  ])
}
function parseKey(raw: Uint8Array) {
  const r = new Cursor(raw),
    type = r.compact()
  if (type !== 0xfcn)
    return { type, native: false, subtype: 0n, data: r.read(r.remaining) }
  const id = r.vector(MAX_KEY),
    subtype = r.compact()
  return { type, native: eq(id, VENDOR), subtype, data: r.read(r.remaining) }
}
function map(r: Cursor): LotusNativePsbtEntry[] {
  const entries: LotusNativePsbtEntry[] = [],
    seen = new Set<string>()
  for (;;) {
    const n = r.count(MAX_KEY)
    if (n === 0) return entries
    check(entries.length < MAX_ENTRIES, 'too many map entries')
    const key = r.read(n),
      id = hex(key)
    check(!seen.has(id), 'duplicate key')
    seen.add(id)
    entries.push({ key, value: r.vector(MAX_VALUE) })
  }
}
function value(m: LotusNativePsbtMap, key: Uint8Array): Uint8Array | undefined {
  return m.find(e => eq(e.key, key))?.value
}
function count(m: LotusNativePsbtMap, k: number, max: number): number {
  const v = value(m, Uint8Array.of(k))
  check(v, 'missing count')
  const r = new Cursor(v),
    n = r.count(max)
  r.done()
  return n
}
function publicKey(key: Uint8Array, xonly = false): void {
  check(
    xonly ? key.length === 32 : key.length === 33 || key.length === 65,
    'invalid public key width',
  )
  try {
    secp256k1.ProjectivePoint.fromHex(
      xonly ? concatBytes([Uint8Array.of(2), key]) : key,
    )
  } catch {
    throw new LotusNativePsbtError('invalid public key')
  }
}
function origin(key: Uint8Array, v: Uint8Array): LotusNativePsbtKeyOrigin {
  check(
    key.length === 33 &&
      v.length >= 4 &&
      (v.length - 4) % 4 === 0 &&
      (v.length - 4) / 4 <= 255,
    'invalid key origin',
  )
  publicKey(key)
  const path: number[] = []
  for (let i = 4; i < v.length; i += 4) path.push(Number(le(v.slice(i, i + 4))))
  return { publicKey: key, fingerprint: v.slice(0, 4), path }
}
function argumentsVector(v: Uint8Array): Uint8Array[] {
  const r = new Cursor(v),
    n = r.count(64),
    a: Uint8Array[] = []
  for (let i = 0; i < n; i++) a.push(r.vector(8192))
  r.done()
  return a
}
function decodeCoin(
  v: Uint8Array,
  input: Extract<LotusV2Input, { kind: 'spend' }>,
): LotusNativePsbtCoin {
  check(v.length <= 10085, 'coin exceeds maximum')
  const r = new Cursor(v),
    txid = r.read(32),
    index = Number(le(r.read(4)))
  check(
    eq(txid, input.prevTxid) && index === input.prevIndex,
    'coin outpoint mismatch',
  )
  const output = decodeLotusV2CoinOutput(r.vector(10012))
  check(isLotusV2LegacyCoin(output) || !output.burn, 'burn coin')
  const height = le(r.read(8)),
    parentMtp = le(r.read(8)),
    flag = r.read(1)[0]
  check(flag <= 1 && r.read(1)[0] === 2, 'invalid coin metadata')
  const feePerOutput = le(r.read(8)),
    expirationHeight = le(r.read(8))
  check(expirationHeight !== 0n, 'noncanonical coin expiration')
  r.done()
  return {
    txid,
    index,
    output,
    height,
    parentMtp,
    coinbase: flag === 1,
    feePerOutput,
    expirationHeight,
  }
}
function inputMap(
  m: LotusNativePsbtMap,
  input: Extract<LotusV2Input, { kind: 'spend' }>,
  hasRoot: boolean,
): LotusNativePsbtInput {
  let coin: LotusNativePsbtCoin | undefined,
    proof: LotusNativePsbtProof | undefined
  const keyOrigins: LotusNativePsbtKeyOrigin[] = []
  const args = new Map<number, Uint8Array[]>(),
    finalArgs = new Map<number, Uint8Array[]>()
  const requests = new Map<string, LotusNativePsbtRequest>(),
    signatures = new Map<string, Uint8Array>()
  for (const e of m) {
    const k = parseKey(e.key),
      v = e.value
    check(k.type === 0xfcn, 'standard input field forbidden')
    if (!k.native || k.subtype >= 128n) continue
    const witness = k.data.length >= 2 ? Number(le(k.data.slice(0, 2))) : -1
    switch (Number(k.subtype)) {
      case 1:
        check(k.data.length === 0, 'coin keydata')
        coin = decodeCoin(v, input)
        break
      case 2:
      case 5:
        check(
          k.data.length === 2 && witness < input.witnesses.length,
          'invalid witness',
        )
        ;(k.subtype === 2n ? args : finalArgs).set(witness, argumentsVector(v))
        break
      case 3:
      case 4: {
        check(
          k.data.length === 4 && witness < input.witnesses.length,
          'invalid slot',
        )
        const argument = Number(le(k.data.slice(2))),
          id = hex(k.data)
        if (k.subtype === 4n) {
          signatures.set(id, v)
          break
        }
        check(v.length >= 2 && v[0] <= 2 && v[1] <= 2, 'invalid request')
        const scheme = v[0] as 0 | 1 | 2,
          mode = v[1] as 0 | 1 | 2,
          key = v.slice(2)
        publicKey(key, scheme === 0)
        requests.set(id, { witness, argument, scheme, mode, publicKey: key })
        break
      }
      case 6: {
        check(k.data.length === 0 && hasRoot, 'proof requires root')
        const r = new Cursor(v),
          bitmap = r.read(32),
          n = r.count(256)
        let pop = 0
        for (let b of bitmap)
          while (b) {
            pop += b & 1
            b >>= 1
          }
        check(n === pop && r.remaining === n * 32, 'proof bitmap mismatch')
        proof = {
          bitmap,
          siblings: Array.from({ length: n }, () => r.read(32)),
        }
        break
      }
      case 7:
        keyOrigins.push(origin(k.data, v))
        break
      default:
        throw new LotusNativePsbtError('unknown critical input field')
    }
  }
  check(!proof || coin, 'proof requires coin')
  for (const request of requests.values()) {
    const a = args.get(request.witness)
    check(
      a && request.argument < a.length && a[request.argument].length === 0,
      'request requires empty argument slot',
    )
    if (coin) {
      const o = coin.output,
        legacy = isLotusV2LegacyCoin(o)
          ? lotusV2LegacyTemplate(o.scriptPubKey)
          : null
      if (request.scheme !== 0)
        check(legacy?.kind === 'p2sh', 'scheme requires P2SH')
      else if (isLotusV2LegacyCoin(o)) {
        const w = input.witnesses[0]
        check(
          legacy?.kind === 'p2pkh' &&
            input.pathIndex === 0 &&
            input.witnesses.length === 1 &&
            request.witness === 0 &&
            request.argument === 0 &&
            w.script.length === 0 &&
            w.siblings.length === 0 &&
            a.length === 2 &&
            a[1].length === 33,
          'invalid P2PKH role',
        )
        publicKey(a[1])
        check(
          eq(a[1].slice(1), request.publicKey) &&
            eq(cryptoBackend.hash160(a[1]), legacy.hash),
          'P2PKH key mismatch',
        )
      }
    }
  }
  for (const [id, sig] of signatures) {
    const request = requests.get(id)
    check(
      request && sig.length > 0 && sig.length <= 73,
      'orphan or invalid signature',
    )
    if (request.scheme === 0)
      check(
        sig.length === (request.mode === 0 ? 64 : 65) &&
          (request.mode === 0 || sig[sig.length - 1] === request.mode),
        'invalid native signature mode',
      )
    else
      check(
        sig[sig.length - 1] === [0x41, 0xc1, 0xc3][request.mode] &&
          (request.scheme !== 2 || sig.length === 65),
        'invalid bridge signature mode',
      )
    requests.set(id, { ...request, signature: sig })
  }
  return {
    coin,
    arguments: args,
    finalArguments: finalArgs,
    requests: [...requests.values()],
    proof,
    keyOrigins,
  }
}
/** Parse only the native profile; never retries as Bitcoin PSBT. Chain must be independently selected. */
export function parseLotusNativePsbt(
  chain: LotusV2ChainDescriptor,
  wire: Uint8Array,
): LotusNativePsbt {
  check(
    wire instanceof Uint8Array && wire.length <= LOTUS_NATIVE_PSBT_MAX_BYTES,
    'document too large',
  )
  const r = new Cursor(new Uint8Array(wire))
  check(eq(r.read(5), MAGIC), 'invalid magic')
  const global = map(r),
    version = value(global, Uint8Array.of(0xfb))
  check(
    version?.length === 4 && le(version) === BigInt(LOTUS_NATIVE_PSBT_VERSION),
    'unsupported PSBT version',
  )
  const ni = count(global, 4, 256),
    no = count(global, 5, 256)
  check(ni > 0, 'no inputs')
  let chainId: Uint8Array | undefined,
    transaction: LotusV2Transaction | undefined,
    utxoRoot: Uint8Array | undefined
  for (const e of global) {
    const k = parseKey(e.key)
    if (k.type !== 0xfcn) {
      check(
        [4n, 5n, 251n].includes(k.type) && k.data.length === 0,
        'standard global field forbidden',
      )
      continue
    }
    if (!k.native || k.subtype >= 128n) continue
    check(k.data.length === 0, 'unexpected global keydata')
    if (k.subtype === 1n || k.subtype === 3n) {
      check(e.value.length === 32, 'chain/root width')
      if (k.subtype === 1n) chainId = e.value
      else utxoRoot = e.value
    } else if (k.subtype === 2n)
      transaction = decodeLotusV2Transaction(chain, e.value)
    else throw new LotusNativePsbtError('unknown critical global field')
  }
  check(
    chainId && eq(chainId, unhex(chain.chainId)),
    'wrong or missing chain ID',
  )
  check(
    transaction &&
      transaction.inputs.length === ni &&
      transaction.outputs.length === no,
    'template count mismatch',
  )
  const inputs: LotusNativePsbtMap[] = [],
    outputs: LotusNativePsbtMap[] = [],
    inputDetails: LotusNativePsbtInput[] = []
  for (const input of transaction.inputs) {
    check(
      input.kind === 'spend' &&
        input.witnesses.length <= 16 &&
        input.witnesses.every(w => w.arguments.length === 0),
      'template requires empty-argument ordinary spends',
    )
    const m = map(r)
    inputs.push(m)
    inputDetails.push(inputMap(m, input, utxoRoot !== undefined))
  }
  const outputKeyOrigins: LotusNativePsbtKeyOrigin[][] = []
  for (let i = 0; i < no; i++) {
    const m = map(r)
    outputs.push(m)
    const origins: LotusNativePsbtKeyOrigin[] = []
    for (const e of m) {
      const k = parseKey(e.key)
      check(k.type === 0xfcn, 'standard output field forbidden')
      if (k.native && k.subtype < 128n) {
        check(k.subtype === 1n, 'unknown critical output field')
        origins.push(origin(k.data, e.value))
      }
    }
    outputKeyOrigins.push(origins)
  }
  r.done()
  return {
    global,
    inputs,
    outputs,
    version: LOTUS_NATIVE_PSBT_VERSION,
    chainId,
    transaction,
    utxoRoot,
    inputDetails,
    outputKeyOrigins,
    coinAuthentication: 'not-checked',
  }
}
/** Canonical serialization of the raw maps. Parsed convenience fields are not authority. */
export function serializeLotusNativePsbt(
  chain: LotusV2ChainDescriptor,
  doc: LotusNativePsbtMaps,
): Uint8Array {
  check(
    doc.inputs.length <= 256 && doc.outputs.length <= 256,
    'map count exceeds profile',
  )
  const parts: Uint8Array[] = [MAGIC]
  let size = MAGIC.length
  function add(b: Uint8Array) {
    size += b.length
    check(size <= LOTUS_NATIVE_PSBT_MAX_BYTES, 'document too large')
    parts.push(b)
  }
  for (const m of [doc.global, ...doc.inputs, ...doc.outputs]) {
    check(m.length <= MAX_ENTRIES, 'too many map entries')
    for (const e of [...m].sort((a, b) => cmp(a.key, b.key))) {
      check(
        e.key.length > 0 &&
          e.key.length <= MAX_KEY &&
          e.value.length <= MAX_VALUE,
        'field exceeds profile',
      )
      add(cs(e.key.length))
      add(e.key)
      add(cs(e.value.length))
      add(e.value)
    }
    add(Uint8Array.of(0))
  }
  const out = concatBytes(parts)
  parseLotusNativePsbt(chain, out)
  return out
}
/** Create a schema-validated incomplete document from an empty-argument native transaction. */
export function createLotusNativePsbt(
  chain: LotusV2ChainDescriptor,
  tx: LotusV2Transaction,
): LotusNativePsbt {
  const global = [
    { key: Uint8Array.of(0xfb), value: Uint8Array.of(1, 0, 0x56, 0x4c) },
    { key: Uint8Array.of(4), value: cs(tx.inputs.length) },
    { key: Uint8Array.of(5), value: cs(tx.outputs.length) },
    { key: lotusNativePsbtKey(1), value: unhex(chain.chainId) },
    { key: lotusNativePsbtKey(2), value: encodeLotusV2Transaction(chain, tx) },
  ]
  return parseLotusNativePsbt(
    chain,
    serializeLotusNativePsbt(chain, {
      global,
      inputs: tx.inputs.map(() => []),
      outputs: tx.outputs.map(() => []),
    }),
  )
}

// Explicit Base64 entry point for RPC transport. Reject noncanonical padding
// and oversized strings before allocating the decoded buffer.
const BASE64 =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
export function parseLotusNativePsbtBase64(
  chain: LotusV2ChainDescriptor,
  text: string,
): LotusNativePsbt {
  check(
    typeof text === 'string' &&
      text.length > 0 &&
      text.length % 4 === 0 &&
      text.length <= Math.ceil(LOTUS_NATIVE_PSBT_MAX_BYTES / 3) * 4,
    'invalid Base64 length',
  )
  check(/^[A-Za-z0-9+/]+={0,2}$/.test(text), 'invalid Base64')
  const pad = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0
  const n = (text.length / 4) * 3 - pad
  check(n <= LOTUS_NATIVE_PSBT_MAX_BYTES, 'document too large')
  const last = BASE64.indexOf(text.charAt(text.length - pad - 1))
  check(
    pad === 0 || (last & (pad === 2 ? 15 : 3)) === 0,
    'noncanonical Base64 padding',
  )
  const out = new Uint8Array(n)
  for (let i = 0, j = 0; i < text.length; i += 4) {
    const a = BASE64.indexOf(text.charAt(i)),
      b = BASE64.indexOf(text.charAt(i + 1)),
      c = BASE64.indexOf(text.charAt(i + 2)),
      d = BASE64.indexOf(text.charAt(i + 3))
    const word = (a << 18) | (b << 12) | (Math.max(c, 0) << 6) | Math.max(d, 0)
    if (j < n) out[j++] = word >> 16
    if (j < n) out[j++] = word >> 8
    if (j < n) out[j++] = word
  }
  return parseLotusNativePsbt(chain, out)
}
export function lotusNativePsbtToBase64(
  chain: LotusV2ChainDescriptor,
  doc: LotusNativePsbtMaps,
): string {
  const wire = serializeLotusNativePsbt(chain, doc)
  let out = ''
  for (let i = 0; i < wire.length; i += 3) {
    const word =
      (wire[i] << 16) | ((wire[i + 1] ?? 0) << 8) | (wire[i + 2] ?? 0)
    out +=
      BASE64[(word >> 18) & 63] +
      BASE64[(word >> 12) & 63] +
      (i + 1 < wire.length ? BASE64[(word >> 6) & 63] : '=') +
      (i + 2 < wire.length ? BASE64[word & 63] : '=')
  }
  return out
}

/** Combine two valid incomplete documents without mutating either or resolving conflicts. */
export function combineLotusNativePsbt(
  chain: LotusV2ChainDescriptor,
  left: LotusNativePsbtMaps,
  right: LotusNativePsbtMaps,
): LotusNativePsbt {
  const a = parseLotusNativePsbt(chain, serializeLotusNativePsbt(chain, left))
  const b = parseLotusNativePsbt(chain, serializeLotusNativePsbt(chain, right))
  const templateA = value(a.global, lotusNativePsbtKey(2))
  const templateB = value(b.global, lotusNativePsbtKey(2))
  check(
    templateA && templateB && eq(templateA, templateB),
    'different templates',
  )
  function merge(
    x: LotusNativePsbtMap,
    y: LotusNativePsbtMap,
  ): LotusNativePsbtMap {
    const entries = new Map(x.map(e => [hex(e.key), e]))
    for (const e of y) {
      const k = hex(e.key),
        previous = entries.get(k)
      check(!previous || eq(previous.value, e.value), 'conflicting map value')
      entries.set(k, e)
    }
    return [...entries.values()]
  }
  return parseLotusNativePsbt(
    chain,
    serializeLotusNativePsbt(chain, {
      global: merge(a.global, b.global),
      inputs: a.inputs.map((m, i) => merge(m, b.inputs[i])),
      outputs: a.outputs.map((m, i) => merge(m, b.outputs[i])),
    }),
  )
}
