// CHECKSHRINCS (0xfb) and CHECKSHRINCSVERIFY (0xfc), BIP 363 v0.2.0: the
// shared vectors through the TypeScript verifier and both VM forms, script
// errors for malformed operands, the static charge against the reference
// model, edition gating, the client's framing check, and the two gallery
// wallets spent with signatures from a small balanced key built here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { sha256 } from '@noble/hashes/sha256';
import { compileContract } from '../dist/generic.js';
import { concat, hex, unhex } from '../dist/compiler.js';
import { P03_OPCODES } from '../dist/opcodes.js';
import { authenticatedContext, evaluateScript, evaluateTransaction, isAssignedOpcode, stateHash, successScan, VMError, vmNumber } from '../dist/vm.js';
import { evaluateViewScript, isViewOpcode } from '../dist/view-vm.js';
import { shrincsCu, staticInvocationCu } from '../dist/vm-cost.js';
import { SHRINCS_SL_SIG_SIZE, verifyShrincs } from '../dist/shrincs.js';
import { ARG_ENCODING_LENGTHS, checkArgEncoding, checkShrincsFraming, createContractClient, estimateContractCallMaxFee } from '../dist/client.js';
import { pythonWith, referencePython } from './support.mjs';

const vectors = JSON.parse(readFileSync(new URL('../../lotus-v2-reference/vectors/shrincs_vectors.json', import.meta.url), 'utf8'));
const ref = referencePython(['blake3']);
const gallery = (name) => readFileSync(new URL(`../examples/gallery/${name}`, import.meta.url), 'utf8');

const row = (v) => ({ sig: unhex(v.sig), msg: unhex(v.msg), ctx: unhex(v.ctx), key: unhex(v.pubkey), mode: v.mode });
const operands = ({ sig, msg, ctx, key, mode }) => [sig, msg, ctx, key, typeof mode === 'number' ? vmNumber(BigInt(mode)) : mode];

/** What CHECKSHRINCS pushes and whether CHECKSHRINCSVERIFY passes; throws on a script error. */
function verdicts(args) {
  evaluateScript(unhex('fb794e'), args); // the opcode itself does not fail
  let plain;
  try {
    evaluateScript(unhex('fb'), args);
    plain = true;
  } catch (e) {
    if (e.message !== 'unclean final stacks') throw e;
    evaluateScript(unhex('fb9c'), args);
    plain = false;
  }
  let passed = true;
  try {
    evaluateScript(unhex('fc4e'), args);
  } catch (e) {
    assert.equal(e.message, 'CHECKSHRINCSVERIFY false');
    passed = false;
  }
  return [plain, passed];
}

test('CHECKSHRINCS (fb) and CHECKSHRINCSVERIFY (fc) are assigned; views refuse them', () => {
  assert.equal(P03_OPCODES.CHECKSHRINCS.byte, 0xfb);
  assert.equal(P03_OPCODES.CHECKSHRINCSVERIFY.byte, 0xfc);
  for (const op of [0xfb, 0xfc]) {
    assert.equal(isAssignedOpcode(op), true);
    assert.equal(successScan(Uint8Array.of(op)), false);
    assert.equal(isViewOpcode(op), false);
  }
  assert.equal(isAssignedOpcode(0x87), false);
  assert.throws(() => evaluateViewScript(Uint8Array.of(0xfb), []), /not available to a view/);
});

test('shared vectors: the TypeScript verifier and both VM forms', () => {
  assert.equal(vectors.bip_commit, '0e04c857ad30c1fd26f7875e1981f64cf35f0c91');
  const kinds = new Set();
  for (const [group, expected] of [['valid', true], ['invalid', false]]) {
    for (const v of vectors[group]) {
      const r = row(v);
      assert.equal(verifyShrincs(r.msg, r.sig, r.ctx, r.key, r.mode), expected, `${v.name} verifier`);
      assert.deepEqual(verdicts(operands(r)), [expected, expected], `${v.name} vm`);
      if (expected) kinds.add(v.kind);
    }
  }
  assert.deepEqual([...kinds].sort(), ['stateful', 'stateless']);
});

test('the mode restricts the path: 1 stateful only, 2 stateless only', () => {
  for (const v of vectors.valid) {
    const r = row(v), stateless = r.sig[0] === 0xff;
    assert.equal(verifyShrincs(r.msg, r.sig, r.ctx, r.key, 0), true, v.name);
    assert.equal(verifyShrincs(r.msg, r.sig, r.ctx, r.key, 1), !stateless, v.name);
    assert.equal(verifyShrincs(r.msg, r.sig, r.ctx, r.key, 2), stateless, v.name);
  }
});

test('a malformed mode, key or context is a script error; a bad signature is false', () => {
  const r = row(vectors.valid[0]);
  const bad = {
    'mode -1': { ...r, mode: -1 }, 'mode 3': { ...r, mode: 3 }, 'mode of one byte': { ...r, mode: Uint8Array.of(0) },
    'key 47': { ...r, key: r.key.subarray(0, 47) }, 'key 49': { ...r, key: concat(r.key, Uint8Array.of(0)) },
    'context 256': { ...r, ctx: new Uint8Array(256) },
  };
  for (const [name, args] of Object.entries(bad)) {
    for (const script of ['fb', 'fc4e']) {
      assert.throws(() => evaluateScript(unhex(script), operands(args)), (e) => e instanceof VMError && e.message !== 'CHECKSHRINCSVERIFY false', `${name} ${script}`);
    }
  }
  assert.deepEqual(verdicts(operands({ ...r, ctx: new Uint8Array(255) })), [false, false]);
  assert.deepEqual(verdicts(operands({ ...r, msg: new Uint8Array(0) })), [false, false]);
  for (const sig of [new Uint8Array(0), Uint8Array.of(0), new Uint8Array(548).fill(0xff), new Uint8Array(8192), r.sig.subarray(0, r.sig.length - 1)]) {
    assert.deepEqual(verdicts(operands({ ...r, sig })), [false, false], `signature of ${sig.length} bytes`);
  }
});

test('static charge: one formula for both forms, a constant mode read just before the opcode', () => {
  const cases = [...vectors.valid, ...vectors.invalid].map((v) => [v.sig.length / 2, v.msg.length / 2, v.ctx.length / 2, v.mode]);
  cases.push([5777, 32, 0, 1], [8192, 8192, 8192, 0], [0, 0, 0, 0], [531, 0, 0, 2], [532, 0, 0, 0], [548, 1024, 0, 0], [4615, 32, 255, 2], [8192, 32, 0, 1]);
  const rows = [];
  for (const [L, m, c, mode] of cases) {
    const sizes = [L, m, c, 48, 16], wit = shrincsCu(undefined, L, m, c), lit = shrincsCu(mode, L, m, c);
    const literal = mode === 0 ? '00' : (0x4d + mode).toString(16);
    const charges = [
      ['fb', sizes, 1n + wit], ['fc4e', sizes, 2n + wit + 2n],
      [literal + 'fb', sizes.slice(0, 4), 2n + 2n + lit], [literal + 'fc4e', sizes.slice(0, 4), 3n + 2n + lit + 2n],
    ];
    for (const [script, z, expected] of charges) {
      assert.equal(staticInvocationCu(unhex(script), z, 1, 1), expected, `${script} ${z}`);
      rows.push([script, z, Number(expected)]);
    }
  }
  assert.equal(shrincsCu(undefined, 5777, 0, 0), 8000n);
  assert.equal(shrincsCu(1, 5777, 0, 0), 800n + 2n * 255n);
  assert.equal(shrincsCu(2, 548, 0, 0), 802n);
  assert.equal(shrincsCu(undefined, 0, 0, 8192), 802n); // the context counts up to 255 bytes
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

test('checkshrincs needs edition 2026.5 and is priced at its constant mode', () => {
  const body = 'contract C<k: Bytes(48)> { function f(s: Bytes(5777), m: Bytes32) { require(checkshrincs(s, m, "", k, 1)); } }';
  const options = { contract: 'C', bindings: { C: { k: '11'.repeat(48) } } };
  assert.throws(() => compileContract(`pragma edition "2026.4"; ${body}`, options), /checkshrincs requires compiler edition "2026.5"/);
  const art = compileContract(`pragma edition "2026.5"; pragma optimizer "v2"; ${body}`, options);
  // ... <key> N(1) CHECKSHRINCSVERIFY: the mode is the instruction just before.
  assert.ok(art.methods[0].scriptHex.includes('4efc'), art.methods[0].scriptHex);
  assert.equal(art.methods[0].args[0].encoding, 'shrincs-signature');
  assert.equal(art.methods[0].args[0].signs, undefined); // the message is not a sighash
  assert.throws(() => compileContract(`pragma edition "2026.5"; contract C { function f(s: Bytes(64)) { require(checkshrincs(s, s, s, s)); } }`, { contract: 'C', bindings: { C: {} } }), /checkshrincs expects signature, message, context, key, mode/);
  assert.throws(() => compileContract(`pragma edition "2026.5"; contract C { function f(s: Bytes(64), n: Int) { require(checkshrincs(s, s, s, n, 0)); } }`, { contract: 'C', bindings: { C: {} } }), /checkshrincs expects bytes/);
  // A wallet may fill the signature only for sighash(N), an empty context and mode 0.
  const signs = (ctx, mode) => compileContract(`pragma edition "2026.5"; contract C<k: Bytes(48)> { function f(s: Bytes(5777)) { require(checkshrincs(s, bytes32(sighash(0)), ${ctx}, k, ${mode})); } }`, options).methods[0].args[0].signs;
  assert.deepEqual(signs('""', 0), { sighash: 0, key: 'k' });
  assert.equal(signs('"lotus"', 0), undefined);
  assert.equal(signs('""', 1), undefined);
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
  // DUP 0 SIGHASH "" <key> 0 CHECKSHRINCSVERIFY DROP 1
  assert.match(wallet.methods[0].scriptHex, new RegExp(`^7a00c24c0030${hex(key)}00fc794e$`));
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
