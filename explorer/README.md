# Lotus V2 explorer

This browser client implements the private `/api/v1/explorer` contract in
[the explorer API specification](../docs/lotus/research/plans/lotus-v2-explorer-api.md). It browses canonical blocks, both native
transaction identities, paged inputs/outputs/witnesses, bounded wire chunks,
assets/events/history/unspent outputs and branch/path predicates. Native amounts
are exact integer strings. A pinned Explorer shows a transaction that waits for a
block on the same page as a confirmed one. The page becomes the confirmed one when
the transaction is mined, and says so when it is dropped or replaced
([API](../docs/lotus/explorer-api.md#waiting-transactions),
[stats/pending_tx.go](stats/pending_tx.go)).

A block and its coinbase transaction can display a **Coinbase message**: the
text of a recognized Lotus `lotus:vanity:v1` coinbase payload, without that
tag, or else each data push that is text, such as a pool miner's message
(`coinbaseMessages` in [src/miner-message.ts](src/miner-message.ts)). The client follows the coinbase input's
bounded wire reference in the same pinned observation and shows valid text
in isolation. Tabs and line breaks show as written; any other control character,
a text-direction mark or invalid UTF-8 leaves the message as hex. On this page
and the transaction page an `https://` address becomes a link when its host is
plain ASCII and not `xn--` ([src/message-text.ts](src/message-text.ts)).
Unrecognized or invalid messages remain opaque. Inclusion
commits the bytes, but establishes no authorship.

A transaction page shows each coinbase input's data as exact hex and, for each
data push that is text, as text ([src/coinbase-data.ts](src/coinbase-data.ts),
read by [app/utils/coinbase-data-loader.ts](app/utils/coinbase-data-loader.ts)).
The bytes come from the input's `coinbase_data.wire_ref` range of the
transaction wire. A legacy-format coinbase input (the mainnet genesis spend)
has no `wire_ref`, so its input script is read from the transaction's wire.

Genesis outputs are not issuance and never enter the coin set. A block's
`totals` therefore carry `reward_atoms: null` and `genesis_output_atoms` at
height 0, and every reward display names the genesis block instead
(`addBlockTotals` in [stats/chronik_proxy.go](stats/chronik_proxy.go),
mirrored in [server.mjs](server.mjs)).

The pages of one record (transaction, output, block, token, branch, address and
index status) use the width of the screen and show only what says something:
[FactList.vue](app/components/FactList.vue) lays out short facts and full hashes,
[CoinCard.vue](app/components/CoinCard.vue) one input or output, and
[coin-facts.ts](app/utils/coin-facts.ts) decides which of its facts apply. They
have no fold-outs. A field that is left out because it is empty, unknown or
always the same is in the API answers linked by
[RawData.vue](app/components/RawData.vue); exact values stay on hover.
Difficulty is derived from the header bits by
[src/block-header.ts](src/block-header.ts), pinned to the stats server's value
by `tests/block-header.test.mjs` and `stats/block_header_difficulty_test.go`.

## Explorer ancestry

Maff’s [LotusiaStewardship explorer](https://github.com/LotusiaStewardship/lotus-explorer/tree/294c50e2c2069b78b0d8bcc0ef5716ba315c9834) and [personal repository](https://github.com/maff1989/lotus-explorer/tree/294c50e2c2069b78b0d8bcc0ef5716ba315c9834) resolve to the same 2.4.7 commit. Its README lists the historical GiveLotus explorer host. That stack uses Express, Pug, MongoDB, RPC, and Chronik. The current GiveLotus dashboard serves different assets. Its exact source lineage has not been verified.

The V2 client in this directory started independently in Lotus commit
`9f2ff3596d07e9fbe29821790ebfc0e15951dee2`. The source above is a reference for
search and navigation. The native V2 Chronik contract owns chain observations.
Nakamoto can decode transaction bytes for additional inspection without acting
as a second indexer.

## Network statistics and member views

The V1 explorer exposed public supply, burned XPI, difficulty, hashrate and
mining charts. Keep chain-wide V2 measurements public and use the same
read-only data in any member view. A Citizen account can add saved views,
alerts, or an operator's own worker and payout history.

V2 can show confirmed block counts and timestamps, reward transactions, and
unverified miner messages today. A pool share chart needs an explicit block
window, an unknown category, and documented attribution. A coinbase message
alone does not establish pool identity. Individual worker shares and estimated
payouts come from the pool operator and do not follow from public blocks.

The supply counts every reward paid, including those too recent to spend, less
everything burned ([stats/README.md](stats/README.md#supply)). Gross issuance is
a separate metric: its running total has a chart of the issuance of each block under it. Keep amounts in exact integer atoms and label testnet data. Estimates
such as network hashrate need a stated work and time window.

### Mining electricity cost

The scenario calculator uses the miner's wall power and expected share of
network payouts to estimate kWh per XPI and the electricity-only break-even
in USD. One AVU is one kWh. Payout and network hashrate should use the same
period and the same Lotus chain. Include only the miner's share of subsidy
and fees. If fees are unavailable, use the miner's subsidy and disclose the
basis when reporting the result. The calculator publishes no
live price or testnet valuation. The network hashrate and the payout are read again
with each new block the live stream announces ([mining.vue](app/pages/mining.vue)),
unless the reader typed their own; an emptied field is live again. The payout follows
the hashrate in the form ([MiningCostForm.vue](app/components/MiningCostForm.vue)). It is the latest
block's reward times the miner's 75% share before an Avalanche quorum
([monetary rules](../docs/lotus/monetary.md#coinbase-payouts)); lower
`MINER_SHARE` to 50% when staking payouts begin.

A future observed series should use block work and actual miner receipts
over the same pinned window, dated Lotus hardware efficiency, and a named
electricity rate or Frank benchmark. Keep the electricity-only result,
all-in mining costs, and any separately sourced market quote distinct.

### Reorg-safe aggregation

The recent-activity count comes from the displayed Chronik page and its pinned
snapshot. It includes block reward transactions. The client discards the old
page on a stale snapshot and loads a new one. This path requires no additional
database or scheduled job.

For a long-range stats API, prefer an existing daemon index if its V2
accounting qualifies. The source has `gettxoutsetinfo` with an optional
`coinstatsindex` and block-hash lookup. The inspected source at
`666033be0e222e84e845ec129e22f1597f7d3b75` adds and removes output face values
in its running total without a token flag check in either direction. Treat
that total as unqualified for public XPI statistics. Verify the exact artifact
with a mixed XPI/token block, a burn, a fork that replaces both, and a restart.
Check each total against the native monetary state at the same block hash.
Keep RPC private.

Use a small Go stats service with PostgreSQL on the instance planned for
Citizens. Match the Citizens service's Go HTTP and pgx stack. Give the
indexer its own logical database and credentials, with a read-only API role
and an ingest role. Keep its migrations and connection pool independent.
Explorer and Citizens can use the same read-only HTTP API.

Start with bounded historical block and transaction-count series. Store one
row per canonical block with profile and genesis, height, full native block
hash, parent hash, timestamp, and the contributions available at that block.
Report time buckets as UTC intervals. Use exact integer atoms for money
(`numeric(39,0)` for unsigned 128-bit amounts, JSON decimal strings).
Keep unqualified measurements absent.

Track the last published tip hash, height, and revision in the database.
On startup and source changes, compare the stored tip with a pinned Chronik
view, find the common ancestor by hash, and fetch the canonical replacement
range. If the source pin expires, retry the fetch. Apply deletion and insertion
of the suffix, recompute the union of affected time buckets, and advance the
cursor in the same PostgreSQL transaction. Serialize writers per chain. Fetch
and validate replacement blocks before locking the database. If the retained
rows cannot support replay, rebuild in parallel and switch to the complete
replacement revision atomically.

Read every API response from one database revision. Return profile, genesis,
source tip hash and height, revision and observation time, covered interval,
and freshness. If reconciliation or source catch-up is underway, a cached
revision can be served explicitly as stale, including its original block
hash. Bound API windows and indexing batches to limit load on the shared
instance. Qualify duplicate observations, restart before commit, multi-block
reorgs across bucket boundaries, and comparison with the source at the same
tip. Keep the public API free of daemon RPC and database endpoints.

## Build and connect

Production runs as a **single static Go binary** (`explorer/stats` with the built frontend embedded via `//go:embed`, zero Node.js runtime in the final OCI image). Node.js 22+ is used only at build time (`npm run build`) and for the JS unit test suite (`npm test`).

Every page's template is one [ExplorerPage](app/components/ExplorerPage.vue): it owns the width of the content,
the title, the network tabs (`tabs`) and their order. Do not write a title or a width in a page.

The frontend is a **Nuxt 4 static SPA** (`ssr: false`) in `app/`, built on the shared
`@givelotus/ui` layer (`../web/lotus-ui`, `data-ui-theme="lotus-dark"`). Pages reuse the
protocol, data and record modules in `src/` unchanged. `npm run build` compiles `src/` to
`dist/` (used by `server.mjs` and the Node tests), runs `nuxt generate`, and finalizes the
output into `webui/` (`scripts/finalize-webui.mjs` moves Nuxt's inline boot script into a
file for the `script-src 'self'` CSP and adds the runtime-config markers the servers
rewrite). Client routes are `/`, `/stats`, `/economics`, `/history`, `/blocks`,
`/block/<height|id>`, `/transactions`, `/tx/<txid>`, `/output/<txid>/<n>`, `/tokens`,
`/token/<id>`, `/address/<addr>`, `/watches`, `/status`, `/mining`, `/pool`, `/addresses`, `/nodes`, `/charts/<id>`, `/branches` and `/live`; both
servers fall back to `index.html` for them, and old `#/...` links redirect. On `/stats` and `/economics` a new metric, range or date range changes only the query: [useAnalyticsPage](app/composables/useAnalyticsPage.ts) redraws the panels in place and the page's `keepScrollOnQuery` meta keeps the scroll position ([router.options.ts](app/router.options.ts)). The network overview (`/`) reads one `/blocks?page_size=100` page for its per-block block-time and transactions charts ([blockCharts](src/analytics.ts), drawn by the same chart renderer as `/stats`) and lists the first 12 of those blocks; each listed block's reward comes from its `/blocks/<id>` detail in the same snapshot. Its tiles use `/stats` and the last 24 hourly `/stats/history` buckets. Every chart's title links to its own page, `/charts/<id>` ([app/pages/charts/[id].vue](app/pages/charts/%5Bid%5D.vue), `chartDetail` in [src/analytics.ts](src/analytics.ts)), which shows a larger graph and all its values in an open table, newest first. The id is a metric's (`/charts/difficulty?range=30d`, with the same range parameters as `/stats`) or `block-time` or `block-transactions`, which cover the newest 100 blocks and reach further back with `?blocks=<count>`. Hashrate, difficulty and block interval are properties of blocks, so their charts read `/stats/history?interval=block` and put each point at a real block time ([Block series](../docs/lotus/explorer-api.md#block-series)); hour and day marks suit only counts per period, and a hashrate worked out inside one hour spikes when two blocks land seconds apart. Do not fold a chart's values under the chart: opening them there pushed the rest of the page around. `/live` is enabled
when a server-configured upstream is present and can be disabled at runtime via
`EXPLORER_LIVE_TRAFFIC=0` without rebuilding (returning `404` on `GET /api/v1/explorer/live-events`
and rendering an unavailable state on `/live`). It shows the transactions already waiting when
it opens, not only new ones: [stats/live_feed.go](stats/live_feed.go) sends every visitor the
shared mempool reading behind the `/stats` figure ([stats/mempool.go](stats/mempool.go)), on
connect and every 12 seconds, with the node's events applied in between. Visitors never cause
node reads of their own. The stream carries the newest 250 transactions and the full count, and
the page says how many of the total it shows. In the picture a waiting transaction blows about in
the wind, one that Snowstorm agreed on spirals into the vortex and freezes, and a block draws what
it includes into the lotus. [snowScene.ts](app/utils/snowScene.ts) decides where everything is,
without a clock or drawing, so its tests can run it; [LiveSnowstormCanvas.vue](app/components/LiveSnowstormCanvas.vue)
draws it. Everything frozen is one crystal, because the node reports only that a transaction is
frozen, not the layer it froze in. Nor does the stream say whether Snowstorm is on: the empty
Snowstorm band says only that nothing is frozen and that Snowstorm needs enough nodes. When the stream is refused or
drops (a restarting node makes the server answer `503`), the page says it is reconnecting and
retries by itself after 5 to 60 seconds, cut by a random part so open pages do not return
together ([useLiveFeed.ts](app/composables/useLiveFeed.ts)). A `404` means no live stream; the
page says so and keeps asking at the same pace. `/pool` shows the mining pool of one
node: the Go server reads `<POOL_ORIGIN>/pool/stats` (per network under `EXPLORER_NETWORKS`,
e.g. `MAINNET_POOL_ORIGIN=https://mainnet.lotus.net`), reuses a reading for 10 seconds and
answers `GET /api/v1/explorer/pool` ([stats/pool.go](stats/pool.go)); without the setting the
route answers `404`, and an unreachable pool `503`, which the page shows as Unavailable.
`/addresses` lists the 100 addresses that hold the most, and who the last 100 blocks and all
blocks paid, from `GET /api/v1/explorer/addresses/top` ([stats/addresses.go](stats/addresses.go),
[how it is counted](stats/README.md#address-balances)). Keep it free of names and guesses about
who owns an address; only the treasury has a label. Without statistics the route answers `404`.
`/nodes` lists the nodes each network's seed knows with their full IP address, country and
version, from `GET /api/v1/explorer/nodes` ([stats/nodes.go](stats/nodes.go)): the server asks the
seed's node over RPC, at `<CHRONIK_ORIGIN>/rpc` on its private relay, with the login `explorer`
and the password in `NODES_RPC_PASSWORD` (per network, e.g. `TESTNET_NODES_RPC_PASSWORD`). The node
lets that login call only `getnetworkinfo`, `getpeerinfo` and `getnodeaddresses`. Without a
password the route answers `404` and the page says Unavailable. The server looks up each country in
`stats/country.mmdb.gz`. That file is DB-IP's free monthly
[IP to Country Lite](https://db-ip.com/db/download/ip-to-country-lite) database (CC BY 4.0; the page
must link to db-ip.com). It is kept here because the publisher deletes old months; to update it, replace
it with a newer `dbip-country-lite-YYYY-MM.mmdb.gz`. Health
and readiness never read the pool or the node list. The Node dev server does not serve these routes. `npm test`
runs the Node suite (`tests/*.test.mjs`) and the vitest SPA suite (`tests/spa/`).

Two Playwright checks drive the built pages and are not part of `npm test`; update them in the same change as any page they touch:

- `npm run test:browser` builds and runs [tests/browser-analytics.mjs](tests/browser-analytics.mjs) against fixtures, in Chromium and WebKit at four widths plus a throttled phone (about 45 s), then [tests/browser-mining.mjs](tests/browser-mining.mjs), the Mining cost page while blocks arrive. Both use Vase Web's Playwright unless `PLAYWRIGHT_ENTRY` names another `playwright/index.mjs`.
- The staging and production deploys run [tests/browser-live-economic.mjs](tests/browser-live-economic.mjs) against the deployed testnet (`LOTUS_EXPLORER_URL=<explorer>/testnet`, Playwright 1.65.1); a failure stops promotion. It accepts `https://explorer.lotus.net` or a `http://127.0.0.1` candidate. Cloudflare refuses the browser's preloads of our pages with a 503 (`cf-speculation-refused`; owner's decision, 2026-12-31: keep it); the check passes over those and fails on every other 4xx and 5xx.

The Docker build needs three named contexts: `address-codec=wallets/node-pwa/src/lib`,
`profiles=docs/lotus/network-profiles` and `lotus-ui=web/lotus-ui`.

To run the Go binary locally against a built frontend directory:

```sh
cd explorer
npm ci
npm test
npm run build
cd stats
go run . web --port 0 --static-dir ../webui --chronik-origin http://127.0.0.1:18331
```

For local JS dev/tests, `node server.mjs --port 0 --api http://127.0.0.1:18331` remains available.

The command prints its ephemeral **127.0.0.1** browser URL. Open it directly
to use the same-origin proxy. Supply an explicit fixed local `--port` if
required. The local server requires a port and accepts a loopback HTTP origin
for `--api`. The Connect form also supports a direct loopback API origin if
the service permits the browser origin through CORS.

Run the embedded native Chronik explorer with schema 3 and a compatible index.
When starting a node with Chronik index version 14 on a retained version 13
volume, rebuild the index with `-chronikreindex`. Wait until Chronik is ready
and its indexed anchor agrees with the node tip before running explorer checks.
The proxy serves the static application and the `/api/v1/explorer/` read API.
It accepts GET and the two read-only branch query POST routes. Ordinary proxy
requests and bodies have absolute 15-second deadlines. Status and data
responses are read incrementally with a 256 KiB byte cap.

### Retest pending transactions and branch outputs

Use the supplied node and Chronik endpoints for the fixtures in the
[client reset retest checklist](../docs/lotus/client-reset-retest.md). Start a
pinned Explorer against that Chronik instance using its verified block-one
checkpoint, then set `EXPLORER_URL` to its origin.

On a private network below the Snowstorm sample size, keep the peers connected
and mine at least 22 blocks one at a time after the last restart before sending.
The network-size estimate needs to cover the connected peers.

1. Submit a payment to a known branch on the supplied node. Before mining, open
   the transaction by ID in the Explorer. It should show **Waiting for a block**,
   and also **Frozen by Snowstorm** when the node reports it frozen, with its
   addresses, amounts and fee. The pending lookup,
   `GET /api/v1/explorer/transactions/by-id/<txid>/pending`, should report that
   same ID and status.
2. Post the branch filter to `/api/v1/explorer/branches/outputs` and
   `/api/v1/explorer/branches/utxos`. On the first page, the pending output
   should appear in `data.unconfirmed_items` with `record.creation: null`.
   The previously confirmed coin it spends should still have its confirmed
   creation and should carry `record.unconfirmed_spend` with the spending
   ID, input index and pending status. In the browser, the output's link should
   open the pending transaction. A continuation page should have an empty
   `unconfirmed_items` list.
3. Mine the payment. If it was just frozen, allow one more block for inclusion.
   Check that the live transaction and address watches show **Confirmed**.
   The open transaction page should become the confirmed one without a reload.
   Refresh the branch page. The transaction should have a confirmed block location, the branch result should be in `data.items`,
   and the pending lookup should return HTTP 404. Saved confirmed history and
   watch results continue to use the confirmed snapshot.
4. Watch a payment that freezes, leaves its frozen layer while still in the
   mempool, freezes again, and confirms. Check all four statuses live. Close
   and reopen the stream during a change and verify the watch reloads the
   current status even though it missed the event.

For example, post the same branch filter in each check using the supplied
Explorer origin and branch root:

```sh
jq -nc --arg root "$BRANCH_ROOT" '{any_branch:[$root],page_size:"1"}' |
  curl --fail-with-body -H 'Content-Type: application/json' --data-binary @- \
    "${EXPLORER_URL%/}/api/v1/explorer/branches/utxos"
```

### Regenerate Go Chronik bindings

The tracked [Chronik schema pair](../sdk/rust/crates/lotus-chronik/proto) comes
from the node. Generate both bindings from the same revision. From the
repository root, with `protoc` and `protoc-gen-go` on PATH, run:

```sh
proto_dir=sdk/rust/crates/lotus-chronik/proto
go_package=github.com/givelotus/lotus/explorer/stats/chronikpb
protoc -I "$proto_dir" --go_out=explorer/stats/chronikpb \
  --go_opt=paths=source_relative \
  --go_opt="Mchronik.proto=$go_package" \
  --go_opt="Mlotus_index.proto=$go_package" \
  "$proto_dir/chronik.proto" "$proto_dir/lotus_index.proto"
node explorer/generate-watch-wire.mjs "$proto_dir/chronik.proto"
```

Pinned Explorer servers offer a same-origin event stream for the transaction
IDs and branch roots watched on the current page. Both server implementations
connect to the already configured Chronik origin and check its checkpoint and
service epoch. Frozen, Unconfirmed and Confirmed changes appear as they arrive.
After a reconnect, the page reads all watched items over HTTP to recover any
missed changes. When streaming is unavailable, the HTTP checks still run.

## Deploy on GKE

The container runs the existing explorer and a same-origin proxy on port 8080.
Use the native Chronik from the Lotus V2 source pin in
[`daemon/sources.json`](../daemon/sources.json), with a schema-3 explorer
index and a ready `/api/v1/explorer/status` route. Point the proxy at a private
HTTP(S) origin for one authoritative Chronik service instance. A snapshot token
pins that instance's service epoch and generation, so distributing follow-up
requests across independent instances can invalidate an observation.

The [lotus.net explorer Terraform root](../web/lotus-net/hosting/terraform/explorer/main.tf)
manages optional GCS exports. These Kubernetes manifests require an existing GKE
cluster, a namespace, an image repository and private connectivity to the chosen
Chronik host. Replace the example Kubernetes DNS name with the service or private
origin reachable from the explorer Pods.

Select a generated registry entry with `LOTUS_PROFILE` and supply the instance's
independently recorded block-1 RPC display hash in `LOTUS_BLOCK_ONE_RPC`.
Both readiness and the read proxy require the indexed checkpoint and selected
chain, genesis and index profile.

Mainnet is pinned to its genesis block instead. For the registry's mainnet
profile (`signing_profiles.mainnet`) leave `LOTUS_BLOCK_ONE_RPC` unset: the
Explorer refuses to start with it. The server is ready as soon as the node
serves that genesis, at tip height 0, and readiness reads block 0, never
block 1, so a replaced block 1 is an ordinary reorganisation. The registry does
not record mainnet's Chronik index profile; the server reads it from the node's
status before serving (`/healthz` answers meanwhile, every other route answers
503), unless `LOTUS_INDEX_PROFILE` supplies it. Testnet and regtest still
require their block-1 hash, and a block-1 hash equal to the genesis is refused.
The rule lives in `pinsGenesis` in [stats/web.go](stats/web.go), mirrored for
the development server in [server.mjs](server.mjs). For private local review, add `--pinned` to
the loopback server invocation and supply the same environment variables.

To review a captured regtest chain, point `LOTUS_PROFILE_REGISTRY` at the
`candidate.json` from `sdk/tools/capture_regtest_checkpoint.mjs` and use the
loopback Chronik instance for that chain:

```sh
LOTUS_PROFILE_REGISTRY=/absolute/path/to/candidate.json \
  node server.mjs --pinned --port 4180 --api http://127.0.0.1:42458
```

The private server derives the profile ID from the captured RPC genesis and
checks the captured genesis, signing chain, index profile and block one against
Chronik. Any supplied `LOTUS_PROFILE` or `LOTUS_BLOCK_ONE_RPC` must agree with
the capture.

For the public testnet, pass `web --deployed --public-testnet` as container
arguments to the image entrypoint `/explorer`. The image must bundle a
canonical, qualified testnet registry revision and the configured checkpoint
must match. The public mode refuses a registry override. Configure Kubernetes
probes and the HTTPS frontend health check to send `Host: explorer.lotus.net`.

1. Build and publish the explorer image to your Artifact Registry, using a
   platform supported by your node pool. Run this from `explorer`.

   ```sh
   docker buildx build --build-context profiles=../docs/lotus/network-profiles \
     --build-context address-codec=../wallets/node-pwa/src/lib --platform linux/amd64 --push \
     -t "$EXPLORER_IMAGE:$EXPLORER_RELEASE" .
   ```

2. Set the image repository and returned image digest, private Chronik origin,
   and approved network IDs in [the GKE overlay](deploy/gke/overlay/kustomization.yaml).
   Render and server-side dry-run the manifests against the intended GKE
   context and namespace before the approved rollout.

   ```sh
   kubectl kustomize deploy/gke/overlay
   kubectl --context "$GKE_CONTEXT" -n "$GKE_NAMESPACE" apply \
     --dry-run=server -k deploy/gke/overlay
   kubectl --context "$GKE_CONTEXT" -n "$GKE_NAMESPACE" apply -k deploy/gke/overlay
   kubectl --context "$GKE_CONTEXT" -n "$GKE_NAMESPACE" rollout status deployment/lotus-v2-explorer
   ```

3. Verify the internal service through a loopback port-forward.

   ```sh
   kubectl --context "$GKE_CONTEXT" -n "$GKE_NAMESPACE" port-forward \
     service/lotus-v2-explorer 4182:80
   curl -fsS http://127.0.0.1:4182/readyz
   curl -fsS http://127.0.0.1:4182/api/v1/explorer/blocks
   ```

The deployment uses a [GKE ClusterIP Service](https://docs.cloud.google.com/kubernetes-engine/docs/concepts/service-networking).
A public link requires a separately provisioned HTTPS frontend and DNS. Configure
that frontend to health-check `/readyz` and route the explorer hostname's root and
API paths to this Service. The
[lotus.net explorer status page](https://lotus.net/developers/explorer/) is served
by Cloudflare Pages. Link from that page to the explorer hostname when the
approved frontend is live. Near a rollout or Chronik restart, the page reports
unavailable or stale observations until the index is ready again.

## One host, several networks

One `web` process can serve several networks on one host. Set
`EXPLORER_NETWORKS` to their names, default first:

```sh
EXPLORER_NETWORKS=mainnet,testnet
```

- The default network is served at the root. Every other network is served
  under `/<name>`, pages and API alike: `/testnet/blocks`,
  `/testnet/api/v1/explorer/status`, `/testnet/readyz`. A link therefore names
  its network and can be shared.
- Each network has its own configuration: the variables `web` reads, prefixed
  with the name in capitals. `MAINNET_CHRONIK_ORIGIN`, `MAINNET_LOTUS_PROFILE`,
  `MAINNET_STATS_DATABASE_URL`, `MAINNET_STATS_MANAGED_ROLE_SUFFIX`;
  `TESTNET_CHRONIK_ORIGIN`, `TESTNET_LOTUS_PROFILE`,
  `TESTNET_LOTUS_BLOCK_ONE_RPC`, `TESTNET_STATS_DATABASE_URL` and so on. `PORT`,
  `EXPLORER_STATIC_DIR` and `EXPLORER_PUBLIC_HOST` are shared. The flags that
  name one network (`--chronik-origin`, `--stats-api`, `--profile-registry`)
  are refused. Every network must be pinned to a registry profile.
- Each network waits for its own node and opens its own statistics database,
  so one network being down answers 503 on its own paths only. `/healthz` is
  local to the process and always answers.
- The web process only reads statistics. Each network's writers
  (`ingest`, `sources-poll`, and `init` for migrations) run as separate
  processes with that network's `STATS_*` variables and database; see
  [stats/README.md](stats/README.md#managed-staging-and-production-roles).
- The page shows a network selector in its header. The server writes the list
  (`id`, display name from the profile's network, path prefix) and the page's
  own prefix into `index.html` (`data-networks`, `data-network-base`); the page
  keeps no list of its own. Choosing a network loads the same view under the
  other network's path, where the server hands the page that network's
  configuration. A page that shows one block, transaction, output, token or
  address switches to the list of those records instead, because the record
  does not exist on the other network.
- An output shows the address of its branch root (`xpi1q…`, type 0), because an
  output does not hold the key hash of the wallet's own address (`xpi1p…`,
  type 1). Search, address pages and watches take both forms and find the same
  payments; the page of an `xpi1p…` address names its `xpi1q…` form
  ([src/address-codec.ts](src/address-codec.ts), [addresses](../docs/lotus/addresses.md)).
  An output with several branches, a token, state or a burn shows its branch root.
- An address page's totals count what is in a block. Under them it says what the
  waiting transactions will change: outputs they create and coins they spend, so
  change that returns to the address is one new output. The node lists all of an
  address's waiting outputs on the first page of `/branches/outputs`.
- An XPI burn carries 32-byte values where a payment has its branch roots. The
  address page of such a value lists the burn as "Burned" with its own total and
  leaves it out of the balance, the amount received and the unspent outputs.
- Address watches are offered on every pinned network. The address prefix
  (`xpi`, `txpi`, `rxpi`) is the one the network's profile records
  (`native_address_hrp`), written into the page as `data-watch-hrp`; there is
  no second list of prefixes. Saved watches are kept per chain, so a mainnet
  watch is not listed on testnet. Every network the registry signs for hashes
  branch roots with the current `Lotus/branch` label.
- Links made when the host served only testnet have no prefix and now open on
  the default network. An address is redirected by the server to the network
  its prefix names (`/address/txpi1...` to `/testnet/address/txpi1...`). A
  block, transaction, output or token that the default network does not have
  shows "Look on Testnet", which opens the same record there. `/mainnet/...`
  redirects to the root.

With `EXPLORER_NETWORKS` unset the process serves one network from the
unprefixed variables, exactly as before. `server.mjs` serves one network only.

The rule lives in [stats/networks.go](stats/networks.go); the page side is
[src/network-base.ts](src/network-base.ts), [app/utils/boot-config.ts](app/utils/boot-config.ts)
and [app/components/NetworkSelector.vue](app/components/NetworkSelector.vue).
`tests/browser-networks.mjs` drives the selector in a browser against a running
two-network Explorer.

`--public` is the public mode for any network the site serves: one Host
(`EXPLORER_PUBLIC_HOST`, default `explorer.lotus.net`), read routes only, and
the registry bundled with the release. It accepts mainnet and the qualified
public testnet. `--public-testnet` is the same and refuses every profile but
the public testnet.

## Observations and error states

The first data response pins the complete screen. Every following detail,
page, witness and wire request carries its opaque snapshot token. Epoch,
generation, chain/profile, anchor and token must agree before rendering.
Going from one page to another, the page before stays on the screen, with a loading
line under the header, until the next one has loaded or failed; then both change in one
go. When the target changes meanwhile, the last whole page stays until the final one is
ready; `app.vue` holds the pages itself for this, because Nuxt's own page holder empties
the screen then. A page that loads data therefore ends its setup with `await load.settled`
([usePageLoad.ts](app/composables/usePageLoad.ts)), and pages use Nuxt's own `useRoute`,
which keeps a page at its own address until it is replaced; the one from `vue-router`
does not. From the moment the address changes, the page being left stops loading and no
longer touches the shared loading sign and notice; anything of its own that does must
check `load.current`. `tests/browser-analytics.mjs` checks every frame of such a change.
Navigating cancels earlier requests. Lists come in pages ([useRecordPages.ts](app/composables/useRecordPages.ts)) and end
in [MoreButton.vue](app/components/MoreButton.vue), which loads the next page when it comes near the screen. A list with
another one below it loads only by its button (`only-button`), or the one below would stay out
of reach. A 409 there means a new block: the list is read again from its start, as far as it was
and one page on; its rows stay until then, and the reader stays at the same row. Going back to a
page reads as many rows as it had, so that the scroll position is there again. What a reader asks for on a page that is
already there is read once more after a 409 (`readAtTip` in [client.ts](src/client.ts)). A 409 from initial composition retries the whole
screen once; repeated changes require a manual reload. For temporary 503 responses,
read requests retry at most three times within one five-second deadline, including
response-body reads. Retries keep the exact snapshot token and request body;
navigation cancels them. Only GET and the two read-only branch query POST routes
retry. A 409, network failure or other POST is not retried by this request policy.
If the retry budget or deadline expires, the prior observation is retained,
marked stale, and its continuation buttons are disabled. A 404 means
only absence from covered canonical history. Empty work-limited pages keep their
continuation button; no holdings or supply are calculated from a page.

Branch roots are ORed within each set and positions are ANDed on the same
output. Each positional filter is `{"position":"0","roots":["<hex32>"]}`.
All ordered branches and paths are displayed without interpreting hidden
scripts or ownership. Script/witness data is escaped hex, never executed.

## Validation boundaries

Runtime responses have bounded reads and explicit envelope, identity, integer,
coverage and route checks, including full frozen creations, witness table counts,
route identity matching, wire ranges, status anchors/capabilities and cursor limits. Rendering uses DOM text nodes, never HTML insertion.
Tests use clearly synthetic contract fixtures under `tests/`; fixtures are not
served by the dev server and the live adapter has no mock-data fallback.

`npm test` checks identity order, maximum u64/u128 decimal rendering, malformed
responses, snapshot restart/generation mixtures, branch POST/token semantics,
wire bounds, malformed primitive mutations for every route, request cancellation,
malicious field escaping, a real stalled incoming socket deadline, screen navigation
and stale states, bounded 503 retries, cancellation during backoff/body reads,
and preservation of snapshot tokens across retries. Fixture success establishes client behavior only. Actual
native API screen validation remains a separate integration gate and must name
the exact native service revision and observed chain/profile.

## Public testnet origin

Run the VM origin in `--public-testnet` mode. Keep the
`dist/network-profiles.json` copied by `npm run build:public-testnet` in the reviewed release
bundle. Configure its active owner-approved and release-eligible row,
the matching block-one RPC hash, and a loopback Chronik URL. Public mode
rejects runtime registry overrides. The process
requires the canonical explorer Host header and serves only read routes.
Readiness requires Chronik to match the profile, checkpoint and current
authoritative tip. The private `--hosted-review` mode remains available for
testing an exact provisional profile.

### Network statistics and energy-spend reference

For a pinned Explorer, the hosted API computes current statistics and recent
history from verified native Chronik observations. A read pins the network,
checkpoint, snapshot token and canonical ancestry; verified block metrics
are cached by immutable block ID. It refuses an incomplete window instead of
returning an estimate over partial data. Current queries use a configurable
1–720 block window (default 144). History covers the latest 720 blocks, groups
by UTC hour or day and uses snapshot-bound pagination of up to 100 buckets.

Native Chronik provides canonical block work, timestamps, transaction counts
and native coinbase output amounts. The statistics database works out subsidy,
burns and supply from them ([stats/README.md](stats/README.md#supply)); without
it those fields are null. The energy-spend
reference divides by half of the qualified native coinbase payout on mainnet
and the approved public testnet, and names that basis in the response
(`rewardShare` in [stats/oracle_web.go](stats/oracle_web.go), mirrored by
`REWARD_SHARE` in [src/oracle.ts](src/oracle.ts); owner decisions 2026-12-23).
The `/stats` `mempool` figure counts the node's Chronik `/unconfirmed-txs`
page as it streams in (transactions and the sum of their sizes; reused for
10 seconds, and shared with `/live`) in [stats/mempool.go](stats/mempool.go). The node publishes no
minimum fee rate, so `min_fee_per_kb_atoms` is null. The Node dev server
reports no mempool figure, there or on `/live`. The figure needs the node relay in front of Chronik
to allow `/unconfirmed-txs`; when the read fails the tile shows "—", and
`tests/browser-live-economic.mjs` fails the deploy on either network. A payout outside the qualified output format leaves
the estimate null. Other profiles require qualified miner reward evidence. Unavailable or changed
native observations return the canonical API error envelope.

Transaction lists have no fee, so `fillFees` in [src/records.ts](src/records.ts) reads
`totals.fee_atoms` from `/transactions/by-id/<id>` for the rows on screen, one at a time
because the node serves one detailed read at a time. These reads carry no snapshot
token: a new block would make the server refuse them. `/mining` fills in the `/stats`
hashrate and miner reward; it must not estimate its own from the block list.

For longer daily activity ranges, the recovered [Go/PostgreSQL service](stats/README.md)
provides canonical block and transaction counts, including reward transactions.
Configure its separate writer and reader roles, initialize its dedicated
database, and run the ingest and read-only API processes. The API binds to
loopback; place its reader alongside the Explorer proxy and set
`STATS_API_ORIGIN=http://127.0.0.1:8091` (or `--stats-api` for an isolated
pinned development instance). This enables Network → Daily history.
The proxy forwards only bounded, explicit UTC date ranges and verifies the
configured network identity and block-one checkpoint. Historical series
display their own revision and freshness, including partial catch-up.
