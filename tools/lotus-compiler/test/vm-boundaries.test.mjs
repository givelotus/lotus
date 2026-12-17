import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeTransaction, encodeTransaction } from '../dist/vm.js';

const spend = {
  prevTxid: new Uint8Array(32).fill(1), prevIndex: 0, sequence: 0xffffffff,
  flags: 1, pathIndex: 0, witnesses: [{ script: Uint8Array.of(0x4e), siblings: [], arguments: [] }],
};

test('coinbase shape still requires an output at decode', () => {
  const coinbase = { prevTxid: new Uint8Array(32), prevIndex: 0, sequence: 0xffffffff, flags: 2 };
  const wire = encodeTransaction({ lock: 0n, inputs: [coinbase], outputs: [] });
  assert.throws(() => decodeTransaction(wire), /coinbase shape/);
});

test('the wire codec round-trips drafts without outputs', () => {
  const tx = { lock: 0n, inputs: [spend], outputs: [] };
  assert.deepEqual(decodeTransaction(encodeTransaction(tx)), tx);
});

const output = { value: 1n, flags: 0, branches: [new Uint8Array(32).fill(2)], paths: [[0]] };

test('a repeated spend is rejected even without read inputs', () => {
  const wire = encodeTransaction({ lock: 0n, inputs: [spend, { ...spend, prevIndex: 1 }], outputs: [output] });
  const secondInput = encodeTransaction({ lock: 0n, inputs: [spend], outputs: [] }).length;
  wire[secondInput + 32] = 0;
  assert.throws(() => decodeTransaction(wire), /repeated outpoint/);
});
