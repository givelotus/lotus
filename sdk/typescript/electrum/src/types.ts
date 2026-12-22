/**
 * Shared types and errors for `@givelotus/electrum`.
 */

export interface ElectrumUtxo {
  readonly tx_hash: string;
  readonly tx_pos: number;
  readonly value: number;
  readonly height: number;
}

export interface ElectrumHistoryItem {
  readonly tx_hash: string;
  readonly height: number;
  readonly fee?: number;
}

export interface ElectrumBalance {
  readonly confirmed: number;
  readonly unconfirmed: number;
}

export interface ElectrumWebSocketLike {
  readonly readyState: number;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: unknown) => void) | null;
  send(data: string): void;
  close(): void;
}

export type ElectrumWebSocketConstructor = new (url: string) => ElectrumWebSocketLike;

export interface ElectrumClientOptions {
  /** Ordered list of WebSocket endpoints (e.g. `['wss://electrum.example:50004']`). */
  readonly endpoints: readonly string[];
  /** Client identifier passed to `server.version`. Default `'LotusElectrum/1.0'`. */
  readonly clientName?: string;
  /** Protocol version string passed to `server.version`. Default `'1.4'`. */
  readonly protocolVersion?: string;
  /** Keep-alive ping interval in milliseconds. Default `30000` (30s). Set `<= 0` to disable. */
  readonly pingIntervalMs?: number;
  /** Base delay for exponential backoff on reconnect in milliseconds. Default `1000` (1s). */
  readonly reconnectBaseDelayMs?: number;
  /** Maximum delay for exponential backoff on reconnect in milliseconds. Default `30000` (30s). */
  readonly reconnectMaxDelayMs?: number;
  /** Default request timeout in milliseconds. Default `10000` (10s). */
  readonly requestTimeoutMs?: number;
  /** Optional custom WebSocket constructor for tests or environments without global WebSocket. */
  readonly WebSocketClass?: ElectrumWebSocketConstructor;
}

/** The server answered the request with an error: it was received and refused. */
export class ElectrumRpcError extends Error {
  readonly method: string;
  readonly serverMessage: string;
  /** The JSON-RPC error code, when the answer carried one. */
  readonly code: number | undefined;

  constructor(method: string, serverMessage: string, code?: number) {
    super(`Electrum RPC error (${method}): ${serverMessage}`);
    this.name = "ElectrumRpcError";
    this.method = method;
    this.serverMessage = serverMessage;
    this.code = code;
  }
}

export interface IndexedOutput {
  readonly txid: string;
  readonly vout: number;
  readonly amount: bigint;
  /** `0` or less while unconfirmed. */
  readonly height: number;
}

/** The node answered and refused the transaction: it was not broadcast by this call. */
export class ElectrumBroadcastRefused extends Error {
  /** The node's wording, when the indexer passed one on. */
  readonly reason: string | undefined;

  constructor(reason?: string) {
    super(
      reason
        ? `The network refused the transaction: ${reason}`
        : "The network refused the transaction"
    );
    this.name = "ElectrumBroadcastRefused";
    this.reason = reason;
  }
}

/** High-level UTXO indexer interface backed by an Electrum JSON-RPC client. */
export interface ElectrumIndexer {
  listUnspent(scriptPubKey: Uint8Array): Promise<readonly IndexedOutput[]>;
  /** True once the script has ever been paid, confirmed or not. */
  hasHistory(scriptPubKey: Uint8Array): Promise<boolean>;
  /** True when the indexer knows the transaction, in a block or in its mempool. */
  hasTransaction(txid: string): Promise<boolean>;
  /**
   * Current positive inclusion height from this script's chain history; `undefined` means pending.
   * Unlike `listUnspent`, this remains observable after the recipient spends the output.
   */
  transactionConfirmation(
    txid: string,
    scriptPubKey: Uint8Array
  ): Promise<{ readonly height: number } | undefined>;
  /** Throws {@link ElectrumBroadcastRefused} when the node answers no; anything else means unknown. */
  broadcast(rawHex: string): Promise<void>;
  /** Base units per virtual byte for prompt confirmation, when the server can estimate one. */
  feeRate(): Promise<bigint | undefined>;
}
