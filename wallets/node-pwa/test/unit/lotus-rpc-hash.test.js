import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DIRECT_NODE_RPC_HASH_ORDER, encodeLotusRpcHash } from '../../src/lib/lotus-rpc-hash.js';
import { hexToBytes } from '../../src/lib/mining-hashes.js';
import { chainDiscovery } from '../helpers/chain-discovery.mjs';

test('Lotus RPC hash encoding covers reversed and digest order', () => {
  const digestHex = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
  const reversedHex = '1f1e1d1c1b1a191817161514131211100f0e0d0c0b0a09080706050403020100';
  const digest = hexToBytes(digestHex);
  const established = chainDiscovery({ native: true }).mining.pow.algorithm;
  const reset = chainDiscovery({ native: true, reset: true }).mining.pow.algorithm;

  assert.equal(encodeLotusRpcHash(digest, reset), reversedHex);
  assert.equal(encodeLotusRpcHash(digest, reset, DIRECT_NODE_RPC_HASH_ORDER), digestHex);
  assert.equal(encodeLotusRpcHash(digest, established, DIRECT_NODE_RPC_HASH_ORDER), reversedHex);
  assert.deepEqual(digest, hexToBytes(digestHex));
});
