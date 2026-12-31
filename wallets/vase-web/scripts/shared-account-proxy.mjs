import { request as httpsRequest } from 'node:https';
import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { checkServerIdentity } from 'node:tls';

const maxRequestBytes = 65_536;
const maxResponseBytes = 1_048_576;
const sessionCookie = '__Host-lotus.citizens_session';
const ceremonyCookie = '__Host-lotus.passkey_ceremony';

// Build-time activation must be explicit and qualified by the hosted wallet profile.
export function sharedAccountBuildMarker(env) {
  if (env.VITE_VASE_SHARED_ACCOUNT !== '1') return null;
  if (env.VITE_VASE_HOSTED_TESTNET !== '1' || env.VITE_VASE_HOSTED_PAYMENTS !== '1') {
    throw new Error('Shared accounts require the qualified hosted wallet build.');
  }
  return '<meta name="vase-shared-account" content="1">';
}

// HTTP/2 browsers send :authority in place of Host. Never normalize or
// rewrite it, and never accept a conflicting, repeated or non-string Host.
// Retain strict HTTP/1.1 Host enforcement for existing production gateway.
export function exactRequestHost(request, expected) {
  const host = request.headers.host;
  const authority = request.headers[':authority'];
  if (host !== undefined && typeof host !== 'string') return false;
  if (authority !== undefined && typeof authority !== 'string') return false;
  const count = name => (request.rawHeaders ?? []).filter((value, index) =>
    index % 2 === 0 && value.toLowerCase() === name).length;
  if (count('host') > 1 || count(':authority') > 1) return false;
  const http2 = request.httpVersionMajor === 2 || request.httpVersion === '2.0';
  if (http2) return authority === expected && (host === undefined || host === expected);
  return authority === undefined && host === expected;
}

export function normalizedIp(value) {
  if (typeof value !== 'string') return '';
  if (value.startsWith('::ffff:')) value = value.slice(7);
  return isIP(value) ? value : '';
}

function isGfe(ip) {
  return /^35\.191\.\d{1,3}\.\d{1,3}$/.test(ip)
    || /^130\.211\.[0-3]\.\d{1,3}$/.test(ip);
}

// The external Google Application LB appends the connected client address and
// its forwarding-rule address, in that order. Only trust these two fields
// when the immediate peer is a GFE and the last field matches the pinned LB IP.
// Client-provided preceding XFF, Cloudflare, Forwarded and X-Lotus headers
// are never forwarded. An intermediate CDN's address is conservative, not the
// unverified browser address.
export function trustedVisitor(request, mode, gatewayIP) {
  const socketIP = normalizedIp(request.socket?.remoteAddress);
  if (mode !== 'prod') {
    // The private staging listener is accessible only through the isolated
    // port-forward path. Never derive visitor identity from forwarding headers.
    return socketIP;
  }
  if (!isGfe(socketIP) || !isIP(gatewayIP)) return '';
  const chain = request.headers['x-forwarded-for'];
  if (typeof chain !== 'string' || chain.length > 8_192) return '';
  const parts = chain.split(',').map(part => part.trim());
  if (parts.length < 2 || normalizedIp(parts.at(-1)) !== gatewayIP) return '';
  return normalizedIp(parts.at(-2));
}

function privateOrigin(value, mode, service) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/'
      || url.search || url.hash || !url.port || url.origin !== value) {
    throw new Error('Shared account upstream must be an exact private HTTPS origin with port.');
  }
  const target = mode === 'prod' ? service : service + '-candidate';
  if (mode === 'local') {
    if (url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
      throw new Error('Local account qualification requires a loopback upstream.');
    }
  } else if (url.hostname !== target + '.lotus-staging.svc.cluster.local') {
    throw new Error('Shared account upstream must match its environment-specific private service.');
  }
  return url;
}

function exactHttpsLocalOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.hostname !== 'localhost' || !url.port
      || value !== url.origin || url.username || url.password) {
    throw new Error('Qualification requires an explicit isolated HTTPS localhost origin.');
  }
  return url.origin;
}
function requiredFile(env, name) {
  if (!env[name]) throw new Error('Shared account TLS configuration is incomplete.');
  return readFile(env[name]);
}
function validSecret(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
    && Buffer.from(value, 'base64url').length === 32
    && Buffer.from(value, 'base64url').toString('base64url') === value;
}
function qualifiedHost(value) {
  return typeof value === 'string' && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value);
}
function parseUpstreamHost(raw, mode, authHost, browserHost) {
  if (typeof raw !== 'string') return '';
  const hosts = raw.split(',').map(part => part.trim());
  if (!hosts.length || hosts.some(h => !h)) return '';
  const ok = hosts.every(h => (mode === 'local'
    ? (qualifiedHost(h) || h === authHost || h === browserHost)
    : qualifiedHost(h)));
  if (!ok) return '';
  return hosts.includes(browserHost) ? browserHost : hosts[0];
}

export async function sharedAccountRuntime(env, { hosted, paymentMarker, bindHost, port }) {
  if (env.VASE_SHARED_ACCOUNT_ENABLED !== '1') return null;
  if (!hosted || !paymentMarker) throw new Error('Shared account routes require hosted wallet qualification.');
  const mode = env.VASE_ACCOUNT_ENV ?? 'prod';
  if (!['prod', 'stage', 'local'].includes(mode)) throw new Error('Invalid shared account environment.');
  let browserOrigin = 'https://wallet.lotus.net';
  let tls;
  let stagePort;
  let stageSitePort;
  if (mode === 'prod') {
    if (env.VASE_ACCOUNT_LOCAL_QUALIFICATION || env.VASE_ACCOUNT_ORIGIN || env.VASE_ACCOUNT_STAGE_TLS_PORT || env.VASE_ACCOUNT_STAGE_SITE_TLS_PORT
      || !isIP(env.VASE_ACCOUNT_GATEWAY_IP ?? '')) throw new Error('Invalid production shared account configuration.');
  } else {
    browserOrigin = exactHttpsLocalOrigin(env.VASE_ACCOUNT_ORIGIN);
    tls = { cert: await requiredFile(env, 'VASE_ACCOUNT_TLS_CERT'), key: await requiredFile(env, 'VASE_ACCOUNT_TLS_KEY') };
    if (mode === 'local') {
      if (env.VASE_ACCOUNT_LOCAL_QUALIFICATION !== '1' || bindHost !== '127.0.0.1'
        || Number(new URL(browserOrigin).port) !== port) throw new Error('Local qualification must bind only to its exact loopback origin.');
    } else {
      if (env.VASE_ACCOUNT_LOCAL_QUALIFICATION || bindHost !== '0.0.0.0') throw new Error('Invalid deployed stage configuration.');
      stagePort = Number(env.VASE_ACCOUNT_STAGE_TLS_PORT);
      if (!Number.isInteger(stagePort) || stagePort < 1024 || stagePort > 65535 || stagePort === port) {
        throw new Error('Stage requires a separate private TLS listener.');
      }
      stageSitePort = Number(env.VASE_ACCOUNT_STAGE_SITE_TLS_PORT);
      if (!Number.isInteger(stageSitePort) || stageSitePort < 1024 || stageSitePort > 65535
          || stageSitePort === port || stageSitePort === stagePort) {
        throw new Error('Stage requires an independent private Citizens TLS listener.');
      }
    }
  }
  const auth = privateOrigin(env.VASE_ACCOUNT_AUTH_ORIGIN, mode, 'citizens-account-private');
  const backup = privateOrigin(env.VASE_BACKUP_ORIGIN, mode, 'vase-backup');
  const edgeSecret = env.VASE_ACCOUNT_EDGE_SECRET;
  const upstreamHost = parseUpstreamHost(env.VASE_ACCOUNT_UPSTREAM_HOST, mode, auth.host, new URL(browserOrigin).host);
  if (!validSecret(edgeSecret) || !upstreamHost) throw new Error('Invalid shared account edge credentials.');
  const authCA = await requiredFile(env, 'VASE_ACCOUNT_AUTH_CA_FILE');
  const backupCA = await requiredFile(env, 'VASE_BACKUP_CA_FILE');
  return { mode, browserOrigin, tls, stagePort, stageSitePort, auth, backup, edgeSecret, upstreamHost,
    authCA, backupCA, gatewayIP: env.VASE_ACCOUNT_GATEWAY_IP };
}

const authRoutes = new Set([
  'GET /api/auth/account',
  'GET /api/auth/sessions',
  'POST /api/auth/sessions/revoke',
  'GET /api/auth/passkey/list',
  'POST /api/auth/opaque/login/start',
  'POST /api/auth/opaque/login/finish',
  'POST /api/auth/opaque/register/start',
  'POST /api/auth/opaque/register/finish',
  'POST /api/auth/opaque/register/cancel',
  'POST /api/auth/start-enrollment',
  'POST /api/auth/enrollment-details',
  'POST /api/auth/passkey/login/begin',
  'POST /api/auth/passkey/login/finish',
  'POST /api/auth/passkey/register/begin',
  'POST /api/auth/passkey/register/finish',
  'POST /api/auth/passkey/remove',
  'POST /api/auth/vase-assertion',
  'POST /api/auth/email-change/start',
  'POST /api/auth/email-change/finish',
  'POST /api/auth/start-enrollment',
  'POST /api/auth/complete-enrollment',
  'POST /api/auth/enrollment-details',
  'POST /api/auth/sign-in/email',
  'POST /api/auth/sign-out',
  'POST /api/auth/request-password-reset',
  'POST /api/auth/reset-password',
]);

// Stage retains a separate ordinary HTTP listener for readiness; neither
// listener may broadcast synthetic qualification transactions.
export function allowQualifiedBroadcast(runtime) {
  return runtime?.mode !== 'stage' && runtime?.mode !== 'local';
}

export const TAURI_DESKTOP_ORIGINS = new Set([
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
]);

export function isBrowserExtensionOrigin(value) {
  return typeof value === 'string' && /^(?:chrome-extension|moz-extension|safari-web-extension):\/\/[a-zA-Z0-9._-]+$/.test(value);
}

export function isDesktopAppOrigin(value) {
  return typeof value === 'string' && TAURI_DESKTOP_ORIGINS.has(value);
}

export function isStandaloneClientOrigin(value) {
  return isBrowserExtensionOrigin(value) || isDesktopAppOrigin(value);
}

export function isBackupPath(path) {
  if (typeof path !== 'string' || path.length > 2_048 || path.includes('?') || path.includes('%')) return false;
  if (path === '/api/v1/backup-profiles' || path === '/api/v1/backups') return true;
  return /^\/api\/v1\/backups\/[a-z0-9][a-z0-9._-]{0,127}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(path);
}

function backupExtensionCorsHeaders(origin) {
  if (!isStandaloneClientOrigin(origin)) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET, PUT, DELETE, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type',
    vary: 'Origin',
  };
}

export function sharedRoute(method, path, stageSite = false) {
  if (typeof path !== 'string' || path.length > 2_048 || path.includes('%')) return null;
  if ((method === 'GET' || method === 'PUT') && /^\/api\/member\/wallet-address(?:\?network=(?:mainnet|testnet))?$/.test(path)) {
    return 'auth';
  }
  if (path.includes('?')) return null;
  if (authRoutes.has(method + ' ' + path)) return 'auth';
  if (stageSite && method === 'GET' && path === '/api/member') return 'auth';
  if (path === '/api/v1/backup-profiles' && method === 'GET') return 'backup';
  if (path === '/api/v1/backups' && method === 'GET') return 'backup';
  if (['GET', 'PUT', 'DELETE'].includes(method) && /^\/api\/v1\/backups\/[a-z0-9][a-z0-9._-]{0,127}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(path)) return 'backup';
  return null;
}

function accountCookiesOnly(header) {
  if (typeof header !== 'string') return '';
  const fragments = header.split(';').map(value => value.trim());
  const result = [];
  for (const name of [sessionCookie, ceremonyCookie]) {
    const values = fragments.filter(value => value.startsWith(name + '='));
    if (values.length === 1 && /^[A-Za-z0-9_\-.=]{1,2048}$/.test(values[0].slice(name.length + 1))) result.push(values[0]);
  }
  return result.join('; ');
}

function onlyAccountSetCookies(headers) {
  const candidates = (headers ?? []).filter(value => typeof value === 'string'
    && [sessionCookie, ceremonyCookie].some(name => value.startsWith(name + '='))
    && !/;\s*domain=/i.test(value)
    && /;\s*secure\s*(?:;|$)/i.test(value) && /;\s*httponly\s*(?:;|$)/i.test(value)
    && /;\s*path=\/\s*(?:;|$)/i.test(value)
    && (!value.startsWith(ceremonyCookie + '=') || /;\s*samesite=strict\s*(?:;|$)/i.test(value)));
  return [sessionCookie, ceremonyCookie].flatMap(name => {
    const values = candidates.filter(value => value.startsWith(name + '='));
    return values.length === 1 ? values : [];
  });
}

async function readBounded(stream, limit) {
  const parts = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) {
      stream.destroy();
      throw new Error('Shared account body limit.');
    }
    parts.push(chunk);
  }
  return Buffer.concat(parts, size);
}
function json(response, code, error, extraHeaders = {}) {
  response.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...extraHeaders });
  response.end(JSON.stringify({ error }));
}

export async function proxySharedAccount(request, response, runtime) {
  const origin = request.headers.origin;
  const extensionOrigin = isStandaloneClientOrigin(origin);
  if (request.method === 'OPTIONS' && runtime && isBackupPath(request.url) && extensionOrigin) {
    if (!exactRequestHost(request, new URL(runtime.browserOrigin).host)) {
      json(response, 403, 'Invalid account origin.');
      return;
    }
    response.writeHead(204, { 'cache-control': 'no-store', ...backupExtensionCorsHeaders(origin) });
    response.end();
    return;
  }
  const route = sharedRoute(request.method, request.url, runtime?.mode === 'stage' && runtime?.site === true);
  if (!runtime || !route) {
    json(response, 404, 'Shared account route unavailable.');
    return;
  }
  const isExtensionBackup = route === 'backup' && extensionOrigin;
  const corsHeaders = isExtensionBackup ? backupExtensionCorsHeaders(origin) : {};
  const originAllowed = origin === runtime.browserOrigin || isExtensionBackup;
  if (!exactRequestHost(request, new URL(runtime.browserOrigin).host)
    || (origin !== undefined && !originAllowed)
    || (request.method !== 'GET' && !originAllowed)) {
    json(response, 403, 'Invalid account origin.');
    return;
  }
  let body;
  if (request.method !== 'GET') {
    const contentType = request.headers['content-type'];
    const length = request.headers['content-length'];
    if (contentType?.split(';')[0] !== 'application/json' || typeof length !== 'string'
      || !/^\d+$/.test(length) || Number(length) > maxRequestBytes) {
      json(response, 400, 'Invalid account request.', corsHeaders);
      return;
    }
    try {
      body = await readBounded(request, maxRequestBytes);
    } catch {
      json(response, 400, 'Invalid account request.', corsHeaders);
      return;
    }
  }
  const headers = { accept: 'application/json' };
  if (origin) headers.origin = origin;
  else if (runtime.mode === 'stage' && runtime.site === true && request.url === '/api/member') {
    headers.origin = runtime.browserOrigin;
  }
  if (body) {
    headers['content-type'] = 'application/json';
    headers['content-length'] = String(body.length);
  }
  let ca, upstream;
  if (route === 'auth') {
    const visitor = trustedVisitor(request, runtime.mode, runtime.gatewayIP);
    if (!visitor) {
      json(response, 403, 'Unqualified account request.');
      return;
    }
    const cookie = accountCookiesOnly(request.headers.cookie);
    if (cookie) headers.cookie = cookie;
    headers.host = runtime.upstreamHost;
    headers['x-lotus-citizens-edge'] = runtime.edgeSecret;
    headers['x-lotus-client-ip'] = visitor;
    upstream = runtime.auth; ca = runtime.authCA;
  } else {
    const bearer = request.headers.authorization;
    if (typeof bearer === 'string' && /^[Bb]earer [A-Za-z0-9._~-]{1,4096}$/.test(bearer)) headers.authorization = bearer;
    upstream = runtime.backup; ca = runtime.backupCA;
  }
  // Never use the environment proxy, trust arbitrary CAs, forward client
  // headers, follow redirects, or let a response become cacheable.
  try {
    const incoming = await new Promise((resolve, reject) => {
      const outgoing = httpsRequest(new URL(request.url, upstream), {
        method: request.method, headers, ca, rejectUnauthorized: true,
        servername: isIP(upstream.hostname) ? '' : upstream.hostname,
        checkServerIdentity: (_unused, cert) => checkServerIdentity(upstream.hostname, cert),
        agent: false, signal: AbortSignal.timeout(15_000),
      }, resolve);
      outgoing.once('error', reject);
      outgoing.end(body);
    });
    const payload = await readBounded(incoming, maxResponseBytes);
    if (route === 'backup' && incoming.statusCode === 503) {
      json(response, 503, 'Backup service unavailable.', corsHeaders);
      return;
    }
    if (incoming.statusCode < 200 || incoming.statusCode >= 500
      || (incoming.statusCode >= 300 && incoming.statusCode < 400)) {
      json(response, 502, 'Account service unavailable.', corsHeaders);
      return;
    }
    const upstreamType = incoming.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
    if (upstreamType !== 'application/json') {
      if (incoming.statusCode === 404) {
        json(response, 404, request.url.startsWith('/api/auth/passkey/')
          ? 'Passkey sign-in is not enabled on the Lotus account service.'
          : 'Account route is not available on the Lotus account service.', corsHeaders);
        return;
      }
      json(response, 502, 'Account service unavailable.', corsHeaders);
      return;
    }
    const outgoingHeaders = { 'cache-control': 'no-store', 'content-type': 'application/json', ...corsHeaders };
    const cookies = route === 'auth' ? onlyAccountSetCookies(incoming.headers['set-cookie']) : [];
    if (cookies.length) outgoingHeaders['set-cookie'] = cookies;
    if (route === 'backup' && typeof incoming.headers['www-authenticate'] === 'string' && /^Bearer(?: [^\r\n]{1,128})?$/i.test(incoming.headers['www-authenticate'])) outgoingHeaders['www-authenticate'] = incoming.headers['www-authenticate'];
    if (incoming.headers['retry-after'] && /^\d+$/.test(incoming.headers['retry-after'])) outgoingHeaders['retry-after'] = incoming.headers['retry-after'];
    response.writeHead(incoming.statusCode, outgoingHeaders);
    response.end(payload);
  } catch {
    json(response, 502, 'Account service unavailable.', corsHeaders);
  }
}
