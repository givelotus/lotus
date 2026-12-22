import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {test} from 'node:test';
import {encodeLotusBlockResponse, encodeLotusError, encodeLotusStatusResponse} from '../chronik-proto.mjs';

const registry = JSON.parse(await readFile('../docs/lotus/network-profiles/v1.json', 'utf8'));
const mainnetId = registry.signing_profiles.mainnet;
const mainnet = registry.profiles[mainnetId];
const testnetId = registry.active_profiles.testnet;
const testnet = registry.profiles[testnetId];
const indexProfile = '5a'.repeat(32);

function launch(upstream, env) {
  const child = spawn(process.execPath, ['server.mjs', '--pinned', '--port', '0', '--api', upstream], {
    env: {...process.env, LOTUS_PROFILE_REGISTRY: undefined, LOTUS_BLOCK_ONE_RPC: undefined, ...env},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  return {child, closed: once(child, 'close').then(([code]) => ({code, stderr}))};
}

async function refused(env, message) {
  const {code, stderr} = await launch('http://127.0.0.1:1', env).closed;
  assert.notEqual(code, 0);
  assert.match(stderr, message);
}

test('only mainnet is pinned to its genesis block', async () => {
  await refused({LOTUS_PROFILE: mainnetId, LOTUS_BLOCK_ONE_RPC: 'ab'.repeat(32)}, /Mainnet is pinned to its genesis block/);
  await refused({LOTUS_PROFILE: testnetId}, /trusted instance block-1 RPC hash/);
  await refused({LOTUS_PROFILE: testnetId, LOTUS_BLOCK_ONE_RPC: testnet.genesis_rpc_hex}, /only mainnet is pinned to its genesis block/);
});

test('mainnet serves from its genesis alone and through a replaced block 1', async t => {
  const binding = {chain_id: mainnet.signing_chain_id_hex, genesis: mainnet.genesis_chronik_hex, profile_id: indexProfile};
  let blockOne = null;
  const calls = [];
  const upstream = createServer((incoming, response) => {
    calls.push(incoming.url);
    const tip = blockOne ? {block_id: blockOne, height: '1'} : {block_id: binding.genesis, height: '0'};
    const publication = {service_epoch: 'ee'.repeat(16), generation: blockOne ? String(parseInt(blockOne.slice(0, 2), 16)) : '1'};
    const snapshot = {...binding, ...publication, tip: tip.block_id, height: tip.height};
    response.setHeader('content-type', 'application/x-protobuf');
    if (incoming.url === '/status') {
      response.end(encodeLotusStatusResponse({
        ready: true, binding, ...publication, indexed_anchor: tip, authoritative_anchor: tip,
        capabilities: {blocks: true, transactions: true, outputs: true},
      }));
    } else if (incoming.url === '/explorer/blocks/by-height/0') {
      response.end(encodeLotusBlockResponse({snapshot_token: 'pin', snapshot, data: {height: '0', block_id: binding.genesis}}));
    } else {
      response.statusCode = 404;
      response.end(encodeLotusError({error: {code: 'not_in_covered_chain', meaning: 'Missing'}, snapshot}));
    }
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => new Promise(resolve => upstream.close(resolve)));

  const {child, closed} = launch('http://127.0.0.1:' + upstream.address().port, {LOTUS_PROFILE: mainnetId});
  t.after(async () => { child.kill(); await closed; });
  const [output] = await Promise.race([
    once(child.stdout, 'data'),
    closed.then(({code, stderr}) => { throw new Error(`Explorer exited before listening (${code}): ${stderr}`); }),
  ]);
  const origin = 'http://127.0.0.1:' + String(output).match(/127\.0\.0\.1:(\d+)/)[1];

  const index = await (await fetch(origin + '/')).text();
  assert.match(index, new RegExp(`data-watch-scope="${binding.chain_id}:${mainnet.genesis_rpc_hex}:${indexProfile}"`));
  assert.doesNotMatch(index, /TEST FUNDS ONLY/);
  // Address watches are offered on mainnet with the prefix its profile records.
  assert.match(index, new RegExp(`data-watch-hrp="${mainnet.native_address_hrp}"`));
  assert.equal(mainnet.native_address_hrp, 'xpi');
  assert.match(index, /data-watch-branch-domain="reset"/);

  async function ready(when) {
    assert.equal((await fetch(origin + '/readyz')).status, 200, when);
    const status = await fetch(origin + '/api/v1/explorer/status');
    assert.equal(status.status, 200, when);
    assert.equal((await status.json()).binding.genesis, mainnet.genesis_rpc_hex);
  }
  await ready('only the genesis exists');
  assert.equal((await fetch(origin + '/api/v1/explorer/blocks/by-height/1')).status, 404);
  blockOne = 'b1'.repeat(32);
  await ready('block 1 is mined');
  blockOne = 'c1'.repeat(32);
  await ready('block 1 is replaced');
  // Block 1 was read once, for the request that asked for it.
  assert.equal(calls.filter(url => url === '/explorer/blocks/by-height/1').length, 1);
  assert.ok(calls.filter(url => url === '/explorer/blocks/by-height/0').length >= 6);
});
