import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { handleVaseEdgeRequest, isApiPassthroughPath, isSpaEntryPath } from './_worker.js';
import { handleVaseAuthEdgeRequest } from './auth-worker.js';

test('redirects legacy /live.html to / with 301 preserving query string', async () => {
  const req = new Request('https://wallet.lotus.net/live.html?pair=1');
  const res = await handleVaseEdgeRequest(req, { ASSETS: { fetch: async () => new Response('nope') } });
  assert.equal(res.status, 301);
  assert.equal(res.headers.get('location'), 'https://wallet.lotus.net/?pair=1');
});

test('classifies API and Chronik passthrough routes accurately', () => {
  for (const p of ['/node-profile', '/readyz', '/chronik', '/chronik/ws', '/chronik/v2/status', '/api/v1/oracle/rates', '/api/auth/sign-in/email', '/api/member']) {
    assert.equal(isApiPassthroughPath(p), true, `expected passthrough for ${p}`);
  }
  for (const p of ['/', '/index.html', '/assets/app.js', '/sw.js', '/send', '/auth', '/pair', '/claim/abc12345']) {
    assert.equal(isApiPassthroughPath(p), false, `expected static for ${p}`);
  }
});

test('serves Universal Link SPA routes from index.html with no-cache', async () => {
  const fetched = [];
  const env = {
    ASSETS: {
      fetch: async (r) => {
        fetched.push(new URL(r.url).pathname);
        return new Response('<!doctype html><html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
      },
    },
  };
  for (const path of ['/send?to=txpi1abc', '/auth?v=1', '/pair?session=abc', '/claim', '/claim/gift_123456']) {
    assert.equal(isSpaEntryPath(path.split('?')[0]), true);
    const res = await handleVaseEdgeRequest(new Request(`https://wallet.lotus.net${path}`), env);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-cache');
  }
  assert.deepEqual(fetched, ['/index.html', '/index.html', '/index.html', '/index.html', '/index.html']);
});

test('serves only canonical connect entries as the private wallet SPA', async () => {
  const routes = JSON.parse(await readFile(new URL('./_routes.json', import.meta.url)));
  const fetched = [];
  const env = {
    ASSETS: {
      fetch: async (request) => {
        const url = new URL(request.url);
        fetched.push(url.pathname + url.search);
        return new Response(url.pathname === '/index.html' ? 'wallet' : 'diagnostic');
      },
    },
  };
  for (const path of ['/connect', '/connect/']) {
    assert.ok(routes.include.includes(path));
    const response = await handleVaseEdgeRequest(new Request(`https://wallet.lotus.net${path}?v=1`), env);
    assert.equal(await response.text(), 'wallet');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(response.headers.get('x-robots-tag'), 'noindex');
  }
  assert.equal(isSpaEntryPath('/connect.html'), false);
  const diagnostic = await handleVaseEdgeRequest(new Request('https://wallet.lotus.net/connect.html'), env);
  assert.equal(await diagnostic.text(), 'diagnostic');
  assert.deepEqual(fetched, ['/index.html', '/index.html', '/connect.html']);
});

test('proxies /api/* and /chronik/* to VASE_API_ORIGIN preserving method, path, query, and cookies', async () => {
  const originalFetch = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (req) => {
    captured = req;
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Set-Cookie': 'sid=abc; HttpOnly; Secure' },
    });
  };
  try {
    const req = new Request('https://wallet.lotus.net/api/v1/oracle/rates?fiat=USD', {
      method: 'GET',
      headers: { Cookie: 'lotus_sess=xyz' },
    });
    const res = await handleVaseEdgeRequest(req, {
      VASE_API_ORIGIN: 'https://wallet-origin.lotus.net',
      ASSETS: { fetch: async () => new Response('unexpected', { status: 500 }) },
    });
    assert.equal(res.status, 200);
    assert.equal(captured.url, 'https://wallet-origin.lotus.net/api/v1/oracle/rates?fiat=USD');
    assert.equal(captured.headers.get('cookie'), 'lotus_sess=xyz');
    assert.equal(captured.headers.get('x-forwarded-host'), 'wallet.lotus.net');
    assert.equal(res.headers.get('set-cookie'), 'sid=abc; HttpOnly; Secure');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('routes /api/auth/* and /api/v1/backups* directly to CITIZENS_ORIGIN when CITIZENS_EDGE_SECRET is set', async () => {
  const originalFetch = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (req) => {
    captured = req;
    return new Response(JSON.stringify({ status: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  try {
    const req = new Request('https://wallet.lotus.net/api/auth/start-enrollment', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://wallet.lotus.net',
        'CF-Connecting-IP': '203.0.113.42',
      },
      body: JSON.stringify({ email: 'test@example.com' }),
    });
    const res = await handleVaseEdgeRequest(req, {
      VASE_API_ORIGIN: 'https://wallet-origin.lotus.net',
      CITIZENS_ORIGIN: 'https://citizens-origin.lotus.net',
      CITIZENS_EDGE_SECRET: 'A'.repeat(43),
      ASSETS: { fetch: async () => new Response('unexpected', { status: 500 }) },
    });
    assert.equal(res.status, 200);
    assert.equal(captured.url, 'https://citizens-origin.lotus.net/api/auth/start-enrollment');
    assert.equal(captured.headers.get('x-lotus-citizens-edge'), 'A'.repeat(43));
    assert.equal(captured.headers.get('x-lotus-client-ip'), '203.0.113.42');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('auth-worker fails closed with 503 when CITIZENS_EDGE_SECRET is missing or invalid', async () => {
  const req = new Request('https://wallet.lotus.net/api/auth/start-enrollment', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.42' },
    body: JSON.stringify({ email: 'test@example.com' }),
  });
  const res = await handleVaseAuthEdgeRequest(req, { CITIZENS_ORIGIN: 'https://citizens-origin.lotus.net' });
  assert.equal(res.status, 503);
});

test('auth-worker forwards directly to CITIZENS_ORIGIN and overwrites any spoofed edge/ip headers', async () => {
  const originalFetch = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (req) => {
    captured = req;
    return new Response(JSON.stringify({ status: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  try {
    const secret = 'B'.repeat(43);
    const req = new Request('https://wallet.lotus.net/api/auth/start-enrollment', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://wallet.lotus.net',
        'CF-Connecting-IP': '198.51.100.7',
        'X-Lotus-Client-Ip': '1.2.3.4',
        'X-Lotus-Citizens-Edge': 'forged',
      },
      body: JSON.stringify({ email: 'test@example.com' }),
    });
    const res = await handleVaseAuthEdgeRequest(req, {
      CITIZENS_ORIGIN: 'https://citizens-origin.lotus.net',
      CITIZENS_EDGE_SECRET: secret,
    });
    assert.equal(res.status, 200);
    assert.equal(captured.url, 'https://citizens-origin.lotus.net/api/auth/start-enrollment');
    assert.equal(captured.headers.get('origin'), 'https://wallet.lotus.net');
    assert.equal(captured.headers.get('x-lotus-citizens-edge'), secret);
    assert.equal(captured.headers.get('x-lotus-client-ip'), '198.51.100.7');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
