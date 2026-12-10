import assert from 'node:assert/strict'
import { randomBytes as nodeRandomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, it } from 'node:test'

import * as bip93Codex32 from '../dist/bip93-codex32.js'
import * as gf32RecoveryShares from '../dist/gf32-recovery-shares.js'
import {
  bytesToGf32Symbols,
  combineRecoveryShares,
  createLongBchChecksum,
  gf32SymbolsToBytes,
  interpolateGf32Symbols,
  splitGf32Symbols,
  splitRecoveryShares,
  verifyLongBchChecksum,
  type RecoveryShareMetadata,
} from '../dist/gf32-recovery-shares.js'
import * as recoveryCodePkg from '../dist/index.js'
import {
  codex32SecretPayloadSymbols,
  codex32SymbolsToBytes,
  createMasterPayload,
  decodeCodex32,
  decodeRecoveryCode,
  decodeVaseRecoveryInput,
  encodeCodex32,
  encodeRecoveryCode,
  encodeVaseRecoveryCode,
  encodeVaseRecoveryShares,
  GF32_ALPHABET,
  inspectVaseRecoveryInput,
  interpolateCodex32Symbols,
  isVaseRecoveryCode,
  maxSharesForThreshold,
  nextRecoverySharePresetIndex,
  recoverCodex32,
  recoverCodex32Exact,
  recoverRecoveryCode,
  recoverRecoveryCodeExact,
  RECOVERY_SHARE_PRESETS,
  recoveryCodeSecretPayloadSymbols,
  searchRecoveryShares,
  splitCodex32,
  splitRecoveryCode,
  validateCodex32Checksum,
  validateMasterPayload,
  validateRecoveryCodeChecksum,
  VASE_RECOVERY_SHARE_PRESETS,
  verifyVaseRecoveryMatchesSeed,
} from '../dist/index.js'
import * as recoveryCode from '../dist/recovery-code.js'
import * as shareSearch from '../dist/share-search.js'
import * as vaseProfile from '../dist/vase.js'

const cjsRequire = createRequire(import.meta.url)

function seed(): Uint8Array {
  return Uint8Array.from({ length: 32 }, (_, index) => index)
}

function fromHex(hex: string): Uint8Array {
  return Uint8Array.from({ length: hex.length / 2 }, (_, index) =>
    Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16),
  )
}

function toHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('hex')
}

const randomBytes = (length: number) => new Uint8Array(nodeRandomBytes(length))
const NON_SECRET_INDICES = Array.from(GF32_ALPHABET).filter(i => i !== 's')

describe('Codex32 and Lotus Recovery Code standard-checksum core', () => {
  it('supports the pinned 64-byte long vector and uniform uppercase input', () => {
    const encoded =
      'MS100C8VSM32ZXFGUHPCHTLUPZRY9X8GF2TVDW0S3JN54KHCE6MUA7LQPZYGSFJD6AN074RXVCEMLH8WU3TK925ACDEFGHJKLMNPQRSTUVWXY06FHPV80UNDVARHRAK'
    const expected =
      'dc5423251cb87175ff8110c8531d0952d8d73e1194e95b5f19d6f9df7c01111104c9baecdfea8cccc677fb9ddc8aec5553b86e528bcadfdcc201c17c638c47e9'
    assert.equal(validateCodex32Checksum(encoded), true)
    assert.equal(validateRecoveryCodeChecksum(encoded), true)
    const decoded = decodeCodex32(encoded)
    assert.equal(decoded.ok, true)
    if (!decoded.ok || decoded.value.seed === null) return
    assert.deepEqual(decoded.value.seed, fromHex(expected))
    const canonical = encodeCodex32({
      threshold: 0,
      identifier: '0c8v',
      index: 's',
      secret: decoded.value.seed,
    })
    assert.equal(canonical.ok, true)
    if (!canonical.ok) return
    assert.notEqual(canonical.value, encoded.toLowerCase())
    const redecoded = decodeCodex32(canonical.value)
    assert.equal(redecoded.ok, true)
    if (redecoded.ok) {
      assert.deepEqual(redecoded.value.seed, fromHex(expected))
    }
    assert.deepEqual(decodeCodex32(`mS${encoded.slice(2)}`), {
      ok: false,
      error: { code: 'bad-format' },
    })
  })

  it('constructs and validates the frozen master payload via @noble/hashes', () => {
    const root = new Uint8Array(32)
    const created = createMasterPayload(root)
    assert.equal(created.ok, true)
    if (!created.ok) return
    assert.deepEqual(
      created.value.slice(32),
      fromHex(
        '36ec91913f2246c19f8200ed41cb51b356cc7326752436c673752180c038e00d',
      ),
    )
    assert.deepEqual(validateMasterPayload(created.value), {
      ok: true,
      value: root,
    })
    const mutated = new Uint8Array(created.value)
    mutated[63] = (mutated[63] ?? 0) ^ 1
    assert.deepEqual(validateMasterPayload(mutated), {
      ok: false,
      error: { code: 'bad-format' },
    })
  })

  it('splits long payloads and returns all 103 interpolated symbols', () => {
    const master = createMasterPayload(seed())
    assert.equal(master.ok, true)
    if (!master.ok) return
    const split = splitCodex32({
      threshold: 2,
      identifier: 'frnk',
      indices: ['q', 'p', 'z'],
      secret: master.value,
      randomBytes: length =>
        Uint8Array.from({ length }, (_, index) => (index * 31 + 7) & 0xff),
    })
    assert.equal(split.ok, true)
    if (!split.ok) return
    assert.equal(
      split.value.every(value => value.length === 127),
      true,
    )
    const recovered = recoverCodex32Exact(split.value.slice(0, 2))
    assert.equal(recovered.ok, true)
    if (!recovered.ok) return
    assert.deepEqual(recovered.value.secret, master.value)
    assert.equal(recovered.value.payloadSymbols.length, 103)
    assert.equal((recovered.value.payloadSymbols[102] ?? 0) & 0b111, 0)
  })

  it('exposes canonical secret symbols without serializing an s-index string', () => {
    const master = createMasterPayload(seed())
    assert.equal(master.ok, true)
    if (!master.ok) return
    const symbols = codex32SecretPayloadSymbols(master.value)
    assert.equal(symbols.ok, true)
    if (!symbols.ok) return
    assert.equal(symbols.value.length, 103)
    assert.equal((symbols.value[102] ?? 0) & 0b111, 0)
    const copy = recoveryCodeSecretPayloadSymbols(master.value)
    assert.equal(copy.ok, true)
    symbols.value.fill(31)
    assert.notEqual(copy.ok ? copy.value[0] : 31, 31)
  })

  it('decodes official regular vectors 6-8 with nonzero discarded bits', () => {
    const vectors = [
      [
        'ms10testsxxxxxxxxxxxxxxxxxxxxxxxxxx4nzvca9cmczlw',
        '318c6318c6318c6318c6318c6318c631',
      ],
      [
        'ms10seedsyqsjygeyy5nzw2pf9g4jctfw9ucrzv3nxs6nvdau84gz0632s0xs',
        '202122232425262728292a2b2c2d2e2f3031323334353637',
      ],
      [
        'ms10seedsgpq5ys6yg4rywjzfff95cn2wfag9z5jn2324v46ct9d9hrcduqw8c3lccl',
        '404142434445464748494a4b4c4d4e4f505152535455565758595a5b',
      ],
    ] as const
    for (const [vector, expected] of vectors) {
      assert.equal(validateCodex32Checksum(vector), true)
      const decoded = decodeCodex32(vector)
      assert.equal(decoded.ok, true)
      if (decoded.ok) {
        assert.deepEqual(decoded.value.seed, fromHex(expected))
      }
    }
    assert.equal(
      validateCodex32Checksum(`${vectors[0][0].slice(0, -1)}q`),
      false,
    )

    const shareVector = 'ms12namea320zyxwvutsrqpnmlkjhgfedcaxrpp870hkkqrm'
    const decoded = decodeCodex32(shareVector)
    assert.equal(decoded.ok, true)
    if (decoded.ok) {
      assert.equal(decoded.value.threshold, 2)
      assert.equal(decoded.value.identifier, 'name')
      assert.equal(decoded.value.index, 'a')
      assert.equal(decoded.value.seed, null)
    }
  })

  it('rejects checksum-valid and generated 17-byte regular material', () => {
    const invalid = 'ms10seedsqqqsyqcyq5rqwzqfpg9scrgwpugqwngczcas22rt6'
    assert.equal(validateCodex32Checksum(invalid), true)
    assert.deepEqual(decodeCodex32(invalid), {
      ok: false,
      error: { code: 'unsupported-length' },
    })
    const seventeen = new Uint8Array(17)
    assert.deepEqual(
      encodeCodex32({
        threshold: 0,
        identifier: 'seed',
        index: 's',
        secret: seventeen,
      }),
      { ok: false, error: { code: 'unsupported-length' } },
    )
    assert.deepEqual(
      splitCodex32({
        threshold: 2,
        identifier: 'seed',
        indices: ['q', 'p'],
        secret: seventeen,
        randomBytes: length => new Uint8Array(length),
      }),
      { ok: false, error: { code: 'unsupported-length' } },
    )
  })

  it('rejects proxied and intrinsic-oversized seed storage before cloning', () => {
    const proxied = new Proxy(seed(), {})
    assert.deepEqual(
      encodeCodex32({
        threshold: 0,
        identifier: 'cash',
        index: 's',
        secret: proxied,
      }),
      { ok: false, error: { code: 'bad-format' } },
    )

    const oversized = new Uint8Array(1024 * 1024)
    Object.defineProperty(oversized, 'length', { value: 32 })
    assert.equal(oversized.length, 32)
    assert.deepEqual(
      encodeCodex32({
        threshold: 0,
        identifier: 'cash',
        index: 's',
        secret: oversized,
      }),
      { ok: false, error: { code: 'unsupported-length' } },
    )
    assert.deepEqual(
      splitCodex32({
        threshold: 2,
        identifier: 'cash',
        indices: ['q', 'p'],
        secret: oversized,
        randomBytes: length => new Uint8Array(length),
      }),
      { ok: false, error: { code: 'unsupported-length' } },
    )
  })

  it('encodes and strictly decodes canonical seed material', () => {
    const encoded = encodeCodex32({
      threshold: 0,
      identifier: 'cash',
      index: 's',
      secret: seed(),
    })
    assert.equal(encoded.ok, true)
    if (!encoded.ok) return
    const decoded = decodeCodex32(encoded.value)
    assert.equal(decoded.ok, true)
    if (!decoded.ok) return
    assert.equal(decoded.value.threshold, 0)
    assert.equal(decoded.value.identifier, 'cash')
    assert.deepEqual(decoded.value.seed, seed())
    assert.deepEqual(
      encodeCodex32({
        threshold: decoded.value.threshold,
        identifier: decoded.value.identifier,
        index: decoded.value.index,
        secret: decoded.value.seed ?? new Uint8Array(),
      }),
      encoded,
    )
  })

  it('never exposes raw seed bytes at a non-secret share index', () => {
    assert.deepEqual(
      encodeCodex32({
        threshold: 2,
        identifier: 'cash',
        index: 'q',
        secret: seed(),
      }),
      { ok: false, error: { code: 'invalid-index' } },
    )
    assert.equal(
      encodeCodex32({
        threshold: 2,
        identifier: 'cash',
        index: 's',
        secret: seed(),
      }).ok,
      true,
    )
  })

  it('reads an alternating raw-secret index exactly once', () => {
    let reads = 0
    const encoded = encodeCodex32({
      threshold: 2,
      identifier: 'cash',
      get index() {
        reads += 1
        return reads < 3 ? 's' : 'q'
      },
      secret: seed(),
    })
    assert.equal(reads, 1)
    assert.equal(encoded.ok, true)
    if (encoded.ok) {
      const decoded = decodeCodex32(encoded.value)
      assert.equal(decoded.ok, true)
      if (decoded.ok) {
        assert.equal(decoded.value.index, 's')
        assert.deepEqual(decoded.value.seed, seed())
      }
    }
  })

  it('copies shared seed bytes before later getters can mutate them', () => {
    const original = seed()
    const shared = new Uint8Array(new SharedArrayBuffer(original.length))
    shared.set(original)
    const expected = encodeCodex32({
      threshold: 0,
      identifier: 'cash',
      index: 's',
      secret: original,
    })
    const actual = encodeCodex32({
      secret: shared,
      get threshold() {
        shared.fill(0)
        return 0 as const
      },
      identifier: 'cash',
      index: 's',
    })
    assert.deepEqual(actual, expected)
    assert.equal(
      shared.every(value => value === 0),
      true,
    )
  })

  it('enforces the expanded-HRP printable length boundary', () => {
    const length91 =
      'ms10testsqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqj73p44avakdp6'
    const length92 =
      'ms10testsqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqv03l8asvlgsgr'
    const length93 =
      'ms10testsqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqfwat0yy6r5na0'
    assert.equal(length91.length, 91)
    assert.equal(length92.length, 92)
    assert.equal(length93.length, 93)
    assert.equal(validateCodex32Checksum(length91), true)
    assert.equal(validateCodex32Checksum(length92), false)
    assert.equal(validateCodex32Checksum(length93), false)
  })

  it('splits and recovers from every threshold-sized subset', () => {
    const split = splitCodex32({
      threshold: 3,
      identifier: 'cash',
      indices: ['q', 'p', 'z', 'r', 'y'],
      secret: seed(),
      randomBytes: length =>
        Uint8Array.from({ length }, (_, index) => (index * 73 + 19) & 0xff),
    })
    assert.equal(split.ok, true)
    if (!split.ok) return
    const subsets = [
      [0, 1, 2],
      [0, 3, 4],
      [1, 2, 4],
    ]
    for (const subset of subsets) {
      const recovered = recoverCodex32(
        subset.map(index => split.value[index] ?? ''),
      )
      assert.deepEqual(recovered, { ok: true, value: seed() })
    }
  })

  it('snapshots split buffers and recovery array elements once', () => {
    const original = seed()
    const mutable = new Uint8Array(original)
    const split = splitCodex32({
      secret: mutable,
      get threshold() {
        mutable.fill(0)
        return 2 as const
      },
      identifier: 'cash',
      indices: ['q', 'p', 'z'],
      randomBytes: length => new Uint8Array(length).fill(13),
    })
    assert.equal(split.ok, true)
    if (!split.ok) return
    const selected = [split.value[0] ?? '', split.value[1] ?? '']
    const reads = [0, 0]
    const alternating = new Array<string>(2)
    Object.defineProperty(alternating, 0, {
      get() {
        reads[0] = (reads[0] ?? 0) + 1
        return reads[0] === 1 ? selected[0] : split.value[2]
      },
    })
    Object.defineProperty(alternating, 1, {
      get() {
        reads[1] = (reads[1] ?? 0) + 1
        return reads[1] === 1 ? selected[1] : split.value[2]
      },
    })
    assert.deepEqual(recoverCodex32(alternating), {
      ok: true,
      value: original,
    })
    assert.deepEqual(reads, [1, 1])

    let lengthReads = 0
    const indexedReads = [0, 0]
    const proxied = new Proxy(selected, {
      get(target, property, receiver) {
        if (property === 'length') lengthReads += 1
        if (property === '0') indexedReads[0] = (indexedReads[0] ?? 0) + 1
        if (property === '1') indexedReads[1] = (indexedReads[1] ?? 0) + 1
        return Reflect.get(target, property, receiver)
      },
    })
    assert.deepEqual(recoverCodex32(proxied), { ok: true, value: original })
    assert.equal(lengthReads, 1)
    assert.deepEqual(indexedReads, [1, 1])
  })

  it('rejects oversized share arrays before allocation or indexed reads', () => {
    for (const claimedLength of [32, Number.MAX_SAFE_INTEGER]) {
      let splitLengthReads = 0
      let splitIndexedReads = 0
      const splitIndices = new Proxy([], {
        get(target, property, receiver) {
          if (property === 'length') {
            splitLengthReads += 1
            return claimedLength
          }
          if (typeof property === 'string' && /^\d+$/.test(property)) {
            splitIndexedReads += 1
          }
          return Reflect.get(target, property, receiver)
        },
      })
      assert.deepEqual(
        splitCodex32({
          threshold: 2,
          identifier: 'cash',
          indices: splitIndices,
          secret: seed(),
          randomBytes: length => new Uint8Array(length),
        }),
        { ok: false, error: { code: 'insufficient-shares' } },
      )
      assert.equal(splitLengthReads, 1)
      assert.equal(splitIndexedReads, 0)

      let recoveryLengthReads = 0
      let recoveryIndexedReads = 0
      const recoveryShares = new Proxy([], {
        get(target, property, receiver) {
          if (property === 'length') {
            recoveryLengthReads += 1
            return claimedLength
          }
          if (typeof property === 'string' && /^\d+$/.test(property)) {
            recoveryIndexedReads += 1
          }
          return Reflect.get(target, property, receiver)
        },
      })
      assert.deepEqual(recoverCodex32(recoveryShares), {
        ok: false,
        error: { code: 'insufficient-shares' },
      })
      assert.equal(recoveryLengthReads, 1)
      assert.equal(recoveryIndexedReads, 0)
    }
  })

  it('rejects the secret index in recovery but accepts vector-3 shares', () => {
    const secret = 'ms13cashsllhdmn9m42vcsamx24zrxgs3qqjzqud4m0d6nln'
    const a = 'ms13casha320zyxwvutsrqpnmlkjhgfedca2a8d0zehn8a0t'
    const c = 'ms13cashcacdefghjklmnpqrstuvwxyz023949xq35my48dr'
    assert.deepEqual(recoverCodex32([secret, a, c]), {
      ok: false,
      error: { code: 'invalid-index' },
    })
    assert.deepEqual(
      recoverCodex32([
        'ms13cashd0wsedstcdcts64cd7wvy4m90lm28w4ffupqs7rm',
        'ms13casheekgpemxzshcrmqhaydlp6yhms3ws7320xyxsar9',
        'ms13cashf8jh6sdrkpyrsp5ut94pj8ktehhw2hfvyrj48704',
      ]),
      {
        ok: true,
        value: fromHex('ffeeddccbbaa99887766554433221100'),
      },
    )
  })

  it('contains throwing object getters inside typed failures', () => {
    const result = encodeCodex32({
      threshold: 0,
      identifier: 'cash',
      get index(): string {
        throw new Error('hostile getter')
      },
      secret: seed(),
    })
    assert.deepEqual(result, { ok: false, error: { code: 'bad-format' } })
  })

  it('rejects corruption, duplicates, inconsistent sets, and weak RNG shapes', () => {
    const make = (identifier: string, material = seed()) =>
      splitCodex32({
        threshold: 2,
        identifier,
        indices: ['q', 'p', 'z'],
        secret: material,
        randomBytes: (length: number) => new Uint8Array(length).fill(7),
      })
    const left = make('cash')
    const right = make('swap')
    assert.equal(left.ok, true)
    assert.equal(right.ok, true)
    if (!left.ok || !right.ok) return
    assert.deepEqual(
      recoverCodex32([left.value[0] ?? '', left.value[0] ?? '']),
      {
        ok: false,
        error: { code: 'duplicate-share' },
      },
    )
    assert.deepEqual(
      recoverCodex32([left.value[0] ?? '', right.value[1] ?? '']),
      {
        ok: false,
        error: { code: 'inconsistent-share' },
      },
    )
    const otherSeed = seed()
    otherSeed[0] = (otherSeed[0] ?? 0) ^ 0xff
    const other = make('cash', otherSeed)
    assert.equal(other.ok, true)
    if (!other.ok) return
    assert.deepEqual(
      recoverCodex32([
        left.value[0] ?? '',
        left.value[1] ?? '',
        other.value[2] ?? '',
      ]),
      { ok: false, error: { code: 'wrong-share-count' } },
    )
    const corrupted = `${left.value[0]?.slice(0, -1)}q`
    assert.equal(decodeCodex32(corrupted).ok, false)
    assert.deepEqual(
      splitCodex32({
        threshold: 2,
        identifier: 'cash',
        indices: ['q', 'p'],
        secret: seed(),
        randomBytes: () => new Uint8Array(1),
      }),
      { ok: false, error: { code: 'rng-failed' } },
    )
  })
})

describe('interpolating at an arbitrary index', () => {
  const split = (threshold: 2 | 3 | 4) => {
    const secret = Uint8Array.from({ length: 64 }, (_, i) => (i * 7 + 3) & 255)
    let counter = 0
    const result = splitCodex32({
      threshold,
      identifier: 'test',
      indices: ['q', 'p', 'z', 'r', 'y', '9'],
      secret,
      randomBytes: length =>
        Uint8Array.from(
          { length },
          () => (counter = (counter * 73 + 41) & 255),
        ),
    })
    if (!result.ok) throw new Error(result.error.code)
    const shares = result.value.map(text => {
      const decoded = decodeCodex32(text)
      if (!decoded.ok) throw new Error(decoded.error.code)
      return decoded.value
    })
    return { secret, shares }
  }

  for (const threshold of [2, 3, 4] as const) {
    it(`reproduces every other share and the secret of a ${threshold}-of-6 split`, () => {
      const { secret, shares } = split(threshold)
      const subset = shares.slice(1, 1 + threshold)
      for (const share of shares) {
        const derived = interpolateCodex32Symbols(subset, share.index)
        assert.deepEqual(derived, { ok: true, value: share.payload })
      }
      const symbols = interpolateCodex32Symbols(subset, 's')
      if (!symbols.ok) throw new Error(symbols.error.code)
      assert.deepEqual(codex32SymbolsToBytes(symbols.value), {
        ok: true,
        value: secret,
      })
    })
  }

  it('rejects repeated indices, bad targets, ragged payloads and wrong counts', () => {
    const { shares } = split(2)
    const code = (result: { ok: boolean; error?: { code: string } }) =>
      result.ok ? 'ok' : result.error?.code
    assert.equal(
      code(interpolateCodex32Symbols([shares[0]!, shares[0]!], 's')),
      'duplicate-share',
    )
    assert.equal(
      code(interpolateCodex32Symbols(shares.slice(0, 2), 'b')),
      'invalid-index',
    )
    assert.equal(
      code(
        interpolateCodex32Symbols(
          [shares[0]!, { index: 'p', payload: new Uint8Array(3) }],
          's',
        ),
      ),
      'inconsistent-share',
    )
    assert.equal(
      code(interpolateCodex32Symbols([shares[0]!], 's')),
      'wrong-share-count',
    )
  })
})

describe('application framing primitives preserve standard Codex32', () => {
  it('generalized HRP expansion matches the pinned standard long checksum', () => {
    const text =
      'MS100C8VSM32ZXFGUHPCHTLUPZRY9X8GF2TVDW0S3JN54KHCE6MUA7LQPZYGSFJD6AN074RXVCEMLH8WU3TK925ACDEFGHJKLMNPQRSTUVWXY06FHPV80UNDVARHRAK'.toLowerCase()
    const values = Array.from(text.slice(3), char =>
      GF32_ALPHABET.indexOf(char),
    )
    assert.equal(verifyLongBchChecksum('ms', values), true)
    assert.deepEqual(
      createLongBchChecksum('ms', values.slice(0, -15)),
      values.slice(-15),
    )
    assert.equal(verifyLongBchChecksum('fr', values), false)
    assert.equal(decodeCodex32(text).ok, true)
    assert.equal(decodeCodex32(`fr1${text.slice(3)}`).ok, false)
  })

  it('long BCH enforces expanded length bounds', () => {
    assert.throws(() => createLongBchChecksum('fr', Array(75).fill(0)))
    const maximum = Array<number>(1003).fill(0)
    const check = createLongBchChecksum('fr', maximum)
    assert.equal(
      verifyLongBchChecksum('fr', [...maximum, ...check]),
      true,
    )
    assert.throws(() => createLongBchChecksum('fr', Array(1004).fill(0)))
  })

  it('degree-zero primitive leaves standard share threshold rules unchanged', () => {
    const row = new Uint8Array([1, 2, 3])
    const primitive = interpolateGf32Symbols(
      [{ index: 'q', payload: row }],
      's',
    )
    assert.equal(
      primitive.ok && primitive.value.every((value, i) => value === row[i]),
      true,
    )
    if (primitive.ok) primitive.value.fill(0)
    assert.equal(
      interpolateCodex32Symbols([{ index: 'q', payload: row }], 's').ok,
      false,
    )
  })
})

describe('module boundaries and dual ESM + CJS subpath exports', () => {
  it('re-exports every primitive across index, gf32-recovery-shares, bip93-codex32, recovery-code, share-search, and vase', () => {
    assert.equal(recoveryCodePkg.GF32_ALPHABET, gf32RecoveryShares.GF32_ALPHABET)
    assert.equal(recoveryCodePkg.splitGf32Symbols, splitGf32Symbols)
    assert.equal(recoveryCodePkg.interpolateGf32Symbols, interpolateGf32Symbols)
    assert.equal(recoveryCodePkg.createLongBchChecksum, createLongBchChecksum)
    assert.equal(recoveryCodePkg.verifyLongBchChecksum, verifyLongBchChecksum)
    assert.equal(recoveryCodePkg.bytesToGf32Symbols, bytesToGf32Symbols)
    assert.equal(recoveryCodePkg.gf32SymbolsToBytes, gf32SymbolsToBytes)
    assert.equal(
      recoveryCodePkg.createMasterPayload,
      gf32RecoveryShares.createMasterPayload,
    )
    assert.equal(
      recoveryCodePkg.validateMasterPayload,
      gf32RecoveryShares.validateMasterPayload,
    )
    assert.equal(recoveryCodePkg.splitRecoveryShares, splitRecoveryShares)
    assert.equal(recoveryCodePkg.combineRecoveryShares, combineRecoveryShares)

    assert.equal(recoveryCodePkg.encodeCodex32, bip93Codex32.encodeCodex32)
    assert.equal(recoveryCodePkg.decodeCodex32, bip93Codex32.decodeCodex32)
    assert.equal(
      recoveryCodePkg.validateCodex32Checksum,
      bip93Codex32.validateCodex32Checksum,
    )
    assert.equal(
      recoveryCodePkg.codex32SecretPayloadSymbols,
      bip93Codex32.codex32SecretPayloadSymbols,
    )
    assert.equal(
      recoveryCodePkg.interpolateCodex32Symbols,
      bip93Codex32.interpolateCodex32Symbols,
    )
    assert.equal(
      recoveryCodePkg.codex32SymbolsToBytes,
      bip93Codex32.codex32SymbolsToBytes,
    )
    assert.equal(recoveryCodePkg.splitCodex32, bip93Codex32.splitCodex32)
    assert.equal(
      recoveryCodePkg.recoverCodex32Exact,
      bip93Codex32.recoverCodex32Exact,
    )
    assert.equal(recoveryCodePkg.recoverCodex32, bip93Codex32.recoverCodex32)

    assert.equal(recoveryCodePkg.encodeRecoveryCode, recoveryCode.encodeRecoveryCode)
    assert.equal(recoveryCodePkg.decodeRecoveryCode, recoveryCode.decodeRecoveryCode)
    assert.equal(recoveryCodePkg.encodeRecoveryCode, bip93Codex32.encodeCodex32)
    assert.equal(recoveryCodePkg.decodeRecoveryCode, bip93Codex32.decodeCodex32)
    assert.equal(
      recoveryCodePkg.recoverRecoveryCodeExact,
      recoverRecoveryCodeExact,
    )
    assert.equal(recoveryCodePkg.recoverRecoveryCode, recoverRecoveryCode)
    assert.equal(
      recoveryCodePkg.generateRecoveryIdentifier,
      recoveryCode.generateRecoveryIdentifier,
    )
    assert.equal(
      recoveryCodePkg.recoverRecoveryCodeFromPool,
      recoveryCode.recoverRecoveryCodeFromPool,
    )

    assert.equal(
      recoveryCodePkg.maxSharesForThreshold,
      shareSearch.maxSharesForThreshold,
    )
    assert.equal(
      recoveryCodePkg.searchRecoveryShares,
      shareSearch.searchRecoveryShares,
    )
    assert.equal(
      recoveryCodePkg.encodeVaseRecoveryCode,
      vaseProfile.encodeVaseRecoveryCode,
    )
    assert.equal(
      recoveryCodePkg.decodeVaseRecoveryInput,
      vaseProfile.decodeVaseRecoveryInput,
    )
  })

  it('loads all 6 package entrypoints via both ESM import() and CommonJS require()', async () => {
    const marker = JSON.parse(
      readFileSync(new URL('../dist/cjs/package.json', import.meta.url), 'utf8'),
    ) as { type: string }
    assert.deepEqual(marker, { type: 'commonjs' })

    const subpaths = [
      '@givelotus/recovery-code',
      '@givelotus/recovery-code/gf32-recovery-shares',
      '@givelotus/recovery-code/bip93-codex32',
      '@givelotus/recovery-code/recovery-code',
      '@givelotus/recovery-code/share-search',
      '@givelotus/recovery-code/vase',
    ] as const

    for (const specifier of subpaths) {
      const esmMod = (await import(specifier)) as Record<string, unknown>
      const cjsMod = cjsRequire(specifier) as Record<string, unknown>
      const esmKeys = Object.keys(esmMod).sort()
      const cjsKeys = Object.keys(cjsMod).filter(k => k !== '__esModule').sort()
      assert.deepEqual(cjsKeys, esmKeys, `CJS/ESM key mismatch on ${specifier}`)
    }

    const cjsRoot = cjsRequire('@givelotus/recovery-code') as typeof recoveryCodePkg
    const checkpoint = 'ab'.repeat(32)
    const vaseCode = cjsRoot.encodeVaseRecoveryCode(seed(), checkpoint)
    assert.equal(vaseCode.ok, true)
    if (!vaseCode.ok) return
    assert.match(vaseCode.value, /^ms10vases/)
    const decoded = decodeVaseRecoveryInput(vaseCode.value, {
      expectedCheckpoint: checkpoint,
    })
    assert.equal(decoded.ok, true)
    if (decoded.ok) {
      assert.deepEqual(decoded.value.seed, seed())
    }
  })

  it('supports explicit splitRecoveryShares and combineRecoveryShares aliases for 67-byte threshold payloads', () => {
    const payloadBytes = Uint8Array.from(
      { length: 67 },
      (_, index) => (index * 17 + 11) & 0xff,
    )
    const symbols = bytesToGf32Symbols(payloadBytes)
    const indices = ['q', 'p', 'z'] as const
    const split = splitRecoveryShares({
      payload: symbols,
      threshold: 2,
      indices,
      randomBytes: length =>
        Uint8Array.from({ length }, (_, index) => (index * 29 + 5) & 0xff),
    })
    assert.equal(split.ok, true)
    if (!split.ok) return

    const shares: RecoveryShareMetadata[] = split.value.map((row, index) => ({
      index: indices[index]!,
      payload: row,
    }))

    const combinedSecret = combineRecoveryShares(shares.slice(0, 2))
    assert.deepEqual(combinedSecret, { ok: true, value: symbols })
    if (!combinedSecret.ok) return

    const roundTrip = gf32SymbolsToBytes(combinedSecret.value, 67)
    assert.deepEqual(roundTrip, { ok: true, value: payloadBytes })

    const derivedThird = combineRecoveryShares(shares.slice(0, 2), 'z')
    assert.deepEqual(derivedThird, { ok: true, value: shares[2]!.payload })
  })
})

describe('multi-generation LRC-1 identifiers and share-pool recovery', () => {
  it('generates 4-char Bech32 generation identifiers and fails closed on bad RNG', () => {
    const id = recoveryCodePkg.generateRecoveryIdentifier(
      () => new Uint8Array([0, 1, 31, 0xff]),
    )
    assert.deepEqual(id, { ok: true, value: 'qpll' })

    const id2 = recoveryCodePkg.generateRecoveryIdentifier(
      () => new Uint8Array([16, 2, 3, 4]),
    )
    assert.equal(id2.ok, true)
    if (id2.ok) {
      assert.equal(id2.value.length, 4)
      for (const ch of id2.value) {
        assert.ok(GF32_ALPHABET.includes(ch))
      }
    }

    assert.deepEqual(
      recoveryCodePkg.generateRecoveryIdentifier(() => new Uint8Array(3)),
      { ok: false, error: { code: 'rng-failed' } },
    )
    assert.deepEqual(
      recoveryCodePkg.generateRecoveryIdentifier(() => {
        throw new Error('entropy unavailable')
      }),
      { ok: false, error: { code: 'rng-failed' } },
    )
  })

  it('recovers single k=0 codes, extra shares, and mixed multi-generation pools with per-share verdicts', () => {
    const master = createMasterPayload(seed())
    assert.equal(master.ok, true)
    if (!master.ok) return
    const validateFrank = (secret: Uint8Array) => {
      const checked = validateMasterPayload(secret)
      if (!checked.ok) return false
      checked.value.fill(0)
      return true
    }

    const single = encodeRecoveryCode({
      threshold: 0,
      identifier: 'vase',
      index: 's',
      secret: master.value,
    })
    assert.equal(single.ok, true)
    if (!single.ok) return

    const fromSingle = recoveryCodePkg.recoverRecoveryCodeFromPool(
      ['', single.value, '   ', single.value],
      { validateSecret: validateFrank },
    )
    assert.equal(fromSingle.ok, true)
    if (!fromSingle.ok) return
    assert.deepEqual(fromSingle.value.secret, master.value)
    assert.equal(fromSingle.value.threshold, 0)
    assert.equal(fromSingle.value.identifier, 'vase')
    assert.equal(fromSingle.value.usedCount, 1)
    assert.equal(fromSingle.value.ignoredCount, 1)
    assert.deepEqual(
      fromSingle.value.shares.map(s => [s.inputIndex, s.status]),
      [
        [1, 'supports'],
        [3, 'duplicate'],
      ],
    )

    let counter = 1
    const nextRng = (length: number) =>
      Uint8Array.from({ length }, () => (counter = (counter * 53 + 17) & 0xff))

    const genA = splitRecoveryCode({
      threshold: 2,
      identifier: 'vase',
      indices: ['q', 'p', 'z'],
      secret: master.value,
      randomBytes: nextRng,
    })
    const genB = splitRecoveryCode({
      threshold: 3,
      identifier: 'r9x8',
      indices: ['q', 'p', 'z', 'r', 'y'],
      secret: master.value,
      randomBytes: nextRng,
    })
    assert.equal(genA.ok, true)
    assert.equal(genB.ok, true)
    if (!genA.ok || !genB.ok) return

    const badShare = `${genA.value[2]!.slice(0, -1)}q`
    const mixed = recoveryCodePkg.recoverRecoveryCodeFromPool(
      [
        '',
        genB.value[0]!,
        genA.value[0]!,
        badShare,
        genA.value[0]!,
        genA.value[2]!,
      ],
      { validateSecret: validateFrank },
    )
    assert.equal(mixed.ok, true)
    if (!mixed.ok) return
    assert.deepEqual(mixed.value.secret, master.value)
    assert.equal(mixed.value.identifier, 'vase')
    assert.equal(mixed.value.threshold, 2)
    assert.equal(mixed.value.usedCount, 2)
    assert.equal(mixed.value.ignoredCount, 3)
    assert.deepEqual(
      mixed.value.shares.map(s => [s.inputIndex, s.status]),
      [
        [1, 'unused'],
        [2, 'supports'],
        [3, 'invalid'],
        [4, 'duplicate'],
        [5, 'supports'],
      ],
    )

    const bothComplete = recoveryCodePkg.recoverRecoveryCodeFromPool(
      [genA.value[0]!, genA.value[1]!, genB.value[0]!, genB.value[2]!, genB.value[4]!],
      { validateSecret: validateFrank },
    )
    assert.equal(bothComplete.ok, true)
    if (!bothComplete.ok) return
    assert.deepEqual(bothComplete.value.secret, master.value)
    assert.equal(bothComplete.value.usedCount, 5)
    assert.equal(bothComplete.value.ignoredCount, 0)

    const extraNoValidator = recoveryCodePkg.recoverRecoveryCodeFromPool(genA.value)
    assert.equal(extraNoValidator.ok, true)
    if (!extraNoValidator.ok) return
    assert.deepEqual(extraNoValidator.value.secret, master.value)
    assert.equal(extraNoValidator.value.usedCount, 3)
    assert.equal(extraNoValidator.value.ignoredCount, 0)
  })

  it('recovers past a forged share when validated or polynomially confirmed, and fails closed on conflicting wallets', () => {
    const masterA = createMasterPayload(seed())
    const otherRoot = seed()
    otherRoot[0] = (otherRoot[0] ?? 0) ^ 0xff
    const masterB = createMasterPayload(otherRoot)
    assert.equal(masterA.ok, true)
    assert.equal(masterB.ok, true)
    if (!masterA.ok || !masterB.ok) return
    const validateFrank = (secret: Uint8Array) => validateMasterPayload(secret).ok

    const splitA = splitRecoveryCode({
      threshold: 2,
      identifier: 'vase',
      indices: ['q', 'p', 'z', 'r'],
      secret: masterA.value,
      randomBytes: length => new Uint8Array(length).fill(11),
    })
    const splitB = splitRecoveryCode({
      threshold: 2,
      identifier: 'vase',
      indices: ['q', 'p', 'z', 'r'],
      secret: masterB.value,
      randomBytes: length => new Uint8Array(length).fill(29),
    })
    assert.equal(splitA.ok, true)
    assert.equal(splitB.ok, true)
    if (!splitA.ok || !splitB.ok) return

    const withValidator = recoveryCodePkg.recoverRecoveryCodeFromPool(
      [splitA.value[0]!, splitA.value[1]!, splitB.value[2]!],
      { validateSecret: validateFrank },
    )
    assert.equal(withValidator.ok, true)
    if (!withValidator.ok) return
    assert.deepEqual(withValidator.value.secret, masterA.value)
    assert.equal(withValidator.value.usedCount, 2)
    assert.equal(withValidator.value.ignoredCount, 1)
    assert.equal(withValidator.value.shares[2]?.status, 'unused')

    assert.deepEqual(
      recoveryCodePkg.recoverRecoveryCodeFromPool([
        splitA.value[0]!,
        splitA.value[1]!,
        splitB.value[2]!,
      ]),
      { ok: false, error: { code: 'inconsistent-share' } },
    )

    const polyConfirmed = recoveryCodePkg.recoverRecoveryCodeFromPool([
      splitA.value[0]!,
      splitA.value[1]!,
      splitA.value[2]!,
      splitB.value[3]!,
    ])
    assert.equal(polyConfirmed.ok, true)
    if (!polyConfirmed.ok) return
    assert.deepEqual(polyConfirmed.value.secret, masterA.value)
    assert.equal(polyConfirmed.value.usedCount, 3)
    assert.equal(polyConfirmed.value.ignoredCount, 1)

    assert.deepEqual(
      recoveryCodePkg.recoverRecoveryCodeFromPool(
        [splitA.value[0]!, splitA.value[1]!, splitB.value[2]!, splitB.value[3]!],
        { validateSecret: validateFrank },
      ),
      { ok: false, error: { code: 'conflicting-wallets' } },
    )
  })
})

describe('generic bounded multi-candidate share search (share-search)', () => {
  function makeMasterBackup(
    rootBytes: Uint8Array,
    threshold: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9,
    shareCount: number,
    explicitIdentifier?: string,
  ): { master: Uint8Array; shares: string[] } {
    const master = createMasterPayload(rootBytes)
    if (!master.ok) throw new Error('fixture')
    const idRes = explicitIdentifier
      ? { ok: true as const, value: explicitIdentifier }
      : recoveryCodePkg.generateRecoveryIdentifier(randomBytes)
    if (!idRes.ok) throw new Error('fixture')
    const split = splitCodex32({
      secret: master.value,
      threshold,
      identifier: idRes.value,
      indices: NON_SECRET_INDICES.slice(0, shareCount),
      randomBytes,
    })
    if (!split.ok) throw new Error('fixture')
    return { master: master.value, shares: [...split.value] }
  }

  function poisonedShare(share: string): string {
    const threshold = Number(share[3]) as 2
    const identifier = share.slice(4, 8)
    const idx = share[8]!
    const split = splitCodex32({
      threshold,
      identifier,
      indices: [idx, ...NON_SECRET_INDICES.filter(i => i !== idx).slice(0, 8)],
      secret: randomBytes(64),
      randomBytes,
    })
    if (!split.ok) throw new Error(split.error.code)
    return split.value[0]!
  }

  it('enforces exact per-threshold maxSharesForThreshold bounds', () => {
    const expectedBounds: readonly [number, number][] = [
      [2, 31],
      [3, 31],
      [4, 20],
      [5, 16],
      [6, 14],
      [9, 14],
    ]
    for (const [threshold, limit] of expectedBounds) {
      assert.equal(maxSharesForThreshold(threshold), limit)
      assert.ok(limit >= threshold + 2)
    }
  })

  it('isolates two poisoned shares in a 4-of-10 backup with 6 supplied shares', () => {
    const root = randomBytes(32)
    const { master, shares: allShares } = makeMasterBackup(root, 4, 10)
    const subset = allShares.slice(0, 6)
    subset[1] = poisonedShare(subset[1]!)
    subset[4] = poisonedShare(subset[4]!)

    const res = searchRecoveryShares(subset)
    assert.equal(res.ok, true)
    if (!res.ok) return
    assert.equal(res.value.candidates.length, 1)
    assert.deepEqual(res.value.candidates[0]!.secret, master)
    assert.deepEqual(res.value.candidates[0]!.supporting, [0, 2, 3, 5])
    assert.deepEqual(
      res.value.shares.map(s => s.status),
      [
        'supports',
        'inconsistent',
        'supports',
        'supports',
        'inconsistent',
        'supports',
      ],
    )
  })

  it('returns both candidates when rival/insider shares forge a crossing polynomial through a seen genuine share', () => {
    const victimRoot = randomBytes(32)
    const attackerRoot = randomBytes(32)
    const victim = makeMasterBackup(victimRoot, 3, 5, 'frnk')
    const seenDecoded = decodeCodex32(victim.shares[1]!)
    assert.equal(seenDecoded.ok, true)
    if (!seenDecoded.ok) return

    const attackerMaster = createMasterPayload(attackerRoot)
    assert.equal(attackerMaster.ok, true)
    if (!attackerMaster.ok) return
    const attackerSecretSymbols = codex32SecretPayloadSymbols(attackerMaster.value)
    assert.equal(attackerSecretSymbols.ok, true)
    if (!attackerSecretSymbols.ok) return

    // Construct a degree-2 (threshold 3) polynomial passing through `s` (attacker secret),
    // the seen genuine share (`victim.shares[1]`), and one random point at `'y'`.
    const filler = {
      index: 'y',
      payload: Uint8Array.from(randomBytes(103), b => b & 31),
    }
    const basePoints = [
      { index: 's', payload: attackerSecretSymbols.value },
      { index: seenDecoded.value.index, payload: seenDecoded.value.payload },
      filler,
    ]
    const forgedIndices = ['9', 'x', '8']
    const forgedShares = forgedIndices.map(idx => {
      const derived = interpolateGf32Symbols(basePoints, idx)
      if (!derived.ok) throw new Error('forge failed')
      const prefixValues = Array.from(`3frnk${idx}`, ch =>
        GF32_ALPHABET.indexOf(ch),
      )
      const data = [...prefixValues, ...derived.value]
      const check = createLongBchChecksum('ms', data)
      return `ms1${[...data, ...check].map(v => GF32_ALPHABET[v]).join('')}`
    })

    const pile = [
      forgedShares[0]!,
      victim.shares[0]!,
      victim.shares[1]!, // lies on BOTH splits!
      forgedShares[1]!,
      victim.shares[2]!,
      forgedShares[2]!,
    ]

    const res = searchRecoveryShares(pile)
    assert.equal(res.ok, true)
    if (!res.ok) return
    assert.equal(res.value.candidates.length, 2)
    const foundHexes = res.value.candidates.map(c => toHex(c.secret)).sort()
    assert.deepEqual(
      foundHexes,
      [toHex(victim.master), toHex(attackerMaster.value)].sort(),
    )
    // Position 2 (`victim.shares[1]`) lies on both polynomials and is credited to both candidates!
    assert.deepEqual(res.value.shares[2]!.candidates, [0, 1])
  })

  it('reports different-set, duplicate, invalid, insufficientSets, and too-many-shares without leaking secret material', () => {
    const root = randomBytes(32)
    const main = makeMasterBackup(root, 3, 5)
    const stray = makeMasterBackup(randomBytes(32), 4, 5)
    const typo =
      main.shares[4]!.slice(0, -1) +
      (main.shares[4]!.endsWith('q') ? 'p' : 'q')

    const res = searchRecoveryShares([
      main.shares[0]!,
      stray.shares[0]!,
      main.shares[1]!,
      main.shares[2]!,
      main.shares[1]!,
      typo,
    ])
    assert.equal(res.ok, true)
    if (!res.ok) return
    assert.deepEqual(
      res.value.shares.map(s => s.status),
      [
        'supports',
        'different-set',
        'supports',
        'supports',
        'duplicate',
        'invalid',
      ],
    )
    assert.equal(res.value.shares[5]!.code, 'bad-checksum')
    assert.deepEqual(res.value.insufficientSets, [
      {
        identifier: stray.shares[0]!.slice(4, 8),
        required: 4,
        available: 1,
      },
    ])

    // Over-limit group is refused pre-search with maxShares = 16 for threshold 5
    const overLimit = makeMasterBackup(root, 5, 17)
    const refused = searchRecoveryShares(overLimit.shares)
    assert.deepEqual(refused, {
      ok: false,
      error: {
        code: 'too-many-shares',
        maxShares: 16,
      },
    })

    // Verify verdicts/errors never contain secret hex or share payload tails
    const failedPoisoned = searchRecoveryShares([
      poisonedShare(main.shares[0]!),
      main.shares[1]!,
      main.shares[2]!,
    ])
    assert.equal(failedPoisoned.ok, false)
    if (failedPoisoned.ok) return
    assert.equal(failedPoisoned.error.code, 'not-valid-secret')
    const serialized =
      JSON.stringify(res.value.shares) + JSON.stringify(failedPoisoned.error)
    assert.equal(serialized.includes(toHex(root)), false)
    for (const share of main.shares) {
      assert.equal(serialized.includes(share.slice(9)), false)
    }
  })
})

describe('Vase ms10vases... single-code and threshold-share profile', () => {
  it('encodes ms10vases... single codes, threshold shares, presets, live inspection, and cross-wallet checkpoint-less decoding', () => {
    const vaseSeed = new Uint8Array(32).fill(42)
    const checkpoint = '23'.repeat(32)

    const encoded = encodeVaseRecoveryCode(vaseSeed, checkpoint)
    assert.equal(encoded.ok, true)
    if (!encoded.ok) return
    const code = encoded.value
    assert.match(code, /^ms10vases/)
    assert.equal(isVaseRecoveryCode(code), true)
    assert.equal(isVaseRecoveryCode(code.toUpperCase()), true)
    assert.equal(isVaseRecoveryCode(code.slice(0, -1) + 'q'), false)

    // Decode with expectedCheckpoint
    const decoded = decodeVaseRecoveryInput(code, { expectedCheckpoint: checkpoint })
    assert.equal(decoded.ok, true)
    if (decoded.ok) {
      assert.deepEqual(decoded.value.seed, vaseSeed)
      assert.equal(decoded.value.checkpoint, checkpoint)
      assert.equal(decoded.value.threshold, 0)
      assert.equal(decoded.value.identifier, 'vase')
    }

    // Decode WITHOUT expectedCheckpoint (cross-wallet import into Rapture)
    const crossWallet = decodeVaseRecoveryInput(code)
    assert.equal(crossWallet.ok, true)
    if (crossWallet.ok) {
      assert.deepEqual(crossWallet.value.seed, vaseSeed)
      assert.equal(crossWallet.value.checkpoint, checkpoint)
    }

    // Non-vase ms10... identifier is rejected in checkpoint-less mode
    const nonVase64 = encodeCodex32({
      threshold: 0,
      identifier: 'cash',
      index: 's',
      secret: new Uint8Array(64).fill(7),
    })
    assert.equal(nonVase64.ok, true)
    if (nonVase64.ok) {
      assert.equal(isVaseRecoveryCode(nonVase64.value), false)
      assert.deepEqual(decodeVaseRecoveryInput(nonVase64.value), {
        ok: false,
        error: { code: 'invalid-identifier' },
      })
    }

    // Frank master payload shares are rejected by checkpoint-less Vase decoder
    const frankMaster = createMasterPayload(vaseSeed)
    assert.equal(frankMaster.ok, true)
    if (frankMaster.ok) {
      const frankSplit = splitCodex32({
        threshold: 2,
        identifier: 'frnk',
        indices: ['q', 'p', 'z'],
        secret: frankMaster.value,
        randomBytes,
      })
      assert.equal(frankSplit.ok, true)
      if (frankSplit.ok) {
        assert.equal(
          decodeVaseRecoveryInput(frankSplit.value.slice(0, 2).join('\n')).ok,
          false,
        )
      }
    }

    // Wrong network detection
    assert.deepEqual(
      decodeVaseRecoveryInput(code, { expectedCheckpoint: '32'.repeat(32) }),
      { ok: false, error: { code: 'wrong-network' } },
    )

    // Preset cycling: 2 of 3 -> 3 of 5 -> 5 of 7 -> 6 of 10 -> 2 of 3
    assert.equal(RECOVERY_SHARE_PRESETS, VASE_RECOVERY_SHARE_PRESETS)
    let presetIdx = 0
    const cycledLabels: string[] = []
    for (let i = 0; i < 5; i += 1) {
      cycledLabels.push(VASE_RECOVERY_SHARE_PRESETS[presetIdx]!.label)
      presetIdx = nextRecoverySharePresetIndex(presetIdx)
    }
    assert.deepEqual(cycledLabels, [
      '2 of 3',
      '3 of 5',
      '5 of 7',
      '6 of 10',
      '2 of 3',
    ])

    // All presets + 9-of-10 encode, auto-detect, and recover cleanly
    for (const { threshold, count } of [
      ...VASE_RECOVERY_SHARE_PRESETS,
      { threshold: 9 as const, count: 10 },
    ]) {
      const sharesRes = encodeVaseRecoveryShares({
        seed: vaseSeed,
        checkpoint,
        threshold,
        count,
        randomBytes,
      })
      assert.equal(sharesRes.ok, true)
      if (!sharesRes.ok) return
      const presetShares = sharesRes.value
      assert.equal(presetShares.length, count)

      const partial = inspectVaseRecoveryInput(
        presetShares.slice(0, threshold - 1).join('\n'),
        checkpoint,
      )
      assert.equal(partial.state, 'incomplete')
      assert.equal(partial.kind, 'shares')
      assert.equal(partial.threshold, threshold)
      assert.equal(partial.entered, threshold - 1)

      const ready = inspectVaseRecoveryInput(
        presetShares.slice(0, threshold).join('\n'),
        checkpoint,
      )
      assert.equal(ready.state, 'valid')
      assert.equal(ready.kind, 'shares')
      assert.equal(ready.threshold, threshold)
      assert.equal(ready.entered, threshold)

      const recovered = decodeVaseRecoveryInput(
        presetShares.slice(0, threshold).join('\n'),
        { expectedCheckpoint: checkpoint },
      )
      assert.equal(recovered.ok, true)
      if (recovered.ok) {
        assert.deepEqual(recovered.value.seed, vaseSeed)
      }
    }

    // Multi-generation pool, legacy 'vase' splits, conflicting wallets, and constant-time verify
    const sharesA = encodeVaseRecoveryShares({
      seed: vaseSeed,
      checkpoint,
      threshold: 3,
      count: 5,
      randomBytes,
    })
    const sharesB = encodeVaseRecoveryShares({
      seed: vaseSeed,
      checkpoint,
      threshold: 3,
      count: 5,
      randomBytes,
    })
    const legacyShares = encodeVaseRecoveryShares({
      seed: vaseSeed,
      checkpoint,
      threshold: 2,
      count: 3,
      identifier: 'vase',
      randomBytes,
    })
    const conflictingShares = encodeVaseRecoveryShares({
      seed: new Uint8Array(32).fill(99),
      checkpoint,
      threshold: 2,
      count: 3,
      randomBytes,
    })
    assert.ok(sharesA.ok && sharesB.ok && legacyShares.ok && conflictingShares.ok)
    if (!sharesA.ok || !sharesB.ok || !legacyShares.ok || !conflictingShares.ok) {
      return
    }

    assert.equal(inspectVaseRecoveryInput('   ', checkpoint).state, 'empty')
    assert.equal(inspectVaseRecoveryInput(code, checkpoint).state, 'valid')
    assert.equal(inspectVaseRecoveryInput(code.toUpperCase(), checkpoint).state, 'valid')
    assert.match(
      inspectVaseRecoveryInput(code, '32'.repeat(32)).message,
      /different Lotus test network/,
    )
    assert.match(
      inspectVaseRecoveryInput(`${code.slice(0, -1)}!`, checkpoint).message,
      /Invalid Recovery Code checksum/,
    )
    assert.match(
      inspectVaseRecoveryInput([sharesA.value[0]!, sharesA.value[0]!].join('\n'), checkpoint).message,
      /Duplicate share index/,
    )
    assert.match(
      inspectVaseRecoveryInput([sharesA.value[0]!, sharesB.value[1]!].join('\n'), checkpoint).message,
      /Mismatched share ID/,
    )

    // Mixed pool with malformed line + legacy 'vase' shares
    const mixedLegacy = [
      legacyShares.value[0]!,
      sharesB.value[0]!,
      'ms12invalid',
      legacyShares.value[2]!,
    ].join('\n')
    assert.equal(inspectVaseRecoveryInput(mixedLegacy, checkpoint).state, 'valid')
    const mixedDecoded = decodeVaseRecoveryInput(mixedLegacy, {
      expectedCheckpoint: checkpoint,
    })
    assert.equal(mixedDecoded.ok, true)
    if (mixedDecoded.ok) assert.deepEqual(mixedDecoded.value.seed, vaseSeed)

    // Conflicting wallets fail closed
    const conflictingPool = [
      ...sharesA.value.slice(0, 3),
      ...conflictingShares.value.slice(0, 2),
    ].join('\n')
    assert.equal(
      inspectVaseRecoveryInput(conflictingPool, checkpoint).state,
      'invalid',
    )
    assert.deepEqual(
      decodeVaseRecoveryInput(conflictingPool, { expectedCheckpoint: checkpoint }),
      { ok: false, error: { code: 'conflicting-wallets' } },
    )

    // Constant-time seed match verification
    assert.equal(verifyVaseRecoveryMatchesSeed(code, checkpoint, vaseSeed), true)
    assert.equal(
      verifyVaseRecoveryMatchesSeed(
        sharesA.value.slice(0, 3).join('\n'),
        checkpoint,
        vaseSeed,
      ),
      true,
    )
    assert.equal(
      verifyVaseRecoveryMatchesSeed(code, checkpoint, new Uint8Array(32).fill(9)),
      false,
    )
    assert.equal(
      verifyVaseRecoveryMatchesSeed('invalid', checkpoint, vaseSeed),
      false,
    )
  })
})
