// Pure-JS BLAKE3 implementation and genesis block-ID helpers matching
// lotusd's mainnet_genesis_work and wallets/node-pwa/src/lib/mining-hashes.js.
//
// Digest bytes stay in node uint256 memory order (byte 0 = LSB, byte 31 = MSB).
// Displayed block IDs print these 32 bytes in order; numerical comparison
// compares byte 31 down to byte 0 (so a lower ID ends in zeros).

const IV = Uint32Array.of(
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
)

const HEADER_BYTES = 134
const DIGEST_BYTES = 32
const NONCE_BYTES = 8
const WORK_PREFIX_BYTES = new TextEncoder().encode('Lotus/header/work')
const BLOCKID_PREFIX_BYTES = new TextEncoder().encode('Lotus/blockid')

function assertBytes(value, length) {
  if (!(value instanceof Uint8Array) || (length !== undefined && value.length !== length)) {
    throw new TypeError(`Expected Uint8Array${length === undefined ? '' : `(${length})`}`)
  }
  return value
}

export function hexToBytes(hex) {
  if (typeof hex !== 'string' || hex.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(hex)) {
    throw new TypeError('Expected even-length hexadecimal string')
  }
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

export function bytesToHex(value) {
  assertBytes(value)
  let out = ''
  for (let i = 0; i < value.length; i++) {
    out += value[i].toString(16).padStart(2, '0')
  }
  return out
}

function rotr(x, n) {
  return (x >>> n) | (x << (32 - n))
}

function compressInto(cv, m, blockLen, flags, out) {
  let v0 = cv[0], v1 = cv[1], v2 = cv[2], v3 = cv[3]
  let v4 = cv[4], v5 = cv[5], v6 = cv[6], v7 = cv[7]
  let v8 = IV[0], v9 = IV[1], v10 = IV[2], v11 = IV[3]
  let v12 = 0, v13 = 0, v14 = blockLen, v15 = flags

  let m0 = m[0], m1 = m[1], m2 = m[2], m3 = m[3]
  let m4 = m[4], m5 = m[5], m6 = m[6], m7 = m[7]
  let m8 = m[8], m9 = m[9], m10 = m[10], m11 = m[11]
  let m12 = m[12], m13 = m[13], m14 = m[14], m15 = m[15]

  for (let r = 0; r < 7; r++) {
    v0 = (v0 + v4 + m0) | 0; v12 = rotr(v12 ^ v0, 16); v8 = (v8 + v12) | 0; v4 = rotr(v4 ^ v8, 12)
    v0 = (v0 + v4 + m1) | 0; v12 = rotr(v12 ^ v0, 8);  v8 = (v8 + v12) | 0; v4 = rotr(v4 ^ v8, 7)

    v1 = (v1 + v5 + m2) | 0; v13 = rotr(v13 ^ v1, 16); v9 = (v9 + v13) | 0; v5 = rotr(v5 ^ v9, 12)
    v1 = (v1 + v5 + m3) | 0; v13 = rotr(v13 ^ v1, 8);  v9 = (v9 + v13) | 0; v5 = rotr(v5 ^ v9, 7)

    v2 = (v2 + v6 + m4) | 0; v14 = rotr(v14 ^ v2, 16); v10 = (v10 + v14) | 0; v6 = rotr(v6 ^ v10, 12)
    v2 = (v2 + v6 + m5) | 0; v14 = rotr(v14 ^ v2, 8);  v10 = (v10 + v14) | 0; v6 = rotr(v6 ^ v10, 7)

    v3 = (v3 + v7 + m6) | 0; v15 = rotr(v15 ^ v3, 16); v11 = (v11 + v15) | 0; v7 = rotr(v7 ^ v11, 12)
    v3 = (v3 + v7 + m7) | 0; v15 = rotr(v15 ^ v3, 8);  v11 = (v11 + v15) | 0; v7 = rotr(v7 ^ v11, 7)

    v0 = (v0 + v5 + m8) | 0;  v15 = rotr(v15 ^ v0, 16); v10 = (v10 + v15) | 0; v5 = rotr(v5 ^ v10, 12)
    v0 = (v0 + v5 + m9) | 0;  v15 = rotr(v15 ^ v0, 8);  v10 = (v10 + v15) | 0; v5 = rotr(v5 ^ v10, 7)

    v1 = (v1 + v6 + m10) | 0; v12 = rotr(v12 ^ v1, 16); v11 = (v11 + v12) | 0; v6 = rotr(v6 ^ v11, 12)
    v1 = (v1 + v6 + m11) | 0; v12 = rotr(v12 ^ v1, 8);  v11 = (v11 + v12) | 0; v6 = rotr(v6 ^ v11, 7)

    v2 = (v2 + v7 + m12) | 0; v13 = rotr(v13 ^ v2, 16); v8 = (v8 + v13) | 0; v7 = rotr(v7 ^ v8, 12)
    v2 = (v2 + v7 + m13) | 0; v13 = rotr(v13 ^ v2, 8);  v8 = (v8 + v13) | 0; v7 = rotr(v7 ^ v8, 7)

    v3 = (v3 + v4 + m14) | 0; v14 = rotr(v14 ^ v3, 16); v9 = (v9 + v14) | 0; v4 = rotr(v4 ^ v9, 12)
    v3 = (v3 + v4 + m15) | 0; v14 = rotr(v14 ^ v3, 8);  v9 = (v9 + v14) | 0; v4 = rotr(v4 ^ v9, 7)

    if (r < 6) {
      const t0 = m2, t1 = m6, t2 = m3, t3 = m10, t4 = m7, t5 = m0, t6 = m4, t7 = m13
      const t8 = m1, t9 = m11, t10 = m12, t11 = m5, t12 = m9, t13 = m14, t14 = m15, t15 = m8
      m0 = t0; m1 = t1; m2 = t2; m3 = t3; m4 = t4; m5 = t5; m6 = t6; m7 = t7
      m8 = t8; m9 = t9; m10 = t10; m11 = t11; m12 = t12; m13 = t13; m14 = t14; m15 = t15
    }
  }

  out[0] = (v0 ^ v8) >>> 0
  out[1] = (v1 ^ v9) >>> 0
  out[2] = (v2 ^ v10) >>> 0
  out[3] = (v3 ^ v11) >>> 0
  out[4] = (v4 ^ v12) >>> 0
  out[5] = (v5 ^ v13) >>> 0
  out[6] = (v6 ^ v14) >>> 0
  out[7] = (v7 ^ v15) >>> 0
}

export function blake3SingleChunk(input) {
  assertBytes(input)
  if (input.length > 1024) {
    throw new RangeError('BLAKE3 single-chunk supports at most 1024 bytes')
  }
  const cv = new Uint32Array(IV)
  const m = new Uint32Array(16)
  const blocks = Math.max(1, Math.ceil(input.length / 64))
  for (let block = 0; block < blocks; block++) {
    m.fill(0)
    const size = Math.min(64, input.length - block * 64)
    const base = block * 64
    for (let j = 0; j < size; j++) {
      m[j >>> 2] |= input[base + j] << ((j & 3) * 8)
    }
    const flags = (block === 0 ? 1 : 0) | (block === blocks - 1 ? 10 : 0)
    compressInto(cv, m, size, flags, cv)
  }
  const out = new Uint8Array(32)
  const view = new DataView(out.buffer)
  for (let i = 0; i < 8; i++) view.setUint32(i * 4, cv[i], true)
  return out
}

function taggedInput(prefixBytes, payload) {
  const input = new Uint8Array(prefixBytes.length + 1 + payload.length)
  input.set(prefixBytes, 0)
  input[prefixBytes.length] = 0
  input.set(payload, prefixBytes.length + 1)
  return input
}

export function taggedBlake3(tag, payload) {
  assertBytes(payload)
  const prefix = new TextEncoder().encode(tag)
  return blake3SingleChunk(taggedInput(prefix, payload))
}

/**
 * Pack the 272-byte preimages buffer expected by genesis-blake3.wgsl:
 *   [workNonceOff=28, workLen=68, idWorkOff=46, idLen=78]
 *   followed by 128-byte padded work input and 128-byte padded blockid input.
 */
export function genesisWorkPreimages(header, bodyHash) {
  assertBytes(header, HEADER_BYTES)
  assertBytes(bodyHash, DIGEST_BYTES)

  const work = new Uint8Array(50)
  work.set(header.subarray(32, 50), 0)
  work.set(bodyHash, 18)
  const workInput = taggedInput(WORK_PREFIX_BYTES, work)
  const nonceOffset = workInput.length - DIGEST_BYTES - NONCE_BYTES // 28
  workInput.fill(0, nonceOffset, nonceOffset + NONCE_BYTES)

  const idPayload = new Uint8Array(2 * DIGEST_BYTES)
  idPayload.set(header.subarray(0, DIGEST_BYTES), 0)
  const blockIdInput = taggedInput(BLOCKID_PREFIX_BYTES, idPayload)

  const layout = [nonceOffset, workInput.length, blockIdInput.length - DIGEST_BYTES, blockIdInput.length]
  const packed = new Uint8Array(layout.length * 4 + 256)
  const view = new DataView(packed.buffer)
  for (let i = 0; i < layout.length; i++) view.setUint32(i * 4, layout[i], true)
  packed.set(workInput, 16)
  packed.set(blockIdInput, 16 + 128)
  return packed
}

export function genesisBlockId(header, bodyHash, nonce) {
  assertBytes(header, HEADER_BYTES)
  assertBytes(bodyHash, DIGEST_BYTES)
  const n = typeof nonce === 'bigint' ? nonce : BigInt(nonce)
  if (n < 0n || n > 0xffffffffffffffffn) {
    throw new RangeError('Nonce out of uint64 range')
  }
  const work = new Uint8Array(50)
  work.set(header.subarray(32, 50), 0)
  const view = new DataView(work.buffer)
  view.setBigUint64(10, n, true)
  work.set(bodyHash, 18)

  const workHash = blake3SingleChunk(taggedInput(WORK_PREFIX_BYTES, work))
  const idPayload = new Uint8Array(64)
  idPayload.set(header.subarray(0, 32), 0)
  idPayload.set(workHash, 32)
  return blake3SingleChunk(taggedInput(BLOCKID_PREFIX_BYTES, idPayload))
}

/** True when digest <= target as 256-bit little-endian unsigned integers. */
export function meetsTarget(digest, target) {
  assertBytes(digest, DIGEST_BYTES)
  assertBytes(target, DIGEST_BYTES)
  for (let i = 31; i >= 0; i--) {
    if (digest[i] < target[i]) return true
    if (digest[i] > target[i]) return false
  }
  return true
}

/** True when a < b as 256-bit little-endian unsigned integers. */
export function isLowerBlockId(a, b) {
  assertBytes(a, DIGEST_BYTES)
  assertBytes(b, DIGEST_BYTES)
  for (let i = 31; i >= 0; i--) {
    if (a[i] !== b[i]) return a[i] < b[i]
  }
  return false
}

/**
 * Reusable CPU scanner using the same precomputed 68-byte / 78-byte fast path
 * as genesis-blake3.wgsl, with zero allocations per nonce.
 */
export function createCpuGenesisScanner(header, bodyHash) {
  const packed = genesisWorkPreimages(header, bodyHash)
  const words = new Uint32Array(packed.buffer, packed.byteOffset, packed.byteLength / 4)
  const workFirst = words.slice(4, 20)
  const workLast = new Uint32Array(16)
  workLast[0] = words[20]
  const idFirst = words.slice(36, 52)
  const idFirst11Base = idFirst[11]
  const idLast = new Uint32Array(16)

  const cvTmp = new Uint32Array(8)
  const h = new Uint32Array(8)
  const digest = new Uint32Array(8)

  function wordsToBytes(w) {
    const out = new Uint8Array(32)
    const view = new DataView(out.buffer)
    for (let i = 0; i < 8; i++) view.setUint32(i * 4, w[i], true)
    return out
  }

  function leWordsLeq(a, b) {
    for (let i = 7; i >= 0; i--) {
      if (a[i] !== b[i]) return a[i] < b[i]
    }
    return true
  }

  function leWordsLt(a, b) {
    for (let i = 7; i >= 0; i--) {
      if (a[i] !== b[i]) return a[i] < b[i]
    }
    return false
  }

  return function scanRange(startNonce, count, targetBytes, currentBestWords) {
    const targetView = new DataView(targetBytes.buffer, targetBytes.byteOffset, 32)
    const targetWords = new Uint32Array(8)
    for (let i = 0; i < 8; i++) targetWords[i] = targetView.getUint32(i * 4, true)
    const tgt7 = targetWords[7]

    let bestWords = currentBestWords ? new Uint32Array(currentBestWords) : null
    let bestNonce = null
    const hits = []

    const startLo = Number(startNonce & 0xffffffffn) >>> 0
    const startHi = Number((startNonce >> 32n) & 0xffffffffn) >>> 0

    for (let idx = 0; idx < count; idx++) {
      const low = (startLo + idx) >>> 0
      const high = (startHi + (low < startLo ? 1 : 0)) >>> 0

      workFirst[7] = low
      workFirst[8] = high

      compressInto(IV, workFirst, 64, 1, cvTmp)
      compressInto(cvTmp, workLast, 4, 10, h)

      idFirst[11] = (idFirst11Base | (h[0] << 16)) >>> 0
      idFirst[12] = ((h[0] >>> 16) | (h[1] << 16)) >>> 0
      idFirst[13] = ((h[1] >>> 16) | (h[2] << 16)) >>> 0
      idFirst[14] = ((h[2] >>> 16) | (h[3] << 16)) >>> 0
      idFirst[15] = ((h[3] >>> 16) | (h[4] << 16)) >>> 0

      idLast[0] = ((h[4] >>> 16) | (h[5] << 16)) >>> 0
      idLast[1] = ((h[5] >>> 16) | (h[6] << 16)) >>> 0
      idLast[2] = ((h[6] >>> 16) | (h[7] << 16)) >>> 0
      idLast[3] = h[7] >>> 16

      compressInto(IV, idFirst, 64, 1, cvTmp)
      compressInto(cvTmp, idLast, 14, 10, digest)

      if (bestWords === null || (digest[7] <= bestWords[7] && leWordsLt(digest, bestWords))) {
        bestWords = new Uint32Array(digest)
        bestNonce = startNonce + BigInt(idx)
      }

      if (digest[7] <= tgt7 && leWordsLeq(digest, targetWords)) {
        const nonce = startNonce + BigInt(idx)
        hits.push({
          nonce: nonce.toString(),
          blockIdHex: bytesToHex(wordsToBytes(digest)),
        })
      }
    }

    return {
      hits,
      bestWords,
      bestNonce,
      bestBlockIdHex: bestWords ? bytesToHex(wordsToBytes(bestWords)) : null,
    }
  }
}
