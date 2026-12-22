import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// Raw digest-order genesis and chain IDs from givelotus/lotusd:
// src/test/lotus_v2_genesis_tests.cpp (chain_parameters_keep_their_bytes,
// chain_ids_are_derived_from_the_network_names) and
// test/functional/test_framework/blocktools.py (GENESIS_BLOCK_HEADER).
// Standalone hash text order follows each profile's rpc_genesis_byte_order:
// mainnet, testnet (preview.10), and regtest all use reverse-native.
const NODE = {
  mainnet: {
    // MAINNET_GENESIS_ID in givelotus/lotusd src/kernel/chainparams.cpp, the
    // text getblockhash 0 prints, reversed here to raw digest order.
    genesis: '24d301365eec2e338969ceb8716fc145634d95a050e149455179000000000000',
    chainId: '36df495b8bf7cd48ed5a3edc73f94ecfc83ac88aa3132d25e2728695ba424aab',
    rpcOrder: 'reverse-native',
  },
  testnet: {
    genesis: '5041555a85275ac0428b7aa9c65b65f70b2095e7cfa557676653d1bc03000000',
    chainId: '351f977dc036298ecd5e3fd985695a29ecf5e0f8ddf8a8b41007f4b51367f806',
    rpcOrder: 'reverse-native',
  },
  regtest: {
    genesis: 'a5333ff94c5e5c1d82649917d3f6ed5def793feebd91a9afbf4ec7e349d5c440',
    chainId: '244898178ea06f0573852df89bc01ad80a65953abe6450d9bdf860ec5b2a5d7a',
    rpcOrder: 'reverse-native',
    header:
      '0000000000000000000000000000000000000000000000000000000000000000ffff7f20dae5494d00000100000000000000'
      + '02000000fe000000000000000000000000000000c4d11d3dea01f1f8504bd7eda30ef112c3c4ad928cc1fb0d908f559a33bc48b4'
      + 'e4296fc83db7d7299f9a7a0f0c1b3db04b2932b6af2e818f321da0c0907ef638',
  },
};

const projectHash = (hex, order) => {
  if (order === 'native') return hex;
  if (order === 'reverse-native') return Buffer.from(hex, 'hex').reverse().toString('hex');
  throw new Error(`Unsupported rpc_genesis_byte_order: ${order}`);
};

const registry = JSON.parse(
  readFileSync(new URL('../../docs/lotus/network-profiles/v1.json', import.meta.url), 'utf8'),
);
const reviewRegistry = JSON.parse(
  readFileSync(
    new URL('../../docs/lotus/network-profiles/release-testnet-review/profiles-v1.json', import.meta.url),
    'utf8',
  ),
);

test('the mainnet profile has a genesis and no block one before the network opens', () => {
  const profile = registry.profiles[registry.signing_profiles.mainnet];
  assert.equal(profile.status, 'genesis-published-mainnet');
  assert.equal(profile.block_1_rpc_hex, undefined);
  assert.equal(profile.chronik_index_profile_id, undefined);
  // The nonce is above 2^53, so it is a decimal string.
  assert.equal(profile.genesis.nonce, '17503505717181416971');
  assert.equal(profile.genesis.unix_time, 1797886200);
  assert.equal(profile.genesis.bits_hex, '1a280830');
});

for (const network of ['mainnet', 'testnet', 'regtest']) {
  test(`the ${network} signing profile matches the node's genesis in its declared byte order`, () => {
    const profile = registry.profiles[registry.signing_profiles[network]];
    assert.equal(profile.signing_chain_id_hex, NODE[network].chainId);
    assert.equal(profile.genesis_chronik_hex, NODE[network].genesis);
    assert.equal(profile.rpc_genesis_byte_order, NODE[network].rpcOrder);
    const expectedRpc = projectHash(NODE[network].genesis, profile.rpc_genesis_byte_order);
    assert.equal(profile.genesis_rpc_hex, expectedRpc);
    assert.equal(profile.caip2, `bip122:${expectedRpc.slice(0, 32)}`);
  });
}

test('the regtest genesis roots follow rpc_genesis_byte_order in both registries', () => {
  const key = registry.signing_profiles.regtest;
  const header = NODE.regtest.header;
  assert.equal(header.length, 134 * 2);
  const rawMerkle = header.slice(-128, -64);
  const rawState = header.slice(-64);

  for (const [label, doc] of [['canonical', registry], ['review', reviewRegistry]]) {
    const profile = doc.profiles[key];
    assert.equal(profile.rpc_genesis_byte_order, NODE.regtest.rpcOrder, label);
    assert.equal(profile.genesis_chronik_hex, NODE.regtest.genesis, label);
    const expectedRpc = projectHash(NODE.regtest.genesis, profile.rpc_genesis_byte_order);
    assert.equal(profile.genesis_rpc_hex, expectedRpc, label);
    assert.equal(profile.caip2, `bip122:${expectedRpc.slice(0, 32)}`, label);
    assert.equal(
      profile.genesis.merkle_root_rpc_hex,
      projectHash(rawMerkle, profile.rpc_genesis_byte_order),
      label,
    );
    assert.equal(
      profile.genesis.state_root_rpc_hex,
      projectHash(rawState, profile.rpc_genesis_byte_order),
      label,
    );
  }
});
