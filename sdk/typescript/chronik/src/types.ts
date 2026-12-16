/**
 * Shared types, errors, and byte-order helpers for `@givelotus/chronik`.
 */
import type { ChronikCoreHashOrder } from "./hash-order.ts";
import type { LotusNodeChronikClient } from "./node-client.ts";

/** Maximum valid native Lotus (XPI) output amount in base units (`1n << 62n`). */
export const LOTUS_MAX_MONEY = 1n << 62n;

export type LotusTxStatus = "unconfirmed" | "frozen" | "confirmed";

export interface LotusUnconfirmedSpend {
  readonly txid: string;
  readonly inputIndex: number;
  readonly txStatus: Exclude<LotusTxStatus, "confirmed">;
}

export interface LotusIndexedCoin {
  /** Wire-order transaction ID (64 lowercase hex characters). */
  readonly txid: string;
  readonly outIdx: number;
  readonly value: bigint;
  /** Confirmation height, or -1 while the output is in the mempool. */
  readonly height: number;
  /** True when created by a block's coinbase transaction (spendable only once mature). */
  readonly coinbase: boolean;
  /** Confirmed spending transaction in this snapshot, when native read routes are used. */
  readonly spentBy?: { readonly txid: string; readonly height: number };
  readonly txStatus?: LotusTxStatus;
  /** Spend observed in the node's mempool, independent of the confirmed view. */
  readonly unconfirmedSpend?: LotusUnconfirmedSpend;
}

/** The node answered and refused the transaction; it was not accepted by this call. */
export class LotusBroadcastRefused extends Error {
  readonly reason: string | undefined;

  constructor(reason?: string) {
    super(
      reason
        ? `The network refused the transaction: ${reason}`
        : "The network refused the transaction"
    );
    this.name = "LotusBroadcastRefused";
    this.reason = reason;
  }
}

/** A confirmed read must restart from a new index snapshot (`stale_snapshot`). */
export class LotusSnapshotExpired extends Error {
  readonly code = "stale_snapshot";

  constructor(message = "The confirmed index snapshot expired") {
    super(message);
    this.name = "LotusSnapshotExpired";
  }
}

export interface LotusNativeReadProfile {
  readonly chainId: string;
  readonly genesis: string;
  readonly indexProfile: string;
  readonly rpcOrder: "native" | "reverse-native";
}

export interface LotusCoinReader {
  /** Opaque identity of the confirmed view shared by this reader's queries. */
  readonly snapshotIdentity?: string;
  /** Native coins locked to exactly `root` (one branch, path `[[0]]`), available at the node. */
  listUnspent(root: string): Promise<readonly LotusIndexedCoin[]>;
  /** True once a confirmed output was ever locked to `root`. */
  hasHistory(root: string): Promise<boolean>;
  /** Native outputs locked to exactly `root`, including spent and pending outputs when available. */
  listOutputs(root: string): Promise<readonly LotusIndexedCoin[]>;
  /** Height of the confirmed index tip used for these reads. */
  tipHeight(): Promise<number>;
  /** Unix timestamp (seconds) of the confirmed block at `height`, if available. */
  blockTimestamp?(height: number): Promise<number | undefined>;
}

export interface LotusWalletSnapshot extends LotusCoinReader {
  transactionState(txid: string): Promise<LotusTransactionState>;
}

export type LotusTransactionState = "confirmed" | "pending" | "unknown";

export interface LotusPaymentCodeApi {
  readonly base: string;
  readonly fetcher: typeof fetch;
  readonly rpcGenesisByteOrder?: ChronikCoreHashOrder;
}

export interface LotusChronikIndexer extends LotusCoinReader {
  /** Bind independent confirmed-coin queries to the same native index view. */
  readSnapshot?(
    checkpoint: { readonly height: number; readonly hash: string },
    signal?: AbortSignal
  ): Promise<LotusWalletSnapshot>;
  /** `confirmed` when mined, `pending` while in the mempool, `unknown` when the node lacks it. */
  transactionState(txid: string): Promise<LotusTransactionState>;
  /** Throws {@link LotusBroadcastRefused} when the node says no; any other error is unknown. */
  broadcast(rawHex: string): Promise<void>;
  /** Hash of the block at `height`, in the configured node’s order. */
  blockHash(height: number): Promise<string>;
  /** Snapshot-pinned Lotus Explorer API used for verified payment-code recovery. */
  readonly paymentCodeApi?: LotusPaymentCodeApi;
}

/** Minimal `ChronikClient` surface used for legacy tx/block lookups and transaction broadcast. */
export interface LotusChronikClientLike {
  tx(txid: string): Promise<{ readonly block?: unknown }>;
  block(height: number): Promise<{
    readonly blockInfo: {
      readonly hash: string;
      readonly timestamp?: number | string;
    };
  }>;
  broadcastTx(rawHex: string): Promise<unknown>;
}

export interface LotusChronikOptions {
  /** Chronik base URL, with or without a trailing slash. */
  readonly url: string;
  /** Gateway `fetch` implementation. Configure fetch on `nodeClient` for a direct node. */
  readonly fetch?: typeof fetch;
  /** Pin native read routes when the selected deployment provides them. */
  readonly nativeRead?: LotusNativeReadProfile;
  /** Hash order for default core Chronik requests and responses. Defaults to display order. */
  readonly coreHashOrder?: ChronikCoreHashOrder;
  /** Optional pre-constructed `ChronikClient` (or test double). */
  readonly chronikClient?: LotusChronikClientLike;
  /** Typed bare-node client with one URL and an explicit core selector order. Requires `nativeRead`. */
  readonly nodeClient?: LotusNodeChronikClient;
  /** Override maximum allowed output value (defaults to {@link LOTUS_MAX_MONEY}). */
  readonly maxMoney?: bigint;
}

const HEX_32 = /^[0-9a-f]{64}$/;

/** Reverse a 32-byte lowercase hex hash (wire order <-> legacy Chronik / RPC display order). */
export function reverseHex32(hex: string): string {
  if (!HEX_32.test(hex)) {
    throw new Error("Expected 32-byte lowercase hex string");
  }
  let out = "";
  for (let i = 62; i >= 0; i -= 2) {
    out += hex.slice(i, i + 2);
  }
  return out;
}
