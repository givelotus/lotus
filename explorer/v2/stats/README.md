# Lotus V2 daily chain statistics

This Go 1.25 service reads one native schema-3 Chronik Explorer instance and
serves daily confirmed block and transaction counts. Transaction counts use
the native block `tx_count`, including reward transactions. Counts are grouped
by the block's native Unix timestamp at UTC midnight.

## Run locally

Build with `go build -o /tmp/lotus-stats .`. Create a dedicated local
PostgreSQL database for the service. Set these environment variables for all
three modes using independently recorded network identity values.

- `STATS_PROFILE` is the network profile name.
- `STATS_SIGNING_CHAIN` is the 32-byte signing chain ID in lowercase hex.
- `STATS_GENESIS` is the 32-byte genesis hash in native Chronik hex.
- `STATS_INDEX_PROFILE` is the 32-byte Chronik index profile ID in lowercase hex.
- `STATS_BLOCK_ONE` is the independently recorded block-one checkpoint in
  native Chronik hex. Convert an RPC display hash only when the configured
  profile says the RPC byte order is reversed.
- `STATS_DATABASE_URL` is a pgx connection string for the dedicated database.

Run `/tmp/lotus-stats init` with the schema owner DSN to initialize the
database. For ingest, set `STATS_CHRONIK_ORIGIN` to the HTTP(S) origin of
one native Chronik instance and run `/tmp/lotus-stats ingest`. The writer
needs `USAGE` on `lotus_stats` and `SELECT, INSERT, UPDATE, DELETE` on
its tables. Run `/tmp/lotus-stats serve` with a separate DSN that has only
`USAGE` on the schema and `SELECT` on `lotus_stats.state` and
`lotus_stats.daily`. The API binds to `127.0.0.1:8091` by default.
`STATS_HTTP_ADDR` can select another loopback address and port.

```sh
curl 'http://127.0.0.1:8091/v1/stats/daily?from=2026-11-28&to=2026-12-02'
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
and block one. Continuations must stay in that pin with complete height
coverage. The service works in up to 512-block stages when starting from an
empty database or appending to a known tip. Each stage verifies its full
ancestry from the prior revision and also rechecks the pin at the source
tip. While staging, the API reports `catching_up` with the actual indexed
tip and the observed source target.

A fork publishes in one transaction when it can detach and replace at most
512 blocks in each direction. The writer checks its starting observation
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
per poll. The progress is durable. Each batch rechecks the source pin and
staged ancestry, and a deep change to the staged chain schedules a new
replay. Throughout recovery the API serves the previous complete revision
as stale. Once the staged tip matches the qualified source, one transaction
switches the active slot and publishes the rebuilt revision. Subsequent
successful polls clear the retired slot in bounded batches. A reconnect
resumes this cleanup from the remaining rows. Disk space must accommodate
two copies of the history during recovery. A source that advances by more
than 512 blocks per poll can postpone a rebuild's completion.

The dedicated database binds its singleton identity once and stores native
facts by slot and height. The full per-block representation can support additional
qualified per-block measures by adding fields and replaying the source.

## Verification

Run `go test ./...` for HTTP bounds and synthetic native-schema source
checks. Run `./test-postgres.sh` as a non-root user with PostgreSQL's
`initdb`, `pg_ctl` and `createdb` on PATH for the race-enabled integration
gate. Each PostgreSQL test creates its own disposable data directory and
private Unix socket. The gate uses the synthetic Chronik HTTP fixture.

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

### Pinned native regtest fork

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
[registered regtest identity](../../../docs/lotus-v2/network-profiles/v1.json)
with a fresh data directory, empty config, cookie authentication, loopback
RPC and Chronik listeners, `-chronikpubliconrpcport=0`, and peer networking
disabled with `-networkactive=0 -listen=0 -connect=0 -dnsseed=0 -discover=0`.

The test enrolls block one from RPC, mines to height three using
`setmocktime` and `generatetoaddress`, then uses `invalidateblock` at
height two and mines a replacement suffix across UTC days. Both observations
compare snapshot-pinned Chronik blocks to RPC headers by full hash, parent,
time and transaction count. The real `stats ingest` and `stats serve`
processes use separate PostgreSQL logins. The gate checks published
revisions and buckets over HTTP and verifies every stored canonical hash.
It then reopens the same disposable PostgreSQL cluster, reads the persisted
revision before ingest resumes, and checks that a repeat poll preserves
the revision and counts. Teardown stops the test services and removes the
temporary PostgreSQL and regtest data.
