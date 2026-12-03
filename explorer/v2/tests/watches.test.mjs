import {test} from 'node:test';
import assert from 'node:assert/strict';
import {TransactionWatches} from '../dist/watches.js';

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
