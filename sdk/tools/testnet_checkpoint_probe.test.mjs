import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { ChronikClient, CoreProto, fromHex, PROTOBUF_CONTENT_TYPE } from '../typescript/chronik-client/dist/index.js';
import { LOTUS_TESTNET, lotusPublicTestnetDescriptor } from '../typescript/nakamoto/dist/lotus.js';

test('the admitted testnet probe matches the same core Chronik block in either selected order', async () => {
  const registry = JSON.parse(readFileSync(new URL('../../docs/lotus/network-profiles/v1.json', import.meta.url), 'utf8'));
  const profile = registry.profiles[registry.active_profiles.testnet];
  const checkpoint = fromHex(profile.block_1_rpc_hex);
  if (profile.rpc_genesis_byte_order === 'reverse-native') checkpoint.reverse();
  const digest = Buffer.from(checkpoint).toString('hex');
  const display = Buffer.from(checkpoint).reverse().toString('hex');
  assert.notEqual(digest, display);

  const block = CoreProto.Block.encode({
    blockInfo: {
      ...CoreProto.BlockInfo.decode(new Uint8Array()),
      hash: checkpoint,
      height: 1,
      sumInputSats: '0',
      sumCoinbaseOutputSats: '0',
      sumNormalOutputSats: '0',
      sumBurnedSats: '0',
    },
  }).finish();

  assert.equal(LOTUS_TESTNET.identityProbes[0].expected, display);
  for (const [order, expected] of [['native', digest], ['reverse-native', display]]) {
    const chain = lotusPublicTestnetDescriptor(order);
    const [probe] = chain.identityProbes;
    const client = new ChronikClient({
      baseUrl: 'https://index.example',
      coreHashOrder: order,
      fetch: async (url) => {
        assert.equal(new URL(String(url)).pathname, '/block/1');
        return new Response(Uint8Array.from(block), {
          headers: { 'content-type': PROTOBUF_CONTENT_TYPE },
        });
      },
    });
    assert.equal(chain.genesisHash, profile.genesis_chronik_hex);
    assert.equal(chain.chainId, profile.signing_chain_id_hex);
    assert.equal(probe.expected, expected);
    assert.equal((await client.block(probe.height)).blockInfo.hash, probe.expected);
  }
});
