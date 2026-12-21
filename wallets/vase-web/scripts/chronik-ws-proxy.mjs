import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { exactRequestHost } from './shared-account-proxy.mjs';

export const CHRONIK_WS_PATH = '/api/v1/chronik/ws';
export const DEFAULT_MAX_WS_CONNECTIONS = 64;
export const DEFAULT_WS_IDLE_TIMEOUT_MS = 10 * 60_000;
export const DEFAULT_WS_CONNECT_TIMEOUT_MS = 10_000;

const SAFE_HEADER_VALUE = /^[^\r\n]+$/;
const SAFE_WS_KEY = /^[A-Za-z0-9+/=]{16,64}$/;
const SAFE_WS_PROTOCOL = /^[\x21-\x7e, ]{1,256}$/;

function rejectUpgrade(socket, status, reason) {
  if (socket.destroyed) return;
  if (socket.writable) {
    const fallback = setTimeout(() => {
      if (!socket.destroyed) socket.destroy();
    }, 1_000);
    fallback.unref?.();
    socket.end(
      `HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
      () => {
        clearTimeout(fallback);
        if (!socket.destroyed) socket.destroy();
      },
    );
  } else {
    socket.destroy();
  }
}

// `upstreamUrl` answers CHRONIK_WS_PATH. `networkUpstreams` adds the node of
// another network under its own path, such as /mainnet/api/v1/chronik/ws:
// each is { url, open }. A connection is made only once `open()` resolves, and
// while such connections exist `open()` is asked again every `recheckMs`: when
// it stops resolving they are all closed.
export function attachChronikWsProxy(httpServer, {
  origin,
  upstreamUrl,
  networkUpstreams = {},
  maxConnections = DEFAULT_MAX_WS_CONNECTIONS,
  idleTimeoutMs = DEFAULT_WS_IDLE_TIMEOUT_MS,
  connectTimeoutMs = DEFAULT_WS_CONNECT_TIMEOUT_MS,
  recheckMs = 5_000,
}) {
  const allowedOrigin = new URL(origin);
  if (allowedOrigin.origin !== origin) {
    throw new Error('Chronik WebSocket proxy requires an exact origin.');
  }
  const originHost = allowedOrigin.host;
  const upstreams = new Map(Object.entries({ [CHRONIK_WS_PATH]: { url: upstreamUrl }, ...networkUpstreams }).map(([path, { url, open }]) => {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new Error('Chronik WebSocket upstream must use http: or https:.');
    }
    return [path, { upstream: parsed, open }];
  }));
  const active = new Map();
  // Upgrades waiting to hear whether their network is open. They count
  // towards the connection limit.
  let waiting = 0;
  // Connections by gated route, and the timer that asks whether it is still open.
  const gated = new Map();
  function watchGate(route, clientSocket) {
    const entry = gated.get(route) ?? { sockets: new Set(), timer: undefined };
    gated.set(route, entry);
    entry.sockets.add(clientSocket);
    entry.timer ??= setInterval(() => {
      Promise.resolve().then(route.open).catch(() => {
        for (const socket of [...entry.sockets]) active.get(socket)?.();
      });
    }, recheckMs);
    entry.timer.unref?.();
  }
  function unwatchGate(route, clientSocket) {
    const entry = gated.get(route);
    if (!entry?.sockets.delete(clientSocket) || entry.sockets.size) return;
    clearInterval(entry.timer);
    gated.delete(route);
  }

  function onUpgrade(request, clientSocket, head, admitted = false) {
    const route = upstreams.get(request.url);
    if (!route) {
      rejectUpgrade(clientSocket, 404, 'Not Found');
      return;
    }
    const { upstream } = route;
    const upstreamPath = `${upstream.pathname.replace(/\/+$/, '')}/ws`;
    const makeRequest = upstream.protocol === 'https:' ? httpsRequest : httpRequest;
    if (request.method !== 'GET') {
      rejectUpgrade(clientSocket, 405, 'Method Not Allowed');
      return;
    }
    const site = request.headers['sec-fetch-site'];
    if (!exactRequestHost(request, originHost)
        || request.headers.origin !== origin
        || (site !== undefined && site !== 'same-origin')) {
      rejectUpgrade(clientSocket, 403, 'Forbidden');
      return;
    }
    const upgradeHeader = request.headers.upgrade;
    const wsKey = request.headers['sec-websocket-key'];
    const wsVersion = request.headers['sec-websocket-version'];
    if (typeof upgradeHeader !== 'string' || upgradeHeader.toLowerCase() !== 'websocket'
        || typeof wsKey !== 'string' || !SAFE_WS_KEY.test(wsKey)
        || wsVersion !== '13') {
      rejectUpgrade(clientSocket, 400, 'Bad Request');
      return;
    }
    if (active.size + (admitted ? waiting - 1 : waiting) >= maxConnections) {
      if (admitted) waiting -= 1;
      rejectUpgrade(clientSocket, 503, 'Service Unavailable');
      return;
    }
    if (route.open && !admitted) {
      // A network that is not open has no updates to give.
      clientSocket.on('error', () => {});
      waiting += 1;
      Promise.resolve().then(route.open).then(
        () => {
          if (clientSocket.destroyed) waiting -= 1;
          else onUpgrade(request, clientSocket, head, true);
        },
        () => { waiting -= 1; rejectUpgrade(clientSocket, 503, 'Service Unavailable'); },
      );
      return;
    }
    if (admitted) waiting -= 1;

    let cleaned = false;
    let upgraded = false;
    let upstreamSocket;
    let upstreamReq;

    const cleanup = ({ destroyClient = true } = {}) => {
      if (cleaned) {
        if (destroyClient && !clientSocket.destroyed) clientSocket.destroy();
        return;
      }
      cleaned = true;
      active.delete(clientSocket);
      if (route.open) unwatchGate(route, clientSocket);
      if (upstreamReq && !upgraded && !upstreamReq.destroyed) {
        upstreamReq.destroy();
      }
      if (upstreamSocket && !upstreamSocket.destroyed) {
        upstreamSocket.destroy();
      }
      if (destroyClient && !clientSocket.destroyed) {
        clientSocket.destroy();
      }
    };

    active.set(clientSocket, () => cleanup());
    if (route.open) watchGate(route, clientSocket);
    clientSocket.on('error', () => cleanup());
    clientSocket.on('close', () => cleanup());
    clientSocket.on('end', () => cleanup());

    const headers = {
      host: upstream.host,
      connection: 'Upgrade',
      upgrade: 'websocket',
      'sec-websocket-key': wsKey,
      'sec-websocket-version': wsVersion,
    };
    const protocol = request.headers['sec-websocket-protocol'];
    if (typeof protocol === 'string' && SAFE_WS_PROTOCOL.test(protocol)) {
      headers['sec-websocket-protocol'] = protocol;
    }

    upstreamReq = makeRequest({
      protocol: upstream.protocol,
      hostname: upstream.hostname,
      port: upstream.port,
      path: upstreamPath,
      method: 'GET',
      headers,
      agent: false,
    });

    upstreamReq.setTimeout(connectTimeoutMs, () => {
      if (!upgraded) {
        rejectUpgrade(clientSocket, 504, 'Gateway Timeout');
        cleanup({ destroyClient: false });
      } else {
        cleanup();
      }
    });

    upstreamReq.on('upgrade', (upstreamRes, socket, upstreamHead) => {
      upstreamReq.setTimeout(0);
      upstreamSocket = socket;
      if (cleaned || clientSocket.destroyed) {
        if (!socket.destroyed) socket.destroy();
        cleanup();
        return;
      }
      const accept = upstreamRes.headers['sec-websocket-accept'];
      if (typeof accept !== 'string' || !SAFE_HEADER_VALUE.test(accept)) {
        rejectUpgrade(clientSocket, 502, 'Bad Gateway');
        cleanup({ destroyClient: false });
        return;
      }
      const lines = [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
      ];
      const respProtocol = upstreamRes.headers['sec-websocket-protocol'];
      if (typeof respProtocol === 'string' && SAFE_HEADER_VALUE.test(respProtocol)) {
        lines.push(`Sec-WebSocket-Protocol: ${respProtocol}`);
      }
      lines.push('', '');
      upgraded = true;
      clientSocket.write(lines.join('\r\n'));

      if (head?.length) upstreamSocket.write(head);
      if (upstreamHead?.length) clientSocket.write(upstreamHead);

      clientSocket.setKeepAlive(true, 30_000);
      upstreamSocket.setKeepAlive(true, 30_000);
      clientSocket.setTimeout(idleTimeoutMs, () => cleanup());
      upstreamSocket.setTimeout(idleTimeoutMs, () => cleanup());

      clientSocket.pipe(upstreamSocket);
      upstreamSocket.pipe(clientSocket);

      upstreamSocket.on('error', () => cleanup());
      upstreamSocket.on('close', () => cleanup());
      upstreamSocket.on('end', () => cleanup());
    });

    upstreamReq.on('response', (upstreamRes) => {
      upstreamRes.resume();
      if (!upgraded) {
        rejectUpgrade(clientSocket, 502, 'Bad Gateway');
        cleanup({ destroyClient: false });
      } else {
        cleanup();
      }
    });

    upstreamReq.on('error', () => {
      if (!upgraded) {
        rejectUpgrade(clientSocket, 502, 'Bad Gateway');
        cleanup({ destroyClient: false });
      } else {
        cleanup();
      }
    });

    upstreamReq.end();
  }

  httpServer.on('upgrade', onUpgrade);

  return {
    activeCount: () => active.size,
    closeAll() {
      for (const close of [...active.values()]) close();
    },
    detach() {
      httpServer.off('upgrade', onUpgrade);
      for (const close of [...active.values()]) close();
    },
  };
}
