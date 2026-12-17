// CHECKDATAMULTISIG (0xfd) and CHECKDATAMULTISIGVERIFY (0xfe): the
// TypeScript VM and estimator against the shared vectors, views refusing
// them, and the 2026.5 builtins that emit them (checksig_with,
// checkmultisig_with, checkdatamultisig) with the encodings their artifacts
// name for a wallet.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { p256 } from '@noble/curves/p256';
import { compileContract } from '../dist/generic.js';
import { hex, unhex as unhexBytes } from '../dist/compiler.js';
import { schnorr } from '@noble/curves/secp256k1';
import { evaluateScript, setMlDsaVerifier, VMError, isAssignedOpcode, MLDSA_PROFILES } from '../dist/vm.js';
import { staticInvocationCu } from '../dist/vm-cost.js';
import { ViewError, evaluateViewScript, isViewOpcode } from '../dist/view-vm.js';
import { P03_OPCODES } from '../dist/opcodes.js';
import { createContractClient, estimateContractCallMaxFee, checkArgEncoding, ARG_ENCODING_LENGTHS } from '../dist/client.js';
import { galleryArtifacts, galleryCalls, P256_SECRETS } from './node-static-cost/gallery-calls.mjs';
import { referencePython } from './support.mjs';

const vectors = JSON.parse(readFileSync(new URL('../../lotus-v2-reference/vectors/data_multisig_vectors.json', import.meta.url), 'utf8'));
const ref = referencePython(['blake3']);
const VERIFY = `
import json, sys
from lotus_v2_reference.fips204 import ML_DSA
name, pk, msg, sig = json.load(sys.stdin)
print(json.dumps(ML_DSA(name).verify(bytes.fromhex(pk), bytes.fromhex(msg), bytes.fromhex(sig), b"")))
`;
const pythonVerifier = (name, pk, msg, sig) => {
  const run = spawnSync(ref.python, ['-c', VERIFY], {
    encoding: 'utf8', input: JSON.stringify([name, hex(pk), hex(msg), hex(sig)]),
    env: { ...process.env, PYTHONPATH: ref.reference }, maxBuffer: 1 << 26,
  });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
};
const unhex = (h) => (h === '' ? new Uint8Array(0) : unhexBytes(h));
const err = (fn) => { try { fn(); } catch (e) { return e; } return undefined; };
const options = (contract, bindings = {}) => ({ contract, bindings: { [contract]: bindings } });
const KEY = { 0: 32, 1: 33, 2: 32, 3: 33, 4: 1312, 5: 1952, 6: 2592 };

test('fd and fe are assigned in the compiler, the VM and the registry', () => {
  const registry = JSON.parse(readFileSync(new URL('../../../docs/lotus/tools/opcodes.json', import.meta.url)));
  assert.equal(registry.opcodes.find((x) => x.name === 'CHECKDATAMULTISIG').byte, 'fd');
  assert.equal(registry.opcodes.find((x) => x.name === 'CHECKDATAMULTISIGVERIFY').byte, 'fe');
  assert.equal(P03_OPCODES.CHECKDATAMULTISIG.byte, 0xfd);
  assert.equal(P03_OPCODES.CHECKDATAMULTISIGVERIFY.byte, 0xfe);
  assert.deepEqual(vectors.opcodes, { CHECKDATAMULTISIG: 'fd', CHECKDATAMULTISIGVERIFY: 'fe' });
  assert.equal(isAssignedOpcode(0xfd), true);
  assert.equal(isAssignedOpcode(0xfe), true);
});

test('every shared vector: the VM\'s outcome and the estimator\'s charge', () => {
  if (ref) setMlDsaVerifier(pythonVerifier);
  try {
    let run = 0;
    let skipped = 0;
    for (const row of vectors.rows) {
      const script = unhex(row.script_hex), args = row.args_hex.map(unhex);
      assert.equal(staticInvocationCu(script, args.map((a) => a.length), 1, 1), BigInt(row.static_cost), row.name);
      // Without the reference's ML-DSA, a row that reaches a lattice check is skipped.
      if (!ref && row.algorithm in MLDSA_PROFILES && row.outcome !== 'error') {
        skipped++;
        continue;
      }
      const e = err(() => {
        const result = evaluateScript(script, args, { inputCount: 1, outputCount: 1, maxInvocationCost: 10_000_000n });
        assert.equal(result.chargedCost, BigInt(row.static_cost), row.name);
      });
      if (row.succeeds) assert.equal(e, undefined, `${row.name}: ${e?.message}`);
      else assert.ok(e instanceof VMError, `${row.name}: ${e}`);
      run++;
    }
    const latticeRows = vectors.rows.filter((row) => row.algorithm in MLDSA_PROFILES && row.outcome !== 'error').length;
    assert.equal(skipped, ref ? 0 : latticeRows);
    assert.equal(run + skipped, vectors.rows.length);
    assert.ok(run > 0);
  } finally {
    setMlDsaVerifier(undefined);
  }
});

test('the VM checks counts, widths and the bitfield before any signature, in the node\'s order', () => {
  const lit = (x) => (x === 0 ? '00' : (0x4d + x).toString(16));
  const run = (script, args) => err(() => evaluateScript(unhex(script), args.map(unhex)))?.message;
  const msg = '11'.repeat(32), key = '02' + '22'.repeat(32), sig = '33'.repeat(64);
  assert.equal(run(lit(1) + lit(1) + lit(10) + 'fd', []), 'CHECKDATAMULTISIG algorithm');
  assert.equal(run(lit(2) + lit(1) + lit(1) + 'fd', []), 'CHECKDATAMULTISIG counts');
  assert.equal(run('00' + lit(1) + lit(1) + 'fd', []), 'CHECKDATAMULTISIG counts');
  assert.equal(run(lit(1) + lit(1) + lit(1) + 'fd', ['01', sig, '11', key]), 'CHECKDATAMULTISIG message width');
  assert.equal(run(lit(1) + lit(1) + lit(1) + 'fd', ['01', sig, msg, '22'.repeat(32)]), 'CHECKDATAMULTISIG key width');
  assert.equal(run(lit(1) + lit(1) + lit(1) + 'fd', ['0100', sig, msg, key]), 'CHECKDATAMULTISIG bitfield width');
  assert.equal(run(lit(1) + lit(1) + lit(1) + 'fd', ['02', sig, msg, key]), 'CHECKDATAMULTISIG bitfield range');
  assert.equal(run(lit(1) + lit(2) + lit(1) + 'fd', ['03', sig, msg, key, key]), 'CHECKDATAMULTISIG bitfield count');
  assert.equal(KEY[1], 33);
});

test('views refuse both opcodes by name', () => {
  for (const [op, name] of [[0xfd, 'CHECKDATAMULTISIG'], [0xfe, 'CHECKDATAMULTISIGVERIFY']]) {
    assert.equal(isViewOpcode(op), false);
    assert.throws(() => evaluateViewScript(Uint8Array.of(0x4e, 0x4e, 0x4e, op), []), (e) => e instanceof ViewError && e.message.includes(name));
  }
});

const KEYS3 = (n) => ({ k1: '02' + '11'.repeat(n - 1), k2: '03' + '22'.repeat(n - 1), k3: '02' + '33'.repeat(n - 1) });
const multisig = (scheme, keyBytes, sigBytes, optimizer = 'v2', extra = '') => compileContract(`pragma edition "2026.5"; pragma optimizer "${optimizer}";
contract M<k1: Bytes(${keyBytes}), k2: Bytes(${keyBytes}), k3: Bytes(${keyBytes})> {
  function spend(signers: Bytes(1), s1: Bytes(${sigBytes}), s2: Bytes(${sigBytes})) {
    require(checkmultisig_with(signers, s1, s2, k1, k2, k3, 2, ${scheme}));${extra}
  }
}`, options('M', KEYS3(keyBytes))).methods[0];

test('checkmultisig_with: BIP340 is CHECKMULTISIG, every other scheme CHECKDATAMULTISIG over sighash(0)', () => {
  const push = (k) => (k.length / 2).toString(16).padStart(2, '0') + k;
  const keys = (n) => Object.values(KEYS3(n)).map((k) => (n > 75 ? '4cfd' + (n & 0xff).toString(16).padStart(2, '0') + (n >> 8).toString(16).padStart(2, '0') + k : push(k))).join('');
  // BIP340: the same script as checkmultisig of the same keys.
  const xonly = Object.fromEntries(['k1', 'k2', 'k3'].map((k, i) => [k, hex(schnorr.getPublicKey(Uint8Array.from({ length: 32 }, (_, j) => (j === 31 ? i + 1 : 0))))]));
  const bip = compileContract(`pragma edition "2026.5"; pragma optimizer "v2";
contract M<k1: Bytes(32), k2: Bytes(32), k3: Bytes(32)> {
  function spend(signers: Bytes(1), s1: Bytes(64), s2: Bytes(64)) { require(checkmultisig_with(signers, s1, s2, k1, k2, k3, 2, 0)); }
}`, options('M', xonly)).methods[0];
  const plain = compileContract(`pragma edition "2026.2"; pragma optimizer "v2";
contract M<k1: PublicKey, k2: PublicKey, k3: PublicKey> {
  function spend(signers: Bytes(1), s1: Signature, s2: Signature) { require(checkmultisig(signers, s1, s2, k1, k2, k3)); }
}`, options('M', xonly)).methods[0];
  assert.ok(bip.scriptHex.includes('4f50c5'), bip.scriptHex);
  assert.equal(bip.scriptHex, plain.scriptHex);
  assert.deepEqual(bip.args.map((a) => a.encoding), [undefined, 'bip340-signature', 'bip340-signature']);
  for (const [scheme, n] of [[1, 33], [2, 32], [3, 33], [4, 1312], [5, 1952], [6, 2592]]) {
    const m = multisig(scheme, n, 64);
    assert.ok(m.scriptHex.includes('00c2' + keys(n) + '4f50' + (0x4d + scheme).toString(16) + 'fe'), `scheme ${scheme}`);
    assert.equal(m.staticResources.dynamicSignatureChecks, 2);
  }
  // A result used as a value keeps the plain form; v1 is frozen and keeps
  // CHECKDATAMULTISIG VERIFY.
  assert.ok(multisig(1, 33, 64, 'v1').scriptHex.includes('4f504efd65'));
  const value = compileContract(`pragma edition "2026.5"; pragma optimizer "v2";
contract V<k1: Bytes(33), k2: Bytes(33)> {
  function spend(signers: Bytes(1), s1: Bytes(64), x: Int) {
    ok = checkmultisig_with(signers, s1, k1, k2, 1, 1);
    require(ok || x == 7);
  }
}`, options('V', { k1: KEYS3(33).k1, k2: KEYS3(33).k2 })).methods[0];
  assert.ok(value.scriptHex.includes('4e4f4efd'), value.scriptHex);
});

test('checksig_with: BIP340 is CHECKSIG, every other scheme CHECKDATASIG over sighash(0)', () => {
  const one = (scheme, n) => compileContract(`pragma edition "2026.5"; pragma optimizer "v2";
contract S<k: Bytes(${n})> { function spend(s: Bytes(64)) { require(checksig_with(s, k, ${scheme})); } }`, options('S', { k: '02' + '11'.repeat(n - 1) })).methods[0];
  assert.ok(one(0, 32).scriptHex.endsWith('bc4e'), one(0, 32).scriptHex);
  assert.ok(one(2, 32).scriptHex.includes('00c2' + '2002' + '11'.repeat(31) + '4fc6'), one(2, 32).scriptHex);
  assert.deepEqual(one(1, 33).args, [{ name: 's', type: 'Bytes(64)', encoding: 'p256-signature', signs: { sighash: 0, key: 'k' } }]);
});

test('checkdatamultisig: an explicit 32-byte message, its encodings and no signs', () => {
  const art = compileContract(`pragma edition "2026.5"; pragma optimizer "v2";
contract D<k1: Bytes(32), k2: Bytes(32), k3: Bytes(32)> {
  function spend(signers: Bytes(1), s1: Bytes(64), s2: Bytes(64), m: Bytes32) {
    require(checkdatamultisig(signers, s1, s2, m, k1, k2, k3, 2, 2));
  }
}`, options('D', KEYS3(32)));
  const method = art.methods[0];
  assert.ok(method.scriptHex.includes('4f504ffe'), method.scriptHex);
  assert.deepEqual(method.args.map((a) => a.encoding ?? null), [null, 'ed25519-signature', 'ed25519-signature', null]);
  assert.equal(method.args.some((a) => a.signs), false);
  // Over sighash(1), a signature says what it signs.
  const tx = compileContract(`pragma edition "2026.5";
contract D<k1: Bytes(32), k2: Bytes(32)> {
  function spend(signers: Bytes(1), s1: Bytes(64)) { require(checkdatamultisig(signers, s1, bytes32(sighash(1)), k1, k2, 1, 2)); }
}`, options('D', { k1: KEYS3(32).k1, k2: KEYS3(32).k2 })).methods[0];
  assert.deepEqual(tx.args[1].signs, { sighash: 1, keys: ['k1', 'k2'], bitfield: 'signers', index: 0 });
});

test('the builtins reject what would not fix the charge or the counts', () => {
  const body = (call) => `pragma edition "2026.5";
contract C<k1: Bytes(33), k2: Bytes(33)> { function spend(b: Bytes(1), s: Bytes(64), a: Int) { require(${call}); } }`;
  const fails = (call, pattern) => assert.throws(() => compileContract(body(call), options('C', { k1: KEYS3(33).k1, k2: KEYS3(33).k2 })), pattern, call);
  fails('checkmultisig_with(b, s, k1, k2, 1, a)', /scheme must be a compile-time constant/);
  fails('checkmultisig_with(b, s, k1, k2, 1, 10)', /scheme must be a compile-time constant/);
  fails('checkmultisig_with(b, s, k1, k2, a, 1)', /m must be a compile-time constant/);
  fails('checkmultisig_with(b, s, k1, k2, 3, 1)', /m must be a compile-time constant/);
  fails('checkmultisig_with(b, s, k1, k2, 0, 1)', /m must be a compile-time constant/);
  // m > n with n >= 1 (two signatures, one key) is refused too.
  fails('checkmultisig_with(b, s, s, k1, 2, 1)', /m must be a compile-time constant/);
  fails('checkdatamultisig(b, s, s, s, k1, 2, 1)', /m must be a compile-time constant/);
  fails('checksig_with(s, k1)', /checksig_with expects/);
  fails('checkdatamultisig(b, s, k1, 1, 1)', /checkdatamultisig expects/);
  fails('checkmultisig_with(b, a, k1, k2, 1, 1)', /byte-string operands/);
});

test('a Signature argument is refused where it cannot be a BIP340 transaction signature', () => {
  const src = (call) => `pragma edition "2026.5";
contract C<k1: Bytes(33), k2: Bytes(32)> { function spend(b: Bytes(1), s: Signature) { require(${call}); } }`;
  const opts = options('C', { k1: KEYS3(33).k1, k2: KEYS3(32).k2 });
  for (const call of ['checksig_with(s, k1, 1)', 'checkmultisig_with(b, s, k1, 1, 1)', 'checkdatamultisig(b, s, bytes32(sighash(0)), k2, 1, 0)'])
    assert.throws(() => compileContract(src(call), opts), /takes signatures as Bytes, not Signature/, call);
  // Scheme 0 is CHECKSIG / CHECKMULTISIG, where a Signature belongs.
  compileContract(src('checksig_with(s, k2, 0)'), opts);
});

test('artifact encodings: per-scheme lengths, SEC1 prefixes and fail-closed names', () => {
  for (const [encoding, n] of [['bip340-public-key', 32], ['bip340-signature', 64], ['p256-public-key', 33], ['p256-signature', 64],
    ['ed25519-public-key', 32], ['ed25519-signature', 64], ['secp256k1-public-key', 33], ['secp256k1-ecdsa-signature', 64]]) {
    assert.equal(ARG_ENCODING_LENGTHS[encoding], n, encoding);
    assert.throws(() => checkArgEncoding(encoding, new Uint8Array(n - 1).fill(2), 'x'), new RegExp(`exactly ${n} bytes`));
  }
  checkArgEncoding('p256-public-key', unhex('03' + '00'.repeat(32)), 'k');
  assert.throws(() => checkArgEncoding('p256-public-key', unhex('04' + '00'.repeat(32)), 'k'), /SEC1 compressed/);
  assert.throws(() => checkArgEncoding('secp256k1-public-key', unhex('00'.repeat(33)), 'k'), /SEC1 compressed/);
  assert.throws(() => checkArgEncoding('p384-public-key', new Uint8Array(49), 'k'), /does not know/);
});

const gallery = galleryArtifacts();
const coinInput = { prevTxid: '11'.repeat(32), prevIndex: 0, value: 1_000_000n };
const ROOT = '22'.repeat(32);

test('the P-256 multisig wallet goes through createContractClient, and its signatures verify', () => {
  const art = gallery.p256Multisig;
  assert.deepEqual(art.methods[0].args, [
    { name: 'signers', type: 'Bytes(1)' },
    { name: 'sig1', type: 'Bytes(64)', encoding: 'p256-signature', signs: { sighash: 0, keys: ['k1', 'k2', 'k3'], bitfield: 'signers', index: 0 } },
    { name: 'sig2', type: 'Bytes(64)', encoding: 'p256-signature', signs: { sighash: 0, keys: ['k1', 'k2', 'k3'], bitfield: 'signers', index: 1 } },
  ]);
  const client = createContractClient(art);
  const call = (args, extra = {}) => client.call('spend', { input: coinInput, args, outputs: [{ payToRoot: ROOT, value: 990_000n }], ...extra });
  // A wallet that can sign P-256 fills both; one that cannot leaves them to the caller.
  const filled = call({ signers: '05', sig1: null, sig2: null }, { walletSignatureEncodings: ['p256-signature'] });
  assert.equal(filled.args.sig1, null);
  assert.throws(() => call({ signers: '05', sig1: null, sig2: null }), /cannot be null/);
  assert.throws(() => call({ signers: '05', sig1: '11'.repeat(63), sig2: '11'.repeat(64) }), /exactly 64 bytes/);
  // Signatures the caller made over the input's signing message verify in the VM.
  const msg = new Uint8Array(32).fill(0x5c);
  const sign = (i) => hex(p256.sign(msg, unhex(P256_SECRETS[i]), { lowS: true }).toCompactRawBytes());
  const intent = call({ signers: '05', sig1: sign(0), sig2: sign(2) });
  const method = art.methods[0];
  const signing = { selectedLeafHash: unhex(method.leaf), messages: { 0: msg }, invocationKind: 'spend', inputIndex: 0, outputCount: 1 };
  const order = method.args.map((a) => unhex(intent.args[a.name]));
  const result = evaluateScript(unhex(method.scriptHex), order, { signing, inputCount: 1, outputCount: 1 });
  assert.equal(result.success, true);
  assert.ok(intent.maxFeeAtoms >= client.estimateMaxFee('spend').baseFeeAtoms);
  // The keys out of order, or the wrong bitfield, fail the spend.
  assert.match(err(() => evaluateScript(unhex(method.scriptHex), [unhex('06'), unhex(sign(0)), unhex(sign(2))], { signing, inputCount: 1, outputCount: 1 }))?.message, /CHECKDATAMULTISIGVERIFY false/);
});

test('multisig spends: the estimate stays above the node charge', () => {
  const { vectors: charges } = JSON.parse(readFileSync(new URL('./fixtures/node-static-cost.json', import.meta.url), 'utf8'));
  const charge = (c) => charges.find(([s, z, i, o]) => s === c.scriptHex && z.join() === c.sizes.join() && i === c.inputs && o === c.outputs)?.[4];
  const calls = galleryCalls();
  for (const [name, call] of [['p256Multisig', calls[5]], ['mldsaMultisig', calls[6]]]) {
    const node = charge(call);
    assert.equal(typeof node, 'number', `${name}: no node charge in the fixture`);
    const estimate = estimateContractCallMaxFee(gallery[name], 'spend');
    assert.ok(estimate.scriptCu >= BigInt(node), `${name}: estimate ${estimate.scriptCu} below the node's ${node}`);
    assert.equal(staticInvocationCu(unhex(call.scriptHex), call.sizes, call.inputs, call.outputs), BigInt(node), name);
  }
});
