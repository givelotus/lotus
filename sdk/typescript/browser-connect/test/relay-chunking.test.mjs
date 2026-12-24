import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DIRECTION_D2W,
  MAX_WIRE_FRAME_BYTES,
  RELAY_CHUNK_MAX_ASSEMBLED_BYTES,
  RELAY_CHUNK_TYPE,
  RelayChunkAssembler,
  encryptRelayEnvelope,
  splitRelayPayloadIntoChunks,
  utf8Bytes,
} from '../dist/wallet-entry.js'

test('splitRelayPayloadIntoChunks returns null for small payloads (backwards-compatible)', () => {
  const small = JSON.stringify({ protocol: 'browser-connect/1', id: 'req-1', method: 'wallet_authenticate' })
  assert.equal(splitRelayPayloadIntoChunks(small, 'chk-1'), null)
})

test('250KB contractCall artifact chunks stay under MAX_WIRE_FRAME_BYTES and reassemble out-of-order', async () => {
  const largePayload = {
    protocol: 'browser-connect/1',
    id: 'req-poker-1',
    method: 'wallet_fulfillIntent',
    intent: {
      kind: 'contractCall',
      artifact: {
        contract: 'PokerTable',
        source: { text: 'contract PokerTable { ' + 'a'.repeat(240_000) + ' }' },
        methods: [{ name: 'join', scriptHex: 'bb'.repeat(5_000) }],
      },
    },
  }
  const jsonText = JSON.stringify(largePayload)
  assert.ok(utf8Bytes(jsonText).length > 250_000)

  const chunks = splitRelayPayloadIntoChunks(jsonText, 'chk-poker-1')
  assert.ok(Array.isArray(chunks) && chunks.length >= 10)

  const key = new Uint8Array(32).fill(7)
  const topicBytes = new Uint8Array(32).fill(9)
  for (let i = 0; i < chunks.length; i += 1) {
    assert.equal(chunks[i].type, RELAY_CHUNK_TYPE)
    const encrypted = await encryptRelayEnvelope({
      key,
      topicBytes,
      direction: DIRECTION_D2W,
      epoch: 0,
      seq: BigInt(i),
      plaintext: utf8Bytes(JSON.stringify(chunks[i])),
    })
    assert.ok(
      encrypted.wireEnvelope.length <= MAX_WIRE_FRAME_BYTES,
      `chunk ${i} wire envelope (${encrypted.wireEnvelope.length}B) must fit in ${MAX_WIRE_FRAME_BYTES}B`,
    )
    // Also verify the base64url JSON WebSocket publish frame stays strictly under 65,536 bytes
    const wsFrame = JSON.stringify({
      type: 'publish',
      id: `pub-${i}`,
      topic: 'a'.repeat(64),
      payload: encrypted.wireEnvelopeBase64Url,
      ttlSec: 300,
    })
    assert.ok(
      utf8Bytes(wsFrame).length <= 65_536,
      `chunk ${i} WS frame (${utf8Bytes(wsFrame).length}B) must fit in 65,536B relay server limit`,
    )
  }

  // Reassemble in reverse order (out-of-order delivery)
  const assembler = new RelayChunkAssembler()
  let result = null
  for (let i = chunks.length - 1; i >= 0; i -= 1) {
    result = assembler.feed(chunks[i])
    if (i > 0) {
      assert.deepEqual(result, { complete: false })
    }
  }
  assert.equal(result?.complete, true)
  assert.deepEqual(result?.payload, largePayload)
})

test('splitRelayPayloadIntoChunks rejects payloads exceeding max assembled bytes', () => {
  const huge = 'x'.repeat(RELAY_CHUNK_MAX_ASSEMBLED_BYTES + 1)
  assert.throws(() => splitRelayPayloadIntoChunks(huge, 'chk-huge'))
})
