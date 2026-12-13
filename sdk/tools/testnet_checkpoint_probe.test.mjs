import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { LOTUS_TESTNET, lotusPublicTestnetDescriptor } from '../typescript/nakamoto/dist/lotus.js';

test('reset testnet never uses the prior block-one checkpoint for public admission', () => {
  const registry = JSON.parse(readFileSync(new URL('../../docs/lotus/network-profiles/v1.json', import.meta.url), 'utf8'));
  const reset = registry.profiles[registry.signing_profiles.testnet];
  const prior = registry.profiles[registry.active_profiles.testnet];

  assert.equal(LOTUS_TESTNET.genesisHash, reset.genesis_chronik_hex);
  assert.equal(LOTUS_TESTNET.chainId, reset.signing_chain_id_hex);
  assert.notEqual(LOTUS_TESTNET.genesisHash, prior.genesis_chronik_hex);
  assert.ok(prior.block_1_rpc_hex);
  assert.equal(reset.block_1_rpc_hex ?? null, null);
  assert.deepEqual(LOTUS_TESTNET.identityProbes, []);
  assert.throws(() => lotusPublicTestnetDescriptor('native'), /verified block-one/);
  assert.throws(() => lotusPublicTestnetDescriptor('reverse-native'), /verified block-one/);
});
