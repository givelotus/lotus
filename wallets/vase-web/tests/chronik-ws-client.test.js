import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { ChronikClient, CoreProto, fromHex } from '@givelotus/chronik-client';
import { trackActivityStatus, withActivityStatus } from '../src/activity.js';
import { subscribeChronikBlocks, validatedSameOriginChronikUrl } from '../src/chronik-ws.js';

test('validatedSameOriginChronikUrl accepts exact same-origin http/https and rejects cross-origin', () => {
  assert.equal(
    validatedSameOriginChronikUrl('https://wallet.lotus.net', 'https://wallet.lotus.net'),
    'https://wallet.lotus.net/api/v1/chronik',
  );
  assert.equal(
    validatedSameOriginChronikUrl('http://127.0.0.1:4181', 'http://127.0.0.1:4181'),
    'http://127.0.0.1:4181/api/v1/chronik',
  );
  assert.throws(
    () => validatedSameOriginChronikUrl('https://evil.example', 'https://wallet.lotus.net'),
    /same origin/i,
  );
  assert.throws(
    () => validatedSameOriginChronikUrl('https://wallet.lotus.net/extra', 'https://wallet.lotus.net'),
    /exact http: or https:/i,
  );
});

test('subscribeChronikBlocks subscribes to blocks, forwards block messages, and unsubscribes on close', async () => {
  let capturedUrl = '';
  let capturedOrder;
  let capturedConfig;
  let subscribed = false;
  let unsubscribed = false;
  let closed = false;
  const received = [];

  const sub = subscribeChronikBlocks({
    origin: 'https://wallet.lotus.net',
    currentOrigin: 'https://wallet.lotus.net',
    coreHashOrder: 'native',
    onBlock: (msg) => received.push(msg),
    clientFactory: (url, order) => {
      capturedUrl = url;
      capturedOrder = order;
      return {
        ws(config) {
          capturedConfig = config;
          return {
            subscribeToBlocks() { subscribed = true; },
            unsubscribeFromBlocks() { unsubscribed = true; },
            async waitForOpen() { config.onConnect?.(); },
            close() { closed = true; },
          };
        },
      };
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(capturedUrl, 'https://wallet.lotus.net/api/v1/chronik');
  assert.equal(capturedOrder, 'native');
  assert.equal(subscribed, true);
  assert.equal(capturedConfig.autoReconnect, false);

  capturedConfig.onMessage({ type: 'Block', msgType: 'BLK_CONNECTED', blockHeight: 123 });
  capturedConfig.onMessage({ type: 'Error', msg: 'ignored' });
  assert.equal(received.length, 1);
  assert.equal(received[0].blockHeight, 123);

  sub.close();
  assert.equal(unsubscribed, true);
  assert.equal(closed, true);
});

test('subscribeChronikBlocks fails gracefully and reconnects with backoff when WS is unavailable', async () => {
  let attempts = 0;
  let reconnected = 0;
  let activeConfig;

  const sub = subscribeChronikBlocks({
    origin: 'http://127.0.0.1:4181',
    currentOrigin: 'http://127.0.0.1:4181',
    initialDelayMs: 15,
    maxDelayMs: 40,
    onReconnect: () => { reconnected += 1; },
    clientFactory: () => ({
      ws(config) {
        activeConfig = config;
        attempts += 1;
        return {
          subscribeToBlocks() {},
          unsubscribeFromBlocks() {},
          async waitForOpen() {
            if (attempts === 1) throw new Error('WS unavailable');
            config.onConnect?.();
          },
          close() {},
        };
      },
    }),
  });

  try {
    await new Promise((resolve) => setTimeout(resolve, 45));
    assert.ok(attempts >= 2, `expected reconnect attempt, got ${attempts}`);
    assert.equal(reconnected, 0);

    // Simulate drop after initial successful connection, then reconnect
    activeConfig.onEnd?.();
    await new Promise((resolve) => setTimeout(resolve, 45));
    assert.equal(reconnected, 1);
  } finally {
    sub.close();
  }
});

test('watched branches and payments are restored before reloading after reconnect', async () => {
  const root = 'ab'.repeat(32);
  const txid = 'cd'.repeat(32);
  const otherId = 'ef'.repeat(32);
  const sockets = [];
  const inbox = [];
  let finishReconnect;
  const reconciled = new Promise(resolve => { finishReconnect = resolve; });
  const subscription = subscribeChronikBlocks({
    origin: 'http://127.0.0.1:4181',
    currentOrigin: 'http://127.0.0.1:4181',
    initialDelayMs: 0,
    onTransaction: (msg) => inbox.push(msg.txid),
    onReconnect: () => finishReconnect(sockets.at(-1).calls),
    clientFactory: () => ({
      ws(config) {
        const calls = [];
        sockets.push({ config, calls });
        return {
          subscribeToBlocks() { calls.push(['blocks']); },
          unsubscribeFromBlocks() {},
          subscribeToScript(type, payload) { calls.push([type, payload]); },
          unsubscribeFromScript(type, payload) { calls.push(['remove', type, payload]); },
          subscribeToTxid(id) { calls.push(['txid', id]); },
          unsubscribeFromTxid(id) { calls.push(['remove', 'txid', id]); },
          async waitForOpen() { config.onConnect(); },
          close() {},
        };
      },
    }),
  });
  try {
    subscription.setWatches({ branchRoots: [root], txids: [txid] });
    subscription.setWatches({ branchRoots: [root, root], txids: [otherId] });
    assert.deepEqual(sockets[0].calls, [
      ['blocks'], ['branch', root], ['txid', txid], ['remove', 'txid', txid], ['txid', otherId],
    ]);
    sockets[0].config.onEnd();
    assert.deepEqual(await reconciled, [['blocks'], ['branch', root], ['txid', otherId]]);
    sockets[0].config.onMessage({ type: 'Tx', msgType: 'TX_ADDED_TO_MEMPOOL', txid });
    sockets[1].config.onMessage({ type: 'Tx', msgType: 'TX_ADDED_TO_MEMPOOL', txid: otherId });
    assert.deepEqual(inbox, [otherId]);
  } finally {
    subscription.close();
  }
});

for (const [label, coreHashOrder, expectedSubTxid] of [
  ['default (reverse-native)', undefined, '23'.repeat(31) + '01'],
  ['reverse-native', 'reverse-native', '23'.repeat(31) + '01'],
  ['native', 'native', '01' + '23'.repeat(31)],
]) {
  test(`freeze and thaw update watched activity directly with ${label} hash order`, async () => {
    const txid = '01' + '23'.repeat(31);
    const unchanged = { txid: '45'.repeat(32), direction: 'received', state: 'pending', txStatus: 'unconfirmed' };
    let records = [
      { txid, direction: 'sent', value: 1_000_000n, state: 'pending', txStatus: 'unconfirmed' },
      unchanged,
    ];
    const observed = [];
    const sockets = [];
    class PreviewSocket {
      readyState = 0;
      sent = [];
      constructor() {
        sockets.push(this);
        queueMicrotask(() => {
          this.readyState = 1;
          this.onopen();
        });
      }
      send(data) { this.sent.push(CoreProto.WsSub.decode(new Uint8Array(data))); }
      close() { this.readyState = 3; }
    }
    const tracker = trackActivityStatus();
    let reloads = 0;
    let didReconnect;
    const reconnected = new Promise(resolve => { didReconnect = resolve; });
    const sub = subscribeChronikBlocks({
      origin: 'http://127.0.0.1:4181',
      currentOrigin: 'http://127.0.0.1:4181',
      ...(coreHashOrder !== undefined && { coreHashOrder }),
      initialDelayMs: 0,
      onTransaction: () => { reloads += 1; },
      onTransactionStatus: (id, status) => {
        observed.push([id, status]);
        tracker.record(id, status);
        records = records.map(record => record.txid === id ? withActivityStatus(record, status) : record);
      },
      onReconnect: async () => {
        reloads += 1;
        records = await tracker.read(async (updates) => {
          const indexed = { ...records[0], state: 'pending', txStatus: 'unconfirmed' };
          return [withActivityStatus(indexed, updates.get(txid)), unchanged];
        });
        didReconnect();
      },
      clientFactory: (baseUrl, order) =>
        new ChronikClient({ baseUrl, coreHashOrder: order, WebSocket: PreviewSocket }),
    });
    try {
      sub.setWatches({ branchRoots: [], txids: [txid] });
      await setImmediate();
      assert.equal(sockets[0].sent.find(subscription => subscription.txid).txid.txid, expectedSubTxid);
      const defaults = CoreProto.MsgTx.decode(new Uint8Array());
      const { TX_STATUS_CHANGED, TX_CONFIRMED } = CoreProto.TxMsgType;
      const statusEnum = {
        unconfirmed: CoreProto.TxStatus.TX_STATUS_UNCONFIRMED,
        frozen: CoreProto.TxStatus.TX_STATUS_FROZEN,
        confirmed: CoreProto.TxStatus.TX_STATUS_CONFIRMED,
      };
      const emit = async (msgType, status = 'unconfirmed') => {
        const data = CoreProto.WsMsg.encode({
          tx: { ...defaults, msgType, txid: fromHex(txid), txStatus: statusEnum[status] },
        }).finish();
        sockets[0].onmessage({ data });
        await setImmediate();
      };
      for (const state of ['frozen', 'unconfirmed', 'frozen']) {
        await emit(TX_STATUS_CHANGED, state);
        assert.equal(records[0].txStatus, state);
      }
      await emit(89);
      await emit(TX_STATUS_CHANGED, 'confirmed');
      assert.equal(records[0].txStatus, 'frozen');
      assert.equal(reloads, 0);
      await emit(TX_CONFIRMED);
      assert.equal(records[0].txStatus, 'confirmed');
      assert.equal(records[0].state, 'confirmed');
      assert.equal(records[0].value, 1_000_000n);
      assert.equal(records[1], unchanged);
      assert.equal(reloads, 1);
      assert.deepEqual(observed, ['frozen', 'unconfirmed', 'frozen', 'confirmed'].map(status => [txid, status]));
      sockets[0].onclose({ code: 1006 });
      await reconnected;
      assert.equal(reloads, 2);
      assert.equal(records[0].txStatus, 'unconfirmed');
    } finally {
      sub.close();
    }
  });
}

test('a status event during an HTTP read wins over its older status', async () => {
  const tracker = trackActivityStatus();
  const record = { txid: 'ac'.repeat(32), direction: 'received', state: 'pending', txStatus: 'frozen' };
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const refresh = tracker.read(async (updates) => {
    const older = await pending;
    return withActivityStatus(older, updates.get(older.txid));
  });
  tracker.record(record.txid, 'unconfirmed');
  finish(record);
  assert.equal((await refresh).txStatus, 'unconfirmed');
  const reconciled = await tracker.read(async updates => withActivityStatus(record, updates.get(record.txid)));
  assert.equal(reconciled.txStatus, 'frozen');
});
