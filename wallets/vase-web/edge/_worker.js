// Cloudflare Pages Advanced Mode Worker for Vase Web (wallet.lotus.net).
//
// Serves the static Vite PWA shell from Cloudflare Pages ASSETS (including
// Universal Link SPA routes /send, /auth, /pair, /claim, /claim/:id and a 301
// from legacy /live.html -> /) while passing dynamic node, Chronik (HTTP + WS),
// and Citizens/account API traffic straight through to VASE_API_ORIGIN (GKE).

const DEFAULT_API_ORIGIN = 'https://wallet-origin.lotus.net';
const CLAIM_PATH_RE = /^\/claim\/[A-Za-z0-9_-]{6,32}$/;

const SPA_ENTRY_PATHS = new Set(['/send', '/auth', '/pair', '/claim']);

export function isApiPassthroughPath(pathname) {
  return (
    pathname === '/node-profile' ||
    pathname === '/readyz' ||
    pathname === '/chronik' ||
    pathname.startsWith('/chronik/') ||
    pathname === '/api' ||
    pathname.startsWith('/api/')
  );
}

export function isSpaEntryPath(pathname) {
  return SPA_ENTRY_PATHS.has(pathname) || CLAIM_PATH_RE.test(pathname);
}

export function resolveApiOrigin(env) {
  const raw = String(env?.VASE_API_ORIGIN ?? DEFAULT_API_ORIGIN).trim().replace(/\/+$/, '');
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return u.origin;
  } catch {
    return null;
  }
}

function withNoCache(response) {
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'no-cache');
  headers.set('X-Content-Type-Options', 'nosniff');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function proxyToOrigin(request, url, env) {
  const origin = resolveApiOrigin(env);
  if (!origin) {
    return new Response(JSON.stringify({ error: 'VASE_API_ORIGIN misconfigured' }), {
      status: 502,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }

  const upstreamUrl = new URL(url.pathname + url.search, origin);
  const headers = new Headers(request.headers);
  headers.set('X-Forwarded-Host', url.host);
  headers.set('X-Forwarded-Proto', url.protocol.replace(/:$/, ''));
  headers.delete('host');

  const init = {
    method: request.method,
    headers,
    redirect: 'manual',
  };
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    init.body = request.body;
  }

  const upstreamReq = new Request(upstreamUrl.toString(), init);
  return fetch(upstreamReq);
}

export async function handleVaseEdgeRequest(request, env) {
  const url = new URL(request.url);
  const { pathname, search } = url;

  // 1. Permanently redirect legacy /live.html -> / (browsers preserve #fragment client-side)
  if (pathname === '/live.html') {
    return Response.redirect(`${url.origin}/${search}`, 301);
  }

  // 2. Pass through dynamic API, Chronik (HTTP & WebSocket), and health routes to GKE origin
  if (isApiPassthroughPath(pathname)) {
    return proxyToOrigin(request, url, env);
  }

  // 3. Universal Link / SPA entry routes serve index.html with no-cache
  if ((request.method === 'GET' || request.method === 'HEAD') && isSpaEntryPath(pathname)) {
    const indexReq = new Request(new URL('/index.html', url.origin).toString(), request);
    const res = await env.ASSETS.fetch(indexReq);
    return withNoCache(res);
  }

  // 4. Default: serve static asset from Cloudflare Pages ASSETS
  return env.ASSETS.fetch(request);
}

export default {
  async fetch(request, env) {
    return handleVaseEdgeRequest(request, env);
  },
};
