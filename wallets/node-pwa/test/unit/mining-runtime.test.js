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
          worker.postMessage({ type: 'start', work: { descriptor: input.descriptor, header: Uint8Array.from(input.header), target: Uint8Array.from(input.target), ...(input.chainid ? { chainid: Uint8Array.from(input.chainid) } : {}), nonceStart: input.start, nonceEnd: input.end } });
        }), { descriptor, header: Array.from(header), target: Array.from(target), chainid: chainid && Array.from(chainid), start: start.toString(), end: end.toString() });
        assert.equal(result.nonce, expected.toString());
        assert.equal(result.hashes, Number(end - start));
        assert.ok(meetsTarget(hash(setHeaderNonce(header, BigInt(result.nonce))), target));
      }
    }
  } finally { await browser.close(); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
});

test('a pool dispatch reports every share in its range, spaces its progress reports and takes a new target mid-run', { skip: process.env.MINING_GPU !== '1' }, async () => {
  const { chromium } = await import('@playwright/test');
  const { server } = createDevServer({ root: fileURLToPath(new URL('../../src/', import.meta.url)), rpcUrl: 'http://127.0.0.1:1', auth: 'proxy' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    await page.route('**/wallet/test.html', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><div></div>' }));
    await page.goto(`http://127.0.0.1:${server.address().port}/wallet/test.html`);
    const algorithm = algorithms[2];
    const header = new Uint8Array(134).fill(0x5a), chainid = new Uint8Array(32).fill(0x17);
    const descriptor = { version: 1, algorithm, headerbytes: 134, nonceoffset: 42, noncebytes: 8, noncebyteorder: 'little', hashbyteorder: 'little', targetbyteorder: 'big', template_rpc: 'getrawunsolvedblock', submit_rpc: 'submitblock', chainid: '17'.repeat(32) };
    const mine = (target, start, count, retarget) => page.evaluate(async (input) => new Promise((resolve, reject) => {
      const worker = new Worker('/wallet/mining/worker.js', { type: 'module' });
      const nonces = []; let progress = 0, sent = false;
      const timer = setTimeout(() => { worker.terminate(); reject(new Error('Pool GPU share test timed out')); }, 60000);
      worker.onerror = (e) => { clearTimeout(timer); worker.terminate(); reject(new Error(e.message)); };
      worker.onmessage = ({ data }) => {
        if (data.type === 'progress') { progress++; return; }
        if (data.type === 'candidate') {
          nonces.push(data.nonce);
          if (input.retarget && !sent) { sent = true; worker.postMessage({ type: 'target', target: Uint8Array.from(input.retarget) }); }
          return;
        }
        clearTimeout(timer); worker.terminate();
        if (data.type === 'exhausted') resolve({ nonces, progress, hashes: data.hashes, elapsedMs: data.elapsedMs }); else reject(new Error(data.message ?? data.type));
      };
      worker.postMessage({ type: 'start', work: { descriptor: input.descriptor, header: Uint8Array.from(input.header), target: Uint8Array.from(input.target), chainid: Uint8Array.from(input.chainid),
        nonceStart: input.start, nonceEnd: input.end, continueOnCandidate: true } });
    }), { descriptor, header: Array.from(header), chainid: Array.from(chainid), target: Array.from(target), retarget: retarget && Array.from(retarget),
      start: start.toString(), end: (start + BigInt(count)).toString() });

    // One nonce in 2,048 is a share: about 64 in the range, every one reported.
    const target = new Uint8Array(32).fill(0xff); target[31] = 0; target[30] = 0x1f;
    const start = 0x0000012300000000n - 1000n, count = 131072;
    const expected = [];
    for (let i = 0; i < count; i++) {
      const nonce = start + BigInt(i);
      if (meetsTarget(v2BlockHash(setHeaderNonce(header, nonce), chainid, algorithm), target)) expected.push(nonce.toString());
    }
    assert.ok(expected.length > 30);
    const all = await mine(target, start, count);
    assert.deepEqual(all.nonces, expected);
    assert.equal(all.hashes, count);
    assert.ok(all.progress <= Math.ceil(all.elapsedMs / 100) + 1, `${all.progress} progress reports in ${all.elapsedMs} ms`);

    // A target nothing meets, sent at the first share, ends the shares early.
    const easy = new Uint8Array(32).fill(0xff); easy[31] = 0;
    const long = 4 * 1024 * 1024;
    const cut = await mine(easy, start, long, new Uint8Array(32));
    assert.equal(cut.hashes, long);
    assert.ok(cut.nonces.length >= 1 && cut.nonces.length < long / 256 / 4, `${cut.nonces.length} shares after the target changed`);
    assert.ok(cut.progress <= Math.ceil(cut.elapsedMs / 100) + 1, `${cut.progress} progress reports in ${cut.elapsedMs} ms`);
  } finally { await browser.close(); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
});
