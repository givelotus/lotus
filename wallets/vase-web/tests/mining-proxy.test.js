import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { encodeTyped } from '../../node-pwa/src/lib/xpiaddr.js';
import {
  MAX_MINING_REPLY_BYTES,
  createMiningProxyHandler,
  miningRuntime,
} from '../scripts/mining-proxy.mjs';

const walletOrigin = 'https://wallet.lotus.net';
const typedAddress = (hrp, type) => encodeTyped(hrp, new Uint8Array(32).fill(1), type);
const worker = typedAddress('txpi', 1) + '.browser';
const maxNonce = '18446744073709551615';
const submitTarget = `/pool/submit?worker=${worker}&job_id=7&nonce=${maxNonce}`;

async function serve(t, handle) {
  const server = createServer(handle);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

async function walletProxy(t, upstream, opts = {}) {
  const runtime = await miningRuntime(upstream ? { VASE_MINING_ORIGIN: upstream } : {}, { addressHrp: 'txpi' });
  const { edgeToken, ...options } = opts;
  if (runtime && edgeToken) runtime.edgeToken = edgeToken;
  const handle = createMiningProxyHandler(runtime, { origin: walletOrigin, ...options });
  const origin = await serve(t, async (req, res) => {
    if (!(await handle(req, res))) res.writeHead(404).end();
  });
  return (path, { headers, ...init } = {}) => fetch(origin + path, {
    ...init,
    headers: { origin: walletOrigin, ...headers },
  });
}

const poolReply = '{"expected_payment_sats":18446744073709551615}';

test('pool proxy forwards only empty requests on the native paths and preserves exact JSON', async (t) => {
  const requests = [];
  const upstream = await serve(t, async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    requests.push({ method: request.method, target: request.url, headers: request.headers, body });
    response.writeHead(200, {
      'content-type': 'application/json',
      'access-control-allow-origin': '*',
      'set-cookie': 'test=fixture',
    }).end(poolReply);
  });
  const local = await walletProxy(t, upstream);
  const browserHeaders = {
    cookie: 'test=fixture', authorization: 'Bearer test-fixture',
    'x-lotus-mining-session': 'fixture',
  };
  for (const [method, path] of [
    ['GET', '/pool/stats'],
    ['GET', `/pool/stats?worker=${worker}`],
    ['GET', `/pool/jobs?worker=${worker}`],
    ['POST', `/pool/submit?nonce=${maxNonce}&job_id=7&worker=${worker}`],
  ]) {
    const response = await local(path, { method, headers: browserHeaders });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('access-control-allow-origin'), null);
    assert.equal(response.headers.get('set-cookie'), null);
    assert.equal(await response.text(), poolReply);
  }
  assert.deepEqual(requests.map(({ method, target }) => [method, target]), [
    ['GET', '/pool/stats'],
    ['GET', `/pool/stats?worker=${worker}`],
    ['GET', `/pool/jobs?worker=${worker}`],
    ['POST', submitTarget],
  ]);
  for (const { headers, body } of requests) {
    assert.equal(body, '');
    for (const name of ['authorization', 'cookie', 'origin', 'x-lotus-mining-session']) {
      assert.equal(headers[name], undefined, name);
    }
  }
});

test('pool proxy refuses other methods, origins, noncanonical queries and body data', async (t) => {
  let calls = 0;
  const upstream = await serve(t, (_, res) => {
    calls++;
    res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  });
  const local = await walletProxy(t, upstream);
  const invalidAddress = worker.replace(typedAddress('txpi', 1), typedAddress('txpi', 1).slice(0, -1) +
    (typedAddress('txpi', 1).at(-1) === 'q' ? 'p' : 'q'));
  for (const path of ['/', '/wallet/example', '/mining/pool', '/pool/jobs/extra', '/pool%2Fjobs', '/internal/mining/v1']) {
    assert.equal((await local(path)).status, 404, path);
  }
  const wrongMethod = await local('/pool/stats', { method: 'POST' });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get('allow'), 'GET');
  assert.equal((await local(submitTarget)).status, 405);
  assert.equal((await local('/pool/stats', { headers: { origin: 'https://example.net' } })).status, 403);
  assert.equal((await local('/pool/stats', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  for (const path of [
    '/pool/stats?',
    '/pool/jobs',
    '/pool/jobs?worker=default',
    '/pool/jobs?worker=sub:example',
    `/pool/jobs?worker=${typedAddress('txpi', 0)}.browser`,
    `/pool/jobs?worker=${typedAddress('rxpi', 1)}.browser`,
    `/pool/jobs?worker=${invalidAddress}`,
    `/pool/jobs?worker=${worker.toUpperCase()}`,
    `/pool/jobs?worker=${worker}&worker=${worker}`,
    `/pool/jobs?worker=${worker}&longpoll=1`,
    `/pool/jobs?worker=${worker}#escaped`.replace('#', '%23'),
    `/pool/jobs?worker=${worker}${'x'.repeat(250)}`,
  ]) {
    assert.equal((await local(path)).status, 400, path);
  }
  for (const query of [
    `worker=${worker}&nonce=0`,
    `worker=${worker}&job_id=7&nonce=18446744073709551616`,
    `worker=${worker}&job_id=18446744073709551616&nonce=0`,
    `worker=${worker}&job_id=0&nonce=0`,
    `worker=${worker}&job_id=7&nonce=00`,
    `worker=${worker}&job_id=7&nonce=-1`,
    `worker=${worker}&job_id=7&job_id=1`,
  ]) {
    assert.equal((await local(`/pool/submit?${query}`, { method: 'POST' })).status, 400, query);
  }
  assert.equal((await local(submitTarget, { method: 'POST', body: '{}' })).status, 400);
  assert.equal(calls, 0);
});

test('pool proxy bounds JSON, hides upstream errors, and preserves retry timing', async (t) => {
  let status = 200;
  let headers = { 'content-type': 'application/json' };
  let reply = '{"data":"' + 'a'.repeat(MAX_MINING_REPLY_BYTES) + '"}';
  const upstream = await serve(t, (_, res) => res.writeHead(status, headers).end(reply));
  const local = await walletProxy(t, upstream);
  assert.equal((await local('/pool/stats')).status, 503);

  reply = '{}';
  status = 302;
  headers.location = 'https://example.net';
  assert.equal((await local('/pool/stats')).status, 503);

  status = 200;
  reply = 'null';
  assert.equal((await local('/pool/stats')).status, 503);

  status = 503;
  headers = { 'retry-after': '1' };
  reply = '{"code":"retry","error":"The tip changed."}';
  const retry = await local('/pool/stats');
  assert.equal(retry.status, 503);
  assert.deepEqual(await retry.json(), { code: 'retry', error: 'The tip changed.' });
  assert.equal(retry.headers.get('retry-after'), '1');

  status = 429;
  headers = { 'content-type': 'text/html', 'retry-after': '5' };
  reply = '<html>Rate limited</html>';
  const limited = await local('/pool/stats');
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '5');
  assert.equal((await limited.json()).error, 'Too many mining requests. Try again shortly.');
});

test('native pool routes share a visitor budget and resume when the oldest attempt expires', async (t) => {
  const observed = [];
  const upstream = await serve(t, (req, res) => {
    observed.push(req.url);
    res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  });
  let time = 1_000;
  const local = await walletProxy(t, upstream, {
    now: () => time, rateLimitWindowMs: 2_000, rateLimitMaxRequests: 2,
  });
  assert.equal((await local('/pool/stats')).status, 200);
  assert.equal((await local('/pool/stats', { method: 'POST' })).status, 405);
  assert.equal((await local('/pool/stats', { headers: { origin: 'https://example.net' } })).status, 403);
  assert.equal((await local('/mining/status')).status, 200);

  time = 1_500;
  // Bad arguments still count when the visitor could otherwise access the pool.
  assert.equal((await local('/pool/jobs')).status, 400);
  const throttled = await local(submitTarget, {
    method: 'POST', headers: { 'x-forwarded-for': '192.0.2.9', 'cf-connecting-ip': '198.51.100.9' },
  });
  assert.equal(throttled.status, 429);
  assert.equal(throttled.headers.get('retry-after'), '2');
  assert.deepEqual(await throttled.json(), { error: 'Too many mining requests. Try again shortly.' });
  assert.deepEqual(observed, ['/pool/stats']);

  time = 3_000;
  assert.equal((await local(submitTarget, { method: 'POST' })).status, 200);
  const jobs = await local(`/pool/jobs?worker=${worker}`);
  assert.equal(jobs.status, 429);
  assert.equal(jobs.headers.get('retry-after'), '1');
  time = 3_500;
  assert.equal((await local(`/pool/jobs?worker=${worker}`)).status, 200);
  assert.deepEqual(observed, ['/pool/stats', submitTarget, `/pool/jobs?worker=${worker}`]);
});

test('pool proxy timeout and unconfigured status are handled locally', async (t) => {
  const upstream = await serve(t, () => {});
  const local = await walletProxy(t, upstream, { upstreamTimeoutMs: 25 });
  assert.equal((await local('/pool/stats')).status, 503);
  assert.deepEqual(await (await local('/mining/status')).json(), { configured: true });
  const unconfigured = await walletProxy(t);
  assert.deepEqual(await (await unconfigured('/mining/status')).json(), { configured: false });
  assert.equal(await (await unconfigured('/mining/status', { method: 'HEAD' })).text(), '');
  assert.equal((await unconfigured('/pool/stats')).status, 503);
});

test('pool runtime requires exact origins and mutual TLS outside loopback', async () => {
  assert.equal(await miningRuntime({}), null);
  assert.deepEqual(await miningRuntime({ VASE_MINING_ORIGIN: 'http://127.0.0.1:9000' }), {
    origin: 'http://127.0.0.1:9000', addressHrp: 'rxpi',
  });
  for (const origin of ['http://example.net:9000', 'https://example.net/proxy', 'https://user@example.net']) {
    await assert.rejects(() => miningRuntime({ VASE_MINING_ORIGIN: origin }), /exact HTTPS origin or loopback HTTP/);
  }
  await assert.rejects(() => miningRuntime({ VASE_MINING_ORIGIN: 'https://example.net' }), /requires absolute paths/);
  await assert.rejects(() => miningRuntime({
    VASE_MINING_ORIGIN: 'http://127.0.0.1:9000', VASE_MINING_TLS_CA: '/test/ca.pem',
  }), /requires HTTPS/);
});

test('attested mining visitors have separate quotas independent of their Cloudflare edge', async t => {
  const edgeToken = Buffer.alloc(32, 19);
  const upstream = await serve(t, (request, response) => {
    assert.equal(request.headers['x-vase-mining-visitor'], undefined);
    assert.equal(request.headers['x-vase-mining-edge-token'], undefined);
    response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  });
  const local = await walletProxy(t, upstream, {
    edgeToken, rateLimitMaxRequests: 1, visitor: request => request.headers['x-test-peer'],
  });
  const admitted = (address, token = edgeToken.toString('hex'), peer = '192.0.2.5') => ({
    'x-vase-mining-visitor': address, 'x-vase-mining-edge-token': token, 'x-test-peer': peer,
  });
  assert.equal((await local('/pool/stats', { headers: admitted('198.51.100.6') })).status, 200);
  assert.equal((await local('/pool/stats', { headers: admitted('2001:db8::a') })).status, 200);
  assert.equal((await local(`/pool/jobs?worker=${worker}`, { headers: admitted('198.51.100.6', undefined, '192.0.2.6') })).status, 429);
  assert.equal((await local('/pool/stats', { headers: admitted('198.51.100.7', '00'.repeat(32)) })).status, 200);
  assert.equal((await local('/pool/stats', { headers: admitted('198.51.100.8', '00'.repeat(32)) })).status, 429);
  assert.equal((await local('/pool/stats', { headers: admitted('198.51.100.9, 198.51.100.10') })).status, 429);
  assert.equal((await local('/pool/stats', { headers: admitted('198.51.100.11', undefined, '') })).status, 200);
  assert.equal((await local('/pool/stats', { headers: admitted('198.51.100.12', undefined, '') })).status, 429);
});
