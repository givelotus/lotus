// Post-quantum: Winternitz one-time signature (w = 16, n = 32, SHA-256,
// 67 chains) verified in script with two nested loops. The public key is a
// hash chain over the 67 chain ends so the accumulator keeps a fixed size
// (an accumulating CAT would make the size pass give up). In a contract the
// message is `0 SIGHASH`; here it is an argument so the test can vary it.
import { sha256 } from '@noble/hashes/sha256';
import { OP, asm, cost, run } from './asm.mjs';
import { record, saveResults } from './lib.mjs';

const nib = (msg, i) => (i % 2 === 0 ? msg[i >> 1] & 15 : msg[i >> 1] >> 4);
function digits(msg) {
  const d = [];
  for (let i = 0; i < 64; i++) d.push(nib(msg, i));
  const cs = d.reduce((a, m) => a + 15 - m, 0);
  for (let k = 0; k < 3; k++) d.push((cs >> (4 * k)) & 15);
  return d;
}
const H = (x, n) => { for (let i = 0; i < n; i++) x = sha256(x); return x; };
function keygen(seed) {
  const sk = Array.from({ length: 67 }, (_, i) => sha256(new Uint8Array([...seed, i])));
  let acc = new Uint8Array(32);
  for (const s of sk) acc = sha256(new Uint8Array([...acc, ...H(s, 15)]));
  return { sk, pk: acc };
}
const sign = (sk, msg) => new Uint8Array(digits(msg).flatMap((m, i) => [...H(sk[i], m)]));

const msgNibble = [ // [.. i] -> [.. i m]   (msg at depth 4 after i is pushed: i acc cs pk msg)
  4n, 'PICK', 'OVER', 'NEGATIVE_ONE', 'MULPOW2', 'SPLIT', 'NIP', 'ONE', 'SPLIT', 'DROP',
  Uint8Array.of(0), 'CAT', 'BIN2NUM', 'OVER', 2n, 'MOD', 'IF', -4n, 'MULPOW2', 'ELSE', 16n, 'MOD', 'ENDIF',
];
const script = asm([
  // args: sig(2144) msg(32) pk(32)
  'ZERO', // cs
  64n, 'ENUMERATE', // [sig msg pk cs i]
  3n, 'PICK', 'OVER', 'NEGATIVE_ONE', 'MULPOW2', 'SPLIT', 'NIP', 'ONE', 'SPLIT', 'DROP',
  Uint8Array.of(0), 'CAT', 'BIN2NUM', 'SWAP', 2n, 'MOD', 'IF', -4n, 'MULPOW2', 'ELSE', 16n, 'MOD', 'ENDIF',
  15n, 'SWAP', 'SUB', 'ADD',
  'ENDENUMERATE',
  new Uint8Array(32), // acc
  67n, 'ENUMERATE', // [sig msg pk cs acc i]
  'DUP', 64n, 'LESSTHAN', 'IF', ...msgNibble,
  'ELSE', 2n, 'PICK', 'OVER', 64n, 'SUB', 4n, 'MUL', 'NEGATE', 'MULPOW2', 16n, 'MOD', 'ENDIF',
  15n, 'SWAP', 'SUB', // [.. acc i cnt]
  6n, 'PICK', 2n, 'PICK', 32n, 'MUL', 'SPLIT', 'NIP', 32n, 'SPLIT', 'DROP', // [.. i cnt v]
  15n, 'ENUMERATE', 2n, 'PICK', 'LESSTHAN', 'IF', 'SHA256', 'ENDIF', 'ENDENUMERATE',
  'NIP', 'NIP', 'CAT', 'SHA256',
  'ENDENUMERATE',
  'NIP', 'EQUALVERIFY', '2DROP', 'ONE',
]);

const { sk, pk } = keygen(new Uint8Array([1, 2, 3]));
const msg = sha256(new TextEncoder().encode('spend this coin'));
const sig = sign(sk, msg);
const ok = run(script, [sig, msg, pk]);
const forged = run(script, [sig, sha256(new TextEncoder().encode('another message')), pk]);
const cu = cost(script, [sig, msg, pk]);
const hashes = 67 * 15;
console.log({ ok, forged: forged.ok, cu, bytes: script.length, perHashStep: cu / hashes });
// SLH-DSA-SHA2-128s verification is about 2,100 SHA-256 calls (FORS 14x13,
// 7 hypertree layers of 35 WOTS chains averaging 7.5 steps plus 9 auth-path
// hashes); priced at the measured cost per loop-step hash.
const slh = Math.round(2_100 * (cu / hashes));
record({ name: 'WOTS (w=16) one-time signature verify in script', pass: ok.ok, reject: !forged.ok,
  budget: [{ method: 'verify', scriptBytes: script.length, staticCu: cu }],
  note: ok.error ?? `${cu} cu static (${hashes} hash steps charged), sig 2,144 B; SLH-DSA-128s estimate ${slh} cu` });
saveResults('results-pq.json');
