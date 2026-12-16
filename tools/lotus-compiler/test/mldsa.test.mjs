// CHECKDATASIG profiles 4 (ML-DSA-44) and 5 (ML-DSA-65): the TypeScript VM's
// size rules and prices, ML-DSA verification delegated to the Python
// reference model's pinned fips204.py, views refusing it, and the ML-DSA
// wallet of the gallery.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { compileContract } from '../dist/generic.js';
import { hex, unhex } from '../dist/compiler.js';
import { evaluateScript, setMlDsaVerifier, UnsupportedFeature, VMError, vmNumber, MLDSA_PROFILES } from '../dist/vm.js';
import { staticInvocationCu } from '../dist/vm-cost.js';
import { referencePython } from './support.mjs';

const vectors = JSON.parse(readFileSync(new URL('../../lotus-v2-reference/vectors/mldsa/reference_sign.json', import.meta.url), 'utf8')).tests;
const ref = referencePython(['blake3']);

/** Runs Python with the reference package; `code` reads JSON on stdin and prints JSON. */
function python(code, input) {
  const run = spawnSync(ref.python, ['-c', code], {
    encoding: 'utf8', input: JSON.stringify(input), env: { ...process.env, PYTHONPATH: ref.reference },
    maxBuffer: 1 << 26,
  });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}
const KEYS = `
import json, sys
from lotus_v2_reference.fips204 import ML_DSA
out = []
for name, xi in json.load(sys.stdin):
    pk, sk = ML_DSA(name).keygen_internal(bytes.fromhex(xi))
    out.append(pk.hex())
print(json.dumps(out))
`;
const VERIFY = `
import json, sys
from lotus_v2_reference.fips204 import ML_DSA
name, pk, msg, sig = json.load(sys.stdin)
print(json.dumps(ML_DSA(name).verify(bytes.fromhex(pk), bytes.fromhex(msg), bytes.fromhex(sig), b"")))
`;
const pythonVerifier = (name, pk, msg, sig) => python(VERIFY, [name, hex(pk), hex(msg), hex(sig)]);

/** CHECKDATASIG's result: true if `bd` succeeds, false if `bd NOT` does. */
const plain = (sig, msg, key, alg) => {
  const args = [sig, msg, key, vmNumber(BigInt(alg))];
  try {
    evaluateScript(unhex('bd'), args);
    return true;
  } catch (e) {
    if (e.message !== 'unclean final stacks') throw e;
  }
  evaluateScript(unhex('bd9c'), args);
  return false;
};
const verifyForm = (sig, msg, key, alg) => evaluateScript(unhex('c64e'), [sig, msg, key, vmNumber(BigInt(alg))]);
const err = (fn) => { try { fn(); } catch (e) { return e; } return undefined; };

test('profiles 4 and 5: key sizes are script errors, other signature sizes are false', () => {
  assert.deepEqual(MLDSA_PROFILES, {
    4: { name: 'ML-DSA-44', keyBytes: 1312, signatureBytes: 2420 },
    5: { name: 'ML-DSA-65', keyBytes: 1952, signatureBytes: 3309 },
  });
  setMlDsaVerifier(undefined);
  const msg = new Uint8Array(32);
  for (const [alg, { keyBytes, signatureBytes }] of [[4, MLDSA_PROFILES[4]], [5, MLDSA_PROFILES[5]]]) {
    const key = new Uint8Array(keyBytes);
    for (const bad of [new Uint8Array(keyBytes - 1), new Uint8Array(keyBytes + 1), new Uint8Array(32)]) {
      for (const sig of [new Uint8Array(0), new Uint8Array(signatureBytes)]) {
        for (const run of [plain, verifyForm]) {
          const e = err(() => run(sig, msg, bad, alg));
          assert.ok(e instanceof VMError && e.message === 'CHECKDATASIG ML-DSA key encoding', String(e));
        }
      }
    }
    for (const sig of [new Uint8Array(0), new Uint8Array(64), new Uint8Array(signatureBytes - 1), new Uint8Array(signatureBytes + 1)]) {
      assert.equal((plain(sig, msg, key, alg)), false);
      assert.equal(err(() => verifyForm(sig, msg, key, alg))?.message, 'CHECKDATASIGVERIFY false');
    }
    // A right-sized signature needs a verifier: this VM has no lattice code.
    const e = err(() => plain(new Uint8Array(signatureBytes), msg, key, alg));
    assert.match(String(e?.message), /^CHECKDATASIG ML-DSA-\d\d verification needs an installed verifier/);
    assert.ok(e instanceof UnsupportedFeature, 'reported as unsupported, not as a failed script');
  }
  assert.equal(err(() => plain(new Uint8Array(0), msg, new Uint8Array(32), 6))?.message, 'CHECKDATASIG algorithm');
});

test('prices: 650 and 1,150 in both forms; a nonconstant selector pays Ed25519', () => {
  // The same script under selector 4 or 5 and under selector 0 (BIP340,
  // 210 in both forms) differs by the price alone.
  const key = (n) => '4cfd' + n.toString(16).padStart(4, '0').replace(/(..)(..)/, '$2$1') + '00'.repeat(n);
  for (const [sel, n, price] of [['51', 1312, 650n], ['52', 1952, 1150n]]) {
    for (const op of ['bd', 'c6']) {
      const cu = (s) => staticInvocationCu(unhex('4c00' + '4c00' + key(n) + s + op), [], 0, 0);
      assert.equal(cu(sel) - cu('00'), price - 210n);
    }
  }
  // 7a (DUP) leaves the selector unproven: each form pays Ed25519, its
  // dearest profile, 49,400 and 41,000.
  const dup = (op) => staticInvocationCu(unhex('7a' + op), [16, 32, 32, 16], 0, 0);
  assert.equal(dup('bd') - dup('c6'), 49_400n - 41_000n);
  assert.ok(dup('bd') > 49_400n && dup('bd') < 49_400n + 16n);
});

test('ML-DSA verification delegated to the Python reference', { skip: !ref && 'reference Python unavailable' }, () => {
  const keys = python(KEYS, vectors.map(v => [v.parameterSet, v.xi]));
  setMlDsaVerifier(pythonVerifier);
  try {
    vectors.forEach((v, i) => {
      const alg = v.parameterSet === 'ML-DSA-44' ? 4 : 5;
      const key = unhex(keys[i]), msg = unhex(v.message), sig = unhex(v.signature);
      assert.equal((plain(sig, msg, key, alg)), true);
      assert.equal(verifyForm(sig, msg, key, alg).success, true);
      const other = msg.slice(); other[0] ^= 1;
      assert.equal((plain(sig, other, key, alg)), false);
      assert.equal(err(() => verifyForm(sig, other, key, alg))?.message, 'CHECKDATASIGVERIFY false');
    });
  } finally {
    setMlDsaVerifier(undefined);
  }
});

test('a view cannot verify an ML-DSA signature', () => {
  const src = (alg, n) => `pragma edition "2026.5"; contract C<pk: Bytes(${n})> {
    function spend(x: Int) { require(x > 0); }
    view v(s: Bytes(64), m: Bytes32): Bool { return checkdatasig(s, m, pk, ${alg}); }
  }`;
  for (const [alg, n] of [[4, 1312], [5, 1952]]) {
    const e = err(() => compileContract(src(alg, n), { contract: 'C', bindings: { C: { pk: '00'.repeat(n) } } }));
    const d = e?.diagnostics?.[0];
    assert.equal(d?.code, 'E0427');
    assert.match(d.message, /cannot use CHECKDATASIG: a view reads only its arguments .* never .* a signature/);
  }
});

test('gallery: the ML-DSA wallet', () => {
  const source = readFileSync(new URL('../examples/gallery/mldsa-wallet.lotus', import.meta.url), 'utf8');
  const owner = '11'.repeat(1312);
  const artifact = compileContract(source, { contract: 'MlDsaWallet', bindings: { MlDsaWallet: { owner } } });
  const [method] = artifact.methods;
  // DUP 0 SIGHASH <key> N(4) CHECKDATASIGVERIFY DROP 1
  assert.equal(method.scriptHex, '7a00c24cfd2005' + owner + '51c6794e');
  const script = unhex(method.scriptHex);
  const signatureBytes = 2420;
  const cu = staticInvocationCu(script, [signatureBytes], 1, 1);
  // The script bytes; DUP 6 and DROP 4 (the 2,420-byte signature is their
  // operand); 2 for each constant; 3 for the key's push; 5 for SIGHASH; the
  // price.
  assert.equal(script.length, 1323);
  assert.equal(cu, 1323n + 6n + 4n + 3n * 2n + 3n + 5n + 650n);
  if (ref) {
    const pythonCu = python(`
import json, sys
from lotus_v2_reference.approved_cost import approved_vm_profile
from lotus_v2_reference.vm import decode
from lotus_v2_reference.vm_cost import static_size_cost
script, sig = json.load(sys.stdin)
vm = approved_vm_profile(max_script_bytes=10_000)
s = bytes.fromhex(script)
print(json.dumps(len(s) + static_size_cost(decode(s, vm), vm, initial_sizes=(sig,), script_length=len(s), input_count=1, output_count=1).cost))
`, [method.scriptHex, signatureBytes]);
    assert.equal(BigInt(pythonCu), cu);
  }
});
