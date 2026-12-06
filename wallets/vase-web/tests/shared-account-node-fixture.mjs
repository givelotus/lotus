/**
 * Synthetic, empty network read fixture solely for local account/backup UI
 * qualification. Do NOT use as evidence of a real chain, node readiness or
 * production identity. No daemon, chain database, signing or broadcast exists.
 */
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

function json(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify(value));
}
async function body(request) {
  let size = 0; const parts = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 4_096) throw Error('Fixture request too large.');
    parts.push(chunk);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}
async function listen(server) {
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  return String(server.address().port);
}

export async function startSyntheticWalletReads(profile, cookiePath) {
  if (profile?.status !== 'implemented-testnet' || profile?.owner_approved !== true) throw Error('Testnet fixture profile required.');
  const cookie = 'fixture:' + randomBytes(24).toString('hex');
  await writeFile(cookiePath, cookie, { mode: 0o600, flag: 'wx' });
  const auth = 'Basic ' + Buffer.from(cookie).toString('base64');
  const binding = { chain_id: profile.signing_chain_id_hex, genesis: profile.genesis_chronik_hex, profile_id: profile.chronik_index_profile_id };
  const tip = profile.block_1_rpc_hex, snapshot = { ...binding, tip, height: '1', service_epoch: 'synthetic-only', generation: '1' };
  const anchor = { block_id: tip, height: '1' };
  const token = randomBytes(16).toString('hex');
  const coverage = { complete: true, scope: 'canonical_confirmed', from_height: '0', through_height: '1' };
  const envelope = data => ({ api_version: '1', snapshot_token: token, snapshot, coverage, data });
  const rpc = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/' || request.headers.authorization !== auth) return json(response, 403, {});
    try {
      const { method, params = [], id } = await body(request);
      let result;
      if (method === 'getblockchaininfo' && params.length === 0) result = { chain: profile.rpc_network, blocks: 1, bestblockhash: tip };
      else if (method === 'getnetworkinfo' && params.length === 0) result = { networkactive: true, connections: 1 };
      else if (method === 'getblockhash' && params.length === 1 && [0, 1].includes(params[0])) result = params[0] ? tip : profile.genesis_rpc_hex;
      else if (method === 'getchainconfig' && params.length === 0) result = {
        version: 1, chain: { family: 'bitcoin', kind: 'lotus-v2', network: profile.rpc_network,
          identifier: `lotus-v2-${profile.rpc_network}:${profile.genesis_rpc_hex}`, genesis: profile.genesis_rpc_hex,
          chainid: profile.signing_chain_id_hex }, address: { nativehrp: profile.native_address_hrp },
      };
      else return json(response, 403, { error: 'Read fixture method unavailable.' });
      json(response, 200, { result, error: null, id });
    } catch { json(response, 400, { error: 'Invalid read fixture request.' }); }
  });
  const chronik = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const path = url.pathname.replace(/^\/v2\/explorer\/v1\//, '');
    if (url.searchParams.has('snapshot_token') && url.searchParams.get('snapshot_token') !== token) {
      return json(response, 409, { error: { code: 'stale_snapshot' } });
    }
    if (path === 'status' && request.method === 'GET') return json(response, 200, {
      ready: true, api_version: '1', binding, indexed_anchor: anchor, authoritative_anchor: anchor,
      service_epoch: snapshot.service_epoch, generation: snapshot.generation,
    });
    const height = /^blocks\/by-height\/([01])$/.exec(path)?.[1];
    if (height !== undefined && request.method === 'GET') return json(response, 200, envelope({
      block_id: height === '0' ? binding.genesis : tip, height, status: 'confirmed',
    }));
    if (/^branches\/(utxos|outputs)$/.test(path) && request.method === 'POST') {
      try {
        const query = await body(request);
        if (!Array.isArray(query.any_branch) || query.any_branch.length !== 1 || typeof query.any_branch[0] !== 'string'
          || !/^[a-f0-9]{64}$/.test(query.any_branch[0]) || !['1', '100'].includes(query.page_size)) {
          return json(response, 400, {});
        }
        return json(response, 200, envelope({ items: [], next_cursor: null, exhausted: true }));
      } catch { return json(response, 400, {}); }
    }
    if (/^transactions\/by-id\/[a-f0-9]{64}$/.test(path) && request.method === 'GET') {
      return json(response, 404, { ...envelope(null), error: { code: 'not_in_covered_chain' } });
    }
    // No fixture mutation, funding, broadcast or unqualified method.
    json(response, 403, { error: 'Synthetic fixture allows only bounded reads.' });
  });
  const rpcPort = await listen(rpc);
  try {
    const chronikPort = await listen(chronik);
    return { rpcPort, chronikPort, cookiePath, servers: [rpc, chronik] };
  } catch (failure) { rpc.close(); throw failure; }
}
