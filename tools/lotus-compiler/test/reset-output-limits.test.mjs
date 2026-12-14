import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { finalizeContractCall, prepareContractCall } from '../dist/call-runtime.js';
import { hex } from '../dist/compiler.js';
import { compileContract } from '../dist/generic.js';
import { assertPolicyArtifact, buildPolicy, spendPolicyBranch } from '../dist/policy.js';
import { finalizeTransactionCall, prepareTransactionCall } from '../dist/transaction-runtime.js';
import { pythonWith } from './support.mjs';

const python = pythonWith(['blake3']);
const paths = [[0, 1], [0, 1, 2], [0, 1, 2, 3], [0, 1, 3], [0, 2, 3], [1, 2, 3]];
const tokenId = '01'.repeat(32);
const stateRoot = '02'.repeat(32);
const coinValue = 1_000_000n;

function fixture(commitmentProfile) {
  const profile = commitmentProfile ? { commitmentProfile } : {};
  const programs = [1, 2, 3, 4, 5].map(n => compileContract(
    `contract Guard { entry spend() { require(${n} == ${n}); } }`,
    { contract: 'Guard', bindings: {}, optimize: false, languageVersion: 1, ...profile },
  ));
  const roots = programs.map(program => program.policy.root);
  const output = { flags: 5, value: coinValue, tokenId, stateRoot, branches: roots.slice(0, 4), paths };
  const native = { flags: 0, value: 100_000n, branches: [roots[0]], paths: [[0]] };
  const witness = index => ({ artifact: programs[index], methodName: 'spend', args: {} });
  const spend = (coin, pathIndex, txidByte = '03') => ({
    kind: 'spend', prevTxid: txidByte.repeat(32), prevIndex: 0, sequence: 0xffffffff,
    coin, pathIndex, witnesses: coin.paths[pathIndex].map(witness),
  });
  const intent = {
    ...profile, profile: programs[0].target, chainId: '04'.repeat(32),
    fee: { parameters: { relayAtomsPerKcu: 2_000n, floorAtomsPerKcu: 500n, dustLimitAtoms: 10_000n } },
    inputs: [spend(output, 2), spend(native, 0, '05')], outputs: [output],
  };
  return { intent, output, native, programs, roots, spend };
}

const pythonRunner = `
import json, sys
sys.path.insert(0, 'python')
from lotus_v2_call_runtime import finalize_call, prepare_call
from lotus_v2_policy_lc03 import build_policy
from lotus_v2_transaction_runtime import finalize_transaction_call, prepare_transaction_call

operation, payload = json.load(sys.stdin)
try:
    if operation == 'transaction':
        plan = prepare_transaction_call(payload)
        result = finalize_transaction_call(plan, {})
        out = dict(wire=result['wire'].hex(), txid=result['txid'], txhash=result['txhash'])
    elif operation == 'call':
        plan = prepare_call(payload['program'], 'spend', payload['context'], {})
        result = finalize_call(plan, {})
        out = dict(wire=result['wire'].hex(), txid=result['txid'], txhash=result['txhash'])
    elif operation == 'policy':
        out = build_policy(payload['spec'], payload['metadata'])
    print(json.dumps({'ok': out}))
except ValueError as error:
    print(json.dumps({'error': str(error)}))
`;

function peer(operation, payload, expected) {
  if (!python) return;
  const input = JSON.stringify([operation, payload], (_key, value) => {
    if (typeof value !== 'bigint') return value;
    const number = Number(value);
    assert.ok(Number.isSafeInteger(number));
    return number;
  });
  const result = spawnSync(python, ['-c', pythonRunner], { input, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), expected);
}

function finalBytes(final) {
  return { wire: hex(final.wire), txid: final.txid, txhash: final.txhash };
}

function policyInput(destination, programs, profile) {
  const branches = destination.branches.map((_, index) => spendPolicyBranch(`Branch${index}`, index, programs[index]));
  const paths = destination.paths.map((indices, index) => ({
    name: `Path${index}`, branches: indices.map(slot => branches[slot].name),
  }));
  const metadata = {
    target: programs[0].target, targetDigest: '11'.repeat(32), profileDigest: '22'.repeat(32),
    compilerRevision: 'output-limits-test', optimizerMode: 'off', constructor: [], bindings: {}, provenance: {},
    ...(profile ? { commitmentProfile: profile } : {}),
  };
  return { spec: { name: 'OutputLimit', branches, paths }, metadata };
}

test('reset transaction prepares and finalizes the node’s largest output and spends its widest and last paths', t => {
  if (!python) t.diagnostic('Python parity requires blake3');
  const { intent, output, spend } = fixture('reset');
  const outputHex = `0540420f0000000000${tokenId}${stateRoot}04${output.branches.join('')}06020001030001020400010203030001030300020303010203`;
  assert.equal(outputHex.length / 2, 227);
  for (const pathIndex of [2, 5]) {
    const selected = { ...intent, inputs: [spend(output, pathIndex), intent.inputs[1]] };
    const plan = prepareTransactionCall(selected);
    const final = finalizeTransactionCall(plan, {});
    assert.equal(selected.inputs[0].witnesses.length, paths[pathIndex].length);
    assert.equal(final.wire.length, plan.projectedFullBytes);
    assert.equal(hex(final.wire.subarray(-227)), outputHex);
    peer('transaction', selected, { ok: finalBytes(final) });
  }
});

test('reset transaction rejects over-limit output, resolved coin, and spend authorization before signing', () => {
  const { intent, output, roots } = fixture('reset');
  const widened = { ...output, branches: roots };
  const tooManyPaths = { ...output, paths: [...paths, [2, 3]] };
  const spend = intent.inputs[0];
  const editingSpend = edit => ({ ...intent, inputs: [{ ...spend, ...edit }, intent.inputs[1]] });
  for (const [candidate, error] of [
    [{ ...intent, outputs: [widened] }, 'output branch count or duplicate'],
    [{ ...intent, outputs: [tooManyPaths] }, 'output path count'],
    [editingSpend({ coin: widened }), 'output branch count or duplicate'],
    [editingSpend({ coin: tooManyPaths }), 'output path count'],
    [editingSpend({ pathIndex: 6 }), 'invalid path index'],
    [editingSpend({ witnesses: [...spend.witnesses, spend.witnesses[0]] }), 'required witness count'],
  ]) {
    assert.throws(() => prepareTransactionCall(candidate), { message: error });
    peer('transaction', candidate, { error });
  }
});

test('contract call and named policy enforce reset output bounds while commissioned plans keep larger shapes', () => {
  for (const profile of ['reset', undefined]) {
    const { intent, output, native, programs, roots, spend } = fixture(profile);
    const [program] = programs;
    const widerPaths = paths.map((path, index) => index === 2 ? [...path, 4] : path).concat([[2, 3]]);
    const larger = { ...output, branches: roots, paths: widerPaths };
    const destinations = [output, larger];
    for (const destination of destinations) {
      const { spec, metadata } = policyInput(destination, programs, profile);
      const context = {
        ...intent.inputs[1], profile: intent.profile, chainId: intent.chainId,
        outputs: [{ ...native, branches: destination.branches, paths: destination.paths }],
        ...(profile ? { commitmentProfile: profile } : {}),
      };
      const reject = profile === 'reset' && destination === larger;
      if (reject) {
        assert.throws(() => buildPolicy(spec, metadata), { message: 'policy branch/path count' });
        peer('policy', { spec, metadata }, { error: 'policy branch/path count' });
        assert.throws(() => prepareContractCall(program, 'spend', context, {}), { message: 'output branch/path count' });
        peer('call', { program, context }, { error: 'output branch/path count' });
      } else {
        const policy = buildPolicy(spec, metadata);
        assertPolicyArtifact(policy);
        peer('policy', { spec, metadata }, { ok: policy });
        const plan = prepareContractCall(program, 'spend', context, {});
        peer('call', { program, context }, { ok: finalBytes(finalizeContractCall(plan, {})) });
      }
    }
    if (!profile) {
      const wider = { ...intent, inputs: [spend(larger, 2), intent.inputs[1]], outputs: [larger] };
      const final = finalizeTransactionCall(prepareTransactionCall(wider), {});
      peer('transaction', wider, { ok: finalBytes(final) });
    }
  }
});

test('policy JSON schema applies launch bounds only to reset artifacts', t => {
  const validator = pythonWith(['jsonschema']);
  if (!validator) return t.skip('policy schema validation requires jsonschema');
  const schema = JSON.parse(readFileSync(new URL('../policy-artifact.schema.json', import.meta.url)));
  const cases = [];
  for (const profile of ['reset', undefined]) {
    const { output, programs } = fixture(profile);
    const { spec, metadata } = policyInput(output, programs, profile);
    const policy = buildPolicy(spec, metadata);
    cases.push([policy, true]);
    for (const mutate of [
      artifact => artifact.branches.push({ ...artifact.branches[0], index: 4 }),
      artifact => artifact.branches[0].index = 4,
      artifact => artifact.paths.push({ ...artifact.paths[0], pathIndex: 6 }),
      artifact => artifact.paths[0].pathIndex = 6,
      artifact => artifact.paths[0].slots = [0, 1, 2, 3, 4],
      artifact => artifact.paths[0].slots = [4],
    ]) {
      const mutated = structuredClone(policy);
      mutate(mutated);
      cases.push([mutated, !profile]);
    }
  }
  const run = spawnSync(validator, ['-c', `
import json, sys
from jsonschema import Draft202012Validator
schema, cases = json.load(sys.stdin)
Draft202012Validator.check_schema(schema)
validator = Draft202012Validator(schema)
for artifact, accepted in cases:
    assert validator.is_valid(artifact) == accepted, list(validator.iter_errors(artifact))
`], { input: JSON.stringify([schema, cases]), encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
});
