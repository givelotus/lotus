import { decodeUnsignedLE } from '../bytes.js'
import type { LotusChainDescriptor } from '../chain/types.js'
import { ByteReader } from '../reader.js'
import {
  LOTUS_MAX_TRANSACTION_BYTES,
  decodeLotusTransaction,
  type LotusTransaction,
} from './transaction.js'

const HEADER_BYTES = 134
const MAX_TRANSACTIONS = 33_554_432

export interface LotusBlockHeader {
  readonly prevId: Uint8Array
  readonly bits: number
  readonly time: bigint
  readonly nonce: bigint
  readonly version: number
  readonly size: bigint
  readonly height: bigint
  readonly txRoot: Uint8Array
  readonly stateRoot: Uint8Array
}

export interface LotusBlockTransaction {
  /** Offset of the transaction bytes from the beginning of the block. */
  readonly offset: number
  readonly length: number
  readonly transaction: LotusTransaction
}

export interface LotusBlock {
  readonly header: Uint8Array
  readonly transactions: readonly LotusBlockTransaction[]
}

/** Decode the fixed-width fields of a standalone Lotus header. */
export function decodeLotusBlockHeader(bytes: Uint8Array): LotusBlockHeader {
  if (bytes.length !== HEADER_BYTES)
    throw new RangeError('Invalid Lotus block header length')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return {
    prevId: bytes.slice(0, 32),
    bits: view.getUint32(32, true),
    time: decodeUnsignedLE(bytes.subarray(36, 42)),
    nonce: view.getBigUint64(42, true),
    version: view.getUint32(50, true),
    size: view.getBigUint64(54, true),
    height: view.getBigUint64(62, true),
    txRoot: bytes.slice(70, 102),
    stateRoot: bytes.slice(102, 134),
  }
}

/** Decode native block framing. Header commitments and consensus are checked by the node. */
export function decodeLotusBlock(
  chain: LotusChainDescriptor,
  wire: Uint8Array,
): LotusBlock {
  const reader = new ByteReader(wire)
  const header = reader.read(HEADER_BYTES)
  if (!header.ok) throw new RangeError('Incomplete Lotus block header')
  const { size } = decodeLotusBlockHeader(header.value)
  if (size !== BigInt(wire.length))
    throw new RangeError('Lotus block size mismatch')

  const count = reader.readUInt32LE()
  if (!count.ok || count.value === 0 || count.value > MAX_TRANSACTIONS) {
    throw new RangeError('Invalid Lotus block transaction count')
  }
  const transactions: LotusBlockTransaction[] = []
  for (let i = 0; i < count.value; i++) {
    const length = reader.readVarint()
    if (!length.ok || length.value > BigInt(LOTUS_MAX_TRANSACTION_BYTES)) {
      throw new RangeError('Invalid Lotus block transaction frame length')
    }
    const offset = reader.position
    const frame = reader.read(Number(length.value))
    if (!frame.ok)
      throw new RangeError('Incomplete Lotus block transaction frame')
    transactions.push({
      offset,
      length: frame.value.length,
      transaction: decodeLotusTransaction(chain, frame.value),
    })
  }
  if (!reader.finished())
    throw new RangeError('Trailing bytes after Lotus block transactions')
  return { header: header.value, transactions }
}
