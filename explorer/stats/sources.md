# Reference observation datasets

These are **dated inputs** to an energy-spend model, not XPI market prices,
redemption values, miner electricity contracts or a recommendation to spend
real funds. The public network is Lotus testnet. Neither a retail electricity
average nor a hypothetical hardware efficiency establishes the network's actual
energy bill. The source service retains observations and does not implement
merchant discounts, markups or quote locks.

## Electricity: selected primary series and evidence

**Selected series:** United States Energy Information Administration (EIA),
*Electric Power Monthly*, Table 5.3, total industrial end-use sector, monthly,
identified internally as `EIA-EPM-5.3-US-industrial-monthly`.

- Official [release and table](https://www.eia.gov/electricity/monthly/epm_table_grapher.php?t=epmt_5_03)
  and [machine-readable XLSX](https://www.eia.gov/electricity/monthly/xls/table_5_03.xlsx)
  linked from the [publication index](https://www.eia.gov/electricity/monthly/).
- This is retail revenue/sales price for industrial ultimate customers in the
  50 states and District of Columbia, including power marketers; it is not a
  wholesale hub/spot price or a measurement of miners' tariffs. The source
  warns industrial classifications can vary between providers. Billing
  periods and calendar-month generation may differ.
- EIA reports cents/kWh. Divide by 100 exactly to get USD/kWh. The official
  workbook has binary-double XML debris in some cells, e.g. January 2026 raw
  `9.2899999999999991`. The workbook's built-in Excel number format #2 displays
  two decimals (9.29 cents). The reader validates that format and that the raw
  rational value is within 1e-12 cents of the displayed value; it stores the
  raw token as well, but never invents false extra precision. Unit, region,
  row/column schema, publication period, numeric cell type, duplicate/missing
  periods and release date are checked before publication.
- EIA [reuse policy](https://www.eia.gov/about/copyrights_reuse.php) states its
  government data can be reused with publication attribution; separately
  licensed third-party content is not presumed public domain. No API key,
  external account or paid service is used: the official XLSX plus matching
  release metadata are public. The separate [API v2](https://www.eia.gov/opendata/documentation.php)
  supports the electricity retail-sales dataset and requires an API key in
  requests. We avoid key handling for this source.
- EIA's web edge refuses (HTTP 403 "Access Denied") a client name it does not
  recognise unless the `User-Agent` carries a contact URL in the
  `(+https://...)` form. The poller therefore identifies itself as
  `LotusExplorer/reference-data/1 (+https://lotus.net)` (`eiaUserAgent` in
  [`sources_eia.go`](sources_eia.go)); the earlier `(lotus.net)` suffix was
  accepted until mid-December 2026 and then refused, which left the series
  `upstream_failed`. A failed poll logs its reason in the `economic-sources`
  container. To check the provider by hand, run
  `STATS_TEST_EIA_LIVE=1 go test -run TestEIALiveProvider -count=1 -v .`

### Verified bundled baseline

The baseline uses the publication released **2026-11-24**, reporting September
2026. The official workbook and HTML metadata were retrieved directly over
HTTPS, completed at **2026-12-05T19:22:44Z**. The exact files retained under
`source-evidence/` are:

| Artifact | SHA-256 |
|---|---|
| `eia-epm-5-3-2026-11-24.xlsx` | `1df4c291252a34d6f2574ec57370638b600c5970a0d4d0200fb41f48779d3191` |
| `eia-epm-5-3-2026-11-24.html` | `a13219d299e8b224b4e64b999057c495fbb9c592f23697799f1c56479f92b0e5` |

`source-baseline.json` is generated from the pinned publication by
`makeSourceBaseline` and independently compared by `TestBundledSourceEvidence`.
It contains 33 monthly industrial observations (January 2024 through September
2026), the complete monthly—not annual/YTD—rows from that release. It is shared
with the Explorer's offline/bootstrap implementation. That release marks
2025 and earlier years final, 2026 preliminary. The September value is 9.52
cents/kWh = **$0.0952/kWh**; December 2025 is 8.40 cents/kWh. Consequently the
old Explorer's $0.0840/kWh labelled September 2026 does not match the primary
publication; the old label and constant must not be retained as an observation.

The effective month starts at midnight UTC and ends at the next month's UTC
midnight. A publication is normally about two months after the observed
month, so the current estimate may explicitly carry the last eligible
verified observation forward. Do not back-fill a missing early month from a
future observation. Carry-forward is an assumption, not a new observed month;
record IDs and effective bounds allow callers to distinguish it.

The EIA release date identifies the *vintage containing the observation*, not
necessarily its first publication. This baseline is a December 5 retrieval
of a November 24 release; the system cannot honestly claim what it knew
before that retrieval. The earlier month's final/revised observations are
available in `revised` mode; `as_known` requires an observation first verified
by the explicit cutoff. It is empty before the baseline was actually verified.
A revision gets a new immutable content record ID; duplicates only refresh the
last-verified column. The verified poll-event ledger retains the most recent
publication vintage even when unchanged values preserve their original IDs;
responses older than any successful verified release are rejected transactionally. Historical query health is explicitly current series-wide
health, independent of selected historical dates. If the latest validation is
after an as-known cutoff, the API conservatively shows only the immutable first
verified time, rather than inventing an intermediate validation time.

### Alternatives evaluated (not automatically substituted)

- EIA [Monthly Energy Review §9.8](https://www.eia.gov/totalenergy/data/monthly/),
  [public CSV](https://www.eia.gov/totalenergy/data/browser/csv.php?tbl=T09.08),
  includes industrial MSN `ESICUUS`, cents/kWh including taxes; annual values
  have month `13`, not a month. A direct December 5 retrieval had 569493 bytes,
  SHA-256 `6117a405dde5b274622f43b5c7e720ccddc021ae9ccbcf862dbd0d5d1e86f9a8`,
  and ended in August 2026 (9.64 cents/kWh) while EPM reported September.
  It is useful for future deeper historical acquisition, but is not silently
  mixed with EPM release vintages. Earlier than January 2024 is unavailable
  in the currently selected EPM history and should be an explicit gap.
- EPM [Table 5.6.A](https://www.eia.gov/electricity/monthly/epm_table_grapher.php?t=epmt_5_6_a)
  supports separate state/region retail industrial series. A region choice is
  a new methodology assumption, not the national average.
- EIA [wholesale data](https://www.eia.gov/electricity/wholesale/) reports
  selected North American trading hubs/products, biweekly updates, daily
  high/low/weighted-average prices from licensed ICE data. Redistribution
  rights must be independently confirmed; these values are not the retail
  average, cannot stand for every miner's negotiated rate, and are not ingested.
  Even spot price and miner production-cost estimates can move differently
  due to difficulty, fees, hardware and location; no recent divergence is
  asserted as a verified fact here.

## Hardware: model versus measured observations

The bundled `lotus-blake3-nonce-trial-efficiency` record is **scenario** only.
It preserves the old declared model policy of 2.2 GH/s and *assumed* 100 W =
exactly 500/11 J/GH; `value` is the 18-decimal rounded display, while
`numerator` and `denominator` are the exact ratio. The original declaration
is independently pinned at [commit a690282147302dd32eb86ac924cebb0c1fe57592](https://github.com/givelotus/lotus/blob/a690282147302dd32eb86ac924cebb0c1fe57592/explorer/v2/src/oracle.ts),
file SHA-256 `d90728229052786bfd014905f3ba3de7098dad0f811d0e173824562b40e5dc0e`.
The commit is dated 2026-12-02 19:52:41 PST (2026-12-03 UTC), and its declared
scenario effective date was 2026-01-01. Neither that policy date nor the
benchmark convention establishes a 100 W observation. The first verification
of the pinned scenario record here is the baseline retrieval date. Do not
use it to certify measured hardware cost, a commercial reference, or fleet
power efficiency.

The repository's [mining guide](../../docs/lotus/guides/mining.md) mentions
approximately 2.2 GH/s on an Apple M5 Max GPU; its linked raw hashrate evidence
is not present at the inspected source revision, and the calculator itself
labels power as assumed. The full Lotus workload is a BLAKE3-based PoW nonce
trial with the protocol's header/domain work; generic byte-throughput
benchmarks cannot establish full trial throughput. A review of public
[FPGA BLAKE3 engineering work](https://journals.pan.pl/Content/135743/15-4982-Sugier_sk.pdf)
found useful primitive comparisons but not a measured Lotus-device workload.
Likewise, [other BLAKE3 cryptocurrency implementations](https://pub.tik.ee.ethz.ch/students/2023-FS/BA-2023-04.pdf)
are not Lotus nonce trials, and SHA-256 Bitcoin ASIC values never qualify.
No credible public canonical API reporting whole-device, complete Lotus trials
and energy was found. **Measured efficiency history is currently empty.**

The safe refresh path is a curated, reproducible import. Review a real
measurement at least annually or after hardware/software changes, using the
actual Lotus full nonce-trial count, elapsed time (minimum 30 s), and integrated
energy from a documented whole-device wall/DC measurement boundary. Retain the
raw evidence independently at a public HTTPS provenance URL and its SHA-256;
record software commit, device/model, methodology (setup, meter calibration,
workload, sample count, warmup, configuration) and actual effective date.
Publication date may be unknown/null; never invent one. The command validates
schema, exact algorithm/workload and measurement units, bounded evidence bytes,
checksum, date/duration and positive exact inputs, then derives the ratio
`energy_joules × 1e9 / trial_count` as exact rational J/GH and imports it
transactionally. Independent reviewer/operator attestation of a real raw
measurement is still required: code cannot make a fabricated meter log real.

```sh
# With an independently reviewed real benchmark manifest/evidence:
/app/stats-service sources-import-hardware manifest.json evidence.json
```

Manifest keys: `effective_from` (YYYY-MM-DD), `published_at` (UTC date or
null), `source_url` (public HTTPS, no credentials/query/fragment), `sha256`
(raw evidence), `hardware`, `algorithm` (`BLAKE3`), `workload`
(`Lotus full PoW nonce trial`), `methodology`, `trial_count` (positive
integer string), `elapsed_seconds` and `energy_joules` (positive decimal
strings), `power_boundary` (`whole_device_wall` or `whole_device_dc`),
`software_revision` (full 40-character commit). No synthetic sample is
bundled; test fixtures are explicitly synthetic. Imports have variant
`measured` and never overwrite scenario records; strict measured-only
consumers must reject scenario-only values. Measured freshness expires at
365 days from the latest actual effective benchmark date.

## Optional separate Bitcoin comparison

The existing Rapture/CashWeb oracle documented in its `docs/protocol/oracle/README.md`
exposes `/oracle/v1/feed?latest` or a bounded historical range. A read-only
public request to `https://relay.rapture.im/oracle/v1/feed?latest` on
2026-12-05 returned HTTP 200 (4608 bytes). The BTC `hashrate/btc-mainnet`,
`minerRevenue/btc-mainnet` and `efficiency/sha256` records all reported
`asOf` 1791676800 (October 11 UTC), with points October 10, despite their
`stale:false` flags. `electricity/aggregate` was October 9 and explicitly
stale, reporting a non-retail 30-day wholesale regional mean. This is not a
current qualified Bitcoin comparison source; the relay uses JSON numbers,
third-party blockchain estimates and curated/daily Cambridge efficiency
estimates. It is not an independent audit of chain issuance or market price.

A future separate model can use a qualified Bitcoin Core chain index and
[`getblockstats`](https://developer.bitcoin.org/reference/rpc/getblockstats.html)
for canonical per-block subsidy and total fees in sats, compact target from
`getblockheader`, and a dated SHA-256-specific hardware scenario (e.g. the
[Bitmain S21 manufacturer's specification](https://support.bitmain.com/hc/en-us/articles/23794895251609-S21-Specification)
updated April 2024 reports 200 TH/s at 3500 W wall power at 25 C, an illustrative
17.5 J/TH device model, not a fleet observation). It must be distinctly
labeled Bitcoin energy/production cost, not Lotus price, industrial rate,
market value or spot electricity. Actual chain/provider licensing, historical
availability, units and freshness need qualification before serving it.
No comparison series is exposed here because the available public feed is
stale and no qualified Bitcoin index is provisioned. It must **never** feed
Lotus calculations.

## Durable operations

The existing `stats init` runs `schema.sql` and `source-schema.sql` under the
same schema-owner advisory transaction. `source_state` has an explicit
schema version and monotonically increasing revision. `source_observations`
keeps effective period, variant, IDs and immutable JSON records plus the
first/last verified timestamps; a global revision advances only when a
validated semantic record changes. `source_health` holds series status,
last attempt/success, next poll date and failure count. `source_poll_events`
retains every started/completed, failed or expired attempt, successful release
checksums and source revision for audit. All are persisted in PostgreSQL,
independent of the canonical chain's active/rebuild slots. A reorg changes
chain history, not the externally published electricity observation.

The `sources-poll` mode wakes once per minute to check durable due state;
starts the EIA fetch immediately if due; polls no more often than every seven
days after success (EIA publication is monthly); failed retrieval/publication
uses persisted 1/2/4/8/16-hour backoff. An abandoned two-minute lease becomes
`lease_expired` and only the latest attempt can publish; concurrent writers
cannot interleave. A poll uses fixed HTTPS origins, rejects redirects, has
15-second per-response/35-second total fetch budget, bounded 512-KiB workbook
and 256-KiB metadata, bounded ZIP entry count and 512-KiB uncompressed XML
entries; schema/units/region/timestamps/record counts are checked before a
transaction. A failed source or publication updates health only; prior
verified observations/revisions remain readable and explicitly stale. No
fallback rate or current value is fabricated.

Electricity health is current only with a successful verified source no more
than 14 days ago, latest effective period end no more than 100 days ago
(allowing approximately two-month publication delay plus the monthly cycle),
and no failed latest poll. The vetted offline baseline may be valid under
these ages and is labeled `baseline`, never `current` live ingestion.
Production smoke must prove a `current` poll and persist its event. Historical
input selection must use applicable actual effective dates and explicit
`revised` or `as_known` provenance; current series failure and historical
input applicability are separate facts. Measured efficiency requires a
curated measurement and a currently valid date; scenario data remains
unqualified for strict use even if a valid electricity record exists.

### Roles, migration and rollback

Use isolated staging and production databases/DSNs, owner credentials only for
the migration/init container, and separate chain ingest, source poller, API
reader identities. The source poller reads the existing qualified chain binding
at startup so it cannot accidentally write a different registered database.
It does not need Chronik origin or external API keys. With dedicated logins
already created by the deployment's secret provisioning, the migration owner
can grant the following (replace `reference_writer`/`history_reader` with
controlled existing role names):

```sql
GRANT USAGE ON SCHEMA lotus_stats TO reference_writer, history_reader;
GRANT SELECT ON lotus_stats.state, lotus_stats.source_state,
  lotus_stats.source_health, lotus_stats.source_observations,
  lotus_stats.source_poll_events TO reference_writer;
GRANT UPDATE ON lotus_stats.source_state, lotus_stats.source_health TO reference_writer;
GRANT INSERT ON lotus_stats.source_observations TO reference_writer;
GRANT UPDATE(last_verified_at) ON lotus_stats.source_observations TO reference_writer;
GRANT INSERT, UPDATE ON lotus_stats.source_poll_events TO reference_writer;
GRANT SELECT ON lotus_stats.source_state, lotus_stats.source_health,
  lotus_stats.source_observations TO history_reader;
```

The reader also needs existing chain/history read grants; event-table read is
optional for separate operational audit. Neither source writer nor reader
needs DELETE or schema DDL. `init` only seeds on revision zero; it does not
replace a provisioned history with an older bundled release. The additive
schema can remain in place if the previous Explorer/ingest digest is restored;
older readers ignore the source tables. Do not delete durable source history
on rollback. Both migration and actual source poll should be smoke-tested
against the stage database before exact-digest promotion.

### Internal API and test gates

The loopback-only stats reader exposes:

- `GET /api/v1/stats/sources/electricity`
- `GET /api/v1/stats/sources/efficiency`

Both return `{series, revision, mode, as_known_at, health, observations}`.
`from` and `to` (strict UTC date, inclusive/exclusive) may bound a range to 20
years; the latest applicable predecessor per variant is included. With no
range query the maximum is 1000 selected rows, and excess returns 400 instead
of silent truncation. `as_known_at` requires an explicit past RFC3339 timestamp;
records later verified are excluded. `revisions=all` requires an explicit
range of at most two years, forbids an as-known cutoff, and exposes all content
revisions including superseded rows. The global source revision is read with
source data in a repeatable-read transaction and can be composed with the
canonical stats revision. The public Explorer must retain its established
envelope and snapshot/range semantics when forwarding this data.

The endpoint uses the existing four-reader admission limit, 5-second context
and no-store policy, returns 400 for unsupported/repeated parameters and 503
for unavailable storage. The existing Go test fixture protects all source
writes in ordinary unit tests: no test generates real measured records or
contacts external paid APIs. Run:

```sh
go test ./...
PATH=/Applications/Postgres.app/Contents/Versions/latest/bin:$PATH \
  ./test-postgres.sh -run '^TestSourcePostgresRevisionAndHealth$'
```

The Postgres gate covers idempotent baseline migration, allowed/denied roles,
duplicate verification, source-only revision changes, repeatable reads,
revised vs as-known historical cutoffs, failed batch rollback, durable poll
cadence/backoff, competing/expired leases, distinct curated/scenario variants,
API bounds and restart of the same database. Native canonical reorg tests
remain separate.

An explicit read-only provider smoke is available separately from offline
CI: `STATS_TEST_EIA_LIVE=1 go test -run '^TestEIALiveProvider$' -v ./...`.
On 2026-12-05 it passed using the exact production Go HTTPS client and
reported the 2026-11-24 release, September 2026 $0.0952/kWh, and the pinned
workbook SHA above. This is provider-client proof, not deployed DB proof.
