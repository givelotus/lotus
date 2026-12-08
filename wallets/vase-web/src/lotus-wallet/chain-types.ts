/** Minimal shared wallet types and cross-tab transaction locking for Lotus Vase Web. */

export type ChainFamily = "evm" | "bitcoin" | "solana";

/** Canonical address value passed across the application/chain boundary. */
export interface ChainAddress {
  readonly raw: string;
}

/** A submitted (or signed-for-merchant-broadcast) native-chain transaction. */
export interface ChainTransaction {
  readonly txHash: string;
  readonly txid?: string;
  readonly relatedTxHashes?: ReadonlyArray<string>;
  readonly rawTransactions?: ReadonlyArray<string>;
  readonly rawTx?: Uint8Array;
  readonly broadcast?: boolean;
}

export interface NativeTransferRecord {
  readonly direction: "sent" | "received";
  readonly txid: string;
  readonly value: bigint;
  readonly fee?: bigint;
  readonly recipient?: string;
  readonly state: "pending" | "confirmed";
  readonly height?: number;
  readonly recordedAt?: number;
  /** Unix timestamp in seconds (from Chronik block header or timeFirstSeen). */
  readonly timestamp?: number;
  /** True when a confirmed coinbase receipt is still within the 100-block maturity window. */
  readonly maturing?: boolean;
  readonly valueKind?: "net-wallet-debit";
}

export interface NativeWalletHandle {
  readonly family: ChainFamily;
  readonly chainIdentifier: string;
  readonly networkId: string;
  readonly identity: {
    readonly address: ChainAddress;
    readonly displayAddress: string;
  };
}

export class NativeTransactionSubmissionError extends Error {
  readonly transaction: ChainTransaction;
  readonly reason: unknown;

  constructor(params: { transaction: ChainTransaction; reason: unknown }) {
    super(`native transaction submission outcome is unknown for ${params.transaction.txHash}`);
    this.name = "NativeTransactionSubmissionError";
    this.transaction = params.transaction;
    this.reason = params.reason;
  }
}

export class NativeTransactionRefusedError extends Error {
  readonly reason: string;

  constructor(reason?: string) {
    super(
      reason
        ? `The network refused the transaction: ${reason}`
        : "The network refused the transaction; nothing was sent"
    );
    this.name = "NativeTransactionRefusedError";
    this.reason = reason ?? "";
  }
}

export class NativeFeeExceededError extends Error {
  constructor(readonly fee: bigint) {
    super("The network fee rose above the reviewed fee; review the transfer again");
    this.name = "NativeFeeExceededError";
  }
}

export function nativeTransactionAttemptKey(params: {
  family: ChainFamily;
  chainIdentifier: string;
  address: string;
}): string {
  if (params.chainIdentifier.trim().length === 0) {
    throw new Error("Native transaction chain identifier must not be empty");
  }
  return `${params.family}:${encodeURIComponent(params.chainIdentifier)}:${params.address}`;
}

const nativeOperationQueues = new Map<string, Promise<void>>();

/**
 * Serializes one wallet's durable-attempt transition across instances. Browser hosts require the
 * Web Locks API so separate tabs cannot overwrite or clear each other's in-flight payment.
 */
export async function runNativeTransactionExclusive<T>(
  key: string,
  coordinationScope: "single-realm" | "cross-process",
  operation: () => Promise<T>
): Promise<T> {
  const host = globalThis as {
    window?: unknown;
    navigator?: {
      locks?: {
        request<R>(name: string, callback: () => Promise<R>): Promise<R>;
      };
    };
  };
  if (coordinationScope !== "single-realm") {
    throw new Error("Cross-process native transaction stores require an external coordinator");
  }
  if (host.window !== undefined) {
    if (host.navigator?.locks === undefined) {
      throw new Error("Cross-context native transaction locking is unavailable");
    }
    return host.navigator.locks.request(`frank:native-transaction:${key}`, operation);
  }

  const previous = nativeOperationQueues.get(key) ?? Promise.resolve();
  const run = previous.then(operation);
  const tail = run.then(
    () => undefined,
    () => undefined
  );
  nativeOperationQueues.set(key, tail);
  try {
    return await run;
  } finally {
    if (nativeOperationQueues.get(key) === tail) {
      nativeOperationQueues.delete(key);
    }
  }
}
