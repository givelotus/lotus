import assert from 'node:assert/strict';
import test from 'node:test';
import { getPaymentNote, savePaymentNote } from '../src/notes.js';

function memoryStorage() {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
}

test('private payment notes are bounded, normalized and checkpoint scoped', () => {
  const storage = memoryStorage();
  const txid = 'a'.repeat(64);
  assert.equal(savePaymentNote('checkpoint-a', txid, `  Dinner\n${'x'.repeat(90)}  `, storage), true);
  assert.equal(getPaymentNote('checkpoint-a', txid, storage).length, 80);
  assert.equal(getPaymentNote('checkpoint-b', txid, storage), '');
  assert.equal(savePaymentNote('checkpoint-a', txid, '', storage), true);
  assert.equal(getPaymentNote('checkpoint-a', txid, storage), '');
});

test('invalid transaction ids and missing checkpoints never write notes', () => {
  const storage = memoryStorage();
  assert.equal(savePaymentNote('checkpoint', 'not-a-txid', 'Dinner', storage), false);
  assert.equal(savePaymentNote('', 'a'.repeat(64), 'Dinner', storage), false);
});
