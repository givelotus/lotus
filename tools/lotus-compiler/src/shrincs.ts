/**
 * BIP 363 (SHRINCS) v0.2.0 signature verification for CHECKDATASIG(VERIFY)
 * and CHECKDATAMULTISIG(VERIFY) algorithms 7 (either), 8 (stateful only),
 * and 9 (stateless only), with empty BIP 363 context: `shrincs_verify` of bitcoin/bips commit
 * 0e04c857ad30c1fd26f7875e1981f64cf35f0c91 (bip-0363/impl/shrincs.py), with
 * Lotus's mode restriction (1 stateful only, 2 stateless only, 0 either).
 *
 * Stateful path: FXMSS of height 255 over WOTS+C leaves. Stateless path:
 * SLH-DSA with 5 layers of 9-level XMSS trees and 10 FORS trees of height
 * 13. Browser-safe (@noble/hashes).
 */
import { sha256 } from '@noble/hashes/sha256';

const N = 16;
const FXMSS_HEIGHT = 255;
const FXMSS_INDEX_BITS = 32;
const WOTS_C_CHAIN_COUNT = 32;
const WOTS_C_CHAINS_SIZE = WOTS_C_CHAIN_COUNT * N; // 512
const WOTS_C_CONSTANT_SUM = 240;

const WOTS_TW_CHAIN_COUNT1 = 32;
const WOTS_TW_CHAIN_COUNT2 = 3;
const WOTS_TW_CHAIN_COUNT = WOTS_TW_CHAIN_COUNT1 + WOTS_TW_CHAIN_COUNT2; // 35
const WOTS_TW_CHAINS_SIZE = WOTS_TW_CHAIN_COUNT * N; // 560
const SPHX_LAYER_COUNT = 5;
const SPHX_XMSS_HEIGHT = 9;
const SPHX_FORS_HEIGHT = 13;
const SPHX_FORS_COUNT = 10;
const SPHX_XMSS_SIG_SIZE = WOTS_TW_CHAINS_SIZE + N * SPHX_XMSS_HEIGHT; // 704
const FORS_DIGEST_SIZE = 17;
const FORS_SIG_SIZE = N * SPHX_FORS_COUNT * (SPHX_FORS_HEIGHT + 1); // 2240

export const SHRINCS_PUBKEY_SIZE = 48;
export const SHRINCS_CTX_MAX = 255;
export const SHRINCS_SF_SIG_MIN_SIZE = 548;
export const SHRINCS_SF_SIG_MAX_SIZE = 4615;
export const SHRINCS_SL_SIG_SIZE = 5777;

const SL_WOTS_TW_HASH = 0;
const SL_WOTS_TW_PK = 1;
const SL_XMSS_TREE = 2;
const SL_FORS_TREE = 3;
const SL_FORS_ROOTS = 4;
const SF_WOTS_C_HASH = 16;
const SF_WOTS_C_PK = 17;
const SF_FXMSS_TREE = 18;
const SF_WOTS_C_GRIND = 22;

function writeBE32(out: Uint8Array, off: number, v: number): void {
  out[off] = (v >>> 24) & 0xff;
  out[off + 1] = (v >>> 16) & 0xff;
  out[off + 2] = (v >>> 8) & 0xff;
  out[off + 3] = v & 0xff;
}

function writeBE64(out: Uint8Array, off: number, v: bigint): void {
  for (let i = 7; i >= 0; i--) {
    out[off + i] = Number(v & 0xffn);
    v >>= 8n;
  }
}

function readBEBigInt(buf: Uint8Array, off: number, len: number): bigint {
  let v = 0n;
  for (let i = 0; i < len; i++) v = (v << 8n) | BigInt(buf[off + i]!);
  return v;
}

function packAdrs(height: number, index: bigint, type: number, w1 = 0, w2 = 0, w3 = 0): Uint8Array {
  const a = new Uint8Array(22);
  a[0] = height & 0xff;
  writeBE64(a, 1, index);
  a[9] = type & 0xff;
  writeBE32(a, 10, w1);
  writeBE32(a, 14, w2);
  writeBE32(a, 18, w3);
  return a;
}

function concatAll(...parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function tweakedHash(seedPad: Uint8Array, adrs: Uint8Array, data: Uint8Array): Uint8Array {
  const buf = new Uint8Array(64 + 22 + data.length);
  buf.set(seedPad, 0);
  buf.set(adrs, 64);
  buf.set(data, 86);
  return sha256(buf).subarray(0, N);
}

function hashPair(seedPad: Uint8Array, adrs: Uint8Array, left: Uint8Array, right: Uint8Array): Uint8Array {
  const buf = new Uint8Array(64 + 22 + 32);
  buf.set(seedPad, 0);
  buf.set(adrs, 64);
  buf.set(left, 86);
  buf.set(right, 86 + N);
  return sha256(buf).subarray(0, N);
}

function base2b4(x: Uint8Array): number[] {
  const out: number[] = [];
  for (let i = 0; i < x.length; i++) {
    out.push(x[i]! >>> 4, x[i]! & 0x0f);
  }
  return out;
}

function base2bFors(x: Uint8Array): number[] {
  const out: number[] = [];
  let j = 0, bits = 0, total = 0;
  for (let k = 0; k < SPHX_FORS_COUNT; k++) {
    while (bits < SPHX_FORS_HEIGHT) {
      total = (total << 8) | x[j++]!;
      bits += 8;
    }
    bits -= SPHX_FORS_HEIGHT;
    out.push(total >>> bits);
    total &= (1 << bits) - 1;
  }
  return out;
}

function eq16(a: Uint8Array, b: Uint8Array): boolean {
  for (let i = 0; i < N; i++) if (a[i] !== b[i]) return false;
  return true;
}

function verifyStateful(
  message: Uint8Array,
  signature: Uint8Array,
  ctx: Uint8Array,
  pkSeed: Uint8Array,
  slRoot: Uint8Array,
  sfRoot: Uint8Array,
): boolean {
  if (signature.length < SHRINCS_SF_SIG_MIN_SIZE || signature.length > SHRINCS_SF_SIG_MAX_SIZE) {
    return false;
  }
  const leafHeight = signature[0]!;
  if (leafHeight >= FXMSS_HEIGHT) return false;
  const leafDepth = FXMSS_HEIGHT - leafHeight;
  const leafIndexSize = Math.floor((Math.min(leafDepth, FXMSS_INDEX_BITS) + 7) / 8);
  const leafIndexBig = readBEBigInt(signature, 17, leafIndexSize);
  if (leafDepth < FXMSS_INDEX_BITS && leafIndexBig >= (1n << BigInt(leafDepth))) {
    return false;
  }
  const fxmssOffset = 17 + leafIndexSize;
  const fxmssSig = signature.subarray(fxmssOffset);
  if (fxmssSig.length !== 2 + WOTS_C_CHAINS_SIZE + leafDepth * N) {
    return false;
  }

  const rBytes = signature.subarray(1, 17);
  const leafTag = new Uint8Array(9);
  leafTag[0] = leafHeight;
  writeBE64(leafTag, 1, leafIndexBig);

  const ctxHdr = new Uint8Array([0, ctx.length]);
  const inner = sha256(concatAll(rBytes, pkSeed, sfRoot, leafTag, ctxHdr, ctx, slRoot, message));
  const msgDigest = sha256(concatAll(rBytes, pkSeed, inner, leafTag));

  const seedPad = new Uint8Array(64);
  seedPad.set(pkSeed, 0);

  const grindBuf = new Uint8Array(64 + 10 + 32 + 8 + 2);
  grindBuf.set(seedPad, 0);
  grindBuf[64] = leafHeight;
  writeBE64(grindBuf, 65, leafIndexBig);
  grindBuf[73] = SF_WOTS_C_GRIND;
  grindBuf.set(msgDigest, 74);
  grindBuf.set(fxmssSig.subarray(0, 2), 114);
  const hashed = sha256(grindBuf).subarray(0, N);
  const indexes = base2b4(hashed);
  let sum = 0;
  for (const idx of indexes) sum += idx;
  if (sum !== WOTS_C_CONSTANT_SUM) return false;

  const tips = new Uint8Array(WOTS_C_CHAINS_SIZE);
  const adrs = packAdrs(leafHeight, leafIndexBig, SF_WOTS_C_HASH);
  for (let i = 0; i < WOTS_C_CHAIN_COUNT; i++) {
    let cur: Uint8Array = fxmssSig.subarray(2 + i * N, 2 + (i + 1) * N);
    writeBE32(adrs, 14, i);
    for (let j = indexes[i]!; j < 15; j++) {
      writeBE32(adrs, 18, j);
      cur = tweakedHash(seedPad, adrs, cur);
    }
    tips.set(cur, i * N);
  }

  let node = tweakedHash(seedPad, packAdrs(leafHeight, leafIndexBig, SF_WOTS_C_PK), tips);
  const auth = fxmssSig.subarray(2 + WOTS_C_CHAINS_SIZE);
  // BigInt shifts: the index is below 2^32, so its ancestor at level 32 and
  // above is 0 (a Number `>>` would take the count mod 32).
  for (let level = 0; level < leafDepth; level++) {
    const anc = leafIndexBig >> BigInt(level);
    const parent = packAdrs(leafHeight + level + 1, anc >> 1n, SF_FXMSS_TREE);
    const sib = auth.subarray(level * N, (level + 1) * N);
    node = (anc & 1n) === 0n ? hashPair(seedPad, parent, node, sib) : hashPair(seedPad, parent, sib, node);
  }
  return eq16(node, sfRoot);
}

function wotsTwPkFromSig(
  seedPad: Uint8Array,
  sig: Uint8Array,
  msg: Uint8Array,
  layer: number,
  treeAddr: bigint,
  kpIdx: number,
): Uint8Array {
  const indexes = base2b4(msg);
  let sum = 0;
  for (let i = 0; i < WOTS_TW_CHAIN_COUNT1; i++) sum += indexes[i]!;
  const checksum = WOTS_TW_CHAIN_COUNT1 * 15 - sum;
  for (let i = 0; i < WOTS_TW_CHAIN_COUNT2; i++) {
    indexes[WOTS_TW_CHAIN_COUNT - 1 - i] = (checksum >>> (4 * i)) & 0x0f;
  }
  const tips = new Uint8Array(WOTS_TW_CHAINS_SIZE);
  const adrs = packAdrs(layer, treeAddr, SL_WOTS_TW_HASH, kpIdx);
  for (let i = 0; i < WOTS_TW_CHAIN_COUNT; i++) {
    let cur: Uint8Array = sig.subarray(i * N, (i + 1) * N);
    writeBE32(adrs, 14, i);
    for (let j = indexes[i]!; j < 15; j++) {
      writeBE32(adrs, 18, j);
      cur = tweakedHash(seedPad, adrs, cur);
    }
    tips.set(cur, i * N);
  }
  return tweakedHash(seedPad, packAdrs(layer, treeAddr, SL_WOTS_TW_PK, kpIdx), tips);
}

function xmssPkFromSig(
  seedPad: Uint8Array,
  kpIdx: number,
  sig: Uint8Array,
  msg: Uint8Array,
  layer: number,
  treeAddr: bigint,
): Uint8Array {
  let node = wotsTwPkFromSig(seedPad, sig.subarray(0, WOTS_TW_CHAINS_SIZE), msg, layer, treeAddr, kpIdx);
  const auth = sig.subarray(WOTS_TW_CHAINS_SIZE);
  for (let k = 0; k < SPHX_XMSS_HEIGHT; k++) {
    const parent = packAdrs(layer, treeAddr, SL_XMSS_TREE, 0, k + 1, kpIdx >>> (k + 1));
    const sib = auth.subarray(k * N, (k + 1) * N);
    node = ((kpIdx >>> k) & 1) === 1 ? hashPair(seedPad, parent, sib, node) : hashPair(seedPad, parent, node, sib);
  }
  return node;
}

function forsPkFromSig(
  seedPad: Uint8Array,
  sig: Uint8Array,
  forsDigest: Uint8Array,
  layer: number,
  treeAddr: bigint,
  kpIdx: number,
): Uint8Array {
  const indexSet = base2bFors(forsDigest);
  const roots = new Uint8Array(SPHX_FORS_COUNT * N);
  const stride = N * (SPHX_FORS_HEIGHT + 1);
  for (let i = 0; i < SPHX_FORS_COUNT; i++) {
    const off = i * stride;
    const treeIdx = (i << SPHX_FORS_HEIGHT) + indexSet[i]!;
    const adrs = packAdrs(layer, treeAddr, SL_FORS_TREE, kpIdx, 0, treeIdx);
    let node = tweakedHash(seedPad, adrs, sig.subarray(off, off + N));
    for (let j = 0; j < SPHX_FORS_HEIGHT; j++) {
      writeBE32(adrs, 14, j + 1);
      writeBE32(adrs, 18, treeIdx >>> (j + 1));
      const sib = sig.subarray(off + (j + 1) * N, off + (j + 2) * N);
      node = ((treeIdx >>> j) & 1) === 1 ? hashPair(seedPad, adrs, sib, node) : hashPair(seedPad, adrs, node, sib);
    }
    roots.set(node, i * N);
  }
  return tweakedHash(seedPad, packAdrs(layer, treeAddr, SL_FORS_ROOTS, kpIdx), roots);
}

function verifyStateless(
  message: Uint8Array,
  signature: Uint8Array,
  ctx: Uint8Array,
  pkSeed: Uint8Array,
  slRoot: Uint8Array,
  sfRoot: Uint8Array,
): boolean {
  if (signature.length !== SHRINCS_SL_SIG_SIZE) return false;
  const rBytes = signature.subarray(1, 17);
  const forsSig = signature.subarray(17, 17 + FORS_SIG_SIZE);
  const htSig = signature.subarray(17 + FORS_SIG_SIZE);

  const ctxHdr = new Uint8Array([0, ctx.length]);
  const inner = sha256(concatAll(rBytes, pkSeed, slRoot, ctxHdr, ctx, sfRoot, message));
  const digest = sha256(concatAll(rBytes, pkSeed, inner, new Uint8Array(4)));

  const forsDigest = digest.subarray(0, FORS_DIGEST_SIZE);
  let treeIdx = readBEBigInt(digest, FORS_DIGEST_SIZE, 5) & ((1n << 36n) - 1n);
  let leafIdx = Number(readBEBigInt(digest, FORS_DIGEST_SIZE + 5, 2) & ((1n << 9n) - 1n));

  const seedPad = new Uint8Array(64);
  seedPad.set(pkSeed, 0);

  let cur = forsPkFromSig(seedPad, forsSig, forsDigest, 0, treeIdx, leafIdx);
  for (let j = 0; j < SPHX_LAYER_COUNT; j++) {
    const layerSig = htSig.subarray(j * SPHX_XMSS_SIG_SIZE, (j + 1) * SPHX_XMSS_SIG_SIZE);
    cur = xmssPkFromSig(seedPad, leafIdx, layerSig, cur, j, treeIdx);
    leafIdx = Number(treeIdx & ((1n << BigInt(SPHX_XMSS_HEIGHT)) - 1n));
    treeIdx >>= BigInt(SPHX_XMSS_HEIGHT);
  }
  return eq16(cur, slRoot);
}

export function verifyShrincs(
  message: Uint8Array,
  signature: Uint8Array,
  ctx: Uint8Array,
  pubkey: Uint8Array,
  mode = 0,
): boolean {
  if ((mode !== 0 && mode !== 1 && mode !== 2) || pubkey.length !== SHRINCS_PUBKEY_SIZE ||
    ctx.length > SHRINCS_CTX_MAX || signature.length === 0) {
    return false;
  }
  const pkSeed = pubkey.subarray(0, 16);
  const slRoot = pubkey.subarray(16, 32);
  const sfRoot = pubkey.subarray(32, 48);
  const indicator = signature[0]!;
  if (indicator === FXMSS_HEIGHT) {
    if (mode === 1) return false;
    return verifyStateless(message, signature, ctx, pkSeed, slRoot, sfRoot);
  }
  if (mode === 2) return false;
  return verifyStateful(message, signature, ctx, pkSeed, slRoot, sfRoot);
}
