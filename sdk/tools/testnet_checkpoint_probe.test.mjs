import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { LOTUS_TESTNET, lotusPublicTestnetDescriptor } from '../typescript/nakamoto/dist/lotus.js';

test('the reset testnet is admitted by its own block-one checkpoint, never the prior one', () => {
  const registry = JSON.parse(readFileSync(new URL('../../docs/lotus/network-profiles/v1.json', import.meta.url), 'utf8'));
  const reset = registry.profiles[registry.signing_profiles.testnet];
  const prior = registry.profiles['lotus-public-testnet-2'];

  assert.equal(registry.active_profiles.testnet, registry.signing_profiles.testnet);
  assert.equal(LOTUS_TESTNET.genesisHash, reset.genesis_chronik_hex);
  assert.equal(LOTUS_TESTNET.chainId, reset.signing_chain_id_hex);
  assert.notEqual(LOTUS_TESTNET.genesisHash, prior.genesis_chronik_hex);
  assert.ok(prior.block_1_rpc_hex);
  assert.match(reset.block_1_rpc_hex ?? '', /^[0-9a-f]{64}$/,
    'The registry has no verified block-one hash for the reset testnet.');
  assert.notEqual(reset.block_1_rpc_hex, prior.block_1_rpc_hex);

  // Signing offline needs no endpoint, so the plain descriptor carries no probe.
  assert.deepEqual(LOTUS_TESTNET.identityProbes, []);
  const rawBlockOne = reset.rpc_genesis_byte_order === 'reverse-native'
    ? Buffer.from(reset.block_1_rpc_hex, 'hex').reverse().toString('hex')
    : reset.block_1_rpc_hex;
  const reversedBlockOne = Buffer.from(rawBlockOne, 'hex').reverse().toString('hex');
  for (const [order, expected] of [['native', rawBlockOne], ['reverse-native', reversedBlockOne]]) {
    assert.deepEqual(lotusPublicTestnetDescriptor(order).identityProbes,
      [{ kind: 'block-hash', capability: 'chronik', height: 1, expected }]);
  }
});
