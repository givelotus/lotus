import { decodeUnsignedLE } from '../bytes.js'
import type { LotusChainDescriptor } from '../chain/types.js'
import { ByteReader } from '../reader.js'
import { decodeLotusTransaction, type LotusTransaction } from './transaction.js'

const HEADER_BYTES = 134
const SIZE_OFFSET = 54
const MAX_TRANSACTIONS = 33_554_432
const MAX_FRAME_BYTES = 0x02000000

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

/** Decode native block framing. Header commitments and consensus are checked by the node. */
export function decodeLotusBlock(
  chain: LotusChainDescriptor,
  wire: Uint8Array,
): LotusBlock {
  const reader = new ByteReader(wire)
  const header = reader.read(HEADER_BYTES)
  if (!header.ok) throw new RangeError('Incomplete Lotus block header')
  const size = decodeUnsignedLE(
    header.value.subarray(SIZE_OFFSET, SIZE_OFFSET + 8),
  )
  if (size !== BigInt(wire.length))
    throw new RangeError('Lotus block size mismatch')

  const count = reader.readUInt32LE()
  if (!count.ok || count.value === 0 || count.value > MAX_TRANSACTIONS) {
    throw new RangeError('Invalid Lotus block transaction count')
  }
  const transactions: LotusBlockTransaction[] = []
  for (let i = 0; i < count.value; i++) {
    const length = reader.readVarint()
    if (!length.ok || length.value > BigInt(MAX_FRAME_BYTES)) {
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
