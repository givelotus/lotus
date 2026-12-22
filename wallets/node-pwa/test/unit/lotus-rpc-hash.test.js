import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChainConfig } from '../../src/lib/chainconfig.js';
import { DEFAULT_LOTUS_RPC_HASH_ORDER, DIRECT_NODE_RPC_HASH_ORDER, encodeLotusRpcHash, lotusRpcHashOrder } from '../../src/lib/lotus-rpc-hash.js';
import { hexToBytes } from '../../src/lib/mining-hashes.js';
import { chainDiscovery } from '../helpers/chain-discovery.mjs';

test('Lotus RPC hash encoding defaults to reversed and covers profile byte orders', () => {
  const digestHex = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
  const reversedHex = '1f1e1d1c1b1a191817161514131211100f0e0d0c0b0a09080706050403020100';
  const digest = hexToBytes(digestHex);
  const established = chainDiscovery({ native: true }).mining.pow.algorithm;
  const reset = chainDiscovery({ native: true, reset: true }).mining.pow.algorithm;

  assert.equal(DEFAULT_LOTUS_RPC_HASH_ORDER, 'reversed');
  assert.equal(DIRECT_NODE_RPC_HASH_ORDER, 'reversed');
  assert.equal(lotusRpcHashOrder(), 'reversed');
  assert.equal(lotusRpcHashOrder('reversed'), 'reversed');
  assert.equal(lotusRpcHashOrder('reverse-native'), 'reversed');
  assert.equal(lotusRpcHashOrder('digest'), 'digest');
  assert.equal(lotusRpcHashOrder('native'), 'digest');
  assert.equal(lotusRpcHashOrder({ rpc_genesis_byte_order: 'reverse-native' }), 'reversed');
  assert.equal(lotusRpcHashOrder({ rpc_genesis_byte_order: 'native' }), 'digest');
  assert.equal(lotusRpcHashOrder({ rpcGenesisByteOrder: 'native' }), 'digest');
  assert.equal(lotusRpcHashOrder({ rpcGenesisByteOrder: 'reverse-native' }), 'reversed');
  assert.equal(lotusRpcHashOrder(new ChainConfig(chainDiscovery({ native: true, reset: true }))), 'reversed');
  const nativeDiscovery = chainDiscovery({ native: true, reset: true });
  nativeDiscovery.chain.rpc_genesis_byte_order = 'native';
  assert.equal(lotusRpcHashOrder(new ChainConfig(nativeDiscovery)), 'digest');
  assert.throws(() => lotusRpcHashOrder('big-endian'), /Unknown Lotus RPC hash order/);

  assert.equal(encodeLotusRpcHash(digest, reset), reversedHex);
  assert.equal(encodeLotusRpcHash(digest, reset, DIRECT_NODE_RPC_HASH_ORDER), reversedHex);
  assert.equal(encodeLotusRpcHash(digest, reset, 'reverse-native'), reversedHex);
  assert.equal(encodeLotusRpcHash(digest, reset, { rpc_genesis_byte_order: 'reverse-native' }), reversedHex);
  assert.equal(encodeLotusRpcHash(digest, reset, 'digest'), digestHex);
  assert.equal(encodeLotusRpcHash(digest, reset, 'native'), digestHex);
  assert.equal(encodeLotusRpcHash(digest, reset, { rpc_genesis_byte_order: 'native' }), digestHex);
  assert.equal(encodeLotusRpcHash(digest, established, 'digest'), reversedHex);
  assert.deepEqual(digest, hexToBytes(digestHex));
});
