import assert from "node:assert/strict";
import test from "node:test";
import {
  ElectrumBroadcastRefused,
  ElectrumRpcError,
  RELAY_NODE_REFUSED_BROADCAST,
  RELAY_UPSTREAM_ERROR,
  createElectrumIndexer,
  relayElectrumUrl,
} from "../src/index.ts";

function failingIndexer(error: Error) {
  return createElectrumIndexer({
    async listUnspent() {
      throw error;
    },
    async getHistory() {
      throw error;
    },
    async request() {
      throw error;
    },
    async broadcastTransaction() {
      throw error;
    },
  });
}

const rpcError = (code: number | undefined, message: string) =>
  new ElectrumRpcError("blockchain.transaction.broadcast", message, code);

test("relayElectrumUrl converts http/https relay URLs to ws/wss and rejects other schemes", () => {
  assert.equal(
    relayElectrumUrl("https://relay.lotus.net/", "btc"),
    "wss://relay.lotus.net/chain-rpc/btc/electrum"
  );
  assert.equal(
    relayElectrumUrl("http://127.0.0.1:8080", "bch"),
    "ws://127.0.0.1:8080/chain-rpc/bch/electrum"
  );
  assert.throws(() => relayElectrumUrl("ftp://relay.lotus.net", "btc"), /http\(s\)/);
});

test("broadcast classifies only RELAY_NODE_REFUSED_BROADCAST (-32000) as ElectrumBroadcastRefused", async () => {
  await assert.rejects(
    () =>
      failingIndexer(
        rpcError(RELAY_NODE_REFUSED_BROADCAST, "bad-txns-inputs-missingorspent")
      ).broadcast("00"),
    (err: unknown) => {
      assert.ok(err instanceof ElectrumBroadcastRefused);
      assert.equal(err.reason, "bad-txns-inputs-missingorspent");
      return true;
    }
  );

  for (const error of [
    rpcError(-32005, "hourly quota exceeded"),
    rpcError(-32003, "no Electrum upstream available"),
    rpcError(RELAY_UPSTREAM_ERROR, "upstream RPC error"),
    rpcError(undefined, "something"),
    new Error("Electrum request timed out after 30000ms"),
  ]) {
    const caught = await failingIndexer(error)
      .broadcast("00")
      .catch((e: unknown) => e);
    assert.equal(caught, error);
    assert.ok(!(caught instanceof ElectrumBroadcastRefused));
  }
});

test("hasTransaction returns false only on RELAY_UPSTREAM_ERROR (-32001) and rethrows relay/transport errors", async () => {
  assert.equal(
    await failingIndexer(rpcError(RELAY_UPSTREAM_ERROR, "upstream RPC error")).hasTransaction("ab"),
    false
  );
  for (const error of [
    rpcError(-32005, "hourly quota exceeded"),
    rpcError(-32003, "no Electrum upstream available"),
    new Error("socket closed"),
  ]) {
    await assert.rejects(
      () => failingIndexer(error).hasTransaction("ab"),
      (e: unknown) => e === error
    );
  }
});

test("listUnspent, hasHistory, transactionConfirmation, and feeRate map Electrum responses cleanly", async () => {
  const script = Uint8Array.of(0x51);
  const txid = "a".repeat(64);
  let history: { tx_hash: string; height: number }[] = [{ tx_hash: txid, height: 123 }];
  let feePerKb = 0.00012;

  const indexer = createElectrumIndexer({
    async listUnspent() {
      return [{ tx_hash: txid, tx_pos: 1, value: 42000, height: 123 }];
    },
    async getHistory() {
      return history;
    },
    async request<T>(method: string) {
      if (method === "blockchain.estimatefee") return feePerKb as unknown as T;
      return "01000000" as unknown as T;
    },
    async broadcastTransaction() {
      return txid;
    },
  });

  assert.deepEqual(await indexer.listUnspent(script), [
    { txid, vout: 1, amount: 42000n, height: 123 },
  ]);
  assert.equal(await indexer.hasHistory(script), true);
  assert.equal(await indexer.hasTransaction(txid), true);
  assert.deepEqual(await indexer.transactionConfirmation(txid, script), { height: 123 });
  assert.equal(await indexer.feeRate(), 12n);

  feePerKb = -1;
  assert.equal(await indexer.feeRate(), undefined);

  // Pending / unconfirmed / absent
  for (const pendingHistory of [
    [],
    [{ tx_hash: txid, height: 0 }],
    [{ tx_hash: txid, height: -1 }],
    [{ tx_hash: "b".repeat(64), height: 123 }],
  ]) {
    history = pendingHistory;
    assert.equal(await indexer.transactionConfirmation(txid, script), undefined);
  }

  // Malformed or duplicate entries reject
  for (const invalidHistory of [
    [{ tx_hash: txid, height: 1.5 }],
    [
      { tx_hash: txid, height: 1 },
      { tx_hash: txid, height: 2 },
    ],
  ]) {
    history = invalidHistory;
    await assert.rejects(() => indexer.transactionConfirmation(txid, script), /confirmation/);
  }
});
