// Keccak-256 in script (absent as an opcode): Ethereum address from an
// uncompressed secp256k1 public key, then an Ethereum personal_sign style
// ECDSA check with CHECKDATASIG profile 3. Keccak-f[1600] is generated from
// XOR/AND/INVERT/RAWLEFTBITSHIFT/OR on 8-byte little-endian lanes, looped 24
// times with the round constant taken from a table by index.
import { keccak_256 } from '@noble/hashes/sha3';
import { secp256k1 } from '@noble/curves/secp256k1';
import { OP, asm, num, push, cost, run } from './asm.mjs';
import { Gen } from './stackgen.mjs';
import { record, saveResults } from './lib.mjs';

const R = [ // rotation offsets r[x][y]
  [0, 36, 3, 41, 18], [1, 44, 10, 45, 2], [62, 6, 43, 15, 61], [28, 55, 25, 21, 56], [27, 20, 39, 8, 14]];
const RC = [0x1n, 0x8082n, 0x800000000000808an, 0x8000000080008000n, 0x808bn, 0x80000001n, 0x8000000080008081n,
  0x8000000000008009n, 0x8an, 0x88n, 0x80008009n, 0x8000000an, 0x8000808bn, 0x800000000000008bn, 0x8000000000008089n,
  0x8000000000008003n, 0x8000000000008002n, 0x8000000000000080n, 0x800an, 0x800000008000000an, 0x8000000080008081n,
  0x8000000000008080n, 0x80000001n, 0x8000000080008008n];
const le8 = (x) => { const o = new Uint8Array(8); for (let i = 0; i < 8; i++) o[i] = Number((x >> BigInt(8 * i)) & 255n); return o; };
const rcTable = new Uint8Array(RC.flatMap((r) => [...le8(r)]));

// Loop body: stack [A0..A24, idx]. Leaves [A0'..A24'].
function roundBody() {
  const lanes = Array.from({ length: 25 }, (_, i) => i);
  const g = new Gen([...lanes, 'idx']);
  const xor = (a, b) => g.op([OP.XOR], [a, b]);
  const shl = (a, k) => g.op([...num(k), OP.RAWLEFTBITSHIFT], [a]);
  const rot = (a, k) => (k === 0 ? a : g.op([OP.OR], [shl(a, k), shl(a, k - 64)]));
  // RC by index. A table lookup with SPLIT would give the result the bound of
  // the whole table (the size pass keeps the source bound for SPLIT pieces),
  // which widens every lane to MAX_ELEMENT_BYTES; select with IF arms instead.
  const sel = [...push(new Uint8Array(8)), OP.SWAP];
  RC.forEach((r, i) => sel.push(OP.DUP, ...num(i), OP.NUMEQUAL, OP.IF, OP.SWAP, ...push(le8(r)), OP.XOR, OP.SWAP, OP.ENDIF));
  sel.push(OP.DROP);
  const rcv = g.op(sel, ['idx']);
  const A = (x, y) => lanes[x + 5 * y];
  const C = [0, 1, 2, 3, 4].map((x) => xor(xor(xor(xor(A(x, 0), A(x, 1)), A(x, 2)), A(x, 3)), A(x, 4)));
  const D = [0, 1, 2, 3, 4].map((x) => xor(C[(x + 4) % 5], rot(C[(x + 1) % 5], 1)));
  const B = new Array(25);
  for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) {
    B[y + 5 * ((2 * x + 3 * y) % 5)] = rot(xor(A(x, y), D[x]), R[x][y]);
  }
  const out = new Array(25);
  for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) {
    const notb = g.op([OP.INVERT], [B[((x + 1) % 5) + 5 * y]]);
    out[x + 5 * y] = xor(B[x + 5 * y], g.op([OP.AND], [notb, B[((x + 2) % 5) + 5 * y]]));
  }
  out[0] = xor(out[0], rcv);
  return g.emit(out);
}

const body = roundBody();
export { body };
if (process.env.DBG) { const l = Array.from({length:25},()=>new Uint8Array(8)); console.log('body once', cost(Uint8Array.from([OP.ONE, ...body, ...Array(25).fill(OP.DROP), OP.ONE]), l), 'loop1', cost(Uint8Array.from([...num(1), OP.ENUMERATE, ...body, OP.ENDENUMERATE, ...Array(25).fill(OP.DROP), OP.ONE]), l)); process.exit(0); }
const permute = [...num(24), OP.ENUMERATE, ...body, OP.ENDENUMERATE];

// Simpler and exact: build lanes by repeated SPLIT keeping the remainder on top.
function absorb(msgLen, suffix) {
  const pad = new Uint8Array(136 - msgLen); pad[0] = suffix; pad[pad.length - 1] |= 0x80;
  // All 25 lanes come from one 200-byte SPLIT source so they share one size
  // bound; mixing 8-byte constant lanes with SPLIT pieces (which keep the
  // source's bound) makes the loop widen every lane to MAX_ELEMENT_BYTES.
  const code = [...push(pad), OP.CAT, ...push(new Uint8Array(64)), OP.CAT];
  for (let i = 0; i < 24; i++) code.push(...num(8), OP.SPLIT); // [L0 .. L24]
  return code;
}
// squeeze: stack [L0..L24] -> 32-byte digest
const squeeze = [];
for (let i = 0; i < 21; i++) squeeze.push(OP.DROP); // drop L24..L4
squeeze.push(OP.CAT, OP.CAT, OP.CAT); // L0||L1||L2||L3? CAT order: (L2 L3)->L2L3 ...
// Correct order: stack [L0 L1 L2 L3]; CAT -> [L0 L1 L2L3]; CAT -> [L0 L1L2L3]; CAT -> [L0L1L2L3]

// ---- Script 1: ethereum address check. args: pubkey64 (x||y, big-endian), address20
const addrScript = Uint8Array.from([
  ...num(1), OP.PICK, // copy pubkey
  ...absorb(64, 0x01), ...permute, ...squeeze,
  ...num(12), OP.SPLIT, OP.NIP, // last 20 bytes
  OP.EQUALVERIFY, OP.DROP, OP.ONE,
]);
const priv = secp256k1.utils.randomPrivateKey();
const pubU = secp256k1.getPublicKey(priv, false).slice(1); // 64 bytes
const addr = keccak_256(pubU).slice(12);
const okA = run(addrScript, [pubU, addr]);
const badA = run(addrScript, [pubU, addr.map((b, i) => (i === 0 ? b ^ 1 : b))]);
const cuA = cost(addrScript, [pubU, addr]);
console.log('address', okA, badA.ok, cuA, addrScript.length, 'round body bytes', body.length);

// ---- Script 2: personal_sign style check: keccak256("\x19Ethereum Signed Message:\n32" || h)
// digest computed in script; key compressed from the uncompressed one in script; ECDSA profile 3.
// args: sig64 (r||s BE, low-S), h32, pubkey64, address20
const prefix = new TextEncoder().encode('\x19Ethereum Signed Message:\n32');
const ethScript = Uint8Array.from([
  // address check (consumes nothing permanently)
  ...num(1), OP.PICK, ...absorb(64, 0x01), ...permute, ...squeeze, ...num(12), OP.SPLIT, OP.NIP,
  OP.EQUALVERIFY, // stack: sig h pub
  // compress: prefix 02|parity(y) || x ; y last byte is the least significant
  OP.DUP, ...num(32), OP.SPLIT, // sig h pub x y
  ...num(31), OP.SPLIT, OP.NIP, // sig h pub x ylast
  ...push(Uint8Array.of(1)), OP.AND, ...push(Uint8Array.of(2)), OP.OR, // 02|p
  OP.SWAP, OP.CAT, // sig h pub ckey
  OP.NIP, // sig h ckey
  OP.SWAP, ...push(prefix), OP.SWAP, OP.CAT, // sig ckey msg60
  ...absorb(60, 0x01), ...permute, ...squeeze, // sig ckey digest
  OP.SWAP, ...num(3), OP.CHECKDATASIG,
]);
const h = keccak_256(new TextEncoder().encode('hello lotus'));
const digest = keccak_256(new Uint8Array([...prefix, ...h]));
const sig = secp256k1.sign(digest, priv, { lowS: true });
const sig64 = sig.toCompactRawBytes();
const okE = run(ethScript, [sig64, h, pubU, addr]);
const badE = run(ethScript, [sig64, keccak_256(new Uint8Array([1])), pubU, addr]);
const cuE = cost(ethScript, [sig64, h, pubU, addr]);
console.log('personal_sign', okE, badE, cuE, ethScript.length);
record({ name: 'Ethereum address = keccak256(pubkey)[12:] in script', pass: okA.ok, reject: !badA.ok,
  budget: [{ method: 'address', scriptBytes: addrScript.length, staticCu: cuA }], note: okA.error ?? `${cuA} cu, ${addrScript.length} B; one Keccak-f round body ${body.length} B` });
record({ name: 'Ethereum personal_sign verify (2x keccak + ECDSA p3)', pass: okE.ok, reject: !badE.ok,
  budget: [{ method: 'verify', scriptBytes: ethScript.length, staticCu: cuE }], note: okE.error ?? `${cuE} cu, ${ethScript.length} B` });
saveResults('results-keccak.json');
