import { test } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createDevServer } from '../../tools/devserver.mjs';
import { compactTarget } from '../../src/lib/mining-work.js';
import { sha256d, v2BlockHash, setHeaderNonce, meetsTarget } from '../../src/lib/mining-hashes.js';
import { chainDiscovery } from '../helpers/chain-discovery.mjs';

const algorithms = [
  chainDiscovery().mining.pow.algorithm,
  chainDiscovery({ native: true }).mining.pow.algorithm,
  chainDiscovery({ native: true, reset: true }).mining.pow.algorithm,
];

test('actual browser worker dispatches both shaders and CPU-validates winning nonces', { skip: process.env.MINING_GPU !== '1' }, async () => {
  const { chromium } = await import('@playwright/test');
  const { server } = createDevServer({ root: fileURLToPath(new URL('../../src/', import.meta.url)), rpcUrl: 'http://127.0.0.1:1', auth: 'proxy' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    await page.route('**/wallet/test.html', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><div></div>' }));
    await page.goto(`http://127.0.0.1:${server.address().port}/wallet/test.html`);
    for (const algorithm of algorithms) {
      const native = algorithm !== 'sha256d';
      const header = new Uint8Array(native ? 134 : 80);
      new DataView(header.buffer).setUint32(native ? 32 : 72, 0x207fffff, true);
      const target = compactTarget(0x207fffff);
      const chainid = native ? new Uint8Array(32).fill(0x17) : undefined;
      const descriptor = { version: 1, algorithm, headerbytes: header.length, nonceoffset: native ? 42 : 76, noncebytes: native ? 8 : 4,
        noncebyteorder: 'little', hashbyteorder: 'little', targetbyteorder: 'big', template_rpc: 'getrawunsolvedblock', submit_rpc: 'submitblock', ...(native ? { chainid: '17'.repeat(32) } : {}) };
      const result = await page.evaluate(async ({ descriptor, header, target, chainid }) => {
        return new Promise((resolve, reject) => {
          const worker = new Worker('/wallet/mining/worker.js', { type: 'module' });
          const timeout = setTimeout(() => { worker.terminate(); reject(new Error('GPU worker timed out')); }, 30000);
          worker.onerror = (e) => { clearTimeout(timeout); worker.terminate(); reject(new Error(e.message)); };
          worker.onmessage = ({ data }) => {
            if (data.type === 'progress') return;
            clearTimeout(timeout); worker.terminate();
            if (data.type === 'candidate') resolve(data); else reject(new Error(data.message ?? data.type));
          };
          worker.postMessage({ type: 'start', work: { descriptor, header: Uint8Array.from(header), target: Uint8Array.from(target), ...(chainid ? { chainid: Uint8Array.from(chainid) } : {}) } });
        });
      }, { descriptor, header: Array.from(header), target: Array.from(target), chainid: chainid && Array.from(chainid) });
      const solved = setHeaderNonce(header, BigInt(result.nonce));
      assert.ok(meetsTarget(native ? v2BlockHash(solved, chainid, algorithm) : sha256d(solved), target));
      assert.equal(result.hashes, 1024);
    }
  } finally { await browser.close(); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
});

test('GPU workers honor exact target equality, nonce boundaries and final partial dispatch', { skip: process.env.MINING_GPU !== '1' }, async () => {
  const { chromium } = await import('@playwright/test');
  const { server } = createDevServer({ root: fileURLToPath(new URL('../../src/', import.meta.url)), rpcUrl: 'http://127.0.0.1:1', auth: 'proxy' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    await page.route('**/wallet/test.html', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><div></div>' }));
    await page.goto(`http://127.0.0.1:${server.address().port}/wallet/test.html`);
    for (const native of [true, false]) {
      const ranges = native ? [[0xabcdef00fffffffen, 0xabcdef0100000002n], [(1n << 64n) - 2n, 1n << 64n]] : [[0xabcdef00n, 0xabcdef04n], [(1n << 32n) - 2n, 1n << 32n]];
      for (const [start, end] of ranges) {
        const header = new Uint8Array(native ? 134 : 80), chainid = native ? new Uint8Array(32).fill(0x17) : undefined;
        const hash = native ? (candidate) => v2BlockHash(candidate, chainid) : (candidate) => new Uint8Array(createHash('sha256').update(createHash('sha256').update(candidate).digest()).digest());
        const descriptor = { version: 1, algorithm: native ? 'lotus-v2-blockid' : 'sha256d', headerbytes: header.length, nonceoffset: native ? 42 : 76, noncebytes: native ? 8 : 4, noncebyteorder: 'little', hashbyteorder: 'little', targetbyteorder: 'big', template_rpc: 'getrawunsolvedblock', submit_rpc: 'submitblock', ...(native ? { chainid: '17'.repeat(32) } : {}) };
        // Choose a target equal to the last lane (after native u32 carry or
        // at the final uint32/uint64 nonce), exercising more than lane zero.
        let expected, target;
        for (let seed = 0; seed < 256; seed++) {
          header[70] = seed;
          const digests = Array.from({ length: Number(end - start) }, (_, i) => hash(setHeaderNonce(header, start + BigInt(i))));
          let minimum = 0;
          for (let i = 1; i < digests.length; i++) if (meetsTarget(digests[i], digests[minimum])) minimum = i;
          if (minimum === digests.length - 1) { expected = start + BigInt(minimum); target = digests[minimum]; break; }
        }
        assert.ok(target);
        const result = await page.evaluate(async (input) => new Promise((resolve, reject) => {
          const worker = new Worker('/wallet/mining/worker.js', { type: 'module' });
          const timer = setTimeout(() => { worker.terminate(); reject(new Error('Pool GPU boundary test timed out')); }, 30000);
          worker.onerror = (e) => { clearTimeout(timer); worker.terminate(); reject(new Error(e.message)); };
          worker.onmessage = ({ data }) => {
            if (data.type === 'progress') return;
            clearTimeout(timer); worker.terminate();
            if (data.type === 'candidate') resolve(data); else reject(new Error(data.message ?? data.type));
          };
          worker.postMessage({ type: 'start', work: { descriptor: input.descriptor, header: Uint8Array.from(input.header), target: Uint8Array.from(input.target), ...(input.chainid ? { chainid: Uint8Array.from(input.chainid) } : {}), nonceStart: input.start, nonceEnd: input.end, dispatchId: input.dispatchId } });
        }), { descriptor, header: Array.from(header), target: Array.from(target), chainid: chainid && Array.from(chainid), start: start.toString(), end: end.toString(), dispatchId: native ? 1 : undefined });
        assert.equal(result.nonce, expected.toString());
        assert.equal(result.hashes, Number(end - start));
        assert.ok(meetsTarget(hash(setHeaderNonce(header, BigInt(result.nonce))), target));
      }
    }
  } finally { await browser.close(); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
});

test('pool jobs replace GPU input at a batch boundary and account for all completed nonces', { skip: process.env.MINING_GPU !== '1' }, async () => {
  const { chromium } = await import('@playwright/test');
  const { server } = createDevServer({ root: fileURLToPath(new URL('../../src/', import.meta.url)), rpcUrl: 'http://127.0.0.1:1', auth: 'proxy' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    await page.route('**/wallet/test.html', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><div></div>' }));
    await page.goto(`http://127.0.0.1:${server.address().port}/wallet/test.html`);
    const { firstProgress, retired, replacement } = await page.evaluate(algorithm => new Promise((resolve, reject) => {
      const worker = new Worker('/wallet/mining/worker.js', { type: 'module' });
      const descriptor = { version: 1, algorithm, headerbytes: 134, nonceoffset: 42, noncebytes: 8,
        noncebyteorder: 'little', hashbyteorder: 'little', targetbyteorder: 'big', chainid: '17'.repeat(32),
        template_rpc: 'getrawunsolvedblock', submit_rpc: 'submitblock' };
      const makeWork = dispatchId => ({
        dispatchId, descriptor, header: new Uint8Array(134).fill(dispatchId), chainid: new Uint8Array(32).fill(0x17),
        target: new Uint8Array(32), continueOnCandidate: true, nonceStart: '0', nonceEnd: '10000000000',
      });
      const finish = (callback, result) => {
        clearTimeout(timeout);
        worker.terminate();
        callback(result);
      };
      const timeout = setTimeout(() => finish(reject, new Error('GPU work handoff timed out')), 30000);
      let firstProgress, retired;
      worker.onerror = error => finish(reject, new Error(error.message));
      worker.onmessage = ({ data }) => {
        if (data.type === 'error') return finish(reject, new Error(data.message));
        if (data.type === 'progress' && data.dispatchId === 1 && !firstProgress) {
          firstProgress = data;
          worker.postMessage({ type: 'work', work: makeWork(2) });
        }
        if (data.type === 'retired') retired = data;
        if (data.type === 'progress' && data.dispatchId === 2) finish(resolve, { firstProgress, retired, replacement: data });
      };
      worker.postMessage({ type: 'start', work: makeWork(1) });
    }), algorithms.at(-1));
    assert.ok(firstProgress.elapsedMs >= 100);
    assert.equal(retired.dispatchId, 1);
    assert.ok(retired.hashes >= firstProgress.hashes);
    assert.equal(replacement.nonceStart, String(retired.hashes));
    assert.ok(replacement.hashes > 0);
  } finally {
    await browser.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
