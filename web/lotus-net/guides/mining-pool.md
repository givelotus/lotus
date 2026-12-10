If you have run a Bitcoin or Bitcoin Cash mining pool before, Lotus will surprise you in one important way: you cannot port a Stratum v1 extranonce loop directly onto Lotus.

That is not an oversight. It follows straight from how Lotus commits to UTXO state in every block header. The good news is that `lotusd` includes a **built-in PPLNS pool** that handles job distribution, share accounting, and direct coinbase payouts out of the box over JSON-RPC and HTTP/SSE.

## Why Stratum v1 extranonce does not carry over

A Lotus block header is **134 bytes** long, with a **64-bit little-endian nonce at byte offset 42** and a 3-stage tagged BLAKE3 proof-of-work hash (`BodyHash` -> `WorkHash` -> `BlockID`).

In Bitcoin, miners mutate an extranonce inside the coinbase transaction when they run out of 32-bit nonce space. Rebuilding the coinbase only requires hashing up a short Merkle branch to get a new `tx_root`.

In Lotus, every block header also commits to `state_root`, the prefix-compressed UTXO tree commitment after applying the block. Changing `CoinbaseData` changes the coinbase output commitment, which changes `state_root` across the UTXO tree. A GPU worker cannot cheaply recompute the UTXO tree state root on the fly.

Because of that, Lotus pool work is **header-only**:

- `lotusd` builds the complete block template once, computes `tx_root`, `state_root`, and `BodyHash`, and freezes the header body.
- The 64-bit nonce space is partitioned cleanly into a **24-bit pool prefix** and a **40-bit nonce space per worker** (`1.1 trillion` nonces per job slice per worker).
- Workers iterate their 40-bit nonce slice without ever touching coinbase transactions or rebuilding `state_root`.

## Enable the built-in PPLNS pool in `lotusd`

Start `lotusd` with the built-in mining pool enabled in `lotus.conf` (or on the command line):

```ini
miningpool=1
pooladdress=xpi1qyourpoolfeeaddress...
poolfeepercent=1.0
poolpplnswindow=1000
pooltargetspacing=5
```

Option breakdown:

- `-miningpool=1` enables the PPLNS pool engine and endpoints inside `lotusd`.
- `-pooladdress=<native_addr>` sets the native `xpi1...` address for pool fees and fallback payouts.
- `-poolfeepercent` sets the operator fee percentage taken from block rewards.
- `-poolpplnswindow=1000` sets the Pay-Per-Last-N-Shares window depth used to weight worker payouts.
- `-pooltargetspacing=5` targets one valid share every 5 seconds per connected worker when adjusting share difficulty.

## Worker IDs and direct PPLNS payouts

How you name a worker controls how payouts are routed:

- **Direct payout worker ID (`xpi1....rig`):** use your payout `xpi1...` address followed by a dot and an optional rig name (such as `xpi1qexampleaddress....rig01`). The pool credits shares directly to that address in its PPLNS window so payouts flow straight to the miner's address.
- **Plain label (`rig01`):** a plain label without a valid `xpi1...` prefix tracks hashrate and share stats under that label, while payouts fall back to the pool's configured `-pooladdress`.

## JSON-RPC interface

Pool operators and custom miner integrations can drive the built-in pool over standard JSON-RPC:

- `getchainconfig` returns the active chain parameters, ChainID, and header hashing configuration.
- `getminingjob` issues a header-only mining job with its 24-bit pool prefix, 40-bit nonce range for the worker, `BodyHash`, and share target.
- `submitminingshare` submits a found nonce for share validation and, if it meets network difficulty, immediate block submission.
- `getpoolinfo` reports live pool hashrate, active workers, current round shares, and PPLNS window state.
- `getpoolworker` returns per-worker share counts, estimated hashrate, and recent submission status.

Example check from the command line:

```bash
lotus-cli getpoolinfo
lotus-cli getpoolworker "xpi1qexampleaddress....rig01"
```

## HTTP and SSE endpoints

For low-latency job pushes without polling overhead, `lotusd` also exposes lightweight HTTP/SSE pool routes:

- `GET /pool/jobs` opens a Server-Sent Events (SSE) stream that pushes new header jobs the instant the chain tip advances or the mempool template refreshes.
- `POST /pool/submit` accepts solved share payloads over HTTP.
- `GET /pool/stats` returns JSON pool statistics for dashboards and public status pages.

Because `/pool/jobs` uses standard SSE over HTTP, you can put a reverse proxy like Caddy or nginx in front of it for TLS termination and rate limiting without needing custom TCP framing.

## Note on external Stratum TCP

An external Stratum TCP gateway protocol for Lotus is **design-only today**. If you are launching a pool now, use the built-in PPLNS pool in `lotusd` over JSON-RPC and HTTP/SSE. It already handles the header-only nonce split, share accounting, and instant template pushes cleanly.
