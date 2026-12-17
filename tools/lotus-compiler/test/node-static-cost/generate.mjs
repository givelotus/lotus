// Writes test/fixtures/node-static-cost.json: scripts and the static charge
// the node gives each, for the estimators in src/vm-cost.ts,
// python/lotus_v2_vm_cost.py and sdk/dart/lib/src/v2/vm_cost.dart to match.
//
//   node test/node-static-cost/generate.mjs LOTUSD_COMMIT HARNESS
//
// HARNESS is harness.cpp built against that lotusd commit. From an export of
// its tree (git archive LOTUSD_COMMIT src | tar -x -C OUT), in OUT:
//
//   for f in blake3 blake3_dispatch blake3_portable; do
//     cc -c -DBLAKE3_NO_SSE2 -DBLAKE3_NO_SSE41 -DBLAKE3_NO_AVX2 -DBLAKE3_NO_AVX512 \
//       -DBLAKE3_USE_NEON=0 src/lotus_v2/vendor/blake3/$f.c -o $f.o; done
//   c++ -std=c++20 -w -DPACKAGE_BUGREPORT='""' -DPACKAGE_NAME='""' \
//     -Isrc -Isrc/lotus_v2 -Isrc/secp256k1/include -I$OPENSSL/include \
//     -include src/lotus_v2/deferred_checks.h -include src/span.h \
//     -Isrc/blst/bindings \
//     PATH/TO/harness.cpp src/lotus_v2/{field_size,commitment,tagged_hash,signing,transaction,output,bls12_381,shrincs}.cpp \
//     src/support/cleanse.cpp src/crypto/sha256.cpp src/crypto/sha3.cpp src/crypto/hmac_sha256.cpp blake3*.o \
//     blst.a LIBLOTUS_MLDSA.a LIBSECP256K1.a -L$OPENSSL/lib -lcrypto -o harness
//
// where blst.a is liblotus_v2_blst.a of a node build of that commit (blst with
// its assembly; the portable C does not build on arm64), and LIBLOTUS_MLDSA.a
// is liblotus_mldsa.a of the same build
// (src/lotus_v2/mldsa.cmake), which vm.cpp needs for profiles 4 to 6.
//
// Scripts the node does not size (AUTO or ERR) are left out.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { galleryCalls } from './gallery-calls.mjs';

const [commit, harness] = process.argv.slice(2);
if (!commit || !harness) throw new Error('usage: generate.mjs LOTUSD_COMMIT HARNESS');

let seed = 0x5eed;
const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 16) % n; };
const hx = (o) => o.toString(16).padStart(2, '0');
const cases = [];
const add = (script, sizes, inputs = 1, outputs = 1) => cases.push([script, sizes, inputs, outputs]);

// MUL across operand widths. LOG after it charges 175 cu per KiB of its
// operand, so the width the product is given shows in the total.
for (let a = 1; a <= 64; a++) for (let b = 1; b <= 64; b++) add('a0b3', [a, b]);
// Chained MUL, two to five deep, alone and with a follow-up.
for (let k = 2; k <= 5; k++) for (let w = 1; w <= 64; w++) {
  add('a0'.repeat(k - 1), Array(k).fill(w));
  add('a0'.repeat(k - 1) + 'b3', Array(k).fill(w));
  add('a0'.repeat(k - 1) + '8b', Array(k).fill(w));
}
for (const f of ['8b', '9e', 'a1', 'a0', 'b2', 'b3', 'b4', 'a3']) for (let w = 1; w <= 64; w += 7) add('a0' + f, [w, w, w]);

// Every opcode alone, on a stocked stack, after each kind of literal, and on
// an empty stack.
const singles = [];
for (let op = 0; op < 256; op++) if (![0x61, 0x62, 0x63, 0x64, 0x69, 0x6a].includes(op) && !(op >= 1 && op <= 0x4c)) singles.push(op);
for (const op of singles) {
  for (const w of [16, 33, 100, 2000]) add(hx(op), Array(8).fill(w), 2, 3);
  for (const lit of ['00', '4e', '51', '4d']) add(lit + hx(op), Array(8).fill(40), 2, 3);
  add(hx(op), [], 2, 3);
}

// ENFORCEOUTPUT after a template push and a claim push.
const template = (flags = 0, { pre = '', count = 0, mask = 0, smask = 0, state = 0, output = 0, post = '' } = {}) => {
  const u16 = (n) => hx(n & 0xff) + hx(n >> 8);
  const t = hx(flags) + pre + hx(count) + u16(mask) + u16(smask) + hx(state) + hx(output) + post;
  return hx(t.length / 2) + t;
};
const templates = [template(), template(3, { smask: 1 }), template(0, { state: 2, output: 2 }),
  template(1, { pre: '0100000000000000' }), template(8, { pre: '22'.repeat(32) }),
  template(0, { state: 1, post: '11'.repeat(32) }), template(0, { output: 1, post: '0500' }),
  template(0, { count: 2, mask: 2, post: '33'.repeat(32) }), template(0x10, { post: '010103' }),
  '09' + '00'.repeat(9), template(0, { count: 1, mask: 2 }), template(0, { state: 1, post: '00'.repeat(32) }),
  template(0x10, { post: '010104' }), template(0x10, { post: 'fd01000103' }), template(0x60),
  template(3, { count: 4, smask: 15, state: 2, output: 2 })];
for (const t of templates) for (const claim of ['00', '51', '1001000000000000000000000000000000'])
  for (const after of ['', 'b8', 'a0a0']) for (const sizes of [[32], [7, 32, 16], Array(8).fill(40)]) add(t + claim + 'eb' + after, sizes, 1, 2);

// STATEVERIFY pops its root and pushes nothing: alone, after STATEHASH,
// before arithmetic and hashes, inside conditionals and loops, and on roots
// of other widths.
const root = '20' + '5a'.repeat(32);
const stateHeads = [[root, []], ['', [32]], ['', [31]], ['', [100]], ['', [8192]], ['01aa020bbb4fc3', []], ['7a4ec3', [16]]];
const stateTails = ['', '4e', '4e4e9e', '4e4e9e03616263b87a88ba7979', '7a7aa0a0b3', '7ab8b8', '7988'];
for (const [head, sizes] of stateHeads) for (const tail of stateTails) {
  add(head + 'ed' + tail, sizes);
  add(head + 'ed' + tail, [...Array(4).fill(40), ...sizes]);
}
for (const tail of stateTails) {
  add('4e61' + root + 'ed63' + '4e' + '64' + tail, []);
  add('0062' + root + 'ed' + '64' + tail, []);
  add('4f6979' + root + 'ed6a' + tail, []);
  add('c969794e61' + root + 'ed646a' + tail, [], 3, 2);
  add('4f694f6979' + root + 'ed6a796a' + tail, []);
  add('4e6979' + root + 'ed4e4e6d6a' + tail, []);
}

// CHECKMULTISIG and CHECKMULTISIGVERIFY with constant and malformed counts.
const literal = (x) => (x === 0 ? '00' : hx(0x4d + x));
for (const op of ['c4', 'c5'])
  for (let m = 0; m <= 4; m++) for (let n = 0; n <= 4; n++) for (const after of ['', '7a', 'a0', '51'])
    add(literal(m) + literal(n) + op + after, Array(2 * n + 6).fill(33));

// CHECKDATASIG and CHECKDATASIGVERIFY after every selector, a computed one and none.
for (const op of ['bd', 'c6'])
  for (const sel of ['00', '4e', '4f', '50', '51', '52', '53', '54', '4e4e9e', ''])
    for (const after of ['', '51', '7a'])
      add(sel + op + after, [64, 32, 33, 1, 33]);

// CHECKDATAMULTISIG and CHECKDATAMULTISIGVERIFY: <m> <n> <algorithm> fd. The
// counts are read only behind a constant algorithm; a computed algorithm, a
// missing one or bad counts leave the sizes unknown and price 64 signatures
// at the dearest profile (or at the algorithm's price when it is constant).
for (const op of ['fd', 'fe']) {
  for (let m = 0; m <= 3; m++) for (let n = 0; n <= 3; n++)
    for (const alg of ['00', '4e', '4f', '50', '51', '52', '53', '54', '4e4e9e', ''])
      for (const after of ['', '51', '7a'])
        add(literal(m) + literal(n) + alg + op + after, Array(2 * n + 8).fill(33));
  const wide = (x) => (x <= 16 ? literal(x) : '10' + hx(x) + '00'.repeat(15));
  for (const [m, n] of [[16, 16], [17, 20], [64, 64], [65, 65], [2, 65]])
    for (const alg of ['00', '51', '53', '57'])
      for (const after of ['', '7a']) add(wide(m) + wide(n) + alg + op + after, Array(m + n + 4).fill(64));
  for (const [alg, key, sig] of [['51', 1312, 2420], ['52', 1952, 3309], ['53', 2592, 4627]])
    for (const after of ['', 'b8']) add('4f50' + alg + op + after, [1, sig, sig, 32, key, key, key]);
  add('4f50604e' + op, Array(8).fill(33));
  add('0061' + '4f504e' + op + '64', Array(8).fill(33));
}

// SLICE (0x95), SPLICE (0x96), and SMT_ROOT (0xc7): constant vs dynamic len, loop widening, fixed 515 cu.
for (const lit of ['', '00', '4e', '51', '4d', '1020000000000000000000000000000000']) {
  for (const after of ['', 'b8', 'b3']) {
    add(lit + '95' + after, [4096, 16, 16]);
    add(lit + '95' + after, [2, 16, 16]);
    add(lit + '96' + after, [1024, 4, 16, 16]);
    add(lit + '96' + after, [1024, 1024, 16, 16]);
  }
}
add('4f697904010203040051966ab8', [1024]);
add('4f69790401020304005160966ab8', [1024]);
for (const sib of [0, 32, 256, 8192]) {
  for (const after of ['', 'b8', 'b3']) {
    add('c7' + after, [32, 32, 32, sib]);
  }
}

// WOTS_PK (0xb5) and TWEAK_MERKLE (0xb6) with valid, invalid, dynamic, and skipped-IF params.
const push16Le = (n) => {
  let x = BigInt(n);
  if (x < 0n) x += 1n << 128n;
  let out = '10';
  for (let i = 0; i < 16; i++) { out += hx(Number(x & 0xffn)); x >>= 8n; }
  return out;
};
for (const p of [push16Le(123048), push16Le(136), push16Le(76), push16Le(2), push16Le(64), '4e4e9e', '']) {
  for (const after of ['', 'b8', '7a']) {
    add(p + 'b5' + after, [514, 32, 16, 22, 16]);
    add('0061' + p + 'b564' + after, [514, 32, 16, 22, 16]);
  }
}
for (const p of ['00', '55', push16Le(24), push16Le(13), push16Le(29), push16Le(2), push16Le(32), '4e4e9e', '']) {
  for (const authLen of [0, 16, 144, 208, 4080, 8192]) {
    for (const after of ['', 'b8']) {
      add(p + 'b6' + after, [16, authLen, 16, 22, 16]);
      add('0061' + p + 'b664' + after, [16, authLen, 16, 22, 16]);
    }
  }
}
// POPCOUNT (0x97) pushes a 16-byte number; KECCAK256 (0xb7) charges 16 cu
// per KiB of its operand and pushes 32 bytes. Each alone, after each other
// and before operations whose charge shows the size they were given.
for (const op of ['97', 'b7'])
  for (const after of ['', 'b8', 'b3', '97', 'b7', '7a88b7', '9e'])
    for (const sizes of [[0], [1], [16], [135], [136], [137], [1024], [1025], [8192], [8192, 8192]])
      add(op + after, sizes);
add('4f6979b76ab7', [8192]);
add('4f697997796a97', [8192]);

// BLS_G1_MSM (0xf7) and BLS_PAIRING_CHECK (0xf8): a constant count prices
// the opcode and fixes how many operands it takes; without one it pays for
// 64 terms or 16 pairs and the sizes after it are unknown.
for (const op of ['f7', 'f8'])
  for (const k of [1, 2, 3, 4, 16, 17, 64, 65]) {
    const count = k <= 16 ? hx(0x4d + k) : '01' + hx(k);
    const sizes = Array.from({ length: 2 * Math.min(k, 64) }, (_, i) => (i % 2 ? (op === 'f7' ? 32 : 96) : 48));
    for (const after of ['', 'b8', '7a88b8', '79'])
      for (const gap of ['', '60']) add(count + gap + op + after, sizes);
  }
// MULMOD (0x83), MODEXP (0xf9) and MODINV (0xfa) charge a limb surcharge
// from their operand bounds; the result is the modulus's width. MODEXP after
// a constant exponent is priced at that exponent's bit length.
const lit16 = (n) => '10' + BigInt.asUintN(128, BigInt(n)).toString(16).padStart(32, '0').match(/../g).reverse().join('');
for (const w of [1, 16, 17, 32, 33, 48, 64, 100, 128, 256, 512, 1024, 1025, 2000])
  for (const after of ['', 'b3', '9e', '83']) {
    add('83' + after, [w, w, w]);
    add('83' + after, [16, w, 33]);
    add('f9' + after, [w, w, w]);
    add('f9' + after, [33, w, 16]);
    add('fa' + after, [w, w]);
    add('fa' + after, [w, 33]);
  }
for (const e of [0, 1, 2, 3, 17, 65537, -1, -(2 ** 40), 2 ** 52, '170141183460469231731687303715884105727'])
  for (const w of [16, 33, 48, 256, 1024]) add(lit16(e) + 'f9', [w, w]);
for (const lit of ['00', '4d', '4e', '50', '5d']) for (const w of [33, 256]) add(lit + 'f9', [w, w]);
add('4f6979836a83', [64, 64, 64]);
add('4f6979f96af9', [64, 64, 64]);
add('4f6979fa6afa', [64, 64]);

// SHRINCS: CHECKDATASIG (0xbd) and CHECKDATASIGVERIFY (0xc6) algorithms 7,
// 8 and 9, priced from the signature bound and the constant algorithm before
// them (a nonconstant one pays the Ed25519 fallback). 0xfb and 0xfc, once
// CHECKSHRINCS(VERIFY), are unassigned: the node leaves them out (AUTO).
for (const alg of ['', '54', '55', '56', '57', '4d', '6c'])
  for (const op of ['bd', 'c64e'])
    for (const sig of [0, 531, 532, 548, 789, 4615, 5776, 5777, 8192]) {
      const sizes = alg === '' ? [sig, 32, 48, 16] : [sig, 32, 48];
      for (const after of ['', 'b8', '79']) add(alg + op + after, sizes);
    }
add('7a4e54bd', [5777, 32, 48]);
add('fb', [5777, 32, 0, 48, 16]);
add('fc', []);
// CHECKDATAMULTISIG (0xfd) and CHECKDATAMULTISIGVERIFY (0xfe) under SHRINCS:
// each signature pays the price of the largest of the m signature bounds.
for (const alg of ['54', '55', '56'])
  for (const [m, n, sigs] of [[1, 1, [548]], [1, 1, [5777]], [2, 3, [548, 5777]], [2, 3, [4615, 4615]], [3, 3, [548, 1063, 5777]]])
    for (const op of ['fd', 'fe4e'])
      for (const after of ['', 'b8'])
        add(hx(0x4d + m) + hx(0x4d + n) + alg + op + after, [1, ...sigs, 32, ...Array(n).fill(48)]);
add('4e98' + '50' + '54' + 'fd', [1, 548, 5777, 32, 48, 48, 48]);

// ROLL (0x7e) linear depth surcharge floor(depth / 32) vs PICK (0x7d, no depth
// surcharge): literal in-range depths across 32-item boundaries, computed /
// out-of-range depths (charged at remaining main.size() - 1), empty stack /
// underflow and unknown state (charged at MAX_STACK_ITEMS = 1000 -> 31 cu).
for (const op of ['7d', '7e']) {
  for (const d of [0, 1, 31, 32, 33, 63, 64, 95, 96]) {
    add('4e'.repeat(40) + lit16(d) + op, Array(60).fill(32));
  }
  for (const n of [1, 2, 32, 33, 34, 64]) {
    add(op, Array(n).fill(32));
    add('60' + op, Array(n).fill(32));
  }
  add('4e'.repeat(35) + '60' + op, Array(35).fill(32));
  add('4e'.repeat(10) + lit16(200) + op, Array(35).fill(32));
  add('4e'.repeat(10) + '4d' + op, Array(35).fill(32));
  add('4e614e64' + op, [16, 32, 32]);
  add('4f69794e' + op + '6a', Array(35).fill(32));
}

// Random programs: stack and numeric operations over a deep stack, with
// conditionals, loops and breaks, where sizes stay known for many steps.
const stackOps = [0x6b, 0x6d, 0x65, 0x70, 0x71, 0x72, 0x73, 0x74, 0x75, 0x76, 0x77, 0x79, 0x7a, 0x7b, 0x7c, 0x7d, 0x7e,
  0x7f, 0x80, 0x81, 0x88, 0x89, 0x8b, 0x8c, 0x8d, 0x8e, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0x9b, 0x9c, 0x9e, 0x9f, 0xa0, 0xa0,
  0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xad, 0xae, 0xb0, 0xb1, 0xb2, 0xb3, 0xb4, 0x83, 0xf9, 0xfa, 0xb7, 0xb8, 0xba, 0xc3, 0xc7, 0xed];
const program = (len, depth, ops) => {
  let s = '';
  for (let i = 0; i < len; i++) {
    const r = rnd(14);
    if (r === 0) s += ['00', '4e', '4f', '50', '51'][rnd(5)];
    else if (r === 1 && depth < 2) s += '61' + program(rnd(4), depth + 1, ops) + (rnd(2) ? '63' + program(rnd(4), depth + 1, ops) : '') + '64';
    else if (r === 2 && depth < 2) s += ['4e', '50', 'c9', 'ca', ''][rnd(5)] + '69' + program(1 + rnd(5), depth + 1, ops) + '6a';
    else s += hx(ops[rnd(ops.length)]);
  }
  return s;
};
for (let i = 0; i < 3000; i++)
  add(program(2 + rnd(14), 0, stackOps), Array.from({ length: 6 + rnd(14) }, () => 1 + rnd(80)), 1 + rnd(3), 1 + rnd(3));
// The same over every opcode with sizes up to the element limit.
for (let i = 0; i < 1000; i++)
  add(program(1 + rnd(10), 0, singles), Array.from({ length: rnd(12) }, () => [1, 16, 17, 32, 33, 64, 100, 1024, 1025, 2000, 8192][rnd(11)]),
    1 + rnd(3), 1 + rnd(3));

// The gallery's BLS, ML-DSA, SHRINCS and modular methods at the argument sizes
// estimateContractCallMaxFee prices and in its default transaction shape
// (three inputs, three outputs), so that client.test.mjs can hold its
// estimate against the node's charge; RsaSigner also at its real width.
for (const { scriptHex, sizes, inputs, outputs } of galleryCalls()) add(scriptHex, sizes, inputs, outputs);

const input = cases.map(([s, z, i, o]) => `${s} ${z.length ? z.join(',') : '-'} ${i} ${o}`).join('\n') + '\n';
const charges = execFileSync(harness, { input, maxBuffer: 1 << 28 }).toString().trim().split('\n');
if (charges.length !== cases.length) throw new Error('harness output does not match its input');
const vectors = cases.flatMap((c, i) => (/^\d+$/.test(charges[i]) ? [[...c, Number(charges[i])]] : []));
const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'node-static-cost.json');
writeFileSync(out, JSON.stringify({
  description: 'Static charge of one invocation under the approved cost schedule, from the lotusd size pass. '
    + 'Each vector is [script hex, argument sizes, input count, output count, charge]. '
    + 'Regenerate with test/node-static-cost/generate.mjs.',
  lotusd: commit,
  vectors,
}).replace(/\],\[/g, '],\n[') + '\n');
console.log(`${vectors.length} vectors written to ${out}`);
