// Ergonomic TypeScript types for @givelotus/chronik-client
// (hex strings for hashes/bytes, native bigint for 64-bit integers).

// --- Core Chronik Types ---

export interface BlockchainInfo {
  readonly tipHash: string
  readonly tipHeight: number
}

export interface ChronikInfo {
  readonly version: string
}

export interface BlockInfo {
  readonly hash: string
  readonly prevHash: string
  readonly height: number
  readonly nBits: number
  readonly timestamp: bigint
  readonly isFinal: boolean
  readonly blockSize: bigint
  readonly numTxs: bigint
  readonly numInputs: bigint
  readonly numOutputs: bigint
  readonly sumInputSats: bigint
  readonly sumCoinbaseOutputSats: bigint
  readonly sumNormalOutputSats: bigint
  readonly sumBurnedSats: bigint
}

export interface Block {
  readonly blockInfo: BlockInfo
}

export interface BlockHeader {
  readonly rawHeader: string
  readonly root: string
  readonly branch: readonly string[]
}

export interface OutPoint {
  readonly txid: string
  readonly outIdx: number
}

export interface SpentBy {
  readonly txid: string
  readonly inputIdx: number
}

export interface BlockMetadata {
  readonly height: number
  readonly hash: string
  readonly timestamp: bigint
  readonly isFinal: boolean
}

export interface TokenInfo {
  readonly tokenId: string
  readonly tokenType: { readonly protocol: 'SLP' | 'ALP'; readonly type: number }
  readonly genesisInfo?: {
    readonly tokenTicker: string
    readonly tokenName: string
    readonly url: string
    readonly hash: string
    readonly mintVaultScripthash: string
    readonly data: string
    readonly authPubkey: string
    readonly decimals: number
  }
  readonly block?: BlockMetadata
  readonly timeFirstSeen: bigint
}

export interface Token {
  readonly tokenId: string
  /** Native Lotus token coins carry a token ID and quantity without an SLP or ALP type. */
  readonly tokenType?: { readonly protocol: 'SLP' | 'ALP'; readonly type: number }
  readonly entryIdx: number
  readonly atoms: bigint
  readonly isMintBaton: boolean
}

export interface TxInput {
  readonly prevOut: OutPoint
  readonly inputScript: string
  readonly outputScript: string
  readonly sats: bigint
  readonly sequenceNo: number
  readonly token?: Token
  readonly isLegacy: boolean
  /** Present when the input took a coin under the expiry rule. */
  readonly expiredSpend?: boolean
  /** A mint names a token in prevOut and spends no coin. */
  readonly isMint?: boolean
}

export interface TxOutput {
  readonly sats: bigint
  readonly outputScript: string
  readonly spentBy?: SpentBy
  readonly token?: Token
  readonly stateRoot: string
  readonly isLegacy: boolean
}

/** Query-time transaction status at the answering node. */
export type TxStatus = 'unconfirmed' | 'frozen' | 'confirmed'

export interface Tx {
  readonly txid: string
  readonly version: number
  readonly inputs: readonly TxInput[]
  readonly outputs: readonly TxOutput[]
  readonly lockTime: number
  readonly block?: BlockMetadata
  readonly timeFirstSeen: bigint
  readonly size: number
  readonly isCoinbase: boolean
  readonly isFinal: boolean
  readonly txStatus: TxStatus
}

export interface ScriptUtxo {
  readonly outpoint: OutPoint
  readonly blockHeight: number
  readonly isCoinbase: boolean
  readonly sats: bigint
  readonly isFinal: boolean
  readonly token?: Token
  readonly isLegacy: boolean
  readonly txStatus: TxStatus
  /**
   * Expiry height of this coin, from the node's record of it: from a block at this height on,
   * anyone may spend it. Absent while the UTXO is unconfirmed.
   */
  readonly expiryHeight?: bigint
}

export interface ScriptUtxos {
  readonly script: string
  readonly utxos: readonly ScriptUtxo[]
}

/** Script groups served by the HTTP routes. */
export type ScriptType = 'p2pkh' | 'p2sh' | 'p2pk' | 'other' | 'branch' | 'taproot' | 'asset'

export interface ScriptRef {
  readonly scriptType: ScriptType
  readonly payload: string
}

export interface ScriptBatchUtxosRow {
  readonly script: ScriptRef
  readonly utxos: ScriptUtxos
}

export interface ScriptBatchSummaryRow {
  readonly script: ScriptRef
  readonly numTxs: number
  readonly numUtxos: number
  readonly latestTx?: Tx
}

export interface Utxo {
  readonly outpoint: OutPoint
  readonly blockHeight: number
  readonly isCoinbase: boolean
  readonly sats: bigint
  readonly script: string
  readonly isFinal: boolean
  readonly token?: Token
  readonly isLegacy: boolean
  readonly txStatus: TxStatus
  /**
   * Expiry height of this coin, from the node's record of it: from a block at this height on,
   * anyone may spend it. Absent while the UTXO is unconfirmed.
   */
  readonly expiryHeight?: bigint
}

export interface TxHistoryPage {
  readonly txs: readonly Tx[]
  readonly numPages: number
  readonly numTxs: number
}

export interface BroadcastTxResponse {
  readonly txid: string
}

export interface BroadcastTxsResponse {
  readonly txids: readonly string[]
}

export interface RawTx {
  readonly rawTx: string
}

// --- Lotus Confirmed-Index & Explorer Types ---

export interface LotusAnchor {
  readonly blockId: string
  readonly height: bigint
}

export interface LotusBinding {
  readonly chainId: string
  readonly genesis: string
  readonly profileId: string
}

export interface LotusSnapshot {
  readonly chainId: string
  readonly genesis: string
  readonly profileId: string
  readonly tip: string
  readonly height: bigint
  readonly serviceEpoch: string
  readonly generation: bigint
}

export interface LotusCoverage {
  readonly fromHeight: bigint
  readonly throughHeight: bigint
  readonly complete: boolean
  readonly scope: string
}

export interface LotusCapabilities {
  readonly blocks: boolean
  readonly transactions: boolean
  readonly transactionWire: boolean
  readonly outputs: boolean
  readonly assets: boolean
  readonly assetEvents: boolean
  readonly branches: boolean
  readonly acceptedPool: boolean
  readonly detachedHistory: boolean
  readonly finality: boolean
}

export interface LotusLimits {
  readonly requestBytes: bigint
  readonly responseBytes: bigint
  readonly pageSize: bigint
  readonly cursorBytes: bigint
  readonly wireChunkBytes: bigint
  readonly examinedRecords: bigint
  readonly keyReads: bigint
}

/** Relay fee rate for a transaction entering the next block. */
export interface LotusFeeRate {
  /** Atoms per 1,000 cost units. */
  readonly atomsPerKcu: bigint
  readonly floorAtomsPerKcu: bigint
  /** Height of the tip the rate was computed on. */
  readonly height: bigint
  /** Digest of the tip used to compute the rate, absent on older nodes. */
  readonly blockId?: string
}

/**
 * How long coins live on the node's network, with what turns an expiry height into a time.
 * For the current indexed rent use the status response's `rentAtomsPerBlockQ32`.
 */
export interface LotusCoinLifespan {
  /** Height of the node's tip when this was read. */
  readonly height: bigint
  /** Seconds the network aims to leave between blocks. */
  readonly targetBlockIntervalSeconds: number
  /** Blocks every coin lives, whatever fee its transaction paid. */
  readonly minBlocks: bigint
  /** The most blocks a coin can live; also what a coinbase coin lives. */
  readonly maxBlocks: bigint
}

export interface LotusBlockSizeLimit {
  readonly limit: bigint
  readonly median: bigint
  readonly window: number
  readonly height: bigint
}

export interface LotusStatusResponse {
  readonly ready: boolean
  readonly reason: string
  readonly indexedAnchor?: LotusAnchor
  readonly authoritativeAnchor?: LotusAnchor
  readonly serviceEpoch: string
  readonly generation?: bigint
  readonly binding?: LotusBinding
  readonly coverage?: LotusCoverage
  readonly capabilities?: LotusCapabilities
  readonly limits?: LotusLimits
  /**
   * The fee rate the node asks of a transaction entering the next block. Absent when the
   * node cannot price (or predates the field); a wallet must not assume a rate then.
   */
  readonly feeRate?: LotusFeeRate
  /**
   * The node's coin lifespan rule and tip height. Absent when the node reports none (or
   * predates the field); a wallet cannot tell how long its coins live then.
   */
  readonly coinLifespan?: LotusCoinLifespan
  readonly blockSizeLimit?: LotusBlockSizeLimit
  readonly dustLimitAtoms?: bigint
  /** Indexed rent in atoms per coin per block, scaled by 2^32. */
  readonly rentAtomsPerBlockQ32?: string
  /** Node URL that served this response. */
  readonly nodeUrl: string
}

export interface LotusTxLocation {
  readonly blockId: string
  readonly height: bigint
  readonly txIndex: number
  readonly txid: string
  readonly txhash: string
}

export interface LotusSpendInfo {
  readonly transaction: LotusTxLocation
  readonly inputIndex: number
  /**
   * True when the spending input took the coin under the expiry rule, without satisfying
   * its script: someone claimed it after its expiry height.
   */
  readonly expired: boolean
}

export interface LotusOutputRecord {
  readonly txid: string
  readonly outIdx: number
  readonly flags: number
  readonly value: bigint
  readonly hasToken: boolean
  readonly tokenId: string
  readonly isBurn: boolean
  readonly hasState: boolean
  readonly stateRoot: string
  readonly branches: readonly string[]
  readonly paths: readonly (readonly number[])[]
  readonly isLegacy: boolean
  readonly legacyScript: string
  readonly creation?: LotusTxLocation
  readonly spend?: LotusSpendInfo
  /** Query-time status of the transaction that created the output. */
  readonly txStatus: TxStatus
  /** An in-memory spend observed by the node serving the page. */
  readonly unconfirmedSpend?: LotusUnconfirmedSpend
  /**
   * Expiry height of this coin, from the node's record of it. Until this height only the
   * coin's own script can spend it; from a block at this height on, anyone may. Present only
   * for a coin the node holds unspent.
   */
  readonly expiryHeight?: bigint
}

export interface LotusUnconfirmedSpend {
  readonly txid: string
  readonly inputIndex: number
  readonly txStatus: Exclude<TxStatus, 'confirmed'>
}

export interface LotusWireRange {
  readonly offset: bigint
  readonly length: bigint
}

export interface BranchPositionClauseInput {
  readonly position: number
  /** 32-byte branch roots as 64-char hex strings or Uint8Array. */
  readonly roots: readonly (string | Uint8Array)[]
}

export interface BranchQueryInput {
  /** 32-byte branch roots as 64-char hex strings or Uint8Array. */
  readonly anyBranch?: readonly (string | Uint8Array)[]
  readonly positions?: readonly BranchPositionClauseInput[]
  readonly pageSize?: number
  readonly cursor?: string
  readonly includeBurn?: boolean
}

export interface BranchMatch {
  readonly record: LotusOutputRecord
  readonly matchingPositions: readonly number[]
}

export interface LotusSnapshotMeta {
  readonly snapshotToken: string
  readonly snapshot?: LotusSnapshot
  readonly coverage?: LotusCoverage
  /** Normalized URL of the node that served this snapshot response. */
  readonly nodeUrl: string
}

export interface BranchQueryResponse extends LotusSnapshotMeta {
  readonly items: readonly BranchMatch[]
  /** The complete mempool matches on the first page, separate from the pinned confirmed view. */
  readonly unconfirmedItems: readonly BranchMatch[]
  readonly nextCursor: string
  readonly exhausted: boolean
  readonly postingReads: bigint
  readonly work: bigint
}

export interface LotusOutputResponse extends LotusSnapshotMeta {
  readonly output?: LotusOutputRecord
}

export interface LotusBlockHeader {
  readonly prevId: string
  readonly bits: number
  readonly time: bigint
  readonly nonce: bigint
  readonly version: number
  readonly size: bigint
  readonly height: bigint
  readonly txRoot: string
  readonly stateRoot: string
}

export interface LotusBlockSummary {
  readonly blockId: string
  readonly prevId: string
  readonly height: bigint
  readonly time: bigint
  readonly size: bigint
  readonly txCount: number
  readonly status: string
  readonly confirmations: bigint
}

export interface LotusBlockDetail {
  readonly summary: LotusBlockSummary
  readonly headerWire: string
  readonly bodyAvailability: string
  readonly finality: string
  readonly header?: LotusBlockHeader
}

export interface LotusBlocksResponse extends LotusSnapshotMeta {
  readonly items: readonly LotusBlockSummary[]
  readonly nextCursor: string
  readonly exhausted: boolean
}

export interface LotusBlockResponse extends LotusSnapshotMeta {
  readonly block?: LotusBlockDetail
}

export interface LotusBlockTxLocation {
  readonly blockId: string
  readonly height: bigint
  readonly txIndex: number
}

export interface LotusTxSummary {
  readonly txid: string
  readonly txhash: string
  readonly location?: LotusBlockTxLocation
  readonly status: string
  readonly confirmations: bigint
  readonly inputCount: number
  readonly outputCount: number
  readonly wireSize: bigint
}

export interface LotusTxDetail {
  readonly summary: LotusTxSummary
  readonly lock: bigint
  readonly coreAvailable: boolean
  readonly witnessAvailable: boolean
  readonly wireAvailable: boolean
  readonly finality: string
  readonly accountingAvailability: string
}

export interface LotusBlockTxsResponse extends LotusSnapshotMeta {
  readonly items: readonly LotusTxSummary[]
  readonly nextCursor: string
  readonly exhausted: boolean
}

export interface LotusTxResponse extends LotusSnapshotMeta {
  readonly tx?: LotusTxDetail
}

export interface LotusCoinbaseData {
  readonly present: boolean
  readonly wireRef?: LotusWireRange
}

export interface LotusResolvedCoin {
  readonly availability: string
  readonly output?: LotusOutputRecord
}

export interface LotusTxInputRecord {
  readonly inputIndex: number
  readonly flags: number
  readonly kind: string
  readonly prevTxid: string
  readonly prevIndex: number
  readonly sequence: number
  readonly pathIndex?: number
  readonly witnessCount: number
  readonly coinbaseData?: LotusCoinbaseData
  readonly resolvedCoin?: LotusResolvedCoin
}

export interface LotusTxInputsResponse extends LotusSnapshotMeta {
  readonly items: readonly LotusTxInputRecord[]
  readonly nextCursor: string
  readonly exhausted: boolean
}

export interface LotusTxOutputsResponse extends LotusSnapshotMeta {
  readonly items: readonly LotusOutputRecord[]
  readonly nextCursor: string
  readonly exhausted: boolean
}

export interface LotusWitnessTableRef {
  readonly count: number
  readonly tableRef?: LotusWireRange
}

export interface LotusWitnessRecord {
  readonly witnessIndex: number
  readonly script?: LotusWireRange
  readonly siblings?: LotusWitnessTableRef
  readonly arguments?: LotusWitnessTableRef
}

export interface LotusTxWitnessesResponse extends LotusSnapshotMeta {
  readonly items: readonly LotusWitnessRecord[]
  readonly nextCursor: string
  readonly exhausted: boolean
}

export interface LotusTxWireResponse extends LotusSnapshotMeta {
  readonly txid: string
  readonly txhash: string
  readonly totalBytes: bigint
  readonly offset: bigint
  readonly wireBytes: string
  readonly nextOffset?: bigint
}

export interface LotusAssetMetadata {
  readonly availability: string
  readonly name?: string
  readonly symbol?: string
  readonly decimals?: number
  readonly issuer?: string
  readonly mintCap?: string
}

export interface LotusAssetSupply {
  readonly availability: string
}

export interface LotusAssetSummary {
  readonly tokenId: string
  readonly firstSeen?: LotusTxLocation
  readonly eventCount: bigint
  readonly outputCount: bigint
  readonly metadata?: LotusAssetMetadata
  readonly supply?: LotusAssetSupply
}

export interface LotusAssetEvent {
  readonly tokenId: string
  readonly location?: LotusTxLocation
  readonly spentUnits: string
  readonly outputUnits: string
  readonly explicitBurnUnits: string
  readonly mintedUnits: string
  readonly implicitBurnUnits: string
  readonly hasMintInput: boolean
}

export interface LotusAssetsResponse extends LotusSnapshotMeta {
  readonly items: readonly LotusAssetSummary[]
  readonly nextCursor: string
  readonly exhausted: boolean
}

export interface LotusAssetResponse extends LotusSnapshotMeta {
  readonly asset?: LotusAssetSummary
}

export interface LotusAssetEventsResponse extends LotusSnapshotMeta {
  readonly items: readonly LotusAssetEvent[]
  readonly nextCursor: string
  readonly exhausted: boolean
}

export interface LotusAssetOutputsResponse extends LotusSnapshotMeta {
  readonly items: readonly LotusOutputRecord[]
  readonly nextCursor: string
  readonly exhausted: boolean
}

export interface LotusQueryOptions {
  readonly snapshotToken?: string
  readonly pinnedNodeUrl?: string
  readonly signal?: AbortSignal
  readonly headers?: Readonly<Record<string, string>>
}

export interface LotusListQueryParams extends LotusQueryOptions {
  readonly pageSize?: number
  readonly cursor?: string
}

export interface LotusWireQueryParams extends LotusQueryOptions {
  readonly offset?: number | bigint
  readonly length?: number | bigint
}
