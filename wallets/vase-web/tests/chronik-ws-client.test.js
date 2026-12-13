import test from 'node:test';
import assert from 'node:assert/strict';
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
    sockets[0].config.onMessage({ type: 'Tx', txid });
    sockets[1].config.onMessage({ type: 'Tx', txid: otherId });
    assert.deepEqual(inbox, [otherId]);
  } finally {
    subscription.close();
  }
});
