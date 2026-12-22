/**
 * Browser- and Node-safe Electrum JSON-RPC 2.0 protocol client over WebSocket.
 *
 * Features:
 * - Multiple server endpoints with automatic failover and rotation
 * - Keep-alive heartbeat (`server.ping`)
 * - Auto-reconnect with exponential backoff on dropped connections
 * - Automatic re-subscription of active scripthashes upon reconnect
 * - Electrum scripthash computation (reversed SHA-256 digest of scriptPubKey)
 */
import { sha256 } from "@noble/hashes/sha256";
import {
  ElectrumRpcError,
  type ElectrumBalance,
  type ElectrumClientOptions,
  type ElectrumHistoryItem,
  type ElectrumUtxo,
  type ElectrumWebSocketConstructor,
  type ElectrumWebSocketLike,
} from "./types.ts";

interface PendingRequest {
  readonly method: string;
  readonly resolve: (result: unknown) => void;
  readonly reject: (error: unknown) => void;
  readonly timeoutTimer: ReturnType<typeof setTimeout>;
}

const textDecoder = new TextDecoder();

function getWebSocketConstructor(
  customWs?: ElectrumWebSocketConstructor
): ElectrumWebSocketConstructor {
  if (customWs) return customWs;
  const globalWs = (globalThis as { WebSocket?: ElectrumWebSocketConstructor }).WebSocket;
  if (globalWs) return globalWs;
  throw new Error(
    "No WebSocket implementation found. Provide WebSocketClass in ElectrumClientOptions."
  );
}

function concatUint8Arrays(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function messageDataToString(data: unknown): string {
  if (typeof data === "string") return data;
  if (data instanceof Uint8Array) return textDecoder.decode(data);
  if (data instanceof ArrayBuffer) return textDecoder.decode(new Uint8Array(data));
  if (ArrayBuffer.isView(data)) {
    return textDecoder.decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  }
  if (Array.isArray(data)) {
    const chunks: Uint8Array[] = [];
    for (const part of data) {
      if (part instanceof Uint8Array) {
        chunks.push(part);
      } else if (ArrayBuffer.isView(part)) {
        chunks.push(new Uint8Array(part.buffer, part.byteOffset, part.byteLength));
      } else if (part instanceof ArrayBuffer) {
        chunks.push(new Uint8Array(part));
      }
    }
    return textDecoder.decode(concatUint8Arrays(chunks));
  }
  return String(data);
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/^0x/i, "");
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error("Expected valid hex string for scriptPubKey");
  }
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/**
 * Calculates the Electrum scripthash from a `scriptPubKey` (`Uint8Array` or hex string).
 * Electrum defines scripthash as the SHA-256 of the `scriptPubKey` with bytes reversed, hex-encoded.
 */
export function toElectrumScriptHash(script: Uint8Array | string): string {
  const bytes = typeof script === "string" ? hexToBytes(script) : script;
  const digest = sha256(bytes);
  let hex = "";
  for (let i = digest.length - 1; i >= 0; i--) {
    const byte = digest[i]!;
    hex += byte < 16 ? "0" + byte.toString(16) : byte.toString(16);
  }
  return hex;
}

export class ElectrumClient {
  private readonly options: ElectrumClientOptions;
  private endpointIndex = 0;
  private socket: ElectrumWebSocketLike | undefined;
  private connectPromise: Promise<void> | undefined;
  private isClosed = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  private requestId = 0;
  private readonly pendingRequests = new Map<number, PendingRequest>();
  private readonly subscriptions = new Map<string, Set<(status: string | null) => void>>();

  constructor(options: ElectrumClientOptions) {
    if (!options.endpoints || options.endpoints.length === 0) {
      throw new Error("ElectrumClient requires at least one endpoint URL");
    }
    this.options = {
      pingIntervalMs: 30_000,
      reconnectBaseDelayMs: 1_000,
      reconnectMaxDelayMs: 30_000,
      requestTimeoutMs: 10_000,
      clientName: "LotusElectrum/1.0",
      protocolVersion: "1.4",
      ...options,
    };
  }

  get isConnected(): boolean {
    return this.socket !== undefined && this.socket.readyState === 1;
  }

  get currentEndpoint(): string {
    return this.options.endpoints[this.endpointIndex]!;
  }

  get currentEndpointIndex(): number {
    return this.endpointIndex;
  }

  /**
   * Connects to the active Electrum endpoint. If the current endpoint fails, rotates
   * and attempts failover to the next available endpoint.
   */
  async connect(): Promise<void> {
    if (this.isClosed) {
      throw new Error("ElectrumClient is closed");
    }
    if (this.isConnected) {
      return;
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.connectPromise = this.attemptConnect();
    try {
      await this.connectPromise;
    } finally {
      this.connectPromise = undefined;
    }
  }

  private async attemptConnect(): Promise<void> {
    const totalEndpoints = this.options.endpoints.length;
    let lastError: unknown = null;

    for (let i = 0; i < totalEndpoints; i++) {
      if (this.isClosed) return;
      const endpoint = this.options.endpoints[this.endpointIndex]!;
      try {
        await this.connectToEndpoint(endpoint);
        this.reconnectAttempts = 0;
        this.startHeartbeat();
        await this.resubscribeActiveScriptHashes();
        return;
      } catch (err) {
        lastError = err;
        // Rotate to next endpoint for failover
        this.endpointIndex = (this.endpointIndex + 1) % totalEndpoints;
      }
    }

    // If all endpoints failed, schedule background reconnect and rethrow
    this.scheduleReconnect();
    throw lastError ?? new Error("Failed to connect to any Electrum server endpoint");
  }

  private connectToEndpoint(endpoint: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let resolved = false;
      const WS = getWebSocketConstructor(this.options.WebSocketClass);

      let socket: ElectrumWebSocketLike;
      try {
        socket = new WS(endpoint);
      } catch (err) {
        reject(err);
        return;
      }

      const cleanup = () => {
        socket.onopen = null;
        socket.onerror = null;
      };

      socket.onopen = () => {
        resolved = true;
        cleanup();
        this.socket = socket;
        this.bindSocketEvents(socket);
        resolve();
      };

      socket.onerror = (event: unknown) => {
        if (!resolved) {
          cleanup();
          try {
            socket.close();
          } catch {
            // ignore
          }
          const err =
            (event as { error?: unknown } | undefined)?.error ||
            new Error(`WebSocket connection failed for endpoint: ${endpoint}`);
          reject(err);
        }
      };

      socket.onclose = () => {
        if (!resolved) {
          cleanup();
          reject(new Error(`WebSocket closed before open event: ${endpoint}`));
        }
      };
    });
  }

  private bindSocketEvents(socket: ElectrumWebSocketLike): void {
    socket.onmessage = (event) => {
      const raw = messageDataToString(event.data);
      const lines = raw.split("\n").filter((line) => line.trim().length > 0);
      for (const line of lines) {
        try {
          const msg: unknown = JSON.parse(line);
          this.handleMessage(msg);
        } catch (err) {
          console.warn("ElectrumClient JSON parse error:", line, err);
        }
      }
    };

    socket.onclose = () => {
      if (this.socket === socket) {
        this.handleConnectionDrop();
      }
    };

    socket.onerror = (err: unknown) => {
      const message =
        err && typeof err === "object" && "message" in err
          ? (err as { message?: unknown }).message
          : err;
      console.warn(`ElectrumClient socket error on ${this.currentEndpoint}:`, message);
      if (this.socket === socket) {
        this.handleConnectionDrop();
      }
    };
  }

  private handleMessage(rawMsg: unknown): void {
    if (!rawMsg || typeof rawMsg !== "object") return;
    const msg = rawMsg as {
      id?: unknown;
      error?: unknown;
      result?: unknown;
      method?: unknown;
      params?: unknown;
    };

    // Correlation with pending request
    if (typeof msg.id === "number") {
      const pending = this.pendingRequests.get(msg.id);
      if (pending) {
        this.pendingRequests.delete(msg.id);
        clearTimeout(pending.timeoutTimer);
        if (msg.error) {
          const errObj = msg.error as { message?: unknown; code?: unknown };
          const errorMsg =
            typeof msg.error === "string"
              ? msg.error
              : typeof errObj?.message === "string"
                ? errObj.message
                : JSON.stringify(msg.error);
          pending.reject(
            new ElectrumRpcError(
              pending.method,
              errorMsg,
              typeof errObj?.code === "number" ? errObj.code : undefined
            )
          );
        } else {
          pending.resolve(msg.result);
        }
      }
      return;
    }

    // Server-push notification (no id)
    if (msg.method === "blockchain.scripthash.subscribe") {
      const params = msg.params;
      if (Array.isArray(params) && params.length >= 2) {
        const scriptHash = String(params[0]).toLowerCase();
        const status = params[1] === null ? null : String(params[1]);
        const listeners = this.subscriptions.get(scriptHash);
        if (listeners) {
          for (const cb of listeners) {
            try {
              cb(status);
            } catch (e) {
              console.error("Error in scriptHash subscription callback:", e);
            }
          }
        }
      }
    }
  }

  private handleConnectionDrop(): void {
    if (this.isClosed) return;
    this.stopHeartbeat();

    if (this.socket) {
      try {
        this.socket.onopen = null;
        this.socket.onmessage = null;
        this.socket.onerror = null;
        this.socket.onclose = null;
        this.socket.close();
      } catch {
        // ignore
      }
      this.socket = undefined;
    }

    // Reject all in-flight pending requests with connection drop error
    for (const [id, pending] of this.pendingRequests.entries()) {
      clearTimeout(pending.timeoutTimer);
      pending.reject(
        new Error(`Electrum connection dropped while awaiting ${pending.method} (id=${id})`)
      );
    }
    this.pendingRequests.clear();

    // Rotate endpoint for failover on next attempt
    this.endpointIndex = (this.endpointIndex + 1) % this.options.endpoints.length;

    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.isClosed || this.reconnectTimer) return;
    const baseDelay = this.options.reconnectBaseDelayMs ?? 1_000;
    const maxDelay = this.options.reconnectMaxDelayMs ?? 30_000;
    const delay = Math.min(baseDelay * Math.pow(2, this.reconnectAttempts), maxDelay);
    this.reconnectAttempts++;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (!this.isClosed) {
        this.connect().catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          console.warn("ElectrumClient reconnect attempt failed:", message);
        });
      }
    }, delay);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    const interval = this.options.pingIntervalMs ?? 30_000;
    if (interval <= 0) return;

    this.heartbeatTimer = setInterval(async () => {
      if (!this.isConnected || this.isClosed) return;
      try {
        await this.ping();
      } catch (err) {
        if (!this.isClosed && this.isConnected) {
          console.warn("ElectrumClient heartbeat ping failed, dropping socket:", err);
          this.handleConnectionDrop();
        }
      }
    }, interval);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
  }

  private async resubscribeActiveScriptHashes(): Promise<void> {
    const hashes = Array.from(this.subscriptions.keys());
    for (const scriptHash of hashes) {
      this.rawRequest<string | null>("blockchain.scripthash.subscribe", [scriptHash])
        .then((status) => {
          const listeners = this.subscriptions.get(scriptHash);
          if (listeners) {
            for (const cb of listeners) {
              try {
                cb(status);
              } catch (e) {
                console.error("Error in resubscription callback:", e);
              }
            }
          }
        })
        .catch((err: unknown) => {
          if (!this.isClosed) {
            const message = err instanceof Error ? err.message : String(err);
            console.warn(
              `Failed to re-subscribe scriptHash ${scriptHash} after reconnect:`,
              message
            );
          }
        });
    }
  }

  private sendPayload(payload: string): void {
    if (!this.socket || this.socket.readyState !== 1) {
      throw new Error("ElectrumClient WebSocket is not open");
    }
    this.socket.send(payload);
  }

  /**
   * Executes a raw JSON-RPC 2.0 request over the established WebSocket connection.
   */
  rawRequest<T>(method: string, params: unknown[] = []): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (this.isClosed) {
        reject(new Error("ElectrumClient is closed"));
        return;
      }
      if (!this.isConnected) {
        reject(new Error("ElectrumClient is not connected"));
        return;
      }

      const id = ++this.requestId;
      const timeoutMs = this.options.requestTimeoutMs ?? 10_000;
      const timeoutTimer = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error(`Electrum request timed out after ${timeoutMs}ms: ${method} (id=${id})`));
      }, timeoutMs);

      this.pendingRequests.set(id, {
        method,
        resolve: resolve as (result: unknown) => void,
        reject,
        timeoutTimer,
      });

      const payload = JSON.stringify({
        jsonrpc: "2.0",
        id,
        method,
        params,
      });

      try {
        this.sendPayload(payload);
      } catch (err) {
        clearTimeout(timeoutTimer);
        this.pendingRequests.delete(id);
        reject(err);
      }
    });
  }

  /**
   * Sends a request, auto-connecting if the connection is not yet active.
   */
  async request<T>(method: string, ...params: unknown[]): Promise<T> {
    if (this.isClosed) {
      throw new Error("ElectrumClient is closed");
    }
    if (!this.isConnected) {
      await this.connect();
    }
    return this.rawRequest<T>(method, params);
  }

  /**
   * Performs server version negotiation handshake.
   */
  async serverVersion(
    clientName = this.options.clientName ?? "LotusElectrum/1.0",
    protocolVersion = this.options.protocolVersion ?? "1.4"
  ): Promise<[string, string] | string> {
    return this.request("server.version", clientName, protocolVersion);
  }

  /**
   * Sends keep-alive ping.
   */
  async ping(): Promise<null> {
    return this.request("server.ping");
  }

  /**
   * Retrieves unspent transaction outputs (UTXOs) for the given scripthash.
   */
  async listUnspent(scriptHash: string): Promise<ElectrumUtxo[]> {
    return this.request("blockchain.scripthash.listunspent", scriptHash.toLowerCase());
  }

  /**
   * Retrieves confirmed and unconfirmed balance for the given scripthash.
   */
  async getBalance(scriptHash: string): Promise<ElectrumBalance> {
    return this.request("blockchain.scripthash.get_balance", scriptHash.toLowerCase());
  }

  /**
   * Retrieves transaction history for the given scripthash.
   */
  async getHistory(scriptHash: string): Promise<ElectrumHistoryItem[]> {
    return this.request("blockchain.scripthash.get_history", scriptHash.toLowerCase());
  }

  /**
   * Broadcasts a serialized raw transaction hex string to the network.
   */
  async broadcastTransaction(rawTxHex: string): Promise<string> {
    const cleanHex = rawTxHex.replace(/^0x/i, "");
    return this.request("blockchain.transaction.broadcast", cleanHex);
  }

  /**
   * Subscribes to status updates for a scripthash. Returns the initial status string or null.
   */
  async subscribeScriptHash(
    scriptHash: string,
    callback: (status: string | null) => void
  ): Promise<string | null> {
    const normalized = scriptHash.toLowerCase();
    let listeners = this.subscriptions.get(normalized);
    if (!listeners) {
      listeners = new Set();
      this.subscriptions.set(normalized, listeners);
    }
    listeners.add(callback);

    return this.request<string | null>("blockchain.scripthash.subscribe", normalized);
  }

  /**
   * Unsubscribes from status updates for a scripthash.
   */
  async unsubscribeScriptHash(scriptHash: string): Promise<boolean> {
    const normalized = scriptHash.toLowerCase();
    const existed = this.subscriptions.delete(normalized);
    if (this.isConnected) {
      try {
        this.sendPayload(
          JSON.stringify({
            jsonrpc: "2.0",
            id: ++this.requestId,
            method: "blockchain.scripthash.unsubscribe",
            params: [normalized],
          })
        );
      } catch {
        // Unsubscribe is optional in standard Electrum; ignore if server doesn't implement
      }
    }
    return existed;
  }

  /**
   * Permanently closes the client, disconnecting any active socket and clearing all timers.
   */
  async close(): Promise<void> {
    this.isClosed = true;
    this.stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }

    if (this.socket) {
      try {
        this.socket.onopen = null;
        this.socket.onmessage = null;
        this.socket.onerror = null;
        this.socket.onclose = null;
        this.socket.close();
      } catch {
        // ignore
      }
      this.socket = undefined;
    }

    for (const [id, pending] of this.pendingRequests.entries()) {
      clearTimeout(pending.timeoutTimer);
      pending.reject(new Error(`ElectrumClient closed (id=${id})`));
    }
    this.pendingRequests.clear();
    this.subscriptions.clear();
  }
}
