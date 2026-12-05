import type { LotusV2ChainDescriptor } from './types.js'

// Native transaction descriptors for regtest and the commissioned temporary
// testnet profile. The address codec recognizes the unassigned mainnet HRP.

const SPEC =
  'Lotus repository docs/lotus-v2/ (read 2026-11-19): decisions/encoding-and-signatures.md (P01), decisions/commitments-and-state.md (P02), addresses.md'

export const LOTUS_V2_REGTEST: LotusV2ChainDescriptor = Object.freeze({
  format: 'lotus-v2' as const,
  protocolId: 'lotus-v2-regtest',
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
    kind: 'lotus-v2-typed' as const,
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
    'Regtest genesis is pinned in docs/lotus-v2/network-profiles/v1.json as genesis_chronik_hex.',
    'Checksum constant K["rxpi"] = 0x8172b45d63: addresses.md "Checksum"',
  ]),
})

// This profile is for the temporary chain only. A successor testnet must
// provide its own chain identity before a wallet can use it.
export const LOTUS_V2_TESTNET: LotusV2ChainDescriptor = Object.freeze({
  ...LOTUS_V2_REGTEST,
  protocolId: 'lotus-v2-testnet',
  network: 'testnet' as const,
  chainId: '5f5e904cc5dfab62a8b62ee22551bca02e47a6d92d0de1f73c150e906bc3851b',
  genesisHash:
    '73385671f9a3af0b0f7d2d31b8756ab5359f533f6ce1204840577b8400000000',
  identityProbes: Object.freeze([
    Object.freeze({
      kind: 'block-hash' as const,
      capability: 'chronik' as const,
      height: 1,
      // The legacy Chronik block API reports hashes in conventional display order.
      expected:
        '000006ca2b782e0062ce50dc8c17e75fdf523b1ab885e7f6d7529169d8974ea8',
    }),
  ]),
  allowedProxyCapabilities: Object.freeze(['chronik' as const]),
  address: Object.freeze({
    ...LOTUS_V2_REGTEST.address,
    hrp: 'txpi',
    checksumConstant: 0xadda0f1635n,
  }),
  sources: Object.freeze([
    SPEC,
    'Commissioned profile lotus-v2-commissioned-testnet-digest-v1, lotusd 81854d7c8028',
    'Testnet genesis is pinned in docs/lotus-v2/network-profiles/v1.json as genesis_chronik_hex.',
    'Block one verified through the public WebSocket peer on 2026-11-30',
  ]),
})

export const LOTUS_V2_CHAINS: readonly LotusV2ChainDescriptor[] = Object.freeze(
  [LOTUS_V2_REGTEST, LOTUS_V2_TESTNET],
)
