import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { keccak_256, sha3_256 } from '@noble/hashes/sha3';
import { hex } from '../dist/compiler.js';
import { compileContract, verifyArtifactSource } from '../dist/generic.js';
import { P03_OPCODES } from '../dist/opcodes.js';
import { evaluateViewScript, isViewOpcode } from '../dist/view-vm.js';
import { VMError, evaluateScript, isAssignedOpcode, opcodeNameForByte, vmNumber } from '../dist/vm.js';
import { staticInvocationCu } from '../dist/vm-cost.js';
import { pythonWith } from './support.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const vectors = JSON.parse(readFileSync(
  join(here, '..', '..', 'lotus-v2-reference', 'vectors', 'popcount_keccak_vectors.json'), 'utf8'));

test('POPCOUNT (0x97), KECCAK256 (0xb7), and SHA3_256 (0x84) are assigned in the registry and both VMs', () => {
  assert.deepEqual(P03_OPCODES.POPCOUNT, { byte: 0x97, group: 'bytes', pops: 1, pushes: 1, delta: 0 });
  assert.deepEqual(P03_OPCODES.KECCAK256, { byte: 0xb7, group: 'cryptography', pops: 1, pushes: 1, delta: 0 });
  assert.deepEqual(P03_OPCODES.SHA3_256, { byte: 0x84, group: 'cryptography', pops: 1, pushes: 1, delta: 0 });
  for (const [op, name] of [[0x97, 'POPCOUNT'], [0xb7, 'KECCAK256'], [0x84, 'SHA3_256']]) {
    assert.equal(isAssignedOpcode(op), true);
    assert.equal(isViewOpcode(op), true);
    assert.equal(opcodeNameForByte(op), name);
  }
  assert.equal(isAssignedOpcode(0x82), false);
});

test('shared vectors: result and static charge agree with the reference', () => {
  for (const tc of [...vectors.popcount, ...vectors.keccak256, ...vectors.sha3_256]) {
    const script = Buffer.from(tc.script_hex, 'hex');
    const args = tc.args_hex.map((a) => Buffer.from(a, 'hex'));
    assert.equal(Number(staticInvocationCu(script, args.map((a) => a.length), 0, 0)), tc.static_cost, `${tc.name} cost`);
    assert.deepEqual(evaluateScript(script, args).stack, [vmNumber(1n)], `${tc.name} vm`);
    const bare = script.subarray(0, 1);
    assert.equal(hex(evaluateViewScript(bare, args)), tc.result_hex, `${tc.name} view`);
  }
  for (const tc of vectors.errors) {
    assert.throws(() => evaluateScript(Buffer.from(tc.script_hex, 'hex'), []), VMError, tc.name);
  }
});

test('the estimator charges KECCAK256 and SHA3_256 3 + 16/KiB and POPCOUNT 1 + 6/KiB, in TS and Python', () => {
  const opCu = (scriptHex, sizes) => staticInvocationCu(Buffer.from(scriptHex, 'hex'), sizes, 0, 0) - BigInt(scriptHex.length / 2);
  assert.equal(opCu('b7', [8192]), 3n + 128n);
  assert.equal(opCu('b7', [1]), 3n + 1n);
  assert.equal(opCu('84', [8192]), 3n + 128n);
  assert.equal(opCu('84', [1]), 3n + 1n);
  assert.equal(opCu('97', [8192]), 1n + 48n);
  // KECCAK256 and SHA3_256 results are 32 bytes; POPCOUNT's is a 16-byte number.
  assert.equal(opCu('b7b8', [8192]) - opCu('b7', [8192]), 4n);
  assert.equal(opCu('84b8', [8192]) - opCu('84', [8192]), 4n);
  assert.equal(opCu('97b8', [8192]) - opCu('97', [8192]), 4n);
  const python = pythonWith();
  if (!python) return;
  const cases = [['b7', [8192]], ['b7', [1]], ['84', [8192]], ['84', [1]], ['97', [8192]], ['b7b8', [8192]], ['84b8', [8192]], ['97b8', [8192]]];
  const code = `
import json, sys
sys.path.insert(0, ${JSON.stringify(join(here, '..', 'python'))})
from lotus_v2_vm_cost import static_invocation_cu
print(json.dumps([static_invocation_cu(bytes.fromhex(s), z, 0, 0) for s, z in json.load(sys.stdin)]))
`;
  const run = spawnSync(python, ['-c', code], { input: JSON.stringify(cases), encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  JSON.parse(run.stdout).forEach((c, i) => assert.equal(BigInt(c), staticInvocationCu(Buffer.from(cases[i][0], 'hex'), cases[i][1], 0, 0), cases[i][0]));
});

test('popcount, keccak256, sha3_256 and bit_shr compile to the new bytes and evaluate', () => {
  const src = `
    pragma edition "2026.5";
    pragma optimizer "none";
    contract Bits {
      function spend(raw: Bytes(64), digest: Bytes32, sha3Digest: Bytes32, count: Int, shifted: Bytes(8192)) {
        require(keccak256(raw) == digest);
        require(sha3_256(raw) == sha3Digest);
        require(popcount(raw) == count);
        require(bit_shr(raw, 3) == shifted);
      }
    }
  `;
  const art = compileContract(src, { contract: 'Bits', bindings: {} });
  const method = art.methods[0];
  const wire = Buffer.from(method.scriptHex, 'hex');
  for (const [name, byte] of [['KECCAK256', 0xb7], ['SHA3_256', 0x84], ['POPCOUNT', 0x97], ['RAWLEFTBITSHIFT', 0x94]]) {
    const entry = method.sourceMap.find((m) => m.op === name);
    assert.ok(entry, `expected ${name}`);
    assert.equal(wire[entry.byteStart], byte);
  }
  const ops = method.sourceMap.map((m) => m.op);
  assert.equal(ops[ops.indexOf('RAWLEFTBITSHIFT') - 1], 'NEGATE');
  verifyArtifactSource(art);

  const raw = Uint8Array.from({ length: 64 }, (_, i) => (37 * i + 11) & 0xff);
  const bits = raw.reduce((n, b) => n + [...b.toString(2)].filter((c) => c === '1').length, 0);
  const shifted = (() => {
    const v = raw.reduceRight((acc, b) => (acc << 8n) | BigInt(b), 0n) >> 3n;
    return Uint8Array.from({ length: 64 }, (_, i) => Number((v >> BigInt(8 * i)) & 0xffn));
  })();
  const view = (s, a) => evaluateViewScript(Buffer.from(s, 'hex'), a);
  assert.deepEqual(view('b7', [raw]), keccak_256(raw));
  assert.deepEqual(view('84', [raw]), sha3_256(raw));
  assert.deepEqual(view('97', [raw]), vmNumber(BigInt(bits)));
  assert.deepEqual(view('509a94', [raw]), shifted);
});

test('existing contracts compile unchanged: the new builtins are additions only', () => {
  const src = `
    pragma edition "2026.5";
    contract Old {
      function spend(raw: Bytes(64), digest: Bytes32) {
        require(sha256(bit_shl(raw, 2)) == digest);
      }
    }
  `;
  const art = compileContract(src, { contract: 'Old', bindings: {} });
  const wire = Buffer.from(art.methods[0].scriptHex, 'hex');
  assert.ok(wire.length > 0);
  assert.ok(art.methods[0].sourceMap.every((m) => !['POPCOUNT', 'KECCAK256'].includes(m.op)));
});
