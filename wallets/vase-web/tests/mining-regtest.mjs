// Run with VASE_RPC_PORT and VASE_REGTEST_COOKIE pointing at a disposable
// regtest node with networking disabled, a pool address and at least two blocks.
// This test mines real shares and may advance the local chain.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from 'playwright';

import { bytesToHex, hexToBytes, LOTUS_MINING_ALGORITHM, v2BlockHash } from '../../node-pwa/src/lib/mining-hashes.js';

const origin = 'http://127.0.0.1:' + Number(process.env.VASE_RPC_PORT);
const cookie = (await readFile(process.env.VASE_REGTEST_COOKIE, 'utf8')).trim();
async function rpc(method, params = []) {
  const response = await fetch(origin, {
    method: 'POST',
    headers: { authorization: 'Basic ' + Buffer.from(cookie).toString('base64'), 'content-type': 'application/json' },
    body: JSON.stringify({ id: 1, method, params }),
  });
  const { result, error } = await response.json();
  if (error) throw new Error(error.message);
  return result;
}
const { chain } = await rpc('getchainconfig');
assert.equal(chain.network, 'regtest');
assert.equal((await rpc('getnetworkinfo')).networkactive, false);
const genesisHeader = await rpc('getblockheader', [chain.genesis, false]);
const genesisDigest = bytesToHex(v2BlockHash(hexToBytes(genesisHeader), hexToBytes(chain.chainid), LOTUS_MINING_ALGORITHM));
const rpcOrder = genesisDigest === chain.genesis ? 'native' : 'reverse-native';
assert.equal(rpcOrder === 'native' ? genesisDigest : bytesToHex(hexToBytes(genesisDigest).reverse()), chain.genesis);
const browser = await chromium.launch({ channel: 'chrome' });
// Serve the actual wallet modules, worker and shader on a second loopback origin.
const server = createServer(async (request, response) => {
  const path = request.url;
  if (path === '/') {
    response.writeHead(200, { 'content-type': 'text/html' });
    return response.end('<!doctype html>');
  }
  if (!/^\/(node-pwa|vase-web)\/src\/[\w/-]+\.(js|wgsl)$/.test(path)) return response.writeHead(404).end();
  try {
    const file = await readFile(new URL('../..' + path, import.meta.url));
    response.writeHead(200, { 'content-type': path.endsWith('.js') ? 'application/javascript' : 'text/plain' });
    response.end(file);
  } catch {
    response.writeHead(404).end();
  }
});
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const site = 'http://127.0.0.1:' + server.address().port;
  const page = await browser.newPage();
  await page.exposeFunction('readTip', async () => {
    const { bestblockhash, blocks } = await rpc('getblockchaininfo');
    const blockId = rpcOrder === 'native' ? bestblockhash : bytesToHex(hexToBytes(bestblockhash).reverse());
    return { blockId, height: blocks };
  });
  await page.goto(site);
  const report = await page.evaluate(async ({ origin, chain, genesisDigest, rpcOrder }) => {
    const { createNativeMiningPool } = await import('/vase-web/src/native-mining-pool.js');
    const { BrowserPoolMiner } = await import('/node-pwa/src/lib/browser-pool-miner.js');
    const { encodeTyped } = await import('/node-pwa/src/lib/xpiaddr.js');
    // Supply the wallet's tip from regtest RPC without requiring a Chronik index.
    const binding = { genesis: genesisDigest, chainId: chain.chainid, profileId: '01'.repeat(32) };
    const attempts = [];
    let jsonSize;
    let query = false;
    const pool = createNativeMiningPool({
      address: encodeTyped('rxpi', new Uint8Array(32).fill(3), 1), label: 'webgpu', poolOrigin: origin,
      profile: { genesis_chronik_hex: binding.genesis, signing_chain_id_hex: binding.chainId,
        chronik_index_profile_id: binding.profileId, native_address_hrp: 'rxpi', rpc_genesis_byte_order: rpcOrder },
      checkpoint: chain.genesis, verifyCheckpoint: async () => ({ hash: chain.genesis }),
      chronik: { async status() {
        const tip = await window.readTip();
        return { ready: true, binding, indexedAnchor: tip, authoritativeAnchor: tip };
      } },
      async fetcher(url, options) {
        if (new URL(url).pathname === '/pool/jobs') {
          attempts.push(performance.now());
          // Make both temporary responses deterministic without racing the node.
          if (attempts.length <= 2) return Response.json({ code: 'retry' }, {
            status: attempts.length === 1 ? 503 : 429, headers: { 'Retry-After': '1' },
          });
        }
        if (new URL(url).pathname === '/pool/submit') {
          if (query) return fetch(url + '?' + new URLSearchParams(JSON.parse(options.body)),
            { method: 'POST', signal: options.signal, credentials: 'omit' });
          jsonSize = new TextEncoder().encode(options.body).length;
        }
        return fetch(url, options);
      },
    });
    const { terms } = await pool.review();
    async function mine() {
      const { promise, resolve, reject } = Promise.withResolvers();
      let running = false;
      const miner = new BrowserPoolMiner({ rpc: pool, rpcHashOrder: pool.rpcHashOrder,
        onState(state) {
          if (running && state.running === false) reject(new Error(state.status));
          if (state.running) running = true;
          if (state.shareResult) resolve(state.shareResult);
        } });
      const timeout = setTimeout(() => reject(new Error('No share received')), 30000);
      try {
        void miner.start(pool.workerId, pool.descriptor, terms);
        return await promise;
      } finally {
        clearTimeout(timeout);
        miner.stop();
      }
    }
    const jsonShare = await mine();
    query = true;
    const queryShare = await mine();
    const fresh = await pool.call('getminingjob', [pool.workerId], {});
    const next = await pool.call('getminingjob', [pool.workerId], {});
    return { waits: [attempts[1] - attempts[0], attempts[2] - attempts[1]], jsonSize,
      accepted: [jsonShare.accepted, queryShare.accepted],
      sameTip: fresh.prev_block_hash === next.prev_block_hash,
      distinct: fresh.job_id !== next.job_id && fresh.header_hex !== next.header_hex };
  }, { origin, chain, genesisDigest, rpcOrder });
  console.log(report);
  assert.ok(report.waits.every(ms => ms >= 999));
  assert.deepEqual(report.accepted, [true, true]);
  assert.ok(report.jsonSize > 0 && report.jsonSize <= 4096);
  assert.ok(report.sameTip && report.distinct);
} finally {
  server.close();
  await browser.close();
}
