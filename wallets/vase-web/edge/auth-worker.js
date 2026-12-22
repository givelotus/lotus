// Standalone Cloudflare Worker for wallet.lotus.net account & backup routes.
//
// Attached directly to:
//   - wallet.lotus.net/api/auth/*
//   - wallet.lotus.net/api/v1/backups
//   - wallet.lotus.net/api/v1/backups/*
//   - wallet.lotus.net/api/v1/backup-profiles
//
// Forwards matching requests directly to CITIZENS_ORIGIN (https://citizens-origin.lotus.net)
// with the authenticated edge secret and Cloudflare-observed client IP, matching
// lotus.net's member-edge pattern with no intermediate proxy hop.

import { isDirectCitizensAccountPath, resolveCitizensOrigin } from './_worker.js';

const EDGE_SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function jsonError(status, error) {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export async function handleVaseAuthEdgeRequest(request, env = {}) {
  const url = new URL(request.url);
  if (!isDirectCitizensAccountPath(url.pathname)) {
    return fetch(request);
  }

  const citizensOrigin = resolveCitizensOrigin(env);
  const edgeSecret = String(env?.CITIZENS_EDGE_SECRET ?? '').trim();
  if (!citizensOrigin || !EDGE_SECRET_PATTERN.test(edgeSecret)) {
    return jsonError(503, 'The account service is temporarily unavailable.');
  }

  const clientIp = String(request.headers.get('cf-connecting-ip') ?? '').trim();
  if (!clientIp) {
    return jsonError(503, 'The account service is temporarily unavailable.');
  }

  const upstreamUrl = new URL(url.pathname + url.search, citizensOrigin);
  const headers = new Headers(request.headers);
  headers.delete('host');
  headers.delete('x-lotus-citizens-edge');
  headers.delete('x-lotus-client-ip');
  headers.set('X-Lotus-Citizens-Edge', edgeSecret);
  headers.set('X-Lotus-Client-Ip', clientIp);
  headers.set('X-Forwarded-Host', url.host);
  headers.set('X-Forwarded-Proto', url.protocol.replace(/:$/, ''));

  const init = {
    method: request.method,
    headers,
    redirect: 'manual',
  };
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    init.body = request.body;
    init.duplex = 'half';
  }

  try {
    return await fetch(new Request(upstreamUrl.toString(), init));
  } catch {
    return jsonError(502, 'The account service is temporarily unavailable.');
  }
}

export default {
  async fetch(request, env) {
    return handleVaseAuthEdgeRequest(request, env);
  },
};
