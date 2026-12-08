import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  DOWNLOAD_FILENAME_PATTERN,
  handleDownloadRequest,
  handleWalletEntryRequest,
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
      assert.deepEqual(getRes.body, html);

      const headRes = createMockResponse();
      assert.equal(await handleWalletEntryRequest({ method: 'HEAD', url }, headRes, dir), true);
      assert.equal(headRes.statusCode, 200);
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
