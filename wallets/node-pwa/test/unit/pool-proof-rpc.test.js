import assert from 'node:assert/strict';
import { test } from 'node:test';
import { presentPriorPoolHash, routePriorPoolHashes } from '../smoke/pool-proof-rpc.mjs';

const nodeHash = '12' + 'ab'.repeat(30) + '34';
const digest = '34' + 'ab'.repeat(30) + '12';

test('the earlier-node proof adapter changes only its two selected hash fields', () => {
  const body = `{"result":{"prev_block_hash" : "${nodeHash}","block_hash":"${nodeHash}","header_hex":"${nodeHash}00","worker_reward_sats":9007199254740997}}`;
  for (const [method, field] of [['getminingjob', 'prev_block_hash" : "'], ['submitminingshare', 'block_hash":"']]) {
    assert.deepEqual(presentPriorPoolHash(method, body), {
      body: body.replace(`"${field}${nodeHash}`, `"${field}${digest}`), nodeHash, digest,
    });
  }
  assert.equal(presentPriorPoolHash('getblock', body), null);
  assert.equal(presentPriorPoolHash('submitminingshare', '{"result":{"block_hash":null}}'), null);
});

test('the earlier-node proof adapter fetches the actual share reply and preserves its status', async () => {
  const observed = [];
  const nodeBody = `{"result":{"block_hash":"${nodeHash}","accepted":true,"block_found":true}}`;
  const response = new Response(nodeBody, { status: 200 });
  let forwarded;
  let fulfilled;
  const route = {
    request: () => ({ method: () => 'POST', postDataJSON: () => ({ method: 'submitminingshare', params: ['1', 'worker', '1099511627776'] }) }),
    async fetch(options) { forwarded = options; return response; },
    async fulfill(options) { fulfilled = options; },
  };
  await routePriorPoolHashes(route, evidence => observed.push(evidence));
  assert.deepEqual(forwarded, { maxRedirects: 0, timeout: 5000 });
  assert.equal(fulfilled.response, response);
  assert.equal(fulfilled.body, nodeBody.replace(nodeHash, digest));
  assert.deepEqual(observed, [{ method: 'submitminingshare', nodeHash, digest }]);
});
