import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'

import { reverseBytes } from '../bytes.js'
import type { LotusChainDescriptor } from './types.js'
import {
  LOTUS_SIGNING_PROFILES,
  LOTUS_TESTNET_COMMITMENT_PROFILES,
} from './lotus-signing.generated.js'

// Mainnet signing metadata is known before a genesis admits transactions.

const SPEC =
  'Lotus repository docs/lotus/ (read 2026-11-19): decisions/encoding-and-signatures.md (P01), decisions/commitments-and-state.md (P02), addresses.md'

export const LOTUS_RESET_COMMITMENTS: LotusChainDescriptor['hash'] =
  Object.freeze({
    kind: 'blake3-tagged',
    tagPrefix: 'Lotus/',
  })

function testnetCommitments(profileId: string): LotusChainDescriptor['hash'] {
  const profile =
    LOTUS_TESTNET_COMMITMENT_PROFILES[
      profileId as keyof typeof LOTUS_TESTNET_COMMITMENT_PROFILES
    ]
  return profile === 'reset' ? LOTUS_RESET_COMMITMENTS : LOTUS_REGTEST.hash
}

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
  chainId: LOTUS_SIGNING_PROFILES.regtest.chainId,
  genesisHash: LOTUS_SIGNING_PROFILES.regtest.genesisHash,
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
    'Regtest signing domain is pinned in docs/lotus/network-profiles/v1.json as signing_chain_id_hex.',
    'Regtest genesis is pinned in docs/lotus/network-profiles/v1.json as genesis_chronik_hex.',
    'Checksum constant K["rxpi"] = 0x8172b45d63: addresses.md "Checksum"',
  ]),
})

/** The reset profile supports offline signing before an endpoint is qualified. */
export const LOTUS_TESTNET: LotusChainDescriptor = Object.freeze({
  ...LOTUS_REGTEST,
  protocolId: LOTUS_SIGNING_PROFILES.testnet.profileId,
  network: 'testnet',
  chainId: LOTUS_SIGNING_PROFILES.testnet.chainId,
  genesisHash: LOTUS_SIGNING_PROFILES.testnet.genesisHash,
  hash: testnetCommitments(LOTUS_SIGNING_PROFILES.testnet.profileId),
  identityProbes: Object.freeze([]),
  allowedProxyCapabilities: Object.freeze([]),
  address: Object.freeze({
    ...LOTUS_REGTEST.address,
    hrp: 'txpi',
    checksumConstant: 0xadda0f1635n,
  }),
  sources: Object.freeze([
    SPEC,
    'Testnet genesis and signing identity come from docs/lotus/network-profiles/v1.json.',
  ]),
})

/** Require both admission pins before configuring a public Chronik endpoint. */
export function lotusPublicTestnetDescriptor(
  coreHashOrder: 'native' | 'reverse-native' = 'reverse-native',
): LotusChainDescriptor {
  const profile: {
    readonly chainId: string
    readonly blockOneDigest?: string
    readonly indexProfile?: string
  } = LOTUS_SIGNING_PROFILES.testnet
  if (!profile.blockOneDigest || !profile.indexProfile) {
    throw new Error(
      'The reset Lotus testnet needs verified block-one and index checkpoints',
    )
  }
  const checkpoint =
    coreHashOrder === 'native'
      ? profile.blockOneDigest
      : bytesToHex(reverseBytes(hexToBytes(profile.blockOneDigest)))
  return Object.freeze({
    ...LOTUS_TESTNET,
    identityProbes: Object.freeze([
      Object.freeze({
        kind: 'block-hash' as const,
        capability: 'chronik' as const,
        height: 1,
        expected: checkpoint,
      }),
    ]),
    allowedProxyCapabilities: Object.freeze(['chronik' as const]),
  })
}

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
  if (
    id === LOTUS_TESTNET.protocolId &&
    (chainId !== LOTUS_TESTNET.chainId ||
      genesisHash !== LOTUS_TESTNET.genesisHash)
  ) {
    throw new Error(
      'Lotus testnet signing identity differs from the reset profile',
    )
  }
  return Object.freeze({
    ...LOTUS_REGTEST,
    protocolId: id,
    network: 'testnet' as const,
    chainId,
    genesisHash,
    hash: testnetCommitments(id),
    address: Object.freeze({
      ...LOTUS_REGTEST.address,
      hrp: 'txpi',
      checksumConstant: 0xadda0f1635n,
    }),
    sources: Object.freeze([SPEC, 'Host-selected Lotus testnet profile']),
  })
}
