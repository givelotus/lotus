import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import {
  ChronikClient,
  CoreProto,
  decodeWsMsg,
  fromHex,
  fromReversedHex,
  type WebSocketLike,
  type WsMsgClient,
} from '../dist/index.js'

class FakeWebSocket implements WebSocketLike {
  static instances: FakeWebSocket[] = []

  readonly url: string
  binaryType = 'arraybuffer'
  readyState = 0
  onopen: ((ev: unknown) => void) | null = null
  onmessage: ((ev: { data: unknown }) => void) | null = null
  onerror: ((ev: unknown) => void) | null = null
  onclose: ((ev: unknown) => void) | null = null
  readonly sent: Uint8Array[] = []
  closed = false

  constructor(url: string) {
    this.url = url
    FakeWebSocket.instances.push(this)
  }

  send(data: Uint8Array | ArrayBuffer): void {
    this.sent.push(data instanceof Uint8Array ? data : new Uint8Array(data))
  }

  close(): void {
    this.closed = true
    this.readyState = 3
  }

  emitOpen(): void {
    this.readyState = 1
    this.onopen?.({})
  }

  emitBinary(bytes: Uint8Array): void {
    this.onmessage?.({ data: bytes })
  }

  emitClose(): void {
    this.readyState = 3
    this.onclose?.({ code: 1006 })
  }
}

void describe('ChronikWsEndpoint', () => {
  void test('reads freeze transitions without HTTP and leaves unknown events silent', async () => {
    FakeWebSocket.instances = []
    const txid = '01' + 'cc'.repeat(31)
    const digest = fromHex(txid)
    const { TxMsgType, TxStatus } = CoreProto
    const received: WsMsgClient[] = []
    const errors: unknown[] = []
    const client = new ChronikClient({
      baseUrl: 'https://index.example',
      coreHashOrder: 'native',
      WebSocket: FakeWebSocket as unknown as typeof WebSocket,
      fetch: async () => assert.fail('a status event must not make an HTTP request'),
    })
    const ws = client.ws({
      autoReconnect: false,
      onMessage: msg => received.push(msg),
      onError: error => errors.push(error),
    })
    try {
      const socket = FakeWebSocket.instances[0]!
      socket.emitOpen()
      function emit(
        msgType: CoreProto.TxMsgType,
        txStatus = TxStatus.TX_STATUS_UNCONFIRMED,
      ) {
        socket.emitBinary(CoreProto.WsMsg.encode({
          tx: { msgType, txid: digest, txStatus },
        }).finish())
      }
      emit(TxMsgType.TX_STATUS_CHANGED, TxStatus.TX_STATUS_FROZEN)
      emit(113 as CoreProto.TxMsgType, TxStatus.TX_STATUS_FROZEN)
      // The proto omits the zero-valued UNCONFIRMED field on the wire.
      emit(TxMsgType.TX_STATUS_CHANGED)
      emit(TxMsgType.TX_STATUS_CHANGED, TxStatus.TX_STATUS_FROZEN)
      emit(TxMsgType.TX_STATUS_CHANGED, TxStatus.TX_STATUS_CONFIRMED)
      emit(TxMsgType.TX_CONFIRMED)
      await setImmediate()
      assert.deepEqual(received, [
        { type: 'Tx', msgType: 'TX_STATUS_CHANGED', txid, txStatus: 'frozen' },
        { type: 'Tx', msgType: 'TX_STATUS_CHANGED', txid, txStatus: 'unconfirmed' },
        { type: 'Tx', msgType: 'TX_STATUS_CHANGED', txid, txStatus: 'frozen' },
        { type: 'Tx', msgType: 'TX_CONFIRMED', txid },
      ])
      assert.deepEqual(errors, [])
      assert.equal(decodeWsMsg(CoreProto.WsMsg.encode({
        tx: { msgType: 113 as CoreProto.TxMsgType, txid: digest, txStatus: TxStatus.TX_STATUS_UNCONFIRMED },
      }).finish(), 'native'), undefined)
    } finally {
      ws.close()
    }
  })

  void test('replays watched ids and lets the caller reload missed status on reconnect', async () => {
    FakeWebSocket.instances = []
    const txid = '12' + 'cd'.repeat(31)
    const requests: string[] = []
    const client = new ChronikClient({
      baseUrl: 'https://index.example',
      coreHashOrder: 'native',
      WebSocket: FakeWebSocket as unknown as typeof WebSocket,
      fetch: async request => {
        requests.push(String(request))
        return new Response(Buffer.from(CoreProto.Tx.encode({
          ...CoreProto.Tx.decode(new Uint8Array()),
          txid: fromHex(txid),
          txStatus: CoreProto.TxStatus.TX_STATUS_FROZEN,
        }).finish()))
      },
    })
    let connects = 0
    const reloaded = Promise.withResolvers<string>()
    const ws = client.ws({
      reconnectDelayMs: 0,
      onConnect: () => {
        if (connects++ > 0) {
          void client.tx(txid).then(tx => reloaded.resolve(tx.txStatus), reloaded.reject)
        }
      },
    })
    try {
      ws.subscribeToTxid(txid)
      FakeWebSocket.instances[0]!.emitOpen()
      assert.deepEqual(requests, [])
      FakeWebSocket.instances[0]!.emitClose()
      const opened = ws.waitForOpen()
      await new Promise(resolve => setTimeout(resolve, 0))
      const socket = FakeWebSocket.instances[1]!
      socket.emitOpen()
      await opened
      assert.equal(CoreProto.WsSub.decode(socket.sent[0]!).txid?.txid, txid)
      assert.equal(await reloaded.promise, 'frozen')
      assert.deepEqual(requests, [`https://index.example/tx/${txid}`])
    } finally {
      ws.close()
    }
  })

  void test('watches native branches and assets with their digest bytes', async () => {
    FakeWebSocket.instances = []
    const client = new ChronikClient({
      urls: ['http://index.example'],
      WebSocket: FakeWebSocket as unknown as typeof WebSocket,
      fetch: async () => new Response(),
    })
    const ws = client.ws({ autoReconnect: false })
    const root = '01' + 'bb'.repeat(31)
    const asset = '02' + 'cc'.repeat(31)
    ws.subscribeToScript('taproot', root)
    ws.subscribeToScript('branch', root)
    ws.subscribeToScript('asset', asset)
    const socket = FakeWebSocket.instances[0]!
    socket.emitOpen()
    await ws.waitForOpen()
    assert.deepEqual(socket.sent.map(bytes => CoreProto.WsSub.decode(bytes).script), [
      { scriptType: 'branch', payload: fromHex(root) },
      { scriptType: 'asset', payload: fromHex(asset) },
    ])
    ws.unsubscribeFromScript('taproot', root)
    const unsubscribe = CoreProto.WsSub.decode(socket.sent[2]!)
    assert.equal(unsubscribe.isUnsub, true)
    assert.deepEqual(unsubscribe.script, { scriptType: 'taproot', payload: fromHex(root) })
    ws.close()
  })

  void test('connects to /ws, encodes WsSub, decodes WsMsg, fails over on close and re-subscribes', async () => {
    FakeWebSocket.instances = []
    const received: WsMsgClient[] = []
    const connectedUrls: string[] = []
    const reconnects: Array<{ attempt: number; url: string }> = []

    const client = new ChronikClient({
      urls: ['https://n1.example/', 'http://n2.example/rpc/'],
      WebSocket: FakeWebSocket as unknown as typeof WebSocket,
      fetch: async () => new Response(),
    })

    const ws = client.ws({
      reconnectDelayMs: 5,
      maxReconnectDelayMs: 20,
      onConnect: url => connectedUrls.push(url),
      onReconnect: (attempt, nextUrl) => reconnects.push({ attempt, url: nextUrl }),
      onMessage: msg => received.push(msg),
    })

    ws.subscribeToBlocks()
    ws.subscribeToTxid('aa'.repeat(32))

    assert.equal(FakeWebSocket.instances.length, 1)
    const sock1 = FakeWebSocket.instances[0]!
    assert.equal(sock1.url, 'wss://n1.example/ws')

    sock1.emitOpen()
    await ws.waitForOpen()
    assert.deepEqual(connectedUrls, ['wss://n1.example/ws'])
    assert.equal(sock1.sent.length, 2)
    assert.ok(CoreProto.WsSub.decode(sock1.sent[0]!).blocks !== undefined)
    assert.equal(CoreProto.WsSub.decode(sock1.sent[1]!).txid?.txid, 'aa'.repeat(32))

    const blockHash = 'bb'.repeat(32)
    sock1.emitBinary(
      CoreProto.WsMsg.encode({
        block: {
          msgType: CoreProto.BlockMsgType.BLK_CONNECTED,
          blockHash: fromReversedHex(blockHash),
          blockHeight: 55,
          blockTimestamp: 1700000100n,
        },
      }).finish(),
    )
    // Wait a microtask for async onmessage handler
    await new Promise(r => setTimeout(r, 10))
    assert.equal(received.length, 1)
    assert.deepEqual(received[0], {
      type: 'Block',
      msgType: 'BLK_CONNECTED',
      blockHash,
      blockHeight: 55,
      blockTimestamp: 1700000100n,
    })

    // Simulate disconnect -> should failover to ws://n2.example/rpc/ws and re-send both subs
    sock1.emitClose()
    await new Promise(r => setTimeout(r, 25))

    assert.equal(FakeWebSocket.instances.length, 2)
    const sock2 = FakeWebSocket.instances[1]!
    assert.equal(sock2.url, 'ws://n2.example/rpc/ws')
    assert.deepEqual(reconnects, [{ attempt: 1, url: 'ws://n2.example/rpc/ws' }])

    sock2.emitOpen()
    assert.equal(sock2.sent.length, 2)
    ws.close()
  })

  void test('shares the core HTTP identifier order with WebSocket notifications and subscriptions', async () => {
    const digest = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f'
    const display = '1f1e1d1c1b1a191817161514131211100f0e0d0c0b0a09080706050403020100'
    const blockHash = fromHex(digest)

    for (const [coreHashOrder, expected] of [[undefined, display], ['native', digest]] as const) {
      FakeWebSocket.instances = []
      const client = new ChronikClient({
        baseUrl: 'https://n1.example',
        ...(coreHashOrder === undefined ? {} : { coreHashOrder }),
        WebSocket: FakeWebSocket as unknown as typeof WebSocket,
      })
      const received: WsMsgClient[] = []
      const ws = client.ws({ autoReconnect: false, onMessage: message => received.push(message) })
      const sock = FakeWebSocket.instances[0]!
      try {
        sock.emitOpen()
        ws.subscribeToTxid(client.coreHashFromDigest(digest))
        ws.subscribeToTokenId(client.coreHashFromDigest(digest))
        ws.subscribeToScript('branch', digest)
        assert.equal(CoreProto.WsSub.decode(sock.sent[0]!).txid?.txid, expected)
        assert.equal(CoreProto.WsSub.decode(sock.sent[1]!).tokenId?.tokenId, expected)
        assert.deepEqual(CoreProto.WsSub.decode(sock.sent[2]!).script, {
          scriptType: 'branch',
          payload: blockHash,
        })

        sock.emitBinary(CoreProto.WsMsg.encode({
          block: {
            msgType: CoreProto.BlockMsgType.BLK_CONNECTED,
            blockHash,
            blockHeight: 7,
            blockTimestamp: 8n,
          },
        }).finish())
        sock.emitBinary(CoreProto.WsMsg.encode({
          tx: {
            msgType: CoreProto.TxMsgType.TX_ADDED_TO_MEMPOOL,
            txid: blockHash,
            txStatus: CoreProto.TxStatus.TX_STATUS_UNCONFIRMED,
          },
        }).finish())
        await setImmediate()
        assert.deepEqual(received, [
          { type: 'Block', msgType: 'BLK_CONNECTED', blockHash: expected, blockHeight: 7, blockTimestamp: 8n },
          { type: 'Tx', msgType: 'TX_ADDED_TO_MEMPOOL', txid: expected },
        ])
      } finally {
        ws.close()
      }
    }
  })

  void test('crossCheckBlocks drops spoofed BLK_CONNECTED notifications when peer disagrees', async () => {
    FakeWebSocket.instances = []
    const received: WsMsgClient[] = []
    const errors: unknown[] = []
    const realHash = '11'.repeat(32)
    const fakeHash = '22'.repeat(32)

    const client = new ChronikClient({
      urls: ['https://n1.example', 'https://n2.example'],
      WebSocket: FakeWebSocket as unknown as typeof WebSocket,
      fetch: async () =>
        new Response(
          Uint8Array.from(
            CoreProto.Block.encode({
              blockInfo: {
                hash: fromReversedHex(realHash),
                prevHash: new Uint8Array(32),
                height: 77,
                nBits: 0,
                timestamp: 1n,
                isFinal: false,
                blockSize: 1n,
                numTxs: 1n,
                numInputs: 1n,
                numOutputs: 1n,
                sumInputSats: '0',
                sumCoinbaseOutputSats: '0',
                sumNormalOutputSats: '0',
                sumBurnedSats: '0',
              },
            }).finish(),
          ),
          { status: 200, headers: { 'content-type': 'application/x-protobuf' } },
        ),
    })

    const ws = client.ws({
      autoReconnect: false,
      crossCheckBlocks: true,
      onMessage: msg => received.push(msg),
      onError: err => errors.push(err),
    })

    const sock = FakeWebSocket.instances[0]!
    sock.emitOpen()

    // Emit mismatched block -> should be rejected and report error
    sock.emitBinary(
      CoreProto.WsMsg.encode({
        block: {
          msgType: CoreProto.BlockMsgType.BLK_CONNECTED,
          blockHash: fromReversedHex(fakeHash),
          blockHeight: 77,
          blockTimestamp: 1n,
        },
      }).finish(),
    )
    await new Promise(r => setTimeout(r, 20))
    assert.equal(received.length, 0)
    assert.equal(errors.length, 1)

    // Emit matching block -> should be delivered
    sock.emitBinary(
      CoreProto.WsMsg.encode({
        block: {
          msgType: CoreProto.BlockMsgType.BLK_CONNECTED,
          blockHash: fromReversedHex(realHash),
          blockHeight: 77,
          blockTimestamp: 1n,
        },
      }).finish(),
    )
    await new Promise(r => setTimeout(r, 20))
    assert.equal(received.length, 1)
    assert.equal(received[0]?.type, 'Block')
    ws.close()
  })

  void test('discards delayed block checks from a closed connection', async () => {
    const digest = '01' + '23'.repeat(30) + '89'
    for (const outcome of [true, false, new Error('peer disconnected')]) {
      FakeWebSocket.instances = []
      const messages: WsMsgClient[] = []
      const errors: unknown[] = []
      let markStarted!: () => void
      const started = new Promise<void>(resolve => { markStarted = resolve })
      let finish!: () => void
      const check = new Promise<boolean>((resolve, reject) => {
        finish = () => typeof outcome === 'boolean' ? resolve(outcome) : reject(outcome)
      })
      const client = new ChronikClient({
        baseUrl: 'https://n1.example',
        coreHashOrder: 'native',
        WebSocket: FakeWebSocket as unknown as typeof WebSocket,
      })
      const ws = client.ws({
        autoReconnect: false,
        crossCheckBlock: ({ blockHash }) => {
          assert.equal(blockHash, digest)
          markStarted()
          return check
        },
        onMessage: msg => messages.push(msg),
        onError: err => errors.push(err),
      })
      const socket = FakeWebSocket.instances[0]!
      socket.emitOpen()
      socket.emitBinary(CoreProto.WsMsg.encode({
        block: {
          msgType: CoreProto.BlockMsgType.BLK_CONNECTED,
          blockHash: fromHex(digest),
          blockHeight: 77,
          blockTimestamp: 1n,
        },
      }).finish())
      await started
      socket.emitClose()
      finish()
      await setImmediate()
      ws.close()
      assert.deepEqual(messages, [])
      assert.deepEqual(errors, [])
    }
  })
})
