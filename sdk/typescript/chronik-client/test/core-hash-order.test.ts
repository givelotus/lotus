import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ChronikClient,
  CoreProto,
  DEFAULT_CORE_HASH_ORDER,
  PROTOBUF_CONTENT_TYPE,
  coreHashHex,
  fromHex,
  reverseHex32,
} from '../dist/index.js'

const DIGEST = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f'
const DISPLAY = '1f1e1d1c1b1a191817161514131211100f0e0d0c0b0a09080706050403020100'
const DIGEST_BYTES = fromHex(DIGEST)

function pbResponse(bytes: Uint8Array): Response {
  return new Response(Uint8Array.from(bytes), {
    status: 200,
    headers: { 'content-type': PROTOBUF_CONTENT_TYPE },
  })
}

void test('DEFAULT_CORE_HASH_ORDER is reverse-native and reverseHex32 round-trips', () => {
  assert.equal(DEFAULT_CORE_HASH_ORDER, 'reverse-native')
  assert.equal(reverseHex32(DIGEST), DISPLAY)
  assert.equal(reverseHex32(DISPLAY), DIGEST)
  assert.equal(coreHashHex(DIGEST_BYTES), DISPLAY)
  assert.equal(coreHashHex(DIGEST_BYTES, 'native'), DIGEST)
  assert.throws(() => reverseHex32('not-hex'))
  assert.throws(() => reverseHex32('00'.repeat(31)))
  assert.throws(() => reverseHex32(DIGEST.toUpperCase()))
})

void test('ChronikClient uses the configured coreHashOrder for core tx and block selectors', async () => {
  const requested: string[] = []
  for (const [order, expected] of [
    ['reverse-native', DISPLAY],
    ['native', DIGEST],
  ] as const) {
    const client = new ChronikClient({
      baseUrl: 'https://chronik.example',
      coreHashOrder: order,
      fetch: async input => {
        const path = new URL(String(input)).pathname
        requested.push(path)
        if (path.startsWith('/tx/')) {
          return pbResponse(
            CoreProto.Tx.encode({
              ...CoreProto.Tx.decode(new Uint8Array()),
              txid: DIGEST_BYTES,
              block: {
                hash: DIGEST_BYTES,
                height: 7,
                timestamp: 1_700_000_000n,
              },
            }).finish(),
          )
        }
        return pbResponse(
          CoreProto.Block.encode({
            blockInfo: {
              ...CoreProto.BlockInfo.decode(new Uint8Array()),
              hash: DIGEST_BYTES,
              height: 7,
              timestamp: 1_700_000_000n,
              sumInputSats: '0',
              sumCoinbaseOutputSats: '0',
              sumNormalOutputSats: '0',
              sumBurnedSats: '0',
            },
          }).finish(),
        )
      },
    })

    const tx = await client.tx(expected)
    assert.equal(tx.txid, expected)
    assert.equal(tx.block?.height, 7)

    const block = await client.block(7)
    assert.equal(block.blockInfo.hash, expected)
    assert.equal(block.blockInfo.timestamp, 1_700_000_000n)
  }

  assert.deepEqual(
    requested.filter(p => p.startsWith('/tx/')),
    [`/tx/${DISPLAY}`, `/tx/${DIGEST}`],
  )
})
