import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {Window} from 'happy-dom';
import {ApiError} from '../dist/client.js';
import {TransactionWatches, watchPanel} from '../dist/watches.js';

const transaction = 'ab'.repeat(32);
const block = '34'.repeat(32);
const scope = [transaction, block, transaction].join(':');
const otherScope = [transaction, block, block].join(':');

function storageFixture() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
}

test('validated watches survive reload and remain scoped to their chain profile', () => {
  const storage = storageFixture();
  const watches = new TransactionWatches(scope, storage);
  assert.throws(() => new TransactionWatches('unbound', storage));
  assert.throws(() => watches.add('../../not-a-transaction'));
  watches.add(transaction.toUpperCase());
  watches.add(transaction);
  watches.record(transaction, {kind: 'confirmed', block, height: '84'}, 100);
  assert.deepEqual(new TransactionWatches(scope, storage).list(), [
    {kind: 'transaction', id: transaction, checkedAt: 100, lastBlock: block,
      observation: {kind: 'confirmed', block, height: '84'}},
  ]);
  assert.deepEqual(new TransactionWatches(otherScope, storage).list(), []);
  watches.record(transaction, {kind: 'missing'}, 110);
  assert.equal(watches.list()[0].lastBlock, block);
  watches.remove(transaction);
  watches.record(transaction, {kind: 'unavailable'}, 115);
  assert.deepEqual(watches.list(), []);
});

test('malformed or unsupported stored records cannot become active watches', () => {
  const storage = storageFixture();
  const watches = new TransactionWatches(scope, storage);
  const key = 'lotus-explorer-watches-v1:' + scope;
  storage.setItem(key, '[malformed');
  assert.deepEqual(watches.list(), []);
  storage.setItem(key, JSON.stringify([
    {kind: 'transaction', id: 'not-a-transaction'},
    {kind: 'address', id: transaction, checkedAt: null, lastBlock: null, observation: null},
  ]));
  assert.deepEqual(watches.list(), []);
});

test('online refresh reads current pending and confirmed states for every saved transaction', async () => {
  const window = new Window({url: 'http://127.0.0.1/'});
  const controller = new AbortController();
  globalThis.window = window;
  globalThis.document = window.document;
  try {
    const snapshot = {chain_id: transaction, genesis: block, profile_id: transaction};
    const watches = new TransactionWatches(scope, window.localStorage);
    watches.add(transaction);
    watches.add(block);
    let phase = 'initial';
    const reads = [];
    const client = {
      async request(route) {
        const id = route.split('/').at(-1);
        reads.push(id);
        if (phase === 'after reconnect' && id === block) {
          return {snapshot, data: {location: {height: '85', block_id: block}}};
        }
        throw new ApiError(404, 'not_in_covered_chain', 'Not confirmed', snapshot, true);
      },
      async pendingTransaction(txid) {
        return {txid, tx_status: phase === 'initial' ? 'frozen' : 'unconfirmed'};
      },
    };
    const panel = watchPanel(client, watches, controller.signal);
    await setImmediate();
    assert.match(panel.textContent, /Frozen by Snowstorm/);
    assert.deepEqual(reads, [transaction, block]);
    assert.deepEqual(watches.list().map(entry => entry.observation.kind), ['frozen', 'frozen']);

    phase = 'after reconnect';
    window.dispatchEvent(new window.Event('online'));
    await setImmediate();
    assert.deepEqual(reads, [transaction, block, transaction, block]);
    assert.deepEqual(watches.list().map(entry => entry.observation.kind), ['unconfirmed', 'confirmed']);
    assert.match(panel.textContent, /Unconfirmed/);
    assert.match(panel.textContent, /Included in block 85/);
    assert.doesNotMatch(panel.textContent, /Frozen by Snowstorm/);
  } finally {
    controller.abort();
    delete globalThis.document;
    delete globalThis.window;
    await window.close();
  }
});
