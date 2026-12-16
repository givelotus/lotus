// BLS_G1_MSM (0xf7) and BLS_PAIRING_CHECK (0xf8): the registry, the TS VM
// (on @noble/curves) against the reference's shared vectors, the static
// charge in the TS and Python estimators, the builtins, the view refusal and
// the two gallery contracts (Groth16 verifier, KZG opening).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compileContract } from '../dist/generic.js';
import { P03_OPCODES } from '../dist/opcodes.js';
import { ViewError, evaluateViewScript, isViewOpcode } from '../dist/view-vm.js';
import { VMError, evaluateScript, isAssignedOpcode, opcodeNameForByte, vmNumber } from '../dist/vm.js';
import { staticInvocationCu } from '../dist/vm-cost.js';
import { blsG1Msm, blsPairingCheck, BlsError } from '../dist/bls12-381.js';
import { pythonWith } from './support.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const vectorsDir = join(here, '..', '..', 'lotus-v2-reference', 'vectors');
const points = JSON.parse(readFileSync(join(vectorsDir, 'bls12_381_vectors.json'), 'utf8'));
const scripts = JSON.parse(readFileSync(join(vectorsDir, 'bls_opcode_vectors.json'), 'utf8'));
const gallery = join(here, '..', 'examples', 'gallery', 'bls12-381');
const fixture = (name) => JSON.parse(readFileSync(join(gallery, name), 'utf8'));
const h = (x) => Uint8Array.from(Buffer.from(x ?? '', 'hex'));
const le32 = (n) => { const b = new Uint8Array(32); let v = BigInt(n); for (let i = 0; i < 32; i++) { b[i] = Number(v & 0xffn); v >>= 8n; } return b; };

test('BLS_G1_MSM (0xf7) and BLS_PAIRING_CHECK (0xf8) are assigned; views refuse them', () => {
  assert.equal(P03_OPCODES.BLS_G1_MSM.byte, 0xf7);
  assert.equal(P03_OPCODES.BLS_PAIRING_CHECK.byte, 0xf8);
  for (const [op, name] of [[0xf7, 'BLS_G1_MSM'], [0xf8, 'BLS_PAIRING_CHECK']]) {
    assert.equal(isAssignedOpcode(op), true);
    assert.equal(opcodeNameForByte(op), name);
    assert.equal(isViewOpcode(op), false);
    assert.throws(() => evaluateViewScript(Uint8Array.of(0x4e, op), []), (e) => e instanceof ViewError && e.message.includes(name));
  }
  assert.equal(isAssignedOpcode(0x87), false);
});

test('point rules: the shared decode, MSM and pairing vectors', () => {
  for (const c of points.msm) {
    const terms = c.terms.map(([p, s]) => [h(p), h(s)]);
    if ('result' in c) assert.equal(Buffer.from(blsG1Msm(terms)).toString('hex'), c.result, c.name);
    else assert.throws(() => blsG1Msm(terms), BlsError, c.name);
  }
  for (const c of points.pairing) {
    const pairs = c.pairs.map(([p, q]) => [h(p), h(q)]);
    if ('result' in c) assert.equal(blsPairingCheck(pairs), c.result, c.name);
    else assert.throws(() => blsPairingCheck(pairs), BlsError, c.name);
  }
  // Decoding through the opcodes: a point pairs with infinity, so a pairing
  // check runs the decoder alone.
  const infG1 = h('c0' + '00'.repeat(47)), infG2 = h('c0' + '00'.repeat(95));
  for (const c of points.decode_g1) {
    const run = () => blsPairingCheck([[h(c.point), infG2]]);
    if (c.valid) run(); else assert.throws(run, BlsError, c.name);
  }
  for (const c of points.decode_g2) {
    const run = () => blsPairingCheck([[infG1, h(c.point)]]);
    if (c.valid) run(); else assert.throws(run, BlsError, c.name);
  }
});

test('shared script vectors: result and static charge agree with the reference and the node', () => {
  for (const tc of scripts.valid) {
    const script = h(tc.script_hex), args = tc.args_hex.map(h);
    assert.equal(Number(staticInvocationCu(script, args.map((a) => a.length), 1, 1)), tc.static_cost, `${tc.name} cost`);
    assert.deepEqual(evaluateScript(script, args).stack, [vmNumber(1n)], `${tc.name} vm`);
  }
  for (const tc of scripts.errors) assert.throws(() => evaluateScript(h(tc.script_hex), tc.args_hex.map(h)), VMError, tc.name);
});

test('the estimators charge 300 + 1,300 per term and 3,600 + 2,600 per pair, in TS and Python', () => {
  const opCu = (s, sizes) => staticInvocationCu(h(s), sizes, 0, 0) - BigInt(s.length / 2);
  const cases = [['4ef7', [48, 32]], ['4ff7', [48, 32, 48, 32]], ['4e60f7', [48, 32]], ['4ef8', [48, 96]], ['51f8', Array(8).fill(64)], ['4e60f8', [48, 96]], ['4ef7b8', [48, 32]]];
  const op = (s, sizes) => opCu(s, sizes) - opCu(s.slice(0, -2), sizes); // the opcode's own charge
  assert.equal(op('4ef7', [48, 32]), 300n + 1_300n);
  assert.equal(op('4ff7', [48, 32, 48, 32]), 300n + 2_600n);
  assert.equal(op('4e60f7', [48, 32]), 300n + 64n * 1_300n);
  assert.equal(op('4ef8', [48, 96]), 3_600n + 2_600n);
  assert.equal(op('51f8', Array(8).fill(64)), 3_600n + 4n * 2_600n);
  assert.equal(op('4e60f8', [48, 96]), 3_600n + 16n * 2_600n);
  // After a constant count the 48-byte result is known: SHA256 of it is 4 cu.
  assert.equal(opCu('4ef7b8', [48, 32]) - opCu('4ef7', [48, 32]), 4n);
  const python = pythonWith();
  if (!python) return;
  const code = `
import json, sys
sys.path.insert(0, ${JSON.stringify(join(here, '..', 'python'))})
from lotus_v2_vm_cost import static_invocation_cu
print(json.dumps([static_invocation_cu(bytes.fromhex(s), z, 0, 0) for s, z in json.load(sys.stdin)]))`;
  const out = spawnSync(python, ['-c', code], { input: JSON.stringify(cases), encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(JSON.parse(out.stdout), cases.map(([s, z]) => Number(staticInvocationCu(h(s), z, 0, 0))));
});

const negate = (p) => { const b = Uint8Array.from(p); b[0] ^= 0x20; return b; };

test('gallery: Groth16Verifier checks a real proof in one invocation', () => {
  const f = fixture('groth16-fixture.json'), vk = f.vk;
  const source = readFileSync(join(gallery, 'groth16-verifier.lotus'), 'utf8');
  const art = compileContract(source, { contract: 'Groth16Verifier', bindings: { Groth16Verifier: {
    alpha: vk.alpha_g1, beta: vk.beta_g2, gamma: vk.gamma_g2, delta: vk.delta_g2, ic0: vk.ic[0], ic1: vk.ic[1] } } });
  const script = h(art.methods[0].scriptHex);
  const ops = art.methods[0].sourceMap.map((m) => m.op);
  assert.equal(ops.filter((op) => op === 'BLS_G1_MSM').length, 1);
  assert.equal(ops.filter((op) => op === 'BLS_PAIRING_CHECK').length, 1);
  const args = (input) => [h(f.proof.a), h(f.proof.b), h(f.proof.c), le32(input)];
  assert.deepEqual(evaluateScript(script, args(f.public_inputs[0])).stack, [vmNumber(1n)]);
  assert.throws(() => evaluateScript(script, args(BigInt(f.public_inputs[0]) + 1n)), VMError);
  assert.throws(() => evaluateScript(script, [negate(h(f.proof.a)), ...args(f.public_inputs[0]).slice(1)]), VMError);
  const cu = staticInvocationCu(script, [48, 96, 48, 32], 1, 1);
  assert.ok(cu < 1_000_000n, `Groth16Verifier costs ${cu} cu`);
  console.log(`# Groth16Verifier.spend: ${script.length} B, ${cu} cu`);
});

test('gallery: KzgOpening checks an opening proof', () => {
  const f = fixture('kzg-fixture.json');
  const source = readFileSync(join(gallery, 'kzg-opening.lotus'), 'utf8');
  const art = compileContract(source, { contract: 'KzgOpening', bindings: { KzgOpening: {
    commitment: f.commitment, z: f.z, y: f.y, neg_g1: f.neg_g1, g2: f.g2, tau_g2: f.tau_g2 } } });
  const script = h(art.methods[0].scriptHex);
  assert.deepEqual(evaluateScript(script, [h(f.proof)]).stack, [vmNumber(1n)]);
  assert.throws(() => evaluateScript(script, [negate(h(f.proof))]), VMError);
  const cu = staticInvocationCu(script, [48], 1, 1);
  assert.ok(cu < 1_000_000n);
  console.log(`# KzgOpening.spend: ${script.length} B, ${cu} cu`);
});
