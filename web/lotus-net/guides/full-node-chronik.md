Running your own `lotusd` full node gives you independent verification of the Lotus chain without trusting a third-party server. Turning on the in-process Chronik indexer adds fast address, token, transaction, and UTXO lookups right inside the same binary, plus live WebSocket subscriptions.

## Network ports

`lotusd` uses distinct default ports for mainnet, testnet, and regtest so you can run multiple networks on the same host without collisions:

| Network | P2P port | RPC port | Chronik port |
|---|---|---|---|
| Mainnet | `10605` | `10604` | `8331` |
| Testnet | `11605` | `11604` | `18331` |
| Regtest | `12605` | `12604` | `18442` |

Open the P2P port (`10605` on mainnet) in your firewall if you want inbound peers. Keep the RPC port (`10604`) bound to `127.0.0.1` or an internal management network unless you explicitly restrict access.

## Enable the Chronik indexer

Chronik runs in-process inside `lotusd` rather than as a separate daemon. Enable it in `lotusd.conf` (or via command-line flags):

```ini
server=1
rpcuser=lotus
rpcpassword=replace-with-strong-random-password
rpcallowip=127.0.0.1

# Chronik in-process indexer
chronik=1
chronikbind=127.0.0.1:8331
chronikcors=1
```

Key Chronik flags:

- `-chronik=1` enables the in-process Chronik indexer and its HTTP/WebSocket API.
- `-chronikbind=<addr:port>` sets the listen interface and port (defaults to `127.0.0.1:8331` on mainnet, `18331` on testnet, `18442` on regtest).
- `-chronikpubliconrpcport=1` exposes read-only Chronik endpoints on the RPC listener when you want one upstream port behind a reverse proxy.
- `-chronikcors=1` adds CORS headers so browser wallets and web apps can query your Chronik instance directly.
- `-chronikreindex=1` rebuilds the Chronik index from existing block files without re-downloading the blockchain (useful if you turn Chronik on after syncing a node, or after an index schema upgrade).

## Real-time subscriptions: WebSockets and SSE

If you previously built tooling on Lotus Legacy, note that **NNG pub/sub was Legacy-only**. On the current Lotus protocol, real-time event streaming uses standard HTTP transports built directly into `lotusd`:

- **Chronik WebSockets (`/chronik/ws`):** subscribe to live block and address events in real time with standard WebSocket clients in browsers, Node.js, Rust, or Dart.
- **Mining pool SSE (`/pool/jobs`):** subscribe to live mining template updates over Server-Sent Events when running with `-miningpool=1`.

Moving off NNG onto WebSockets and SSE means you no longer need native C++ NNG libraries or sidecar bridges just to stream chain events into web services or wallets.

## Prometheus metrics and Grafana dashboards

`lotusd` exposes native Prometheus metrics at `/metrics` on its RPC listener under the `fullnode_*` namespace. Metrics are served without RPC authentication to hosts listed in `-rpcallowip`, and they are never exposed on `-publicbind` listeners.

Add two flags to `lotusd.conf`:

```ini
metrics=1
rpcallowip=127.0.0.1
metricslabel=role=fullnode
```

Point Prometheus at `127.0.0.1:10604/metrics` with a 15-second `scrape_interval` (the daemon caches rendered scrapes for 1 second so scraping is cheap).

The repository includes three ready-to-import Grafana dashboards under `docs/monitoring/grafana/`:

1. **`fullnode-overview.json`** covers tip height and age, IBD sync rate, peer counts, block validation latency, mempool size and fee floor (in atoms/byte), UTXO and script cache hit rates, and MDBX storage metrics.
2. **`fullnode-p2p-finality.json`** tracks peer transport breakdown, P2P bandwidth and message handler latency, Snowstorm quorum health, proof counts, poll and finalization latency, and sealed headers.
3. **`fullnode-rpc-chronik.json`** monitors Chronik indexed height and lag, WebSocket connection and subscription counts, HTTP status and error rates, top RPC methods by call rate and p95 latency, and RPC work-queue depth.

In Grafana, open **Dashboards -> New -> Import**, upload the three JSON files from `docs/monitoring/grafana/`, and select your Prometheus data source. You can also validate any local dashboard edits offline with `python3 docs/monitoring/grafana/validate_dashboards.py`.
