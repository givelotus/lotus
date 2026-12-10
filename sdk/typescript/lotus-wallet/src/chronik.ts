/**
 * Unified Chronik adapter contract for `@givelotus/lotus-wallet`.
 *
 * Compatible with BOTH `@givelotus/chronik` (`LotusChronikIndexer`) AND
 * Option-B's protobuf `@givelotus/chronik-client` (`ChronikClient` + `LotusSnapshotSession`).
 */

export const LOTUS_MAX_MONEY = 1n << 62n;

export interface LotusIndexedCoin {
  /** Wire-order transaction ID (64 lowercase hex characters). */
  readonly txid: string;
  readonly outIdx: number;
  readonly value: bigint;
  readonly height: number;
  /** True when created by a block's coinbase transaction (spendable only once mature). */
  readonly coinbase: boolean;
  /** Confirmed spending transaction in this snapshot, when native read routes are used. */
  readonly spentBy?: { readonly txid: string; readonly height: number };
}

export type LotusTransactionState = 'confirmed' | 'pending' | 'unknown';

/** The node answered and refused the transaction; it was not accepted by this call. */
export class LotusV2BroadcastRefused extends Error {
  readonly reason: string | undefined;

  constructor(reason?: string) {
    super(
      reason
        ? `The network refused the transaction: ${reason}`
        : 'The network refused the transaction',
    );
    this.name = 'LotusV2BroadcastRefused';
    this.reason = reason;
  }
}

/** A confirmed read must restart from a new index snapshot (`stale_snapshot`). */
export class LotusV2SnapshotExpired extends Error {
  readonly code = 'stale_snapshot';

  constructor(message = 'The confirmed index snapshot expired') {
    super(message);
    this.name = 'LotusV2SnapshotExpired';
  }
}

export interface LotusCoinReader {
  readonly snapshotIdentity?: string;
  listUnspent(root: string): Promise<readonly LotusIndexedCoin[]>;
  hasHistory(root: string): Promise<boolean>;
  listOutputs(root: string): Promise<readonly LotusIndexedCoin[]>;
  tipHeight(): Promise<number>;
  blockTimestamp?(height: number): Promise<number | undefined>;
}

export interface LotusWalletSnapshot extends LotusCoinReader {
  transactionState(txid: string): Promise<LotusTransactionState>;
}

/**
 * Canonical wallet-facing Chronik client interface.
 * Both `@givelotus/chronik`'s `LotusChronikIndexer` and Option-B's protobuf
 * `@givelotus/chronik-client` adapt cleanly to this interface.
 */
export interface LotusChronikClient extends LotusCoinReader {
  readSnapshot?(
    checkpoint: { readonly height: number; readonly hash: string },
    signal?: AbortSignal,
  ): Promise<LotusWalletSnapshot>;
  transactionState(txid: string): Promise<LotusTransactionState>;
  /** Throws {@link LotusV2BroadcastRefused} when the node explicitly refuses the tx. */
  broadcast(rawHex: string): Promise<void>;
  blockHash(height: number): Promise<string>;
}

const HEX_32 = /^[0-9a-f]{64}$/;

/** Reverse a 32-byte lowercase hex hash (wire order <-> RPC/legacy Chronik display order). */
export function reverseHex32(hex: string): string {
  if (!HEX_32.test(hex)) {
    throw new Error('Expected 32-byte lowercase hex string');
  }
  let out = '';
  for (let i = 62; i >= 0; i -= 2) {
    out += hex.slice(i, i + 2);
  }
  return out;
}

/**
 * Structural shape of Option-B's protobuf `@givelotus/chronik-client` (`ChronikClient`)
 * so `@givelotus/lotus-wallet` can wrap it without a hard compile-time dependency.
 */
export interface OptionBChronikClientLike {
  broadcastTx(rawTx: string | Uint8Array): Promise<unknown>;
  tx(txid: string): Promise<{ readonly block?: { readonly height?: number } }>;
  block(height: number): Promise<{
    readonly blockInfo: { readonly hash: string; readonly timestamp?: number | bigint };
  }>;
  blockchainInfo(): Promise<{ readonly tipHeight: number; readonly tipHash: string }>;
  branchUtxos?(rootHex: string): Promise<readonly LotusIndexedCoin[]>;
  branchHistory?(rootHex: string): Promise<readonly LotusIndexedCoin[]>;
}

/**
 * Adapts an Option-B protobuf `@givelotus/chronik-client` instance to {@link LotusChronikClient},
 * mapping `ChronikBroadcastRefusedError` -> {@link LotusV2BroadcastRefused} and
 * `ChronikStaleSnapshotError` -> {@link LotusV2SnapshotExpired}.
 */
export function fromOptionBChronikClient(client: OptionBChronikClientLike): LotusChronikClient {
  const rethrowMapped = (err: unknown): never => {
    if (err instanceof Error) {
      if (err.name === 'ChronikBroadcastRefusedError' || err.name === 'LotusBroadcastRefused') {
        throw new LotusV2BroadcastRefused(err.message);
      }
      if (
        err.name === 'ChronikStaleSnapshotError' ||
        err.name === 'LotusSnapshotExpired' ||
        (err as { code?: unknown }).code === 'stale_snapshot'
      ) {
        throw new LotusV2SnapshotExpired(err.message);
      }
    }
    throw err;
  };

  return {
    async listUnspent(root: string): Promise<readonly LotusIndexedCoin[]> {
      if (!client.branchUtxos) return [];
      try {
        return await client.branchUtxos(root);
      } catch (err) {
        return rethrowMapped(err);
      }
    },
    async listOutputs(root: string): Promise<readonly LotusIndexedCoin[]> {
      if (!client.branchHistory) return this.listUnspent(root);
      try {
        return await client.branchHistory(root);
      } catch (err) {
        return rethrowMapped(err);
      }
    },
    async hasHistory(root: string): Promise<boolean> {
      const outputs = await this.listOutputs(root);
      return outputs.length > 0;
    },
    async tipHeight(): Promise<number> {
      try {
        const info = await client.blockchainInfo();
        return info.tipHeight;
      } catch (err) {
        return rethrowMapped(err);
      }
    },
    async blockHash(height: number): Promise<string> {
      try {
        const blk = await client.block(height);
        return blk.blockInfo.hash;
      } catch (err) {
        return rethrowMapped(err);
      }
    },
    async blockTimestamp(height: number): Promise<number | undefined> {
      try {
        const blk = await client.block(height);
        return blk.blockInfo.timestamp !== undefined
          ? Number(blk.blockInfo.timestamp)
          : undefined;
      } catch {
        return undefined;
      }
    },
    async transactionState(txid: string): Promise<LotusTransactionState> {
      try {
        const tx = await client.tx(reverseHex32(txid));
        return tx.block ? 'confirmed' : 'pending';
      } catch {
        return 'unknown';
      }
    },
    async broadcast(rawHex: string): Promise<void> {
      try {
        await client.broadcastTx(rawHex);
      } catch (err) {
        return rethrowMapped(err);
      }
    },
  };
}
