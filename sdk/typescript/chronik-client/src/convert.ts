import type * as CoreProto from './proto/chronik.js'
import { TxStatus as ProtoTxStatus } from './proto/chronik.js'
import type * as LotusProto from './proto/lotus_index.js'
import { fromHex, toHex } from './hex.js'
import type {
  Block,
  BlockHeader,
  BlockInfo,
  BlockMetadata,
  BlockchainInfo,
  BranchMatch,
  BranchQueryInput,
  BranchQueryResponse,
  LotusAnchor,
  LotusAssetEvent,
  LotusAssetEventsResponse,
  LotusAssetMetadata,
  LotusAssetOutputsResponse,
  LotusAssetResponse,
  LotusAssetSummary,
  LotusAssetsResponse,
  LotusBinding,
  LotusBlockDetail,
  LotusBlockHeader,
  LotusBlockResponse,
  LotusBlockSummary,
  LotusBlockTxLocation,
  LotusBlockTxsResponse,
  LotusBlocksResponse,
  LotusCapabilities,
  LotusCoverage,
  LotusLimits,
  LotusOutputRecord,
  LotusOutputResponse,
  LotusSnapshot,
  LotusSpendInfo,
  LotusStatusResponse,
  LotusTxDetail,
  LotusTxInputRecord,
  LotusTxInputsResponse,
  LotusTxLocation,
  LotusTxOutputsResponse,
  LotusTxResponse,
  LotusTxSummary,
  LotusTxWireResponse,
  LotusTxWitnessesResponse,
  LotusUnconfirmedSpend,
  LotusWireRange,
  LotusWitnessRecord,
  ScriptUtxo,
  ScriptUtxos,
  Token,
  TokenInfo,
  Tx,
  TxHistoryPage,
  TxInput,
  TxOutput,
  TxStatus,
  Utxo,
} from './types.js'

const textDecoder = new TextDecoder()
const MAX_OUTPUT_AMOUNT = 1n << 62n
const MAX_BLOCK_TRANSACTIONS = 1 << 25

function bytesToUtf8(b: Uint8Array): string {
  return textDecoder.decode(b)
}

function toBytes32(input: string | Uint8Array): Uint8Array {
  const bytes = typeof input === 'string' ? fromHex(input) : input
  if (bytes.length !== 32) {
    throw new RangeError(`Expected 32-byte hash, got ${bytes.length} bytes`)
  }
  return bytes
}

// --- Core Chronik Conversions ---

type EncodeCoreHash = (digest: Uint8Array) => string

export function convertBlockchainInfo(
  p: CoreProto.BlockchainInfo,
  encodeHash: EncodeCoreHash,
): BlockchainInfo {
  return {
    tipHash: encodeHash(p.tipHash),
    tipHeight: p.tipHeight,
  }
}

function decimalAmount(text: string): bigint {
  if (text.length > 39 || !/^(0|[1-9][0-9]*)$/.test(text)) {
    throw new Error('Block aggregate is missing or not a canonical decimal integer')
  }
  const value = BigInt(text)
  if (value >= 1n << 128n) throw new Error('Block aggregate exceeds 128 bits')
  return value
}

export function convertBlockInfo(
  p: CoreProto.BlockInfo,
  encodeHash: EncodeCoreHash,
): BlockInfo {
  return {
    hash: encodeHash(p.hash),
    prevHash: encodeHash(p.prevHash),
    height: p.height,
    nBits: p.nBits,
    timestamp: p.timestamp,
    isFinal: p.isFinal,
    blockSize: p.blockSize,
    numTxs: p.numTxs,
    numInputs: p.numInputs,
    numOutputs: p.numOutputs,
    sumInputSats: decimalAmount(p.sumInputSats),
    sumCoinbaseOutputSats: decimalAmount(p.sumCoinbaseOutputSats),
    sumNormalOutputSats: decimalAmount(p.sumNormalOutputSats),
    sumBurnedSats: decimalAmount(p.sumBurnedSats),
  }
}

export function convertBlock(
  p: CoreProto.Block,
  encodeHash: EncodeCoreHash,
): Block {
  if (!p.blockInfo) {
    throw new Error('Chronik Block response missing blockInfo')
  }
  return { blockInfo: convertBlockInfo(p.blockInfo, encodeHash) }
}

export function convertBlockHeader(
  p: CoreProto.BlockHeader,
  encodeHash: EncodeCoreHash,
): BlockHeader {
  return {
    rawHeader: toHex(p.rawHeader),
    root: encodeHash(p.root),
    branch: p.branch.map(encodeHash),
  }
}

function convertBlockMetadata(
  p: CoreProto.BlockMetadata,
  encodeHash: EncodeCoreHash,
): BlockMetadata {
  return {
    height: p.height,
    hash: encodeHash(p.hash),
    timestamp: p.timestamp,
    isFinal: p.isFinal,
  }
}

function convertTokenType(p?: CoreProto.TokenType): {
  readonly protocol: 'SLP' | 'ALP'
  readonly type: number
} {
  if (p?.alp !== undefined) {
    return { protocol: 'ALP', type: p.alp }
  }
  return { protocol: 'SLP', type: p?.slp ?? 0 }
}

function convertToken(p: CoreProto.Token): Token {
  return {
    tokenId: p.tokenId,
    ...(p.tokenType ? { tokenType: convertTokenType(p.tokenType) } : {}),
    entryIdx: p.entryIdx,
    atoms: p.atoms,
    isMintBaton: p.isMintBaton,
  }
}

export function convertTxStatus(value: CoreProto.TxStatus, wasConfirmed: boolean): TxStatus {
  switch (value) {
    case ProtoTxStatus.TX_STATUS_UNCONFIRMED:
      // Proto3 decodes omitted status as zero on older servers.
      return wasConfirmed ? 'confirmed' : 'unconfirmed'
    case ProtoTxStatus.TX_STATUS_FROZEN:
      return 'frozen'
    case ProtoTxStatus.TX_STATUS_CONFIRMED:
      return 'confirmed'
    default:
      throw new Error('Chronik returned an unknown transaction status')
  }
}

export function convertTokenInfo(
  p: CoreProto.TokenInfo,
  encodeHash: EncodeCoreHash,
): TokenInfo {
  return {
    tokenId: p.tokenId,
    tokenType: convertTokenType(p.tokenType),
    ...(p.genesisInfo
      ? {
          genesisInfo: {
            tokenTicker: bytesToUtf8(p.genesisInfo.tokenTicker),
            tokenName: bytesToUtf8(p.genesisInfo.tokenName),
            url: bytesToUtf8(p.genesisInfo.url),
            hash: toHex(p.genesisInfo.hash),
            mintVaultScripthash: toHex(p.genesisInfo.mintVaultScripthash),
            data: toHex(p.genesisInfo.data),
            authPubkey: toHex(p.genesisInfo.authPubkey),
            decimals: p.genesisInfo.decimals,
          },
        }
      : {}),
    ...(p.block ? { block: convertBlockMetadata(p.block, encodeHash) } : {}),
    timeFirstSeen: p.timeFirstSeen,
  }
}

function convertTxInput(
  p: CoreProto.TxInput,
  encodeHash: EncodeCoreHash,
): TxInput {
  return {
    prevOut: {
      txid: p.prevOut ? encodeHash(p.prevOut.txid) : '',
      outIdx: p.prevOut?.outIdx ?? 0,
    },
    inputScript: toHex(p.inputScript),
    outputScript: toHex(p.outputScript),
    sats: p.sats,
    sequenceNo: p.sequenceNo,
    ...(p.token ? { token: convertToken(p.token) } : {}),
    isLegacy: p.isLegacy,
    ...(p.expiredSpend ? { expiredSpend: true } : {}),
    ...(p.isMint ? { isMint: true } : {}),
  }
}

function convertTxOutput(
  p: CoreProto.TxOutput,
  encodeHash: EncodeCoreHash,
): TxOutput {
  return {
    sats: p.sats,
    outputScript: toHex(p.outputScript),
    ...(p.spentBy
      ? {
          spentBy: {
            txid: encodeHash(p.spentBy.txid),
            inputIdx: p.spentBy.inputIdx,
          },
        }
      : {}),
    ...(p.token ? { token: convertToken(p.token) } : {}),
    stateRoot: toHex(p.stateRoot),
    isLegacy: p.isLegacy,
  }
}

export function convertTx(
  p: CoreProto.Tx,
  encodeHash: EncodeCoreHash,
): Tx {
  return {
    txid: encodeHash(p.txid),
    version: p.version,
    inputs: p.inputs.map(i => convertTxInput(i, encodeHash)),
    outputs: p.outputs.map(o => convertTxOutput(o, encodeHash)),
    lockTime: p.lockTime,
    ...(p.block ? { block: convertBlockMetadata(p.block, encodeHash) } : {}),
    timeFirstSeen: p.timeFirstSeen,
    size: p.size,
    isCoinbase: p.isCoinbase,
    isFinal: p.isFinal,
    txStatus: convertTxStatus(p.txStatus, p.block !== undefined),
  }
}

export function convertTxHistoryPage(
  p: CoreProto.TxHistoryPage,
  encodeHash: EncodeCoreHash,
): TxHistoryPage {
  return {
    txs: p.txs.map(tx => convertTx(tx, encodeHash)),
    numPages: p.numPages,
    numTxs: p.numTxs,
  }
}

function convertScriptUtxo(
  p: CoreProto.ScriptUtxo,
  encodeHash: EncodeCoreHash,
): ScriptUtxo {
  return {
    outpoint: {
      txid: p.outpoint ? encodeHash(p.outpoint.txid) : '',
      outIdx: p.outpoint?.outIdx ?? 0,
    },
    blockHeight: p.blockHeight,
    isCoinbase: p.isCoinbase,
    sats: p.sats,
    isFinal: p.isFinal,
    ...(p.token ? { token: convertToken(p.token) } : {}),
    isLegacy: p.isLegacy,
    txStatus: convertTxStatus(p.txStatus, p.blockHeight >= 0),
    ...(p.expiryHeight !== undefined ? { expiryHeight: p.expiryHeight } : {}),
  }
}

export function convertScriptUtxos(
  p: CoreProto.ScriptUtxos,
  encodeHash: EncodeCoreHash,
): ScriptUtxos {
  return {
    script: toHex(p.script),
    utxos: p.utxos.map(utxo => convertScriptUtxo(utxo, encodeHash)),
  }
}

export function convertUtxo(
  p: CoreProto.Utxo,
  encodeHash: EncodeCoreHash,
): Utxo {
  return {
    outpoint: {
      txid: p.outpoint ? encodeHash(p.outpoint.txid) : '',
      outIdx: p.outpoint?.outIdx ?? 0,
    },
    blockHeight: p.blockHeight,
    isCoinbase: p.isCoinbase,
    sats: p.sats,
    script: toHex(p.script),
    isFinal: p.isFinal,
    ...(p.token ? { token: convertToken(p.token) } : {}),
    isLegacy: p.isLegacy,
    txStatus: convertTxStatus(p.txStatus, p.blockHeight >= 0),
    ...(p.expiryHeight !== undefined ? { expiryHeight: p.expiryHeight } : {}),
  }
}

// --- Lotus Confirmed-Index & Explorer Conversions ---

function convertAnchor(p: LotusProto.LotusAnchor): LotusAnchor {
  return {
    blockId: toHex(p.blockId),
    height: p.height,
  }
}

function convertBinding(p: LotusProto.LotusBinding): LotusBinding {
  return {
    chainId: toHex(p.chainId),
    genesis: toHex(p.genesis),
    profileId: toHex(p.profileId),
  }
}

export function convertSnapshot(p: LotusProto.LotusSnapshot): LotusSnapshot {
  return {
    chainId: toHex(p.chainId),
    genesis: toHex(p.genesis),
    profileId: toHex(p.profileId),
    tip: toHex(p.tip),
    height: p.height,
    serviceEpoch: toHex(p.serviceEpoch),
    generation: p.generation,
  }
}

export function convertCoverage(p: LotusProto.LotusCoverage): LotusCoverage {
  return {
    fromHeight: p.fromHeight,
    throughHeight: p.throughHeight,
    complete: p.complete,
    scope: p.scope,
  }
}

function convertCapabilities(p: LotusProto.LotusCapabilities): LotusCapabilities {
  return {
    blocks: p.blocks,
    transactions: p.transactions,
    transactionWire: p.transactionWire,
    outputs: p.outputs,
    assets: p.assets,
    assetEvents: p.assetEvents,
    branches: p.branches,
    acceptedPool: p.acceptedPool,
    detachedHistory: p.detachedHistory,
    finality: p.finality,
  }
}

function convertLimits(p: LotusProto.LotusLimits): LotusLimits {
  return {
    requestBytes: p.requestBytes,
    responseBytes: p.responseBytes,
    pageSize: p.pageSize,
    cursorBytes: p.cursorBytes,
    wireChunkBytes: p.wireChunkBytes,
    examinedRecords: p.examinedRecords,
    keyReads: p.keyReads,
  }
}

export function convertStatusResponse(
  p: LotusProto.LotusStatusResponse,
  nodeUrl: string,
): LotusStatusResponse {
  return {
    ready: p.ready,
    reason: p.reason,
    ...(p.indexedAnchor ? { indexedAnchor: convertAnchor(p.indexedAnchor) } : {}),
    ...(p.authoritativeAnchor
      ? { authoritativeAnchor: convertAnchor(p.authoritativeAnchor) }
      : {}),
    serviceEpoch: toHex(p.serviceEpoch),
    ...(p.generation !== undefined ? { generation: p.generation } : {}),
    ...(p.binding ? { binding: convertBinding(p.binding) } : {}),
    ...(p.coverage ? { coverage: convertCoverage(p.coverage) } : {}),
    ...(p.capabilities ? { capabilities: convertCapabilities(p.capabilities) } : {}),
    ...(p.limits ? { limits: convertLimits(p.limits) } : {}),
    ...(p.feeRate
      ? {
          feeRate: {
            atomsPerKcu: p.feeRate.atomsPerKcu,
            floorAtomsPerKcu: p.feeRate.floorAtomsPerKcu,
            height: p.feeRate.height,
            ...(p.feeRate.blockId.length > 0 ? { blockId: toHex(p.feeRate.blockId) } : {}),
          },
        }
      : {}),
    ...(p.coinLifespan
      ? {
          coinLifespan: {
            height: p.coinLifespan.height,
            targetBlockIntervalSeconds: p.coinLifespan.targetBlockIntervalSeconds,
            minBlocks: p.coinLifespan.minBlocks,
            maxBlocks: p.coinLifespan.maxBlocks,
          },
        }
      : {}),
    ...(p.blockSizeLimit ? { blockSizeLimit: { ...p.blockSizeLimit } } : {}),
    ...(p.dustLimitAtoms !== undefined ? { dustLimitAtoms: p.dustLimitAtoms } : {}),
    ...(p.rentAtomsPerBlockQ32 !== undefined ? { rentAtomsPerBlockQ32: p.rentAtomsPerBlockQ32 } : {}),
    nodeUrl,
  }
}

function convertTxLocation(p: LotusProto.LotusTxLocation): LotusTxLocation {
  return {
    blockId: toHex(p.blockId),
    height: p.height,
    txIndex: p.txIndex,
    txid: toHex(p.txid),
    txhash: toHex(p.txhash),
  }
}

function convertSpendInfo(p: LotusProto.LotusSpendInfo): LotusSpendInfo {
  if (!p.transaction) {
    throw new Error('LotusSpendInfo missing transaction location')
  }
  return {
    transaction: convertTxLocation(p.transaction),
    inputIndex: p.inputIndex,
    expired: p.expired,
  }
}

function convertUnconfirmedSpend(p: LotusProto.LotusUnconfirmedSpend): LotusUnconfirmedSpend {
  const txStatus = convertTxStatus(p.txStatus, false)
  if (txStatus === 'confirmed') {
    throw new Error('Lotus Chronik returned a confirmed transaction as an unconfirmed spend')
  }
  return { txid: toHex(p.txid), inputIndex: p.inputIndex, txStatus }
}

export function convertOutputRecord(
  p: LotusProto.LotusOutputRecord,
  confirmedIndex = true,
): LotusOutputRecord {
  if (p.value > MAX_OUTPUT_AMOUNT) {
    throw new RangeError('Lotus output amount exceeds the consensus limit')
  }
  return {
    txid: toHex(p.txid),
    outIdx: p.outIdx,
    flags: p.flags,
    value: p.value,
    hasToken: p.hasToken,
    tokenId: toHex(p.tokenId),
    isBurn: p.isBurn,
    hasState: p.hasState,
    stateRoot: toHex(p.stateRoot),
    branches: p.branches.map(toHex),
    paths: p.paths.map(path => [...path.indices]),
    isLegacy: p.isLegacy,
    legacyScript: toHex(p.legacyScript),
    ...(p.creation ? { creation: convertTxLocation(p.creation) } : {}),
    ...(p.spend ? { spend: convertSpendInfo(p.spend) } : {}),
    txStatus: convertTxStatus(p.txStatus, confirmedIndex),
    ...(p.unconfirmedSpend ? { unconfirmedSpend: convertUnconfirmedSpend(p.unconfirmedSpend) } : {}),
    ...(p.expiryHeight !== undefined ? { expiryHeight: p.expiryHeight } : {}),
  }
}

function convertWireRange(p: LotusProto.LotusWireRange): LotusWireRange {
  return { offset: p.offset, length: p.length }
}

export function encodeBranchQueryInput(
  input: BranchQueryInput,
): LotusProto.BranchQueryRequest {
  return {
    anyBranch: (input.anyBranch ?? []).map(toBytes32),
    positions: (input.positions ?? []).map(pos => ({
      position: pos.position,
      roots: pos.roots.map(toBytes32),
    })),
    ...(input.pageSize !== undefined ? { pageSize: input.pageSize } : {}),
    cursor: input.cursor ?? '',
    ...(input.includeBurn !== undefined ? { includeBurn: input.includeBurn } : {}),
  }
}

function convertBranchMatch(p: LotusProto.BranchMatch, confirmedIndex: boolean): BranchMatch {
  if (!p.record) {
    throw new Error('BranchMatch missing record')
  }
  return {
    record: convertOutputRecord(p.record, confirmedIndex),
    matchingPositions: [...p.matchingPositions],
  }
}

export function convertBranchQueryResponse(
  p: LotusProto.BranchQueryResponse,
  nodeUrl: string,
): BranchQueryResponse {
  return {
    snapshotToken: p.snapshotToken,
    ...(p.snapshot ? { snapshot: convertSnapshot(p.snapshot) } : {}),
    ...(p.coverage ? { coverage: convertCoverage(p.coverage) } : {}),
    items: p.items.map(item => convertBranchMatch(item, true)),
    unconfirmedItems: p.unconfirmedItems.map(item => convertBranchMatch(item, false)),
    nextCursor: p.nextCursor,
    exhausted: p.exhausted,
    postingReads: p.postingReads,
    work: p.work,
    nodeUrl,
  }
}

export function convertOutputResponse(
  p: LotusProto.LotusOutputResponse,
  nodeUrl: string,
): LotusOutputResponse {
  return {
    snapshotToken: p.snapshotToken,
    ...(p.snapshot ? { snapshot: convertSnapshot(p.snapshot) } : {}),
    ...(p.coverage ? { coverage: convertCoverage(p.coverage) } : {}),
    ...(p.output ? { output: convertOutputRecord(p.output) } : {}),
    nodeUrl,
  }
}

function convertBlockHeaderLotus(p: LotusProto.LotusBlockHeader): LotusBlockHeader {
  return {
    prevId: toHex(p.prevId),
    bits: p.bits,
    time: p.time,
    nonce: p.nonce,
    version: p.version,
    size: p.size,
    height: p.height,
    txRoot: toHex(p.txRoot),
    stateRoot: toHex(p.stateRoot),
  }
}

function convertBlockSummary(p: LotusProto.LotusBlockSummary): LotusBlockSummary {
  if (p.txCount > MAX_BLOCK_TRANSACTIONS) {
    throw new RangeError('Lotus block transaction count exceeds the consensus limit')
  }
  return {
    blockId: toHex(p.blockId),
    prevId: toHex(p.prevId),
    height: p.height,
    time: p.time,
    size: p.size,
    txCount: p.txCount,
    status: p.status,
    confirmations: p.confirmations,
  }
}

function checkNativeBlockHeader(
  wire: Uint8Array,
  summary: LotusBlockSummary,
  header?: LotusBlockHeader,
): void {
  const summaryFields = ['prevId', 'time', 'size', 'height'] as const
  if (header && summaryFields.some(field => header[field] !== summary[field])) {
    throw new Error('Lotus block header does not match its summary')
  }
  if (wire.length === 0) return
  if (wire.length !== 134) throw new Error('Invalid Lotus block header length')

  const fields = new DataView(wire.buffer, wire.byteOffset, wire.byteLength)
  const prevId = toHex(wire.subarray(0, 32))
  const time = fields.getBigUint64(36, true) & 0xffff_ffff_ffffn
  const size = fields.getBigUint64(54, true)
  const height = fields.getBigUint64(62, true)
  if (summary.prevId !== prevId || summary.time !== time ||
      summary.size !== size || summary.height !== height) {
    throw new Error('Lotus block header does not match its summary')
  }
  if (header && (
    header.bits !== fields.getUint32(32, true) || header.nonce !== fields.getBigUint64(42, true) ||
    header.version !== fields.getUint32(50, true) || header.txRoot !== toHex(wire.subarray(70, 102)) ||
    header.stateRoot !== toHex(wire.subarray(102, 134))
  )) {
    throw new Error('Lotus block header fields do not match the wire bytes')
  }
}

function convertBlockDetail(p: LotusProto.LotusBlockDetail): LotusBlockDetail {
  if (!p.summary) {
    throw new Error('LotusBlockDetail missing summary')
  }
  const summary = convertBlockSummary(p.summary)
  const header = p.header ? convertBlockHeaderLotus(p.header) : undefined
  checkNativeBlockHeader(p.headerWire, summary, header)
  return {
    summary,
    headerWire: toHex(p.headerWire),
    bodyAvailability: p.bodyAvailability,
    finality: p.finality,
    ...(header ? { header } : {}),
  }
}

export function convertBlocksResponse(
  p: LotusProto.LotusBlocksResponse,
  nodeUrl: string,
): LotusBlocksResponse {
  return {
    snapshotToken: p.snapshotToken,
    ...(p.snapshot ? { snapshot: convertSnapshot(p.snapshot) } : {}),
    ...(p.coverage ? { coverage: convertCoverage(p.coverage) } : {}),
    items: p.items.map(convertBlockSummary),
    nextCursor: p.nextCursor,
    exhausted: p.exhausted,
    nodeUrl,
  }
}

export function convertBlockResponse(
  p: LotusProto.LotusBlockResponse,
  nodeUrl: string,
): LotusBlockResponse {
  return {
    snapshotToken: p.snapshotToken,
    ...(p.snapshot ? { snapshot: convertSnapshot(p.snapshot) } : {}),
    ...(p.coverage ? { coverage: convertCoverage(p.coverage) } : {}),
    ...(p.block ? { block: convertBlockDetail(p.block) } : {}),
    nodeUrl,
  }
}

function convertBlockTxLocation(
  p: LotusProto.LotusBlockTxLocation,
): LotusBlockTxLocation {
  return {
    blockId: toHex(p.blockId),
    height: p.height,
    txIndex: p.txIndex,
  }
}

function convertTxSummary(p: LotusProto.LotusTxSummary): LotusTxSummary {
  return {
    txid: toHex(p.txid),
    txhash: toHex(p.txhash),
    ...(p.location ? { location: convertBlockTxLocation(p.location) } : {}),
    status: p.status,
    confirmations: p.confirmations,
    inputCount: p.inputCount,
    outputCount: p.outputCount,
    wireSize: p.wireSize,
  }
}

function convertTxDetail(p: LotusProto.LotusTxDetail): LotusTxDetail {
  if (!p.summary) {
    throw new Error('LotusTxDetail missing summary')
  }
  return {
    summary: convertTxSummary(p.summary),
    lock: p.lock,
    coreAvailable: p.coreAvailable,
    witnessAvailable: p.witnessAvailable,
    wireAvailable: p.wireAvailable,
    finality: p.finality,
    accountingAvailability: p.accountingAvailability,
  }
}

export function convertBlockTxsResponse(
  p: LotusProto.LotusBlockTxsResponse,
  nodeUrl: string,
): LotusBlockTxsResponse {
  return {
    snapshotToken: p.snapshotToken,
    ...(p.snapshot ? { snapshot: convertSnapshot(p.snapshot) } : {}),
    ...(p.coverage ? { coverage: convertCoverage(p.coverage) } : {}),
    items: p.items.map(convertTxSummary),
    nextCursor: p.nextCursor,
    exhausted: p.exhausted,
    nodeUrl,
  }
}

export function convertTxResponse(
  p: LotusProto.LotusTxResponse,
  nodeUrl: string,
): LotusTxResponse {
  return {
    snapshotToken: p.snapshotToken,
    ...(p.snapshot ? { snapshot: convertSnapshot(p.snapshot) } : {}),
    ...(p.coverage ? { coverage: convertCoverage(p.coverage) } : {}),
    ...(p.tx ? { tx: convertTxDetail(p.tx) } : {}),
    nodeUrl,
  }
}

function convertTxInputRecord(p: LotusProto.LotusTxInputRecord): LotusTxInputRecord {
  return {
    inputIndex: p.inputIndex,
    flags: p.flags,
    kind: p.kind,
    prevTxid: toHex(p.prevTxid),
    prevIndex: p.prevIndex,
    sequence: p.sequence,
    ...(p.pathIndex !== undefined ? { pathIndex: p.pathIndex } : {}),
    witnessCount: p.witnessCount,
    ...(p.coinbaseData
      ? {
          coinbaseData: {
            present: p.coinbaseData.present,
            ...(p.coinbaseData.wireRef
              ? { wireRef: convertWireRange(p.coinbaseData.wireRef) }
              : {}),
          },
        }
      : {}),
    ...(p.resolvedCoin
      ? {
          resolvedCoin: {
            availability: p.resolvedCoin.availability,
            ...(p.resolvedCoin.output
              ? { output: convertOutputRecord(p.resolvedCoin.output) }
              : {}),
          },
        }
      : {}),
  }
}

export function convertTxInputsResponse(
  p: LotusProto.LotusTxInputsResponse,
  nodeUrl: string,
): LotusTxInputsResponse {
  return {
    snapshotToken: p.snapshotToken,
    ...(p.snapshot ? { snapshot: convertSnapshot(p.snapshot) } : {}),
    ...(p.coverage ? { coverage: convertCoverage(p.coverage) } : {}),
    items: p.items.map(convertTxInputRecord),
    nextCursor: p.nextCursor,
    exhausted: p.exhausted,
    nodeUrl,
  }
}

export function convertTxOutputsResponse(
  p: LotusProto.LotusTxOutputsResponse,
  nodeUrl: string,
): LotusTxOutputsResponse {
  return {
    snapshotToken: p.snapshotToken,
    ...(p.snapshot ? { snapshot: convertSnapshot(p.snapshot) } : {}),
    ...(p.coverage ? { coverage: convertCoverage(p.coverage) } : {}),
    items: p.items.map(item => convertOutputRecord(item)),
    nextCursor: p.nextCursor,
    exhausted: p.exhausted,
    nodeUrl,
  }
}

function convertWitnessRecord(p: LotusProto.LotusWitnessRecord): LotusWitnessRecord {
  return {
    witnessIndex: p.witnessIndex,
    ...(p.script ? { script: convertWireRange(p.script) } : {}),
    ...(p.siblings
      ? {
          siblings: {
            count: p.siblings.count,
            ...(p.siblings.tableRef
              ? { tableRef: convertWireRange(p.siblings.tableRef) }
              : {}),
          },
        }
      : {}),
    ...(p.arguments
      ? {
          arguments: {
            count: p.arguments.count,
            ...(p.arguments.tableRef
              ? { tableRef: convertWireRange(p.arguments.tableRef) }
              : {}),
          },
        }
      : {}),
  }
}

export function convertTxWitnessesResponse(
  p: LotusProto.LotusTxWitnessesResponse,
  nodeUrl: string,
): LotusTxWitnessesResponse {
  return {
    snapshotToken: p.snapshotToken,
    ...(p.snapshot ? { snapshot: convertSnapshot(p.snapshot) } : {}),
    ...(p.coverage ? { coverage: convertCoverage(p.coverage) } : {}),
    items: p.items.map(convertWitnessRecord),
    nextCursor: p.nextCursor,
    exhausted: p.exhausted,
    nodeUrl,
  }
}

export function convertTxWireResponse(
  p: LotusProto.LotusTxWireResponse,
  nodeUrl: string,
): LotusTxWireResponse {
  return {
    snapshotToken: p.snapshotToken,
    ...(p.snapshot ? { snapshot: convertSnapshot(p.snapshot) } : {}),
    ...(p.coverage ? { coverage: convertCoverage(p.coverage) } : {}),
    txid: toHex(p.txid),
    txhash: toHex(p.txhash),
    totalBytes: p.totalBytes,
    offset: p.offset,
    wireBytes: toHex(p.wireBytes),
    ...(p.nextOffset !== undefined ? { nextOffset: p.nextOffset } : {}),
    nodeUrl,
  }
}

function convertAssetMetadata(p: LotusProto.LotusAssetMetadata): LotusAssetMetadata {
  return {
    availability: p.availability,
    ...(p.name !== undefined ? { name: p.name } : {}),
    ...(p.symbol !== undefined ? { symbol: p.symbol } : {}),
    ...(p.decimals !== undefined ? { decimals: p.decimals } : {}),
    ...(p.issuer !== undefined ? { issuer: p.issuer } : {}),
    ...(p.mintCap !== undefined ? { mintCap: p.mintCap } : {}),
  }
}

function convertAssetSummary(p: LotusProto.LotusAssetSummary): LotusAssetSummary {
  return {
    tokenId: toHex(p.tokenId),
    ...(p.firstSeen ? { firstSeen: convertTxLocation(p.firstSeen) } : {}),
    eventCount: p.eventCount,
    outputCount: p.outputCount,
    ...(p.metadata ? { metadata: convertAssetMetadata(p.metadata) } : {}),
    ...(p.supply ? { supply: { availability: p.supply.availability } } : {}),
  }
}

function convertAssetEvent(p: LotusProto.LotusAssetEvent): LotusAssetEvent {
  return {
    tokenId: toHex(p.tokenId),
    ...(p.location ? { location: convertTxLocation(p.location) } : {}),
    spentUnits: p.spentUnits,
    outputUnits: p.outputUnits,
    explicitBurnUnits: p.explicitBurnUnits,
    mintedUnits: p.mintedUnits,
    implicitBurnUnits: p.implicitBurnUnits,
    hasMintInput: p.hasMintInput,
  }
}

export function convertAssetsResponse(
  p: LotusProto.LotusAssetsResponse,
  nodeUrl: string,
): LotusAssetsResponse {
  return {
    snapshotToken: p.snapshotToken,
    ...(p.snapshot ? { snapshot: convertSnapshot(p.snapshot) } : {}),
    ...(p.coverage ? { coverage: convertCoverage(p.coverage) } : {}),
    items: p.items.map(convertAssetSummary),
    nextCursor: p.nextCursor,
    exhausted: p.exhausted,
    nodeUrl,
  }
}

export function convertAssetResponse(
  p: LotusProto.LotusAssetResponse,
  nodeUrl: string,
): LotusAssetResponse {
  return {
    snapshotToken: p.snapshotToken,
    ...(p.snapshot ? { snapshot: convertSnapshot(p.snapshot) } : {}),
    ...(p.coverage ? { coverage: convertCoverage(p.coverage) } : {}),
    ...(p.asset ? { asset: convertAssetSummary(p.asset) } : {}),
    nodeUrl,
  }
}

export function convertAssetEventsResponse(
  p: LotusProto.LotusAssetEventsResponse,
  nodeUrl: string,
): LotusAssetEventsResponse {
  return {
    snapshotToken: p.snapshotToken,
    ...(p.snapshot ? { snapshot: convertSnapshot(p.snapshot) } : {}),
    ...(p.coverage ? { coverage: convertCoverage(p.coverage) } : {}),
    items: p.items.map(convertAssetEvent),
    nextCursor: p.nextCursor,
    exhausted: p.exhausted,
    nodeUrl,
  }
}

export function convertAssetOutputsResponse(
  p: LotusProto.LotusAssetOutputsResponse,
  nodeUrl: string,
): LotusAssetOutputsResponse {
  return {
    snapshotToken: p.snapshotToken,
    ...(p.snapshot ? { snapshot: convertSnapshot(p.snapshot) } : {}),
    ...(p.coverage ? { coverage: convertCoverage(p.coverage) } : {}),
    items: p.items.map(item => convertOutputRecord(item)),
    nextCursor: p.nextCursor,
    exhausted: p.exhausted,
    nodeUrl,
  }
}
