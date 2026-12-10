# Lotus Rust SDK

Pure-Rust SDK workspace for the current **Lotus (`XPI`)** protocol, designed for static (`musl`) builds with zero OpenSSL or `libsecp256k1` C dependencies.

## Crates

| Crate | Description |
| --- | --- |
| [`lotus-core`](crates/lotus-core) | Canonical BLAKE3 domain-tagged hashing, `xpi1...` / `txpi1...` / `rxpi1...` typed address codec (type 0 branch root & type 1 keyhash), transaction v7 wire codec (`TxId`, `TxHash`, `SigMessage`), BIP-340 Schnorr signing & verification (`k256`), and Lotus PSBT profile 1 (`0x4c560001`). |
| [`lotus-chronik`](crates/lotus-chronik) | Async binary Protobuf HTTP client for the unified bare-root Lotus Chronik API (`/{status,branches/*,outputs/*}`, `/explorer/*`, and core Chronik routes) with snapshot pinning and typed `LotusError` mapping (`409 StaleSnapshot`, `404 NotFound`, `503 Unavailable`). |
| [`lotus-rpc`](crates/lotus-rpc) | Async JSON-RPC 1.0 client for `lotusd` supporting basic auth and `.cookie` authentication. |

## Usage

```bash
cargo test --workspace
cargo clippy --workspace --all-targets
```

## Lotus Legacy (v1)

The previous Lotus Legacy (`bitcoinsuite-*` and legacy `chronik-client`) Rust workspace is preserved unmodified under [`legacy-v1/`](legacy-v1/).
