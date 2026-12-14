import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import test from 'node:test';
import { encodeTyped } from '../../node-pwa/src/lib/xpiaddr.js';
import {
  MAX_MINING_BODY_BYTES,
  MINING_ACTION_FIELDS,
  MINING_SCOPE_HEADER,
  canonicalLotusAddress,
  createMiningProxyHandler,
  deriveDirectMiningAccount,
  miningRuntime,
  validateMiningPayload,
  walletEpoch,
  walletLinkScope,
} from '../scripts/mining-proxy.mjs';

const TEST_CHECKPOINT = 'a'.repeat(64);
const TEST_PROFILE = 'lotus-testnet-test';
const TEST_ORIGIN = 'https://wallet.lotus.net';
const TEST_SECRET = Buffer.alloc(32, 0x42).toString('base64url');
const VALID_TXPI = encodeTyped('txpi', new Uint8Array(32).fill(0x11), 1);
const VALID_RXPI = encodeTyped('rxpi', new Uint8Array(32).fill(0x22), 1);
const TYPE0_TXPI = encodeTyped('txpi', new Uint8Array(32).fill(0x33), 0);

function mockRequest({
  method = 'POST',
  url = '/mining/pool',
  headers = {},
  body = '',
  remoteAddress = '127.0.0.1',
} = {}) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
  const stream = Readable.from(payload.length ? [payload] : []);
  stream.method = method;
  stream.url = url;
  stream.headers = Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
  );
  stream.socket = { remoteAddress };
  return stream;
}

function mockResponse() {
  const headers = new Map();
  let statusCode = null;
  let rawBody = Buffer.alloc(0);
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
      if (payload === undefined) return;
      rawBody = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
    },
    get statusCode() { return statusCode; },
    get headers() { return Object.fromEntries(headers); },
    get json() { return JSON.parse(rawBody.toString('utf8')); },
    get text() { return rawBody.toString('utf8'); },
  };
}

async function startMockWorker(handler) {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    await handler(req, res, JSON.parse(body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('unconfigured mining server returns 503 cleanly and reports status', async () => {
  const runtime = await miningRuntime({});
  assert.equal(runtime, null);

  const handle = createMiningProxyHandler(runtime, { origin: TEST_ORIGIN });

  const statusRes = mockResponse();
  assert.equal(await handle(mockRequest({ method: 'GET', url: '/mining/status' }), statusRes), true);
  assert.equal(statusRes.statusCode, 200);
  assert.deepEqual(statusRes.json, { configured: false });

  const poolRes = mockResponse();
  assert.equal(await handle(mockRequest({
    headers: { origin: TEST_ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'review', address: VALID_TXPI }),
  }), poolRes), true);
  assert.equal(poolRes.statusCode, 503);
  assert.deepEqual(poolRes.json, { error: 'Mining is not configured on this server.' });
});

test('miningRuntime validates origin, secret, and optional mTLS config', async () => {
  await assert.rejects(
    () => miningRuntime({ VASE_MINING_WORKER_ORIGIN: 'http://127.0.0.1:19446' }),
    /requires both/,
  );
  await assert.rejects(
    () => miningRuntime({
      VASE_MINING_WORKER_ORIGIN: 'http://example.com:19446',
      VASE_MINING_WORKER_SECRET: TEST_SECRET,
    }),
    /HTTPS origin or loopback/,
  );
  await assert.rejects(
    () => miningRuntime({
      VASE_MINING_WORKER_ORIGIN: 'https://mining.staging.lotus.net:19446',
      VASE_MINING_WORKER_SECRET: 'too-short',
    }),
    /32-byte strict base64url/,
  );
  await assert.rejects(
    () => miningRuntime({
      VASE_MINING_WORKER_ORIGIN: 'http://127.0.0.1:19446',
      VASE_MINING_WORKER_SECRET: TEST_SECRET,
      VASE_MINING_TLS_CA: '/etc/ssl/ca.pem',
    }),
    /mTLS requires HTTPS/,
  );
});

test('walletEpoch and walletLinkScope match mining_actions.go and wallet_link.go exactly', () => {
  const account = '41696206-93ef-4bd3-b856-222cc090e1a4';
  const generation = '1';
  const revision = 1;
  const digest = Buffer.alloc(32, 73);

  const expectedEpoch = createHash('sha256')
    .update(`lotus-mining-wallet-epoch/v1\x00${account}\x00${TEST_PROFILE}\x00${TEST_CHECKPOINT}\x00${generation}\x00${revision}`)
    .digest('base64url');
  const expectedScope = createHmac('sha256', digest)
    .update(`lotus-wallet-link/v1\x00${account}\x00${TEST_PROFILE}\x00${TEST_CHECKPOINT}\x00${generation}\x00${revision}`)
    .digest('base64url');

  const actualEpoch = walletEpoch({ account, profile: TEST_PROFILE, checkpoint: TEST_CHECKPOINT, generation, revision });
  const actualScope = walletLinkScope({ profile: TEST_PROFILE, checkpoint: TEST_CHECKPOINT, account, generation, revision, digest });

  assert.equal(actualEpoch, expectedEpoch);
  assert.equal(actualEpoch.length, 43);
  assert.equal(actualScope, expectedScope);
  assert.equal(actualScope.length, 43);
});

test('action allowlist, field validation, address validation, CSRF, and body size limit', async () => {
  assert.deepEqual(Object.keys(MINING_ACTION_FIELDS).sort(), [
    'activate',
    'getminingjob',
    'getpoolinfo',
    'getpoolworker',
    'review',
    'start',
    'stop',
    'submitminingshare',
  ]);

  assert.equal(canonicalLotusAddress(VALID_TXPI, 'txpi'), VALID_TXPI);
  assert.equal(canonicalLotusAddress(VALID_TXPI.toUpperCase(), 'txpi'), VALID_TXPI);
  assert.equal(canonicalLotusAddress(VALID_RXPI, 'txpi'), null);
  assert.equal(canonicalLotusAddress(TYPE0_TXPI, 'txpi'), null);
  assert.equal(canonicalLotusAddress('not-an-address', 'txpi'), null);

  const ctx = { addressHrp: 'txpi', checkpoint: TEST_CHECKPOINT };
  // Disallowed action (internal-only revoke-wallet or arbitrary RPC)
  assert.ok(validateMiningPayload({ action: 'revoke-wallet' }, ctx).error);
  assert.ok(validateMiningPayload({ action: 'getblocktemplate' }, ctx).error);
  // Extra / missing fields
  assert.ok(validateMiningPayload({ action: 'review' }, ctx).error);
  assert.ok(validateMiningPayload({ action: 'review', address: VALID_TXPI, extra: 1 }, ctx).error);
  assert.ok(validateMiningPayload({ action: 'start', address: VALID_RXPI, checkpoint: TEST_CHECKPOINT, terms: {} }, ctx).error);
  assert.ok(validateMiningPayload({ action: 'start', address: VALID_TXPI, checkpoint: 'b'.repeat(64), terms: {} }, ctx).error);
  assert.ok(validateMiningPayload({ action: 'submitminingshare', sessionId: 's1', jobId: 'abc', nonce: '1' }, ctx).error);
  assert.ok(validateMiningPayload({ action: 'submitminingshare', sessionId: 's1', jobId: '1', nonce: '-5' }, ctx).error);

  const runtime = await miningRuntime({
    VASE_MINING_WORKER_ORIGIN: 'http://127.0.0.1:19999',
    VASE_MINING_WORKER_SECRET: TEST_SECRET,
  }, { profileId: TEST_PROFILE, checkpoint: TEST_CHECKPOINT, addressHrp: 'txpi' });
  const handle = createMiningProxyHandler(runtime, { origin: TEST_ORIGIN });

  // Cross-origin rejected
  const csrfRes = mockResponse();
  await handle(mockRequest({
    headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'review', address: VALID_TXPI }),
  }), csrfRes);
  assert.equal(csrfRes.statusCode, 403);

  // Sec-Fetch-Site: cross-site rejected
  const fetchSiteRes = mockResponse();
  await handle(mockRequest({
    headers: { origin: TEST_ORIGIN, 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'review', address: VALID_TXPI }),
  }), fetchSiteRes);
  assert.equal(fetchSiteRes.statusCode, 403);

  // Body > 8192 bytes rejected with 413 (via Content-Length)
  const bigHeaderRes = mockResponse();
  await handle(mockRequest({
    headers: {
      origin: TEST_ORIGIN,
      'content-type': 'application/json',
      'content-length': String(MAX_MINING_BODY_BYTES + 1),
    },
    body: '{}',
  }), bigHeaderRes);
  assert.equal(bigHeaderRes.statusCode, 413);

  // Body > 8192 bytes rejected with 413 (streaming without Content-Length)
  const bigStreamRes = mockResponse();
  await handle(mockRequest({
    headers: { origin: TEST_ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'review', address: 'x'.repeat(MAX_MINING_BODY_BYTES) }),
  }), bigStreamRes);
  assert.equal(bigStreamRes.statusCode, 413);

  // Non-POST rejected with 405
  const methodRes = mockResponse();
  await handle(mockRequest({ method: 'GET', url: '/mining/pool' }), methodRes);
  assert.equal(methodRes.statusCode, 405);
  assert.equal(methodRes.headers.allow, 'POST');
});

test('full mining lifecycle against mock /internal/mining/v1 worker; any gateway replica serves a started session', async () => {
  const received = [];
  const sessionId = 'd95cbe69-40e9-4b9b-9494-ad5aa7546b1c';
  const terms = { poolAddress: VALID_TXPI, feeBps: 100, operatorAddress: VALID_TXPI, window: 1000 };

  const mockWorker = await startMockWorker((req, res, envelope) => {
    received.push({
      url: req.url,
      authorization: req.headers.authorization,
      contentType: req.headers['content-type'],
      envelope,
    });
    const action = envelope.input.action;
    res.writeHead(200, { 'content-type': 'application/json' });
    if (action === 'review') {
      res.end(JSON.stringify({ address: envelope.address, checkpoint: envelope.checkpoint, terms }));
    } else if (action === 'start') {
      res.end(JSON.stringify({ sessionId, awaitingActivation: true, workerId: `${envelope.address}.vase` }));
    } else if (action === 'activate') {
      res.end(JSON.stringify({ activated: true }));
    } else if (action === 'getminingjob') {
      res.end(JSON.stringify({ job_id: '42' }));
    } else if (action === 'submitminingshare') {
      res.end(JSON.stringify({ accepted: true, block_found: false, accepted_shares: 1, rejected_shares: 0 }));
    } else if (action === 'stop') {
      res.end(JSON.stringify({ stopped: true }));
    } else {
      res.end(JSON.stringify({ ok: true }));
    }
  });

  try {
    const runtime = await miningRuntime({
      VASE_MINING_WORKER_ORIGIN: mockWorker.origin,
      VASE_MINING_WORKER_SECRET: TEST_SECRET,
    }, { profileId: TEST_PROFILE, checkpoint: TEST_CHECKPOINT, addressHrp: 'txpi' });
    const handle = createMiningProxyHandler(runtime, { origin: TEST_ORIGIN });
    // A second replica with the same configuration and no shared memory.
    const otherReplica = createMiningProxyHandler(runtime, { origin: TEST_ORIGIN });

    const post = async (body, { ip = '198.51.100.10', scope, replica = handle } = {}) => {
      const headers = {
        origin: TEST_ORIGIN,
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/json',
      };
      if (scope) headers[MINING_SCOPE_HEADER] = scope;
      const res = mockResponse();
      await replica(mockRequest({ headers, body: JSON.stringify(body), remoteAddress: ip }), res);
      return res;
    };

    // 1. review
    const reviewRes = await post({ action: 'review', address: VALID_TXPI });
    assert.equal(reviewRes.statusCode, 200);
    assert.equal(reviewRes.json.address, VALID_TXPI);
    assert.equal(received[0].url, '/internal/mining/v1');
    assert.equal(received[0].authorization, `Bearer ${TEST_SECRET}`);
    assert.deepEqual(received[0].envelope.input, { action: 'review' });
    assert.equal(received[0].envelope.account, deriveDirectMiningAccount(VALID_TXPI));
    assert.equal(
      received[0].envelope.epoch,
      walletEpoch({ account: deriveDirectMiningAccount(VALID_TXPI), profile: TEST_PROFILE, checkpoint: TEST_CHECKPOINT }),
    );
    assert.equal(received[0].envelope.scope.length, 43);

    // 2. start
    const startRes = await post({
      action: 'start',
      address: VALID_TXPI,
      checkpoint: TEST_CHECKPOINT,
      terms,
    });
    assert.equal(startRes.statusCode, 200);
    assert.equal(startRes.json.sessionId, sessionId);
    const issuedScope = startRes.headers[MINING_SCOPE_HEADER];
    const workerScope = received[1].envelope.scope;
    assert.equal(workerScope.length, 43);
    assert.equal(issuedScope.split('.')[2], workerScope);

    // 3. Without the issued session header nobody can use or stop the session
    const hijackRes = await post({ action: 'stop', sessionId }, { ip: '198.51.100.99' });
    assert.equal(hijackRes.statusCode, 409);
    assert.equal(hijackRes.json.code, 'mining-scope-changed');

    // 3b. The issued header works from a rotated source IP and on a replica that never saw Start
    const rotatedIpActivate = await post({ action: 'activate', sessionId }, { ip: '198.51.100.99', scope: issuedScope, replica: otherReplica });
    assert.equal(rotatedIpActivate.statusCode, 200);
    assert.equal(received[2].envelope.scope, workerScope);
    assert.equal(received[2].envelope.address, VALID_TXPI);
    assert.equal(received[2].envelope.account, received[1].envelope.account);
    assert.equal(received[2].envelope.epoch, received[1].envelope.epoch);

    // 4. A forged, altered, re-targeted or expired session header is rejected
    const [expires, , , mac] = issuedScope.split('.');
    for (const scope of [
      randomBytes(32).toString('base64url'),
      [expires, VALID_TXPI, randomBytes(32).toString('base64url'), mac].join('.'),
      [String(Number(expires) + 1), VALID_TXPI, workerScope, mac].join('.'),
    ]) {
      const badScopeRes = await post({ action: 'activate', sessionId }, { scope });
      assert.equal(badScopeRes.statusCode, 409);
      assert.equal(badScopeRes.json.code, 'mining-scope-changed');
    }
    const otherSession = await post({ action: 'activate', sessionId: 'another-session' }, { scope: issuedScope });
    assert.equal(otherSession.statusCode, 409);
    const lateHandle = createMiningProxyHandler(runtime, { origin: TEST_ORIGIN, now: () => Number(expires) });
    const late = await post({ action: 'activate', sessionId }, { scope: issuedScope, replica: lateHandle });
    assert.equal(late.statusCode, 409);
    assert.equal(received.length, 3);

    // 5. activate -> getminingjob -> submitminingshare -> stop
    const activateRes = await post({ action: 'activate', sessionId }, { scope: issuedScope });
    assert.equal(activateRes.statusCode, 200);
    assert.equal(received[3].envelope.scope, workerScope);

    const jobRes = await post({ action: 'getminingjob', sessionId }, { scope: issuedScope });
    assert.equal(jobRes.statusCode, 200);
    assert.equal(jobRes.json.job_id, '42');

    const shareRes = await post(
      { action: 'submitminingshare', sessionId, jobId: '42', nonce: '123456789' },
      { scope: issuedScope },
    );
    assert.equal(shareRes.statusCode, 200);
    assert.equal(shareRes.json.accepted, true);

    const stopRes = await post({ action: 'stop', sessionId }, { scope: issuedScope });
    assert.equal(stopRes.statusCode, 200);
    assert.equal(stopRes.json.stopped, true);

    // 6. The worker owns the session; the gateway relays the worker's stop
    assert.deepEqual(received.at(-1).envelope.input, { action: 'stop', sessionId });
  } finally {
    await mockWorker.close();
  }
});

test('per-IP sliding-window rate limiter enforces limit and recovers after window', async () => {
  const mockWorker = await startMockWorker((_req, res, envelope) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ address: envelope.address, checkpoint: envelope.checkpoint, terms: {} }));
  });

  try {
    let clock = 1_000_000;
    const runtime = await miningRuntime({
      VASE_MINING_WORKER_ORIGIN: mockWorker.origin,
      VASE_MINING_WORKER_SECRET: TEST_SECRET,
    }, { profileId: TEST_PROFILE, checkpoint: TEST_CHECKPOINT, addressHrp: 'txpi' });
    const handle = createMiningProxyHandler(runtime, {
      origin: TEST_ORIGIN,
      rateLimitWindowMs: 10_000,
      rateLimitMaxRequests: 3,
      now: () => clock,
    });

    const callFrom = async (ip) => {
      const res = mockResponse();
      await handle(mockRequest({
        headers: { origin: TEST_ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'review', address: VALID_TXPI }),
        remoteAddress: ip,
      }), res);
      return res;
    };

    assert.equal((await callFrom('203.0.113.1')).statusCode, 200);
    assert.equal((await callFrom('203.0.113.1')).statusCode, 200);
    assert.equal((await callFrom('203.0.113.1')).statusCode, 200);

    const blocked = await callFrom('203.0.113.1');
    assert.equal(blocked.statusCode, 429);
    assert.ok(Number(blocked.headers['retry-after']) >= 1);

    // Different IP is unaffected
    assert.equal((await callFrom('203.0.113.2')).statusCode, 200);

    // Advance past window
    clock += 10_001;
    assert.equal((await callFrom('203.0.113.1')).statusCode, 200);
  } finally {
    await mockWorker.close();
  }
});
