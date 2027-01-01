import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import {
  CLAIM_ENTRY_PATTERN,
  DOWNLOAD_FILENAME_PATTERN,
  createLiveGateway,
  extensionCorsHeaders,
  handleDownloadRequest,
  handleMissingWalletAssetRequest,
  handleSpaEntryRequest,
  handleWalletEntryRequest,
  handleWellKnownRequest,
  isDesktopAppOrigin,
  isEnteringWalletNavigation,
  isSpaEntrypoint,
  isStandaloneClientOrigin,
  parseDownloadFilename,
} from '../scripts/live-server.mjs';

function createMockResponse() {
  const headers = new Map();
  let statusCode = null;
  let body;
  return {
    setHeader(name, value) {
      headers.set(name.toLowerCase(), value);
    },
    writeHead(status, extra = {}) {
      statusCode = status;
      for (const [k, v] of Object.entries(extra)) {
        headers.set(k.toLowerCase(), v);
      }
    },
    end(payload) {
      body = payload;
    },
    get statusCode() { return statusCode; },
    get headers() { return Object.fromEntries(headers); },
    get body() { return body; },
  };
}

test('parseDownloadFilename enforces strict allowlist and rejects traversal', () => {
  assert.equal(parseDownloadFilename('/downloads/vase-chromium.zip'), 'vase-chromium.zip');
  assert.equal(parseDownloadFilename('/downloads/vase-firefox.zip?v=1'), 'vase-firefox.zip');
  assert.equal(parseDownloadFilename('/downloads/vase-safari.zip'), 'vase-safari.zip');

  const rejected = [
    '/downloads/',
    '/downloads/other.zip',
    '/downloads/vase-edge.zip',
    '/downloads/../live.html',
    '/downloads/..%2flive.html',
    '/downloads/sub/vase-chromium.zip',
    '/downloads/vase-chromium.zip/..',
    '/downloads/\\vase-chromium.zip',
    '/downloads/vase-chromium.zip.bak',
    '/downloads/sw.js',
    '/live.html',
  ];
  for (const url of rejected) {
    assert.equal(parseDownloadFilename(url), null, `expected ${url} to be rejected`);
  }
  assert.equal(DOWNLOAD_FILENAME_PATTERN.test('vase-chromium.zip'), true);
  assert.equal(DOWNLOAD_FILENAME_PATTERN.test('../vase-chromium.zip'), false);
});

test('handleDownloadRequest serves allowlisted ZIPs with security headers and rejects bad paths/methods', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vase-downloads-'));
  try {
    await mkdir(join(dir, 'downloads'), { recursive: true });
    const fakeZip = Buffer.from('PK\x03\x04test-zip-bytes');
    await writeFile(join(dir, 'downloads', 'vase-chromium.zip'), fakeZip);
    await writeFile(join(dir, 'secret.txt'), 'do-not-serve');

    // Non-download path passes through
    const passRes = createMockResponse();
    assert.equal(await handleDownloadRequest({ method: 'GET', url: '/live.html' }, passRes, dir), false);
    assert.equal(passRes.statusCode, null);

    // Valid GET download
    const okRes = createMockResponse();
    assert.equal(await handleDownloadRequest({ method: 'GET', url: '/downloads/vase-chromium.zip' }, okRes, dir), true);
    assert.equal(okRes.statusCode, 200);
    assert.equal(okRes.headers['content-type'], 'application/zip');
    assert.equal(okRes.headers['content-disposition'], 'attachment; filename="vase-chromium.zip"');
    assert.equal(okRes.headers['x-content-type-options'], 'nosniff');
    assert.equal(okRes.headers['cache-control'], 'no-cache');
    assert.equal(okRes.headers['content-length'], fakeZip.length);
    assert.deepEqual(okRes.body, fakeZip);

    // Valid HEAD download
    const headRes = createMockResponse();
    assert.equal(await handleDownloadRequest({ method: 'HEAD', url: '/downloads/vase-chromium.zip' }, headRes, dir), true);
    assert.equal(headRes.statusCode, 200);
    assert.equal(headRes.body, undefined);

    // Disallowed method
    const postRes = createMockResponse();
    assert.equal(await handleDownloadRequest({ method: 'POST', url: '/downloads/vase-chromium.zip' }, postRes, dir), true);
    assert.equal(postRes.statusCode, 405);
    assert.equal(postRes.headers.allow, 'GET, HEAD');

    // Path traversal returns 404 and does not fall through
    const traversalRes = createMockResponse();
    assert.equal(await handleDownloadRequest({ method: 'GET', url: '/downloads/../secret.txt' }, traversalRes, dir), true);
    assert.equal(traversalRes.statusCode, 404);

    // Missing allowlisted file returns 404
    const missingRes = createMockResponse();
    assert.equal(await handleDownloadRequest({ method: 'GET', url: '/downloads/vase-safari.zip' }, missingRes, dir), true);
    assert.equal(missingRes.statusCode, 404);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('handleWalletEntryRequest serves index.html with 200 OK for / and /live.html without redirecting', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vase-entry-'));
  try {
    const html = Buffer.from('<!doctype html><title>Vase · Lotus Wallet</title>');
    await writeFile(join(dir, 'index.html'), html);

    for (const url of ['/', '/live.html']) {
      const getRes = createMockResponse();
      assert.equal(await handleWalletEntryRequest({ method: 'GET', url }, getRes, dir), true);
      assert.equal(getRes.statusCode, 200);
      assert.equal(getRes.headers['content-type'], 'text/html; charset=utf-8');
      assert.equal(getRes.headers['content-length'], html.length);
      assert.equal(getRes.headers['cache-control'], 'no-store');
      assert.deepEqual(getRes.body, html);

      const headRes = createMockResponse();
      assert.equal(await handleWalletEntryRequest({ method: 'HEAD', url }, headRes, dir), true);
      assert.equal(headRes.statusCode, 200);
      assert.equal(headRes.headers['cache-control'], 'no-store');
      assert.equal(headRes.body, undefined);
    }

    const postRes = createMockResponse();
    assert.equal(await handleWalletEntryRequest({ method: 'POST', url: '/' }, postRes, dir), false);
    const otherRes = createMockResponse();
    assert.equal(await handleWalletEntryRequest({ method: 'GET', url: '/other' }, otherRes, dir), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('missing build assets return an uncacheable 404', () => {
  for (const method of ['GET', 'HEAD']) {
    const response = createMockResponse();
    handleMissingWalletAssetRequest({ method, url: '/assets/live-main-missing.js' }, response, () => assert.fail());
    assert.equal(response.statusCode, 404);
    assert.equal(response.headers['cache-control'], 'no-store');
  }
  let continued = false;
  handleMissingWalletAssetRequest({ method: 'GET', url: '/other' }, createMockResponse(), () => { continued = true; });
  assert.equal(continued, true);
});

test('isSpaEntrypoint and isEnteringWalletNavigation allow /connect and other wallet entries', () => {
  const valid = [
    '/send',
    '/send?to=xpi1test&amount=10',
    '/auth',
    '/auth?challenge=abc',
    '/connect',
    '/connect/?v=1',
    '/pair',
    '/pair?session=123',
    '/claim',
    '/claim/abc123',
    '/claim/AbC_09-xyz123?ref=xpi',
  ];
  for (const url of valid) {
    assert.equal(isSpaEntrypoint(url), true, `expected ${url} to be a valid SPA entrypoint`);
    assert.equal(
      isEnteringWalletNavigation({
        method: 'GET',
        url,
        headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
      }),
      true,
      `expected cross-site document navigation to ${url} to be allowed`,
    );
    assert.equal(
      isEnteringWalletNavigation({
        method: 'GET',
        url,
        headers: { 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' },
      }),
      false,
      `expected non-navigate fetch to ${url} to be rejected`,
    );
  }

  const invalid = [
    '/',
    '/live.html',
    '/connect.html',
    '/connect/extra',
    '/claim/',
    '/claim/short',
    `/claim/${'a'.repeat(33)}`,
    '/claim/bad!char',
    '/claim/abc123/extra',
    '/api/v1/oracle/rates',
    '/send/extra',
  ];
  for (const url of invalid) {
    assert.equal(isSpaEntrypoint(url), false, `expected ${url} to not be a SPA entrypoint`);
  }
  assert.equal(CLAIM_ENTRY_PATTERN.test('/claim/abc123'), true);
});

test('handleSpaEntryRequest serves index.html with no-store, no-referrer, and noindex headers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vase-spa-entry-'));
  try {
    const html = Buffer.from('<!doctype html><title>Vase · Lotus Wallet</title>');
    await writeFile(join(dir, 'index.html'), html);

    for (const url of ['/send?to=xpi1test', '/auth', '/connect', '/connect/', '/pair', '/claim', '/claim/abc12345']) {
      const getRes = createMockResponse();
      assert.equal(await handleSpaEntryRequest({ method: 'GET', url }, getRes, dir), true);
      assert.equal(getRes.statusCode, 200);
      assert.equal(getRes.headers['content-type'], 'text/html; charset=utf-8');
      assert.equal(getRes.headers['cache-control'], 'no-store');
      assert.equal(getRes.headers['referrer-policy'], 'no-referrer');
      assert.equal(getRes.headers['x-robots-tag'], 'noindex');
      assert.deepEqual(getRes.body, html);

      const headRes = createMockResponse();
      assert.equal(await handleSpaEntryRequest({ method: 'HEAD', url }, headRes, dir), true);
      assert.equal(headRes.statusCode, 200);
      assert.equal(headRes.body, undefined);
    }

    const postRes = createMockResponse();
    assert.equal(await handleSpaEntryRequest({ method: 'POST', url: '/claim/abc12345' }, postRes, dir), true);
    assert.equal(postRes.statusCode, 405);
    assert.equal(postRes.headers.allow, 'GET, HEAD');

    const statusOnlyRes = createMockResponse();
    assert.equal(
      await handleSpaEntryRequest({ method: 'GET', url: '/auth' }, statusOnlyRes, dir, { testnetStatusOnly: true }),
      true,
    );
    assert.equal(statusOnlyRes.statusCode, 404);

    const passRes = createMockResponse();
    assert.equal(await handleSpaEntryRequest({ method: 'GET', url: '/connect.html' }, passRes, dir), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('handleWellKnownRequest serves apple-app-site-association and assetlinks.json as application/json when present', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vase-wellknown-'));
  try {
    await mkdir(join(dir, '.well-known'), { recursive: true });
    const aasa = Buffer.from(JSON.stringify({ applinks: { apps: [], details: [] } }));
    const assetlinks = Buffer.from(JSON.stringify([{ relation: ['delegate_permission/common.handle_all_urls'] }]));
    await writeFile(join(dir, '.well-known', 'apple-app-site-association'), aasa);
    await writeFile(join(dir, '.well-known', 'assetlinks.json'), assetlinks);

    for (const [url, expected] of [
      ['/.well-known/apple-app-site-association', aasa],
      ['/.well-known/assetlinks.json', assetlinks],
    ]) {
      const getRes = createMockResponse();
      assert.equal(await handleWellKnownRequest({ method: 'GET', url, headers: {} }, getRes, dir), true);
      assert.equal(getRes.statusCode, 200);
      assert.equal(getRes.headers['content-type'], 'application/json; charset=utf-8');
      assert.equal(getRes.headers['x-content-type-options'], 'nosniff');
      assert.deepEqual(getRes.body, expected);

      const headRes = createMockResponse();
      assert.equal(await handleWellKnownRequest({ method: 'HEAD', url, headers: {} }, headRes, dir), true);
      assert.equal(headRes.statusCode, 200);
      assert.equal(headRes.body, undefined);
    }

    // Missing file returns false so caller can fall through
    await rm(join(dir, '.well-known', 'assetlinks.json'));
    const missingRes = createMockResponse();
    assert.equal(
      await handleWellKnownRequest({ method: 'GET', url: '/.well-known/assetlinks.json', headers: {} }, missingRes, dir),
      false,
    );

    // Other .well-known paths are not matched
    const otherRes = createMockResponse();
    assert.equal(
      await handleWellKnownRequest({ method: 'GET', url: '/.well-known/security.txt', headers: {} }, otherRes, dir),
      false,
    );

    // Disallowed method returns 405
    const postRes = createMockResponse();
    assert.equal(
      await handleWellKnownRequest({ method: 'POST', url: '/.well-known/apple-app-site-association', headers: {} }, postRes, dir),
      true,
    );
    assert.equal(postRes.statusCode, 405);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('gateway accepts exact Tauri desktop origins for /node-profile and /api/v1/chronik/* and rejects arbitrary origins with 403', async () => {
  const allowedDesktopOrigins = [
    'tauri://localhost',
    'http://tauri.localhost',
    'https://tauri.localhost',
  ];
  const rejectedOrigins = [
    'https://evil.example',
    'http://tauri.localhost.evil.com',
    'tauri://localhost:1234',
    'tauri://evil',
  ];

  for (const origin of allowedDesktopOrigins) {
    assert.equal(isDesktopAppOrigin(origin), true, `expected ${origin} to be a desktop origin`);
    assert.equal(isStandaloneClientOrigin(origin), true, `expected ${origin} to be a standalone client origin`);
    assert.equal(extensionCorsHeaders({ headers: { origin } })['access-control-allow-origin'], origin);
  }
  for (const origin of rejectedOrigins) {
    assert.equal(isDesktopAppOrigin(origin), false, `expected ${origin} to be rejected`);
    assert.equal(isStandaloneClientOrigin(origin), false, `expected ${origin} to be rejected`);
    assert.deepEqual(extensionCorsHeaders({ headers: { origin } }), {});
  }

  const gateway = createLiveGateway({
    output: '/nonexistent',
    hosted: true,
    testnetProfileId: 'lotus-testnet',
    paymentMarker: '<meta name="vase-testnet-payments" content="lotus-testnet">',
    readIdentity: async () => ({
      profileId: 'lotus-testnet',
      checkpoint: { hash: 'a'.repeat(64), height: 1 },
    }),
    fetchChronik: async (path, init) => new Response(JSON.stringify({ path, method: init.method }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  });

  const makeReq = (method, url, headers, body = '') => Object.assign(
    Readable.from(body ? [Buffer.from(body)] : []),
    { method, url, headers },
  );

  for (const clientOrigin of allowedDesktopOrigins) {
    // OPTIONS preflight on /node-profile
    const preflightProfileRes = createMockResponse();
    await gateway(
      makeReq('OPTIONS', '/node-profile', {
        host: 'wallet.lotus.net',
        origin: clientOrigin,
        'sec-fetch-site': 'cross-site',
      }),
      preflightProfileRes,
      () => assert.fail('should not fall through'),
      'https://wallet.lotus.net',
      null,
    );
    assert.equal(preflightProfileRes.statusCode, 204);
    assert.equal(preflightProfileRes.headers['access-control-allow-origin'], clientOrigin);
    assert.equal(preflightProfileRes.headers.vary, 'Origin');

    // GET /node-profile
    const profileRes = createMockResponse();
    await gateway(
      makeReq('GET', '/node-profile', {
        host: 'wallet.lotus.net',
        origin: clientOrigin,
        'sec-fetch-site': 'cross-site',
      }),
      profileRes,
      () => assert.fail('should not fall through'),
      'https://wallet.lotus.net',
      null,
    );
    assert.equal(profileRes.statusCode, 200);
    assert.equal(profileRes.headers['access-control-allow-origin'], clientOrigin);
    assert.equal(profileRes.headers.vary, 'Origin');
    assert.equal(JSON.parse(profileRes.body).walletPayments, true);

    // GET /api/v1/chronik/status
    const statusRes = createMockResponse();
    await gateway(
      makeReq('GET', '/api/v1/chronik/status', {
        host: 'wallet.lotus.net',
        origin: clientOrigin,
        'sec-fetch-site': 'cross-site',
      }),
      statusRes,
      () => assert.fail('should not fall through'),
      'https://wallet.lotus.net',
      null,
    );
    assert.equal(statusRes.statusCode, 200);
    assert.equal(statusRes.headers['access-control-allow-origin'], clientOrigin);
    assert.equal(statusRes.headers.vary, 'Origin');

    // POST /api/v1/chronik/branches/utxos
    const queryBody = JSON.stringify({ branches: [] });
    const postRes = createMockResponse();
    await gateway(
      makeReq('POST', '/api/v1/chronik/branches/utxos', {
        host: 'wallet.lotus.net',
        origin: clientOrigin,
        'sec-fetch-site': 'cross-site',
        'content-type': 'application/json',
        'content-length': String(queryBody.length),
      }, queryBody),
      postRes,
      () => assert.fail('should not fall through'),
      'https://wallet.lotus.net',
      null,
    );
    assert.equal(postRes.statusCode, 200);
    assert.equal(postRes.headers['access-control-allow-origin'], clientOrigin);
    assert.equal(postRes.headers.vary, 'Origin');
  }

  for (const evilOrigin of rejectedOrigins) {
    for (const [method, url, extraHeaders, body] of [
      ['OPTIONS', '/node-profile', {}, ''],
      ['GET', '/node-profile', {}, ''],
      ['GET', '/api/v1/chronik/status', {}, ''],
      ['POST', '/api/v1/chronik/branches/utxos', { 'content-type': 'application/json', 'content-length': '2' }, '{}'],
    ]) {
      const res = createMockResponse();
      await gateway(
        makeReq(method, url, {
          host: 'wallet.lotus.net',
          origin: evilOrigin,
          'sec-fetch-site': 'cross-site',
          ...extraHeaders,
        }, body),
        res,
        () => assert.fail('should not fall through'),
        'https://wallet.lotus.net',
        null,
      );
      assert.equal(res.statusCode, 403, `${method} ${url} from ${evilOrigin} should return 403`);
      assert.equal(res.headers['access-control-allow-origin'], undefined);
    }
  }
});

test('gateway allows Chronik block and blocks range reads and rejects malformed paths', async () => {
  const fetched = [];
  const gateway = createLiveGateway({
    output: '/nonexistent',
    hosted: true,
    testnetProfileId: 'lotus-testnet',
    paymentMarker: '<meta name="vase-testnet-payments" content="lotus-testnet">',
    readIdentity: async () => ({
      profileId: 'lotus-testnet',
      checkpoint: { hash: 'a'.repeat(64), height: 1 },
    }),
    fetchChronik: async (path, init) => {
      fetched.push(path);
      return new Response(JSON.stringify({ path, method: init.method }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });

  const makeReq = (url) => Object.assign(
    Readable.from([]),
    {
      method: 'GET',
      url,
      headers: { host: 'wallet.lotus.net', origin: 'https://wallet.lotus.net' },
    },
  );

  const allowedPaths = [
    '/block/0',
    '/block/105',
    `/block/${'ab'.repeat(32)}`,
    '/blocks/95/105',
  ];
  for (const chronikPath of allowedPaths) {
    const res = createMockResponse();
    await gateway(
      makeReq(`/api/v1/chronik${chronikPath}`),
      res,
      () => assert.fail('should not fall through'),
      'https://wallet.lotus.net',
      null,
    );
    assert.equal(res.statusCode, 200, `expected 200 for ${chronikPath}`);
    assert.equal(JSON.parse(res.body).path, chronikPath);
  }
  assert.deepEqual(fetched, allowedPaths);

  const rejectedPaths = [
    '/block/not-a-hash',
    `/block/${'AB'.repeat(32)}`,
    '/block/105/extra',
    '/block/105?foo=bar',
    '/blocks/100',
    '/blocks/100/110/extra',
    '/blocks/-1/10',
    '/blocks/100/110?foo=bar',
  ];
  for (const chronikPath of rejectedPaths) {
    const res = createMockResponse();
    await gateway(
      makeReq(`/api/v1/chronik${chronikPath}`),
      res,
      () => assert.fail('should not fall through'),
      'https://wallet.lotus.net',
      null,
    );
    assert.equal(res.statusCode, 404, `expected 404 for ${chronikPath}`);
  }
});

test('the scripts whose names never change are never cached', async () => {
  const output = await mkdtemp(join(tmpdir(), 'vase-fixed-names-'));
  try {
    await mkdir(join(output, 'assets'));
    await writeFile(join(output, 'sw.js'), 'worker');
    await writeFile(join(output, 'assets', 'startup.js'), 'startup');
    const gateway = createLiveGateway({ output, readIdentity: async () => ({}) });
    for (const [url, body] of [['/sw.js', 'worker'], ['/assets/startup.js?x=1', 'startup']]) {
      const response = createMockResponse();
      await gateway({ method: 'GET', url, headers: { host: 'wallet.lotus.net' } }, response,
        () => assert.fail('should not fall through'), 'https://wallet.lotus.net', null);
      assert.equal(response.statusCode, 200);
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.equal(String(response.body), body);
    }
  } finally {
    await rm(output, { recursive: true, force: true });
  }
});
