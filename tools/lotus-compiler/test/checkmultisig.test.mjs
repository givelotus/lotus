import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileContract } from '../dist/generic.js';
import { staticInvocationCu } from '../dist/fees.js';
import { unhex } from '../dist/compiler.js';
import { P03_OPCODES } from '../dist/opcodes.js';

// The vectors the node's unit tests and the reference model check
// (tools/lotus-v2-reference/vectors/gen_checkmultisig_vectors.py).
const vectors = JSON.parse(readFileSync(
  new URL('../../lotus-v2-reference/vectors/checkmultisig_vectors.json', import.meta.url)));
const vector = name => {
  const found = vectors.cases.find(c => c.name === name);
  assert.ok(found, `vector ${name}`);
  return found;
};
// The vectors' keys, in order: the 64 pushes of the 64-of-64 script.
const KEYS = vector('64-of-64').script.match(/20[0-9a-f]{64}/g).map(push => push.slice(2));
assert.equal(KEYS.length, 64);

/** contract with n keys whose spend method takes the bitfield and m signatures. */
function source(m, n, pragma = '') {
  const keys = Array.from({ length: n }, (_, i) => `pk${i + 1}`);
  const sigs = Array.from({ length: m }, (_, i) => `sig${i + 1}`);
  return `${pragma}
contract Multisig<${keys.map(k => `${k}: PublicKey`).join(', ')}> {
  function spend(signers: Bytes(${Math.ceil(n / 8)}), ${sigs.map(s => `${s}: Signature`).join(', ')}) {
    require(checkmultisig(signers, ${[...sigs, ...keys].join(', ')}));
  }
}`;
}
function compile(m, n, pragma = '') {
  const bindings = Object.fromEntries(Array.from({ length: n }, (_, i) => [`pk${i + 1}`, KEYS[i]]));
  return compileContract(source(m, n, pragma), { contract: 'Multisig', bindings: { Multisig: bindings } }).methods[0];
}
const cost = (scriptHex, m, n) =>
  staticInvocationCu(unhex(scriptHex), [Math.ceil(n / 8), ...Array(m).fill(64)], 1, 1);

test('CHECKMULTISIG is byte c4 and CHECKMULTISIGVERIFY c5 in the compiler and in the registry', () => {
  const registry = JSON.parse(readFileSync(new URL('../../../docs/lotus/tools/opcodes.json', import.meta.url)));
  assert.equal(registry.opcodes.find(x => x.name === 'CHECKMULTISIG').byte, 'c4');
  assert.equal(registry.opcodes.find(x => x.name === 'CHECKMULTISIGVERIFY').byte, 'c5');
  assert.equal(P03_OPCODES.CHECKMULTISIG.byte, 0xc4);
  assert.equal(P03_OPCODES.CHECKMULTISIGVERIFY.byte, 0xc5);
  assert.equal(vectors.opcode, 'c4');
  assert.equal(vectors.verify_opcode, 'c5');
});

test('a compiled 2-of-3 and 3-of-5 are the scripts of the shared vectors, at the node\'s charge', () => {
  for (const [m, n, name] of [[2, 3, 'compiler 2-of-3 keys 1+3'], [3, 5, 'compiler 3-of-5 keys 2+3+5']]) {
    const row = vector(name);
    assert.equal(row.valid, true);
    // v2 emits CHECKMULTISIGVERIFY where the result is only required.
    const method = compile(m, n, 'pragma edition "2026.2";\npragma optimizer "v2";');
    assert.equal(method.scriptHex, row.script, name);
    assert.equal(cost(method.scriptHex, m, n), BigInt(row.static_cost));
    assert.equal(method.staticResources.dynamicSignatureChecks, m);
    // v1 is frozen: CHECKMULTISIG VERIFY, the same script with c5 written c4 65,
    // and its roots do not change.
    const at = method.sourceMap.find(x => x.op === 'CHECKMULTISIGVERIFY').byteStart;
    for (const pragma of ['', 'pragma optimizer "v1";']) {
      const frozen = compile(m, n, pragma);
      assert.equal(frozen.scriptHex, row.script.slice(0, 2 * at) + 'c465' + row.script.slice(2 * at + 2), `${name} ${pragma}`);
      assert.equal(cost(frozen.scriptHex, m, n), BigInt(row.static_cost) + 1n + 2n + 60n * BigInt(m));
      assert.equal(frozen.staticResources.dynamicSignatureChecks, m);
    }
  }
  // The compiled script holds the hand-built one, <keys> N(m) N(n), then
  // CHECKMULTISIGVERIFY: the result is only required.
  assert.ok(compile(2, 3, 'pragma optimizer "v2";').scriptHex.includes(vector('2-of-3 keys 1+2').script.slice(0, -2) + 'c5'));
  assert.equal(vector('compiler 2-of-3 keys 1+3').static_cost, 442);
  assert.equal(vector('2-of-3 keys 1+2').static_cost, 532);
});

test('the compiler prices every shared vector script as the node does', () => {
  assert.ok(vectors.cases.length >= 70);
  for (const row of vectors.cases) {
    const sizes = row.arguments.map(a => a.length / 2);
    assert.equal(staticInvocationCu(unhex(row.script), sizes, 1, 1), BigInt(row.static_cost), row.name);
  }
});

test('the charge is 210 cu for each signature the counts name, for every m-of-n', () => {
  const literal = v => (v <= 16 ? (0x4d + v).toString(16) : '10' + v.toString(16).padStart(2, '0') + '00'.repeat(15));
  for (let n = 1; n <= 64; n++) {
    for (let m = 1; m <= n; m++) {
      const script = KEYS.slice(0, n).map(k => '20' + k).join('') + literal(m) + literal(n) + 'c4';
      assert.equal(cost(script, m, n), BigInt(script.length / 2 + 2 * (n + 2) + 210 * m), `${m}-of-${n}`);
    }
  }
  const keys3 = KEYS.slice(0, 3).map(k => '20' + k).join('');
  // Counts that are not the two constants just before the opcode: 64 signatures.
  for (const tail of ['4e4e9e50c4', '4f5060c4', '4f00c4', '4f4dc4', '514fc4']) {
    const script = keys3 + tail;
    const other = BigInt(tail === '4e4e9e50c4' ? 2 + 2 + 3 + 2 : tail === '4f5060c4' ? 2 + 2 + 1 : 2 + 2);
    assert.equal(cost(script, 2, 3), BigInt(script.length / 2 + 6) + other + 210n * 64n, tail);
  }
});

test('compiled contracts above 16 keys push the counts as 16-byte constants', () => {
  const method = compile(17, 17, 'pragma optimizer "v2";');
  assert.equal(method.scriptHex.slice(-2 * (34 + 1 + 18 + 1)).slice(0, 2 * 35),
    '10' + '11' + '00'.repeat(15) + '10' + '11' + '00'.repeat(15) + 'c5');
  assert.equal(method.staticResources.dynamicSignatureChecks, 17);
  const script = unhex(method.scriptHex);
  // bytes + 17 keys, 18 argument copies (constant and PICK), two counts,
  // 18 DROPs and TRUE, each 2, + 17 signatures at the CHECKMULTISIGVERIFY
  // price.
  assert.equal(cost(method.scriptHex, 17, 17), BigInt(script.length + 2 * (17 + 36 + 2 + 18 + 1) + 150 * 17));
});

test('checkmultisig is typed by its arguments', () => {
  const fails = (body, params, pattern) => assert.throws(() => compileContract(
    `contract C<a: PublicKey, b: PublicKey> { function m(${params}) { require(${body}); } }`,
    { contract: 'C', bindings: { C: { a: KEYS[0], b: KEYS[1] } } }), pattern);
  fails('checkmultisig(s, a, b)', 's: Signature', /first argument is the bitfield/);
  fails('checkmultisig(f, a, b)', 'f: Bytes(1)', /checkmultisig expects a bitfield/);
  fails('checkmultisig(f, s)', 'f: Bytes(1), s: Signature', /checkmultisig expects a bitfield/);
  fails('checkmultisig(f, s, t, u, a, b)', 'f: Bytes(1), s: Signature, t: Signature, u: Signature', /3 signatures for 2 keys/);
  fails('checkmultisig(f, s, a, t, b)', 'f: Bytes(1), s: Signature, t: Signature', /argument 4 is Signature/);
  fails('checkmultisig(f, s, a, 1)', 'f: Bytes(1), s: Signature', /argument 4 is Int/);
  const keys = Array.from({ length: 65 }, (_, i) => `k${i}`);
  assert.throws(() => compileContract(
    `contract C<${keys.map(k => `${k}: PublicKey`).join(', ')}> { function m(f: Bytes(9), s: Signature) { require(checkmultisig(f, s, ${keys.join(', ')})); } }`,
    { contract: 'C', bindings: { C: Object.fromEntries(keys.map((k, i) => [k, KEYS[i % 64]])) } }), /at most 64 keys/);
});

test('checkmultisig returns a Bool a contract may branch on', () => {
  // CHECKMULTISIG pushes false when a signature does not verify (an empty
  // one, say), so a contract can offer another path: a result used as a
  // value keeps the plain opcode.
  const artifact = compileContract(`contract C<a: PublicKey, b: PublicKey, c: PublicKey, heir: PublicKey> {
    function m(f: Bytes(1), s: Signature, t: Signature, h: Signature) {
      if checkmultisig(f, s, t, a, b, c) { require(true); } else { require(checksig(h, heir)); }
    }
  }`, { contract: 'C', bindings: { C: { a: KEYS[0], b: KEYS[1], c: KEYS[2], heir: KEYS[3] } } });
  const ops = artifact.methods[0].sourceMap.map(x => x.op);
  const at = ops.indexOf('CHECKMULTISIG');
  assert.deepEqual(ops.slice(at - 2, at + 2), ['N(2)', 'N(3)', 'CHECKMULTISIG', 'IF']);
  assert.equal(artifact.methods[0].staticResources.dynamicSignatureChecks, 3);
  // The heir's required checksig is the VERIFY form.
  assert.ok(ops.includes('CHECKSIGVERIFY'));
});
