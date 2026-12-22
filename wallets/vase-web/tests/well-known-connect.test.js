import assert from 'node:assert/strict';
import test from 'node:test';
import {
  base64UrlEncode,
  derivePairingKeys,
  hexToBytes,
  utf8Bytes,
} from '@givelotus/browser-connect';
import {
  MAX_WELL_KNOWN_CONNECT_BYTES,
  createLiveGateway,
  handleWellKnownConnectRequest,
  isBlockedIpAddress,
  parseWellKnownOrigin,
} from '../scripts/live-server.mjs';
import { verifyWellKnownDomainAttestation } from '../src/relay-wallet-session.js';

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
    json() { return JSON.parse(String(body)); },
  };
}

function makeStreamingResponse({ status = 200, contentType = 'application/json', headers = {}, chunks = [] }) {
  const headerMap = new Map();
  if (contentType !== null) headerMap.set('content-type', contentType);
  for (const [k, v] of Object.entries(headers)) {
    headerMap.set(k.toLowerCase(), v);
  }
  let idx = 0;
  let cancelled = false;
  return {
    status,
    headers: {
      get(name) {
        return headerMap.get(name.toLowerCase()) ?? null;
      },
    },
    body: {
      getReader() {
        return {
          async read() {
            if (cancelled || idx >= chunks.length) return { done: true, value: undefined };
            const value = chunks[idx++];
            return { done: false, value };
          },
          async cancel() {
            cancelled = true;
          },
          releaseLock() {},
        };
      },
      async cancel() {
        cancelled = true;
      },
    },
    get cancelled() { return cancelled; },
  };
}

test('isBlockedIpAddress blocks private, loopback, link-local, CGNAT, metadata, multicast, and IPv6 special ranges', () => {
  const blocked = [
    '0.0.0.0',
    '10.0.0.1',
    '10.255.255.255',
    '100.64.0.1',
    '100.127.255.254',
    '127.0.0.1',
    '127.0.1.1',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.0.1',
    '192.168.1.1',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '[::1]',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'fe80::1%en0',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
    '::ffff:10.0.0.1',
    '::ffff:7f00:1',
    '64:ff9b::10.0.0.1',
    'not-an-ip',
    '',
  ];
  for (const ip of blocked) {
    assert.equal(isBlockedIpAddress(ip), true, `expected ${ip} to be blocked`);
  }

  const allowed = [
    '93.184.216.34',
    '1.1.1.1',
    '104.21.44.10',
    '100.63.255.255',
    '100.128.0.1',
    '172.15.255.255',
    '172.32.0.1',
    '2606:2800:220:1:248:1893:25c8:1946',
    '2606:4700:4700::1111',
    '::ffff:93.184.216.34',
  ];
  for (const ip of allowed) {
    assert.equal(isBlockedIpAddress(ip), false, `expected ${ip} to be allowed`);
  }
});

test('parseWellKnownOrigin enforces strict https:// origin and rejects SSRF literals', () => {
  const ok = parseWellKnownOrigin('https://xpi.win');
  assert.equal(ok.ok, true);
  assert.equal(ok.origin, 'https://xpi.win');
  assert.equal(ok.hostname, 'xpi.win');

  const okWithPort = parseWellKnownOrigin('https://padmaswap.lotus.net:8443');
  assert.equal(okWithPort.ok, true);
  assert.equal(okWithPort.origin, 'https://padmaswap.lotus.net:8443');

  // Invalid origins -> 400
  const invalid400 = [
    'http://xpi.win',
    'https://xpi.win/',
    'https://xpi.win/path',
    'https://xpi.win?foo=1',
    'https://xpi.win#frag',
    'https://user:pass@xpi.win',
    'https://metadata',
    'https://93.184.216.34',
    'javascript:alert(1)',
    '',
  ];
  for (const raw of invalid400) {
    const res = parseWellKnownOrigin(raw);
    assert.equal(res.ok, false, `expected ${raw} to fail`);
    assert.equal(res.status, 400, `expected ${raw} to return 400`);
  }

  // SSRF / private / loopback origins -> 403
  const ssrf403 = [
    'https://localhost',
    'https://sub.localhost',
    'https://127.0.0.1',
    'https://169.254.169.254',
    'https://10.0.0.1',
    'https://192.168.1.1',
    'https://[::1]',
    'https://[fc00::1]',
    'https://[fe80::1]',
  ];
  for (const raw of ssrf403) {
    const res = parseWellKnownOrigin(raw);
    assert.equal(res.ok, false, `expected ${raw} to fail`);
    assert.equal(res.status, 403, `expected ${raw} to return 403`);
  }

  // Public IP literal allowed only when explicitly enabled (tests)
  const ipAllowed = parseWellKnownOrigin('https://93.184.216.34', { allowIpLiterals: true });
  assert.equal(ipAllowed.ok, true);
  assert.equal(ipAllowed.isIpLiteral, true);
});

test('GET /api/v1/well-known-connect fetches valid Ed25519 doc, strips headers/extra fields, and keeps strict CSP', async () => {
  const seenCalls = [];
  const gateway = createLiveGateway({
    output: 'dist-live',
    readIdentity: async () => ({ network: 'testnet' }),
    fetchChronik: async () => new Response('ok'),
    wellKnownLookup: async (hostname, opts) => {
      assert.equal(hostname, 'xpi.win');
      assert.deepEqual(opts, { all: true });
      return [{ address: '104.21.44.10', family: 4 }];
    },
    wellKnownFetch: async (url, init) => {
      seenCalls.push({ url, init });
      return makeStreamingResponse({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        headers: {
          'set-cookie': 'session=secret; HttpOnly',
          'x-upstream-secret': 'leak-me',
        },
        chunks: [
          Buffer.from(JSON.stringify({
            version: 1,
            extraField: 'should-not-leak',
            keys: [{ kid: 'k1', alg: 'Ed25519', publicKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', extraKeyField: 1 }],
          })),
        ],
      });
    },
  });

  const res = createMockResponse();
  await gateway(
    {
      method: 'GET',
      url: '/api/v1/well-known-connect?origin=' + encodeURIComponent('https://xpi.win'),
      headers: { host: 'wallet.lotus.net', 'sec-fetch-site': 'same-origin' },
    },
    res,
    () => { throw new Error('should not fall through'); },
    'https://wallet.lotus.net',
    null,
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'application/json');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['set-cookie'], undefined);
  assert.equal(res.headers['x-upstream-secret'], undefined);

  // Strict connect-src CSP remains intact (does not allow arbitrary https: or xpi.win)
  const csp = res.headers['content-security-policy'];
  assert.ok(csp.includes("connect-src 'self' wss://relay.lotus.net"));
  assert.equal(csp.includes('xpi.win'), false);

  assert.deepEqual(res.json(), {
    version: 1,
    keys: [{ kid: 'k1', alg: 'Ed25519', publicKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }],
  });

  assert.equal(seenCalls.length, 1);
  assert.equal(seenCalls[0].url, 'https://xpi.win/.well-known/lotus-connect.json');
  assert.equal(seenCalls[0].init.method, 'GET');
  assert.equal(seenCalls[0].init.redirect, 'error');
  assert.equal(seenCalls[0].init.headers.accept, 'application/json');
  assert.ok(seenCalls[0].init.signal instanceof AbortSignal);
});

test('handleWellKnownConnectRequest enforces SSRF DNS blocks, size cap, redirects, and schema validation', async () => {
  // 1. DNS resolving to private / loopback / metadata / IPv6 ULA/link-local/mapped -> 403, fetch never called
  const privateDnsCases = [
    [{ address: '127.0.0.1', family: 4 }],
    [{ address: '169.254.169.254', family: 4 }],
    [{ address: '10.0.0.5', family: 4 }],
    [{ address: '192.168.1.1', family: 4 }],
    [{ address: '100.64.1.2', family: 4 }],
    [{ address: '::1', family: 6 }],
    [{ address: 'fc00::1', family: 6 }],
    [{ address: 'fe80::1', family: 6 }],
    [{ address: '::ffff:127.0.0.1', family: 6 }],
    // Mixed public + private DNS answer must still reject!
    [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.1', family: 4 }],
  ];
  for (const records of privateDnsCases) {
    let fetched = false;
    const res = createMockResponse();
    await handleWellKnownConnectRequest(
      { method: 'GET', url: '/api/v1/well-known-connect?origin=https%3A%2F%2Fevil.example' },
      res,
      {
        lookup: async () => records,
        fetchUpstream: async () => {
          fetched = true;
          throw new Error('must not fetch');
        },
      },
    );
    assert.equal(res.statusCode, 403, `expected 403 for DNS ${JSON.stringify(records)}`);
    assert.equal(fetched, false);
  }

  const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];

  // 2. Redirect error (fetch with redirect: 'error' rejects) -> 502
  {
    const res = createMockResponse();
    await handleWellKnownConnectRequest(
      { method: 'GET', url: '/api/v1/well-known-connect?origin=https%3A%2F%2Fredirect.example' },
      res,
      {
        lookup: publicLookup,
        fetchUpstream: async (_url, init) => {
          assert.equal(init.redirect, 'error');
          throw new TypeError('unexpected redirect');
        },
      },
    );
    assert.equal(res.statusCode, 502);
  }

  // 3. Upstream 404 -> 404
  {
    const res = createMockResponse();
    await handleWellKnownConnectRequest(
      { method: 'GET', url: '/api/v1/well-known-connect?origin=https%3A%2F%2Fmissing.example' },
      res,
      {
        lookup: publicLookup,
        fetchUpstream: async () => makeStreamingResponse({ status: 404, contentType: 'text/plain', chunks: [] }),
      },
    );
    assert.equal(res.statusCode, 404);
  }

  // 4. >8KB body (streaming without content-length) -> 502 and stream cancelled
  {
    const oversized = makeStreamingResponse({
      status: 200,
      contentType: 'application/json',
      chunks: [Buffer.alloc(5_000, 0x61), Buffer.alloc(MAX_WELL_KNOWN_CONNECT_BYTES, 0x61)],
    });
    const res = createMockResponse();
    await handleWellKnownConnectRequest(
      { method: 'GET', url: '/api/v1/well-known-connect?origin=https%3A%2F%2Fhuge.example' },
      res,
      {
        lookup: publicLookup,
        fetchUpstream: async () => oversized,
      },
    );
    assert.equal(res.statusCode, 502);
    assert.equal(oversized.cancelled, true);
  }

  // 5. >8KB declared content-length -> 502
  {
    const res = createMockResponse();
    await handleWellKnownConnectRequest(
      { method: 'GET', url: '/api/v1/well-known-connect?origin=https%3A%2F%2Fhuge-cl.example' },
      res,
      {
        lookup: publicLookup,
        fetchUpstream: async () => makeStreamingResponse({
          status: 200,
          contentType: 'application/json',
          headers: { 'content-length': String(MAX_WELL_KNOWN_CONNECT_BYTES + 1) },
          chunks: [],
        }),
      },
    );
    assert.equal(res.statusCode, 502);
  }

  // 6. Non-JSON Content-Type -> 502
  {
    const res = createMockResponse();
    await handleWellKnownConnectRequest(
      { method: 'GET', url: '/api/v1/well-known-connect?origin=https%3A%2F%2Fhtml.example' },
      res,
      {
        lookup: publicLookup,
        fetchUpstream: async () => makeStreamingResponse({
          status: 200,
          contentType: 'text/html',
          chunks: [Buffer.from('<html></html>')],
        }),
      },
    );
    assert.equal(res.statusCode, 502);
  }

  // 7. Invalid JSON and invalid schemas -> 502
  const invalidPayloads = [
    '{not-json',
    JSON.stringify({ version: 2, keys: [{ kid: 'k1', alg: 'Ed25519', publicKey: 'abc' }] }),
    JSON.stringify({ version: 1, keys: [] }),
    JSON.stringify({ version: 1, keys: [{ kid: 'k1', alg: 'RS256', publicKey: 'abc' }] }),
    JSON.stringify({ version: 1, keys: [{ kid: '', alg: 'Ed25519', publicKey: 'abc' }] }),
    JSON.stringify({ version: 1, keys: [{ kid: 'k1', alg: 'Ed25519' }] }),
  ];
  for (const payload of invalidPayloads) {
    const res = createMockResponse();
    await handleWellKnownConnectRequest(
      { method: 'GET', url: '/api/v1/well-known-connect?origin=https%3A%2F%2Fbad.example' },
      res,
      {
        lookup: publicLookup,
        fetchUpstream: async () => makeStreamingResponse({
          status: 200,
          contentType: 'application/json',
          chunks: [Buffer.from(payload)],
        }),
      },
    );
    assert.equal(res.statusCode, 502, `expected 502 for invalid payload ${payload}`);
  }

  // 8. Non-GET method -> 405
  {
    const res = createMockResponse();
    await handleWellKnownConnectRequest(
      { method: 'POST', url: '/api/v1/well-known-connect?origin=https%3A%2F%2Fxpi.win' },
      res,
      { lookup: publicLookup },
    );
    assert.equal(res.statusCode, 405);
    assert.equal(res.headers.allow, 'GET');
  }
});

test('verifyWellKnownDomainAttestation verifies Ed25519 signature via same-origin proxy path', async () => {
  const kp = await globalThis.crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const rawPub = new Uint8Array(await globalThis.crypto.subtle.exportKey('raw', kp.publicKey));
  const origin = 'https://xpi.win';
  const symKey = hexToBytes('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f');
  const { pairTopicBytes } = derivePairingKeys(symKey);
  const dappPubBytes = hexToBytes('aa'.repeat(32));

  const originBytes = utf8Bytes(origin);
  const prefix = utf8Bytes('lotus-relay/v1/domain-attest');
  const msg = new Uint8Array(prefix.length + pairTopicBytes.length + dappPubBytes.length + 2 + originBytes.length);
  let off = 0;
  msg.set(prefix, off); off += prefix.length;
  msg.set(pairTopicBytes, off); off += pairTopicBytes.length;
  msg.set(dappPubBytes, off); off += dappPubBytes.length;
  msg[off] = (originBytes.length >>> 8) & 0xff;
  msg[off + 1] = originBytes.length & 0xff;
  off += 2;
  msg.set(originBytes, off);
  const sigBytes = new Uint8Array(await globalThis.crypto.subtle.sign('Ed25519', kp.privateKey, msg));

  // Wire client verifyWellKnownDomainAttestation -> live-server createLiveGateway -> upstream mock
  const gateway = createLiveGateway({
    output: 'dist-live',
    readIdentity: async () => ({ network: 'testnet' }),
    fetchChronik: async () => new Response('ok'),
    wellKnownLookup: async () => [{ address: '104.21.44.10', family: 4 }],
    wellKnownFetch: async (url) => {
      assert.equal(url, 'https://xpi.win/.well-known/lotus-connect.json');
      return makeStreamingResponse({
        status: 200,
        contentType: 'application/json',
        chunks: [
          Buffer.from(JSON.stringify({
            version: 1,
            keys: [{ kid: 'xpi-2026', alg: 'Ed25519', publicKey: base64UrlEncode(rawPub) }],
          })),
        ],
      });
    },
  });

  const fetchedUrls = [];
  const proxyFetch = async (url) => {
    fetchedUrls.push(url);
    const res = createMockResponse();
    await gateway(
      {
        method: 'GET',
        url,
        headers: { host: 'wallet.lotus.net', 'sec-fetch-site': 'same-origin' },
      },
      res,
      () => { throw new Error('unexpected fallthrough'); },
      'https://wallet.lotus.net',
      null,
    );
    return {
      status: res.statusCode,
      headers: { get: (k) => res.headers[k.toLowerCase()] ?? null },
      json: async () => res.json(),
    };
  };

  const verified = await verifyWellKnownDomainAttestation({
    domainAttestation: {
      origin,
      keyId: 'xpi-2026',
      signature: base64UrlEncode(sigBytes),
    },
    pairTopicBytes,
    dappPubBytes,
    fetchFn: proxyFetch,
    wellKnownProxyPath: '/api/v1/well-known-connect',
  });

  assert.deepEqual(fetchedUrls, ['/api/v1/well-known-connect?origin=https%3A%2F%2Fxpi.win']);
  assert.deepEqual(verified, {
    kind: 'domain-attested',
    origin: 'https://xpi.win',
    keyId: 'xpi-2026',
  });

  // Auto-defaults to same-origin proxy when globalThis.location is https: and globalThis.fetch is used
  const origLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  const origFetch = globalThis.fetch;
  try {
    Object.defineProperty(globalThis, 'location', {
      value: { protocol: 'https:', hostname: 'wallet.lotus.net' },
      configurable: true,
    });
    const autoUrls = [];
    globalThis.fetch = async (url) => {
      autoUrls.push(url);
      return proxyFetch(url);
    };
    const autoVerified = await verifyWellKnownDomainAttestation({
      domainAttestation: {
        origin,
        keyId: 'xpi-2026',
        signature: base64UrlEncode(sigBytes),
      },
      pairTopicBytes,
      dappPubBytes,
    });
    assert.deepEqual(autoUrls, ['/api/v1/well-known-connect?origin=https%3A%2F%2Fxpi.win']);
    assert.deepEqual(autoVerified, {
      kind: 'domain-attested',
      origin: 'https://xpi.win',
      keyId: 'xpi-2026',
    });

    // Extension origins keep direct fetch
    Object.defineProperty(globalThis, 'location', {
      value: { protocol: 'chrome-extension:', hostname: 'abcdefghijklmnopabcdefghijklmnop' },
      configurable: true,
    });
    const extUrls = [];
    globalThis.fetch = async (url) => {
      extUrls.push(url);
      return {
        status: 200,
        headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
        json: async () => ({
          version: 1,
          keys: [{ kid: 'xpi-2026', alg: 'Ed25519', publicKey: base64UrlEncode(rawPub) }],
        }),
      };
    };
    const extVerified = await verifyWellKnownDomainAttestation({
      domainAttestation: {
        origin,
        keyId: 'xpi-2026',
        signature: base64UrlEncode(sigBytes),
      },
      pairTopicBytes,
      dappPubBytes,
    });
    assert.deepEqual(extUrls, ['https://xpi.win/.well-known/lotus-connect.json']);
    assert.deepEqual(extVerified, {
      kind: 'domain-attested',
      origin: 'https://xpi.win',
      keyId: 'xpi-2026',
    });
  } finally {
    globalThis.fetch = origFetch;
    if (origLocation) {
      Object.defineProperty(globalThis, 'location', origLocation);
    } else {
      delete globalThis.location;
    }
  }
});
