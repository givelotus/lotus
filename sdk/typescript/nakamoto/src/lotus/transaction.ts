// Lotus native (version 7) transactions: the complete P01 grammar
// (Lotus repository docs/lotus/decisions/encoding-and-signatures.md,
// "Complete transaction grammar", "Core and complete identities").
//
//   Tx = version:u32(7) || lock:u64 || input_count:u16 || output_count:u16
//        || Input[input_count] || Output[output_count]
//
// Read inputs (flags 05) are the last inputs on the wire and count in
// input_count; they are held apart from `inputs` in `LotusTransaction.reads`.
//
// Encode and parse apply the framing rules the grammar fixes (flags, counts,
// shortest CompactSize, pseudo-outpoints, coinbase shape, no trailing bytes),
// with lotusd's default framing caps (src/lotus_v2/transaction.h
// DefaultTxProfile). Script execution, accounting, locks against a block and
// fees are not checked here.

import { concatBytes } from '../bytes.js'
import type { LotusChainDescriptor } from '../chain/types.js'
import { ByteReader, ByteWriter } from '../reader.js'
import {
  lengthPrefixed,
  lotusIndexedTreeRoot,
  lotusTaggedHash,
} from './hash.js'

export const LOTUS_SEQUENCE_FINAL = 0xffffffff
/** Largest complete serialized transaction, including witnesses. */
export const LOTUS_MAX_TRANSACTION_BYTES = 33_554_432
/** C06 consensus caps; the wire's u16 counts could say more. */
export const LOTUS_MAX_INPUTS = 256
export const LOTUS_MAX_OUTPUTS = 256
export const LOTUS_MAX_OUTPUT_BRANCHES = 4
export const LOTUS_MAX_OUTPUT_PATHS = 6
export const LOTUS_MAX_COINBASE_DATA = 8192

const OUTPUT_LIMITS = Object.freeze({
  maxOutputBranches: LOTUS_MAX_OUTPUT_BRANCHES,
  maxOutputPaths: LOTUS_MAX_OUTPUT_PATHS,
  maxOutputBytes: 227,
})

/** Output and spend framing limits for native Lotus transactions. */
export function lotusTransactionLimits(_chain: LotusChainDescriptor) {
  return OUTPUT_LIMITS
}

type TransactionLimits = ReturnType<typeof lotusTransactionLimits>

/**
 * C16a `MAX_MONEY`: `MoneyRange(v)` is `0 <= v <= MAX_MONEY`. It bounds every
 * amount: native outputs (spendable or burn), token output amounts, mint
 * amounts and legacy coin values. Token supply across mints is not capped.
 * It is a validation rule, not a codec rule: outputs decode with any u64.
 * The value is "recommended, awaiting owner sign-off" (Lotus consensus.md
 * C16a) and may change; this is its one definition in Frank.
 */
export const LOTUS_MAX_MONEY = 1n << 62n

/** C16a `MoneyRange`: the one range check every Lotus amount goes through. */
export function lotusMoneyRange(value: unknown): value is bigint {
  return typeof value === 'bigint' && value >= 0n && value <= LOTUS_MAX_MONEY
}
/** lotusd DefaultTxProfile framing caps. */
const MAX_SCRIPT_BYTES = 10000
const MAX_ARGUMENTS = 65535
const MAX_ARGUMENT_BYTES = 8192
const MAX_PROOF_DEPTH = 64

const FLAG_TOKEN = 0x01
const FLAG_BURN = 0x02
const FLAG_STATE = 0x04

export const LOTUS_INPUT_FLAGS = Object.freeze({
  spend: 1,
  coinbase: 2,
  mint: 3,
  expired_spend: 4,
  read: 5,
})

/** Wire size of a read input: outpoint, sequence ffffffff and flags 05. */
export const LOTUS_READ_INPUT_BYTES = 41

/**
 * A read input: a coin the transaction reads without spending. Its 41 wire
 * bytes are `txid || index:u32 || ffffffff || 05`; they are also its core.
 */
export interface LotusRead {
  readonly txid: Uint8Array
  readonly index: number
}

export interface LotusOutput {
  readonly value: bigint
  /** `HAS_TOKEN`: nonzero 32-byte token id. */
  readonly tokenId?: Uint8Array
  /** `HAS_STATE`: nonzero 32-byte state commitment. */
  readonly stateRoot?: Uint8Array
  /** `IS_BURN`: unspendable; `paths` must be empty. */
  readonly burn?: boolean
  readonly branches: readonly Uint8Array[]
  readonly paths: readonly (readonly number[])[]
}

export interface LotusBranchWitness {
  readonly script: Uint8Array
  /** Membership proof, bottom-up. */
  readonly siblings: readonly Uint8Array[]
  /** Argument stack, bottom first. Not in `InputCore` (TxID) or any signature message. */
  readonly arguments: readonly Uint8Array[]
}

export type LotusInput =
  | {
      readonly kind: 'spend'
      readonly prevTxid: Uint8Array
      readonly prevIndex: number
      readonly sequence: number
      readonly pathIndex: number
      /** One per branch index in the spent coin's `paths[pathIndex]`, in order. */
      readonly witnesses: readonly LotusBranchWitness[]
    }
  | {
      readonly kind: 'coinbase'
      /** The parent BlockID (zero at genesis). */
      readonly prevTxid: Uint8Array
      /** The block height. */
      readonly prevIndex: number
      readonly sequence: number
      readonly data?: Uint8Array
    }
  | {
      readonly kind: 'mint'
      readonly tokenId: Uint8Array
      readonly witness: LotusBranchWitness
    }
  | {
      readonly kind: 'expired_spend'
      readonly prevTxid: Uint8Array
      readonly prevIndex: number
    }

/** `lock_kind` 0 disabled (value 0), 1 height, 2 parent median time; value is 56 bits. */
export interface LotusLock {
  readonly kind: 0 | 1 | 2
  readonly value: bigint
}

export interface LotusTransaction {
  readonly lock: LotusLock
  readonly inputs: readonly LotusInput[]
  /** Read inputs, encoded after every input. Absent or empty: none. */
  readonly reads?: readonly LotusRead[]
  readonly outputs: readonly LotusOutput[]
}

export interface LotusWireRange {
  readonly offset: number
  readonly length: number
}

export interface LotusWitnessWireRanges {
  readonly script: LotusWireRange
  readonly siblings: LotusWireRange
  readonly arguments: LotusWireRange
  readonly argumentItems: readonly LotusWireRange[]
}

export interface LotusInputWireRanges {
  readonly coinbaseData?: LotusWireRange
  readonly witnesses: readonly LotusWitnessWireRanges[]
}

type InputRanges = {
  coinbaseData?: LotusWireRange
  witnesses: LotusWitnessWireRanges[]
}

export const LOTUS_NO_LOCK: LotusLock = Object.freeze({
  kind: 0 as const,
  value: 0n,
})

export class LotusFormatError extends Error {
  constructor(readonly reason: string) {
    super(`Lotus transaction: ${reason}`)
    this.name = 'LotusFormatError'
  }
}

function check(condition: boolean, reason: string): asserts condition {
  if (!condition) throw new LotusFormatError(reason)
}

function isZero(bytes: Uint8Array): boolean {
  return bytes.every(b => b === 0)
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i])
}

function hash32(bytes: Uint8Array | undefined, what: string): Uint8Array {
  check(bytes instanceof Uint8Array && bytes.length === 32, `${what} length`)
  return bytes
}

function u32(value: number, what: string): number {
  check(Number.isInteger(value) && value >= 0 && value <= 0xffffffff, what)
  return value
}

function comparePaths(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    const d = (a[i] ?? 0) - (b[i] ?? 0)
    if (d !== 0) return d
  }
  return a.length - b.length
}

/** C05/P01 output rules (lotusd output.cpp `Valid`). */
export function validateLotusOutput(output: LotusOutput): void {
  validateOutput(output, OUTPUT_LIMITS)
}

function validateOutput(output: LotusOutput, limits: TransactionLimits): void {
  // The codec takes any u64 amount, as lotusd's DecodeOutput and
  // EncodeOutput do. C16a's MoneyRange is a validation rule
  // (consensus/tx_check.cpp CheckOutputAmount): a transaction with an amount
  // above it decodes, has its identities, and is then rejected. Builders
  // apply it (signLotusTransaction).
  check(
    typeof output.value === 'bigint' &&
      output.value >= 0n &&
      output.value < 1n << 64n,
    'output amount',
  )
  if (output.tokenId !== undefined)
    check(!isZero(hash32(output.tokenId, 'token id')), 'zero token')
  if (output.stateRoot !== undefined)
    check(!isZero(hash32(output.stateRoot, 'state root')), 'zero state root')
  check(!(output.burn && output.stateRoot !== undefined), 'flags')
  const branches = output.branches
  check(
    branches.length >= 1 && branches.length <= limits.maxOutputBranches,
    'branch count',
  )
  branches.forEach((b, i) => {
    hash32(b, 'branch')
    for (let j = 0; j < i; j += 1)
      check(!equalBytes(b, branches[j] as Uint8Array), 'duplicate branch')
  })
  if (output.burn) check(output.paths.length === 0, 'burn paths')
  else
    check(
      output.paths.length >= 1 && output.paths.length <= limits.maxOutputPaths,
      'path count',
    )
  output.paths.forEach((path, p) => {
    check(path.length >= 1 && path.length <= branches.length, 'path length')
    path.forEach((index, i) =>
      check(
        Number.isInteger(index) &&
          index >= 0 &&
          index < branches.length &&
          (i === 0 || (path[i - 1] as number) < index),
        'path index',
      ),
    )
    if (p > 0)
      check(
        comparePaths(output.paths[p - 1] as readonly number[], path) < 0,
        'path order',
      )
  })
}

export function lotusOutputFlags(output: LotusOutput): number {
  return (
    (output.tokenId ? FLAG_TOKEN : 0) |
    (output.burn ? FLAG_BURN : 0) |
    (output.stateRoot ? FLAG_STATE : 0)
  )
}

/** `Bytes(Output)` content: `flags || value || token_id? || state_root? || Vec(branch) || Vec(Vec(CS))`. */
export function encodeLotusOutput(output: LotusOutput): Uint8Array {
  return encodeOutput(output, OUTPUT_LIMITS)
}

export function encodeLotusOutputForChain(
  chain: LotusChainDescriptor,
  output: LotusOutput,
): Uint8Array {
  return encodeOutput(output, lotusTransactionLimits(chain))
}

function encodeOutput(
  output: LotusOutput,
  limits: TransactionLimits,
): Uint8Array {
  validateOutput(output, limits)
  const w = new ByteWriter()
    .writeUInt8(lotusOutputFlags(output))
    .writeUInt64LE(output.value)
  if (output.tokenId) w.write(output.tokenId)
  if (output.stateRoot) w.write(output.stateRoot)
  w.writeVarint(BigInt(output.branches.length))
  for (const b of output.branches) w.write(b)
  w.writeVarint(BigInt(output.paths.length))
  for (const path of output.paths) {
    w.writeVarint(BigInt(path.length))
    for (const index of path) w.writeVarint(BigInt(index))
  }
  const encoded = w.finish()
  check(encoded.length <= limits.maxOutputBytes, 'output bytes')
  return encoded
}

function validateWitness(w: LotusBranchWitness): void {
  check(
    w.script instanceof Uint8Array && w.script.length <= MAX_SCRIPT_BYTES,
    'script bytes',
  )
  check(w.siblings.length <= MAX_PROOF_DEPTH, 'sibling count')
  w.siblings.forEach(s => hash32(s, 'sibling'))
  check(w.arguments.length <= MAX_ARGUMENTS, 'argument count')
  w.arguments.forEach(a =>
    check(
      a instanceof Uint8Array && a.length <= MAX_ARGUMENT_BYTES,
      'argument bytes',
    ),
  )
}

function writeWitness(
  w: ByteWriter,
  witness: LotusBranchWitness,
  core: boolean,
): void {
  validateWitness(witness)
  w.write(lengthPrefixed(witness.script))
  w.writeVarint(BigInt(witness.siblings.length))
  for (const s of witness.siblings) w.write(s)
  if (core) return
  w.writeVarint(BigInt(witness.arguments.length))
  for (const a of witness.arguments) w.write(lengthPrefixed(a))
}

function validSequence(sequence: number): boolean {
  return sequence === LOTUS_SEQUENCE_FINAL || (sequence & ~0x40ffff) === 0
}

/** `Input(i)` (`core = false`) or `InputCore(i)`: every witness without its argument vector. */
export function encodeLotusInput(input: LotusInput, core = false): Uint8Array {
  return encodeInput(input, core, OUTPUT_LIMITS)
}

export function encodeLotusInputForChain(
  chain: LotusChainDescriptor,
  input: LotusInput,
  core = false,
): Uint8Array {
  return encodeInput(input, core, lotusTransactionLimits(chain))
}

function encodeInput(
  input: LotusInput,
  core: boolean,
  limits: TransactionLimits,
): Uint8Array {
  const w = new ByteWriter()
  switch (input.kind) {
    case 'spend': {
      u32(input.prevIndex, 'prev index')
      u32(input.sequence, 'sequence')
      check(validSequence(input.sequence), 'spend authorization')
      check(
        Number.isInteger(input.pathIndex) &&
          input.pathIndex >= 0 &&
          input.pathIndex < limits.maxOutputPaths,
        'path index',
      )
      check(
        input.witnesses.length >= 1 &&
          input.witnesses.length <= limits.maxOutputBranches,
        'witness count',
      )
      w.write(hash32(input.prevTxid, 'prev txid'))
        .writeUInt32LE(input.prevIndex)
        .writeUInt32LE(input.sequence)
        .writeUInt8(LOTUS_INPUT_FLAGS.spend)
        .writeVarint(BigInt(input.pathIndex))
        .writeVarint(BigInt(input.witnesses.length))
      for (const witness of input.witnesses) writeWitness(w, witness, core)
      break
    }
    case 'coinbase': {
      u32(input.prevIndex, 'prev index')
      check(input.sequence === LOTUS_SEQUENCE_FINAL, 'coinbase data')
      if (input.data !== undefined)
        check(
          input.data.length >= 1 &&
            input.data.length <= LOTUS_MAX_COINBASE_DATA,
          'coinbase data',
        )
      w.write(hash32(input.prevTxid, 'prev txid'))
        .writeUInt32LE(input.prevIndex)
        .writeUInt32LE(input.sequence)
        .writeUInt8(LOTUS_INPUT_FLAGS.coinbase)
        .writeVarint(input.data === undefined ? 0n : 1n)
      if (input.data !== undefined) w.write(lengthPrefixed(input.data))
      break
    }
    case 'mint': {
      check(!isZero(hash32(input.tokenId, 'token id')), 'mint pseudo-outpoint')
      w.write(input.tokenId)
        .writeUInt32LE(0)
        .writeUInt32LE(LOTUS_SEQUENCE_FINAL)
        .writeUInt8(LOTUS_INPUT_FLAGS.mint)
      writeWitness(w, input.witness, core)
      break
    }
    case 'expired_spend': {
      u32(input.prevIndex, 'prev index')
      w.write(hash32(input.prevTxid, 'prev txid'))
        .writeUInt32LE(input.prevIndex)
        .writeUInt32LE(LOTUS_SEQUENCE_FINAL)
        .writeUInt8(LOTUS_INPUT_FLAGS.expired_spend)
      break
    }
    default: {
      const unexpected: never = input
      throw new LotusFormatError(`input flags ${String(unexpected)}`)
    }
  }
  return w.finish()
}

/** The 41 wire bytes of a read input (also its `InputCore`). */
export function encodeLotusRead(read: LotusRead): Uint8Array {
  u32(read.index, 'prev index')
  return new ByteWriter()
    .write(hash32(read.txid, 'prev txid'))
    .writeUInt32LE(read.index)
    .writeUInt32LE(LOTUS_SEQUENCE_FINAL)
    .writeUInt8(LOTUS_INPUT_FLAGS.read)
    .finish()
}

function readsOf(tx: LotusTransaction): readonly LotusRead[] {
  return tx.reads ?? []
}

function keyOf(txid: Uint8Array, index: number): string {
  return `${Array.from(txid, b => b.toString(16).padStart(2, '0')).join(
    '',
  )}:${index}`
}

function outpointKey(input: LotusInput): string {
  const txid = input.kind === 'mint' ? input.tokenId : input.prevTxid
  const index = input.kind === 'mint' ? 0 : input.prevIndex
  return keyOf(txid, index)
}

function validateShape(tx: LotusTransaction): void {
  const { kind, value } = tx.lock
  check(
    (kind === 0 || kind === 1 || kind === 2) &&
      typeof value === 'bigint' &&
      value >= 0n &&
      value < 1n << 56n &&
      (kind !== 0 || value === 0n),
    'transaction header',
  )
  const reads = readsOf(tx)
  check(
    tx.inputs.length >= 1 &&
      tx.inputs.length + reads.length <= LOTUS_MAX_INPUTS,
    'transaction header',
  )
  check(tx.outputs.length <= LOTUS_MAX_OUTPUTS, 'transaction header')
  const seen = new Set<string>()
  for (const input of tx.inputs) {
    const key = outpointKey(input)
    check(!seen.has(key), 'repeated outpoint')
    seen.add(key)
  }
  for (const read of reads) {
    hash32(read.txid, 'prev txid')
    u32(read.index, 'prev index')
    const key = keyOf(read.txid, read.index)
    check(!seen.has(key), 'repeated outpoint')
    seen.add(key)
  }
  if (tx.inputs.some(i => i.kind === 'coinbase')) {
    check(
      tx.inputs.length === 1 &&
        reads.length === 0 &&
        kind === 0 &&
        tx.outputs.length >= 1 &&
        tx.outputs.every(o => !o.tokenId && !o.stateRoot),
      'coinbase shape',
    )
  } else {
    check(
      tx.inputs.some(i => i.kind === 'spend' || i.kind === 'expired_spend'),
      'ordinary input mix',
    )
  }
}

/** `TxHeaderCore = version:u32 || lock:u64 || input_count:u16 || output_count:u16`. */
function headerCore(
  chain: LotusChainDescriptor,
  tx: LotusTransaction,
): Uint8Array {
  return new ByteWriter()
    .writeUInt32LE(chain.transactionVersion)
    .writeUInt64LE(BigInt(tx.lock.kind) | (tx.lock.value << 8n))
    .writeUInt16LE(tx.inputs.length + readsOf(tx).length)
    .writeUInt16LE(tx.outputs.length)
    .finish()
}

/** The complete wire bytes. */
export function encodeLotusTransaction(
  chain: LotusChainDescriptor,
  tx: LotusTransaction,
): Uint8Array {
  validateShape(tx)
  const limits = lotusTransactionLimits(chain)
  const parts = [
    headerCore(chain, tx),
    ...tx.inputs.map(i => encodeInput(i, false, limits)),
    ...readsOf(tx).map(encodeLotusRead),
    ...tx.outputs.map(o => encodeOutput(o, limits)),
  ]
  check(
    parts.reduce((size, part) => size + part.length, 0) <=
      LOTUS_MAX_TRANSACTION_BYTES,
    'transaction size',
  )
  return concatBytes(parts)
}

function need<T>(
  result: { ok: true; value: T } | { ok: false },
  reason: string,
): T {
  check(result.ok, reason)
  return (result as { value: T }).value
}

function readCount(r: ByteReader, cap: number, reason: string): number {
  const v = need(r.readVarint(), reason)
  check(v <= BigInt(cap), reason)
  return Number(v)
}

function wireRange(start: number, end: number): LotusWireRange {
  return { offset: start, length: end - start }
}

function readWitness(
  r: ByteReader,
  ranges?: LotusWitnessWireRanges[],
): LotusBranchWitness {
  const script = need(r.readBytesPrefixed(), 'script bytes')
  check(script.length <= MAX_SCRIPT_BYTES, 'script bytes')
  const siblingsStart = r.position
  const siblingCount = readCount(r, MAX_PROOF_DEPTH, 'sibling count')
  const siblings: Uint8Array[] = []
  for (let i = 0; i < siblingCount; i += 1)
    siblings.push(need(r.read(32), 'siblings'))
  const argumentsStart = r.position
  const argCount = readCount(r, MAX_ARGUMENTS, 'argument count')
  const args: Uint8Array[] = []
  const argumentItems: LotusWireRange[] | undefined = ranges ? [] : undefined
  for (let i = 0; i < argCount; i += 1) {
    const arg = need(r.readBytesPrefixed(), 'argument bytes')
    check(arg.length <= MAX_ARGUMENT_BYTES, 'argument bytes')
    args.push(arg)
    argumentItems?.push(wireRange(r.position - arg.length, r.position))
  }
  if (ranges && argumentItems)
    ranges.push({
      script: wireRange(siblingsStart - script.length, siblingsStart),
      siblings: wireRange(siblingsStart, argumentsStart),
      arguments: wireRange(argumentsStart, r.position),
      argumentItems,
    })
  return { script, siblings, arguments: args }
}

function readInput(
  r: ByteReader,
  limits: TransactionLimits,
  ranges?: InputRanges,
): LotusInput | { readonly kind: 'read'; readonly read: LotusRead } {
  const prevTxid = need(r.read(32), 'prev txid')
  const prevIndex = need(r.readUInt32LE(), 'prev index')
  const sequence = need(r.readUInt32LE(), 'sequence')
  const flags = need(r.readUInt8(), 'input flags')
  if (flags === LOTUS_INPUT_FLAGS.read) {
    // Nothing follows the flags byte.
    check(sequence === LOTUS_SEQUENCE_FINAL, 'read input sequence')
    return { kind: 'read', read: { txid: prevTxid, index: prevIndex } }
  }
  if (flags === LOTUS_INPUT_FLAGS.spend) {
    const pathIndex = readCount(r, limits.maxOutputPaths - 1, 'path index')
    const count = readCount(r, limits.maxOutputBranches, 'witness count')
    const witnesses: LotusBranchWitness[] = []
    for (let i = 0; i < count; i += 1)
      witnesses.push(readWitness(r, ranges?.witnesses))
    return {
      kind: 'spend',
      prevTxid,
      prevIndex,
      sequence,
      pathIndex,
      witnesses,
    }
  }
  if (flags === LOTUS_INPUT_FLAGS.coinbase) {
    const count = readCount(r, 1, 'coinbase count')
    const data =
      count === 1 ? need(r.readBytesPrefixed(), 'coinbase bytes') : undefined
    if (ranges && data)
      ranges.coinbaseData = wireRange(r.position - data.length, r.position)
    return {
      kind: 'coinbase',
      prevTxid,
      prevIndex,
      sequence,
      ...(data === undefined ? {} : { data }),
    }
  }
  if (flags === LOTUS_INPUT_FLAGS.mint) {
    check(
      prevIndex === 0 && sequence === LOTUS_SEQUENCE_FINAL,
      'mint pseudo-outpoint',
    )
    return {
      kind: 'mint',
      tokenId: prevTxid,
      witness: readWitness(r, ranges?.witnesses),
    }
  }
  if (flags === LOTUS_INPUT_FLAGS.expired_spend) {
    check(sequence === LOTUS_SEQUENCE_FINAL, 'expired spend sequence')
    return { kind: 'expired_spend', prevTxid, prevIndex }
  }
  throw new LotusFormatError('input flags')
}

function readOutput(r: ByteReader, limits: TransactionLimits): LotusOutput {
  const start = r.position
  const flags = need(r.readUInt8(), 'output prefix')
  check((flags & 0xf8) === 0, 'flags')
  const value = need(r.readUInt64LE(), 'output prefix')
  const tokenId =
    flags & FLAG_TOKEN ? need(r.read(32), 'output prefix') : undefined
  const stateRoot =
    flags & FLAG_STATE ? need(r.read(32), 'output prefix') : undefined
  const branchCount = readCount(r, limits.maxOutputBranches, 'output branches')
  const branches: Uint8Array[] = []
  for (let i = 0; i < branchCount; i += 1)
    branches.push(need(r.read(32), 'output branches'))
  const pathCount = readCount(r, limits.maxOutputPaths, 'output paths')
  const paths: number[][] = []
  for (let p = 0; p < pathCount; p += 1) {
    const length = readCount(r, limits.maxOutputBranches, 'output path length')
    const path: number[] = []
    for (let i = 0; i < length; i += 1)
      path.push(readCount(r, limits.maxOutputBranches - 1, 'output path index'))
    paths.push(path)
  }
  const output: LotusOutput = {
    value,
    ...(tokenId ? { tokenId } : {}),
    ...(stateRoot ? { stateRoot } : {}),
    ...(flags & FLAG_BURN ? { burn: true } : {}),
    branches,
    paths,
  }
  check(r.position - start <= limits.maxOutputBytes, 'output bytes')
  validateOutput(output, limits)
  return output
}

/** Parse `Bytes(Output)` content exactly (no trailing bytes). */
export function decodeLotusOutput(bytes: Uint8Array): LotusOutput {
  const r = new ByteReader(bytes)
  const output = readOutput(r, OUTPUT_LIMITS)
  check(r.finished(), 'output bytes')
  return output
}

/**
 * Strict parse of a complete transaction. Throws {@link LotusFormatError}
 * with lotusd's reason string. The result re-encodes to the same bytes.
 */
export function decodeLotusTransaction(
  chain: LotusChainDescriptor,
  bytes: Uint8Array,
): LotusTransaction {
  return readTransaction(chain, bytes)
}

/** Decode a transaction and locate each input's public witness and coinbase bytes. */
export function decodeLotusTransactionWithRanges(
  chain: LotusChainDescriptor,
  bytes: Uint8Array,
): {
  readonly transaction: LotusTransaction
  readonly inputRanges: readonly LotusInputWireRanges[]
} {
  const inputRanges: InputRanges[] = []
  const transaction = readTransaction(chain, bytes, inputRanges)
  return { transaction, inputRanges }
}

function readTransaction(
  chain: LotusChainDescriptor,
  bytes: Uint8Array,
  inputRanges?: InputRanges[],
): LotusTransaction {
  check(bytes.length <= LOTUS_MAX_TRANSACTION_BYTES, 'transaction size')
  const limits = lotusTransactionLimits(chain)
  const r = new ByteReader(bytes)
  const version = need(r.readUInt32LE(), 'version/lock')
  check(version === chain.transactionVersion, 'version/lock')
  const lockWord = need(r.readUInt64LE(), 'version/lock')
  const inputCount = need(r.readUInt16LE(), 'transaction count')
  const outputCount = need(r.readUInt16LE(), 'transaction count')
  check(
    inputCount >= 1 &&
      inputCount <= LOTUS_MAX_INPUTS &&
      outputCount <= LOTUS_MAX_OUTPUTS,
    'transaction count',
  )
  const inputs: LotusInput[] = []
  const reads: LotusRead[] = []
  for (let i = 0; i < inputCount; i += 1) {
    const ranges: InputRanges | undefined = inputRanges
      ? { witnesses: [] }
      : undefined
    const parsed = readInput(r, limits, ranges)
    if (parsed.kind === 'read') {
      reads.push(parsed.read)
      continue
    }
    // Every read input follows every other input.
    check(reads.length === 0, 'read input order')
    inputs.push(parsed)
    if (ranges) inputRanges?.push(ranges)
  }
  const outputs: LotusOutput[] = []
  for (let i = 0; i < outputCount; i += 1) outputs.push(readOutput(r, limits))
  check(r.finished(), 'trailing bytes')
  const kind = Number(lockWord & 0xffn)
  check(kind <= 2, 'transaction header')
  const tx: LotusTransaction = {
    lock: { kind: kind as 0 | 1 | 2, value: lockWord >> 8n },
    inputs,
    ...(reads.length > 0 ? { reads } : {}),
    outputs,
  }
  // Re-encoding applies every encoder rule (shape, sequences, coinbase data
  // lengths) and proves the parse canonical.
  const again = encodeLotusTransaction(chain, tx)
  check(equalBytes(again, bytes), 'noncanonical encoding')
  return tx
}

export interface LotusIdentities {
  /** `H_txid(ChainID || TxHeaderCore || InputsRoot || OutputsRoot)`: excludes witness arguments. */
  readonly txid: Uint8Array
  /** `H_txhash(ChainID || TxHeaderCore || FullInputsRoot || OutputsRoot)`: the complete transaction. */
  readonly txhash: Uint8Array
  /** Over every input's core leaf, the read leaves last. */
  readonly inputsRoot: Uint8Array
  readonly outputsRoot: Uint8Array
  /** `IndexedTreeRoot(InputCoreLeaf(read_k))`; only when there is a read. */
  readonly readsRoot?: Uint8Array
  /** `OutputLeaf(j) = H_output(Bytes(Output[j]))`. */
  readonly outputLeaves: readonly Uint8Array[]
}

function chainIdBytes(chain: LotusChainDescriptor): Uint8Array {
  check(/^[0-9a-f]{64}$/.test(chain.chainId), 'chain id')
  const out = new Uint8Array(32)
  for (let i = 0; i < 32; i += 1)
    out[i] = parseInt(chain.chainId.slice(2 * i, 2 * i + 2), 16)
  return out
}

/** @internal shared with the signing module. */
export function lotusChainIdBytes(chain: LotusChainDescriptor): Uint8Array {
  return chainIdBytes(chain)
}

/** @internal `TxHeaderCore`, shared with the signing module. */
export function lotusHeaderCore(
  chain: LotusChainDescriptor,
  tx: LotusTransaction,
): Uint8Array {
  return headerCore(chain, tx)
}

/** `OutputLeaf(j)`. */
export function lotusOutputLeaf(
  chain: LotusChainDescriptor,
  output: LotusOutput,
): Uint8Array {
  return lotusTaggedHash(
    chain,
    'output',
    lengthPrefixed(encodeLotusOutputForChain(chain, output)),
  )
}

export function lotusTransactionIdentities(
  chain: LotusChainDescriptor,
  tx: LotusTransaction,
): LotusIdentities {
  validateShape(tx)
  const limits = lotusTransactionLimits(chain)
  const chainId = chainIdBytes(chain)
  const header = headerCore(chain, tx)
  const readBytes = readsOf(tx).map(encodeLotusRead)
  const readLeaves = readBytes.map(b => lotusTaggedHash(chain, 'inputcore', b))
  const inputsRoot = lotusIndexedTreeRoot(chain, [
    ...tx.inputs.map(i =>
      lotusTaggedHash(chain, 'inputcore', encodeInput(i, true, limits)),
    ),
    ...readLeaves,
  ])
  const fullInputsRoot = lotusIndexedTreeRoot(chain, [
    ...tx.inputs.map(i =>
      lotusTaggedHash(chain, 'inputfull', encodeInput(i, false, limits)),
    ),
    ...readBytes.map(b => lotusTaggedHash(chain, 'inputfull', b)),
  ])
  const outputLeaves = tx.outputs.map(o => lotusOutputLeaf(chain, o))
  const outputsRoot = lotusIndexedTreeRoot(chain, outputLeaves)
  return {
    txid: lotusTaggedHash(
      chain,
      'txid',
      concatBytes([chainId, header, inputsRoot, outputsRoot]),
    ),
    txhash: lotusTaggedHash(
      chain,
      'txhash',
      concatBytes([chainId, header, fullInputsRoot, outputsRoot]),
    ),
    inputsRoot,
    outputsRoot,
    ...(readLeaves.length > 0
      ? { readsRoot: lotusIndexedTreeRoot(chain, readLeaves) }
      : {}),
    outputLeaves,
  }
}

/** `ReadsRoot`, or `undefined` for a transaction without reads. */
export function lotusReadsRoot(
  chain: LotusChainDescriptor,
  tx: LotusTransaction,
): Uint8Array | undefined {
  const reads = readsOf(tx)
  if (reads.length === 0) return undefined
  return lotusIndexedTreeRoot(
    chain,
    reads.map(read =>
      lotusTaggedHash(chain, 'inputcore', encodeLotusRead(read)),
    ),
  )
}
