import type { FeeParameters } from './fees.js';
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
  /**
   * Confirmed spending transaction in this snapshot, when native read routes are used.
   * `expired` is true when that transaction took the coin under the expiry rule, without the
   * owner's key: someone else claimed it after its expiry height.
   */
  readonly spentBy?: { readonly txid: string; readonly height: number; readonly expired?: boolean };
  /**
   * The coin's expiry height, from the node's record of it. Until this height only the owner
   * can spend the coin; from a block at this height on, anyone may. Absent when the node sent
   * none; see `./expiry` for what a wallet does with it.
   */
  readonly expiryHeight?: number;
}

export type LotusTransactionState = 'confirmed' | 'pending' | 'unknown';

/** The node's published relay fee rate, from Chronik `GET /status` (`fee_rate`). */
export interface LotusFeeRate extends FeeParameters {
  /** Height of the tip the rate was computed on. */
  readonly height: number;
}

interface FeeStatus {
  readonly feeRate?: {
    readonly atomsPerKcu: bigint;
    readonly floorAtomsPerKcu: bigint;
    readonly height: bigint | number;
  };
  readonly authoritativeAnchor?: { readonly blockId: string; readonly height: bigint | number };
  readonly dustLimitAtoms?: bigint;
}

/** Read a fee quote only when it belongs to the authoritative tip in the same reply. */
export function feeRateFromStatus(status: FeeStatus): LotusFeeRate | undefined {
  const { feeRate: rate, authoritativeAnchor: tip, dustLimitAtoms } = status;
  if (!rate || !tip || typeof tip.blockId !== 'string' || !/^[a-f0-9]{64}$/i.test(tip.blockId)) return undefined;
  if (!dustLimitAtoms || dustLimitAtoms <= 0n ||
      !rate.atomsPerKcu || !rate.floorAtomsPerKcu ||
      rate.floorAtomsPerKcu <= 0n || rate.floorAtomsPerKcu > rate.atomsPerKcu) return undefined;
  const height = Number(rate.height);
  if (!Number.isSafeInteger(height) || height < 0 || (tip.height !== height && tip.height !== BigInt(height))) return undefined;
  return { relayAtomsPerKcu: rate.atomsPerKcu, floorAtomsPerKcu: rate.floorAtomsPerKcu, dustLimitAtoms, height };
}

export type { CoinLifespan as LotusCoinLifespan } from './expiry.js';
import type { CoinLifespan } from './expiry.js';

export interface LotusCoinRenewalStatus {
  readonly rates: LotusFeeRate;
  readonly lifespan: CoinLifespan;
}

/** What the node said when it refused a transaction for paying less than its fee floor. */
export interface LotusFeeTooLow {
  /** The fee the node asks for that transaction, in atoms. */
  readonly required: bigint;
  /** The fee the transaction paid, in atoms. */
  readonly paid: bigint;
  /** The node's rate when it refused, in atoms per 1,000 cost units. */
  readonly rate: bigint;
}

const FEE_TOO_LOW = /indexed-fee-too-low\b[^]*?\brequired=(\d+)\s+paid=(\d+)\s+rate=(\d+)/;

/**
 * Read an `indexed-fee-too-low` refusal: the reject reason followed by
 * `required=<atoms> paid=<atoms> rate=<atoms per 1,000 cost units>`. Any other text gives `undefined`.
 */
export function parseFeeTooLowRefusal(text: string | undefined): LotusFeeTooLow | undefined {
  const match = text === undefined ? null : FEE_TOO_LOW.exec(text);
  if (!match) return undefined;
  return { required: BigInt(match[1]!), paid: BigInt(match[2]!), rate: BigInt(match[3]!) };
}

/** The node answered and refused the transaction; it was not accepted by this call. */
export class LotusBroadcastRefused extends Error {
  readonly reason: string | undefined;
  /** Set when the node refused the transaction for paying less than its fee floor. */
  readonly feeTooLow: LotusFeeTooLow | undefined;

  constructor(reason?: string) {
    super(
      reason
        ? `The network refused the transaction: ${reason}`
        : 'The network refused the transaction',
    );
    this.name = 'LotusBroadcastRefused';
    this.reason = reason;
    this.feeTooLow = parseFeeTooLowRefusal(reason);
  }
}

/** A confirmed read must restart from a new index snapshot (`stale_snapshot`). */
export class LotusSnapshotExpired extends Error {
  readonly code = 'stale_snapshot';

  constructor(message = 'The confirmed index snapshot expired') {
    super(message);
    this.name = 'LotusSnapshotExpired';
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
  /** Throws {@link LotusBroadcastRefused} when the node explicitly refuses the tx. */
  broadcast(rawHex: string): Promise<void>;
  blockHash(height: number): Promise<string>;
  /**
   * The node's current relay fee rate. `undefined` when the node does not publish one; a wallet
   * cannot price a payment then, and must not guess.
   */
  feeRate?(): Promise<LotusFeeRate | undefined>;
  /**
   * The network's coin lifespan rule and the node's tip height, from `GET /status`
   * (`coin_lifespan`). `undefined` when the node publishes none; a wallet cannot tell when its
   * coins expire then.
   */
  coinLifespan?(): Promise<CoinLifespan | undefined>;
  /** Fee and lifespan from the same reply, for planning a renewal. */
  coinRenewalStatus?(): Promise<LotusCoinRenewalStatus | undefined>;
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

/** `coin_lifespan` as `@givelotus/chronik-client` decodes it from `GET /status`. */
export interface StatusCoinLifespan {
  readonly height: bigint | number;
  readonly targetBlockIntervalSeconds: number;
  readonly minBlocks: bigint | number;
  readonly maxBlocks: bigint | number;
}

/**
 * The published coin lifespan as the wallet uses it, or `undefined` when the node sent none or
 * sent values no chain could have.
 */
export function coinLifespanFromStatus(published: StatusCoinLifespan | undefined, rentQ32: string | undefined): CoinLifespan | undefined {
  if (!published || rentQ32 === undefined || !/^[0-9]+$/.test(rentQ32)) return undefined;
  const lifespan: CoinLifespan = {
    height: Number(published.height),
    targetBlockIntervalSeconds: published.targetBlockIntervalSeconds,
    minBlocks: Number(published.minBlocks),
    maxBlocks: Number(published.maxBlocks),
    rentAtomsPerBlockQ32: BigInt(rentQ32),
  };
  const whole = (value: number) => Number.isSafeInteger(value) && value >= 0;
  if (
    !whole(lifespan.height) ||
    !whole(lifespan.minBlocks) ||
    !whole(lifespan.maxBlocks) ||
    lifespan.minBlocks < 1 ||
    lifespan.maxBlocks < lifespan.minBlocks ||
    !(lifespan.targetBlockIntervalSeconds > 0) ||
    lifespan.rentAtomsPerBlockQ32 < 1n
  )
    return undefined;
  return lifespan;
}

interface RenewalStatus extends FeeStatus {
  readonly coinLifespan?: StatusCoinLifespan;
  readonly rentAtomsPerBlockQ32?: string;
}

/** Read renewal parameters only when the quote and lifespan refer to the same tip. */
export function coinRenewalStatusFromStatus(status: RenewalStatus): LotusCoinRenewalStatus | undefined {
  const rates = feeRateFromStatus(status);
  if (!rates) return undefined;
  const lifespan = coinLifespanFromStatus(status.coinLifespan, status.rentAtomsPerBlockQ32);
  return lifespan?.height === rates.height ? { rates, lifespan } : undefined;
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
  status?(): Promise<RenewalStatus>;
}

/**
 * Adapts an Option-B protobuf `@givelotus/chronik-client` instance to {@link LotusChronikClient},
 * mapping `ChronikBroadcastRefusedError` -> {@link LotusBroadcastRefused} and
 * `ChronikStaleSnapshotError` -> {@link LotusSnapshotExpired}.
 */
export function fromOptionBChronikClient(client: OptionBChronikClientLike): LotusChronikClient {
  const rethrowMapped = (err: unknown): never => {
    if (err instanceof Error) {
      if (err.name === 'ChronikBroadcastRefusedError' || err.name === 'LotusBroadcastRefused') {
        throw new LotusBroadcastRefused(err.message);
      }
      if (
        err.name === 'ChronikStaleSnapshotError' ||
        err.name === 'LotusSnapshotExpired' ||
        (err as { code?: unknown }).code === 'stale_snapshot'
      ) {
        throw new LotusSnapshotExpired(err.message);
      }
    }
    throw err;
  };

  const coinRenewalStatus = async (): Promise<LotusCoinRenewalStatus | undefined> => {
    if (!client.status) return undefined;
    try {
      return coinRenewalStatusFromStatus(await client.status());
    } catch (err) {
      return rethrowMapped(err);
    }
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
    async feeRate(): Promise<LotusFeeRate | undefined> {
      if (!client.status) return undefined;
      let status;
      try {
        status = await client.status();
      } catch (err) {
        return rethrowMapped(err);
      }
      return feeRateFromStatus(status);
    },
    async coinLifespan(): Promise<CoinLifespan | undefined> {
      return (await coinRenewalStatus())?.lifespan;
    },
    coinRenewalStatus,
  };
}
