/**
 * Lotus Chronik WebSocket block and transaction subscription client with
 * exponential backoff reconnect and optional same-origin URL validation.
 */
import { decodeWsMessageData } from "@givelotus/chronik-client";
import { ChronikClient, type WsMsgClient } from "chronik-client";
import {
  convertCoreHashOrder,
  DEFAULT_CORE_HASH_ORDER,
  UPSTREAM_CORE_HASH_ORDER,
  type ChronikCoreHashOrder,
} from "./hash-order.ts";

export const DEFAULT_WS_INITIAL_DELAY_MS = 2_000;
export const DEFAULT_WS_MAX_DELAY_MS = 60_000;

export interface ChronikWsMessage {
  readonly type: string;
  readonly msgType?: string;
  readonly blockHash?: string;
  readonly blockHeight?: number;
  readonly txid?: string;
  readonly txStatus?: "unconfirmed" | "frozen";
  readonly [key: string]: unknown;
}

export interface ChronikWsConfig {
  readonly autoReconnect: boolean;
  readonly onMessage: (msg: ChronikWsMessage) => void;
  readonly onConnect: () => void;
  readonly onEnd: () => void;
}

export interface ChronikWsEndpointLike {
  subscribeToBlocks(): void;
  unsubscribeFromBlocks(): void;
  subscribeToTxid?(txid: string): void;
  waitForOpen(): Promise<void>;
  close(): void;
}

export interface ChronikWsClientLike {
  ws(config: ChronikWsConfig): ChronikWsEndpointLike;
}

export interface ChronikWsSubscription {
  readonly chronikUrl: string;
  close(): void;
}

export interface SubscribeChronikOptions {
  /**
   * Exact browser origin (e.g. `https://wallet.lotus.net`). Validated with
   * {@link validatedSameOriginChronikUrl} to produce `${origin}/chronik`.
   * Provide either `origin` or `url`.
   */
  readonly origin?: string;
  /**
   * Direct Chronik base URL (e.g. `https://chronik.lotus.net/chronik` or `http://127.0.0.1:8332`).
   * Use for Node or explicitly configured cross-origin deployments.
   */
  readonly url?: string;
  /** Called for incoming `Block` and `Tx` messages (unless `onTx` handles `Tx` separately). */
  readonly onBlock?: (msg: ChronikWsMessage) => void;
  /** Optional dedicated handler for incoming `Tx` messages. */
  readonly onTx?: (msg: ChronikWsMessage) => void;
  /** Transaction IDs to watch, in the selected core hash order. */
  readonly txids?: readonly string[];
  /** Called after the WebSocket reconnects following a prior successful connection. */
  readonly onReconnect?: () => void;
  /** Hash order for the default WebSocket client. Defaults to display order. */
  readonly coreHashOrder?: ChronikCoreHashOrder;
  /** Custom `ChronikClient` factory (defaults to the upstream client). */
  readonly clientFactory?: (url: string) => ChronikWsClientLike;
  /** Initial reconnect delay in milliseconds. Default `2000`. */
  readonly initialDelayMs?: number;
  /** Maximum reconnect delay in milliseconds. Default `60000`. */
  readonly maxDelayMs?: number;
  /** Current page origin for same-origin enforcement (defaults to `globalThis.location?.origin`). */
  readonly currentOrigin?: string;
}

/**
 * Validates that `origin` is an exact `http:` or `https:` origin matching `currentOrigin`
 * (when provided), and returns `${origin}/chronik`.
 */
export function validatedSameOriginChronikUrl(
  origin: string,
  currentOrigin: string | undefined = (globalThis as { location?: { origin?: string } }).location
    ?.origin
): string {
  if (typeof origin !== "string" || !origin) {
    throw new Error("Chronik WebSocket requires a configured origin.");
  }
  const parsed = new URL(origin);
  if (parsed.origin !== origin || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
    throw new Error("Chronik WebSocket requires an exact http: or https: origin.");
  }
  if (currentOrigin !== undefined && parsed.origin !== currentOrigin) {
    throw new Error("Chronik WebSocket must connect strictly to the same origin.");
  }
  return `${parsed.origin}/chronik`;
}

function resolveChronikWsUrl(options: SubscribeChronikOptions): string {
  if (options.url !== undefined) {
    if (typeof options.url !== "string" || !options.url) {
      throw new Error("Chronik WebSocket requires a non-empty url.");
    }
    const parsed = new URL(options.url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("Chronik WebSocket url must use http: or https:.");
    }
    return options.url.replace(/\/+$/, "");
  }
  return validatedSameOriginChronikUrl(options.origin ?? "", options.currentOrigin);
}

function formatUpstreamMessage(msg: WsMsgClient, order: ChronikCoreHashOrder): ChronikWsMessage {
  if (order === UPSTREAM_CORE_HASH_ORDER || msg.type === "Error") return { ...msg };

  const format = (hash: string) => convertCoreHashOrder(hash, UPSTREAM_CORE_HASH_ORDER, order);
  if (msg.type === "Tx") return { ...msg, txid: format(msg.txid) };

  return {
    ...msg,
    blockHash: format(msg.blockHash),
    ...(msg.coinbaseData && {
      coinbaseData: {
        ...msg.coinbaseData,
        outputs: msg.coinbaseData.outputs.map(output =>
          output.spentBy
            ? { ...output, spentBy: { ...output.spentBy, txid: format(output.spentBy.txid) } }
            : output
        ),
      },
    }),
  };
}

function defaultWsClient(url: string, hashOrder: ChronikCoreHashOrder): ChronikWsClientLike {
  const client = new ChronikClient([url]);
  return {
    ws(config) {
      const endpoint = client.ws({
        ...config,
        onMessage: (message) => config.onMessage(formatUpstreamMessage(message, hashOrder)),
      });
      const handleLegacyMessage = endpoint.handleMsg.bind(endpoint);
      let pending = Promise.resolve();
      endpoint.handleMsg = (event) => {
        const next = pending.then(async () => {
          const message = await decodeWsMessageData(event.data, hashOrder);
          if (!message) return;
          if (message.type === "Tx" && message.msgType === "TX_STATUS_CHANGED") {
            config.onMessage(message);
          } else {
            await handleLegacyMessage(event);
          }
        });
        // A malformed message must not prevent newer messages being handled.
        pending = next.catch(() => {});
        return pending;
      };
      return endpoint;
    },
  };
}

/**
 * Subscribes to Lotus Chronik block/transaction WebSocket notifications with
 * automatic exponential-backoff reconnect.
 */
export function subscribeChronikBlocks(options: SubscribeChronikOptions): ChronikWsSubscription {
  const {
    onBlock,
    onTx,
    txids = [],
    onReconnect,
    coreHashOrder = DEFAULT_CORE_HASH_ORDER,
    clientFactory = (url) => defaultWsClient(url, coreHashOrder),
    initialDelayMs = DEFAULT_WS_INITIAL_DELAY_MS,
    maxDelayMs = DEFAULT_WS_MAX_DELAY_MS,
  } = options;

  const chronikUrl = resolveChronikWsUrl(options);
  let closed = false;
  let ws: ChronikWsEndpointLike | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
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
    let endpoint: ChronikWsEndpointLike | undefined;
    try {
      const client = clientFactory(chronikUrl);
      endpoint = client.ws({
        autoReconnect: false,
        onMessage: (msg) => {
          if (closed || ws !== endpoint || !msg || msg.type === "Error") return;
          if (msg.type === "Block") {
            onBlock?.(msg);
          } else if (msg.type === "Tx") {
            if (onTx) {
              onTx(msg);
            } else {
              onBlock?.(msg);
            }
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
      for (const txid of txids) endpoint.subscribeToTxid?.(txid);
      await endpoint.waitForOpen();
      if (closed) {
        try {
          endpoint.unsubscribeFromBlocks();
        } catch {
          // ignore
        }
        try {
          endpoint.close();
        } catch {
          // ignore
        }
      }
    } catch {
      if (ws === endpoint) ws = undefined;
      if (endpoint) {
        try {
          endpoint.close();
        } catch {
          // ignore
        }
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
      try {
        active.unsubscribeFromBlocks();
      } catch {
        // ignore
      }
      try {
        active.close();
      } catch {
        // ignore
      }
    },
  };
}
