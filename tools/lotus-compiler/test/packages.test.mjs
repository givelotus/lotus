import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1';
import { compileContract } from '../dist/generic.js';
import { assertContractArtifact } from '../dist/call-runtime.js';
import { hex, unhex } from '../dist/compiler.js';
import { COMPILER_VERSION, compilePackage, generateLock, updateLock } from '../dist/packages.js';
import { finalizeTransactionCall, prepareTransactionCall } from '../dist/transaction-runtime.js';

const fixture = fileURLToPath(new URL('../examples/packages/diamond/', import.meta.url));
const options = JSON.parse(readFileSync(join(fixture, 'options.json'), 'utf8'));
const python = process.env.LOTUS_V2_PYTHON ?? 'python3';
const dist = fileURLToPath(new URL('../dist/', import.meta.url));

test('contract CLI uses the explicit commitment profile or the existing options file', t => {
  const base = mkdtempSync(join(tmpdir(), 'lotus-cli-profile-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const expected = JSON.parse(readFileSync(new URL('./fixtures/reset-payment.json', import.meta.url), 'utf8')).artifact;
  const source = join(base, 'Payment.lotus');
  const optionsFile = join(base, 'options.json');
  const output = join(base, 'out');
  const compileOptions = { contract: expected.contract, bindings: expected.source.bindings };
  writeFileSync(source, expected.source.text);
  writeFileSync(optionsFile, JSON.stringify(compileOptions));
  const run = (...args) => spawnSync(
    process.execPath, [join(dist, 'generic-cli.js'), source, optionsFile, output, ...args], { encoding: 'utf8' },
  );
  const artifact = () => readFileSync(join(output, 'artifact.json'), 'utf8');
  assert.equal(run().status, 0);
  const commissioned = artifact();
  assert.equal(run('--commitment-profile', 'reset').status, 0);
  const reset = artifact();
  assert.equal(JSON.parse(reset).commitmentProfile, 'reset');
  assert.equal(JSON.parse(reset).policy.root, expected.policy.root);
  assert.equal(run('--commitment-profile=reset').status, 0);
  assert.equal(artifact(), reset);

  writeFileSync(optionsFile, JSON.stringify({ ...compileOptions, commitmentProfile: 'reset' }));
  assert.equal(run().status, 0);
  assert.equal(artifact(), reset);
  assert.equal(run('--commitment-profile', 'commissioned').status, 0);
  assert.equal(artifact(), commissioned);

  for (const [args, message] of [
    [['--unknown-flag'], /unknown option/],
    [['--commitment-profile', 'other'], /unsupported commitment profile/],
    [['--commitment-profile'], /requires commissioned or reset/],
    [['--commitment-profile', 'reset', '--commitment-profile', 'commissioned'], /duplicate option/],
  ]) {
    const failed = run(...args);
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, message);
    assert.equal(artifact(), commissioned);
  }
});

function copy(source = fixture) {
  const base = mkdtempSync(join(tmpdir(), 'lotus-pkg-'));
  const dir = join(base, 'project');
  cpSync(source, dir, { recursive: true });
  return { base, dir };
}

test('local package lock CLI writes and checks the explicit commitment profile', t => {
  const { base, dir } = copy();
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const lockFile = join(dir, 'lotus.lock');
  const lock = () => readFileSync(lockFile, 'utf8');
  const commissioned = lock();
  const run = (...args) => spawnSync(
    process.execPath, [join(dist, 'package-lock-cli.js'), dir, ...args], { encoding: 'utf8' },
  );
  assert.equal(run('--check').status, 0);
  assert.equal(run('--commitment-profile', 'reset').status, 0);
  const reset = lock();
  assert.notEqual(reset, commissioned);
  assert.equal(reset, generateLock(dir, { commitmentProfile: 'reset' }));
  assert.equal(run('--check', '--commitment-profile', 'reset').status, 0);
  const wrong = run('--check', '--commitment-profile', 'commissioned');
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /stale/);
  assert.equal(run('--unknown-flag').status, 1);
  assert.equal(lock(), reset);
  assert.equal(run('--commitment-profile', 'commissioned').status, 0);
  assert.equal(lock(), commissioned);
});
function edit(dir, rel, change, relock = false) {
  const path = join(dir, rel);
  writeFileSync(path, change(readFileSync(path, 'utf8')));
  if (relock) updateLock(dir);
}
async function rejects(dir, code, check = () => true, opts = options) {
  await assert.rejects(compilePackage(dir, opts), error => {
    assert.equal(error.code, code, error.message);
    assert(check(error), error.message);
    return true;
  });
}
const flattened = `
function nonNegative(x: Amount): Bool { return x >= 0; }
function checkedAdd(a: Amount, b: Amount): Amount { return a + b; }
function atLeast(x: Amount, floor: Amount): Bool { return nonNegative(x) && x >= floor; }
function budgetOk(spent: Amount, extra: Amount, budget: Amount): Bool { return atLeast(budget, checkedAdd(spent, extra)); }
function paid(value: Amount, fee: Amount, minimum: Amount): Bool { return atLeast(checkedAdd(value, fee), minimum); }
function opens(preimage: Bytes32, digest: Bytes32): Bool { return sha256(preimage) == digest; }
function authorized(sig: Signature, owner: PublicKey): Bool { return checksig(sig, owner); }
contract Treasury<owner: PublicKey, digest: Bytes32, budget: Amount> {
    function spend(sig: Signature, spent: Amount, extra: Amount) { require(budgetOk(spent, extra, budget)); require(authorized(sig, owner)); }
    function reveal(preimage: Bytes32, value: Amount, fee: Amount) { require(opens(preimage, digest)); require(paid(value, fee, budget)); }
}`;

test('an imported statement helper inlines like the same flattened helper', async () => {
  const { base, dir } = copy();
  try {
    const body = `package function authorized(sig: Signature, owner: PublicKey): Bool {
    let ok: Bool = checksig(sig, owner);
    require(ok);
    return ok;
}
`;
    edit(dir, 'src/policy.lotus', source => source.replace(/package function authorized[\s\S]*$/, body), true);
    const artifact = (await compilePackage(dir, options)).artifact;
    const flat = flattened.replace(
      'function authorized(sig: Signature, owner: PublicKey): Bool { return checksig(sig, owner); }',
      'function authorized(sig: Signature, owner: PublicKey): Bool { let ok: Bool = checksig(sig, owner); require(ok); return ok; }');
    const single = compileContract(flat, options);
    assert.deepEqual(artifact.methods.map(method => [method.name, method.scriptHex]), single.methods.map(method => [method.name, method.scriptHex]));
    assert.ok(artifact.methods.find(method => method.name === 'spend').staticResources.helperExpansions > 0);
    assert.ok(artifact.methods.find(method => method.name === 'spend').sourceMap.some(entry => entry.expandedFrom && entry.source.module === 'app@0.1.0/policy'));
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('diamond package builds offline, parses each module identity once and matches a flattened single file', async () => {
  const { artifact, trace, parses } = await compilePackage(fixture, options);
  assert.deepEqual(Object.values(parses), Object.values(parses).map(() => 1));
  assert.equal(parses['core@1.0.0/amounts'], 1);
  assert.equal(trace.filter(e => e.kind === 'start' && e.job === 'module:core@1.0.0/amounts').length, 1);
  for (const parent of ['module:lib_a@1.0.0/limits', 'module:lib_b@1.0.0/digests'])
    assert(trace.some(e => e.kind === 'await' && e.job === parent && e.dependency === 'module:core@1.0.0/amounts'));
  const modules = artifact.build.modules.map(m => m.id);
  assert.deepEqual(modules, ['app@0.1.0/main', 'app@0.1.0/policy', 'core@1.0.0/amounts', 'core@1.0.0/internal', 'lib_a@1.0.0/limits', 'lib_b@1.0.0/digests']);
  assert.deepEqual(artifact.build.packages.map(p => p.id), ['app@0.1.0', 'core@1.0.0', 'lib_a@1.0.0', 'lib_b@1.0.0']);
  assert.equal(artifact.build.compiler.version, COMPILER_VERSION);
  assert.equal(COMPILER_VERSION, JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
  assert(!JSON.stringify(artifact).includes(fixture), 'artifact must not contain absolute paths');
  // Imported helpers expand exactly like the equivalent single-file source.
  const single = compileContract(flattened, options);
  assert.deepEqual(artifact.methods.map(m => [m.name, m.scriptHex, m.leaf]), single.methods.map(m => [m.name, m.scriptHex, m.leaf]));
  assert.equal(artifact.policy.root, single.policy.root);
  assert(artifact.methods[0].sourceMap.some(entry => entry.source.module === 'core@1.0.0/internal'));
  assert.equal(single.build, undefined);
  assert(single.methods.every(m => m.sourceMap.every(entry => !('module' in entry.source))));
});

test('package artifacts are byte-identical across runs and checkouts, match the golden file and lock', async () => {
  const first = JSON.stringify((await compilePackage(fixture, options)).artifact, null, 2) + '\n';
  const again = JSON.stringify((await compilePackage(fixture, options)).artifact, null, 2) + '\n';
  const { dir } = copy();
  const moved = JSON.stringify((await compilePackage(dir, options)).artifact, null, 2) + '\n';
  assert.equal(first, again); assert.equal(first, moved);
  assert.equal(first, readFileSync(join(fixture, 'expected-artifact.json'), 'utf8'));
  assert.equal(generateLock(fixture), readFileSync(join(fixture, 'lotus.lock'), 'utf8'));
});

function spendPackage(artifact, commitmentProfile) {
  const coin = { flags: 0, value: 50_000n, branches: [artifact.policy.root], paths: [[0]] };
  const plan = prepareTransactionCall({
    profile: artifact.target,
    ...(commitmentProfile ? { commitmentProfile } : {}),
    chainId: '44'.repeat(32),
    fee: { parameters: { relayAtomsPerKcu: 1000n, floorAtomsPerKcu: 250n, dustLimitAtoms: 546n } },
    inputs: [{
      kind: 'spend', prevTxid: '11'.repeat(32), prevIndex: 0, sequence: 0xffffffff,
      coin, pathIndex: 0, witnesses: [{ artifact, methodName: 'spend', args: { sig: 'FULL', spent: 1n, extra: 2n } }],
    }],
    outputs: [{ ...coin, value: 49_000n }],
  });
  const { key, digest } = plan.requests[0];
  const signature = schnorr.sign(unhex(digest), unhex('00'.repeat(31) + '01'), new Uint8Array(32));
  const { txid, txhash, wire } = finalizeTransactionCall(plan, { [key]: signature });
  return { txid, txhash, digest, wire: hex(wire) };
}

test('one compiler builds and spends local path packages in both commitment profiles', async () => {
  const expected = JSON.parse(readFileSync(new URL('./fixtures/package-profile-commitments.json', import.meta.url), 'utf8'));
  const { base, dir } = copy();
  try {
    const original = readFileSync(join(dir, 'expected-artifact.json'), 'utf8');
    const old = (await compilePackage(dir, options)).artifact;
    assert.equal(JSON.stringify(old, null, 2) + '\n', original);
    assert.deepEqual(spendPackage(old), expected.commissionedWire);
    const resetOptions = { ...options, commitmentProfile: 'reset' };
    await rejects(dir, 'lock-mismatch', undefined, resetOptions);
    updateLock(dir, resetOptions);
    const reset = (await compilePackage(dir, resetOptions)).artifact;
    assert.equal(reset.commitmentProfile, 'reset');
    assert.deepEqual({
      policyRoot: reset.policy.root,
      lockDigest: reset.build.lockDigest,
      buildDigest: reset.build.digest,
      methods: reset.methods.map(({ name, leaf, proof }) => ({ name, leaf, proof })),
    }, expected.reset);
    assertContractArtifact(JSON.parse(JSON.stringify(reset)));
    assert.deepEqual(spendPackage(reset, 'reset'), expected.resetWire);
    assert.throws(() => spendPackage(reset), /commitment profile/);
    assert.throws(() => spendPackage(old, 'reset'), /commitment profile/);
    const badGraph = structuredClone(reset);
    badGraph.build.modules[0].sourceDigest = '11'.repeat(32);
    assert.throws(() => assertContractArtifact(badGraph), /build graph digest/);
    await rejects(dir, 'lock-mismatch');
    updateLock(dir);
    const again = (await compilePackage(dir, options)).artifact;
    assert.equal(JSON.stringify(again, null, 2) + '\n', original);
    assert.deepEqual(spendPackage(again), expected.commissionedWire);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('reset linked artifacts verify the package identity and imported contract roots', async () => {
  const linked = fileURLToPath(new URL('../examples/packages/linked/', import.meta.url));
  const { base, dir } = copy(linked);
  try {
    const localOptions = { ...JSON.parse(readFileSync(join(dir, 'options.json'), 'utf8')), commitmentProfile: 'reset' };
    updateLock(dir, localOptions);
    const { artifact: escrow } = await compilePackage(dir, localOptions);
    const { owner } = localOptions.bindings.Escrow;
    const { artifact } = await compilePackage(dir, {
      ...localOptions,
      contract: 'Payer',
      bindings: {
        ...localOptions.bindings,
        Payer: { owner, escrowRoot: escrow.policy.root, escrowLeaf: escrow.methods.find(method => method.name === 'spend').leaf },
      },
    });
    assert.ok(artifact.links.length > 0);
    assertContractArtifact(artifact);
    const badPackage = structuredClone(artifact);
    badPackage.links[0].packageDigest = '12'.repeat(32);
    assert.throws(() => assertContractArtifact(badPackage), /links and package identities/);
    const badRoot = structuredClone(artifact);
    badRoot.links[0].root = '34'.repeat(32);
    assert.throws(() => assertContractArtifact(badRoot), /links/);
    const { links, ...missingLinks } = artifact;
    assert.throws(() => assertContractArtifact(missingLinks), /links/);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('reset lock generation rejects unused distributed replacements', () => {
  const { base, dir } = copy();
  try {
    edit(dir, 'lotus.toml', source => source + '\n[replace]\n"example.com/library" = "packages/core"\n');
    assert.throws(() => generateLock(dir, { commitmentProfile: 'reset' }), { code: 'manifest', message: /replace.*is not used/ });
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('package artifact validates against the schema-2 artifact schema', t => {
  const probe = spawnSync(python, ['-c', 'import jsonschema'], { encoding: 'utf8' });
  if (probe.status !== 0) { t.skip('install test/requirements-vm.txt and set LOTUS_V2_PYTHON'); return; }
  const artifact = JSON.parse(readFileSync(join(fixture, 'expected-artifact.json'), 'utf8'));
  const schema = JSON.parse(readFileSync(new URL('../artifact-v2.schema.json', import.meta.url), 'utf8'));
  const script = 'import json, sys\nfrom jsonschema import Draft202012Validator\ncase = json.load(sys.stdin)\nDraft202012Validator.check_schema(case[0])\nDraft202012Validator(case[0]).validate(case[1])\n';
  const run = spawnSync(python, ['-c', script], { input: JSON.stringify([schema, artifact]), encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
});

test('a dependency byte change is rejected until relocked, then changes digests (and the root when bytecode changes)', async () => {
  const { dir } = copy();
  const base = (await compilePackage(dir, options)).artifact;
  const amounts = 'packages/core/src/amounts.lotus';
  edit(dir, amounts, s => s.replace('the diamond', 'The diamond'));
  await rejects(dir, 'lock-mismatch', e => e.file === amounts);
  const lockBefore = readFileSync(join(dir, 'lotus.lock'), 'utf8');
  updateLock(dir);
  assert.notEqual(readFileSync(join(dir, 'lotus.lock'), 'utf8'), lockBefore);
  const comment = (await compilePackage(dir, options)).artifact;
  const mod = (a, id) => a.build.modules.find(m => m.id === id);
  assert.notEqual(mod(comment, 'core@1.0.0/amounts').sourceDigest, mod(base, 'core@1.0.0/amounts').sourceDigest);
  assert.equal(mod(comment, 'core@1.0.0/amounts').interfaceDigest, mod(base, 'core@1.0.0/amounts').interfaceDigest);
  assert.notEqual(comment.build.lockDigest, base.build.lockDigest);
  assert.notEqual(comment.build.digest, base.build.digest);
  assert.notEqual(JSON.stringify(comment), JSON.stringify(base));
  assert.equal(comment.policy.root, base.policy.root, 'a comment-only change keeps the bytecode and root');
  // A semantic change alters bytecode and therefore the contract root.
  edit(dir, 'packages/core/src/internal.lotus', s => s.replace('x >= 0', 'x > 0'));
  await rejects(dir, 'lock-mismatch', e => e.file === 'packages/core/src/internal.lotus');
  updateLock(dir);
  const semantic = (await compilePackage(dir, options)).artifact;
  assert.notEqual(semantic.policy.root, base.policy.root);
  assert.notEqual(semantic.methods[0].scriptHex, base.methods[0].scriptHex);
  // Exported signature changes alter the stable interface digest.
  edit(dir, amounts, s => s.replace('atLeast(x: Amount, floor: Amount): Bool {\n    return nonNegative(x) && x >= floor;', 'atLeast(x: Amount, minimum: Amount): Bool {\n    return nonNegative(x) && x >= minimum;'), true);
  const renamed = (await compilePackage(dir, options)).artifact;
  assert.notEqual(mod(renamed, 'core@1.0.0/amounts').interfaceDigest, mod(base, 'core@1.0.0/amounts').interfaceDigest);
});

test('lock file is required, canonical and bound to the root manifest', async () => {
  let { dir } = copy();
  rmSync(join(dir, 'lotus.lock'));
  await rejects(dir, 'lock-missing');
  ({ dir } = copy());
  edit(dir, 'lotus.lock', s => s.replace('{\n', '{ \n'));
  await rejects(dir, 'lock-stale');
  ({ dir } = copy());
  edit(dir, 'lotus.toml', s => s.replace('lib_b = "lib_b@1.0.0"', 'lib_b = "lib_b@1.0.0"\nextra_b = "lib_b@1.0.0"'));
  await rejects(dir, 'lock-stale');
  // Dependency [sources] are never inherited: a bogus locator in lib_a is ignored.
  ({ dir } = copy());
  edit(dir, 'packages/lib_a/lotus.toml', s => s + '\n[sources]\ncore = "does/not/exist"\n', true);
  await compilePackage(dir, options);
});

test('imports diagnose duplicate names, visibility, missing modules/symbols and unknown aliases with file spans', async () => {
  const main = 'src/main.lotus';
  const cases = [
    [main, s => s.replace('import package::', 'import lib_b::digests::{paid as budgetOk};\nimport package::'), 'duplicate-name', main],
    [main, s => s + '\nfunction authorized(x: Bool): Bool { return x; }\n', 'duplicate-name', main],
    [main, s => s.replace('import package::', 'import lib_b::digests::{opens as sha256};\nimport package::'), 'duplicate-name', main],
    [main, s => s.replace('{withinBudget as budgetOk}', '{withinBudget}'), 'missing-symbol', main],
    [main, s => s.replace('{withinBudget as budgetOk}', '{withinBudget as budgetOk, nope}'), 'missing-symbol', main],
    [main, s => s.replace('lib_a::limits::', 'lib_a::nothing::'), 'missing-module', main],
    [main, s => s.replace('lib_a::limits::', 'nope::limits::'), 'unknown-alias', main],
    [main, s => s.replace('lib_a::limits::', 'core::amounts::'), 'unknown-alias', main],
    ['src/policy.lotus', s => s.replace('package function', 'function'), 'visibility', main],
    ['packages/lib_a/src/limits.lotus', s => s.replace('{checkedAdd, atLeast}', '{checkedAdd, atLeast, positive}'), 'visibility', 'packages/lib_a/src/limits.lotus', true],
    ['packages/lib_a/src/limits.lotus', s => s.replace('{checkedAdd, atLeast}', '{checkedAdd, atLeast, bounded}'), 'visibility', 'packages/lib_a/src/limits.lotus', true],
    ['packages/lib_b/src/digests.lotus', s => s.replace('amounts::atLeast(', 'amounts::positive('), 'visibility', 'packages/lib_b/src/digests.lotus', true],
    ['packages/lib_a/src/limits.lotus', s => 'import core::internal::{nonNegative};\n' + s, 'not-exported', 'packages/lib_a/src/limits.lotus', true],
  ];
  for (const [file, change, code, at, relock] of cases) {
    const { dir } = copy();
    edit(dir, file, change, relock);
    await rejects(dir, code, e => e.file === at && e.span !== undefined && /:\d+\.\.\d+: /.test(e.message));
  }
  assert.throws(() => compileContract('import lib::m::{f};\ncontract C { function f() { require(true); } }', { contract: 'C', bindings: {} }), /requires a package build/);
  assert.throws(() => compileContract('import "github.com/acme/lotus-std@v1.2.0"::amounts::{checkedAdd};\ncontract C { function f() { require(true); } }', { contract: 'C', bindings: {} }), /requires a package build/);
});

test('a private contract in a library module does not change helper bytecode and is not importable', async () => {
  const { dir } = copy();
  const before = (await compilePackage(dir, options)).artifact;
  edit(dir, 'packages/core/src/amounts.lotus', s => s + '\ncontract Hidden { function f() { require(true); } }\n', true);
  const after = (await compilePackage(dir, options)).artifact;
  assert.deepEqual(after.methods.map(m => m.scriptHex), before.methods.map(m => m.scriptHex));
  assert.equal(after.policy.root, before.policy.root);
  assert.equal(after.links, undefined);
  const amounts = id => after.build.modules.find(m => m.id === id);
  assert.equal(amounts('core@1.0.0/amounts').interfaceDigest, before.build.modules.find(m => m.id === 'core@1.0.0/amounts').interfaceDigest);
  edit(dir, 'packages/lib_a/src/limits.lotus', s => s.replace('{checkedAdd, atLeast}', '{checkedAdd, atLeast, Hidden}'), true);
  await rejects(dir, 'visibility', e => e.file === 'packages/lib_a/src/limits.lotus');
});

test('import cycles report every hop with file spans', async () => {
  const { dir } = copy();
  edit(dir, 'lotus.toml', s => s.replace('modules = ["main", "policy"]', 'modules = ["main", "policy", "a", "b"]'));
  writeFileSync(join(dir, 'src/a.lotus'), 'import package::b::{fb};\npackage function fa(x: Amount): Bool { return fb(x); }\n');
  writeFileSync(join(dir, 'src/b.lotus'), 'import package::a::{fa};\npackage function fb(x: Amount): Bool { return fa(x); }\n');
  edit(dir, 'src/main.lotus', s => 'import package::a::{fa};\n' + s);
  await rejects(dir, 'import-cycle', e => e.file === 'src/b.lotus' && e.message.includes('src/a.lotus:0..') && e.message.includes('app@0.1.0/a (src/a.lotus'));
});

test('paths: traversal, absolute, symlink escapes, case/Unicode collisions and undeclared files reject', async () => {
  let { base, dir } = copy();
  edit(dir, 'lotus.toml', s => s.replace('core = "packages/core"', 'core = "../outside"'));
  await rejects(dir, 'path-escape');
  assert.throws(() => generateLock(dir), e => e.code === 'path-escape');
  ({ dir } = copy());
  edit(dir, 'packages/core/lotus.toml', s => s.replace('"internal"]', '"internal", "../evil"]'));
  await rejects(dir, 'path-escape', e => e.file === 'packages/core/lotus.toml');
  ({ dir } = copy());
  edit(dir, 'lotus.toml', s => s.replace('source = "src"', 'source = "/etc"'));
  await rejects(dir, 'path-escape');
  // Module file symlinked outside the package root.
  ({ base, dir } = copy());
  writeFileSync(join(base, 'outside.lotus'), 'package function nonNegative(x: Amount): Bool { return true; }\n');
  rmSync(join(dir, 'packages/core/src/internal.lotus'));
  symlinkSync(join(base, 'outside.lotus'), join(dir, 'packages/core/src/internal.lotus'));
  await rejects(dir, 'symlink-escape', e => e.file === 'packages/core/src/internal.lotus');
  // Package directory symlinked outside the root project.
  ({ base, dir } = copy());
  renameSync(join(dir, 'packages/core'), join(base, 'core'));
  symlinkSync(join(base, 'core'), join(dir, 'packages/core'));
  await rejects(dir, 'symlink-escape');
  // In-project symlinks are allowed; the lock records locator and resolved root.
  ({ dir } = copy());
  symlinkSync(join(dir, 'packages/core'), join(dir, 'packages/core_link'));
  edit(dir, 'lotus.toml', s => s.replace('core = "packages/core"', 'core = "packages/core_link"'), true);
  const core = JSON.parse(readFileSync(join(dir, 'lotus.lock'), 'utf8')).packages.find(p => p.name === 'core');
  assert.deepEqual([core.locator.path, core.root], ['packages/core_link', 'packages/core']);
  await compilePackage(dir, options);
  // Declared module paths that collide under case folding.
  ({ dir } = copy());
  edit(dir, 'packages/core/lotus.toml', s => s.replace('"internal"]', '"internal", "Amounts"]'));
  await rejects(dir, 'path-collision');
  // On-disk name differs only by case from the declaration.
  ({ dir } = copy());
  renameSync(join(dir, 'packages/core/src/internal.lotus'), join(dir, 'packages/core/src/tmp.lotus'));
  renameSync(join(dir, 'packages/core/src/tmp.lotus'), join(dir, 'packages/core/src/Internal.lotus'));
  await rejects(dir, 'undeclared-file', e => e.file === 'packages/core/src/Internal.lotus');
  // Both spellings are undeclared, even on filesystems that store them separately.
  ({ dir } = copy());
  writeFileSync(join(dir, 'packages/core/src/caf\u00e9.lotus'), '');
  writeFileSync(join(dir, 'packages/core/src/cafe\u0301.lotus'), '');
  await rejects(dir, 'undeclared-file', e => e.file.normalize('NFC') === 'packages/core/src/caf\u00e9.lotus');
  // A folded alias of a declared ASCII path collides with the declared path.
  ({ dir } = copy());
  const alias = '\uff41mounts.lotus';
  writeFileSync(join(dir, 'packages/core/src', alias), '');
  await rejects(dir, 'path-collision', e => e.file === `packages/core/src/${alias}`);
  // Undeclared file inside a source root.
  ({ dir } = copy());
  writeFileSync(join(dir, 'packages/core/src/extra.lotus'), 'export function x(a: Amount): Amount { return a; }\n');
  await rejects(dir, 'undeclared-file', e => e.file === 'packages/core/src/extra.lotus');
  assert.throws(() => generateLock(dir), e => e.code === 'undeclared-file');
  ({ dir } = copy());
  mkdirSync(join(dir, 'src/nested'));
  writeFileSync(join(dir, 'src/nested/notes.txt'), 'not a module\n');
  await rejects(dir, 'undeclared-file', e => e.file === 'src/nested/notes.txt');
});

test('graph limits are enforced with clear diagnostics', async () => {
  for (const [limits, pattern] of [[{ maxModules: 3 }, /module graph exceeds 3 modules/], [{ maxImportDepth: 1 }, /import depth exceeds 1/],
    [{ maxImportBindings: 2 }, /import bindings exceed 2/], [{ maxPackages: 1 }, /package graph exceeds 1 packages/], [{ maxSourceBytes: 256 }, /exceeds 256 bytes/]])
    await rejects(fixture, 'limit', e => pattern.test(e.message), { ...options, limits });
});

test('CLI compiles a package and the lock helper checks local files only', () => {
  const { base, dir } = copy();
  const out = join(base, 'out');
  const run = spawnSync(process.execPath, [join(dist, 'generic-cli.js'), '--package', dir, join(dir, 'options.json'), out, '--trace'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(readFileSync(join(out, 'artifact.json'), 'utf8'), readFileSync(join(fixture, 'expected-artifact.json'), 'utf8'));
  assert(JSON.parse(readFileSync(join(out, 'scheduler-trace.json'), 'utf8')).some(e => e.job === 'module:core@1.0.0/amounts'));
  const check = () => spawnSync(process.execPath, [join(dist, 'package-lock-cli.js'), dir, '--check'], { encoding: 'utf8' });
  assert.equal(check().status, 0, check().stderr);
  edit(dir, 'packages/lib_b/src/digests.lotus', s => s + '\n');
  assert.equal(check().status, 1);
  assert.equal(spawnSync(process.execPath, [join(dist, 'package-lock-cli.js'), dir], { encoding: 'utf8' }).status, 0);
  assert.equal(check().status, 0);
  const failed = spawnSync(process.execPath, [join(dist, 'generic-cli.js'), '--package', join(base, 'missing'), join(dir, 'options.json'), out], { encoding: 'utf8' });
  assert.equal(failed.status, 1);
});

test('strict lotus.toml subset rejects non-subset syntax', async () => {
  for (const change of [s => s.replace('version = "0.1.0"', 'version = 1'), s => s.replace('name = "app"', 'name = "app"\nname = "app"'),
    s => s.replace('[package]', '[package.extra]'), s => s.replace('kind = "contract"', 'kind = "contract"\nflavor = "x"'), s => s + '\n[tools]\n']) {
    const { dir } = copy();
    edit(dir, 'lotus.toml', change);
    await rejects(dir, 'manifest', e => e.file === 'lotus.toml');
  }
});
