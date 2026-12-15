import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// What the node reports, at givelotus/lotusd lotus-v20.0.0-preview.5 (cda82be7e1).
// Genesis ids: src/test/lotus_v2_genesis_tests.cpp (chain_parameters_keep_their_bytes),
// test/functional/test_framework/blocktools.py (GENESIS_BLOCK_HASH, GENESIS_BLOCK_HEADER).
// Chain ids: lotus_v2_genesis_tests.cpp (chain_ids_are_derived_from_the_network_names).
// The node writes every hash in digest order, so `getblockhash 0` prints these bytes as they are.
const NODE = {
  testnet: {
    genesis: '5041555a85275ac0428b7aa9c65b65f70b2095e7cfa557676653d1bc03000000',
    chainId: '351f977dc036298ecd5e3fd985695a29ecf5e0f8ddf8a8b41007f4b51367f806',
  },
  regtest: {
    genesis: 'a5333ff94c5e5c1d82649917d3f6ed5def793feebd91a9afbf4ec7e349d5c440',
    chainId: '244898178ea06f0573852df89bc01ad80a65953abe6450d9bdf860ec5b2a5d7a',
    header:
      '0000000000000000000000000000000000000000000000000000000000000000ffff7f20dae5494d00000100000000000000'
      + '02000000fe000000000000000000000000000000c4d11d3dea01f1f8504bd7eda30ef112c3c4ad928cc1fb0d908f559a33bc48b4'
      + 'e4296fc83db7d7299f9a7a0f0c1b3db04b2932b6af2e818f321da0c0907ef638',
  },
};

const registry = JSON.parse(
  readFileSync(new URL('../../docs/lotus/network-profiles/v1.json', import.meta.url), 'utf8'),
);

for (const network of ['testnet', 'regtest']) {
  test(`the ${network} signing profile names the node's genesis in the node's order`, () => {
    const profile = registry.profiles[registry.signing_profiles[network]];
    assert.equal(profile.signing_chain_id_hex, NODE[network].chainId);
    assert.equal(profile.genesis_chronik_hex, NODE[network].genesis);
    assert.equal(profile.rpc_genesis_byte_order, 'native');
    assert.equal(profile.genesis_rpc_hex, NODE[network].genesis);
    assert.equal(profile.caip2, `bip122:${NODE[network].genesis.slice(0, 32)}`);
  });
}

test('the regtest genesis roots are written as the node writes them', () => {
  const { genesis } = registry.profiles[registry.signing_profiles.regtest];
  const header = NODE.regtest.header;
  assert.equal(header.length, 134 * 2);
  assert.equal(genesis.merkle_root_rpc_hex, header.slice(-128, -64));
  assert.equal(genesis.state_root_rpc_hex, header.slice(-64));
});
