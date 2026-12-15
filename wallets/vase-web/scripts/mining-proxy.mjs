import { timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isAbsolute } from 'node:path';
import { decodeTyped, XpiAddrError } from '../../node-pwa/src/lib/xpiaddr.js';
import { normalizedIp, trustedVisitor } from './shared-account-proxy.mjs';

const POOL_METHODS = new Map([
  ['/pool/stats', 'GET'],
  ['/pool/jobs', 'GET'],
  ['/pool/submit', 'POST'],
]);
const MAX_REQUEST_TARGET_BYTES = 256;
export const MAX_MINING_REPLY_BYTES = 256 * 1024;
const DEFAULT_UPSTREAM_TIMEOUT_MS = 4_000;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 240;
const MAX_RATE_BUCKETS = 50_000;
const MAX_UINT64 = (1n << 64n) - 1n;
const UPSTREAM_STATUS_CODES = new Set([200, 400, 409, 429, 503]);

function sendJson(response, status, data, extraHeaders = {}) {
  response.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  response.end(JSON.stringify(data));
}

function isLoopbackHost(hostname) {
  return hostname === '127.0.0.1' || hostname === '[::1]' || hostname === 'localhost';
}

export async function miningRuntime(env, { addressHrp = 'rxpi' } = {}) {
  const origin = env.VASE_MINING_ORIGIN ?? '';
  if (!origin) return null;
  let url;
  try {
    url = new URL(origin);
  } catch {
    throw new Error('VASE_MINING_ORIGIN must be a valid origin.');
  }
  const https = url.protocol === 'https:';
  const loopbackHttp = url.protocol === 'http:' && isLoopbackHost(url.hostname);
  if (url.origin !== origin || url.username || url.password || (!https && !loopbackHttp)) {
    throw new Error('VASE_MINING_ORIGIN must be an exact HTTPS origin or loopback HTTP origin.');
  }

  const token = env.VASE_MINING_EDGE_TOKEN ?? '';
  if (token && !/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid Vase mining edge credential.');
  const edgeToken = token ? Buffer.from(token, 'hex') : null;
  const tlsFiles = [env.VASE_MINING_TLS_CA, env.VASE_MINING_TLS_CERT, env.VASE_MINING_TLS_KEY];
  if (!https && tlsFiles.some(Boolean)) throw new Error('Vase pool mTLS requires HTTPS.');
  if (!https) return { origin, addressHrp };
  if (!tlsFiles.every(file => file && isAbsolute(file))) {
    throw new Error('Vase pool mTLS requires absolute paths for CA, certificate, and key.');
  }
  const [ca, cert, key] = await Promise.all(tlsFiles.map(file => readFile(file)));
  return { origin, addressHrp, edgeToken, tls: { ca, cert, key } };
}

function validWorker(worker, addressHrp) {
  const match = /^([a-z0-9]{65,66})\.[A-Za-z0-9_-]{1,32}$/.exec(worker);
  if (!match) return false;
  try {
    return decodeTyped(match[1], addressHrp).type === 1;
  } catch (error) {
    if (error instanceof XpiAddrError) return false;
    throw error;
  }
}

function poolTarget(path, query, addressHrp) {
  if (query === undefined) return path === '/pool/stats' ? path : null;
  const fields = query.split('&');
  if (path !== '/pool/submit') {
    const match = /^worker=([^&]+)$/.exec(query);
    return match && validWorker(match[1], addressHrp) ? `${path}?worker=${match[1]}` : null;
  }
  if (fields.length !== 3) return null;
  const params = new Map();
  for (const field of fields) {
    const match = /^(worker|job_id|nonce)=([A-Za-z0-9_.-]+)$/.exec(field);
    if (!match || params.has(match[1])) return null;
    params.set(match[1], match[2]);
  }
  const worker = params.get('worker');
  const jobId = params.get('job_id');
  const nonce = params.get('nonce');
  if (!validWorker(worker, addressHrp) || !/^[1-9][0-9]{0,19}$/.test(jobId)
      || !/^(0|[1-9][0-9]{0,19})$/.test(nonce) || BigInt(jobId) > MAX_UINT64 || BigInt(nonce) > MAX_UINT64) return null;
  return `${path}?worker=${worker}&job_id=${jobId}&nonce=${nonce}`;
}

function sameOriginRequest(headers, origin) {
  const fetchSite = headers['sec-fetch-site'];
  if (fetchSite !== undefined && fetchSite !== 'same-origin') return false;
  if (headers.origin !== undefined && headers.origin !== origin) return false;
  return !origin || headers.origin === origin || fetchSite === 'same-origin';
}

async function readPoolReply(reply) {
  const status = reply.statusCode;
  const retryAfter = reply.headers['retry-after'];
  const headers = typeof retryAfter === 'string' && /^[0-9]{1,3}$/.test(retryAfter)
    ? { 'retry-after': retryAfter } : {};
  const mime = reply.headers['content-type']?.split(';')[0]?.trim();
  // NGINX can reject a rate-limited request before it reaches the JSON API.
  if (status === 429 && mime !== 'application/json') {
    reply.destroy();
    return { status, headers };
  }
  // Native disabled/unavailable replies can omit the JSON content type.
  if (!UPSTREAM_STATUS_CODES.has(status) || (status !== 503 && mime !== 'application/json')) {
    throw new Error('Unexpected mining pool response.');
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of reply) {
    size += chunk.length;
    if (size > MAX_MINING_REPLY_BYTES) throw new Error('Mining pool response exceeds the size limit.');
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks);
  const parsed = JSON.parse(body.toString('utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Unexpected mining pool JSON.');
  }
  // Keep the original JSON bytes so 64-bit amounts and IDs keep their precision.
  return { status, body, headers };
}

function requestPool(runtime, method, target, timeoutMs) {
  const url = new URL(target, runtime.origin);
  const request = runtime.tls ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const upstream = request(url, {
      method,
      headers: { accept: 'application/json' },
      agent: false,
      signal: AbortSignal.timeout(timeoutMs),
      ...(runtime.tls && {
        rejectUnauthorized: true,
        minVersion: 'TLSv1.2',
        ...runtime.tls,
      }),
    }, (reply) => {
      readPoolReply(reply).then(resolve, error => {
        reply.destroy();
        reject(error);
      });
    });
    upstream.on('error', reject);
    upstream.end();
  });
}

function attestedVisitor(request, token) {
  const proof = request.headers['x-vase-mining-edge-token'];
  if (!token || typeof proof !== 'string' || !/^[a-f0-9]{64}$/.test(proof)
      || !timingSafeEqual(Buffer.from(proof, 'hex'), token)) return '';
  return normalizedIp(request.headers['x-vase-mining-visitor']);
}

export function createMiningProxyHandler(runtime, {
  origin = '',
  upstreamTimeoutMs = DEFAULT_UPSTREAM_TIMEOUT_MS,
  rateLimitWindowMs = RATE_LIMIT_WINDOW_MS,
  rateLimitMaxRequests = RATE_LIMIT_MAX_REQUESTS,
  visitor,
  now = Date.now,
} = {}) {
  const rateBuckets = new Map();

  function checkRateLimit(request) {
    // The existing gateway callback authenticates the path into GKE. Only the
    // edge credential lets a proxied client use the visitor address in its quota.
    const peer = visitor?.(request);
    const client = (peer && attestedVisitor(request, runtime.edgeToken)) || peer || trustedVisitor(request, 'local') || 'unknown';
    const time = now();
    const cutoff = time - rateLimitWindowMs;
    const retryAfter = first => Math.max(1, Math.ceil((first - cutoff) / 1000));
    const prior = rateBuckets.get(client);
    if (!prior && rateBuckets.size >= MAX_RATE_BUCKETS) {
      // Ordered by the most recent admitted request. The first entry
      // expires first, so never evict a visitor with a live budget.
      const [oldest, timestamps] = rateBuckets.entries().next().value;
      if (timestamps.at(-1) > cutoff) return retryAfter(timestamps.at(-1));
      rateBuckets.delete(oldest);
    }
    const recent = prior?.filter(timestamp => timestamp > cutoff) ?? [];
    if (recent.length >= rateLimitMaxRequests) return retryAfter(recent[0]);
    recent.push(time);
    rateBuckets.delete(client);
    rateBuckets.set(client, recent);
    return 0;
  }

  return async function handleMiningRequest(request, response) {
    const target = String(request.url ?? '');
    if (target === '/mining/status') {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        sendJson(response, 405, { error: 'Mining status requires GET.' }, { allow: 'GET, HEAD' });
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

    const queryAt = target.indexOf('?');
    const path = queryAt < 0 ? target : target.slice(0, queryAt);
    const method = POOL_METHODS.get(path);
    if (!method) return false;
    if (request.method !== method) {
      sendJson(response, 405, { error: 'Invalid mining request method.' }, { allow: method });
    } else if (!sameOriginRequest(request.headers, origin)) {
      sendJson(response, 403, { error: 'Invalid mining request origin.' });
    } else if (!runtime) {
      sendJson(response, 503, { error: 'Mining is not configured on this server.' });
    } else {
      // Count an admitted visitor's attempt before validating its payload,
      // including requests with missing or malformed pool arguments.
      const retryAfter = checkRateLimit(request);
      if (retryAfter) {
        sendJson(response, 429, { error: 'Too many mining requests. Try again shortly.' }, { 'retry-after': String(retryAfter) });
        return true;
      }
      if (Buffer.byteLength(target) > MAX_REQUEST_TARGET_BYTES
          || request.headers['transfer-encoding'] !== undefined
          || (request.headers['content-length'] !== undefined && request.headers['content-length'] !== '0')) {
        sendJson(response, 400, { error: 'Invalid mining request.' });
        return true;
      }
      const upstreamTarget = poolTarget(path, queryAt < 0 ? undefined : target.slice(queryAt + 1), runtime.addressHrp);
      if (!upstreamTarget) {
        sendJson(response, 400, { error: 'Invalid mining request.' });
        return true;
      }
      try {
        const { status, body, headers } = await requestPool(runtime, method, upstreamTarget, upstreamTimeoutMs);
        if (body) {
          response.writeHead(status, {
            ...headers,
            'content-type': 'application/json',
            'cache-control': 'no-store',
          });
          response.end(body);
        } else {
          sendJson(response, status, { error: 'Too many mining requests. Try again shortly.' }, headers);
        }
      } catch {
        sendJson(response, 503, { error: 'The mining pool is temporarily unavailable.' });
      }
    }
    return true;
  };
}
