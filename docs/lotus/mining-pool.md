# Lotus built-in mining pool protocol

The node has a mining pool built in. It hands out jobs over JSON-RPC and HTTP, accepts shares, and pays its workers directly in the coinbase of each block it finds, from the shares it has kept and not yet paid. It holds no funds. Block proof of work and validity follow the [block rules](blocks.md); see also the [GPU mining guide](guides/mining.md).

The node implements the pool in `src/node/mining_pool.cpp`, `src/node/pool_payout.cpp`, `src/rpc/mining.cpp` and `src/httprpc.cpp`.

## Hash display order

- Standalone hashes in text forms — `prev_block_hash`, `block_hash`, `share_hash`, and `coinbase_outputs[].branch_root` — follow the node's standalone text hash order: byte-reversed (`reverse-native`) on mainnet, regtest, and nodes from `d77e93ddce` onward, and raw digest order (`native`) on `preview.7` live testnet until upgraded via `rpc_genesis_byte_order`. The two targets remain most-significant-digit-first numbers.
- Binary structures and domain constants — `header_hex`, `coinbase_tx_hex`, `script_hex`, `body_hash`, and `chain_id` — stay in raw bytes.

## Transport

The authenticated node JSON-RPC interface exposes these methods. The table gives positional parameters in order.

| Method | Parameters | Result |
| --- | --- | --- |
| `getminingjob` | `worker_id` defaults to `"default"`. Optional `longpoll` is a boolean and defaults to false. Optional `message` is a string for the coinbase (see [Coinbase message](#coinbase-message)). | Job object. Long poll waits for a change of the active tip or shutdown, up to 15 seconds, before requesting a job. |
| `submitminingshare` | `job_id`, `worker_id`, `nonce`, optional `ntime`. | Share result. Omitted or null `ntime` keeps the job time. |
| `getpoolinfo` | None. | Pool status and configuration. |
| `getpoolworker` | `worker_id`. | Worker status and an observation of pool activity. |

- The daemon also serves three routes on its RPC HTTP listener.
- The listener's IP access policy applies to them.
- The route handlers do not run the JSON-RPC authentication check.
- They send wildcard CORS response headers.
- Treat access to this listener as operator-controlled.
- The pool registers the three routes below on `-publicbind`. Check routing separately if the listener also uses a fallback.

| Method and path | Request | Response |
| --- | --- | --- |
| `GET /pool/jobs` | Optional query parameters, below. Send `Accept: text/event-stream` to request SSE. | Job object. SSE returns one `event: job` frame with the same JSON object on the `data:` line, then ends the response. |
| `POST /pool/submit` | JSON object with `job_id` and `nonce`. Use `worker` or `worker_id` to identify the worker. The first string value wins, otherwise `default`. Optional `time` takes precedence over `ntime`. The handler tries `ntime` only when parsing `time` returns false and keeps the job time when both return false. | Same share result as RPC. HTTP 200 means the request reached share validation. Read `accepted` and `block_found` separately. |
| `GET /pool/stats` | Optional `worker` or `worker_id` query parameter. | Without a worker, pool-wide status, as in `getpoolinfo`. With one, that worker's status, as in `getpoolworker`. |

The node matches the path exactly and passes a query string to the handler. `/pool/jobs` reads these parameters:

| Parameter | Meaning |
| --- | --- |
| `worker`, `worker_id` | Worker string. `worker` wins. An empty value means `default`. |
| `longpoll` | `1` or `true` waits for a change of the active tip before building the job. |
| `timeout_ms` | Long-poll wait in milliseconds, clamped to 10 through 30,000. Default 15,000. The server adds up to 10% jitter in either direction and clamps again. |
| `sse`, `format` | `sse=1`, `sse=true` or `format=sse` selects SSE as `Accept: text/event-stream` does. |
| `message` | Optional bytes, at most 1,024, percent-encoded (`+` is a space), for the coinbase of a block found on the job. See [Coinbase message](#coinbase-message). Absent or empty asks for none. |

### Errors

- The routes accept `OPTIONS`. An unsupported method receives HTTP 405.
- A disabled or unavailable pool returns HTTP 503 with a JSON body `error` of `mining-pool-disabled` or `mining-pool-unavailable` and a `code` of `disabled` or `unavailable`. The named RPCs return an RPC error in those cases.
- While the node is in initial block download, `/pool/jobs` returns HTTP 503 with `Retry-After: 10` and a `code` of `initial_sync`; `getminingjob` returns `RPC_CLIENT_IN_INITIAL_DOWNLOAD`.
- When the chain moves while a job is being built, the request is to be retried: `getminingjob` returns error code -28 (`RPC_IN_WARMUP`), and `/pool/jobs` returns HTTP 503 with `Retry-After: 1` and a `code` of `retry`. Ask again.
- The node does not limit how many requests an address makes to the pool routes. A web server in front of a pool may: the public seed limits `/pool/stats` and answers HTTP 429 past its limit.
- `POST /pool/submit` refuses a body larger than 4,096 bytes (`POOL_MAX_SUBMIT_BODY`) with HTTP 413 and a `reason` of `body-too-large`.
- Invalid submit JSON, job ID or nonce return HTTP 400 with `accepted: false` and a `reason` of `invalid-json`, `invalid-job-id` or `invalid-nonce`.
- Other exceptions return HTTP 500. RPC parse failures return an RPC error. A share rejection is a normal result object.

### Enabling the pool

- The pool exists only on a node that runs with `-server=1`. It is on by default there, and `-miningpool=0` turns it off.
- The Lotus Node browser wallet uses these JSON-RPC methods through its application RPC client ([browser pool client](../../wallets/node-pwa/src/lib/browser-pool-miner.js)).

## Worker and job identity

- A worker ID is a string. The full string identifies its share target, counters and nonce prefix. The empty string resolves to `default`.
- An address worker supplies a native address for the active network, optionally followed by `.rig` or another suffix. The part before the first dot selects the native output policy. Distinct full IDs may pay the same policy.
- Job creation and share submission accept only a well-formed native address for the active network when resolving the worker payout.
- The reserved `default`, `sub:<label>`, and simple symbolic labels pay the operator's configured pool address. A symbolic label has fewer than 40 characters, has no dot or colon, uses letters, digits, underscores or hyphens, and is not hex according to the daemon's `IsHex` check.
- Pool jobs and worker IDs are local to one daemon. The worker ID is a payout selector and accounting label. The submit handler uses the submitted worker's record and prefix.
- Any number of rigs may use one worker ID, each on a job of its own. No two jobs have the same header, so rigs that share a nonce prefix never search the same work. They also share one set of statistics; give each rig a label of its own to see them apart. When the memory for jobs is full, rigs with a label each also keep their jobs better than rigs that share one.
- A job slot holds the frozen block template and coinbase.

| Job fields | Representation and meaning |
| --- | --- |
| `protocol`, `worker_id`, `height` | The integer `1`, resolved worker string, candidate block height as an integer. |
| `job_id`, `job_id_num` | Decimal string and JSON integer views of the same unsigned 64-bit identifier. Use the string for exact round trips through JavaScript. IDs start at 1. Each job accepts up to 64 shares. Jobs expire after two minutes. The pool can forget one earlier when its 64 MiB for jobs are full, the oldest of whoever has the most: a worker ID with an accepted share, or the address that workers without one pay. Workers without an accepted share displace only each other when they take more than an eighth of that memory. That eighth is safe from one worker ID with a share, however much it asks for, but not from many. |
| `header_hex`, `header` | Identical lowercase hex encodings of the serialized 134-byte header. |
| `prev_block_hash`, `body_hash`, `chain_id` | Parent in RPC display order, raw body commitment bytes, and raw chain-ID bytes, respectively, all as hex. Use header bytes 0-31 as the raw parent input to proof of work. |
| `bits`, `time` | Eight hex digits for the compact target scalar and an integer Unix timestamp in seconds. The corresponding header bytes are little-endian. |
| `nonce_prefix`, `nonce_prefix_hex` | 24-bit prefix as an integer and six hex digits. The issued header nonce is the prefix shifted left by 40 bits. |
| `share_target`, `network_target`, `target` | 32-byte targets in integer display order, as 64 hex digits. `target` aliases `share_target`. The network target is decoded from compact `bits`. |
| `coinbase_tx_hex`, `coinbase_outputs` | Version-7 coinbase serialization and ordered output descriptions. Each description has integer `value_sats` in atomic units, `script_hex` containing the native wire output bytes for the amount and branch/path policy, and `branch_root` in standalone text hash order (byte-reversed on `reverse-native` nodes; raw digest order on `preview.7`). |
| `operator_fee_bps`, `operator_address`, `operator_commission_sats`, `worker_reward_sats` | Commission basis points, operator address or empty string at zero basis points, commission atoms, and total atoms the coinbase pays to workers in this job. |
| `message_included`, `message_max_bytes` | Present only when the request carried a message: whether the job's coinbase carries it, and the most bytes a message may be (1,024). |

A new worker takes the next 24-bit prefix, counting up from 1; the prefix wraps and skips 0. A worker's first share target is the network's proof-of-work limit (on regtest, a target that is 75% of the hash space). The target then follows the worker's last eight share intervals: it tightens by up to 75% on mainnet and testnet (15% on regtest) when the average interval is under 80% of `-pooltargetspacing`, and loosens by 15% to 100% when it is over 125%, never above its first value and never below the network limit shifted right by 32 bits (6 on regtest).

### Coinbase message

A worker may send a message with its job request: the `message` query parameter of `/pool/jobs`, or the third parameter of `getminingjob`. The pool pushes its bytes, unchanged, as the last data push of the job's coinbase data, after the block height, `OP_0` and the job's 16-byte tag. A block found on that job carries the message; the explorer shows a push that is readable text as the block's coinbase message.

- A message may be at most 1,024 bytes (`POOL_MAX_MESSAGE_BYTES`). This is a pool rule; the consensus limits (coinbase data of at most 8,192 bytes, a coinbase of at most 10,000 bytes) are unchanged.
- A message of up to 1,024 bytes always goes in. When the payouts leave too little room, the job pays fewer workers: the payout rule (see [Who is paid](#payout-calculation)) runs with just enough fewer worker outputs, at most 23 fewer (each takes about 45 bytes). The rule itself picks who is paid with fewer outputs, the most unpaid work first, so those left out are the ones it would have reached last; no new choice is made. The worker reward is the same, split among those paid; the workers left out keep their unpaid work, and later blocks pay it as usual.
- A longer message is left out, and the job is handed out without it (`message_included: false`, with `message_max_bytes`). The pool does not shorten it.
- A request without a message gets the job it got before, with no message fields.

## Work and submission

- Check the chain and proof-of-work descriptor from `getchainconfig` before mining.
- Use the chain ID, 134-byte layout, and tagged BLAKE3 construction specified in the [header rules](blocks.md#headers) and [Serialization formats](serialization.md).
- The job lets the miner keep the template body unchanged and search the low 40 nonce bits under its assigned prefix.
- In the serialized header, the compact target occupies bytes 32-35, time occupies bytes 36-41, and the nonce occupies bytes 42-49, all little-endian.
- The numeric proof-of-work digest is the block ID interpreted as an unsigned little-endian 256-bit integer, with an inclusive target comparison.
- RPC display order reverses the raw digest bytes.

- Submit the issued decimal job string and the same worker ID.
- Send the nonce (and `ntime`, and `job_id`) as an unsigned decimal string, as `0x` followed by hex digits, or as a JSON integer where the caller can preserve all bits.
- A string without `0x` that holds only digits is decimal; a string without `0x` that holds any of the letters a to f is read as hex.
- Always prefix hex with `0x`.
- Keep the original time unless rolling it deliberately.
- If rolling time, hash and submit the same unsigned 48-bit timestamp.
- Time must be between the job time and 60 seconds later, inclusive.
- Candidate blocks must pass ordinary block time validation, and the job's compact target remains fixed.

- The daemon checks the share target issued with the job. A job target is never harder than its network target.
- An intervening accepted share can change the target for later jobs.
- Fetch fresh work after a share or a tip change.
- Each job accepts the submitting worker's assigned prefix or an all-zero high 24-bit prefix.
- Each job tracks accepted shares by time and nonce.
- Job IDs and nonce records live in memory: they restart from 1 with the node, so fetch a new job after reconnecting.

| Result field | Meaning |
| --- | --- |
| `accepted`, `reason` | Share acceptance and a reason string: `accepted` on success. Rejections are `job-not-found` for an absent, stale, full or differently owned job, `time-out-of-range`, `duplicate-share`, `nonce-prefix-mismatch` and `high-hash`. |
| `block_found`, `block_hash` | `block_found` is true only if this share's block joined the active chain during the same call; `block_hash` is then its hash and otherwise null. A share block may be held (see real-time targeting) or lose to another block. Check the chain separately for confirmation. |
| `share_hash`, `share_target` | Computed digest, when available, and target in integer display order. On an accepted share, `share_target` reflects the worker target after any vardiff adjustment. |
| `accepted_shares`, `rejected_shares` | Per-worker counters. |
| `newsletter_credits_usd_cents`, `subscription_unlocked` | Daemon-local subscriber work telemetry and an eligibility flag. The fields convey no account settlement. |

`accepted: true, block_found: false` can mean a share met only the share target, that its block is held for the real-time target, or that its block did not join the chain. An accepted share is unpaid work either way.

## Payout calculation

The node creates a version-7 coinbase and computes its transaction and state commitments before issuing work. The outputs and values are visible in the issued coinbase, and the coinbase of a block the pool finds is the coinbase of the job that found it.

- The pool pays workers directly in the coinbase of each block it finds, and that is all it does with money.
- It holds no funds and owes none.
- What it keeps is work: the shares it has not paid.
- A share is kept until a block pays for it, and it is paid once.
- A share's weight is its difficulty: the proof-of-work limit divided by the share target, in units of 1/65536 (at least one unit, at most 2^48).
- A recipient is a payout address; all workers of one address are one recipient.
- A round is the work between two blocks of the pool.

- `-server` enables the RPC service. The built-in pool defaults to enabled
  with it and can be disabled with `-miningpool=0`. Job generation requires
  a valid native `-pooladdress` for the active network, including for
  address workers. The address receives fallback payouts. The target adapts
  from recent share intervals toward `-pooltargetspacing` seconds, default
  five.
- Commission is set by the operator with `-poolfeepercent` from 0 to 100,
  at most two decimal places, default 5. It is
  `floor(miner_atoms * fee_bps / 10,000)` of the miners' part of the
  coinbase, which is what is left after the staking reward winner and the
  treasury slate take their shares. A commission under the block's dust
  limit is not taken. It is paid to `-poolfeeaddress`, or, without one, to the
  network's fund address; a treasury vote never moves it. The rest is the
  worker reward `R`. A pool with a nonzero fee and no usable fee address
  creates no jobs.
- Configuration freezes on the first worker or job; a change needs a node
  restart, and jobs already issued keep their outputs and fee terms.

A coinbase is limited to 10,000 bytes and 256 outputs, which leaves room for about 217 worker outputs beside the fee, the staking reward and the treasury. For a job with worker reward `R` and room for `N` worker outputs:

1. **Payment.** The block pays each recipient for one eighth of its own
   unpaid work, rounded up and taken from its oldest. The payment is
   `floor(R * weight / total)` by the weight paid for.
2. **When they do not all fit.** When there are more recipients than `N`,
   those with the most unpaid work are paid (of equals the one whose work is
   oldest, then the lowest address root). The others keep all their work.
3. **Dust.** A recipient whose payment would be less than the dust limit is
   paid for all its work instead. If that is still less, it is not paid and
   keeps its work.
4. **Remainder.** The few atoms the division leaves go to the recipient
   with the most work paid (of equals, the lowest address root).

While all recipients fit, each is paid in proportion to its work, whether it uses one address or many. When they do not:

- Everyone who mines on is paid, but the smaller a miner is the longer it waits. In the node's simulations 1,000 equal miners have all been paid within about 34 pool blocks. A miner with a tenth of the work of each of 1,000 others waited up to 365.
- A miner that stops while more than 217 others have more unpaid than it does is not paid until they no longer do.
- Splitting work across addresses gains a miner with 5% of the pool up to 1.02 times, and one with 90% up to 1.20 times.

Timing pays a little. A share found while little work is unpaid is paid more, and the unpaid weight is public. In the node's simulations a miner that mines only while the unpaid work is below 80% of the usual is paid 1.18 times what a steady miner is for the same work, for the 22% of the time that this is so; one that waits for 60% is paid 1.31 times, for 3% of the time. The steady miners bear it.

The worker outputs sum to exactly `R`, each is at least the dust limit, and the coinbase is never over its size or output limit. A job is always created, however many workers there are. When the pool has no unpaid work that can be paid, the job pays the worker asking for it. When `R` itself is below the dust limit no worker is paid and the coinbase does not claim it.

- An accepted share adds its weight to the unpaid work of its recipient, to be paid by **later jobs**; the share that seals a job cannot change that job's outputs.
- The work a block pays for is taken from the unpaid shares when the block is on the chain, and not before.
- A block that is reorganised out gives its work back; jobs that found no block, and blocks found by others, change nothing.
- After 100 blocks (when its coinbase matures) a pool block is final.
- Subscriber work (`sub:` workers) adds 25 telemetry cents per unit of accepted weight and pays the pool address like any symbolic worker.

### What is kept, and what can be lost

- Unpaid shares are kept by recipient and round, as weights.
- They are written to `pool_unpaid_shares.dat` in the node's data directory when the pool finds a block, when the chain changes under one of its blocks, on shutdown, and otherwise at most every 30 seconds; a crash can lose the shares of the last 30 seconds.
- The file has a version and a checksum and is replaced whole.
- A node does not start its pool on a file it cannot read: restore the file, or move it away to start with no unpaid shares.
- Jobs, workers, counters and nonce records are not kept and start again after a restart.

What is kept is bounded:

- A recipient's work is kept by round for 16 rounds; later shares join its
  newest round.
- At most 16,384 recipients have unpaid work. When they do, a share of a new
  recipient takes the place of the recipient with the least unpaid work if
  it weighs more than that work, and is not recorded if it does not.
- Work older than 128 pool blocks is dropped if all its recipient has unpaid
  is still worth less than the dust limit.
- Total unpaid weight stays below 2^62.

Unpaid shares are a claim on blocks the pool has yet to find. If the pool stops finding blocks, they are never paid: there is nothing to pay them from. If a miner leaves and the pool goes on, its unpaid work still counts: the pool's blocks keep paying it as they pay every other recipient, those owed most first when a block has no room for all, and only the small-amount and 16,384-recipient rules above can drop it. The miners of a pool that ends lose its unpaid work.

## Real-time targeting

A node with a finalized tip holds every new block to a real-time target as well as to the network target: the block's hash must not exceed a target that starts far below the network's and grows with the seconds since the node received the block's parent. A block that arrives too soon for its hash is parked.

- The pool asks the node's own rule before it submits a block.
- A share that meets the network target and the real-time target is submitted at once.
- A share that meets the network target only is held: the pool keeps the block with the lowest hash found on the current tip (for blocks on different parents, the one from the newer job) and submits it in the second the real-time target reaches that hash, which it checks every second and on every share.
- If another block becomes the tip first, the held block is dropped; its shares stay unpaid for later pool blocks.
- A held block is not kept across a restart.
- `-enablertt=0` turns the rule off for the node and the pool together.

The share is accepted and counted whether or not its block is held. The reply says `block_found` only if that share's block joined the chain in the same call. A held block shows as `block_held` in pool status; when the chain has the block, `blocks_found` and the finder's `worker_blocks_found` go up.

## Statistics

Pool status (`getpoolinfo`, `GET /pool/stats`) includes `enabled`, `payout_ready`, `payout_error`, `pool_address`, `operator_fee_bps`, `operator_address`, `active_operations`, `active_workers`, `pool_hashrate`, `blocks_found`, `block_held`, `total_accepted_shares`, `total_rejected_shares`, `total_work`, `unpaid_recipients`, `unpaid_weight`, `payout_round` and `target_spacing_sec`. `unpaid_recipients` is how many addresses have unpaid work; `unpaid_weight` is its total weight, a decimal string because it can be too large for a client that reads JSON numbers as doubles; `payout_round` is how many of the pool's blocks have paid. `active_workers` counts worker records, and hashrates estimate work from targets and observed share intervals.

- Worker status (`getpoolworker`, `GET /pool/stats?worker=`) includes `worker_id`, `nonce_prefix`, `share_target`, `accepted_shares`, `rejected_shares`, `last_share_time` (see below), `worker_blocks_found`, `cumulative_work`, `estimated_hashrate`, `is_newsletter_subscriber`, `newsletter_credits_usd_cents`, `subscription_unlocked`, plus the pool-wide observations `active_workers`, `pool_hashrate`, `blocks_found` and `unpaid_recipients`.
- Known workers also return `nonce_prefix_hex`.
- `last_share_time` is when the worker's last accepted share arrived, in seconds since the epoch. It is left out for a worker without an accepted share, and for one the pool has forgotten, two minutes after it last asked for a job.
- It also returns `unpaid_weight`, a decimal string, the unpaid weight of the worker's address; and, once the pool has built a job, `paid_next_block`, whether a block found now would pay that address, and `expected_payment_sats`, how much, on the terms of the last job. When a job on the same tip pays fewer workers to make room for a message, `paid_next_block` is true only if that job would pay the address too, and `expected_payment_sats` is the smaller of the two payments.
- These change with every share the pool accepts.
- An unseen worker returns zero work and counters, a nonce prefix of 0 and the initial share target.
- Reading its stats leaves it unregistered.

## Implementation references

| Path | Scope |
| --- | --- |
| `src/rpc/mining.cpp`, `src/httprpc.cpp`, `src/httpserver.cpp` | Pool RPC methods and HTTP handlers, exact path dispatch, listener access policy. |
| `src/node/mining_pool.cpp`, `src/node/mining_pool.h` | Job and share validation, pool configuration, fee, held block, statistics. |
| `src/node/pool_payout.cpp`, `src/node/pool_payout.h` | The payout rule, unpaid work, reorganisation handling and the unpaid shares file. |
| `src/node/miner.cpp` | `SplitCoinbaseClaim` and `SetCoinbaseOutputs`, which build the coinbase outputs. |
| `doc/mining-pool.md` | The node's own description of the pool, with simulations of the payout rule. |
