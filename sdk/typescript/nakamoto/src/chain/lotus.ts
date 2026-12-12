import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'

import { reverseBytes } from '../bytes.js'
import type { LotusChainDescriptor } from './types.js'
import {
  testnetBlockOneDigest,
  testnetChainId,
  testnetGenesisHash,
} from './lotus-testnet.generated.js'

// Native transaction descriptors for regtest and the commissioned temporary
// testnet profile. The address codec recognizes the unassigned mainnet HRP.

const SPEC =
  'Lotus repository docs/lotus/ (read 2026-11-19): decisions/encoding-and-signatures.md (P01), decisions/commitments-and-state.md (P02), addresses.md'

export const LOTUS_REGTEST: LotusChainDescriptor = Object.freeze({
  format: 'lotus' as const,
  protocolId: 'lotus-regtest',
  proxyFamily: 'bitcoin' as const,
  allowedProxyCapabilities: Object.freeze([
    'json-rpc' as const,
    'chronik' as const,
  ]),
  identityProbes: Object.freeze([
    Object.freeze({
      kind: 'operator-block-checkpoint' as const,
      capability: 'json-rpc' as const,
    }),
    Object.freeze({
      kind: 'operator-block-checkpoint' as const,
      capability: 'chronik' as const,
    }),
  ]),
  network: 'regtest' as const,
  chainId: '00'.repeat(32),
  genesisHash:
    'fe7a9139937396ffbc37b1fdf51b58a37460d23c1dce73dc6f0a1fd031af7419',
  transactionVersion: 7 as const,
  hash: Object.freeze({
    kind: 'blake3-tagged' as const,
    tagPrefix: 'Lotus/v2/' as const,
  }),
  merkle: Object.freeze({
    kind: 'indexed-tagged' as const,
    oddRule: 'pad-zero' as const,
  }),
  address: Object.freeze({
    kind: 'lotus-typed' as const,
    hrp: 'rxpi',
    checksumConstant: 0x8172b45d63n,
    types: Object.freeze([0 as const, 1 as const]),
  }),
  signature: Object.freeze({
    kind: 'bip340-x-only' as const,
    modes: Object.freeze([0 as const, 1 as const, 2 as const]),
  }),
  sources: Object.freeze([
    SPEC,
    'Regtest ChainID is 32 zero bytes: addresses.md "Adding a network" (regtest chain_id 00..00) and lotusd kernel/chainparams.cpp V2_REGTEST_CHAIN_ID{}',
    'Regtest genesis is pinned in docs/lotus/network-profiles/v1.json as genesis_chronik_hex.',
    'Checksum constant K["rxpi"] = 0x8172b45d63: addresses.md "Checksum"',
  ]),
})

/** Describe the admitted testnet using the selected core Chronik client hash order. */
export function lotusPublicTestnetDescriptor(
  coreHashOrder: 'native' | 'reverse-native' = 'reverse-native',
): LotusChainDescriptor {
  const checkpoint =
    coreHashOrder === 'native'
      ? testnetBlockOneDigest
      : bytesToHex(reverseBytes(hexToBytes(testnetBlockOneDigest)))
  return Object.freeze({
    ...LOTUS_REGTEST,
    protocolId: 'lotus-testnet',
    network: 'testnet' as const,
    chainId: testnetChainId,
    genesisHash: testnetGenesisHash,
    identityProbes: Object.freeze([
      Object.freeze({
        kind: 'block-hash' as const,
        capability: 'chronik' as const,
        height: 1,
        expected: checkpoint,
      }),
    ]),
    allowedProxyCapabilities: Object.freeze(['chronik' as const]),
    address: Object.freeze({
      ...LOTUS_REGTEST.address,
      hrp: 'txpi',
      checksumConstant: 0xadda0f1635n,
    }),
    sources: Object.freeze([
      SPEC,
      'Testnet genesis, signing identity and block one come from docs/lotus/network-profiles/v1.json.',
    ]),
  })
}

export const LOTUS_TESTNET = lotusPublicTestnetDescriptor()

export const LOTUS_CHAINS: readonly LotusChainDescriptor[] = Object.freeze([
  LOTUS_REGTEST,
  LOTUS_TESTNET,
])

/** Construct a host-qualified Lotus testnet descriptor with a pinned signing ChainID. */
export function lotusTestnetDescriptor(
  id: string,
  chainId: string,
  genesisHash: string = LOTUS_TESTNET.genesisHash,
): LotusChainDescriptor {
  if (
    typeof id !== 'string' ||
    !/^lotus-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) ||
    id === LOTUS_REGTEST.protocolId ||
    id === 'lotus-v2-regtest' ||
    typeof chainId !== 'string' ||
    !/^[0-9a-f]{64}$/.test(chainId) ||
    chainId === LOTUS_REGTEST.chainId ||
    typeof genesisHash !== 'string' ||
    !/^[0-9a-f]{64}$/.test(genesisHash)
  ) {
    throw new Error('Select a distinct Lotus testnet signing identity')
  }
  return Object.freeze({
    ...LOTUS_REGTEST,
    protocolId: id,
    network: 'testnet' as const,
    chainId,
    genesisHash,
    address: Object.freeze({
      ...LOTUS_REGTEST.address,
      hrp: 'txpi',
      checksumConstant: 0xadda0f1635n,
    }),
    sources: Object.freeze([SPEC, 'Host-selected Lotus testnet profile']),
  })
}
