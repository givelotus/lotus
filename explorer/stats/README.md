# Lotus canonical chain statistics

This Go 1.25 service reads one native schema-3 Chronik Explorer instance and
serves daily confirmed block and transaction counts and qualified economic history. Transaction counts use
the native block `tx_count`, including reward transactions. Counts are grouped
by the block's native Unix timestamp at UTC midnight.

## Run locally

Build with `go build -o /tmp/lotus-stats .`. Create a dedicated local
PostgreSQL database for the service. Set these environment variables for all
three modes using independently recorded network identity values.

- `STATS_PROFILE` is the network profile name. It is reported with each series
  and is not part of the chain identity that the processes compare.
- `STATS_SIGNING_CHAIN` is the 32-byte signing chain ID in lowercase hex.
- `STATS_GENESIS` is the 32-byte genesis hash in native Chronik hex.
- `STATS_INDEX_PROFILE` is the 32-byte Chronik index profile ID in lowercase hex.
- `STATS_BLOCK_ONE` is the independently recorded block-one checkpoint in
  native Chronik hex. Convert an RPC display hash only when the configured
  profile says the RPC byte order is reversed.

Mainnet is the exception. Its identity is its genesis block alone: the first
block can take days to mine and can be replaced like any other, so nothing
waits for it or pins it. For the registry's mainnet profile
(`signing_profiles.mainnet`) `STATS_BLOCK_ONE` must be unset, and
`STATS_INDEX_PROFILE` may be unset, in which case the process reads the index
profile from the node's status at `STATS_CHRONIK_ORIGIN` before it starts and
retries until the node answers on the configured genesis. The stored
`block_one` column and the `block_one` field in responses then carry the
genesis hash. One rule decides this: `pinsGenesis` in [web.go](web.go). The
service runs with only the genesis block present and treats a replaced block 1
as an ordinary fork. Every other network keeps its block-one checkpoint.

- `STATS_RPC_GENESIS_BYTE_ORDER` optionally overrides the hash text byte order
  (`reverse-native` or `native`) used for Chronik URL paths and JSON API hash
  fields. When unset, it is resolved from `STATS_PROFILE` in the network profile
  registry and defaults to `reverse-native`.
- `STATS_DATABASE_URL` is a pgx connection string for the dedicated database.

Run `/tmp/lotus-stats init` with the schema owner DSN to initialize the
database. For ingest, set `STATS_CHRONIK_ORIGIN` to the HTTP(S) origin of
one native Chronik instance and run `/tmp/lotus-stats ingest`. The writer
needs `USAGE` on `lotus_stats` and `SELECT, INSERT, UPDATE, DELETE` only on
`state`, `blocks`, `daily`, `economic_hourly` and `economic_totals`, plus
`SELECT, UPDATE` on `address_state` and `SELECT, INSERT, UPDATE, DELETE, TRUNCATE`
on `address_blocks`, `address_finders`, `address_balances` and `address_changes`. Keep
reference observation ingestion credentials separate (see [sources.md](sources.md)). Run `/tmp/lotus-stats serve` with a separate DSN that has only
`USAGE` on the schema and `SELECT` on `lotus_stats.state` and
`lotus_stats.daily`, `lotus_stats.economic_hourly` and `lotus_stats.economic_totals`, plus column-level `SELECT (slot, height, timestamp_seconds, utc_hour, bits, gross_payout_atoms, subsidy_atoms, protocol_burn_atoms, output_burn_atoms, miner_atoms, staker_atoms, treasury_atoms, issued_total_atoms, protocol_burned_total_atoms, output_burned_total_atoms)` on `lotus_stats.blocks`, plus `SELECT` on the five `address_` tables, `source_state`, `source_observations`,
and `source_health`. The API binds to `127.0.0.1:8091` by default.
`STATS_HTTP_ADDR` can select another loopback address and port.

```sh
curl 'http://127.0.0.1:8091/api/v1/stats/daily?from=2026-11-28&to=2026-12-02'
```

The request interval is inclusive `from` and exclusive `to`, at most 31
days. Dates use `YYYY-MM-DD`. The response returns nonempty days in
ascending order, with exact decimal string counts. A missing day means
there were no observed blocks with timestamps on that day in the covered
height range. A current UTC day bucket has `provisional: true` and can grow
as blocks arrive. Coverage runs
from genesis through the native height and hash in `as_of`, inclusive.
`last_observed_source_tip` reports the target of the last successful poll
and can be ahead of the indexed tip during catch-up. The response includes
the externally bound signing chain, genesis, index profile and block-one
identity and a revision that advances when canonical rows change.
`observed_at` records the original source observation for that revision.
`validated_at` records the last successful verification of the published
tip. `freshness` and `fresh` describe the last poll and validation age. Each HTTP process admits four concurrent reads and returns
HTTP 503 if it is busy or has no available revision.

## Reconciliation bounds

Each poll matches ready status to a pinned block page and checks genesis
and block one (on mainnet, the genesis alone). Continuations must stay in that pin with complete height
coverage. The service works in up to 512-block stages when starting from an
empty database or appending to a known tip. Economic stages have a separate 32-block budget because they read additional native details. Each stage verifies its full
ancestry from the prior revision and also rechecks the pin at the source
tip. While staging, the API reports `catching_up` with the actual indexed
tip and the observed source target.

A fork publishes in one transaction when it can detach and replace at most
512 detached blocks and, for upgraded economic history, 32 replacement blocks (512 for daily-only history). The writer checks its starting observation
again under a database row lock. It replaces the suffix, recomputes the
affected UTC buckets from the exact detached and attached contributions,
and updates the tip and revision atomically. A repeatable-read transaction
serves each API response. An expired or mismatched source pin or failed
write leaves the prior revision available with its original pin and an
explicit stale reason. A `current` revision also expires 45 seconds after
its last observation.

A deeper fork schedules an automatic replay from genesis in the inactive
database slot. Polls clear previously staged or retired rows in batches of
up to 512 blocks and 512 UTC buckets, then stage up to 512 canonical blocks
per poll (32 when the source qualifies economic history). The progress is durable. Each batch rechecks the source pin and
staged ancestry, and a deep change to the staged chain schedules a new
replay. Throughout recovery the API serves the previous complete revision
as stale. Once the staged tip matches the qualified source, one transaction
switches the active slot and publishes the rebuilt revision. Subsequent
successful polls clear the retired slot in bounded batches. A reconnect
resumes this cleanup from the remaining rows. Disk space must accommodate
two copies of the history during recovery. A source that advances by more
than its staging budget per poll can postpone a rebuild's completion.

The dedicated database binds its singleton identity once and stores native
facts by slot and height. The full per-block representation can support additional
qualified per-block measures by adding fields and replaying the source.

## Qualified economic history

When native block, transaction and output capabilities are all present, the
ingester checks exact pinned headers and coinbase identity/output facts against
the canonical block summaries, and stores compact target, integer expected work
(`floor(2^256/(target+1))`), difficulty scaled to 18 decimal places, qualified gross plain-native
coinbase payout, and explicit native `IS_BURN` output amounts. Genesis is
included in chain statistics but excluded from both energy-reference work and
payout sums. Gross payout is not gross subsidy, a miner allocation, circulating
supply or guaranteed issuance. Only a native output with `flags=2` contributes
to the explicit-burn category; token burns, fees, expiry and underclaim are not
assigned to it. A legacy output (a script, no branches or paths), such as the
one in the second transaction of the reset testnet's genesis block, is not a
native coin: it adds nothing to explicit burn, and a coinbase that pays one has
an unknown plain-native payout.

To qualify a block's explicit-burn total, every transaction/output must be
verified. Bounded traversal supports up to 16 transactions and 512 outputs per
block, with 256 outputs maximum per transaction. If the block exceeds these
limits, the explicit-burn metric remains unknown; independently qualified
coinbase work/payout may still be available. Native detail reads are serialized to respect the single-read admission gate;
brief 503 contention is retried up to three times (50, 100, 200 ms delays)
within the polling deadline. A malformed pinned record or
transport/pin failure fails the observation rather than publishing partial
amounts. The limits are operational, not protocol limits.

```sh
curl 'http://127.0.0.1:8091/api/v1/stats/economic?from=2026-11-28T00:00:00Z&to=2027-02-28T00:00:00Z&interval=1d'
```

Aligned RFC 3339 UTC `from` and exclusive `to` (years 1970–2200) are required; `interval=1h`
allows at most 168 hours, `interval=1d` at most 366 days per query. `interval=block`
(hour-aligned, at most 366 days) returns `points` instead of `items`: difficulty, hashrate, block
interval and issuance at real block times ([Block series](../../docs/lotus/explorer-api.md#block-series)). Repeatable
reads join the same published chain revision, lifetime aggregate and bounded
hour/day history. Optional positive decimal `revision` and `source_revision` guards return HTTP
409 when either the canonical publication or the dataset revision changes,
enabling restart of a paginated chart. The same read-only transaction selects
`sources.electricity` and `sources.efficiency`, including the latest prior
applicable observation and all periods in the requested date range. Both carry
the same `source_revision`; optional `as_known_at` selects only observations
first verified by the RFC 3339 cutoff, rather than the current revised series.
Source health is current and separate from the historical selection.
Each nonempty bucket contains first/last native height and their respective
header timestamps (these timestamps need not be monotonic), exact block/work, `sum_difficulty_scaled` (sum of per-block floor of difficulty
× `difficulty_scale` = 10^18),
and native-atom totals and independent known counts. A null sum means at least
one of its required facts is unavailable or no post-genesis price block exists;
zero is returned only for complete observed zero. Empty buckets are omitted;
no blocks having a given header timestamp within a covered chain prefix does
not imply a continuous real-time observation. `timestamp_from`/`timestamp_through`
report observed minimum/maximum native timestamp, in Unix-second strings.
Unfresh revisions and current unfinished time buckets are provisional.
`totals` covers the canonical height prefix from genesis through `as_of`,
even for an empty requested time range, and distinguishes explicit native burn
from cumulative protocol burn. A read-only consumer must independently compare
identity, freshness and the anchor with the qualified live source before calling
a stored revision current. The Explorer's history routes also serve a revision
that has yet to follow the newest block, usually for less than one poll (10 s),
if that revision's block is still in the live chain; the answer names that block.

### Supply

[supply.go](supply.go) works out each block's subsidy with the consensus rule,
which is the same on every network: only the genesis work differs, and it comes
from the genesis block's own `bits`. The rule is tested against
`tools/lotus-v2-reference/vectors/issuance_vectors.json`. For each block:

- fees = what its transactions spent less what they paid
- protocol burns = subsidy + fees - coinbase payout
- supply change = subsidy - protocol burns - burn outputs

The inputs are the block totals of the node's `/block/<height>` and the
coinbase's outputs. A coinbase that takes more than its subsidy and fees is an
error, and the supply stays unknown from that block on.

Every block row holds its own amounts, the state the next subsidy depends on and
exact running totals from genesis. A row is only filled after the one before it,
so a filled tip proves that nothing is missing, and a reorganization removes the
totals with the blocks. Until the tip is filled, `supply` and `rewards` are null
in every response.

A database from before these columns is filled in place, in the slot being
served, up to 256 blocks per poll and at most 8 seconds: every other statistic
stays available and current meanwhile. The log says `supply: filled blocks ...`,
and the last batch publishes a new revision. Blocks published while a read
failed are filled the same way.

Who a coinbase paid is node policy, not a consensus rule, so `splitCoinbase`
reads it from the outputs and answers unknown for any shape it does not
recognize. Once staking rewards start, the miner's part falls from about 75% to
about 50% and `staker_atoms` shows the difference. If a treasury vote replaces
the default slate, the split becomes unknown until this function learns it.
One pool block could be misread: a last worker without a pool fee after it, paid
exactly a quarter of the block, looks like a staking reward.

### Address balances

[addresses.go](addresses.go) keeps what every address holds, because neither the
node nor Chronik ranks addresses. `GET /api/v1/stats/addresses` reads the 100
largest from an index, so its cost does not grow with the number of coins.

`ingest` follows the served chain with a loop of its own. It reads each new
block once from the node's `/block-txs/<hash>` and writes its changes in one
transaction, so a reader sees a whole block or none of it. The changes of the
last 512 blocks are kept: a reorganization subtracts them, and a longer one
counts again from genesis. After every batch the sum of all balances must equal
the circulating supply at that block, which `supply.go` works out from other
facts. A block whose supply is not known yet waits for it, because nothing could
check its balances.

If the sums differ, or the database refuses a balance below zero, nothing of the
batch is stored and the count begins again at genesis, once (`address_state.mismatch_height` and `mismatch_version`). If that
does not get past the same height either, the count stops: the log and the
metric below say so, and the page shows no list. Both counts start from the same
blocks, so find out which of `addresses.go` and `supply.go` is wrong, correct it
and raise `addressCountVersion`. The next `ingest` then counts again by itself,
also where the count had not stopped (`address_state.count_version`).
If the fault was in the stored supply and the code is right, set
`mismatch_version = 0` in `lotus_stats.address_state` instead.

Up to 256 blocks are stored together. If that takes over 30 seconds, half as many
are tried, and a single block may take as long as it needs. Transactions are read
one input or output at a time, so the largest that consensus allows (32 MiB) does
not need a large response in memory.

With `STATS_METRICS_LISTEN` (for example `0.0.0.0:9090`), `ingest` serves
`GET /metrics` on a port of its own, which no public route may reach. Two
ingesters in one pod need two ports. Both gauges carry the chain's `profile`:

- `lotus_explorer_address_count_blocks_behind`: blocks not counted yet.
- `lotus_explorer_address_count_stopped`: 1 after the second mismatch.

After a reorganization the list counts the replaced blocks until `ingest` has
undone them, which waits for the supply of the block it goes back to. `replaced`
marks such a list if it is level with the tip or above it, and the page says so.
A list below the tip shows how many blocks it is behind.

The ranking is read at most once in 10 seconds, however many pages ask for it.

- Only native coins count, never token units. Burn outputs and the outputs of
  the genesis block are not coins.
- An address is the one branch of a plain output, as on the Explorer's address
  pages. Every other coin, such as one that needs several branches or holds
  contract state, goes to `other_atoms`.
- `mined_atoms` is the part that came straight from a block reward.
  `immature_atoms` is the part of it still too recent to spend.
- The finder of a block is the only address its coinbase pays besides the
  staking reward and the treasury. A block that pays several addresses is
  `shared`: that is how a pool pays, but no block names a pool. Any shape
  `splitCoinbase` does not know is `unknown`.

The first count starts at genesis and `complete` is false until it reaches the
tip: 416 mainnet blocks took less than 15 seconds. A relay in front of the node
must let `GET /block-txs/<hash>` through.

### Upgrade and operational recovery

`init` takes every right on the schema away and grants the ones it knows. The
`init` of an older image therefore takes back the rights on tables added since.
That happens if a pod of the old version is created again after the new one ran
its `init`. The address list is then unavailable, and the other statistics go on.
To repair it, run the `init` of the current image again, which restarting its pod
does.

Schema migration is idempotent via `stats init`, performed with the schema
owner credentials before restarting the ingester. Plan a maintenance window for
new columns/indexes on an existing large blocks table; stop old writers during
the schema switch. The migration retains existing daily-only active data and
marks it unqualified for economic history. The next qualified ingest poll
schedules a replay from genesis in the inactive slot; the economic endpoint
returns 503 until a qualified publication exists. Rebuilding is observable via
`lotus_stats.state.rebuild_phase`, `staged_height`, `source_height`, and
`economic_version` without granting write privileges to the serving role.
The replacement increments the revision even when the canonical tip is unchanged.
A lost source capability on an upgraded deployment leaves the last complete
revision stale; it never silently downgrades known facts to guessed zeros.

### Chain reset

A reset network needs no database step. When `stats init` finds the database
bound to another chain, it asks the native source at `STATS_CHRONIK_ORIGIN` for
the configured identity, with the same binding and block-one checks the
ingester applies. If the source proves it, `init` deletes the rows derived from
the old chain (`blocks`, `daily`, `economic_hourly` and `economic_totals`, both
slots, and the address balances), resets `state` to the configured identity with `revision` and `attempt`
one higher, and logs what it discarded. Reference source observations are kept.
If the source is unset, unreachable, not ready or serves any other chain,
`init` changes nothing and fails with the identity error, so a mistaken
environment cannot discard the statistics of the chain still being served.

The source is qualified on each poll; the stored facts and hourly/lifetime
aggregate deltas are transactionally committed with the revised anchor. Rollback
leaves the prior revision, and restart resumes the durable stage. Retired slots
are reclaimed in bounded chunks. Retain the database and old application image
for incident recovery; the additive schema keeps the prior daily tables readable.
Never run an old writer alongside the upgraded ingester. If a rollback to the
old writer is unavoidable, disable economic serving and require a full economic
rebuild before re-enabling it; do not mix revisions.

## Verification

Run `go test ./...` for HTTP bounds and synthetic native-schema source
checks. Run `./test-postgres.sh` as a non-root user with PostgreSQL's
`initdb`, `pg_ctl` and `createdb` on PATH for the race-enabled integration
gate. Each PostgreSQL test creates its own disposable data directory and
private Unix socket. The gate uses the synthetic Chronik HTTP fixture. An extracted public testnet
block-0/1 fixture under `testdata/` records its capture time, endpoint and pinned
response; deterministic replay verifies the exact real header and reward outputs.
Economic regression includes migration from the prior schema, unknown versus
zero, token burn exclusion, timestamp/height order, a bucket above the old
720-block cap, anchor/known-count consistency, UTC-boundary fork and transaction
rollback.

The reconciliation test covers UTC-boundary forks, aborted publication,
reconnect and replay, independent bucket recalculation, duplicate
observations, stale writers, identity rejection, pin expiry, backfill
staging, and automatic deep-fork recovery with durable progress,
inactive-slot reuse and retired-slot cleanup.

The process recovery test uses separate schema-owner, ingest and API reader
roles. It builds and runs the ingest binary, waits for PostgreSQL to report
its reorg transaction blocked in a deferred trigger at `COMMIT`, then sends
`SIGKILL`. The test holds the commit fence through an immediate PostgreSQL
restart on the same data directory. API reads through the reader role
retain the previous revision and counts before and after the restart.
A fresh ingest process then publishes the replacement tip and UTC buckets
in one revision. The test verifies exact canonical block hashes, recomputes
the buckets, and checks that a subsequent poll preserves the replacement
revision and counts.

### Native regtest fork

Run the launch-rule gate with an approved local node executable and PostgreSQL
tools on `PATH`. The test copies the node and CLI into its temporary directory.
It uses the CLI alongside the node unless `STATS_TEST_LOTUS_CLI` names an
absolute path. By default the node must match the active regtest profile in
the checkout. For a local candidate, set `STATS_TEST_REGTEST_CAPTURE` to the
`candidate.json` printed by `node sdk/tools/capture_regtest_checkpoint.mjs
--node /absolute/path/to/lotusd` from the repository root. The gate checks
the copied daemon's fingerprint and the running node's RPC and Chronik identity.

```sh
STATS_TEST_LOTUSD=/absolute/path/to/lotusd \
    ./test-postgres.sh -run '^TestNativeRegtestFork$'
```

The launch gate checks the indexed genesis quote, fee base, dust limit, and
rent against the shared vectors. Both gate modes compare the
Explorer's work and payout totals with native RPC data before the fork, after
the fork, and after PostgreSQL restarts.

#### Archived Darwin fixture

On Darwin arm64, run the opt-in gate with the retained local archive,
PostgreSQL tools, and the matching Homebrew OpenSSL 4, zstd, Protobuf
and Abseil runtime libraries used by that archive. Put an installed Go
toolchain directly on PATH with its module dependencies already cached.
The offline runner disables toolchain downloads and checksum-server access.

```sh
STATS_TEST_NATIVE_ARCHIVE=/absolute/path/lotusd-v2-0464de78-darwin-arm64.1.tar.gz \
    ./test-postgres.sh -run '^TestNativeRegtestFork$'
```

The test runs offline apart from loopback. It verifies these SHA-256 pins
before starting anything from the archive.

| Artifact | SHA-256 |
| --- | --- |
| Darwin arm64 archive | `a086af448d27a6faa93c16ab2d1c21cf3d2be1c2759af468e5860449751fd851` |
| `lotusd` | `fa5177a32b1b3589300b8dfacc861f27d9a553885a56a3f6a59e2462291792e7` |
| `lotus-cli` | `54ac91edeb296b3e5ab50f8c3cba2cbb267c0e6244d3cf2b05b6fe83424e0523` |

The archive contains daemon source revision
`0464de78596d78db30c769b09f7241ad15a99eb5`, tree
`a304ef76fb0082c41de5e3339a88879aa14f823e`. It runs against the
[registered regtest identity](../../docs/lotus/network-profiles/v1.json)
with a fresh data directory, empty config, cookie authentication, loopback
RPC and Chronik listeners, `-chronikpubliconrpcport=0`, and peer networking
disabled with `-networkactive=0 -listen=0 -connect=0 -dnsseed=0 -discover=0`.

The test enrolls block one from RPC, mines to height three using
`setmocktime` and `generatetoaddress`, then uses `invalidateblock` at
height two and mines a replacement suffix across UTC days. Both observations
compare snapshot-pinned Chronik blocks to RPC headers by full hash, parent,
time and transaction count. The real `stats ingest` and `stats serve`
processes use separate PostgreSQL logins. The gate checks published
revisions and daily/economic buckets over HTTP, exact work and gross payout,
explicit burn and every stored canonical hash.
It then reopens the same disposable PostgreSQL cluster, reads the persisted
revision before ingest resumes, and checks that a repeat poll preserves
the revision and counts. Teardown stops the test services and removes the
temporary PostgreSQL and regtest data.

### Managed staging and production roles

For managed deployments, an administrator precreates the dedicated database,
its schema owner, and exactly three independent login roles named
`lotus_stats_stage_chain`, `lotus_stats_stage_sources`, and
`lotus_stats_stage_reader` (or the equivalent `prod` suffix). Grant CONNECT
on that database to those roles, and schema-creation authority to the owner.
Do not grant broad inherited permissions, role memberships, or default table
privileges; each role's DSN is injected independently. The application does not
create logins, passwords, databases or database-wide grants.

Run `STATS_MANAGED_ROLE_SUFFIX=stage stats init` (or `prod`) with the migration
owner DSN before starting any sidecars. The schema and embedded verified source
baseline are initialized and the role grants are applied in the same transaction.
The chain ingester reads/writes only its canonical tables; the source ingester
can insert observations, update last-verification times and manage source
revision/health/poll records but cannot update historical observation contents
or delete them. The API login has read-only access only to the required chain
aggregates, the height, timestamp and target of each block, and source data. The dedicated schema has no
PUBLIC schema/table privileges. Missing precreated roles or any failed grant
rolls the entire init transaction back. Without the environment variable,
local development uses the explicitly documented manual grants instead.

Every managed process must carry the same `STATS_MANAGED_ROLE_SUFFIX` as its
migration. `init` requires database `lotus_stats_stage` and login
`lotus_stats_stage_owner`, `ingest` requires `_chain`, `serve` requires
`_reader`, and all source commands require `_sources` (replace `stage` with
`prod` for production). Both parsed DSN identity and PostgreSQL's actual
`current_database()`/`current_user` are checked before any work. Each new pool
connection repeats the actual identity check within a short deadline. This
separate fence matters because stage and production intentionally share the
same canonical public testnet identity. Mismatches fail closed without logging
credentials; unmanaged local development still works with the suffix unset.

Mainnet statistics have databases of their own. The suffixes `mainnet_stage`
and `mainnet_prod` name the databases `lotus_stats_mainnet_stage` and
`lotus_stats_mainnet_prod` with the same four roles
(`lotus_stats_mainnet_prod_owner`, `_chain`, `_sources`, `_reader`). A mainnet
identity is accepted only with a `mainnet_` suffix and a `mainnet_` suffix only
with a mainnet identity (`managedChain` in [managed_roles.go](managed_roles.go)),
so `init` can never rebind a testnet database to mainnet and discard its rows,
or the reverse.

### One website, one writer set per network

`web` only reads statistics. The writers are `ingest` and `sources-poll`, one
of each per network, each given its own network's variables and database. One
`web` process can serve several networks and reads each network's database
through that network's reader role: see
[One host, several networks](../README.md#one-host-several-networks).

CI may compile the stats test binary and race-enabled service binary in a Go
builder, then run them in a PostgreSQL runtime container. Set
`STATS_TEST_PREBUILT_BINARY` to the absolute existing executable path for the
service; the writer-crash and native fixture tests use it rather than invoking
a compiler inside the runtime. The normal local gate builds it with `go build
-race` when the variable is unset.

### Integrated real HTTP Explorer gate

In addition to the Go-only native fixture gate, build the actual Node Explorer
assets and opt in to a loopback end-to-end run:

```sh
cd explorer
npm ci && npm run build:public-testnet
cd stats
STATS_TEST_EXPLORER_E2E=1 \
STATS_TEST_LOTUSD=/absolute/path/to/lotusd \
    ./test-postgres.sh -run '^(TestNativeRegtestFork|TestCapturedTestnetExplorerE2E)$'
```

The real pinned isolated regtest daemon, PostgreSQL, separate read-only Go API
and Node Explorer process serve HTTP to the production browser `Client` schema
validator before and after a native reorg. The test checks durable paginated
history, stale cursor rejection, genesis-reconciled facts, exact source
observation IDs, source health string encoding, methodology, source endpoints,
as-known cutoff, source revision audit, noncommercial qualification and strict failure.
Both fixtures first prove `/economic-readyz` rejects a baseline-only source.
An explicitly synthetic current-period provider workbook is parsed and published
through the actual Go poll transaction under a separate source-writer role;
only then must readiness pass, and the old source-vintage cursor become stale.
Pinned historical source values remain unchanged; synthetic later-period test
records exist only in disposable databases. A second
fixture uses captured real public-testnet genesis/block-one facts with a
synthetic historical height-one snapshot and the canonical public-testnet
profile/Host gate; this verifies a positive modeled testnet reference without
claiming that its synthetic observation is live production. Both use disposable
socket-only PostgreSQL and loopback-only services; no real funds or live writes.
