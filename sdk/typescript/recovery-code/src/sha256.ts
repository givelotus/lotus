// Minimal zero-dependency FIPS 180-4 SHA-256 over Uint8Array.
// Derives H0 and K from the first 64 primes at module load.

function firstPrimes(count: number): number[] {
  const primes: number[] = []
  let candidate = 2
  while (primes.length < count) {
    let isPrime = true
    for (const p of primes) {
      if (p * p > candidate) break
      if (candidate % p === 0) {
        isPrime = false
        break
      }
    }
    if (isPrime) primes.push(candidate)
    candidate += 1
  }
  return primes
}

function frac32(value: number): number {
  return Math.floor((value - Math.floor(value)) * 0x1_0000_0000) >>> 0
}

const PRIMES = firstPrimes(64)
const H0 = Uint32Array.from(PRIMES.slice(0, 8), p => frac32(Math.sqrt(p)))
const K = Uint32Array.from(PRIMES, p => frac32(Math.cbrt(p)))

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits))
}

export function sha256(message: Uint8Array): Uint8Array {
  const byteLen = message.length
  const paddedLen = Math.ceil((byteLen + 9) / 64) * 64
  const padded = new Uint8Array(paddedLen)
  padded.set(message)
  padded[byteLen] = 0x80

  const view = new DataView(padded.buffer)
  const bitLenHi = Math.floor(byteLen / 0x2000_0000)
  const bitLenLo = (byteLen << 3) >>> 0
  view.setUint32(paddedLen - 8, bitLenHi, false)
  view.setUint32(paddedLen - 4, bitLenLo, false)

  let h0 = H0[0] ?? 0
  let h1 = H0[1] ?? 0
  let h2 = H0[2] ?? 0
  let h3 = H0[3] ?? 0
  let h4 = H0[4] ?? 0
  let h5 = H0[5] ?? 0
  let h6 = H0[6] ?? 0
  let h7 = H0[7] ?? 0

  const w = new Uint32Array(64)
  try {
    for (let offset = 0; offset < paddedLen; offset += 64) {
      for (let i = 0; i < 16; i += 1) {
        w[i] = view.getUint32(offset + i * 4, false)
      }
      for (let i = 16; i < 64; i += 1) {
        const w15 = w[i - 15] ?? 0
        const w2 = w[i - 2] ?? 0
        const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3)
        const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10)
        w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0
      }

      let a = h0
      let b = h1
      let c = h2
      let d = h3
      let e = h4
      let f = h5
      let g = h6
      let h = h7

      for (let i = 0; i < 64; i += 1) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
        const ch = (e & f) ^ (~e & g)
        const temp1 = (h + S1 + ch + (K[i] ?? 0) + (w[i] ?? 0)) >>> 0
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
        const maj = (a & b) ^ (a & c) ^ (b & c)
        const temp2 = (S0 + maj) >>> 0

        h = g
        g = f
        f = e
        e = (d + temp1) >>> 0
        d = c
        c = b
        b = a
        a = (temp1 + temp2) >>> 0
      }

      h0 = (h0 + a) >>> 0
      h1 = (h1 + b) >>> 0
      h2 = (h2 + c) >>> 0
      h3 = (h3 + d) >>> 0
      h4 = (h4 + e) >>> 0
      h5 = (h5 + f) >>> 0
      h6 = (h6 + g) >>> 0
      h7 = (h7 + h) >>> 0
    }

    const digest = new Uint8Array(32)
    const out = new DataView(digest.buffer)
    out.setUint32(0, h0, false)
    out.setUint32(4, h1, false)
    out.setUint32(8, h2, false)
    out.setUint32(12, h3, false)
    out.setUint32(16, h4, false)
    out.setUint32(20, h5, false)
    out.setUint32(24, h6, false)
    out.setUint32(28, h7, false)
    return digest
  } finally {
    w.fill(0)
    padded.fill(0)
  }
}
