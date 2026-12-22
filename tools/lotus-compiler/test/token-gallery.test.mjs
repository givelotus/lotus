const testRates = { relayAtomsPerKcu: 400n, floorAtomsPerKcu: 100n, dustLimitAtoms: 546n };
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { referencePython } from './support.mjs';

test('fungible token gallery compiles separate mint/rules trees and a mandatory holder path', () => {
  const out = mkdtempSync(join(tmpdir(), 'lotus-v2-token-gallery-'));
  try {
    const vm = referencePython(['blake3', 'coincurve']);
    const args = ['examples/gallery/run-fungible-token.mjs', out];
    if (vm) args.push(vm.reference);
    const run = spawnSync(process.execPath, args, {
      cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8',
      env: { ...process.env, LOTUS_V2_SKIP_VM: vm ? '0' : '1' },
    });
    assert.equal(run.status, 0, run.stderr);
    const summary = JSON.parse(readFileSync(join(out, 'fungible-token-summary.json'), 'utf8'));
    assert.equal(summary.holder.tokenId, summary.trees.mint);
    assert.deepEqual(summary.holder.branches, [summary.trees.wallet, summary.trees.rules]);
    assert.deepEqual(summary.holder.paths, [[0, 1]]);
    assert.notEqual(summary.trees.mint, summary.trees.rules);
    assert.equal(summary.examples.implicitBurnAtoms, '50');
    assert.equal(summary.stages.transactionFraming, 'passed');
    assert.equal(summary.stages.signature, 'passed-schnorr');
    assert.equal(summary.stages.vm, vm ? 'passed-invocation-only' : 'unavailable');
    assert.equal(summary.stages.accounting, 'passed-candidate-profile');
    assert.equal(summary.stages.block, 'unavailable');
    assert.equal(summary.transactions.mint.feeAtoms, '3000');
    assert.equal(summary.transactions.transfer.implicitBurnAtoms, '50');
    assert.ok(summary.transactions.mint.wireBytes >= 500);
    assert.ok(summary.transactions.transfer.wireBytes >= 500);
    assert.deepEqual(summary.transactions.merge.tokenInputs, ['700', '250']);
    assert.equal(summary.transactions.merge.tokenOutputAtoms, '950');
    assert.equal(summary.transactions.merge.implicitBurnAtoms, '0');
    assert.equal(summary.checks.holderRequiresWallet, true);
    assert.equal(summary.checks.missingWalletPathRejects, true);
    assert.equal(summary.checks.mergeCombinesTwoInputs, true);
    assert.equal(summary.checks.mergeBurnsNoSupply, true);
    assert.ok(Object.values(summary.checks).every(Boolean));
    const mint = JSON.parse(readFileSync(join(out, 'FungibleToken.json'), 'utf8'));
    assert.equal(mint.kind, 'token');
    assert.equal(mint.methods[0].mintAmountParam, 'amount');
    assert.deepEqual(mint.methods[0].args.map(x => x.type), ['Signature']);
  } finally { rmSync(out, { recursive: true, force: true }); }
});

// The gallery template must let a holder pay any other holder (wallet evaluation C6).
import { schnorr } from '@noble/curves/secp256k1';
import { compileContract } from '../dist/generic.js';
import { hex, unhex } from '../dist/compiler.js';
import { finalizeTransactionCall, prepareTransactionCall } from '../dist/transaction-runtime.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const gallerySource = readFileSync(new URL('../examples/gallery/fungible-token.lotus', import.meta.url), 'utf8');
const secret = n => unhex(n.toString(16).padStart(64, '0'));
const pub = n => hex(schnorr.getPublicKey(secret(n)));
const chainId = '66'.repeat(32);

function tokenScenario() {
  const holderWallet = n => compileContract(gallerySource, { contract: 'TokenWallet', bindings: { TokenWallet: { owner: pub(n) } } });
  const tree = contract => compileContract(gallerySource, { contract, bindings: { FungibleToken: { issuer: pub(2) } } });
  const alice = holderWallet(3), bob = holderWallet(4), funding = holderWallet(5);
  const rules = tree('FungibleRules'), token = tree('FungibleToken');
  const id = token.policy.root, keyOf = { [alice.policy.root]: 3, [bob.policy.root]: 4, [funding.policy.root]: 5, [token.policy.root]: 2 };
  const held = (holder, value, extra = {}) => ({ flags: 1, value, tokenId: id, branches: [rules.policy.root, holder.policy.root], paths: [[0, 1]], ...extra });
  const native = value => ({ flags: 0, value, branches: [funding.policy.root], paths: [[0]] });
  const fee = { parameters: testRates, maxFeeAtoms: 1_000_000n };
  const fundingSpend = (prevTxid, prevIndex, value) => ({ kind: 'spend', prevTxid, prevIndex, sequence: 0xffffffff, coin: native(value), pathIndex: 0,
    witnesses: [{ artifact: funding, methodName: 'spend', args: { signature: null } }] });
  const sign = plan => finalizeTransactionCall(plan, Object.fromEntries(plan.requests.map(r =>
    [r.key, schnorr.sign(unhex(r.digest), secret(keyOf[plan.intent.inputs[r.inputIndex].kind === 'mint' ? token.policy.root
      : plan.intent.inputs[r.inputIndex].witnesses[r.witnessIndex].artifact.policy.root]), new Uint8Array(32))])));
  const mintPlan = prepareTransactionCall({ profile: token.target, chainId, fee,
    inputs: [fundingSpend('11'.repeat(32), 0, 100_000n), { kind: 'mint', artifact: token, methodName: 'issue', args: { signature: null } }],
    outputs: [held(alice, 1000n), native(90_000n)] });
  const mint = sign(mintPlan);
  const transfer = outputs => {
    const plan = prepareTransactionCall({ profile: token.target, chainId, fee,
      inputs: [{ kind: 'spend', prevTxid: mint.txid, prevIndex: 0, sequence: 0xffffffff, coin: held(alice, 1000n), pathIndex: 0,
        witnesses: [{ artifact: rules, methodName: 'transfer', args: {} }, { artifact: alice, methodName: 'spend', args: { signature: null } }] },
      fundingSpend(mint.txid, 1, 90_000n)],
      outputs: [...outputs, native(80_000n)] });
    return { plan, final: sign(plan) };
  };
  return { alice, bob, rules, token, held, mintPlan, mint, transfer };
}

function invocations(t, plan, final) {
  const vm = referencePython(['coincurve', 'blake3']);
  if (!vm) { t.skip('set LOTUS_V2_REFERENCE and LOTUS_V2_PYTHON to run the reference VM'); return undefined; }
  const run = plan.intent.inputs.flatMap((x, i) => (x.kind === 'mint' ? [[i, 0]] : x.witnesses.map((_, j) => [i, j])));
  const input = JSON.stringify({ wire: hex(final.wire), chain: chainId, coins: plan.intent.inputs.map(x => (x.kind === 'spend' ? x.coin : null)), run },
    (_, v) => (typeof v === 'bigint' ? v.toString() : v));
  const p = spawnSync(vm.python, [join(here, 'reference-signing.py')], { env: { ...process.env, PYTHONPATH: vm.reference }, input, encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  return JSON.parse(p.stdout).run.map(r => r.status);
}

test('the gallery token transfers to another holder', t => {
  const s = tokenScenario();
  const minted = invocations(t, s.mintPlan, s.mint);
  if (!minted) return;
  assert.deepEqual(minted, ['accepted', 'accepted']);
  const { plan, final } = s.transfer([s.held(s.bob, 600n), s.held(s.alice, 400n)]);
  assert.equal(plan.tokenBurns[s.token.policy.root], undefined);
  assert.deepEqual(invocations(t, plan, final), ['accepted', 'accepted', 'accepted']);
});

test('the gallery token rules keep themselves on every token output and need a holder branch', t => {
  const s = tokenScenario();
  const cases = {
    // A path without the rules branch would let the holder drop the rules.
    'rules bypassed on one path': s.held(s.bob, 1000n, { paths: [[0, 1], [1]] }),
    'rules missing': { ...s.held(s.bob, 1000n), branches: [s.bob.policy.root], paths: [[0]] },
    // The rules alone need no signature, so anyone could spend this output.
    'rules alone': { ...s.held(s.bob, 1000n), branches: [s.rules.policy.root], paths: [[0]] },
    'rules alone on one path': s.held(s.bob, 1000n, { paths: [[0], [0, 1]] }),
  };
  for (const [name, output] of Object.entries(cases)) {
    const { plan, final } = s.transfer([output]);
    const statuses = invocations(t, plan, final);
    if (!statuses) return;
    assert.equal(statuses[0], 'rejected', name);
  }
});

test('the issuer mints only to outputs that carry the rules and a holder branch', t => {
  const s = tokenScenario();
  for (const output of [{ ...s.held(s.alice, 1000n), branches: [s.alice.policy.root], paths: [[0]] },
    { ...s.held(s.alice, 1000n), branches: [s.rules.policy.root], paths: [[0]] }]) {
    const plan = prepareTransactionCall({ ...s.mintPlan.intent, outputs: [output, s.mintPlan.intent.outputs[1]] });
    const final = finalizeTransactionCall(plan, Object.fromEntries(plan.requests.map(r => [r.key, schnorr.sign(unhex(r.digest),
      secret(r.inputIndex === 1 ? 2 : 5), new Uint8Array(32))])));
    const statuses = invocations(t, plan, final);
    if (!statuses) return;
    assert.equal(statuses[1], 'rejected', JSON.stringify(output.branches));
  }
});

test('the version 2 token fixture keeps its single-owner source and regenerates byte for byte', () => {
  const path = new URL('../fixtures/fungible-token-v2.json', import.meta.url);
  const fixture = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(fixture.source, readFileSync(new URL('../fixtures/fungible-token-v2.lotus', import.meta.url), 'utf8'));
  assert.notEqual(fixture.source, gallerySource);
  const out = mkdtempSync(join(tmpdir(), 'lotus-v2-token-fixture-'));
  try {
    const run = spawnSync(process.execPath, [join(here, 'generate-fungible-token-fixture.mjs'), join(out, 'fixture.json')], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(readFileSync(join(out, 'fixture.json'), 'utf8'), readFileSync(path, 'utf8'));
  } finally { rmSync(out, { recursive: true, force: true }); }
});
