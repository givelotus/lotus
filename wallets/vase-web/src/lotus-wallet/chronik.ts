/**
 * What the Lotus wallet reads from a Lotus node's Chronik, and the one implementation of it.
 *
 * - Unspent coins, address history, block checkpoints, and transaction confirmations come from
 *   `@givelotus/chronik-client` over unified bare-root Chronik routes (`application/x-protobuf`).
 * - Payment-code discovery uses the same Chronik base + fetcher via `paymentCodeApi`
 *   (`/status` and `/branches/outputs` with `include_burn: true`).
 * - Mempool/block tx state and broadcasting use `@givelotus/chronik-client` (`GET /tx/:id`, `POST /broadcast-tx`).
 */
import {
  ChronikBroadcastRefusedError,
  ChronikClient,
  ChronikHttpError,
  ChronikStaleSnapshotError,
  coreHashHex,
  fromHex,
  type ChronikCoreHashOrder,
  type LotusCoverage,
  type LotusOutputRecord,
  type LotusSnapshot,
  type LotusStatusResponse,
} from "@givelotus/chronik-client";
import {
  assertChronikBroadcastTxid,
  coinRenewalStatusFromStatus,
  feeRateFromStatus,
  LotusBroadcastRefused,
  LotusSnapshotExpired,
  type LotusCoinReader as BaseLotusCoinReader,
  type LotusCoinRenewalStatus,
  type LotusFeeRate,
  type LotusIndexedCoin as BaseLotusIndexedCoin,
  type LotusWalletSnapshot,
} from "@givelotus/lotus-wallet";
import { bytesToHex } from "@noble/hashes/utils";
import {
  decodeLotusTransaction,
  LOTUS_MAX_MONEY,
  spendableLotusBranchItems,
  type LotusChainDescriptor,
  type LotusCoinStatus,
} from "@givelotus/nakamoto/lotus";
import { readAgain } from "../read-again.js";

export type { LotusCoinStatus };
export type LotusPendingStatus = Exclude<LotusCoinStatus, "confirmed">;

interface LotusUnconfirmedSpend {
  readonly txid: string;
  readonly txStatus: LotusPendingStatus;
}

export interface LotusIndexedCoin extends BaseLotusIndexedCoin {
  /** Present (64 lowercase hex) for spendable native LRC-20 token UTXOs (`flags & 1 != 0`). */
  readonly tokenId?: string;
  /** Present (64 lowercase hex) when a token UTXO follows the token-output rule `[R, owner]` / `[[0, 1]]`. */
  readonly transferRulesRoot?: string;
  /** Present (64 lowercase hex) when an ordinary wallet coin carries a state root (`flags & 4 != 0`). */
  readonly stateRoot?: string;
  readonly txStatus?: "confirmed";
  readonly unconfirmedSpend?: LotusUnconfirmedSpend;
}

export interface LotusPendingCoin {
  readonly txid: string;
  readonly outIdx: number;
  readonly value: bigint;
  readonly tokenId?: string;
  readonly transferRulesRoot?: string;
  readonly stateRoot?: string;
  readonly txStatus: LotusPendingStatus;
  readonly unconfirmedSpend?: LotusUnconfirmedSpend;
}

export type LotusBranchCoin = LotusIndexedCoin | LotusPendingCoin;

export {
  LotusBroadcastRefused,
  LotusSnapshotExpired,
  type LotusFeeRate,
};

export interface LotusCoinReader extends BaseLotusCoinReader {
  listUnspent(root: string): Promise<readonly LotusIndexedCoin[]>;
  listOutputs(root: string): Promise<readonly LotusIndexedCoin[]>;
  listAvailable?(root: string): Promise<readonly LotusBranchCoin[]>;
  listObservedOutputs?(root: string): Promise<readonly LotusBranchCoin[]>;
  listUnspentMany?(roots: readonly string[]): Promise<ReadonlyMap<string, readonly LotusIndexedCoin[]>>;
  listOutputsMany?(roots: readonly string[]): Promise<ReadonlyMap<string, readonly LotusIndexedCoin[]>>;
  listAvailableMany?(roots: readonly string[]): Promise<ReadonlyMap<string, readonly LotusBranchCoin[]>>;
  listObservedOutputsMany?(roots: readonly string[]): Promise<ReadonlyMap<string, readonly LotusBranchCoin[]>>;
  hasHistoryMany?(roots: readonly string[]): Promise<ReadonlySet<string>>;
  transactionStatus?(txid: string): Promise<LotusCoinStatus | "unknown">;
  /** Read the current fee only if it applies to this reader's confirmed view. */
  readFeeRate?(): Promise<LotusFeeRate | undefined>;
  /** Read the renewal fee and lifespan for this reader's confirmed view. */
  readCoinRenewalStatus?(): Promise<LotusCoinRenewalStatus | undefined>;
  /** Run payment-code output queries on this confirmed view. */
  readonly paymentCodeFetch?: typeof fetch;
}

export interface LotusTxOutputSummary {
  readonly outIdx: number;
  readonly value: bigint;
  readonly branches: readonly string[];
  readonly paths: readonly (readonly number[])[];
  readonly tokenId?: string;
  readonly stateRoot?: string;
  readonly burn?: boolean;
  readonly height?: number;
  readonly spent: boolean;
}

export interface LotusAssetMetadataRecord {
  readonly name?: string;
  readonly symbol?: string;
  readonly decimals?: number;
}

export interface LotusIndexer extends LotusCoinReader {
  /** Return verified on-chain asset metadata when the node publishes it. */
  getAssetMetadata?(tokenId: string): Promise<LotusAssetMetadataRecord | undefined>;
  /**
   * The roots that the mint scripts of the token name and that every minted coin carries. `undefined`
   * when nobody has minted a coin yet.
   */
  tokenMintRules?(tokenId: string, chain: LotusChainDescriptor): Promise<readonly string[] | undefined>;
  /** The mined transactions that made coins of the token under these transfer rules, the oldest first when it can. */
  transactionsUnderRules?(tokenId: string, rulesRoot: string): AsyncIterable<Uint8Array>;
  /** Return outputs of a confirmed transaction for deterministic contract recovery. */
  listTransactionOutputs?(txid: string): Promise<readonly LotusTxOutputSummary[]>;
  /** Look up an output (confirmed or mempool) by branch root + outpoint. */
  findUnconfirmedOutput?(
    branchRoot: string,
    txid: string,
    outIdx: number
  ): Promise<LotusTxOutputSummary | undefined>;
  /** Bind independent confirmed-coin queries to the same native index view. */
  readSnapshot?(
    checkpoint: { readonly height: number; readonly hash: string },
    signal?: AbortSignal
  ): Promise<LotusWalletSnapshot & LotusCoinReader>;
  /** `confirmed` when mined, `pending` while in the mempool, `unknown` when the node lacks it. */
  transactionState(txid: string): Promise<"confirmed" | "pending" | "unknown">;
  /** Check the signed transaction ID in digest order when supplied. A refusal throws LotusBroadcastRefused. */
  broadcast(rawHex: string, expectedTxid?: string): Promise<void>;
  /** Hash of the block at `height`, in the node's display order. */
  blockHash(height: number): Promise<string>;
  /**
   * The fee rate the node asks of a transaction entering the next block, from `GET /status`.
   * `undefined` when the node publishes none; the wallet cannot price a payment then.
   */
  feeRate?(): Promise<LotusFeeRate | undefined>;
  /**
   * The fee and lifespan for planning a renewal, from one `GET /status` reply.
   * `undefined` when a complete quote is unavailable.
   */
  coinRenewalStatus?(): Promise<LotusCoinRenewalStatus | undefined>;
  /** Snapshot-pinned Lotus Chronik API used for verified payment-code recovery. */
  readonly paymentCodeApi?: {
    readonly base: string;
    readonly fetcher: typeof fetch;
    readonly rpcGenesisByteOrder?: "native" | "reverse-native";
  };
}

const ZERO_TOKEN = "00".repeat(32);
const hash = /^[0-9a-f]{64}$/;
/** Matches `MAX_NATIVE_BRANCH_ROOTS` in `scripts/branch-query.mjs`. */
const NATIVE_BRANCH_BATCH_SIZE = 64;
const NATIVE_BRANCH_BATCH_CONCURRENCY = 8;

interface NativeReadProfile {
  readonly chainId: string;
  readonly genesis: string;
  readonly indexProfile: string;
  readonly rpcOrder: "native" | "reverse-native";
}

function safeHeight(value: bigint): number {
  const num = Number(value);
  if (value < 0n || !Number.isSafeInteger(num)) {
    throw new Error("Lotus Chronik returned an out-of-range block height");
  }
  return num;
}

export function chronikLotusIndexer(params: {
  /** Chronik base URL, without a trailing slash. */
  readonly url: string;
  readonly fetch?: typeof fetch;
  /** Pin native read routes when the selected deployment provides them. */
  readonly nativeRead?: NativeReadProfile;
  /** Core route selectors may use a different text format than the RPC checkpoint. */
  readonly coreHashOrder?: ChronikCoreHashOrder;
}): LotusIndexer {
  const base = params.url.replace(/\/+$/, "");
  const doFetch = params.fetch ?? fetch;
  const coreHashOrder = params.coreHashOrder ?? params.nativeRead?.rpcOrder;
  const chronik = new ChronikClient({
    baseUrl: base,
    fetch: doFetch,
    ...(coreHashOrder && { coreHashOrder }),
  });
  const profile = params.nativeRead && { ...params.nativeRead };

  const bound = (view?: { chainId: string; genesis: string; profileId: string }) =>
    !profile ||
    (view?.chainId === profile.chainId &&
      view?.genesis === profile.genesis &&
      view?.profileId === profile.indexProfile);

  type ObservedTip = {
    readonly height: bigint;
    readonly tip: string;
    readonly serviceEpoch: string;
    readonly generation: bigint;
  };
  let lastObservedTip: ObservedTip | null = null;
  const confirmedNativeTxs = new Map<
    string,
    { readonly height: bigint; readonly blockId: string; readonly serviceEpoch: string }
  >();
  const confirmedTxStatuses = new Map<string, { readonly height?: number }>();
  const blockHashCache = new Map<number, string>();
  const blockTimestamps = new Map<number, number>();
  const inFlightBlockHash = new Map<number, Promise<string>>();
  const inFlightBlockTimestamp = new Map<number, Promise<number | undefined>>();
  const inFlightTxStatus = new Map<string, Promise<LotusCoinStatus | "unknown">>();
  const inFlightNativeConfirmed = new Map<string, Promise<boolean>>();
  let txOutputsSnapshot: { token: string; at: number } | null = null;

  const invalidateOnReorg = () => {
    confirmedNativeTxs.clear();
    confirmedTxStatuses.clear();
    blockHashCache.clear();
    blockTimestamps.clear();
    txOutputsSnapshot = null;
  };

  const observeTipState = (next: ObservedTip) => {
    if (lastObservedTip) {
      const epochChanged = next.serviceEpoch !== lastObservedTip.serviceEpoch;
      const rolledBack =
        next.height < lastObservedTip.height || next.generation < lastObservedTip.generation;
      const sameHeightFork =
        next.height === lastObservedTip.height && next.tip !== lastObservedTip.tip;
      const tipChanged = next.tip !== lastObservedTip.tip || next.height !== lastObservedTip.height;
      if (epochChanged || rolledBack || sameHeightFork) {
        invalidateOnReorg();
      } else if (tipChanged) {
        // Tip advanced: clear block-by-height hash cache and confirmed-tx caches so a deep
        // reorg onto a longer fork can never leave a transaction falsely cached as confirmed.
        blockHashCache.clear();
        confirmedNativeTxs.clear();
        confirmedTxStatuses.clear();
        const safeFloor = lastObservedTip.height > 10n ? lastObservedTip.height - 10n : 0n;
        const safeFloorNum = Number(safeFloor);
        for (const height of blockTimestamps.keys()) {
          if (height >= safeFloorNum) blockTimestamps.delete(height);
        }
      }
    }
    if (
      !lastObservedTip ||
      next.serviceEpoch !== lastObservedTip.serviceEpoch ||
      next.height >= lastObservedTip.height ||
      next.generation !== lastObservedTip.generation
    ) {
      lastObservedTip = next;
    }
  };

  const observeView = (view: LotusSnapshot) => {
    observeTipState({
      height: view.height,
      tip: view.tip,
      serviceEpoch: view.serviceEpoch,
      generation: view.generation,
    });
  };

  const withSignal = <T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> => {
    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(signal.reason);
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      promise.then(
        (value) => {
          signal.removeEventListener("abort", onAbort);
          resolve(value);
        },
        (error) => {
          signal.removeEventListener("abort", onAbort);
          reject(error);
        }
      );
    });
  };

  const readyTip = (status: LotusStatusResponse) => {
    const anchor = status.indexedAnchor;
    const tip = status.authoritativeAnchor;
    if (
      status.ready !== true || !bound(status.binding) || !anchor || !hash.test(anchor.blockId) ||
      !tip || tip.height !== anchor.height || tip.blockId !== anchor.blockId
    ) return undefined;
    if (status.serviceEpoch) {
      observeTipState({
        height: anchor.height,
        tip: anchor.blockId,
        serviceEpoch: status.serviceEpoch,
        generation: status.generation ?? 0n,
      });
    }
    return anchor;
  };

  const quotedRate = (status: LotusStatusResponse) =>
    !profile || readyTip(status) ? feeRateFromStatus(status) : undefined;

  const validateObservation = (
    view?: LotusSnapshot,
    coverage?: LotusCoverage
  ): LotusSnapshot => {
    if (
      !view ||
      !bound(view) ||
      !hash.test(view.tip) ||
      view.height < 0n ||
      !Number.isSafeInteger(Number(view.height)) ||
      !view.serviceEpoch ||
      view.generation < 0n ||
      coverage?.complete !== true ||
      coverage.scope !== "canonical_confirmed" ||
      coverage.fromHeight !== 0n ||
      coverage.throughHeight !== view.height
    ) {
      throw new Error("Lotus Chronik returned an unbound native snapshot");
    }
    observeView(view);
    return view;
  };

  const assertSameView = (actual: LotusSnapshot, expected: LotusSnapshot) => {
    if (
      actual.tip !== expected.tip ||
      actual.height !== expected.height ||
      actual.serviceEpoch !== expected.serviceEpoch ||
      actual.generation !== expected.generation
    ) {
      throw new Error("Lotus Chronik changed the pinned wallet snapshot");
    }
  };

  const retryableSnapshot = (error: unknown) =>
    error instanceof ChronikStaleSnapshotError ||
    (error instanceof ChronikHttpError && error.status === 503 && error.code === "index_unavailable");

  const rethrowSnapshot = (error: unknown): never => {
    if (retryableSnapshot(error)) throw new LotusSnapshotExpired();
    throw error;
  };

  // Reading a token with thousands of coins takes longer than the time to the next block, and strangers
  // can make those coins. So a new block starts such a reading again instead of failing it.
  const MAX_BLOCKS_WHILE_READING = 100;
  async function* pagesAcrossBlocks<T>(read: () => AsyncIterable<T>): AsyncGenerator<T> {
    for (let blocks = 0; ; blocks++) {
      try {
        yield* read();
        return;
      } catch (error) {
        if (!retryableSnapshot(error) && !(error instanceof LotusSnapshotExpired)) throw error;
        if (blocks >= MAX_BLOCKS_WHILE_READING) throw error;
      }
    }
  }
  const acrossBlocks = async <T>(read: () => Promise<T>): Promise<T> => {
    for await (const result of pagesAcrossBlocks(async function* () { yield await read(); })) return result;
    throw new LotusSnapshotExpired();
  };

  const rawTransaction = async (txid: string) =>
    fromHex((await chronik.rawTx(chronik.coreHashFromDigest(txid))).rawTx);
  // By token and transaction. A transaction never changes, so it is read once.
  const rulesNamedByMint = new Map<string, readonly { root: string; besideOwner: boolean }[] | "burned">();

  type Snapshot = { view: LotusSnapshot; token: string; signal?: AbortSignal };

  // Every page, however many: anyone can send coins to an address, also of value 0, so a limit here
  // would let a stranger stop its owner. A server that repeats a cursor is refused.
  const nativePages = async function* (
    kind: "utxos" | "outputs",
    roots: readonly string[],
    pageSize: number,
    snapshot?: Snapshot
  ) {
    const cursors = new Set<string>();
    let cursor: string | undefined;
    let { view, token } = snapshot ?? {};
    for (;;) {
      const query = { anyBranch: [...roots], pageSize, ...(cursor ? { cursor } : {}) };
      const opts = { snapshotToken: token, signal: snapshot?.signal };
      const response = await (kind === "utxos"
        ? chronik.branchUtxos(query, opts)
        : chronik.branchOutputs(query, opts)
      ).catch(rethrowSnapshot);
      const observedToken = response.snapshotToken;
      if (
        typeof observedToken !== "string" ||
        !observedToken ||
        observedToken.length > 2048 ||
        (token && observedToken !== token)
      ) {
        throw new Error("Lotus Chronik returned an unbound native snapshot");
      }
      const observedView = validateObservation(response.snapshot, response.coverage);
      if (view) assertSameView(observedView, view);
      view ??= observedView;
      token ??= observedToken;
      const next = response.nextCursor;
      const unconfirmedItems = response.unconfirmedItems ?? [];
      if (
        !Array.isArray(response.items) ||
        !Array.isArray(unconfirmedItems) ||
        (cursor && unconfirmedItems.length > 0) ||
        (response.exhausted === true
          ? next !== ""
          : response.exhausted !== false ||
            !next ||
            next.length > 2048 ||
            cursors.has(next))
      ) {
        throw new Error("Lotus Chronik returned an invalid wallet page");
      }
      yield { view: observedView, items: response.items, unconfirmedItems };
      if (!next) return;
      cursors.add(next);
      cursor = next;
    }
  };

  const parseCoin = (
    record: LotusOutputRecord,
    rootSet: ReadonlySet<string>,
    unspentOnly: boolean,
    viewHeight: bigint,
    outpoints: Set<string>,
    pending: boolean
  ): { readonly root: string; readonly coin: LotusBranchCoin } | null => {
    const hasState = (record.flags & 4) !== 0;
    const stateValid = hasState
      ? record.hasState === true &&
        typeof record.stateRoot === "string" &&
        hash.test(record.stateRoot) &&
        record.stateRoot !== ZERO_TOKEN
      : record.hasState === false;
    const isNativeXpi =
      (record.flags === 0 || record.flags === 4) &&
      record.tokenId === ZERO_TOKEN &&
      record.hasToken === false;
    const isNativeToken =
      (record.flags === 1 || record.flags === 5) &&
      record.hasToken === true &&
      record.tokenId !== ZERO_TOKEN &&
      hash.test(record.tokenId);
    // The owner's branch comes last: `[owner]`, or `[rules, owner]` for a ruled token.
    const matchedRoot = record.branches[record.branches.length - 1];
    const isSingleKeyhash =
      record.branches.length === 1 &&
      rootSet.has(matchedRoot) &&
      record.paths.length === 1 &&
      record.paths[0].length === 1 &&
      record.paths[0][0] === 0;
    const isRuledToken =
      isNativeToken &&
      record.branches.length === 2 &&
      hash.test(record.branches[0]) &&
      record.branches[0] !== matchedRoot &&
      rootSet.has(matchedRoot) &&
      record.paths.length === 1 &&
      record.paths[0].length === 2 &&
      record.paths[0][0] === 0 &&
      record.paths[0][1] === 1;
    if (
      (unspentOnly && record.spend !== undefined) ||
      (!isNativeXpi && !isNativeToken) ||
      !stateValid ||
      record.isBurn !== false ||
      (!isSingleKeyhash && !isRuledToken)
    ) {
      return null;
    }
    const key = `${record.txid}:${record.outIdx}`;
    if (
      !hash.test(record.txid) ||
      !Number.isInteger(record.outIdx) ||
      record.outIdx < 0 ||
      record.outIdx > 0xffff_ffff ||
      record.value < 0n ||
      record.value > LOTUS_MAX_MONEY ||
      outpoints.has(key)
    ) {
      throw new Error("Lotus Chronik returned an invalid or duplicate wallet output");
    }
    outpoints.add(key);
    const unconfirmedSpend = record.unconfirmedSpend;
    if (
      unconfirmedSpend &&
      (!hash.test(unconfirmedSpend.txid) ||
        (unconfirmedSpend.txStatus !== "unconfirmed" && unconfirmedSpend.txStatus !== "frozen") ||
        record.spend !== undefined)
    ) {
      throw new Error("Lotus Chronik returned an invalid pending wallet spend");
    }
    const coin = {
      txid: record.txid,
      outIdx: record.outIdx,
      value: record.value,
      ...(isNativeToken ? { tokenId: record.tokenId } : {}),
      ...(isRuledToken ? { transferRulesRoot: record.branches[0] } : {}),
      ...(hasState && record.stateRoot ? { stateRoot: record.stateRoot } : {}),
      ...(unconfirmedSpend && { unconfirmedSpend }),
    };
    const creation = record.creation;
    if (pending) {
      if (
        creation || record.spend || record.expiryHeight !== undefined ||
        (record.txStatus !== "unconfirmed" && record.txStatus !== "frozen")
      ) {
        throw new Error("Lotus Chronik returned an invalid pending wallet output");
      }
      return { root: matchedRoot, coin: { ...coin, txStatus: record.txStatus } };
    }
    if (
      !creation || creation.height < 0n || creation.height > viewHeight ||
      !Number.isInteger(creation.txIndex) || creation.txIndex < 0 ||
      (record.txStatus !== undefined && record.txStatus !== "confirmed")
    ) {
      throw new Error("Lotus Chronik returned an invalid or duplicate wallet output");
    }
    let spentBy: LotusIndexedCoin["spentBy"];
    if (record.spend !== undefined) {
      const spending = record.spend.transaction;
      if (
        !spending ||
        !hash.test(spending.txid) ||
        spending.height < creation.height ||
        spending.height > viewHeight
      ) {
        throw new Error("Lotus Chronik returned an invalid wallet spend");
      }
      spentBy = {
        txid: spending.txid,
        height: safeHeight(spending.height),
        ...(record.spend.expired ? { expired: true } : {}),
      };
    }
    // The node's record of the coin says when it expires; nothing here computes it.
    const expiryHeight =
      record.expiryHeight !== undefined && record.expiryHeight <= BigInt(Number.MAX_SAFE_INTEGER)
        ? Number(record.expiryHeight)
        : undefined;
    return {
      root: matchedRoot,
      coin: {
        ...coin,
        height: safeHeight(creation.height),
        coinbase: creation.txIndex === 0,
        ...(spentBy && { spentBy }),
        ...(expiryHeight !== undefined && !spentBy ? { expiryHeight } : {}),
      },
    };
  };

  const listNativeBatch = async (
    kind: "utxos" | "outputs",
    roots: readonly string[],
    unspentOnly: boolean,
    snapshot?: Snapshot
  ) => {
    const uniqueRoots = [...new Set(roots)];
    const rootSet = new Set(uniqueRoots);
    const confirmedByRoot = new Map<string, LotusIndexedCoin[]>();
    const unconfirmedByRoot = new Map<string, LotusPendingCoin[]>();
    const confirmedOutpointsByRoot = new Map<string, Set<string>>();
    for (const root of uniqueRoots) {
      confirmedByRoot.set(root, []);
      unconfirmedByRoot.set(root, []);
      confirmedOutpointsByRoot.set(root, new Set());
    }
    if (uniqueRoots.length === 0) {
      return { confirmedByRoot, unconfirmedByRoot, confirmedOutpointsByRoot };
    }
    const confirmedOutpoints = new Set<string>();
    const pendingOutpoints = new Set<string>();
    for await (const page of nativePages(kind, uniqueRoots, 100, snapshot)) {
      for (const { record } of page.items) {
        const parsed = parseCoin(record, rootSet, unspentOnly, page.view.height, confirmedOutpoints, false);
        if (parsed && "height" in parsed.coin) {
          confirmedByRoot.get(parsed.root)!.push(parsed.coin);
          confirmedOutpointsByRoot.get(parsed.root)!.add(`${parsed.coin.txid}:${parsed.coin.outIdx}`);
        }
      }
      for (const { record } of page.unconfirmedItems) {
        const parsed = parseCoin(record, rootSet, unspentOnly, page.view.height, pendingOutpoints, true);
        if (parsed && !("height" in parsed.coin)) {
          unconfirmedByRoot.get(parsed.root)!.push(parsed.coin);
        }
      }
    }
    return { confirmedByRoot, unconfirmedByRoot, confirmedOutpointsByRoot };
  };

  const listNativeMany = async (
    kind: "utxos" | "outputs",
    roots: readonly string[],
    unspentOnly: boolean,
    snapshot?: Snapshot
  ) => {
    const uniqueRoots = [...new Set(roots)];
    const confirmedByRoot = new Map<string, LotusIndexedCoin[]>();
    const unconfirmedByRoot = new Map<string, LotusPendingCoin[]>();
    const confirmedOutpointsByRoot = new Map<string, Set<string>>();
    if (uniqueRoots.length === 0) {
      return { confirmedByRoot, unconfirmedByRoot, confirmedOutpointsByRoot };
    }
    const chunks: string[][] = [];
    for (let i = 0; i < uniqueRoots.length; i += NATIVE_BRANCH_BATCH_SIZE) {
      chunks.push(uniqueRoots.slice(i, i + NATIVE_BRANCH_BATCH_SIZE));
    }
    for (let i = 0; i < chunks.length; i += NATIVE_BRANCH_BATCH_CONCURRENCY) {
      snapshot?.signal?.throwIfAborted();
      const wave = chunks.slice(i, i + NATIVE_BRANCH_BATCH_CONCURRENCY);
      const batchResults = await Promise.all(
        wave.map((chunk) => listNativeBatch(kind, chunk, unspentOnly, snapshot))
      );
      for (const batch of batchResults) {
        for (const [root, list] of batch.confirmedByRoot) confirmedByRoot.set(root, list);
        for (const [root, list] of batch.unconfirmedByRoot) unconfirmedByRoot.set(root, list);
        for (const [root, set] of batch.confirmedOutpointsByRoot) confirmedOutpointsByRoot.set(root, set);
      }
    }
    return { confirmedByRoot, unconfirmedByRoot, confirmedOutpointsByRoot };
  };

  const listNative = async (
    kind: "utxos" | "outputs",
    root: string,
    unspentOnly: boolean,
    snapshot?: Snapshot
  ) => {
    const { confirmedByRoot, unconfirmedByRoot, confirmedOutpointsByRoot } = await listNativeBatch(
      kind,
      [root],
      unspentOnly,
      snapshot
    );
    return {
      confirmed: confirmedByRoot.get(root) ?? [],
      unconfirmed: unconfirmedByRoot.get(root) ?? [],
      confirmedOutpoints: confirmedOutpointsByRoot.get(root) ?? new Set<string>(),
    };
  };
  const parseUnixSeconds = (value: unknown): number | undefined => {
    if (typeof value === "bigint") {
      const parsed = Number(value);
      return value > 0n && Number.isSafeInteger(parsed) ? parsed : undefined;
    }
    if (typeof value === "number") {
      return Number.isSafeInteger(value) && value > 0 ? value : undefined;
    }
    if (typeof value === "string" && /^\d+$/.test(value)) {
      const parsed = Number(value);
      return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
    }
    return undefined;
  };
  const cacheBlockTimestamp = (height: number, ts: number | undefined): number | undefined => {
    if (ts === undefined) return undefined;
    if (blockTimestamps.size >= 2000) {
      const oldest = blockTimestamps.keys().next().value;
      if (oldest !== undefined) blockTimestamps.delete(oldest);
    }
    blockTimestamps.set(height, ts);
    return ts;
  };
  const readBlockTimestamp = async (
    height: number,
    snapshot?: Snapshot
  ): Promise<number | undefined> => {
    if (!Number.isSafeInteger(height) || height < 0) return undefined;
    if (blockTimestamps.has(height)) return blockTimestamps.get(height);
    const existing = inFlightBlockTimestamp.get(height);
    if (existing) return withSignal(existing, snapshot?.signal);
    const request = (async () => {
      try {
        if (profile) {
          // Display-only block timestamp lookup: do not pin to snapshotToken so a new block
          // arriving mid-history-fetch cannot abort the entire transfer history with 409 stale_snapshot.
          const response = await chronik.explorerBlockByHeight(height);
          if (
            response.snapshot &&
            bound(response.snapshot) &&
            hash.test(response.snapshot.tip) &&
            response.snapshot.serviceEpoch
          ) {
            observeView(response.snapshot);
          }
          return cacheBlockTimestamp(height, parseUnixSeconds(response.block?.summary?.time));
        }
        const block = await chronik.block(height);
        return cacheBlockTimestamp(height, parseUnixSeconds(block?.blockInfo?.timestamp));
      } catch {
        return undefined;
      } finally {
        inFlightBlockTimestamp.delete(height);
      }
    })();
    inFlightBlockTimestamp.set(height, request);
    return withSignal(request, snapshot?.signal);
  };
  const nativeCoins = (snapshot?: Snapshot): Omit<LotusCoinReader, "tipHeight"> => ({
    listUnspent: async (root) => (await listNative("utxos", root, true, snapshot)).confirmed,
    listOutputs: async (root) => (await listNative("outputs", root, false, snapshot)).confirmed,
    async listAvailable(root) {
      const { confirmed, unconfirmed } = await listNative("utxos", root, true, snapshot);
      return spendableLotusBranchItems<LotusBranchCoin>(confirmed, unconfirmed, (coin) => coin);
    },
    async listObservedOutputs(root) {
      const { confirmed, unconfirmed, confirmedOutpoints } = await listNative("outputs", root, false, snapshot);
      return [...confirmed, ...unconfirmed.filter((coin) => !confirmedOutpoints.has(`${coin.txid}:${coin.outIdx}`))];
    },
    listUnspentMany: async (roots) => (await listNativeMany("utxos", roots, true, snapshot)).confirmedByRoot,
    listOutputsMany: async (roots) => (await listNativeMany("outputs", roots, false, snapshot)).confirmedByRoot,
    async listAvailableMany(roots) {
      const { confirmedByRoot, unconfirmedByRoot } = await listNativeMany("utxos", roots, true, snapshot);
      const available = new Map<string, readonly LotusBranchCoin[]>();
      for (const [root, confirmed] of confirmedByRoot) {
        available.set(
          root,
          spendableLotusBranchItems<LotusBranchCoin>(confirmed, unconfirmedByRoot.get(root) ?? [], (coin) => coin)
        );
      }
      return available;
    },
    async listObservedOutputsMany(roots) {
      const { confirmedByRoot, unconfirmedByRoot, confirmedOutpointsByRoot } = await listNativeMany(
        "outputs",
        roots,
        false,
        snapshot
      );
      const observed = new Map<string, readonly LotusBranchCoin[]>();
      for (const [root, confirmed] of confirmedByRoot) {
        const confirmedOutpoints = confirmedOutpointsByRoot.get(root) ?? new Set<string>();
        const unconfirmed = unconfirmedByRoot.get(root) ?? [];
        observed.set(root, [
          ...confirmed,
          ...unconfirmed.filter((coin) => !confirmedOutpoints.has(`${coin.txid}:${coin.outIdx}`)),
        ]);
      }
      return observed;
    },
    async hasHistory(root) {
      for await (const page of nativePages("outputs", [root], 1, snapshot)) {
        if (page.items.length) return true;
      }
      return false;
    },
    async hasHistoryMany(roots) {
      const uniqueRoots = [...new Set(roots)];
      const used = new Set<string>();
      if (uniqueRoots.length === 0) return used;
      const chunks: string[][] = [];
      for (let i = 0; i < uniqueRoots.length; i += NATIVE_BRANCH_BATCH_SIZE) {
        chunks.push(uniqueRoots.slice(i, i + NATIVE_BRANCH_BATCH_SIZE));
      }
      for (let i = 0; i < chunks.length; i += NATIVE_BRANCH_BATCH_CONCURRENCY) {
        snapshot?.signal?.throwIfAborted();
        const wave = chunks.slice(i, i + NATIVE_BRANCH_BATCH_CONCURRENCY);
        await Promise.all(
          wave.map(async (chunk) => {
            const chunkSet = new Set(chunk);
            const foundInChunk = new Set<string>();
            for await (const page of nativePages("outputs", chunk, 100, snapshot)) {
              for (const { record } of page.items) {
                for (const branch of record.branches) {
                  if (chunkSet.has(branch)) {
                    foundInChunk.add(branch);
                    used.add(branch);
                  }
                }
              }
              if (foundInChunk.size === chunkSet.size) break;
            }
          })
        );
      }
      return used;
    },
    blockTimestamp: (height) => readBlockTimestamp(height, snapshot),
  });

  /**
   * A reading for a caller without a snapshot, as the payment links are. Nobody starts it again when a
   * block ends its view, so it does that itself. With a snapshot its owner has to: all readings of one
   * snapshot belong together.
   */
  const acrossViews = <A, T>(read: (arg: A) => Promise<T>) => async (arg: A): Promise<T> => {
    const mayReadAgain = readAgain(4);
    for (;;) {
      try {
        return await read(arg);
      } catch (error) {
        if (!(error instanceof LotusSnapshotExpired) && !retryableSnapshot(error)) throw error;
        if (!mayReadAgain(lastObservedTip?.tip)) throw error;
      }
    }
  };
  const nativeCoinsAcrossBlocks = () =>
    Object.fromEntries(
      Object.entries(nativeCoins()).map(([name, read]) => [name, acrossViews(read as (arg: unknown) => Promise<unknown>)])
    ) as unknown as ReturnType<typeof nativeCoins>;

  type NativeBlockResult = {
    view: LotusSnapshot;
    token: string;
    summary: NonNullable<NonNullable<Awaited<ReturnType<typeof chronik.explorerBlockByHeight>>["block"]>["summary"]>;
  };
  const inFlightNativeBlock = new Map<number, Promise<NativeBlockResult>>();

  const rpcBlockHash = (id: string) => coreHashHex(fromHex(id), profile?.rpcOrder ?? coreHashOrder ?? "reverse-native");

  const nativeBlock = async (height: number, signal?: AbortSignal): Promise<NativeBlockResult> => {
    const existing = inFlightNativeBlock.get(height);
    if (existing) return withSignal(existing, signal);
    const request = (async (): Promise<NativeBlockResult> => {
      try {
        const response = await chronik.explorerBlockByHeight(height).catch(rethrowSnapshot);
        if (
          typeof response.snapshotToken !== "string" ||
          !response.snapshotToken ||
          response.snapshotToken.length > 2048
        ) {
          throw new Error("Lotus Chronik returned an unbound native snapshot");
        }
        const view = validateObservation(response.snapshot, response.coverage);
        const summary = response.block?.summary;
        const expectedHeight = BigInt(height);
        if (
          !summary ||
          summary.height !== expectedHeight ||
          !hash.test(summary.blockId) ||
          summary.status !== "confirmed" ||
          view.height < expectedHeight ||
          (view.height === expectedHeight && view.tip !== summary.blockId)
        ) {
          throw new Error("Lotus Chronik returned the wrong checkpoint block");
        }
        cacheBlockTimestamp(height, parseUnixSeconds(summary.time));
        blockHashCache.set(height, rpcBlockHash(summary.blockId));
        return { view, token: response.snapshotToken, summary };
      } finally {
        inFlightNativeBlock.delete(height);
      }
    })();
    inFlightNativeBlock.set(height, request);
    return withSignal(request, signal);
  };

  const transactionStatus = async (txid: string): Promise<LotusCoinStatus | "unknown"> => {
    if (confirmedTxStatuses.has(txid)) return "confirmed";
    const existing = inFlightTxStatus.get(txid);
    if (existing) return existing;
    const request = (async (): Promise<LotusCoinStatus | "unknown"> => {
      try {
        const tx = await chronik.tx(chronik.coreHashFromDigest(txid));
        if (tx.txStatus === "confirmed" && (tx.block === undefined || tx.block.height > 0)) {
          confirmedTxStatuses.set(txid, { height: tx.block?.height });
        }
        return tx.txStatus;
      } catch (error) {
        if (error instanceof ChronikHttpError && error.status === 404) return "unknown";
        if (error instanceof Error && /: 404: /.test(error.message)) return "unknown";
        throw error;
      } finally {
        inFlightTxStatus.delete(txid);
      }
    })();
    inFlightTxStatus.set(txid, request);
    return request;
  };

  const transactionState = async (txid: string) => {
    const status = await transactionStatus(txid);
    return status === "unconfirmed" || status === "frozen" ? "pending" : status;
  };

  const nativeConfirmed = async (txid: string, snapshot: Snapshot): Promise<boolean> => {
    if (!hash.test(txid)) throw new Error("Invalid Lotus transaction ID");
    observeView(snapshot.view);
    const cached = confirmedNativeTxs.get(txid);
    if (
      cached &&
      cached.serviceEpoch === snapshot.view.serviceEpoch &&
      cached.height > 0n &&
      cached.height <= snapshot.view.height
    ) {
      return true;
    }
    const inflightKey = `${snapshot.token}:${txid}`;
    const existing = inFlightNativeConfirmed.get(inflightKey);
    if (existing) return withSignal(existing, snapshot.signal);
    const request = (async (): Promise<boolean> => {
      try {
        const response = await chronik.explorerTxById(txid, {
          snapshotToken: snapshot.token,
        });
        if (response.snapshotToken !== snapshot.token) {
          throw new Error("Lotus Chronik returned an unbound native snapshot");
        }
        const view = validateObservation(response.snapshot, response.coverage);
        assertSameView(view, snapshot.view);
        const summary = response.tx?.summary;
        const location = summary?.location;
        if (
          !summary ||
          summary.txid !== txid ||
          summary.status !== "confirmed" ||
          !location ||
          !hash.test(location.blockId) ||
          location.height < 0n ||
          location.height > view.height ||
          !Number.isInteger(location.txIndex) ||
          location.txIndex < 0
        ) {
          throw new Error("Lotus Chronik returned an invalid transaction confirmation");
        }
        if (location.height > 0n) {
          confirmedNativeTxs.set(txid, {
            height: location.height,
            blockId: location.blockId,
            serviceEpoch: view.serviceEpoch,
          });
        }
        return true;
      } catch (error) {
        if (retryableSnapshot(error)) {
          throw new LotusSnapshotExpired();
        }
        if (error instanceof ChronikHttpError && error.status === 404) {
          if (error.code !== "not_in_covered_chain") {
            throw new Error("Lotus Chronik confirmation route unavailable", { cause: error });
          }
          const details = error.details as
            | { snapshot?: LotusSnapshot; coverage?: LotusCoverage }
            | undefined;
          assertSameView(validateObservation(details?.snapshot, details?.coverage), snapshot.view);
          confirmedTxStatuses.delete(txid);
          return false;
        }
        throw error;
      } finally {
        inFlightNativeConfirmed.delete(inflightKey);
      }
    })();
    inFlightNativeConfirmed.set(inflightKey, request);
    return withSignal(request, snapshot.signal);
  };

  const paymentCodeFetcher = (snapshot?: Snapshot): typeof doFetch => async (input, init) => {
    const [path, query] = String(input).split("?", 2);
    const signal = snapshot?.signal ?? init?.signal ?? undefined;
    if (path === `${base}/status` && (!init?.method || init.method === "GET")) {
      if (snapshot) {
        return Response.json({
          ready: true,
          capabilities: { branches: true, outputs: true },
          binding: {
            chain_id: snapshot.view.chainId,
            genesis: snapshot.view.genesis,
            profile_id: snapshot.view.profileId,
          },
        });
      }
      const status = await chronik.status({ signal }).catch(rethrowSnapshot);
      return Response.json({
        ready: status.ready,
        capabilities: status.capabilities,
        binding: status.binding && {
          chain_id: status.binding.chainId,
          genesis: status.binding.genesis,
          profile_id: status.binding.profileId,
        },
      });
    }
    if (
      path === `${base}/branches/outputs` &&
      init?.method === "POST" &&
      typeof init.body === "string"
    ) {
      const request = JSON.parse(init.body) as {
        any_branch: string[];
        page_size: number;
        include_burn: boolean;
        cursor?: string;
      };
      const requestedToken = new URLSearchParams(query).get("snapshot_token") ?? undefined;
      if (snapshot && requestedToken !== undefined && requestedToken !== snapshot.token) {
        throw new LotusSnapshotExpired();
      }
      const page = await chronik.branchOutputs(
        {
          anyBranch: request.any_branch.map((root) => Uint8Array.from(atob(root), (c) => c.charCodeAt(0))),
          pageSize: request.page_size,
          includeBurn: request.include_burn,
          cursor: request.cursor,
        },
        {
          snapshotToken: snapshot?.token ?? requestedToken,
          signal,
        }
      ).catch(rethrowSnapshot);
      const view = validateObservation(page.snapshot, page.coverage);
      if (snapshot) {
        if (page.snapshotToken !== snapshot.token) throw new LotusSnapshotExpired();
        assertSameView(view, snapshot.view);
      }
      const recoveryRecord = ({ record }: (typeof page.items)[number]) => ({
        record: {
          txid: record.txid,
          out_idx: record.outIdx,
          flags: record.flags,
          value: record.value.toString(),
          has_token: record.hasToken,
          token_id: record.tokenId,
          is_burn: record.isBurn,
          has_state: record.hasState,
          branches: record.branches,
          paths: record.paths,
          creation: record.creation && {
            height: record.creation.height.toString(),
            tx_index: record.creation.txIndex,
          },
          spend: record.spend ? { expired: record.spend.expired } : null,
          expiry_height: record.expiryHeight?.toString(),
          tx_status: record.txStatus,
          unconfirmed_spend: record.unconfirmedSpend && {
            txid: record.unconfirmedSpend.txid,
            input_index: record.unconfirmedSpend.inputIndex,
            tx_status: record.unconfirmedSpend.txStatus,
          },
        },
      });
      return Response.json({
        snapshot_token: page.snapshotToken,
        next_cursor: page.nextCursor,
        exhausted: page.exhausted,
        items: page.items.map(recoveryRecord),
        unconfirmed_items: (page.unconfirmedItems ?? []).map(recoveryRecord),
      });
    }
    const response = await doFetch(input, signal ? { ...init, signal } : init);
    if (response.status === 409 || response.status === 503) {
      const body = (await response.clone().json().catch(() => undefined)) as
        | { error?: { code?: unknown }; code?: unknown }
        | undefined;
      const code = body?.error?.code ?? body?.code;
      if ((response.status === 409 && code === "stale_snapshot") ||
          (response.status === 503 && code === "index_unavailable")) {
        throw new LotusSnapshotExpired("Lotus Chronik snapshot expired");
      }
    }
    return response;
  };

  return {
    paymentCodeApi: { base, fetcher: paymentCodeFetcher(), rpcGenesisByteOrder: "native" },
    ...nativeCoinsAcrossBlocks(),
    ...(profile && {
      async readSnapshot(checkpoint, signal): Promise<LotusWalletSnapshot & LotusCoinReader> {
        const block = await nativeBlock(checkpoint.height, signal);
        const blockHash = rpcBlockHash(block.summary.blockId);
        if (blockHash !== checkpoint.hash) {
          throw new Error(
            `The Lotus node is not on the checkpoint chain (block ${checkpoint.height} is ${blockHash})`
          );
        }
        const snapshot: Snapshot = { view: block.view, token: block.token, signal };
        const readStatus = async () => {
          const status = await chronik.status({ signal }).catch(rethrowSnapshot);
          const tip = readyTip(status);
          if (!tip) return undefined;
          if (
            tip.blockId !== snapshot.view.tip || tip.height !== snapshot.view.height ||
            status.serviceEpoch !== snapshot.view.serviceEpoch || status.generation !== snapshot.view.generation
          ) {
            throw new LotusSnapshotExpired();
          }
          return status;
        };
        const snapshotTransactionStatus = async (txid: string) => {
          if (await nativeConfirmed(txid, snapshot)) return "confirmed";
          const status = await transactionStatus(txid);
          // Only the bound native view can confirm a transaction.
          if (await nativeConfirmed(txid, snapshot)) return "confirmed";
          if (status === "confirmed") {
            throw new Error("Lotus Chronik disagreed about the transaction confirmation");
          }
          return status;
        };
        return {
          ...nativeCoins(snapshot),
          snapshotIdentity: snapshot.token,
          paymentCodeFetch: paymentCodeFetcher(snapshot),
          tipHeight: async () => safeHeight(snapshot.view.height),
          async readFeeRate() {
            const status = await readStatus();
            return status && feeRateFromStatus(status);
          },
          async readCoinRenewalStatus() {
            const status = await readStatus();
            return status && coinRenewalStatusFromStatus(status);
          },
          async transactionState(txid) {
            const status = await snapshotTransactionStatus(txid);
            return status === "unconfirmed" || status === "frozen" ? "pending" : status;
          },
          transactionStatus: snapshotTransactionStatus,
        };
      },
    }),
    transactionState,
    transactionStatus,
    async getAssetMetadata(tokenId) {
      if (!hash.test(tokenId)) return undefined;
      try {
        const response = await chronik.explorerAsset(tokenId);
        const meta = response.asset?.metadata;
        if (!meta || !meta.availability || meta.availability === "unknown") {
          return undefined;
        }
        return {
          ...(typeof meta.name === "string" && meta.name.trim() ? { name: meta.name.trim() } : {}),
          ...(typeof meta.symbol === "string" && meta.symbol.trim()
            ? { symbol: meta.symbol.trim() }
            : {}),
          ...(typeof meta.decimals === "number" &&
          Number.isInteger(meta.decimals) &&
          meta.decimals >= 0 &&
          meta.decimals <= 18
            ? { decimals: meta.decimals }
            : {}),
        };
      } catch {
        return undefined;
      }
    },
    async tokenMintRules(tokenId, chain) {
      if (!hash.test(tokenId)) return [];
      // The minter may put any branch on the coins. Only one that the mint script names can be a rule.
      const namedByMint = async (txid: string) => {
        const known = rulesNamedByMint.get(`${tokenId}:${txid}`);
        if (known) return known;
        const { inputs, outputs } = decodeLotusTransaction(chain, await rawTransaction(txid));
        const scripts = inputs.flatMap((input) =>
          input.kind === "mint" && bytesToHex(input.tokenId) === tokenId ? [bytesToHex(input.witness.script)] : []
        );
        const coins = outputs.filter((o) => o.tokenId && bytesToHex(o.tokenId) === tokenId && o.value > 0n && !o.burn);
        const paths = coins.flatMap((o) => o.paths.map((path) => path.map((i) => bytesToHex(o.branches[i]))));
        // A mint that burned all its coins says nothing.
        const named = coins.length === 0 ? "burned" : coins[0].branches
          .map((root) => bytesToHex(root))
          .filter((root) => scripts.some((script) => script.includes(root)) && paths.every((path) => path.includes(root)))
          .map((root) => ({ root, besideOwner: paths.some((path) => path.length > 1 && path.includes(root)) }));
        rulesNamedByMint.set(`${tokenId}:${txid}`, named);
        return named;
      };
      // A script can also name a branch for some coins only, as for the team's vesting. One mint without it
      // shows that. So every mint counts, not only the first. Some mints let anybody put a coin under the
      // rules alone. Such a coin is under them too, but the rules must stand beside an owner somewhere.
      const readMints = async () => {
        let rules: string[] | undefined;
        const besideOwner = new Set<string>();
        let page: Awaited<ReturnType<typeof chronik.explorerAssetEvents>> | undefined;
        do {
          page = await chronik.explorerAssetEvents(tokenId, {
            pageSize: 100,
            ...(page?.nextCursor ? { snapshotToken: page.snapshotToken, cursor: page.nextCursor } : {}),
          });
          const mints = page.items.flatMap(({ hasMintInput, mintedUnits, location }) =>
            hasMintInput && mintedUnits !== "0" && location ? [location.txid] : []
          );
          for (let i = 0; i < mints.length; i += 10) {
            for (const named of await Promise.all(mints.slice(i, i + 10).map(namedByMint))) {
              if (named === "burned") continue;
              for (const rule of named) if (rule.besideOwner) besideOwner.add(rule.root);
              const roots = named.map(({ root }) => root);
              rules = rules?.filter((root) => roots.includes(root)) ?? roots;
            }
            if (rules?.length === 0) return [];
          }
        } while (page.nextCursor);
        return rules?.filter((root) => besideOwner.has(root));
      };
      try {
        // A block ends the view that the pages belong to. The mints read so far are kept.
        return await acrossBlocks(readMints);
      } catch (error) {
        if (error instanceof ChronikHttpError && error.status === 404) {
          return error.code === "not_in_covered_chain" ? undefined : [];
        }
        throw error;
      }
    },
    async *transactionsUnderRules(tokenId, rulesRoot) {
      if (!hash.test(tokenId) || !hash.test(rulesRoot)) return;
      // The pages are not in the order of the chain. The oldest transaction so far goes first: rules
      // start with the oldest one, and later there can be many thousands.
      const later = new Map<string, bigint>();
      const seen = new Set<string>();
      let oldest: bigint | undefined;
      for await (const page of pagesAcrossBlocks(() => nativePages("outputs", [rulesRoot], 100))) {
        const made = page.items
          .map(({ record }): LotusOutputRecord => record)
          .filter(
            (o) =>
              o.creation && o.hasToken && o.tokenId === tokenId && o.value > 0n && !o.isBurn &&
              o.paths.every((path) => path.some((i) => o.branches[i] === rulesRoot))
          )
          .sort((a, b) => Number(a.creation!.height - b.creation!.height));
        for (const { txid, creation } of made) {
          if (seen.has(txid)) continue;
          seen.add(txid);
          if (oldest !== undefined && creation!.height > oldest) {
            later.set(txid, creation!.height);
            continue;
          }
          oldest = creation!.height;
          yield await rawTransaction(txid);
        }
      }
      for (const [txid] of [...later].sort((a, b) => Number(a[1] - b[1]))) yield await rawTransaction(txid);
    },
    listTransactionOutputs: acrossViews(async (txid: string) => {
      if (!hash.test(txid)) return [];
      const toSummary = (record: LotusOutputRecord): LotusTxOutputSummary => ({
        outIdx: record.outIdx,
        value: record.value,
        branches: record.branches,
        paths: record.paths,
        ...(record.hasToken && record.tokenId && record.tokenId !== ZERO_TOKEN
          ? { tokenId: record.tokenId }
          : {}),
        ...(record.hasState && record.stateRoot && record.stateRoot !== ZERO_TOKEN
          ? { stateRoot: record.stateRoot }
          : {}),
        ...(record.isBurn ? { burn: true } : {}),
        height: record.creation?.height !== undefined ? Number(record.creation.height) : undefined,
        spent: record.spend !== undefined || record.unconfirmedSpend !== undefined,
      });
      const fetchWithToken = async (snapshotToken: string) => {
        const items: LotusTxOutputSummary[] = [];
        let cursor: string | undefined;
        for (let page = 0; page < 4; page++) {
          const response = await chronik.explorerTxOutputs(txid, {
            snapshotToken,
            pageSize: 100,
            ...(cursor ? { cursor } : {}),
          });
          for (const record of response.items ?? []) {
            items.push(toSummary(record));
          }
          if (response.exhausted !== false || !response.nextCursor) break;
          cursor = response.nextCursor;
        }
        return items;
      };
      const now = Date.now();
      if (txOutputsSnapshot && now - txOutputsSnapshot.at < 10_000) {
        try {
          const cached = await fetchWithToken(txOutputsSnapshot.token);
          if (cached.length > 0) return cached;
        } catch {
          // Fall through and refresh snapshot token (e.g., tx confirmed after cached snapshot).
        }
        txOutputsSnapshot = null;
      }
      const { token } = await nativeBlock(1);
      txOutputsSnapshot = { token, at: Date.now() };
      try {
        return await fetchWithToken(token);
      } catch (error) {
        if (error instanceof ChronikHttpError && error.status === 404) {
          return [];
        }
        throw error;
      }
    }),
    async findUnconfirmedOutput(branchRoot, txid, outIdx) {
      if (!hash.test(branchRoot) || !hash.test(txid) || !Number.isSafeInteger(outIdx) || outIdx < 0) {
        return undefined;
      }
      const response = await chronik.branchUtxos({ anyBranch: [branchRoot], pageSize: 100 });
      const candidates = [
        ...(response.unconfirmedItems ?? []).map((entry) => entry.record),
        ...(response.items ?? []).map((entry) => entry.record),
      ];
      const match = candidates.find((record) => record.txid === txid && record.outIdx === outIdx);
      if (!match) return undefined;
      return {
        outIdx: match.outIdx,
        value: match.value,
        branches: match.branches,
        paths: match.paths,
        ...(match.hasToken && match.tokenId && match.tokenId !== ZERO_TOKEN
          ? { tokenId: match.tokenId }
          : {}),
        ...(match.hasState && match.stateRoot && match.stateRoot !== ZERO_TOKEN
          ? { stateRoot: match.stateRoot }
          : {}),
        ...(match.isBurn ? { burn: true } : {}),
        height: match.creation?.height !== undefined ? Number(match.creation.height) : undefined,
        spent: match.spend !== undefined || match.unconfirmedSpend !== undefined,
      };
    },
    async broadcast(rawHex, expectedTxid) {
      try {
        const expected = expectedTxid === undefined ? undefined : chronik.coreHashFromDigest(expectedTxid);
        const reply = await chronik.broadcastTx(rawHex);
        if (expected !== undefined) assertChronikBroadcastTxid(reply, expected);
      } catch (error) {
        if (error instanceof ChronikBroadcastRefusedError) {
          throw new LotusBroadcastRefused(error.message);
        }
        const message = error instanceof Error ? error.message : String(error);
        const refused = /: 400: (.*)$/s.exec(message);
        if (refused) throw new LotusBroadcastRefused(refused[1]);
        throw error;
      }
    },
    async blockHash(height) {
      if (blockHashCache.has(height)) return blockHashCache.get(height)!;
      const existing = inFlightBlockHash.get(height);
      if (existing) return existing;
      const request = (async () => {
        try {
          if (profile) {
            const { summary } = await nativeBlock(height);
            return rpcBlockHash(summary.blockId);
          }
          const resolved = (await chronik.block(height)).blockInfo.hash;
          blockHashCache.set(height, resolved);
          return resolved;
        } finally {
          inFlightBlockHash.delete(height);
        }
      })();
      inFlightBlockHash.set(height, request);
      return request;
    },
    async feeRate() {
      return quotedRate(await chronik.status());
    },
    async coinRenewalStatus() {
      const status = await chronik.status();
      if (profile && !readyTip(status)) return undefined;
      return coinRenewalStatusFromStatus(status);
    },
    async tipHeight() {
      const anchor = readyTip(await chronik.status());
      if (!anchor) throw new Error("Lotus Chronik native index is not ready");
      return safeHeight(anchor.height);
    },
  };
}
