import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ChronikClient, CoreProto, LotusProto } from "../../chronik-client/dist/index.js";
import { createLotusChronikClient, LotusBroadcastRefused, LotusSnapshotExpired, reverseHex32 } from "../src/index.ts";

const base = "http://127.0.0.1:18443";
const registry = JSON.parse(readFileSync(new URL(
  "../../../../docs/lotus/network-profiles/v1.json", import.meta.url,
), "utf8"));
const regtest = registry.profiles[registry.signing_profiles.regtest];
const baseProfile = {
  chainId: regtest.signing_chain_id_hex,
  genesis: regtest.genesis_chronik_hex,
  indexProfile: "22".repeat(32),
};
const archive = JSON.parse(readFileSync(new URL(
  "../../../../tools/lotus-v2-reference/fixtures/regtest_node_blocks.json", import.meta.url,
), "utf8"));
const captured = archive.blocks[0];
// The reference block sealer gives this ID for the archived header and regtest chain ID.
const blockId = "ca266c17dd9e33975532be78bf77e11babae7395bc4cd1f1e6b085a539f3dc1b";
const headerWire = Buffer.from(captured.wire, "hex").subarray(0, 134);
const height = headerWire.readBigUInt64LE(62);
const txid = captured.txids[1] as string;
const root = "01" + "ab".repeat(30) + "cd";
const token = "snapshot-115";
const amount = 1n << 62n;
const hex = (text: string) => Buffer.from(text, "hex");

function message<T>(codec: { decode(bytes: Uint8Array): T }, fields: Partial<T>): T {
  return { ...codec.decode(new Uint8Array()), ...fields };
}

function encoded<T>(codec: { decode(bytes: Uint8Array): T; encode(value: T): { finish(): Uint8Array } },
                    fields: Partial<T>, status = 200): Response {
  return new Response(Buffer.from(codec.encode(message(codec, fields)).finish()), {
    status, headers: { "content-type": "application/x-protobuf" },
  });
}

void test("bare-node wrapper follows the captured checkpoint across typed wallet calls in both hash orders", async () => {
  for (const rpcOrder of ["reverse-native", "native"] as const) {
    const profile = { ...baseProfile, rpcOrder };
    const otherOrder = rpcOrder === "reverse-native" ? "native" : "reverse-native";
    const formatHash = (digest: string) => rpcOrder === "reverse-native" ? reverseHex32(digest) : digest;
    const expectedTxUrl = formatHash(txid);
    const expectedCheckpointHash = formatHash(blockId);
    const pendingSpendTxid = "31" + "32".repeat(30) + "33";
    let mode: "pending" | "confirmed" | "missing" | "bad-core" | "stale" |
      "changed" | "bad-receipt" | "oversized" = "pending";
    let broadcastRefused = false;
    let mempool = false;
    let invalidPending = false;
    const selectors: string[] = [];
    const queries: { route: string; cursor: string; token: string | null; includeBurn?: boolean }[] = [];
    const binding = { chainId: hex(profile.chainId), genesis: hex(profile.genesis), profileId: hex(profile.indexProfile) };
    const anchor = { blockId: hex(blockId), height };
    const coverage = { complete: true, scope: "canonical_confirmed", fromHeight: 0n, throughHeight: height };
    const view = () => ({ ...binding, tip: anchor.blockId, height,
      serviceEpoch: Buffer.alloc(16, 3), generation: mode === "changed" ? 2n : 1n });
    const envelope = () => ({ snapshotToken: token, snapshot: view(), coverage });
    const location = { ...anchor, txIndex: 1, txid: hex(txid), txhash: Buffer.alloc(32, 9) };
    const client = new ChronikClient({ baseUrl: base, coreHashOrder: rpcOrder, fetch: async (input, init) => {
      const url = new URL(String(input));
      assert.equal(url.origin, base);
      const route = url.pathname;
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("accept"), "application/x-protobuf");
      if (route === "/status") {
        return encoded(LotusProto.LotusStatusResponse, {
          ready: true, binding, indexedAnchor: anchor, authoritativeAnchor: anchor,
          capabilities: message(LotusProto.LotusCapabilities, { branches: true, outputs: true }),
        });
      }
      if (route === `/explorer/blocks/by-height/${height}`) {
        return encoded(LotusProto.LotusBlockResponse, { ...envelope(), block: message(LotusProto.LotusBlockDetail, {
          headerWire, summary: message(LotusProto.LotusBlockSummary, { ...anchor,
            prevId: headerWire.subarray(0, 32), size: headerWire.readBigUInt64LE(54),
            time: BigInt(headerWire.readUIntLE(36, 6)), status: "confirmed" }),
        }) });
      }
      if (route === "/branches/utxos" || route === "/branches/outputs") {
        assert.equal(init?.method, "POST");
        assert.equal(headers.get("content-type"), "application/x-protobuf");
        const req = LotusProto.BranchQueryRequest.decode(init?.body as Uint8Array);
        assert.deepEqual(req.anyBranch.map(bytes => Buffer.from(bytes).toString("hex")), [root]);
        const supplied = url.searchParams.get("snapshot_token");
        queries.push({ route, cursor: req.cursor, token: supplied, includeBurn: req.includeBurn });
        assert.equal(supplied, req.includeBurn && !req.cursor ? null : token);
        if (mode === "stale") return encoded(LotusProto.LotusError, { code: "stale_snapshot" }, 409);
        assert.equal(req.pageSize, 100);
        const spent = req.cursor !== "" && route === "/branches/outputs" && !req.includeBurn && !mempool;
        const pendingSpend = {
          txid: hex(pendingSpendTxid), inputIndex: 2, txStatus: CoreProto.TxStatus.TX_STATUS_FROZEN,
        };
        const record = message(LotusProto.LotusOutputRecord, {
          txid: hex(txid), outIdx: req.cursor ? 1 : 0,
          value: mode === "oversized" ? amount + 1n : amount, tokenId: Buffer.alloc(32),
          branches: [hex(root)], paths: [{ indices: [0] }], creation: location,
          expiryHeight: spent ? undefined : 50_000n,
          ...(spent ? { spend: { transaction: location, inputIndex: 0, expired: true } } : {}),
          ...(mempool && req.cursor ? { unconfirmedSpend: pendingSpend } : {}),
        });
        const unconfirmed = (byte: number, outIdx: number, frozen: boolean) => ({
          record: message(LotusProto.LotusOutputRecord, {
            ...record, txid: Buffer.alloc(32, byte), outIdx, value: 1000n,
            creation: invalidPending ? location : undefined, expiryHeight: undefined,
            txStatus: frozen ? CoreProto.TxStatus.TX_STATUS_FROZEN : CoreProto.TxStatus.TX_STATUS_UNCONFIRMED,
            unconfirmedSpend: frozen ? undefined : pendingSpend,
          }),
          matchingPositions: [0],
        });
        return encoded(LotusProto.BranchQueryResponse, { ...envelope(),
          items: [{ record, matchingPositions: [0] }], nextCursor: req.cursor ? "" : "next-page",
          exhausted: req.cursor !== "",
          ...(mempool && !req.cursor ? { unconfirmedItems: [
            unconfirmed(0x32, 2, true), unconfirmed(0x33, 3, false),
          ] } : {}),
        });
      }
      if (route === `/explorer/transactions/by-id/${expectedTxUrl}`) {
        assert.equal(url.searchParams.get("snapshot_token"), token);
        if (mode === "bad-receipt") return new Response("route missing", { status: 404 });
        if (mode !== "confirmed") return encoded(LotusProto.LotusError, {
          code: "not_in_covered_chain", snapshot: view(), coverage,
        }, 404);
        return encoded(LotusProto.LotusTxResponse, { ...envelope(), tx: message(LotusProto.LotusTxDetail, {
          summary: message(LotusProto.LotusTxSummary, { txid: hex(txid), status: "confirmed", location }),
        }) });
      }
      if (route === `/tx/${expectedTxUrl}`) {
        selectors.push(route);
        if (mode === "missing") return encoded(CoreProto.Error, { msg: `404: Transaction ${expectedTxUrl} not found in the index` }, 404);
        if (mode === "bad-core") return new Response("route missing", { status: 404 });
        return encoded(CoreProto.Tx, { txid: hex(txid) });
      }
      if (route === "/broadcast-tx") {
        assert.equal(Buffer.from(CoreProto.BroadcastTxRequest.decode(init?.body as Uint8Array).rawTx).toString("hex"), "0700");
        return broadcastRefused ? encoded(CoreProto.Error, { msg: "policy refusal" }, 400)
          : encoded(CoreProto.BroadcastTxResponse, { txid: hex(txid) });
      }
      assert.fail(`unexpected bare node request ${route}`);
    } });

    assert.throws(() => createLotusChronikClient({ url: base, nodeClient: client }), /nativeRead profile/);
    assert.throws(() => createLotusChronikClient({
      url: base, nativeRead: { ...profile, indexProfile: "" }, nodeClient: client,
    }), /nativeRead profile/);
    assert.throws(() => createLotusChronikClient({
      url: base, nativeRead: profile, nodeClient: new ChronikClient({ baseUrl: base, coreHashOrder: otherOrder }),
    }), /hash text order/);
    const indexer = createLotusChronikClient({ url: base, nativeRead: profile, nodeClient: client });
    await assert.rejects(indexer.readSnapshot!({ height: Number(height), hash: "11".repeat(32) }), /checkpoint chain/);
    const snapshot = await indexer.readSnapshot!({ height: Number(height), hash: expectedCheckpointHash });
    assert.equal(snapshot.snapshotIdentity, token);
    assert.equal(await indexer.tipHeight(), Number(height));
    assert.equal(await snapshot.blockTimestamp!(Number(height)), headerWire.readUIntLE(36, 6));
    const coins = await snapshot.listUnspent(root);
    assert.deepEqual(coins.map(c => [c.txid, c.outIdx, c.value]), [[txid, 0, amount], [txid, 1, amount]]);
    assert.deepEqual((await snapshot.listOutputs(root))[1]?.spentBy, { txid, height: Number(height) });
    assert.deepEqual(queries.map(q => [q.route, q.cursor, q.token]), [
      ["/branches/utxos", "", token], ["/branches/utxos", "next-page", token],
      ["/branches/outputs", "", token], ["/branches/outputs", "next-page", token],
    ]);
    assert.equal(await snapshot.transactionState(txid), "pending");
    mode = "confirmed";
    assert.equal(await snapshot.transactionState(txid), "confirmed");
    assert.deepEqual(selectors, [`/tx/${expectedTxUrl}`]);
    mode = "bad-receipt";
    await assert.rejects(snapshot.transactionState(txid), /receipt route unavailable/);
    mode = "missing";
    assert.equal(await snapshot.transactionState(txid), "unknown");
    mode = "bad-core";
    await assert.rejects(snapshot.transactionState(txid), /HTTP 404/);
    mode = "oversized";
    await assert.rejects(snapshot.listUnspent(root), /output amount exceeds the consensus limit/);
    mode = "changed";
    await assert.rejects(snapshot.listUnspent(root), /changed the pinned wallet snapshot/);
    mode = "stale";
    await assert.rejects(snapshot.listUnspent(root), LotusSnapshotExpired);
    mode = "confirmed";

    const payment = indexer.paymentCodeApi!;
    const status = await (await payment.fetcher(new Request(`${payment.base}/status`))).json();
    assert.deepEqual(status.binding, {
      chain_id: profile.chainId,
      genesis: formatHash(profile.genesis),
      profile_id: profile.indexProfile,
    });
    assert.equal(status.capabilities.branches, true);
    assert.equal(status.capabilities.outputs, true);
    const paymentPage = async (cursor?: string) => {
      const query = cursor ? `?snapshot_token=${token}` : "";
      return (await payment.fetcher(`${payment.base}/branches/outputs${query}`, {
        method: "POST", body: JSON.stringify({
          any_branch: [hex(formatHash(root)).toString("base64")], page_size: 100, include_burn: true, cursor,
        }),
      })).json();
    };
    const first = await paymentPage();
    assert.equal(first.snapshot_token, token);
    assert.equal(first.items[0].record.txid, expectedTxUrl);
    assert.deepEqual(first.items[0].record.branches, [formatHash(root)]);
    assert.equal(first.items[0].record.value, amount.toString());
    assert.equal(first.items[0].record.expiry_height, "50000");
    assert.equal((await paymentPage(first.next_cursor)).exhausted, true);
    assert.equal(queries.at(-1)?.includeBurn, true);

    mempool = true;
    const available = await snapshot.listUnspent(root);
    assert.deepEqual(available.map(coin => [coin.outIdx, coin.height, coin.txStatus]), [
      [0, Number(height), "confirmed"], [2, -1, "frozen"],
    ]);
    const history = await snapshot.listOutputs(root);
    assert.deepEqual(history.map(coin => [coin.outIdx, coin.txStatus, coin.unconfirmedSpend?.txStatus]), [
      [0, "confirmed", undefined], [1, "confirmed", "frozen"],
      [2, "frozen", undefined], [3, "unconfirmed", "frozen"],
    ]);
    const pendingView = await paymentPage();
    assert.deepEqual(pendingView.unconfirmed_items.map(({ record }: { record: Record<string, unknown> }) =>
      [record.out_idx, record.creation, record.tx_status]), [["2", null, "frozen"], ["3", null, "unconfirmed"]]);
    const followingPage = await paymentPage(pendingView.next_cursor);
    assert.deepEqual(followingPage.unconfirmed_items, []);
    assert.deepEqual(followingPage.items[0].record.unconfirmed_spend, {
      txid: formatHash(pendingSpendTxid), input_index: 2, tx_status: "frozen",
    });
    invalidPending = true;
    await assert.rejects(() => paymentPage(), /invalid unconfirmed output/);

    await indexer.broadcast("0700");
    broadcastRefused = true;
    await assert.rejects(indexer.broadcast("0700"), LotusBroadcastRefused);
  }
});
