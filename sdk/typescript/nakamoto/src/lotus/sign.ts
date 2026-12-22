// Lotus signature messages and BIP340 signing (P01 "Resolved outputs and
// committed authorization", "Exact CHECKSIG message").
//
//   SpendSelector = 01 || input_index:u32 || branch_index:u32 || Leaf(script)
//   mode 00 FULL:                 H_sighash(ChainID || 00 || TxID || CoinsRoot || Selector)
//   mode 01 OWN_INPUT_ALL_OUTPUTS: H_sighash(ChainID || 01 || version || lock
//                                            || OwnInputHash(i) || OutputsRoot || Selector)
//   mode 02 OWN_INPUT_ONE_OUTPUT:  H_sighash(ChainID || 02 || version || lock
//                                            || OwnInputHash(i) || OutputLeaf(i) || Selector)
//
//   With at least one read input, modes 01 and 02 put ReadsRoot between the
//   output commitment and the Selector. Mode 00 covers reads through the TxID;
//   CoinsRoot holds only the consuming inputs' coins.
//
//   MintSelector = 03 || token_id || delta:u128 || Leaf(script), mode 00 only:
//                                H_sighash(ChainID || 00 || TxID || CoinsRoot || MintSelector)
//
// A 64-byte signature means mode 00; modes 01/02 append one mode byte. The
// signature itself is unmodified BIP340 over the 32-byte message.

import { schnorr } from '@noble/curves/secp256k1.js'
import { bytesToHex } from '@noble/hashes/utils.js'

import { concatBytes } from '../bytes.js'
import type { LotusChainDescriptor } from '../chain/types.js'
import { verifySchnorr } from '../curve.js'
import { ByteWriter } from '../reader.js'
import type { SigningKey } from '../signing-key.js'
import {
  lengthPrefixed,
  lotusBranchLeaf,
  lotusBranchProofRoot,
  lotusIndexedTreeRoot,
  lotusTaggedHash,
} from './hash.js'
import {
  encodeLotusCoinOutput,
  isLotusLegacyCoin,
  type LotusCoin,
  type LotusLegacyCoin,
  lotusLegacyBridgeLeaf,
  lotusLegacyBridgeWitness,
  lotusLegacyP2pkhKey,
} from './legacy.js'
import type { LotusSignatureTemplate } from './template.js'
import {
  encodeLotusInput,
  encodeLotusInputForChain,
  encodeLotusOutput,
  encodeLotusOutputForChain,
  encodeLotusTransaction,
  type LotusBranchWitness,
  LOTUS_NO_LOCK,
  LOTUS_READ_INPUT_BYTES,
  LOTUS_SEQUENCE_FINAL,
  LotusFormatError,
  type LotusInput,
  type LotusLock,
  type LotusOutput,
  type LotusRead,
  type LotusTransaction,
  lotusChainIdBytes,
  lotusHeaderCore,
  lotusMoneyRange,
  lotusTransactionIdentities,
} from './transaction.js'

export type LotusSigningMode = 0 | 1 | 2

type SpendInput = Extract<LotusInput, { kind: 'spend' }>

/** The resolved coin of each input in order (reads excluded); `undefined` for a mint input. */
export type LotusResolvedCoins = readonly (LotusCoin | undefined)[]

function resolvedFor(tx: LotusTransaction, coins: LotusResolvedCoins): void {
  if (coins.length !== tx.inputs.length)
    throw new LotusFormatError('resolved count')
  tx.inputs.forEach((input, i) => {
    const coin = coins[i]
    if (input.kind === 'coinbase')
      throw new LotusFormatError('unsupported input kind for signing')
    if (
      (input.kind === 'spend' || input.kind === 'expired_spend') &&
      (!coin || (!isLotusLegacyCoin(coin) && coin.burn))
    )
      throw new LotusFormatError('spend resolved coin')
    if (input.kind === 'mint' && coin)
      throw new LotusFormatError('mint resolved coin')
  })
}

function encodeResolvedCoin(
  chain: LotusChainDescriptor,
  coin: LotusCoin,
): Uint8Array {
  return isLotusLegacyCoin(coin)
    ? encodeLotusCoinOutput(coin)
    : encodeLotusOutputForChain(chain, coin)
}

/** `CoinsRoot = IndexedTreeRoot(H_coinentry(Bytes(CoinOutput(coin_i))))`; a mint's entry is `Bytes(empty)`. */
export function lotusCoinsRoot(
  chain: LotusChainDescriptor,
  tx: LotusTransaction,
  coins: LotusResolvedCoins,
): Uint8Array {
  resolvedFor(tx, coins)
  return lotusIndexedTreeRoot(
    chain,
    coins.map(coin =>
      lotusTaggedHash(
        chain,
        'coinentry',
        lengthPrefixed(
          coin ? encodeResolvedCoin(chain, coin) : new Uint8Array(0),
        ),
      ),
    ),
  )
}

/** `OwnInputHash(i) = H_owninput(InputCore(i) || Bytes(CoinOutput(resolved_coin_i)))`. */
export function lotusOwnInputHash(
  chain: LotusChainDescriptor,
  input: LotusInput,
  coin: LotusCoin,
): Uint8Array {
  return lotusTaggedHash(
    chain,
    'owninput',
    concatBytes([
      encodeLotusInputForChain(chain, input, true),
      lengthPrefixed(encodeResolvedCoin(chain, coin)),
    ]),
  )
}

export class LotusUnsupportedError extends Error {
  constructor(readonly feature: string) {
    super(`Lotus: ${feature} is not supported`)
    this.name = 'LotusUnsupportedError'
  }
}

export interface LotusSignatureTarget {
  readonly inputIndex: number
  /** Position `j` in the input's witness vector. */
  readonly witnessIndex: number
  readonly mode: LotusSigningMode
  /**
   * A mint input's positive delta, the amount the transaction mints. When
   * absent it is computed as lotusd validation does: the token's output
   * amounts (burns included) less the resolved coins of that token.
   */
  readonly mintDelta?: bigint
}

/**
 * The amount a mint input of `tokenId` mints in `tx`: its output amounts
 * less its spent amounts (lotusd validation.cpp, mint input). Zero or less
 * means the transaction mints nothing and no mint signature exists.
 */
export function lotusMintDelta(
  tx: LotusTransaction,
  coins: LotusResolvedCoins,
  tokenId: Uint8Array,
): bigint {
  const id = bytesToHex(tokenId)
  let delta = 0n
  for (const output of tx.outputs)
    if (output.tokenId && bytesToHex(output.tokenId) === id)
      delta += output.value
  for (const coin of coins)
    if (
      coin &&
      !isLotusLegacyCoin(coin) &&
      coin.tokenId &&
      bytesToHex(coin.tokenId) === id
    )
      delta -= coin.value
  return delta
}

function mintSelector(
  chain: LotusChainDescriptor,
  tx: LotusTransaction,
  coins: LotusResolvedCoins,
  input: Extract<LotusInput, { kind: 'mint' }>,
  target: LotusSignatureTarget,
): Uint8Array {
  if (target.witnessIndex !== 0) throw new LotusFormatError('witness index')
  if (target.mode !== 0)
    throw new LotusFormatError('a mint signs in mode 00 only')
  const leaf = lotusBranchLeaf(chain, input.witness.script)
  if (
    !equal(
      lotusBranchProofRoot(chain, leaf, input.witness.siblings),
      input.tokenId,
    )
  )
    throw new LotusFormatError('mint root')
  const delta = target.mintDelta ?? lotusMintDelta(tx, coins, input.tokenId)
  if (delta <= 0n || delta >= 1n << 128n)
    throw new LotusFormatError('mint delta')
  const w = new ByteWriter().writeUInt8(3).write(input.tokenId)
  for (let i = 0n; i < 16n; i += 1n)
    w.writeUInt8(Number((delta >> (8n * i)) & 0xffn))
  return w.write(leaf).finish()
}

/**
 * The 32 bytes a CHECKSIG in witness `j` of input `i` verifies. For a
 * legacy-bridge input (a spend of a legacy coin) the only invocation is
 * witness 0, branch 0, and the selector carries the bridge leaf.
 */
export function lotusSignatureMessage(
  chain: LotusChainDescriptor,
  tx: LotusTransaction,
  coins: LotusResolvedCoins,
  target: LotusSignatureTarget,
): Uint8Array {
  const { inputIndex: i, witnessIndex: j, mode } = target
  if (!chain.signature.modes.includes(mode))
    throw new LotusUnsupportedError(`signing mode ${String(mode)}`)
  const input = tx.inputs[i]
  if (input === undefined) throw new LotusFormatError('input index')
  if (input.kind === 'mint') {
    resolvedFor(tx, coins)
    const selector = mintSelector(chain, tx, coins, input, target)
    return lotusTaggedHash(
      chain,
      'sighash',
      concatBytes([
        lotusChainIdBytes(chain),
        Uint8Array.of(0),
        lotusTransactionIdentities(chain, tx).txid,
        lotusCoinsRoot(chain, tx, coins),
        selector,
      ]),
    )
  }
  if (input.kind !== 'spend')
    throw new LotusFormatError('unsupported input kind for signing')
  resolvedFor(tx, coins)
  const coin = coins[i] as LotusCoin
  let branchIndex: number
  let leaf: Uint8Array
  if (isLotusLegacyCoin(coin)) {
    const { witness } = lotusLegacyBridgeWitness(input, coin)
    if (j !== 0) throw new LotusFormatError('witness index')
    branchIndex = 0
    leaf = lotusLegacyBridgeLeaf(chain, coin.scriptPubKey, witness.script)
  } else {
    const path = coin.paths[input.pathIndex]
    if (path === undefined) throw new LotusFormatError('path index')
    const index = path[j]
    const witness = input.witnesses[j]
    if (index === undefined || witness === undefined)
      throw new LotusFormatError('witness index')
    branchIndex = index
    leaf = lotusBranchLeaf(chain, witness.script)
  }
  const selector = new ByteWriter()
    .writeUInt8(1)
    .writeUInt32LE(i)
    .writeUInt32LE(branchIndex)
    .write(leaf)
    .finish()
  const chainId = lotusChainIdBytes(chain)
  const ids = lotusTransactionIdentities(chain, tx)
  if (mode === 0)
    return lotusTaggedHash(
      chain,
      'sighash',
      concatBytes([
        chainId,
        Uint8Array.of(0),
        ids.txid,
        lotusCoinsRoot(chain, tx, coins),
        selector,
      ]),
    )
  // version:u32 || lock:u64 are the first 12 bytes of TxHeaderCore.
  const versionLock = lotusHeaderCore(chain, tx).subarray(0, 12)
  let outputs: Uint8Array
  if (mode === 1) outputs = ids.outputsRoot
  else {
    const paired = ids.outputLeaves[i]
    if (paired === undefined)
      throw new LotusFormatError('mode 02 input has no paired output')
    outputs = paired
  }
  return lotusTaggedHash(
    chain,
    'sighash',
    concatBytes([
      chainId,
      Uint8Array.of(mode),
      versionLock,
      lotusOwnInputHash(chain, input, coin),
      outputs,
      ...(ids.readsRoot ? [ids.readsRoot] : []),
      selector,
    ]),
  )
}

/** The CHECKSIG operand: 64 bytes for mode 00, else 64 bytes and the mode byte. */
export function lotusSignatureOperand(
  signature: Uint8Array,
  mode: LotusSigningMode,
): Uint8Array {
  if (signature.length !== 64)
    throw new RangeError('BIP340 signatures are 64 bytes')
  return mode === 0
    ? Uint8Array.from(signature)
    : concatBytes([signature, Uint8Array.of(mode)])
}

/** A CHECKSIG that P01 makes a script error rather than `false`. */
export class LotusScriptError extends Error {
  constructor(readonly reason: string) {
    super(`Lotus script error: ${reason}`)
    this.name = 'LotusScriptError'
  }
}

function validXOnly(key: Uint8Array): boolean {
  if (key.length !== 32) return false
  let x = 0n
  for (const byte of key) x = (x << 8n) | BigInt(byte)
  try {
    schnorr.utils.lift_x(x)
    return true
  } catch {
    return false
  }
}

/** 64 bytes: mode 00; 65 bytes ending 01 or 02: that mode; anything else is malformed. */
function operandMode(operand: Uint8Array): LotusSigningMode | undefined {
  if (operand.length === 64) return 0
  if (operand.length === 65 && (operand[64] === 1 || operand[64] === 2))
    return operand[64] as 1 | 2
  return undefined
}

/**
 * Verify legacy-bridge input `i`, whose coin is a legacy P2PKH coin (P01
 * "Spending a legacy coin", P2PKH): the arguments are exactly
 * `[signature, compressed key]`, the key hashes to the coin, the signature is
 * a CHECKSIG operand, and it verifies under `public_key[1..33]`. Any failure,
 * an invalid signature included, rejects the transaction: there is no false
 * result. A P2SH legacy coin runs the legacy interpreter, which nakamoto does
 * not implement ({@link LotusUnsupportedError}).
 */
export function verifyLotusLegacyP2pkh(
  chain: LotusChainDescriptor,
  tx: LotusTransaction,
  coins: LotusResolvedCoins,
  inputIndex: number,
): void {
  const input = tx.inputs[inputIndex]
  const coin = coins[inputIndex]
  if (input?.kind !== 'spend' || coin === undefined || !isLotusLegacyCoin(coin))
    throw new LotusFormatError('legacy coin witness')
  const { template, witness } = lotusLegacyBridgeWitness(input, coin)
  if (template.kind === 'p2sh')
    throw new LotusUnsupportedError('P2SH legacy-bridge script evaluation')
  const [operand, key, ...rest] = witness.arguments
  if (operand === undefined || key === undefined || rest.length > 0)
    throw new LotusFormatError('legacy p2pkh arguments')
  const xOnly = lotusLegacyP2pkhKey(coin, key)
  const mode = operandMode(operand)
  if (mode === undefined || (mode === 2 && inputIndex >= tx.outputs.length))
    throw new LotusScriptError('legacy p2pkh signature')
  const message = lotusSignatureMessage(chain, tx, coins, {
    inputIndex,
    witnessIndex: 0,
    mode,
  })
  const verified = verifySchnorr(operand.subarray(0, 64), message, xOnly)
  if (!verified.ok || !verified.value)
    throw new LotusScriptError('legacy p2pkh signature')
}

/**
 * CHECKSIG of witness `j` of input `i`, as P01 defines it: the operand's
 * length selects the mode (64 bytes: 00; 65 bytes: 64 then 01 or 02). A key
 * that is not a valid x-only point throws {@link LotusScriptError}. Any
 * signature that does not verify is `false`: one of any other length (the
 * empty one included), an explicit 00 mode byte, mode 02 without a paired
 * output, and a well-formed one that fails (P03, owner decision 2026-12-15;
 * CHECKSIGVERIFY turns that `false` into a script failure).
 */
export function verifyLotusSignature(
  chain: LotusChainDescriptor,
  tx: LotusTransaction,
  coins: LotusResolvedCoins,
  target: { readonly inputIndex: number; readonly witnessIndex: number },
  operand: Uint8Array,
  xOnlyPublicKey: Uint8Array,
): boolean {
  if (!validXOnly(xOnlyPublicKey))
    throw new LotusScriptError('CHECKSIG key encoding')
  const mode = operandMode(operand)
  if (
    mode === undefined ||
    (mode === 2 && target.inputIndex >= tx.outputs.length)
  )
    return false
  const coin = coins[target.inputIndex]
  if (coin !== undefined && isLotusLegacyCoin(coin))
    // A legacy-bridge input runs no V2 script.
    throw new LotusFormatError('legacy coin witness')
  const message = lotusSignatureMessage(chain, tx, coins, {
    ...target,
    mode,
  })
  const verified = verifySchnorr(
    operand.subarray(0, 64),
    message,
    xOnlyPublicKey,
  )
  return verified.ok && verified.value
}

/** One coin to spend through a single-signature template on one branch. */
export interface LotusTemplateSpend {
  readonly prevTxid: Uint8Array
  readonly prevIndex: number
  readonly sequence?: number
  /** The coin's complete output, as created. */
  readonly coin: LotusOutput
  readonly template: LotusSignatureTemplate
  /** Membership proof of the template's leaf in its branch root (bottom-up); none for a one-leaf root. */
  readonly siblings?: readonly Uint8Array[]
  /** A BIP340 key (`signingKey('schnorr', …)`); its x-only key is what the template checks. */
  readonly signer: SigningKey
  readonly mode?: LotusSigningMode
}

/** A legacy P2PKH coin spent through the legacy bridge. */
export interface LotusLegacyP2pkhSpend {
  readonly prevTxid: Uint8Array
  readonly prevIndex: number
  readonly sequence?: number
  readonly coin: LotusLegacyCoin
  /** The 33-byte compressed key the coin's hash commits to. */
  readonly publicKey: Uint8Array
  /** A BIP340 key whose x-only key is `publicKey[1..33]`. */
  readonly signer: SigningKey
  readonly mode?: LotusSigningMode
}

export type LotusSpend = LotusTemplateSpend | LotusLegacyP2pkhSpend

function isLegacySpend(spend: LotusSpend): spend is LotusLegacyP2pkhSpend {
  return isLotusLegacyCoin(spend.coin)
}

export interface LotusSignedTransaction {
  readonly transaction: LotusTransaction
  readonly raw: Uint8Array
  readonly txid: Uint8Array
  readonly txhash: Uint8Array
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i])
}

function validateAssetTotals(
  coins: readonly LotusCoin[],
  side: 'input' | 'output',
): void {
  const totals = new Map<string, bigint>()
  for (const coin of coins) {
    const asset =
      !isLotusLegacyCoin(coin) && coin.tokenId ? bytesToHex(coin.tokenId) : ''
    const total = (totals.get(asset) ?? 0n) + coin.value
    if (!lotusMoneyRange(coin.value) || !lotusMoneyRange(total)) {
      throw new LotusFormatError(`${side} total is outside MoneyRange`)
    }
    totals.set(asset, total)
  }
}

/**
 * Build and sign a transaction whose every input is either a template spend
 * of a one-branch path (`paths[p] = [b]`, the template's leaf proven in
 * `branches[b]`) or a legacy P2PKH coin spent through the bridge. Outputs are
 * taken as given; the fee is whatever the inputs leave. Signatures never
 * enter the TxID, so all inputs sign one TxID.
 */
export function signLotusTransaction(params: {
  readonly chain: LotusChainDescriptor
  readonly inputs: readonly LotusSpend[]
  readonly outputs: readonly LotusOutput[]
  readonly lock?: LotusLock
  /** Coins to read without spending; encoded after every input. */
  readonly reads?: readonly LotusRead[]
}): LotusSignedTransaction {
  const { chain } = params
  const coins = params.inputs.map(spend => spend.coin)
  validateAssetTotals(coins, 'input')
  validateAssetTotals(params.outputs, 'output')
  const unsigned: SpendInput[] = params.inputs.map(spend => {
    if (spend.signer.publicKey.length !== 32)
      throw new LotusFormatError('the signer is not an x-only BIP340 key')
    if (isLegacySpend(spend)) {
      const xOnly = lotusLegacyP2pkhKey(spend.coin, spend.publicKey)
      if (!equal(spend.signer.publicKey, xOnly))
        throw new LotusFormatError(
          "the signer's key is not the key the coin commits to",
        )
      return {
        kind: 'spend',
        prevTxid: spend.prevTxid,
        prevIndex: spend.prevIndex,
        sequence: spend.sequence ?? LOTUS_SEQUENCE_FINAL,
        pathIndex: 0,
        witnesses: [{ script: new Uint8Array(0), siblings: [], arguments: [] }],
      }
    }
    const siblings = spend.siblings ?? []
    const root = lotusBranchProofRoot(
      chain,
      lotusBranchLeaf(chain, spend.template.script),
      siblings,
    )
    const pathIndex = spend.coin.paths.findIndex(
      path =>
        path.length === 1 &&
        equal(spend.coin.branches[path[0] as number] as Uint8Array, root),
    )
    if (pathIndex < 0)
      throw new LotusFormatError(
        'the template is not a one-branch path of the coin',
      )
    if (!equal(spend.signer.publicKey, spend.template.publicKey))
      throw new LotusFormatError(
        "the signer's key is not the key the template checks",
      )
    return {
      kind: 'spend',
      prevTxid: spend.prevTxid,
      prevIndex: spend.prevIndex,
      sequence: spend.sequence ?? LOTUS_SEQUENCE_FINAL,
      pathIndex,
      witnesses: [{ script: spend.template.script, siblings, arguments: [] }],
    }
  })
  const draft: LotusTransaction = {
    lock: params.lock ?? LOTUS_NO_LOCK,
    inputs: unsigned,
    ...(params.reads && params.reads.length > 0 ? { reads: params.reads } : {}),
    outputs: params.outputs,
  }
  const messages = params.inputs.map((spend, inputIndex) =>
    lotusSignatureMessage(chain, draft, coins, {
      inputIndex,
      witnessIndex: 0,
      mode: spend.mode ?? 0,
    }),
  )
  const inputs: LotusInput[] = unsigned.map((input, i) => {
    const spend = params.inputs[i] as LotusSpend
    const mode = spend.mode ?? 0
    const operand = lotusSignatureOperand(spend.signer.sign(messages[i]!), mode)
    const witness: LotusBranchWitness = isLegacySpend(spend)
      ? {
          script: new Uint8Array(0),
          siblings: [],
          arguments: [operand, Uint8Array.from(spend.publicKey)],
        }
      : {
          script: spend.template.script,
          siblings: spend.siblings ?? [],
          arguments: spend.template.arguments(operand),
        }
    return { ...input, witnesses: [witness] }
  })
  const transaction: LotusTransaction = { ...draft, inputs }
  const ids = lotusTransactionIdentities(chain, transaction)
  return {
    transaction,
    raw: encodeLotusTransaction(chain, transaction),
    txid: ids.txid,
    txhash: ids.txhash,
  }
}

/**
 * Exact signed size of a transaction spending `inputCount` one-branch coins
 * with `template` (no proof siblings) to `outputCount` native one-branch,
 * one-path outputs. Signatures have a fixed length per mode, so the size is
 * known before signing.
 */
export function lotusTemplatePaymentSize(
  template: LotusSignatureTemplate,
  inputCount: number,
  outputCount: number,
  mode: LotusSigningMode = 0,
  readCount = 0,
): number {
  const input = encodeLotusInput({
    kind: 'spend',
    prevTxid: new Uint8Array(32),
    prevIndex: 0,
    sequence: LOTUS_SEQUENCE_FINAL,
    pathIndex: 0,
    witnesses: [
      {
        script: template.script,
        siblings: [],
        arguments: template.arguments(
          lotusSignatureOperand(new Uint8Array(64), mode),
        ),
      },
    ],
  }).length
  const output = encodeLotusOutput({
    value: 0n,
    branches: [new Uint8Array(32)],
    paths: [[0]],
  }).length
  return (
    16 +
    inputCount * input +
    readCount * LOTUS_READ_INPUT_BYTES +
    outputCount * output
  )
}
