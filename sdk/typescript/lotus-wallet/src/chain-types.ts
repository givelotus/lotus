/**
 * Brand-neutral native transaction types and cross-tab locking for `@givelotus/lotus-wallet`.
 */

export const DEFAULT_NATIVE_LOCK_PREFIX = 'givelotus:native-transaction';

export type ChainFamily = 'evm' | 'bitcoin' | 'solana' | 'cardano';

export interface ChainAddress {
  readonly raw: string;
}

export interface ChainTransaction {
  readonly txHash: string;
  readonly txid?: string;
  readonly relatedTxHashes?: ReadonlyArray<string>;
  readonly rawTransactions?: ReadonlyArray<string>;
  readonly rawTx?: Uint8Array;
  readonly broadcast?: boolean;
}

export interface NativeTransferRecord {
  readonly direction: 'sent' | 'received';
  readonly txid: string;
  readonly value: bigint;
  readonly fee?: bigint;
  readonly recipient?: string;
  readonly state: 'pending' | 'confirmed';
  readonly height?: number;
  readonly recordedAt?: number;
  readonly timestamp?: number;
  readonly maturing?: boolean;
  readonly valueKind?: 'net-wallet-debit';
  /**
   * Set on rows that are not payments.
   * - `coin-renewal`: the wallet spent its own ageing coins back to itself so that they do
   *   not expire. `value` is the amount kept and `fee` what it cost.
   * - `expired-claim`: coins of this wallet passed their expiry height and someone else
   *   spent them. `value` is what was taken.
   */
  readonly purpose?: 'coin-renewal' | 'expired-claim';
}

export class NativeTransactionSubmissionError extends Error {
  readonly transaction: ChainTransaction;
  readonly reason: unknown;

  constructor(params: { transaction: ChainTransaction; reason: unknown }) {
    super(`native transaction submission outcome is unknown for ${params.transaction.txHash}`);
    this.name = 'NativeTransactionSubmissionError';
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
        : 'The network refused the transaction; nothing was sent',
    );
    this.name = 'NativeTransactionRefusedError';
    this.reason = reason ?? '';
  }
}

export class NativeFeeExceededError extends Error {
  constructor(readonly fee: bigint) {
    super('The network fee rose above the reviewed fee; review the transfer again');
    this.name = 'NativeFeeExceededError';
  }
}

/**
 * The fee a payment needs is no longer the fee that was reviewed. Nothing was sent; `actualFee`
 * is the fee to show before asking again. `refused` is true when the network turned the
 * payment down for its fee, false when the difference was found before signing.
 */
export class LotusFeeChangedError extends Error {
  constructor(
    readonly actualFee: bigint,
    readonly refused = false,
  ) {
    super(
      refused
        ? 'The network fee went up before the payment was accepted. Nothing was sent.'
        : 'The network fee changed before signing',
    );
    this.name = 'LotusFeeChangedError';
  }
}

/** The node publishes no fee rate, so a payment cannot be priced. */
export class LotusFeeRateUnavailableError extends Error {
  constructor() {
    super('Sending is unavailable right now because the network did not report its current fee. Try again in a moment.');
    this.name = 'LotusFeeRateUnavailableError';
  }
}

export function nativeTransactionAttemptKey(params: {
  family: ChainFamily;
  chainIdentifier: string;
  address: string;
}): string {
  if (params.chainIdentifier.trim().length === 0) {
    throw new Error('Native transaction chain identifier must not be empty');
  }
  return `${params.family}:${encodeURIComponent(params.chainIdentifier)}:${params.address}`;
}

const nativeOperationQueues = new Map<string, Promise<void>>();

/**
 * Serializes one wallet's durable-attempt transition across instances. Browser hosts use the
 * Web Locks API under a brand-neutral lock prefix (`givelotus:native-transaction:<key>` by default).
 */
export async function runNativeTransactionExclusive<T>(
  key: string,
  coordinationScope: 'single-realm' | 'cross-process',
  operation: () => Promise<T>,
  lockPrefix: string = DEFAULT_NATIVE_LOCK_PREFIX,
): Promise<T> {
  const host = globalThis as {
    window?: unknown;
    navigator?: {
      locks?: {
        request<R>(name: string, callback: () => Promise<R>): Promise<R>;
      };
    };
  };
  if (coordinationScope !== 'single-realm') {
    throw new Error('Cross-process native transaction stores require an external coordinator');
  }
  const fullKey = `${lockPrefix}:${key}`;
  if (host.window !== undefined) {
    if (host.navigator?.locks === undefined) {
      throw new Error('Cross-context native transaction locking is unavailable');
    }
    return host.navigator.locks.request(fullKey, operation);
  }

  const previous = nativeOperationQueues.get(fullKey) ?? Promise.resolve();
  const run = previous.then(operation);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  nativeOperationQueues.set(fullKey, tail);
  try {
    return await run;
  } finally {
    if (nativeOperationQueues.get(fullKey) === tail) {
      nativeOperationQueues.delete(fullKey);
    }
  }
}
