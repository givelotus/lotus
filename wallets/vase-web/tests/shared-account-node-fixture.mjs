/**
 * Synthetic, empty network read fixture solely for local account/backup UI
 * qualification. Do NOT use as evidence of a real chain, node readiness or
 * production identity. No daemon, chain database, signing or broadcast exists.
 */
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { LotusProto, PROTOBUF_CONTENT_TYPE, fromHex } from '@givelotus/chronik-client';

function json(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify(value));
}
function proto(response, status, bytes) {
  response.writeHead(status, { 'content-type': PROTOBUF_CONTENT_TYPE, 'cache-control': 'no-store' });
  response.end(Buffer.from(bytes));
}
async function rawBody(request) {
  let size = 0; const parts = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 4_096) throw Error('Fixture request too large.');
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}
async function body(request) {
  return JSON.parse((await rawBody(request)).toString('utf8'));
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
  const tip = profile.block_1_rpc_hex;
  const bindingBytes = {
    chainId: fromHex(profile.signing_chain_id_hex),
    genesis: fromHex(profile.genesis_chronik_hex),
    profileId: fromHex(profile.chronik_index_profile_id),
  };
  const serviceEpoch = Buffer.from('synthetic-only00', 'utf8');
  const snapshot = { ...bindingBytes, tip: fromHex(tip), height: 1n, serviceEpoch, generation: 1n };
  const anchor = { blockId: fromHex(tip), height: 1n };
  const token = randomBytes(16).toString('hex');
  const coverage = { complete: true, scope: 'canonical_confirmed', fromHeight: 0n, throughHeight: 1n };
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
    const path = url.pathname;
    if (url.searchParams.has('snapshot_token') && url.searchParams.get('snapshot_token') !== token) {
      return proto(response, 409, LotusProto.LotusError.encode({ code: 'stale_snapshot', message: 'stale' }).finish());
    }
    if (path === '/status' && request.method === 'GET') {
      return proto(response, 200, LotusProto.LotusStatusResponse.encode({
        ready: true, reason: 'ready', binding: bindingBytes,
        indexedAnchor: anchor, authoritativeAnchor: anchor,
        serviceEpoch, generation: 1n, coverage,
      }).finish());
    }
    const height = /^\/explorer\/blocks\/by-height\/([01])$/.exec(path)?.[1];
    if (height !== undefined && request.method === 'GET') {
      return proto(response, 200, LotusProto.LotusBlockResponse.encode({
        snapshotToken: token, snapshot, coverage,
        block: {
          summary: {
            blockId: height === '0' ? bindingBytes.genesis : fromHex(tip),
            prevId: new Uint8Array(32),
            height: BigInt(height),
            time: 0n, size: 0n, txCount: 1, status: 'confirmed', confirmations: 1n,
          },
          headerWire: new Uint8Array(0), bodyAvailability: 'complete', finality: 'none',
        },
      }).finish());
    }
    if (/^\/branches\/(utxos|outputs)$/.test(path) && request.method === 'POST') {
      try {
        const req = LotusProto.BranchQueryRequest.decode(await rawBody(request));
        if (req.anyBranch.length !== 1 || req.anyBranch[0].length !== 32
          || (req.pageSize !== undefined && ![1, 100].includes(req.pageSize))) {
          return proto(response, 400, LotusProto.LotusError.encode({ code: 'invalid_request', message: 'invalid' }).finish());
        }
        return proto(response, 200, LotusProto.BranchQueryResponse.encode({
          snapshotToken: token, snapshot, coverage,
          items: [], unconfirmedItems: [], nextCursor: '', exhausted: true, postingReads: 0n, work: 0n,
        }).finish());
      } catch {
        return proto(response, 400, LotusProto.LotusError.encode({ code: 'invalid_request', message: 'invalid' }).finish());
      }
    }
    if (/^\/explorer\/transactions\/by-id\/[a-f0-9]{64}$/.test(path) && request.method === 'GET') {
      return proto(response, 404, LotusProto.LotusError.encode({
        code: 'not_in_covered_chain', message: 'not found', snapshot, coverage,
      }).finish());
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
