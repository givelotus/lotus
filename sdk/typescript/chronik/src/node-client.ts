import { LotusSnapshotExpired, type LotusTxStatus, type LotusUnconfirmedSpend } from "./types.ts";

interface NodeBinding {
  readonly chainId: string;
  readonly genesis: string;
  readonly profileId: string;
}

interface NodeAnchor {
  readonly blockId: string;
  readonly height: bigint;
}

interface NodeView extends NodeBinding {
  readonly tip: string;
  readonly height: bigint;
  readonly serviceEpoch: string;
  readonly generation: bigint;
}

interface NodeCoverage {
  readonly complete: boolean;
  readonly scope: string;
  readonly fromHeight: bigint;
  readonly throughHeight: bigint;
}

interface NodeObservation {
  readonly snapshot?: NodeView;
  readonly coverage?: NodeCoverage;
}

interface NodeEnvelope extends NodeObservation {
  readonly snapshotToken: string;
}

interface NodeLocation extends NodeAnchor {
  readonly txIndex: number;
}

interface NodeOutput {
  readonly txid: string;
  readonly outIdx: number;
  readonly flags: number;
  readonly value: bigint;
  readonly hasToken: boolean;
  readonly tokenId: string;
  readonly isBurn: boolean;
  readonly hasState: boolean;
  readonly branches: readonly string[];
  readonly paths: readonly (readonly number[])[];
  readonly creation?: NodeLocation;
  readonly spend?: { readonly transaction: NodeLocation & { readonly txid: string }; readonly expired: boolean };
  readonly expiryHeight?: bigint;
  readonly txStatus?: LotusTxStatus;
  readonly unconfirmedSpend?: LotusUnconfirmedSpend;
}

interface NodeBranchMatch {
  readonly record: NodeOutput;
  readonly matchingPositions?: readonly number[];
}

interface NodeBranchPage extends NodeEnvelope {
  readonly items: readonly NodeBranchMatch[];
  readonly unconfirmedItems?: readonly NodeBranchMatch[];
  readonly nextCursor: string;
  readonly exhausted: boolean;
}

interface NodeBranchQuery {
  readonly anyBranch: readonly (string | Uint8Array)[];
  readonly pageSize: number;
  readonly cursor?: string;
  readonly includeBurn?: boolean;
}

interface NodeQueryOptions {
  readonly snapshotToken?: string;
  readonly signal?: AbortSignal;
}

/** The bare-node subset of `@givelotus/chronik-client` used by the wallet reader. */
export interface LotusNodeChronikClient {
  readonly urls: readonly string[];
  coreHashFromDigest(digest: string): string;
  tx(txid: string, options?: NodeQueryOptions): Promise<{ readonly block?: unknown }>;
  broadcastTx(rawHex: string): Promise<unknown>;
  status(options?: NodeQueryOptions): Promise<{
    readonly ready: boolean;
    readonly binding?: NodeBinding;
    readonly indexedAnchor?: NodeAnchor;
    readonly authoritativeAnchor?: NodeAnchor;
    readonly capabilities?: { readonly branches: boolean; readonly outputs: boolean };
  }>;
  branchUtxos(query: NodeBranchQuery, options?: NodeQueryOptions): Promise<NodeBranchPage>;
  branchOutputs(query: NodeBranchQuery, options?: NodeQueryOptions): Promise<NodeBranchPage>;
  explorerBlockByHeight(height: number, options?: NodeQueryOptions): Promise<NodeEnvelope & {
    readonly block?: { readonly summary: NodeAnchor & { readonly status: string; readonly time: bigint } };
  }>;
  explorerTxById(txid: string, options?: NodeQueryOptions): Promise<NodeEnvelope & {
    readonly tx?: { readonly summary: {
      readonly txid: string;
      readonly status: string;
      readonly location?: NodeLocation;
    } };
  }>;
}

function nodeBinding(binding: NodeBinding) {
  return { chain_id: binding.chainId, genesis: binding.genesis, profile_id: binding.profileId };
}

export function nodeObservation({ snapshot, coverage }: NodeObservation) {
  return {
    api_version: "1",
    snapshot: snapshot && {
      ...nodeBinding(snapshot),
      tip: snapshot.tip,
      height: String(snapshot.height),
      service_epoch: snapshot.serviceEpoch,
      generation: String(snapshot.generation),
    },
    coverage: coverage && {
      complete: coverage.complete,
      scope: coverage.scope,
      from_height: String(coverage.fromHeight),
      through_height: String(coverage.throughHeight),
    },
  };
}

export function nodeEnvelope(response: NodeEnvelope, data: unknown) {
  return { ...nodeObservation(response), snapshot_token: response.snapshotToken, data };
}

function nodeAnchor(anchor: NodeAnchor) {
  return { block_id: anchor.blockId, height: String(anchor.height) };
}

function nodeLocation(location: NodeLocation) {
  return { ...nodeAnchor(location), tx_index: String(location.txIndex) };
}

function nodeBranchMatch({ record, matchingPositions }: NodeBranchMatch, pending: boolean) {
  return {
    record: {
      txid: record.txid,
      out_idx: String(record.outIdx),
      flags: String(record.flags),
      value: String(record.value),
      has_token: record.hasToken,
      token_id: record.tokenId,
      is_burn: record.isBurn,
      has_state: record.hasState,
      branches: record.branches,
      paths: record.paths.map(path => path.map(String)),
      creation: pending && !record.creation ? null : record.creation && nodeLocation(record.creation),
      spend: record.spend ? {
        transaction: { ...nodeLocation(record.spend.transaction), txid: record.spend.transaction.txid },
        expired: record.spend.expired,
      } : null,
      tx_status: record.txStatus ?? (pending ? "unconfirmed" : "confirmed"),
      ...(record.unconfirmedSpend ? { unconfirmed_spend: {
        txid: record.unconfirmedSpend.txid,
        input_index: record.unconfirmedSpend.inputIndex,
        tx_status: record.unconfirmedSpend.txStatus,
      } } : {}),
      expiry_height: record.expiryHeight?.toString(),
    },
    ...(matchingPositions ? { matching_positions: matchingPositions } : {}),
  };
}

export function nodePage(page: NodeBranchPage) {
  return {
    items: page.items.map(item => nodeBranchMatch(item, false)),
    ...(page.unconfirmedItems ? {
      unconfirmed_items: page.unconfirmedItems.map(item => nodeBranchMatch(item, true)),
    } : {}),
    next_cursor: page.nextCursor === "" ? null : page.nextCursor,
    exhausted: page.exhausted,
  };
}

export function nodeBlock(response: Awaited<ReturnType<LotusNodeChronikClient["explorerBlockByHeight"]>>) {
  const summary = response.block?.summary;
  return nodeEnvelope(response, summary && {
    ...nodeAnchor(summary), status: summary.status, time: String(summary.time),
  });
}

export function nodeReceipt(response: Awaited<ReturnType<LotusNodeChronikClient["explorerTxById"]>>) {
  const summary = response.tx?.summary;
  return nodeEnvelope(response, summary && {
    txid: summary.txid, status: summary.status,
    location: summary.location && nodeLocation(summary.location),
  });
}

export function nodeStatus(status: Awaited<ReturnType<LotusNodeChronikClient["status"]>>) {
  return {
    api_version: "1",
    ready: status.ready,
    binding: status.binding && nodeBinding(status.binding),
    indexed_anchor: status.indexedAnchor && nodeAnchor(status.indexedAnchor),
    authoritative_anchor: status.authoritativeAnchor && nodeAnchor(status.authoritativeAnchor),
    capabilities: status.capabilities,
  };
}

export function nodeHttpError(error: unknown) {
  return error instanceof Error
    ? error as Error & { status?: number; code?: string; details?: NodeObservation }
    : undefined;
}

export async function readNode<T>(request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (error) {
    const response = nodeHttpError(error);
    if ((response?.status === 409 && response.code === "stale_snapshot") ||
        (response?.status === 503 && response.code === "index_unavailable")) {
      throw new LotusSnapshotExpired();
    }
    throw error;
  }
}
