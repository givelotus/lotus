/**
 * Native Lotus Chronik HTTP client and indexer.
 *
 * - Confirmed unspent coins, branch outputs, block headers, and receipts use the
 *   typed bare-node routes when `nodeClient` is supplied. Gateway mode uses
 *   `/v2/explorer/v1/*` with `nativeRead` and `/v2/*` otherwise.
 * - Payment-code discovery exposes `paymentCodeApi` with automatic HTTP 409
 *   `stale_snapshot` translation to {@link LotusSnapshotExpired}.
 * - Mempool/block tx state and broadcasting use `ChronikClient` (`GET /tx/:id`,
 *   `POST /broadcast-tx`).
 */
import { ChronikClient } from "chronik-client";
import { normalizeLotusCoinStatus, spendableLotusBranchItems } from "@givelotus/nakamoto/lotus";
import {
  nodeBlock, nodeEnvelope, nodeHttpError, nodeObservation, nodePage, nodeReceipt, nodeStatus, readNode,
} from "./node-client.ts";
import {
  convertCoreHashOrder,
  DEFAULT_CORE_HASH_ORDER,
  UPSTREAM_CORE_HASH_ORDER,
} from "./hash-order.ts";
import {
  LOTUS_MAX_MONEY,
  LotusBroadcastRefused,
  LotusSnapshotExpired,
  reverseHex32,
  type LotusChronikClientLike,
  type LotusChronikIndexer,
  type LotusChronikOptions,
  type LotusCoinReader,
  type LotusIndexedCoin,
  type LotusTransactionState,
  type LotusUnconfirmedSpend,
  type LotusWalletSnapshot,
} from "./types.ts";

interface LegacyOutputRecord {
  txid: string;
  out_idx: number;
  flags: number;
  value: string;
  token_id: string;
  branches: string[];
  paths: number[][];
  creation: { height: string; tx_index: number };
  spend: unknown;
}

interface NativeView {
  chain_id: string;
  genesis: string;
  profile_id: string;
  tip: string;
  height: string;
  service_epoch: string;
  generation: string;
}

interface NativeObservation {
  api_version: string;
  snapshot: NativeView;
  coverage: {
    complete: boolean;
    scope: string;
    from_height: string;
    through_height: string;
  };
}

type NativeRecord = Omit<LegacyOutputRecord, "out_idx" | "flags" | "paths" | "creation"> & {
  out_idx: string;
  flags: string;
  paths: string[][];
  creation?: { block_id?: string; height: string; tx_index: string } | null;
  has_token: boolean;
  has_state: boolean;
  is_burn: boolean;
  tx_status?: unknown;
  unconfirmed_spend?: unknown;
};

interface Snapshot {
  view: NativeView;
  token: string;
  signal?: AbortSignal;
}

interface NativeBranchMatch {
  readonly record: NativeRecord;
}

interface NativePage {
  items: NativeBranchMatch[];
  unconfirmed_items?: NativeBranchMatch[];
  next_cursor: string | null;
  exhausted: boolean;
}

interface NativeBlock {
  height: string;
  block_id: string;
  status: string;
  time?: string;
  timestamp?: string | number;
}

interface NativeStatus {
  ready: boolean;
  api_version: string;
  binding?: Pick<NativeView, "chain_id" | "genesis" | "profile_id">;
  indexed_anchor?: { height: string; block_id: string };
  authoritative_anchor?: { height: string; block_id: string };
}

const ZERO_TOKEN = "00".repeat(32);
const NATIVE_API = "/v2/explorer/v1";
const HASH_RE = /^[0-9a-f]{64}$/;
const DECIMAL_RE = /^(0|[1-9][0-9]*)$/;

function decimalString(value: unknown): value is string {
  return typeof value === "string" && value.length <= 20 && DECIMAL_RE.test(value);
}

function readUnconfirmedSpend(raw: unknown): LotusUnconfirmedSpend | undefined {
  if (raw === undefined || raw === null) return undefined;
  const { txid, input_index: index, tx_status: status } = raw as {
    txid?: unknown; input_index?: unknown; tx_status?: unknown;
  };
  const txStatus = normalizeLotusCoinStatus(status, "unconfirmed");
  const inputIndex = typeof index === "number" || decimalString(index) ? Number(index) : -1;
  if (typeof txid !== "string" || !HASH_RE.test(txid) || !Number.isInteger(inputIndex) ||
    inputIndex < 0 || inputIndex > 0xffff_ffff || txStatus === "confirmed") {
    throw new Error("Lotus Chronik returned an invalid unconfirmed spend");
  }
  return { txid, inputIndex, txStatus };
}

function validHeight(value: unknown): boolean {
  return decimalString(value) && Number.isSafeInteger(Number(value));
}

function parseUnixSeconds(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  }
  if (typeof value === "string" && decimalString(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
  }
  return undefined;
}

/**
 * Create a Lotus Chronik indexer client for confirmed branch UTXO/output queries,
 * snapshot-pinned wallet reads, transaction state lookups, block timestamps, and broadcasts.
 */
export function createLotusChronikClient(options: LotusChronikOptions): LotusChronikIndexer {
  const base = options.url.replace(/\/+$/, "");
  const doFetch = options.fetch ?? globalThis.fetch;
  const maxMoney = options.maxMoney ?? LOTUS_MAX_MONEY;
  const node = options.nodeClient;
  const profile = options.nativeRead ? { ...options.nativeRead } : undefined;
  if (node) {
    if (!profile || ![profile.chainId, profile.genesis, profile.indexProfile].every(id => HASH_RE.test(id)) ||
        (profile.rpcOrder !== "native" && profile.rpcOrder !== "reverse-native") ||
        options.chronikClient || options.coreHashOrder || node.urls.length !== 1 || node.urls[0] !== base) {
      throw new Error("A bare Chronik node client requires its single URL and nativeRead profile");
    }
    const expectedGenesis = convertCoreHashOrder(profile.genesis, "native", profile.rpcOrder);
    if (node.coreHashFromDigest(profile.genesis) !== expectedGenesis) {
      throw new Error("The bare Chronik node client's hash text order disagrees with nativeRead.rpcOrder");
    }
  }
  const injectedChronik = options.chronikClient;
  const chronik: LotusChronikClientLike = injectedChronik ?? new ChronikClient([base]);
  const coreHashOrder = injectedChronik
    ? UPSTREAM_CORE_HASH_ORDER
    : options.coreHashOrder ?? profile?.rpcOrder ?? DEFAULT_CORE_HASH_ORDER;
  const nativeHashOrder = options.coreHashOrder ?? profile?.rpcOrder ?? DEFAULT_CORE_HASH_ORDER;

  const request = async (
    path: string,
    body?: unknown,
    snapshotToken?: string,
    signal?: AbortSignal
  ): Promise<Response> => {
    const url =
      base +
      path +
      (snapshotToken ? "?" + new URLSearchParams({ snapshot_token: snapshotToken }) : "");
    const send = () =>
      body === undefined
        ? doFetch(url, { signal })
        : doFetch(url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
            signal,
          });
    let response = await send();
    // Lotus Chronik answers 503 `index_unavailable` while its writer holds the confirmed DB;
    // a relay passes that on as 502. These reads are safe to repeat.
    for (let attempt = 1; (response.status === 502 || response.status === 503) && attempt <= 20; attempt++) {
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
          reject(signal.reason);
          return;
        }
        const abort = () => {
          clearTimeout(timer);
          reject(signal?.reason);
        };
        const timer = setTimeout(() => {
          signal?.removeEventListener("abort", abort);
          resolve();
        }, 25 * attempt);
        signal?.addEventListener("abort", abort, { once: true });
      });
      response = await send();
    }
    if (snapshotToken && response.status === 409) {
      const problem = (await response.json().catch(() => undefined)) as
        | { error?: { code?: unknown } }
        | undefined;
      signal?.throwIfAborted?.();
      if (problem?.error?.code === "stale_snapshot") {
        throw new LotusSnapshotExpired();
      }
    }
    return response;
  };

  const read = async (
    path: string,
    body?: unknown,
    snapshotToken?: string,
    signal?: AbortSignal
  ): Promise<unknown> => {
    const response = await request(path, body, snapshotToken, signal);
    if (!response.ok) {
      throw new Error(`Lotus Chronik ${path}: HTTP ${response.status}`);
    }
    return response.json();
  };

  const postLegacy = async (path: string, body: unknown) =>
    (await read(path, body)) as {
      confirmed_only?: boolean;
      cursor: string | null;
      outputs: { record: LegacyOutputRecord }[];
    };

  const bound = (view?: Pick<NativeView, "chain_id" | "genesis" | "profile_id">) =>
    view?.chain_id === profile?.chainId &&
    view?.genesis === profile?.genesis &&
    view?.profile_id === profile?.indexProfile;

  const validateObservation = ({ api_version, snapshot: view, coverage }: NativeObservation) => {
    if (
      api_version !== "1" ||
      !bound(view) ||
      !HASH_RE.test(view.tip) ||
      !validHeight(view.height) ||
      typeof view.service_epoch !== "string" ||
      !view.service_epoch ||
      !decimalString(view.generation) ||
      coverage?.complete !== true ||
      coverage.scope !== "canonical_confirmed" ||
      coverage.from_height !== "0" ||
      coverage.through_height !== view.height
    ) {
      throw new Error("Lotus Chronik returned an unbound native snapshot");
    }
    return view;
  };

  const decodeNative = <T>(json: unknown, token?: string) => {
    const envelope = json as NativeObservation & {
      snapshot_token: string;
      data: T;
    };
    const { snapshot_token: observed } = envelope;
    if (
      typeof observed !== "string" ||
      !observed ||
      observed.length > 2048 ||
      (token && observed !== token)
    ) {
      throw new Error("Lotus Chronik returned an unbound native snapshot");
    }
    return { view: validateObservation(envelope), token: observed, data: envelope.data };
  };

  const decodeBranchPage = (json: unknown, token?: string, cursor?: string) => {
    const result = decodeNative<NativePage>(json, token);
    const pending = result.data.unconfirmed_items;
    if (pending === undefined) return result;
    if (!Array.isArray(pending) || (cursor && pending.length > 0)) {
      throw new Error("Lotus Chronik returned an invalid unconfirmed page");
    }
    const unconfirmed = pending.map(item => {
      const record = item?.record;
      if (!record || !HASH_RE.test(record.txid) || !decimalString(record.out_idx) ||
        Number(record.out_idx) > 0xffff_ffff || !decimalString(record.value) ||
        BigInt(record.value) > maxMoney || record.creation !== null || record.spend !== null) {
        throw new Error("Lotus Chronik returned an invalid unconfirmed output");
      }
      const txStatus = normalizeLotusCoinStatus(record.tx_status, "unconfirmed");
      if (txStatus === "confirmed") throw new Error("Lotus Chronik returned a confirmed output in the unconfirmed view");
      readUnconfirmedSpend(record.unconfirmed_spend);
      return { ...item, record: { ...record, creation: null, tx_status: txStatus } };
    });
    return { ...result, data: { ...result.data, unconfirmed_items: unconfirmed } };
  };

  const toGatewayHash = (digest: string) =>
    convertCoreHashOrder(digest, "native", nativeHashOrder);

  const fromGatewayHash = (hex32: string) =>
    HASH_RE.test(hex32) ? convertCoreHashOrder(hex32, nativeHashOrder, "native") : hex32;

  const normalizeGatewayView = <T extends Partial<NativeView> | undefined>(view: T): T => {
    if (!view || nativeHashOrder === "native") return view;
    return {
      ...view,
      ...(typeof view.genesis === "string" ? { genesis: fromGatewayHash(view.genesis) } : {}),
      ...(typeof view.tip === "string" ? { tip: fromGatewayHash(view.tip) } : {}),
    };
  };

  const normalizeGatewayObservation = <T extends NativeObservation>(obs: T): T =>
    nativeHashOrder === "native" || !obs || typeof obs !== "object"
      ? obs
      : { ...obs, snapshot: normalizeGatewayView(obs.snapshot) };

  const normalizeGatewayRecord = (record: NativeRecord): NativeRecord => {
    if (nativeHashOrder === "native" || !record || typeof record !== "object") return record;
    const spend = record.spend as
      | { transaction?: { txid?: string; block_id?: string }; expired?: boolean }
      | null
      | undefined;
    const unconfirmedSpend = record.unconfirmed_spend as
      | { txid?: string; input_index?: unknown; tx_status?: unknown }
      | undefined;
    const creation = record.creation as
      | { block_id?: string; height: string; tx_index: string }
      | null
      | undefined;
    return {
      ...record,
      ...(typeof record.txid === "string" ? { txid: fromGatewayHash(record.txid) } : {}),
      ...(typeof record.token_id === "string" ? { token_id: fromGatewayHash(record.token_id) } : {}),
      ...(Array.isArray(record.branches) ? { branches: record.branches.map(fromGatewayHash) } : {}),
      ...(creation && typeof creation.block_id === "string"
        ? { creation: { ...creation, block_id: fromGatewayHash(creation.block_id) } }
        : {}),
      ...(spend?.transaction
        ? {
            spend: {
              ...spend,
              transaction: {
                ...spend.transaction,
                ...(typeof spend.transaction.txid === "string"
                  ? { txid: fromGatewayHash(spend.transaction.txid) }
                  : {}),
                ...(typeof spend.transaction.block_id === "string"
                  ? { block_id: fromGatewayHash(spend.transaction.block_id) }
                  : {}),
              },
            },
          }
        : {}),
      ...(unconfirmedSpend && typeof unconfirmedSpend.txid === "string"
        ? { unconfirmed_spend: { ...unconfirmedSpend, txid: fromGatewayHash(unconfirmedSpend.txid) } }
        : {}),
    };
  };

  const normalizeGatewayBranchPage = (json: unknown): unknown => {
    if (nativeHashOrder === "native" || !json || typeof json !== "object") return json;
    const envelope = json as NativeObservation & { data?: NativePage };
    const data = envelope.data;
    if (!data || typeof data !== "object") return normalizeGatewayObservation(envelope);
    const mapItems = (items: unknown) =>
      Array.isArray(items)
        ? items.map((item) =>
            item && typeof item === "object" && "record" in item
              ? { ...(item as NativeBranchMatch), record: normalizeGatewayRecord((item as NativeBranchMatch).record) }
              : item
          )
        : items;
    return {
      ...normalizeGatewayObservation(envelope),
      data: {
        ...data,
        items: mapItems(data.items),
        ...(data.unconfirmed_items !== undefined ? { unconfirmed_items: mapItems(data.unconfirmed_items) } : {}),
      },
    };
  };

  const normalizeGatewayBlock = (json: unknown): unknown => {
    if (nativeHashOrder === "native" || !json || typeof json !== "object") return json;
    const envelope = json as NativeObservation & { data?: NativeBlock };
    const data = envelope.data;
    return {
      ...normalizeGatewayObservation(envelope),
      ...(data && typeof data === "object"
        ? {
            data: {
              ...data,
              ...(typeof data.block_id === "string" ? { block_id: fromGatewayHash(data.block_id) } : {}),
            },
          }
        : {}),
    };
  };

  const normalizeGatewayReceipt = (json: unknown): unknown => {
    if (nativeHashOrder === "native" || !json || typeof json !== "object") return json;
    const envelope = json as NativeObservation & {
      data?: { txid?: string; status?: string; location?: { block_id?: string; height: string; tx_index: string } };
    };
    const data = envelope.data;
    return {
      ...normalizeGatewayObservation(envelope),
      ...(data && typeof data === "object"
        ? {
            data: {
              ...data,
              ...(typeof data.txid === "string" ? { txid: fromGatewayHash(data.txid) } : {}),
              ...(data.location && typeof data.location.block_id === "string"
                ? { location: { ...data.location, block_id: fromGatewayHash(data.location.block_id) } }
                : {}),
            },
          }
        : {}),
    };
  };

  const normalizeGatewayStatus = (status: NativeStatus): NativeStatus => {
    if (nativeHashOrder === "native" || !status || typeof status !== "object") return status;
    return {
      ...status,
      ...(status.binding
        ? {
            binding: {
              ...status.binding,
              ...(typeof status.binding.genesis === "string"
                ? { genesis: fromGatewayHash(status.binding.genesis) }
                : {}),
            },
          }
        : {}),
      ...(status.indexed_anchor
        ? {
            indexed_anchor: {
              ...status.indexed_anchor,
              ...(typeof status.indexed_anchor.block_id === "string"
                ? { block_id: fromGatewayHash(status.indexed_anchor.block_id) }
                : {}),
            },
          }
        : {}),
      ...(status.authoritative_anchor
        ? {
            authoritative_anchor: {
              ...status.authoritative_anchor,
              ...(typeof status.authoritative_anchor.block_id === "string"
                ? { block_id: fromGatewayHash(status.authoritative_anchor.block_id) }
                : {}),
            },
          }
        : {}),
    };
  };

  const nativeBranch = async (
    route: string,
    root: string,
    pageSize: string,
    cursor?: string,
    token?: string,
    signal?: AbortSignal
  ) => {
    if (node) {
      const query = { anyBranch: [root], pageSize: Number(pageSize), cursor };
      const opts = { snapshotToken: token, signal };
      const result = await readNode(route === "/branches/utxos"
        ? node.branchUtxos(query, opts) : node.branchOutputs(query, opts));
      return decodeBranchPage(nodeEnvelope(result, nodePage(result)), token, cursor);
    }
    return decodeBranchPage(normalizeGatewayBranchPage(await read(
      NATIVE_API + route,
      { any_branch: [toGatewayHash(root)], page_size: pageSize, ...(cursor ? { cursor } : {}) },
      token, signal
    )), token, cursor);
  };

  const readNativeBlock = async (height: number, token?: string, signal?: AbortSignal) => {
    if (node) {
      const result = await readNode(node.explorerBlockByHeight(height, { snapshotToken: token, signal }));
      return decodeNative<NativeBlock>(nodeBlock(result), token);
    }
    return decodeNative<NativeBlock>(
      normalizeGatewayBlock(await read(NATIVE_API + "/blocks/by-height/" + height, undefined, token, signal)),
      token
    );
  };

  const assertSameView = (actual: NativeView, expected: NativeView) => {
    if (
      actual.tip !== expected.tip ||
      actual.height !== expected.height ||
      actual.service_epoch !== expected.service_epoch ||
      actual.generation !== expected.generation
    ) {
      throw new Error("Lotus Chronik changed the pinned wallet snapshot");
    }
  };

  const nativePages = async function* (
    route: string,
    root: string,
    size: string,
    snapshot?: Snapshot
  ) {
    const cursors = new Set<string>();
    let cursor: string | undefined;
    let { view, token } = snapshot ?? {};
    for (let page = 0; page < 100; page++) {
      const result = await nativeBranch(route, root, size, cursor, token, snapshot?.signal);
      if (view) assertSameView(result.view, view);
      view ??= result.view;
      token ??= result.token;
      const { items, exhausted, next_cursor: next } = result.data;
      if (
        !Array.isArray(items) ||
        (exhausted === true
          ? next !== null
          : exhausted !== false ||
            typeof next !== "string" ||
            !next ||
            next.length > 2048 ||
            cursors.has(next))
      ) {
        throw new Error("Lotus Chronik returned an invalid wallet page");
      }
      yield result;
      if (next === null) return;
      cursors.add(next);
      cursor = next;
    }
    throw new Error("Lotus Chronik returned too many pages of outputs for one address");
  };

  const listNative = async (
    route: string,
    root: string,
    unspentOnly: boolean,
    snapshot?: Snapshot
  ): Promise<readonly LotusIndexedCoin[]> => {
    const confirmed: NativeBranchMatch[] = [];
    let unconfirmed: readonly NativeBranchMatch[] | undefined;
    let tipHeight = 0;
    for await (const { data, view } of nativePages(route, root, "100", snapshot)) {
      confirmed.push(...data.items);
      unconfirmed ??= data.unconfirmed_items;
      tipHeight = Number(view.height);
    }
    const matches = unspentOnly
      ? spendableLotusBranchItems(confirmed, unconfirmed, item => item?.record)
      : [...confirmed, ...(unconfirmed ?? [])];
    const coins: LotusIndexedCoin[] = [];
    const outpoints = new Set<string>();
    for (const { record } of matches) {
      if (
        record.flags !== "0" ||
        record.token_id !== ZERO_TOKEN ||
        record.has_token !== false ||
        record.has_state !== false ||
        record.is_burn !== false ||
        record.branches.length !== 1 ||
        record.branches[0] !== root ||
        record.paths.length !== 1 ||
        record.paths[0]?.length !== 1 ||
        record.paths[0][0] !== "0"
      ) {
        continue;
      }
      const key = record.txid + ":" + record.out_idx;
      const txStatus = normalizeLotusCoinStatus(record.tx_status, "confirmed");
      const { creation } = record;
      if (
        !HASH_RE.test(record.txid) ||
        !decimalString(record.out_idx) ||
        Number(record.out_idx) > 0xffff_ffff ||
        !decimalString(record.value) ||
        BigInt(record.value) > maxMoney ||
        (txStatus === "confirmed"
          ? !creation || !validHeight(creation.height) || Number(creation.height) > tipHeight ||
            !decimalString(creation.tx_index)
          : creation !== null || record.spend !== null) ||
        outpoints.has(key)
      ) {
        throw new Error("Lotus Chronik returned an invalid or duplicate wallet output");
      }
      outpoints.add(key);
      const height = creation ? Number(creation.height) : -1;
      let spentBy: LotusIndexedCoin["spentBy"];
      if (record.spend !== undefined && record.spend !== null) {
        const spend = record.spend as { transaction?: { txid?: string; height?: unknown } };
        const spending = spend.transaction;
        if (
          typeof spending?.txid !== "string" ||
          !HASH_RE.test(spending.txid) ||
          !validHeight(spending.height) ||
          Number(spending.height) < height ||
          Number(spending.height) > tipHeight
        ) {
          throw new Error("Lotus Chronik returned an invalid wallet spend");
        }
        spentBy = { txid: spending.txid, height: Number(spending.height) };
      }
      const unconfirmedSpend = readUnconfirmedSpend(record.unconfirmed_spend);
      coins.push({
        txid: record.txid,
        outIdx: Number(record.out_idx),
        value: BigInt(record.value),
        height,
        coinbase: creation?.tx_index === "0",
        txStatus,
        ...(spentBy ? { spentBy } : {}),
        ...(unconfirmedSpend ? { unconfirmedSpend } : {}),
      });
    }
    return coins;
  };

  const matchesLegacy = (root: string, record: LegacyOutputRecord) =>
    record.flags === 0 &&
    record.token_id === ZERO_TOKEN &&
    record.branches.length === 1 &&
    record.branches[0] === root &&
    JSON.stringify(record.paths) === "[[0]]";

  const listLegacy = async (
    route: string,
    root: string,
    unspentOnly: boolean
  ): Promise<readonly LotusIndexedCoin[]> => {
    const coins: LotusIndexedCoin[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 100; page++) {
      const result = await postLegacy(route, {
        any_branch: [root],
        page_size: 100,
        ...(cursor ? { cursor } : {}),
      });
      for (const { record } of result.outputs) {
        if ((unspentOnly && record.spend !== null) || !matchesLegacy(root, record)) continue;
        coins.push({
          txid: record.txid,
          outIdx: record.out_idx,
          value: BigInt(record.value),
          height: Number(record.creation.height),
          coinbase: record.creation.tx_index === 0,
        });
      }
      cursor = result.cursor;
      if (!cursor) return coins;
    }
    throw new Error("Lotus Chronik returned too many pages of outputs for one address");
  };

  const blockTimestamps = new Map<number, number>();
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
        const result = await readNativeBlock(height, snapshot?.token, snapshot?.signal);
        if (node && snapshot) assertSameView(result.view, snapshot.view);
        return cacheBlockTimestamp(
          height,
          parseUnixSeconds(result.data.time ?? result.data.timestamp)
        );
      }
      const block = await chronik.block(height);
      return cacheBlockTimestamp(height, parseUnixSeconds(block?.blockInfo?.timestamp));
    } catch (error) {
      if (error instanceof LotusSnapshotExpired) throw error;
      return undefined;
    }
  };

  const nativeCoins = (snapshot?: Snapshot): Omit<LotusCoinReader, "tipHeight"> => ({
    listUnspent: (root) => listNative("/branches/utxos", root, true, snapshot),
    listOutputs: (root) => listNative("/branches/outputs", root, false, snapshot),
    async hasHistory(root) {
      for await (const page of nativePages("/branches/outputs", root, "1", snapshot)) {
        if (page.data.items.length) return true;
      }
      return false;
    },
    blockTimestamp: (height) => readBlockTimestamp(height, snapshot),
  });

  const nativeBlock = async (height: number, signal?: AbortSignal) => {
    const result = await readNativeBlock(height, undefined, signal);
    const { data, view } = result;
    const tipHeight = Number(view.height);
    if (
      data?.height !== String(height) ||
      !HASH_RE.test(data.block_id) ||
      data.status !== "confirmed" ||
      tipHeight < height ||
      (tipHeight === height && view.tip !== data.block_id)
    ) {
      throw new Error("Lotus Chronik returned the wrong checkpoint block");
    }
    cacheBlockTimestamp(height, parseUnixSeconds(data.time ?? data.timestamp));
    return result;
  };

  const rpcBlockHash = (id: string) =>
    profile?.rpcOrder === "reverse-native" ? reverseHex32(id) : id;

  const coreTransactionState = async (
    txid: string,
    signal?: AbortSignal
  ): Promise<LotusTransactionState> => {
    if (node) {
      const selector = node.coreHashFromDigest(txid);
      try {
        const tx = await node.tx(selector, { signal });
        return tx.block === undefined ? "pending" : "confirmed";
      } catch (error) {
        const response = nodeHttpError(error);
        if (response?.status === 404 &&
            response.message === `404: Transaction ${selector} not found in the index`) return "unknown";
        throw error;
      }
    }
    try {
      if (!HASH_RE.test(txid)) throw new Error("Expected 32-byte lowercase hex string");
      const tx = await chronik.tx(convertCoreHashOrder(txid, "native", coreHashOrder));
      return tx.block === undefined ? "pending" : "confirmed";
    } catch (error) {
      if (error instanceof Error && /: 404: /.test(error.message)) return "unknown";
      throw error;
    }
  };

  const nativeConfirmed = async (txid: string, snapshot: Snapshot): Promise<boolean> => {
    if (!HASH_RE.test(txid)) throw new Error("Invalid Lotus transaction ID");
    let envelope: unknown;
    if (node) {
      try {
        envelope = nodeReceipt(await readNode(node.explorerTxById(txid, {
          snapshotToken: snapshot.token, signal: snapshot.signal,
        })));
      } catch (error) {
        const response = nodeHttpError(error);
        if (response?.status !== 404) throw error;
        if (response.code !== "not_in_covered_chain" || !response.details) {
          throw new Error("Lotus Chronik receipt route unavailable", { cause: error });
        }
        assertSameView(validateObservation(nodeObservation(response.details) as NativeObservation), snapshot.view);
        return false;
      }
    } else {
      const urlTxid = toGatewayHash(txid);
      const response = await request(
        NATIVE_API + "/transactions/by-id/" + urlTxid,
        undefined,
        snapshot.token,
        snapshot.signal
      );
      if (response.status === 404) {
        const missing = normalizeGatewayObservation(
          (await response.json()) as NativeObservation & { error?: { code: string } }
        );
        if (missing.error?.code !== "not_in_covered_chain") {
          throw new Error("Lotus Chronik receipt route unavailable");
        }
        assertSameView(validateObservation(missing), snapshot.view);
        return false;
      }
      if (!response.ok) throw new Error(`Lotus Chronik transaction lookup: HTTP ${response.status}`);
      envelope = normalizeGatewayReceipt(await response.json());
    }
    const { view, data } = decodeNative<{
      txid: string;
      status: string;
      location: { block_id: string; height: string; tx_index: string };
    }>(envelope, snapshot.token);
    assertSameView(view, snapshot.view);
    const location = data?.location;
    if (
      data?.txid !== txid ||
      data.status !== "confirmed" ||
      !location ||
      !HASH_RE.test(location.block_id) ||
      !validHeight(location.height) ||
      Number(location.height) > Number(view.height) ||
      !decimalString(location.tx_index)
    ) {
      throw new Error("Lotus Chronik returned an invalid transaction receipt");
    }
    return true;
  };

  const legacyCoins: Omit<LotusCoinReader, "tipHeight"> = {
    listUnspent: (root) => listLegacy("/v2/branches/utxos", root, true),
    listOutputs: (root) => listLegacy("/v2/branches/outputs", root, false),
    async hasHistory(root) {
      const result = await postLegacy("/v2/branches/outputs", { any_branch: [root], page_size: 1 });
      return result.outputs.length > 0;
    },
    blockTimestamp: (height) => readBlockTimestamp(height),
  };

  const formatPaymentCodeHash = (hex32: string) =>
    convertCoreHashOrder(hex32, "native", profile?.rpcOrder ?? DEFAULT_CORE_HASH_ORDER);

  const formatPaymentCodeMatch = (item: NativeBranchMatch): NativeBranchMatch => {
    if ((profile?.rpcOrder ?? DEFAULT_CORE_HASH_ORDER) === "native") return item;
    const { record } = item;
    const stateRoot = (record as { state_root?: string }).state_root;
    const spend = record.spend as
      | { transaction?: { txid?: string; txhash?: string; block_id?: string }; expired?: boolean }
      | null
      | undefined;
    const unconfirmedSpend = record.unconfirmed_spend as
      | { txid?: string; input_index?: unknown; tx_status?: unknown }
      | undefined;
    const creation = record.creation as
      | { block_id?: string; txid?: string; txhash?: string; height: string; tx_index: string }
      | null
      | undefined;
    return {
      ...item,
      record: {
        ...record,
        txid: HASH_RE.test(record.txid) ? formatPaymentCodeHash(record.txid) : record.txid,
        token_id: HASH_RE.test(record.token_id) ? formatPaymentCodeHash(record.token_id) : record.token_id,
        ...(typeof stateRoot === "string" && HASH_RE.test(stateRoot)
          ? { state_root: formatPaymentCodeHash(stateRoot) }
          : {}),
        branches: record.branches.map((branch) =>
          HASH_RE.test(branch) ? formatPaymentCodeHash(branch) : branch
        ),
        ...(creation
          ? {
              creation: {
                ...creation,
                ...(HASH_RE.test(creation.block_id ?? "")
                  ? { block_id: formatPaymentCodeHash(creation.block_id!) }
                  : {}),
                ...(HASH_RE.test(creation.txid ?? "")
                  ? { txid: formatPaymentCodeHash(creation.txid!) }
                  : {}),
                ...(HASH_RE.test(creation.txhash ?? "")
                  ? { txhash: formatPaymentCodeHash(creation.txhash!) }
                  : {}),
              },
            }
          : {}),
        ...(spend?.transaction
          ? {
              spend: {
                ...spend,
                transaction: {
                  ...spend.transaction,
                  ...(HASH_RE.test(spend.transaction.txid ?? "")
                    ? { txid: formatPaymentCodeHash(spend.transaction.txid!) }
                    : {}),
                  ...(HASH_RE.test(spend.transaction.txhash ?? "")
                    ? { txhash: formatPaymentCodeHash(spend.transaction.txhash!) }
                    : {}),
                  ...(HASH_RE.test(spend.transaction.block_id ?? "")
                    ? { block_id: formatPaymentCodeHash(spend.transaction.block_id!) }
                    : {}),
                },
              },
            }
          : {}),
        ...(unconfirmedSpend && HASH_RE.test(unconfirmedSpend.txid ?? "")
          ? {
              unconfirmed_spend: {
                ...unconfirmedSpend,
                txid: formatPaymentCodeHash(unconfirmedSpend.txid!),
              },
            }
          : {}),
      },
    };
  };

  const paymentCodeFetcher: typeof doFetch = async (input, init) => {
    if (node) {
      const request = new Request(input, init);
      const { origin, pathname, searchParams } = new URL(request.url);
      const path = origin + pathname;
      const { signal } = request;
      if (path === `${base}/status` && request.method === "GET") {
        const status = nodeStatus(await readNode(node.status({ signal })));
        if (!bound(status.binding)) throw new Error("Lotus Chronik returned an unbound native status");
        const order = profile!.rpcOrder;
        return Response.json({
          ...status,
          binding: status.binding && {
            ...status.binding,
            genesis: convertCoreHashOrder(status.binding.genesis, "native", order),
          },
          indexed_anchor: status.indexed_anchor && {
            ...status.indexed_anchor,
            block_id: convertCoreHashOrder(status.indexed_anchor.block_id, "native", order),
          },
          authoritative_anchor: status.authoritative_anchor && {
            ...status.authoritative_anchor,
            block_id: convertCoreHashOrder(status.authoritative_anchor.block_id, "native", order),
          },
        });
      }
      if (path === `${base}/branches/outputs` && request.method === "POST") {
        const body = (await request.json()) as {
          any_branch: string[]; page_size: number; include_burn: boolean; cursor?: string;
        };
        const token = searchParams.get("snapshot_token") ?? undefined;
        const result = await readNode(node.branchOutputs({
          anyBranch: body.any_branch.map(root => {
            const bytes = Uint8Array.from(atob(root), c => c.charCodeAt(0));
            if (profile!.rpcOrder === "reverse-native") bytes.reverse();
            return bytes;
          }),
          pageSize: body.page_size,
          includeBurn: body.include_burn,
          cursor: body.cursor,
        }, { snapshotToken: token, signal }));
        const page = decodeBranchPage(nodeEnvelope(result, nodePage(result)), token, body.cursor);
        return Response.json({
          snapshot_token: page.token,
          ...page.data,
          items: page.data.items.map(formatPaymentCodeMatch),
          ...(page.data.unconfirmed_items
            ? { unconfirmed_items: page.data.unconfirmed_items.map(formatPaymentCodeMatch) }
            : {}),
        });
      }
      throw new Error("Unsupported Lotus payment-code request");
    }
    const response = await doFetch(input, init);
    if (response.status === 409) {
      const body = (await response.json().catch(() => undefined)) as
        | { error?: { code?: unknown }; code?: unknown }
        | undefined;
      if (body?.error?.code === "stale_snapshot" || body?.code === "stale_snapshot") {
        throw new LotusSnapshotExpired("Lotus Chronik snapshot expired");
      }
    }
    return response;
  };

  return {
    paymentCodeApi: {
      base,
      fetcher: paymentCodeFetcher,
      ...(profile ? { rpcGenesisByteOrder: profile.rpcOrder } : {}),
    },
    ...(profile ? nativeCoins() : legacyCoins),
    ...(profile
      ? {
          async readSnapshot(checkpoint, signal): Promise<LotusWalletSnapshot> {
            const block = await nativeBlock(checkpoint.height, signal);
            const snapshot: Snapshot = {
              view: block.view,
              token: block.token,
              ...(signal ? { signal } : {}),
            };
            const blockHash = rpcBlockHash(block.data.block_id);
            if (blockHash !== checkpoint.hash) {
              throw new Error(
                `The Lotus node is not on the checkpoint chain (block ${checkpoint.height} is ${blockHash})`
              );
            }
            return {
              ...nativeCoins(snapshot),
              snapshotIdentity: snapshot.token,
              tipHeight: async () => Number(snapshot.view.height),
              async transactionState(txid) {
                if (await nativeConfirmed(txid, snapshot)) return "confirmed";
                const state = await coreTransactionState(txid, snapshot.signal);
                // Fence the compatibility lookup with the native view. Only native can confirm.
                if (await nativeConfirmed(txid, snapshot)) return "confirmed";
                if (state === "confirmed") {
                  throw new Error("Lotus Chronik disagreed about the transaction receipt");
                }
                return state;
              },
            };
          },
        }
      : {}),
    transactionState: coreTransactionState,
    async broadcast(rawHex) {
      try {
        await (node ?? chronik).broadcastTx(rawHex);
      } catch (error) {
        const response = node && nodeHttpError(error);
        if (response && response.status === 400 && response.name === "ChronikBroadcastRefusedError") {
          throw new LotusBroadcastRefused(response.message);
        }
        const message = error instanceof Error ? error.message : String(error);
        // Chronik answers 400 when the node's mempool rejected the transaction.
        const refused = /: 400: (.*)$/s.exec(message);
        if (refused) throw new LotusBroadcastRefused(refused[1]);
        throw error;
      }
    },
    async blockHash(height) {
      if (profile) {
        const { data } = await nativeBlock(height);
        return rpcBlockHash(data.block_id);
      }
      const { blockInfo } = await chronik.block(height);
      return convertCoreHashOrder(blockInfo.hash, UPSTREAM_CORE_HASH_ORDER, coreHashOrder);
    },
    async tipHeight() {
      if (profile) {
        const status = node
          ? nodeStatus(await readNode(node.status()))
          : normalizeGatewayStatus((await read(NATIVE_API + "/status")) as NativeStatus);
        const { indexed_anchor: anchor, authoritative_anchor: tip } = status;
        if (
          status.api_version !== "1" ||
          status.ready !== true ||
          !bound(status.binding) ||
          !anchor ||
          !validHeight(anchor.height) ||
          !HASH_RE.test(anchor.block_id) ||
          tip?.height !== anchor.height ||
          tip.block_id !== anchor.block_id
        ) {
          throw new Error("Lotus Chronik native index is not ready");
        }
        return Number(anchor.height);
      }
      const status = (await read("/v2/status")) as {
        ready?: boolean;
        snapshot?: { height?: string };
      };
      const height = Number(status.snapshot?.height);
      if (!status.ready || !Number.isSafeInteger(height)) {
        throw new Error("Lotus Chronik index is not ready");
      }
      return height;
    },
  };
}
