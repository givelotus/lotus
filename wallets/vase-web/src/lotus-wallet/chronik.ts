/**
 * What the Lotus wallet reads from a Lotus node's Chronik, and the one implementation of it.
 *
 * - Unspent coins, address history, block checkpoints, and tx confirmation receipts come from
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
import { LOTUS_MAX_MONEY } from "@givelotus/nakamoto/lotus";

export interface LotusIndexedCoin extends BaseLotusIndexedCoin {
  /** Present (64 lowercase hex) for spendable native LRC-20 token UTXOs (`flags === 1`). */
  readonly tokenId?: string;
}

export {
  LotusBroadcastRefused,
  LotusSnapshotExpired,
  type LotusFeeRate,
};

export interface LotusCoinReader extends BaseLotusCoinReader {
  listUnspent(root: string): Promise<readonly LotusIndexedCoin[]>;
  listOutputs(root: string): Promise<readonly LotusIndexedCoin[]>;
  /** Read the current fee only if it applies to this reader's confirmed view. */
  readFeeRate?(): Promise<LotusFeeRate | undefined>;
  /** Read the renewal fee and lifespan for this reader's confirmed view. */
  readCoinRenewalStatus?(): Promise<LotusCoinRenewalStatus | undefined>;
  /** Run payment-code output queries on this confirmed view. */
  readonly paymentCodeFetch?: typeof fetch;
}

export interface LotusIndexer extends LotusCoinReader {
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
  };
}

const ZERO_TOKEN = "00".repeat(32);
const hash = /^[0-9a-f]{64}$/;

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
  const chronik = new ChronikClient({
    baseUrl: base,
    fetch: doFetch,
    ...(params.coreHashOrder && { coreHashOrder: params.coreHashOrder }),
  });
  const profile = params.nativeRead && { ...params.nativeRead };

  const bound = (view?: { chainId: string; genesis: string; profileId: string }) =>
    !profile ||
    (view?.chainId === profile.chainId &&
      view?.genesis === profile.genesis &&
      view?.profileId === profile.indexProfile);

  const readyTip = (status: LotusStatusResponse) => {
    const anchor = status.indexedAnchor;
    const tip = status.authoritativeAnchor;
    if (
      status.ready !== true || !bound(status.binding) || !anchor || !hash.test(anchor.blockId) ||
      !tip || tip.height !== anchor.height || tip.blockId !== anchor.blockId
    ) return undefined;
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

  type Snapshot = { view: LotusSnapshot; token: string; signal?: AbortSignal };

  const nativePages = async function* (
    kind: "utxos" | "outputs",
    root: string,
    pageSize: number,
    snapshot?: Snapshot
  ) {
    const cursors = new Set<string>();
    let cursor: string | undefined;
    let { view, token } = snapshot ?? {};
    for (let page = 0; page < 100; page++) {
      let response;
      try {
        const query = { anyBranch: [root], pageSize, ...(cursor ? { cursor } : {}) };
        const opts = { snapshotToken: token, signal: snapshot?.signal };
        response =
          kind === "utxos"
            ? await chronik.branchUtxos(query, opts)
            : await chronik.branchOutputs(query, opts);
      } catch (error) {
        rethrowSnapshot(error);
      }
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
      if (
        !Array.isArray(response.items) ||
        (response.exhausted === true
          ? next !== ""
          : response.exhausted !== false ||
            !next ||
            next.length > 2048 ||
            cursors.has(next))
      ) {
        throw new Error("Lotus Chronik returned an invalid wallet page");
      }
      yield { view: observedView, token: observedToken, items: response.items };
      if (!next) return;
      cursors.add(next);
      cursor = next;
    }
    throw new Error("Lotus Chronik returned too many pages of outputs for one address");
  };

  const parseCoin = (
    record: LotusOutputRecord,
    root: string,
    unspentOnly: boolean,
    viewHeight: bigint,
    outpoints: Set<string>
  ): LotusIndexedCoin | null => {
    const isNativeXpi =
      record.flags === 0 && record.tokenId === ZERO_TOKEN && record.hasToken === false;
    const isNativeToken =
      record.flags === 1 &&
      record.hasToken === true &&
      record.tokenId !== ZERO_TOKEN &&
      hash.test(record.tokenId);
    if (
      (unspentOnly && record.spend !== undefined) ||
      (!isNativeXpi && !isNativeToken) ||
      record.hasState !== false ||
      record.isBurn !== false ||
      record.branches.length !== 1 ||
      record.branches[0] !== root ||
      record.paths.length !== 1 ||
      record.paths[0].length !== 1 ||
      record.paths[0][0] !== 0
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
      !record.creation ||
      record.creation.height < 0n ||
      record.creation.height > viewHeight ||
      !Number.isInteger(record.creation.txIndex) ||
      record.creation.txIndex < 0 ||
      outpoints.has(key)
    ) {
      throw new Error("Lotus Chronik returned an invalid or duplicate wallet output");
    }
    outpoints.add(key);
    let spentBy: LotusIndexedCoin["spentBy"];
    if (record.spend !== undefined) {
      const spending = record.spend.transaction;
      if (
        !spending ||
        !hash.test(spending.txid) ||
        spending.height < record.creation.height ||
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
      txid: record.txid,
      outIdx: record.outIdx,
      value: record.value,
      height: safeHeight(record.creation.height),
      coinbase: record.creation.txIndex === 0,
      ...(isNativeToken ? { tokenId: record.tokenId } : {}),
      ...(spentBy && { spentBy }),
      ...(expiryHeight !== undefined && !spentBy ? { expiryHeight } : {}),
    };
  };

  const listNative = async (
    kind: "utxos" | "outputs",
    root: string,
    unspentOnly: boolean,
    snapshot?: Snapshot
  ) => {
    const coins: LotusIndexedCoin[] = [];
    const outpoints = new Set<string>();
    for await (const page of nativePages(kind, root, 100, snapshot)) {
      for (const { record } of page.items) {
        const coin = parseCoin(record, root, unspentOnly, page.view.height, outpoints);
        if (coin) coins.push(coin);
      }
    }
    return coins;
  };
  const blockTimestamps = new Map<number, number>();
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
    try {
      if (profile) {
        // Display-only block timestamp lookup: do not pin to snapshotToken so a new block
        // arriving mid-history-fetch cannot abort the entire transfer history with 409 stale_snapshot.
        const response = await chronik.explorerBlockByHeight(height, {
          signal: snapshot?.signal,
        });
        return cacheBlockTimestamp(height, parseUnixSeconds(response.block?.summary?.time));
      }
      const block = await chronik.block(height);
      return cacheBlockTimestamp(height, parseUnixSeconds(block?.blockInfo?.timestamp));
    } catch {
      return undefined;
    }
  };
  const nativeCoins = (snapshot?: Snapshot): Omit<LotusCoinReader, "tipHeight"> => ({
    listUnspent: (root) => listNative("utxos", root, true, snapshot),
    listOutputs: (root) => listNative("outputs", root, false, snapshot),
    async hasHistory(root) {
      for await (const page of nativePages("outputs", root, 1, snapshot)) {
        if (page.items.length) return true;
      }
      return false;
    },
    blockTimestamp: (height) => readBlockTimestamp(height, snapshot),
  });

  const nativeBlock = async (height: number, signal?: AbortSignal) => {
    const response = await chronik.explorerBlockByHeight(height, { signal }).catch(rethrowSnapshot);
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
    return { view, token: response.snapshotToken, summary };
  };

  const rpcBlockHash = (id: string) => coreHashHex(fromHex(id), profile?.rpcOrder ?? "native");

  const legacyTransactionState: LotusIndexer["transactionState"] = async (txid) => {
    try {
      const tx = await chronik.tx(chronik.coreHashFromDigest(txid));
      return tx.block === undefined ? "pending" : "confirmed";
    } catch (error) {
      if (error instanceof ChronikHttpError && error.status === 404) return "unknown";
      if (error instanceof Error && /: 404: /.test(error.message)) return "unknown";
      throw error;
    }
  };

  const nativeConfirmed = async (txid: string, snapshot: Snapshot): Promise<boolean> => {
    if (!hash.test(txid)) throw new Error("Invalid Lotus transaction ID");
    try {
      const response = await chronik.explorerTxById(txid, {
        snapshotToken: snapshot.token,
        signal: snapshot.signal,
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
        throw new Error("Lotus Chronik returned an invalid transaction receipt");
      }
      return true;
    } catch (error) {
      if (retryableSnapshot(error)) {
        throw new LotusSnapshotExpired();
      }
      if (error instanceof ChronikHttpError && error.status === 404) {
        if (error.code !== "not_in_covered_chain") {
          throw new Error("Lotus Chronik receipt route unavailable");
        }
        const details = error.details as
          | { snapshot?: LotusSnapshot; coverage?: LotusCoverage }
          | undefined;
        assertSameView(validateObservation(details?.snapshot, details?.coverage), snapshot.view);
        return false;
      }
      throw error;
    }
  };

  const paymentCodeFetcher = (snapshot?: Snapshot): typeof doFetch => async (input, init) => {
    const [path, query] = String(input).split("?", 2);
    const signal = snapshot?.signal ?? init?.signal ?? undefined;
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
      // Keep the existing recovery interface while the Chronik client decodes the node's records.
      return Response.json({
        snapshot_token: page.snapshotToken,
        next_cursor: page.nextCursor,
        exhausted: page.exhausted,
        items: page.items.map(({ record }) => ({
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
          },
        })),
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
    paymentCodeApi: { base, fetcher: paymentCodeFetcher() },
    ...nativeCoins(),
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
            if (await nativeConfirmed(txid, snapshot)) return "confirmed";
            const state = await legacyTransactionState(txid);
            // Fence the compatibility lookup with the native view. Only native can confirm.
            if (await nativeConfirmed(txid, snapshot)) return "confirmed";
            if (state === "confirmed") {
              throw new Error("Lotus Chronik disagreed about the transaction receipt");
            }
            return state;
          },
        };
      },
    }),
    transactionState: legacyTransactionState,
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
      if (profile) {
        const { summary } = await nativeBlock(height);
        return rpcBlockHash(summary.blockId);
      }
      return (await chronik.block(height)).blockInfo.hash;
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
