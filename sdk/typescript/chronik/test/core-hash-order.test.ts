import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import test from "node:test";
import {
  createLotusChronikClient,
  subscribeChronikBlocks,
  type ChronikWsMessage,
} from "../src/index.ts";

const require = createRequire(import.meta.url);
const {
  Block,
  BlockMsgType,
  Tx,
  TxFinalizationReasonType,
  TxMsgType,
  WsMsg,
  WsSub,
} = require("chronik-client/dist/proto/chronik.js");
const { WebSocketServer } = createRequire(require.resolve("chronik-client"))("ws");

const DIGEST = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
const DISPLAY = "1f1e1d1c1b1a191817161514131211100f0e0d0c0b0a09080706050403020100";
const DIGEST_BYTES = Buffer.from(DIGEST, "hex");
const MODES = [[{}, DISPLAY], [{ coreHashOrder: "native" }, DIGEST]] as const;

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}`;
}

test("the default HTTP client uses the configured order for core transaction and block hashes", {
  timeout: 5_000,
}, async (t) => {
  const requested: string[] = [];
  const server = createServer((req, res) => {
    const path = req.url ?? "";
    requested.push(path);
    res.setHeader("content-type", "application/x-protobuf");
    if (path.startsWith("/tx/")) {
      res.end(Tx.encode(Tx.fromPartial({ txid: DIGEST_BYTES, block: { height: 7 } })).finish());
    } else if (path === "/block/7") {
      res.end(Block.encode(Block.fromPartial({
        blockInfo: { hash: DIGEST_BYTES, height: 7, timestamp: 1_700_000_000n },
      })).finish());
    } else {
      res.writeHead(404).end();
    }
  });
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const url = await listen(server);
  for (const [options, expected] of MODES) {
    const client = createLotusChronikClient({ url, ...options });
    assert.equal(await client.transactionState(DIGEST), "confirmed");
    assert.equal(await client.blockHash(7), expected);
    assert.equal(await client.blockTimestamp?.(7), 1_700_000_000);
  }
  assert.deepEqual(requested.filter(path => path.startsWith("/tx/")), [`/tx/${DISPLAY}`, `/tx/${DIGEST}`]);
});

test("the hash-order option leaves injected HTTP clients on the existing contract", async () => {
  const lookups: string[] = [];
  const client = createLotusChronikClient({
    url: "https://chronik.example",
    coreHashOrder: "native",
    chronikClient: {
      async tx(id) {
        lookups.push(id);
        return { block: { height: 7 } };
      },
      async block() {
        return { blockInfo: { hash: DISPLAY } };
      },
      async broadcastTx() {},
    },
  });

  assert.equal(await client.transactionState(DIGEST), "confirmed");
  assert.deepEqual(lookups, [DISPLAY]);
  assert.equal(await client.blockHash(7), DISPLAY);
});

test("the default WebSocket client formats hashes and preserves Chronik message metadata", {
  timeout: 5_000,
}, async (t) => {
  const server = createServer();
  const sockets = new WebSocketServer({ server, path: "/ws" });
  t.after(() => {
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
  });
  sockets.on("connection", socket => {
    socket.on("message", data => {
      const subscription = WsSub.decode(data);
      if (!subscription.blocks || subscription.isUnsub) return;
      socket.send(WsMsg.encode(WsMsg.fromPartial({
        block: {
          msgType: BlockMsgType.BLK_DISCONNECTED,
          blockHash: DIGEST_BYTES,
          blockHeight: 7,
          blockTimestamp: 1_700_000_000n,
          coinbaseData: {
            coinbaseScriptsig: Buffer.of(1),
            coinbaseOutputs: [{ sats: 500n, spentBy: { txid: DIGEST_BYTES, inputIdx: 3 } }],
          },
        },
      })).finish());
      socket.send(WsMsg.encode(WsMsg.fromPartial({
        tx: {
          msgType: TxMsgType.TX_FINALIZED,
          txid: DIGEST_BYTES,
          finalizationReason: {
            finalizationType: TxFinalizationReasonType.TX_FINALIZATION_REASON_PRE_CONSENSUS,
          },
        },
      })).finish());
    });
  });
  const url = await listen(server);
  for (const [options, expected] of MODES) {
    const events: ChronikWsMessage[] = [];
    const received = Promise.withResolvers<void>();
    const capture = (message: ChronikWsMessage) => {
      events.push(message);
      if (events.length === 2) received.resolve();
    };
    const subscription = subscribeChronikBlocks({ url, ...options, onBlock: capture, onTx: capture });
    t.after(() => subscription.close());
    await received.promise;
    subscription.close();
    assert.deepEqual(events, [
      {
        type: "Block",
        msgType: "BLK_DISCONNECTED",
        blockHash: expected,
        blockHeight: 7,
        blockTimestamp: 1_700_000_000,
        coinbaseData: {
          scriptsig: "01",
          outputs: [{ sats: 500n, outputScript: "", spentBy: { outIdx: 3, txid: expected } }],
        },
      },
      {
        type: "Tx",
        msgType: "TX_FINALIZED",
        txid: expected,
        finalizationReasonType: "TX_FINALIZATION_REASON_PRE_CONSENSUS",
      },
    ]);
  }
});
