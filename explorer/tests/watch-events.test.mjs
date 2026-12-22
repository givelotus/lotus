import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {test} from 'node:test';
import {setImmediate} from 'node:timers/promises';
import {Window} from 'happy-dom';
import {encodeTyped} from '../../wallets/node-pwa/src/lib/xpiaddr.js';
import {nativeAddress} from '../dist/address-codec.js';
import {AddressWatches, addressWatchPanel} from '../dist/address-watches.js';
import {ApiError} from '../dist/client.js';
import {WatchEvents} from '../dist/watch-events.js';
import {TransactionWatches, watchPanel} from '../dist/watches.js';
import {convertNodeHash} from '../node-hash.mjs';
import {serveWatchFeed} from '../watch-feed.mjs';
import {watchWire} from '../watch-wire.generated.mjs';

const txid = '01' + 'ab'.repeat(30) + 'ef';
const block = '34'.repeat(32);

test('watch panels apply live status events and reload on reconnect without out-of-order overwrites', async () => {
  const window = new Window({url: 'http://127.0.0.1/'});
  const controller = new AbortController();
  globalThis.window = window;
  globalThis.document = window.document;
  class EventSourceFixture {
    static instances = [];
    constructor(path) {
      this.path = path;
      EventSourceFixture.instances.push(this);
    }
    emit(data) { this.onmessage?.({data: JSON.stringify(data)}); }
    close() { this.closed = true; }
  }
  window.EventSource = EventSourceFixture;
  try {
    const native = encodeTyped('txpi', Buffer.alloc(32, 4), 1);
    const {root} = nativeAddress(native, 'txpi', true);
    const scope = [txid, block, txid].join(':');
    const snapshot = {chain_id: txid, genesis: block, profile_id: txid, height: '84'};
    const transactions = new TransactionWatches(scope, window.localStorage);
    const addresses = new AddressWatches(scope, 'txpi', window.localStorage, true);
    transactions.add(txid);
    addresses.add(native);
    let httpReads = 0, httpStatus = 'unconfirmed', wait;
    const addressPage = status => ({
      snapshot, snapshot_token: 'snapshot', coverage: {complete: true, through_height: '84'},
      data: {items: [], exhausted: true, unconfirmed_items: [{
        record: {txid, tx_status: status, out_idx: '0', flags: '0', has_token: false,
          is_burn: false, branches: [root], paths: [['0']], creation: null, spend: null},
      }]},
    });
    const client = {
      async request(route) {
        httpReads++;
        if (route === '/branches/outputs') {
          const result = addressPage(httpStatus);
          await wait;
          return result;
        }
        throw new ApiError(404, 'not_in_covered_chain', 'Not confirmed', snapshot, true);
      },
      async pendingTransaction(id) {
        httpReads++;
        const result = {txid: id, tx_status: httpStatus};
        await wait;
        return result;
      },
    };
    const feed = new WatchEvents(controller.signal);
    const transactionPanel = watchPanel(client, transactions, controller.signal, feed);
    const addressPanel = addressWatchPanel(client, addresses, controller.signal, '', feed);
    await setImmediate();
    const connection = EventSourceFixture.instances.at(-1);
    assert.equal(connection.path, '/api/v1/explorer/watch-events?txid=' + txid + '&branch=' + root);
    assert.equal(EventSourceFixture.instances[0].closed, true);
    connection.onopen();
    await setImmediate();
    const before = httpReads;
    const emitStatus = status => connection.emit({kind: 'status', txid, status});
    const assertLabel = (status, pattern) => {
      assert.equal(transactions.list()[0].observation.kind, status);
      assert.match(transactionPanel.textContent, pattern);
      assert.match(addressPanel.textContent, new RegExp('Incoming payments · 1 ' + status));
    };
    emitStatus('frozen');
    assertLabel('frozen', /Frozen by Snowstorm/);
    connection.emit({kind: 'future', txid, status: 'unconfirmed'});
    assertLabel('frozen', /Frozen by Snowstorm/);
    emitStatus('unconfirmed');
    assertLabel('unconfirmed', /Unconfirmed/);
    emitStatus('frozen');
    assertLabel('frozen', /Frozen by Snowstorm/);
    emitStatus('confirmed');
    assertLabel('confirmed', /Confirmed/);
    assert.equal(httpReads, before);

    let finish;
    wait = new Promise(resolve => { finish = resolve; });
    connection.onopen();
    await setImmediate();
    assert.equal(httpReads, before + 3);
    emitStatus('frozen');
    finish();
    await setImmediate();
    assertLabel('frozen', /Frozen by Snowstorm/);
    connection.onopen();
    await setImmediate();
    assertLabel('unconfirmed', /Unconfirmed/);
    assert.equal(httpReads, before + 6);
    controller.abort();
    assert.equal(connection.closed, true);
    emitStatus('confirmed');
    assertLabel('unconfirmed', /Unconfirmed/);
  } finally {
    controller.abort();
    delete globalThis.document;
    delete globalThis.window;
    await window.close();
  }
});

function decodeMaskedClientFrames(buffer) {
  const frames = [];
  let pos = 0;
  while (pos + 2 <= buffer.length) {
    const masked = (buffer[pos + 1] & 0x80) !== 0;
    let len = buffer[pos + 1] & 0x7f;
    pos += 2;
    if (len === 126) { len = buffer.readUInt16BE(pos); pos += 2; }
    else if (len === 127) { len = Number(buffer.readBigUInt64BE(pos)); pos += 8; }
    const mask = masked ? buffer.subarray(pos, pos + 4) : null;
    if (masked) pos += 4;
    const payload = Buffer.from(buffer.subarray(pos, pos + len));
    if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
    frames.push(payload);
    pos += len;
  }
  return frames;
}

for (const order of ['reverse-native', 'native']) {
  test(`standalone feed relays generated Chronik events in ${order} order while dropping future types`, async () => {
    const {WsMsg, MsgTx, TxMsgType, TxStatus} = watchWire;
    const txidWire = txid; // Raw 32-byte digest in Chronik binary protobuf
    const txidDisplay = convertNodeHash(txidWire, order);
    const branchWire = '09' + '55'.repeat(30) + 'f1';
    const branchDisplay = convertNodeHash(branchWire, order);
    const frames = [
      [TxMsgType.TX_STATUS_CHANGED, TxStatus.TX_STATUS_FROZEN],
      [27, TxStatus.TX_STATUS_UNCONFIRMED],
      [TxMsgType.TX_STATUS_CHANGED, TxStatus.TX_STATUS_UNCONFIRMED],
      [TxMsgType.TX_STATUS_CHANGED, TxStatus.TX_STATUS_FROZEN],
      [TxMsgType.TX_CONFIRMED, TxStatus.TX_STATUS_UNCONFIRMED],
    ].map(([type, status]) => {
      const tx = Buffer.concat([
        Buffer.from([MsgTx.msg_type * 8, type, MsgTx.txid * 8 + 2, 32]), Buffer.from(txidWire, 'hex'),
        // The generated protobuf omits the default unconfirmed value.
        ...(status ? [Buffer.from([MsgTx.tx_status * 8, status])] : []),
      ]);
      return Buffer.concat([Buffer.from([0x82, tx.length + 2, WsMsg.tx * 8 + 2, tx.length]), tx]);
    });
    const upstream = createServer();
    const sockets = new Set();
    const requests = [];
    const receivedSubs = [];
    upstream.on('upgrade', (req, socket) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
      requests.push(req.url);
      const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
      let buf = Buffer.alloc(0);
      socket.on('data', chunk => {
        buf = Buffer.concat([buf, chunk]);
        const decoded = decodeMaskedClientFrames(buf);
        if (decoded.length >= 3 && receivedSubs.length === 0) {
          receivedSubs.push(...decoded);
          socket.write(Buffer.concat(frames));
        }
      });
    });
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    const api = new URL('http://127.0.0.1:' + upstream.address().port);
    let matching = true;
    const gateway = createServer((req, res) => void serveWatchFeed(req, res, new URL(req.url, api).searchParams, {
      api, mount: '/chronik', order, watchResetBranch: true,
      ready: async () => matching ? {state: {service_epoch: 'verified'}} : null,
    }));
    gateway.listen(0, '127.0.0.1');
    await once(gateway, 'listening');
    const endpoint = 'http://127.0.0.1:' + gateway.address().port + '/api/v1/explorer/watch-events';
    const controller = new AbortController();
    try {
      assert.equal((await fetch(endpoint + '?upstream=https://example.invalid')).status, 400);
      assert.equal((await fetch(endpoint + '?txid=' + txidDisplay, {headers: {'Sec-Fetch-Site': 'cross-site'}})).status, 403);
      matching = false;
      assert.equal((await fetch(endpoint + '?txid=' + txidDisplay)).status, 503);
      assert.deepEqual(requests, []);
      matching = true;
      const response = await fetch(endpoint + '?txid=' + txidDisplay + '&branch=' + branchDisplay, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(2000)]),
      });
      assert.equal(response.status, 200);
      const reader = response.body.getReader();
      let text = '', events = [];
      while (events.length < 4) {
        const {value, done} = await reader.read();
        assert.equal(done, false);
        text += Buffer.from(value).toString();
        events = text.split('\n\n').slice(0, -1).filter(part => part.startsWith('data: '))
          .map(part => JSON.parse(part.slice(6)));
      }
      assert.deepEqual(requests, ['/chronik/ws']);
      assert.deepEqual(events.map(event => event.txid), Array(4).fill(txidDisplay));
      assert.deepEqual(events.map(event => event.status), ['frozen', 'unconfirmed', 'frozen', 'confirmed']);
      assert.ok(receivedSubs.some(frame => frame.includes(Buffer.from(txidDisplay, 'utf8'))),
        'WsSubTxId carries the active hash text order');
      assert.ok(receivedSubs.some(frame => frame.includes(Buffer.from(branchWire, 'hex'))),
        'WsSubScript carries raw digest bytes');
    } finally {
      controller.abort();
      for (const socket of sockets) socket.destroy();
      await Promise.all([
        new Promise(resolve => upstream.close(resolve)),
        new Promise(resolve => gateway.close(resolve)),
      ]);
    }
  });
}
