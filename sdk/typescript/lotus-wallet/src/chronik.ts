import type { FeeParameters } from './fees.js';
import {
  normalizeLotusCoinStatus,
  spendableLotusBranchItems,
  type LotusCoinStatus,
} from '@givelotus/nakamoto/lotus';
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
  readonly txStatus?: LotusCoinStatus;
  readonly unconfirmedSpend?: {
    readonly txid: string;
    readonly inputIndex: number;
    readonly txStatus: LotusCoinStatus;
  };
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

export type LotusTransactionState = 'confirmed' | 'frozen' | 'pending' | 'unknown';

/** The node's published relay fee rate, from Chronik `GET /status` (`fee_rate`). */
export interface LotusFeeRate extends FeeParameters {
  /** Height of the tip the rate was computed on. */
  readonly height: number;
  /** Digest of the tip used to compute the rate, absent on older nodes. */
  readonly blockId?: string;
}

interface FeeStatus {
  readonly feeRate?: {
    readonly atomsPerKcu: bigint;
    readonly floorAtomsPerKcu: bigint;
    readonly height: bigint | number;
    readonly blockId?: string;
  };
  readonly authoritativeAnchor?: { readonly blockId: string; readonly height: bigint | number };
  readonly binding?: Pick<NativeBinding, 'chainId' | 'genesis'>;
  readonly dustLimitAtoms?: bigint;
}

/** Read a fee quote for the authoritative tip and the expected chain in the same reply. */
export function feeRateFromStatus(status: FeeStatus, chainId?: string, genesisHash?: string): LotusFeeRate | undefined {
  const { feeRate: rate, authoritativeAnchor: tip, binding, dustLimitAtoms } = status;
  if ((chainId !== undefined && binding?.chainId !== chainId) ||
      (genesisHash !== undefined && binding?.genesis !== genesisHash)) return undefined;
  if (!rate || !tip || typeof tip.blockId !== 'string' || !/^[a-f0-9]{64}$/i.test(tip.blockId)) return undefined;
  if (rate.blockId !== undefined &&
      (!/^[a-f0-9]{64}$/i.test(rate.blockId) || rate.blockId.toLowerCase() !== tip.blockId.toLowerCase())) return undefined;
  if (!dustLimitAtoms || dustLimitAtoms <= 0n ||
      !rate.atomsPerKcu || !rate.floorAtomsPerKcu ||
      rate.floorAtomsPerKcu <= 0n || rate.floorAtomsPerKcu > rate.atomsPerKcu) return undefined;
  const height = Number(rate.height);
  if (!Number.isSafeInteger(height) || height < 0 || (tip.height !== height && tip.height !== BigInt(height))) return undefined;
  return {
    relayAtomsPerKcu: rate.atomsPerKcu, floorAtomsPerKcu: rate.floorAtomsPerKcu, dustLimitAtoms, height,
    ...(rate.blockId !== undefined && { blockId: tip.blockId.toLowerCase() }),
  };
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

function rethrowMapped(err: unknown): never {
  if (err instanceof Error) {
    if (err.name === 'ChronikBroadcastRefusedError' || err.name === 'LotusBroadcastRefused') {
      throw new LotusBroadcastRefused(err.message);
    }
    const code = (err as { code?: unknown }).code;
    if (err.name === 'ChronikStaleSnapshotError' || err.name === 'LotusSnapshotExpired' ||
        code === 'stale_snapshot' || code === 'snapshot_changed') {
      throw new LotusSnapshotExpired(err.message);
    }
  }
  throw err;
}

export interface LotusCoinReader {
  readonly snapshotIdentity?: string;
  /** The published quote from the status reply that selected this coin snapshot. */
  feeRateAtSnapshot?(): LotusFeeRate | undefined;
  listUnspent(root: string): Promise<readonly LotusIndexedCoin[]>;
  hasHistory(root: string): Promise<boolean>;
  listOutputs(root: string): Promise<readonly LotusIndexedCoin[]>;
  spentOutpoints?(root: string): Promise<ReadonlySet<string>>;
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
  /** One confirmed view for reading the wallet's receive and change branches. */
  readCoinSnapshot?(chainId?: string, genesisHash?: string): Promise<LotusCoinReader>;
  readSnapshot?(
    checkpoint: { readonly height: number; readonly hash: string },
    signal?: AbortSignal,
  ): Promise<LotusWalletSnapshot>;
  transactionState(txid: string): Promise<LotusTransactionState>;
  /** Check the signed transaction ID in digest order when supplied. A refusal throws LotusBroadcastRefused. */
  broadcast(rawHex: string, expectedTxid?: string): Promise<void>;
  blockHash(height: number): Promise<string>;
  /**
   * The node's current relay fee rate. A wallet supplies its chain identity to price a payment.
   * Returns `undefined` when the quote or its expected binding is unavailable.
   */
  feeRate?(chainId?: string, genesisHash?: string): Promise<LotusFeeRate | undefined>;
  /**
   * The network's coin lifespan rule and the node's tip height, from `GET /status`
   * (`coin_lifespan`). `undefined` when the node publishes none; a wallet cannot tell when its
   * coins expire then.
   */
  coinLifespan?(chainId?: string, genesisHash?: string): Promise<CoinLifespan | undefined>;
  /** Fee and lifespan from the same reply, for planning a renewal. */
  coinRenewalStatus?(chainId?: string, genesisHash?: string): Promise<LotusCoinRenewalStatus | undefined>;
}

/** Match the submitted transaction ID in the core client's configured text order. */
export function assertChronikBroadcastTxid(reply: unknown, expected: string): void {
  if (!reply || typeof reply !== 'object' || !('txid' in reply) || reply.txid !== expected) {
    throw new Error('The network returned a different transaction ID');
  }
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
export function coinRenewalStatusFromStatus(
  status: RenewalStatus,
  chainId?: string,
  genesisHash?: string,
): LotusCoinRenewalStatus | undefined {
  const rates = feeRateFromStatus(status, chainId, genesisHash);
  if (!rates) return undefined;
  const lifespan = coinLifespanFromStatus(status.coinLifespan, status.rentAtomsPerBlockQ32);
  return lifespan?.height === rates.height ? { rates, lifespan } : undefined;
}

interface ChronikRequests {
  /** Convert wallet digests to core Chronik identifiers. Older clients use display order. */
  coreHashFromDigest?(digest: string): string;
  broadcastTx(rawTx: string | Uint8Array): Promise<unknown>;
  tx(txid: string): Promise<{ readonly block?: { readonly height?: number }; readonly txStatus?: LotusCoinStatus }>;
  block(height: number): Promise<{
    readonly blockInfo: { readonly hash: string; readonly timestamp?: number | bigint };
  }>;
  blockchainInfo(): Promise<{ readonly tipHeight: number; readonly tipHash: string }>;
  status?(): Promise<RenewalStatus>;
}

/** An adapter that already converts branch records to wallet coins. */
export interface OptionBChronikClientLike extends ChronikRequests {
  branchUtxos?(rootHex: string): Promise<readonly LotusIndexedCoin[]>;
  branchHistory?(rootHex: string): Promise<readonly LotusIndexedCoin[]>;
}

interface NativeBinding {
  readonly chainId: string;
  readonly genesis: string;
  readonly profileId: string;
}

interface NativeSnapshot extends NativeBinding {
  readonly tip: string;
  readonly height: bigint;
  readonly serviceEpoch: string;
  readonly generation: bigint;
}

interface NativeOutputRecord {
  readonly txid: string;
  readonly outIdx: number;
  readonly value: bigint;
  readonly flags: number;
  readonly isLegacy: boolean;
  readonly hasToken: boolean;
  readonly hasState: boolean;
  readonly isBurn: boolean;
  readonly branches: readonly string[];
  readonly paths: readonly (readonly number[])[];
  readonly creation?: { readonly height: bigint; readonly txIndex: number };
  readonly spend?: {
    readonly transaction: { readonly txid: string; readonly height: bigint };
    readonly expired: boolean;
  };
  readonly txStatus?: LotusCoinStatus;
  readonly unconfirmedSpend?: LotusIndexedCoin['unconfirmedSpend'];
  readonly expiryHeight?: bigint;
}

interface NativeBranchResult {
  readonly items: readonly { readonly record: NativeOutputRecord }[];
  readonly unconfirmedItems?: readonly { readonly record: NativeOutputRecord }[];
  readonly snapshot?: NativeSnapshot;
}

interface NativeChronikStatus extends RenewalStatus {
  readonly ready: boolean;
  readonly nodeUrl: string;
  readonly binding?: NativeBinding;
  readonly indexedAnchor?: { readonly blockId: string; readonly height: bigint };
  readonly serviceEpoch: string;
  readonly generation?: bigint;
  readonly coverage?: { readonly complete: boolean; readonly fromHeight: bigint; readonly throughHeight: bigint };
}

/** The subset of the protobuf client used by the wallet. */
interface NativeChronikClient extends ChronikRequests {
  openSnapshot(options: { readonly nodeUrl: string }): {
    collectBranchUtxos(query: { readonly anyBranch: readonly string[] }): Promise<NativeBranchResult>;
    collectBranchOutputs(query: { readonly anyBranch: readonly string[] }): Promise<NativeBranchResult>;
  };
  status(): Promise<NativeChronikStatus>;
}

function nativeWalletCoin(record: NativeOutputRecord, root: string, tipHeight: bigint): LotusIndexedCoin | undefined {
  if (record.flags !== 0 || record.isLegacy || record.hasToken || record.hasState || record.isBurn ||
      record.branches.length !== 1 || record.branches[0] !== root ||
      record.paths.length !== 1 || record.paths[0]?.length !== 1 || record.paths[0][0] !== 0) return undefined;

  const { txid, outIdx, value, creation, spend, expiryHeight, unconfirmedSpend } = record;
  const txStatus = normalizeLotusCoinStatus(record.txStatus, creation ? 'confirmed' : 'unconfirmed');
  if (!HEX_32.test(txid) || !Number.isInteger(outIdx) || outIdx < 0 || outIdx > 0xffff_ffff ||
      value < 0n || value > LOTUS_MAX_MONEY || (txStatus === 'confirmed') !== (creation !== undefined) ||
      (creation && (creation.height < 0n || creation.height > tipHeight ||
        !Number.isInteger(creation.txIndex) || creation.txIndex < 0))) {
    throw new Error('Lotus Chronik returned an invalid wallet output');
  }
  if (spend && (!creation || !HEX_32.test(spend.transaction.txid) ||
      spend.transaction.height < creation.height || spend.transaction.height > tipHeight)) {
    throw new Error('Lotus Chronik returned an invalid wallet spend');
  }
  return {
    txid, outIdx, value,
    height: creation ? Number(creation.height) : -1,
    coinbase: creation?.txIndex === 0,
    txStatus,
    ...(unconfirmedSpend && { unconfirmedSpend }),
    ...(spend && { spentBy: {
      txid: spend.transaction.txid, height: Number(spend.transaction.height), expired: spend.expired,
    } }),
    ...(!spend && creation && expiryHeight !== undefined && expiryHeight >= creation.height &&
      Number.isSafeInteger(Number(expiryHeight)) && { expiryHeight: Number(expiryHeight) }),
  };
}

async function readNativeCoinSnapshot(
  client: NativeChronikClient,
  chainId?: string,
  genesisHash?: string,
): Promise<LotusCoinReader> {
  const status = await client.status().catch(rethrowMapped);
  const { binding, indexedAnchor: tip, authoritativeAnchor, serviceEpoch, generation, coverage } = status;
  if (!status.ready || !tip || !HEX_32.test(tip.blockId) || tip.height < 0n || !Number.isSafeInteger(Number(tip.height)) ||
      authoritativeAnchor?.blockId !== tip.blockId || authoritativeAnchor.height !== tip.height ||
      !binding || !HEX_32.test(binding.chainId) || !HEX_32.test(binding.genesis) || !HEX_32.test(binding.profileId) ||
      !/^[0-9a-f]{32}$/.test(serviceEpoch) || generation === undefined ||
      !coverage?.complete || coverage.fromHeight !== 0n || coverage.throughHeight !== tip.height) {
    throw new Error('The Lotus confirmed index is not ready');
  }
  if ((chainId !== undefined && binding.chainId !== chainId) ||
      (genesisHash !== undefined && binding.genesis !== genesisHash)) {
    throw new Error('The Lotus index is on a different chain');
  }
  const quote = feeRateFromStatus(status, chainId, genesisHash);
  const session = client.openSnapshot({ nodeUrl: status.nodeUrl });
  const queryBranch = async (root: string, unspent: boolean): Promise<NativeBranchResult> => {
    const query = { anyBranch: [root] };
    const result = unspent ? session.collectBranchUtxos(query) : session.collectBranchOutputs(query);
    const response = await result.catch(rethrowMapped);
    const { snapshot } = response;
    if (!snapshot || snapshot.tip !== tip.blockId || snapshot.height !== tip.height || snapshot.chainId !== binding.chainId ||
        snapshot.genesis !== binding.genesis || snapshot.profileId !== binding.profileId ||
        snapshot.serviceEpoch !== serviceEpoch || snapshot.generation !== generation) {
      throw new LotusSnapshotExpired();
    }
    return response;
  };
  const list = async (root: string, unspent: boolean): Promise<LotusIndexedCoin[]> => {
    const { items, unconfirmedItems } = await queryBranch(root, unspent);
    const rows = unspent
      ? spendableLotusBranchItems(items, unconfirmedItems, item => item.record)
      : [...items, ...(unconfirmedItems ?? [])];
    const coins: LotusIndexedCoin[] = [];
    const outpoints = new Set<string>();
    for (const { record } of rows) {
      const coin = nativeWalletCoin(record, root, tip.height);
      if (!coin) continue;
      const key = `${coin.txid}:${coin.outIdx}`;
      if (outpoints.has(key)) throw new Error('Lotus Chronik returned a duplicate wallet output');
      outpoints.add(key);
      coins.push(coin);
    }
    return coins;
  };
  return {
    feeRateAtSnapshot: () => quote,
    listUnspent: root => list(root, true),
    listOutputs: root => list(root, false),
    spentOutpoints: async root => {
      const { items, unconfirmedItems } = await queryBranch(root, false);
      const rows = [...items, ...(unconfirmedItems ?? [])];
      const unspent = new Set(spendableLotusBranchItems(items, unconfirmedItems, item => item.record)
        .map(({ record }) => `${record.txid}:${record.outIdx}`));
      return new Set(rows.map(({ record }) => `${record.txid}:${record.outIdx}`)
        .filter(outpoint => !unspent.has(outpoint)));
    },
    hasHistory: async root => (await list(root, false)).length > 0,
    tipHeight: async () => Number(tip.height),
  };
}

/**
 * Adapts an Option-B protobuf `@givelotus/chronik-client` instance to {@link LotusChronikClient},
 * mapping `ChronikBroadcastRefusedError` -> {@link LotusBroadcastRefused} and
 * `ChronikStaleSnapshotError` -> {@link LotusSnapshotExpired}.
 */
export function fromOptionBChronikClient(client: OptionBChronikClientLike | NativeChronikClient): LotusChronikClient {
  const coinRenewalStatus = async (chainId?: string, genesisHash?: string): Promise<LotusCoinRenewalStatus | undefined> => {
    if (!client.status) return undefined;
    try {
      return coinRenewalStatusFromStatus(await client.status(), chainId, genesisHash);
    } catch (err) {
      return rethrowMapped(err);
    }
  };

  const inventory = 'openSnapshot' in client ? {
    readCoinSnapshot: (chainId?: string, genesisHash?: string) => readNativeCoinSnapshot(client, chainId, genesisHash),
    async listUnspent(root: string) { return (await this.readCoinSnapshot()).listUnspent(root); },
    async listOutputs(root: string) { return (await this.readCoinSnapshot()).listOutputs(root); },
    async hasHistory(root: string) { return (await this.readCoinSnapshot()).hasHistory(root); },
    async tipHeight() { return (await this.readCoinSnapshot()).tipHeight(); },
  } : {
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
  };
  return {
    ...inventory,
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
        const hash = client.coreHashFromDigest?.(txid) ?? reverseHex32(txid);
        const tx = await client.tx(hash);
        return tx.block ? 'confirmed' : tx.txStatus === 'frozen' ? 'frozen' : 'pending';
      } catch {
        return 'unknown';
      }
    },
    async broadcast(rawHex, expectedTxid): Promise<void> {
      try {
        const expected = expectedTxid === undefined
          ? undefined
          : client.coreHashFromDigest?.(expectedTxid) ?? reverseHex32(expectedTxid);
        const reply = await client.broadcastTx(rawHex);
        if (expected !== undefined) assertChronikBroadcastTxid(reply, expected);
      } catch (err) {
        return rethrowMapped(err);
      }
    },
    async feeRate(chainId, genesisHash): Promise<LotusFeeRate | undefined> {
      if (!client.status) return undefined;
      let status;
      try {
        status = await client.status();
      } catch (err) {
        return rethrowMapped(err);
      }
      return feeRateFromStatus(status, chainId, genesisHash);
    },
    async coinLifespan(chainId, genesisHash): Promise<CoinLifespan | undefined> {
      return (await coinRenewalStatus(chainId, genesisHash))?.lifespan;
    },
    coinRenewalStatus,
  };
}
