/**
 * Explorer JSON gateway (`/api/v1/explorer/*`) encoder and decoder.
 *
 * Every network's Explorer JSON API formats standalone 32-byte hashes (block IDs,
 * genesis hashes, transaction IDs, txhashes, token IDs, state roots, and output
 * branch roots) in byte-reversed RPC display order. This module converts between
 * that text boundary and the client's digest-order representation via {@link reverseHex32}.
 */
import { reverseHex32, toHex } from './hex.js'
import type {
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
  LotusWitnessTableRef,
  TxStatus,
} from './types.js'

const textDecoder = new TextDecoder()
const HEX_64_RE = /^[0-9a-fA-F]{64}$/
const MAX_OUTPUT_AMOUNT = 1n << 62n

interface JsonRecord {
  readonly [key: string]: unknown
}

function parseJsonObject(bytes: Uint8Array, label: string): JsonRecord {
  const parsed: unknown = JSON.parse(textDecoder.decode(bytes))
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Explorer gateway returned invalid ${label} JSON`)
  }
  return parsed as JsonRecord
}

function asObject(value: unknown, label: string): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Explorer gateway ${label} must be an object`)
  }
  return value as JsonRecord
}

function optionalObject(value: unknown, label: string): JsonRecord | undefined {
  if (value === undefined || value === null) return undefined
  return asObject(value, label)
}

function asString(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new Error(`Explorer gateway ${label} must be a string`)
  }
  return value
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function asBigInt(value: unknown, label: string): bigint {
  if (typeof value === 'bigint') return value
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return BigInt(value)
  }
  if (typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value)) {
    return BigInt(value)
  }
  throw new Error(`Explorer gateway ${label} must be an unsigned decimal integer`)
}

function optionalBigInt(value: unknown, label: string): bigint | undefined {
  if (value === undefined || value === null || value === '') return undefined
  return asBigInt(value, label)
}

function asNumber(value: unknown, label: string): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return value
  }
  if (typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value)) {
    const n = Number(value)
    if (Number.isSafeInteger(n)) return n
  }
  throw new Error(`Explorer gateway ${label} must be a non-negative integer`)
}

function fromGatewayHash(value: unknown, label: string): string {
  const raw = asString(value, label).toLowerCase()
  if (!HEX_64_RE.test(raw)) {
    throw new Error(`Explorer gateway ${label} must be a 32-byte hex hash`)
  }
  return reverseHex32(raw)
}

function fromGatewayHashOrEmpty(value: unknown, label: string): string {
  if (value === undefined || value === null || value === '') return ''
  return fromGatewayHash(value, label)
}

function asIdentifierHex(value: unknown, label: string): string {
  const raw = asString(value, label).toLowerCase()
  if (!HEX_64_RE.test(raw)) {
    throw new Error(`Explorer gateway ${label} must be a 32-byte hex identifier`)
  }
  return raw
}

export function toGatewayHash(input: string | Uint8Array): string {
  const hex = (typeof input === 'string' ? input : toHex(input)).toLowerCase()
  return reverseHex32(hex)
}

export function encodeGatewayBranchQueryInput(input: BranchQueryInput): string {
  const payload: Record<string, unknown> = {}
  if (input.anyBranch && input.anyBranch.length > 0) {
    payload.any_branch = input.anyBranch.map(toGatewayHash)
  }
  if (input.positions && input.positions.length > 0) {
    payload.positions = input.positions.map(pos => ({
      position: String(pos.position),
      roots: pos.roots.map(toGatewayHash),
    }))
  }
  if (input.pageSize !== undefined) {
    payload.page_size = String(input.pageSize)
  }
  if (input.cursor) {
    payload.cursor = input.cursor
  }
  if (input.includeBurn !== undefined) {
    payload.include_burn = input.includeBurn
  }
  return JSON.stringify(payload)
}

function decodeBinding(raw: unknown): LotusBinding {
  const obj = asObject(raw, 'binding')
  return {
    chainId: asIdentifierHex(obj.chain_id, 'binding.chain_id'),
    genesis: fromGatewayHash(obj.genesis, 'binding.genesis'),
    profileId: asIdentifierHex(obj.profile_id, 'binding.profile_id'),
  }
}

function decodeAnchor(raw: unknown, label: string): LotusAnchor {
  const obj = asObject(raw, label)
  return {
    height: asBigInt(obj.height, `${label}.height`),
    blockId: fromGatewayHash(obj.block_id, `${label}.block_id`),
  }
}

function decodeCoverage(raw: unknown): LotusCoverage {
  const obj = asObject(raw, 'coverage')
  return {
    scope: typeof obj.scope === 'string' ? obj.scope : '',
    fromHeight: asBigInt(obj.from_height ?? '0', 'coverage.from_height'),
    throughHeight: asBigInt(obj.through_height ?? '0', 'coverage.through_height'),
    complete: asBoolean(obj.complete),
  }
}

function decodeSnapshot(raw: unknown): LotusSnapshot {
  const obj = asObject(raw, 'snapshot')
  return {
    chainId: asIdentifierHex(obj.chain_id, 'snapshot.chain_id'),
    genesis: fromGatewayHash(obj.genesis, 'snapshot.genesis'),
    profileId: asIdentifierHex(obj.profile_id, 'snapshot.profile_id'),
    tip: fromGatewayHash(obj.tip, 'snapshot.tip'),
    height: asBigInt(obj.height, 'snapshot.height'),
    serviceEpoch: typeof obj.service_epoch === 'string' ? obj.service_epoch : '',
    generation: asBigInt(obj.generation ?? '0', 'snapshot.generation'),
  }
}

function decodeCapabilities(raw: unknown): LotusCapabilities {
  const obj = asObject(raw, 'capabilities')
  return {
    blocks: asBoolean(obj.blocks),
    transactions: asBoolean(obj.transactions),
    branches: asBoolean(obj.branches),
    outputs: asBoolean(obj.outputs),
    assets: asBoolean(obj.assets),
    assetEvents: asBoolean(obj.asset_events),
    transactionWire: asBoolean(obj.transaction_wire),
    detachedHistory: asBoolean(obj.detached_history),
    acceptedPool: asBoolean(obj.accepted_pool),
    finality: asBoolean(obj.finality),
  }
}

function decodeLimits(raw: unknown): LotusLimits {
  const obj = asObject(raw, 'limits')
  return {
    pageSize: asBigInt(obj.page_size ?? '0', 'limits.page_size'),
    requestBytes: asBigInt(obj.request_bytes ?? '0', 'limits.request_bytes'),
    responseBytes: asBigInt(obj.response_bytes ?? '0', 'limits.response_bytes'),
    wireChunkBytes: asBigInt(obj.wire_chunk_bytes ?? '0', 'limits.wire_chunk_bytes'),
    cursorBytes: asBigInt(obj.cursor_bytes ?? '0', 'limits.cursor_bytes'),
    keyReads: asBigInt(obj.key_reads ?? '0', 'limits.key_reads'),
    examinedRecords: asBigInt(obj.examined_records ?? '0', 'limits.examined_records'),
  }
}

function decodeTxStatus(raw: unknown, confirmedIndex: boolean): TxStatus {
  if (raw === 'confirmed' || raw === 'TX_STATUS_CONFIRMED' || raw === 2) return 'confirmed'
  if (raw === 'frozen' || raw === 'TX_STATUS_FROZEN' || raw === 3) return 'frozen'
  if (raw === 'unconfirmed' || raw === 'TX_STATUS_UNCONFIRMED' || raw === 1) return 'unconfirmed'
  return confirmedIndex ? 'confirmed' : 'unconfirmed'
}

function decodeTxLocation(raw: unknown, label: string): LotusTxLocation {
  const obj = asObject(raw, label)
  return {
    blockId: fromGatewayHashOrEmpty(obj.block_id, `${label}.block_id`),
    height: asBigInt(obj.height, `${label}.height`),
    txIndex: asNumber(obj.tx_index, `${label}.tx_index`),
    txid: fromGatewayHashOrEmpty(obj.txid, `${label}.txid`),
    txhash: fromGatewayHashOrEmpty(obj.txhash, `${label}.txhash`),
  }
}

function decodeSpendInfo(raw: unknown): LotusSpendInfo {
  const obj = asObject(raw, 'spend')
  return {
    transaction: decodeTxLocation(obj.transaction, 'spend.transaction'),
    inputIndex: asNumber(obj.input_index, 'spend.input_index'),
    expired: asBoolean(obj.expired),
  }
}

function decodeUnconfirmedSpend(raw: unknown): LotusUnconfirmedSpend {
  const obj = asObject(raw, 'unconfirmed_spend')
  const txStatus = decodeTxStatus(obj.tx_status, false)
  if (txStatus === 'confirmed') {
    throw new Error('Explorer gateway returned a confirmed transaction as an unconfirmed spend')
  }
  return {
    txid: fromGatewayHash(obj.txid, 'unconfirmed_spend.txid'),
    inputIndex: asNumber(obj.input_index, 'unconfirmed_spend.input_index'),
    txStatus,
  }
}

function decodeOutputRecord(raw: unknown, confirmedIndex = true): LotusOutputRecord {
  const obj = asObject(raw, 'record')
  const value = asBigInt(obj.value, 'record.value')
  if (value > MAX_OUTPUT_AMOUNT) {
    throw new RangeError('Lotus output amount exceeds the consensus limit')
  }
  const branchesRaw = Array.isArray(obj.branches) ? obj.branches : []
  const pathsRaw = Array.isArray(obj.paths) ? obj.paths : []
  const creation = optionalObject(obj.creation, 'record.creation')
  const spend = optionalObject(obj.spend, 'record.spend')
  const unconfirmedSpend = optionalObject(obj.unconfirmed_spend, 'record.unconfirmed_spend')
  const expiryHeight = optionalBigInt(obj.expiry_height, 'record.expiry_height')

  return {
    txid: fromGatewayHash(obj.txid, 'record.txid'),
    outIdx: asNumber(obj.out_idx, 'record.out_idx'),
    flags: asNumber(obj.flags ?? '0', 'record.flags'),
    value,
    hasToken: asBoolean(obj.has_token),
    tokenId: fromGatewayHashOrEmpty(obj.token_id, 'record.token_id'),
    isBurn: asBoolean(obj.is_burn),
    hasState: asBoolean(obj.has_state),
    stateRoot: fromGatewayHashOrEmpty(obj.state_root, 'record.state_root'),
    branches: branchesRaw.map((b, idx) => fromGatewayHash(b, `record.branches[${idx}]`)),
    paths: pathsRaw.map((p, idx) => {
      if (!Array.isArray(p)) {
        throw new Error(`Explorer gateway record.paths[${idx}] must be an array`)
      }
      return p.map((step, sIdx) => asNumber(step, `record.paths[${idx}][${sIdx}]`))
    }),
    isLegacy: asBoolean(obj.is_legacy),
    legacyScript: typeof obj.legacy_script === 'string' ? obj.legacy_script.toLowerCase() : '',
    ...(creation ? { creation: decodeTxLocation(creation, 'record.creation') } : {}),
    ...(spend ? { spend: decodeSpendInfo(spend) } : {}),
    txStatus: decodeTxStatus(obj.tx_status, confirmedIndex),
    ...(unconfirmedSpend ? { unconfirmedSpend: decodeUnconfirmedSpend(unconfirmedSpend) } : {}),
    ...(expiryHeight !== undefined ? { expiryHeight } : {}),
  }
}

function decodeBranchMatch(raw: unknown, confirmedIndex: boolean): BranchMatch {
  const obj = asObject(raw, 'branch_match')
  const matchingRaw = Array.isArray(obj.matching_positions) ? obj.matching_positions : []
  return {
    record: decodeOutputRecord(obj.record, confirmedIndex),
    matchingPositions: matchingRaw.map((pos, idx) =>
      asNumber(pos, `branch_match.matching_positions[${idx}]`),
    ),
  }
}

function decodeSnapshotMeta(envelope: JsonRecord, nodeUrl: string) {
  const snapshotToken =
    typeof envelope.snapshot_token === 'string' ? envelope.snapshot_token : ''
  const snapshot = optionalObject(envelope.snapshot, 'snapshot')
  const coverage = optionalObject(envelope.coverage, 'coverage')
  return {
    snapshotToken,
    ...(snapshot ? { snapshot: decodeSnapshot(snapshot) } : {}),
    ...(coverage ? { coverage: decodeCoverage(coverage) } : {}),
    nodeUrl,
  }
}

export function decodeGatewayStatusResponse(
  bytes: Uint8Array,
  nodeUrl: string,
): LotusStatusResponse {
  const obj = parseJsonObject(bytes, 'status')
  const indexedAnchor = optionalObject(obj.indexed_anchor, 'indexed_anchor')
  const authoritativeAnchor = optionalObject(obj.authoritative_anchor, 'authoritative_anchor')
  const binding = optionalObject(obj.binding, 'binding')
  const coverage = optionalObject(obj.coverage, 'coverage')
  const capabilities = optionalObject(obj.capabilities, 'capabilities')
  const limits = optionalObject(obj.limits, 'limits')
  const feeRate = optionalObject(obj.fee_rate, 'fee_rate')
  const coinLifespan = optionalObject(obj.coin_lifespan, 'coin_lifespan')
  const blockSizeLimit = optionalObject(obj.block_size_limit, 'block_size_limit')
  const generation = optionalBigInt(obj.generation, 'generation')
  const dustLimitAtoms = optionalBigInt(obj.dust_limit_atoms, 'dust_limit_atoms')

  return {
    ready: asBoolean(obj.ready),
    reason: typeof obj.reason === 'string' ? obj.reason : '',
    ...(indexedAnchor ? { indexedAnchor: decodeAnchor(indexedAnchor, 'indexed_anchor') } : {}),
    ...(authoritativeAnchor
      ? { authoritativeAnchor: decodeAnchor(authoritativeAnchor, 'authoritative_anchor') }
      : {}),
    serviceEpoch: typeof obj.service_epoch === 'string' ? obj.service_epoch : '',
    ...(generation !== undefined ? { generation } : {}),
    ...(binding ? { binding: decodeBinding(binding) } : {}),
    ...(coverage ? { coverage: decodeCoverage(coverage) } : {}),
    ...(capabilities ? { capabilities: decodeCapabilities(capabilities) } : {}),
    ...(limits ? { limits: decodeLimits(limits) } : {}),
    ...(feeRate
      ? {
          feeRate: {
            atomsPerKcu: asBigInt(feeRate.atoms_per_kcu, 'fee_rate.atoms_per_kcu'),
            floorAtomsPerKcu: asBigInt(
              feeRate.floor_atoms_per_kcu,
              'fee_rate.floor_atoms_per_kcu',
            ),
            height: asBigInt(feeRate.height, 'fee_rate.height'),
            ...(optionalString(feeRate.block_id)
              ? { blockId: fromGatewayHash(feeRate.block_id, 'fee_rate.block_id') }
              : {}),
          },
        }
      : {}),
    ...(coinLifespan
      ? {
          coinLifespan: {
            height: asBigInt(coinLifespan.height, 'coin_lifespan.height'),
            targetBlockIntervalSeconds: asNumber(
              coinLifespan.target_block_interval_seconds,
              'coin_lifespan.target_block_interval_seconds',
            ),
            minBlocks: asBigInt(coinLifespan.min_blocks, 'coin_lifespan.min_blocks'),
            maxBlocks: asBigInt(coinLifespan.max_blocks, 'coin_lifespan.max_blocks'),
          },
        }
      : {}),
    ...(blockSizeLimit
      ? {
          blockSizeLimit: {
            limit: asBigInt(blockSizeLimit.limit, 'block_size_limit.limit'),
            median: asBigInt(blockSizeLimit.median, 'block_size_limit.median'),
            window: asNumber(blockSizeLimit.window, 'block_size_limit.window'),
            height: asBigInt(blockSizeLimit.height, 'block_size_limit.height'),
          },
        }
      : {}),
    ...(dustLimitAtoms !== undefined ? { dustLimitAtoms } : {}),
    ...(typeof obj.rent_atoms_per_block_q32 === 'string'
      ? { rentAtomsPerBlockQ32: obj.rent_atoms_per_block_q32 }
      : {}),
    nodeUrl,
  }
}

export function decodeGatewayBranchQueryResponse(
  bytes: Uint8Array,
  nodeUrl: string,
): BranchQueryResponse {
  const envelope = parseJsonObject(bytes, 'branch query')
  const data = asObject(envelope.data, 'data')
  const itemsRaw = Array.isArray(data.items) ? data.items : []
  const unconfirmedRaw = Array.isArray(data.unconfirmed_items) ? data.unconfirmed_items : []

  return {
    ...decodeSnapshotMeta(envelope, nodeUrl),
    items: itemsRaw.map(item => decodeBranchMatch(item, true)),
    unconfirmedItems: unconfirmedRaw.map(item => decodeBranchMatch(item, false)),
    nextCursor: typeof data.next_cursor === 'string' ? data.next_cursor : '',
    exhausted: asBoolean(data.exhausted),
    postingReads: asBigInt(data.posting_reads ?? '0', 'data.posting_reads'),
    work: asBigInt(data.work ?? '0', 'data.work'),
  }
}

export function decodeGatewayOutputResponse(
  bytes: Uint8Array,
  nodeUrl: string,
): LotusOutputResponse {
  const envelope = parseJsonObject(bytes, 'output')
  const data = optionalObject(envelope.data, 'data')
  return {
    ...decodeSnapshotMeta(envelope, nodeUrl),
    ...(data ? { output: decodeOutputRecord(data, true) } : {}),
  }
}

function decodeBlockSummary(obj: JsonRecord): LotusBlockSummary {
  return {
    blockId: fromGatewayHash(obj.block_id, 'block.block_id'),
    prevId: fromGatewayHashOrEmpty(obj.prev_id, 'block.prev_id'),
    height: asBigInt(obj.height, 'block.height'),
    time: asBigInt(obj.time ?? '0', 'block.time'),
    size: asBigInt(obj.size ?? '0', 'block.size'),
    txCount: asNumber(obj.tx_count ?? '0', 'block.tx_count'),
    status: typeof obj.status === 'string' ? obj.status : '',
    confirmations: asBigInt(obj.confirmations ?? '0', 'block.confirmations'),
  }
}

function decodeBlockHeader(obj: JsonRecord): LotusBlockHeader {
  return {
    prevId: fromGatewayHashOrEmpty(obj.prev_id, 'header.prev_id'),
    bits: asNumber(obj.bits ?? '0', 'header.bits'),
    time: asBigInt(obj.time ?? '0', 'header.time'),
    nonce: asBigInt(obj.nonce ?? '0', 'header.nonce'),
    version: asNumber(obj.version ?? '0', 'header.version'),
    size: asBigInt(obj.size ?? '0', 'header.size'),
    height: asBigInt(obj.height ?? '0', 'header.height'),
    txRoot: fromGatewayHashOrEmpty(obj.tx_root, 'header.tx_root'),
    stateRoot: fromGatewayHashOrEmpty(obj.state_root, 'header.state_root'),
  }
}

export function decodeGatewayBlocksResponse(
  bytes: Uint8Array,
  nodeUrl: string,
): LotusBlocksResponse {
  const envelope = parseJsonObject(bytes, 'blocks')
  const data = asObject(envelope.data, 'data')
  const itemsRaw = Array.isArray(data.items) ? data.items : []
  return {
    ...decodeSnapshotMeta(envelope, nodeUrl),
    items: itemsRaw.map(item => decodeBlockSummary(asObject(item, 'blocks.item'))),
    nextCursor: typeof data.next_cursor === 'string' ? data.next_cursor : '',
    exhausted: asBoolean(data.exhausted),
  }
}

export function decodeGatewayBlockResponse(
  bytes: Uint8Array,
  nodeUrl: string,
): LotusBlockResponse {
  const envelope = parseJsonObject(bytes, 'block')
  const data = optionalObject(envelope.data, 'data')
  if (!data) {
    return decodeSnapshotMeta(envelope, nodeUrl)
  }
  const headerObj = optionalObject(data.header, 'block.header')
  const block: LotusBlockDetail = {
    summary: decodeBlockSummary(data),
    headerWire: typeof data.header_wire === 'string' ? data.header_wire.toLowerCase() : '',
    bodyAvailability:
      typeof data.body_availability === 'string' ? data.body_availability : '',
    finality: typeof data.finality === 'string' ? data.finality : '',
    ...(headerObj ? { header: decodeBlockHeader(headerObj) } : {}),
  }
  return {
    ...decodeSnapshotMeta(envelope, nodeUrl),
    block,
  }
}

function decodeBlockTxLocation(raw: unknown): LotusBlockTxLocation {
  const obj = asObject(raw, 'location')
  return {
    blockId: fromGatewayHash(obj.block_id, 'location.block_id'),
    height: asBigInt(obj.height, 'location.height'),
    txIndex: asNumber(obj.tx_index, 'location.tx_index'),
  }
}

function decodeTxSummary(obj: JsonRecord): LotusTxSummary {
  const location = optionalObject(obj.location, 'tx.location')
  return {
    txid: fromGatewayHash(obj.txid, 'tx.txid'),
    txhash: fromGatewayHashOrEmpty(obj.txhash, 'tx.txhash'),
    ...(location ? { location: decodeBlockTxLocation(location) } : {}),
    status: typeof obj.status === 'string' ? obj.status : '',
    confirmations: asBigInt(obj.confirmations ?? '0', 'tx.confirmations'),
    inputCount: asNumber(obj.input_count ?? '0', 'tx.input_count'),
    outputCount: asNumber(obj.output_count ?? '0', 'tx.output_count'),
    wireSize: asBigInt(obj.wire_size ?? '0', 'tx.wire_size'),
  }
}

export function decodeGatewayBlockTxsResponse(
  bytes: Uint8Array,
  nodeUrl: string,
): LotusBlockTxsResponse {
  const envelope = parseJsonObject(bytes, 'block txs')
  const data = asObject(envelope.data, 'data')
  const itemsRaw = Array.isArray(data.items) ? data.items : []
  return {
    ...decodeSnapshotMeta(envelope, nodeUrl),
    items: itemsRaw.map(item => decodeTxSummary(asObject(item, 'block_txs.item'))),
    nextCursor: typeof data.next_cursor === 'string' ? data.next_cursor : '',
    exhausted: asBoolean(data.exhausted),
  }
}

export function decodeGatewayTxResponse(
  bytes: Uint8Array,
  nodeUrl: string,
): LotusTxResponse {
  const envelope = parseJsonObject(bytes, 'tx')
  const data = optionalObject(envelope.data, 'data')
  if (!data) {
    return decodeSnapshotMeta(envelope, nodeUrl)
  }
  const accounting = optionalObject(data.accounting, 'tx.accounting')
  const tx: LotusTxDetail = {
    summary: decodeTxSummary(data),
    lock: asBigInt(data.lock ?? '0', 'tx.lock'),
    coreAvailable: asBoolean(data.core_available),
    witnessAvailable: asBoolean(data.witness_available),
    wireAvailable: asBoolean(data.wire_available),
    finality: typeof data.finality === 'string' ? data.finality : '',
    accountingAvailability:
      typeof accounting?.availability === 'string' ? accounting.availability : '',
  }
  return {
    ...decodeSnapshotMeta(envelope, nodeUrl),
    tx,
  }
}

function decodeWireRange(raw: unknown, label: string): LotusWireRange {
  const obj = asObject(raw, label)
  return {
    offset: asBigInt(obj.offset ?? '0', `${label}.offset`),
    length: asBigInt(obj.length ?? '0', `${label}.length`),
  }
}

export function decodeGatewayTxInputsResponse(
  bytes: Uint8Array,
  nodeUrl: string,
): LotusTxInputsResponse {
  const envelope = parseJsonObject(bytes, 'tx inputs')
  const data = asObject(envelope.data, 'data')
  const itemsRaw = Array.isArray(data.items) ? data.items : []
  const items: LotusTxInputRecord[] = itemsRaw.map((rawItem, idx) => {
    const obj = asObject(rawItem, `tx_inputs.items[${idx}]`)
    const coinbase = optionalObject(obj.coinbase_data, 'coinbase_data')
    const resolvedCoin = optionalObject(obj.resolved_coin, 'resolved_coin')
    const resolvedOutput = optionalObject(resolvedCoin?.output, 'resolved_coin.output')
    const coinbaseWireRef = optionalObject(coinbase?.wire_ref, 'coinbase_data.wire_ref')
    const pathIndex =
      obj.path_index !== undefined && obj.path_index !== null
        ? asNumber(obj.path_index, 'input.path_index')
        : undefined
    return {
      inputIndex: asNumber(obj.input_index ?? idx, 'input.input_index'),
      flags: asNumber(obj.flags ?? '0', 'input.flags'),
      kind: typeof obj.kind === 'string' ? obj.kind : '',
      prevTxid: fromGatewayHashOrEmpty(obj.prev_txid, 'input.prev_txid'),
      prevIndex: asNumber(obj.prev_index ?? '0', 'input.prev_index'),
      sequence: asNumber(obj.sequence ?? '0', 'input.sequence'),
      ...(pathIndex !== undefined ? { pathIndex } : {}),
      witnessCount: asNumber(obj.witness_count ?? '0', 'input.witness_count'),
      ...(coinbase
        ? {
            coinbaseData: {
              present: asBoolean(coinbase.present),
              ...(coinbaseWireRef
                ? { wireRef: decodeWireRange(coinbaseWireRef, 'coinbase_data.wire_ref') }
                : {}),
            },
          }
        : {}),
      ...(resolvedCoin
        ? {
            resolvedCoin: {
              availability:
                typeof resolvedCoin.availability === 'string' ? resolvedCoin.availability : '',
              ...(resolvedOutput ? { output: decodeOutputRecord(resolvedOutput, true) } : {}),
            },
          }
        : {}),
    }
  })
  return {
    ...decodeSnapshotMeta(envelope, nodeUrl),
    items,
    nextCursor: typeof data.next_cursor === 'string' ? data.next_cursor : '',
    exhausted: asBoolean(data.exhausted),
  }
}

export function decodeGatewayTxOutputsResponse(
  bytes: Uint8Array,
  nodeUrl: string,
): LotusTxOutputsResponse {
  const envelope = parseJsonObject(bytes, 'tx outputs')
  const data = asObject(envelope.data, 'data')
  const itemsRaw = Array.isArray(data.items) ? data.items : []
  return {
    ...decodeSnapshotMeta(envelope, nodeUrl),
    items: itemsRaw.map(item => decodeOutputRecord(item, true)),
    nextCursor: typeof data.next_cursor === 'string' ? data.next_cursor : '',
    exhausted: asBoolean(data.exhausted),
  }
}

function decodeWitnessTableRef(raw: unknown, label: string): LotusWitnessTableRef {
  const obj = asObject(raw, label)
  const tableRef = optionalObject(obj.table_ref, `${label}.table_ref`)
  return {
    count: asNumber(obj.count ?? '0', `${label}.count`),
    ...(tableRef ? { tableRef: decodeWireRange(tableRef, `${label}.table_ref`) } : {}),
  }
}

export function decodeGatewayTxWitnessesResponse(
  bytes: Uint8Array,
  nodeUrl: string,
): LotusTxWitnessesResponse {
  const envelope = parseJsonObject(bytes, 'tx witnesses')
  const data = asObject(envelope.data, 'data')
  const itemsRaw = Array.isArray(data.items) ? data.items : []
  const items: LotusWitnessRecord[] = itemsRaw.map((rawItem, idx) => {
    const obj = asObject(rawItem, `witnesses[${idx}]`)
    const script = optionalObject(obj.script, 'witness.script')
    const siblings = optionalObject(obj.siblings, 'witness.siblings')
    const args = optionalObject(obj.arguments, 'witness.arguments')
    return {
      witnessIndex: asNumber(obj.witness_index ?? idx, 'witness.witness_index'),
      ...(script ? { script: decodeWireRange(script, 'witness.script') } : {}),
      ...(siblings ? { siblings: decodeWitnessTableRef(siblings, 'witness.siblings') } : {}),
      ...(args ? { arguments: decodeWitnessTableRef(args, 'witness.arguments') } : {}),
    }
  })
  return {
    ...decodeSnapshotMeta(envelope, nodeUrl),
    items,
    nextCursor: typeof data.next_cursor === 'string' ? data.next_cursor : '',
    exhausted: asBoolean(data.exhausted),
  }
}

export function decodeGatewayTxWireResponse(
  bytes: Uint8Array,
  nodeUrl: string,
): LotusTxWireResponse {
  const envelope = parseJsonObject(bytes, 'tx wire')
  const data = asObject(envelope.data, 'data')
  return {
    ...decodeSnapshotMeta(envelope, nodeUrl),
    txid: fromGatewayHash(data.txid, 'tx_wire.txid'),
    txhash: fromGatewayHashOrEmpty(data.txhash, 'tx_wire.txhash'),
    totalBytes: asBigInt(data.total_bytes ?? '0', 'tx_wire.total_bytes'),
    offset: asBigInt(data.offset ?? '0', 'tx_wire.offset'),
    wireBytes: typeof data.wire_bytes === 'string' ? data.wire_bytes.toLowerCase() : '',
    nextOffset: optionalBigInt(data.next_offset, 'tx_wire.next_offset'),
  }
}

function decodeAssetMetadata(raw: unknown): LotusAssetMetadata {
  const obj = asObject(raw, 'asset.metadata')
  return {
    availability: typeof obj.availability === 'string' ? obj.availability : '',
    ...(typeof obj.name === 'string' ? { name: obj.name } : {}),
    ...(typeof obj.symbol === 'string' ? { symbol: obj.symbol } : {}),
    ...(obj.decimals !== undefined && obj.decimals !== null
      ? { decimals: asNumber(obj.decimals, 'asset.metadata.decimals') }
      : {}),
    ...(typeof obj.issuer === 'string' ? { issuer: obj.issuer } : {}),
    ...(typeof obj.mint_cap === 'string' ? { mintCap: obj.mint_cap } : {}),
  }
}

function decodeAssetSummary(obj: JsonRecord): LotusAssetSummary {
  const firstSeen = optionalObject(obj.first_seen, 'asset.first_seen')
  const metadata = optionalObject(obj.metadata, 'asset.metadata')
  const supply = optionalObject(obj.supply, 'asset.supply')
  return {
    tokenId: fromGatewayHash(obj.token_id, 'asset.token_id'),
    ...(firstSeen ? { firstSeen: decodeTxLocation(firstSeen, 'asset.first_seen') } : {}),
    eventCount: asBigInt(obj.event_count ?? '0', 'asset.event_count'),
    outputCount: asBigInt(obj.output_count ?? '0', 'asset.output_count'),
    ...(metadata ? { metadata: decodeAssetMetadata(metadata) } : {}),
    ...(supply
      ? {
          supply: {
            availability: typeof supply.availability === 'string' ? supply.availability : '',
          },
        }
      : {}),
  }
}

export function decodeGatewayAssetsResponse(
  bytes: Uint8Array,
  nodeUrl: string,
): LotusAssetsResponse {
  const envelope = parseJsonObject(bytes, 'assets')
  const data = asObject(envelope.data, 'data')
  const itemsRaw = Array.isArray(data.items) ? data.items : []
  return {
    ...decodeSnapshotMeta(envelope, nodeUrl),
    items: itemsRaw.map(item => decodeAssetSummary(asObject(item, 'assets.item'))),
    nextCursor: typeof data.next_cursor === 'string' ? data.next_cursor : '',
    exhausted: asBoolean(data.exhausted),
  }
}

export function decodeGatewayAssetResponse(
  bytes: Uint8Array,
  nodeUrl: string,
): LotusAssetResponse {
  const envelope = parseJsonObject(bytes, 'asset')
  const data = optionalObject(envelope.data, 'data')
  if (!data) {
    return decodeSnapshotMeta(envelope, nodeUrl)
  }
  return {
    ...decodeSnapshotMeta(envelope, nodeUrl),
    asset: decodeAssetSummary(data),
  }
}

export function decodeGatewayAssetEventsResponse(
  bytes: Uint8Array,
  nodeUrl: string,
): LotusAssetEventsResponse {
  const envelope = parseJsonObject(bytes, 'asset events')
  const data = asObject(envelope.data, 'data')
  const itemsRaw = Array.isArray(data.items) ? data.items : []
  const items: LotusAssetEvent[] = itemsRaw.map((rawItem, idx) => {
    const obj = asObject(rawItem, `asset_events[${idx}]`)
    const location = optionalObject(obj.location, 'asset_event.location')
    return {
      tokenId: fromGatewayHash(obj.token_id, 'asset_event.token_id'),
      ...(location ? { location: decodeTxLocation(location, 'asset_event.location') } : {}),
      spentUnits: typeof obj.spent_units === 'string' ? obj.spent_units : '0',
      outputUnits: typeof obj.output_units === 'string' ? obj.output_units : '0',
      explicitBurnUnits:
        typeof obj.explicit_burn_units === 'string' ? obj.explicit_burn_units : '0',
      mintedUnits: typeof obj.minted_units === 'string' ? obj.minted_units : '0',
      implicitBurnUnits:
        typeof obj.implicit_burn_units === 'string' ? obj.implicit_burn_units : '0',
      hasMintInput: asBoolean(obj.has_mint_input),
    }
  })
  return {
    ...decodeSnapshotMeta(envelope, nodeUrl),
    items,
    nextCursor: typeof data.next_cursor === 'string' ? data.next_cursor : '',
    exhausted: asBoolean(data.exhausted),
  }
}

export function decodeGatewayAssetOutputsResponse(
  bytes: Uint8Array,
  nodeUrl: string,
): LotusAssetOutputsResponse {
  const envelope = parseJsonObject(bytes, 'asset outputs')
  const data = asObject(envelope.data, 'data')
  const itemsRaw = Array.isArray(data.items) ? data.items : []
  return {
    ...decodeSnapshotMeta(envelope, nodeUrl),
    items: itemsRaw.map(item => decodeOutputRecord(item, true)),
    nextCursor: typeof data.next_cursor === 'string' ? data.next_cursor : '',
    exhausted: asBoolean(data.exhausted),
  }
}
