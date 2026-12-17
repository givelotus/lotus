// BIP 363 v0.2.0 SHRINCS as CHECKDATASIG's algorithms 7 (either kind), 8
// (stateful only) and 9 (stateless only), under the empty context: the
// shared vectors through the TypeScript verifier and both VM forms, script
// errors for malformed operands, the static charge against the reference
// model, the retired bytes fb and fc, the checkshrincs spelling, the client's
// framing check, and the two gallery wallets spent with signatures from a
// small balanced key built here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { sha256 } from '@noble/hashes/sha256';
import { compileContract } from '../dist/generic.js';
import { concat, hex, unhex } from '../dist/compiler.js';
import { P03_OPCODES } from '../dist/opcodes.js';
import { authenticatedContext, evaluateScript, evaluateTransaction, isAssignedOpcode, stateHash, successScan, VMError, vmNumber } from '../dist/vm.js';
import { isViewOpcode } from '../dist/view-vm.js';
import { shrincsCu, staticInvocationCu } from '../dist/vm-cost.js';
import { verifyShrincs } from '../dist/shrincs.js';
import { ARG_ENCODING_LENGTHS, checkArgEncoding, checkShrincsFraming, createContractClient, estimateContractCallMaxFee } from '../dist/client.js';
import { pythonWith, referencePython } from './support.mjs';

const vectors = JSON.parse(readFileSync(new URL('../../lotus-v2-reference/vectors/shrincs_vectors.json', import.meta.url), 'utf8'));
const ref = referencePython(['blake3']);
const gallery = (name) => readFileSync(new URL(`../examples/gallery/${name}`, import.meta.url), 'utf8');

const row = (v) => ({ sig: unhex(v.sig), msg: unhex(v.msg), ctx: unhex(v.ctx), key: unhex(v.pubkey), mode: v.mode });
/** CHECKDATASIG's operands: signature, message, key, algorithm 7 + mode. */
const operands = ({ sig, msg, key, mode }) => [sig, msg, key, typeof mode === 'number' ? vmNumber(BigInt(7 + mode)) : mode];

/** What CHECKDATASIG pushes and whether CHECKDATASIGVERIFY passes; throws on a script error. */
function verdicts(args) {
  evaluateScript(unhex('bd794e'), args); // the opcode itself does not fail
  let plain;
  try {
    evaluateScript(unhex('bd'), args);
    plain = true;
  } catch (e) {
    if (e.message !== 'unclean final stacks') throw e;
    evaluateScript(unhex('bd9c'), args);
    plain = false;
  }
  let passed = true;
  try {
    evaluateScript(unhex('c64e'), args);
  } catch (e) {
    assert.equal(e.message, 'CHECKDATASIGVERIFY false');
    passed = false;
  }
  return [plain, passed];
}

test('fb and fc are unassigned: no CHECKSHRINCS opcode', () => {
  assert.equal('CHECKSHRINCS' in P03_OPCODES, false);
  assert.equal('CHECKSHRINCSVERIFY' in P03_OPCODES, false);
  for (const op of [0xfb, 0xfc]) {
    assert.equal(isAssignedOpcode(op), false);
    assert.equal(successScan(Uint8Array.of(op)), true);
    assert.equal(isViewOpcode(op), false);
  }
  for (const op of [0xbd, 0xc6, 0xfd, 0xfe]) assert.equal(isAssignedOpcode(op), true);
});

test('shared vectors: the TypeScript verifier and both VM forms', () => {
  assert.equal(vectors.bip_commit, '0e04c857ad30c1fd26f7875e1981f64cf35f0c91');
  const kinds = new Set();
  for (const [group, expected] of [['valid', true], ['invalid', false]]) {
    for (const v of vectors[group]) {
      const r = row(v);
      assert.equal(verifyShrincs(r.msg, r.sig, r.ctx, r.key, r.mode), expected, `${v.name} verifier`);
      if (r.msg.length !== 32) {
        // CHECKDATASIG signs 32-byte messages only.
        for (const script of ['bd', 'c64e']) assert.throws(() => evaluateScript(unhex(script), operands(r)), /CHECKDATASIG message width/, v.name);
        continue;
      }
      // The VM verifies under the empty context.
      const want = verifyShrincs(r.msg, r.sig, new Uint8Array(0), r.key, r.mode);
      if (r.ctx.length === 0) assert.equal(want, expected, v.name);
      assert.deepEqual(verdicts(operands(r)), [want, want], `${v.name} vm`);
      if (want) kinds.add(r.sig[0] === 0xff ? 'stateless' : 'stateful');
    }
  }
  assert.deepEqual([...kinds].sort(), ['stateful', 'stateless']);
});

test('the algorithm restricts the path: 8 stateful only, 9 stateless only', () => {
  for (const v of vectors.valid) {
    const r = row(v), stateless = r.sig[0] === 0xff;
    assert.equal(verifyShrincs(r.msg, r.sig, r.ctx, r.key, 0), true, v.name);
    assert.equal(verifyShrincs(r.msg, r.sig, r.ctx, r.key, 1), !stateless, v.name);
    assert.equal(verifyShrincs(r.msg, r.sig, r.ctx, r.key, 2), stateless, v.name);
    if (r.msg.length !== 32 || r.ctx.length) continue;
    for (const [mode, ok] of [[0, true], [1, !stateless], [2, stateless]]) {
      assert.deepEqual(verdicts(operands({ ...r, mode })), [ok, ok], `${v.name} algorithm ${7 + mode}`);
    }
  }
});

test('a malformed algorithm, message or key is a script error; a bad signature is false', () => {
  const r = row(vectors.valid[0]);
  const bad = {
    'algorithm -1': [{ ...r, mode: Uint8Array.of(0x81) }, /numeric operand is not N/],
    'algorithm 10': [{ ...r, mode: 3 }, /CHECKDATASIG algorithm/],
    'message 0': [{ ...r, msg: new Uint8Array(0) }, /CHECKDATASIG message width/],
    'message 33': [{ ...r, msg: new Uint8Array(33) }, /CHECKDATASIG message width/],
    'key 47': [{ ...r, key: r.key.subarray(0, 47) }, /CHECKDATASIG SHRINCS key encoding/],
    'key 49': [{ ...r, key: concat(r.key, Uint8Array.of(0)) }, /CHECKDATASIG SHRINCS key encoding/],
    'key 32': [{ ...r, key: new Uint8Array(32) }, /CHECKDATASIG SHRINCS key encoding/],
  };
  for (const [name, [args, pattern]] of Object.entries(bad)) {
    for (const script of ['bd', 'c64e']) {
      assert.throws(() => evaluateScript(unhex(script), operands(args)), (e) => e instanceof VMError && pattern.test(e.message), `${name} ${script}`);
    }
  }
  for (const sig of [new Uint8Array(0), Uint8Array.of(0), new Uint8Array(548).fill(0xff), new Uint8Array(8192), r.sig.subarray(0, r.sig.length - 1)]) {
    for (const mode of [0, 1, 2]) assert.deepEqual(verdicts(operands({ ...r, sig, mode })), [false, false], `signature of ${sig.length} bytes, algorithm ${7 + mode}`);
  }
});

test('static charge: one formula for both forms, a constant algorithm read just before the opcode', () => {
  const cases = [...vectors.valid, ...vectors.invalid].flatMap((v) => [7, 8, 9].map((alg) => [v.sig.length / 2, alg]));
  cases.push([5777, 8], [8192, 7], [0, 7], [531, 9], [532, 7], [548, 9], [4615, 9], [8192, 8]);
  const rows = [];
  for (const [L, alg] of cases) {
    const sizes = [L, 32, 48], lit = shrincsCu(alg, L), literal = (0x4d + alg).toString(16);
    const charges = [[literal + 'bd', sizes, 2n + 2n + lit], [literal + 'c64e', sizes, 3n + 2n + lit + 2n]];
    for (const [script, z, expected] of charges) {
      assert.equal(staticInvocationCu(unhex(script), z, 1, 1), expected, `${script} ${z}`);
      rows.push([script, z, Number(expected)]);
    }
    // An algorithm from the witness is not read: CHECKDATASIG's fallback.
    rows.push(['bd', [...sizes, 16], Number(staticInvocationCu(unhex('bd'), [...sizes, 16], 1, 1))]);
  }
  assert.equal(staticInvocationCu(unhex('bd'), [5777, 32, 48, 16], 1, 1), 1n + 49_400n);
  assert.equal(shrincsCu(7, 5777), 8001n);
  assert.equal(shrincsCu(9, 5777), 8001n);
  assert.equal(shrincsCu(8, 5777), 801n + 2n * 255n);
  assert.equal(shrincsCu(9, 548), 803n);
  assert.equal(shrincsCu(7, 0), 801n);
  // Every SHRINCS price is below the Ed25519 fallback a nonconstant algorithm pays.
  assert.ok(shrincsCu(7, 8192) < 41_000n);
  // The reference model's size pass gives the same charge.
  if (ref) {
    const run = spawnSync(ref.python, ['-c', `
import json, sys
from lotus_v2_reference.approved_cost import approved_vm_profile
from lotus_v2_reference.vm import decode
from lotus_v2_reference.vm_cost import static_size_cost
vm = approved_vm_profile()
out = []
for script, sizes, _ in json.load(sys.stdin):
    s = bytes.fromhex(script)
    out.append(len(s) + static_size_cost(decode(s, vm), vm, initial_sizes=tuple(sizes), script_length=len(s), input_count=1, output_count=1).cost)
print(json.dumps(out))
`], { encoding: 'utf8', input: JSON.stringify(rows), env: { ...process.env, PYTHONPATH: ref.reference }, maxBuffer: 1 << 26 });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout), rows.map((r) => r[2]));
  }
  // And the Python estimator.
  const python = pythonWith();
  if (python) {
    const run = spawnSync(python, ['-c', `
import json, sys
sys.path.insert(0, ${JSON.stringify(new URL('../python', import.meta.url).pathname)})
from lotus_v2_vm_cost import static_invocation_cu
print(json.dumps([static_invocation_cu(bytes.fromhex(s), z, 1, 1) for s, z, _ in json.load(sys.stdin)]))`], { encoding: 'utf8', input: JSON.stringify(rows) });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout), rows.map((r) => r[2]));
  }
});

test('SHRINCS through the scheme builtins: checksig_with, checkdatasig and checkdatamultisig', () => {
  const options = { contract: 'C', bindings: { C: { k: '11'.repeat(48), j: '22'.repeat(48) } } };
  const compile = (call, edition = '2026.5') => compileContract(`pragma edition "${edition}"; pragma optimizer "v2";
contract C<k: Bytes(48), j: Bytes(48)> { function f(b: Bytes(1), s: Bytes(5777), t: Bytes(5777), m: Bytes32) { require(${call}); } }`, options).methods[0];
  for (const scheme of [7, 8, 9]) {
    const lit = (0x4d + scheme).toString(16);
    // 0 SIGHASH <k> N(scheme) CHECKDATASIGVERIFY: the algorithm just before the opcode.
    const one = compile(`checksig_with(s, k, ${scheme})`);
    assert.ok(one.scriptHex.includes(`00c230${'11'.repeat(48)}${lit}c6`), one.scriptHex);
    assert.equal(one.args[1].encoding, 'shrincs-signature');
    // Only algorithm 7 lets a wallet choose the kind it signs with.
    assert.deepEqual(one.args[1].signs, scheme === 7 ? { sighash: 0, key: 'k' } : undefined);
    const data = compile(`checkdatasig(s, m, k, ${scheme})`);
    assert.ok(data.scriptHex.endsWith(`${lit}c6794e`) || data.scriptHex.includes(`${lit}c6`), data.scriptHex);
    assert.equal(data.args[1].encoding, 'shrincs-signature');
    assert.equal(data.args[1].signs, undefined); // the message is not a sighash
    const multi = compile(`checkdatamultisig(b, s, t, m, k, j, 2, ${scheme})`);
    assert.ok(multi.scriptHex.includes(`4f4f${lit}fe`), multi.scriptHex);
    assert.deepEqual(multi.args.slice(1, 3).map((a) => a.encoding), ['shrincs-signature', 'shrincs-signature']);
  }
  assert.throws(() => compile('checkdatasig(s, m, k, 7)', '2026.4'), /checkdatasig algorithms 7 to 9 \(SHRINCS\) require compiler edition "2026.5"/);
  assert.throws(() => compile('checksig_with(s, k, 10)'), /scheme must be a compile-time constant/);
});

test('checkshrincs is checkdatasig with algorithm 7 + mode under the empty context', () => {
  const body = 'contract C<k: Bytes(48)> { function f(s: Bytes(5777), m: Bytes32) { require(checkshrincs(s, m, "", k, 1)); } }';
  const options = { contract: 'C', bindings: { C: { k: '11'.repeat(48) } } };
  assert.throws(() => compileContract(`pragma edition "2026.4"; ${body}`, options), /checkshrincs requires compiler edition "2026.5"/);
  const art = compileContract(`pragma edition "2026.5"; pragma optimizer "v2"; ${body}`, options);
  // ... <key> N(8) CHECKDATASIGVERIFY: the algorithm is the instruction just before.
  assert.ok(art.methods[0].scriptHex.includes('55c6'), art.methods[0].scriptHex);
  assert.ok(!/fb|fc/.test(art.methods[0].scriptHex.replace('11'.repeat(48), '')), art.methods[0].scriptHex);
  const same = compileContract(`pragma edition "2026.5"; pragma optimizer "v2"; contract C<k: Bytes(48)> { function f(s: Bytes(5777), m: Bytes32) { require(checkdatasig(s, m, k, 8)); } }`, options);
  assert.equal(art.methods[0].scriptHex, same.methods[0].scriptHex);
  assert.equal(art.methods[0].args[0].encoding, 'shrincs-signature');
  assert.equal(art.methods[0].args[0].signs, undefined); // the message is not a sighash
  const fails = (call, pattern) => assert.throws(() => compileContract(`pragma edition "2026.5"; contract C<k: Bytes(48)> { function f(s: Bytes(64), n: Int) { require(${call}); } }`, options), pattern, call);
  fails('checkshrincs(s, s, s, s)', /checkshrincs expects signature, message, context, key, mode/);
  fails('checkshrincs(s, s, "", n, 0)', /checkshrincs expects bytes/);
  // Only the empty context: SHRINCS checks run under it.
  fails('checkshrincs(s, s, "lotus", k, 0)', /checkshrincs takes only the empty context/);
  fails('checkshrincs(s, s, s, k, 0)', /checkshrincs takes only the empty context/);
  fails('checkshrincs(s, s, "", k, 3)', /checkshrincs mode must be a compile-time constant/);
  fails('checkshrincs(s, s, "", k, n)', /checkshrincs mode must be a compile-time constant/);
  // A wallet may fill the signature only for sighash(N) and mode 0.
  const signs = (mode) => compileContract(`pragma edition "2026.5"; contract C<k: Bytes(48)> { function f(s: Bytes(5777)) { require(checkshrincs(s, bytes32(sighash(0)), "", k, ${mode})); } }`, options).methods[0].args[0].signs;
  assert.deepEqual(signs(0), { sighash: 0, key: 'k' });
  assert.equal(signs(1), undefined);
  assert.equal(signs(2), undefined);
  // A key that is a method argument carries its encoding.
  const keyArg = compileContract('pragma edition "2026.5"; contract C { function f(s: Bytes(5777), k: Bytes(48)) { require(checkshrincs(s, bytes32(sighash(0)), "", k, 0)); } }', { contract: 'C', bindings: { C: {} } });
  assert.deepEqual(keyArg.methods[0].args.map((a) => a.encoding), ['shrincs-signature', 'shrincs-public-key']);
  assert.deepEqual(keyArg.methods[0].args[0].signs, { sighash: 0 });
});

test('client: SHRINCS framing as BIP 363 checks it, priced at 5,777 bytes', () => {
  assert.equal(ARG_ENCODING_LENGTHS['shrincs-public-key'], 48);
  assert.equal(ARG_ENCODING_LENGTHS['shrincs-signature'], undefined);
  for (const v of vectors.valid) checkArgEncoding('shrincs-signature', unhex(v.sig), v.name);
  const valid = unhex(vectors.valid.find((v) => v.kind === 'stateful').sig);
  for (const [sig, pattern] of [
    [new Uint8Array(0), /empty/], [new Uint8Array(5776).fill(0xff), /exactly 5777/], [valid.subarray(1), /must be exactly/],
    [concat(valid, Uint8Array.of(0)), /must be exactly/], [new Uint8Array(4616), /must be exactly/],
  ]) assert.throws(() => checkShrincsFraming(sig, 'sig'), pattern);
  // Depth 4 (indicator 251): one index byte, which must be below 16.
  const depth4 = new Uint8Array(1 + 16 + 1 + 2 + 512 + 64);
  depth4[0] = 251; depth4[17] = 15;
  checkShrincsFraming(depth4, 'sig');
  depth4[17] = 16;
  assert.throws(() => checkShrincsFraming(depth4, 'sig'), /leaf index 16, not below 2\^4/);
  // Depth 40: a 4-byte index, any value.
  const depth40 = new Uint8Array(1 + 16 + 4 + 2 + 512 + 640).fill(0xfe);
  depth40[0] = 215;
  checkShrincsFraming(depth40, 'sig');
  assert.throws(() => checkArgEncoding('shrincs-public-key', new Uint8Array(47), 'k'), /exactly 48 bytes/);

  const art = compileContract(gallery('shrincs-wallet.lotus'), { contract: 'ShrincsWallet', bindings: { ShrincsWallet: { owner: '11'.repeat(48) } } });
  assert.deepEqual(art.methods[0].args, [{ name: 'signature', type: 'Bytes(5777)', encoding: 'shrincs-signature', signs: { sighash: 0, key: 'owner' } }]);
  const client = createContractClient(art);
  const input = { prevTxid: '00'.repeat(32), prevIndex: 0, value: 1_000_000n };
  const call = (signature, extra = {}) => client.call('spend', { input, args: { signature }, outputs: [{ payToRoot: '22'.repeat(32), value: 1n }], ...extra });
  assert.throws(() => call(hex(valid.subarray(1))), /must be exactly/);
  assert.throws(() => call(null), /list "shrincs-signature" in walletSignatureEncodings/);
  assert.equal(call(null, { walletSignatureEncodings: ['shrincs-signature'] }).args.signature, null);
  assert.equal(call(hex(valid)).args.signature, hex(valid));
  const script = unhex(art.methods[0].scriptHex);
  assert.equal(estimateContractCallMaxFee(art, 'spend').scriptCu, staticInvocationCu(script, [5777], 1, 1));
});

// ---------------------------------------------------------------------------
// A small balanced FXMSS key (BIP 363 BXMSS), signed here for the gallery.
// ---------------------------------------------------------------------------
const be = (v, n) => { let x = BigInt(v); const b = new Uint8Array(n); for (let i = n - 1; i >= 0; i--) { b[i] = Number(x & 0xffn); x >>= 8n; } return b; };
const adrs = (height, index, type, w1 = 0, w2 = 0, w3 = 0) => concat(Uint8Array.of(height), be(index, 8), Uint8Array.of(type), be(w1, 4), be(w2, 4), be(w3, 4));
const tweak = (seed, a, m) => sha256(concat(seed, new Uint8Array(48), a, m)).subarray(0, 16);
const nibbles = (b) => [...b].flatMap((x) => [x >> 4, x & 15]);

function balancedKey(depth) {
  const skSeed = sha256(Uint8Array.of(0x5e)).subarray(0, 16), pkSeed = sha256(Uint8Array.of(0x5f)).subarray(0, 16);
  const slRoot = sha256(Uint8Array.of(0x60)).subarray(0, 16);
  const height = 255 - depth;
  const secret = (index, i) => tweak(pkSeed, adrs(height, index, 21, (1 << 24) | (depth << 16), i), skSeed);
  const chain = (index, i, node, from, to) => { for (let j = from; j < to; j++) node = tweak(pkSeed, adrs(height, index, 16, 0, i, j), node); return node; };
  const leaf = (index) => tweak(pkSeed, adrs(height, index, 17), concat(...Array.from({ length: 32 }, (_, i) => chain(index, i, secret(index, i), 0, 15))));
  const levels = [Array.from({ length: 2 ** depth }, (_, i) => leaf(i))];
  for (let l = 1; l <= depth; l++) {
    const prev = levels[l - 1];
    levels.push(Array.from({ length: prev.length / 2 }, (_, i) => tweak(pkSeed, adrs(height + l, i, 18), concat(prev[2 * i], prev[2 * i + 1]))));
  }
  const sfRoot = levels[depth][0];
  const sign = (index, msg) => {
    const r = sha256(concat(skSeed, msg, be(index, 4))).subarray(0, 16);
    const tag = concat(Uint8Array.of(height), be(index, 8));
    const bound = concat(Uint8Array.of(0, 0), slRoot, msg);
    const digest = sha256(concat(r, pkSeed, sha256(concat(r, pkSeed, sfRoot, tag, bound)), tag));
    let counter = 0, digits;
    for (;; counter++) {
      digits = nibbles(sha256(concat(pkSeed, new Uint8Array(48), tag, Uint8Array.of(22), digest, new Uint8Array(8), be(counter, 2))).subarray(0, 16));
      if (digits.reduce((a, b) => a + b, 0) === 240) break;
    }
    const chains = concat(...digits.map((d, i) => chain(index, i, secret(index, i), 0, d)));
    const auth = concat(...Array.from({ length: depth }, (_, l) => levels[l][(index >> l) ^ 1]));
    return concat(Uint8Array.of(height), r, be(index, Math.ceil(depth / 8)), be(counter, 2), chains, auth);
  };
  return { key: concat(pkSeed, slRoot, sfRoot), sign };
}

const CHAIN_ID = sha256(Uint8Array.of(0x42));
const BOB = sha256(Uint8Array.of(0xbb));
function spend(art, name, outputs, inputValue, stateRoot) {
  const method = art.methods.find((m) => m.name === name);
  const script = unhex(method.scriptHex);
  const coin = { flags: stateRoot ? 4 : 0, value: inputValue, branches: [unhex(art.policy.root)], paths: [[0]], ...(stateRoot ? { stateRoot } : {}) };
  const tx = (args) => ({
    lock: 0n,
    inputs: [{ flags: 1, prevTxid: sha256(Uint8Array.of(1)), prevIndex: 0, sequence: 0xffffffff, pathIndex: 0, witnesses: [{ script, siblings: method.proof.map((h) => unhex(h)), arguments: args }] }],
    outputs,
  });
  const msg = authenticatedContext(tx([]), CHAIN_ID, [coin], 0, 0, script, 'spend').signing.messages[0];
  return { script, msg, run: (args) => evaluateTransaction(tx(args), CHAIN_ID, [coin]) };
}

test('gallery: the SHRINCS wallet and the indexed wallet spend with real signatures', () => {
  const depth = 9;
  const { key, sign } = balancedKey(depth);
  const sv = vectors.valid.find((v) => v.kind === 'stateless');

  const wallet = compileContract(gallery('shrincs-wallet.lotus'), { contract: 'ShrincsWallet', bindings: { ShrincsWallet: { owner: hex(key) } } });
  // DUP 0 SIGHASH <key> 7 CHECKDATASIGVERIFY DROP 1
  assert.match(wallet.methods[0].scriptHex, new RegExp(`^7a00c230${hex(key)}54c6794e$`));
  const pay = spend(wallet, 'spend', [{ flags: 0, value: 99_000n, branches: [BOB], paths: [[0]] }], 100_000n);
  const sig = sign(5, pay.msg);
  assert.equal(sig.length, 533 + 16 * depth);
  pay.run([sig]);
  const bad = sig.slice(); bad[40] ^= 1;
  assert.throws(() => pay.run([bad]));
  // A stateless signature over another message does not verify here.
  assert.throws(() => pay.run([unhex(sv.sig)]));

  const indexed = compileContract(gallery('shrincs-indexed-wallet.lotus'), { contract: 'ShrincsIndexedWallet', bindings: { ShrincsIndexedWallet: { owner: hex(key), depth: BigInt(depth) } } });
  const root = unhex(indexed.policy.root);
  const outputs = (index, change = 80_000n) => [
    { flags: 4, value: change, branches: [root], paths: [[0]], stateRoot: stateHash([vmNumber(BigInt(index))]) },
    { flags: 0, value: 19_000n, branches: [BOB], paths: [[0]] },
  ];
  const state = (next) => stateHash([vmNumber(BigInt(next))]);
  // next = 3; the signature's index 3 (or later); the change carries index + 1.
  const at3 = spend(indexed, 'spend', outputs(4), 100_000n, state(3));
  at3.run([vmNumber(3n), sign(3, at3.msg), vmNumber(80_000n)]);
  const at7 = spend(indexed, 'spend', outputs(8), 100_000n, state(3));
  at7.run([vmNumber(3n), sign(7, at7.msg), vmNumber(80_000n)]);
  // An index below the coin's next, or a successor that does not advance, fails.
  const at2 = spend(indexed, 'spend', outputs(3), 100_000n, state(3));
  assert.throws(() => at2.run([vmNumber(3n), sign(2, at2.msg), vmNumber(80_000n)]));
  const stale = spend(indexed, 'spend', outputs(3), 100_000n, state(3));
  assert.throws(() => stale.run([vmNumber(3n), sign(3, stale.msg), vmNumber(80_000n)]));
  // A claimed next that is not the coin's state fails.
  const lie = spend(indexed, 'spend', outputs(3), 100_000n, state(3));
  assert.throws(() => lie.run([vmNumber(2n), sign(2, lie.msg), vmNumber(80_000n)]));
  // The stateless path needs no state; a stateful signature is refused there.
  const rec = spend(indexed, 'recover', [{ flags: 0, value: 99_000n, branches: [BOB], paths: [[0]] }], 100_000n, state(3));
  assert.throws(() => rec.run([sign(4, rec.msg)]));
});
