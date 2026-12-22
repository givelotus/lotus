/**
 * Unified Lotus wallet engine (`@givelotus/lotus-wallet`).
 *
 * Implements `LotusWalletAdapter` (`family: 'bitcoin'`, `kind: 'lotus'`)
 * from `@givelotus/wallet-core` with:
 * - Injected `LotusChainDescriptor` across `mainnet | testnet | regtest`
 * - `PendingChangeOutput` unconfirmed change chaining
 * - `sendOutputs({ outputs, broadcastMode: 'direct' | 'external', deferBroadcast })`
 * - `markExternallySubmitted(txid)`, `releaseIfUnknown(txid)` in `finishPending()`,
 *   and `recoverConfirmedSends()`
 * - Generic external-coin inventory + `ExternalInputKeyResolver` + storage extension hook
 * - Brand-neutral storage/lock keys (`givelotus:lotus-wallet:v1:...`)
 */

import { LOTUS_MAX_INPUTS, LOTUS_MAX_MONEY, lotusMoneyRange, type LotusCoinStatus } from '@givelotus/nakamoto/lotus';
import type {
  BalanceQueryOptions,
  ChainWalletMetadata,
  FeeEstimate,
  HistoryPage,
  HistoryQueryOptions,
  LotusBroadcastMode,
  LotusSendOutputsRequest,
  LotusSendRequest,
  LotusSendResult,
  LotusWalletAdapter,
  ReceiveAddressOptions,
  ReceiveAddressResult,
  UtxoEntry,
  WalletBalance,
  WalletEvent,
  WalletHistoryItem,
  WalletSubscription,
} from '@givelotus/wallet-core';

import {
  DEFAULT_NATIVE_LOCK_PREFIX,
  LotusFeeChangedError,
  LotusFeeRateUnavailableError,
  NativeFeeExceededError,
  NativeTransactionRefusedError,
  NativeTransactionSubmissionError,
  nativeTransactionAttemptKey,
  runNativeTransactionExclusive,
} from './chain-types.js';
import {
  LotusBroadcastRefused,
  type LotusChronikClient,
  type LotusCoinReader,
  type LotusFeeRate,
  type LotusIndexedCoin,
} from './chronik.js';
import { dustMargin, keyhashPaymentFee, type FeeParameters } from './fees.js';
import {
  defaultLotusTransactionSigner,
  deriveLotusKey,
  deriveLotusLeadReceiveAddress,
  keyhashFeeOutputs,
  keyhashTransactionSize,
  lotusRecipientRoot,
  validateChainDescriptor,
  type KeyhashSpend,
  type LotusOutputSpec,
  type LotusChainDescriptor,
  type LotusTransactionSigner,
} from './network.js';
import { recordWalletFailure } from './wallet-failure.js';

export const LOTUS_COINBASE_MATURITY = 100;
export const DEFAULT_WALLET_STORAGE_PREFIX = 'givelotus:lotus-wallet:v1';

// ---------------------------------------------------------------------------
// Storage & Extension Hooks
// ---------------------------------------------------------------------------

export interface LotusWalletStore {
  get(): Promise<string | undefined>;
  set(value: string): Promise<void>;
  delete(): Promise<void>;
}

export function memoryLotusWalletStore(): LotusWalletStore {
  let value: string | undefined;
  return {
    async get() {
      return value;
    },
    async set(next: string) {
      value = next;
    },
    async delete() {
      value = undefined;
    },
  };
}

export function lotusStoreKey(params: {
  readonly chainIdentifier: string;
  readonly leadAddress: string;
  readonly prefix?: string;
}): string {
  const prefix = params.prefix ?? DEFAULT_WALLET_STORAGE_PREFIX;
  return `${prefix}:${encodeURIComponent(params.chainIdentifier)}:${params.leadAddress}`;
}

export function browserLotusWalletStore(params: {
  readonly storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  readonly chainIdentifier: string;
  readonly leadAddress: string;
  readonly prefix?: string;
}): LotusWalletStore {
  const key = lotusStoreKey(params);
  return {
    async get() {
      return params.storage.getItem(key) ?? undefined;
    },
    async set(value: string) {
      params.storage.setItem(key, value);
    },
    async delete() {
      params.storage.removeItem(key);
    },
  };
}

export interface WalletStorageExtensionHook {
  onStateLoaded?(extra: Record<string, unknown> | undefined): void;
  serializeExtra?(): Record<string, unknown> | undefined;
}

// ---------------------------------------------------------------------------
// Coins, External Coins, Pending Change & Send Planning
// ---------------------------------------------------------------------------

export interface ExternalCoinRecord {
  readonly txid: string;
  readonly outIdx: number;
  readonly value: bigint;
  readonly root: string;
  readonly height?: number;
  /** Opaque caller metadata forwarded to {@link ExternalInputKeyResolver}. */
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export type ExternalInputKeyResolver = (
  coin: ExternalCoinRecord,
) => Uint8Array | Promise<Uint8Array>;

export interface PendingChangeOutput {
  readonly txid: string;
  readonly outIdx: number;
  readonly value: bigint;
  readonly branch: 0 | 1;
  readonly index: number;
  readonly root: string;
}

export interface LotusCoin {
  readonly txid: string;
  readonly outIdx: number;
  readonly value: bigint;
  readonly root: string;
  readonly source: 'hd' | 'pending-change' | 'external';
  readonly branch?: 0 | 1;
  readonly index?: number;
  readonly height?: number;
  /** The first block at which anyone may claim this coin, when reported by Chronik. */
  readonly expiryHeight?: number;
  readonly confirmed: boolean;
  readonly txStatus?: LotusCoinStatus;
  readonly external?: ExternalCoinRecord;
}

export interface LotusSendPlan {
  readonly selected: readonly LotusCoin[];
  readonly outputs: readonly LotusOutputSpec[];
  readonly fee: bigint;
  readonly change: bigint;
  readonly totalIn: bigint;
  readonly totalOut: bigint;
}

export type PendingSendStatus = 'awaiting-external-broadcast' | 'submitted';

export interface PendingSendRecord {
  readonly txid: string;
  readonly txhash: string;
  readonly rawHex: string;
  readonly fee: bigint;
  readonly amount: bigint;
  readonly recipient?: string;
  readonly memo?: string;
  readonly broadcastMode: LotusBroadcastMode;
  readonly status: PendingSendStatus;
  readonly spentOutpoints: readonly string[];
  readonly changeOutput?: PendingChangeOutput;
  readonly createdAt: number;
}

interface PersistedWalletState {
  version: 1;
  nextReceiveIndex: number;
  nextChangeIndex: number;
  pendingSends: Array<
    Omit<PendingSendRecord, 'fee' | 'amount' | 'changeOutput'> & {
      fee: string;
      amount: string;
      changeOutput?: Omit<PendingChangeOutput, 'value'> & { value: string };
    }
  >;
  externalCoins: Array<Omit<ExternalCoinRecord, 'value'> & { value: string }>;
  settledHistory: Array<
    Omit<WalletHistoryItem, 'amount' | 'fee'> & { amount: string; fee?: string }
  >;
  extra?: Record<string, unknown>;
}

const outpointKey = (txid: string, outIdx: number) => `${txid}:${outIdx}`;

/**
 * Pure deterministic coin selection and fee/change planner for arbitrary
 * `LotusOutputSpec[]` outputs (spendable + `IS_BURN` commitments).
 *
 * `rate` is the node's published fee rate in atoms per 1,000 cost units. Each candidate set of
 * coins is priced at the fee the node asks for that exact transaction.
 */
export function planLotusOutputs(
  coins: readonly LotusCoin[],
  outputs: readonly LotusOutputSpec[],
  rates: FeeParameters,
  descriptor?: LotusChainDescriptor,
): LotusSendPlan {
  if (outputs.length === 0) {
    throw new Error('At least one output is required');
  }
  const targetOut = outputs.reduce((sum, o) => sum + o.value, 0n);
  if (!outputs.every(output => lotusMoneyRange(output.value)) || !lotusMoneyRange(targetOut)) {
    throw new RangeError('Native output total exceeds the consensus amount limit');
  }
  // The node refuses a spendable, token-free output below the dust limit (bad-txns-vout-dust).
  for (const output of outputs as readonly (LotusOutputSpec & { readonly tokenId?: string })[]) {
    if (output.kind !== 'burn' && output.tokenId === undefined && output.value < rates.dustLimitAtoms) {
      throw new RangeError(`A spendable output of ${output.value} atoms is below the dust limit of ${rates.dustLimitAtoms}`);
    }
  }
  // Deterministic ascending-outpoint selection preferring confirmed before pending-change.
  const ordered = [...coins].sort((a, b) => {
    if (a.confirmed !== b.confirmed) return a.confirmed ? -1 : 1;
    if (a.value !== b.value) return a.value < b.value ? -1 : 1;
    return outpointKey(a.txid, a.outIdx).localeCompare(outpointKey(b.txid, b.outIdx));
  });

  const dummyChange: LotusOutputSpec = {
    kind: 'spendable',
    value: 0n,
    root: '00'.repeat(32),
  };
  const priced = keyhashFeeOutputs(outputs, descriptor);
  const pricedWithChange = [...priced, ...keyhashFeeOutputs([dummyChange], descriptor)];
  let limited = false;
  let available = 0n;
  let feeNoChange = 0n;
  const select = (candidates: readonly LotusCoin[]): LotusSendPlan | undefined => {
    const selected: LotusCoin[] = [];
    let totalIn = 0n;
    for (const coin of candidates) {
      if (!lotusMoneyRange(coin.value)) continue;
      if (selected.length === LOTUS_MAX_INPUTS) {
        limited = true;
        break;
      }
      if (totalIn + coin.value > LOTUS_MAX_MONEY) {
        limited = true;
        continue;
      }
      selected.push(coin);
      totalIn += coin.value;

      feeNoChange = keyhashPaymentFee(selected.length, priced, rates);
      if (totalIn < targetOut + feeNoChange) {
        continue;
      }

      const feeWithChange = keyhashPaymentFee(selected.length, pricedWithChange, rates);
      const remainder = totalIn - targetOut - feeWithChange;
      const hasChange = remainder >= rates.dustLimitAtoms + dustMargin(rates.dustLimitAtoms);
      return {
        selected,
        outputs,
        fee: hasChange ? feeWithChange : totalIn - targetOut,
        change: hasChange ? remainder : 0n,
        totalIn,
        totalOut: targetOut,
      };
    }
    if (totalIn > available) available = totalIn;
  };

  const primary = select(ordered);
  if (primary) return primary;
  if (limited) {
    const byLargest = ordered.sort((a, b) => a.value > b.value ? -1 : a.value < b.value ? 1 : 0);
    const fallback = select(byLargest);
    if (fallback) return fallback;
  }

  throw recordWalletFailure(new LotusInsufficientFundsError(targetOut, feeNoChange, available), {
    diagnosis: 'insufficient-funds',
  });
}

/**
 * The wallet's coins do not cover the amount and its network fee. `fee` is the fee of the
 * payment that spends every available coin, in atoms; 0 when there is nothing to spend.
 */
export class LotusInsufficientFundsError extends Error {
  constructor(
    readonly amount: bigint,
    readonly fee: bigint,
    readonly available: bigint,
  ) {
    super('Insufficient funds for this amount and its network fee');
    this.name = 'LotusInsufficientFundsError';
  }
}

// ---------------------------------------------------------------------------
// LotusWallet Engine + ChainWalletAdapter
// ---------------------------------------------------------------------------

export interface LotusWalletOptions {
  readonly descriptor: LotusChainDescriptor;
  readonly masterSeed: Uint8Array;
  readonly chronik: LotusChronikClient;
  readonly store?: LotusWalletStore;
  readonly externalInputKeyResolver?: ExternalInputKeyResolver;
  readonly storageExtension?: WalletStorageExtensionHook;
  readonly txSigner?: LotusTransactionSigner;
  readonly addressToRoot?: (address: string) => string;
  readonly encodeAddress?: (xOnlyPubkey: Uint8Array, rootHex: string) => string;
  readonly storagePrefix?: string;
  readonly lockPrefix?: string;
  readonly gapLimit?: number;
}

export interface SendOutputsWalletRequest {
  readonly outputs: readonly LotusOutputSpec[];
  readonly broadcastMode?: LotusBroadcastMode;
  readonly deferBroadcast?: boolean;
  readonly expectedFee?: bigint;
  /** Atoms per 1,000 cost units. Leave unset to use the rate the node publishes. */
  readonly feeQuote?: LotusFeeRate;
  readonly recipient?: string;
  readonly memo?: string;
}

export class LotusWallet implements LotusWalletAdapter {
  readonly family = 'bitcoin' as const;
  readonly kind = 'lotus' as const;
  readonly chainIdentifier: string;
  readonly metadata: ChainWalletMetadata;

  private readonly descriptor: LotusChainDescriptor;
  private readonly masterSeed: Uint8Array;
  private readonly chronik: LotusChronikClient;
  private readonly store: LotusWalletStore;
  private readonly externalInputKeyResolver?: ExternalInputKeyResolver;
  private readonly storageExtension?: WalletStorageExtensionHook;
  private readonly txSigner: LotusTransactionSigner;
  private readonly addressToRoot: (address: string) => string;
  private readonly encodeAddress?: (xOnlyPubkey: Uint8Array, rootHex: string) => string;
  private readonly lockPrefix: string;
  private readonly leadAddress: string;
  private readonly gapLimit: number;

  private loaded = false;
  private nextReceiveIndex = 0;
  private nextChangeIndex = 0;
  private pendingSends: PendingSendRecord[] = [];
  private externalCoins: ExternalCoinRecord[] = [];
  private settledHistory: WalletHistoryItem[] = [];
  private readonly listeners = new Set<(event: WalletEvent) => void>();

  constructor(options: LotusWalletOptions) {
    this.descriptor = validateChainDescriptor(options.descriptor);
    this.chainIdentifier = this.descriptor.chainIdentifier;
    this.masterSeed = Uint8Array.from(options.masterSeed);
    this.chronik = options.chronik;
    this.store = options.store ?? memoryLotusWalletStore();
    this.externalInputKeyResolver = options.externalInputKeyResolver;
    this.storageExtension = options.storageExtension;
    this.txSigner = options.txSigner ?? defaultLotusTransactionSigner;
    this.encodeAddress = options.encodeAddress;
    this.lockPrefix = options.lockPrefix ?? DEFAULT_NATIVE_LOCK_PREFIX;
    this.gapLimit = options.gapLimit ?? 5;

    this.addressToRoot = options.addressToRoot ?? ((address) => lotusRecipientRoot(this.descriptor, address));

    const lead = deriveLotusLeadReceiveAddress(
      this.descriptor,
      this.masterSeed,
      this.encodeAddress,
    );
    this.leadAddress = lead.address;

    this.metadata = Object.freeze({
      chainIdentifier: this.descriptor.chainIdentifier,
      family: this.family,
      kind: this.kind,
      symbol: this.descriptor.symbol,
      decimals: this.descriptor.decimals,
      caip2: this.descriptor.caip2,
    });
  }

  private emit(event: WalletEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Listener errors must never disrupt wallet transitions.
      }
    }
  }

  subscribe(listener: (event: WalletEvent) => void): WalletSubscription {
    this.listeners.add(listener);
    return {
      unsubscribe: () => {
        this.listeners.delete(listener);
      },
    };
  }

  dispose(): void {
    this.masterSeed.fill(0);
    this.listeners.clear();
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    const raw = await this.store.get();
    if (raw) {
      const parsed = JSON.parse(raw) as PersistedWalletState;
      this.nextReceiveIndex = parsed.nextReceiveIndex ?? 0;
      this.nextChangeIndex = parsed.nextChangeIndex ?? 0;
      this.pendingSends = (parsed.pendingSends ?? []).map((p) => ({
        ...p,
        fee: BigInt(p.fee),
        amount: BigInt(p.amount),
        changeOutput: p.changeOutput
          ? { ...p.changeOutput, value: BigInt(p.changeOutput.value) }
          : undefined,
      }));
      this.externalCoins = (parsed.externalCoins ?? []).map((c) => ({
        ...c,
        value: BigInt(c.value),
      }));
      this.settledHistory = (parsed.settledHistory ?? []).map((h) => ({
        ...h,
        amount: BigInt(h.amount),
        fee: h.fee !== undefined ? BigInt(h.fee) : undefined,
      }));
      this.storageExtension?.onStateLoaded?.(parsed.extra);
    }
    this.loaded = true;
  }

  private async persist(): Promise<void> {
    const state: PersistedWalletState = {
      version: 1,
      nextReceiveIndex: this.nextReceiveIndex,
      nextChangeIndex: this.nextChangeIndex,
      pendingSends: this.pendingSends.map((p) => ({
        ...p,
        fee: p.fee.toString(),
        amount: p.amount.toString(),
        changeOutput: p.changeOutput
          ? { ...p.changeOutput, value: p.changeOutput.value.toString() }
          : undefined,
      })),
      externalCoins: this.externalCoins.map((c) => ({
        ...c,
        value: c.value.toString(),
      })),
      settledHistory: this.settledHistory.map((h) => ({
        ...h,
        amount: h.amount.toString(),
        fee: h.fee !== undefined ? h.fee.toString() : undefined,
      })),
      ...(this.storageExtension?.serializeExtra
        ? { extra: this.storageExtension.serializeExtra() }
        : {}),
    };
    await this.store.set(JSON.stringify(state));
  }

  private lockKey(): string {
    return nativeTransactionAttemptKey({
      family: 'bitcoin',
      chainIdentifier: this.chainIdentifier,
      address: this.leadAddress,
    });
  }

  private withExclusive<T>(op: () => Promise<T>): Promise<T> {
    return runNativeTransactionExclusive(this.lockKey(), 'single-realm', op, this.lockPrefix);
  }

  // -------------------------------------------------------------------------
  // Generic External-Coin Inventory
  // -------------------------------------------------------------------------

  async registerExternalCoin(coin: ExternalCoinRecord): Promise<void> {
    await this.withExclusive(async () => {
      await this.ensureLoaded();
      const id = outpointKey(coin.txid, coin.outIdx);
      if (!this.externalCoins.some((c) => outpointKey(c.txid, c.outIdx) === id)) {
        this.externalCoins.push(coin);
        await this.persist();
      }
    });
  }

  async removeExternalCoin(txid: string, outIdx: number): Promise<void> {
    await this.withExclusive(async () => {
      await this.ensureLoaded();
      const id = outpointKey(txid, outIdx);
      this.externalCoins = this.externalCoins.filter((c) => outpointKey(c.txid, c.outIdx) !== id);
      await this.persist();
    });
  }

  async listPendingSends(): Promise<readonly PendingSendRecord[]> {
    await this.ensureLoaded();
    return [...this.pendingSends];
  }

  // -------------------------------------------------------------------------
  // Coin Discovery & Unconfirmed Change Chaining
  // -------------------------------------------------------------------------

  private reservedOutpoints(): Set<string> {
    const reserved = new Set<string>();
    for (const p of this.pendingSends) {
      for (const op of p.spentOutpoints) {
        reserved.add(op);
      }
    }
    return reserved;
  }

  async listSpendableCoins(): Promise<readonly LotusCoin[]> {
    const { coins } = await this.readSpendableCoins();
    return coins;
  }

  private async readSpendableCoins() {
    await this.ensureLoaded();
    const { chainId, genesisHash } = this.descriptor;
    const reader = await this.chronik.readCoinSnapshot?.(chainId, genesisHash) ?? this.chronik;
    const tipHeight = await reader.tipHeight();
    const reserved = this.reservedOutpoints();
    const seen = new Set<string>();
    const coins: LotusCoin[] = [];

    const scanBranch = async (branch: 0 | 1, maxIndex: number) => {
      const scanLimit = maxIndex + this.gapLimit;
      for (let i = 0; i < scanLimit; i += 1) {
        const key = deriveLotusKey(this.descriptor, this.masterSeed, branch, i, this.encodeAddress);
        key.secret.fill(0);
        const utxos: readonly LotusIndexedCoin[] = await reader.listUnspent(key.root);
        for (const u of utxos) {
          if (u.coinbase && tipHeight - u.height + 1 < LOTUS_COINBASE_MATURITY) {
            continue;
          }
          const op = outpointKey(u.txid, u.outIdx);
          if (reserved.has(op) || seen.has(op)) continue;
          seen.add(op);
          coins.push({
            txid: u.txid,
            outIdx: u.outIdx,
            value: u.value,
            root: key.root,
            source: 'hd',
            branch,
            index: i,
            ...(u.height >= 0 && { height: u.height }),
            ...(u.expiryHeight !== undefined && { expiryHeight: u.expiryHeight }),
            confirmed: u.txStatus === undefined ? u.height >= 0 : u.txStatus === 'confirmed',
            ...(u.txStatus && { txStatus: u.txStatus }),
          });
        }
      }
    };

    await scanBranch(0, this.nextReceiveIndex);
    await scanBranch(1, this.nextChangeIndex);

    const blockedByRoot = new Map<string, Promise<ReadonlySet<string>>>();
    const isBlocked = async (root: string, outpoint: string): Promise<boolean> => {
      if (!reader.spentOutpoints) return false;
      let blocked = blockedByRoot.get(root);
      if (!blocked) {
        blocked = reader.spentOutpoints(root);
        blockedByRoot.set(root, blocked);
      }
      return (await blocked).has(outpoint);
    };

    // Include unspent PendingChangeOutputs for unconfirmed change chaining.
    for (const pending of this.pendingSends) {
      const ch = pending.changeOutput;
      if (!ch) continue;
      const op = outpointKey(ch.txid, ch.outIdx);
      if (reserved.has(op) || seen.has(op) || await isBlocked(ch.root, op)) continue;
      seen.add(op);
      coins.push({
        txid: ch.txid,
        outIdx: ch.outIdx,
        value: ch.value,
        root: ch.root,
        source: 'pending-change',
        branch: ch.branch,
        index: ch.index,
        confirmed: false,
        txStatus: 'unconfirmed',
      });
    }

    // Include registered external coins (unless reserved or already present).
    for (const ext of this.externalCoins) {
      const op = outpointKey(ext.txid, ext.outIdx);
      if (reserved.has(op) || seen.has(op) || await isBlocked(ext.root, op)) continue;
      seen.add(op);
      coins.push({
        txid: ext.txid,
        outIdx: ext.outIdx,
        value: ext.value,
        root: ext.root,
        source: 'external',
        height: ext.height,
        confirmed: ext.height !== undefined,
        external: ext,
      });
    }

    return { coins, reader };
  }

  /** Read the relay rate, floor rate, and dust limit for the same chain tip. */
  async currentFeeRate(): Promise<LotusFeeRate> {
    return this.paymentFeeRate();
  }

  private async paymentFeeRate(reader?: LotusCoinReader): Promise<LotusFeeRate> {
    const { chainId, genesisHash } = this.descriptor;
    const rate = reader?.feeRateAtSnapshot
      ? reader.feeRateAtSnapshot()
      : await this.chronik.feeRate?.(chainId, genesisHash);
    if (!rate || rate.relayAtomsPerKcu <= 0n || rate.floorAtomsPerKcu <= 0n || rate.dustLimitAtoms <= 0n) {
      throw new LotusFeeRateUnavailableError();
    }
    return rate;
  }

  // -------------------------------------------------------------------------
  // ChainWalletAdapter & LotusWalletAdapter Operations
  // -------------------------------------------------------------------------

  async balance(_options?: BalanceQueryOptions): Promise<WalletBalance> {
    const coins = await this.listSpendableCoins();
    let confirmed = 0n;
    let unconfirmed = 0n;
    for (const c of coins) {
      if (c.confirmed) confirmed += c.value;
      else unconfirmed += c.value;
    }
    const total = confirmed + unconfirmed;
    return {
      confirmed,
      unconfirmed,
      spendable: total,
      total,
      unit: 'atoms',
    };
  }

  async receiveAddress(options?: ReceiveAddressOptions): Promise<ReceiveAddressResult> {
    await this.ensureLoaded();
    const branch: 0 | 1 = options?.purpose === 'change' ? 1 : 0;
    let index: number;
    if (options?.index !== undefined) {
      index = options.index;
    } else if (options?.fresh) {
      index = branch === 0 ? this.nextReceiveIndex++ : this.nextChangeIndex++;
      await this.persist();
    } else {
      index = branch === 0 ? this.nextReceiveIndex : this.nextChangeIndex;
    }
    const derived = deriveLotusKey(
      this.descriptor,
      this.masterSeed,
      branch,
      index,
      this.encodeAddress,
    );
    derived.secret.fill(0);
    return {
      address: derived.address,
      derivationIndex: index,
      scriptHex: derived.root,
    };
  }

  async listUtxos(): Promise<readonly UtxoEntry[]> {
    const coins = await this.listSpendableCoins();
    return coins.map((c) => ({
      txid: c.txid,
      vout: c.outIdx,
      value: c.value,
      scriptHex: c.root,
      height: c.height,
      confirmed: c.confirmed,
    }));
  }

  async estimate(request: LotusSendRequest): Promise<FeeEstimate> {
    const recipientRoot = this.addressToRoot(request.to);
    const { coins, reader } = await this.readSpendableCoins();
    const plan = planLotusOutputs(
      coins,
      [{ kind: 'spendable', value: request.amount, root: recipientRoot }],
      await this.paymentFeeRate(reader),
      this.descriptor,
    );
    return {
      fee: plan.fee,
      feeUnit: 'atoms',
      totalCost: request.amount + plan.fee,
      estimatedSize: keyhashTransactionSize(
        plan.selected.length,
        plan.change > 0n
          ? [...plan.outputs, { kind: 'spendable', value: plan.change, root: '00'.repeat(32) }]
          : plan.outputs,
        this.descriptor,
      ),
    };
  }

  async send(request: LotusSendRequest): Promise<LotusSendResult> {
    const recipientRoot = this.addressToRoot(request.to);
    return this.sendOutputsInternal({
      outputs: [{ kind: 'spendable', value: request.amount, root: recipientRoot }],
      broadcastMode: request.broadcastMode,
      deferBroadcast: request.deferBroadcast,
      recipient: request.to,
      memo: request.memo,
    });
  }

  async sendOutputs(
    request: LotusSendOutputsRequest | SendOutputsWalletRequest,
  ): Promise<LotusSendResult> {
    const specs: LotusOutputSpec[] = request.outputs.map((o) => {
      if ('kind' in o && o.kind === 'burn') {
        return { ...o, branches: [...o.branches] };
      }
      if ('root' in o) {
        return { ...o };
      }
      const root = o.scriptHex ?? (o.address ? this.addressToRoot(o.address) : undefined);
      if (!root) {
        throw new Error('Lotus output requires address or scriptHex/root');
      }
      return { kind: 'spendable', value: o.value, root };
    });
    return this.sendOutputsInternal({
      outputs: specs,
      broadcastMode: request.broadcastMode,
      deferBroadcast: request.deferBroadcast,
      expectedFee: 'expectedFee' in request ? request.expectedFee : undefined,
      feeQuote: 'feeQuote' in request ? request.feeQuote : undefined,
      recipient: 'recipient' in request ? request.recipient : undefined,
      memo: request.memo,
    });
  }

  private async sendOutputsInternal(req: SendOutputsWalletRequest): Promise<LotusSendResult> {
    return this.withExclusive(async () => {
      await this.ensureLoaded();
      const { coins, reader } = await this.readSpendableCoins();
      const rate = req.feeQuote ?? await this.paymentFeeRate(reader);
      const plan = planLotusOutputs(coins, req.outputs, rate, this.descriptor);

      if (req.expectedFee !== undefined && plan.fee > req.expectedFee) {
        throw new NativeFeeExceededError(plan.fee);
      }

      const finalOutputs: LotusOutputSpec[] = [...plan.outputs];
      let changeOutput: PendingChangeOutput | undefined;
      let allocatedChangeIndex: number | undefined;

      if (plan.change > 0n) {
        allocatedChangeIndex = this.nextChangeIndex;
        const changeKey = deriveLotusKey(
          this.descriptor,
          this.masterSeed,
          1,
          allocatedChangeIndex,
          this.encodeAddress,
        );
        changeKey.secret.fill(0);
        finalOutputs.push({ kind: 'spendable', value: plan.change, root: changeKey.root });
        changeOutput = {
          txid: '', // filled after signing
          outIdx: finalOutputs.length - 1,
          value: plan.change,
          branch: 1,
          index: allocatedChangeIndex,
          root: changeKey.root,
        };
      }

      const spends: KeyhashSpend[] = [];
      try {
        for (const coin of plan.selected) {
          let secret: Uint8Array;
          if (coin.source === 'external' && coin.external) {
            if (!this.externalInputKeyResolver) {
              throw new Error('External coin selected without ExternalInputKeyResolver');
            }
            secret = Uint8Array.from(await this.externalInputKeyResolver(coin.external));
          } else {
            const derived = deriveLotusKey(
              this.descriptor,
              this.masterSeed,
              coin.branch ?? 0,
              coin.index ?? 0,
              this.encodeAddress,
            );
            secret = derived.secret;
          }
          spends.push({
            txid: coin.txid,
            outIdx: coin.outIdx,
            value: coin.value,
            secret,
          });
        }

        const signed = this.txSigner({
          descriptor: this.descriptor,
          inputs: spends,
          outputs: finalOutputs,
        });

        const mode: LotusBroadcastMode =
          req.deferBroadcast === true ? 'external' : (req.broadcastMode ?? 'direct');

        const pendingRecord: PendingSendRecord = {
          txid: signed.txid,
          txhash: signed.txhash,
          rawHex: signed.raw,
          fee: plan.fee,
          amount: plan.totalOut,
          recipient: req.recipient,
          memo: req.memo,
          broadcastMode: mode,
          status: mode === 'external' ? 'awaiting-external-broadcast' : 'submitted',
          spentOutpoints: plan.selected.map((c) => outpointKey(c.txid, c.outIdx)),
          changeOutput: changeOutput ? { ...changeOutput, txid: signed.txid } : undefined,
          createdAt: Date.now(),
        };

        // Persist reservation & PendingChangeOutput BEFORE handing tx bytes to any broadcaster.
        if (allocatedChangeIndex !== undefined) {
          this.nextChangeIndex = allocatedChangeIndex + 1;
        }
        this.pendingSends.push(pendingRecord);
        await this.persist();

        if (mode === 'external') {
          this.emit({ type: 'tx-seen', txid: signed.txid });
          return {
            txid: signed.txid,
            txhash: signed.txhash,
            rawTxHex: signed.raw,
            rawTx: signed.rawBytes,
            fee: plan.fee,
            broadcast: false,
          };
        }

        try {
          await this.chronik.broadcast(signed.raw, signed.txid);
        } catch (err) {
          if (err instanceof LotusBroadcastRefused) {
            // Node explicitly refused: safe to release reservation and pending record.
            this.pendingSends = this.pendingSends.filter((p) => p.txid !== signed.txid);
            await this.persist();
            if (err.feeTooLow) {
              // The rate moved after this payment was priced. Quote the same payment at the
              // rate the node refused it with, for the caller to confirm and send again.
              let fee = err.feeTooLow.required;
              try {
                const requoted = planLotusOutputs(coins, req.outputs, await this.currentFeeRate(), this.descriptor);
                if (requoted.fee > fee) fee = requoted.fee;
              } catch {
                // The coins no longer cover the payment at the new rate; report the node's figure.
              }
              throw recordWalletFailure(new LotusFeeChangedError(fee, true), {
                diagnosis: 'admission-conflict',
              });
            }
            throw recordWalletFailure(new NativeTransactionRefusedError(err.reason), {
              diagnosis: 'admission-conflict',
            });
          }
          // Ambiguous transport error: keep reservation intact for recovery.
          throw recordWalletFailure(
            new NativeTransactionSubmissionError({
              transaction: {
                txHash: signed.txhash,
                txid: signed.txid,
                rawTransactions: [signed.raw],
                rawTx: signed.rawBytes,
                broadcast: false,
              },
              reason: err,
            }),
            { transientTransport: true },
          );
        }

        this.emit({ type: 'tx-seen', txid: signed.txid });
        return {
          txid: signed.txid,
          txhash: signed.txhash,
          rawTxHex: signed.raw,
          rawTx: signed.rawBytes,
          fee: plan.fee,
          broadcast: true,
        };
      } finally {
        for (const s of spends) {
          s.secret.fill(0);
        }
      }
    });
  }

  /** Marks an externally-deferred transaction as having been submitted to the network. */
  async markExternallySubmitted(txid: string): Promise<void> {
    await this.withExclusive(async () => {
      await this.ensureLoaded();
      const idx = this.pendingSends.findIndex((p) => p.txid === txid);
      if (idx === -1) return;
      const existing = this.pendingSends[idx]!;
      this.pendingSends[idx] = { ...existing, status: 'submitted' };
      await this.persist();
    });
  }

  /**
   * Reconciles a pending send against Chronik.
   * When `releaseIfUnknown` is true and Chronik reports `'unknown'`, releases the
   * reservation and removes the pending record (safe for unbroadcast external sends).
   */
  async finishPending(
    txid: string,
    options?: { readonly releaseIfUnknown?: boolean },
  ): Promise<'confirmed' | 'pending' | 'released' | 'not-found'> {
    return this.withExclusive(async () => {
      await this.ensureLoaded();
      const pending = this.pendingSends.find((p) => p.txid === txid);
      if (!pending) return 'not-found';

      const state = await this.chronik.transactionState(txid);
      if (state === 'confirmed') {
        this.pendingSends = this.pendingSends.filter((p) => p.txid !== txid);
        // Remove any external coins spent by this confirmed transaction.
        const spentSet = new Set(pending.spentOutpoints);
        this.externalCoins = this.externalCoins.filter(
          (c) => !spentSet.has(outpointKey(c.txid, c.outIdx)),
        );
        this.settledHistory.unshift({
          txid: pending.txid,
          direction: 'out',
          amount: pending.amount,
          fee: pending.fee,
          confirmations: 1,
          timestamp: Math.floor(pending.createdAt / 1000),
          status: 'confirmed',
          memo: pending.memo,
        });
        await this.persist();
        this.emit({ type: 'tx-confirmed', txid, blockHeight: 0 });
        return 'confirmed';
      }

      if (state === 'unknown' && options?.releaseIfUnknown) {
        this.pendingSends = this.pendingSends.filter((p) => p.txid !== txid);
        await this.persist();
        return 'released';
      }

      return 'pending';
    });
  }

  /** Convenience helper releasing a pending send if Chronik reports it unknown. */
  async releaseIfUnknown(txid: string): Promise<void> {
    await this.finishPending(txid, { releaseIfUnknown: true });
  }

  /** Checks all pending sends against Chronik and settles any that have confirmed. */
  async recoverConfirmedSends(): Promise<readonly string[]> {
    await this.ensureLoaded();
    const txids = this.pendingSends.map((p) => p.txid);
    const confirmed: string[] = [];
    for (const txid of txids) {
      const outcome = await this.finishPending(txid, { releaseIfUnknown: false });
      if (outcome === 'confirmed') {
        confirmed.push(txid);
      }
    }
    return confirmed;
  }

  async history(options?: HistoryQueryOptions): Promise<HistoryPage<WalletHistoryItem>> {
    await this.ensureLoaded();
    const pendingItems: WalletHistoryItem[] = this.pendingSends.map((p) => ({
      txid: p.txid,
      direction: 'out',
      amount: p.amount,
      fee: p.fee,
      confirmations: 0,
      timestamp: Math.floor(p.createdAt / 1000),
      status: 'pending',
      memo: p.memo,
    }));
    const all = [...pendingItems, ...this.settledHistory];
    const limit = options?.limit ?? all.length;
    return {
      items: all.slice(0, limit),
    };
  }
}

