import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { isAbsolute } from 'node:path';
import { checkServerIdentity } from 'node:tls';
import { decodeTyped, XpiAddrError } from '../../node-pwa/src/lib/xpiaddr.js';

export const MAX_MINING_BODY_BYTES = 8_192;
export const MAX_MINING_REPLY_BYTES = 64 * 1024;
export const MINING_SCOPE_HEADER = 'x-lotus-mining-session';
const DEFAULT_UPSTREAM_TIMEOUT_MS = 4_000;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
const DEFAULT_RATE_LIMIT_MAX_REQUESTS = 240;
const SESSION_TTL_MS = 15 * 60 * 1000;
const MAX_RATE_BUCKETS = 50_000;
const ALLOWED_UPSTREAM_STATUS = new Set([200, 400, 409, 413, 503]);

// Exact action allowlist matching miningActionFields in
// web/lotus-net/hosting/members/go/mining_actions.go.
export const MINING_ACTION_FIELDS = Object.freeze({
  review: Object.freeze(['action']),
  start: Object.freeze(['action', 'address', 'checkpoint', 'terms']),
  activate: Object.freeze(['action', 'sessionId']),
  stop: Object.freeze(['action', 'sessionId']),
  getpoolinfo: Object.freeze(['action', 'sessionId']),
  getpoolworker: Object.freeze(['action', 'sessionId']),
  getminingjob: Object.freeze(['action', 'sessionId']),
  submitminingshare: Object.freeze(['action', 'sessionId', 'jobId', 'nonce']),
});

function sendJson(response, status, data, extraHeaders = {}) {
  response.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  response.end(JSON.stringify(data));
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validWorkerSecret(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)) return false;
  const raw = Buffer.from(value, 'base64url');
  return raw.length === 32 && raw.toString('base64url') === value;
}

function isLoopbackHost(hostname) {
  return hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]' || hostname === 'localhost';
}

function normalizedIp(value) {
  if (typeof value !== 'string') return '';
  const stripped = value.startsWith('::ffff:') ? value.slice(7) : value;
  return isIP(stripped) ? stripped : '';
}

function resolveClientIp(request) {
  const cfIp = normalizedIp(request.headers?.['cf-connecting-ip']);
  if (cfIp) return cfIp;
  const xff = request.headers?.['x-forwarded-for'];
  if (typeof xff === 'string') {
    const first = normalizedIp(xff.split(',')[0]?.trim());
    if (first) return first;
  }
  return normalizedIp(request.socket?.remoteAddress) || 'unknown';
}

function safeEqualString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

// Byte-for-byte parity with miningActionWorker.walletEpoch in mining_actions.go.
export function walletEpoch({ account, profile, checkpoint, generation = '1', revision = 1 }) {
  return createHash('sha256')
    .update(`lotus-mining-wallet-epoch/v1\x00${account}\x00${profile}\x00${checkpoint}\x00${generation}\x00${revision}`)
    .digest('base64url');
}

// Byte-for-byte parity with walletLinkScope in wallet_link.go.
export function walletLinkScope({ profile, checkpoint, account, generation = '1', revision = 1, digest }) {
  if (!Buffer.isBuffer(digest) && !(digest instanceof Uint8Array)) {
    throw new TypeError('walletLinkScope requires a 32-byte digest.');
  }
  if (digest.length !== 32) {
    throw new RangeError('walletLinkScope requires a 32-byte digest.');
  }
  return createHmac('sha256', digest)
    .update(`lotus-wallet-link/v1\x00${account}\x00${profile}\x00${checkpoint}\x00${generation}\x00${revision}`)
    .digest('base64url');
}

export function deriveDirectMiningAccount(address) {
  const hex = createHash('sha256')
    .update(`lotus-vase-direct-mining-account/v1\x00${address}`)
    .digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

// Validate a Lotus native key-hash (type 1) address for the configured network HRP.
export function canonicalLotusAddress(input, expectedHrp) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed || /[^\x20-\x7e]/.test(trimmed)) return null;
  try {
    const decoded = decodeTyped(trimmed, expectedHrp);
    if (decoded.type !== 1) return null;
    return trimmed.toLowerCase();
  } catch (error) {
    if (error instanceof XpiAddrError) return null;
    throw error;
  }
}

// The session header a wallet receives from Start and returns with every later
// request. It carries what the gateway needs to address the worker again, under
// a MAC keyed from the worker secret, so any gateway replica can serve the
// session and none of them keeps a session table.
function sessionMac(runtime, sessionId, expires, address, scope) {
  const key = createHmac('sha256', Buffer.from(runtime.secret, 'base64url')).update('lotus-vase-mining-session/v1').digest();
  return createHmac('sha256', key).update(`${sessionId}\x00${expires}\x00${address}\x00${scope}`).digest('base64url');
}

export function issueMiningSession(runtime, { sessionId, address, scope }, currentTime) {
  const expires = currentTime + SESSION_TTL_MS;
  return `${expires}.${address}.${scope}.${sessionMac(runtime, sessionId, expires, address, scope)}`;
}

export function readMiningSession(runtime, sessionId, header, currentTime) {
  if (typeof header !== 'string' || header.length > 512) return null;
  const parts = header.split('.');
  if (parts.length !== 4) return null;
  const [expiresText, address, scope, mac] = parts;
  const expires = Number(expiresText);
  if (!/^[1-9][0-9]{0,15}$/.test(expiresText) || !safeEqualString(mac, sessionMac(runtime, sessionId, expires, address, scope))
      || expires <= currentTime) return null;
  return { address, scope };
}

export async function miningRuntime(env, { profileId = 'regtest', checkpoint = '', addressHrp = 'rxpi' } = {}) {
  const origin = env.VASE_MINING_WORKER_ORIGIN ?? '';
  const secret = env.VASE_MINING_WORKER_SECRET ?? '';
  if (!origin && !secret) return null;
  if (!origin || !secret) {
    throw new Error('Vase mining requires both VASE_MINING_WORKER_ORIGIN and VASE_MINING_WORKER_SECRET.');
  }
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    throw new Error('VASE_MINING_WORKER_ORIGIN must be a valid origin.');
  }
  const loopbackHttp = parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname);
  if (parsed.origin !== origin || parsed.username || parsed.password
      || (parsed.protocol !== 'https:' && !loopbackHttp)) {
    throw new Error('VASE_MINING_WORKER_ORIGIN must be an exact HTTPS origin or loopback HTTP origin.');
  }
  if (!validWorkerSecret(secret)) {
    throw new Error('VASE_MINING_WORKER_SECRET must be a 32-byte strict base64url secret.');
  }

  const caFile = env.VASE_MINING_TLS_CA ?? '';
  const certFile = env.VASE_MINING_TLS_CERT ?? '';
  const keyFile = env.VASE_MINING_TLS_KEY ?? '';
  let tls = null;
  if (caFile || certFile || keyFile) {
    if (parsed.protocol !== 'https:' || !isAbsolute(caFile) || !isAbsolute(certFile) || !isAbsolute(keyFile)) {
      throw new Error('Vase mining mTLS requires HTTPS and absolute paths for CA, certificate, and key.');
    }
    const [ca, cert, key] = await Promise.all([readFile(caFile), readFile(certFile), readFile(keyFile)]);
    tls = Object.freeze({ ca, cert, key });
  }

  return Object.freeze({
    workerUrl: new URL('/internal/mining/v1', parsed),
    secret,
    tls,
    profileId: env.VASE_MINING_PROFILE_ID || profileId,
    checkpoint,
    addressHrp,
  });
}

export function validateMiningPayload(parsed, { addressHrp, checkpoint }) {
  if (!isPlainObject(parsed) || typeof parsed.action !== 'string') {
    return { error: 'Enter a valid mining action.' };
  }
  const { action } = parsed;
  const upstreamFields = MINING_ACTION_FIELDS[action];
  if (!upstreamFields) {
    return { error: 'Enter a valid mining action.' };
  }

  const keys = Object.keys(parsed);
  if (action === 'review') {
    // Client sends { action: 'review', address } so the proxy can validate
    // the wallet address and pass it in the upstream envelope while keeping
    // input strictly { action: 'review' }.
    if (keys.length !== 2 || !Object.hasOwn(parsed, 'address')) {
      return { error: 'Review requires action and a valid Lotus receiving address.' };
    }
    const address = canonicalLotusAddress(parsed.address, addressHrp);
    if (!address) {
      return { error: `Enter a valid ${addressHrp}1… Lotus receiving address.` };
    }
    return { action, address, input: { action: 'review' } };
  }

  if (keys.length !== upstreamFields.length || !upstreamFields.every((field) => Object.hasOwn(parsed, field))) {
    return { error: 'Enter a valid mining action.' };
  }

  if (action === 'start') {
    const address = canonicalLotusAddress(parsed.address, addressHrp);
    if (!address) {
      return { error: `Enter a valid ${addressHrp}1… Lotus receiving address.` };
    }
    if (typeof parsed.checkpoint !== 'string' || !/^[0-9a-f]{64}$/.test(parsed.checkpoint)
        || (checkpoint && parsed.checkpoint !== checkpoint)) {
      return { error: 'Mining checkpoint does not match this server.' };
    }
    if (!isPlainObject(parsed.terms)) {
      return { error: 'Reviewed pool terms are required.' };
    }
    return {
      action,
      address,
      input: {
        action: 'start',
        address,
        checkpoint: parsed.checkpoint,
        terms: parsed.terms,
      },
    };
  }

  if (typeof parsed.sessionId !== 'string' || parsed.sessionId.length === 0 || parsed.sessionId.length > 128) {
    return { error: 'A valid mining session identifier is required.' };
  }

  if (action === 'submitminingshare') {
    if (typeof parsed.jobId !== 'string' || !/^[1-9][0-9]{0,20}$/.test(parsed.jobId)) {
      return { error: 'Invalid mining job identifier.' };
    }
    if (typeof parsed.nonce !== 'string' || !/^[0-9]{1,20}$/.test(parsed.nonce)) {
      return { error: 'Invalid mining share nonce.' };
    }
    return {
      action,
      sessionId: parsed.sessionId,
      input: {
        action: 'submitminingshare',
        sessionId: parsed.sessionId,
        jobId: parsed.jobId,
        nonce: parsed.nonce,
      },
    };
  }

  return {
    action,
    sessionId: parsed.sessionId,
    input: {
      action,
      sessionId: parsed.sessionId,
    },
  };
}

async function readBoundedBody(stream, limit) {
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > limit) {
      const error = new Error('Body exceeds limit.');
      error.code = 'BODY_TOO_LARGE';
      throw error;
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total);
}

function callUpstreamWorker(runtime, envelope, timeoutMs) {
  const payload = Buffer.from(JSON.stringify(envelope), 'utf8');
  const url = runtime.workerUrl;
  const isHttps = url.protocol === 'https:';
  const requestFn = isHttps ? httpsRequest : httpRequest;
  const options = {
    method: 'POST',
    headers: {
      authorization: `Bearer ${runtime.secret}`,
      'content-type': 'application/json',
      'content-length': String(payload.length),
    },
    agent: false,
    signal: AbortSignal.timeout(timeoutMs),
    ...(isHttps && {
      rejectUnauthorized: true,
      minVersion: 'TLSv1.2',
      servername: isIP(url.hostname) ? '' : url.hostname,
      checkServerIdentity: (_host, cert) => checkServerIdentity(url.hostname, cert),
      ...(runtime.tls && {
        ca: runtime.tls.ca,
        cert: runtime.tls.cert,
        key: runtime.tls.key,
      }),
    }),
  };

  return new Promise((resolve, reject) => {
    const req = requestFn(url, options, async (res) => {
      try {
        const raw = await readBoundedBody(res, MAX_MINING_REPLY_BYTES);
        if (!ALLOWED_UPSTREAM_STATUS.has(res.statusCode)) {
          reject(new Error(`Unexpected mining worker status ${res.statusCode}.`));
          return;
        }
        let parsed;
        try {
          parsed = JSON.parse(raw.toString('utf8'));
        } catch {
          reject(new Error('Invalid mining worker JSON response.'));
          return;
        }
        resolve({ status: res.statusCode, raw, parsed });
      } catch (error) {
        reject(error);
      }
    });
    req.once('error', reject);
    req.end(payload);
  });
}

export function createMiningProxyHandler(runtime, {
  origin = '',
  rateLimitWindowMs = DEFAULT_RATE_LIMIT_WINDOW_MS,
  rateLimitMaxRequests = DEFAULT_RATE_LIMIT_MAX_REQUESTS,
  upstreamTimeoutMs = DEFAULT_UPSTREAM_TIMEOUT_MS,
  now = Date.now,
} = {}) {
  const rateBuckets = new Map();

  function checkRateLimit(clientIp, currentTime) {
    const cutoff = currentTime - rateLimitWindowMs;
    let bucket = rateBuckets.get(clientIp);
    if (bucket) {
      bucket = bucket.filter((ts) => ts > cutoff);
    } else {
      if (rateBuckets.size >= MAX_RATE_BUCKETS) {
        for (const [key, timestamps] of rateBuckets) {
          const fresh = timestamps.filter((ts) => ts > cutoff);
          if (fresh.length) rateBuckets.set(key, fresh);
          else rateBuckets.delete(key);
        }
        if (rateBuckets.size >= MAX_RATE_BUCKETS) {
          rateBuckets.delete(rateBuckets.keys().next().value);
        }
      }
      bucket = [];
    }
    if (bucket.length >= rateLimitMaxRequests) {
      rateBuckets.set(clientIp, bucket);
      const retryAfter = Math.max(1, Math.ceil((bucket[0] + rateLimitWindowMs - currentTime) / 1000));
      return { allowed: false, retryAfter };
    }
    bucket.push(currentTime);
    rateBuckets.set(clientIp, bucket);
    return { allowed: true, retryAfter: 0 };
  }

  return async function handleMiningRequest(request, response) {
    const rawUrl = String(request.url ?? '');
    const pathname = rawUrl.split('?', 1)[0];

    if (pathname === '/mining/status') {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.setHeader('allow', 'GET, HEAD');
        sendJson(response, 405, { error: 'Mining status requires GET.' });
        return true;
      }
      const body = JSON.stringify({ configured: Boolean(runtime) });
      response.writeHead(200, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
        'content-length': Buffer.byteLength(body),
      });
      response.end(request.method === 'GET' ? body : undefined);
      return true;
    }

    if (pathname !== '/mining/pool') return false;

    if (request.method !== 'POST') {
      response.setHeader('allow', 'POST');
      sendJson(response, 405, { error: 'Mining pool requires POST.' });
      return true;
    }

    if (rawUrl.includes('?')) {
      sendJson(response, 400, { error: 'Enter a valid mining action.' });
      return true;
    }

    const reqOrigin = request.headers.origin;
    const fetchSite = request.headers['sec-fetch-site'];
    if (fetchSite !== undefined && fetchSite !== 'same-origin') {
      sendJson(response, 403, { error: 'Invalid mining request origin.' });
      return true;
    }
    if (reqOrigin !== undefined && origin && reqOrigin !== origin) {
      sendJson(response, 403, { error: 'Invalid mining request origin.' });
      return true;
    }
    if (origin && reqOrigin === undefined && fetchSite !== 'same-origin') {
      sendJson(response, 403, { error: 'Invalid mining request origin.' });
      return true;
    }

    if (!runtime) {
      sendJson(response, 503, { error: 'Mining is not configured on this server.' });
      return true;
    }

    const currentTime = now();
    const clientIp = resolveClientIp(request);
    const rate = checkRateLimit(clientIp, currentTime);
    if (!rate.allowed) {
      sendJson(
        response,
        429,
        { error: 'Too many mining requests. Try again shortly.' },
        { 'retry-after': String(rate.retryAfter) },
      );
      return true;
    }

    const contentType = request.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
    if (contentType !== 'application/json') {
      sendJson(response, 400, { error: 'Mining requests require application/json.' });
      return true;
    }

    const contentLength = request.headers['content-length'];
    if (contentLength !== undefined) {
      if (!/^\d+$/.test(String(contentLength))) {
        sendJson(response, 400, { error: 'Invalid Content-Length header.' });
        return true;
      }
      if (Number(contentLength) > MAX_MINING_BODY_BYTES) {
        sendJson(response, 413, { error: 'Mining request body exceeds the size limit.' });
        return true;
      }
    }

    let rawBody;
    try {
      rawBody = await readBoundedBody(request, MAX_MINING_BODY_BYTES);
    } catch (error) {
      if (error?.code === 'BODY_TOO_LARGE') {
        sendJson(response, 413, { error: 'Mining request body exceeds the size limit.' });
        return true;
      }
      sendJson(response, 400, { error: 'Could not read mining request body.' });
      return true;
    }

    let parsed;
    try {
      parsed = JSON.parse(rawBody.toString('utf8'));
    } catch {
      sendJson(response, 400, { error: 'Invalid JSON in mining request.' });
      return true;
    }

    const validated = validateMiningPayload(parsed, runtime);
    if (validated.error) {
      sendJson(response, 400, { error: validated.error });
      return true;
    }

    const { action, input } = validated;
    let account;
    let scope;
    let epoch;
    let address;

    if (action === 'review') {
      address = validated.address;
      account = deriveDirectMiningAccount(address);
      const reviewDigest = createHmac('sha256', Buffer.from(runtime.secret, 'base64url'))
        .update(`lotus-vase-direct-review/v1\x00${clientIp}\x00${address}`)
        .digest();
      epoch = walletEpoch({ account, profile: runtime.profileId, checkpoint: runtime.checkpoint, generation: '1', revision: 1 });
      scope = walletLinkScope({ profile: runtime.profileId, checkpoint: runtime.checkpoint, account, generation: '1', revision: 1, digest: reviewDigest });
    } else if (action === 'start') {
      address = validated.address;
      account = deriveDirectMiningAccount(address);
      const sessionDigest = randomBytes(32);
      epoch = walletEpoch({ account, profile: runtime.profileId, checkpoint: runtime.checkpoint, generation: '1', revision: 1 });
      scope = walletLinkScope({ profile: runtime.profileId, checkpoint: runtime.checkpoint, account, generation: '1', revision: 1, digest: sessionDigest });
    } else {
      const session = readMiningSession(runtime, validated.sessionId, request.headers[MINING_SCOPE_HEADER], currentTime);
      if (!session) {
        sendJson(response, 409, {
          code: 'mining-scope-changed',
          error: 'Mining session expired or belongs to another client. Start mining again.',
        });
        return true;
      }
      ({ address, scope } = session);
      account = deriveDirectMiningAccount(address);
      epoch = walletEpoch({ account, profile: runtime.profileId, checkpoint: runtime.checkpoint, generation: '1', revision: 1 });
    }

    const envelope = {
      account,
      scope,
      profile: runtime.profileId,
      checkpoint: runtime.checkpoint,
      address,
      epoch,
      input,
    };

    let upstream;
    try {
      upstream = await callUpstreamWorker(runtime, envelope, upstreamTimeoutMs);
    } catch {
      sendJson(response, 503, { error: 'The mining worker is temporarily unavailable.' });
      return true;
    }

    const extraHeaders = {};
    if (action === 'start' && upstream.status === 200
        && typeof upstream.parsed?.sessionId === 'string'
        && upstream.parsed.sessionId.length > 0 && upstream.parsed.sessionId.length <= 128) {
      extraHeaders[MINING_SCOPE_HEADER] = issueMiningSession(runtime, { sessionId: upstream.parsed.sessionId, address, scope }, currentTime);
    }

    response.writeHead(upstream.status, {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      ...extraHeaders,
    });
    response.end(upstream.raw);
    return true;
  };
}
