// Edition "2026.5": everything in "2026.4", plus the builtins on the opcodes
// added for genesis. Older editions compile as before: the new builtin names
// are not builtins there, so a helper of that name keeps its meaning.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compileContract } from '../dist/generic.js';
import { compilePackage, generateLock } from '../dist/packages.js';
import { SUPPORTED_COMPILER_EDITIONS, editionAtLeast } from '../dist/optimizer.js';

const here = dirname(fileURLToPath(import.meta.url));
const scripts = (artifact) => artifact.methods.map((m) => [m.name, m.scriptHex]);

// The builtins edition "2026.5" introduces, each in a minimal call.
export const BUILTINS_2026_5 = {
  popcount: 'popcount(b) == 3',
  keccak256: 'keccak256(b) == keccak256(b)',
  sha3_256: 'sha3_256(b) == sha3_256(b)',
  bit_shr: 'size(bit_shr(b, 1)) == 32',
  wots_pk: 'size(wots_pk(b, b, b, b, 0)) == 32',
  tweak_merkle: 'size(tweak_merkle(b, b, b, b, 0)) == 32',
  bls_g1_msm: 'size(bls_g1_msm(b, b)) == 48',
  bls_pairing_check: 'bls_pairing_check(b, b)',
  mul_mod: 'size(mul_mod(b, b, b)) == 32',
  mod_exp: 'size(mod_exp(b, b, b)) == 32',
  mod_inv: 'size(mod_inv(b, b)) == 32',
  checksig_with: 'checksig_with(b, b, 1)',
  checkmultisig_with: 'checkmultisig_with(b, b, b, 1, 2)',
  checkdatamultisig: 'checkdatamultisig(b, b, b, b, 1, 0)',
};

test('editions are ordered and 2026.5 is the newest', () => {
  assert.deepEqual([...SUPPORTED_COMPILER_EDITIONS], ['2026.2', '2026.3', '2026.4', '2026.5']);
  assert.equal(editionAtLeast('2026.5', '2026.4'), true);
  assert.equal(editionAtLeast('2026.4', '2026.5'), false);
  assert.equal(editionAtLeast('2026.2', '2026.2'), true);
  assert.equal(editionAtLeast(undefined, '2026.2'), false);
});

test('every 2026.4 feature compiles under 2026.5 to the same scripts', () => {
  const source = `pragma edition "2026.4";
    enum Role { Admin, Member }
    struct Profile { owner: Bytes32, role: Role, name: String(16) }
    contract Features {
      function f(p: Profile, m: SmallMap<Bytes32, Amount, 4>, t: MerkleMap<Bytes32, Amount>, s: String(16)) {
        require(p.role == Role.Admin);
        require(s == "hi");
        require(m.len() == 0);
        require(t == MerkleMap.empty());
      }
    }`;
  const options = { contract: 'Features', bindings: { Features: {} } };
  const before = compileContract(source, options);
  const after = compileContract(source.replace('"2026.4"', '"2026.5"'), options);
  assert.deepEqual(scripts(after), scripts(before));
  assert.deepEqual(after.types, before.types);
  assert.equal(after.compiler.edition, '2026.5');
});

// The whole 2026.4 suite again, with every contract it compiles under
// "2026.4" compiled under "2026.5" instead: each feature it covers, and each
// script and artifact it checks, must hold there unchanged.
const suite = readFileSync(join(here, 'edition-2026-4.test.mjs'), 'utf8')
  .replaceAll("from '../dist/", `from '${new URL('../dist/', import.meta.url).href}`)
  .replaceAll('pragma edition "2026.4"', 'pragma edition "2026.5"')
  .replaceAll("art.compiler.edition, '2026.4'", "art.compiler.edition, '2026.5'")
  .replaceAll("test('", "test('under 2026.5: ");
await import(`data:text/javascript;base64,${Buffer.from(suite).toString('base64')}`);

test('the 2026.5 builtins need edition 2026.5', () => {
  for (const [name, call] of Object.entries(BUILTINS_2026_5)) {
    const body = `contract C { function f(b: Bytes(32)) { require(${call}); } }`;
    for (const edition of ['2026.2', '2026.3', '2026.4']) {
      assert.throws(
        () => compileContract(`pragma edition "${edition}"; ${body}`, { contract: 'C', bindings: { C: {} } }),
        (e) => /E0145/.test(String(e?.message ?? e)) && e.message.includes(`${name} requires compiler edition "2026.5"`),
        `${name} under ${edition}`,
      );
    }
    assert.doesNotThrow(() => compileContract(`pragma edition "2026.5"; ${body}`, { contract: 'C', bindings: { C: {} } }), name);
  }
});

test('under older editions a helper may still take a 2026.5 builtin name', () => {
  const source = (edition) => `pragma edition "${edition}";
    function popcount(x: Int): Int { return x + 1; }
    contract C { function f(a: Int) { require(popcount(a) == 3); } }`;
  const options = { contract: 'C', bindings: { C: {} } };
  const helper = compileContract(source('2026.2'), options);
  const viaAdd = compileContract(`pragma edition "2026.2";
    function inc(x: Int): Int { return x + 1; }
    contract C { function f(a: Int) { require(inc(a) == 3); } }`, options);
  assert.deepEqual(scripts(helper), scripts(viaAdd));
});

test('package builds follow the edition too: an old-edition helper may take a 2026.5 builtin name', async () => {
  const base = mkdtempSync(join(tmpdir(), 'lotus-edition-'));
  try {
    for (const edition of ['2026.2', '2026.4', '2026.5']) {
      const dir = join(base, edition);
      mkdirSync(join(dir, 'src'), { recursive: true });
      writeFileSync(join(dir, 'lotus.toml'), '[package]\nname = "app"\nversion = "0.1.0"\nkind = "contract"\nsource = "src"\nentry = "main"\nmodules = ["main"]\n');
      writeFileSync(join(dir, 'src', 'main.lotus'), `pragma edition "${edition}";
        function popcount(x: Bytes(32)): Int { return size(x); }
        contract C { function f(b: Bytes(32)) { require(popcount(b) == 32); } }`);
      writeFileSync(join(dir, 'lotus.lock'), generateLock(dir));
      const build = compilePackage(dir, { contract: 'C', bindings: { C: {} } });
      if (edition === '2026.5') await assert.rejects(build, /shadows a builtin/);
      else await assert.doesNotReject(build, edition);
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('checkdatasig algorithms 4 to 9 (ML-DSA and SHRINCS) need edition 2026.5', () => {
  const body = (alg) => `contract C { function f(s: Bytes(32), m: Bytes(32), k: Bytes(32)) { require(checkdatasig(s, m, k, ${alg})); } }`;
  const options = { contract: 'C', bindings: { C: {} } };
  for (const alg of [4, 5, 6, 7, 8, 9]) {
    for (const edition of ['2026.2', '2026.3', '2026.4']) {
      assert.throws(() => compileContract(`pragma edition "${edition}"; ${body(alg)}`, options), /E0145/, `${alg} under ${edition}`);
    }
    assert.doesNotThrow(() => compileContract(`pragma edition "2026.5"; ${body(alg)}`, options));
  }
  for (const alg of [0, 1, 2, 3]) assert.doesNotThrow(() => compileContract(`pragma edition "2026.2"; ${body(alg)}`, options));
});
