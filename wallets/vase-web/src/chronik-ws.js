import { ChronikClient } from '@givelotus/chronik-client';

const DEFAULT_INITIAL_DELAY_MS = 2_000;
const DEFAULT_MAX_DELAY_MS = 60_000;

export function validatedSameOriginChronikUrl(origin, currentOrigin = globalThis.location?.origin) {
  if (typeof origin !== 'string' || !origin) {
    throw new Error('Chronik WebSocket requires a configured origin.');
  }
  const parsed = new URL(origin);
  if (parsed.origin !== origin || !['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Chronik WebSocket requires an exact http: or https: origin.');
  }
  if (currentOrigin !== undefined && parsed.origin !== currentOrigin) {
    throw new Error('Chronik WebSocket must connect strictly to the same origin.');
  }
  return `${parsed.origin}/api/v1/chronik`;
}

export function subscribeChronikBlocks({
  origin,
  coreHashOrder,
  onBlock,
  onReconnect,
  clientFactory = (url, order) => new ChronikClient({ baseUrl: url, coreHashOrder: order }),
  initialDelayMs = DEFAULT_INITIAL_DELAY_MS,
  maxDelayMs = DEFAULT_MAX_DELAY_MS,
  currentOrigin = globalThis.location?.origin,
}) {
  const chronikUrl = validatedSameOriginChronikUrl(origin, currentOrigin);
  let closed = false;
  let ws;
  let reconnectTimer;
  let delayMs = initialDelayMs;
  let hasConnectedOnce = false;

  function clearReconnect() {
    if (reconnectTimer !== undefined) {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
    }
  }

  function scheduleReconnect() {
    if (closed || reconnectTimer !== undefined) return;
    const wait = delayMs;
    delayMs = Math.min(delayMs * 2, maxDelayMs);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      void connect();
    }, wait);
  }

  async function connect() {
    if (closed) return;
    let endpoint;
    try {
      const client = clientFactory(chronikUrl, coreHashOrder);
      endpoint = client.ws({
        autoReconnect: false,
        onMessage: (msg) => {
          if (closed || !msg || msg.type === 'Error') return;
          if (msg.type === 'Block' || msg.type === 'Tx') {
            onBlock?.(msg);
          }
        },
        onConnect: () => {
          if (closed) return;
          delayMs = initialDelayMs;
          if (hasConnectedOnce) {
            onReconnect?.();
          }
          hasConnectedOnce = true;
        },
        onEnd: () => {
          if (ws === endpoint) ws = undefined;
          if (!closed) scheduleReconnect();
        },
      });
      ws = endpoint;
      endpoint.subscribeToBlocks();
      await endpoint.waitForOpen();
      if (closed) {
        try { endpoint.unsubscribeFromBlocks(); } catch { /* ignore */ }
        try { endpoint.close(); } catch { /* ignore */ }
      }
    } catch {
      if (ws === endpoint) ws = undefined;
      if (endpoint) {
        try { endpoint.close(); } catch { /* ignore */ }
      }
      if (!closed) scheduleReconnect();
    }
  }

  void connect();

  return {
    chronikUrl,
    close() {
      if (closed) return;
      closed = true;
      clearReconnect();
      const active = ws;
      ws = undefined;
      if (!active) return;
      try { active.unsubscribeFromBlocks(); } catch { /* ignore */ }
      try { active.close(); } catch { /* ignore */ }
    },
  };
}
