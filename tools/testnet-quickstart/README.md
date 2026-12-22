# Lotus V2 Testnet Quickstart Kit (`tools/testnet-quickstart`)

Turnkey local 3-node Lotus V2 regtest cluster with **embedded Chronik (`libmdbx`)**, **SQLite native wallets**, **V2 134-byte header & v7 transaction inspector**, **interactive Transaction & Atomic Batch Sender**, **Lotus V2 `.lotus` Contract Compiler Studio**, and **Explorer V2 (`explorer`)**.

---

## 1. Prerequisites

- Built `lotusd` and `lotus-cli` binaries with Chronik and native wallet payments (either in `build/src/` or specified via `LOTUS_BIN_DIR=/path/to/build/src`).
- Use a node build that reads and prints hashes in digest order in RPC and Chronik.
- Node.js 22+ (`node` and `npm`). The live transaction inspector uses its built-in WebSocket client.
- Install the Explorer dependencies and run `npm run build` in each of `tools/lotus-compiler`, `sdk/typescript/nakamoto`, and `sdk/typescript/chronik-client` after installing their dependencies.

---

## 2. One-Command Startup

From the repository root:

```bash
./tools/testnet-quickstart/start-testnet.sh
```

What `start-testnet.sh` does automatically:
1. Cleans up any prior quickstart session via `stop-and-clean.sh`.
2. Launches **3 `lotusd -regtest` nodes** in a temporary `/private/tmp/lotus-v2-e2e-run-<pid>` directory on high ports (`32110`–`32132`) so it never collides with production or default testnet ports:
   - **Node 0**: RPC `127.0.0.1:32110`, P2P `32111`, Chronik `127.0.0.1:32112`
   - **Node 1**: RPC `127.0.0.1:32120`, P2P `32121`, Chronik `127.0.0.1:32122`
   - **Node 2**: RPC `127.0.0.1:32130`, P2P `32131`, Chronik `127.0.0.1:32132`
3. Requires standard transactions on all three nodes, creates their wallets, and mines **115 blocks** so some mining rewards can be spent.
4. Starts the **Lotus V2 Testnet Workbench & API Server** on **`http://127.0.0.1:32180`**.
5. Starts the **Explorer V2 Server (`explorer/server.mjs`)** on **`http://127.0.0.1:32181`**.
6. Runs a wallet payment, a wide-integer contract spend, a Hashlock spend, and a token mint and transfer. It mines two blocks to allow for a payment held until the second template.

### Private single-node regtest

With a prebuilt, approved `lotusd` copy and an existing scratch directory you own:

```bash
LOTUS_BIN_DIR=/path/to/copied-binary-directory \
  ./tools/testnet-quickstart/start-testnet.sh --single-node /path/to/scratch
```

This starts one local regtest node with Chronik, standard transactions, and
peer networking disabled. It mines 115 blocks for the scratch wallet and prints
the Workbench URL and `WORKBENCH_PORT` once Chronik has indexed the chain.
Use the printed port with the companion scripts.

Press Ctrl+C to stop the node and Workbench. The data and logs stay in the
printed run directory.

### Retest with supplied endpoints

Use the [reset client retest](../../docs/lotus/client-reset-retest.md) with the
caller-provided node, Chronik, and Explorer base URLs. On the same verified
private chain, check the spent and sent totals for a block containing a token
mint and transfer. Each mint input stays in transaction order, has no resolved
coin, and still contributes to the input count. The token quantity remains
visible on the asset view and contributes zero to native totals.

On those same endpoints, keep every node connected and mine at least 22 blocks
one at a time after the last restart. On a network below the Snowstorm sample
size, a node can freeze payments once its network-size estimate covers its
peers. A restarted node takes about 19 blocks to establish an estimate.

Inspect a new payment in Workbench and Chronik before mining. Check that, with
the inspector left open, the label changes to Frozen when peers freeze it and
back to Unconfirmed if its frozen layer is dropped before it mines. Once it
mines, check for Confirmed. Disconnect Workbench from its event stream during
a status change and confirm that it reloads the payment details after
reconnecting. Record the freeze check as pending if the supplied node cannot
run Snowstorm. Allow one extra block when a newly frozen payment is held out of
the next template.

Before mining, inspect the original funding outpoint in Workbench. It should
show Unavailable to spend, and the wallet should exclude it from another
payment. On the cursorless branch query, check that incoming mempool coins are
in `unconfirmed_items` and that the funding outpoint remains present with
`unconfirmed_spend`. A core script UTXO query omits the funding outpoint while
the spend is pending. After mining, confirm the Explorer shows the recorded
spend. Quickstart sends require the fee quote's height and block ID to match the
authoritative tip.

---

## 3. Web Interfaces

| Interface | URL | Highlights |
|---|---|---|
| **Lotus Workbench & Studio** | `http://127.0.0.1:32180` | Live cluster status, 134-byte header inspector, coinbase shares from the node's template, transaction sender, and interactive `.lotus` contract compiler |
| **Explorer V2 (`explorer`)** | `http://127.0.0.1:32181` | Server-side rendered V2 block/tx/token/contract explorer backed by `/api/v1/explorer/*` envelopes |

---

## 4. Companion CLI Scripts

### Send All Demo Transaction Types + Atomic Batch Burst
```bash
./tools/testnet-quickstart/send-demo-txs.sh
```
Broadcasts:
1. Native SQLite wallet payment (`sendtoaddress`)
2. A contract spend that checks wide-integer addition, bitwise XOR, and both input amounts
3. Funding and spending a compiled `Hashlock.lotus` contract
4. Minting test tokens and transferring them to two outputs
5. Atomic batch validation (`testrawtxbatch`) and submission (`submitrawtxbatch`) + block confirmation

### Compile & Deploy a `.lotus` Contract On-Chain
```bash
./tools/testnet-quickstart/compile-and-deploy-contract.sh
```
Compiles the workbench's `Hashlock.lotus` preset for the verified regtest profile, shows its script and branch hash, funds that branch, and spends it with the matching preimage. The contract demos use Chronik's quoted fees and the shared transaction planner.

---

## 5. Teardown & Disk Hygiene

When finished, stop all nodes and servers and delete the temporary `/private/tmp/lotus-v2-e2e-run-*` data directory with a single command:

```bash
./tools/testnet-quickstart/stop-and-clean.sh
```
