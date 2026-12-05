// Source: docs/lotus-v2/examples/psbt-profile-vectors.json (same bytes as
// lotusd src/lotus_v2/psbt_test/profile_vectors.json).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parsePsbt } from '../src/psbt.js'
import {
  LOTUS_V2_REGTEST,
  parseLotusNativePsbt,
  parseLotusNativePsbtBase64,
  lotusNativePsbtToBase64,
  serializeLotusNativePsbt,
  createLotusNativePsbt,
  combineLotusNativePsbt,
  lotusNativePsbtKey,
  LOTUS_NATIVE_PSBT_VERSION,
  LOTUS_NATIVE_PSBT_MAX_BYTES,
} from '../src/lotus-v2.js'
const vectors = JSON.parse(
  readFileSync(
    join(__dirname, 'fixtures/lotus-v2/psbt-profile-vectors.json'),
    'utf8',
  ),
) as {
  positive: { name: string; hex: string; canonical_hex?: string }[]
  negative: { name: string; hex: string }[]
}
const chain = {
  ...LOTUS_V2_REGTEST,
  chainId: Array.from({ length: 32 }, (_, i) =>
    i.toString(16).padStart(2, '0'),
  ).join(''),
}
const bytes = (s: string) => new Uint8Array(Buffer.from(s, 'hex'))
describe('native PSBT profile vectors', () => {
  test.each(vectors.positive)('$name', ({ hex, canonical_hex }) => {
    const parsed = parseLotusNativePsbt(chain, bytes(hex))
    expect(parsed.version).toBe(LOTUS_NATIVE_PSBT_VERSION)
    expect(parsed.coinAuthentication).toBe('not-checked')
    expect(
      Buffer.from(serializeLotusNativePsbt(chain, parsed)).toString('hex'),
    ).toBe(canonical_hex ?? hex)
  })
  test.each(vectors.negative)('$name', ({ hex }) =>
    expect(() => parseLotusNativePsbt(chain, bytes(hex))).toThrow(),
  )
  test('wrong chain must fail closed', () =>
    expect(() =>
      parseLotusNativePsbt(LOTUS_V2_REGTEST, bytes(vectors.positive[0].hex)),
    ).toThrow('chain ID'))
  test('creator round-trips empty unsigned template', () => {
    const parsed = parseLotusNativePsbt(chain, bytes(vectors.positive[0].hex))
    expect(
      serializeLotusNativePsbt(
        chain,
        createLotusNativePsbt(chain, parsed.transaction),
      ),
    ).toEqual(bytes(vectors.positive[0].hex))
  })
  test('rejects oversized wire before parsing', () =>
    expect(() =>
      parseLotusNativePsbt(
        chain,
        new Uint8Array(LOTUS_NATIVE_PSBT_MAX_BYTES + 1),
      ),
    ).toThrow('too large'))
})

test('RPC Base64 round trips without legacy parsing or noncanonical padding', () => {
  for (const vector of vectors.positive) {
    const b64 = Buffer.from(vector.hex, 'hex').toString('base64')
    const parsed = parseLotusNativePsbtBase64(chain, b64)
    expect(lotusNativePsbtToBase64(chain, parsed)).toBe(
      Buffer.from(vector.canonical_hex ?? vector.hex, 'hex').toString('base64'),
    )
    expect(() => parsePsbt(b64)).toThrow()
  }
  expect(() => parseLotusNativePsbtBase64(chain, 'AB==')).toThrow('padding')
  expect(() => parseLotusNativePsbtBase64(chain, 'AAAA\n')).toThrow()
})
test('typed coin, proof and requests remain explicitly unauthenticated', () => {
  const v = vectors.positive.find(
    p => p.name === 'single-leaf-proof-framing-only',
  )
  if (!v) throw new Error('missing proof fixture')
  const parsed = parseLotusNativePsbt(chain, bytes(v.hex))
  expect(parsed.coinAuthentication).toBe('not-checked')
  expect(parsed.inputDetails[0].coin?.output.value).toBe(1000n)
  expect(parsed.inputDetails[0].coin?.expirationHeight).toBe(131400n)
  expect(parsed.inputDetails[0].requests[0]).toMatchObject({
    witness: 0,
    argument: 0,
    scheme: 0,
    mode: 0,
  })
  expect(parsed.inputDetails[0].proof?.siblings).toHaveLength(0)
  expect(parsed.utxoRoot?.length).toBe(32)
})
test('serialization fails closed on malformed edited maps', () => {
  const doc = parseLotusNativePsbt(chain, bytes(vectors.positive[0].hex))
  expect(() =>
    serializeLotusNativePsbt(chain, {
      ...doc,
      global: [...doc.global, doc.global[0]],
    }),
  ).toThrow('duplicate')
})

test('combines only the same template and nonconflicting map values', () => {
  const original = parseLotusNativePsbt(chain, bytes(vectors.positive[0].hex))
  const extended = {
    ...original,
    inputs: [
      [
        ...original.inputs[0],
        { key: lotusNativePsbtKey(0x80), value: Uint8Array.of(42) },
      ],
    ],
  }
  const merged = combineLotusNativePsbt(chain, original, extended)
  expect(merged.inputs[0]).toEqual(extended.inputs[0])
  const conflict = {
    ...extended,
    inputs: [[{ key: lotusNativePsbtKey(0x80), value: Uint8Array.of(43) }]],
  }
  expect(() => combineLotusNativePsbt(chain, extended, conflict)).toThrow(
    'conflicting',
  )
  expect(() =>
    combineLotusNativePsbt(
      chain,
      original,
      parseLotusNativePsbt(chain, bytes(vectors.positive[3].hex)),
    ),
  ).toThrow('different templates')
})
