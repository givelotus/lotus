import assert from "node:assert/strict";
import test from "node:test";
import {
  LotusBroadcastRefused,
  LotusSnapshotExpired,
  createLotusChronikClient,
  reverseHex32,
  type LotusChronikClientLike,
  type LotusNativeReadProfile,
} from "../src/index.ts";

const ZERO_TOKEN = "00".repeat(32);
const CHAIN_ID = "11".repeat(32);
const GENESIS = "20" + "22".repeat(30) + "02";
const TIP_HASH = "30" + "33".repeat(30) + "03";
const CHECKPOINT_WIRE = "0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20";
const CHECKPOINT_RPC = reverseHex32(CHECKPOINT_WIRE);
const ROOT = "a0" + "aa".repeat(30) + "0a";
const TXID_1 = "10" + "bb".repeat(30) + "01";
const TXID_2 = "20" + "cc".repeat(30) + "02";
const SNAPSHOT_TOKEN = "snap-tok-1";

const PROFILE: LotusNativeReadProfile = {
  chainId: CHAIN_ID,
  genesis: GENESIS,
  indexProfile: "lotus-main",
  rpcOrder: "reverse-native",
};

const orderHex = (digest: string, order: "native" | "reverse-native") =>
  order === "reverse-native" ? reverseHex32(digest) : digest;

function nativeEnvelope<T>(
  data: T,
  height = "100",
  token = SNAPSHOT_TOKEN,
  order: "native" | "reverse-native" = "reverse-native"
) {
  return {
    api_version: "1",
    snapshot_token: token,
    snapshot: {
      chain_id: CHAIN_ID,
      genesis: orderHex(GENESIS, order),
      profile_id: "lotus-main",
      tip: orderHex(TIP_HASH, order),
      height,
      service_epoch: "epoch-1",
      generation: "7",
    },
    coverage: {
      complete: true,
      scope: "canonical_confirmed",
      from_height: "0",
      through_height: height,
    },
    data,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function stubChronik(overrides: Partial<LotusChronikClientLike> = {}): LotusChronikClientLike {
  return {
    async tx() {
      throw new Error("Chronik error: 404: tx not found");
    },
    async block(height) {
      return { blockInfo: { hash: TIP_HASH, timestamp: 1700000000 + height } };
    },
    async broadcastTx() {
      return { txid: TXID_1 };
    },
    ...overrides,
  };
}

void test("reverseHex32 reverses 32-byte lowercase hex and rejects malformed inputs", () => {
  assert.equal(reverseHex32(CHECKPOINT_RPC), CHECKPOINT_WIRE);
  assert.throws(() => reverseHex32("abcd"), /32-byte lowercase hex/);
  assert.throws(() => reverseHex32("AA".repeat(32)), /32-byte lowercase hex/);
});

void test("native snapshot reads support UTXOs, outputs with spentBy, hasHistory, timestamps, and tx fencing", async () => {
  let blockFetches = 0;
  const mockFetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    if (url.pathname === "/v2/explorer/v1/status") {
      return jsonResponse({
        api_version: "1",
        ready: true,
        binding: { chain_id: CHAIN_ID, genesis: reverseHex32(GENESIS), profile_id: "lotus-main" },
        indexed_anchor: { height: "100", block_id: reverseHex32(TIP_HASH) },
        authoritative_anchor: { height: "100", block_id: reverseHex32(TIP_HASH) },
      });
    }
    if (url.pathname === "/v2/explorer/v1/blocks/by-height/50") {
      blockFetches += 1;
      return jsonResponse(
        nativeEnvelope({
          height: "50",
          block_id: CHECKPOINT_RPC,
          status: "confirmed",
          time: "1700000500",
        })
      );
    }
    if (url.pathname === "/v2/explorer/v1/branches/utxos") {
      assert.equal(url.searchParams.get("snapshot_token"), SNAPSHOT_TOKEN);
      const body = JSON.parse(String(init?.body)) as { any_branch?: string[]; cursor?: string };
      assert.deepEqual(body.any_branch, [reverseHex32(ROOT)]);
      if (!body.cursor) {
        return jsonResponse(
          nativeEnvelope({
            items: [
              {
                record: {
                  txid: reverseHex32(TXID_1),
                  out_idx: "0",
                  flags: "0",
                  value: "500000",
                  token_id: ZERO_TOKEN,
                  branches: [reverseHex32(ROOT)],
                  paths: [["0"]],
                  creation: { height: "42", tx_index: "0" },
                  spend: null,
                  has_token: false,
                  has_state: false,
                  is_burn: false,
                },
              },
            ],
            next_cursor: "page-2",
            exhausted: false,
          })
        );
      }
      return jsonResponse(
        nativeEnvelope({
          items: [],
          next_cursor: null,
          exhausted: true,
        })
      );
    }
    if (url.pathname === "/v2/explorer/v1/branches/outputs") {
      const body = JSON.parse(String(init?.body)) as { any_branch?: string[] };
      assert.deepEqual(body.any_branch, [reverseHex32(ROOT)]);
      return jsonResponse(
        nativeEnvelope({
          items: [
            {
              record: {
                txid: reverseHex32(TXID_1),
                out_idx: "1",
                flags: "0",
                value: "123456",
                token_id: ZERO_TOKEN,
                branches: [reverseHex32(ROOT)],
                paths: [["0"]],
                creation: { height: "42", tx_index: "2" },
                spend: { transaction: { txid: reverseHex32(TXID_2), height: "48" } },
                has_token: false,
                has_state: false,
                is_burn: false,
              },
            },
          ],
          next_cursor: null,
          exhausted: true,
        })
      );
    }
    if (url.pathname === `/v2/explorer/v1/transactions/by-id/${reverseHex32(TXID_1)}`) {
      return jsonResponse(
        nativeEnvelope({
          txid: reverseHex32(TXID_1),
          status: "confirmed",
          location: { block_id: CHECKPOINT_RPC, height: "50", tx_index: "1" },
        })
      );
    }
    if (url.pathname === `/v2/explorer/v1/transactions/by-id/${reverseHex32(TXID_2)}`) {
      return jsonResponse(
        {
          ...nativeEnvelope(null),
          error: { code: "not_in_covered_chain" },
        },
        404
      );
    }
    throw new Error(`Unexpected request: ${url.toString()}`);
  };

  const client = createLotusChronikClient({
    url: "https://chronik.example",
    fetch: mockFetch,
    nativeRead: PROFILE,
    chronikClient: stubChronik({
      async tx(reversedId) {
        if (reversedId === reverseHex32(TXID_2)) return { block: undefined };
        throw new Error("Chronik error: 404: missing");
      },
    }),
  });

  assert.equal(await client.tipHeight(), 100);
  assert.equal(await client.blockHash(50), CHECKPOINT_RPC);
  // Timestamp was populated from blockHash(50) and cached
  assert.equal(await client.blockTimestamp!(50), 1700000500);
  assert.equal(blockFetches, 1);

  const snapshot = await client.readSnapshot!({ height: 50, hash: CHECKPOINT_RPC });
  assert.equal(snapshot.snapshotIdentity, SNAPSHOT_TOKEN);
  assert.equal(await snapshot.tipHeight(), 100);

  const utxos = await snapshot.listUnspent(ROOT);
  assert.deepEqual(utxos, [
    { txid: TXID_1, outIdx: 0, value: 500000n, height: 42, coinbase: true, txStatus: "confirmed" },
  ]);

  const outputs = await snapshot.listOutputs(ROOT);
  assert.deepEqual(outputs, [
    {
      txid: TXID_1,
      outIdx: 1,
      value: 123456n,
      height: 42,
      coinbase: false,
      txStatus: "confirmed",
      spentBy: { txid: TXID_2, height: 48 },
    },
  ]);

  assert.equal(await snapshot.hasHistory(ROOT), true);
  assert.equal(await snapshot.transactionState(TXID_1), "confirmed");
  assert.equal(await snapshot.transactionState(TXID_2), "pending");

  assert.equal(client.paymentCodeApi?.rpcGenesisByteOrder, "reverse-native");

  // Also verify native (preview.7) rpcOrder sends and parses digest-order URLs and JSON hashes.
  const nativePaths: string[] = [];
  const nativeClient = createLotusChronikClient({
    url: "https://chronik.example",
    fetch: async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      nativePaths.push(url.pathname);
      if (url.pathname === "/v2/explorer/v1/blocks/by-height/50") {
        return jsonResponse(
          nativeEnvelope({ height: "50", block_id: CHECKPOINT_WIRE, status: "confirmed" }, "100", SNAPSHOT_TOKEN, "native")
        );
      }
      if (url.pathname === "/v2/explorer/v1/branches/utxos") {
        const body = JSON.parse(String(init?.body)) as { any_branch?: string[] };
        assert.deepEqual(body.any_branch, [ROOT]);
        return jsonResponse(
          nativeEnvelope(
            {
              items: [
                {
                  record: {
                    txid: TXID_1,
                    out_idx: "0",
                    flags: "0",
                    value: "500000",
                    token_id: ZERO_TOKEN,
                    branches: [ROOT],
                    paths: [["0"]],
                    creation: { height: "42", tx_index: "0" },
                    spend: null,
                    has_token: false,
                    has_state: false,
                    is_burn: false,
                  },
                },
              ],
              next_cursor: null,
              exhausted: true,
            },
            "100",
            SNAPSHOT_TOKEN,
            "native"
          )
        );
      }
      if (url.pathname === `/v2/explorer/v1/transactions/by-id/${TXID_1}`) {
        return jsonResponse(
          nativeEnvelope(
            {
              txid: TXID_1,
              status: "confirmed",
              location: { block_id: CHECKPOINT_WIRE, height: "50", tx_index: "1" },
            },
            "100",
            SNAPSHOT_TOKEN,
            "native"
          )
        );
      }
      throw new Error(`Unexpected native request: ${url.toString()}`);
    },
    nativeRead: { ...PROFILE, rpcOrder: "native" },
    chronikClient: stubChronik(),
  });
  assert.equal(nativeClient.paymentCodeApi?.rpcGenesisByteOrder, "native");
  const nativeSnap = await nativeClient.readSnapshot!({ height: 50, hash: CHECKPOINT_WIRE });
  assert.deepEqual(await nativeSnap.listUnspent(ROOT), [
    { txid: TXID_1, outIdx: 0, value: 500000n, height: 42, coinbase: true, txStatus: "confirmed" },
  ]);
  assert.equal(await nativeSnap.transactionState(TXID_1), "confirmed");
  assert.ok(nativePaths.includes(`/v2/explorer/v1/transactions/by-id/${TXID_1}`));
});

void test("native snapshot throws LotusSnapshotExpired on HTTP 409 stale_snapshot and retries 503", async () => {
  let statusCalls = 0;
  const mockFetch: typeof fetch = async (input) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    if (url.pathname === "/v2/explorer/v1/status") {
      statusCalls += 1;
      if (statusCalls === 1) {
        return jsonResponse({ error: { code: "index_unavailable" } }, 503);
      }
      return jsonResponse({
        api_version: "1",
        ready: true,
        binding: { chain_id: CHAIN_ID, genesis: reverseHex32(GENESIS), profile_id: "lotus-main" },
        indexed_anchor: { height: "100", block_id: reverseHex32(TIP_HASH) },
        authoritative_anchor: { height: "100", block_id: reverseHex32(TIP_HASH) },
      });
    }
    if (url.pathname === "/v2/explorer/v1/blocks/by-height/50") {
      return jsonResponse(
        nativeEnvelope({
          height: "50",
          block_id: CHECKPOINT_RPC,
          status: "confirmed",
        })
      );
    }
    if (url.pathname === "/v2/explorer/v1/branches/utxos") {
      return jsonResponse({ error: { code: "stale_snapshot" } }, 409);
    }
    if (url.pathname === "/v2/explorer/v1/branches/outputs") {
      return jsonResponse({ code: "stale_snapshot" }, 409);
    }
    throw new Error(`Unexpected request: ${url.toString()}`);
  };

  const client = createLotusChronikClient({
    url: "https://chronik.example",
    fetch: mockFetch,
    nativeRead: PROFILE,
    chronikClient: stubChronik(),
  });

  assert.equal(await client.tipHeight(), 100);
  assert.equal(statusCalls, 2);

  const snapshot = await client.readSnapshot!({ height: 50, hash: CHECKPOINT_RPC });
  await assert.rejects(() => snapshot.listUnspent(ROOT), LotusSnapshotExpired);
  await assert.rejects(
    () => client.paymentCodeApi!.fetcher("https://chronik.example/v2/explorer/v1/branches/outputs"),
    LotusSnapshotExpired
  );
});

void test("broadcast classifies HTTP 400 refusals as LotusBroadcastRefused and rethrows unknown errors", async () => {
  const refusedClient = createLotusChronikClient({
    url: "https://chronik.example",
    chronikClient: stubChronik({
      async broadcastTx() {
        throw new Error("Failed to broadcast: 400: bad-txns-inputs-missingorspent");
      },
    }),
  });

  await assert.rejects(
    () => refusedClient.broadcast("deadbeef"),
    (error: unknown) => {
      assert.ok(error instanceof LotusBroadcastRefused);
      assert.equal(error.reason, "bad-txns-inputs-missingorspent");
      return true;
    }
  );

  const networkError = new Error("ECONNRESET");
  const failingClient = createLotusChronikClient({
    url: "https://chronik.example",
    chronikClient: stubChronik({
      async broadcastTx() {
        throw networkError;
      },
    }),
  });

  await assert.rejects(
    () => failingClient.broadcast("deadbeef"),
    (error: unknown) => error === networkError
  );
});

void test("legacy fallback mode queries /v2/status and /v2/branches/utxos when nativeRead is omitted", async () => {
  const mockFetch: typeof fetch = async (input) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    if (url.pathname === "/v2/status") {
      return jsonResponse({ ready: true, snapshot: { height: "88" } });
    }
    if (url.pathname === "/v2/branches/utxos") {
      return jsonResponse({
        cursor: null,
        outputs: [
          {
            record: {
              txid: TXID_1,
              out_idx: 2,
              flags: 0,
              value: "750",
              token_id: ZERO_TOKEN,
              branches: [ROOT],
              paths: [[0]],
              creation: { height: "80", tx_index: 1 },
              spend: null,
            },
          },
        ],
      });
    }
    throw new Error(`Unexpected request: ${url.toString()}`);
  };

  const client = createLotusChronikClient({
    url: "https://chronik.example/",
    fetch: mockFetch,
    chronikClient: stubChronik(),
  });

  assert.equal(client.readSnapshot, undefined);
  assert.equal(await client.tipHeight(), 88);
  assert.equal(await client.blockTimestamp!(80), 1700000080);
  const utxos = await client.listUnspent(ROOT);
  assert.deepEqual(utxos, [
    { txid: TXID_1, outIdx: 2, value: 750n, height: 80, coinbase: false },
  ]);
});
