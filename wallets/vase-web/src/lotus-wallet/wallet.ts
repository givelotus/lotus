/**
 * The Lotus wallet: a keyring plus a flat coin list, spending with native v7 transactions
 * and supporting end-to-end Lotus type-2 payment codes (receive, send, recovery, and spend).
 *
 * Who owns which fact:
 * - The chain owns which outputs are unspent; the coin list is rebuilt from Chronik `/v2` on
 *   every sync and never restored from storage for selection. `/v2` is confirmed-only, so only
 *   mined coins are ever selected.
 * - The store owns what the chain cannot say: the next receive and change indices, every send
 *   this wallet signed (exact bytes and the coins it claims) until that send is mined, the
 *   coins known spent by a mined send, what each pending or mined send paid for History, and
 *   public payment-code derivation metadata (never private keys).
 */
import { LOTUS_V2_ACCOUNT_PATH } from "@givelotus/lotus-wallet";
import {
  deriveHdPath,
  deriveHdPrivate,
  hdPrivateFromSeed,
  type HdPrivateNode,
} from "@givelotus/nakamoto";
import {
  createLotusPaymentCodeOutputs,
  deriveLotusPaymentCodeKeys,
  encodeLotusPaymentCodeAddress,
  fetchLotusPaymentCodeRecovery,
  LOTUS_V2_MAX_MONEY,
  recoverLotusPaymentCodeSpendKey,
  type LotusPaymentCode,
  type LotusV2ChainDescriptor,
} from "@givelotus/nakamoto/lotus-v2";
import type {
  BalanceQueryOptions,
  ChainWalletMetadata,
  FeeEstimate,
  HistoryPage,
  HistoryQueryOptions,
  LotusV2SendRequest,
  LotusV2SendResult,
  LotusV2WalletAdapter,
  ReceiveAddressOptions,
  ReceiveAddressResult,
  UtxoEntry,
  WalletBalance,
  WalletHistoryItem,
} from "@givelotus/wallet-core";
import { hexToBytes, randomBytes } from "@noble/hashes/utils";

import {
  type ChainAddress,
  type ChainTransaction,
  NativeFeeExceededError,
  NativeTransactionRefusedError,
  NativeTransactionSubmissionError,
  type NativeTransferRecord,
  type NativeWalletHandle,
  nativeTransactionAttemptKey,
  runNativeTransactionExclusive,
} from "./chain-types";
import { recordWalletFailure } from "./wallet-failure";
import {
  chronikLotusV2Indexer,
  LotusV2BroadcastRefused,
  LotusV2SnapshotExpired,
  type LotusV2CoinReader,
  type LotusV2Indexer,
} from "./chronik";
import {
  bindLotusV2PaymentCodec,
  fromHex,
  keyhashPaymentSize,
  keyhashTransactionSize,
  lotusV2Chain,
  lotusV2TestnetDescriptor,
  LotusV2UnsupportedNetworkError,
  lotusV2XOnlyKey,
  toHex,
  type LotusOutputSpec,
  type LotusV2Network,
} from "./network";

export { LOTUS_V2_ACCOUNT_PATH };
/** Atoms per byte of the complete signed transaction: the node's minimum relay fee. */
export const LOTUS_V2_FEE_PER_BYTE = 1n;
/** No output below this is made (the node's candidate dust limit). */
export const LOTUS_V2_DUST_ATOMS = 546n;
const ADDRESS_GAP = 20;
const DISCOVERY_BATCH_SIZE = 6;
const SNAPSHOT_READ_ATTEMPTS = 4;
const SNAPSHOT_RETRY_DELAYS_MS = [250, 375, 500] as const;
const SNAPSHOT_RETRY_BUDGET_MS = 12_000;
const TIMESTAMP_FETCH_CONCURRENCY = 8;
/** A coinbase output may be spent by a block this many above its own (`nSpendHeight - height >= 100`). */
export const LOTUS_V2_COINBASE_MATURITY = 100;

/** Resolve a chain identifier to a supported Lotus network, or refuse explicitly. */
export function lotusV2NetworkOf(chainIdentifier: string): LotusV2Network {
  if (chainIdentifier === "lotus-v2-regtest" || chainIdentifier === "lotus-regtest") {
    return "regtest";
  }
  if (chainIdentifier === "lotus-v2-testnet" || chainIdentifier === "lotus-testnet") {
    return "testnet";
  }
  throw new LotusV2UnsupportedNetworkError(chainIdentifier);
}

export interface LotusV2WalletStore {
  load(): string | undefined;
  /** Must not return before the text is durable. */
  save(serialized: string): void;
}

export function memoryLotusV2WalletStore(): LotusV2WalletStore {
  let value: string | undefined;
  return { load: () => value, save: (text) => void (value = text) };
}

/** The development reset for a Lotus wallet record this code cannot use. */
export const LOTUS_V2_STORE_RESET =
  "reset this development wallet: remove the browser's frank:lotus-v2-wallet:* local storage keys (each regtest run is a new chain; nothing on it outlives the run)";

/** The wallet's record for one chain, one checkpoint block, and one account. */
export function lotusV2StoreKey(params: {
  chainIdentifier: string;
  checkpointHash: string;
  firstAddress: string;
}): string {
  return `frank:lotus-v2-wallet:v2:${params.chainIdentifier}:${params.checkpointHash}:${params.firstAddress}`;
}

/**
 * Browser storage. Throws where there is none, so a send is never recorded only in memory. A
 * stage 1-2 record of this account (`frank:lotus-v2-wallet:v1:<chain>:<first address>`) is
 * refused with the reset, never silently left behind: it may hold a send not yet mined.
 */
export function browserLotusV2WalletStore(params: {
  chainIdentifier: string;
  checkpointHash: string;
  firstAddress: string;
}): LotusV2WalletStore {
  const storage = () => {
    const host = globalThis as {
      localStorage?: { getItem(k: string): string | null; setItem(k: string, v: string): void };
    };
    if (!host.localStorage) throw new Error("Lotus wallet storage is unavailable");
    return host.localStorage;
  };
  const name = lotusV2StoreKey(params);
  const retired = `frank:lotus-v2-wallet:v1:${params.chainIdentifier}:${params.firstAddress}`;
  return {
    load: () => {
      if (storage().getItem(retired) !== null)
        throw new Error(`Unsupported Lotus wallet record ${retired}; ${LOTUS_V2_STORE_RESET}`);
      return storage().getItem(name) ?? undefined;
    },
    save: (text) => storage().setItem(name, text),
  };
}

interface Outpoint {
  readonly txid: string;
  readonly outIdx: number;
}

interface PendingSend {
  readonly txid: string;
  readonly raw: string;
  readonly inputs: readonly Outpoint[];
}

/** What one send paid, for History. Kept after it is mined; removed if it never went out. */
interface SendRecord {
  readonly txid: string;
  readonly recipient: string;
  /** Atoms, decimal. */
  readonly value: string;
  /** Atoms, decimal. */
  readonly fee: string;
  readonly recordedAt: number;
}

/** Public, locally recognized payment-code derivation target; never contains private keys. */
interface StoredPaymentCodeTarget {
  readonly notificationOutpoint: string;
  readonly ephemeralPublicKeyHex: string;
  readonly destinationRoot: string;
  readonly destinationAddress: string;
}

interface StoredState {
  readonly version: 2;
  readonly chainIdentifier: string;
  /** The chain run this record belongs to: its operator checkpoint block. */
  readonly checkpoint: { readonly height: number; readonly hash: string };
  readonly receiveIndex: number;
  readonly changeIndex: number;
  /** Signed sends not yet seen mined. Their inputs are claimed. */
  readonly pending: readonly PendingSend[];
  /** Inputs of mined sends: never selectable again, whatever an index says. */
  readonly consumedInputs: readonly Outpoint[];
  /** Every send this wallet signed that is pending or mined, oldest first. */
  readonly sends: readonly SendRecord[];
  /** Public, locally recognized payment-code derivation targets; never contains private keys. */
  readonly paymentCodeTargets?: readonly StoredPaymentCodeTarget[];
  readonly activePaymentCodeNotifications?: readonly string[];
  readonly paymentCodeSnapshot?: string;
}

const outpointKey = (o: Outpoint) => `${o.txid}:${o.outIdx}`;

function validOutpoint(o: unknown): o is Outpoint {
  const v = o as Outpoint;
  return (
    typeof v === "object" &&
    v !== null &&
    typeof v.txid === "string" &&
    /^[0-9a-f]{64}$/.test(v.txid) &&
    Number.isInteger(v.outIdx) &&
    v.outIdx >= 0
  );
}

function parseState(
  text: string | undefined,
  chainIdentifier: string,
  checkpoint: { readonly height: number; readonly hash: string }
): StoredState {
  if (text === undefined)
    return {
      version: 2,
      chainIdentifier,
      checkpoint: { height: checkpoint.height, hash: checkpoint.hash },
      receiveIndex: 0,
      changeIndex: 0,
      pending: [],
      consumedInputs: [],
      sends: [],
      paymentCodeTargets: [],
      activePaymentCodeNotifications: [],
    };
  const state = JSON.parse(text) as StoredState;
  if (
    state.version !== 2 ||
    typeof state.checkpoint !== "object" ||
    state.checkpoint === null ||
    !Number.isSafeInteger(state.checkpoint.height) ||
    typeof state.checkpoint.hash !== "string" ||
    !Number.isSafeInteger(state.receiveIndex) ||
    state.receiveIndex < 0 ||
    !Number.isSafeInteger(state.changeIndex) ||
    state.changeIndex < 0 ||
    !Array.isArray(state.pending) ||
    !state.pending.every(
      (send) =>
        /^[0-9a-f]{64}$/.test(send.txid) &&
        typeof send.raw === "string" &&
        Array.isArray(send.inputs) &&
        send.inputs.every(validOutpoint)
    ) ||
    !Array.isArray(state.consumedInputs) ||
    !state.consumedInputs.every(validOutpoint) ||
    !Array.isArray(state.sends) ||
    !state.sends.every(
      (send) =>
        /^[0-9a-f]{64}$/.test(send.txid) &&
        typeof send.recipient === "string" &&
        /^[0-9]+$/.test(send.value) &&
        /^[0-9]+$/.test(send.fee) &&
        Number.isSafeInteger(send.recordedAt)
    ) ||
    (state.paymentCodeTargets !== undefined &&
      (!Array.isArray(state.paymentCodeTargets) ||
        !state.paymentCodeTargets.every(
          (target) =>
            typeof target.notificationOutpoint === "string" &&
            /^[0-9a-f]{64}:[0-9]+$/.test(target.notificationOutpoint) &&
            typeof target.ephemeralPublicKeyHex === "string" &&
            /^[0-9a-f]{64}$/.test(target.ephemeralPublicKeyHex) &&
            typeof target.destinationRoot === "string" &&
            /^[0-9a-f]{64}$/.test(target.destinationRoot) &&
            typeof target.destinationAddress === "string"
        ))) ||
    (state.activePaymentCodeNotifications !== undefined &&
      (!Array.isArray(state.activePaymentCodeNotifications) ||
        !state.activePaymentCodeNotifications.every(
          (value) => typeof value === "string" && /^[0-9a-f]{64}:[0-9]+$/.test(value)
        ))) ||
    (state.paymentCodeSnapshot !== undefined && typeof state.paymentCodeSnapshot !== "string")
  )
    throw new Error(`Unsupported Lotus wallet record; ${LOTUS_V2_STORE_RESET}`);
  if (state.chainIdentifier !== chainIdentifier)
    throw new Error("Stored Lotus wallet record belongs to another chain");
  if (state.checkpoint.height !== checkpoint.height || state.checkpoint.hash !== checkpoint.hash)
    throw new Error(
      `Stored Lotus wallet record belongs to another regtest run (checkpoint ${state.checkpoint.height}:${state.checkpoint.hash}); ${LOTUS_V2_STORE_RESET}`
    );
  return {
    ...state,
    paymentCodeTargets: state.paymentCodeTargets ?? [],
    activePaymentCodeNotifications: state.activePaymentCodeNotifications ?? [],
  };
}

/** One spendable coin with either its HD key or public payment-code derivation metadata. */
export interface LotusV2Coin {
  readonly txid: string;
  readonly outIdx: number;
  readonly value: bigint;
  readonly origin: "receive" | "change" | "payment-code";
  /** `pending` while a recorded send of this wallet claims it. */
  readonly state: "unspent" | "pending";
  /** The HD key that spends it (present for `receive`/`change`; omitted for `payment-code`). */
  readonly secret?: Uint8Array;
  /** Public metadata used to derive a payment-code spend key just in time for signing. */
  readonly paymentCodeMeta?: {
    readonly ephemeralPublicKeyHex: string;
    readonly destinationRoot: string;
  };
}

export interface LotusV2SendPlan {
  readonly inputs: readonly LotusV2Coin[];
  readonly fee: bigint;
  /** Absent when the remainder is below dust; it then goes to the fee. */
  readonly change?: bigint;
}

export class LotusV2FeeChangedError extends Error {
  constructor(readonly actualFee: bigint) {
    super("The network fee changed before signing");
    this.name = "LotusV2FeeChangedError";
  }
}

const DUMMY_CHANGE_OUTPUT: LotusOutputSpec = {
  kind: "spendable",
  value: 0n,
  root: "00".repeat(32),
};

/** Largest coins first until arbitrary outputs (spendable + IS_BURN) and fee are covered. */
export function planLotusV2Outputs(
  coins: readonly LotusV2Coin[],
  outputs: readonly LotusOutputSpec[]
): LotusV2SendPlan {
  if (outputs.length === 0) throw new RangeError("At least one output is required");
  let targetValue = 0n;
  for (const output of outputs) {
    if (output.value < 0n) throw new RangeError("Output value must not be negative");
    if (output.kind !== "burn" && output.value < LOTUS_V2_DUST_ATOMS) {
      throw new RangeError(`Amount is below the network minimum of ${LOTUS_V2_DUST_ATOMS} atoms`);
    }
    targetValue += output.value;
  }
  const candidates = coins
    .filter((coin) => coin.state === "unspent")
    .sort((a, b) => (a.value === b.value ? 0 : a.value > b.value ? -1 : 1));
  const inputs: LotusV2Coin[] = [];
  let total = 0n;
  for (const coin of candidates) {
    inputs.push(coin);
    total += coin.value;
    const feeWithChange =
      BigInt(keyhashTransactionSize(inputs.length, [...outputs, DUMMY_CHANGE_OUTPUT])) *
      LOTUS_V2_FEE_PER_BYTE;
    if (total >= targetValue + feeWithChange + LOTUS_V2_DUST_ATOMS) {
      return {
        inputs,
        fee: feeWithChange,
        change: total - targetValue - feeWithChange,
      };
    }
    const feeWithout =
      BigInt(keyhashTransactionSize(inputs.length, outputs)) * LOTUS_V2_FEE_PER_BYTE;
    if (total >= targetValue + feeWithout) {
      return { inputs, fee: total - targetValue };
    }
  }
  throw recordWalletFailure(new Error("Insufficient funds for this amount and its network fee"), {
    diagnosis: "insufficient-funds",
  });
}

/** Largest coins first until value and fee are covered. Only `unspent` coins are considered. */
export function planLotusV2Send(coins: readonly LotusV2Coin[], value: bigint): LotusV2SendPlan {
  if (value < LOTUS_V2_DUST_ATOMS)
    throw new RangeError(`Amount is below the network minimum of ${LOTUS_V2_DUST_ATOMS} atoms`);
  const candidates = coins
    .filter((coin) => coin.state === "unspent")
    .sort((a, b) => (a.value === b.value ? 0 : a.value > b.value ? -1 : 1));
  const inputs: LotusV2Coin[] = [];
  let total = 0n;
  for (const coin of candidates) {
    inputs.push(coin);
    total += coin.value;
    const feeWithChange = BigInt(keyhashPaymentSize(inputs.length, 2)) * LOTUS_V2_FEE_PER_BYTE;
    if (total >= value + feeWithChange + LOTUS_V2_DUST_ATOMS)
      return { inputs, fee: feeWithChange, change: total - value - feeWithChange };
    const feeWithout = BigInt(keyhashPaymentSize(inputs.length, 1)) * LOTUS_V2_FEE_PER_BYTE;
    if (total >= value + feeWithout) return { inputs, fee: total - value };
  }
  throw recordWalletFailure(new Error("Insufficient funds for this amount and its network fee"), {
    diagnosis: "insufficient-funds",
  });
}

interface LotusV2WalletAccess {
  /** The caller retains ownership of its wallet-domain root or BIP39 seed. */
  readonly seed: Uint8Array;
  readonly storeFor: (
    firstAddress: string,
    checkpoint: { readonly height: number; readonly hash: string }
  ) => LotusV2WalletStore;
}

interface LotusV2WalletNode {
  readonly indexer: LotusV2Indexer;
  readonly checkpoint: { readonly height: number; readonly hash: string };
}

export class LotusV2Wallet implements NativeWalletHandle, LotusV2WalletAdapter {
  readonly family = "bitcoin" as const;
  readonly kind = "lotus-v2" as const;
  readonly chainIdentifier: string;
  readonly networkId: string;
  private coinList: LotusV2Coin[] = [];
  private recoveredPaymentCodeCoins: LotusV2Coin[] = [];
  private paymentCodeScanKey: string | undefined;
  private unresolved: NativeTransactionSubmissionError | undefined;
  /** Sends this process is broadcasting right now; nobody else re-sends them meanwhile. */
  private readonly inFlight = new Set<string>();
  private discovered = false;
  private discoveredSnapshot?: string;
  private discoveryInFlight?: { result: Promise<void>; signal?: AbortSignal };
  private state: StoredState;
  private readonly paymentCodec: ReturnType<typeof bindLotusV2PaymentCodec>;
  private readonly paymentCode: LotusPaymentCode;
  private readonly paymentCodeScanSecret: Uint8Array;
  private readonly paymentCodeSpendSecret: Uint8Array;
  readonly network: LotusV2Network;

  private constructor(
    private readonly chain: LotusV2ChainDescriptor,
    private readonly account: HdPrivateNode,
    private readonly indexer: LotusV2Indexer,
    private store: LotusV2WalletStore,
    private readonly checkpoint: { readonly height: number; readonly hash: string },
    paymentCodeKeys: {
      readonly code: LotusPaymentCode;
      readonly scanSecret: Uint8Array;
      readonly spendSecret: Uint8Array;
    }
  ) {
    this.chainIdentifier = chain.protocolId;
    this.networkId = chain.protocolId;
    this.network = chain.network === "testnet" ? "testnet" : "regtest";
    this.paymentCodec = bindLotusV2PaymentCodec(chain);
    this.paymentCode = paymentCodeKeys.code;
    this.paymentCodeScanSecret = paymentCodeKeys.scanSecret;
    this.paymentCodeSpendSecret = paymentCodeKeys.spendSecret;
    this.state = parseState(undefined, chain.protocolId, checkpoint);
  }

  static async create(
    params: LotusV2WalletAccess &
      LotusV2WalletNode & {
        readonly chainIdentifier: string;
      }
  ): Promise<LotusV2Wallet> {
    return this.open(lotusV2Chain(lotusV2NetworkOf(params.chainIdentifier)), params);
  }

  /** The host must select these pins from its qualified, approved registry. */
  static async createForTestnet(
    params: LotusV2WalletAccess & {
      readonly profileId: string;
      readonly chainId: string;
      readonly genesis: string;
      readonly indexProfile: string;
      readonly blockOne: string;
      readonly chronikUrl: string;
    }
  ): Promise<LotusV2Wallet> {
    const { genesis, indexProfile, blockOne } = params;
    if (
      ![genesis, indexProfile, blockOne].every(
        (h) => typeof h === "string" && /^[0-9a-f]{64}$/.test(h) && h !== "0".repeat(64)
      )
    ) {
      throw new Error(
        "Select the pinned genesis, index profile and block one for Lotus testnet"
      );
    }
    const chain = lotusV2TestnetDescriptor(params.profileId, params.chainId, genesis);
    const indexer = chronikLotusV2Indexer({
      url: params.chronikUrl,
      nativeRead: {
        chainId: chain.chainId,
        genesis,
        indexProfile,
        rpcOrder: "native",
      },
    });
    return this.open(chain, {
      seed: params.seed,
      storeFor: params.storeFor,
      indexer,
      checkpoint: { height: 1, hash: blockOne },
    });
  }

  private static async open(
    chain: LotusV2ChainDescriptor,
    params: LotusV2WalletAccess & LotusV2WalletNode
  ): Promise<LotusV2Wallet> {
    const checkpoint = Object.freeze({ ...params.checkpoint });
    const reader = await params.indexer.readSnapshot?.(checkpoint);
    if (!reader) {
      const hash = await params.indexer.blockHash(checkpoint.height);
      if (hash !== checkpoint.hash)
        throw new Error(
          `The Lotus node is not on the checkpoint chain (block ${checkpoint.height} is ${hash})`
        );
    }
    const master = hdPrivateFromSeed(params.seed);
    if (!master.ok) throw new Error("Invalid wallet seed");
    const account = deriveHdPath(master.value, LOTUS_V2_ACCOUNT_PATH);
    if (!account.ok) throw new Error("Invalid account path");
    const paymentCodeKeys = deriveLotusPaymentCodeKeys(params.seed);
    const wallet = new LotusV2Wallet(
      chain,
      account.value,
      params.indexer,
      memoryLotusV2WalletStore(),
      checkpoint,
      paymentCodeKeys
    );
    wallet.store = params.storeFor(wallet.addressAt(0, 0), checkpoint);
    wallet.reload();
    // A restart finishes what it interrupted: the same recorded bytes, never a new payment.
    // An unreachable indexer must not refuse the wallet; the next send tries again first.
    await wallet.ensureDiscovered(reader).catch(() => undefined);
    await wallet.finishPending().catch(() => undefined);
    return wallet;
  }

  get identity(): NativeWalletHandle["identity"] {
    const address = this.addressAt(0, 0);
    return { address: { raw: address }, displayAddress: address };
  }

  get metadata(): ChainWalletMetadata {
    const caip2 =
      this.chain.network === "regtest"
        ? "bip122:lotus-regtest"
        : `bip122:${this.chain.genesisHash.slice(0, 32)}`;
    return {
      chainIdentifier: this.chainIdentifier,
      family: this.family,
      kind: this.kind,
      symbol: this.chain.network === "testnet" ? "tXPI" : "rXPI",
      decimals: 6,
      caip2,
    };
  }

  async balance(_options?: BalanceQueryOptions): Promise<WalletBalance> {
    const confirmed = await this.getBalance();
    return {
      confirmed,
      unconfirmed: 0n,
      spendable: confirmed,
      total: confirmed,
      unit: "atoms",
    };
  }

  async receiveAddress(options?: ReceiveAddressOptions): Promise<ReceiveAddressResult> {
    if (options?.index !== undefined) {
      const branch = options.purpose === "change" ? 1 : 0;
      return {
        address: this.addressAt(branch, options.index),
        derivationIndex: options.index,
      };
    }
    const address = await this.getReceiveAddress();
    return {
      address: address.raw,
      derivationIndex: this.state.receiveIndex,
    };
  }

  async estimate(request: LotusV2SendRequest): Promise<FeeEstimate> {
    const plan = await this.planSend({
      recipient: { raw: request.to },
      value: request.amount,
    });
    return {
      fee: plan.fee,
      feeUnit: "atoms",
      totalCost: request.amount + plan.fee,
    };
  }

  async send(request: LotusV2SendRequest): Promise<LotusV2SendResult> {
    const shouldBroadcast =
      request.deferBroadcast !== true && request.broadcastMode !== "external";
    const tx = await this.sendNative({
      recipient: { raw: request.to },
      value: request.amount,
      broadcast: shouldBroadcast,
    });
    return {
      txid: tx.txid ?? tx.txHash,
      rawTxHex: tx.rawTransactions?.[0],
      rawTx: tx.rawTx,
      broadcast: tx.broadcast !== false,
    };
  }

  async history(options?: HistoryQueryOptions): Promise<HistoryPage> {
    const transfers = await this.getNativeTransfers();
    const mapped: WalletHistoryItem[] = transfers.map((row) => ({
      txid: row.txid,
      direction: row.direction === "sent" ? "out" : "in",
      amount: row.value,
      ...(row.fee !== undefined ? { fee: row.fee } : {}),
      confirmations: row.state === "confirmed" ? 1 : 0,
      ...(row.height !== undefined ? { blockHeight: row.height } : {}),
      ...(row.timestamp !== undefined ? { timestamp: row.timestamp } : {}),
      status: row.state,
    }));
    const limit = options?.limit;
    const items = limit !== undefined && limit > 0 ? mapped.slice(0, limit) : mapped;
    return { items };
  }

  async listUtxos(): Promise<readonly UtxoEntry[]> {
    await this.sync();
    return this.coinList
      .filter((coin) => coin.state === "unspent")
      .map((coin) => ({
        txid: coin.txid,
        vout: coin.outIdx,
        value: coin.value,
        confirmed: true,
      }));
  }

  /** The reusable type-2 receive descriptor derived from the wallet's recovery seed. */
  getPaymentCodeAddress(): ChainAddress {
    return { raw: encodeLotusPaymentCodeAddress(this.chain, this.paymentCode) };
  }

  /** Parse valid Lotus addresses for this wallet's network, including type-2 payment codes. */
  parseRecipient(raw: string): ChainAddress | undefined {
    try {
      return { raw: this.paymentCodec.parseRecipient(raw).raw };
    } catch {
      return undefined;
    }
  }

  /** The coin list as last synced, with claims applied. */
  coins(): readonly LotusV2Coin[] {
    return this.coinList;
  }

  /** Recorded sends not yet seen mined (txid and the coins they claim). */
  pendingSends(): readonly PendingSend[] {
    this.reload();
    return this.state.pending;
  }

  getUnresolvedNativeTransaction(): ChainTransaction | undefined {
    return this.unresolved?.transaction;
  }

  /**
   * History, derived: sends from this wallet's own records (pending until seen mined), and
   * receipts from the confirmed outputs Chronik `/v2` shows on receive addresses and recovered
   * payment-code targets, one row per transaction.
   */
  async getNativeTransfers({
    recoverConfirmedSends = false,
    signal,
  }: {
    recoverConfirmedSends?: boolean;
    signal?: AbortSignal;
  } = {}): Promise<readonly NativeTransferRecord[]> {
    signal?.throwIfAborted();
    await this.finishPending().catch(() => undefined);
    return this.readConfirmed(
      (reader, readSignal) => this.readNativeTransfers(reader, recoverConfirmedSends, readSignal),
      signal
    );
  }

  private async readNativeTransfers(
    reader: LotusV2CoinReader,
    recoverConfirmedSends: boolean,
    signal?: AbortSignal
  ): Promise<readonly NativeTransferRecord[]> {
    const canRecover = recoverConfirmedSends && reader.snapshotIdentity !== undefined;
    await this.ensureDiscovered(reader, canRecover, signal);
    const tip = await reader.tipHeight();
    await this.recoverPaymentCodeOutputs(reader, tip);
    const { sends, pending, receiveIndex, changeIndex, paymentCodeTargets } =
      await this.exclusive(async () => this.state);
    const listOutputs = (root: string) => {
      signal?.throwIfAborted();
      return reader.listOutputs(root);
    };
    const unmined = new Set(pending.map((send) => send.txid));
    const own = new Set(sends.map((send) => send.txid));
    const sentHeight = new Map<string, number>();
    const ownedOutputs = new Map<string, bigint>();
    const spends = new Map<string, { value: bigint; height: number }>();
    const accumulate = (
      output: Awaited<ReturnType<LotusV2CoinReader["listOutputs"]>>[number]
    ) => {
      if (!canRecover) return;
      ownedOutputs.set(output.txid, (ownedOutputs.get(output.txid) ?? 0n) + output.value);
      const spentBy = output.spentBy;
      if (!spentBy || own.has(spentBy.txid)) return;
      const previous = spends.get(spentBy.txid);
      if (previous && previous.height !== spentBy.height)
        throw new Error("Inconsistent confirmed spend height");
      spends.set(spentBy.txid, {
        value: (previous?.value ?? 0n) + output.value,
        height: spentBy.height,
      });
    };
    for (let index = 0; index < changeIndex; index++)
      for (const output of await listOutputs(this.rootAt(1, index))) {
        accumulate(output);
        if (own.has(output.txid)) sentHeight.set(output.txid, output.height);
      }
    const received = new Map<string, { value: bigint; height: number; maturing: boolean }>();
    for (let index = 0; index <= receiveIndex; index++)
      for (const output of await listOutputs(this.rootAt(0, index))) {
        accumulate(output);
        if (own.has(output.txid)) continue;
        const row = received.get(output.txid);
        const isMaturing =
          output.coinbase && tip + 1 - output.height < LOTUS_V2_COINBASE_MATURITY;
        received.set(output.txid, {
          value: (row?.value ?? 0n) + output.value,
          height: output.height,
          maturing: Boolean(row?.maturing || isMaturing),
        });
      }
    for (const root of new Set((paymentCodeTargets ?? []).map((target) => target.destinationRoot)))
      for (const output of await listOutputs(root)) {
        accumulate(output);
        if (own.has(output.txid)) continue;
        const row = received.get(output.txid);
        const isMaturing =
          output.coinbase && tip + 1 - output.height < LOTUS_V2_COINBASE_MATURITY;
        received.set(output.txid, {
          value: (row?.value ?? 0n) + output.value,
          height: output.height,
          maturing: Boolean(row?.maturing || isMaturing),
        });
      }
    const recovered: NativeTransferRecord[] = [];
    for (const [txid, { value, height }] of spends) {
      const debit = value - (ownedOutputs.get(txid) ?? 0n);
      received.delete(txid);
      if (debit > 0n)
        recovered.push({
          direction: "sent",
          txid,
          value: debit,
          height,
          state: "confirmed",
          valueKind: "net-wallet-debit",
        });
      if (debit < 0n) received.set(txid, { value: -debit, height, maturing: false });
    }
    const blockTimeByHeight = new Map<number, number>();
    if (typeof reader.blockTimestamp === "function") {
      const heights = new Set<number>();
      for (const height of sentHeight.values()) heights.add(height);
      for (const row of recovered) if (row.height !== undefined) heights.add(row.height);
      for (const row of received.values()) heights.add(row.height);
      const heightList = [...heights].sort((a, b) => b - a);
      for (let i = 0; i < heightList.length; i += TIMESTAMP_FETCH_CONCURRENCY) {
        signal?.throwIfAborted();
        const batch = heightList.slice(i, i + TIMESTAMP_FETCH_CONCURRENCY);
        const results = await Promise.all(
          batch.map(async (height) => [height, await reader.blockTimestamp!(height)] as const)
        );
        for (const [height, ts] of results) {
          if (ts !== undefined) blockTimeByHeight.set(height, ts);
        }
      }
    }
    return [
      ...sends.map((send): NativeTransferRecord => {
        const height = sentHeight.get(send.txid);
        const timestamp =
          (height !== undefined ? blockTimeByHeight.get(height) : undefined) ??
          (send.recordedAt >= 1_000_000_000_000
            ? Math.floor(send.recordedAt / 1000)
            : send.recordedAt >= 1_000_000_000
              ? send.recordedAt
              : undefined);
        return {
          direction: "sent",
          txid: send.txid,
          value: BigInt(send.value),
          fee: BigInt(send.fee),
          recipient: send.recipient,
          state: unmined.has(send.txid) ? "pending" : "confirmed",
          ...(height !== undefined ? { height } : {}),
          recordedAt: send.recordedAt,
          ...(timestamp !== undefined ? { timestamp } : {}),
        };
      }),
      ...recovered.map((row): NativeTransferRecord => {
        const timestamp = row.height !== undefined ? blockTimeByHeight.get(row.height) : undefined;
        return timestamp !== undefined ? { ...row, timestamp } : row;
      }),
      ...[...received].map(([txid, row]): NativeTransferRecord => {
        const timestamp = blockTimeByHeight.get(row.height);
        return {
          direction: "received",
          txid,
          value: row.value,
          state: "confirmed",
          height: row.height,
          ...(row.maturing ? { maturing: true } : {}),
          ...(timestamp !== undefined ? { timestamp } : {}),
        };
      }),
    ];
  }

  localReceiveAddress(): ChainAddress {
    return { raw: this.addressAt(0, this.state.receiveIndex) };
  }

  async getReceiveAddress(): Promise<ChainAddress> {
    await this.sync();
    return { raw: this.addressAt(0, this.state.receiveIndex) };
  }

  /** Mined, unclaimed coins (including recovered payment-code outputs). */
  async getBalance({ signal }: { signal?: AbortSignal } = {}): Promise<bigint> {
    signal?.throwIfAborted();
    await this.finishPending().catch(() => undefined);
    await this.readConfirmed((reader, readSignal) => this.sync(reader, readSignal), signal);
    return this.coinList.reduce(
      (sum, coin) => (coin.state === "unspent" ? sum + coin.value : sum),
      0n
    );
  }

  async estimateFee(params: { recipient: ChainAddress; value: bigint }): Promise<bigint> {
    return (await this.planSend(params)).fee;
  }

  /** The plan a send of `value` would use now: its fee and the coins it spends. */
  async planSend(params: { recipient: ChainAddress; value: bigint }): Promise<LotusV2SendPlan> {
    const parsed = this.parseRecipientOrThrow(params.recipient.raw);
    await this.sync();
    if (parsed.paymentCode) {
      return planLotusV2Outputs(
        this.coinList,
        this.paymentCodeOutputSpecs(parsed.paymentCode, params.value)
      );
    }
    return planLotusV2Send(this.coinList, params.value);
  }

  /** `confirmed`/`pending` from the node; `unknown` while it lacks the transaction. */
  async getNativeTransactionStatus(
    transaction: ChainTransaction
  ): Promise<"confirmed" | "failed" | "pending" | "unknown"> {
    try {
      return await this.transactionState(transaction.txHash);
    } catch {
      return "unknown";
    }
  }

  /**
   * One payment. `maxFee` allows a lower fee. `expectedFee` requires an exact
   * match against the final locked plan before signing or recording this
   * payment. Type-2 payment-code recipients route to {@link sendPaymentCode}.
   */
  async sendNative(params: {
    recipient: ChainAddress;
    value: bigint;
    maxFee?: bigint;
    expectedFee?: bigint;
    minimumRemainingBalance?: bigint;
    broadcast?: boolean;
    onSigned?: (signed: ChainTransaction) => Promise<void>;
  }): Promise<ChainTransaction> {
    if (params.minimumRemainingBalance !== undefined)
      throw new Error("Minimum native reserve is unsupported by this wallet");
    if (params.value <= 0n) throw new RangeError("Transfer value must be greater than zero");
    const parsed = this.parseRecipientOrThrow(params.recipient.raw);
    if (parsed.paymentCode) {
      return this.sendPaymentCode({
        recipient: { raw: parsed.raw },
        value: params.value,
        maxFee: params.maxFee,
        expectedFee: params.expectedFee,
        broadcast: params.broadcast,
        onSigned: params.onSigned,
      });
    }
    const recipientRoot = parsed.root!;
    await this.finishPending();
    await this.sync();
    const signed = await this.exclusive(async () => {
      const plan = planLotusV2Send(this.coinList, params.value);
      if (params.expectedFee !== undefined && plan.fee !== params.expectedFee)
        throw new LotusV2FeeChangedError(plan.fee);
      if (params.maxFee !== undefined && plan.fee > params.maxFee)
        throw new NativeFeeExceededError(plan.fee);
      const changeIndex = this.state.changeIndex;
      const outputs = [{ value: params.value, root: recipientRoot }];
      if (plan.change !== undefined)
        outputs.push({ value: plan.change, root: this.rootAt(1, changeIndex) });
      const tx = this.withResolvedInputSecrets(plan.inputs, (inputs) =>
        this.paymentCodec.signPayment({ inputs, outputs })
      );
      this.persist({
        ...this.state,
        changeIndex: plan.change === undefined ? changeIndex : changeIndex + 1,
        pending: [
          ...this.state.pending,
          {
            txid: tx.txid,
            raw: tx.raw,
            inputs: plan.inputs.map(({ txid, outIdx }) => ({ txid, outIdx })),
          },
        ],
        sends: [
          ...this.state.sends,
          {
            txid: tx.txid,
            recipient: parsed.raw,
            value: params.value.toString(),
            fee: plan.fee.toString(),
            recordedAt: Date.now(),
          },
        ],
      });
      this.inFlight.add(tx.txid);
      this.markClaims();
      return tx;
    });
    if (params.broadcast === false) {
      return this.finalizeUnbroadcastSigned(signed, params.onSigned);
    }
    return this.broadcastSigned(signed, params.onSigned);
  }

  /** Send atomically to a Lotus payment code: indexed notification burn + one-time keyhash output. */
  async sendPaymentCode(params: {
    readonly recipient: ChainAddress;
    readonly value: bigint;
    readonly maxFee?: bigint;
    readonly expectedFee?: bigint;
    readonly broadcast?: boolean;
    readonly onSigned?: (signed: ChainTransaction) => Promise<void>;
  }): Promise<ChainTransaction> {
    if (params.value <= 0n) throw new RangeError("Transfer value must be greater than zero");
    const parsed = this.parseRecipientOrThrow(params.recipient.raw);
    if (!parsed.paymentCode) throw new Error("Recipient is not a valid Lotus payment code");
    const ephemeral = randomBytes(32);
    let paymentOutputs: readonly LotusOutputSpec[];
    try {
      paymentOutputs = this.paymentCodeOutputSpecs(parsed.paymentCode, params.value, ephemeral);
    } finally {
      ephemeral.fill(0);
    }
    await this.finishPending();
    await this.sync();
    const signed = await this.exclusive(async () => {
      const plan = planLotusV2Outputs(this.coinList, paymentOutputs);
      if (params.expectedFee !== undefined && plan.fee !== params.expectedFee)
        throw new LotusV2FeeChangedError(plan.fee);
      if (params.maxFee !== undefined && plan.fee > params.maxFee)
        throw new NativeFeeExceededError(plan.fee);
      const changeIndex = this.state.changeIndex;
      const outputs: LotusOutputSpec[] = [...paymentOutputs];
      if (plan.change !== undefined) {
        outputs.push({ kind: "spendable", value: plan.change, root: this.rootAt(1, changeIndex) });
      }
      const tx = this.withResolvedInputSecrets(plan.inputs, (inputs) =>
        this.paymentCodec.signTransaction({ inputs, outputs })
      );
      this.persist({
        ...this.state,
        changeIndex: plan.change === undefined ? changeIndex : changeIndex + 1,
        pending: [
          ...this.state.pending,
          {
            txid: tx.txid,
            raw: tx.raw,
            inputs: plan.inputs.map(({ txid, outIdx }) => ({ txid, outIdx })),
          },
        ],
        sends: [
          ...this.state.sends,
          {
            txid: tx.txid,
            recipient: parsed.raw,
            value: params.value.toString(),
            fee: plan.fee.toString(),
            recordedAt: Date.now(),
          },
        ],
      });
      this.inFlight.add(tx.txid);
      this.markClaims();
      return tx;
    });
    if (params.broadcast === false) {
      return this.finalizeUnbroadcastSigned(signed, params.onSigned);
    }
    return this.broadcastSigned(signed, params.onSigned);
  }

  private async finalizeUnbroadcastSigned(
    signed: { readonly txid: string; readonly raw: string },
    onSigned?: (signed: ChainTransaction) => Promise<void>
  ): Promise<ChainTransaction> {
    const transaction: ChainTransaction = {
      txHash: signed.txid,
      txid: signed.txid,
      rawTransactions: [signed.raw],
      rawTx: hexToBytes(signed.raw),
      broadcast: false,
    };
    try {
      await onSigned?.(transaction);
    } finally {
      this.inFlight.delete(signed.txid);
    }
    return transaction;
  }

  private async broadcastSigned(
    signed: { readonly txid: string; readonly raw: string },
    onSigned?: (signed: ChainTransaction) => Promise<void>
  ): Promise<ChainTransaction> {
    const transaction: ChainTransaction = {
      txHash: signed.txid,
      txid: signed.txid,
      rawTransactions: [signed.raw],
      rawTx: hexToBytes(signed.raw),
      broadcast: true,
    };
    try {
      await onSigned?.(transaction);
      await this.indexer.broadcast(signed.raw);
    } catch (reason) {
      if (!(reason instanceof LotusV2BroadcastRefused)) {
        this.unresolved = new NativeTransactionSubmissionError({ transaction, reason });
        throw this.unresolved;
      }
      let state: "confirmed" | "pending" | "unknown";
      try {
        state = await this.transactionState(signed.txid);
      } catch (lookup) {
        this.unresolved = new NativeTransactionSubmissionError({ transaction, reason: lookup });
        throw this.unresolved;
      }
      if (state === "unknown") {
        await this.exclusive(async () => this.dropPending(signed.txid, false));
        throw new NativeTransactionRefusedError(reason.reason);
      }
      if (state === "confirmed") {
        await this.exclusive(async () => this.dropPending(signed.txid, true));
      }
    } finally {
      this.inFlight.delete(signed.txid);
    }
    return transaction;
  }

  /**
   * Resolve input secrets on demand for signing (deriving one-time secrets for recovered
   * payment-code coins just in time and wiping those ephemeral buffers immediately after).
   */
  private withResolvedInputSecrets<T>(
    coins: readonly LotusV2Coin[],
    sign: (
      inputs: readonly {
        readonly txid: string;
        readonly outIdx: number;
        readonly value: bigint;
        readonly secret: Uint8Array;
      }[]
    ) => T
  ): T {
    const ephemeralSecrets: Uint8Array[] = [];
    try {
      const resolved = coins.map((coin) => {
        if (coin.origin === "payment-code") {
          if (!coin.paymentCodeMeta) {
            throw new Error("Payment-code coin is missing public derivation metadata");
          }
          const recovered = recoverLotusPaymentCodeSpendKey(
            this.chain,
            this.paymentCodeBinding(),
            this.paymentCode,
            this.paymentCodeScanSecret,
            this.paymentCodeSpendSecret,
            fromHex(coin.paymentCodeMeta.ephemeralPublicKeyHex, 32)
          );
          ephemeralSecrets.push(recovered.bytes);
          const root = this.paymentCodec.keyhashDestination(
            lotusV2XOnlyKey(recovered.bytes)
          ).root;
          if (root !== coin.paymentCodeMeta.destinationRoot) {
            throw new Error("Recovered Lotus payment-code key does not match its output root");
          }
          return {
            txid: coin.txid,
            outIdx: coin.outIdx,
            value: coin.value,
            secret: recovered.bytes,
          };
        }
        if (!coin.secret) {
          throw new Error(`Coin ${coin.txid}:${coin.outIdx} is missing its signing secret`);
        }
        return {
          txid: coin.txid,
          outIdx: coin.outIdx,
          value: coin.value,
          secret: coin.secret,
        };
      });
      return sign(resolved);
    } finally {
      for (const secret of ephemeralSecrets) secret.fill(0);
    }
  }

  private paymentCodeOutputSpecs(
    code: LotusPaymentCode,
    value: bigint,
    ephemeralSecret?: Uint8Array
  ): readonly LotusOutputSpec[] {
    if (ephemeralSecret) {
      const outputs = createLotusPaymentCodeOutputs(
        this.chain,
        this.paymentCodeBinding(),
        code,
        ephemeralSecret,
        value
      );
      return [
        {
          kind: "burn",
          value: outputs.notification.value,
          branches: outputs.notification.branches.map(toHex),
        },
        { value: outputs.payment.value, root: toHex(outputs.payment.branches[0]!) },
      ];
    }
    // Planning needs exact output structure and size, not a derived destination.
    return [
      { kind: "burn", value: 0n, branches: ["01".repeat(32), "02".repeat(32), "03".repeat(32)] },
      { value, root: "00".repeat(32) },
    ];
  }

  private paymentCodeBinding() {
    return { chainId: this.chain.chainId, genesis: this.chain.genesisHash };
  }

  private async recoverPaymentCodeOutputs(
    reader: LotusV2CoinReader,
    tip: number
  ): Promise<void> {
    const api = this.indexer.paymentCodeApi;
    if (!api) return;
    const scanKey =
      reader.snapshotIdentity ?? `${tip}:${await this.indexer.blockHash(tip)}`;
    if (this.paymentCodeScanKey === scanKey) return;
    const recovered = await fetchLotusPaymentCodeRecovery(
      api.base,
      this.chain,
      this.paymentCodeBinding(),
      this.paymentCode,
      this.paymentCodeScanSecret,
      this.paymentCodeSpendSecret,
      api.fetcher
    );
    const active = new Set(recovered.activeNotificationOutpoints);
    const targets = new Map<string, StoredPaymentCodeTarget>();
    for (const target of this.state.paymentCodeTargets ?? []) {
      if (active.has(target.notificationOutpoint)) {
        targets.set(target.notificationOutpoint, target);
      }
    }
    for (const target of recovered.targets) {
      targets.set(target.notificationOutpoint, {
        notificationOutpoint: target.notificationOutpoint,
        ephemeralPublicKeyHex: toHex(target.ephemeralPublicKey),
        destinationRoot: toHex(target.destinationRoot),
        destinationAddress: target.destinationAddress,
      });
    }
    const targetsByRoot = new Map<string, StoredPaymentCodeTarget>();
    for (const target of targets.values()) targetsByRoot.set(target.destinationRoot, target);
    const parsedCoins = new Map<string, LotusV2Coin>();
    for (const item of recovered.outputs) {
      const record = item.record as
        | {
            txid?: unknown;
            out_idx?: unknown;
            value?: unknown;
            flags?: unknown;
            token_id?: unknown;
            has_token?: unknown;
            has_state?: unknown;
            is_burn?: unknown;
            branches?: unknown;
            paths?: unknown;
            spend?: unknown;
            creation?: { height?: unknown; tx_index?: unknown };
          }
        | undefined;
      const parseNonNegativeInt = (raw: unknown): number => {
        if (typeof raw === "number") {
          return Number.isSafeInteger(raw) && raw >= 0 ? raw : Number.NaN;
        }
        if (typeof raw === "string" && raw.length <= 20 && /^(0|[1-9]\d*)$/.test(raw)) {
          const parsed = Number(raw);
          return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : Number.NaN;
        }
        return Number.NaN;
      };
      const outIdx = parseNonNegativeInt(record?.out_idx);
      const height = parseNonNegativeInt(record?.creation?.height);
      const txIndex = parseNonNegativeInt(record?.creation?.tx_index);
      const isPlainFlags = record?.flags === 0 || record?.flags === "0";
      const isSingleKeyhashPath =
        Array.isArray(record?.paths) &&
        record.paths.length === 1 &&
        Array.isArray(record.paths[0]) &&
        record.paths[0].length === 1 &&
        (record.paths[0][0] === 0 || record.paths[0][0] === "0");
      if (
        !record ||
        typeof record.txid !== "string" ||
        !/^[0-9a-f]{64}$/.test(record.txid) ||
        !Number.isSafeInteger(outIdx) ||
        outIdx < 0 ||
        outIdx > 0xffffffff ||
        typeof record.value !== "string" ||
        record.value.length > 20 ||
        !/^(0|[1-9]\d*)$/.test(record.value) ||
        !isPlainFlags ||
        record.token_id !== "00".repeat(32) ||
        record.has_token === true ||
        record.has_state === true ||
        record.is_burn === true ||
        record.spend !== null ||
        !Array.isArray(record.branches) ||
        record.branches.length !== 1 ||
        typeof record.branches[0] !== "string" ||
        !isSingleKeyhashPath ||
        !Number.isSafeInteger(height) ||
        height < 0 ||
        height > tip ||
        !Number.isSafeInteger(txIndex) ||
        txIndex < 0
      )
        continue;
      const value = BigInt(record.value);
      if (value <= 0n || value > LOTUS_V2_MAX_MONEY) continue;
      const target = targetsByRoot.get(record.branches[0]);
      if (!target) continue;
      const coinbase = txIndex === 0;
      if (coinbase && tip + 1 - height < LOTUS_V2_COINBASE_MATURITY) continue;
      const coin: LotusV2Coin = {
        txid: record.txid,
        outIdx,
        value,
        origin: "payment-code",
        state: "unspent",
        paymentCodeMeta: {
          ephemeralPublicKeyHex: target.ephemeralPublicKeyHex,
          destinationRoot: target.destinationRoot,
        },
      };
      parsedCoins.set(outpointKey(coin), coin);
    }
    await this.exclusive(async () => {
      this.persist({
        ...this.state,
        paymentCodeTargets: [...targets.values()],
        activePaymentCodeNotifications: [...active].sort(),
        paymentCodeSnapshot: recovered.snapshotToken,
      });
    });
    this.recoveredPaymentCodeCoins = [...parsedCoins.values()];
    this.paymentCodeScanKey = scanKey;
  }

  private async finishPending(): Promise<void> {
    let unresolved: NativeTransactionSubmissionError | undefined;
    const pending = await this.exclusive(async () => this.state.pending);
    for (const send of pending) {
      if (this.inFlight.has(send.txid)) continue;
      try {
        const state = await this.transactionState(send.txid);
        if (state === "confirmed") {
          await this.exclusive(async () => this.dropPending(send.txid, true));
          continue;
        }
        if (state === "pending") continue;
        try {
          await this.indexer.broadcast(send.raw);
        } catch (reason) {
          if (!(reason instanceof LotusV2BroadcastRefused)) throw reason;
          if ((await this.transactionState(send.txid)) === "unknown")
            await this.exclusive(async () => this.dropPending(send.txid, false));
        }
      } catch (reason) {
        unresolved = new NativeTransactionSubmissionError({
          transaction: { txHash: send.txid, rawTransactions: [send.raw] },
          reason,
        });
      }
    }
    this.unresolved = unresolved;
  }

  private async transactionState(txid: string) {
    const reader = await this.indexer.readSnapshot?.(this.checkpoint);
    return (reader ?? this.indexer).transactionState(txid);
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    return runNativeTransactionExclusive(
      nativeTransactionAttemptKey({
        family: this.family,
        chainIdentifier: this.chainIdentifier,
        address: this.addressAt(0, 0),
      }),
      "single-realm",
      async () => {
        this.reload();
        this.markClaims();
        return operation();
      }
    );
  }

  private reload(): void {
    this.state = parseState(this.store.load(), this.chainIdentifier, this.checkpoint);
  }

  private persist(next: StoredState): void {
    this.store.save(JSON.stringify(next));
    this.state = next;
  }

  private dropPending(txid: string, mined: boolean): void {
    const send = this.state.pending.find((row) => row.txid === txid);
    if (!send) return;
    const consumed = mined
      ? [
          ...new Map(
            [...this.state.consumedInputs, ...send.inputs].map((o) => [outpointKey(o), o])
          ).values(),
        ]
      : this.state.consumedInputs;
    this.persist({
      ...this.state,
      pending: this.state.pending.filter((row) => row.txid !== txid),
      consumedInputs: consumed,
      sends: mined ? this.state.sends : this.state.sends.filter((row) => row.txid !== txid),
    });
    this.markClaims();
  }

  private claimed(): Set<string> {
    return new Set(
      [...this.state.pending.flatMap((send) => send.inputs), ...this.state.consumedInputs].map(
        outpointKey
      )
    );
  }

  private markClaims(): void {
    const claimed = this.claimed();
    this.coinList = this.coinList.map((coin) => ({
      ...coin,
      state: claimed.has(outpointKey(coin)) ? "pending" : "unspent",
    }));
  }

  private nodeAt(chain: 0 | 1, index: number): HdPrivateNode {
    const branch = deriveHdPrivate(this.account, chain);
    if (!branch.ok) throw new Error("Derivation failed");
    const node = deriveHdPrivate(branch.value, index);
    if (!node.ok) throw new Error("Derivation failed");
    return node.value;
  }

  private secretAt(chain: 0 | 1, index: number): Uint8Array {
    return Uint8Array.from(this.nodeAt(chain, index).privateKey.bytes);
  }

  private destinationAt(chain: 0 | 1, index: number) {
    return this.paymentCodec.keyhashDestination(lotusV2XOnlyKey(this.secretAt(chain, index)));
  }

  private rootAt(chain: 0 | 1, index: number): string {
    return this.destinationAt(chain, index).root;
  }

  private addressAt(chain: 0 | 1, index: number): string {
    return this.destinationAt(chain, index).address;
  }

  private parseRecipientOrThrow(input: string) {
    try {
      return this.paymentCodec.parseRecipient(input);
    } catch (error) {
      if (error instanceof LotusV2UnsupportedNetworkError) throw error;
      throw new Error(
        `Invalid Lotus recipient address: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  private async coinReader(signal?: AbortSignal): Promise<LotusV2CoinReader> {
    return this.indexer.readSnapshot?.(this.checkpoint, signal) ?? this.indexer;
  }

  /** Only repeat read-side work. Pending sends and spending never enter this loop. */
  private async readConfirmed<T>(
    read: (reader: LotusV2CoinReader, signal?: AbortSignal) => Promise<T>,
    signal?: AbortSignal
  ): Promise<T> {
    let readSignal = signal;
    for (let attempt = 1; ; attempt++) {
      readSignal?.throwIfAborted();
      const reader = await this.coinReader(readSignal);
      readSignal?.throwIfAborted();
      try {
        const result = await read(reader, readSignal);
        readSignal?.throwIfAborted();
        return result;
      } catch (error) {
        readSignal?.throwIfAborted();
        if (
          !(error instanceof LotusV2SnapshotExpired) ||
          reader.snapshotIdentity === undefined ||
          attempt >= SNAPSHOT_READ_ATTEMPTS
        )
          throw error;
        if (attempt === 1) {
          const deadline = AbortSignal.timeout(SNAPSHOT_RETRY_BUDGET_MS);
          readSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
        }
        const delayMs =
          SNAPSHOT_RETRY_DELAYS_MS[Math.min(attempt - 1, SNAPSHOT_RETRY_DELAYS_MS.length - 1)];
        await new Promise<void>((resolve, reject) => {
          readSignal?.throwIfAborted();
          const onAbort = () => {
            clearTimeout(timer);
            reject(readSignal?.reason);
          };
          const timer = setTimeout(() => {
            readSignal?.removeEventListener("abort", onAbort);
            resolve();
          }, delayMs);
          readSignal?.addEventListener("abort", onAbort, { once: true });
        });
      }
    }
  }

  private async ensureDiscovered(
    reader?: LotusV2CoinReader,
    refreshSnapshot = false,
    signal?: AbortSignal
  ): Promise<void> {
    while (
      !this.discovered ||
      (refreshSnapshot && reader?.snapshotIdentity !== this.discoveredSnapshot)
    ) {
      signal?.throwIfAborted();
      const current = this.discoveryInFlight;
      if (current) {
        let abort: (() => void) | undefined;
        const wait = signal
          ? Promise.race([
              current.result,
              new Promise<never>((_, reject) => {
                abort = () => reject(signal.reason);
                signal.addEventListener("abort", abort, { once: true });
              }),
            ])
          : current.result;
        try {
          await wait;
        } catch (error) {
          signal?.throwIfAborted();
          if (!current.signal?.aborted) throw error;
        } finally {
          if (abort) signal?.removeEventListener("abort", abort);
        }
        continue;
      }
      const result = this.discover(reader, signal);
      this.discoveryInFlight = { result, signal };
      try {
        await result;
      } finally {
        this.discoveryInFlight = undefined;
      }
      return;
    }
  }

  private async discover(reader?: LotusV2CoinReader, signal?: AbortSignal): Promise<void> {
    const snapshot = reader ?? (await this.coinReader(signal));
    const width = snapshot.snapshotIdentity === undefined ? 1 : DISCOVERY_BATCH_SIZE;
    const next = async (chain: 0 | 1, from: number) => {
      let used = from - 1;
      for (let index = from; index <= used + ADDRESS_GAP; ) {
        signal?.throwIfAborted();
        const count = Math.min(width, used + ADDRESS_GAP + 1 - index);
        const results = await Promise.allSettled(
          Array.from({ length: count }, async (_, offset) =>
            snapshot.hasHistory(this.rootAt(chain, index + offset))
          )
        );
        for (const [offset, result] of results.entries()) {
          if (result.status === "rejected") throw result.reason;
          if (result.value) used = index + offset;
        }
        index += count;
      }
      return used + 1;
    };
    const receiveIndex = await next(0, this.state.receiveIndex);
    const changeIndex = await next(1, this.state.changeIndex);
    await this.exclusive(async () => {
      signal?.throwIfAborted();
      if (receiveIndex > this.state.receiveIndex || changeIndex > this.state.changeIndex)
        this.persist({
          ...this.state,
          receiveIndex: Math.max(receiveIndex, this.state.receiveIndex),
          changeIndex: Math.max(changeIndex, this.state.changeIndex),
        });
    });
    this.discovered = true;
    this.discoveredSnapshot = snapshot.snapshotIdentity;
  }

  /** Rebuild the coin list; reads unlocked, applied in one short locked step. */
  private async sync(snapshot?: LotusV2CoinReader, signal?: AbortSignal): Promise<void> {
    const reader = snapshot ?? (await this.coinReader(signal));
    await this.ensureDiscovered(reader, reader.snapshotIdentity !== undefined, signal);
    const tip = await reader.tipHeight();
    const coins: LotusV2Coin[] = [];
    let receiveIndex = this.state.receiveIndex;
    const changeIndex = this.state.changeIndex;
    const read = async (chain: 0 | 1, index: number) => {
      signal?.throwIfAborted();
      const found = await reader.listUnspent(this.rootAt(chain, index));
      if (found.length === 0) return false;
      const secret = this.secretAt(chain, index);
      for (const coin of found) {
        if (coin.coinbase && tip + 1 - coin.height < LOTUS_V2_COINBASE_MATURITY) continue;
        coins.push({
          txid: coin.txid,
          outIdx: coin.outIdx,
          value: coin.value,
          origin: chain === 0 ? "receive" : "change",
          state: "unspent",
          secret,
        });
      }
      return true;
    };
    // The address on show is `receiveIndex`; once it is paid, show the next one.
    for (let index = 0; index <= receiveIndex; index++)
      if ((await read(0, index)) && index === receiveIndex) receiveIndex += 1;
    for (let index = 0; index < changeIndex; index++) await read(1, index);
    await this.recoverPaymentCodeOutputs(reader, tip);
    const seenOutpoints = new Set(coins.map(outpointKey));
    for (const recoveredCoin of this.recoveredPaymentCodeCoins) {
      const key = outpointKey(recoveredCoin);
      if (seenOutpoints.has(key)) continue;
      seenOutpoints.add(key);
      coins.push(recoveredCoin);
    }
    await this.exclusive(async () => {
      signal?.throwIfAborted();
      if (receiveIndex > this.state.receiveIndex)
        this.persist({ ...this.state, receiveIndex });
      this.coinList = coins;
      this.markClaims();
    });
  }
}

export const LotusWallet = LotusV2Wallet;
