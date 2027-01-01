# Explorer API, network stats, and energy-spend price oracle

The Explorer serves read-only chain data over HTTP: blocks, transactions, outputs, tokens and branches, network statistics with circulation and burn accounting, and an energy-spend reference for XPI. This page specifies its routes, the common response envelope, and the oracle methodology. The implementation is `explorer/` (Node server `server.mjs`, `oracle-api.mjs`; Go server `explorer/stats/`), reading the node's Chronik routes.

## Representation and common envelope

- All Explorer data routes are under `/api/v1/explorer`; `v1` is the Explorer API major version.
- The Explorer serves no Lotus Legacy routes; `/legacy/explorer` is reserved for them.
- The node's Chronik routes are at the bare Chronik root (`/{status,branches/*,outputs/*}` and `/explorer/*`). They serve binary Protobuf (`application/x-protobuf`) by default and canonical Proto3 JSON on `Accept: application/json`.

- **Hashes:** Standalone hashes in text forms (Explorer and Chronik URL paths, Proto3 JSON, WebSocket string subscriptions, RPC, REST, logs, and `decodepsbt`) follow the network profile's `rpc_genesis_byte_order`: byte-reversed 64 lowercase hex (`reverse-native`) across mainnet, testnet (`preview.10`+), and regtest. Binary forms (Chronik binary Protobuf `bytes` payloads, wire, disk, raw transaction/block/script/PSBT hex, keys, signatures, addresses, and domain/network constants `chain_id`, `profile_id`, `service_epoch`) always stay raw.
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

`/api/v1/explorer/status` reports `capabilities` booleans so a client can turn off what is not served.

| Capability | Source |
| --- | --- |
| `blocks`, `transactions`, `transaction_wire`, `outputs`, `assets`, `asset_events`, `branches`, `finality` | the node (`LotusCapabilities`, fields 1–7 and 10, `lotus_index.proto`) |
| `accepted_pool`, `detached_history` | the node; always `false` |
| `stats` | the Explorer: true when `blocks`, `transactions` and `outputs` are all true |
| `price_oracle` | the Explorer: true when `stats` is true and the network has a payout basis (mainnet or the public testnet) |

No `pool_telemetry` capability is reported.

### Block size limit (`/status`)

`block_size_limit` (field 13 of the status message) gives the consensus size limit of the block that follows the tip:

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
| `fee_rate { atoms_per_kcu, height, floor_atoms_per_kcu, block_id }` | 11 | The relay fee rate and floor rate in atoms per 1,000 cost units, with the tip `height` and 32-byte `block_id` (raw digest bytes in binary Protobuf; byte-reversed in Proto3 JSON on `reverse-native` nodes) read together from one tip. |
| `coin_lifespan { height, target_block_interval_seconds, min_blocks, max_blocks }` | 12 | The network's coin lifespan parameters: 120 seconds, 262,980 and 21,024,000 blocks on mainnet and testnet. It carries no rent; the rate a new coin is charged is field 15. |
| `dust_limit_atoms` | 14 | The consensus dust limit of the next block. |
| `rent_atoms_per_block_q32` | 15 | The rent of the next block: atoms per block per coin times $2^{32}$, a decimal string of a value up to 128 bits. A coin lives `min_blocks + floor(fee_share · 2^32 / rent)` blocks, at most `max_blocks`. |

Output and UTXO records carry `expiry_height`, the height from which anyone may spend the coin, for coins the node holds unspent. The [client changes](client-changes-testnet-reset.md) give the field numbers and how to test them.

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
| `GET /transactions/by-id/:txid/pending` | none | A transaction that waits for a block. 404 when it is in a block or unknown. |
| `GET /transactions/by-id/:txid/pending/inputs` | `cursor` | Its inputs in native order. |
| `GET /transactions/by-id/:txid/pending/outputs` | `cursor` | Its outputs in native order. |
| `GET /transactions/by-id/:txid/pending/wire` | `offset`, `length` | Its raw bytes, or 404 when `wire_available` is false. |
| `GET /outputs/:txid/:out_idx` | none | Historical output record (unspent, spent, or burned). |
| `GET /assets` | `page_size`, `cursor` | Known native token IDs in lexicographic native-byte order. |
| `GET /assets/:token_id` | none | Token detail and metadata availability. |
| `GET /assets/:token_id/events` | `page_size`, `cursor` | Aggregate token events ordered by `(height, tx_index)`. |
| `GET /assets/:token_id/outputs` | `view=history\|unspent`, `page_size`, `cursor` | Token output records. |
| `POST /branches/outputs` | JSON filter body | Branch output history with snapshot-bound cursor. |
| `POST /branches/utxos` | JSON filter body | Branch UTXO set with snapshot-bound cursor. |

### Waiting transactions

The confirmed index holds only transactions in blocks. The `/pending` routes read
a waiting transaction from the node and give it the same records, so one client
can show both. Their replies are `{api_version, txid, tx_status, data}` without a
snapshot. `tx_status` is `unconfirmed`, or `frozen` when Snowstorm froze it.
Everyone who asks for the same transaction within 5 seconds gets one reading.

- `/pending` `data`: `input_count`, `output_count`, `wire_size`, `lock`,
  `time_first_seen` (Unix seconds or null), `wire_available` and `totals`.
- A page of inputs or outputs is full at 100 items or about 200 KB. `cursor` is
  the index of its first item.
- The node does not say everything the index does. A coin's `creation` is null.
  A `spend` input whose coin has several spending paths has a null `path_index`
  and `witness_count`. An output's `unconfirmed_spend` has no `tx_status`, and
  the wire has a null `txhash`.
- `wire_available` is false when the node, or a relay in front of it, does not
  pass `/raw-tx/<txid>`.
- The development server (`explorer/server.mjs`) serves only the status.

Fields that were added to confirmed records:

- `/transactions/by-id/:txid` and `/transactions/by-hash/:txhash` have
  `totals: {output_atoms, fee_atoms}`, native coins only. `fee_atoms` is null for
  a coinbase. They also have `tokens: [{token_id, units}]`, one entry for each
  token the transaction moved, empty when it moved none: the units its outputs
  hold, or the units its inputs held when that is more, because the rest was
  burned. Never add units of one token to another's or to atoms. Both keys are
  left out when the node could not be read. A waiting transaction's `data` has
  the same two keys. A block has no such list: the node keeps none.
- `/outputs/:txid/:index` of an unspent coin has
  `unconfirmed_spend: {txid, input_index, tx_status}` when a waiting transaction
  spends it.

## Network stats, circulation, burns, and pool telemetry

These routes serve the network dashboard without exposing private node RPCs. Every chain-derived aggregate is bound to `(profile_id, genesis, tip, height)` and replaces affected ranges atomically on a reorg.

| Route | Query | Description |
| --- | --- | --- |
| `GET /stats` | `window_blocks` (optional, default `"144"`, max `"720"`) | Current canonical network statistics, qualified native-XPI accounting or explicit unknown values, mempool summary, and read-only pool telemetry. |
| `GET /stats/history` | `from`, `to` (aligned UTC timestamps or dates, inclusive/exclusive), `interval` (`"1h"` \| `"1d"` \| `"block"`), `page_size`, `cursor` | Reorg-safe timestamp buckets for qualified network activity, difficulty, estimated hashrate and explicit native output accounting. With `interval=block`, difficulty, estimated hashrate and block interval at real block times ([Block series](#block-series)). |

### `GET /stats` data schema

| Field | Type | Accounting rule |
| --- | --- | --- |
| `observed_at` | RFC 3339 string | UTC timestamp when the snapshot was computed. |
| `window_blocks` | u64 string | Block window used for the interval average. |
| `difficulty` | decimal string | Current tip difficulty relative to the target decoded from compact 0x1d00ffff, derived from native `nBits`; durable averages use an explicit 10^18 integer scale. |
| `hashrate_hs` | decimal string \| `null` | Estimated network hashrate now, in hashes/sec: the work of the last day's blocks (up to 720, whatever the window) over the time from the last block at least a day old to `observed_at`, so it falls while no block arrives. |
| `avg_block_interval_secs` | decimal string \| `null` | Observed mean inter-block interval over `window_blocks`. Null when fewer than two blocks or no positive timestamp span. |
| `supply.circulating_atoms` | u64 string \| `null` | XPI that exists after block `supply.through_height`: gross issuance less protocol burns and coins sent to burn outputs. It includes block rewards that cannot be spent yet (a reward waits 100 blocks) and coins whose keys are lost. The genesis outputs are not coins and are not counted. |
| `supply.through_height` | u64 string, only with known supply | The block the supply values belong to. It can be a few seconds behind `snapshot.height` after a new block. |
| `supply.cumulative_burned_atoms` | u64 string \| `null` | What the protocol removed from genesis through `through_height`: half of all fees, what token outputs burn, and rewards a miner left unclaimed. Coins sent to a burn output are listed as explicit burns instead. |
| `supply.gross_issuance_atoms` | u64 string \| `null` | The sum of block subsidies from genesis through `through_height`, before burns. |
| `supply.annualized_inflation_pct` | `null` | Not calculated. |
| `rewards` | object | Block `height`'s `total_subsidy_atoms`, `burned_fees_atoms` (its protocol burns), `net_issuance_atoms` (subsidy less all burns, signed), `miner_atoms`, `staker_atoms` and `treasury_atoms`, each an atoms string or `null`. `coinbase_payout_atoms` is the exact gross qualified native payout. The split is read from what the coinbase paid; see [reward split](#reward-split). |
| `activity.non_coinbase_tx_count` | u64 string | Non-coinbase transactions in `window_blocks`. |
| `mempool` | object \| `null` | `{ tx_count, bytes, min_fee_per_kb_atoms }` when a public mempool source is configured; `null` otherwise. |
| `mining_pool` | object \| `null` | Aggregate pool telemetry (`fee_bps`, `active_workers`, `share_window_secs`, `blocks_found`, `payout_count`, `observed_at`). No telemetry source is connected, so the field is always `null`. It is never inferred from coinbase text and never exposes worker identities. |

### Reward split

How a block's reward is divided is node policy, not a consensus rule, so the split comes from each coinbase's own outputs. `treasury_atoms` is known when the last output pays the default treasury exactly a quarter of the total, rounded down. `staker_atoms` is the same amount paid by the output just before it, or `"0"`: no staking reward is paid until Avalanche has a quorum. `miner_atoms` is everything else, a pool's fee included. All three are `null` for a block whose coinbase has another shape, such as one that pays a treasury slate chosen by vote, and in a history bucket that holds such a block.

## Energy-spend XPI reference

The reference estimates the expected electricity spent per XPI under disclosed assumptions. It is not an exchange rate, redemption claim, guarantee of value, floor, actual miner contract price, or measurement of all miner electricity use.

The qualified public network is the current Lotus testnet, not Lotus Legacy or mainnet. It is not eligible for real-money use.

### Methodology `pow-avu-v2`

- For each included canonical block, decode the compact target T. The expected nonce trials are the integer H = floor(2^256 / (T + 1)).
- A Lotus trial evaluates the complete tagged proof-of-work path including the final BlockID hash, not generic BLAKE3 bulk throughput.
- Genesis is not a rewarded mining observation. It is excluded from both numerator and denominator.

For hardware assumption e (joules per billion complete trials) and electricity rate p (USD/kWh), selected at the block's native UTC timestamp:

- energy in kWh = H × e / 3,600,000,000,000,000;
- AVU/XPI = sum(energy) × 1,000,000 / sum(matching reward atoms);
- USD/XPI = sum(energy × p) × 1,000,000 / sum(matching reward atoms).

| Constant | Value |
| --- | --- |
| 1 AVU | 1 kWh |
| 1 XPI | 1,000,000 atoms |
| Output precision | 24 significant decimal digits, rounded once, no exponent notation |

#### Arithmetic

- Arithmetic is exact integer or rational arithmetic, rounded once at output.
- Returned values are decimal strings, not IEEE 754 currency amounts.
- A historical bucket uses all its included work, not a truncated trailing window.
- A historical bucket uses the dated source inputs that applied, not the current value.

#### Reward basis

- Mainnet and the public testnet use `assumptions.reward_basis = "native_coinbase_payout_share"` with `assumptions.reward_share = {numerator: "1", denominator: "2"}`: `matching_reward_atoms` is floor(summed priced payout × 1/2), genesis excluded.
- Other profiles use `verified_miner_reward`. If it is not proven, the reference is null.
- A missing denominator, energy assumption or retail rate yields null, never zero.

#### Coverage and inputs

- Calculation coverage distinguishes post-genesis included blocks (`priced_blocks`), known work, known payout and dated hardware and electricity inputs.
- Source freshness is independent of a missing reward denominator.
- `calculation_inputs` groups exact work and matching payout atoms by the applied efficiency and electricity observation IDs. Reproduce a quote from their exact rational and decimal values, not by multiplying rounded average fields.
- Durable bucket rows include exact expected work and matching reward atoms.
- The EIA industrial US monthly retail series is attributed to EIA EPM Table 5.3.
- The hardware model scenario is not a measured benchmark.
- `/oracle/methodology` and the observation resources give provenance.

### Public routes (relative to /api/v1/explorer)

| GET path | Query semantics |
|---|---|
| `/price` | `window_blocks` 1–720 (default 144), optional `as_known_at`, `strict=true`, `snapshot_token` |
| `/stats` | `window_blocks` 1–720 (default 144), `snapshot_token` |
| `/price/history`, `/stats/history` | `from`, exclusive `to`, `interval=1h\|1d`, `page_size=1..100`, `cursor`, `snapshot_token`, optional `as_known_at` |
| `/stats/history?interval=block` | the same, with `page_size=1..720` (default 720) |
| `/electricity/history`, `/mining/efficiency/history` | optional paired UTC dates `from`, exclusive `to` (up to 20 years, 1900–2200), `as_known_at`, `revisions=all` (explicit range up to two years, no cutoff), `page_size=1..100`, `cursor`, `snapshot_token` |
| `/oracle/methodology` | optional `snapshot_token` |

#### History ranges

| Limit | Value |
| --- | --- |
| Date range | 1970 to 2200 |
| Date forms | `YYYY-MM-DD`, or an aligned RFC 3339 UTC hour boundary `YYYY-MM-DDTHH:00:00Z`; a daily boundary requires `00:00:00` |
| Buckets per bounded range | at most 168 hourly or 366 daily |
| Block series | hour boundaries, at most 366 days, at most 720 points |

- Without a date range, the route returns the latest bounded interval ending after the current UTC bucket.
- A self-hosted Explorer without durable stats serves the recent-window history route with no date parameters. It reports `history_coverage.complete=false` with a reason and claims no long-range history.
- An explicit range without a durable source returns 503, not a substituted recent series. For earlier ranges, a client requests a separate bounded interval.
- Timestamps are header time, which can regress or be forward dated. An empty UTC bucket is not a zero-price observation.
- The recent-window fallback reports the timestamp extent it actually observed, without implying complete date coverage.
- A nonempty bucket identifies its height scope. A current, provisional bucket can change as records arrive.

#### Block series

`/stats/history?interval=block` describes the blocks themselves, not hours or days. Up to 720 blocks in the range give one item per block. More blocks are grouped into runs of the same number of consecutive blocks, the smallest number that gives at most 720 items; runs count back from the newest block, so only the oldest can be shorter. An item sits at the time of the last block in its run. The Explorer draws its hashrate, difficulty, block interval, issuance, miner reward and treasury share per block charts from it.

| Field | Meaning |
| --- | --- |
| `time` | Timestamp of block `through_height`, in Unix seconds |
| `from_height`, `through_height`, `block_count` | The blocks the item covers |
| `avg_difficulty` | Mean difficulty of those blocks |
| `avg_block_interval_secs` | Mean time per block from the block before `from_height` to `through_height`. Negative when timestamps go backwards; null for the genesis block |
| `hashrate_hs` | The `/stats` hashrate as of `time`: the work of the day of blocks up to `through_height` (up to 720) over the time they took. Null while there is less than a day of blocks before it |
| `avg_issuance_atoms` | Mean subsidy per block in whole atoms, rounded down: the block's own subsidy when the item covers one block. Genesis issues nothing: it does not count in the mean, and its own three amounts are null |
| `avg_miner_atoms`, `avg_treasury_atoms` | Mean paid per block to the miner and to the treasury, rounded down. These parts include half the fees, as in `rewards`. Null when the split of any of the item's blocks is unknown |

- Items are in height order; `time` can go backwards.
- The three amounts are null where supply is not known: without durable stats, and until the supply columns reach the tip.
- In the `1h` and `1d` buckets of `/stats/history` and `/price/history`, `hashrate_hs` is the same figure as of the bucket's last block. `/price` reports the `/stats` hashrate.

#### Envelope, paging and errors

- Every successful response keeps the v1 envelope: `api_version`, `snapshot_token`, `snapshot`, `coverage`, `data`.
- `coverage` is canonical height coverage, not date coverage or monetary-state accounting.
- History adds `history_coverage`, `dataset_revision`, `history_revision`, `mode` and `as_known_at`.
- `history_coverage.through_height` is the last block the items count, and with durable stats `through_block_id` is its hash. After a new block it can be behind `snapshot.height` for a few seconds: the last complete history is served until the next one is ready, never a mix of the two.
- A continuation binds the normalized query, interval or range, methodology, dataset and history revisions and the snapshot. Repeat the same query and snapshot token with `next_cursor`.
- A client restarts a stale pagination sequence; it never blends pages.

| Condition | Response |
| --- | --- |
| chain or source revision changed | `409 stale_snapshot` |
| malformed query or cursor | `400 invalid_request` |
| unqualified, or index unavailable | `503 index_unavailable` |

#### Caching and bounds

- Responses carry `Cache-Control: no-store`. A client may keep showing a previous sample marked stale, but never treats it as live.
- A public response is at most 256 KiB; the page size may be reduced to fit.
- Server ingestion and read concurrency are limited. Clients do not issue unbounded parallel history calls.

### Source vintages

Observation resources return `items`. Each item has: series and `series_id`, ID, kind, effective UTC period, publication date when evidence exists, first and last verified retrieval timestamps, original and normalized exact values and units, region, provenance and source URL, publication release, digest, and status.

#### Revisions

- Source revisions preserve prior observations. The persistent source resources expose every vintage in a bounded explicit range with `revisions=all`.
- A bundled baseline is not a complete revision audit.
- Revised history selects the newest validated vintage of an effective observation.
- `as_known_at` also excludes data not yet verified at that instant. A later publication is not evidence of what was known earlier.
- The latest prior valid observation may be carried forward only under disclosed dates and freshness. No future observation is substituted.
- A bundled verified baseline is identified as such. A failure of a configured persistent source does not silently switch to the baseline, and a baseline is never shown as live ingestion.

#### Freshness

| Input | Fresh when |
| --- | --- |
| Monthly electricity rate | effective period ended at most 100 days ago, last verified at most 14 days ago, and (for a persistent source) the latest poll did not fail |
| Measured hardware efficiency | a curated observation effective at most 365 days ago |

- A stale numeric estimate can remain visible, but reference eligibility is false.
- Hardware scenarios are separate from measured hardware observations. Absence of measured Lotus-trial power evidence is not zero.
- No SHA-256 or Bitcoin mining data enters Lotus calculations.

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
    reward_basis: 'native_coinbase_payout_share' | 'verified_miner_reward';
    reward_share?: { numerator: string; denominator: string }; // with native_coinbase_payout_share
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

- Price history items keep the earlier fields and add block count, a provisional flag, the applicable observation IDs, and qualified payout and coverage when durable.
- Stats history buckets include counts, difficulty and interval estimate, gross payout and explicit native burn where proved. A block series has only the [fields above](#block-series).
- `issuance_atoms`, `burned_atoms` (protocol burns), `net_issuance_atoms`, `miner_atoms` and `treasury_atoms` are sums over the bucket's blocks; `cumulative_issuance_atoms`, `cumulative_burned_atoms` and `circulating_atoms` are as of its last block. All stay null until the data reaches back to genesis. A gross native coinbase sum is never relabelled as supply.
- `/stats` may carry an accounting subobject with genesis-reconciled totals and reason and coverage, distinct from the earlier unknown supply fields.

### Consumer examples (synthetic units only; not a testnet pilot)

For an independently qualified, non-testnet reference R in USD/XPI and rate E in USD/kWh, use exact decimal arithmetic:

- USD supplier cost C gives AVU = C/E and XPI = C/R.
- With a merchant's own acceptance fraction f and margin m, required XPI = C × (1+m)/(R × f), rounded up once to atoms.

Synthetic illustration (fictional numbers, not recommended pricing): C=1.08, E=0.09, R=0.18 give 12 AVU and 6 XPI at the neutral reference. With f=0.90 and m=0.10 the merchant's quote is 7.333334 XPI (7,333,334 atoms).

- A merchant may lock that quote and the reference snapshot for five minutes in its own system. The neutral oracle has no quote lock, discount, margin, treasury limits or settlement behavior.
- Customer-visible values are XPI or AVU; USD is for internal accounting and cost.

#### Strict consumers

- A strict commercial consumer pins chain, profile, genesis and checkpoint, and checks freshness and qualification before accepting a positive rate. It uses `strict=true` and validates the response independently.
- Public testnet and model-only scenarios are rejected even when the price is positive. No public testnet response is commercially eligible.
- The Top-Up `ExplorerOracle` parser checks only API v1 and a positive decimal with at most 8 fractional places. It rejects tiny prices but checks neither network nor freshness, so it is not a production-safe consumer. Tiny testnet values are never rounded up to make it accept them.
- The oracle introduces no fiat payout or exchange.
