import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {historyPath, validDailyRange} from './dist/history.js';

const args = process.argv.slice(2);
const deployed = args.includes('--deployed');
const hosted = args.includes('--hosted-review');
const publicTestnet = args.includes('--public-testnet');
if (hosted && (deployed || publicTestnet)) throw new Error('Hosted review runs as a separate loopback mode.');
const canonicalHost = hosted || publicTestnet;
const canonicalHostname = 'explorer.lotus.net';
const portIndex = args.indexOf('--port');
const apiIndex = args.indexOf('--api');
const statsIndex = args.indexOf('--stats-api');
const port = deployed ? process.env.PORT ?? '8080' : args[portIndex + 1];
if ((!deployed && portIndex < 0) || !/^\d+$/.test(port ?? '') || Number(port) > 65535) {
  throw new Error('Supply --port 0 (ephemeral) or a local port.');
}
const endpoint = deployed ? process.env.CHRONIK_ORIGIN : args[apiIndex + 1];
const api = deployed || apiIndex >= 0 ? new URL(endpoint) : undefined;
const loopback = ['127.0.0.1', 'localhost', '[::1]'];
if (api && (!['http:', 'https:'].includes(api.protocol) || api.username || api.password ||
    api.search || api.hash || api.pathname !== '/')) {
  throw new Error('Chronik must use an HTTP(S) origin without credentials, a path, or a query.');
}
if (api && !deployed && (api.protocol !== 'http:' || !loopback.includes(api.hostname))) {
  throw new Error('Private proxy requires a loopback HTTP origin without credentials.');
}

const pinned = deployed || canonicalHost || args.includes('--pinned');
let stats;
if (statsIndex >= 0) {
  if (deployed || publicTestnet || !pinned) {
    throw new Error('Chain history requires a private loopback server with --pinned or --hosted-review.');
  }
  stats = new URL(args[statsIndex + 1]);
  if (stats.protocol !== 'http:' || !loopback.includes(stats.hostname) ||
      stats.username || stats.password || stats.pathname !== '/' || stats.search || stats.hash) {
    throw new Error('Statistics must use a loopback HTTP origin without credentials, a path, or a query.');
  }
}
let binding;
let statsBinding;
let networkLabel;
let checkpointWire;
if (pinned) {
  if (publicTestnet && process.env.LOTUS_PROFILE_REGISTRY) {
    throw new Error('The public testnet explorer uses the canonical registry bundled with its release.');
  }
  const bundledRegistry = new URL('./dist/network-profiles.json', import.meta.url);
  const repositoryRegistry = new URL('../../docs/lotus-v2/network-profiles/v1.json', import.meta.url);
  const registryPath = publicTestnet ? bundledRegistry
    : process.env.LOTUS_PROFILE_REGISTRY ?? (deployed ? bundledRegistry : repositoryRegistry);
  const registry = JSON.parse(await readFile(registryPath, 'utf8'));
  const id = process.env.LOTUS_PROFILE;
  const profile = Object.hasOwn(registry.profiles ?? {}, id) ? registry.profiles[id] : undefined;
  const checkpoint = process.env.LOTUS_BLOCK_ONE_RPC;
  const privateTestnetReview = !deployed && !publicTestnet && registry.schema === 'lotus-v2/release-testnet-review/1'
    && profile?.status === 'provisional-daemon' && profile.rpc_network === 'test'
    && profile.native_address_hrp === 'txpi' && profile.owner_approved === false
    && profile.release_eligible === false && profile.extension_signing_enabled === false;
  if (publicTestnet && !(registry.schema === 'lotus-v2/network-profiles/1'
      && id === registry.active_profiles?.testnet && profile?.status === 'implemented-testnet'
      && profile.owner_approved === true && profile.release_eligible === true
      && profile.rpc_network === 'test' && profile.native_address_hrp === 'txpi'
      && profile.rpc_genesis_byte_order === 'native' && profile.genesis_rpc_hex === profile.genesis_chronik_hex
      && /^[0-9a-f]{40}$/.test(profile.source_commit ?? '') && /^[0-9a-f]{40}$/.test(profile.source_tree ?? '')
      && /^[0-9a-f]{64}$/.test(profile.daemon_sha256 ?? ''))) {
    throw new Error('Select the owner-approved, qualified public testnet from the canonical profile registry.');
  }
  if (publicTestnet && checkpoint !== profile.block_1_rpc_hex) {
    throw new Error('The explorer checkpoint differs from the canonical public testnet.');
  }
  if (!api || (hosted && !privateTestnetReview) || (registry.schema !== 'lotus-v2/network-profiles/1' && !privateTestnetReview) ||
      !profile?.source_commit || !['native', 'reverse-native'].includes(profile.rpc_genesis_byte_order) ||
      ![profile.signing_chain_id_hex, profile.genesis_chronik_hex, profile.chronik_index_profile_id,
        checkpoint].every(hash => /^[0-9a-f]{64}$/.test(hash ?? ''))) {
    throw new Error('Select a generated Lotus profile and a trusted instance block-1 RPC hash.');
  }
  networkLabel = profile.rpc_network === 'regtest' ? 'PRIVATE REGTEST · LOTUS V2 · TEST FUNDS ONLY'
    : canonicalHost ? 'TESTNET · LOTUS V2 · TEST FUNDS ONLY'
    : !deployed && profile.rpc_network === 'test' ? 'PRIVATE TESTNET · LOTUS V2 · TEST FUNDS ONLY' : 'LOTUS V2';
  binding = {chain_id: profile.signing_chain_id_hex, genesis: profile.genesis_chronik_hex,
    profile_id: profile.chronik_index_profile_id};
  const bytes = Buffer.from(checkpoint, 'hex');
  checkpointWire = (profile.rpc_genesis_byte_order === 'reverse-native' ? bytes.reverse() : bytes).toString('hex');
  statsBinding = {profile: id, genesis: binding.genesis, signing_chain_id: binding.chain_id,
    index_profile_id: binding.profile_id, block_one: checkpointWire};
}

const apiPrefix = '/v2/explorer/v1';
const branchQueries = new Set([apiPrefix + '/branches/outputs', apiPrefix + '/branches/utxos']);
const explorerReads = [
  /^\/(?:status|blocks|assets|branches\/(?:outputs|utxos))$/,
  /^\/blocks\/(?:by-height\/[0-9]+|[0-9a-f]{64}(?:\/transactions)?)$/,
  /^\/transactions\/(?:by-hash\/[0-9a-f]{64}|by-id\/[0-9a-f]{64}(?:\/(?:inputs|outputs|witnesses|wire))?)$/,
  /^\/outputs\/[0-9a-f]{64}\/[0-9]+$/,
  /^\/assets\/[0-9a-f]{64}(?:\/(?:events|outputs))?$/,
];
const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/index.html', ['index.html', 'text/html']],
  ['/style.css', ['style.css', 'text/css']],
  ['/dist/app.js', ['dist/app.js', 'text/javascript']],
  ['/dist/client.js', ['dist/client.js', 'text/javascript']],
  ['/dist/records.js', ['dist/records.js', 'text/javascript']],
  ['/dist/miner-message.js', ['dist/miner-message.js', 'text/javascript']],
  ['/dist/mining-cost.js', ['dist/mining-cost.js', 'text/javascript']],
  ['/dist/history.js', ['dist/history.js', 'text/javascript']],
]);
const files = new Map(await Promise.all([...assets].map(async ([path, [file, type]]) => {
  const content = await readFile(new URL(file, import.meta.url), 'utf8');
  return [path, {
    type,
    content: pinned && file === 'index.html' ? content
      .replace('Private V2 explorer', canonicalHost ? 'Lotus V2 explorer' : deployed ? 'V2 explorer' : 'Private V2 explorer')
      .replace('PRIVATE · NATIVE PROTOCOL V2', networkLabel)
      .replace('<form id="connect">', '<form id="connect" hidden>')
      .replace('id="open-history" href="#/history" hidden',
        stats ? 'id="open-history" href="#/history"' : 'id="open-history" href="#/history" hidden') : content,
  }];
})));
const connectPolicy = pinned ? "'self'" : "'self' http://127.0.0.1:* http://localhost:*";

function unavailable(res, meaning, code = 'index_unavailable') {
  if (!res.headersSent) res.writeHead(503, {'Content-Type': 'application/json'});
  res.end(JSON.stringify({
    api_version: '1',
    error: {code, meaning},
    snapshot: null,
    coverage: null,
  }));
}

async function readUpstream(path, options, origin = api) {
  const remote = await fetch(new URL(path, origin), {...options, redirect: 'error'});
  if (!remote.body) return {status: remote.status, bytes: Buffer.alloc(0)};
  const reader = remote.body.getReader();
  const parts = [];
  let total = 0;
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    total += value.length;
    if (total > 262144) {
      await reader.cancel();
      throw new Error('Upstream response limit');
    }
    parts.push(value);
  }
  return {status: remote.status, bytes: Buffer.concat(parts)};
}

async function proxyHistory(req, res, incoming) {
  const [host, duplicate] = req.headersDistinct.host ?? [];
  const port = req.socket.localPort;
  const authority = host?.toLowerCase();
  const allowedHost = hosted ? host === canonicalHostname
    : ['127.0.0.1', 'localhost'].some(name =>
      authority === name + ':' + port || (port === 80 && authority === name));
  if (duplicate !== undefined || !allowedHost) {
    res.writeHead(421).end();
    return;
  }
  if (req.method !== 'GET') {
    res.writeHead(405, {Allow: 'GET'}).end();
    return;
  }
  if (req.headers['transfer-encoding'] || (req.headers['content-length'] ?? '0') !== '0') {
    res.writeHead(400, {Connection: 'close'}).end();
    return;
  }
  const rawQuery = req.url.slice(historyPath.length);
  const {searchParams} = incoming;
  const from = searchParams.get('from');
  const to = searchParams.get('to');
  if (!req.url.startsWith(historyPath + '?') ||
      !/^\?(?:from|to)=[0-9]{4}-[0-9]{2}-[0-9]{2}&(?:from|to)=[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(rawQuery) ||
      !from || !to || !validDailyRange(from, to)) {
    res.writeHead(400).end();
    return;
  }

  const abort = new AbortController();
  res.on('close', () => abort.abort());
  const remote = await readUpstream(historyPath + '?' + new URLSearchParams({from, to}), {
    method: 'GET',
    headers: {Accept: 'application/json'},
    signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]),
  }, stats);
  if (remote.status !== 200) {
    unavailable(res, 'Daily chain history is temporarily unavailable');
    return;
  }
  const series = JSON.parse(remote.bytes);
  if (!Object.entries(statsBinding).every(([key, expected]) => series?.[key] === expected)) {
    unavailable(res, 'Statistics network or instance checkpoint differs from the configured binding',
      'stats_identity_mismatch');
    return;
  }
  res.writeHead(200, {'Content-Type': 'application/json'}).end(remote.bytes);
}

async function ready() {
  const signal = AbortSignal.timeout(1500);
  const status = await readUpstream(apiPrefix + '/status', {signal});
  const block = await readUpstream(apiPrefix + '/blocks/by-height/1', {signal});
  if (status.status !== 200 || block.status !== 200) return false;
  const state = JSON.parse(status.bytes);
  const anchor = JSON.parse(block.bytes);
  const valid = state.api_version === '1' && state.ready === true && anchor.api_version === '1' &&
    anchor.data?.height === '1' && anchor.data.block_id === checkpointWire &&
    Object.entries(binding).every(([key, value]) =>
      state.binding?.[key] === value && anchor.snapshot?.[key] === value) &&
    typeof state.service_epoch === 'string' && state.service_epoch === anchor.snapshot.service_epoch &&
    typeof state.generation === 'string' && state.generation === anchor.snapshot.generation;
  if (canonicalHost && !(state.indexed_anchor?.block_id === anchor.snapshot?.tip &&
      state.indexed_anchor?.height === anchor.snapshot?.height &&
      state.authoritative_anchor?.block_id === anchor.snapshot?.tip &&
      state.authoritative_anchor?.height === anchor.snapshot?.height &&
      /^[0-9a-f]{64}$/.test(anchor.snapshot?.tip ?? '') && /^[0-9]+$/.test(anchor.snapshot?.height ?? ''))) return null;
  return valid ? state : null;
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; connect-src " + connectPolicy +
    "; style-src 'self'; script-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");

  try {
    if (req.url.length > 32768) {
      res.writeHead(413).end();
      return;
    }
    const expectedOrigin = canonicalHost ? 'https://' + canonicalHostname : 'http://127.0.0.1';
    const incoming = new URL(req.url, expectedOrigin);
    if (canonicalHost && (req.headers.host !== canonicalHostname || incoming.origin !== expectedOrigin)) {
      res.writeHead(421).end();
      return;
    }
    if (req.method === 'GET' && pinned) {
      if (incoming.pathname === '/healthz') {
        res.writeHead(200).end('ok');
        return;
      }
      if (incoming.pathname === '/readyz') {
        if (await ready()) res.writeHead(200).end('ready');
        else unavailable(res, 'Chronik is unready or its network binding differs from the configured binding');
        return;
      }
    }
    if (stats && incoming.pathname === historyPath) {
      await proxyHistory(req, res, incoming);
      return;
    }
    if (incoming.pathname.startsWith(apiPrefix + '/') && api) {
      if (req.method !== 'GET' && (req.method !== 'POST' || !branchQueries.has(incoming.pathname))) {
        res.writeHead(405).end();
        return;
      }
      if (canonicalHost && !explorerReads.some(pattern => pattern.test(incoming.pathname.slice(apiPrefix.length)))) {
        res.writeHead(404).end();
        return;
      }
      const verified = pinned && await ready();
      if (pinned && !verified) {
        unavailable(res, 'Chronik network or instance checkpoint unavailable');
        return;
      }
      const chunks = [];
      let bytes = 0;
      const deadline = setTimeout(() => {
        unavailable(res, 'Explorer proxy incoming body deadline exceeded');
        req.destroy();
      }, 15000);
      deadline.unref();
      try {
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > 32768) {
            res.writeHead(413).end();
            return;
          }
          chunks.push(chunk);
        }
      } finally {
        clearTimeout(deadline);
      }
      if (req.aborted || res.writableEnded) return;

      const abort = new AbortController();
      res.on('close', () => abort.abort());
      const remote = await readUpstream(incoming.pathname + incoming.search, {
        method: req.method,
        headers: {'Content-Type': 'application/json'},
        body: req.method === 'POST' ? Buffer.concat(chunks) : undefined,
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]),
      });
      // Native 404s claim absence from a particular covered chain snapshot.
      if (pinned && (remote.status === 200 || (canonicalHost && remote.status === 404))) {
        const result = JSON.parse(remote.bytes);
        const statusRoute = incoming.pathname === apiPrefix + '/status';
        const snapshot = statusRoute ? result : result.snapshot;
        const actualBinding = statusRoute ? result.binding : snapshot;
        if ((statusRoute && result.ready !== true) || snapshot?.service_epoch !== verified.service_epoch ||
            !Object.entries(binding).every(([key, value]) => actualBinding?.[key] === value)) {
          unavailable(res, 'Chronik changed identity while serving the request');
          return;
        }
        if (canonicalHost) {
          const tip = verified.indexed_anchor;
          const sameTip = statusRoute
            ? [result.indexed_anchor, result.authoritative_anchor].every(anchor =>
              anchor?.block_id === tip.block_id && anchor?.height === tip.height)
            : snapshot.tip === tip.block_id && snapshot.height === tip.height;
          if (result.api_version !== '1' || snapshot.generation !== verified.generation || !sameTip) {
            unavailable(res, 'Chronik changed publication while serving the request');
            return;
          }
        }
      }
      res.writeHead(remote.status, {'Content-Type': 'application/json'}).end(remote.bytes);
      return;
    }
    if (req.method !== 'GET') {
      res.writeHead(405).end();
      return;
    }
    const entry = files.get(incoming.pathname);
    if (!entry) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {'Content-Type': entry.type}).end(entry.content);
  } catch {
    if (!res.writableEnded && !res.destroyed) unavailable(res, 'Explorer proxy unavailable');
  }
});

server.listen(Number(port), deployed ? '0.0.0.0' : '127.0.0.1', () => {
  const address = server.address();
  console.log(`Lotus V2 explorer: http://${address.address}:${address.port}/`);
});
process.on('SIGTERM', () => server.close());
