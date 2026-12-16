// Big-number modular arithmetic: measured cost of one modular multiplication
// at BN254 (32-byte), BLS12-381 (48-byte) and RSA-2048 (257-byte signed)
// widths, inside a 256-iteration loop, with and without NUM2BIN narrowing;
// a real RSA-2048 e=65537 verification; extrapolation to pairings.
import { asm, cost, run } from './asm.mjs';
import { vmNumber } from '../../dist/vm.js';
import { record, saveResults } from './lib.mjs';

const enc = (x, w) => vmNumber(x, w);
const modmulLoop = (width, narrow, iters = 256) => asm([
  // stack: a b p
  BigInt(iters), 'ENUMERATE', 'DROP',
  2n, 'PICK', 2n, 'PICK', 'MUL', 'OVER', 'MOD',
  ...(narrow ? [BigInt(width), 'NUM2BIN'] : []),
  3n, 'ROLL', 'DROP', 'ROT', 'ROT',
  'ENDENUMERATE',
  '2DROP', 'NUMEQUAL',
]);
const base = (width) => asm([0n, 'ENUMERATE', 'DROP', 'ENDENUMERATE', '2DROP', 'NUMEQUAL']);

function measure(label, p, width) {
  const a = p - 12345n, b = p - 678n;
  let x = a;
  for (let i = 0; i < 256; i++) x = (x * b) % p;
  const args = [enc(x, width), enc(a, width), enc(b, width), enc(p, width)];
  const out = {};
  for (const narrow of [true, false]) {
    const s = modmulLoop(width, narrow);
    const r = run(s, args);
    const bad = run(s, [enc(x + 1n, width), ...args.slice(1)]);
    const per = (cost(s, args) - cost(base(width), args)) / 256;
    out[narrow ? 'narrowed' : 'unnarrowed'] = { ok: r.ok, rejectsWrong: !bad.ok, cuPerModmul: per, scriptBytes: s.length, err: r.error };
  }
  return out;
}

const BN254 = 21888242871839275222246405745257275088696311157297823662689037894645226208583n;
const BLS381 = 0x1a0111ea397fe69a4b1ba7b6434bacd764774b84f38512bf6730d2a0f6b0f6241eabfffeb153ffffb9feffffffffaaabn;
// RSA-2048 modulus: product of two random 1024-bit odd numbers (structure is irrelevant to cost)
const rsaN = (1n << 2047n) + 0x1234567n * (1n << 1500n) + 0xfffn;
const m = {
  bn254: measure('BN254', BN254, 32),
  bls12_381: measure('BLS12-381', BLS381, 48),
  rsa2048: measure('RSA-2048', rsaN, 257),
};
console.log(JSON.stringify(m, null, 1));

// ---- RSA-2048 signature check, e = 65537: s^65537 mod n == digest padding.
// 16 squarings + 1 multiply, unrolled (no loop needed).
{
  const n = rsaN;
  const s = 0x5eed5eed5eedn * (1n << 1000n) + 77n;
  let x = s;
  for (let i = 0; i < 16; i++) x = (x * x) % n;
  x = (x * s) % n;
  const W = 257;
  const body = [];
  // stack: expected s n
  body.push('OVER'); // expected s n s
  for (let i = 0; i < 16; i++) body.push('DUP', 'MUL', 1n, 'PICK', 'MOD', BigInt(W), 'NUM2BIN');
  body.push(2n, 'PICK', 'MUL', 1n, 'PICK', 'MOD', 'NIP', 'NIP', 'NUMEQUAL');
  const script = asm(body);
  const args = [enc(x, W), enc(s, W), enc(n, W)];
  const r = run(script, args);
  const bad = run(script, [enc(x - 1n, W), enc(s, W), enc(n, W)]);
  m.rsaVerify = { ok: r.ok, rejectsWrong: !bad.ok, cu: cost(script, args), scriptBytes: script.length, err: r.error };
  record({ name: 'RSA-2048 signature verify (e=65537) in script', pass: r.ok, reject: !bad.ok,
    budget: [{ method: 'verify', scriptBytes: script.length, staticCu: m.rsaVerify.cu }], note: r.error ?? `${m.rsaVerify.cu} cu` });
}

// ---- Extrapolation. Operation counts are the usual published ones for
// optimal-ate pairings in projective coordinates with Karatsuba Fp2/Fp12:
// one BN254 pairing ~ 9,000 Fp multiplications (Miller loop ~ 5,000,
// final exponentiation ~ 4,000); Groth16 = a 3-pairing product (one shared
// final exponentiation, ~ 19,000 Fp mul) plus one G1 scalar multiplication
// per public input (~ 3,500 Fp mul each). Additions and stack shuffles add
// at least 50% to the multiply cost in a stack machine.
const groth16FpMul = (pubInputs) => 19_000 + 3_500 * pubInputs;
for (const [k, fpBytes] of [['bn254', 32], ['bls12_381', 48]]) {
  const per = m[k].narrowed.cuPerModmul;
  const scale = k === 'bls12_381' ? 1.15 : 1; // BLS12-381 loop is longer (x has 64 bits, low Hamming weight)
  m[`${k}_groth16_estimate_cu`] = {
    cuPerFpMulMeasured: per,
    oneInput: Math.round(groth16FpMul(1) * per * 1.5 * scale),
    fourInputs: Math.round(groth16FpMul(4) * per * 1.5 * scale),
    perInvocationCap: 1_000_000,
    note: 'code size, not cu, is the wall: one Fp12 multiplication unrolled is ~1 KB of PICK/MUL/MOD; Miller loop + final exponentiation do not fit one 10,000-byte script',
  };
}
console.log(JSON.stringify({ groth16: [m.bn254_groth16_estimate_cu, m.bls12_381_groth16_estimate_cu] }, null, 1));
record({ name: 'Modular multiply cost (BN254/BLS12-381/RSA widths)', pass: m.bn254.narrowed.ok && m.bls12_381.narrowed.ok && m.rsa2048.narrowed.ok,
  reject: m.bn254.narrowed.rejectsWrong && m.rsa2048.narrowed.rejectsWrong, measured: m,
  note: `cu/modmul narrowed: ${m.bn254.narrowed.cuPerModmul} / ${m.bls12_381.narrowed.cuPerModmul} / ${m.rsa2048.narrowed.cuPerModmul}; unnarrowed ${m.bn254.unnarrowed.cuPerModmul} / ${m.bls12_381.unnarrowed.cuPerModmul} / ${m.rsa2048.unnarrowed.cuPerModmul}` });
saveResults('results-math.json');
