import assert from 'node:assert/strict';
import test from 'node:test';
import { staticInvocationCu } from '../dist/vm-cost.js';

function instructionCost(scriptHex, initialSizes = []) {
  const script = Buffer.from(scriptHex, 'hex');
  return staticInvocationCu(script, initialSizes, 0, 0) - BigInt(script.length);
}

test('CHECKDATASIG charges the immediately preceding literal selector', () => {
  const operands = [64, 32, 32];
  for (const [literal, price] of [
    ['00', 320n], ['4e', 870n], ['4f', 49_400n], ['50', 330n],
    ['51', 730n], ['52', 1_150n], ['53', 2_000n], ['54', 801n], ['55', 801n], ['56', 801n], ['57', 49_400n], ['4d', 49_400n], ['1001000000000000000000000000000000', 870n],
  ]) {
    assert.equal(instructionCost(literal + 'bd', operands), instructionCost(literal) + price, literal);
  }
  assert.equal(instructionCost('bd', [...operands, 16]), 49_400n);
  assert.equal(instructionCost('0060bd', operands), instructionCost('0060') + 49_400n);
  assert.equal(instructionCost('7900bd'), instructionCost('7900') + 320n);
});

test('Merkle charges a fixed base and priced, bounded proof steps', () => {
  for (const [op, leafAndKey] of [['c0', [32]], ['c1', [32, 32]]]) {
    for (const [literal, step] of [['00', 2n], ['4e', 2n], ['4f', 2n], ['50', 4n], ['51', 4n]]) {
      assert.equal(instructionCost(literal + op, [...leafAndKey, 95]),
        instructionCost(literal) + 3n + 2n * step, op + literal);
    }
    assert.equal(instructionCost(op, [...leafAndKey, 0, 16]), 3n);
    assert.equal(instructionCost(op, [...leafAndKey, 64, 16]), 11n);
  }
  assert.equal(instructionCost('c0', [32, 8192, 16]), 3n + 64n * 4n);
  assert.equal(instructionCost('c1', [32, 32, 8192, 16]), 3n + 256n * 4n);
  assert.equal(instructionCost('7900c0'), instructionCost('7900') + 3n + 64n * 2n);
  assert.equal(instructionCost('7900c1'), instructionCost('7900') + 3n + 256n * 2n);
});

test('loop fallback keeps literal selectors with worst-case sizes', () => {
  // A body that changes stack height uses worst-case sizes. Its ZERO and
  // DROP each cost 81 cu at those sizes. Loop setup and close total 5 cu.
  assert.equal(instructionCost('4e6900bd6a', [64, 32, 32]), 5n + 81n + 320n);
  assert.equal(instructionCost('4e6900c0796a', [32]), 5n + 81n + (3n + 64n * 2n) + 81n);
});

test('the byte rate rounds the combined operand and result sizes once', () => {
  assert.equal(instructionCost('7a', [32]), 2n);
});

// Expected charges from tools/lotus-v2-reference (approved_cost.static_invocation_charges),
// which follows the node's size pass (vm_cost.inc, ENFORCEOUTPUT): one input, two outputs.
// `<template> ZERO ENFORCEOUTPUT SHA256` over a 32-byte argument is 12 bytes + PUSH 2
// + ZERO 2 + ENFORCEOUTPUT (2 + 1 per output) 4 + SHA256 of 32 bytes 4 = 24 cu.
test('ENFORCEOUTPUT with a template push keeps the stack sizes it leaves', () => {
  const cu = (hex, sizes) => staticInvocationCu(Buffer.from(hex, 'hex'), sizes, 1, 2);
  const hdr = (flags = 0, { pre = '', count = 0, mask = 0, smask = 0, state = 0, output = 0, post = '' } = {}) => {
    const u16 = (n) => Buffer.from([n & 0xff, n >> 8]).toString('hex');
    const t = Buffer.from(flags.toString(16).padStart(2, '0') + pre + count.toString(16).padStart(2, '0')
      + u16(mask) + u16(smask) + state.toString(16).padStart(2, '0') + output.toString(16).padStart(2, '0') + post, 'hex');
    return Buffer.concat([Buffer.from([t.length]), t]).toString('hex');
  };
  const tail = '00ebb8';
  // Every mode off; the claim may be any number push.
  assert.equal(cu(hdr() + tail, [32]), 24n);
  assert.equal(cu(hdr() + '51eb7ab8', [32]), 27n);
  // FROM_STACK value and one stack root, or a stack state root and output index: two more pops.
  assert.equal(cu(hdr(3, { smask: 1 }) + tail, [7, 32, 16]), 24n);
  assert.equal(cu(hdr(0, { state: 2, output: 2 }) + tail, [7, 32, 16]), 24n);
  // Fields carried in the template.
  assert.equal(cu(hdr(1, { pre: '0100000000000000' }) + tail, [32]), 32n);
  assert.equal(cu(hdr(8, { pre: '22'.repeat(32) }) + tail, [32]), 56n);
  assert.equal(cu(hdr(0, { state: 1, post: '11'.repeat(32) }) + tail, [32]), 56n);
  assert.equal(cu(hdr(0, { output: 1, post: '0500' }) + tail, [32]), 26n);
  assert.equal(cu(hdr(0, { count: 2, mask: 2, post: '33'.repeat(32) }) + tail, [32]), 56n);
  assert.equal(cu(hdr(0x10, { post: '010103' }) + tail, [32]), 27n);
  // Templates the node rejects, and a claim that is not a push, charge the rest at the limit.
  assert.equal(cu('09' + '00'.repeat(9) + tail, [32]), 264n); // trailing byte
  assert.equal(cu(hdr(0, { count: 1, mask: 2 }) + tail, [32]), 263n); // mask beyond count
  assert.equal(cu(hdr(0, { state: 1, post: '00'.repeat(32) }) + tail, [32]), 295n); // zero state root
  assert.equal(cu(hdr(0x10, { post: '010104' }) + tail, [32]), 266n); // path index past the branches
  assert.equal(cu(hdr(0x10, { post: 'fd01000103' }) + tail, [32]), 268n); // non-shortest CompactSize
  assert.equal(cu(hdr(0x60) + tail, [32]), 263n); // burn with inherited paths
  assert.equal(cu(hdr() + '007aebb8', [32]), 266n);
});

test('ROLL (0x7e) adds floor(depth / 32) surcharge while PICK (0x7d) does not', () => {
  const push16 = (n) => {
    const b = Buffer.alloc(16);
    b.writeBigInt64LE(BigInt(n), 0);
    return '10' + b.toString('hex');
  };
  for (const depth of [0, 31, 32, 63, 64, 96]) {
    const prefix = '4e'.repeat(40) + push16(depth);
    const roll = instructionCost(prefix + '7e', Array(60).fill(32));
    const pick = instructionCost(prefix + '7d', Array(60).fill(32));
    assert.equal(roll - pick, BigInt(Math.floor(depth / 32)), `literal depth ${depth}`);
  }
  for (const n of [1, 32, 33, 34, 64]) {
    const roll = instructionCost('7e', Array(n).fill(32));
    const base = n === 1 ? 10n : 2n;
    const depthCost = n >= 2 ? BigInt(Math.floor((n - 2) / 32)) : 0n;
    assert.equal(roll, base + depthCost, `dynamic stack size ${n}`);
  }
  assert.equal(instructionCost('7e', []) - instructionCost('7d', []), 31n);
});
