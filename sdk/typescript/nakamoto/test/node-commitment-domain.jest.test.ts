// Every Lotus descriptor hashes with the node's "Lotus/<name>" tags.
//
// Vectors from lotusd lotus-v20.0.0-preview.5 (cda82be7e1):
// - src/test/lotus_tagged_hash_tests.cpp: TaggedHash(Output, "abc").
// - src/test/data/fee_vectors.json "keyhash-payment-1in-2out": the spent coin
//   is locked to the keyhash branch of the x-only generator point, whose leaf
//   is ca8f5799...4f48.

import { hexToBytes } from '@noble/hashes/utils.js'
import {
  LOTUS_CHAINS,
  LOTUS_REGTEST,
  LOTUS_TESTNET,
  decodeLotusRawAddress,
  encodeLotusKeyhashAddress,
  lotusKeyhash,
  lotusTaggedHash,
  lotusTestnetDescriptor,
} from '../src/lotus.js'

const toHex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex')

const NODE_OUTPUT_ABC =
  '408fd9036f47a6df86f6b81c909c5e1dd15fb68b401e179ae281fd2234c88b3e'
const GENERATOR_X =
  '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
const NODE_KEYHASH_LEAF =
  'ca8f5799ed929f3228759c15646b8bf67e407ebf477261f4021093dce28f4f48'

describe('node commitment domain', () => {
  const hosted = lotusTestnetDescriptor(
    'lotus-public-testnet-2',
    '11'.repeat(32),
  )

  test.each([...LOTUS_CHAINS, hosted].map(chain => [chain.protocolId, chain]))(
    '%s hashes with the node tags',
    (_id, chain) => {
      expect(
        toHex(
          lotusTaggedHash(chain, 'output', new TextEncoder().encode('abc')),
        ),
      ).toBe(NODE_OUTPUT_ABC)
    },
  )

  test('a decoded keyhash address locks to the node branch leaf', () => {
    const keyhash = lotusKeyhash(hexToBytes(GENERATOR_X))
    for (const chain of [LOTUS_REGTEST, LOTUS_TESTNET]) {
      const decoded = decodeLotusRawAddress(
        encodeLotusKeyhashAddress(chain, keyhash),
      )
      if (!decoded.ok || decoded.value.destination.type !== 1)
        throw new Error('expected a keyhash address')
      expect(toHex(decoded.value.destination.root)).toBe(NODE_KEYHASH_LEAF)
    }
  })
})
