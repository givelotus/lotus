import http from 'node:http';
import {access, readdir, readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {createOracleSource} from './oracle-source.mjs';
import {createNativeReadGate} from './native-read-gate.mjs';
import {isOracleRoute, oracleRead, unpinnedOracleRead} from './oracle-api.mjs';
import {durableSeries} from './durable-history.mjs';
import {convertNodeHash, DEFAULT_NODE_HASH_ORDER} from './node-hash.mjs';
import {decodeBlockTotals, decodeCorePendingTx, decodeLotusError, decodeRouteResponse, encodeBranchQueryRequest} from './chronik-proto.mjs';
import {decimal} from './dist/client.js';
import {historyPath, validDailyRange} from './dist/history.js';
import {serveWatchFeed} from './watch-feed.mjs';
import {createLiveFeed} from './live-feed.mjs';

const args = process.argv.slice(2);
const deployed = args.includes('--deployed');
const hosted = args.includes('--hosted-review');
const publicTestnet = args.includes('--public-testnet');
if (hosted && (deployed || publicTestnet)) throw new Error('Hosted review runs as a separate loopback mode.');
const canonicalHost = hosted || publicTestnet;
const portIndex = args.indexOf('--port');
const apiIndex = args.indexOf('--api');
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
const workbench = args.includes('--workbench');
if (workbench && (pinned || !api)) throw new Error('Workbench mode requires a private loopback API.');
const statsIndex = args.indexOf('--stats-api');
const statsEndpoint = statsIndex >= 0 ? args[statsIndex + 1] : process.env.STATS_API_ORIGIN;
const statsOrigin = statsEndpoint ? new URL(statsEndpoint) : undefined;
if (statsOrigin && (!pinned || !['http:', 'https:'].includes(statsOrigin.protocol)
    || statsOrigin.username || statsOrigin.password || statsOrigin.pathname !== '/'
    || statsOrigin.search || statsOrigin.hash
    || (!deployed && !loopback.includes(statsOrigin.hostname)))) {
  throw new Error('Daily statistics require a pinned Explorer and a trusted HTTP(S) origin.');
}
const allowedUpstreamPrefixes = new Set(['', '/chronik']);
const configuredApiPrefix = process.env.CHRONIK_API_PREFIX;
if (configuredApiPrefix !== undefined && !allowedUpstreamPrefixes.has(configuredApiPrefix)) {
  throw new Error('CHRONIK_API_PREFIX must be empty or /chronik.');
}
const upstreamMountPrefix = configuredApiPrefix ?? '';
let statsBinding;
let binding;
let networkLabel;
let watchHrp;
let checkpointDisplay;
let checkpointHeight = 1;
let nodeHashOrder = workbench && process.env.LOTUS_WORKBENCH_HASH_ORDER || DEFAULT_NODE_HASH_ORDER;
if (!['native', 'reverse-native'].includes(nodeHashOrder)) throw new Error('Invalid workbench hash order.');
let watchResetBranch = false;
let testnetReference = false;
let mainnetReference = false;
const isHash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
function readRegtestCapture(capture, configuredProfile, configuredCheckpoint) {
  const {profile_pins: profile, genesis, block_one: blockOne} = capture;
  const order = profile?.rpc_genesis_byte_order;
  const checkpoint = blockOne?.rpc_block_id_hex;
  if (profile?.rpc_chain_kind !== 'lotus' || profile.rpc_network !== 'regtest' ||
      profile.native_address_hrp !== 'rxpi' || profile.native_transaction_version !== 7 ||
      !['native', 'reverse-native'].includes(order) ||
      ![capture.daemon_sha256, profile.genesis_rpc_hex, profile.genesis_chronik_hex,
        profile.signing_chain_id_hex, profile.chronik_index_profile_id, checkpoint, blockOne?.block_id_hex]
        .every(value => isHash(value) && value !== '0'.repeat(64)) ||
      genesis?.height !== 0 || genesis.rpc_block_id_hex !== profile.genesis_rpc_hex ||
      genesis.block_id_hex !== profile.genesis_chronik_hex ||
      profile.caip2 !== 'bip122:' + profile.genesis_rpc_hex.slice(0, 32) ||
      convertNodeHash(profile.genesis_rpc_hex, order) !== genesis.block_id_hex ||
      blockOne.height !== 1 || convertNodeHash(checkpoint, order) !== blockOne.block_id_hex ||
      genesis.block_id_hex === blockOne.block_id_hex) {
    throw new Error('Use a verified Lotus regtest capture with genesis and block one.');
  }
  const id = 'lotus-regtest-' + profile.genesis_rpc_hex.slice(0, 8);
  if (configuredProfile !== undefined && configuredProfile !== id) {
    throw new Error('The configured Explorer profile differs from the capture.');
  }
  if (configuredCheckpoint !== undefined && configuredCheckpoint !== checkpoint) {
    throw new Error('The configured Explorer block one differs from the capture.');
  }
  return {id, profile, checkpoint};
}

if (pinned) {
  if (publicTestnet && process.env.LOTUS_PROFILE_REGISTRY) {
    throw new Error('The public testnet explorer uses the canonical registry bundled with its release.');
  }
  const bundledRegistry = new URL('./dist/network-profiles.json', import.meta.url);
  const repositoryRegistry = new URL('../docs/lotus/network-profiles/v1.json', import.meta.url);
  const registryPath = publicTestnet ? bundledRegistry
    : process.env.LOTUS_PROFILE_REGISTRY ?? (deployed ? bundledRegistry : repositoryRegistry);
  const registry = JSON.parse(await readFile(registryPath, 'utf8'));
  const configuredProfile = process.env.LOTUS_PROFILE;
  const configuredCheckpoint = process.env.LOTUS_BLOCK_ONE_RPC;
  const captured = !deployed && !canonicalHost && process.env.LOTUS_PROFILE_REGISTRY &&
    !Object.hasOwn(registry, 'schema') && Object.hasOwn(registry, 'profile_pins')
    ? readRegtestCapture(registry, configuredProfile, configuredCheckpoint) : null;
  const id = captured?.id ?? configuredProfile;
  const profile = captured?.profile ?? (Object.hasOwn(registry.profiles ?? {}, id) ? registry.profiles[id] : undefined);
  // Mainnet is identified by its genesis block alone: its first block can
  // take days to mine and can be replaced like any other. Every other network
  // keeps a block-1 checkpoint. Keep in step with pinsGenesis in stats/web.go.
  const mainnet = !captured && registry.schema === 'lotus-v2/network-profiles/1' &&
    id === registry.signing_profiles?.mainnet && profile?.rpc_network === 'main' &&
    profile.native_address_hrp === 'xpi' && isHash(profile.genesis_chronik_hex) &&
    convertNodeHash(profile.genesis_rpc_hex, profile.rpc_genesis_byte_order) === profile.genesis_chronik_hex;
  if (mainnet && configuredCheckpoint !== undefined) {
    throw new Error('Mainnet is pinned to its genesis block: unset LOTUS_BLOCK_ONE_RPC.');
  }
  const checkpoint = mainnet ? profile.genesis_rpc_hex : captured?.checkpoint ?? configuredCheckpoint;
  if (!mainnet && profile && checkpoint === profile.genesis_rpc_hex) {
    throw new Error('LOTUS_BLOCK_ONE_RPC must be the block-1 hash; only mainnet is pinned to its genesis block.');
  }
  // The registry does not write mainnet's Chronik index profile: the node is its source.
  let indexProfile = profile?.chronik_index_profile_id;
  while (mainnet && api && indexProfile === undefined) {
    try {
      const remote = await readResponse(upstreamMountPrefix + '/status',
        {headers: {Accept: 'application/x-protobuf'}, signal: AbortSignal.timeout(1500)}, api);
      const reported = remote.status === 200
        ? decodeRouteResponse('/status', remote.bytes, profile.rpc_genesis_byte_order).binding : null;
      if (reported?.chain_id === profile.signing_chain_id_hex && reported.genesis === profile.genesis_rpc_hex &&
          isHash(reported.profile_id)) indexProfile = reported.profile_id;
    } catch { /* The node is not answering yet. */ }
    if (indexProfile === undefined) await new Promise(resolve => setTimeout(resolve, 2000));
  }
  const privateTestnetReview = !deployed && !publicTestnet && registry.schema === 'lotus-v2/release-testnet-review/1'
    && profile?.status === 'provisional-daemon' && profile.rpc_network === 'test'
    && profile.native_address_hrp === 'txpi' && profile.owner_approved === false
    && profile.release_eligible === false && profile.extension_signing_enabled === false;
  const qualifiedPublicTestnet = registry.schema === 'lotus-v2/network-profiles/1' &&
    id === registry.active_profiles?.testnet && profile?.status === 'implemented-testnet' &&
    profile.owner_approved === true && profile.release_eligible === true &&
    profile.rpc_network === 'test' && profile.native_address_hrp === 'txpi' &&
    isHash(profile.genesis_chronik_hex) &&
    convertNodeHash(profile.genesis_rpc_hex, profile.rpc_genesis_byte_order) === profile.genesis_chronik_hex &&
    /^[0-9a-f]{40}$/.test(profile.source_commit ?? '') &&
    /^[0-9a-f]{40}$/.test(profile.source_tree ?? '') && isHash(profile.daemon_sha256);
  if (publicTestnet && !qualifiedPublicTestnet) {
    throw new Error('Select the owner-approved, qualified public testnet from the canonical profile registry.');
  }
  if (publicTestnet && checkpoint !== profile.block_1_rpc_hex) {
    throw new Error('The explorer checkpoint differs from the canonical public testnet.');
  }
  const validRegistryProfile = (!hosted || privateTestnetReview) &&
    (registry.schema === 'lotus-v2/network-profiles/1' || privateTestnetReview) &&
    profile?.source_commit && ['native', 'reverse-native'].includes(profile.rpc_genesis_byte_order) &&
    [profile.signing_chain_id_hex, profile.genesis_chronik_hex, indexProfile, checkpoint].every(isHash);
  if (!api || !(captured || validRegistryProfile)) {
    throw new Error('Select a generated Lotus profile and, except on mainnet, a trusted instance block-1 RPC hash.');
  }
  testnetReference = qualifiedPublicTestnet && checkpoint === profile.block_1_rpc_hex;
  mainnetReference = mainnet;
  networkLabel = profile.rpc_network === 'regtest' ? 'PRIVATE REGTEST · LOTUS · TEST FUNDS ONLY'
    : profile.rpc_network === 'test' && (canonicalHost || deployed) ? 'TESTNET · LOTUS'
    : profile.rpc_network === 'test' ? 'PRIVATE TESTNET · LOTUS' : 'LOTUS';
  watchHrp = profile.native_address_hrp;
  nodeHashOrder = profile.rpc_genesis_byte_order;
  const genesisDisplay = convertNodeHash(profile.genesis_chronik_hex, nodeHashOrder);
  binding = {chain_id: profile.signing_chain_id_hex, genesis: genesisDisplay,
    profile_id: indexProfile};
  checkpointDisplay = checkpoint;
  checkpointHeight = mainnet ? 0 : 1;
  watchResetBranch = Boolean(captured || (profile.signing_network_name &&
    Object.values(registry.signing_profiles ?? {}).includes(id)));
  statsBinding = {profile: id, genesis: binding.genesis, signing_chain_id: binding.chain_id,
    index_profile_id: binding.profile_id, block_one: checkpointDisplay};
}

const apiPrefix = '/api/v1/explorer';
const branchQueries = new Set(['/branches/outputs', '/branches/utxos']);
const blockDetailRoute = /^\/blocks\/(?:by-height\/[0-9]+|[0-9a-f]{64})$/;
const pendingTxRoute = /^\/transactions\/by-id\/([0-9a-f]{64})\/pending$/;
function mapUpstreamPath(routePath) {
  if (routePath === '/status' || routePath.startsWith('/branches/') || routePath.startsWith('/outputs/')) {
    return upstreamMountPrefix + routePath;
  }
  return upstreamMountPrefix + '/explorer' + routePath;
}
const explorerReads = [
  /^\/(?:status|stats(?:\/history)?|price(?:\/history)?|electricity\/history|mining\/efficiency\/history|oracle\/methodology|blocks|assets|branches\/(?:outputs|utxos))$/,
  /^\/blocks\/(?:by-height\/[0-9]+|[0-9a-f]{64}(?:\/transactions)?)$/,
  /^\/transactions\/(?:by-hash\/[0-9a-f]{64}|by-id\/[0-9a-f]{64}(?:\/(?:inputs|outputs|witnesses|wire))?)$/,
  pendingTxRoute,
  /^\/outputs\/[0-9a-f]{64}\/[0-9]+$/,
  /^\/assets\/[0-9a-f]{64}(?:\/(?:events|outputs))?$/,
];
// Static web UI: the Nuxt build finalized into webui/ (npm run build). The
// network profile registry is still served from dist/ for /dist/network-profiles.json.
const webuiRoot = new URL(process.env.EXPLORER_WEBUI_DIR ? pathToFileURL(process.env.EXPLORER_WEBUI_DIR.replace(/\/?$/, '/')).href : './webui/', import.meta.url);
const assetTypes = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.txt': 'text/plain',
};
// Nuxt client routes served by index.html. Keep in sync with app/utils/routes.ts and stats/web.go.
const spaRoutePrefixes = ['/stats', '/economics', '/history', '/blocks', '/block/', '/transactions', '/tx/', '/output/',
  '/tokens', '/token/', '/address/', '/watches', '/status', '/mining', '/pool', '/addresses', '/nodes', '/charts/', '/branches', '/live'];
function isSpaRoute(pathname) {
  return spaRoutePrefixes.some(prefix => prefix.endsWith('/')
    ? pathname.startsWith(prefix) && pathname.length > prefix.length
    : pathname === prefix || pathname.startsWith(prefix + '/'));
}
async function listAssets(dir, prefix = '/') {
  const out = [];
  for (const entry of await readdir(dir, {withFileTypes: true})) {
    if (entry.isDirectory()) out.push(...await listAssets(new URL(entry.name + '/', dir), prefix + entry.name + '/'));
    else if (entry.isFile()) out.push([prefix + entry.name, new URL(entry.name, dir)]);
  }
  return out;
}
const assetEntries = await listAssets(webuiRoot).catch(error => {
  throw new Error('Explorer web UI is not built (missing webui/). Run `npm run build` first.', {cause: error});
});
const bundledProfiles = new URL('./dist/network-profiles.json', import.meta.url);
if (!assetEntries.some(([path]) => path === '/dist/network-profiles.json')) {
  try { await access(bundledProfiles); assetEntries.push(['/dist/network-profiles.json', bundledProfiles]); } catch { /* optional */ }
}
const liveEnv = (process.env.EXPLORER_LIVE_TRAFFIC ?? '').trim().toLowerCase();
const liveTrafficEnabled = Boolean(api) && liveEnv !== '0' && liveEnv !== 'false';
const files = new Map(await Promise.all(assetEntries.map(async ([path, file]) => {
  const ext = path.slice(path.lastIndexOf('.')).toLowerCase();
  const type = assetTypes[ext] ?? 'application/octet-stream';
  const content = await readFile(file, type.startsWith('text/') ? 'utf8' : undefined);
  return [path, {
    type,
    content: path === '/index.html' ? (pinned ? content
      .replace('LOTUS EXPLORER', networkLabel)
      .replace('aria-label="Network" hidden', testnetReference ? 'aria-label="Network"' : 'aria-label="Network" hidden')
      .replace('data-watch-hrp=""', 'data-watch-hrp="' + (watchHrp ?? '') + '"')
      .replace('data-watch-branch-domain=""', 'data-watch-branch-domain="' + (watchResetBranch ? 'reset' : 'commissioned') + '"')
      .replace('data-hash-order=""', 'data-hash-order="' + nodeHashOrder + '"')
      .replace('data-daily-stats=""', 'data-daily-stats="' + (statsOrigin ? 'true' : '') + '"')
      .replace('data-live-traffic=""', 'data-live-traffic="' + (liveTrafficEnabled ? '1' : '0') + '"')
      .replace('data-watch-scope=""', 'data-watch-scope="' + Object.values(binding).join(':') + '"')
      .replace('<form id="connect">', '<form id="connect" hidden>')
      : content
        .replace('data-hash-order=""', 'data-hash-order="' + nodeHashOrder + '"')
        .replace('data-live-traffic=""', 'data-live-traffic="' + (liveTrafficEnabled ? '1' : '0') + '"')) : content,
  }];
})));
if (!files.has('/index.html')) throw new Error('Explorer web UI is incomplete (webui/index.html missing).');
files.set('/', files.get('/index.html'));
const connectPolicy = pinned
  ? "'self' https://cloudflareinsights.com"
  : "'self' https://cloudflareinsights.com http://127.0.0.1:* http://localhost:*";

function unavailable(res, meaning, code = 'index_unavailable') {
  if (!res.headersSent) res.writeHead(503, {'Content-Type': 'application/json'});
  res.end(JSON.stringify({
    api_version: '1',
    error: {code, meaning},
    snapshot: null,
    coverage: null,
  }));
}

const nativeReadGate = createNativeReadGate();

async function readUpstream(path, options, origin = api) {
  const read = () => readResponse(path, options, origin);
  return pinned && origin === api ? nativeReadGate(options.signal, read) : read();
}

async function readResponse(path, options, origin, maxBytes = 262144) {
  const remote = await fetch(new URL(path, origin), {...options, redirect: 'error'});
  if (!remote.body) return {status: remote.status, bytes: Buffer.alloc(0)};
  const reader = remote.body.getReader();
  const parts = [];
  let total = 0;
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error('Upstream response limit');
    }
    parts.push(value);
  }
  return {status: remote.status, bytes: Buffer.concat(parts)};
}

async function readChronik(routePath, search, options) {
  const headers = {...options.headers, Accept: 'application/x-protobuf'};
  const remote = await readUpstream(mapUpstreamPath(routePath) + search, {...options, headers});
  const decoded = remote.status === 200
    ? decodeRouteResponse(routePath, remote.bytes, nodeHashOrder)
    : decodeLotusError(remote.bytes, nodeHashOrder);
  return {status: remote.status, decoded, bytes: Buffer.from(JSON.stringify(decoded))};
}

async function addBlockTotals(data, signal) {
  if (!isHash(data?.block_id)) return;
  const totalsSignal = AbortSignal.any([signal, AbortSignal.timeout(1500)]);
  try {
    const blockHeight = decimal(data.height, 2147483647n);
    const response = await readUpstream(upstreamMountPrefix + '/block/' + blockHeight, {
      headers: {Accept: 'application/x-protobuf'}, signal: totalsSignal,
    });
    if (response.status !== 200) return;
    const {blockId, height, totals} = decodeBlockTotals(response.bytes, nodeHashOrder);
    if (blockId !== data.block_id || height !== blockHeight) return;
    for (const name of ['spent_atoms', 'reward_atoms', 'sent_atoms', 'burned_atoms']) decimal(totals[name]);
    // As addBlockTotals in stats/chronik_proxy.go: genesis outputs are not reward.
    data.totals = height === '0' ? {...totals, reward_atoms: null, genesis_output_atoms: totals.reward_atoms} : totals;
  } catch {
    // An optional totals read must not make a verified block unavailable.
  }
}

async function ready(requestSignal) {
  const deadline = AbortSignal.timeout(1500);
  const signal = requestSignal ? AbortSignal.any([requestSignal, deadline]) : deadline;
  const status = await readChronik('/status', '', {signal});
  if (status.status !== 200) return false;
  const block = await readChronik('/blocks/by-height/' + checkpointHeight, '', {signal});
  if (block.status !== 200) return false;
  const state = status.decoded;
  const anchor = block.decoded;
  const valid = state.api_version === '1' && state.ready === true && anchor.api_version === '1' &&
    anchor.data?.height === String(checkpointHeight) && anchor.data.block_id === checkpointDisplay &&
    Object.entries(binding).every(([key, value]) =>
      state.binding?.[key] === value && anchor.snapshot?.[key] === value) &&
    typeof state.service_epoch === 'string' && state.service_epoch === anchor.snapshot.service_epoch &&
    typeof state.generation === 'string' && state.generation === anchor.snapshot.generation;
  if (canonicalHost && !(state.indexed_anchor?.block_id === anchor.snapshot?.tip &&
      state.indexed_anchor?.height === anchor.snapshot?.height &&
      state.authoritative_anchor?.block_id === anchor.snapshot?.tip &&
      state.authoritative_anchor?.height === anchor.snapshot?.height &&
      /^[0-9a-f]{64}$/.test(anchor.snapshot?.tip ?? '') && /^[0-9]+$/.test(anchor.snapshot?.height ?? ''))) return null;
  return valid ? {state} : null;
}

const oracleSource = pinned ? createOracleSource({
  binding, blockOne: checkpointDisplay, hashOrder: nodeHashOrder,
  read: async (route, signal) => {
    const parsed = new URL(route, 'http://local');
    const response = await readChronik(parsed.pathname, parsed.search, {signal});
    if (response.status !== 200) throw new Error('Native oracle source unavailable');
    return response.decoded;
  },
}) : null;

const liveFeed = liveTrafficEnabled ? createLiveFeed({
  api,
  mount: upstreamMountPrefix,
  order: nodeHashOrder,
  ready: pinned ? ready : async signal => {
    const status = await readChronik('/status', '', {signal});
    return status.status === 200 && status.decoded?.ready === true
      ? {state: {service_epoch: String(status.decoded.service_epoch ?? 'local')}}
      : null;
  },
  readChronik,
  readUpstream,
}) : null;

// Reka UI's SelectViewport renders one fixed inline <style>; allow exactly that text.
// tests/csp-reka-select.test.mjs keeps this hash in sync with the installed reka-ui.
const rekaSelectViewportStyleHash = "'sha256-60LHlRjW/B3CtzIoE/Lf1/NEDvko9efWMFaGVhHu/cs='";

const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; connect-src " + connectPolicy +
    "; style-src 'self' " + rekaSelectViewportStyleHash + "; script-src 'self' https://static.cloudflareinsights.com; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");

  try {
    if (req.url.length > 32768) {
      res.writeHead(413).end();
      return;
    }
    const expectedOrigin = canonicalHost ? 'https://explorer.lotus.net' : 'http://127.0.0.1';
    const incoming = new URL(req.url, expectedOrigin);
    if (canonicalHost && (req.headers.host !== 'explorer.lotus.net' || incoming.origin !== expectedOrigin)) {
      res.writeHead(421).end();
      return;
    }
    if (incoming.pathname === apiPrefix + '/watch-events') {
      if (!pinned || !api) { res.writeHead(404).end(); return; }
      await serveWatchFeed(req, res, incoming.searchParams, {api, mount: upstreamMountPrefix, order: nodeHashOrder, watchResetBranch, ready});
      return;
    }
    if (incoming.pathname === apiPrefix + '/live-events') {
      if (!liveFeed) { res.writeHead(404).end(); return; }
      await liveFeed.serve(req, res);
      return;
    }
    if (req.method === 'GET' && incoming.pathname === '/healthz') {
      res.writeHead(200).end('ok');
      return;
    }
    if (req.method === 'GET' && pinned) {
      // Startup-only gate for economic sidecars. Regular readiness remains
      // the native chain gate so short reconciliation lag does not flap the
      // service's underlying block and transaction availability.
      if (incoming.pathname === '/economic-readyz') {
        if (!statsOrigin) { unavailable(res, 'Durable economic history not configured'); return; }
        const live = await ready();
        if (!live) { unavailable(res, 'Native chain is unready'); return; }
        const end = Math.floor(Date.now()/86400000)*86400000+86400000;
        const iso = n => new Date(n).toISOString().replace('.000Z','Z');
        const range = {from:iso(end-86400000),to:iso(end),interval:'1d',limit:1};
        try {
          const remote = await readResponse('/api/v1/stats/economic?'+new URLSearchParams({from:range.from,to:range.to,interval:range.interval}),
            {signal:AbortSignal.timeout(2500)},statsOrigin,2_097_152);
          if (remote.status!==200) throw new Error('Economic history unavailable');
          const validated = durableSeries(JSON.parse(remote.bytes),statsBinding,
            {tip:live.state.indexed_anchor.block_id,height:live.state.indexed_anchor.height},range);
          if (!validated.sourceData.electricity.length || !validated.sourceData.efficiency.length ||
              validated.sourceData.health.electricity?.status!=='current'||validated.sourceData.health.electricity?.fresh!==true) {
            throw new Error('Live economic source not yet verified');
          }
          res.writeHead(200).end('economic ready');
        } catch { unavailable(res,'Durable economic history has not reached the qualified native anchor'); }
        return;
      }
      if (incoming.pathname === '/readyz') {
        if (await ready()) res.writeHead(200).end('ready');
        else unavailable(res, 'Chronik is unready or its network binding differs from the configured binding');
        return;
      }
    }
    if (incoming.pathname === historyPath && statsOrigin) {
      if (!deployed && !canonicalHost && !['127.0.0.1:', 'localhost:'].some(host => req.headers.host === host + req.socket.localPort)) {
        res.writeHead(421).end(); return;
      }
      if (req.method !== 'GET') { res.writeHead(405, {Allow: 'GET'}).end(); return; }
      if (req.headers['transfer-encoding'] || (req.headers['content-length'] ?? '0') !== '0') {
        res.writeHead(400, {Connection: 'close'}).end(); return;
      }
      const {searchParams} = incoming;
      const from = searchParams.get('from'), to = searchParams.get('to');
      if (!/^\?(?:from|to)=[0-9]{4}-[0-9]{2}-[0-9]{2}&(?:from|to)=[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(incoming.search)
          || [...searchParams.keys()].length !== 2 || !from || !to || !validDailyRange(from, to)) {
        res.writeHead(400).end(); return;
      }
      const remote = await readUpstream(historyPath + '?' + new URLSearchParams({from, to}),
        {signal: AbortSignal.timeout(15000)}, statsOrigin);
      if (remote.status !== 200) { unavailable(res, 'Daily chain history is temporarily unavailable'); return; }
      const series = JSON.parse(remote.bytes);
      if (!Object.entries(statsBinding).every(([key, value]) => series?.[key] === value)
          || series.from !== from || series.to !== to) {
        unavailable(res, 'Daily statistics network, checkpoint or range differs', 'stats_identity_mismatch'); return;
      }
      res.writeHead(200, {'Content-Type': 'application/json'}).end(remote.bytes); return;
    }
    if (incoming.pathname.startsWith(apiPrefix + '/') && api) {
      const routePath = incoming.pathname.slice(apiPrefix.length);
      if (req.method !== 'GET' && (req.method !== 'POST' || !branchQueries.has(routePath))) {
        res.writeHead(405).end();
        return;
      }
      if (canonicalHost && !explorerReads.some(pattern => pattern.test(routePath))) {
        res.writeHead(404).end();
        return;
      }
      const pending = pendingTxRoute.exec(routePath);
      if (pending && !workbench && (!pinned || incoming.search)) {
        res.writeHead(pinned ? 400 : 404).end();
        return;
      }
      const readyResult = pinned ? await ready() : null;
      if (pinned && !readyResult) {
        unavailable(res, 'Chronik network or instance checkpoint unavailable');
        return;
      }
      const verified = readyResult?.state;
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
      // The quickstart already serves Explorer JSON and handles the Chronik conversion.
      if (workbench) {
        const remote = await readUpstream(incoming.pathname + incoming.search, {
          method: req.method,
          headers: {'Content-Type': 'application/json'},
          body: req.method === 'POST' ? Buffer.concat(chunks) : undefined,
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]),
        });
        res.writeHead(remote.status, {'Content-Type': 'application/json'}).end(remote.bytes);
        return;
      }
      let postBody;
      if (req.method === 'POST') {
        const rawBody = Buffer.concat(chunks);
        const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
        if (contentType.startsWith('application/x-protobuf')) {
          postBody = rawBody;
        } else {
          try {
            postBody = encodeBranchQueryRequest(JSON.parse(rawBody.toString('utf8')), nodeHashOrder);
          } catch {
            res.writeHead(400, {'Content-Type': 'application/json'}).end(JSON.stringify({
              api_version: '1',
              error: {code: 'invalid_request', meaning: 'Malformed branch query request'},
              snapshot: null,
              coverage: null,
            }));
            return;
          }
        }
      }
      const upstreamOptions = {
        method: req.method,
        headers: req.method === 'POST' ? {'Content-Type': 'application/x-protobuf'} : {},
        body: postBody,
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]),
      };
      if (pending) {
        const {signal} = upstreamOptions;
        const upstream = await readUpstream(upstreamMountPrefix + '/tx/' + pending[1], {
          headers: {Accept: 'application/x-protobuf'}, signal,
        });
        if (upstream.status !== 200 && upstream.status !== 404) {
          unavailable(res, 'Pending transaction lookup unavailable');
          return;
        }
        const result = upstream.status === 200 ? decodeCorePendingTx(upstream.bytes, pending[1], nodeHashOrder) : null;
        const fresh = (await ready(signal))?.state;
        if (!fresh || fresh.service_epoch !== verified.service_epoch || fresh.generation !== verified.generation ||
            fresh.indexed_anchor?.block_id !== verified.indexed_anchor?.block_id ||
            fresh.indexed_anchor?.height !== verified.indexed_anchor?.height) {
          unavailable(res, 'Chronik changed publication while serving the pending lookup');
          return;
        }
        if (!result) res.writeHead(404).end();
        else res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify(result));
        return;
      }
      if (isOracleRoute(routePath)) {
        if (oracleSource) {
          const remote = await oracleRead(oracleSource, routePath, incoming.searchParams,
            verified, upstreamOptions.signal, testnetReference, {
              identity: statsBinding, mainnet: mainnetReference,
              ...(statsOrigin ? {readStats: async (path, signal) => {
                const response = await readResponse(path, {signal}, statsOrigin, 2_097_152);
                if (response.status !== 200) throw new Error('Statistics source unavailable');
                return JSON.parse(response.bytes);
              }} : {}),
              recheck: async snapshot => {
                const fresh = await ready();
                return fresh?.state.service_epoch === snapshot.service_epoch &&
                  fresh.state.generation === snapshot.generation &&
                  fresh.state.indexed_anchor?.block_id === snapshot.tip &&
                  fresh.state.indexed_anchor?.height === snapshot.height;
              },
            });
          res.writeHead(remote.status, {'Content-Type': 'application/json'}).end(remote.bytes);
          return;
        }
        const anchor = await readChronik('/blocks', '?page_size=1', {signal: upstreamOptions.signal});
        if (anchor.status !== 200) {
          res.writeHead(anchor.status, {'Content-Type': 'application/json'}).end(anchor.bytes);
          return;
        }
        const zero = '00'.repeat(32);
        const snap = anchor.decoded.snapshot ?? {
          chain_id: zero, genesis: zero, profile_id: zero, tip: zero,
          height: '0', service_epoch: 'unpinned', generation: '0',
        };
        const cov = anchor.decoded.coverage ?? {
          from_height: '0', through_height: snap.height ?? '0', complete: true, scope: 'canonical_confirmed',
        };
        const remote = unpinnedOracleRead(routePath, incoming.searchParams, {
          snapshot_token: anchor.decoded.snapshot_token || 'unpinned',
          snapshot: snap,
          coverage: cov,
        });
        res.writeHead(remote.status, {'Content-Type': 'application/json'}).end(remote.bytes);
        return;
      }
      let remote = await readChronik(routePath, incoming.search, upstreamOptions);
      // Native 404s claim absence from a particular covered chain snapshot.
      if (pinned && (remote.status === 200 || (canonicalHost && remote.status === 404))) {
        const result = remote.decoded;
        const statusRoute = routePath === '/status';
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
      if (remote.status === 200 && blockDetailRoute.test(routePath)) {
        await addBlockTotals(remote.decoded.data, upstreamOptions.signal);
        remote = {...remote, bytes: Buffer.from(JSON.stringify(remote.decoded))};
      }
      if (routePath === '/status' && remote.status === 200) {
        const state = remote.decoded;
        if (oracleSource) {
          const nativeMetrics = state.capabilities?.blocks === true &&
            state.capabilities?.transactions === true && state.capabilities?.outputs === true;
          state.capabilities = {...state.capabilities, stats: nativeMetrics,
            price_oracle: nativeMetrics && (testnetReference || mainnetReference)};
        } else {
          state.capabilities = {...state.capabilities, stats: false, price_oracle: false};
        }
        remote = {...remote, bytes: Buffer.from(JSON.stringify(state))};
      }
      res.writeHead(remote.status, {'Content-Type': 'application/json'}).end(remote.bytes);
      return;
    }
    if (req.method !== 'GET') {
      res.writeHead(405).end();
      return;
    }
    const entry = files.get(incoming.pathname) ?? (isSpaRoute(incoming.pathname) ? files.get('/index.html') : undefined);
    if (!entry) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {'Content-Type': entry.type}).end(entry.content);
  } catch {
    if (!res.writableEnded && !res.destroyed) unavailable(res, 'Explorer proxy unavailable');
  }
});

// Exceed GCP Load Balancer's 600s idle keep-alive timeout to avoid mid-reuse resets (502/520).
server.keepAliveTimeout = 620_000;
server.headersTimeout = 625_000;

server.listen(Number(port), deployed ? '0.0.0.0' : '127.0.0.1', () => {
  const address = server.address();
  console.log(`Lotus Explorer: http://${address.address}:${address.port}/`);
});
const gracefulClose = () => server.close();
process.once('SIGTERM', gracefulClose);
process.once('SIGINT', gracefulClose);
