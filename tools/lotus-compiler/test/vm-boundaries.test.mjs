import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeTransaction, encodeTransaction, evaluateScript, vmNumber } from '../dist/vm.js';

import { evaluateViewScript } from '../dist/view-vm.js';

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

for (const evaluate of [evaluateScript, evaluateViewScript]) {
  test(`${evaluate.name} enforces the script byte limit independently of element size`, () => {
    const script = new Uint8Array(10_000).fill(0x60);
    script[9999] = 0x4e;
    evaluate(script, []);
    assert.throws(() => evaluate(new Uint8Array(10_001).fill(0x60), []), /script exceeds/);
  });

  test(`${evaluate.name} checks the initial stack before any drops`, () => {
    const drops = n => Uint8Array.of(...Array(n).fill(0x79), 0x4e);
    evaluate(drops(65), Array(65).fill(new Uint8Array()));
    evaluate(drops(8), Array(8).fill(new Uint8Array(8192)));
    assert.throws(() => evaluate(drops(9), Array(9).fill(new Uint8Array(8192))), /initial stack/);
    assert.throws(() => evaluate(drops(1001), Array(1001).fill(new Uint8Array())), /initial stack/);
  });
}

test('execution has a step limit even when static charging is skipped', () => {
  const loop = [0x10, ...vmNumber(256n), 0x69, 0x79];
  const script = Uint8Array.of(...loop, ...loop, ...Array(14).fill(0x60), 0x6a, 0x6a, 0x4e);
  assert.throws(() => evaluateScript(script, [], { skipStaticCost: true }), /step bound/);
});

test('witness decoding permits more arguments than fit on the execution stack', () => {
  const witness = { ...spend.witnesses[0], arguments: Array(1025).fill(new Uint8Array()) };
  const tx = { lock: 0n, inputs: [{ ...spend, witnesses: [witness] }], outputs: [output] };
  assert.equal(decodeTransaction(encodeTransaction(tx)).inputs[0].witnesses[0].arguments.length, 1025);
});
