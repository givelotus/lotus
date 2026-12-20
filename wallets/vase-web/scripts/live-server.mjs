import { access, readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  defaultNetworks, enabledNetworks, knownNetworks, networkAvailable, networksMeta, offeredNetworks, withNetworksMeta,
} from '../src/networks.js';
import {
  TAURI_DESKTOP_ORIGINS,
  allowQualifiedBroadcast as defaultAllowQualifiedBroadcast,
  exactRequestHost,
  isBackupPath,
  isBrowserExtensionOrigin,
  isDesktopAppOrigin,
  isStandaloneClientOrigin,
} from './shared-account-proxy.mjs';

export {
  TAURI_DESKTOP_ORIGINS,
  isBrowserExtensionOrigin,
  isDesktopAppOrigin,
  isStandaloneClientOrigin,
};

export const DOWNLOAD_FILENAME_PATTERN = /^vase-(?:chromium|firefox|safari)\.zip$/;
export const CLAIM_ENTRY_PATTERN = /^\/claim\/[A-Za-z0-9_-]{6,32}$/;
export const WELL_KNOWN_JSON_PATHS = new Set([
  '/.well-known/apple-app-site-association',
  '/.well-known/assetlinks.json',
]);

export function isSpaEntrypoint(requestUrl) {
  const pathname = String(requestUrl ?? '').split('?', 1)[0];
  return pathname === '/send'
    || pathname === '/auth'
    || pathname === '/connect'
    || pathname === '/connect/'
    || pathname === '/pair'
    || pathname === '/claim'
    || CLAIM_ENTRY_PATTERN.test(pathname);
}

export function isEnteringWalletNavigation(request, launcherEntry = null) {
  const pathname = String(request.url ?? '').split('?', 1)[0];
  return request.method === 'GET'
    && (pathname === '/' || pathname === '/live.html'
      || (launcherEntry !== null && request.url === launcherEntry)
      || isSpaEntrypoint(request.url))
    && request.headers?.['sec-fetch-mode'] === 'navigate'
    && request.headers?.['sec-fetch-dest'] === 'document';
}

export function extensionCorsHeaders(request) {
  const reqOrigin = request.headers?.origin;
  if (!isStandaloneClientOrigin(reqOrigin)) return {};
  return {
    'access-control-allow-origin': reqOrigin,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    vary: 'Origin',
  };
}

function send(response, status, data, extraHeaders = {}) {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...extraHeaders });
  response.end(JSON.stringify(data));
}

export function parseDownloadFilename(requestUrl) {
  const pathname = String(requestUrl ?? '').split('?', 1)[0];
  if (!pathname.startsWith('/downloads/')) return null;
  const filename = pathname.slice('/downloads/'.length);
  return DOWNLOAD_FILENAME_PATTERN.test(filename) ? filename : null;
}

// The wallet page, carrying the networks this deployment offers.
async function walletShell(outDir, networks) {
  return Buffer.from(withNetworksMeta(await readFile(resolve(outDir, 'index.html'), 'utf8'), networks));
}

// VASE_NETWORKS turns networks on by name. Unset, the deployment offers what
// it always has. A network that is turned on but cannot be verified is not
// offered by the wallet; say so here rather than fail the networks that work.
export function deploymentNetworkSetting(env, warn = console.warn) {
  const setting = env.VASE_NETWORKS || defaultNetworks;
  networksMeta(setting);
  const names = setting.split(',');
  const known = enabledNetworks(setting);
  for (const name of names) {
    const network = known.find(item => item.id === name);
    if (!network) warn(`[vase] VASE_NETWORKS names "${name}", which this wallet does not know; it is not offered`);
    else if (!networkAvailable(network)) warn(`[vase] ${network.name} (${name}) is turned on but has not launched; it is not offered`);
  }
  if (!known.some(networkAvailable)) throw new Error('VASE_NETWORKS offers no network this wallet can open.');
  return setting;
}

export async function handleWalletEntryRequest(request, response, outDir, { networks = defaultNetworks } = {}) {
  const pathname = String(request.url ?? '').split('?', 1)[0];
  if (!['GET', 'HEAD'].includes(request.method) || (pathname !== '/' && pathname !== '/live.html')) {
    return false;
  }
  const html = await walletShell(outDir, networks);
  response.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': html.length,
    'cache-control': 'no-store',
  });
  response.end(request.method === 'GET' ? html : undefined);
  return true;
}

export function handleMissingWalletAssetRequest(request, response, next) {
  if (!['GET', 'HEAD'].includes(request.method) || !request.url.startsWith('/assets/')) {
    next();
    return;
  }
  // During a rollout a different replica may already have this asset.
  response.writeHead(404, { 'cache-control': 'no-store' });
  response.end();
}

export async function handleSpaEntryRequest(request, response, outDir, { testnetStatusOnly = false, networks = defaultNetworks } = {}) {
  if (!isSpaEntrypoint(request.url)) return false;
  response.setHeader('cache-control', 'no-store');
  response.setHeader('referrer-policy', 'no-referrer');
  response.setHeader('x-robots-tag', 'noindex');
  if (testnetStatusOnly) {
    send(response, 404, { error: 'This testnet preview serves network status only.' });
    return true;
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.setHeader('allow', 'GET, HEAD');
    send(response, 405, { error: 'Open the link in Vase.' });
    return true;
  }
  // Serve the live shell directly. The handoff query is never reflected or forwarded.
  const html = await walletShell(outDir, networks);
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': html.length });
  response.end(request.method === 'GET' ? html : undefined);
  return true;
}

export async function handleWellKnownRequest(request, response, outDir) {
  const pathname = String(request.url ?? '').split('?', 1)[0];
  if (!WELL_KNOWN_JSON_PATHS.has(pathname)) return false;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.setHeader('allow', 'GET, HEAD');
    send(response, 405, { error: 'Method not allowed.' });
    return true;
  }
  const wellKnownDir = resolve(outDir, '.well-known');
  const filePath = resolve(outDir, pathname.slice(1));
  if (!filePath.startsWith(wellKnownDir + sep)) {
    send(response, 404, { error: 'Not found.' });
    return true;
  }
  let body;
  try {
    body = await readFile(filePath);
  } catch {
    return false;
  }
  response.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-cache',
    'content-length': body.length,
  });
  response.end(request.method === 'GET' ? body : undefined);
  return true;
}

export async function handleDownloadRequest(request, response, outDir) {
  const pathname = String(request.url ?? '').split('?', 1)[0];
  if (pathname !== '/downloads' && !pathname.startsWith('/downloads/')) return false;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.setHeader('allow', 'GET, HEAD');
    send(response, 405, { error: 'Download method not allowed.' });
    return true;
  }
  const filename = parseDownloadFilename(request.url);
  if (!filename) {
    send(response, 404, { error: 'Download not found.' });
    return true;
  }
  const downloadsDir = resolve(outDir, 'downloads');
  const filePath = resolve(downloadsDir, filename);
  if (!filePath.startsWith(downloadsDir + sep)) {
    send(response, 404, { error: 'Download not found.' });
    return true;
  }
  let archive;
  try {
    archive = await readFile(filePath);
  } catch {
    send(response, 404, { error: 'Download not found.' });
    return true;
  }
  response.writeHead(200, {
    'content-type': 'application/zip',
    'content-disposition': `attachment; filename="${filename}"`,
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-cache',
    'content-length': archive.length,
  });
  response.end(request.method === 'GET' ? archive : undefined);
  return true;
}

const DISABLED_MINING_POOL_VALUES = new Set(['off', 'none']);

export function parsePublicPoolOrigin(value) {
  const raw = String(value ?? '').trim();
  if (!raw || DISABLED_MINING_POOL_VALUES.has(raw.toLowerCase())) return '';
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('VASE_MINING_POOL_URL must be a valid origin.');
  }
  const loopbackHttp = parsed.protocol === 'http:'
    && (parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]' || parsed.hostname === 'localhost');
  if (parsed.origin !== raw || parsed.username || parsed.password || (parsed.protocol !== 'https:' && !loopbackHttp)) {
    throw new Error('VASE_MINING_POOL_URL must be an exact HTTPS origin or loopback HTTP origin.');
  }
  return parsed.origin;
}

export function resolveMiningPoolOrigin(env = {}, { hosted = false, known = knownNetworks } = {}) {
  const raw = String(env?.VASE_MINING_POOL_URL ?? '').trim();
  if (DISABLED_MINING_POOL_VALUES.has(raw.toLowerCase())) return '';
  if (raw) return parsePublicPoolOrigin(raw);
  return hosted ? String(known.testnet?.poolOrigin ?? '').trim() : '';
}

export function connectSrcDirective({
  miningPoolOrigin = '',
  walletRelay = false,
  hosted = false,
  miningPoolDisabled = false,
  networks = defaultNetworks,
  known = knownNetworks,
} = {}) {
  const origins = new Set();
  if (walletRelay) {
    origins.add('wss://relay.lotus.net');
    // Hosted Vase needs direct HTTPS fetches to relying-party origins for
    // `/.well-known/lotus-connect.json` domain attestation, Open-Handle
    // resolution, and `responseMode=post` auth callbacks (matching the
    // extension's `connect-src 'self' https: wss:`).
    if (hosted) origins.add('https:');
  }
  if (miningPoolOrigin) origins.add(miningPoolOrigin);
  if (hosted && !miningPoolDisabled) {
    for (const network of offeredNetworks(networks, known)) {
      if (network.poolOrigin) origins.add(network.poolOrigin);
    }
  }
  return origins.size ? `'self' ${[...origins].join(' ')}` : "'self'";
}

export function isExtensionWalletPath(url = '') {
  const path = String(url).split('?')[0];
  return (
    path === '/node-profile' ||
    path === '/mainnet/node-profile' ||
    path.startsWith('/api/v1/chronik/') ||
    path.startsWith('/mainnet/api/v1/chronik/')
  );
}

async function requestBody(request, maxBytes) {
  if (!/^\d+$/.test(request.headers['content-length'] ?? '')
      || Number(request.headers['content-length']) > maxBytes) {
    throw new Error('Request exceeds the lab body limit.');
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > maxBytes) throw new Error('Request exceeds the lab body limit.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

export function createLiveGateway({
  output,
  networks = defaultNetworks,
  hosted = false,
  miningPoolOrigin = '',
  miningPoolDisabled = false,
  regtestCapture = null,
  regtestExtensionOrigin = undefined,
  launcherEntry = null,
  testnetProfileId = undefined,
  paymentMarker = null,
  accountRuntime = null,
  readIdentity,
  checkIdentity = readIdentity,
  fetchChronik,
  proxySharedAccount = async () => {},
  allowQualifiedBroadcast = defaultAllowQualifiedBroadcast,
  retryNativeIndexRead = (fn) => fn(),
  maxNativeBranchBodyBytes = 65_536,
  validBranchQuery = () => true,
  testnetStatusPath = '/testnet-status.html',
}) {
  return async function gateway(request, response, next, origin, account) {
    const originHost = new URL(origin).host;
    const walletRelay = !testnetProfileId || Boolean(paymentMarker);
    const connectSrc = connectSrcDirective({ walletRelay, miningPoolOrigin, hosted, miningPoolDisabled, networks });
    response.setHeader('content-security-policy',
      "default-src 'none'; manifest-src 'self'; worker-src 'self'; script-src 'self'" + (account ? " 'wasm-unsafe-eval'" : "") + `; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src ${connectSrc}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`);
    response.setHeader('x-content-type-options', 'nosniff');
    const site = request.headers['sec-fetch-site'];
    const extensionRequest = isBrowserExtensionOrigin(request.headers.origin);
    const standaloneClientRequest = isStandaloneClientOrigin(request.headers.origin);
    const capturedExtension = regtestCapture && extensionRequest
      && request.headers.origin === regtestExtensionOrigin
      && (request.url === '/node-profile' || request.url.startsWith('/api/v1/chronik/'));
    const extensionWalletRequest = !regtestCapture && standaloneClientRequest
      && isExtensionWalletPath(request.url);
    const extensionBackupRequest = !regtestCapture && standaloneClientRequest && Boolean(account)
      && isBackupPath(request.url);
    if (isSpaEntrypoint(request.url)) {
      response.setHeader('cache-control', 'no-store');
      response.setHeader('referrer-policy', 'no-referrer');
      response.setHeader('x-robots-tag', 'noindex');
    }
    // Allow a user following the preview site's link to load the public shell.
    // Requests for wallet data and Chronik continue to require a same-origin context
    // unless they come from an allowlisted browser extension or desktop app origin targeting wallet API paths.
    const enteringWallet = isEnteringWalletNavigation(request, launcherEntry);
    if (!exactRequestHost(request, originHost) || (regtestCapture && standaloneClientRequest && !capturedExtension)
        || (site && !capturedExtension && !extensionWalletRequest && !extensionBackupRequest && !enteringWallet && !['same-origin', 'none'].includes(site))) {
      send(response, 403, { error: 'Open Vase at its configured origin.' });
      return;
    }
    if (await handleWalletEntryRequest(request, response, output, { networks })) return;
    if (await handleSpaEntryRequest(request, response, output, { testnetStatusOnly: Boolean(testnetProfileId && !paymentMarker), networks })) return;
    if (['GET', 'HEAD'].includes(request.method) && request.url.split('?')[0] === '/sw.js') {
      const script = await readFile(resolve(output, 'sw.js'));
      response.writeHead(200, {
        'content-type': 'text/javascript; charset=utf-8',
        'cache-control': 'no-store',
        'content-length': script.length,
      });
      response.end(request.method === 'GET' ? script : undefined);
      return;
    }
    if (await handleDownloadRequest(request, response, output)) return;
    if (await handleWellKnownRequest(request, response, output)) return;
    if (request.url.split('?')[0] === testnetStatusPath) {
      if (request.method !== 'GET' || request.url !== launcherEntry) {
        send(response, 404, { error: 'The requested testnet profile and checkpoint are unavailable.' });
        return;
      }
      request.url = testnetStatusPath;
      next();
      return;
    }
    if (request.method === 'GET' && request.url === '/readyz') {
      try {
        await readIdentity();
        send(response, 200, { ready: true });
      } catch {
        send(response, 503, { ready: false });
      }
      return;
    }
    if (request.method === 'OPTIONS' && standaloneClientRequest
        && (capturedExtension || extensionWalletRequest)) {
      response.writeHead(204, { 'cache-control': 'no-store', ...extensionCorsHeaders(request) });
      response.end();
      return;
    }
    if (request.method === 'GET' && request.url === '/node-profile') {
      try {
        const identity = await readIdentity();
        const payload = {
          ...identity,
          ...(paymentMarker && { walletPayments: true }),
          ...(miningPoolOrigin && { miningPoolUrl: miningPoolOrigin }),
        };
        send(response, 200, payload, extensionCorsHeaders(request));
      } catch {
        send(response, 503, { error: 'The pinned network checkpoint cannot be verified.' }, extensionCorsHeaders(request));
      }
      return;
    }
    if (testnetProfileId && (request.url.startsWith('/connect.html')
        || (!paymentMarker && request.url.startsWith('/api/v1/chronik/')))) {
      send(response, 404, { error: 'This testnet preview serves network status only.' });
      return;
    }
    if (!request.url.startsWith('/api/v1/chronik/')) {
      if (request.url.startsWith('/api/')) {
        await proxySharedAccount(request, response, account);
        return;
      }
      next();
      return;
    }

    const path = request.url.slice('/api/v1/chronik'.length);
    const read = request.method === 'GET' &&
      ((!hosted && /^\/block\/[01]$/.test(path))
        || /^\/(?:tx\/[0-9a-f]{64}|status|explorer\/blocks\/by-height\/[0-9]{1,10}(?:\?snapshot_token=[A-Za-z0-9_-]{1,2048})?)$/.test(path)
        || /^\/explorer\/transactions\/by-id\/[0-9a-f]{64}(?:\/outputs)?\?snapshot_token=[A-Za-z0-9_-]{1,2048}(?:&page_size=\d+)?$/.test(path));
    const query = request.method === 'POST'
      && /^\/branches\/(?:outputs|utxos)(?:\?snapshot_token=[A-Za-z0-9_-]{1,2048})?$/.test(path);
    const broadcast = request.method === 'POST' && path === '/broadcast-tx'
      && allowQualifiedBroadcast(accountRuntime);
    const cors = extensionCorsHeaders(request);
    if (!read && !query && !broadcast) {
      send(response, 404, { error: 'Chronik route unavailable in the lab.' }, cors);
      return;
    }
    const contentType = request.headers['content-type']?.split(';')[0]?.trim();
    const allowedOrigin = request.headers.origin === origin || standaloneClientRequest;
    if (!read && (!allowedOrigin
        || (query ? !['application/x-protobuf', 'application/json'].includes(contentType)
          : contentType !== 'application/x-protobuf'))) {
      send(response, 403, { error: 'Invalid lab origin or content type.' }, cors);
      return;
    }
    let body;
    if (!read) {
      try {
        body = await requestBody(request, query ? maxNativeBranchBodyBytes : 16_384);
        if (query && !validBranchQuery(body, contentType)) throw new Error('Invalid branch query.');
      } catch {
        send(response, 400, { error: 'Invalid lab request body.' }, cors);
        return;
      }
    }
    try {
      if (broadcast) await checkIdentity();
      const signal = AbortSignal.timeout(10_000);
      const upstreamHeaders = {};
      const accept = request.headers.accept?.split(',')[0]?.split(';')[0]?.trim();
      if (accept && ['application/x-protobuf', 'application/json', '*/*'].includes(accept)) {
        upstreamHeaders.accept = accept;
      }
      if (!read) upstreamHeaders['content-type'] = contentType;
      const fetchFromNode = () => fetchChronik(path, {
        method: request.method,
        body,
        headers: Object.keys(upstreamHeaders).length ? upstreamHeaders : undefined,
        redirect: 'error',
        signal,
      });
      const nativeIndexRead = (read && (path === '/status' || path.startsWith('/explorer/'))) || query;
      const upstream = nativeIndexRead ? await retryNativeIndexRead(fetchFromNode, signal) : await fetchFromNode();
      const payload = Buffer.from(await upstream.arrayBuffer());
      response.writeHead(upstream.status, {
        'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream',
        'cache-control': 'no-store',
        ...cors,
      });
      response.end(payload);
    } catch {
      send(response, 502, { error: 'The isolated Chronik node is unavailable.' }, cors);
    }
  };
}

async function startLiveServer() {
const { preview } = await import('vite');
const { checkIdentity, checkpoint, chronikWsUpstreamUrl, fetchChronik, regtestCapture, testnetProfileId } = await import('./lab-node.mjs');
const { attachChronikWsProxy } = await import('./chronik-ws-proxy.mjs');
const { sharedAccountBuildMarker, sharedAccountRuntime, proxySharedAccount, allowQualifiedBroadcast } = await import('./shared-account-proxy.mjs');
const { retryNativeIndexRead } = await import('./loopback-node-fetch.mjs');
const { MAX_NATIVE_BRANCH_BODY_BYTES, validBranchQuery } = await import('./branch-query.mjs');
const { hostedPaymentBuildMarker, testnetStatusEntry, testnetStatusPath } = await import('../src/testnet-review-profile.js');

const host = '127.0.0.1';
const bindHost = process.env.VASE_BIND_HOST ?? host;
if (![host, '0.0.0.0'].includes(bindHost)) throw new Error('Invalid Vase listener address.');
const regtestExtensionOrigin = process.env.VASE_REGTEST_EXTENSION_ORIGIN;
if (regtestExtensionOrigin !== undefined
    && (!regtestCapture || !/^chrome-extension:\/\/[a-p]{32}$/.test(regtestExtensionOrigin))) {
  throw new Error('VASE_REGTEST_EXTENSION_ORIGIN requires a captured profile and a Chromium extension origin.');
}
const port = Number(process.env.VITE_VASE_LIVE_PORT ?? 4181);
const hosted = process.env.VITE_VASE_HOSTED_TESTNET === '1';
if (hosted && !testnetProfileId) throw new Error('Hosted Vase requires a pinned testnet profile.');
const paymentMarker = hostedPaymentBuildMarker(process.env);
const output = process.env.VASE_LIVE_OUT_DIR ?? 'dist-live';
const networks = deploymentNetworkSetting(process.env);
const defaultOrigin = hosted ? 'https://wallet.lotus.net' : `http://${host}:${port}`;
const accountMarker = sharedAccountBuildMarker(process.env);
const accountRuntime = await sharedAccountRuntime(process.env, { hosted, paymentMarker, bindHost, port });
if (Boolean(accountRuntime) !== Boolean(accountMarker)) throw new Error('Shared account bundle and runtime activation must agree.');
const primaryOrigin = accountRuntime?.mode === 'local' ? accountRuntime.browserOrigin : defaultOrigin;
const launcherEntry = testnetProfileId ? testnetStatusEntry(testnetProfileId, checkpoint) : null;
let testnetIdentityCheck;
function readIdentity() {
  if (!testnetProfileId) return checkIdentity();
  testnetIdentityCheck ??= checkIdentity().finally(() => { testnetIdentityCheck = undefined; });
  return testnetIdentityCheck;
}

const miningPoolDisabled = DISABLED_MINING_POOL_VALUES.has(String(process.env.VASE_MINING_POOL_URL ?? '').trim().toLowerCase());
const miningPoolOrigin = resolveMiningPoolOrigin(process.env, { hosted });

const gateway = createLiveGateway({
  output,
  networks,
  hosted,
  miningPoolOrigin,
  miningPoolDisabled,
  regtestCapture,
  regtestExtensionOrigin,
  launcherEntry,
  testnetProfileId,
  paymentMarker,
  accountRuntime,
  readIdentity,
  checkIdentity,
  fetchChronik,
  proxySharedAccount,
  allowQualifiedBroadcast,
  retryNativeIndexRead,
  maxNativeBranchBodyBytes: MAX_NATIVE_BRANCH_BODY_BYTES,
  validBranchQuery,
  testnetStatusPath,
});

if (launcherEntry) {
  await access(resolve(output, testnetStatusPath.slice(1)));
}
if (hosted) {
  const html = await readFile(resolve(output, 'index.html'), 'utf8');
  if (paymentMarker ? !html.includes(paymentMarker) : html.includes('name="vase-testnet-payments"')) {
    console.warn('[vase] bundle payment marker differs from gateway runtime env');
  }
  if (accountMarker ? !html.includes(accountMarker) : html.includes('name="vase-shared-account"')) {
    console.warn('[vase] bundle shared-account marker differs from gateway runtime env');
  }
}
try {
  await checkIdentity();
} catch (err) {
  console.warn("[vase] upstream Chronik identity unavailable at startup; starting in degraded mode until node is online:", err?.message ?? err);
}
async function stageSiteGateway(request, response, next, account) {
  response.setHeader('x-content-type-options', 'nosniff');
  response.setHeader('cache-control', 'no-store');
  response.setHeader('x-robots-tag', 'noindex, nofollow');
  if (!exactRequestHost(request, 'localhost:18444')
      || (request.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(request.headers['sec-fetch-site']))) {
    send(response, 403, { error: 'Open the private Citizens qualification site at its configured origin.' });
    return;
  }
  if (request.url.startsWith('/api/')) {
    // Exact stage-only member projection and account routes; no wallet backup
    // or introspection authority exposed from the Citizens qualification site.
    if (request.url.startsWith('/api/v1/')) {
      send(response, 404, { error: 'Private qualification route unavailable.' });
      return;
    }
    await proxySharedAccount(request, response, account);
    return;
  }
  if (!['GET', 'HEAD'].includes(request.method)) {
    send(response, 404, { error: 'Private qualification route unavailable.' });
    return;
  }
  next();
}

const startedHttpServers = [];
let shuttingDown = false;
function installGracefulShutdown() {
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const forceExit = setTimeout(() => process.exit(0), 20_000);
    forceExit.unref?.();
    Promise.all(startedHttpServers.map(srv => new Promise(done => srv.close(() => done()))))
      .finally(() => process.exit(0));
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}
installGracefulShutdown();

async function startPreview(origin, listenPort, tls, account, stageSite = false) {
  await preview({
    // Every live preview serves an existing bundle, including in a read-only image.
    configFile: false,
    base: '/',
    build: { outDir: stageSite ? 'account-site' : output },
    appType: 'mpa',
    preview: {
      host: bindHost, port: listenPort, strictPort: true, cors: false,
      ...(hosted && { allowedHosts: [new URL(origin).hostname] }),
      ...(tls && { https: tls }),
    },
    plugins: [{
      name: 'vase-lab-loopback-gateway',
      configurePreviewServer(server) {
        if (server.httpServer) {
          // Keep idle sockets open longer than GCP Load Balancer's 600s keep-alive
          // timeout to prevent premature connection resets (Cloudflare 520 / GCP 502).
          server.httpServer.keepAliveTimeout = 620_000;
          server.httpServer.headersTimeout = 625_000;
          startedHttpServers.push(server.httpServer);
        }
        server.middlewares.use((request, response, next) => {
          const handle = stageSite ? stageSiteGateway(request, response, next, account)
            : gateway(request, response, next, origin, account);
          handle.catch(() => {
            if (!response.headersSent) send(response, 500, { error: 'The local lab failed.' });
          });
        });
        if (!stageSite && !(testnetProfileId && !paymentMarker)) {
          attachChronikWsProxy(server.httpServer, {
            origin,
            upstreamUrl: chronikWsUpstreamUrl,
          });
        }
        if (!stageSite) return () => server.middlewares.use(handleMissingWalletAssetRequest);
      },
    }],
  });
  console.log(`Vase ${testnetProfileId ? 'testnet status' : 'live regtest lab'} on ${origin}/`);
}
await startPreview(primaryOrigin, port, accountRuntime?.mode === 'local' ? accountRuntime.tls : undefined,
  accountRuntime?.mode === 'stage' ? null : accountRuntime);
if (accountRuntime?.mode === 'stage') {
  // Preserve the existing candidate's private HTTP readiness and smoke test.
  // Only the separate, private TLS listener offers the account endpoints.
  await startPreview(accountRuntime.browserOrigin, accountRuntime.stagePort, accountRuntime.tls, accountRuntime);
  // The exact static Pages artifact is bundled as stage-only qualification
  // assets; the production listener never serves this directory.
  await access(resolve('account-site', 'citizens', 'index.html'));
  await startPreview('https://localhost:18444', accountRuntime.stageSitePort, accountRuntime.tls,
    { ...accountRuntime, browserOrigin: 'https://localhost:18444', site: true }, true);
}
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await startLiveServer();
}
