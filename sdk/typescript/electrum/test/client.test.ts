import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  ElectrumClient,
  ElectrumRpcError,
  toElectrumScriptHash,
  type ElectrumWebSocketLike,
} from "../src/index.ts";

class MockWebSocket implements ElectrumWebSocketLike {
  static instances: MockWebSocket[] = [];
  static failEndpoints = new Set<string>();
  static handler:
    | ((ws: MockWebSocket, msg: { id?: number; method: string; params: unknown[] }) => void)
    | undefined;

  readonly url: string;
  readyState = 0; // CONNECTING
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  sent: string[] = [];

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
    queueMicrotask(() => {
      if (MockWebSocket.failEndpoints.has(url)) {
        this.readyState = 3;
        this.onerror?.({ error: new Error(`refused ${url}`) });
        return;
      }
      this.readyState = 1; // OPEN
      this.onopen?.({});
    });
  }

  send(data: string): void {
    this.sent.push(data);
    const parsed = JSON.parse(data) as { id?: number; method: string; params: unknown[] };
    MockWebSocket.handler?.(this, parsed);
  }

  close(): void {
    this.readyState = 3;
  }

  receive(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) + "\n" });
  }

  drop(): void {
    this.readyState = 3;
    this.onclose?.({});
  }
}

test("toElectrumScriptHash computes reversed SHA-256 hex for Uint8Array and hex strings", () => {
  // Known ElectrumX test vector: P2PKH OP_DUP OP_HASH160 <20-byte zero> OP_EQUALVERIFY OP_CHECKSIG
  const scriptHex = "76a914000000000000000000000000000000000000000088ac";
  const fromHex = toElectrumScriptHash(scriptHex);
  const fromPrefixed = toElectrumScriptHash("0x" + scriptHex);
  const bytes = Uint8Array.from(scriptHex.match(/../g)!.map((b) => parseInt(b, 16)));
  const fromBytes = toElectrumScriptHash(bytes);

  assert.equal(fromHex.length, 64);
  assert.equal(fromHex, fromPrefixed);
  assert.equal(fromHex, fromBytes);
  const expected = Buffer.from(createHash("sha256").update(bytes).digest()).reverse().toString("hex");
  assert.equal(fromHex, expected);
});

test("ElectrumClient fails over across endpoints and handles JSON-RPC requests and errors", async () => {
  MockWebSocket.instances = [];
  MockWebSocket.failEndpoints = new Set(["wss://down.example:50004"]);
  MockWebSocket.handler = (ws, msg) => {
    if (msg.method === "server.version") {
      ws.receive({ jsonrpc: "2.0", id: msg.id, result: ["Fulcrum 1.9", "1.4"] });
    } else if (msg.method === "blockchain.scripthash.get_balance") {
      ws.receive({ jsonrpc: "2.0", id: msg.id, result: { confirmed: 1000, unconfirmed: 50 } });
    } else if (msg.method === "blockchain.transaction.broadcast") {
      ws.receive({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32000, message: "bad-txns-inputs-missingorspent" },
      });
    }
  };

  const client = new ElectrumClient({
    endpoints: ["wss://down.example:50004", "wss://up.example:50004"],
    pingIntervalMs: 0,
    WebSocketClass: MockWebSocket,
  });

  try {
    const version = await client.serverVersion();
    assert.deepEqual(version, ["Fulcrum 1.9", "1.4"]);
    assert.equal(client.currentEndpoint, "wss://up.example:50004");
    assert.equal(client.currentEndpointIndex, 1);

    const balance = await client.getBalance("AA".repeat(32));
    assert.deepEqual(balance, { confirmed: 1000, unconfirmed: 50 });

    await assert.rejects(
      () => client.broadcastTransaction("0xdeadbeef"),
      (err: unknown) => {
        assert.ok(err instanceof ElectrumRpcError);
        assert.equal(err.code, -32000);
        assert.equal(err.method, "blockchain.transaction.broadcast");
        assert.equal(err.serverMessage, "bad-txns-inputs-missingorspent");
        return true;
      }
    );
  } finally {
    await client.close();
  }
});

test("ElectrumClient delivers scripthash notifications and resubscribes on reconnect", async () => {
  MockWebSocket.instances = [];
  MockWebSocket.failEndpoints = new Set();
  let subCalls = 0;
  MockWebSocket.handler = (ws, msg) => {
    if (msg.method === "blockchain.scripthash.subscribe") {
      subCalls += 1;
      ws.receive({
        jsonrpc: "2.0",
        id: msg.id,
        result: subCalls === 1 ? "status-1" : "status-2",
      });
    }
  };

  const client = new ElectrumClient({
    endpoints: ["wss://node-a.example:50004", "wss://node-b.example:50004"],
    pingIntervalMs: 0,
    reconnectBaseDelayMs: 10,
    reconnectMaxDelayMs: 30,
    WebSocketClass: MockWebSocket,
  });

  const updates: (string | null)[] = [];
  const sh = "ab".repeat(32);

  try {
    await client.connect();
    const initial = await client.subscribeScriptHash(sh, (status) => updates.push(status));
    assert.equal(initial, "status-1");

    // Push notification
    MockWebSocket.instances[0]!.receive({
      jsonrpc: "2.0",
      method: "blockchain.scripthash.subscribe",
      params: [sh, "status-push"],
    });
    assert.deepEqual(updates, ["status-push"]);

    // Drop connection -> rotates to node-b, reconnects, and resubscribes
    MockWebSocket.instances[0]!.drop();
    await new Promise((resolve) => setTimeout(resolve, 40));

    assert.equal(client.isConnected, true);
    assert.equal(client.currentEndpoint, "wss://node-b.example:50004");
    assert.deepEqual(updates, ["status-push", "status-2"]);

    assert.equal(await client.unsubscribeScriptHash(sh), true);
  } finally {
    await client.close();
  }
});
