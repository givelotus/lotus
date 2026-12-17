import {
  BlockMsgType,
  TxFinalizationReasonType,
  TxMsgType,
  TxStatus,
  WsMsg as ProtoWsMsg,
  WsSub as ProtoWsSub,
} from './proto/chronik.js'
import { coreHashHex, fromHex, toHex, type ChronikCoreHashOrder } from './hex.js'
import { deriveWsUrl } from './transport.js'

export type WsScriptType = 'p2pkh' | 'p2sh' | 'p2pk' | 'other' | 'branch' | 'taproot' | 'asset'

export type WsMsgClient =
  | {
      readonly type: 'Error'
      readonly msg: string
    }
  | {
      readonly type: 'Block'
      readonly msgType:
        | 'BLK_CONNECTED'
        | 'BLK_DISCONNECTED'
        | 'BLK_FINALIZED'
        | 'BLK_INVALIDATED'
      readonly blockHash: string
      readonly blockHeight: number
      readonly blockTimestamp: bigint
    }
  | {
      readonly type: 'Tx'
      readonly msgType:
        | 'TX_ADDED_TO_MEMPOOL'
        | 'TX_REMOVED_FROM_MEMPOOL'
        | 'TX_CONFIRMED'
        | 'TX_FINALIZED'
        | 'TX_INVALIDATED'
      readonly txid: string
      readonly finalizationReason?: 'POST_CONSENSUS' | 'PRE_CONSENSUS'
    }
  | {
      readonly type: 'Tx'
      readonly msgType: 'TX_STATUS_CHANGED'
      readonly txid: string
      readonly txStatus: 'unconfirmed' | 'frozen'
    }

export interface WsEndpointConfig {
  /** Order for core WebSocket hashes. Set by ChronikClient when using client.ws(). */
  readonly coreHashOrder?: ChronikCoreHashOrder
  /** Called for every decoded Chronik WebSocket message. */
  readonly onMessage?: (msg: WsMsgClient) => void
  /** Called when a connection is established (including reconnects). */
  readonly onConnect?: (wsUrl: string) => void
  /** Called on reconnect attempt before opening the next socket. */
  readonly onReconnect?: (attempt: number, nextWsUrl: string) => void
  /** Called when the WebSocket closes. */
  readonly onEnd?: (event?: unknown) => void
  /** Called on WebSocket transport or decode errors. */
  readonly onError?: (err: unknown) => void
  /** Automatically reconnect with failover and exponential backoff. Defaults to true. */
  readonly autoReconnect?: boolean
  /** Initial reconnect delay in milliseconds. Defaults to 250. */
  readonly reconnectDelayMs?: number
  /** Maximum reconnect delay in milliseconds. Defaults to 10_000. */
  readonly maxReconnectDelayMs?: number
  /** Optional multi-node block-header cross-check invoked on BLK_CONNECTED. */
  readonly crossCheckBlock?: (block: {
    readonly blockHash: string
    readonly blockHeight: number
    readonly sourceWsUrl: string
  }) => Promise<boolean> | boolean
}

type SubSpec =
  | { readonly kind: 'blocks' }
  | { readonly kind: 'txs' }
  | { readonly kind: 'script'; readonly scriptType: WsScriptType; readonly payload: string }
  | { readonly kind: 'tokenId'; readonly tokenId: string }
  | { readonly kind: 'lokadId'; readonly lokadId: string }
  | { readonly kind: 'txid'; readonly txid: string }
  | { readonly kind: 'plugin'; readonly pluginName: string; readonly group: string }

function subKey(spec: SubSpec): string {
  switch (spec.kind) {
    case 'blocks':
      return 'blocks'
    case 'txs':
      return 'txs'
    case 'script': {
      const scriptType = spec.scriptType === 'taproot' ? 'branch' : spec.scriptType
      return `script:${scriptType}:${spec.payload.toLowerCase()}`
    }
    case 'tokenId':
      return `tokenId:${spec.tokenId.toLowerCase()}`
    case 'lokadId':
      return `lokadId:${spec.lokadId.toLowerCase()}`
    case 'txid':
      return `txid:${spec.txid.toLowerCase()}`
    case 'plugin':
      return `plugin:${spec.pluginName}:${spec.group.toLowerCase()}`
  }
}

function encodeSub(spec: SubSpec, isUnsub: boolean): Uint8Array {
  let msg: ProtoWsSub
  switch (spec.kind) {
    case 'blocks':
      msg = { isUnsub, blocks: {} }
      break
    case 'txs':
      msg = { isUnsub, txs: {} }
      break
    case 'script':
      msg = {
        isUnsub,
        script: {
          scriptType: spec.scriptType,
          payload: fromHex(spec.payload),
        },
      }
      break
    case 'tokenId':
      msg = { isUnsub, tokenId: { tokenId: spec.tokenId } }
      break
    case 'lokadId':
      msg = { isUnsub, lokadId: { lokadId: fromHex(spec.lokadId) } }
      break
    case 'txid':
      msg = { isUnsub, txid: { txid: spec.txid } }
      break
    case 'plugin':
      msg = {
        isUnsub,
        plugin: {
          pluginName: spec.pluginName,
          group: fromHex(spec.group),
        },
      }
      break
  }
  return ProtoWsSub.encode(msg).finish()
}

function mapBlockMsgType(
  t: BlockMsgType,
): 'BLK_CONNECTED' | 'BLK_DISCONNECTED' | 'BLK_FINALIZED' | 'BLK_INVALIDATED' {
  switch (t) {
    case BlockMsgType.BLK_DISCONNECTED:
      return 'BLK_DISCONNECTED'
    case BlockMsgType.BLK_FINALIZED:
      return 'BLK_FINALIZED'
    case BlockMsgType.BLK_INVALIDATED:
      return 'BLK_INVALIDATED'
    case BlockMsgType.BLK_CONNECTED:
    default:
      return 'BLK_CONNECTED'
  }
}

function mapTxMsgType(
  t: TxMsgType,
):
  | 'TX_ADDED_TO_MEMPOOL'
  | 'TX_REMOVED_FROM_MEMPOOL'
  | 'TX_CONFIRMED'
  | 'TX_FINALIZED'
  | 'TX_INVALIDATED'
  | undefined {
  switch (t) {
    case TxMsgType.TX_REMOVED_FROM_MEMPOOL:
      return 'TX_REMOVED_FROM_MEMPOOL'
    case TxMsgType.TX_CONFIRMED:
      return 'TX_CONFIRMED'
    case TxMsgType.TX_FINALIZED:
      return 'TX_FINALIZED'
    case TxMsgType.TX_INVALIDATED:
      return 'TX_INVALIDATED'
    case TxMsgType.TX_ADDED_TO_MEMPOOL:
      return 'TX_ADDED_TO_MEMPOOL'
    default:
      return undefined
  }
}

export function decodeWsMsg(
  bytes: Uint8Array,
  hashOrder?: ChronikCoreHashOrder,
): WsMsgClient | undefined {
  const decoded = ProtoWsMsg.decode(bytes)
  if (decoded.error) {
    return { type: 'Error', msg: decoded.error.msg }
  }
  if (decoded.block) {
    return {
      type: 'Block',
      msgType: mapBlockMsgType(decoded.block.msgType),
      blockHash: coreHashHex(decoded.block.blockHash, hashOrder),
      blockHeight: decoded.block.blockHeight,
      blockTimestamp: decoded.block.blockTimestamp,
    }
  }
  if (decoded.tx) {
    if (decoded.tx.msgType === TxMsgType.TX_STATUS_CHANGED) {
      const status = decoded.tx.txStatus
      if (status !== TxStatus.TX_STATUS_FROZEN && status !== TxStatus.TX_STATUS_UNCONFIRMED) {
        return undefined
      }
      return {
        type: 'Tx',
        msgType: 'TX_STATUS_CHANGED',
        txid: coreHashHex(decoded.tx.txid, hashOrder),
        txStatus: status === TxStatus.TX_STATUS_FROZEN ? 'frozen' : 'unconfirmed',
      }
    }
    const msgType = mapTxMsgType(decoded.tx.msgType)
    if (msgType === undefined) return undefined
    const reason = decoded.tx.finalizationReason
      ? decoded.tx.finalizationReason.finalizationType ===
        TxFinalizationReasonType.TX_FINALIZATION_REASON_PRE_CONSENSUS
        ? ('PRE_CONSENSUS' as const)
        : ('POST_CONSENSUS' as const)
      : undefined
    return {
      type: 'Tx',
      msgType,
      txid: coreHashHex(decoded.tx.txid, hashOrder),
      ...(reason ? { finalizationReason: reason } : {}),
    }
  }
  return { type: 'Error', msg: 'Empty WsMsg payload' }
}

/** Decode WebSocket data from either a browser or a Node transport. */
export async function decodeWsMessageData(
  data: unknown,
  hashOrder?: ChronikCoreHashOrder,
): Promise<WsMsgClient | undefined> {
  return decodeWsMsg(await toUint8Array(data), hashOrder)
}

export interface WebSocketLike {
  binaryType: string
  readonly readyState: number
  onopen: ((ev: unknown) => void) | null
  onmessage: ((ev: { data: unknown }) => void) | null
  onerror: ((ev: unknown) => void) | null
  onclose: ((ev: unknown) => void) | null
  send(data: Uint8Array | ArrayBuffer): void
  close(code?: number, reason?: string): void
}

export class ChronikWsEndpoint {
  readonly wsUrls: readonly string[]
  private readonly wsCtor: new (url: string) => WebSocketLike
  private readonly config: WsEndpointConfig
  private readonly subs = new Map<string, SubSpec>()
  private ws: WebSocketLike | null = null
  private urlIndex = 0
  private reconnectAttempts = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private manuallyClosed = false
  private openPromise: Promise<void> | null = null
  private resolveOpen: (() => void) | null = null

  constructor(
    baseUrls: readonly string[],
    wsCtor: typeof WebSocket | (new (url: string) => WebSocketLike),
    config: WsEndpointConfig = {},
  ) {
    if (baseUrls.length === 0) {
      throw new TypeError('ChronikWsEndpoint requires at least one base URL')
    }
    this.wsUrls = baseUrls.map(deriveWsUrl)
    this.wsCtor = wsCtor as new (url: string) => WebSocketLike
    this.config = config
    this.connect()
  }

  get currentUrl(): string {
    return this.wsUrls[this.urlIndex % this.wsUrls.length]!
  }

  get isOpen(): boolean {
    return this.ws !== null && this.ws.readyState === 1
  }

  waitForOpen(): Promise<void> {
    if (this.isOpen) return Promise.resolve()
    if (!this.openPromise) {
      this.openPromise = new Promise<void>(resolve => {
        this.resolveOpen = resolve
      })
    }
    return this.openPromise
  }

  subscribeToBlocks(): void {
    this.addSub({ kind: 'blocks' })
  }

  unsubscribeFromBlocks(): void {
    this.removeSub({ kind: 'blocks' })
  }

  subscribeToTxs(): void {
    this.addSub({ kind: 'txs' })
  }

  unsubscribeFromTxs(): void {
    this.removeSub({ kind: 'txs' })
  }

  subscribeToScript(scriptType: WsScriptType, payloadHex: string): void {
    this.addSub({ kind: 'script', scriptType, payload: payloadHex })
  }

  unsubscribeFromScript(scriptType: WsScriptType, payloadHex: string): void {
    this.removeSub({ kind: 'script', scriptType, payload: payloadHex })
  }

  subscribeToTokenId(tokenId: string): void {
    this.addSub({ kind: 'tokenId', tokenId })
  }

  unsubscribeFromTokenId(tokenId: string): void {
    this.removeSub({ kind: 'tokenId', tokenId })
  }

  subscribeToLokadId(lokadId: string): void {
    this.addSub({ kind: 'lokadId', lokadId })
  }

  unsubscribeFromLokadId(lokadId: string): void {
    this.removeSub({ kind: 'lokadId', lokadId })
  }

  subscribeToTxid(txid: string): void {
    this.addSub({ kind: 'txid', txid })
  }

  unsubscribeFromTxid(txid: string): void {
    this.removeSub({ kind: 'txid', txid })
  }

  subscribeToPlugin(pluginName: string, groupHex: string): void {
    this.addSub({ kind: 'plugin', pluginName, group: groupHex })
  }

  unsubscribeFromPlugin(pluginName: string, groupHex: string): void {
    this.removeSub({ kind: 'plugin', pluginName, group: groupHex })
  }

  close(): void {
    this.manuallyClosed = true
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.ws) {
      const socket = this.ws
      this.ws = null
      socket.onopen = null
      socket.onmessage = null
      socket.onerror = null
      socket.onclose = null
      try {
        socket.close(1000, 'Client closed')
      } catch {
        // ignore close errors on already-closed sockets
      }
    }
  }

  private addSub(spec: SubSpec): void {
    const key = subKey(spec)
    this.subs.set(key, spec)
    if (this.isOpen && this.ws) {
      this.ws.send(encodeSub(spec, false))
    }
  }

  private removeSub(spec: SubSpec): void {
    const key = subKey(spec)
    this.subs.delete(key)
    if (this.isOpen && this.ws) {
      this.ws.send(encodeSub(spec, true))
    }
  }

  private connect(): void {
    if (this.manuallyClosed) return
    const wsUrl = this.currentUrl
    const socket = new this.wsCtor(wsUrl)
    socket.binaryType = 'arraybuffer'
    this.ws = socket

    socket.onopen = () => {
      if (this.ws !== socket || this.manuallyClosed) return
      this.reconnectAttempts = 0
      for (const spec of this.subs.values()) {
        socket.send(encodeSub(spec, false))
      }
      if (this.resolveOpen) {
        this.resolveOpen()
        this.resolveOpen = null
        this.openPromise = null
      }
      this.config.onConnect?.(wsUrl)
    }

    socket.onmessage = (ev: { data: unknown }) => {
      void (async () => {
        if (this.ws !== socket || this.manuallyClosed) return
        try {
          const msg = await decodeWsMessageData(ev.data, this.config.coreHashOrder)
          if (this.ws !== socket || this.manuallyClosed) return
          if (msg === undefined) return
          if (
            msg.type === 'Block' &&
            msg.msgType === 'BLK_CONNECTED' &&
            this.config.crossCheckBlock
          ) {
            const ok = await this.config.crossCheckBlock({
              blockHash: msg.blockHash,
              blockHeight: msg.blockHeight,
              sourceWsUrl: wsUrl,
            })
            if (this.ws !== socket || this.manuallyClosed) return
            if (!ok) {
              this.config.onError?.(
                new Error(
                  `Block header cross-check failed for height ${msg.blockHeight} (${msg.blockHash}) from ${wsUrl}`,
                ),
              )
              return
            }
          }
          this.config.onMessage?.(msg)
        } catch (err) {
          if (this.ws === socket && !this.manuallyClosed) this.config.onError?.(err)
        }
      })()
    }

    socket.onerror = (err: unknown) => {
      if (this.ws !== socket || this.manuallyClosed) return
      this.config.onError?.(err)
    }

    socket.onclose = (ev: unknown) => {
      if (this.ws !== socket) return
      this.ws = null
      this.config.onEnd?.(ev)
      if (this.manuallyClosed || this.config.autoReconnect === false) return
      this.scheduleReconnect()
    }
  }

  private scheduleReconnect(): void {
    this.reconnectAttempts += 1
    // Failover to next URL in round-robin order
    this.urlIndex = (this.urlIndex + 1) % this.wsUrls.length
    const baseDelay = this.config.reconnectDelayMs ?? 250
    const maxDelay = this.config.maxReconnectDelayMs ?? 10_000
    const delay = Math.min(
      maxDelay,
      baseDelay * Math.pow(2, Math.min(this.reconnectAttempts - 1, 10)),
    )
    const nextUrl = this.currentUrl
    this.config.onReconnect?.(this.reconnectAttempts, nextUrl)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.connect()
    }, delay)
  }
}

async function toUint8Array(data: unknown): Promise<Uint8Array> {
  if (data instanceof Uint8Array) return data
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  }
  if (typeof Blob !== 'undefined' && data instanceof Blob) {
    return new Uint8Array(await data.arrayBuffer())
  }
  if (typeof data === 'string') {
    return fromHex(data)
  }
  throw new TypeError(`Unsupported WebSocket message payload type: ${typeof data}`)
}

export { toHex }
