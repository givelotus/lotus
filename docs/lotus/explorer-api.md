# Explorer API, network stats, and energy-spend price oracle

Status: active development draft, promoting and extending the `/api/v1/explorer` contract ([implementation plan](research/plans/lotus-v2-explorer-api.md)) with canonical network statistics (`/api/v1/stats`), circulation/burn accounting, hosted pool telemetry (Issue #47), and the PoW energy-spend XPI price oracle.

## Representation and common envelope

All Explorer data endpoints live under `/api/v1/explorer` (where `v1` is the Explorer API major version; Lotus Legacy endpoints, if ever added, use `/legacy/explorer`). Underlying `lotusd` Chronik routes live at the bare Chronik root (`/{status,branches/*,outputs/*}` and `/explorer/*`), serving binary Protobuf (`application/x-protobuf`) by default and canonical Proto3 JSON on `Accept: application/json`.

- **Hashes:** 64 lowercase hex characters in native digest/wire order (never reversed).
- **Integers and amounts:** All integers in new routes (heights, counts, flags, atom amounts) are canonical unsigned decimal strings. Fixed-point ratios and prices (`avu_per_xpi`, `usd_per_xpi`, `usd_per_kwh`, `inflation_pct`) are canonical decimal strings with explicit units. Booleans remain JSON booleans; unavailable values are `null` (never `0`).
- **Common success envelope:**

```json
{
  "api_version": "1",
  "snapshot_token": "<opaque-string>",
  "snapshot": {
    "chain_id": "<hex32>",
    "genesis": "<hex32>",
    "profile_id": "<hex32>",
    "tip": "<hex32>",
    "height": "1401052",
    "service_epoch": "<opaque-string>",
    "generation": "42"
  },
  "coverage": {
    "from_height": "0",
    "through_height": "1401052",
    "complete": true,
    "scope": "canonical_confirmed"
  },
  "data": {}
}
```

Every data route accepts optional `snapshot_token` to pin multi-request views to one canonical tip and Avalanche-finalized boundary. A reorg or finalized-boundary change invalidates stale pins with `409` (or `503` while in flight).

### Capabilities (`/status`)

`/api/v1/explorer/status` reports `capabilities` booleans so clients degrade honestly:

`blocks`, `transactions`, `transaction_wire`, `outputs`, `assets`, `asset_events`, `branches`, `accepted_pool`, `detached_history`, `finality`, `stats`, `pool_telemetry`, `price_oracle`.

### Block size limit (`/status`)

`block_size_limit` (field 13 of the status message) gives the consensus size limit of the block that follows the tip (C25):

| Field | Meaning |
| --- | --- |
| `limit` | Largest size in bytes the next block may declare: 4 times `median`, at least 32,000,000. |
| `median` | Median, in bytes, of the 5,040 sizes the limit is computed from: the declared sizes of the last 5,040 blocks, with 0 for each one a chain younger than 5,040 blocks lacks. |
| `window` | How many of those 5,040 sizes are sizes of blocks: 5,040, or the chain's length while it is shorter. |
| `height` | Height of the tip the limit was computed on. |

It is absent when the node has no chain tip. The node's RPCs report the same numbers: `getblockchaininfo` and `getmininginfo` as `block_size_limit`, `block_size_median` and `block_size_window`, and `getblocktemplate` as `sizelimit` (with `sigchecklimit`, one check per 141 bytes of it). A wallet does not need the limit to build a payment: a node relays a transaction of at most 100,000 bytes, far below the floor of the limit, so any transaction a node relays fits a block.

### Fee rate, dust limit, rent and coin lifespan (`/status`)

Four fields of the status message give a wallet what it needs to price a transaction and to know how long its coins live. All are for the block that follows the tip named by `fee_rate.height`, and all are absent when the node cannot price.

| Field | Number | Meaning |
| --- | --- | --- |
| `fee_rate { atoms_per_kcu, height, floor_atoms_per_kcu, block_id }` | 11 | The relay fee rate and floor rate in atoms per 1,000 cost units, with the tip `height` and 32-byte `block_id` (digest order) read together from one tip (P05). |
| `coin_lifespan { height, target_block_interval_seconds, min_blocks, max_blocks }` | 12 | The network's coin lifespan parameters (C16b): 120 seconds, 262,980 and 21,024,000 blocks on mainnet and testnet. It carries no rent; the rate a new coin is charged is field 15. |
| `dust_limit_atoms` | 14 | The consensus dust limit of the next block (C14c). |
| `rent_atoms_per_block_q32` | 15 | The rent of the next block: atoms per block per coin times $2^{32}$, a decimal string of a value up to 128 bits. A coin lives `min_blocks + floor(fee_share · 2^32 / rent)` blocks, at most `max_blocks`. |

Output and UTXO records carry `expiry_height`, the height from which anyone may spend the coin, for coins the node holds unspent. The [client changes](client-changes-testnet-reset.md) give the field numbers, the node branch that adds each, and how to test them.

## Core chain routes

| Route | Query / Body | Description |
| --- | --- | --- |
| `GET /status` | none | Readiness, anchors, binding, coverage, capabilities, limits, the relay fee rate (`fee_rate`), the coin lifespan (`coin_lifespan`), the size limit of the next block (`block_size_limit`), the dust limit (`dust_limit_atoms`) and the coin rent (`rent_atoms_per_block_q32`). |
| `GET /blocks` | `before_height`, `page_size`, `cursor` | Descending canonical block summaries. |
| `GET /blocks/by-height/:height` | none | Canonical block detail at height. |
| `GET /blocks/:block_id` | none | Canonical block detail by block ID. |
| `GET /blocks/:block_id/transactions` | `page_size`, `cursor` | Block transaction summaries in native index order. |
| `GET /transactions/by-id/:txid` | none | Transaction detail by TxID (returns both TxID and TxHash). |
| `GET /transactions/by-hash/:txhash` | none | Transaction detail by wire TxHash. |
| `GET /transactions/by-id/:txid/inputs` | `page_size`, `cursor` | Input descriptors in native order. |
| `GET /transactions/by-id/:txid/outputs` | `page_size`, `cursor` | Output records in native order. |
| `GET /transactions/by-id/:txid/witnesses` | `input_index`, `page_size`, `cursor` | Witness descriptors for an input. |
| `GET /transactions/by-id/:txid/wire` | `offset`, `length` | Bounded raw transaction byte chunk. |
| `GET /outputs/:txid/:out_idx` | none | Historical output record (unspent, spent, or burned). |
| `GET /assets` | `page_size`, `cursor` | Known native token IDs in lexicographic native-byte order. |
| `GET /assets/:token_id` | none | Token detail and metadata availability. |
| `GET /assets/:token_id/events` | `page_size`, `cursor` | Aggregate token events ordered by `(height, tx_index)`. |
| `GET /assets/:token_id/outputs` | `view=history\|unspent`, `page_size`, `cursor` | Token output records. |
| `POST /branches/outputs` | JSON filter body | Branch output history with snapshot-bound cursor. |
| `POST /branches/utxos` | JSON filter body | Branch UTXO set with snapshot-bound cursor. |

## Network stats, circulation, burns, and pool telemetry

These routes satisfy the canonical network dashboard requirements (Issue #47) without exposing private daemon RPCs. All chain-derived aggregates are bound to `(profile_id, genesis, tip, height)` and must replace affected ranges atomically on reorg.

| Route | Query | Description |
| --- | --- | --- |
| `GET /stats` | `window_blocks` (optional, default `"144"`, max `"720"`) | Current canonical network statistics, qualified native-XPI accounting or explicit unknown values, mempool summary, and read-only pool telemetry. |
| `GET /stats/history` | `from`, `to` (aligned UTC timestamps or dates, inclusive/exclusive), `interval` (`"1h"` \| `"1d"`), `page_size`, `cursor` | Reorg-safe timestamp buckets for qualified network activity, difficulty, estimated hashrate and explicit native output accounting. |

### `GET /stats` data schema

| Field | Type | Accounting rule |
| --- | --- | --- |
| `observed_at` | RFC 3339 string | UTC timestamp when the snapshot was computed. |
| `window_blocks` | u64 string | Block window used for hashrate and interval averages. |
| `difficulty` | decimal string | Current tip difficulty relative to the target decoded from compact 0x1d00ffff, derived from native `nBits`; durable averages use an explicit 10^18 integer scale. |
| `hashrate_hs` | decimal string \| `null` | Estimated network hashrate in hashes/sec over `window_blocks`. |
| `avg_block_interval_secs` | decimal string \| `null` | Observed mean inter-block interval over `window_blocks`. Null when fewer than two blocks or no positive timestamp span. |
| `supply.circulating_atoms` | u64 string \| `null` | Reconciled spendable native-XPI UTXO sum if available; not economic circulation or a measure of lost coins. |
| `supply.cumulative_burned_atoms` | u64 string \| `null` | Cumulative protocol-burned native XPI only where the deployed chain rules and complete monetary accounting qualify it. Explicit burn outputs alone do not establish all fee/expiry burns. |
| `supply.gross_issuance_atoms` | u64 string \| `null` | Cumulative minted subsidy through `snapshot.height`. |
| `supply.annualized_inflation_pct` | decimal string \| `null` | Net annualized issuance rate over `window_blocks` relative to `circulating_atoms`. |
| `rewards` | object | Latest block's `total_subsidy_atoms`, `miner_atoms`, `staker_atoms`, `treasury_atoms`, and `burned_fees_atoms` (each decimal atoms string or `null` when unqualified). An optional `coinbase_payout_atoms` is the exact gross qualified native payout. |
| `activity.non_coinbase_tx_count` | u64 string | Non-coinbase transactions in `window_blocks`. |
| `mempool` | object \| `null` | `{ tx_count, bytes, min_fee_per_kb_atoms }` when a public mempool source is configured; `null` otherwise. |
| `mining_pool` | object \| `null` | Read-only aggregate telemetry for the hosted browser mining pool (`fee_bps`, `active_workers`, `share_window_secs`, `blocks_found`, `payout_count`, `observed_at`); `null` when unavailable. Never inferred from coinbase text and never exposes worker identities. |

## Energy-spend XPI reference

The reference estimates expected electricity expenditure per XPI under disclosed assumptions. It is not an exchange rate, redemption claim, guarantee of value, floor, actual miner contract price, or measurement of all miner electricity use. The currently qualified public network is **current Lotus testnet**, not Lotus Legacy or mainnet. It is not eligible for real-money use.

### Methodology `pow-avu-v2`

For each included canonical block, decode compact target T and take integer expected nonce trials H = floor(2^256 / (T + 1)). A Lotus trial evaluates the complete tagged PoW path including the final BlockID hash, not generic BLAKE3 bulk throughput. Genesis is not a rewarded mining observation and is excluded from both numerator and denominator for the testnet proxy.

For hardware assumption e (joules per billion complete trials) and electricity rate p (USD/kWh), selected at the block's native UTC timestamp:

- energy in kWh = H × e / 3,600,000,000,000,000;
- AVU/XPI = sum(energy) × 1,000,000 / sum(matching reward atoms);
- USD/XPI = sum(energy × p) × 1,000,000 / sum(matching reward atoms).

1 AVU = 1 kWh; 1 XPI = 1,000,000 atoms. Exact integer/rational arithmetic rounds once at output to 24 significant decimal digits, without exponent notation. Returned values are decimal strings, not IEEE754 currency amounts. Historical buckets use all their included work, not a silently truncated trailing window, and use dated applicable source inputs rather than the current value.

The public testnet uses `assumptions.reward_basis = "native_coinbase_payout"`, summing qualified gross plain-native coinbase outputs across all recipients. This is a proxy, not qualified miner share, gross issuance or spendable supply. Other profiles use `verified_miner_reward`; if not proven the reference is null. Missing denominators, energy assumptions or retail rates yield null, never zero. Calculation coverage distinguishes post-genesis included blocks (priced_blocks), known work, known payout and dated hardware/electricity inputs. Source freshness is independent of a missing reward denominator. Current calculation_inputs groups exact work and matching payout atoms by applied efficiency/electricity observation IDs; use their exact rational and decimal values to reproduce the quote without multiplying rounded average fields. Durable bucket rows include exact expected work and matching reward atoms. Current EIA industrial US monthly retail series is attributed to EIA EPM Table 5.3; hardware model scenario is explicitly not a measured benchmark. See `/oracle/methodology` and observation resources for provenance.

### Public routes (relative to /api/v1/explorer)

| GET path | Query semantics |
|---|---|
| `/price` | `window_blocks` 1–720 (default 144), optional `as_known_at`, `strict=true`, `snapshot_token` |
| `/stats` | `window_blocks` 1–720 (default 144), `snapshot_token` |
| `/price/history`, `/stats/history` | `from`, exclusive `to`, `interval=1h\|1d`, `page_size=1..100`, `cursor`, `snapshot_token`, optional `as_known_at` |
| `/electricity/history`, `/mining/efficiency/history` | optional paired UTC dates `from`, exclusive `to` (up to 20 years, 1900–2200), `as_known_at`, `revisions=all` (explicit range up to two years, no cutoff), `page_size=1..100`, `cursor`, `snapshot_token` |
| `/oracle/methodology` | optional `snapshot_token` |

History dates are between 1970 and 2200 and use YYYY-MM-DD or aligned RFC3339 UTC hour boundaries YYYY-MM-DDTHH:00:00Z; daily boundaries require 00:00:00. Maximum 168 hourly or 366 daily buckets per bounded date range. Without a date range defaults to the latest bounded interval ending after the current UTC bucket. Self-hosted without durable stats can still serve the old recent-window history route with no date parameters; `history_coverage.complete=false` and explicit reason, no claim of long-range history. Explicit ranges without durable source return 503, not a substituted recent series. For earlier ranges clients request a separate bounded interval. Timestamps are native header time, which can regress or be forward dated; empty UTC buckets are not zero-price observations. Recent-window fallback also reports its actual observed timestamp extent, without implying complete date coverage. Returned nonempty buckets identify their height scope; a current/provisional bucket can change as records arrive.

Every successful response keeps the v1 envelope: `api_version`, native `snapshot_token`, `snapshot`, `coverage`, `data`. Native coverage indicates canonical height coverage, not date coverage or monetary-state accounting. History adds `history_coverage`, `dataset_revision`, `history_revision`, `mode`, `as_known_at`; continuation binds normalized query, interval/range, methodology, dataset and history revisions and native snapshot. Repeat the same query and snapshot token with next_cursor; changed chain or source revision returns 409 stale_snapshot, malformed query/cursor 400 invalid_request, unqualified/index unavailable 503 index_unavailable. Clients should restart a stale pagination sequence, not blend pages. HTTP Cache-Control: no-store; clients may keep an explicitly stale displayed previous sample but cannot treat it as live. All reads are bounded to 256 KiB public responses (page size may be reduced to fit), server ingestion and read concurrency limited; do not issue unbounded parallel history calls.

### Source vintages

Observation resources return `items` with series/series_id, ID, kind, effective UTC period, publication date when evidence exists, first and last verified retrieval timestamps, original and normalized exact values/units, region, provenance/source URL, publication release, digest, and status. Source revisions preserve prior observations; the persistent source resources expose every vintage in a bounded explicit range with `revisions=all`. A bundled baseline is not a complete revision audit. Revised history selects the newest validated vintage of an effective observation; `as_known_at` additionally excludes data not yet verified by that instant. A later publication is not evidence of what was known earlier. The latest prior valid observation may be carried forward only under disclosed dates and freshness. No future observation is substituted. A bundled verified baseline is explicitly identified as such; a configured persistent source failure does not silently switch to baseline. Monthly rate freshness allows normal publication lag (effective period end at most 100 days old, last verification at most 14 days old, and no failed latest poll when persistent). A stale numeric estimate can remain visible but reference eligibility is false; a bundled baseline is never represented as live ingestion. Measured efficiency freshness requires a currently curated observation effective at most 365 days ago. Hardware scenarios are separate from measured hardware observations; absence of measured Lotus-trial power evidence is not zero. No SHA-256/Bitcoin mining data enters Lotus calculations.

### Typed consumer fields

```ts
type Decimal = string;
type PriceReference = {
  asset: 'XPI';
  kind: 'energy_spend_reference';
  methodology_version: string;
  observed_at: string;
  window_blocks: string;
  avu_per_xpi: Decimal | null;
  usd_per_xpi: Decimal | null;
  kwh_per_block: Decimal | null;
  expected_hashes_per_block: string;
  hashrate_hs: Decimal | null;
  avg_miner_reward_atoms: string | null;
  avg_coinbase_payout_atoms?: string | null;
  dataset_revision: string;
  qualification: {
    network: 'testnet' | 'other';
    chain: 'qualified';
    assumptions: 'model' | 'measured' | 'unavailable';
    electricity: 'current' | 'stale' | 'unavailable';
    hardware_freshness: 'current' | 'stale' | 'model' | 'unavailable';
    commercial_eligible: boolean;
    strict_eligible: boolean;
    reference_eligible: boolean;
    profile: string | null;
    block_one: string | null;
  };
  assumptions: {
    reward_basis: 'native_coinbase_payout' | 'verified_miner_reward';
    algorithm: 'BLAKE3';
    hardware_profile: string;
    efficiency_j_per_gh: Decimal | null;
    usd_per_kwh: Decimal | null;
    rate_source: string | null;
    rate_effective_date: string | null;
    // arrays identify each applied dated input, including exact ratios when relevant
    electricity_observations: object[];
    efficiency_observations: object[];
  };
};
```

Price history items retain legacy fields plus block count, provisional flag, applicable observation IDs, and qualified payout/coverage when durable. Stats history items include counts, difficulty and interval estimate, gross payout and explicit native burn where proved; full supply, issuance, protocol burns and fund allocations remain null unless qualified. Do not relabel gross native coinbase sum as supply. `/stats` may expose an accounting subobject with genesis-reconciled totals and reason/coverage, distinct from legacy unknown supply fields.

### Consumer examples (synthetic units only; not a testnet pilot)

For an independently qualified, non-testnet reference R in USD/XPI and rate E USD/kWh, use exact decimal arithmetic. USD supplier cost C → AVU = C/E. XPI = C/R. If a merchant independently chooses acceptance fraction f=0.90 and margin m=0.10, required XPI = C × (1+m)/(R × f), round up once to atoms. For a synthetic illustration C=1.08, E=0.09, R=0.18, then 12 AVU and 6 XPI at neutral reference; merchant-specific quote 7.333334 XPI (7,333,334 atoms). These numbers are fictional and not recommended pricing. A merchant may lock that quote and the relevant reference snapshot for five minutes in its own system; the neutral oracle has no quote lock, discount, margin, treasury limits or settlement behavior. Customer-visible values should be XPI or AVU; USD is for internal accounting/cost.

A strict commercial consumer pins chain/profile/genesis/checkpoint and checks freshness/qualification before accepting positive rates; use `strict=true` and independently validate the response. Public testnet and model-only scenarios must be rejected even if the price is positive. No current public testnet response is commercially eligible. The existing Top-Up `ExplorerOracle` parser only checks API v1 and a positive decimal with at most 8 fractional places; it rejects tiny prices, but does not check network or freshness. This is **not** a production-safe contract without consumer qualification changes. Do not round up tiny testnet values to make that parser accept them. No new fiat payout or exchange is introduced.
