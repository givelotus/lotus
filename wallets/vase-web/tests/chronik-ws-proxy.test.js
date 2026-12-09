import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { connect as netConnect } from 'node:net';
import { attachChronikWsProxy } from '../scripts/chronik-ws-proxy.mjs';

const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve(addr.port);
    });
    server.once('error', reject);
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}

function sendUpgrade({ port, path, host, origin, headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      hostname: '127.0.0.1',
      port,
      path,
      method: 'GET',
      headers: {
        host: host ?? `127.0.0.1:${port}`,
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
        'sec-websocket-version': '13',
        ...(origin !== undefined ? { origin } : {}),
        ...headers,
      },
      agent: false,
    });
    req.on('upgrade', (res, socket, head) => {
      resolve({ upgraded: true, res, socket, head });
    });
    req.on('response', (res) => {
      res.resume();
      resolve({ upgraded: false, statusCode: res.statusCode });
    });
    req.on('error', reject);
    req.end();
  });
}

function createMockChronikServer({ upstreamHead = '', onUpgradeHook } = {}) {
  const seen = [];
  const server = createServer((req, res) => {
    res.writeHead(404).end();
  });
  server.on('upgrade', (req, socket, head) => {
    seen.push({ url: req.url, headers: { ...req.headers }, head: head.toString('utf8') });
    if (onUpgradeHook) {
      onUpgradeHook(req, socket, head);
      return;
    }
    const accept = createHash('sha1')
      .update(req.headers['sec-websocket-key'] + WS_MAGIC)
      .digest('base64');
    const lines = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
    ];
    if (req.headers['sec-websocket-protocol']) {
      lines.push(`Sec-WebSocket-Protocol: ${req.headers['sec-websocket-protocol']}`);
    }
    lines.push('', '');
    socket.write(lines.join('\r\n') + upstreamHead);
    if (head.length) {
      socket.write(Buffer.concat([Buffer.from('head:'), head]));
    }
    socket.on('data', (chunk) => {
      socket.write(Buffer.concat([Buffer.from('echo:'), chunk]));
    });
    socket.on('end', () => socket.destroy());
    socket.on('error', () => socket.destroy());
  });
  return { server, seen };
}

test('same-origin /api/v1/chronik/ws upgrade proxies cleanly to upstream /ws and strips sensitive headers', async () => {
  const upstream = createMockChronikServer();
  const upstreamPort = await listen(upstream.server);
  const proxyServer = createServer((req, res) => res.writeHead(404).end());
  const proxyPort = await listen(proxyServer);
  const origin = `http://127.0.0.1:${proxyPort}`;
  const proxy = attachChronikWsProxy(proxyServer, {
    origin,
    upstreamUrl: `http://127.0.0.1:${upstreamPort}/base`,
  });

  try {
    const result = await sendUpgrade({
      port: proxyPort,
      path: '/api/v1/chronik/ws',
      origin,
      headers: {
        'sec-websocket-protocol': 'chronik',
        cookie: 'secret=1',
        authorization: 'Bearer leak',
      },
    });
    assert.equal(result.upgraded, true);
    assert.equal(result.res.statusCode, 101);
    assert.equal(result.res.headers['sec-websocket-protocol'], 'chronik');
    assert.equal(proxy.activeCount(), 1);

    const echoed = await new Promise((resolve, reject) => {
      result.socket.once('data', (chunk) => resolve(chunk.toString('utf8')));
      result.socket.once('error', reject);
      result.socket.write('block-connected');
    });
    assert.equal(echoed, 'echo:block-connected');

    assert.equal(upstream.seen.length, 1);
    assert.equal(upstream.seen[0].url, '/base/ws');
    assert.equal(upstream.seen[0].headers.cookie, undefined);
    assert.equal(upstream.seen[0].headers.authorization, undefined);

    const closed = new Promise((resolve) => result.socket.once('close', resolve));
    result.socket.destroy();
    await closed;
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(proxy.activeCount(), 0);
  } finally {
    proxy.detach();
    await Promise.all([closeServer(proxyServer), closeServer(upstream.server)]);
  }
});

test('bidirectional head bytes are forwarded on upgrade', async () => {
  const upstream = createMockChronikServer({ upstreamHead: 'UPHEAD|' });
  const upstreamPort = await listen(upstream.server);
  const proxyServer = createServer((req, res) => res.writeHead(404).end());
  const proxyPort = await listen(proxyServer);
  const origin = `http://127.0.0.1:${proxyPort}`;
  const proxy = attachChronikWsProxy(proxyServer, {
    origin,
    upstreamUrl: `http://127.0.0.1:${upstreamPort}`,
  });

  try {
    const rawResponse = await new Promise((resolve, reject) => {
      const socket = netConnect({ host: '127.0.0.1', port: proxyPort });
      let received = '';
      socket.on('connect', () => {
        socket.write(
          [
            'GET /api/v1/chronik/ws HTTP/1.1',
            `Host: 127.0.0.1:${proxyPort}`,
            `Origin: ${origin}`,
            'Connection: Upgrade',
            'Upgrade: websocket',
            'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
            'Sec-WebSocket-Version: 13',
            '',
            'CLIENTHEAD',
          ].join('\r\n'),
        );
      });
      socket.on('data', (chunk) => {
        received += chunk.toString('utf8');
        if (received.includes('UPHEAD|') && received.includes('CLIENTHEAD')) {
          socket.destroy();
          resolve(received);
        }
      });
      socket.on('error', reject);
    });
    assert.match(rawResponse, /^HTTP\/1\.1 101 Switching Protocols\r\n/);
    assert.ok(rawResponse.includes('UPHEAD|'));
    assert.ok(rawResponse.includes('CLIENTHEAD'));
  } finally {
    proxy.detach();
    await Promise.all([closeServer(proxyServer), closeServer(upstream.server)]);
  }
});

test('cross-origin, missing Origin, Host mismatch, and cross-site upgrades are rejected with 403', async () => {
  const upstream = createMockChronikServer();
  const upstreamPort = await listen(upstream.server);
  const proxyServer = createServer((req, res) => res.writeHead(404).end());
  const proxyPort = await listen(proxyServer);
  const origin = `http://127.0.0.1:${proxyPort}`;
  const proxy = attachChronikWsProxy(proxyServer, {
    origin,
    upstreamUrl: `http://127.0.0.1:${upstreamPort}`,
  });

  try {
    const crossOrigin = await sendUpgrade({
      port: proxyPort,
      path: '/api/v1/chronik/ws',
      origin: 'https://evil.example',
    });
    assert.equal(crossOrigin.upgraded, false);
    assert.equal(crossOrigin.statusCode, 403);

    const missingOrigin = await sendUpgrade({
      port: proxyPort,
      path: '/api/v1/chronik/ws',
    });
    assert.equal(missingOrigin.upgraded, false);
    assert.equal(missingOrigin.statusCode, 403);

    const wrongHost = await sendUpgrade({
      port: proxyPort,
      path: '/api/v1/chronik/ws',
      host: 'evil.example:443',
      origin,
    });
    assert.equal(wrongHost.upgraded, false);
    assert.equal(wrongHost.statusCode, 403);

    const crossSite = await sendUpgrade({
      port: proxyPort,
      path: '/api/v1/chronik/ws',
      origin,
      headers: { 'sec-fetch-site': 'cross-site' },
    });
    assert.equal(crossSite.upgraded, false);
    assert.equal(crossSite.statusCode, 403);

    assert.equal(upstream.seen.length, 0);
    assert.equal(proxy.activeCount(), 0);
  } finally {
    proxy.detach();
    await Promise.all([closeServer(proxyServer), closeServer(upstream.server)]);
  }
});

test('non-/api/v1/chronik/ws upgrade paths are rejected with 404', async () => {
  const upstream = createMockChronikServer();
  const upstreamPort = await listen(upstream.server);
  const proxyServer = createServer((req, res) => res.writeHead(404).end());
  const proxyPort = await listen(proxyServer);
  const origin = `http://127.0.0.1:${proxyPort}`;
  const proxy = attachChronikWsProxy(proxyServer, {
    origin,
    upstreamUrl: `http://127.0.0.1:${upstreamPort}`,
  });

  try {
    for (const path of ['/ws', '/api/v1/chronik/ws?foo=1', '/api/v1/chronik/ws/extra', '/api/ws']) {
      const result = await sendUpgrade({ port: proxyPort, path, origin });
      assert.equal(result.upgraded, false, `expected ${path} to be rejected`);
      assert.equal(result.statusCode, 404, `expected 404 for ${path}`);
    }
    assert.equal(upstream.seen.length, 0);
  } finally {
    proxy.detach();
    await Promise.all([closeServer(proxyServer), closeServer(upstream.server)]);
  }
});

test('upstream refusal returns 502 and upstream handshake stall returns 504 with zero leaked slots', async () => {
  const refusingUpstream = createServer((req, res) => {
    res.writeHead(503).end();
  });
  refusingUpstream.on('upgrade', (req, socket) => {
    socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  });
  const refusingPort = await listen(refusingUpstream);

  const stallingUpstream = createServer();
  stallingUpstream.on('upgrade', (req, socket) => {
    socket.on('end', () => socket.destroy());
    socket.on('error', () => socket.destroy());
    // Intentionally never respond to trigger connectTimeoutMs
  });
  const stallingPort = await listen(stallingUpstream);

  const proxyServer502 = createServer((req, res) => res.writeHead(404).end());
  const port502 = await listen(proxyServer502);
  const origin502 = `http://127.0.0.1:${port502}`;
  const proxy502 = attachChronikWsProxy(proxyServer502, {
    origin: origin502,
    upstreamUrl: `http://127.0.0.1:${refusingPort}`,
  });

  const proxyServer504 = createServer((req, res) => res.writeHead(404).end());
  const port504 = await listen(proxyServer504);
  const origin504 = `http://127.0.0.1:${port504}`;
  const proxy504 = attachChronikWsProxy(proxyServer504, {
    origin: origin504,
    upstreamUrl: `http://127.0.0.1:${stallingPort}`,
    connectTimeoutMs: 60,
  });

  try {
    const res502 = await sendUpgrade({ port: port502, path: '/api/v1/chronik/ws', origin: origin502 });
    assert.equal(res502.upgraded, false);
    assert.equal(res502.statusCode, 502);
    assert.equal(proxy502.activeCount(), 0);

    const res504 = await sendUpgrade({ port: port504, path: '/api/v1/chronik/ws', origin: origin504 });
    assert.equal(res504.upgraded, false);
    assert.equal(res504.statusCode, 504);
    assert.equal(proxy504.activeCount(), 0);
  } finally {
    proxy502.detach();
    proxy504.detach();
    await Promise.all([
      closeServer(proxyServer502),
      closeServer(proxyServer504),
      closeServer(refusingUpstream),
      closeServer(stallingUpstream),
    ]);
  }
});

test('client disconnect during upstream handshake destroys upstream socket cleanly without leaking slots', async () => {
  let upstreamSocketDestroyed = false;
  let releaseUpstream;
  const upstream = createMockChronikServer({
    onUpgradeHook(req, socket) {
      socket.on('close', () => { upstreamSocketDestroyed = true; });
      socket.on('end', () => socket.destroy());
      socket.on('error', () => socket.destroy());
      releaseUpstream = () => {
        if (socket.destroyed) return;
        const accept = createHash('sha1')
          .update(req.headers['sec-websocket-key'] + WS_MAGIC)
          .digest('base64');
        socket.write(
          `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
        );
      };
    },
  });
  const upstreamPort = await listen(upstream.server);
  const proxyServer = createServer((req, res) => res.writeHead(404).end());
  const proxyPort = await listen(proxyServer);
  const origin = `http://127.0.0.1:${proxyPort}`;
  const proxy = attachChronikWsProxy(proxyServer, {
    origin,
    upstreamUrl: `http://127.0.0.1:${upstreamPort}`,
  });

  try {
    const client = netConnect({ host: '127.0.0.1', port: proxyPort });
    await new Promise((resolve) => client.once('connect', resolve));
    client.write(
      [
        'GET /api/v1/chronik/ws HTTP/1.1',
        `Host: 127.0.0.1:${proxyPort}`,
        `Origin: ${origin}`,
        'Connection: Upgrade',
        'Upgrade: websocket',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
        'Sec-WebSocket-Version: 13',
        '',
        '',
      ].join('\r\n'),
    );
    // Wait until upstream receives the upgrade request
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(upstream.seen.length, 1);

    // Client disconnects mid-handshake before upstream finishes 101
    client.destroy();
    await new Promise((resolve) => setTimeout(resolve, 30));
    releaseUpstream?.();
    await new Promise((resolve) => setTimeout(resolve, 30));

    assert.equal(proxy.activeCount(), 0);
    assert.equal(upstreamSocketDestroyed, true);
  } finally {
    proxy.detach();
    await Promise.all([closeServer(proxyServer), closeServer(upstream.server)]);
  }
});

test('active WebSocket connection cap rejects excess connections with 503', async () => {
  const upstream = createMockChronikServer();
  const upstreamPort = await listen(upstream.server);
  const proxyServer = createServer((req, res) => res.writeHead(404).end());
  const proxyPort = await listen(proxyServer);
  const origin = `http://127.0.0.1:${proxyPort}`;
  const proxy = attachChronikWsProxy(proxyServer, {
    origin,
    upstreamUrl: `http://127.0.0.1:${upstreamPort}`,
    maxConnections: 2,
  });

  try {
    const first = await sendUpgrade({ port: proxyPort, path: '/api/v1/chronik/ws', origin });
    const second = await sendUpgrade({ port: proxyPort, path: '/api/v1/chronik/ws', origin });
    assert.equal(first.upgraded, true);
    assert.equal(second.upgraded, true);
    assert.equal(proxy.activeCount(), 2);

    const third = await sendUpgrade({ port: proxyPort, path: '/api/v1/chronik/ws', origin });
    assert.equal(third.upgraded, false);
    assert.equal(third.statusCode, 503);

    first.socket.destroy();
    second.socket.destroy();
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(proxy.activeCount(), 0);
  } finally {
    proxy.detach();
    await Promise.all([closeServer(proxyServer), closeServer(upstream.server)]);
  }
});
