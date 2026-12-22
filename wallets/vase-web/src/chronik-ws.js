import { ChronikClient, coreHashHex, fromHex } from '@givelotus/chronik-client';

const DEFAULT_INITIAL_DELAY_MS = 2_000;
const DEFAULT_MAX_DELAY_MS = 60_000;

// `endpoint` is the path on the wallet's origin that reaches the node of the
// network in use, so each network's updates come from its own node.
export function validatedSameOriginChronikUrl(origin, currentOrigin = globalThis.location?.origin, endpoint = '/api/v1/chronik') {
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
  if (!/^(?:\/[a-z0-9-]+)+$/.test(endpoint)) {
    throw new Error('Chronik WebSocket requires a path on the wallet origin.');
  }
  return parsed.origin + endpoint;
}

export function subscribeChronikBlocks({
  origin,
  endpoint,
  coreHashOrder = 'reverse-native',
  onBlock,
  onTransaction = onBlock,
  onTransactionStatus,
  onConnect,
  onReconnect,
  clientFactory = (url, order) => new ChronikClient({ baseUrl: url, coreHashOrder: order }),
  initialDelayMs = DEFAULT_INITIAL_DELAY_MS,
  maxDelayMs = DEFAULT_MAX_DELAY_MS,
  currentOrigin = globalThis.location?.origin,
}) {
  const chronikUrl = validatedSameOriginChronikUrl(origin, currentOrigin, endpoint);
  let closed = false;
  let ws;
  let reconnectTimer;
  let delayMs = initialDelayMs;
  let hasConnectedOnce = false;
  let branchRoots = new Set();
  let txids = new Set();
  const convertTxidOrder = (id) => coreHashHex(fromHex(id), coreHashOrder);

  function setWatches(watches) {
    const nextRoots = new Set(watches.branchRoots);
    const nextTxids = new Set(watches.txids);
    if (ws && !closed) {
      for (const root of branchRoots) if (!nextRoots.has(root)) ws.unsubscribeFromScript('branch', root);
      for (const txid of txids) if (!nextTxids.has(txid)) ws.unsubscribeFromTxid(convertTxidOrder(txid));
      for (const root of nextRoots) if (!branchRoots.has(root)) ws.subscribeToScript('branch', root);
      for (const txid of nextTxids) if (!txids.has(txid)) ws.subscribeToTxid(convertTxidOrder(txid));
    }
    branchRoots = nextRoots;
    txids = nextTxids;
  }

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
          if (closed || ws !== endpoint || !msg) return;
          if (msg.type === 'Block') onBlock?.(msg);
          if (msg.type !== 'Tx' || !/^[0-9a-f]{64}$/.test(msg.txid ?? '')) return;
          switch (msg.msgType) {
            case 'TX_STATUS_CHANGED':
              if (msg.txStatus === 'unconfirmed' || msg.txStatus === 'frozen') {
                onTransactionStatus?.(convertTxidOrder(msg.txid), msg.txStatus);
              }
              return;
            case 'TX_CONFIRMED':
              onTransactionStatus?.(convertTxidOrder(msg.txid), 'confirmed');
              break;
            case 'TX_ADDED_TO_MEMPOOL':
            case 'TX_REMOVED_FROM_MEMPOOL':
            case 'TX_FINALIZED':
            case 'TX_INVALIDATED':
              break;
            default:
              return;
          }
          onTransaction?.(msg);
        },
        onConnect: () => {
          if (closed || ws !== endpoint) return;
          delayMs = initialDelayMs;
          if (hasConnectedOnce) {
            onReconnect?.();
          } else {
            onConnect?.();
          }
          hasConnectedOnce = true;
        },
        onEnd: () => {
          if (ws !== endpoint) return;
          ws = undefined;
          if (!closed) scheduleReconnect();
        },
      });
      ws = endpoint;
      endpoint.subscribeToBlocks();
      for (const root of branchRoots) endpoint.subscribeToScript('branch', root);
      for (const txid of txids) endpoint.subscribeToTxid(convertTxidOrder(txid));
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
    setWatches,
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
