import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { referencePython } from './support.mjs';
// Consumer path deliberately imports no dist module and never invokes generation.
const canonical = x => x === null || typeof x !== 'object' ? JSON.stringify(x) : Array.isArray(x) ? '[' + x.map(canonical).join(',') + ']' : '{' + Object.keys(x).sort().map(k => JSON.stringify(k) + ':' + canonical(x[k])).join(',') + '}';
const vm = referencePython(['blake3', 'jsonschema']);
const vmTest = { skip: !vm && 'set LOTUS_V2_PYTHON to a Python with the reference VM requirements' };
const signedVmTest = {
  skip: vmTest.skip || (!referencePython(['blake3', 'jsonschema', 'coincurve']) && 'install coincurve for signature VM tests'),
};
function run(bundle, reference = vm.reference) {
  return spawnSync(vm.python, [new URL('./offline-bundle-consumer.py', import.meta.url).pathname], {
    env: { ...process.env, LOTUS_V2_REFERENCE: reference },
    input: JSON.stringify(bundle),
    encoding: 'utf8',
  });
}
const load=name=>JSON.parse(readFileSync(new URL(`../fixtures/offline/${name}.json`,import.meta.url)));
const seal=b=>{b.sha256=createHash('sha256').update(canonical(b.payload)).digest('hex');return b;};
for(const name of ['payment','fungible-token','linked']) test(`checked-in ${name} bytes execute offline`, signedVmTest, ()=>{
 const b=load(name),r=run(b);assert.equal(r.status,0,r.stderr);assert.equal(JSON.parse(r.stdout).verified_invocations,b.payload.cases.length);
 assert.ok(b.payload.cases.some(c=>c.expected.accepted_invocation));
 assert.ok(b.payload.cases.some(c=>!c.expected.accepted_invocation));
});
test('unsigned token-rule invocations in the offline fixture verify', vmTest, () => {
  const bundle = load('fungible-token');
  bundle.payload.cases = bundle.payload.cases.filter(c => !c.input.signing);
  assert.ok(bundle.payload.cases.length > 0);
  const result = run(seal(bundle));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).verified_invocations, bundle.payload.cases.length);
});

test('offline bundle byte, version, script, and proof mutations reject', vmTest, () => {
  const mutations = [
    [b => { b.schema = 'lotus/offline-bundle/2'; }, /'lotus\/offline-bundle\/1' was expected/],
    [b => { b.payload.files[0].utf8 += ' '; seal(b); }, /file digest mismatch/],
    [b => { b.payload.cases[0].input.script = '51'; seal(b); }, /case script mismatch/],
    [b => { b.payload.artifacts.Payment.policy.root = '00'.repeat(32); seal(b); }, /artifact bytes mismatch/],
  ];
  for (const [mutate, reason] of mutations) {
    const bundle = load('payment');
    mutate(bundle);
    const result = run(bundle);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, reason);
  }
});

test('offline signed invocation mutations reject', signedVmTest, () => {
  for (const mutate of [
    b => { b.payload.cases[0].expected.charged_cost++; },
    b => { b.payload.cases[0].input.signing.messages[0] = '00'.repeat(32); },
  ]) {
    const bundle = load('payment');
    mutate(bundle);
    const result = run(seal(bundle));
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /VM result mismatch/);
  }
});

test('noncanonical offline token amounts reject', vmTest, () => {
  const bundle = load('fungible-token');
  bundle.payload.cases[0].input.invocation.outputs[0].value = '01000';
  const result = run(seal(bundle));
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /amount must be canonical unsigned decimal string/);
});

test('offline verification executes the configured reference package', vmTest, () => {
  const reference = mkdtempSync(join(tmpdir(), 'lotus-reference-'));
  try {
    const pkg = join(reference, 'lotus_v2_reference');
    mkdirSync(pkg);
    writeFileSync(join(pkg, '__init__.py'), '');
    writeFileSync(join(pkg, 'vm_runner.py'), 'def run_invocation(case):\n    raise RuntimeError("configured reference invoked")\n');
    const result = run(load('payment'), reference);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /configured reference invoked/);
  } finally {
    rmSync(reference, { recursive: true, force: true });
  }
});

test('proof mismatch rejects even with refreshed artifact and envelope checksums', vmTest, ()=>{
 const b=load('payment');b.payload.artifacts.Payment.policy.root='00'.repeat(32);
 const utf8=canonical(b.payload.artifacts.Payment);b.payload.artifactBytes.Payment={utf8,sha256:createHash('sha256').update(utf8).digest('hex')};seal(b);
 const r=run(b);assert.notEqual(r.status,0);assert.match(r.stderr,/proof root mismatch/);
});
