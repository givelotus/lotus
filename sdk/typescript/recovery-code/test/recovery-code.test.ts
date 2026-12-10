import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { describe, it } from 'node:test'

import * as recoveryCode from '../src/recovery-code.ts'
import * as gf32RecoveryShares from '../src/gf32-recovery-shares.ts'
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
} from '../src/gf32-recovery-shares.ts'
import * as recoveryCodePkg from '../src/index.ts'
import {
  recoveryCodeSecretPayloadSymbols,
  createMasterPayload,
  decodeRecoveryCode,
  encodeRecoveryCode,
  recoverRecoveryCode,
  recoverRecoveryCodeExact,
  splitRecoveryCode,
  validateRecoveryCodeChecksum,
  validateMasterPayload,
} from '../src/index.ts'
import { sha256 } from '../src/sha256.ts'

function seed(): Uint8Array {
  return Uint8Array.from({ length: 32 }, (_, index) => index)
}

function fromHex(hex: string): Uint8Array {
  return Uint8Array.from({ length: hex.length / 2 }, (_, index) =>
    Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16),
  )
}

describe('internal zero-dependency SHA-256', () => {
  it('matches node:crypto across empty, short, boundary, and multi-block inputs', () => {
    for (const length of [0, 1, 3, 32, 55, 56, 57, 63, 64, 65, 119, 120, 128, 256]) {
      const input = Uint8Array.from(
        { length },
        (_, index) => (index * 37 + 13) & 0xff,
      )
      const expected = new Uint8Array(createHash('sha256').update(input).digest())
      assert.deepEqual(sha256(input), expected)
    }
  })
})

describe('Lotus Recovery Code standard-checksum core', () => {
  it('supports the pinned 64-byte long vector and uniform uppercase input', () => {
    const encoded =
      'MS100C8VSM32ZXFGUHPCHTLUPZRY9X8GF2TVDW0S3JN54KHCE6MUA7LQPZYGSFJD6AN074RXVCEMLH8WU3TK925ACDEFGHJKLMNPQRSTUVWXY06FHPV80UNDVARHRAK'
    const expected =
      'dc5423251cb87175ff8110c8531d0952d8d73e1194e95b5f19d6f9df7c01111104c9baecdfea8cccc677fb9ddc8aec5553b86e528bcadfdcc201c17c638c47e9'
    assert.equal(validateRecoveryCodeChecksum(encoded), true)
    const decoded = decodeRecoveryCode(encoded)
    assert.equal(decoded.ok, true)
    if (!decoded.ok || decoded.value.seed === null) return
    assert.deepEqual(decoded.value.seed, fromHex(expected))
    const canonical = encodeRecoveryCode({
      threshold: 0,
      identifier: '0c8v',
      index: 's',
      secret: decoded.value.seed,
    })
    assert.equal(canonical.ok, true)
    if (!canonical.ok) return
    assert.notEqual(canonical.value, encoded.toLowerCase())
    const redecoded = decodeRecoveryCode(canonical.value)
    assert.equal(redecoded.ok, true)
    if (redecoded.ok) {
      assert.deepEqual(redecoded.value.seed, fromHex(expected))
    }
    assert.deepEqual(decodeRecoveryCode(`mS${encoded.slice(2)}`), {
      ok: false,
      error: { code: 'bad-format' },
    })
  })

  it('constructs and validates the frozen master payload', () => {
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
    const split = splitRecoveryCode({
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
    const recovered = recoverRecoveryCodeExact(split.value.slice(0, 2))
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
    const symbols = recoveryCodeSecretPayloadSymbols(master.value)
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
      assert.equal(validateRecoveryCodeChecksum(vector), true)
      const decoded = decodeRecoveryCode(vector)
      assert.equal(decoded.ok, true)
      if (decoded.ok) {
        assert.deepEqual(decoded.value.seed, fromHex(expected))
      }
    }
    assert.equal(
      validateRecoveryCodeChecksum(`${vectors[0][0].slice(0, -1)}q`),
      false,
    )

    const shareVector = 'ms12namea320zyxwvutsrqpnmlkjhgfedcaxrpp870hkkqrm'
    const decoded = decodeRecoveryCode(shareVector)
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
    assert.equal(validateRecoveryCodeChecksum(invalid), true)
    assert.deepEqual(decodeRecoveryCode(invalid), {
      ok: false,
      error: { code: 'unsupported-length' },
    })
    const seventeen = new Uint8Array(17)
    assert.deepEqual(
      encodeRecoveryCode({
        threshold: 0,
        identifier: 'seed',
        index: 's',
        secret: seventeen,
      }),
      { ok: false, error: { code: 'unsupported-length' } },
    )
    assert.deepEqual(
      splitRecoveryCode({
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
      encodeRecoveryCode({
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
      encodeRecoveryCode({
        threshold: 0,
        identifier: 'cash',
        index: 's',
        secret: oversized,
      }),
      { ok: false, error: { code: 'unsupported-length' } },
    )
    assert.deepEqual(
      splitRecoveryCode({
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
    const encoded = encodeRecoveryCode({
      threshold: 0,
      identifier: 'cash',
      index: 's',
      secret: seed(),
    })
    assert.equal(encoded.ok, true)
    if (!encoded.ok) return
    const decoded = decodeRecoveryCode(encoded.value)
    assert.equal(decoded.ok, true)
    if (!decoded.ok) return
    assert.equal(decoded.value.threshold, 0)
    assert.equal(decoded.value.identifier, 'cash')
    assert.deepEqual(decoded.value.seed, seed())
    assert.deepEqual(
      encodeRecoveryCode({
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
      encodeRecoveryCode({
        threshold: 2,
        identifier: 'cash',
        index: 'q',
        secret: seed(),
      }),
      { ok: false, error: { code: 'invalid-index' } },
    )
    assert.equal(
      encodeRecoveryCode({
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
    const encoded = encodeRecoveryCode({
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
      const decoded = decodeRecoveryCode(encoded.value)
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
    const expected = encodeRecoveryCode({
      threshold: 0,
      identifier: 'cash',
      index: 's',
      secret: original,
    })
    const actual = encodeRecoveryCode({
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
    assert.equal(validateRecoveryCodeChecksum(length91), true)
    assert.equal(validateRecoveryCodeChecksum(length92), false)
    assert.equal(validateRecoveryCodeChecksum(length93), false)
  })

  it('splits and recovers from every threshold-sized subset', () => {
    const split = splitRecoveryCode({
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
      const recovered = recoverRecoveryCode(
        subset.map(index => split.value[index] ?? ''),
      )
      assert.deepEqual(recovered, { ok: true, value: seed() })
    }
  })

  it('snapshots split buffers and recovery array elements once', () => {
    const original = seed()
    const mutable = new Uint8Array(original)
    const split = splitRecoveryCode({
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
    assert.deepEqual(recoverRecoveryCode(alternating), {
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
    assert.deepEqual(recoverRecoveryCode(proxied), { ok: true, value: original })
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
        splitRecoveryCode({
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
      assert.deepEqual(recoverRecoveryCode(recoveryShares), {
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
    assert.deepEqual(recoverRecoveryCode([secret, a, c]), {
      ok: false,
      error: { code: 'invalid-index' },
    })
    assert.deepEqual(
      recoverRecoveryCode([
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
    const result = encodeRecoveryCode({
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
      splitRecoveryCode({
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
      recoverRecoveryCode([left.value[0] ?? '', left.value[0] ?? '']),
      {
        ok: false,
        error: { code: 'duplicate-share' },
      },
    )
    assert.deepEqual(
      recoverRecoveryCode([left.value[0] ?? '', right.value[1] ?? '']),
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
      recoverRecoveryCode([
        left.value[0] ?? '',
        left.value[1] ?? '',
        other.value[2] ?? '',
      ]),
      { ok: false, error: { code: 'wrong-share-count' } },
    )
    const corrupted = `${left.value[0]?.slice(0, -1)}q`
    assert.equal(decodeRecoveryCode(corrupted).ok, false)
    assert.deepEqual(
      splitRecoveryCode({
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
    const result = recoveryCodePkg.splitRecoveryCode({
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
      const decoded = recoveryCodePkg.decodeRecoveryCode(text)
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
        const derived = recoveryCodePkg.interpolateRecoveryCodeSymbols(subset, share.index)
        assert.deepEqual(derived, { ok: true, value: share.payload })
      }
      const symbols = recoveryCodePkg.interpolateRecoveryCodeSymbols(subset, 's')
      if (!symbols.ok) throw new Error(symbols.error.code)
      assert.deepEqual(recoveryCodePkg.recoveryCodeSymbolsToBytes(symbols.value), {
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
      code(recoveryCodePkg.interpolateRecoveryCodeSymbols([shares[0]!, shares[0]!], 's')),
      'duplicate-share',
    )
    assert.equal(
      code(recoveryCodePkg.interpolateRecoveryCodeSymbols(shares.slice(0, 2), 'b')),
      'invalid-index',
    )
    assert.equal(
      code(
        recoveryCodePkg.interpolateRecoveryCodeSymbols(
          [shares[0]!, { index: 'p', payload: new Uint8Array(3) }],
          's',
        ),
      ),
      'inconsistent-share',
    )
    assert.equal(
      code(recoveryCodePkg.interpolateRecoveryCodeSymbols([shares[0]!], 's')),
      'wrong-share-count',
    )
  })
})

describe('application framing primitives preserve standard Lotus Recovery Code', () => {
  it('generalized HRP expansion matches the pinned standard long checksum', () => {
    const text =
      'MS100C8VSM32ZXFGUHPCHTLUPZRY9X8GF2TVDW0S3JN54KHCE6MUA7LQPZYGSFJD6AN074RXVCEMLH8WU3TK925ACDEFGHJKLMNPQRSTUVWXY06FHPV80UNDVARHRAK'.toLowerCase()
    const values = Array.from(text.slice(3), char =>
      recoveryCodePkg.GF32_ALPHABET.indexOf(char),
    )
    assert.equal(recoveryCodePkg.verifyLongBchChecksum('ms', values), true)
    assert.deepEqual(
      recoveryCodePkg.createLongBchChecksum('ms', values.slice(0, -15)),
      values.slice(-15),
    )
    assert.equal(recoveryCodePkg.verifyLongBchChecksum('fr', values), false)
    assert.equal(decodeRecoveryCode(text).ok, true)
    assert.equal(decodeRecoveryCode(`fr1${text.slice(3)}`).ok, false)
  })

  it('long BCH enforces expanded length bounds', () => {
    assert.throws(() => recoveryCodePkg.createLongBchChecksum('fr', Array(75).fill(0)))
    const maximum = Array<number>(1003).fill(0)
    const check = recoveryCodePkg.createLongBchChecksum('fr', maximum)
    assert.equal(
      recoveryCodePkg.verifyLongBchChecksum('fr', [...maximum, ...check]),
      true,
    )
    assert.throws(() =>
      recoveryCodePkg.createLongBchChecksum('fr', Array(1004).fill(0)),
    )
  })

  it('degree-zero primitive leaves standard share threshold rules unchanged', () => {
    const row = new Uint8Array([1, 2, 3])
    const primitive = recoveryCodePkg.interpolateGf32Symbols(
      [{ index: 'q', payload: row }],
      's',
    )
    assert.equal(
      primitive.ok && primitive.value.every((value, i) => value === row[i]),
      true,
    )
    if (primitive.ok) primitive.value.fill(0)
    assert.equal(
      recoveryCodePkg.interpolateRecoveryCodeSymbols([{ index: 'q', payload: row }], 's').ok,
      false,
    )
  })
})

describe('gf32-recovery-shares and bip93-recovery-code module boundaries', () => {
  it('re-exports every primitive from index without breaking existing callers', () => {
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

    assert.equal(recoveryCodePkg.encodeRecoveryCode, recoveryCode.encodeRecoveryCode)
    assert.equal(recoveryCodePkg.decodeRecoveryCode, recoveryCode.decodeRecoveryCode)
    assert.equal(
      recoveryCodePkg.validateRecoveryCodeChecksum,
      recoveryCode.validateRecoveryCodeChecksum,
    )
    assert.equal(
      recoveryCodePkg.recoveryCodeSecretPayloadSymbols,
      recoveryCode.recoveryCodeSecretPayloadSymbols,
    )
    assert.equal(
      recoveryCodePkg.interpolateRecoveryCodeSymbols,
      recoveryCode.interpolateRecoveryCodeSymbols,
    )
    assert.equal(
      recoveryCodePkg.recoveryCodeSymbolsToBytes,
      recoveryCode.recoveryCodeSymbolsToBytes,
    )
    assert.equal(recoveryCodePkg.splitRecoveryCode, recoveryCode.splitRecoveryCode)
    assert.equal(recoveryCodePkg.recoverRecoveryCodeExact, recoveryCode.recoverRecoveryCodeExact)
    assert.equal(recoveryCodePkg.recoverRecoveryCode, recoveryCode.recoverRecoveryCode)
    assert.equal(
      recoveryCodePkg.generateRecoveryIdentifier,
      recoveryCode.generateRecoveryIdentifier,
    )
    assert.equal(
      recoveryCodePkg.recoverRecoveryCodeFromPool,
      recoveryCode.recoverRecoveryCodeFromPool,
    )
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
        assert.ok(recoveryCodePkg.GF32_ALPHABET.includes(ch))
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
    const validateFrank = (secret: Uint8Array) => validateMasterPayload(secret).ok

    const single = encodeRecoveryCode({
      threshold: 0,
      identifier: 'vase',
      index: 's',
      secret: master.value,
    })
    assert.equal(single.ok, true)
    if (!single.ok) return

    // Single k=0 code with blank lines and duplicate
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

    // Two distinct split generations of the same wallet (legacy 'vase' + random ID)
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

    // Pool with 2 shares of Gen A (complete), 1 stray share of Gen B, duplicate, blank line, and bad checksum
    const badShare = `${genA.value[2]!.slice(0, -1)}q`
    const mixed = recoveryCodePkg.recoverRecoveryCodeFromPool(
      [
        '',
        genB.value[0]!, // unused (incomplete genB)
        genA.value[0]!, // supports
        badShare, // invalid
        genA.value[0]!, // duplicate
        genA.value[2]!, // supports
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

    // Both Gen A and Gen B complete for the SAME wallet -> succeeds and credits all supporting shares
    const bothComplete = recoveryCodePkg.recoverRecoveryCodeFromPool(
      [genA.value[0]!, genA.value[1]!, genB.value[0]!, genB.value[2]!, genB.value[4]!],
      { validateSecret: validateFrank },
    )
    assert.equal(bothComplete.ok, true)
    if (!bothComplete.ok) return
    assert.deepEqual(bothComplete.value.secret, master.value)
    assert.equal(bothComplete.value.usedCount, 5)
    assert.equal(bothComplete.value.ignoredCount, 0)

    // Extra shares in same group (3 of 3 for 2-of-3) without validateSecret -> polynomial consistency succeeds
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
      identifier: 'vase', // same legacy identifier, different wallet!
      indices: ['q', 'p', 'z', 'r'],
      secret: masterB.value,
      randomBytes: length => new Uint8Array(length).fill(29),
    })
    assert.equal(splitA.ok, true)
    assert.equal(splitB.ok, true)
    if (!splitA.ok || !splitB.ok) return

    // 2 real shares of A + 1 forged share from B (same identifier):
    // - With validateSecret: recovers A cleanly, marks forged share 'unused'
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

    // - Without validateSecret: 2 real + 1 forged cannot be distinguished -> fails closed
    assert.deepEqual(
      recoveryCodePkg.recoverRecoveryCodeFromPool([
        splitA.value[0]!,
        splitA.value[1]!,
        splitB.value[2]!,
      ]),
      { ok: false, error: { code: 'inconsistent-share' } },
    )

    // - Without validateSecret: 3 real + 1 forged has polynomial confirmation -> recovers A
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

    // Two complete groups for DIFFERENT wallets (same legacy ID) -> fails closed with 'conflicting-wallets'
    assert.deepEqual(
      recoveryCodePkg.recoverRecoveryCodeFromPool(
        [splitA.value[0]!, splitA.value[1]!, splitB.value[2]!, splitB.value[3]!],
        { validateSecret: validateFrank },
      ),
      { ok: false, error: { code: 'conflicting-wallets' } },
    )

    // Two complete groups for DIFFERENT wallets (different IDs) -> fails closed with 'conflicting-wallets'
    const splitC = splitRecoveryCode({
      threshold: 2,
      identifier: 'k7m2',
      indices: ['q', 'p', 'z'],
      secret: masterB.value,
      randomBytes: length => new Uint8Array(length).fill(41),
    })
    assert.equal(splitC.ok, true)
    if (!splitC.ok) return
    assert.deepEqual(
      recoveryCodePkg.recoverRecoveryCodeFromPool(
        [splitA.value[0]!, splitA.value[1]!, splitC.value[0]!, splitC.value[1]!],
        { validateSecret: validateFrank },
      ),
      { ok: false, error: { code: 'conflicting-wallets' } },
    )
  })
})
