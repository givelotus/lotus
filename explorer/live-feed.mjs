import {decodeCoreTxSummary, decodeLiveEvent, encodeLiveSubscriptions} from './chronik-proto.mjs';
import {DEFAULT_NODE_HASH_ORDER} from './node-hash.mjs';

const MAX_FRAME_BYTES = 65536;
const BACKOFF_INITIAL_MS = 2000;
const BACKOFF_MAX_MS = 30000;
const CIRCUIT_OPEN_MS = 30000;
const MINED_BATCH_MS = 1000;
const MAX_ANNOUNCED = 250;

/**
 * Shared upstream Chronik WebSocket -> SSE fanout hub for `/live`.
 * Maintains at most one upstream WS and one cached snapshot poller only while
 * >= 1 SSE client is connected, with strict caps, rolling-bucket TPS, burst
 * sampling, and circuit-broken idle background enrichment.
 *
 * The production server (stats/live_feed.go) also reads the node's mempool and
 * sends it as `waiting`. This one does not: its mempool is always null.
 */
export function createLiveFeed({
  api,
  mount = '',
  order = DEFAULT_NODE_HASH_ORDER,
  ready,
  readChronik,
  readUpstream,
  maxClients = 64,
  maxStreamAgeMs = 240000,
  idleTeardownMs = 5000,
  snapshotIntervalMs = 12000,
  epochCheckIntervalMs = 20000,
  maxEventsPerSec = 20,
  maxEnrichPerSec = 2,
  maxEnrichLatencyMs = 400,
  enrichMaxTps = 10,
  lruCap = 256,
  minedBatchMs = MINED_BATCH_MS,
  WebSocketImpl = WebSocket,
  now = () => Date.now(),
}) {
  const clients = new Set();
  const enrichCache = new Map();
  const tpsBuckets = Array.from({length: 60}, () => ({sec: -1, count: 0}));

  let socket = null;
  let socketEpoch = null;
  let connecting = false;
  let connectPromise = null;
  let idleTimer = null;
  let snapshotTimer = null;
  let epochTimer = null;
  let backoffMs = BACKOFF_INITIAL_MS;
  let nextAllowedConnectAt = 0;

  let cachedSnapshot = null;
  // Transactions the clients were told are waiting, and those since confirmed.
  const announced = new Set();
  let mined = [];
  let rateSec = -1;
  let sentThisSec = 0;
  let sampledThisSec = false;
  let enrichSec = -1;
  let enrichCountThisSec = 0;
  let enrichInFlight = 0;
  let circuitOpenUntil = 0;

  function recordTxRate() {
    const sec = Math.floor(now() / 1000);
    const slot = tpsBuckets[sec % 60];
    if (slot.sec !== sec) {
      slot.sec = sec;
      slot.count = 0;
    }
    slot.count++;
  }

  function rollingTps(windowSec = 10) {
    const curSec = Math.floor(now() / 1000);
    let total = 0;
    for (const slot of tpsBuckets) {
      if (slot.sec > curSec - windowSec && slot.sec <= curSec) total += slot.count;
    }
    return Math.round((total / windowSec) * 10) / 10;
  }

  function cacheSet(txid, summary) {
    if (enrichCache.has(txid)) enrichCache.delete(txid);
    enrichCache.set(txid, summary);
    while (enrichCache.size > lruCap) {
      const oldest = enrichCache.keys().next().value;
      if (oldest === undefined) break;
      enrichCache.delete(oldest);
    }
  }

  function formatSse(eventName, payload) {
    return `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  }

  function removeClient(client) {
    if (!clients.delete(client)) return;
    clearTimeout(client.ageTimer);
    if (!client.res.writableEnded && !client.res.destroyed) {
      client.res.end();
    }
    if (clients.size === 0) scheduleIdleTeardown();
  }

  function broadcast(eventName, payload) {
    if (clients.size === 0) return;
    const frame = formatSse(eventName, payload);
    for (const client of [...clients]) {
      if (client.res.writableEnded || client.res.destroyed) {
        removeClient(client);
        continue;
      }
      if (!client.res.write(frame)) {
        // Drop slow consumers rather than buffering unboundedly.
        removeClient(client);
      }
    }
  }

  function broadcastComment(comment) {
    if (clients.size === 0) return;
    const frame = `: ${comment}\n\n`;
    for (const client of [...clients]) {
      if (client.res.writableEnded || client.res.destroyed || !client.res.write(frame)) {
        removeClient(client);
      }
    }
  }

  function teardownUpstream({closeClients = false, applyBackoff = false} = {}) {
    clearTimeout(idleTimer);
    idleTimer = null;
    clearInterval(snapshotTimer);
    snapshotTimer = null;
    clearInterval(epochTimer);
    epochTimer = null;
    connecting = false;
    connectPromise = null;
    socketEpoch = null;
    announced.clear();
    mined = [];

    if (socket) {
      const prev = socket;
      socket = null;
      try {
        if (prev.readyState < 2) prev.close();
      } catch { /* ignore */ }
    }
    if (applyBackoff) {
      nextAllowedConnectAt = now() + backoffMs;
      backoffMs = Math.min(backoffMs * 2, BACKOFF_MAX_MS);
    }
    if (closeClients) {
      for (const client of [...clients]) removeClient(client);
    }
  }

  function scheduleIdleTeardown() {
    if (idleTimer || clients.size > 0) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (clients.size === 0) teardownUpstream({closeClients: false, applyBackoff: false});
    }, idleTeardownMs);
  }

  async function refreshSnapshot() {
    if (clients.size === 0 && !connecting) return cachedSnapshot;
    try {
      const response = await readChronik('/blocks', '?page_size=1', {signal: AbortSignal.timeout(2500)});
      if (response.status !== 200) return cachedSnapshot;
      const tip = response.decoded?.data?.items?.[0] ?? null;
      cachedSnapshot = {
        height: tip?.height ?? null,
        block_id: tip?.block_id ?? null,
        block_time: tip?.time ? Number(tip.time) : null,
        mempool: null,
        tps_10s: rollingTps(10),
        sampled: sampledThisSec,
        server_time_ms: now(),
      };
      return cachedSnapshot;
    } catch {
      return cachedSnapshot;
    }
  }

  async function maybeEnrichTx(txid) {
    if (!readUpstream || clients.size === 0) return;
    const cached = enrichCache.get(txid);
    if (cached) {
      broadcast('tx_meta', cached);
      return;
    }
    const t = now();
    if (t < circuitOpenUntil) return;
    if (enrichInFlight >= 1) return;
    if (rollingTps(10) > enrichMaxTps) return;
    const sec = Math.floor(t / 1000);
    if (enrichSec !== sec) {
      enrichSec = sec;
      enrichCountThisSec = 0;
    }
    if (enrichCountThisSec >= maxEnrichPerSec) return;
    enrichCountThisSec++;
    enrichInFlight++;
    const started = now();
    try {
      const response = await readUpstream(mount + '/tx/' + txid, {
        headers: {Accept: 'application/x-protobuf'},
        signal: AbortSignal.timeout(maxEnrichLatencyMs + 200),
      });
      const elapsed = now() - started;
      if (elapsed > maxEnrichLatencyMs || response.status >= 500) {
        circuitOpenUntil = now() + CIRCUIT_OPEN_MS;
        return;
      }
      if (response.status !== 200) return;
      const summary = decodeCoreTxSummary(response.bytes, txid, order);
      cacheSet(txid, summary);
      broadcast('tx_meta', summary);
    } catch {
      circuitOpenUntil = now() + CIRCUIT_OPEN_MS;
    } finally {
      enrichInFlight--;
    }
  }

  // One frame for everything a block confirmed.
  function announceMined() {
    if (mined.length) broadcast('mined', {txids: mined, mempool: null});
    mined = [];
  }

  function handleUpstreamMessage(data) {
    if (clients.size === 0) return;
    if (!(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data)) return;
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    if (bytes.byteLength > MAX_FRAME_BYTES) {
      teardownUpstream({closeClients: true, applyBackoff: true});
      return;
    }
    let event;
    try {
      event = decodeLiveEvent(bytes, order);
    } catch {
      return;
    }
    if (!event) return;

    if (event.kind === 'block') {
      if (event.type === 'connected') {
        if (cachedSnapshot) {
          cachedSnapshot = {
            ...cachedSnapshot,
            height: event.height,
            block_id: event.block_id ?? cachedSnapshot.block_id,
            block_time: event.timestamp || Math.floor(now() / 1000),
            server_time_ms: now(),
          };
        }
      }
      broadcast('block', event);
      return;
    }

    if (event.kind === 'tx') {
      if (event.type === 'added') recordTxRate();
      if (event.type === 'confirmed') {
        if (announced.delete(event.txid) && mined.push(event.txid) === 1) setTimeout(announceMined, minedBatchMs);
        return;
      }
      const sec = Math.floor(now() / 1000);
      if (rateSec !== sec) {
        rateSec = sec;
        sentThisSec = 0;
        sampledThisSec = false;
      }
      if (sentThisSec >= maxEventsPerSec) {
        sampledThisSec = true;
        return;
      }
      sentThisSec++;
      if (event.type === 'added' || event.type === 'status') {
        announced.add(event.txid);
        if (announced.size > MAX_ANNOUNCED) announced.delete(announced.values().next().value);
      } else {
        announced.delete(event.txid);
      }
      broadcast('tx', event);
      if (event.type === 'added') void maybeEnrichTx(event.txid);
    }
  }

  async function ensureUpstream() {
    if (socket && socket.readyState === 1) return true;
    if (connectPromise) return connectPromise;
    if (now() < nextAllowedConnectAt) return false;

    connecting = true;
    connectPromise = (async () => {
      try {
        const verified = (await ready(AbortSignal.timeout(2500)))?.state;
        if (!verified) {
          nextAllowedConnectAt = now() + backoffMs;
          backoffMs = Math.min(backoffMs * 2, BACKOFF_MAX_MS);
          return false;
        }
        const target = new URL(mount + '/ws', api);
        target.protocol = target.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocketImpl(target);
        ws.binaryType = 'arraybuffer';

        const opened = await new Promise(resolve => {
          const timeout = setTimeout(() => {
            try { ws.close(); } catch { /* ignore */ }
            resolve(false);
          }, 4000);
          ws.addEventListener('open', () => {
            clearTimeout(timeout);
            resolve(true);
          }, {once: true});
          ws.addEventListener('error', () => {
            clearTimeout(timeout);
            resolve(false);
          }, {once: true});
          ws.addEventListener('close', () => {
            clearTimeout(timeout);
            resolve(false);
          }, {once: true});
        });
        if (!opened) {
          nextAllowedConnectAt = now() + backoffMs;
          backoffMs = Math.min(backoffMs * 2, BACKOFF_MAX_MS);
          return false;
        }

        const fresh = (await ready(AbortSignal.timeout(2000)))?.state;
        if (!fresh || fresh.service_epoch !== verified.service_epoch || ws.readyState !== 1) {
          try { ws.close(); } catch { /* ignore */ }
          nextAllowedConnectAt = now() + backoffMs;
          backoffMs = Math.min(backoffMs * 2, BACKOFF_MAX_MS);
          return false;
        }

        socket = ws;
        socketEpoch = fresh.service_epoch;
        backoffMs = BACKOFF_INITIAL_MS;
        nextAllowedConnectAt = 0;

        for (const sub of encodeLiveSubscriptions()) ws.send(sub);

        ws.addEventListener('message', ({data}) => {
          if (socket !== ws) return;
          handleUpstreamMessage(data);
        });
        ws.addEventListener('close', () => {
          if (socket !== ws) return;
          teardownUpstream({closeClients: true, applyBackoff: true});
        });
        ws.addEventListener('error', () => {
          if (socket !== ws) return;
          teardownUpstream({closeClients: true, applyBackoff: true});
        });

        await refreshSnapshot();
        if (!snapshotTimer) {
          snapshotTimer = setInterval(async () => {
            if (clients.size === 0) return;
            const snap = await refreshSnapshot();
            if (snap) broadcast('stats', snap);
          }, snapshotIntervalMs);
        }
        if (!epochTimer) {
          epochTimer = setInterval(async () => {
            if (clients.size === 0 || !socket) return;
            try {
              const state = (await ready(AbortSignal.timeout(2000)))?.state;
              if (!state || state.service_epoch !== socketEpoch) {
                teardownUpstream({closeClients: true, applyBackoff: false});
                return;
              }
              broadcastComment('connected');
            } catch {
              teardownUpstream({closeClients: true, applyBackoff: true});
            }
          }, epochCheckIntervalMs);
        }
        return true;
      } catch {
        nextAllowedConnectAt = now() + backoffMs;
        backoffMs = Math.min(backoffMs * 2, BACKOFF_MAX_MS);
        return false;
      } finally {
        connecting = false;
        connectPromise = null;
      }
    })();

    return connectPromise;
  }

  async function serve(req, res) {
    if (req.method !== 'GET') {
      res.writeHead(405, {Allow: 'GET'}).end();
      return;
    }
    if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') {
      res.writeHead(403).end();
      return;
    }
    if (clients.size >= maxClients) {
      res.writeHead(503).end();
      return;
    }
    clearTimeout(idleTimer);
    idleTimer = null;

    const ok = await ensureUpstream();
    if (!ok || res.writableEnded || res.destroyed) {
      if (!res.headersSent) res.writeHead(503);
      if (!res.writableEnded) res.end();
      return;
    }
    if (clients.size >= maxClients) {
      res.writeHead(503).end();
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    });

    const client = {
      res,
      ageTimer: setTimeout(() => removeClient(client), maxStreamAgeMs),
    };
    clients.add(client);
    res.once('close', () => removeClient(client));

    if (!res.write('retry: 5000\n: connected\n\n')) {
      removeClient(client);
      return;
    }
    if (cachedSnapshot) {
      const snap = {...cachedSnapshot, tps_10s: rollingTps(10), sampled: sampledThisSec, server_time_ms: now()};
      if (!res.write(formatSse('snapshot', snap))) {
        removeClient(client);
      }
    }
  }

  return {
    serve,
    closeAll() { teardownUpstream({closeClients: true, applyBackoff: false}); },
    stats() {
      return {
        clients: clients.size,
        upstreamConnected: Boolean(socket && socket.readyState === 1),
        enrichCacheSize: enrichCache.size,
        circuitOpen: now() < circuitOpenUntil,
        tps10s: rollingTps(10),
      };
    },
  };
}
