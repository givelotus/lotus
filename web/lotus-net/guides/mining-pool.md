If you have run a Bitcoin or Bitcoin Cash mining pool before, Lotus differs in one important way: you cannot port a Stratum v1 extranonce loop directly onto Lotus.

That follows from how Lotus commits to UTXO state in every block header. In place of Stratum, `lotusd` has a **mining pool built in**. It hands out jobs, counts shares and pays workers directly in the coinbase of each block it finds, over HTTP and JSON-RPC. There is no separate pool program to install or run.

The public pools at `https://mainnet.lotus.net` and `https://testnet.lotus.net` are this same pool, running in ordinary nodes.

## Why Stratum v1 extranonce does not carry over

A Lotus block header is **134 bytes** long, with a **64-bit little-endian nonce at byte offset 42** and a 3-stage tagged BLAKE3 proof-of-work hash (`BodyHash` -> `WorkHash` -> `BlockID`).

In Bitcoin, miners mutate an extranonce inside the coinbase transaction when they run out of 32-bit nonce space. Lotus pool work is **header-only** instead:

- `lotusd` builds the complete block, including the coinbase, and hands the worker a finished header. The worker changes nothing but the nonce.
- The pool gives each worker a **24-bit nonce prefix**, which leaves a **40-bit nonce space per worker** per job (about 1.1 trillion nonces).
- A worker that runs out of nonces asks for a new job.

## Turn the pool on

The pool starts with the node whenever the RPC server is enabled, and it is on by default. It hands out jobs once it has a payout address. In `lotusd.conf`:

```ini
server=1
pooladdress=YOUR_XPI_ADDRESS
```

The pool options in the 20.0.0 node are:

| Option | Default | What it does |
|---|---|---|
| `-miningpool=<0\|1>` | `1` | Enables the built-in pool when the RPC server is enabled. `0` turns it off. |
| `-pooladdress=<addr>` | none | Address for this network that is paid for workers that name no address of their own. Required: without it the pool hands out no jobs. |
| `-poolfeepercent=<percent>` | `5` | Fee taken from the miners' part of each coinbase. `0` to `100`, with at most two decimal places. |
| `-poolfeeaddress=<addr>` | the network's fund address | Address the fee is paid to. |
| `-pooltargetspacing=<sec>` | `5` | Seconds between shares that the pool aims for when it adjusts each worker's share difficulty. |
| `-poolmaxlongpoll=<n>` | `4096` | How many `/pool/jobs` requests may wait for the next block at once. Past that, a waiting request gets the current job immediately. |

Pool settings are fixed once the first worker asks for a job. To change them, restart the node. Publish your fee: workers can read it, and the fee address, in the pool statistics and in every job.

`getpoolinfo` and `/pool/stats` report `payout_ready` and, when the pool cannot pay, the reason in `payout_error`.

## Worker IDs and payout addresses

A worker ID says who is paid:

- **`address`** pays that address.
- **`address.label`** pays that address and names the rig, as in `YOUR_XPI_ADDRESS.rig01`. All workers of one address are paid together.
- **A plain label** such as `rig01` (letters, digits, `_` and `-`) pays the pool's `-pooladdress`. Use it for your own rigs.

The address must be an ordinary receive address for the node's network: it starts with `xpi1p` on mainnet and `txpi1p` on testnet. A payment code, which starts with `xpi1z`, is refused, and so is an address for another network. A worker ID is at most 128 bytes.

## How workers are paid

The pool pays workers directly in the coinbase of each block it finds. It holds no funds and keeps no balances. What it keeps is the work it has not paid yet, as share weights, in `pool_unpaid_shares.dat` in the node's data directory.

- A share's weight is its difficulty.
- Each block the pool finds pays every address for one eighth of its own unpaid work, in proportion to weight.
- A coinbase has room for about 217 worker outputs. When more addresses than that are owed, those that have waited longest since their last payment go first. The others keep all their work and are paid by a later block.
- When one eighth would be less than the dust limit, the address is paid for all its work instead. A payment below the dust limit is not made. The work stays unpaid and waits for more, and expires only if it is still below the dust limit after 128 pool blocks.
- Unpaid work is a claim on blocks the pool has yet to find. If a pool stops finding blocks, its unpaid work is never paid.

Coinbase outputs can be spent after 100 blocks, like any other coinbase output.

## HTTP endpoints

Miners use three routes. They need no RPC username or password.

- `GET /pool/jobs?worker=<worker id>` returns a job as JSON: the 134-byte header (`header_hex`), `body_hash`, `chain_id`, `job_id`, the worker's `nonce_prefix`, `share_target`, `network_target`, and the fee terms. Add `longpoll=1` to wait for the next block before answering (15 seconds by default, 30 at most, set with `timeout_ms`), and `since_tip=<block id>` to get an answer at once when the tip has already moved. With `Accept: text/event-stream` or `sse=1` the same job is returned as a single server-sent event named `job`.
- `POST /pool/submit` takes a JSON object with `job_id`, `worker` and `nonce`, and optionally `time`. The reply says whether the share was `accepted`, the `reason` if not, and `block_found`.
- `GET /pool/stats` returns pool totals. `GET /pool/stats?worker=<worker id>` returns one worker's counters, its `unpaid_weight`, and whether the next block would pay it (`paid_next_block`, `expected_payment_sats`).

Try the last one against the public pool:

```bash
curl https://mainnet.lotus.net/pool/stats
```

While a node is still syncing, `/pool/jobs` answers HTTP 503 with `code: initial_sync`. Each client address may make 240 pool requests a minute; past that the pool answers HTTP 429 with a `Retry-After` header.

## Where the pool listens

The three routes are served in two places:

- On the **RPC port** (`10604` mainnet, `11604` testnet, `12604` regtest), to the addresses allowed by `-rpcallowip`. Localhost is always allowed. This suits your own rigs on your own network.
- On **`-publicbind=<addr>:<port>` listeners**, to anyone. Such a listener never serves JSON-RPC or the wallet, so it is the one to open to the internet or to put behind a reverse proxy.

Do not expose the RPC port itself to the internet.

If a reverse proxy sits in front of the pool, have it send `X-Forwarded-For` and name the proxy in `-trustedproxy`, so the request limit counts each miner by its own address.

## JSON-RPC interface

The same pool is available over authenticated JSON-RPC:

- `getminingjob ( "worker_id" longpoll )` returns a job.
- `submitminingshare "job_id" "worker_id" nonce ( ntime )` submits a share.
- `getpoolinfo` returns the pool totals that `/pool/stats` returns.
- `getpoolworker "worker_id"` returns one worker's statistics.
- `getchainconfig` returns the chain's parameters and proof-of-work description.

```bash
lotus-cli getpoolinfo
lotus-cli getpoolworker "YOUR_XPI_ADDRESS.rig01"
```

## Blocks found early

A node may hold a new block to a stricter target for the first seconds after its parent arrived. When a share is a block that is too early for that rule, the pool holds the block and submits it as soon as the rule allows, or drops it if another block becomes the tip first. The share is accepted and counted either way. A held block shows as `block_held` in the pool statistics.

## Stratum

`lotusd` does not speak Stratum. Miners connect with `lotus-miner-cli` or any client of the HTTP routes above. See the [solo mining guide](/guides/solo-mining/) for the miner.
