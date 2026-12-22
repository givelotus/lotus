const testRates = { relayAtomsPerKcu: 1000n, floorAtomsPerKcu: 250n, dustLimitAtoms: 500n };
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { generateContractTypeScript, generateContractPython } from '../dist/bindings.js';
import { hex, unhex } from '../dist/compiler.js';
import { compileContract } from '../dist/generic.js';
import { assertContractArtifact, finalizeContractCall, prepareContractCall } from '../dist/call-runtime.js';

const fixtureUrl = new URL('../fixtures/generic-payment-v2.json', import.meta.url);
const payment = JSON.parse(readFileSync(fixtureUrl, 'utf8'));

function contextFromFixture(fixture) {
  const output = value => ({ flags: 0, value: BigInt(value.valueAtoms), branches: value.branches, paths: value.paths });
  // The fixture pays 1,000 atoms, enough at these test rates.
  return { chainId: fixture.context.chainId, profile: fixture.context.profile,
    prevTxid: fixture.context.prevTxid, prevIndex: fixture.context.prevIndex, sequence: fixture.context.sequence,
    coin: output(fixture.context.coin), outputs: fixture.context.outputs.map(output),
    fee: { parameters: testRates } };
}

test('the compiler and call runtime reproduce the signed fixture', () => {
  for (const fixture of [payment]) {
    const options = { contract: fixture.artifact.contract, bindings: fixture.artifact.source.bindings };
    const artifact = compileContract(fixture.artifact.source.text, options, fixture.artifact.source.file);
    assert.deepEqual(artifact, fixture.artifact);
    const context = contextFromFixture(fixture);
    const plan = prepareContractCall(artifact, 'spend', context, { signature: null });
    assert.equal(plan.requests[0].digest, fixture.valid.message);
    assert.equal(plan.requests[0].leaf, fixture.valid.leaf);
    const signed = finalizeContractCall(plan, { signature: unhex(fixture.valid.signature) });
    assert.equal(hex(signed.wire), fixture.valid.wire);
    assert.equal(signed.txid, fixture.valid.txid);
    assert.equal(signed.txhash, fixture.valid.txhash);
  }
  const retired = { ...contextFromFixture(payment), commitmentProfile: 'commissioned' };
  assert.throws(() => prepareContractCall(payment.artifact, 'spend', retired, { signature: null }), /unsupported commitment profile/);
  assert.throws(() => assertContractArtifact({ ...payment.artifact, commitmentProfile: 'commissioned' }), /unsupported commitment profile/);
});

test('generated TypeScript wrapper prepares and finalizes signed schema 2 Payment', async () => {
  const path = new URL('./GeneratedContractPayment.mjs', import.meta.url);
  const source = generateContractTypeScript(payment.artifact);
  const javascript = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
  writeFileSync(path, javascript);
  try {
    const { Payment } = await import(`${pathToFileURL(path.pathname)}?run=${Date.now()}`);
    for (const fixture of [payment]) {
      const client = new Payment(fixture.artifact);
      const plan = client.prepareSpend(contextFromFixture(fixture), { signature: null });
      assert.equal(plan.requests.length, 1);
      assert.equal(plan.requests[0].digest, fixture.valid.message);
      assert.equal(plan.requests[0].leaf, fixture.valid.leaf);
      assert.equal(plan.requests[0].feeAtoms.toString(), fixture.valid.feeAtoms);
      const higherRates = { ...testRates, relayAtomsPerKcu: 8_000n, floorAtomsPerKcu: 2_000n };
      assert.throws(() => client.prepareSpend({ ...contextFromFixture(fixture), fee: { parameters: higherRates } }, { signature: null }), /below the required/);
      const result = client.finalizeSpend(plan, { [plan.requests[0].key]: unhex(fixture.valid.signature) });
      assert.equal(hex(result.wire), fixture.valid.wire);
      assert.equal(result.txid, fixture.valid.txid);
      assert.equal(result.txhash, fixture.valid.txhash);
      const other = { ...plan, intent: { ...plan.intent, inputs: plan.intent.inputs.map(i => ({ ...i, witnesses: i.witnesses.map(w => ({ ...w, methodName: 'other' })) })) } };
      assert.throws(() => client.finalizeSpend(other, { [plan.requests[0].key]: unhex(fixture.valid.signature) }), /method plan mismatch/);
    }
  } finally { unlinkSync(path); }
});

test('generated Python wrapper prepares and finalizes the same signed call', t => {
  const python = process.env.LOTUS_V2_PYTHON ?? 'python3';
  const probe = spawnSync(python, ['-c', 'import blake3'], { encoding: 'utf8' });
  if (probe.status !== 0) { t.skip('install python/requirements.txt and set LOTUS_V2_PYTHON'); return; }
  const path = new URL('./GeneratedContractPayment.py', import.meta.url);
  writeFileSync(path, generateContractPython(payment.artifact));
  try {
    const run = spawnSync(python, ['test/python-generated-call-run.py', path.pathname, fixtureUrl.pathname], { encoding: 'utf8',
      env: { ...process.env, PYTHONPATH: new URL('../python/', import.meta.url).pathname } });
    assert.equal(run.status, 0, run.stderr);
    const actual = JSON.parse(run.stdout);
    assert.deepEqual(actual, [payment].map(({ valid }) => ({ wire: valid.wire, txid: valid.txid, txhash: valid.txhash,
      digest: valid.message, leaf: valid.leaf, feeAtoms: valid.feeAtoms })));
  } finally { unlinkSync(path); }
});
