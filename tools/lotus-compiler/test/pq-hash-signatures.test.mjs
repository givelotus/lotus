import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from '@noble/hashes/sha256';
import { blake3 } from '@noble/hashes/blake3';
import { compileContract } from '../dist/generic.js';
import { hex, concat, uint } from '../dist/compiler.js';
import { P03_OPCODES } from '../dist/opcodes.js';
import {
  authenticatedContext,
  evaluateScript,
  evaluateTransaction,
  stateHash,
  vmNumber,
} from '../dist/vm.js';
import { evaluateViewScript, isViewOpcode } from '../dist/view-vm.js';
import { staticInvocationCu } from '../dist/vm-cost.js';
import {
  WOTS_PK_FALLBACK_CU,
  decodeTweakMerkleParams,
  decodeWotsPkParams,
  tweakMerkleFallbackCu,
  tweakMerkleStaticCu,
  wotsPkStaticCu,
} from '../dist/pq-hash.js';

const here = dirname(fileURLToPath(import.meta.url));
const galleryDir = join(here, '..', 'examples', 'gallery');

// ---------------------------------------------------------------------------
// Minimal self-contained BIP 363 v0.2.0 & plain WOTS signers for testing
// ---------------------------------------------------------------------------
function be32(v) {
  const b = new Uint8Array(4);
  b[0] = (v >>> 24) & 0xff;
  b[1] = (v >>> 16) & 0xff;
  b[2] = (v >>> 8) & 0xff;
  b[3] = v & 0xff;
  return b;
}
function be64(v) {
  let x = BigInt(v);
  const b = new Uint8Array(8);
  for (let i = 7; i >= 0; i--) { b[i] = Number(x & 0xffn); x >>= 8n; }
  return b;
}
function be16(v) {
  return Uint8Array.of((v >>> 8) & 0xff, v & 0xff);
}
function adrsPack(height, index, type, w1 = 0, w2 = 0, w3 = 0) {
  return concat(Uint8Array.of(height & 0xff), be64(index), Uint8Array.of(type & 0xff), be32(w1), be32(w2), be32(w3));
}
function sha16(data) { return sha256(data).subarray(0, 16); }
function seedPad16(pkSeed) { return concat(pkSeed, new Uint8Array(48)); }
function tweakF(pkSeed, adrs, m1) { return sha16(concat(seedPad16(pkSeed), adrs, m1)); }
function tweakH(pkSeed, adrs, m2) { return sha16(concat(seedPad16(pkSeed), adrs, m2)); }
function tweakT(pkSeed, adrs, ml) { return sha16(concat(seedPad16(pkSeed), adrs, ml)); }
function chain16(pkSeed, adrsBase, chainIdx, start, steps, x) {
  let node = x;
  for (let s = 0; s < steps; s++) {
    const adrs = adrsBase.slice();
    adrs.set(be32(chainIdx), 14);
    adrs.set(be32(start + s), 18);
    node = tweakF(pkSeed, adrs, node);
  }
  return node;
}
function base2b(bytes, b, outLen) {
  const out = [];
  let acc = 0, bits = 0, i = 0;
  const mask = (1 << b) - 1;
  while (out.length < outLen) {
    while (bits < b) { acc = (acc << 8) | bytes[i++]; bits += 8; }
    bits -= b;
    out.push((acc >>> bits) & mask);
  }
  return out;
}

// WOTS+C (BIP 363 stateful: n=16, b=4, L=32, target_sum=240)
function wotsCKeygen(skSeed, pkSeed, height, index, shape = 0, depth = 4) {
  const tips = new Uint8Array(32 * 16);
  const hashAdrs = adrsPack(height, index, 16);
  for (let i = 0; i < 32; i++) {
    const prfAdrs = adrsPack(height, index, 21, (shape << 24) | (depth << 16), i, 0);
    const sk = tweakF(pkSeed, prfAdrs, skSeed);
    tips.set(chain16(pkSeed, hashAdrs, i, 0, 15, sk), i * 16);
  }
  return tweakT(pkSeed, adrsPack(height, index, 17), tips);
}
function wotsCSign(skSeed, pkSeed, height, index, digest32, shape = 0, depth = 4) {
  const grindPrefix = concat(Uint8Array.of(height), be64(index), Uint8Array.of(22));
  const sp = seedPad16(pkSeed);
  let ctr = -1, idxs = null;
  for (let c = 0; c < 65536; c++) {
    const h = sha16(concat(sp, grindPrefix, digest32, new Uint8Array(8), be16(c)));
    const d = base2b(h, 4, 32);
    if (d.reduce((a, b) => a + b, 0) === 240) { ctr = c; idxs = d; break; }
  }
  assert.ok(ctr >= 0, 'WOTS+C grind failed');
  const sig = new Uint8Array(2 + 32 * 16);
  sig.set(be16(ctr), 0);
  const hashAdrs = adrsPack(height, index, 16);
  for (let i = 0; i < 32; i++) {
    const prfAdrs = adrsPack(height, index, 21, (shape << 24) | (depth << 16), i, 0);
    const sk = tweakF(pkSeed, prfAdrs, skSeed);
    sig.set(chain16(pkSeed, hashAdrs, i, 0, idxs[i], sk), 2 + i * 16);
  }
  return sig;
}

// UXMSS tree (unbalanced FXMSS of depth d: leaves at (254,1), (253,1), ..., (255-d,1), (255-d,0))
function uxmssBuild(skSeed, pkSeed, depth) {
  const leafPk = (h, idx) => wotsCKeygen(skSeed, pkSeed, h, idx, 0, depth);
  // Bottom-up spine at index 0 from height (255 - depth) to 255
  const rightLeaves = new Map(); // height -> leaf pk at index 1
  let cur = leafPk(255 - depth, 0);
  const spine = new Map();
  spine.set(255 - depth, cur);
  for (let h = 255 - depth; h < 255; h++) {
    const r = leafPk(h, 1);
    rightLeaves.set(h, r);
    cur = tweakH(pkSeed, adrsPack(h + 1, 0, 18), concat(cur, r));
    spine.set(h + 1, cur);
  }
  const authFor = (leafHeight, leafIndex) => {
    const d = 255 - leafHeight;
    const auth = new Uint8Array(16 * d);
    if (leafIndex === 1) {
      auth.set(spine.get(leafHeight), 0);
      for (let j = 1; j < d; j++) auth.set(rightLeaves.get(leafHeight + j), j * 16);
    } else {
      for (let j = 0; j < d; j++) auth.set(rightLeaves.get(leafHeight + j), j * 16);
    }
    return auth;
  };
  return { root: cur, authFor };
}

function shrincsStatefulSign(skSeed, pkSeed, slRoot, sfRoot, uxmss, leafHeight, leafIndex, msg32, depth) {
  const r = sha16(concat(skSeed, msg32, Uint8Array.of(leafHeight)));
  const leafId = concat(Uint8Array.of(leafHeight), be64(leafIndex));
  const boundMsg = concat(Uint8Array.of(0, 0), slRoot, msg32);
  const inner = sha256(concat(r, pkSeed, sfRoot, leafId, boundMsg));
  const digest = sha256(concat(r, pkSeed, inner, leafId));
  const wotsSig = wotsCSign(skSeed, pkSeed, leafHeight, leafIndex, digest, 0, depth);
  const authPath = uxmss.authFor(leafHeight, leafIndex);
  return { r, wotsSig, authPath };
}

// Plain untweaked 256-bit WOTS (n=32, b=4, L=67)
function plainWotsKeygenAndSign(seed32, msg32) {
  const tips = new Uint8Array(67 * 32);
  const sks = [];
  for (let i = 0; i < 67; i++) {
    const sk = sha256(concat(seed32, be32(i)));
    sks.push(sk);
    let node = sk;
    for (let j = 0; j < 15; j++) node = sha256(node);
    tips.set(node, i * 32);
  }
  const pk = sha256(tips);
  const msgIdx = base2b(msg32, 4, 64);
  const cs = 64 * 15 - msgIdx.reduce((a, b) => a + b, 0);
  const idxs = [...msgIdx, (cs >> 8) & 15, (cs >> 4) & 15, cs & 15];
  const sig = new Uint8Array(67 * 32);
  for (let i = 0; i < 67; i++) {
    let node = sks[i];
    for (let j = 0; j < idxs[i]; j++) node = sha256(node);
    sig.set(node, i * 32);
  }
  return { pk, sig };
}

// BIP 363 stateless path (SLH-DSA custom params: n=16, d=5, h'=9, a=13, k=10, w=16, len=35)
// For fast test execution we build only the active authentication path on demand,
// using deterministic sibling hashes (exact BIP 363 verification equations).
function buildStatelessFixture(skSeed, pkSeed, sfRoot, msg32) {
  const r = sha16(concat(skSeed, msg32, Uint8Array.of(0xff)));
  // First pick deterministic synthetic sl_root by constructing the signature bottom-up
  // after computing H_msg_sl! To satisfy H_msg_sl(R, pk_seed, sl_root, ...) -> (fors_digest, ti, li)
  // AND hypertree root == sl_root, we compute the real top-level XMSS root for layer 4 first!
  // Wait: computing 512 WOTS-TW keys at layer 4 takes ~0.5s in JS, so let's do the real keygen
  // for layer 4's 1-leaf-modified or real 512-leaf tree? Actually, with 16-byte SHA-256 in JS,
  // 512 * 35 * 15 = 268,800 SHA-256 calls (~0.25s). Even faster: we only need the exact
  // `xmss_pubkey_from_sig` to match `sl_root`, and since `sl_root` is fixed BEFORE `H_msg_sl`,
  // let's compute the real top-layer XMSS tree of height 9? Wait: 268k sha256 in JS is ~150ms!
  // Let's check: or for FORS (height 13), each of 10 trees has 2^13 leaves, but the verifier
  // only checks the 13 siblings in `auth`! We only need `sl_root` to match the final layer 4 root!
  // Even better: in a real signer, `sl_root` is the root of layer 4 (height 9, 512 leaves).
  // Computing 512 WOTS-TW keys takes < 200ms in Node with @noble/hashes! Let's do real layer 4!
  const wotsTwPk = (layer, treeAddr, kpIdx) => {
    const hashAdrs = adrsPack(layer, treeAddr, 0, kpIdx, 0, 0);
    const tips = new Uint8Array(35 * 16);
    for (let i = 0; i < 35; i++) {
      const sk = tweakF(pkSeed, adrsPack(layer, treeAddr, 5, kpIdx, i, 0), skSeed);
      tips.set(chain16(pkSeed, hashAdrs, i, 0, 15, sk), i * 16);
    }
    return tweakT(pkSeed, adrsPack(layer, treeAddr, 1, kpIdx, 0, 0), tips);
  };
  const wotsTwSign = (layer, treeAddr, kpIdx, m16) => {
    const msgIdx = base2b(m16, 4, 32);
    const cs = 32 * 15 - msgIdx.reduce((a, b) => a + b, 0);
    const idxs = [...msgIdx, (cs >> 8) & 15, (cs >> 4) & 15, cs & 15];
    const hashAdrs = adrsPack(layer, treeAddr, 0, kpIdx, 0, 0);
    const sig = new Uint8Array(35 * 16);
    for (let i = 0; i < 35; i++) {
      const sk = tweakF(pkSeed, adrsPack(layer, treeAddr, 5, kpIdx, i, 0), skSeed);
      sig.set(chain16(pkSeed, hashAdrs, i, 0, idxs[i], sk), i * 16);
    }
    return sig;
  };
  const xmssBuildTree = (layer, treeAddr) => {
    const levels = [];
    const leaves = [];
    for (let i = 0; i < 512; i++) leaves.push(wotsTwPk(layer, treeAddr, i));
    levels.push(leaves);
    for (let h = 1; h <= 9; h++) {
      const prev = levels[h - 1];
      const cur = [];
      for (let i = 0; i < prev.length; i += 2) {
        cur.push(tweakH(pkSeed, adrsPack(layer, treeAddr, 2, 0, h, i >> 1), concat(prev[i], prev[i + 1])));
      }
      levels.push(cur);
    }
    const auth = (kpIdx) => {
      const out = new Uint8Array(9 * 16);
      let idx = kpIdx;
      for (let h = 0; h < 9; h++) {
        out.set(levels[h][idx ^ 1], h * 16);
        idx >>= 1;
      }
      return out;
    };
    return { root: levels[9][0], auth };
  };

  // Real layer 4 XMSS root = sl_root
  const topTree = xmssBuildTree(4, 0n);
  const slRoot = topTree.root;

  // H_msg_sl
  const ctxMsg = concat(Uint8Array.of(0, 0), sfRoot, msg32);
  const inner = sha256(concat(r, pkSeed, slRoot, ctxMsg));
  const digest = sha256(concat(r, pkSeed, inner, new Uint8Array(4)));
  const forsDigest = digest.subarray(0, 17);
  let ti0 = 0n;
  for (let i = 17; i < 22; i++) ti0 = (ti0 << 8n) | BigInt(digest[i]);
  ti0 &= (1n << 36n) - 1n;
  const li0 = ((digest[22] << 8) | digest[23]) & 511;

  // FORS (10 trees, height 13): generate valid leaf preimage + deterministic 13 siblings,
  // compute exact FORS roots and T_k -> forsPk
  const forsIdxs = base2b(forsDigest, 13, 10);
  const forsSig = new Uint8Array(10 * 224);
  const forsRoots = new Uint8Array(10 * 16);
  for (let i = 0; i < 10; i++) {
    const treeIdx = i * 8192 + forsIdxs[i];
    const preimage = tweakF(pkSeed, adrsPack(0, ti0, 6, li0, 0, treeIdx), skSeed);
    forsSig.set(preimage, i * 224);
    let node = tweakF(pkSeed, adrsPack(0, ti0, 3, li0, 0, treeIdx), preimage);
    let idx = treeIdx;
    for (let h = 0; h < 13; h++) {
      const sib = sha16(concat(skSeed, be32(i), be32(h), Uint8Array.of(0xaa)));
      forsSig.set(sib, i * 224 + 16 + h * 16);
      const right = (idx & 1) === 1;
      idx >>>= 1;
      node = tweakH(pkSeed, adrsPack(0, ti0, 3, li0, h + 1, idx), right ? concat(sib, node) : concat(node, sib));
    }
    forsRoots.set(node, i * 16);
  }
  const forsPk = tweakT(pkSeed, adrsPack(0, ti0, 4, li0, 0, 0), forsRoots);

  // Hypertree layers 0..4: layers 0..3 build only the active leaf + deterministic siblings
  // (their roots are signed by the layer above); layer 4 signs against real `topTree`!
  const htSig = new Uint8Array(5 * 704);
  let curMsg = forsPk;
  let ti = ti0;
  let li = li0;
  for (let layer = 0; layer < 5; layer++) {
    const wSig = wotsTwSign(layer, ti, li, curMsg);
    htSig.set(wSig, layer * 704);
    let auth;
    if (layer === 4) {
      auth = topTree.auth(li);
      curMsg = topTree.root;
    } else {
      let node = wotsTwPk(layer, ti, li);
      auth = new Uint8Array(9 * 16);
      let idx = li;
      for (let h = 0; h < 9; h++) {
        const sib = sha16(concat(skSeed, Uint8Array.of(layer, h), be64(ti)));
        auth.set(sib, h * 16);
        const right = (idx & 1) === 1;
        idx >>>= 1;
        node = tweakH(pkSeed, adrsPack(layer, ti, 2, 0, h + 1, idx), right ? concat(sib, node) : concat(node, sib));
      }
      curMsg = node;
    }
    htSig.set(auth, layer * 704 + 560);
    li = Number(ti & 511n);
    ti >>= 9n;
  }
  assert.deepEqual(curMsg, slRoot);
  return { slRoot, r, forsSig, htSig };
}

// ---------------------------------------------------------------------------
// 1. Unit tests for WOTS_PK (0xb5) and TWEAK_MERKLE (0xb6) in vm.ts & view-vm.ts
// ---------------------------------------------------------------------------
test('WOTS_PK and TWEAK_MERKLE are assigned pure opcodes with exact bytecode values', () => {
  assert.equal(P03_OPCODES.WOTS_PK.byte, 0xb5);
  assert.equal(P03_OPCODES.WOTS_PK.pops, 5);
  assert.equal(P03_OPCODES.WOTS_PK.pushes, 1);
  assert.equal(P03_OPCODES.TWEAK_MERKLE.byte, 0xb6);
  assert.equal(P03_OPCODES.TWEAK_MERKLE.pops, 5);
  assert.equal(P03_OPCODES.TWEAK_MERKLE.pushes, 1);
  assert.equal(isViewOpcode(0xb5), true);
  assert.equal(isViewOpcode(0xb6), true);
});

test('WOTS_PK and TWEAK_MERKLE execute identically in vm.ts and view-vm.ts across SHA-256 and BLAKE3', () => {
  const skSeed = sha16(Uint8Array.of(1));
  const pkSeed = sha16(Uint8Array.of(2));
  const msg32 = sha256(Uint8Array.of(3));
  const adrsWots = adrsPack(254, 1n, 16);
  const expectedPk = wotsCKeygen(skSeed, pkSeed, 254, 1n, 0, 4);
  const wotsSig = wotsCSign(skSeed, pkSeed, 254, 1n, msg32, 0, 4);

  const wotsScript = Uint8Array.of(0xb5);
  const wotsArgs = [wotsSig, msg32, pkSeed, adrsWots, vmNumber(123048n)];
  const wotsEqScript = concat(Uint8Array.of(0xb5, 16), expectedPk, Uint8Array.of(0x91));
  const vmRes = evaluateScript(wotsEqScript, wotsArgs);
  assert.equal(vmRes.records.length, 0);
  const viewRes = evaluateViewScript(wotsScript, wotsArgs);
  assert.deepEqual(viewRes, expectedPk);

  // TWEAK_MERKLE k=0 with hash_leaf=0 and hash_leaf=1 (BLAKE3, n=32)
  const pkSeed32 = blake3(Uint8Array.of(9));
  const leaf32 = blake3(Uint8Array.of(10));
  const adrs32 = adrsPack(0, 0n, 3, 0, 0, 0);
  const tmScript = Uint8Array.of(0xb6);
  // hash_alg=1 (BLAKE3), n_code=1 (32B), adrs_mode=1, hash_leaf=0 -> 1 | 4 | 8 = 13
  const r0 = evaluateViewScript(tmScript, [leaf32, new Uint8Array(0), pkSeed32, adrs32, vmNumber(13n)]);
  assert.deepEqual(r0, leaf32);
  // hash_leaf=1 -> 13 | 16 = 29
  const r1 = evaluateViewScript(tmScript, [leaf32, new Uint8Array(0), pkSeed32, adrs32, vmNumber(29n)]);
  const expectedLeafHash = blake3(concat(pkSeed32, new Uint8Array(32), adrs32, leaf32));
  assert.deepEqual(r1, expectedLeafHash);
  const tmEqScript = concat(Uint8Array.of(0xb6, 32), expectedLeafHash, Uint8Array.of(0x91));
  evaluateScript(tmEqScript, [leaf32, new Uint8Array(0), pkSeed32, adrs32, vmNumber(29n)]);
});

test('WOTS_PK and TWEAK_MERKLE reject all adversarial parameter and input violations', () => {
  const pkSeed = new Uint8Array(16);
  const adrs22 = new Uint8Array(22);
  const msg32 = new Uint8Array(32);
  const sig514 = new Uint8Array(514);

  // WOTS_PK adversarial params
  for (const badParams of [
    -1n,
    1n << 25n, // bits 25+ set
    2n, // hash_alg=2 reserved
    (3n << 3n) | (1n << 7n), // w_code=3 reserved
    (3n << 5n) | (1n << 7n), // mode=3 reserved
    (2n << 5n), // mode=2 with n_code=0 (16B untweaked forbidden)
    (2n << 5n) | (1n << 2n) | (1n << 7n), // mode=2 with adrs_mode=1
    (1n << 5n) | (1n << 7n), // mode=1 with target_sum=0
    (1n << 5n) | (1n << 7n) | (480n << 9n), // mode=1 with target_sum == L*(w-1)
    (1n << 7n) | (1n << 9n), // mode=0 with nonzero target_sum
  ]) {
    assert.equal(decodeWotsPkParams(badParams), undefined, `expected invalid params ${badParams}`);
    assert.throws(() => evaluateScript(Uint8Array.of(0xb5), [sig514, msg32, pkSeed, adrs22, vmNumber(badParams)]), /invalid WOTS_PK params/);
  }

  // adrs_base[14..21] nonzero
  const badAdrs = new Uint8Array(22);
  badAdrs[21] = 1;
  assert.throws(() => evaluateScript(Uint8Array.of(0xb5), [sig514, msg32, pkSeed, badAdrs, vmNumber(123048n)]), /invalid tweaked WOTS\+C/);

  // adrs_base[9] > 249 for mode=1
  const badType = new Uint8Array(22);
  badType[9] = 250;
  assert.throws(() => evaluateScript(Uint8Array.of(0xb5), [sig514, msg32, pkSeed, badType, vmNumber(123048n)]), /invalid tweaked WOTS\+C/);

  // TWEAK_MERKLE adversarial params and height overflow
  assert.equal(decodeTweakMerkleParams(32n), undefined);
  assert.equal(decodeTweakMerkleParams(2n), undefined);
  // FXMSS height overflow: start_height=255 with k=1
  const adrsOverflow0 = adrsPack(255, 0n, 18);
  assert.throws(() => evaluateScript(Uint8Array.of(0xb6), [pkSeed, pkSeed, pkSeed, adrsOverflow0, vmNumber(0n)]), /height overflow/);
  // XMSS height overflow: start_height=0xffffffff with k=1
  const adrsOverflow1 = adrsPack(0, 0n, 2, 0, 0xffffffff, 0);
  assert.throws(() => evaluateScript(Uint8Array.of(0xb6), [pkSeed, pkSeed, pkSeed, adrsOverflow1, vmNumber(8n)]), /height overflow/);
});

// ---------------------------------------------------------------------------
// 2. Static cost formula & SizePass tests
// ---------------------------------------------------------------------------
test('WOTS_PK and TWEAK_MERKLE static cost formulas match locked design numbers', () => {
  assert.equal(wotsPkStaticCu(decodeWotsPkParams(123048n)), 504n); // BIP 363 WOTS+C
  assert.equal(wotsPkStaticCu(decodeWotsPkParams(136n)), 1074n);   // BIP 363 WOTS-TW
  assert.equal(wotsPkStaticCu(decodeWotsPkParams(76n)), 2082n);    // 67-chain plain WOTS
  assert.equal(WOTS_PK_FALLBACK_CU, 17380n);

  assert.equal(tweakMerkleStaticCu(decodeTweakMerkleParams(0n), 16), 5n);       // UXMSS 1-step
  assert.equal(tweakMerkleStaticCu(decodeTweakMerkleParams(0n), 255 * 16), 513n); // UXMSS 255-step
  assert.equal(tweakMerkleStaticCu(decodeTweakMerkleParams(8n), 9 * 16), 21n); // XMSS 9-step
  assert.equal(tweakMerkleStaticCu(decodeTweakMerkleParams(24n), 13 * 16), 31n); // FORS 13-step + leaf
  assert.equal(tweakMerkleFallbackCu(8192), 1027n);

  // PUSH_16(123048) WOTS_PK -> 18 script bytes + 17 (push) ... wait: PUSH_16 is 17 bytes (0x10 + 16B) + 1B opcode = 18B
  const push16 = (v) => concat(Uint8Array.of(16), vmNumber(v));
  const scriptWotsC = concat(push16(123048n), Uint8Array.of(0xb5));
  // 18 structural + 1 (PUSH_16: 1 + ceil(16/1024)=2) + 504 (WOTS_PK) = 524
  assert.equal(staticInvocationCu(scriptWotsC, [514, 32, 16, 22], 1, 1), 18n + 2n + 504n);

  // Invalid constant in unexecuted IF arm falls back safely to 17,380 cu (no underflow)
  const badWots = concat(Uint8Array.of(0x00, 0x61), push16(2n), Uint8Array.of(0xb5, 0x64));
  const badCu = staticInvocationCu(badWots, [514, 32, 16, 22], 1, 1);
  assert.ok(badCu >= 17380n, `expected fallback >= 17380, got ${badCu}`);
});

// ---------------------------------------------------------------------------
// 3. Proof-of-Sufficiency: Compile, execute, and measure all 4 wallet scripts
// ---------------------------------------------------------------------------
// Helper to build a single-input spend tx and compute its SIGHASH(0)
const CHAIN_ID = sha256(Uint8Array.of(0x42));
const BOB_ROOT = sha256(Uint8Array.of(0xbb));
function makeSpend(art, methodName, outputs, inputValue = 100_000n, inputStateRoot = undefined) {
  const method = art.methods.find(m => m.name === methodName);
  const script = Uint8Array.from(Buffer.from(method.scriptHex, 'hex'));
  const proof = method.proof.map(h => Uint8Array.from(Buffer.from(h, 'hex')));
  const coin = {
    flags: inputStateRoot ? 4 : 0,
    value: inputValue,
    branches: [Uint8Array.from(Buffer.from(art.policy.root, 'hex'))],
    paths: [[0]],
    ...(inputStateRoot ? { stateRoot: inputStateRoot } : {}),
  };
  const buildTx = (args) => ({
    lock: 0n,
    inputs: [{
      flags: 1,
      prevTxid: sha256(Uint8Array.of(0x01)),
      prevIndex: 0,
      sequence: 0xffffffff,
      pathIndex: 0,
      witnesses: [{ script, siblings: proof, arguments: args }],
    }],
    outputs,
  });
  const baseTx = buildTx([]);
  const ctx = authenticatedContext(baseTx, CHAIN_ID, [coin], 0, 0, script, 'spend');
  const msg32 = ctx.signing.messages[0];
  return { script, coin, msg32, evalWith: (args) => evaluateTransaction(buildTx(args), CHAIN_ID, [coin]) };
}

test('Gallery (a)-(d) PQ wallet contracts compile, verify real BIP 363 signatures, and meet all VM bounds', () => {
  const skSeed = sha16(Uint8Array.of(0x11, 0x22));
  const pkSeed = sha16(Uint8Array.of(0x33, 0x44));
  const uxmssDepth = 4;
  const uxmss = uxmssBuild(skSeed, pkSeed, uxmssDepth);
  const sfRoot = uxmss.root;
  const dummySlRoot = sha16(Uint8Array.of(0x55, 0x66));
  const metrics = [];
  const plainOut = [{ flags: 0, value: 99_000n, branches: [BOB_ROOT], paths: [[0]] }];

  // --- (d) Bare one-time-key address: WOTS+C and plain 256-bit WOTS ---
  {
    const src = readFileSync(join(galleryDir, 'pq-wots-onetime.lotus'), 'utf8');
    const adrsBase = adrsPack(254, 1n, 16);
    const expectedPk = wotsCKeygen(skSeed, pkSeed, 254, 1n, 0, uxmssDepth);
    const art = compileContract(src, {
      contract: 'PqWotsCOneTime',
      bindings: { PqWotsCOneTime: { pk_seed: hex(pkSeed), adrs_base: hex(adrsBase), expected_pk: hex(expectedPk) } },
    });
    const sp = makeSpend(art, 'spend', plainOut);
    const sig = wotsCSign(skSeed, pkSeed, 254, 1n, sp.msg32, 0, uxmssDepth);
    const res = sp.evalWith([sig]);
    metrics.push({ name: '(d1) Bare WOTS+C (16B)', scriptBytes: sp.script.length, witnessBytes: sig.length, cu: Number(res.totalCost) });

    const badSig = sig.slice(); badSig[10] ^= 1;
    assert.throws(() => sp.evalWith([badSig]));
  }
  {
    const src = readFileSync(join(galleryDir, 'pq-wots-onetime.lotus'), 'utf8');
    const seed32 = sha256(Uint8Array.of(0x99));
    const { pk } = plainWotsKeygenAndSign(seed32, new Uint8Array(32));
    const art = compileContract(src, {
      contract: 'PqWotsPlainOneTime',
      bindings: { PqWotsPlainOneTime: { expected_pk: hex(pk) } },
    });
    const sp = makeSpend(art, 'spend', plainOut);
    const { sig } = plainWotsKeygenAndSign(seed32, sp.msg32);
    const res = sp.evalWith([sig]);
    metrics.push({ name: '(d2) Bare Plain WOTS (32B)', scriptBytes: sp.script.length, witnessBytes: sig.length, cu: Number(res.totalCost) });
  }

  // --- (b) Stateful SHRINCS wallet with NO on-chain counter ---
  {
    const src = readFileSync(join(galleryDir, 'pq-shrincs-stateful.lotus'), 'utf8');
    const art = compileContract(src, {
      contract: 'PqShrincsStateful',
      bindings: { PqShrincsStateful: { pk_seed: hex(pkSeed), sl_root: hex(dummySlRoot), sf_root: hex(sfRoot) } },
    });
    const sp = makeSpend(art, 'spend', plainOut);
    const leafHeight = 254, leafIndex = 1;
    const { r, wotsSig, authPath } = shrincsStatefulSign(skSeed, pkSeed, dummySlRoot, sfRoot, uxmss, leafHeight, leafIndex, sp.msg32, uxmssDepth);
    const args = [r, vmNumber(BigInt(leafHeight)), vmNumber(BigInt(leafIndex)), wotsSig, authPath];
    const res = sp.evalWith(args);
    const cu255 = staticInvocationCu(sp.script, [16, 16, 16, 514, 255 * 16], 1, 1);
    metrics.push({ name: '(b) Stateful SHRINCS no-counter (#0)', scriptBytes: sp.script.length, witnessBytes: args.reduce((a, b) => a + b.length, 0), cu: Number(res.totalCost) });
    metrics.push({ name: '(b) Stateful SHRINCS no-counter (d=255)', scriptBytes: sp.script.length, witnessBytes: 16 + 16 + 16 + 514 + 255 * 16, cu: Number(cu255) });
  }

  // --- (a) Stateful SHRINCS wallet WITH on-chain counter (STATEVERIFY + ENFORCEOUTPUT) ---
  {
    const src = readFileSync(join(galleryDir, 'pq-shrincs-stateful-counter.lotus'), 'utf8');
    const art = compileContract(src, {
      contract: 'PqShrincsStatefulCounter',
      bindings: {
        PqShrincsStatefulCounter: {
          pk_seed: hex(pkSeed), sl_root: hex(dummySlRoot), sf_root: hex(sfRoot), uxmss_depth: BigInt(uxmssDepth),
        },
      },
    });
    const initState = stateHash([vmNumber(0n)]);
    const nextVal = 80_000n;
    const leafHeight = 254, leafIndex = 1; // depth=1, ord = 2*1 - 1 = 1 >= 0, next_ord = 2
    const nextState = stateHash([vmNumber(2n)]);
    const contOuts = [
      { flags: 4, value: nextVal, branches: [Uint8Array.from(Buffer.from(art.policy.root, 'hex'))], paths: [[0]], stateRoot: nextState },
      { flags: 0, value: 19_000n, branches: [BOB_ROOT], paths: [[0]] },
    ];
    const spCont = makeSpend(art, 'spend_continue', contOuts, 100_000n, initState);
    const { r, wotsSig, authPath } = shrincsStatefulSign(skSeed, pkSeed, dummySlRoot, sfRoot, uxmss, leafHeight, leafIndex, spCont.msg32, uxmssDepth);
    const args = [vmNumber(0n), r, vmNumber(BigInt(leafHeight)), vmNumber(BigInt(leafIndex)), wotsSig, authPath, vmNumber(nextVal)];
    const res = spCont.evalWith(args);
    const cu255 = staticInvocationCu(spCont.script, [16, 16, 16, 16, 514, 255 * 16, 16], 1, 2);
    metrics.push({ name: '(a) Stateful SHRINCS + counter (#0)', scriptBytes: spCont.script.length, witnessBytes: args.reduce((a, b) => a + b.length, 0), cu: Number(res.totalCost) });
    metrics.push({ name: '(a) Stateful SHRINCS + counter (d=255)', scriptBytes: spCont.script.length, witnessBytes: 16 * 5 + 514 + 255 * 16, cu: Number(cu255) });

    // Stale ordinal replay (ord=1 < on_chain_ord=2) MUST reject
    const drainOut = [{ flags: 0, value: 79_000n, branches: [BOB_ROOT], paths: [[0]] }];
    const spDrain = makeSpend(art, 'drain', drainOut, nextVal, nextState);
    assert.throws(() => spDrain.evalWith([vmNumber(2n), r, vmNumber(BigInt(leafHeight)), vmNumber(BigInt(leafIndex)), wotsSig, authPath]));

    // Terminal drain at spend #1 (leafHeight=253, leafIndex=1 -> ord=3 >= 2) MUST succeed
    const dHeight = 253, dIndex = 1;
    const dSig = shrincsStatefulSign(skSeed, pkSeed, dummySlRoot, sfRoot, uxmss, dHeight, dIndex, spDrain.msg32, uxmssDepth);
    spDrain.evalWith([vmNumber(2n), dSig.r, vmNumber(BigInt(dHeight)), vmNumber(BigInt(dIndex)), dSig.wotsSig, dSig.authPath]);
    assert.ok(spDrain.script.length < 10_000);
  }

  // --- (c) Full stateless BIP 363 fallback in script ---
  {
    const src = readFileSync(join(galleryDir, 'pq-shrincs-stateless.lotus'), 'utf8');
    const tmpFix = buildStatelessFixture(skSeed, pkSeed, sfRoot, new Uint8Array(32));
    const slRoot = tmpFix.slRoot;
    const art = compileContract(src, {
      contract: 'PqShrincsStateless',
      bindings: { PqShrincsStateless: { pk_seed: hex(pkSeed), sl_root: hex(slRoot), sf_root: hex(sfRoot) } },
    });
    const sp = makeSpend(art, 'spend_stateless', plainOut);
    const { r, forsSig, htSig } = buildStatelessFixture(skSeed, pkSeed, sfRoot, sp.msg32);
    const args = [r, forsSig, htSig];
    const res = sp.evalWith(args);
    metrics.push({ name: '(c) Stateless BIP 363 fallback', scriptBytes: sp.script.length, witnessBytes: args.reduce((a, b) => a + b.length, 0), cu: Number(res.totalCost) });

    const badHt = htSig.slice(); badHt[100] ^= 1;
    assert.throws(() => sp.evalWith([r, forsSig, badHt]));
  }

  for (const m of metrics) {
    assert.ok(m.scriptBytes <= 10_000, `${m.name} script ${m.scriptBytes} > 10000`);
    assert.ok(m.cu <= 1_000_000, `${m.name} cu ${m.cu} > 1000000`);
  }
  console.log('\n=== Part A Proof-of-Sufficiency Gallery Metrics (origin/main, no SLICE/SPLICE) ===');
  for (const m of metrics) {
    const speedup = (86734 / m.cu).toFixed(1);
    const pct = ((m.cu / 1_000_000) * 100).toFixed(2);
    console.log(`  ${m.name.padEnd(40)} | script=${String(m.scriptBytes).padStart(5)} B | witness=${String(m.witnessBytes).padStart(5)} B | cu=${String(m.cu).padStart(6)} (${pct}% cap, ${speedup}x vs 86,734 cu)`);
  }
});
