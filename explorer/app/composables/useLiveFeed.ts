import { onBeforeUnmount, ref, shallowRef } from 'vue';
import { ApiError } from '~~/src/client';
import { useExplorer } from '~/composables/useExplorer';
import { networkBase } from '~~/src/network-base';

export type LiveConnectionStatus = 'disabled' | 'connecting' | 'connected' | 'reconnecting' | 'error';
export type LiveTxState = 'mempool' | 'snowstorm' | 'confirmed';

export interface LiveSnapshot {
  height: string | null;
  block_id: string | null;
  block_time: number | null;
  mempool_tx_count: number | null;
  mempool_bytes: number | null;
  min_fee_per_kb_atoms: string | null;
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
  firstSeenMs: number;
  frozenAtMs?: number;
  confirmedAtMs?: number;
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
  onTxAdded?: (item: LiveTxItem) => void;
  onTxStatus?: (txid: string, state: LiveTxState) => void;
  onTxMeta?: (meta: LiveTxMeta) => void;
  onTxDissolve?: (txid: string) => void;
  onBlockConnected?: (block: LiveBlockItem) => number;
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

const MAX_RECENT_TXS = 28;
const MAX_RECENT_BLOCKS = 8;

function safeParse<T>(raw: string): T | null {
  try { return JSON.parse(raw) as T; } catch { return null; }
}

/**
 * Connects to `/api/v1/explorer/live-events` SSE stream when enabled, maintains
 * bounded recent tx/block lists for accessible inspection, and dispatches live
 * events to the Snowstorm canvas without triggering per-frame Vue reactivity.
 */
export function useLiveFeed(callbacks: LiveFeedCallbacks = {}) {
  const explorer = useExplorer();
  const status = ref<LiveConnectionStatus>('disabled');
  const snapshot = shallowRef<LiveSnapshot | null>(null);
  const recentTxs = ref<LiveTxItem[]>([]);
  const recentBlocks = ref<LiveBlockItem[]>([]);
  const metaByTxid = new Map<string, LiveTxMeta>();

  let source: EventSource | null = null;

  function upsertRecentTx(item: LiveTxItem) {
    const idx = recentTxs.value.findIndex(t => t.txid === item.txid);
    if (idx >= 0) {
      recentTxs.value[idx] = { ...recentTxs.value[idx], ...item };
    } else {
      recentTxs.value = [item, ...recentTxs.value.slice(0, MAX_RECENT_TXS - 1)];
    }
  }

  function updateRecentTxState(txid: string, nextState: LiveTxState) {
    const idx = recentTxs.value.findIndex(t => t.txid === txid);
    const now = Date.now();
    if (idx >= 0) {
      const prev = recentTxs.value[idx]!;
      recentTxs.value[idx] = {
        ...prev,
        state: nextState,
        frozenAtMs: nextState === 'snowstorm' ? (prev.frozenAtMs ?? now) : prev.frozenAtMs,
        confirmedAtMs: nextState === 'confirmed' ? now : prev.confirmedAtMs,
      };
    } else {
      upsertRecentTx({
        txid,
        state: nextState,
        firstSeenMs: now,
        frozenAtMs: nextState === 'snowstorm' ? now : undefined,
        confirmedAtMs: nextState === 'confirmed' ? now : undefined,
        meta: metaByTxid.get(txid),
      });
    }
  }

  function removeRecentTx(txid: string) {
    recentTxs.value = recentTxs.value.filter(t => t.txid !== txid);
  }

  function recordMeta(meta: LiveTxMeta) {
    metaByTxid.set(meta.txid, meta);
    while (metaByTxid.size > 256) {
      const oldest = metaByTxid.keys().next().value;
      if (!oldest) break;
      metaByTxid.delete(oldest);
    }
    const idx = recentTxs.value.findIndex(t => t.txid === meta.txid);
    if (idx >= 0) {
      recentTxs.value[idx] = { ...recentTxs.value[idx]!, meta };
    }
  }

  function connectStream(EventSourceImpl: typeof EventSource = EventSource) {
    disconnectStream();
    if (!explorer.state.config.liveTraffic) {
      status.value = 'disabled';
      return;
    }
    status.value = 'connecting';
    const url = networkBase() + '/api/v1/explorer/live-events';
    const es = new EventSourceImpl(url);
    source = es;

    es.addEventListener('open', () => {
      if (source !== es) return;
      status.value = 'connected';
    });

    es.addEventListener('error', () => {
      if (source !== es) return;
      status.value = es.readyState === 2 ? 'error' : 'reconnecting';
    });

    es.addEventListener('snapshot', (ev: Event) => {
      const data = safeParse<LiveSnapshot>((ev as MessageEvent<string>).data);
      if (!data) return;
      snapshot.value = data;
      status.value = 'connected';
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

    es.addEventListener('tx', (ev: Event) => {
      const data = safeParse<{ kind: 'tx'; type: string; txid: string; status?: string }>((ev as MessageEvent<string>).data);
      if (!data?.txid) return;
      const now = Date.now();
      if (data.type === 'added') {
        const item: LiveTxItem = {
          txid: data.txid,
          state: 'mempool',
          firstSeenMs: now,
          meta: metaByTxid.get(data.txid),
        };
        upsertRecentTx(item);
        callbacks.onTxAdded?.(item);
      } else if (data.type === 'status') {
        const next: LiveTxState = data.status === 'frozen' ? 'snowstorm' : 'mempool';
        updateRecentTxState(data.txid, next);
        callbacks.onTxStatus?.(data.txid, next);
      } else if (data.type === 'confirmed') {
        updateRecentTxState(data.txid, 'confirmed');
        callbacks.onTxStatus?.(data.txid, 'confirmed');
      } else if (data.type === 'removed' || data.type === 'invalidated') {
        removeRecentTx(data.txid);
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
        const harvested = callbacks.onBlockConnected?.(block) ?? 0;
        block.harvestedCount = harvested;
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
        // Mark visible unconfirmed/snowstorm recent items as confirmed on block sweep.
        recentTxs.value = recentTxs.value.map(item => item.state === 'confirmed'
          ? item
          : { ...item, state: 'confirmed', confirmedAtMs: Date.now() });
      } else if (data.type === 'disconnected' || data.type === 'invalidated') {
        recentBlocks.value = recentBlocks.value.filter(b => b.block_id !== data.block_id && b.height !== data.height);
        callbacks.onBlockDisconnected?.(data.block_id, data.height);
      }
    });
  }

  function disconnectStream() {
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
    recentTxs,
    recentBlocks,
    connectStream,
    disconnectStream,
    inspectTx,
  };
}
