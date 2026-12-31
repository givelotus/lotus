import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:https';
import { connect, createSecureServer } from 'node:http2';
import { Readable } from 'node:stream';
import { sharedAccountBuildMarker, sharedAccountRuntime, sharedRoute,
  trustedVisitor, proxySharedAccount, allowQualifiedBroadcast, exactRequestHost } from '../scripts/shared-account-proxy.mjs';

test('shared accounts are qualified by the hosted wallet build and exact route', () => {
  assert.equal(sharedAccountBuildMarker({}), null);
  assert.throws(() => sharedAccountBuildMarker({ VITE_VASE_SHARED_ACCOUNT: '1' }));
  assert.equal(sharedAccountBuildMarker({
    VITE_VASE_SHARED_ACCOUNT: '1', VITE_VASE_HOSTED_TESTNET: '1', VITE_VASE_HOSTED_PAYMENTS: '1',
  }), '<meta name="vase-shared-account" content="1">');
  assert.equal(sharedRoute('POST', '/api/auth/opaque/login/finish'), 'auth');
  assert.equal(sharedRoute('POST', '/api/auth/opaque/register/cancel'), 'auth');
  assert.equal(sharedRoute('GET', '/api/auth/sessions'), 'auth');
  assert.equal(sharedRoute('POST', '/api/auth/sessions/revoke'), 'auth');
  assert.equal(sharedRoute('POST', '/api/auth/passkey/login/begin'), 'auth');
  assert.equal(sharedRoute('POST', '/api/auth/passkey/login/finish'), 'auth');
  assert.equal(sharedRoute('POST', '/api/auth/passkey/register/begin'), 'auth');
  assert.equal(sharedRoute('POST', '/api/auth/passkey/register/finish'), 'auth');
  assert.equal(sharedRoute('GET', '/api/auth/passkey/list'), 'auth');
  assert.equal(sharedRoute('POST', '/api/auth/passkey/remove'), 'auth');
  assert.equal(sharedRoute('GET', '/api/member'), null);
  assert.equal(sharedRoute('GET', '/api/member', true), 'auth');
  assert.equal(sharedRoute('GET', '/api/v1/backup-profiles'), 'backup');
  for (const p of ['/api/internal/vase-assertion/introspect', '/api/auth/unregistered',
    '/api/auth/opaque/login/finish?scope=other', '/api/auth/%6fpaque/login/finish']) {
    assert.equal(sharedRoute('POST', p), null);
  }
});

test('authority must match the exact browser host for HTTP/1.1 and HTTP/2', () => {
  const expected = 'localhost:18443';
  assert.equal(exactRequestHost({ httpVersionMajor: 1, headers: { host: expected } }, expected), true);
  assert.equal(exactRequestHost({ httpVersionMajor: 2, headers: { ':authority': expected } }, expected), true);
  assert.equal(exactRequestHost({ httpVersionMajor: 2, headers: { ':authority': expected, host: expected } }, expected), true);
  for (const req of [
    { httpVersionMajor: 2, headers: { ':authority': expected, host: 'other.test' } },
    { httpVersionMajor: 2, headers: { host: expected } },
    { httpVersionMajor: 2, headers: { ':authority': [expected] } },
    { httpVersionMajor: 1, headers: { ':authority': expected } },
    { httpVersionMajor: 1, headers: { host: expected, ':authority': expected } },
    { httpVersionMajor: 1, headers: { host: expected }, rawHeaders: ['Host', expected, 'host', expected] },
  ]) assert.equal(exactRequestHost(req, expected), false);
});

test('stage primary and secondary listeners share the no-broadcast environment policy', () => {
  assert.equal(allowQualifiedBroadcast(null), true); // legacy release
  assert.equal(allowQualifiedBroadcast({ mode: 'prod' }), true);
  assert.equal(allowQualifiedBroadcast({ mode: 'stage' }), false);
  assert.equal(allowQualifiedBroadcast({ mode: 'local' }), false);
});

test('only the connected client and pinned forwarding rule are trusted from the GFE', () => {
  const r = {
    socket: { remoteAddress: '::ffff:35.191.4.7' },
    headers: { 'x-forwarded-for': '198.51.100.77, 203.0.113.8, 192.0.2.11', 'x-lotus-client-ip': '198.51.100.19' },
  };
  assert.equal(trustedVisitor(r, 'prod', '192.0.2.11'), '203.0.113.8');
  assert.equal(trustedVisitor(r, 'prod', '192.0.2.13'), '');
  assert.equal(trustedVisitor({ ...r, socket: { remoteAddress: '127.0.0.1' } }, 'prod', '192.0.2.11'), '');
  assert.equal(trustedVisitor({ ...r, socket: { remoteAddress: '127.0.0.1' } }, 'local'), '127.0.0.1');
});

function request(method, url, headers, body = '') {
  return Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {
    method, url, headers, socket: { remoteAddress: '127.0.0.1' },
  });
}
function response() {
  return {
    writeHead(code, headers) { this.code = code; this.headers = headers; },
    end(payload) { this.payload = String(payload); },
  };
}
async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server.address().port;
}
test('private HTTPS BFF binds authority, strips unrelated client headers, rejects redirects', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vase-account-proxy-'));
  const keyFile = join(dir, 'key.pem'), certFile = join(dir, 'cert.pem');
  let server;
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-keyout', keyFile, '-out', certFile, '-days', '1', '-subj', '/CN=localhost',
      '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { stdio: 'ignore' });
    const key = await readFile(keyFile), cert = await readFile(certFile);
    let observed;
    let redirect = false;
    let upstreamStatus = 200;
    server = createServer({ key, cert }, async (req, res) => {
      const parts = [];
      for await (const chunk of req) parts.push(chunk);
      observed = { headers: req.headers, url: req.url, body: Buffer.concat(parts).toString() };
      if (redirect) { res.writeHead(302, { location: '/elsewhere' }).end(); return; }
      if (upstreamStatus === 503) {
        res.writeHead(503, { 'content-type': 'application/json' }).end('{"error":"internal-corrupt-detail"}');
        return;
      }
      if (upstreamStatus === 404) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('404 page not found\n');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': [
        '__Host-lotus.citizens_session=abc; Path=/; HttpOnly; Secure; SameSite=Strict',
        '__Host-lotus.passkey_ceremony=good; Path=/; HttpOnly; Secure; SameSite=Strict',
        '__Host-lotus.passkey_ceremony=invalid; Path=/; HttpOnly; Secure; SameSite=Lax',
        'unrelated=xyz; Domain=localhost',
      ] }).end('{}');
    });
    const upstream = 'https://127.0.0.1:' + await listen(server);
    const edge = Buffer.alloc(32, 11).toString('base64url');
    const env = { VASE_SHARED_ACCOUNT_ENABLED: '1', VASE_ACCOUNT_ENV: 'local',
      VASE_ACCOUNT_LOCAL_QUALIFICATION: '1', VASE_ACCOUNT_ORIGIN: 'https://localhost:18443',
      VASE_ACCOUNT_TLS_CERT: certFile, VASE_ACCOUNT_TLS_KEY: keyFile,
      VASE_ACCOUNT_AUTH_ORIGIN: upstream, VASE_BACKUP_ORIGIN: upstream,
      VASE_ACCOUNT_EDGE_SECRET: edge, VASE_ACCOUNT_UPSTREAM_HOST: 'citizens.internal.test',
      VASE_ACCOUNT_AUTH_CA_FILE: certFile, VASE_BACKUP_CA_FILE: certFile };
    const context = { hosted: true, paymentMarker: 'qualified', bindHost: '127.0.0.1', port: 18443 };
    const runtime = await sharedAccountRuntime(env, context);
    await assert.rejects(sharedAccountRuntime(env, { ...context, bindHost: '0.0.0.0' }));
    await assert.rejects(sharedAccountRuntime({ ...env, VASE_ACCOUNT_AUTH_ORIGIN: 'https://external.invalid:4430' }, context));
    const body = '{"sample":true}';
    const headers = { host: 'localhost:18443', origin: env.VASE_ACCOUNT_ORIGIN,
      'content-type': 'application/json', 'content-length': String(body.length),
      'x-lotus-citizens-edge': 'untrusted', 'x-lotus-client-ip': '198.51.100.9',
      'x-forwarded-for': '198.51.100.9', cookie: 'unrelated=xyz; __Host-lotus.citizens_session=abc; __Host-lotus.passkey_ceremony=good',
      authorization: 'Bearer not-for-citizens' };
    let out = response();
    await proxySharedAccount(request('POST', '/api/auth/opaque/login/finish', headers, body), out, runtime);
    assert.equal(out.code, 200);
    assert.equal(observed.body, body);
    assert.equal(observed.headers.host, env.VASE_ACCOUNT_UPSTREAM_HOST);
    assert.equal(observed.headers['x-lotus-citizens-edge'], edge);
    assert.equal(observed.headers['x-lotus-client-ip'], '127.0.0.1');
    assert.equal(observed.headers['x-forwarded-for'], undefined);
    assert.equal(observed.headers.authorization, undefined);
    assert.equal(observed.headers.cookie, '__Host-lotus.citizens_session=abc; __Host-lotus.passkey_ceremony=good');
    assert.equal(out.headers['set-cookie'].length, 2);
    assert.equal(out.headers['cache-control'], 'no-store');
    out = response();
    await proxySharedAccount(request('GET', '/api/v1/backup-profiles', headers), out, runtime);
    assert.equal(out.code, 200);
    assert.equal(observed.headers.authorization, headers.authorization);
    assert.equal(observed.headers.cookie, undefined);
    assert.equal(observed.headers['x-lotus-citizens-edge'], undefined);
    assert.equal(out.headers['set-cookie'], undefined);
    for (const invalid of [
      request('POST', '/api/auth/opaque/login/finish', { ...headers, origin: 'https://other.invalid' }, body),
      request('POST', '/api/internal/vase-assertion/introspect', headers, body),
    ]) {
      const rejected = response();
      await proxySharedAccount(invalid, rejected, runtime);
      assert.ok([403, 404].includes(rejected.code));
    }
    // An actual HTTP/2 TLS client (as Chromium uses under Vite HTTPS)
    // has :authority but no Host. The same exact gate handles static and
    // auth traffic; only canonical HTTP/1.1 headers reach private upstream.
    let client;
    const h2 = createSecureServer({ key, cert }, (req, res) => {
      assert.equal(req.httpVersionMajor, 2);
      assert.equal(req.headers.host, undefined);
      void proxySharedAccount(req, res, runtime);
    });
    try {
      const h2Port = await listen(h2);
      client = connect('https://127.0.0.1:' + h2Port, { ca: cert });
      const received = await new Promise((resolve, reject) => {
        const stream = client.request({ ':method': 'GET', ':path': '/api/auth/account',
          ':authority': 'localhost:18443', origin: env.VASE_ACCOUNT_ORIGIN });
        stream.on('error', reject);
        stream.on('response', resolve);
        stream.resume();
        stream.end();
      });
      assert.equal(received[':status'], 200);
      assert.equal(observed.headers[':authority'], undefined);
      assert.equal(observed.headers.host, env.VASE_ACCOUNT_UPSTREAM_HOST);
    } finally {
      client?.close();
      await new Promise(resolve => h2.close(resolve));
    }
    redirect = true;
    out = response();
    await proxySharedAccount(request('GET', '/api/auth/account', headers), out, runtime);
    assert.equal(out.code, 502);
    redirect = false;
    upstreamStatus = 503;
    out = response();
    await proxySharedAccount(request('GET', '/api/v1/backups/default/00000000-0000-4000-8000-000000000001', headers), out, runtime);
    assert.equal(out.code, 503);
    assert.equal(out.headers['cache-control'], 'no-store');
    assert.equal(JSON.parse(out.payload).error, 'Backup service unavailable.');
    out = response();
    await proxySharedAccount(request('GET', '/api/auth/account', headers), out, runtime);
    assert.equal(out.code, 502);
    upstreamStatus = 404;
    out = response();
    await proxySharedAccount(request('POST', '/api/auth/passkey/login/begin', headers, '{}'), out, runtime);
    assert.equal(out.code, 404);
    assert.equal(JSON.parse(out.payload).error, 'Passkey sign-in is not enabled on the Lotus account service.');

    const prodRuntime = await sharedAccountRuntime({
      VASE_SHARED_ACCOUNT_ENABLED: '1',
      VASE_ACCOUNT_ENV: 'prod',
      VASE_ACCOUNT_GATEWAY_IP: '136.82.142.135',
      VASE_ACCOUNT_AUTH_ORIGIN: 'https://citizens-account-private.lotus-staging.svc.cluster.local:8443',
      VASE_BACKUP_ORIGIN: 'https://vase-backup.lotus-staging.svc.cluster.local:8080',
      VASE_ACCOUNT_EDGE_SECRET: Buffer.alloc(32, 7).toString('base64url'),
      VASE_ACCOUNT_UPSTREAM_HOST: 'citizens-origin.lotus.net,wallet.lotus.net',
      VASE_ACCOUNT_AUTH_CA_FILE: certFile,
      VASE_BACKUP_CA_FILE: certFile,
    }, { hosted: true, paymentMarker: true, bindHost: '0.0.0.0', port: 8080 });
    assert.equal(prodRuntime.upstreamHost, 'wallet.lotus.net');
    await assert.rejects(() => sharedAccountRuntime({
      VASE_SHARED_ACCOUNT_ENABLED: '1',
      VASE_ACCOUNT_ENV: 'prod',
      VASE_ACCOUNT_GATEWAY_IP: '136.82.142.135',
      VASE_ACCOUNT_AUTH_ORIGIN: 'https://citizens-account-private.lotus-staging.svc.cluster.local:8443',
      VASE_BACKUP_ORIGIN: 'https://vase-backup.lotus-staging.svc.cluster.local:8080',
      VASE_ACCOUNT_EDGE_SECRET: Buffer.alloc(32, 7).toString('base64url'),
      VASE_ACCOUNT_UPSTREAM_HOST: 'citizens-origin.lotus.net,',
      VASE_ACCOUNT_AUTH_CA_FILE: certFile,
      VASE_BACKUP_CA_FILE: certFile,
    }, { hosted: true, paymentMarker: true, bindHost: '0.0.0.0', port: 8080 }), /Invalid shared account edge credentials/);

    // Extension CORS for Bearer-only /api/v1/backup-profiles and /api/v1/backups* ONLY.
    upstreamStatus = 200;
    const backupPath = '/api/v1/backups/default/00000000-0000-4000-8000-000000000001';
    for (const extOrigin of [
      'chrome-extension://abcdefghijklmnopabcdefghijklmnop',
      'safari-web-extension://A1B2C3D4-E5F6-7890-ABCD-EF1234567890',
      'tauri://localhost',
      'http://tauri.localhost',
      'https://tauri.localhost',
    ]) {
      // Preflight OPTIONS on backup routes returns 204 + exact CORS headers
      out = response();
      await proxySharedAccount(
        request('OPTIONS', '/api/v1/backup-profiles', { host: 'localhost:18443', origin: extOrigin }),
        out,
        runtime,
      );
      assert.equal(out.code, 204);
      assert.equal(out.headers['access-control-allow-origin'], extOrigin);
      assert.equal(out.headers['access-control-allow-methods'], 'GET, PUT, DELETE, OPTIONS');
      assert.equal(out.headers['access-control-allow-headers'], 'authorization, content-type');
      assert.equal(out.headers.vary, 'Origin');

      // GET /api/v1/backup-profiles forwards Bearer token, strips cookies, attaches CORS headers
      observed = null;
      out = response();
      await proxySharedAccount(
        request('GET', '/api/v1/backup-profiles', {
          host: 'localhost:18443',
          origin: extOrigin,
          authorization: 'Bearer ext-backup-token-123',
          cookie: '__Host-lotus.citizens_session=must-be-stripped',
        }),
        out,
        runtime,
      );
      assert.equal(out.code, 200);
      assert.equal(observed.headers.authorization, 'Bearer ext-backup-token-123');
      assert.equal(observed.headers.cookie, undefined);
      assert.equal(out.headers['access-control-allow-origin'], extOrigin);
      assert.equal(out.headers.vary, 'Origin');

      // PUT /api/v1/backups/<profile>/<uuid> forwards Bearer token + body, strips cookies, attaches CORS headers
      observed = null;
      out = response();
      await proxySharedAccount(
        request('PUT', backupPath, {
          host: 'localhost:18443',
          origin: extOrigin,
          'content-type': 'application/json',
          'content-length': String(body.length),
          authorization: 'Bearer ext-backup-token-put',
          cookie: '__Host-lotus.citizens_session=must-be-stripped',
        }, body),
        out,
        runtime,
      );
      assert.equal(out.code, 200);
      assert.equal(observed.headers.authorization, 'Bearer ext-backup-token-put');
      assert.equal(observed.headers.cookie, undefined);
      assert.equal(out.headers['access-control-allow-origin'], extOrigin);

      // DELETE /api/v1/backups/<profile>/<uuid> works from extension origin
      observed = null;
      out = response();
      await proxySharedAccount(
        request('DELETE', backupPath, {
          host: 'localhost:18443',
          origin: extOrigin,
          'content-type': 'application/json',
          'content-length': String(body.length),
          authorization: 'Bearer ext-backup-token-del',
        }, body),
        out,
        runtime,
      );
      assert.equal(out.code, 200);
      assert.equal(out.headers['access-control-allow-origin'], extOrigin);

      // /api/auth/* MUST remain strictly blocked from extension origins (OPTIONS, GET, POST)
      for (const [m, p, b] of [
        ['OPTIONS', '/api/auth/account', ''],
        ['GET', '/api/auth/account', ''],
        ['POST', '/api/auth/opaque/login/finish', body],
      ]) {
        out = response();
        await proxySharedAccount(
          request(m, p, {
            host: 'localhost:18443',
            origin: extOrigin,
            ...(b ? { 'content-type': 'application/json', 'content-length': String(b.length) } : {}),
          }, b),
          out,
          runtime,
        );
        assert.ok([403, 404].includes(out.code), `${m} ${p} from ${extOrigin} should be rejected, got ${out.code}`);
        assert.equal(out.headers?.['access-control-allow-origin'], undefined);
      }
    }

    // Non-extension cross-origin on /api/v1/backup-profiles must still be rejected
    out = response();
    await proxySharedAccount(
      request('GET', '/api/v1/backup-profiles', {
        host: 'localhost:18443',
        origin: 'https://evil.example',
        authorization: 'Bearer stolen',
      }),
      out,
      runtime,
    );
    assert.equal(out.code, 403);
    assert.equal(out.headers?.['access-control-allow-origin'], undefined);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('sharedRoute allows GET/PUT /api/member/wallet-address for mainnet and testnet only', () => {
  assert.equal(sharedRoute('GET', '/api/member/wallet-address'), 'auth');
  assert.equal(sharedRoute('GET', '/api/member/wallet-address?network=mainnet'), 'auth');
  assert.equal(sharedRoute('PUT', '/api/member/wallet-address?network=mainnet'), 'auth');
  assert.equal(sharedRoute('PUT', '/api/member/wallet-address?network=testnet'), 'auth');
  assert.equal(sharedRoute('DELETE', '/api/member/wallet-address?network=mainnet'), null);
  assert.equal(sharedRoute('GET', '/api/member/wallet-address?network=regtest'), null);
  assert.equal(sharedRoute('GET', '/api/member/wallet-address?network=mainnet&extra=1'), null);
  assert.equal(sharedRoute('GET', '/api/member/other'), null);
});
