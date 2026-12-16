/**
 * Generic hash-based post-quantum signature primitives (`WOTS_PK` 0xb5 and
 * `TWEAK_MERKLE` 0xb6) shared by `vm.ts`, `view-vm.ts`, and `vm-cost.ts`.
 */
import { sha256 } from '@noble/hashes/sha256';
import { blake3 } from '@noble/hashes/blake3';

export type WotsPkParams = {
  readonly hashAlg: 0 | 1;
  readonly n: 16 | 32;
  readonly b: 2 | 4 | 8;
  readonly w: 4 | 16 | 256;
  readonly mode: 0 | 1 | 2;
  readonly adrsMode: 0 | 1;
  readonly targetSum: number;
  readonly len1: number;
  readonly len2: number;
  readonly L: number;
};

export type TweakMerkleParams = {
  readonly hashAlg: 0 | 1;
  readonly n: 16 | 32;
  readonly adrsMode: 0 | 1;
  readonly hashLeaf: 0 | 1;
};

const W_BITS: readonly (2 | 4 | 8)[] = [2, 4, 8];

export function decodeWotsPkParams(raw: bigint): WotsPkParams | undefined {
  if (raw < 0n || raw > 0x1ffffffn) return undefined;
  const p = Number(raw);
  const hashAlg = p & 3;
  if (hashAlg !== 0 && hashAlg !== 1) return undefined;
  const nCode = (p >> 2) & 1;
  const n: 16 | 32 = nCode === 0 ? 16 : 32;
  const wCode = (p >> 3) & 3;
  if (wCode > 2) return undefined;
  const b = W_BITS[wCode]!;
  const w = (1 << b) as 4 | 16 | 256;
  const mode = (p >> 5) & 3;
  if (mode > 2) return undefined;
  const adrsMode = (p >> 7) & 3;
  if (adrsMode > 1) return undefined;
  if ((adrsMode === 0) !== (mode === 2)) return undefined;
  if (mode === 2 && nCode !== 1) return undefined;
  const targetSum = (p >> 9) & 0xffff;

  const len1 = (8 * n) / b;
  if (mode === 1) {
    const maxSum = len1 * (w - 1);
    if (targetSum < 1 || targetSum > maxSum - 1) return undefined;
    return { hashAlg: hashAlg as 0 | 1, n, b, w, mode: 1, adrsMode: adrsMode as 0 | 1, targetSum, len1, len2: 0, L: len1 };
  }
  if (targetSum !== 0) return undefined;
  const maxCs = len1 * (w - 1);
  const bitLen = maxCs.toString(2).length;
  const len2 = Math.ceil(bitLen / b);
  return {
    hashAlg: hashAlg as 0 | 1,
    n,
    b,
    w,
    mode: mode as 0 | 2,
    adrsMode: adrsMode as 0 | 1,
    targetSum,
    len1,
    len2,
    L: len1 + len2,
  };
}

export function decodeTweakMerkleParams(raw: bigint): TweakMerkleParams | undefined {
  if (raw < 0n || raw > 31n) return undefined;
  const p = Number(raw);
  const hashAlg = p & 3;
  if (hashAlg !== 0 && hashAlg !== 1) return undefined;
  const n: 16 | 32 = ((p >> 2) & 1) === 0 ? 16 : 32;
  const adrsMode = ((p >> 3) & 1) as 0 | 1;
  const hashLeaf = ((p >> 4) & 1) as 0 | 1;
  return { hashAlg: hashAlg as 0 | 1, n, adrsMode, hashLeaf };
}

export const WOTS_PK_FALLBACK_CU = 17_380n;

export function wotsPkStaticCu(params: WotsPkParams): bigint {
  const cT = Math.ceil((22 + params.L * params.n + 9) / 64);
  const sMax = params.mode === 1
    ? params.L * (params.w - 1) - params.targetSum
    : params.L * (params.w - 1);
  const grind = params.mode === 1 ? 1 : 0;
  return BigInt(4 + 2 * (sMax + cT + grind));
}

export function tweakMerkleStaticCu(params: TweakMerkleParams, proofBound: number): bigint {
  const stepCost = params.n === 32 ? 4 : 2;
  const steps = Math.min(255, Math.floor(proofBound / params.n)) + params.hashLeaf;
  return BigInt(3 + stepCost * steps);
}

export function tweakMerkleFallbackCu(proofBound: number): bigint {
  const steps = Math.min(255, Math.floor(proofBound / 16)) + 1;
  return BigInt(3 + 4 * steps);
}

function hashN(hashAlg: 0 | 1, n: 16 | 32, data: Uint8Array): Uint8Array {
  const digest = hashAlg === 0 ? sha256(data) : blake3(data);
  return n === 32 ? digest : digest.subarray(0, 16);
}

function base2b(x: Uint8Array, b: 2 | 4 | 8, outLen: number): number[] {
  const out: number[] = new Array(outLen);
  let idx = 0;
  if (b === 8) {
    for (let i = 0; i < outLen; i++) out[i] = x[i]!;
    return out;
  }
  if (b === 4) {
    for (let i = 0; i < x.length && idx < outLen; i++) {
      const byte = x[i]!;
      out[idx++] = (byte >> 4) & 0x0f;
      if (idx < outLen) out[idx++] = byte & 0x0f;
    }
    return out;
  }
  // b === 2
  for (let i = 0; i < x.length && idx < outLen; i++) {
    const byte = x[i]!;
    out[idx++] = (byte >> 6) & 0x03;
    if (idx < outLen) out[idx++] = (byte >> 4) & 0x03;
    if (idx < outLen) out[idx++] = (byte >> 2) & 0x03;
    if (idx < outLen) out[idx++] = byte & 0x03;
  }
  return out;
}

function writeBe32(buf: Uint8Array, offset: number, val: number): void {
  buf[offset] = (val >>> 24) & 0xff;
  buf[offset + 1] = (val >>> 16) & 0xff;
  buf[offset + 2] = (val >>> 8) & 0xff;
  buf[offset + 3] = val & 0xff;
}

function readBe32(buf: Uint8Array, offset: number): number {
  return (
    ((buf[offset]! << 24) |
      (buf[offset + 1]! << 16) |
      (buf[offset + 2]! << 8) |
      buf[offset + 3]!) >>>
    0
  );
}

function writeBe64(buf: Uint8Array, offset: number, val: bigint): void {
  let v = val;
  for (let i = 7; i >= 0; i--) {
    buf[offset + i] = Number(v & 0xffn);
    v >>= 8n;
  }
}

function readBe64(buf: Uint8Array, offset: number): bigint {
  let v = 0n;
  for (let i = 0; i < 8; i++) v = (v << 8n) | BigInt(buf[offset + i]!);
  return v;
}

function adrsTailZero(adrs: Uint8Array): boolean {
  for (let i = 14; i < 22; i++) if (adrs[i] !== 0) return false;
  return true;
}

export function evalWotsPk(
  sig: Uint8Array,
  msg: Uint8Array,
  pkSeed: Uint8Array,
  adrsBase: Uint8Array,
  rawParams: bigint,
  fail: (reason: string) => never,
): Uint8Array {
  const params = decodeWotsPkParams(rawParams);
  if (!params) fail('invalid WOTS_PK params');
  const { hashAlg, n, b, w, mode, targetSum, len1, len2, L } = params;

  if (mode === 2) {
    if (pkSeed.length !== 0 || adrsBase.length !== 0 || msg.length !== 32 || sig.length !== L * 32) {
      fail('invalid untweaked WOTS_PK operands');
    }
  } else if (mode === 0) {
    if (
      pkSeed.length !== n ||
      adrsBase.length !== 22 ||
      !adrsTailZero(adrsBase) ||
      adrsBase[9]! > 254 ||
      msg.length !== n ||
      sig.length !== L * n
    ) {
      fail('invalid tweaked WOTS-TW operands');
    }
  } else {
    if (
      pkSeed.length !== n ||
      adrsBase.length !== 22 ||
      !adrsTailZero(adrsBase) ||
      adrsBase[9]! > 249 ||
      msg.length !== 32 ||
      sig.length !== 2 + L * n
    ) {
      fail('invalid tweaked WOTS+C operands');
    }
  }

  let indexes: number[];
  const seedPad = mode === 2 ? undefined : new Uint8Array(64);
  if (seedPad) seedPad.set(pkSeed, 0);

  if (mode === 1) {
    const grindInput = new Uint8Array(64 + 10 + 32 + 8 + 2);
    grindInput.set(seedPad!, 0);
    grindInput.set(adrsBase.subarray(0, 9), 64);
    grindInput[64 + 9] = (adrsBase[9]! + 6) & 0xff;
    grindInput.set(msg, 64 + 10);
    // bytes [64+42 .. 64+49] are zero
    grindInput[64 + 50] = sig[0]!;
    grindInput[64 + 51] = sig[1]!;
    const hashed = hashN(hashAlg, n, grindInput);
    indexes = base2b(hashed, b, L);
    let sum = 0;
    for (let i = 0; i < L; i++) sum += indexes[i]!;
    if (sum !== targetSum) fail('WOTS+C constant-sum mismatch');
  } else {
    const msgIdx = base2b(msg, b, len1);
    let sum = 0;
    for (let i = 0; i < len1; i++) sum += msgIdx[i]!;
    const cs = len1 * (w - 1) - sum;
    indexes = new Array(L);
    for (let i = 0; i < len1; i++) indexes[i] = msgIdx[i]!;
    for (let i = 0; i < len2; i++) {
      indexes[len1 + len2 - 1 - i] = (cs >>> (b * i)) & (w - 1);
    }
  }

  const sigOffset = mode === 1 ? 2 : 0;
  const tips = new Uint8Array(L * n);

  if (mode === 2) {
    for (let i = 0; i < L; i++) {
      let node: Uint8Array = sig.subarray(sigOffset + i * n, sigOffset + (i + 1) * n);
      for (let j = indexes[i]!; j < w - 1; j++) {
        node = hashN(hashAlg, n, node);
      }
      tips.set(node, i * n);
    }
    return hashN(hashAlg, n, tips);
  }

  const stepBuf = new Uint8Array(64 + 22 + n);
  stepBuf.set(seedPad!, 0);
  stepBuf.set(adrsBase, 64);

  for (let i = 0; i < L; i++) {
    let node: Uint8Array = sig.subarray(sigOffset + i * n, sigOffset + (i + 1) * n);
    writeBe32(stepBuf, 64 + 14, i);
    for (let j = indexes[i]!; j < w - 1; j++) {
      writeBe32(stepBuf, 64 + 18, j);
      stepBuf.set(node, 64 + 22);
      node = hashN(hashAlg, n, stepBuf);
    }
    tips.set(node, i * n);
  }

  const pkBuf = new Uint8Array(64 + 22 + L * n);
  pkBuf.set(seedPad!, 0);
  pkBuf.set(adrsBase, 64);
  pkBuf[64 + 9] = (adrsBase[9]! + 1) & 0xff;
  // bytes 64+14..64+21 are already 0 (validated above)
  pkBuf.set(tips, 64 + 22);
  return hashN(hashAlg, n, pkBuf);
}

export function evalTweakMerkle(
  leaf: Uint8Array,
  authPath: Uint8Array,
  pkSeed: Uint8Array,
  adrsBase: Uint8Array,
  rawParams: bigint,
  fail: (reason: string) => never,
): Uint8Array {
  const params = decodeTweakMerkleParams(rawParams);
  if (!params) fail('invalid TWEAK_MERKLE params');
  const { hashAlg, n, adrsMode, hashLeaf } = params;

  if (
    leaf.length !== n ||
    pkSeed.length !== n ||
    adrsBase.length !== 22 ||
    authPath.length % n !== 0
  ) {
    fail('invalid TWEAK_MERKLE operands');
  }

  const k = authPath.length / n;
  if (k > 255) fail('TWEAK_MERKLE auth_path exceeds 255 steps');

  let startHeight: bigint;
  let startIndex: bigint;
  if (adrsMode === 0) {
    startHeight = BigInt(adrsBase[0]!);
    startIndex = readBe64(adrsBase, 1);
    if (startHeight + BigInt(k) > 255n) fail('TWEAK_MERKLE height overflow');
  } else {
    startHeight = BigInt(readBe32(adrsBase, 14));
    startIndex = BigInt(readBe32(adrsBase, 18));
    if (startHeight + BigInt(k) > 0xffffffffn) fail('TWEAK_MERKLE height overflow');
  }

  const seedPad = new Uint8Array(64);
  seedPad.set(pkSeed, 0);

  let node: Uint8Array = leaf;
  if (hashLeaf === 1) {
    const leafBuf = new Uint8Array(64 + 22 + n);
    leafBuf.set(seedPad, 0);
    leafBuf.set(adrsBase, 64);
    leafBuf.set(node, 64 + 22);
    node = hashN(hashAlg, n, leafBuf);
  }

  if (k === 0) return Uint8Array.from(node);

  const stepBuf = new Uint8Array(64 + 22 + 2 * n);
  stepBuf.set(seedPad, 0);
  stepBuf.set(adrsBase, 64);

  for (let j = 0; j < k; j++) {
    const sibling = authPath.subarray(j * n, (j + 1) * n);
    const right = ((startIndex >> BigInt(j)) & 1n) === 1n;
    const nextHeight = startHeight + BigInt(j + 1);
    const nextIndex = startIndex >> BigInt(j + 1);
    if (adrsMode === 0) {
      stepBuf[64] = Number(nextHeight);
      writeBe64(stepBuf, 64 + 1, nextIndex);
    } else {
      writeBe32(stepBuf, 64 + 14, Number(nextHeight));
      writeBe32(stepBuf, 64 + 18, Number(nextIndex));
    }
    if (right) {
      stepBuf.set(sibling, 64 + 22);
      stepBuf.set(node, 64 + 22 + n);
    } else {
      stepBuf.set(node, 64 + 22);
      stepBuf.set(sibling, 64 + 22 + n);
    }
    node = hashN(hashAlg, n, stepBuf);
  }

  return node;
}
