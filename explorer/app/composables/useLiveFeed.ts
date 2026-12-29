import { onBeforeUnmount, ref, shallowRef } from 'vue';
import { ApiError } from '~~/src/client';
import { useExplorer } from '~/composables/useExplorer';
import { networkBase } from '~~/src/network-base';

export type LiveConnectionStatus = 'disabled' | 'connecting' | 'connected' | 'reconnecting' | 'error';
export type LiveTxState = 'mempool' | 'snowstorm' | 'confirmed';

/** Every waiting transaction, shown on the page or not. */
export interface LiveMempool {
  tx_count: number;
  bytes: number;
}

export interface LiveSnapshot {
  height: string | null;
  block_id: string | null;
  block_time: number | null;
  mempool: LiveMempool | null;
  tps_10s: number;
  sampled: boolean;
  server_time_ms: number;
}

export interface LiveTxMeta {
  txid: string;
  total_output_atoms: string;
  fee_atoms: string | null;
  size: number;
  has_token: boolean;
  has_covenant: boolean;
  is_coinbase: boolean;
  tx_status: string;
}

export interface LiveTxItem {
  txid: string;
  state: LiveTxState;
  meta?: LiveTxMeta;
}

export interface LiveBlockItem {
  height: string;
  block_id: string | null;
  timestamp: number;
  receivedAtMs: number;
  harvestedCount: number;
}

export interface LiveFeedCallbacks {
  /** The server's whole waiting list, newest first: replaces what is shown. */
  onWaiting?: (items: LiveTxItem[]) => void;
  /** Shown transactions that a block confirmed. */
  onMined?: (txids: string[]) => void;
  onTxAdded?: (item: LiveTxItem) => void;
  onTxStatus?: (txid: string, state: LiveTxState) => void;
  onTxMeta?: (meta: LiveTxMeta) => void;
  onTxDissolve?: (txid: string) => void;
  onBlockConnected?: (block: LiveBlockItem) => void;
  onBlockDisconnected?: (blockId: string | null, height: string) => void;
}

export interface LiveTxInspection {
  txid: string;
  state: LiveTxState;
  totalOutputAtoms: string | null;
  feeAtoms: string | null;
  sizeBytes: number | null;
  hasToken: boolean;
  hasCovenant: boolean;
  blockHeight: string | null;
  source: 'cached' | 'pending' | 'confirmed' | 'unavailable';
}

/** The server lists the newest 250 waiting transactions (mempoolNewest in stats/mempool.go). */
export const MAX_WAITING_TXS = 250;
/** Waits between attempts to reach the stream. Each is cut by a random part of
 * its half, so pages that lost the server together do not return together. */
const RETRY_MS = [5_000, 10_000, 20_000, 40_000, 60_000];

const MAX_RECENT_BLOCKS = 8;

function safeParse<T>(raw: string): T | null {
  try { return JSON.parse(raw) as T; } catch { return null; }
}

/**
 * Connects to `/api/v1/explorer/live-events` SSE stream when enabled, keeps
 * the newest waiting transactions and recent blocks for accessible inspection,
 * and dispatches live events to the Snowstorm canvas without triggering
 * per-frame Vue reactivity. The server sends its waiting list on every
 * (re)connect and every 12 seconds, so a missed event never lasts.
 */
export function useLiveFeed(callbacks: LiveFeedCallbacks = {}) {
  const explorer = useExplorer();
  const status = ref<LiveConnectionStatus>('disabled');
  const snapshot = shallowRef<LiveSnapshot | null>(null);
  const waitingTxs = shallowRef<LiveTxItem[]>([]);
  const recentBlocks = ref<LiveBlockItem[]>([]);
  const metaByTxid = new Map<string, LiveTxMeta>();

  let source: EventSource | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let failures = 0;

  function setTxState(txid: string, state: LiveTxState) {
    if (waitingTxs.value.some(t => t.txid === txid)) {
      waitingTxs.value = waitingTxs.value.map(t => t.txid === txid ? { ...t, state } : t);
    } else {
      waitingTxs.value = [{ txid, state, meta: metaByTxid.get(txid) }, ...waitingTxs.value].slice(0, MAX_WAITING_TXS);
    }
  }

  function removeTxs(txids: string[]) {
    waitingTxs.value = waitingTxs.value.filter(t => !txids.includes(t.txid));
  }

  function setMempool(mempool: LiveMempool | null | undefined) {
    if (mempool && snapshot.value) snapshot.value = { ...snapshot.value, mempool };
  }

  function rememberMeta(meta: LiveTxMeta) {
    metaByTxid.set(meta.txid, meta);
    while (metaByTxid.size > 256) {
      const oldest = metaByTxid.keys().next().value;
      if (!oldest) break;
      metaByTxid.delete(oldest);
    }
  }

  function recordMeta(meta: LiveTxMeta) {
    rememberMeta(meta);
    waitingTxs.value = waitingTxs.value.map(t => t.txid === meta.txid ? { ...t, meta } : t);
  }

  // The browser gives up on a stream for good when the server answers it with
  // an error, as it does while its node restarts, and otherwise retries at the
  // same moment on every page. So the page does its own retrying.
  function retryLater(refused: boolean) {
    disconnectStream();
    const wait = RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)]! * (1 - Math.random() / 2);
    retryTimer = setTimeout(() => { void (refused ? probe() : openStream()); }, wait);
  }

  /** Asks why the server refused: an EventSource does not tell. */
  async function probe() {
    const attempt = retryTimer;
    const abort = new AbortController();
    const code = await fetch(streamUrl(), { signal: abort.signal }).then(res => res.status, () => 0);
    abort.abort();
    if (retryTimer !== attempt) return;
    if (code === 200) return openStream();
    status.value = code === 404 ? 'error' : 'reconnecting';
    retryLater(true);
  }

  const streamUrl = () => networkBase() + '/api/v1/explorer/live-events';

  function connectStream() {
    disconnectStream();
    if (!explorer.state.config.liveTraffic) {
      status.value = 'disabled';
      return;
    }
    status.value = 'connecting';
    openStream();
  }

  function openStream() {
    const es = new EventSource(streamUrl());
    source = es;

    es.addEventListener('open', () => {
      if (source !== es) return;
      status.value = 'connected';
    });

    es.addEventListener('error', () => {
      if (source !== es) return;
      status.value = 'reconnecting';
      retryLater(es.readyState === 2);
    });

    es.addEventListener('snapshot', (ev: Event) => {
      const data = safeParse<LiveSnapshot>((ev as MessageEvent<string>).data);
      if (!data) return;
      snapshot.value = data;
      status.value = 'connected';
      failures = 0;
      // Events were missed before this, and the server cannot say what is
      // waiting now: do not pass off the old list as current.
      if (!data.mempool) {
        waitingTxs.value = [];
        callbacks.onWaiting?.([]);
      }
      if (data.height && !recentBlocks.value.some(b => b.height === data.height)) {
        recentBlocks.value = [{
          height: data.height,
          block_id: data.block_id,
          timestamp: data.block_time ?? Math.floor(Date.now() / 1000),
          receivedAtMs: Date.now(),
          harvestedCount: 0,
        }, ...recentBlocks.value.slice(0, MAX_RECENT_BLOCKS - 1)];
      }
    });

    es.addEventListener('stats', (ev: Event) => {
      const data = safeParse<LiveSnapshot>((ev as MessageEvent<string>).data);
      if (!data) return;
      snapshot.value = data;
    });

    es.addEventListener('waiting', (ev: Event) => {
      const data = safeParse<{ txs: LiveTxMeta[] }>((ev as MessageEvent<string>).data);
      if (!data?.txs) return;
      // Size 0: announced to the server, not yet read.
      for (const meta of data.txs) if (meta.size) rememberMeta(meta);
      waitingTxs.value = data.txs.map((meta): LiveTxItem => ({
        txid: meta.txid,
        state: meta.tx_status === 'frozen' ? 'snowstorm' : 'mempool',
        meta: metaByTxid.get(meta.txid),
      }));
      callbacks.onWaiting?.(waitingTxs.value);
    });

    es.addEventListener('mined', (ev: Event) => {
      const data = safeParse<{ txids: string[]; mempool: LiveMempool | null }>((ev as MessageEvent<string>).data);
      if (!data?.txids) return;
      setMempool(data.mempool);
      removeTxs(data.txids);
      callbacks.onMined?.(data.txids);
      const [latest, ...older] = recentBlocks.value;
      if (latest) recentBlocks.value = [{ ...latest, harvestedCount: latest.harvestedCount + data.txids.length }, ...older];
    });

    es.addEventListener('tx', (ev: Event) => {
      const data = safeParse<{ kind: 'tx'; type: string; txid: string; status?: string; mempool?: LiveMempool | null }>((ev as MessageEvent<string>).data);
      if (!data?.txid) return;
      setMempool(data.mempool);
      if (data.type === 'added') {
        setTxState(data.txid, 'mempool');
        callbacks.onTxAdded?.(waitingTxs.value.find(t => t.txid === data.txid)!);
      } else if (data.type === 'status') {
        const next: LiveTxState = data.status === 'frozen' ? 'snowstorm' : 'mempool';
        setTxState(data.txid, next);
        callbacks.onTxStatus?.(data.txid, next);
      } else if (data.type === 'removed' || data.type === 'invalidated') {
        removeTxs([data.txid]);
        callbacks.onTxDissolve?.(data.txid);
      }
    });

    es.addEventListener('tx_meta', (ev: Event) => {
      const data = safeParse<LiveTxMeta>((ev as MessageEvent<string>).data);
      if (!data?.txid) return;
      recordMeta(data);
      callbacks.onTxMeta?.(data);
    });

    es.addEventListener('block', (ev: Event) => {
      const data = safeParse<{ kind: 'block'; type: string; block_id: string | null; height: string; timestamp?: number }>((ev as MessageEvent<string>).data);
      if (!data) return;
      if (data.type === 'connected') {
        const block: LiveBlockItem = {
          height: data.height,
          block_id: data.block_id,
          timestamp: data.timestamp || Math.floor(Date.now() / 1000),
          receivedAtMs: Date.now(),
          harvestedCount: 0,
        };
        callbacks.onBlockConnected?.(block);
        recentBlocks.value = [block, ...recentBlocks.value.filter(b => b.height !== block.height).slice(0, MAX_RECENT_BLOCKS - 1)];
        if (snapshot.value) {
          snapshot.value = {
            ...snapshot.value,
            height: block.height,
            block_id: block.block_id ?? snapshot.value.block_id,
            block_time: block.timestamp,
            server_time_ms: Date.now(),
          };
        }
      } else if (data.type === 'disconnected' || data.type === 'invalidated') {
        recentBlocks.value = recentBlocks.value.filter(b => b.block_id !== data.block_id && b.height !== data.height);
        callbacks.onBlockDisconnected?.(data.block_id, data.height);
      }
    });
  }

  function disconnectStream() {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    if (source) {
      source.close();
      source = null;
    }
  }

  /**
   * Fetches transaction details on demand for the inspector dialog.
   * Picks `/pending` or confirmed `/transactions/by-id/<txid>` based on known
   * state and automatically falls back across the two on 404.
   */
  async function inspectTx(txid: string, knownState: LiveTxState, signal?: AbortSignal): Promise<LiveTxInspection> {
    const cached = metaByTxid.get(txid);
    const base: LiveTxInspection = {
      txid,
      state: knownState,
      totalOutputAtoms: cached?.total_output_atoms ?? null,
      feeAtoms: cached?.fee_atoms ?? null,
      sizeBytes: cached?.size ?? null,
      hasToken: cached?.has_token ?? false,
      hasCovenant: cached?.has_covenant ?? false,
      blockHeight: null,
      source: cached ? 'cached' : 'unavailable',
    };

    const client = explorer.client.value;
    if (!client) return base;

    const tryConfirmed = async (): Promise<LiveTxInspection | null> => {
      try {
        const env = await client.get(`/transactions/by-id/${txid}`, signal);
        const data = env.data as Record<string, unknown> | undefined;
        if (!data) return null;
        return {
          txid,
          state: 'confirmed',
          totalOutputAtoms: typeof data.total_output_atoms === 'string' ? data.total_output_atoms : base.totalOutputAtoms,
          feeAtoms: typeof data.fee_atoms === 'string' ? data.fee_atoms : base.feeAtoms,
          sizeBytes: typeof data.size_bytes === 'string' ? Number(data.size_bytes) : (typeof data.size === 'number' ? data.size : base.sizeBytes),
          hasToken: Boolean(data.has_token) || base.hasToken,
          hasCovenant: Boolean(data.has_covenant) || base.hasCovenant,
          blockHeight: typeof data.block_height === 'string' ? data.block_height : null,
          source: 'confirmed',
        };
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        return null;
      }
    };

    const tryPending = async (): Promise<LiveTxInspection | null> => {
      try {
        const env = await client.get(`/transactions/by-id/${txid}/pending`, signal);
        const raw = env as unknown as Record<string, unknown>;
        const txStatus = typeof raw.tx_status === 'string' ? raw.tx_status : null;
        const resolvedState: LiveTxState = txStatus === 'frozen' ? 'snowstorm' : 'mempool';
        return {
          ...base,
          state: resolvedState,
          source: 'pending',
        };
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        return null;
      }
    };

    if (knownState === 'confirmed') {
      return (await tryConfirmed()) ?? (await tryPending()) ?? base;
    }
    return (await tryPending()) ?? (await tryConfirmed()) ?? base;
  }

  onBeforeUnmount(disconnectStream);

  return {
    status,
    snapshot,
    waitingTxs,
    recentBlocks,
    connectStream,
    disconnectStream,
    inspectTx,
  };
}
