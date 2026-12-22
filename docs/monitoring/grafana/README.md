# Grafana Dashboards for Lotus (`lotusd`) and eCashd (`ecashd`)

Both `lotusd` and `ecashd` expose Prometheus metrics at `/metrics` on their RPC listeners under the shared `fullnode_*` namespace, with constant `client` (`lotusd` or `ecashd`) and `network` (`lotus-mainnet`, `lotus-testnet`, `ecash-mainnet`, etc.) labels.

Because the schema is shared, this single set of three dashboards monitors both daemons side by side in one Prometheus deployment. Every dashboard uses cascading `Client` → `Network` → `Instance` (single-select) dropdowns so per-node gauges and quantiles are never accidentally summed across different nodes or chains.

## Included Dashboards

| File | Focus |
|---|---|
| `fullnode-overview.json` | Build/commit, uptime, tip height & age, IBD/sync rate, total/outbound peers, total DB size, block connect & validation-stage latency, mining block-template build latency/rate, reorgs/parked/invalid blocks, mempool size/fee floor/admission/removals, UTXO & script/sig cache hit rates, MDBX storage sizes & commit latency, RSS vs MDBX virtual memory, FD utilisation, and metric/log drop counters. |
| `fullnode-p2p-finality.json` | Peers by direction & transport, WebSocket compression/TLS & connection churn, inbound/outbound P2P bandwidth, top message types, ping RTT & handshake latency, top slowest P2P message handlers, misbehaviour/discouragements/bans, address manager tables, Avalanche/Snowstorm quorum/proofs/polls/votes/finalisation latency/invalidations, Lotus sealed headers, Nucleation transaction relay, adaptive block size limits, and fast-sync snapshot swarm progress. |
| `fullnode-rpc-chronik.json` | Service status banner (tip age, Chronik indexed height & lag, Avalanche quorum, RPC 503 rejections, HTTP 5xx rate), HTTP traffic & isolated 5xx vs 4xx errors, HTTP latency, top 10 RPC methods by call rate and by p95 latency, RPC work queue depth vs capacity, TLS handshakes, lock-free snapshot publications, Chronik WebSocket connections/subscriptions, and Chronik route traffic/errors/latency. |

## Quick Start

### 1. Enable metrics on the daemon

Start `lotusd` or `ecashd` with `-metrics` and permit your Prometheus host with `-rpcallowip` (metrics are served without RPC authentication on `-rpcallowip` listeners and are never served on `-publicbind` listeners):

```bash
lotusd -metrics -rpcallowip=127.0.0.1 -metricslabel=role=validator
```

Or in `lotus.conf` / `bitcoin.conf`:

```ini
metrics=1
rpcallowip=127.0.0.1
metricslabel=role=validator
```

### 2. Configure Prometheus

Copy `prometheus.yml.example` and adjust `targets` to your daemon RPC host and port. A 15-second `scrape_interval` is recommended (the daemon caches rendered scrapes for 1 second).

### 3. Import into Grafana

1. In Grafana, open **Dashboards → New → Import**.
2. Upload each `.json` file (`fullnode-overview.json`, `fullnode-p2p-finality.json`, `fullnode-rpc-chronik.json`) or provision this directory via Grafana's file provisioning provider.
3. Select your Prometheus data source in the **Prometheus** dropdown.

## Operator Notes

- **Tip Age thresholds**: The default Tip Age thresholds are yellow at `900s` (15 min) and red at `1800s` (30 min) to work sensibly for both 2-minute Lotus blocks and 10-minute eCash blocks. Lotus-only operators may prefer tightening these to `360s` / `600s`.
- **Fee rate units**: `fullnode_mempool_min_fee_rate_sats_per_byte` and `fullnode_mempool_accepted_fee_rate_sats_per_byte` report base units per byte — **atoms/byte** on Lotus (`1 XPI = 1,000,000 atoms`) and **sats/byte** on eCash (`1 XEC = 100 sats`).
- **Optional features**: Panels for Chronik (`-chronik=1`), Avalanche, TLS, block templates, fast-sync snapshots, and Lotus sealed headers (`fullnode_sealed_headers_total`) degrade cleanly when a feature is disabled or when viewing `ecashd`.

## Validation

Run the offline validator and unit test suite after any dashboard edit:

```bash
python3 docs/monitoring/grafana/validate_dashboards.py
```
