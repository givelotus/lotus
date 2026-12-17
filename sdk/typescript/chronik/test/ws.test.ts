import assert from "node:assert/strict";
import test from "node:test";
import {
  subscribeChronikBlocks,
  validatedSameOriginChronikUrl,
  type ChronikWsConfig,
  type ChronikWsMessage,
} from "../src/index.ts";

void test("validatedSameOriginChronikUrl accepts exact same-origin http/https and rejects cross-origin", () => {
  assert.equal(
    validatedSameOriginChronikUrl("https://wallet.lotus.net", "https://wallet.lotus.net"),
    "https://wallet.lotus.net/chronik"
  );
  assert.equal(
    validatedSameOriginChronikUrl("http://127.0.0.1:4181", "http://127.0.0.1:4181"),
    "http://127.0.0.1:4181/chronik"
  );
  assert.throws(
    () => validatedSameOriginChronikUrl("https://evil.example", "https://wallet.lotus.net"),
    /same origin/i
  );
  assert.throws(
    () =>
      validatedSameOriginChronikUrl("https://wallet.lotus.net/extra", "https://wallet.lotus.net"),
    /exact http: or https:/i
  );
});

void test("subscribeChronikBlocks subscribes to blocks, forwards block/tx messages, and unsubscribes on close", async () => {
  const injectedHash = "ab" + "cd".repeat(31);
  let capturedUrl = "";
  let capturedConfig: ChronikWsConfig | undefined;
  let subscribed = false;
  let unsubscribed = false;
  let closed = false;
  const blocks: ChronikWsMessage[] = [];
  const txs: ChronikWsMessage[] = [];

  const sub = subscribeChronikBlocks({
    origin: "https://wallet.lotus.net",
    currentOrigin: "https://wallet.lotus.net",
    onBlock: (msg) => blocks.push(msg),
    onTx: (msg) => txs.push(msg),
    coreHashOrder: "native",
    clientFactory: (url) => {
      capturedUrl = url;
      return {
        ws(config) {
          capturedConfig = config;
          return {
            subscribeToBlocks() {
              subscribed = true;
            },
            unsubscribeFromBlocks() {
              unsubscribed = true;
            },
            async waitForOpen() {
              config.onConnect();
            },
            close() {
              closed = true;
            },
          };
        },
      };
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(capturedUrl, "https://wallet.lotus.net/chronik");
  assert.equal(subscribed, true);
  assert.equal(capturedConfig?.autoReconnect, false);

  capturedConfig?.onMessage({ type: "Block", msgType: "BLK_CONNECTED", blockHeight: 123 });
  capturedConfig?.onMessage({ type: "Tx", msgType: "TX_ADDED_TO_MEMPOOL", txid: injectedHash });
  capturedConfig?.onMessage({ type: "Error", msg: "ignored" });

  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]?.blockHeight, 123);
  assert.equal(txs.length, 1);
  assert.equal(txs[0]?.txid, injectedHash);

  sub.close();
  assert.equal(unsubscribed, true);
  assert.equal(closed, true);
});

void test("subscribeChronikBlocks supports explicit url option for Node/direct deployments", async () => {
  let capturedUrl = "";
  const sub = subscribeChronikBlocks({
    url: "http://127.0.0.1:8332/chronik/",
    clientFactory: (url) => {
      capturedUrl = url;
      return {
        ws(config) {
          return {
            subscribeToBlocks() {},
            unsubscribeFromBlocks() {},
            async waitForOpen() {
              config.onConnect();
            },
            close() {},
          };
        },
      };
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(capturedUrl, "http://127.0.0.1:8332/chronik");
  sub.close();
});

void test("subscribeChronikBlocks fails gracefully and reconnects with backoff when WS is unavailable", async () => {
  let attempts = 0;
  let reconnected = 0;
  let activeConfig: ChronikWsConfig | undefined;

  const sub = subscribeChronikBlocks({
    origin: "http://127.0.0.1:4181",
    currentOrigin: "http://127.0.0.1:4181",
    initialDelayMs: 15,
    maxDelayMs: 40,
    onReconnect: () => {
      reconnected += 1;
    },
    clientFactory: () => ({
      ws(config) {
        activeConfig = config;
        attempts += 1;
        return {
          subscribeToBlocks() {},
          unsubscribeFromBlocks() {},
          async waitForOpen() {
            if (attempts === 1) throw new Error("WS unavailable");
            config.onConnect();
          },
          close() {},
        };
      },
    }),
  });

  try {
    await new Promise((resolve) => setTimeout(resolve, 45));
    assert.ok(attempts >= 2, `expected reconnect attempt, got ${attempts}`);
    assert.equal(reconnected, 0);

    // Simulate drop after initial successful connection, then reconnect
    activeConfig?.onEnd();
    await new Promise((resolve) => setTimeout(resolve, 45));
    assert.equal(reconnected, 1);
  } finally {
    sub.close();
  }
});
