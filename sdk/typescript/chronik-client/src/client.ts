import * as CoreProto from './proto/chronik.js'
import * as LotusProto from './proto/lotus_index.js'
import {
  convertBlock,
  convertBlockHeader,
  convertBlockResponse,
  convertBlockTxsResponse,
  convertBlockchainInfo,
  convertBlocksResponse,
  convertBranchQueryResponse,
  convertCoverage,
  convertOutputResponse,
  convertScriptUtxos,
  convertSnapshot,
  convertStatusResponse,
  convertTokenInfo,
  convertTx,
  convertTxHistoryPage,
  convertTxInputsResponse,
  convertTxOutputsResponse,
  convertTxResponse,
  convertTxWireResponse,
  convertTxWitnessesResponse,
  convertUtxo,
  convertAssetEventsResponse,
  convertAssetOutputsResponse,
  convertAssetResponse,
  convertAssetsResponse,
  encodeBranchQueryInput,
} from './convert.js'
import {
  ChronikBroadcastRefusedError,
  ChronikError,
} from './errors.js'
import {
  assertHexBytes,
  coreHashHex,
  DEFAULT_CORE_HASH_ORDER,
  fromHex,
  toHex,
  type ChronikCoreHashOrder,
} from './hex.js'
import {
  decodeGatewayAssetEventsResponse,
  decodeGatewayAssetOutputsResponse,
  decodeGatewayAssetResponse,
  decodeGatewayAssetsResponse,
  decodeGatewayBlockResponse,
  decodeGatewayBlocksResponse,
  decodeGatewayBlockTxsResponse,
  decodeGatewayBranchQueryResponse,
  decodeGatewayOutputResponse,
  decodeGatewayStatusResponse,
  decodeGatewayTxInputsResponse,
  decodeGatewayTxOutputsResponse,
  decodeGatewayTxResponse,
  decodeGatewayTxWireResponse,
  decodeGatewayTxWitnessesResponse,
  encodeGatewayBranchQueryInput,
  toGatewayHash,
} from './gateway.js'
import {
  ChronikTransport,
  JSON_CONTENT_TYPE,
  PROTOBUF_CONTENT_TYPE,
  normalizeBaseUrl,
  stableCanonicalKey,
  type ChronikBroadcastStrategy,
  type ChronikClientConfig,
  type ChronikTransportMode,
  type DecodedErrorPayload,
  type RawHttpResponse,
  type RequestOptions,
} from './transport.js'
import type {
  Block,
  BlockHeader,
  BlockchainInfo,
  BranchMatch,
  BranchQueryInput,
  BranchQueryResponse,
  BroadcastTxResponse,
  BroadcastTxsResponse,
  ChronikInfo,
  LotusAssetEventsResponse,
  LotusAssetOutputsResponse,
  LotusAssetResponse,
  LotusAssetsResponse,
  LotusBlockResponse,
  LotusBlockSummary,
  LotusBlockTxsResponse,
  LotusBlocksResponse,
  LotusListQueryParams,
  LotusOutputResponse,
  LotusQueryOptions,
  LotusSnapshot,
  LotusStatusResponse,
  LotusTxInputsResponse,
  LotusTxOutputsResponse,
  LotusTxResponse,
  LotusTxWireResponse,
  LotusTxWitnessesResponse,
  LotusWireQueryParams,
  RawTx,
  ScriptBatchSummaryRow,
  ScriptBatchUtxosRow,
  ScriptRef,
  ScriptType,
  ScriptUtxos,
  TokenInfo,
  Tx,
  TxHistoryPage,
  Utxo,
} from './types.js'
import {
  ChronikWsEndpoint,
  type WsEndpointConfig,
} from './ws.js'

function decodeCoreError(resp: RawHttpResponse): DecodedErrorPayload | undefined {
  if (resp.contentType === PROTOBUF_CONTENT_TYPE && resp.bytes.length > 0) {
    try {
      const err = CoreProto.Error.decode(resp.bytes)
      if (err.msg) return { message: err.msg }
    } catch {
      // fall through
    }
  }
  return undefined
}

function decodeLotusError(resp: RawHttpResponse): DecodedErrorPayload | undefined {
  if (resp.contentType === PROTOBUF_CONTENT_TYPE && resp.bytes.length > 0) {
    try {
      const err = LotusProto.LotusError.decode(resp.bytes)
      if (err.code || err.message) {
        return {
          code: err.code || undefined,
          message: err.message || err.code,
          details: {
            ...(err.snapshot ? { snapshot: convertSnapshot(err.snapshot) } : {}),
            ...(err.coverage ? { coverage: convertCoverage(err.coverage) } : {}),
          },
        }
      }
    } catch {
      // fall through
    }
  }
  if (resp.contentType === 'application/json' && resp.bytes.length > 0) {
    try {
      const parsed = JSON.parse(new TextDecoder().decode(resp.bytes)) as {
        code?: string
        message?: string
        error?: { code?: string; message?: string }
      }
      const code = parsed.code ?? parsed.error?.code
      const message = parsed.message ?? parsed.error?.message
      if (code || message) {
        return { code, message: message ?? code ?? 'Lotus Chronik error', details: parsed }
      }
    } catch {
      // fall through
    }
  }
  return undefined
}

function canonicalSnapshotFields(snapshot?: LotusSnapshot): unknown {
  if (!snapshot) return null
  // Explicitly compare ONLY canonical chain fields; exclude node-local serviceEpoch & generation.
  return {
    chainId: snapshot.chainId,
    genesis: snapshot.genesis,
    profileId: snapshot.profileId,
    tip: snapshot.tip,
    height: snapshot.height,
  }
}

function canonicalStatusKey(status: LotusStatusResponse): string {
  // Explicitly exclude node-local serviceEpoch, generation, and nodeUrl.
  return stableCanonicalKey({
    ready: status.ready,
    reason: status.reason,
    indexedAnchor: status.indexedAnchor ?? null,
    authoritativeAnchor: status.authoritativeAnchor ?? null,
    binding: status.binding ?? null,
    coverage: status.coverage ?? null,
    // The rate is a function of the tip, so nodes on the same tip publish the same one.
    feeRate: status.feeRate ?? null,
    dustLimitAtoms: status.dustLimitAtoms ?? null,
    rentAtomsPerBlockQ32: status.rentAtomsPerBlockQ32 ?? null,
    blockSizeLimit: status.blockSizeLimit ?? null,
    // The lifespan rule is the network's; its height is the tip's, already compared above.
    coinLifespan: status.coinLifespan
      ? { ...status.coinLifespan, height: null }
      : null,
  })
}

function canonicalLotusEnvelopeKey(
  resp: { readonly snapshot?: LotusSnapshot; readonly coverage?: unknown },
  payload: unknown,
): string {
  // Explicitly exclude node-local snapshotToken, serviceEpoch, generation, nextCursor, postingReads, work, nodeUrl.
  return stableCanonicalKey({
    snapshot: canonicalSnapshotFields(resp.snapshot),
    coverage: resp.coverage ?? null,
    payload,
  })
}

function canonicalBranchPageKey(resp: BranchQueryResponse): string {
  // Confirmed rows can agree even when nodes observe different mempools.
  return canonicalLotusEnvelopeKey(resp, resp.items.map(({ record, matchingPositions }) => {
    const { unconfirmedSpend: _, ...confirmed } = record
    return { record: confirmed, matchingPositions }
  }))
}

function matchesCoreBlock(selector: string, { hash, height }: { hash: string; height: number }): boolean {
  if (hash.length !== 64) return false
  if (/^[0-9a-f]{64}$/i.test(selector)) return hash === selector.toLowerCase()
  return /^[+-]?[0-9]+$/.test(selector) && height === Number(selector)
}

function buildQuery(params: Record<string, string | number | bigint | undefined>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') {
      sp.set(k, String(v))
    }
  }
  const qs = sp.toString()
  return qs ? `?${qs}` : ''
}

function scriptPayload(scriptType: ScriptType, payload: string): Uint8Array {
  if (scriptType === 'branch' || scriptType === 'taproot' || scriptType === 'asset') {
    return assertHexBytes(payload, 32, scriptType)
  }
  return fromHex(payload)
}

function matchScriptRows(
  requested: readonly CoreProto.ScriptRef[],
  rows: readonly { readonly script?: CoreProto.ScriptRef }[],
): ScriptRef[] {
  if (requested.length !== rows.length) {
    throw new Error('Chronik script batch does not match the requested scripts')
  }
  return requested.map(({ scriptType, payload }, index) => {
    const script = rows[index]?.script
    const expected = toHex(payload)
    if (script?.scriptType !== scriptType || toHex(script.payload) !== expected) {
      throw new Error('Chronik script batch does not match the requested scripts')
    }
    return { scriptType: scriptType as ScriptType, payload: expected }
  })
}

function toRawBytes(input: string | Uint8Array): Uint8Array {
  return typeof input === 'string' ? fromHex(input) : input
}

export interface BroadcastOptions extends RequestOptions {
  readonly broadcastStrategy?: ChronikBroadcastStrategy
}

export interface SnapshotSessionOptions {
  /** Pre-existing snapshot token to pin to. */
  readonly snapshotToken?: string
  /** Specific node URL to pin to; if omitted, selected via transport strategy. */
  readonly nodeUrl?: string
}

export interface CollectBranchOptions {
  readonly signal?: AbortSignal
  /**
   * Fail after this many pages. By default every page is read: anyone can add coins under a branch,
   * so a wallet that gives up after some number of them can be stopped by a stranger.
   */
  readonly maxPages?: number
}

export class ChronikClient {
  readonly transport: ChronikTransport
  readonly transportMode: ChronikTransportMode
  private readonly coreHashOrder: ChronikCoreHashOrder

  constructor(config: string | readonly string[] | ChronikClientConfig) {
    const normalizedConfig: ChronikClientConfig =
      typeof config === 'string'
        ? { baseUrl: config }
        : Array.isArray(config)
        ? { urls: config }
        : (config as ChronikClientConfig)
    this.transport = new ChronikTransport(normalizedConfig)
    this.transportMode = normalizedConfig.transport ?? 'protobuf'
    this.coreHashOrder = normalizedConfig.coreHashOrder ?? DEFAULT_CORE_HASH_ORDER
  }

  get urls(): readonly string[] {
    return this.transport.urls
  }

  get baseUrl(): string {
    return this.transport.urls[0]!
  }

  private readonly encodeCoreHash = (digest: Uint8Array): string =>
    coreHashHex(digest, this.coreHashOrder)

  /** Convert a digest to the identifier expected by the node's text routes and WebSocket subscriptions. */
  coreHashFromDigest(digest: string): string {
    if (!/^[0-9a-f]{64}$/.test(digest)) {
      throw new Error('Expected 32-byte lowercase hex string')
    }
    return this.encodeCoreHash(fromHex(digest))
  }

  /** Format a 32-byte digest hex string for an HTTP URL path segment. */
  private urlHashFromDigest(digest: string): string {
    if (!/^[0-9a-fA-F]{64}$/.test(digest)) {
      return encodeURIComponent(digest)
    }
    const lower = digest.toLowerCase()
    return this.transportMode === 'gateway'
      ? toGatewayHash(lower)
      : this.encodeCoreHash(fromHex(lower))
  }

  private async readLotus<T>(params: {
    protobufPath: string
    gatewayPath: string
    method?: 'GET' | 'POST'
    protobufBody?: () => Uint8Array
    gatewayBody?: () => string
    decodeProtobuf: (bytes: Uint8Array, url: string) => T
    decodeGateway: (bytes: Uint8Array, url: string) => T
    canonicalKey?: (value: T) => string
    options?: RequestOptions
  }): Promise<T> {
    const gateway = this.transportMode === 'gateway'
    const method = params.method ?? 'GET'
    const body = gateway ? params.gatewayBody?.() : params.protobufBody?.()
    const headers: Record<string, string> | undefined = gateway
      ? {
          accept: JSON_CONTENT_TYPE,
          ...(body !== undefined ? { 'content-type': JSON_CONTENT_TYPE } : {}),
        }
      : undefined
    const { value } = await this.transport.read({
      path: gateway ? params.gatewayPath : params.protobufPath,
      method,
      body,
      headers,
      decode: gateway ? params.decodeGateway : params.decodeProtobuf,
      canonicalKey: params.canonicalKey,
      decodeError: decodeLotusError,
      options: params.options,
    })
    return value
  }

  // =========================================================================
  // Core Chronik HTTP Methods (chronik.proto)
  // =========================================================================

  async blockchainInfo(options?: RequestOptions): Promise<BlockchainInfo> {
    const { value } = await this.transport.read({
      path: '/blockchain-info',
      decode: bytes =>
        convertBlockchainInfo(CoreProto.BlockchainInfo.decode(bytes), this.encodeCoreHash),
      canonicalKey: info => stableCanonicalKey({ tipHash: info.tipHash, tipHeight: info.tipHeight }),
      decodeError: decodeCoreError,
      options,
    })
    return value
  }

  async chronikInfo(options?: RequestOptions): Promise<ChronikInfo> {
    const { value } = await this.transport.read({
      path: '/chronik-info',
      decode: bytes => ({ version: CoreProto.ChronikInfo.decode(bytes).version }),
      canonicalKey: info => stableCanonicalKey(info),
      decodeError: decodeCoreError,
      options,
    })
    return value
  }

  async block(hashOrHeight: string | number, options?: RequestOptions): Promise<Block> {
    const selector = String(hashOrHeight)
    const { value } = await this.transport.read({
      path: `/block/${encodeURIComponent(selector)}`,
      decode: bytes => {
        const block = convertBlock(CoreProto.Block.decode(bytes), this.encodeCoreHash)
        if (!matchesCoreBlock(selector, block.blockInfo)) {
          throw new Error('Chronik reply does not match the requested block')
        }
        return block
      },
      canonicalKey: b => stableCanonicalKey(b.blockInfo),
      decodeError: decodeCoreError,
      options,
    })
    return value
  }

  async blockHeader(
    hashOrHeight: string | number,
    checkpointHeight?: number,
    options?: RequestOptions,
  ): Promise<BlockHeader> {
    const qs = buildQuery({ checkpoint_height: checkpointHeight })
    const { value } = await this.transport.read({
      path: `/block-header/${encodeURIComponent(String(hashOrHeight))}${qs}`,
      decode: bytes =>
        convertBlockHeader(CoreProto.BlockHeader.decode(bytes), this.encodeCoreHash),
      canonicalKey: h => stableCanonicalKey(h),
      decodeError: decodeCoreError,
      options,
    })
    return value
  }

  async blockTxs(
    hashOrHeight: string | number,
    page?: number,
    pageSize?: number,
    options?: RequestOptions,
  ): Promise<TxHistoryPage> {
    const selector = String(hashOrHeight)
    const qs = buildQuery({ page, page_size: pageSize })
    const { value } = await this.transport.read({
      path: `/block-txs/${encodeURIComponent(selector)}${qs}`,
      decode: bytes => {
        const history = convertTxHistoryPage(CoreProto.TxHistoryPage.decode(bytes), this.encodeCoreHash)
        const blockHash = history.txs[0]?.block?.hash
        if (history.txs.some(({ block }) =>
          !block || !matchesCoreBlock(selector, block) || block.hash !== blockHash,
        )) {
          throw new Error('Chronik transaction page does not match the requested block')
        }
        return history
      },
      canonicalKey: p => stableCanonicalKey(p),
      decodeError: decodeCoreError,
      options,
    })
    return value
  }

  async blocks(
    startHeight: number,
    endHeight: number,
    options?: RequestOptions,
  ): Promise<readonly Block['blockInfo'][]> {
    const { value } = await this.transport.read({
      path: `/blocks/${startHeight}/${endHeight}`,
      decode: bytes =>
        CoreProto.Blocks.decode(bytes).blocks.map(b =>
          convertBlock({ blockInfo: b }, this.encodeCoreHash).blockInfo,
        ),
      canonicalKey: blocks => stableCanonicalKey(blocks),
      decodeError: decodeCoreError,
      options,
    })
    return value
  }

  async blockHeaders(
    startHeight: number,
    endHeight: number,
    checkpointHeight?: number,
    options?: RequestOptions,
  ): Promise<readonly BlockHeader[]> {
    const qs = buildQuery({ checkpoint_height: checkpointHeight })
    const { value } = await this.transport.read({
      path: `/block-headers/${startHeight}/${endHeight}${qs}`,
      decode: bytes =>
        CoreProto.BlockHeaders.decode(bytes).headers.map(header =>
          convertBlockHeader(header, this.encodeCoreHash),
        ),
      canonicalKey: headers => stableCanonicalKey(headers),
      decodeError: decodeCoreError,
      options,
    })
    return value
  }

  async unconfirmedTxs(options?: RequestOptions): Promise<TxHistoryPage> {
    const { value } = await this.transport.read({
      path: '/unconfirmed-txs',
      decode: bytes =>
        convertTxHistoryPage(CoreProto.TxHistoryPage.decode(bytes), this.encodeCoreHash),
      canonicalKey: p => stableCanonicalKey(p.txs.map(t => t.txid).sort()),
      decodeError: decodeCoreError,
      options,
    })
    return value
  }

  async tx(txid: string, options?: RequestOptions): Promise<Tx> {
    const { value } = await this.transport.read({
      path: `/tx/${encodeURIComponent(txid)}`,
      decode: bytes => {
        const tx = convertTx(CoreProto.Tx.decode(bytes), this.encodeCoreHash)
        if (tx.txid.length !== 64 || tx.txid !== txid.toLowerCase()) {
          throw new Error('Chronik reply does not match the requested transaction')
        }
        return tx
      },
      canonicalKey: t =>
        stableCanonicalKey({
          txid: t.txid,
          block: t.block ? { hash: t.block.hash, height: t.block.height } : null,
          inputs: t.inputs,
          outputs: t.outputs,
        }),
      decodeError: decodeCoreError,
      options,
    })
    return value
  }

  async rawTx(txid: string, options?: RequestOptions): Promise<RawTx> {
    const { value } = await this.transport.read({
      path: `/raw-tx/${encodeURIComponent(txid)}`,
      decode: bytes => {
        const raw = CoreProto.RawTx.decode(bytes)
        let hex = ''
        for (let i = 0; i < raw.rawTx.length; i += 1) {
          hex += raw.rawTx[i]!.toString(16).padStart(2, '0')
        }
        return { rawTx: hex }
      },
      canonicalKey: r => r.rawTx,
      decodeError: decodeCoreError,
      options,
    })
    return value
  }

  async token(tokenId: string, options?: RequestOptions): Promise<TokenInfo> {
    const { value } = await this.transport.read({
      path: `/token/${encodeURIComponent(tokenId)}`,
      decode: bytes =>
        convertTokenInfo(CoreProto.TokenInfo.decode(bytes), this.encodeCoreHash),
      canonicalKey: t =>
        stableCanonicalKey({
          tokenId: t.tokenId,
          tokenType: t.tokenType,
          genesisInfo: t.genesisInfo ?? null,
          block: t.block ? { hash: t.block.hash, height: t.block.height } : null,
        }),
      decodeError: decodeCoreError,
      options,
    })
    return value
  }

  script(scriptType: ScriptType, payloadHex: string) {
    const urlPayload =
      scriptType === 'branch' || scriptType === 'taproot' || scriptType === 'asset'
        ? this.encodeCoreHash(scriptPayload(scriptType, payloadHex))
        : payloadHex
    const prefix = `/script/${encodeURIComponent(scriptType)}/${encodeURIComponent(urlPayload)}`
    return {
      utxos: async (options?: RequestOptions): Promise<ScriptUtxos> => {
        const { value } = await this.transport.read({
          path: `${prefix}/utxos`,
          decode: bytes =>
            convertScriptUtxos(CoreProto.ScriptUtxos.decode(bytes), this.encodeCoreHash),
          canonicalKey: u => stableCanonicalKey(u),
          decodeError: decodeCoreError,
          options,
        })
        return value
      },
      history: async (
        page?: number,
        pageSize?: number,
        options?: RequestOptions,
      ): Promise<TxHistoryPage> => {
        const qs = buildQuery({ page, page_size: pageSize })
        const { value } = await this.transport.read({
          path: `${prefix}/history${qs}`,
          decode: bytes =>
            convertTxHistoryPage(CoreProto.TxHistoryPage.decode(bytes), this.encodeCoreHash),
          canonicalKey: p => stableCanonicalKey(p.txs.map(t => t.txid)),
          decodeError: decodeCoreError,
          options,
        })
        return value
      },
      confirmedTxs: async (
        page?: number,
        pageSize?: number,
        options?: RequestOptions,
      ): Promise<TxHistoryPage> => {
        const qs = buildQuery({ page, page_size: pageSize })
        const { value } = await this.transport.read({
          path: `${prefix}/confirmed-txs${qs}`,
          decode: bytes =>
            convertTxHistoryPage(CoreProto.TxHistoryPage.decode(bytes), this.encodeCoreHash),
          canonicalKey: p => stableCanonicalKey(p.txs.map(t => t.txid)),
          decodeError: decodeCoreError,
          options,
        })
        return value
      },
      unconfirmedTxs: async (options?: RequestOptions): Promise<TxHistoryPage> => {
        const { value } = await this.transport.read({
          path: `${prefix}/unconfirmed-txs`,
          decode: bytes =>
            convertTxHistoryPage(CoreProto.TxHistoryPage.decode(bytes), this.encodeCoreHash),
          canonicalKey: p => stableCanonicalKey(p.txs.map(t => t.txid).sort()),
          decodeError: decodeCoreError,
          options,
        })
        return value
      },
    }
  }

  async scriptBatchUtxos(
    scripts: readonly ScriptRef[],
    options?: RequestOptions,
  ): Promise<readonly ScriptBatchUtxosRow[]> {
    const refs = scripts.map(({ scriptType, payload }) => ({ scriptType, payload: scriptPayload(scriptType, payload) }))
    const { value } = await this.transport.read({
      path: '/script/batch/utxos',
      method: 'POST',
      body: CoreProto.ScriptBatchUtxosRequest.encode({ params: { scripts: refs } }).finish(),
      decode: bytes => {
        const { rows } = CoreProto.ScriptBatchUtxosResponse.decode(bytes)
        const matched = matchScriptRows(refs, rows)
        return rows.map(({ utxos }, index) => {
          if (!utxos) throw new Error('Chronik script batch omitted a UTXO set')
          return { script: matched[index]!, utxos: convertScriptUtxos(utxos, this.encodeCoreHash) }
        })
      },
      canonicalKey: stableCanonicalKey,
      decodeError: decodeCoreError,
      options,
    })
    return value
  }

  async scriptBatchSummary(
    scripts: readonly ScriptRef[],
    options?: RequestOptions,
  ): Promise<readonly ScriptBatchSummaryRow[]> {
    const refs = scripts.map(({ scriptType, payload }) => ({ scriptType, payload: scriptPayload(scriptType, payload) }))
    const { value } = await this.transport.read({
      path: '/script/batch/summary',
      method: 'POST',
      body: CoreProto.ScriptBatchSummaryRequest.encode({ params: { scripts: refs } }).finish(),
      decode: bytes => {
        const { rows } = CoreProto.ScriptBatchSummaryResponse.decode(bytes)
        const matched = matchScriptRows(refs, rows)
        return rows.map(({ numTxs, numUtxos, latestTx }, index) => ({
          script: matched[index]!, numTxs, numUtxos,
          ...(latestTx ? { latestTx: convertTx(latestTx, this.encodeCoreHash) } : {}),
        }))
      },
      canonicalKey: stableCanonicalKey,
      decodeError: decodeCoreError,
      options,
    })
    return value
  }

  tokenId(tokenId: string) {
    const prefix = `/token-id/${encodeURIComponent(tokenId)}`
    return {
      utxos: async (options?: RequestOptions): Promise<readonly Utxo[]> => {
        const { value } = await this.transport.read({
          path: `${prefix}/utxos`,
          decode: bytes =>
            CoreProto.Utxos.decode(bytes).utxos.map(utxo =>
              convertUtxo(utxo, this.encodeCoreHash),
            ),
          canonicalKey: u => stableCanonicalKey(u),
          decodeError: decodeCoreError,
          options,
        })
        return value
      },
      history: async (
        page?: number,
        pageSize?: number,
        options?: RequestOptions,
      ): Promise<TxHistoryPage> => {
        const qs = buildQuery({ page, page_size: pageSize })
        const { value } = await this.transport.read({
          path: `${prefix}/history${qs}`,
          decode: bytes =>
            convertTxHistoryPage(CoreProto.TxHistoryPage.decode(bytes), this.encodeCoreHash),
          canonicalKey: p => stableCanonicalKey(p.txs.map(t => t.txid)),
          decodeError: decodeCoreError,
          options,
        })
        return value
      },
      confirmedTxs: async (
        page?: number,
        pageSize?: number,
        options?: RequestOptions,
      ): Promise<TxHistoryPage> => {
        const qs = buildQuery({ page, page_size: pageSize })
        const { value } = await this.transport.read({
          path: `${prefix}/confirmed-txs${qs}`,
          decode: bytes =>
            convertTxHistoryPage(CoreProto.TxHistoryPage.decode(bytes), this.encodeCoreHash),
          canonicalKey: p => stableCanonicalKey(p.txs.map(t => t.txid)),
          decodeError: decodeCoreError,
          options,
        })
        return value
      },
      unconfirmedTxs: async (options?: RequestOptions): Promise<TxHistoryPage> => {
        const { value } = await this.transport.read({
          path: `${prefix}/unconfirmed-txs`,
          decode: bytes =>
            convertTxHistoryPage(CoreProto.TxHistoryPage.decode(bytes), this.encodeCoreHash),
          canonicalKey: p => stableCanonicalKey(p.txs.map(t => t.txid).sort()),
          decodeError: decodeCoreError,
          options,
        })
        return value
      },
    }
  }

  lokadId(lokadIdHex: string) {
    const prefix = `/lokad-id/${encodeURIComponent(lokadIdHex)}`
    return {
      history: async (
        page?: number,
        pageSize?: number,
        options?: RequestOptions,
      ): Promise<TxHistoryPage> => {
        const qs = buildQuery({ page, page_size: pageSize })
        const { value } = await this.transport.read({
          path: `${prefix}/history${qs}`,
          decode: bytes =>
            convertTxHistoryPage(CoreProto.TxHistoryPage.decode(bytes), this.encodeCoreHash),
          canonicalKey: p => stableCanonicalKey(p.txs.map(t => t.txid)),
          decodeError: decodeCoreError,
          options,
        })
        return value
      },
      confirmedTxs: async (
        page?: number,
        pageSize?: number,
        options?: RequestOptions,
      ): Promise<TxHistoryPage> => {
        const qs = buildQuery({ page, page_size: pageSize })
        const { value } = await this.transport.read({
          path: `${prefix}/confirmed-txs${qs}`,
          decode: bytes =>
            convertTxHistoryPage(CoreProto.TxHistoryPage.decode(bytes), this.encodeCoreHash),
          canonicalKey: p => stableCanonicalKey(p.txs.map(t => t.txid)),
          decodeError: decodeCoreError,
          options,
        })
        return value
      },
      unconfirmedTxs: async (options?: RequestOptions): Promise<TxHistoryPage> => {
        const { value } = await this.transport.read({
          path: `${prefix}/unconfirmed-txs`,
          decode: bytes =>
            convertTxHistoryPage(CoreProto.TxHistoryPage.decode(bytes), this.encodeCoreHash),
          canonicalKey: p => stableCanonicalKey(p.txs.map(t => t.txid).sort()),
          decodeError: decodeCoreError,
          options,
        })
        return value
      },
    }
  }

  async broadcastTx(
    rawTx: string | Uint8Array,
    skipTokenChecks = false,
    finalizationTimeoutSecs = 0n,
    options?: BroadcastOptions,
  ): Promise<BroadcastTxResponse> {
    const body = CoreProto.BroadcastTxRequest.encode({
      rawTx: toRawBytes(rawTx),
      skipTokenChecks,
      finalizationTimeoutSecs,
    }).finish()
    const { value } = await this.transport.broadcast({
      path: '/broadcast-tx',
      body,
      decode: bytes => ({
        txid: this.encodeCoreHash(CoreProto.BroadcastTxResponse.decode(bytes).txid),
      }),
      decodeError: resp => {
        const decoded = decodeCoreError(resp)
        if (resp.status === 400 && decoded?.message) {
          throw new ChronikBroadcastRefusedError(decoded.message, {
            status: 400,
            path: '/broadcast-tx',
            url: resp.url,
          })
        }
        return decoded
      },
      strategy: options?.broadcastStrategy,
      options,
    })
    return value
  }

  async broadcastTxs(
    rawTxs: readonly (string | Uint8Array)[],
    skipTokenChecks = false,
    finalizationTimeoutSecs = 0n,
    options?: BroadcastOptions,
  ): Promise<BroadcastTxsResponse> {
    const body = CoreProto.BroadcastTxsRequest.encode({
      rawTxs: rawTxs.map(toRawBytes),
      skipTokenChecks,
      finalizationTimeoutSecs,
    }).finish()
    const { value } = await this.transport.broadcast({
      path: '/broadcast-txs',
      body,
      decode: bytes => ({
        txids: CoreProto.BroadcastTxsResponse.decode(bytes).txids.map(this.encodeCoreHash),
      }),
      decodeError: resp => {
        const decoded = decodeCoreError(resp)
        if (resp.status === 400 && decoded?.message) {
          throw new ChronikBroadcastRefusedError(decoded.message, {
            status: 400,
            path: '/broadcast-txs',
            url: resp.url,
          })
        }
        return decoded
      },
      strategy: options?.broadcastStrategy,
      options,
    })
    return value
  }

  async validateRawTx(
    rawTx: string | Uint8Array,
    options?: RequestOptions,
  ): Promise<Tx> {
    const body = CoreProto.RawTx.encode({ rawTx: toRawBytes(rawTx) }).finish()
    const { value } = await this.transport.read({
      path: '/validate-tx',
      method: 'POST',
      body,
      decode: bytes =>
        convertTx(CoreProto.Tx.decode(bytes), this.encodeCoreHash),
      canonicalKey: t => stableCanonicalKey(t),
      decodeError: decodeCoreError,
      options,
    })
    return value
  }

  ws(
    config: Omit<WsEndpointConfig, 'coreHashOrder'> & { readonly crossCheckBlocks?: boolean } = {},
  ): ChronikWsEndpoint {
    const wsImpl = this.transport.wsImpl
    if (!wsImpl) {
      throw new ChronikError('No WebSocket implementation available')
    }
    const crossCheckBlock =
      config.crossCheckBlock ??
      (config.crossCheckBlocks && this.urls.length > 1
        ? async ({ blockHash, blockHeight, sourceWsUrl }) => {
            const peers = this.urls.filter(u => {
              const peerWs = u.replace(/^http/i, 'ws') + '/ws'
              return peerWs !== sourceWsUrl
            })
            if (peers.length === 0) return true
            const checks = await Promise.allSettled(
              peers.map(peerUrl =>
                this.block(blockHeight, { pinnedNodeUrl: peerUrl }).then(
                  b => b.blockInfo.hash === blockHash,
                ),
              ),
            )
            return checks.some(c => c.status === 'fulfilled' && c.value === true)
          }
        : undefined)
    return new ChronikWsEndpoint(this.urls, wsImpl, {
      ...config,
      coreHashOrder: this.coreHashOrder,
      ...(crossCheckBlock ? { crossCheckBlock } : {}),
    })
  }

  // =========================================================================
  // Lotus Confirmed-Index Core Routes (bare root, lotus_index.proto)
  // =========================================================================

  async status(options?: RequestOptions): Promise<LotusStatusResponse> {
    return this.readLotus({
      protobufPath: '/status',
      gatewayPath: '/api/v1/explorer/status',
      decodeProtobuf: (bytes, url) =>
        convertStatusResponse(LotusProto.LotusStatusResponse.decode(bytes), url),
      decodeGateway: decodeGatewayStatusResponse,
      canonicalKey: canonicalStatusKey,
      options,
    })
  }

  async branchUtxos(
    query: BranchQueryInput,
    options?: LotusQueryOptions,
  ): Promise<BranchQueryResponse> {
    const qs = buildQuery({ snapshot_token: options?.snapshotToken })
    return this.readLotus({
      protobufPath: `/branches/utxos${qs}`,
      gatewayPath: `/api/v1/explorer/branches/utxos${qs}`,
      method: 'POST',
      protobufBody: () =>
        LotusProto.BranchQueryRequest.encode(encodeBranchQueryInput(query)).finish(),
      gatewayBody: () => encodeGatewayBranchQueryInput(query),
      decodeProtobuf: (bytes, url) =>
        convertBranchQueryResponse(LotusProto.BranchQueryResponse.decode(bytes), url),
      decodeGateway: decodeGatewayBranchQueryResponse,
      canonicalKey: canonicalBranchPageKey,
      options: {
        signal: options?.signal,
        pinnedNodeUrl: options?.pinnedNodeUrl,
        headers: options?.headers,
      },
    })
  }

  async branchOutputs(
    query: BranchQueryInput,
    options?: LotusQueryOptions,
  ): Promise<BranchQueryResponse> {
    const qs = buildQuery({ snapshot_token: options?.snapshotToken })
    return this.readLotus({
      protobufPath: `/branches/outputs${qs}`,
      gatewayPath: `/api/v1/explorer/branches/outputs${qs}`,
      method: 'POST',
      protobufBody: () =>
        LotusProto.BranchQueryRequest.encode(encodeBranchQueryInput(query)).finish(),
      gatewayBody: () => encodeGatewayBranchQueryInput(query),
      decodeProtobuf: (bytes, url) =>
        convertBranchQueryResponse(LotusProto.BranchQueryResponse.decode(bytes), url),
      decodeGateway: decodeGatewayBranchQueryResponse,
      canonicalKey: canonicalBranchPageKey,
      options: {
        signal: options?.signal,
        pinnedNodeUrl: options?.pinnedNodeUrl,
        headers: options?.headers,
      },
    })
  }

  async output(
    txid: string,
    outIdx: number,
    options?: LotusQueryOptions,
  ): Promise<LotusOutputResponse> {
    const expected = txid.toLowerCase()
    const qs = buildQuery({ snapshot_token: options?.snapshotToken })
    const hash = this.urlHashFromDigest(txid)
    const verify = (response: LotusOutputResponse): LotusOutputResponse => {
      const output = response.output
      if (output?.txid !== expected || output.txid.length !== 64 || output.outIdx !== outIdx) {
        throw new Error('Chronik reply does not match the requested outpoint')
      }
      return response
    }
    return this.readLotus({
      protobufPath: `/outputs/${hash}/${outIdx}${qs}`,
      gatewayPath: `/api/v1/explorer/outputs/${hash}/${outIdx}${qs}`,
      decodeProtobuf: (bytes, url) =>
        verify(convertOutputResponse(LotusProto.LotusOutputResponse.decode(bytes), url)),
      decodeGateway: (bytes, url) => verify(decodeGatewayOutputResponse(bytes, url)),
      canonicalKey: resp => canonicalLotusEnvelopeKey(resp, resp.output ?? null),
      options: {
        signal: options?.signal,
        pinnedNodeUrl: options?.pinnedNodeUrl,
        headers: options?.headers,
      },
    })
  }

  // =========================================================================
  // Lotus Confirmed Explorer Routes (/explorer/*, lotus_index.proto)
  // =========================================================================

  async explorerBlocks(
    params?: LotusListQueryParams,
  ): Promise<LotusBlocksResponse> {
    const qs = buildQuery({
      snapshot_token: params?.snapshotToken,
      page_size: params?.pageSize,
      cursor: params?.cursor,
    })
    return this.readLotus({
      protobufPath: `/explorer/blocks${qs}`,
      gatewayPath: `/api/v1/explorer/blocks${qs}`,
      decodeProtobuf: (bytes, url) =>
        convertBlocksResponse(LotusProto.LotusBlocksResponse.decode(bytes), url),
      decodeGateway: decodeGatewayBlocksResponse,
      canonicalKey: resp => canonicalLotusEnvelopeKey(resp, resp.items),
      options: {
        signal: params?.signal,
        pinnedNodeUrl: params?.pinnedNodeUrl,
        headers: params?.headers,
      },
    })
  }

  async explorerBlockByHeight(
    height: number | bigint,
    options?: LotusQueryOptions,
  ): Promise<LotusBlockResponse> {
    const expected = String(height)
    return this.explorerBlockDetail(
      `by-height/${expected}`,
      summary => String(summary.height) === expected,
      options,
    )
  }

  async explorerBlock(
    blockId: string,
    options?: LotusQueryOptions,
  ): Promise<LotusBlockResponse> {
    const expected = blockId.toLowerCase()
    return this.explorerBlockDetail(
      this.urlHashFromDigest(blockId),
      summary => summary.blockId === expected,
      options,
    )
  }

  private async explorerBlockDetail(
    selector: string,
    matches: (summary: LotusBlockSummary) => boolean,
    options?: LotusQueryOptions,
  ): Promise<LotusBlockResponse> {
    const qs = buildQuery({ snapshot_token: options?.snapshotToken })
    const verify = (response: LotusBlockResponse): LotusBlockResponse => {
      const summary = response.block?.summary
      if (!summary || summary.blockId.length !== 64 || !matches(summary)) {
        throw new Error('Chronik reply does not match the requested block')
      }
      return response
    }
    return this.readLotus({
      protobufPath: `/explorer/blocks/${selector}${qs}`,
      gatewayPath: `/api/v1/explorer/blocks/${selector}${qs}`,
      decodeProtobuf: (bytes, url) =>
        verify(convertBlockResponse(LotusProto.LotusBlockResponse.decode(bytes), url)),
      decodeGateway: (bytes, url) => verify(decodeGatewayBlockResponse(bytes, url)),
      canonicalKey: resp => canonicalLotusEnvelopeKey(resp, resp.block ?? null),
      options: {
        signal: options?.signal,
        pinnedNodeUrl: options?.pinnedNodeUrl,
        headers: options?.headers,
      },
    })
  }

  async explorerBlockTransactions(
    blockId: string,
    params?: LotusListQueryParams,
  ): Promise<LotusBlockTxsResponse> {
    const expected = blockId.toLowerCase()
    const qs = buildQuery({
      snapshot_token: params?.snapshotToken,
      page_size: params?.pageSize,
      cursor: params?.cursor,
    })
    const hash = this.urlHashFromDigest(blockId)
    const verify = (response: LotusBlockTxsResponse): LotusBlockTxsResponse => {
      if (response.items.some(({ location }) =>
        location?.blockId !== expected || location.blockId.length !== 64,
      )) {
        throw new Error('Chronik transaction page does not match the requested block')
      }
      return response
    }
    return this.readLotus({
      protobufPath: `/explorer/blocks/${hash}/transactions${qs}`,
      gatewayPath: `/api/v1/explorer/blocks/${hash}/transactions${qs}`,
      decodeProtobuf: (bytes, url) =>
        verify(convertBlockTxsResponse(LotusProto.LotusBlockTxsResponse.decode(bytes), url)),
      decodeGateway: (bytes, url) => verify(decodeGatewayBlockTxsResponse(bytes, url)),
      canonicalKey: resp => canonicalLotusEnvelopeKey(resp, resp.items),
      options: {
        signal: params?.signal,
        pinnedNodeUrl: params?.pinnedNodeUrl,
        headers: params?.headers,
      },
    })
  }

  async explorerTxById(
    txid: string,
    options?: LotusQueryOptions,
  ): Promise<LotusTxResponse> {
    return this.explorerTx('by-id', txid, options)
  }

  async explorerTxByHash(
    txhash: string,
    options?: LotusQueryOptions,
  ): Promise<LotusTxResponse> {
    return this.explorerTx('by-hash', txhash, options)
  }

  private async explorerTx(
    selector: 'by-id' | 'by-hash',
    digest: string,
    options?: LotusQueryOptions,
  ): Promise<LotusTxResponse> {
    const expected = digest.toLowerCase()
    const field = selector === 'by-id' ? 'txid' : 'txhash'
    const qs = buildQuery({ snapshot_token: options?.snapshotToken })
    const hash = this.urlHashFromDigest(digest)
    const verify = (response: LotusTxResponse): LotusTxResponse => {
      const actual = response.tx?.summary[field]
      if (actual !== expected || actual.length !== 64) {
        throw new Error('Chronik reply does not match the requested transaction')
      }
      return response
    }
    return this.readLotus({
      protobufPath: `/explorer/transactions/${selector}/${hash}${qs}`,
      gatewayPath: `/api/v1/explorer/transactions/${selector}/${hash}${qs}`,
      decodeProtobuf: (bytes, url) =>
        verify(convertTxResponse(LotusProto.LotusTxResponse.decode(bytes), url)),
      decodeGateway: (bytes, url) => verify(decodeGatewayTxResponse(bytes, url)),
      canonicalKey: resp => canonicalLotusEnvelopeKey(resp, resp.tx ?? null),
      options: {
        signal: options?.signal,
        pinnedNodeUrl: options?.pinnedNodeUrl,
        headers: options?.headers,
      },
    })
  }

  async explorerTxInputs(
    txid: string,
    params?: LotusListQueryParams,
  ): Promise<LotusTxInputsResponse> {
    const qs = buildQuery({
      snapshot_token: params?.snapshotToken,
      page_size: params?.pageSize,
      cursor: params?.cursor,
    })
    const hash = this.urlHashFromDigest(txid)
    return this.readLotus({
      protobufPath: `/explorer/transactions/by-id/${hash}/inputs${qs}`,
      gatewayPath: `/api/v1/explorer/transactions/by-id/${hash}/inputs${qs}`,
      decodeProtobuf: (bytes, url) =>
        convertTxInputsResponse(LotusProto.LotusTxInputsResponse.decode(bytes), url),
      decodeGateway: decodeGatewayTxInputsResponse,
      canonicalKey: resp => canonicalLotusEnvelopeKey(resp, resp.items),
      options: {
        signal: params?.signal,
        pinnedNodeUrl: params?.pinnedNodeUrl,
        headers: params?.headers,
      },
    })
  }

  async explorerTxOutputs(
    txid: string,
    params?: LotusListQueryParams,
  ): Promise<LotusTxOutputsResponse> {
    const qs = buildQuery({
      snapshot_token: params?.snapshotToken,
      page_size: params?.pageSize,
      cursor: params?.cursor,
    })
    const hash = this.urlHashFromDigest(txid)
    return this.readLotus({
      protobufPath: `/explorer/transactions/by-id/${hash}/outputs${qs}`,
      gatewayPath: `/api/v1/explorer/transactions/by-id/${hash}/outputs${qs}`,
      decodeProtobuf: (bytes, url) =>
        convertTxOutputsResponse(LotusProto.LotusTxOutputsResponse.decode(bytes), url),
      decodeGateway: decodeGatewayTxOutputsResponse,
      canonicalKey: resp => canonicalLotusEnvelopeKey(resp, resp.items),
      options: {
        signal: params?.signal,
        pinnedNodeUrl: params?.pinnedNodeUrl,
        headers: params?.headers,
      },
    })
  }

  async explorerTxWitnesses(
    txid: string,
    params?: LotusListQueryParams,
  ): Promise<LotusTxWitnessesResponse> {
    const qs = buildQuery({
      snapshot_token: params?.snapshotToken,
      page_size: params?.pageSize,
      cursor: params?.cursor,
    })
    const hash = this.urlHashFromDigest(txid)
    return this.readLotus({
      protobufPath: `/explorer/transactions/by-id/${hash}/witnesses${qs}`,
      gatewayPath: `/api/v1/explorer/transactions/by-id/${hash}/witnesses${qs}`,
      decodeProtobuf: (bytes, url) =>
        convertTxWitnessesResponse(LotusProto.LotusTxWitnessesResponse.decode(bytes), url),
      decodeGateway: decodeGatewayTxWitnessesResponse,
      canonicalKey: resp => canonicalLotusEnvelopeKey(resp, resp.items),
      options: {
        signal: params?.signal,
        pinnedNodeUrl: params?.pinnedNodeUrl,
        headers: params?.headers,
      },
    })
  }

  async explorerTxWire(
    txid: string,
    params?: LotusWireQueryParams,
  ): Promise<LotusTxWireResponse> {
    const expectedTxid = txid.toLowerCase()
    const { snapshotToken, offset, length } = params ?? {}
    const qs = buildQuery({
      snapshot_token: snapshotToken,
      offset,
      length,
    })
    const hash = this.urlHashFromDigest(txid)
    return this.readLotus({
      protobufPath: `/explorer/transactions/by-id/${hash}/wire${qs}`,
      gatewayPath: `/api/v1/explorer/transactions/by-id/${hash}/wire${qs}`,
      decodeProtobuf: (bytes, url) => {
        const wire = LotusProto.LotusTxWireResponse.decode(bytes)
        // The native wire endpoint uses this limit as its default range size.
        const wireChunkLimit = 32_768n
        const requestedLength = BigInt(length ?? wireChunkLimit)
        const requestedEnd = wire.offset + requestedLength
        const end = requestedEnd < wire.totalBytes ? requestedEnd : wire.totalBytes
        const nextOffset = end < wire.totalBytes ? end : undefined
        const matchesSnapshot = snapshotToken === undefined
          ? wire.offset === 0n
          : snapshotToken !== '' && wire.snapshotToken === snapshotToken
        if (wire.txid.length !== 32 || coreHashHex(wire.txid, 'native') !== expectedTxid ||
            wire.txhash.length !== 32 || wire.totalBytes === 0n ||
            wire.offset.toString() !== String(offset ?? 0) || wire.offset > wire.totalBytes ||
            !matchesSnapshot ||
            requestedLength < 1n || requestedLength > wireChunkLimit ||
            requestedEnd > 0xffff_ffff_ffff_ffffn ||
            BigInt(wire.wireBytes.length) !== end - wire.offset || wire.nextOffset !== nextOffset) {
          throw new Error('Chronik reply does not match the requested transaction wire range')
        }
        return convertTxWireResponse(wire, url)
      },
      decodeGateway: decodeGatewayTxWireResponse,
      canonicalKey: resp =>
        canonicalLotusEnvelopeKey(resp, {
          txid: resp.txid,
          txhash: resp.txhash,
          totalBytes: resp.totalBytes,
          offset: resp.offset,
          wireBytes: resp.wireBytes,
          nextOffset: resp.nextOffset ?? null,
        }),
      options: {
        signal: params?.signal,
        pinnedNodeUrl: params?.pinnedNodeUrl,
        headers: params?.headers,
      },
    })
  }

  async explorerAssets(
    params?: LotusListQueryParams,
  ): Promise<LotusAssetsResponse> {
    const qs = buildQuery({
      snapshot_token: params?.snapshotToken,
      page_size: params?.pageSize,
      cursor: params?.cursor,
    })
    return this.readLotus({
      protobufPath: `/explorer/assets${qs}`,
      gatewayPath: `/api/v1/explorer/assets${qs}`,
      decodeProtobuf: (bytes, url) =>
        convertAssetsResponse(LotusProto.LotusAssetsResponse.decode(bytes), url),
      decodeGateway: decodeGatewayAssetsResponse,
      canonicalKey: resp => canonicalLotusEnvelopeKey(resp, resp.items),
      options: {
        signal: params?.signal,
        pinnedNodeUrl: params?.pinnedNodeUrl,
        headers: params?.headers,
      },
    })
  }

  async explorerAsset(
    tokenId: string,
    options?: LotusQueryOptions,
  ): Promise<LotusAssetResponse> {
    const qs = buildQuery({ snapshot_token: options?.snapshotToken })
    const hash = this.urlHashFromDigest(tokenId)
    return this.readLotus({
      protobufPath: `/explorer/assets/${hash}${qs}`,
      gatewayPath: `/api/v1/explorer/assets/${hash}${qs}`,
      decodeProtobuf: (bytes, url) =>
        convertAssetResponse(LotusProto.LotusAssetResponse.decode(bytes), url),
      decodeGateway: decodeGatewayAssetResponse,
      canonicalKey: resp => canonicalLotusEnvelopeKey(resp, resp.asset ?? null),
      options: {
        signal: options?.signal,
        pinnedNodeUrl: options?.pinnedNodeUrl,
        headers: options?.headers,
      },
    })
  }

  async explorerAssetEvents(
    tokenId: string,
    params?: LotusListQueryParams,
  ): Promise<LotusAssetEventsResponse> {
    const qs = buildQuery({
      snapshot_token: params?.snapshotToken,
      page_size: params?.pageSize,
      cursor: params?.cursor,
    })
    const hash = this.urlHashFromDigest(tokenId)
    return this.readLotus({
      protobufPath: `/explorer/assets/${hash}/events${qs}`,
      gatewayPath: `/api/v1/explorer/assets/${hash}/events${qs}`,
      decodeProtobuf: (bytes, url) =>
        convertAssetEventsResponse(LotusProto.LotusAssetEventsResponse.decode(bytes), url),
      decodeGateway: decodeGatewayAssetEventsResponse,
      canonicalKey: resp => canonicalLotusEnvelopeKey(resp, resp.items),
      options: {
        signal: params?.signal,
        pinnedNodeUrl: params?.pinnedNodeUrl,
        headers: params?.headers,
      },
    })
  }

  async explorerAssetOutputs(
    tokenId: string,
    params?: LotusListQueryParams,
  ): Promise<LotusAssetOutputsResponse> {
    const qs = buildQuery({
      snapshot_token: params?.snapshotToken,
      page_size: params?.pageSize,
      cursor: params?.cursor,
    })
    const hash = this.urlHashFromDigest(tokenId)
    return this.readLotus({
      protobufPath: `/explorer/assets/${hash}/outputs${qs}`,
      gatewayPath: `/api/v1/explorer/assets/${hash}/outputs${qs}`,
      decodeProtobuf: (bytes, url) =>
        convertAssetOutputsResponse(LotusProto.LotusAssetOutputsResponse.decode(bytes), url),
      decodeGateway: decodeGatewayAssetOutputsResponse,
      canonicalKey: resp => canonicalLotusEnvelopeKey(resp, resp.items),
      options: {
        signal: params?.signal,
        pinnedNodeUrl: params?.pinnedNodeUrl,
        headers: params?.headers,
      },
    })
  }

  // =========================================================================
  // Pinned Snapshot Session (single-node snapshot_token + cursor pagination)
  // =========================================================================

  openSnapshot(options?: SnapshotSessionOptions): LotusSnapshotSession {
    const nodeUrl = options?.nodeUrl
      ? normalizeBaseUrl(options.nodeUrl)
      : this.transport.pickNodeUrl()
    return new LotusSnapshotSession(this, nodeUrl, options?.snapshotToken)
  }
}

export class LotusSnapshotSession {
  readonly client: ChronikClient
  readonly nodeUrl: string
  private _snapshotToken?: string
  private _snapshot?: LotusSnapshot

  constructor(client: ChronikClient, nodeUrl: string, snapshotToken?: string) {
    this.client = client
    this.nodeUrl = normalizeBaseUrl(nodeUrl)
    this._snapshotToken = snapshotToken
  }

  get snapshotToken(): string | undefined {
    return this._snapshotToken
  }

  get snapshot(): LotusSnapshot | undefined {
    return this._snapshot
  }

  private pinFrom<T extends { readonly snapshotToken: string; readonly snapshot?: LotusSnapshot }>(
    resp: T,
  ): T {
    if (!resp.snapshotToken) {
      throw new ChronikError('Lotus Chronik omitted snapshot_token on pinned read', {
        url: this.nodeUrl,
      })
    }
    if (this._snapshotToken !== undefined && resp.snapshotToken !== this._snapshotToken) {
      throw new ChronikError(
        `Lotus Chronik changed pinned snapshot_token from ${this._snapshotToken} to ${resp.snapshotToken}`,
        { code: 'snapshot_changed', url: this.nodeUrl },
      )
    }
    this._snapshotToken = resp.snapshotToken
    if (resp.snapshot) this._snapshot = resp.snapshot
    return resp
  }

  private queryOpts(signal?: AbortSignal): LotusQueryOptions {
    return {
      pinnedNodeUrl: this.nodeUrl,
      ...(this._snapshotToken ? { snapshotToken: this._snapshotToken } : {}),
      ...(signal ? { signal } : {}),
    }
  }

  async branchUtxos(
    query: BranchQueryInput,
    options?: { readonly signal?: AbortSignal },
  ): Promise<BranchQueryResponse> {
    return this.pinFrom(
      await this.client.branchUtxos(query, this.queryOpts(options?.signal)),
    )
  }

  async branchOutputs(
    query: BranchQueryInput,
    options?: { readonly signal?: AbortSignal },
  ): Promise<BranchQueryResponse> {
    return this.pinFrom(
      await this.client.branchOutputs(query, this.queryOpts(options?.signal)),
    )
  }

  async output(
    txid: string,
    outIdx: number,
    options?: { readonly signal?: AbortSignal },
  ): Promise<LotusOutputResponse> {
    return this.pinFrom(
      await this.client.output(txid, outIdx, this.queryOpts(options?.signal)),
    )
  }

  async collectBranchUtxos(
    query: Omit<BranchQueryInput, 'cursor'>,
    options?: CollectBranchOptions,
  ): Promise<Pick<BranchQueryResponse, 'items' | 'unconfirmedItems' | 'snapshotToken' | 'snapshot'>> {
    return this.collectBranch('utxos', query, options)
  }

  async collectBranchOutputs(
    query: Omit<BranchQueryInput, 'cursor'>,
    options?: CollectBranchOptions,
  ): Promise<Pick<BranchQueryResponse, 'items' | 'unconfirmedItems' | 'snapshotToken' | 'snapshot'>> {
    return this.collectBranch('outputs', query, options)
  }

  private async collectBranch(
    kind: 'utxos' | 'outputs',
    query: Omit<BranchQueryInput, 'cursor'>,
    options?: CollectBranchOptions,
  ): Promise<Pick<BranchQueryResponse, 'items' | 'unconfirmedItems' | 'snapshotToken' | 'snapshot'>> {
    const maxPages = options?.maxPages ?? Infinity
    const items: BranchMatch[] = []
    let unconfirmedItems: readonly BranchMatch[] = []
    const seenCursors = new Set<string>()
    let cursor: string | undefined

    for (let page = 0; page < maxPages; page += 1) {
      const req: BranchQueryInput = {
        ...query,
        ...(cursor ? { cursor } : {}),
      }
      const resp =
        kind === 'utxos'
          ? await this.branchUtxos(req, { signal: options?.signal })
          : await this.branchOutputs(req, { signal: options?.signal })
      items.push(...resp.items)
      if (page === 0) unconfirmedItems = resp.unconfirmedItems
      if (resp.exhausted) {
        return {
          items,
          unconfirmedItems,
          snapshotToken: this._snapshotToken!,
          ...(this._snapshot ? { snapshot: this._snapshot } : {}),
        }
      }
      if (!resp.nextCursor) {
        throw new ChronikError('Lotus Chronik page was not exhausted but omitted next_cursor', {
          url: this.nodeUrl,
        })
      }
      if (seenCursors.has(resp.nextCursor)) {
        throw new ChronikError('Lotus Chronik repeated a pagination cursor', {
          url: this.nodeUrl,
        })
      }
      seenCursors.add(resp.nextCursor)
      cursor = resp.nextCursor
    }

    throw new ChronikError(
      `Lotus Chronik branch ${kind} query exceeded maxPages (${maxPages})`,
      { url: this.nodeUrl },
    )
  }
}
