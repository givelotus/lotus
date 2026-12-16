import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { blake3 } from '@noble/hashes/blake3';
import { concat, hex, tagged } from '../dist/compiler.js';
import { P03_OPCODES } from '../dist/opcodes.js';
import { optimizeInstructions } from '../dist/optimizer.js';
import { evaluateViewScript, isViewOpcode, viewNumber } from '../dist/view-vm.js';
import {
  EMPTY_SMT_NODE,
  MAX_ELEMENT_BYTES,
  VMError,
  evaluateScript,
  isAssignedOpcode,
  opcodeNameForByte,
  smtKeyHash,
  smtLeafHash,
  smtNodeHash,
  smtRoot,
  vmNumber,
} from '../dist/vm.js';
import { staticInvocationCu } from '../dist/vm-cost.js';
import { pythonWith } from './support.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function runBothVms(scriptHex, args) {
  const script = Buffer.from(scriptHex, 'hex');
  const viewRes = evaluateViewScript(script, args);
  const vmRes = evaluateScript(concat(script, Uint8Array.of(0x91)), [viewRes, ...args]);
  assert.equal(vmRes.stack.length, 1);
  assert.deepEqual(vmRes.stack[0], vmNumber(1n));
  return viewRes;
}

function assertBothFail(scriptHex, args) {
  const script = Buffer.from(scriptHex, 'hex');
  assert.throws(() => evaluateScript(concat(script, Uint8Array.of(0x79, 0x4e)), args), VMError);
  assert.throws(() => evaluateViewScript(script, args));
}

test('opcode registry and assigned set include SLICE, SPLICE, and SMT_ROOT', () => {
  assert.deepEqual(P03_OPCODES.SLICE, { byte: 0x95, group: 'bytes', pops: 3, pushes: 1, delta: -2 });
  assert.deepEqual(P03_OPCODES.SPLICE, { byte: 0x96, group: 'bytes', pops: 4, pushes: 1, delta: -3 });
  assert.deepEqual(P03_OPCODES.SMT_ROOT, { byte: 0xc7, group: 'cryptography', pops: 4, pushes: 1, delta: -3 });
  for (const [op, name] of [[0x95, 'SLICE'], [0x96, 'SPLICE'], [0xc7, 'SMT_ROOT']]) {
    assert.equal(isAssignedOpcode(op), true);
    assert.equal(isViewOpcode(op), true);
    assert.equal(opcodeNameForByte(op), name);
  }
});

test('SLICE (0x95) handles valid ranges and rejects out-of-bounds or negative inputs', () => {
  const data = Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(runBothVms('95', [data, vmNumber(2n), vmNumber(4n)]), Uint8Array.from([2, 3, 4, 5]));
  assert.deepEqual(runBothVms('95', [data, vmNumber(0n), vmNumber(0n)]), new Uint8Array(0));
  assert.deepEqual(runBothVms('95', [data, vmNumber(10n), vmNumber(0n)]), new Uint8Array(0));
  assert.deepEqual(runBothVms('95', [data, vmNumber(0n), vmNumber(10n)]), data);
  assert.deepEqual(runBothVms('95', [new Uint8Array(0), vmNumber(0n), vmNumber(0n)]), new Uint8Array(0));

  assertBothFail('95', [data, vmNumber(-1n), vmNumber(1n)]);
  assertBothFail('95', [data, vmNumber(0n), vmNumber(-1n)]);
  assertBothFail('95', [data, vmNumber(8n), vmNumber(3n)]);
  assertBothFail('95', [data, vmNumber(11n), vmNumber(0n)]);
  assertBothFail('95', [data, vmNumber((1n << 127n) - 1n), vmNumber(1n)]);
  assertBothFail('95', [data, vmNumber(0n)]); // underflow
});

test('SPLICE (0x96) handles replacement, insertion, deletion, and MAX_ELEMENT_BYTES boundary', () => {
  const data = Uint8Array.from([10, 11, 12, 13, 14]);
  const repl = Uint8Array.from([99, 100]);
  // Replace middle [11, 12] -> [99, 100]
  assert.deepEqual(runBothVms('96', [data, repl, vmNumber(1n), vmNumber(2n)]), Uint8Array.from([10, 99, 100, 13, 14]));
  // Insert at start
  assert.deepEqual(runBothVms('96', [data, repl, vmNumber(0n), vmNumber(0n)]), Uint8Array.from([99, 100, 10, 11, 12, 13, 14]));
  // Insert at end
  assert.deepEqual(runBothVms('96', [data, repl, vmNumber(5n), vmNumber(0n)]), Uint8Array.from([10, 11, 12, 13, 14, 99, 100]));
  // Delete middle
  assert.deepEqual(runBothVms('96', [data, new Uint8Array(0), vmNumber(1n), vmNumber(3n)]), Uint8Array.from([10, 14]));
  // Replace all with empty
  assert.deepEqual(runBothVms('96', [data, new Uint8Array(0), vmNumber(0n), vmNumber(5n)]), new Uint8Array(0));

  // Exact MAX_ELEMENT_BYTES (8192) boundary succeeds
  const full = new Uint8Array(MAX_ELEMENT_BYTES).fill(0xaa);
  const patch10 = new Uint8Array(10).fill(0xbb);
  const splicedFull = runBothVms('96', [full, patch10, vmNumber(100n), vmNumber(10n)]);
  assert.equal(splicedFull.length, MAX_ELEMENT_BYTES);
  assert.equal(splicedFull[99], 0xaa);
  assert.equal(splicedFull[100], 0xbb);
  assert.equal(splicedFull[109], 0xbb);
  assert.equal(splicedFull[110], 0xaa);

  // 8190 + 2 = 8192 succeeds; 8190 + 3 = 8193 fails
  const almost = new Uint8Array(MAX_ELEMENT_BYTES - 2).fill(0x11);
  assert.equal(runBothVms('96', [almost, repl, vmNumber(0n), vmNumber(0n)]).length, MAX_ELEMENT_BYTES);
  assertBothFail('96', [almost, Uint8Array.from([1, 2, 3]), vmNumber(0n), vmNumber(0n)]);
  assertBothFail('96', [full, Uint8Array.from([1]), vmNumber(0n), vmNumber(0n)]);

  // Out-of-bounds and negative rejections
  assertBothFail('96', [data, repl, vmNumber(-1n), vmNumber(0n)]);
  assertBothFail('96', [data, repl, vmNumber(0n), vmNumber(-1n)]);
  assertBothFail('96', [data, repl, vmNumber(4n), vmNumber(2n)]);
  assertBothFail('96', [data, repl, vmNumber(0n)]); // underflow
});

test('SMT_ROOT (0xc7) tagged hashes, empty/multi/256-sibling proofs, and error rejections', () => {
  // Tagged hash helpers match canonical Lotus/<label>\0 framing
  const payload = Uint8Array.from([1, 2, 3]);
  assert.deepEqual(smtKeyHash(payload), tagged('smt-key', payload));
  assert.deepEqual(smtLeafHash(payload), tagged('smt-leaf', payload));
  const z32 = new Uint8Array(32);
  assert.deepEqual(smtNodeHash(0, z32, z32), tagged('smt-node', concat(Uint8Array.of(0x01, 0), z32, z32)));

  // EMPTY_SMT_NODE table properties
  assert.equal(EMPTY_SMT_NODE.length, 256);
  assert.deepEqual(EMPTY_SMT_NODE[0], z32);
  for (let s = 0; s < 255; s++) {
    assert.deepEqual(EMPTY_SMT_NODE[s + 1], smtNodeHash(s, EMPTY_SMT_NODE[s], EMPTY_SMT_NODE[s]));
  }

  // Empty tree root: leaf=0^32, mask=0^32, siblings=empty
  const expectedEmptyRoot = smtNodeHash(255, EMPTY_SMT_NODE[255], EMPTY_SMT_NODE[255]);
  assert.deepEqual(runBothVms('c7', [z32, z32, z32, new Uint8Array(0)]), expectedEmptyRoot);
  // Any key with empty leaf & empty mask gives the exact same empty root
  const anyKey = smtKeyHash(Uint8Array.from([42]));
  assert.deepEqual(runBothVms('c7', [z32, anyKey, z32, new Uint8Array(0)]), expectedEmptyRoot);

  // Two-leaf tree consistency: keys differ at level 0 (bit 0 = 0 vs bit 0 = 1)
  const keyA = new Uint8Array(32); // bit 0 = 0
  const keyB = new Uint8Array(32); keyB[0] = 1; // bit 0 = 1
  const leafA = smtLeafHash(Uint8Array.from([0xaa]));
  const leafB = smtLeafHash(Uint8Array.from([0xbb]));
  const mask0 = new Uint8Array(32); mask0[0] = 1; // only level 0 non-empty sibling
  const rootFromA = runBothVms('c7', [leafA, keyA, mask0, leafB]);
  const rootFromB = runBothVms('c7', [leafB, keyB, mask0, leafA]);
  assert.deepEqual(rootFromA, rootFromB);
  // Verify manual level-0 combination: keyA has bit 0 = 0 -> left=leafA, right=leafB
  let manual = smtNodeHash(0, leafA, leafB);
  for (let s = 1; s < 256; s++) manual = smtNodeHash(s, manual, EMPTY_SMT_NODE[s]);
  assert.deepEqual(rootFromA, manual);

  // Full 256-sibling proof (8,192 B, no popcount cap) succeeds in both VMs
  const fullMask = new Uint8Array(32).fill(0xff);
  const fullSiblings = new Uint8Array(256 * 32);
  for (let s = 0; s < 256; s++) {
    fullSiblings.set(smtLeafHash(Uint8Array.of(s, s ^ 0x55)), s * 32);
  }
  const fullRoot = runBothVms('c7', [leafA, anyKey, fullMask, fullSiblings]);
  assert.equal(fullRoot.length, 32);
  assert.deepEqual(fullRoot, smtRoot(leafA, anyKey, fullMask, fullSiblings));

  // Non-canonical empty sibling rejection (mask bit set but sibling == EMPTY_SMT_NODE[s])
  assertBothFail('c7', [leafA, keyA, mask0, EMPTY_SMT_NODE[0]]);
  const mask255 = new Uint8Array(32); mask255[31] = 0x80;
  assertBothFail('c7', [leafA, keyA, mask255, EMPTY_SMT_NODE[255]]);

  // Truncated / trailing siblings rejection
  assertBothFail('c7', [leafA, keyA, mask0, new Uint8Array(0)]);
  assertBothFail('c7', [leafA, keyA, mask0, new Uint8Array(31)]);
  assertBothFail('c7', [leafA, keyA, mask0, new Uint8Array(64)]);
  assertBothFail('c7', [leafA, keyA, z32, leafB]);

  // Bad operand lengths
  assertBothFail('c7', [new Uint8Array(31), keyA, z32, new Uint8Array(0)]);
  assertBothFail('c7', [leafA, new Uint8Array(31), z32, new Uint8Array(0)]);
  assertBothFail('c7', [leafA, keyA, new Uint8Array(31), new Uint8Array(0)]);
  assertBothFail('c7', [leafA, keyA, z32]); // underflow
});

test('static cost pass for SLICE, SPLICE, and SMT_ROOT (TS and Python parity)', () => {
  const cu = (scriptHex, sizes, inputs = 0, outputs = 0) =>
    staticInvocationCu(Buffer.from(scriptHex, 'hex'), sizes, inputs, outputs);
  const opCu = (scriptHex, sizes) => cu(scriptHex, sizes) - BigInt(scriptHex.length / 2);

  // SLICE (0x95): [1, 0, 1]
  // Constant len = 4 (0x51) on 4096-byte buffer -> bound = min(4, 4096) = 4
  // N(4) costs 1 + ceil(16/1024) = 2; SLICE costs 1 + ceil(4/1024) = 2; SHA256(4) costs 3 + ceil(20/1024) = 4
  assert.equal(opCu('5195b8', [4096, 16]), 2n + 2n + 4n);
  // Constant len = 4 on 2-byte buffer -> bound = min(4, 2) = 2
  assert.equal(opCu('5195b8', [2, 16]), 2n + 2n + 4n);
  // Dynamic len on 4096-byte buffer -> bound = 4096; SLICE costs 1 + 4 = 5; SHA256(4096) costs 3 + 20 = 23
  assert.equal(opCu('95b8', [4096, 16, 16]), 5n + 23n);
  // Negative literal len (-1 = 0x4d) falls back to bound(bytes) = 4096
  assert.equal(opCu('4d95b8', [4096, 16]), 2n + 5n + 23n);

  // SPLICE (0x96): [1, 0, 1]
  // Constant len = 4 (0x51) on 1024-byte buffer with 4-byte repl -> bound = max(0, 1024 - 4) + 4 = 1024
  // N(4) = 2; SPLICE = 1 + ceil(1024/1024) = 2; SHA256(1024) = 3 + 5 = 8
  assert.equal(opCu('5196b8', [1024, 4, 16]), 2n + 2n + 8n);
  // Dynamic len on 1024-byte buffer with 1024-byte repl -> bound = 2048; SPLICE = 1 + 2 = 3; SHA256(2048) = 3 + 10 = 13
  assert.equal(opCu('96b8', [1024, 1024, 16, 16]), 3n + 13n);

  // Loop widening check: fixed-width SPLICE inside ENUMERATE stays bounded at 1024 (no widening to 8192!)
  // Loop body: DROP (iter), push 4-byte repl, push 0 (off), push 4 (len), SPLICE -> stack [1024] -> [1024]
  const fixedLoop = '4f697904010203040051966ab8'; // N(2) ENUMERATE DROP PUSH4(repl) ZERO N(4) SPLICE ENDENUMERATE SHA256
  // Dynamic-length SPLICE inside loop widens buffer bound from 1024 to 8192
  const dynLoop = '4f69790401020304005160966ab8'; // NOP between N(4) and SPLICE makes len non-literal
  assert.ok(cu(fixedLoop, [1024]) < cu(dynLoop, [1024]), 'constant-len SPLICE in loop must not widen to 8192');
  // Verify exact SHA256 charge after fixedLoop: 1024-byte SHA256 = 8 cu vs 8192-byte SHA256 = 43 cu
  assert.equal(opCu(fixedLoop, [1024]) - opCu(fixedLoop.slice(0, -2), [1024]), 8n);
  assert.equal(opCu(dynLoop, [1024]) - opCu(dynLoop.slice(0, -2), [1024]), 43n);

  // SMT_ROOT (0xc7): fixed 515 cu regardless of siblings size, result bound = 32
  assert.equal(opCu('c7', [32, 32, 32, 0]), 515n);
  assert.equal(opCu('c7', [32, 32, 32, 32]), 515n);
  assert.equal(opCu('c7', [32, 32, 32, 8192]), 515n);
  // Chained SHA256 after SMT_ROOT charges for 32 bytes: 3 + ceil(5*32/1024) = 4
  assert.equal(opCu('c7b8', [32, 32, 32, 8192]), 515n + 4n);
  // Underflow / unknown state still charges fixed 515 cu
  assert.equal(opCu('c7', []), 515n);

  // Verify Python lotus_v2_vm_cost.py agrees on every case above
  const python = pythonWith();
  if (python) {
    const cases = [
      ['5195b8', [4096, 16]],
      ['5195b8', [2, 16]],
      ['95b8', [4096, 16, 16]],
      ['4d95b8', [4096, 16]],
      ['5196b8', [1024, 4, 16]],
      ['96b8', [1024, 1024, 16, 16]],
      [fixedLoop, [1024]],
      [dynLoop, [1024]],
      ['c7', [32, 32, 32, 0]],
      ['c7', [32, 32, 32, 8192]],
      ['c7b8', [32, 32, 32, 8192]],
      ['c7', []],
    ];
    const code = `
import json, sys
sys.path.insert(0, ${JSON.stringify(join(here, '..', 'python'))})
from lotus_v2_vm_cost import static_invocation_cu
print(json.dumps([static_invocation_cu(bytes.fromhex(s), z, 0, 0) for s, z in json.load(sys.stdin)]))
`;
    const run = spawnSync(python, ['-c', code], { input: JSON.stringify(cases), encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const pyCosts = JSON.parse(run.stdout);
    cases.forEach(([s, z], idx) => {
      assert.equal(BigInt(pyCosts[idx]), cu(s, z), `Python mismatch for ${s} [${z}]`);
    });
  }
});

test('optimizer v2 symbolically models SLICE, SPLICE, and SMT_ROOT stack effects', () => {
  const span = { start: 0, end: 1 };
  const ins = (op, wire, delta, foldable = false) => ({
    wire: Uint8Array.from(wire),
    delta,
    foldable,
    map: { source: span, byteStart: 0, byteEnd: wire.length, op },
  });

  // Program with 4 args: [arg0(flag), arg1, arg2, arg3].
  // Verify arg0 via PICK 3 VERIFY, then run SLICE/SPLICE/SMT_ROOT on top items,
  // then re-verify arg0 via PICK <depth> VERIFY — symbolic pass should elide the redundant VERIFY.
  for (const [opName, opByte, pops] of [
    ['SLICE', 0x95, 3],
    ['SPLICE', 0x96, 4],
    ['SMT_ROOT', 0xc7, 4],
  ]) {
    // Stack starts with [flag, a_0, ..., a_{pops-1}] (total pops + 1 items).
    // 1) PICK pops, VERIFY  -> establishes fact flag == 1
    // 2) <op>               -> pops `pops` items, pushes 1 result -> stack is [flag, result]
    // 3) N(1) PICK VERIFY   -> redundant verify of flag! Should be eliminated by symbolic pass.
    const prog = [
      ins(`N(${pops})`, [0x4d + pops], 1, true),
      ins('PICK', [0x7d], 0),
      ins('VERIFY', [0x65], -1),
      ins(opName, [opByte], 1 - pops),
      ins('N(1)', [0x4e], 1, true),
      ins('PICK', [0x7d], 0),
      ins('VERIFY', [0x65], -1),
    ];
    const opt = optimizeInstructions(prog, pops + 1, 'v2');
    assert.deepEqual(
      opt.map((e) => e.map.op),
      [`N(${pops})`, 'PICK', 'VERIFY', opName],
      `optimizer v2 should track stack across ${opName}`,
    );
  }
});

test('cross-validates shared slice_splice_smt_vectors.json when present', (t) => {
  const vectorsPath = join(here, '..', '..', 'lotus-v2-reference', 'vectors', 'slice_splice_smt_vectors.json');
  if (!existsSync(vectorsPath)) return t.skip('shared vectors file not yet present in this branch');
  const v = JSON.parse(readFileSync(vectorsPath, 'utf8'));
  for (let i = 0; i < 4; i++) {
    assert.equal(hex(EMPTY_SMT_NODE[i]), v.smt_constants.empty_smt_node_0_to_3[i]);
  }
  assert.equal(hex(EMPTY_SMT_NODE[255]), v.smt_constants.empty_smt_node_255);
  assert.equal(hex(blake3(concat(...EMPTY_SMT_NODE))), v.smt_constants.empty_smt_table_blake3);
  for (const group of ['slice', 'splice', 'smt_root']) {
    for (const tc of v[group]) {
      const script = Buffer.from(tc.script_hex, 'hex');
      const args = tc.args_hex.map((a) => Buffer.from(a, 'hex'));
      const sizes = args.map((a) => a.length);
      assert.equal(Number(staticInvocationCu(script, sizes, 0, 0)), tc.static_cost, `${group}/${tc.name} cost`);
      if (tc.valid) {
        const vmRes = evaluateScript(script, args);
        assert.equal(hex(vmRes.stack[0]), tc.expected_result_hex, `${group}/${tc.name} vm`);
        assert.equal(hex(evaluateViewScript(script, args)), tc.expected_result_hex, `${group}/${tc.name} view`);
      } else {
        assert.throws(() => evaluateScript(script, args), VMError, `${group}/${tc.name} vm reject`);
        assert.throws(() => evaluateViewScript(script, args), `${group}/${tc.name} view reject`);
      }
    }
  }
  for (const tc of v.static_cost) {
    const script = Buffer.from(tc.script_hex, 'hex');
    assert.equal(Number(staticInvocationCu(script, tc.initial_sizes, 0, 0)), tc.static_cost, `static_cost/${tc.name}`);
  }
});
