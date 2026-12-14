import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  CLAIM_ENTRY_PATTERN,
  DOWNLOAD_FILENAME_PATTERN,
  handleDownloadRequest,
  handleMissingWalletAssetRequest,
  handleSpaEntryRequest,
  handleWalletEntryRequest,
  handleWellKnownRequest,
  isEnteringWalletNavigation,
  isSpaEntrypoint,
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

test('isSpaEntrypoint and isEnteringWalletNavigation allow /send, /auth, /pair, /claim, and /claim/<id>', () => {
  const valid = [
    '/send',
    '/send?to=xpi1test&amount=10',
    '/auth',
    '/auth?challenge=abc',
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

    for (const url of ['/send?to=xpi1test', '/auth', '/pair', '/claim', '/claim/abc12345']) {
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
    assert.equal(await handleSpaEntryRequest({ method: 'GET', url: '/other' }, passRes, dir), false);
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
