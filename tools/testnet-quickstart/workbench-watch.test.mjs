import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { watchTransaction } from './workbench-watch.mjs';

class WatchEvents extends EventTarget {
  closed = false;

  emit(type, payload) {
    this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(payload) }));
  }

  close() {
    this.closed = true;
  }
}

test('the inspector applies live status changes and rereads the details after reconnecting', async () => {
  const txid = '12'.repeat(32);
  const path = `/api/tx/${txid}`;
  const events = new WatchEvents();
  const shown = [];
  const reads = [];
  const close = watchTransaction(txid, path, { txStatus: 'unconfirmed', inMempool: true }, state => {
    shown.push(state);
  }, {
    connect: url => {
      assert.equal(url, `/api/v1/workbench/transactions/${txid}/events`);
      return events;
    },
    fetchDetail: async url => {
      reads.push(url);
      return { json: async () => ({ txStatus: 'unconfirmed', inMempool: true, afterReconnect: true }) };
    },
  });

  for (const txStatus of ['frozen', 'unconfirmed', 'unknown-future-status', 'frozen', 'confirmed']) {
    events.emit('status', { txStatus });
  }
  assert.deepEqual(shown.map(details => details.txStatus), ['frozen', 'unconfirmed', 'frozen', 'confirmed']);
  assert.equal(shown.at(-1).inMempool, false);
  assert.deepEqual(reads, []);

  events.emit('reload');
  await setImmediate();
  assert.deepEqual(reads, [path]);
  assert.deepEqual(shown.at(-1), { txStatus: 'unconfirmed', inMempool: true, afterReconnect: true });
  close();
  events.emit('status', { txStatus: 'frozen' });
  events.emit('reload');
  assert.equal(events.closed, true);
  assert.equal(shown.at(-1).txStatus, 'unconfirmed');
  assert.deepEqual(reads, [path]);
});

test('an earlier HTTP read cannot restore an outdated label or render after selection changes', async () => {
  const txid = '34'.repeat(32);
  const events = new WatchEvents();
  const shown = [];
  const requests = [];
  const close = watchTransaction(txid, `/api/utxo/${txid}/0`, {
    txStatus: 'unconfirmed',
    unspent: true,
  }, state => shown.push(state), {
    connect: () => events,
    fetchDetail: (_, { signal }) => new Promise(resolve => requests.push({ resolve, signal })),
  });
  events.emit('reload');
  events.emit('status', { txStatus: 'frozen' });
  requests[0].resolve({ json: async () => ({ txStatus: 'unconfirmed', unspent: false }) });
  await setImmediate();
  assert.deepEqual(shown.at(-1), { txStatus: 'frozen', unspent: false });

  events.emit('reload');
  close();
  assert.equal(requests[1].signal.aborted, true);
  requests[1].resolve({ json: async () => ({ txStatus: 'confirmed' }) });
  await setImmediate();
  assert.equal(shown.at(-1).txStatus, 'frozen');
});
