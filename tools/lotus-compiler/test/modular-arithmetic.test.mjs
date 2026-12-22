// MULMOD (0x83), MODEXP (0xf9) and MODINV (0xfa): the builtins mul_mod,
// mod_exp and mod_inv, the RSA-2048 gallery contract, and the contract-gap
// review's raw scripts of 2026-12-15 measured before (MUL then MOD) and after.
import assert from 'node:assert/strict';
import { generateKeyPairSync, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compileContract } from '../dist/generic.js';
import { runView } from '../dist/views.js';
import { VMError, evaluateScript, modular, vmNumber } from '../dist/vm.js';
import { staticInvocationCu } from '../dist/vm-cost.js';

const registry = JSON.parse(readFileSync(new URL('../../../docs/lotus/tools/opcodes.json', import.meta.url), 'utf8'));
const OP = Object.fromEntries(registry.opcodes.map((o) => [o.name, parseInt(o.byte, 16)]));
const enc = (x, w = 16) => vmNumber(x, w);
const le = (bytes) => { let n = 0n; for (let i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i]); return n; };
const b64 = (s) => le(Buffer.from(s, 'base64url').reverse());
const push = (d) => (d.length <= 75 ? [d.length, ...d] : d.length < 253 ? [0x4c, d.length, ...d] : [0x4c, 0xfd, d.length & 255, d.length >> 8, ...d]);
const num = (x) => { x = BigInt(x); return x === 0n ? [OP.ZERO] : x === -1n ? [OP.NEGATIVE_ONE] : x >= 1n && x <= 16n ? [OP.ONE + Number(x) - 1] : push(enc(x)); };
const asm = (parts) => Uint8Array.from(parts.flatMap((p) => (typeof p === 'string' ? [OP[p]] : typeof p === 'bigint' ? num(p) : p instanceof Uint8Array ? push(p) : [p])));
const cost = (script, args) => Number(staticInvocationCu(script, args.map((a) => a.length), 1, 1));
const ok = (script, args) => { try { return evaluateScript(script, args).success; } catch { return false; } };

const BN254 = 21888242871839275222246405745257275088696311157297823662689037894645226208583n;
const BLS381 = 0x1a0111ea397fe69a4b1ba7b6434bacd764774b84f38512bf6730d2a0f6b0f6241eabfffeb153ffffb9feffffffffaaabn;
const SECP = 2n ** 256n - 2n ** 32n - 977n;

test('modular: residues in [0, m), 0^0 = 1 mod m, and the error cases', () => {
  assert.equal(modular(0x83, -3n, 7n, 5n), 6n);
  assert.equal(modular(0xf9, 0n, 7n, 0n), 1n);
  assert.equal(modular(0xf9, 0n, 1n, 0n), 0n);
  assert.equal(modular(0xf9, -2n, 7n, 3n), 6n);
  assert.equal(modular(0xfa, -3n, 11n), 7n);
  assert.equal(modular(0xfa, 0n, 1n), 0n);
  assert.equal(modular(0x83, 1n, 0n, 1n), 'modulus must be positive');
  assert.equal(modular(0xf9, 2n, 7n, -1n), 'negative exponent');
  assert.equal(modular(0xfa, 4n, 8n), 'no modular inverse');
  let seed = 7n;
  const rnd = (bits) => { seed = (seed * 6364136223846793005n + 1442695040888963407n) % (1n << 64n); let x = 0n; for (let i = 0n; i < bits; i += 64n) x = (x << 64n) | ((seed * (i + 3n)) % (1n << 64n)); return x % (1n << bits); };
  for (let i = 0; i < 300; i++) {
    const m = rnd(256n) + 1n, a = rnd(300n) - (1n << 299n), e = rnd(64n);
    const inv = modular(0xfa, a, m);
    if (typeof inv === 'bigint') assert.equal(((a % m + m) * inv) % m, 1n % m);
    let p = 1n % m, b = ((a % m) + m) % m;
    for (let k = e; k > 0n; k >>= 1n) { if (k & 1n) p = (p * b) % m; b = (b * b) % m; }
    assert.equal(modular(0xf9, a, m, e), p);
  }
});

test('mul_mod, mod_exp and mod_inv compile to one opcode each and run in views', () => {
  const src = readFileSync(new URL('../examples/gallery/rsa-signer.lotus', import.meta.url), 'utf8');
  const art = compileContract(src, { contract: 'RsaSigner', bindings: { RsaSigner: { modulus: '07' + '00'.repeat(256) } } });
  assert.equal(runView(art, 'inverse', { a: 3n, m: 11n }), 4n);
  assert.equal(runView(art, 'inverse', { a: -3n, m: 11n }), 7n);
  assert.equal(runView(art, 'product', { a: -3n, b: 5n, m: 7n }), 6n);
  assert.equal(runView(art, 'power', { base: 4n, exponent: 13n, m: 497n }), 445n);
  assert.throws(() => runView(art, 'inverse', { a: 2n, m: 4n }), /no modular inverse/);
  assert.throws(() => runView(art, 'power', { base: 2n, exponent: -1n, m: 7n }), /negative exponent/);
  assert.throws(() => runView(art, 'product', { a: 1n, b: 1n, m: 0n }), /modulus must be positive/);
  // A constant exponent sits just before MODEXP, so it is priced at 17 bits.
  const ops = art.methods[0].sourceMap.map((m) => m.op);
  const at = ops.indexOf('MODEXP');
  assert.ok(at > 0 && ops[at - 1] === 'PUSH_16');
});

test('RsaSigner: an RSA-2048 key spends with one MODEXP', () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, publicExponent: 65537 });
  const jwk = privateKey.export({ format: 'jwk' });
  const n = b64(jwk.n), d = b64(jwk.d);
  const src = readFileSync(new URL('../examples/gallery/rsa-signer.lotus', import.meta.url), 'utf8');
  const art = compileContract(src, { contract: 'RsaSigner', bindings: { RsaSigner: { modulus: Buffer.from(enc(n, 257)).toString('hex') } } });
  const method = art.methods[0];
  const script = Buffer.from(method.scriptHex, 'hex');
  const sighash = createHash('sha256').update('a spend').digest();
  const m = le(runView(art, 'encode', { digest: sighash }));
  const signature = enc(modular(0xf9, m, n, d), 257);
  const signing = { selectedLeafHash: Buffer.from(method.leaf, 'hex'), messages: { 0: sighash }, invocationKind: 'spend', inputIndex: 0, outputCount: 1 };
  const good = evaluateScript(script, [signature], { signing, inputCount: 1, outputCount: 1 });
  assert.deepEqual(good.stack, [vmNumber(1n)]);
  const forged = enc(modular(0xf9, m + 1n, n, d), 257);
  assert.throws(() => evaluateScript(script, [forged], { signing, inputCount: 1, outputCount: 1 }), VMError);
  const cu = staticInvocationCu(script, [257], 1, 1);
  console.log(`# RsaSigner.spend: ${script.length} B, ${cu} cu`);
  assert.ok(cu < 20_000n);
});

// The review's raw-math.mjs layouts: a 256-iteration modular-multiply loop
// and an RSA-2048 e = 65537 verification, then the same on the new opcodes.
const modmulLoop = (mulmod, width) => asm([
  256n, 'ENUMERATE', 'DROP',
  ...(mulmod ? [2n, 'PICK', 2n, 'PICK', 2n, 'PICK', 'MULMOD'] : [2n, 'PICK', 2n, 'PICK', 'MUL', 'OVER', 'MOD', BigInt(width), 'NUM2BIN']),
  3n, 'ROLL', 'DROP', 'ROT', 'ROT',
  'ENDENUMERATE', '2DROP', 'NUMEQUAL',
]);
const emptyLoop = asm([0n, 'ENUMERATE', 'DROP', 'ENDENUMERATE', '2DROP', 'NUMEQUAL']);

test('gallery measurements: field multiplication, RSA-2048 and modular inverse', () => {
  const rows = [];
  for (const [name, p, w] of [['secp256k1', SECP, 33], ['BN254', BN254, 32], ['BLS12-381', BLS381, 48], ['RSA-2048', (1n << 2047n) + 0x1234567n * (1n << 1500n) + 0xfffn, 257]]) {
    const a = p - 12345n, b = p - 678n;
    let x = a;
    for (let i = 0; i < 256; i++) x = (x * b) % p;
    const args = [enc(x, w), enc(a, w), enc(b, w), enc(p, w)];
    const per = (mulmod) => {
      const s = modmulLoop(mulmod, w);
      assert.ok(ok(s, args), `${name} loop`);
      assert.ok(!ok(s, [enc(x + 1n, w), ...args.slice(1)]));
      return (cost(s, args) - cost(emptyLoop, args)) / 256;
    };
    rows.push([`${name} field multiply (cu each, 256 in a loop)`, per(false), per(true)]);
  }
  // RSA-2048, e = 65537: 16 squarings and a multiply, then MODEXP.
  const n = (1n << 2047n) + 0x1234567n * (1n << 1500n) + 0xfffn, W = 257;
  const s = 0x5eed5eed5eedn * (1n << 1000n) + 77n;
  const expect = modular(0xf9, s, n, 65537n);
  const before = [];
  before.push('OVER');
  for (let i = 0; i < 16; i++) before.push('DUP', 'MUL', 1n, 'PICK', 'MOD', BigInt(W), 'NUM2BIN');
  before.push(2n, 'PICK', 'MUL', 1n, 'PICK', 'MOD', 'NIP', 'NIP', 'NUMEQUAL');
  const rsaBefore = asm(before);
  const rsaArgs = [enc(expect, W), enc(s, W), enc(n, W)];
  // stack: expected s n; MODEXP takes base, modulus, exponent.
  const rsaAfter2 = asm([65537n, 'MODEXP', 'NUMEQUAL']);
  for (const script of [rsaBefore, rsaAfter2]) {
    assert.ok(ok(script, rsaArgs));
    assert.ok(!ok(script, [enc(expect - 1n, W), enc(s, W), enc(n, W)]));
  }
  rows.push(['RSA-2048 verify, e = 65537 (script cu)', cost(rsaBefore, rsaArgs), cost(rsaAfter2, rsaArgs)]);
  // Modular inverse over secp256k1's field: Fermat, a^(p-2), by 256
  // square-and-multiply steps on MUL/MOD, against MODINV and MODEXP.
  const a = 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n;
  const inv = modular(0xfa, a, SECP);
  const e = SECP - 2n;
  const fermat = [];
  // stack: expected a p; acc = 1
  fermat.push(1n);
  for (let i = 255; i >= 0; i--) {
    fermat.push('DUP', 'MUL', 1n, 'PICK', 'MOD', 33n, 'NUM2BIN');
    if ((e >> BigInt(i)) & 1n) fermat.push(2n, 'PICK', 'MUL', 1n, 'PICK', 'MOD', 33n, 'NUM2BIN');
  }
  fermat.push('NIP', 'NIP', 'NUMEQUAL');
  const fermatScript = asm(fermat);
  const invArgs = [enc(inv, 33), enc(a, 33), enc(SECP, 33)];
  const modinvScript = asm(['MODINV', 'NUMEQUAL']);
  const modexpScript = asm([enc(e, 33), 'MODEXP', 'NUMEQUAL']);
  for (const script of [modinvScript, modexpScript]) {
    assert.ok(ok(script, invArgs));
    assert.ok(!ok(script, [enc(inv + 1n, 33), enc(a, 33), enc(SECP, 33)]));
  }
  const fermatFits = fermatScript.length <= 8192 && ok(fermatScript, invArgs);
  rows.push(['secp256k1 inverse: Fermat on MUL/MOD', fermatFits ? cost(fermatScript, invArgs) : `${fermatScript.length} B`, '']);
  rows.push(['secp256k1 inverse: MODINV / MODEXP(p-2)', cost(modinvScript, invArgs), cost(modexpScript, invArgs)]);
  for (const [label, x, y] of rows) console.log(`# ${label}: before ${x}, after ${y}`);
  const field = rows.find((r) => r[0].startsWith('BLS12-381'));
  assert.ok(field[2] < field[1]);
});
