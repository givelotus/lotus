import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {decodeCoreTxSummary} from '../chronik-proto.mjs';
import {createLiveFeed} from '../live-feed.mjs';
import {watchWire} from '../watch-wire.generated.mjs';

function varint(n) {
  let v = BigInt(n);
  const out = [];
  while (v > 0x7fn) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
  return Buffer.from(out);
}

function fieldBytes(field, buf) {
  return Buffer.concat([varint((BigInt(field) << 3n) | 2n), varint(buf.length), buf]);
}

function fieldVarint(field, v) {
  return Buffer.concat([varint((BigInt(field) << 3n) | 0n), varint(v)]);
}

function encodeWsTx(msgType, txidHex, txStatus = 0) {
  const rawId = Buffer.from(txidHex, 'hex').reverse();
  const inner = Buffer.concat([
    fieldVarint(watchWire.MsgTx.msg_type, msgType),
    fieldBytes(watchWire.MsgTx.txid, rawId),
    ...(txStatus ? [fieldVarint(watchWire.MsgTx.tx_status, txStatus)] : []),
  ]);
  return fieldBytes(watchWire.WsMsg.tx, inner);
}

function encodeWsBlock(msgType, blockIdHex, height, timestamp = 1700000000) {
  const rawHash = Buffer.from(blockIdHex, 'hex').reverse();
  const inner = Buffer.concat([
    fieldVarint(watchWire.MsgBlock.msg_type, msgType),
    fieldBytes(watchWire.MsgBlock.block_hash, rawHash),
    fieldVarint(watchWire.MsgBlock.block_height, height),
    fieldVarint(watchWire.MsgBlock.block_timestamp, timestamp),
  ]);
  return fieldBytes(watchWire.WsMsg.block, inner);
}

/** `Token` with its ID and its units; a unit count of 0 is left out, as on the wire. */
const encodeToken = atoms => Buffer.concat([
  fieldBytes(1, Buffer.from('0b'.repeat(32))), ...(atoms > 0n ? [fieldVarint(4, atoms)] : []),
]);

function encodeCoreTx(txidHex, {inputSats = 5000000n, outputSats = 4990000n, size = 225, hasToken = false, hasCovenant = false} = {}) {
  const rawId = Buffer.from(txidHex, 'hex').reverse();
  const input = fieldVarint(4, inputSats);
  const outParts = [fieldVarint(1, outputSats)];
  if (hasToken) outParts.push(fieldBytes(5, encodeToken(1n)));
  if (hasCovenant) outParts.push(fieldBytes(7, Buffer.alloc(32, 0xaa)));
  const output = Buffer.concat(outParts);
  return Buffer.concat([
    fieldBytes(1, rawId),
    fieldBytes(3, input),
    fieldBytes(4, output),
    fieldVarint(11, size),
  ]);
}

class FakeWebSocket extends EventTarget {
  static instances = [];
  constructor(url) {
    super();
    this.url = String(url);
    this.readyState = 0;
    this.sent = [];
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.dispatchEvent(new Event('open'));
    });
  }
  send(data) { this.sent.push(data); }
  close() {
    if (this.readyState >= 2) return;
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
  emitMessage(buf) {
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    this.dispatchEvent(Object.assign(new Event('message'), {data: ab}));
  }
}

function makeReq(method = 'GET', headers = {'sec-fetch-site': 'same-origin'}) {
  return {method, headers};
}

function makeRes({slow = false} = {}) {
  const res = new EventEmitter();
  res.statusCode = null;
  res.headers = null;
  res.headersSent = false;
  res.writableEnded = false;
  res.destroyed = false;
  res.chunks = [];
  res.writeHead = (code, headers = {}) => {
    res.statusCode = code;
    res.headers = headers;
    res.headersSent = true;
    return res;
  };
  res.write = chunk => {
    res.chunks.push(String(chunk));
    return !slow;
  };
  res.end = () => {
    if (res.writableEnded) return;
    res.writableEnded = true;
    res.emit('close');
  };
  return res;
}

const TX1 = '11'.repeat(32);
const TX2 = '22'.repeat(32);
const BLK1 = 'aa'.repeat(32);

test('a transaction with only 0-value copies of a token is not a token transaction', () => {
  const id = fieldBytes(1, Buffer.from(TX1, 'hex').reverse());
  const hasToken = (spent, sent) => decodeCoreTxSummary(Buffer.concat([
    id, fieldBytes(3, fieldVarint(4, 100n)), fieldBytes(4, fieldVarint(1, 40n)),
    ...spent.map(atoms => fieldBytes(3, fieldBytes(8, encodeToken(atoms)))),
    ...sent.map(atoms => fieldBytes(4, fieldBytes(5, encodeToken(atoms)))),
  ]), TX1).has_token;
  assert.equal(hasToken([], [0n]), false, 'the live feed calls a payment with a 0-value copy a token transaction');
  assert.equal(hasToken([0n], [0n, 0n]), false);
  assert.equal(hasToken([], [0n, 1n]), true);
  assert.equal(hasToken([5n], []), true, 'tokens that were burned moved');
});

test('live-feed shares one upstream WS, caps clients, drops slow consumers, and tears down when idle', async () => {
  FakeWebSocket.instances = [];
  const feed = createLiveFeed({
    api: new URL('http://127.0.0.1:9001'),
    maxClients: 2,
    idleTeardownMs: 25,
    snapshotIntervalMs: 60000,
    epochCheckIntervalMs: 60000,
    ready: async () => ({state: {service_epoch: 'epoch-1'}}),
    readChronik: async () => ({
      status: 200,
      decoded: {data: {items: [{height: '42', block_id: BLK1, time: '1700000000'}]}},
    }),
    WebSocketImpl: FakeWebSocket,
  });

  // Rejects non-GET and cross-site
  const badMethod = makeRes();
  await feed.serve(makeReq('POST'), badMethod);
  assert.equal(badMethod.statusCode, 405);

  const crossSite = makeRes();
  await feed.serve(makeReq('GET', {'sec-fetch-site': 'cross-site'}), crossSite);
  assert.equal(crossSite.statusCode, 403);

  // Two clients share ONE upstream WS
  const c1 = makeRes();
  const c2 = makeRes();
  await feed.serve(makeReq(), c1);
  await feed.serve(makeReq(), c2);
  assert.equal(c1.statusCode, 200);
  assert.equal(c2.statusCode, 200);
  assert.equal(FakeWebSocket.instances.length, 1);
  assert.equal(FakeWebSocket.instances[0].sent.length, 2); // WsSub.txs + WsSub.blocks
  assert.match(c1.chunks.join(''), /event: snapshot\ndata: .*"mempool":null/);

  // 3rd client hits maxClients cap -> 503
  const c3 = makeRes();
  await feed.serve(makeReq(), c3);
  assert.equal(c3.statusCode, 503);

  // Disconnect both clients -> idle teardown closes upstream WS
  c1.end();
  c2.end();
  await new Promise(r => setTimeout(r, 50));
  assert.equal(feed.stats().clients, 0);
  assert.equal(feed.stats().upstreamConnected, false);
});

test('live-feed samples high-TPS tx events, always forwards blocks, sends confirmations as one frame, and circuit-breaks enrichment', async () => {
  FakeWebSocket.instances = [];
  let enrichCalls = 0;
  let failEnrich = false;
  let clock = 100000;

  const feed = createLiveFeed({
    api: new URL('http://127.0.0.1:9001'),
    maxEventsPerSec: 2,
    maxEnrichPerSec: 1,
    enrichMaxTps: 100,
    minedBatchMs: 10,
    idleTeardownMs: 1000,
    snapshotIntervalMs: 60000,
    epochCheckIntervalMs: 60000,
    ready: async () => ({state: {service_epoch: 'epoch-1'}}),
    readChronik: async () => ({status: 200, decoded: {data: {items: []}}}),
    readUpstream: async () => {
      enrichCalls++;
      if (failEnrich) return {status: 503, bytes: Buffer.alloc(0)};
      return {status: 200, bytes: encodeCoreTx(TX1, {hasToken: true, hasCovenant: true})};
    },
    WebSocketImpl: FakeWebSocket,
    now: () => clock,
  });

  const c1 = makeRes();
  await feed.serve(makeReq(), c1);
  const ws = FakeWebSocket.instances[0];

  // Emit 3 tx adds in same second; only 2 forwarded due to maxEventsPerSec=2, only 1 enriched
  ws.emitMessage(encodeWsTx(watchWire.TxMsgType.TX_ADDED_TO_MEMPOOL, TX1));
  ws.emitMessage(encodeWsTx(watchWire.TxMsgType.TX_ADDED_TO_MEMPOOL, TX2));
  ws.emitMessage(encodeWsTx(watchWire.TxMsgType.TX_ADDED_TO_MEMPOOL, '33'.repeat(32)));
  await new Promise(r => setTimeout(r, 20));

  const out1 = c1.chunks.join('');
  assert.equal((out1.match(/event: tx\n/g) || []).length, 2);
  assert.equal(enrichCalls, 1);
  assert.match(out1, /event: tx_meta/);
  assert.match(out1, /"has_token":true/);
  assert.match(out1, /"has_covenant":true/);

  // Block connected is ALWAYS forwarded even though tx rate cap was hit
  ws.emitMessage(encodeWsBlock(watchWire.BlockMsgType.BLK_CONNECTED, BLK1, 100));
  assert.match(c1.chunks.join(''), /event: block/);

  // A block's confirmations arrive as one frame naming only announced transactions
  clock += 500;
  const beforeConfirm = c1.chunks.length;
  for (const id of [BLK1, TX1, TX2]) ws.emitMessage(encodeWsTx(watchWire.TxMsgType.TX_CONFIRMED, id));
  assert.equal(c1.chunks.length, beforeConfirm);
  await new Promise(r => setTimeout(r, 30));
  assert.deepEqual(c1.chunks.slice(beforeConfirm), [`event: mined\ndata: ${JSON.stringify({txids: [TX1, TX2], mempool: null})}\n\n`]);

  // Trigger circuit breaker on 503 enrichment error in next second
  clock += 2500;
  failEnrich = true;
  ws.emitMessage(encodeWsTx(watchWire.TxMsgType.TX_ADDED_TO_MEMPOOL, '44'.repeat(32)));
  await new Promise(r => setTimeout(r, 20));
  assert.equal(feed.stats().circuitOpen, true);

  feed.closeAll();
});

test('live-feed tears down and closes SSE clients on service_epoch change', async () => {
  FakeWebSocket.instances = [];
  let epoch = 'epoch-1';
  const feed = createLiveFeed({
    api: new URL('http://127.0.0.1:9001'),
    epochCheckIntervalMs: 25,
    snapshotIntervalMs: 60000,
    ready: async () => ({state: {service_epoch: epoch}}),
    readChronik: async () => ({status: 200, decoded: {data: {items: []}}}),
    WebSocketImpl: FakeWebSocket,
  });

  const c1 = makeRes();
  await feed.serve(makeReq(), c1);
  assert.equal(feed.stats().clients, 1);

  epoch = 'epoch-2';
  await new Promise(r => setTimeout(r, 60));
  assert.equal(c1.writableEnded, true);
  assert.equal(feed.stats().clients, 0);
  assert.equal(feed.stats().upstreamConnected, false);
});
