# Lotus V2 Testnet Quickstart Kit (`tools/testnet-quickstart`)

Turnkey local 3-node Lotus V2 regtest cluster with **embedded Chronik (`libmdbx`)**, **SQLite native wallets**, **V2 134-byte header & v7 transaction inspector**, **interactive Transaction & Atomic Batch Sender**, **Lotus V2 `.lotus` Contract Compiler Studio**, and **Explorer V2 (`explorer`)**.

---

## 1. Prerequisites

- Built `lotusd` and `lotus-cli` binaries with Chronik and native wallet payments (either in `build/src/` or specified via `LOTUS_BIN_DIR=/path/to/build/src`).
- Node.js 20+ (`node` and `npm`).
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
6. Runs a wallet payment, a wide-integer contract spend, a Hashlock spend, and a token mint and transfer. It mines a block to confirm the transactions.

---

## 3. Web Interfaces

| Interface | URL | Highlights |
|---|---|---|
| **Lotus V2 Workbench & Studio** | `http://127.0.0.1:32180` | Live 3-node cluster status, 134-byte V2 header inspector (`TxRoot`, `StateRoot`, `SubtreeA`), 50/25/25 coinbase split bar, 1-click Tx & Batch Burst sender, Block/Tx/UTXO inspector, and interactive `.lotus` Contract Compiler Studio |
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
Compiles `Hashlock.lotus`, shows its script and branch hash, funds it from the first node's wallet, and spends it with the matching preimage. The contract demos use Chronik's quoted fees and the shared transaction planner.

---

## 5. Teardown & Disk Hygiene

When finished, stop all nodes and servers and delete the temporary `/private/tmp/lotus-v2-e2e-run-*` data directory with a single command:

```bash
./tools/testnet-quickstart/stop-and-clean.sh
```
