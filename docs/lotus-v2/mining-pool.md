# Lotus V2 built-in mining pool protocol

This specification describes the node-owned pay-per-last-N-shares (PPLNS)
pool at the canonical daemon pin
`666033be0e222e84e845ec129e22f1597f7d3b75` and the temporary-testnet Linux
prerelease source `5808431583dd375f16b28db12c07e5cc0393ff9d`. The pool is
an application interface. Block proof of work and validity are governed
by the chain rules. [Header and mining rules](decisions/header-and-mining.md) ·
[GPU mining guide](guides/mining.md)

## Transport

The authenticated node JSON-RPC interface exposes these methods. The
table gives positional parameters in order.

| Method | Parameters | Result |
| --- | --- | --- |
| `getminingjob` | `worker_id` defaults to `"default"`. Optional `longpoll` is a boolean and defaults to false. | Job object. Long poll waits for a change of the active tip or shutdown, up to 15 seconds, before requesting a job. |
| `submitminingshare` | `job_id`, `worker_id`, `nonce`, optional `ntime`. | Share result. Omitted or null `ntime` keeps the job time. |
| `getpoolinfo` | None. | Pool status and configuration. |
| `getpoolworker` | `worker_id`. | Worker status and an observation of pool activity. |

The daemon also serves three routes on its RPC HTTP listener. These routes
use the listener's IP access policy and bypass the JSON-RPC authentication
handler. They include wildcard CORS response headers. Treat access to
this listener as operator-controlled. The native public listener does
not serve these pool routes.

| Method and path | Request | Response |
| --- | --- | --- |
| `GET /pool/jobs` | Bare path. Send `Accept: text/event-stream` to request SSE. | Job for the `default` worker. SSE returns one `event: job` frame with the same JSON object on the `data:` line, then ends the response. |
| `POST /pool/submit` | JSON object with `job_id` and `nonce`. Use `worker` or `worker_id` to identify the worker. The first string value wins, otherwise `default`. Optional `time` takes precedence over `ntime`. The handler tries `ntime` only when parsing `time` returns false and keeps the job time when both return false. | Same share result as RPC. HTTP 200 means the request reached share validation. Read `accepted` and `block_found` separately. |
| `GET /pool/stats` | Bare path. | Pool-wide status, as in `getpoolinfo`. |

These daemon pins match the complete HTTP request target against each
registered pool path, including any query string sent by the client.
Targets such as `/pool/jobs?worker=rig1`, `/pool/jobs?sse=1`,
`/pool/jobs?longpoll=true`, and `/pool/stats?worker=rig1` return HTTP 404
before the pool handler can read those options. Use authenticated
`getminingjob` for named workers or long polling, and
`getpoolworker` for per-worker statistics.

The routes accept `OPTIONS`. An unsupported method receives HTTP 405.
Disabled or unavailable pools return HTTP 503 with an `error` of
`mining-pool-disabled` or `mining-pool-unavailable`. The named RPCs
return an RPC error in those cases. Invalid submit JSON, job ID or nonce
can return HTTP 400 with `invalid-json`, `invalid-job-id` or
`invalid-nonce`. Exceptions, including some numeric conversion and
configuration failures, return HTTP 500. RPC parse failures return an RPC
error. A native share rejection is a normal result object.

The Lotus Node browser wallet consumes these JSON-RPC methods through
its application RPC client. Review of the terms in that client is
application behavior. Stratum has a separate design proposal.
[Browser pool client](../../wallets/node-pwa/src/lib/browser-pool-miner.js) ·
[Stratum design](guides/mining-stratum.md)

## Worker and job identity

A worker ID is a string and the full string identifies its share
target, counters, and nonce prefix. The empty string resolves to
`default`. An address worker supplies a native address for the active
network, optionally followed by `.rig` or another suffix. The part
before the first dot selects the native output policy. Distinct full
IDs may pay the same policy. Job creation and share submission reject
wrong-network and malformed native addresses, legacy addresses, and
script hex when resolving the worker payout. The reserved
`default`, `sub:<label>`, and simple symbolic labels pay the operator's
configured pool address. A symbolic label has fewer than 40 characters,
uses letters, digits, underscores or hyphens, and is not hex according
to the daemon's `IsHex` check.

Pool jobs and worker IDs are local to one daemon. The worker ID is
a payout selector and accounting label. The submit handler uses the
submitted worker's record and prefix. A job slot itself contains the
frozen block template and coinbase.

| Job fields | Representation and meaning |
| --- | --- |
| `protocol`, `worker_id`, `height` | `"v2"`, resolved worker string, candidate block height as an integer. |
| `job_id`, `job_id_num` | Decimal string and JSON integer views of the same unsigned 64-bit identifier. Use the string for exact round trips through JavaScript. IDs start at 1 and a 64-slot ring retains recent jobs. |
| `header_hex`, `header` | Identical lowercase hex encodings of the serialized 134-byte header. |
| `prev_block_hash`, `body_hash`, `chain_id` | Parent in RPC display order, raw body commitment bytes, and raw chain-ID bytes, respectively, all as hex. Use header bytes 0–31 as the raw parent input to proof of work. |
| `bits`, `time` | Eight hex digits for the compact target scalar and an integer Unix timestamp in seconds. The corresponding header bytes are little-endian. |
| `nonce_prefix`, `nonce_prefix_hex` | 24-bit prefix as an integer and six hex digits. The issued header nonce is the prefix shifted left by 40 bits. |
| `share_target`, `network_target`, `target` | 32-byte targets in integer display order, as 64 hex digits. `target` aliases `share_target`. The network target is decoded from compact `bits`. |
| `coinbase_tx_hex`, `coinbase_outputs` | Version-7 coinbase serialization and ordered output descriptions. Each description has integer `value_sats` in atomic units, `script_hex` containing the V2 wire output bytes for the amount and native branch/path policy, and `branch_root` in raw native byte order. |
| `operator_fee_bps`, `operator_address`, `operator_commission_sats`, `worker_reward_sats` | Commission basis points, operator address or empty string at zero basis points, commission atoms, and total atoms allocated to the worker side of this job's coinbase. |

## Work and submission

Check the chain and proof-of-work descriptor from `getchainconfig` before
mining. Use the chain ID, 134-byte layout, and tagged BLAKE3 construction
specified in [P04](decisions/header-and-mining.md). The job lets the miner
keep the template body unchanged and search the low 40 nonce bits under
its assigned prefix. In the serialized header, the compact target occupies
bytes 32–35, time occupies bytes 36–41, and the nonce occupies bytes 42–49,
all little-endian. The numeric proof-of-work digest is the block ID
interpreted as an unsigned little-endian 256-bit integer, with an inclusive
target comparison. RPC display order reverses the raw digest bytes.

Submit the issued decimal job string and the same worker ID. Send the nonce
as an unsigned decimal string or `0x` followed by hex digits in integer
order. A JSON integer also works where the caller can preserve all bits.
An all-digit string without `0x` is decimal. Keep the original time unless
rolling it deliberately. If rolling time, hash and submit the same
unsigned 48-bit timestamp. The interface currently accepts a wider parser
value and serializes only its lowest 48 bits. Candidate blocks must pass
ordinary block time validation, and the job's compact target remains fixed.

The daemon checks the worker's current share target at submission time on
these pins. An intervening accepted share can change that target. Fetch
fresh work after a share or a tip change. Each job accepts the submitting
worker's assigned prefix or an all-zero high 24-bit prefix. The job tracks
duplicates by full nonce after a share is accepted, regardless of the
submitted time. Job IDs, nonce records and prefixes may be reused after a
restart.

| Result field | Meaning |
| --- | --- |
| `accepted`, `reason` | Share acceptance and a reason string. Expected rejections include `job-not-found` for absent or evicted jobs, `duplicate-share`, `nonce-prefix-mismatch` and `high-hash`. |
| `block_found`, `block_hash` | A network-target share can seal a candidate using the job's frozen transactions. One candidate is sealed per job. The daemon attempts it only if its parent is still the active tip. The flag records a known non-invalid result after submission, with the RPC-display block hash. Otherwise the flag is false and the hash is null. Check the chain separately for confirmation. |
| `share_hash`, `share_target` | Computed digest, when available, and target in integer display order. On an accepted share, `share_target` reflects the worker target after any vardiff adjustment. |
| `accepted_shares`, `rejected_shares` | Per-worker counters. |
| `newsletter_credits_usd_cents`, `subscription_unlocked` | Daemon-local subscriber work telemetry and an eligibility flag. The fields convey no account settlement. |

`accepted: true, block_found: false` can mean a share met only the share
target, or a network-target share did not produce a reported block, such
as when its parent ceased to be the tip. An accepted share contributes
weight independently of the candidate result.

## Payout calculation

The node creates a version-7 coinbase and computes its transaction and
state commitments before issuing work. The intended output policies and
values are visible in the issued coinbase. An accepted share appends its
weight to the trailing window for **later jobs**. The share that seals a
job cannot modify that job's frozen payout outputs.

- `-server` enables the RPC service. The built-in pool defaults to enabled
  with it and can be disabled with `-miningpool=0`. Job generation requires
  a valid native `-pooladdress` for the active network, including for
  address workers. The address receives fallback payouts and commission.
- `-poolpplnswindow` counts shares and defaults to 1,000, with a minimum
  of one. The oldest entry is removed when the window grows past its
  bound. A share's weight uses `max(0.1, powLimit / shareTarget)` at
  acceptance, using the daemon's floating-point calculation. The target
  adapts from recent share intervals toward `-pooltargetspacing` seconds,
  default five.
- Commission is set by the operator with `-poolfeepercent` from 0 to 100,
  at most two decimal places, default zero. It is
  `floor(miner_atoms × fee_bps / 10,000)`. The worker portion is the
  remainder. The miner slice is derived from the block template reward
  after applicable required payees. The pinned implementations refuse a
  job when a required miner fund, staking, or treasury output lacks a
  supported native destination policy.
- The daemon sums share weights by native payout policy in order of first
  appearance in the current window. For each recipient except the last,
  it rounds the proportional worker allocation with `llround` and caps it
  at the remaining atoms. The final recipient receives the remainder.
  It omits zero worker outputs and appends a separate positive commission
  output. With an empty window, the requesting worker's payout receives
  the worker portion. If no output would otherwise be present, a
  zero-value fallback output is created.
- Subscriber work adds 25 telemetry cents per unit of accepted weight.
  Its coinbase allocation follows the configured fallback payout. An
  operator can verify the actual outputs and amounts from the coinbase
  on the accepted chain.

## Statistics and restart

Pool status includes `enabled`, `payout_ready`, `payout_error`,
`pool_address`, `operator_fee_bps`, `operator_address`,
`active_operations`, `active_workers`, `pool_hashrate`, `blocks_found`,
`total_accepted_shares`, `total_rejected_shares`, `total_work`,
`pplns_window_shares`, `pplns_window_max`, and `target_spacing_sec`.
`active_workers` counts worker records, and hashrates estimate work from
targets and observed share intervals.

Worker status includes `worker_id`, `nonce_prefix`, `share_target`,
`accepted_shares`, `rejected_shares`, `worker_blocks_found`,
`cumulative_work`, `estimated_hashrate`, `pplns_weight`,
`is_newsletter_subscriber`, `newsletter_credits_usd_cents`,
`subscription_unlocked`, plus the pool-wide observations
`active_workers`, `pool_hashrate`, `blocks_found`, and
`pplns_window_shares`. Known workers also return `nonce_prefix_hex`.
An unseen worker returns zero work/counters and the initial share target.
Reading its stats leaves it unregistered.

The job ring, accepted nonce sets, workers, vardiff, share counters, and
PPLNS payout window live in one process. Restart starts a fresh window,
so acknowledged shares lose their future payout weight. Fetch a new job
after reconnecting.
There is no durable share replay ledger or built-in sharing of payout
state between daemons. An independent pool that distributes work across
nodes owns its ledger and payout policy.

A private disposable regtest restart receipt for daemon SHA-256
`fa5177a32b1b3589300b8dfacc861f27d9a553885a56a3f6a59e2462291792e7`
and harness commit `064ca4b83f9b49e37e2c611e00ac7e04b2f1b61c` recorded
the accepted block and exact coinbase surviving graceful restart. Pool
and worker accepted-share and block counters, plus PPLNS window length,
all fell from one to zero. The receipt establishes reset and block
survival. Comparing the next-block split with an uninterrupted run is a
separate qualification for any future durable share accounting.

## Source variants

The canonical checkout's registered gitlink and the seeded prerelease
agree on the behavior described above. A separate working daemon
checkout at `38cfb7d27341ca8b2b9e6d432023095db4b565d0` changes the
unsigned parser to require explicitly prefixed hex, freezes a job's share
target with a network-target floor, and uses the revised coinbase claim
limit and transaction framing. The working checkout needs its own
qualification before those rules can describe a release.

## Implementation references

In an initialized daemon checkout with the registered pin available, use
`git -C daemon/lotusd show 666033be0e222e84e845ec129e22f1597f7d3b75:<path>`
with these paths.

| Path | Scope |
| --- | --- |
| `src/rpc/mining.cpp`, `src/httprpc.cpp`, `src/httpserver.cpp` | Pool RPC methods and native HTTP handlers, exact request-target dispatch, and listener access policy. |
| `src/node/mining_pool.cpp`, `src/node/mining_pool.h` | Job and share validation, pool configuration, payout aggregation, and in-memory state. |
| `src/node/miner.cpp`, `src/primitives/transaction.cpp` | `SetCoinbaseOutputs` rebuilds native output bytes after allocation. `CTxOut::V2ScriptPubKey` defines the encoding reported as `script_hex`. |
| `src/test/mining_pool_tests.cpp` | Wire round trip, share rejection, payout remainder, single sealing, and runtime isolation tests. |
| `test/functional/mining_pool_lifecycle.py` | RPC and HTTP pool lifecycle, default status, native public listener boundary, and per-daemon restart isolation. |
| `test/functional/mining_pool_native_payouts.py`, `test/functional/mining_pool_operator_commission.py` | Native payout and commission outputs, block inclusion, and spendability tests. |
