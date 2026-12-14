import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compileContract } from '../dist/generic.js';
import { pythonWith, referencePython } from './support.mjs';

const compilerDir = fileURLToPath(new URL('..', import.meta.url));
const resetReference = fileURLToPath(new URL('../../lotus-v2-reference/', import.meta.url));
const commissionedReference = process.env.LOTUS_V2_REFERENCE ??
  process.env.LOTUS_V2_VM_REFERENCE_PACKAGE ?? process.env.LOTUS_V2_REFERENCE_PATH;

function runGallery(dir, args, verifyVm) {
  return spawnSync(process.execPath, ['examples/gallery/run-gallery.mjs', dir, ...args], {
    cwd: compilerDir,
    encoding: 'utf8',
    env: { ...process.env, LOTUS_V2_SKIP_VM: verifyVm ? '0' : '1' },
  });
}

test('gallery emits deterministically checked scripts and membership proofs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lotus-v2-gallery-'));
  try {
    const vm = commissionedReference && referencePython(['blake3', 'coincurve']);
    const run = runGallery(dir, vm ? [vm.reference] : [], vm);
    assert.equal(run.status, 0, run.stderr);
    const summary = JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8'));
    assert.equal(summary.examples.length, 7);
    assert.deepEqual(summary.checks, { templateKeyChangesRoot: true, linkedTargetChangesRoot: true });
    assert.equal(summary.examples.find(x => x.name === 'recovery').methods.length, 2);
    const payment = summary.examples.find(x => x.name === 'payment');
    assert.equal(payment.stages.transactionFraming, 'passed');
    assert.equal(payment.stages.signature, 'passed');
    assert.equal(payment.stages.vm, vm ? 'passed' : 'unavailable');
    assert.equal(summary.payment.txid.length, 64);
    for (const item of summary.examples) {
      assert.equal(item.stages.compile, 'passed');
      assert.equal(item.stages.proof, 'passed');
      assert.ok(item.methods.every(m => m.scriptHex && m.leaf && Array.isArray(m.proof)));
    }
    const helper = JSON.parse(readFileSync(join(dir, 'helper.json'), 'utf8'));
    const hashlock = JSON.parse(readFileSync(join(dir, 'hashlock.json'), 'utf8'));
    assert.equal(helper.methods[0].scriptHex, hashlock.methods[0].scriptHex);
    assert.equal(helper.methods[0].leaf, hashlock.methods[0].leaf);
    assert.ok(helper.methods[0].staticResources.helperExpansions > 0);
    const recovery = JSON.parse(readFileSync(join(dir, 'recovery.json'), 'utf8'));
    assert.notEqual(recovery.methods[0].leaf, recovery.methods[1].leaf);
    assert.ok(recovery.methods.every(m => m.proof.length === 1));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('reset gallery reproduces linked artifacts and the signed reset payment', t => {
  const dir = mkdtempSync(join(tmpdir(), 'lotus-reset-gallery-'));
  const repeatDir = join(dir, 'repeat');
  const outDir = join(dir, 'out');
  try {
    const python = pythonWith(['lotus_v2_reference', 'blake3', 'coincurve'], resetReference);
    if (!python) t.diagnostic('Reset reference verification requires blake3 and coincurve');
    const run = runGallery(outDir, ['--commitment-profile', 'reset'], python);
    assert.equal(run.status, 0, run.stderr);
    const fixture = JSON.parse(readFileSync(new URL('./fixtures/reset-payment.json', import.meta.url), 'utf8'));
    const read = name => JSON.parse(readFileSync(join(outDir, name), 'utf8'));
    const summary = read('summary.json');
    assert.equal(summary.commitmentProfile, 'reset');
    assert.equal(summary.examples.length, 7);
    assert.deepEqual(summary.checks, { templateKeyChangesRoot: true, linkedTargetChangesRoot: true });
    const payment = read('payment.json');
    assert.deepEqual(payment.policy, fixture.artifact.policy);
    const [method] = payment.methods;
    for (const key of ['scriptHex', 'leaf', 'proof', 'root', 'args']) {
      assert.deepEqual(method[key], fixture.artifact.methods[0][key]);
    }
    const { signingMessage, ...remaining } = summary.payment;
    assert.equal(signingMessage, fixture.valid.message);
    for (const field of Object.keys(remaining)) assert.equal(remaining[field], fixture.valid[field]);
    const linked = read('linked-verifier.json');
    const target = read('linked-target.json');
    assert.equal(target.commitmentProfile, 'reset');
    assert.equal(linked.commitmentProfile, 'reset');
    assert.equal(linked.bindings.find(binding => binding.name === 'expectedRoot').value, target.policy.root);
    assert.equal(linked.bindings.find(binding => binding.name === 'expectedLeaf').value, target.methods[0].leaf);

    const repeated = runGallery(repeatDir, ['--commitment-profile=reset'], python);
    assert.equal(repeated.status, 0, repeated.stderr);
    for (const name of readdirSync(outDir)) {
      assert.deepEqual(readFileSync(join(repeatDir, name)), readFileSync(join(outDir, name)));
    }

    if (python) {
      assert.equal(summary.vm.linked.positive.accepted_invocation, true);
      assert.equal(summary.vm.payment.positive.accepted_invocation, true);
      const { coin, chainId } = fixture.context;
      const runner = fileURLToPath(new URL('./reference-signing.py', import.meta.url));
      const proof = spawnSync(python, [runner], {
        encoding: 'utf8',
        env: { ...process.env, PYTHONPATH: resetReference },
        input: JSON.stringify({
          wire: summary.payment.wire, chain: chainId,
          coins: [{ flags: 0, value: coin.valueAtoms, branches: coin.branches, paths: coin.paths }],
          messages: [[0, 0, 0, null]], run: [[0, 0]],
        }),
      });
      assert.equal(proof.status, 0, proof.stderr);
      const authenticated = JSON.parse(proof.stdout);
      assert.deepEqual(authenticated.messages, [fixture.valid.message]);
      assert.equal(authenticated.run[0].status, 'accepted');

      const wrong = runGallery(outDir, ['--commitment-profile', 'commissioned', resetReference], python);
      assert.notEqual(wrong.status, 0);
      assert.match(wrong.stderr, /reference VM does not match the commissioned commitment profile/);
      for (const name of readdirSync(outDir)) {
        assert.deepEqual(readFileSync(join(outDir, name)), readFileSync(join(repeatDir, name)));
      }
    }

    const archived = commissionedReference && referencePython(['blake3', 'coincurve']);
    if (archived) {
      const wrong = runGallery(join(dir, 'wrong'), ['--commitment-profile', 'reset', archived.reference], archived);
      assert.notEqual(wrong.status, 0);
      assert.match(wrong.stderr, /reference VM does not match the reset commitment profile/);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('unbound and cyclic compile-time references reject', () => {
  const payment = `contract Payment<owner: PublicKey> { function spend(sig: Signature) { require(checksig(sig, owner)); } }`;
  assert.throws(() => compileContract(payment, { contract: 'Payment', bindings: {} }), /bound|binding|missing|arity/i);
  const self = `contract Loop { function spend() { require(contract_root(Loop) == contract_root(Loop)); } }`;
  assert.throws(() => compileContract(self, { contract: 'Loop', bindings: { Loop: {} } }), /cycl|self/i);
  const pair = `contract A { function spend() { require(contract_root(B) == contract_root(B)); } }
    contract B { function spend() { require(contract_root(A) == contract_root(A)); } }`;
  assert.throws(() => compileContract(pair, { contract: 'A', bindings: { A: {}, B: {} } }), /cycl/i);
});
