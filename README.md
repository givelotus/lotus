# Lotus

Lotus (`XPI`) is a trust-minimized peer-to-peer monetary protocol. Monetary policy is governed by proof-of-work mining difficulty as a live, adversarially-revealed signal — no committees, no oracles, no central bank.

- **Official website:** [https://lotus.net/](https://lotus.net/)
- **Official web wallet:** [https://wallet.lotus.net/](https://wallet.lotus.net/)
- **Official GitHub organization:** [https://github.com/givelotus](https://github.com/givelotus)
- **Official X / Twitter:** [@givelotusa](https://x.com/givelotusa)
- **Official Telegram chat:** [@TheLotusNetwork](https://t.me/TheLotusNetwork)
- **Official domains & verification notice:** [https://lotus.net/domain-notice/](https://lotus.net/domain-notice/)

> **Domain & security notice:** `lotus.net`, `github.com/givelotus`, `@givelotusa` (X/Twitter), and `@TheLotusNetwork` (Telegram) are the only official homes of Lotus (`XPI`), a standalone Proof-of-Work UTXO blockchain (unrelated to ERC-20 `LOTUS` tokens). The former `givelotus.org` domain expired and is controlled by an unaffiliated third party, and `lotusia.network` is an unaffiliated hostile fork — **never** download binaries, install wallets, or enter Recovery Codes or keys on either domain. Separately, `lotusia.org` / `LotusiaStewardship` are community-maintained projects continuing the older Lotus Legacy (v1) chain (`lotus_` addresses), distinct from the current Lotus (`xpi1...`) network. Always verify release `SHA256SUMS` from `github.com/givelotus`.

This monorepo contains the Lotus protocol specifications, smart-contract compiler (`tools/lotus-compiler`), node daemons (including Lotus Legacy v1), historical patch exports, mining software, and SDKs.

Legacy release validation covers the Lotus Legacy (v1) daemon and its in-process Chronik indexer. The SDKs, Vase wallet, and miner have separate protocol/build checks and documented platform limits in their component READMEs. See the [historical Lotus Legacy validation report](docs/archive/lotus-legacy/v1-8c67fe1e85-validation.md) and [historical target support audit](daemon/docs/support-matrix.md) for the recorded evidence.

## Structure

```
daemon/         — Node daemons (`lotusd` & `lotus-cli` with in-process Chronik & NNG, plus Lotus Legacy v1)
  sources.json  — Exact daemon submodule pins
  patches/v1/   — Historical Lotus Legacy patch export
tools/
  lotus-compiler/ — Lotus smart-contract compiler, standard library, and test suite
sdk/
  go/           — Go SDK, including the standalone browserconnect module
  typescript/   — Nakamoto, browser-connect, Chronik, and wallet packages
  dart/         — Dart SDK for mobile wallet development
  rust/         — Rust libraries (bitcoinsuite / chronik-client)
wallets/
  vase/         — Mobile reference wallet (Dart/Flutter + Go vase-server)
  vase-web/     — Vase Web wallet
miner/          — GPU mining software (OpenCL)
docs/           — Current Lotus protocol specifications and Lotus Legacy archive
```

---

## Running Lotus Legacy (`lotusd`) with In-Process Chronik

Prebuilt binaries for Linux (`x86_64`) and macOS (`arm64`) with the **in-process Chronik indexer** compiled in are published on the [GitHub Releases](https://github.com/givelotus/lotus/releases) page.

[Release `v11.6.1`](https://github.com/givelotus/lotus/releases/tag/v11.6.1)
provides Chronik-enabled Linux x86_64 and macOS arm64 binaries on ABC `8c67fe1e85`,
including the corrected custom block assembler. Historical `v11.6.0` assets remain
unchanged on the earlier `252182e957` base. [Component release preparation](daemon/docs/component-releases.md)
produces complete review candidates for future component-prefixed releases.

To start `lotusd` with Chronik enabled:

```bash
./bin/lotusd -chronik=1 -daemon
```

By default on mainnet:
- **P2P port**: `10605`
- **JSON-RPC port**: `10604`
- **Chronik HTTP / WebSocket indexer**: `127.0.0.1:8331` (override with `-chronikbind=<ip:port>`)
- **Chronik data directory**: `<datadir>/indexes/chronik/` (sync time depends on hardware, chain size, and whether blocks are already available locally)

Verify Chronik is serving live chain state:

```bash
curl -s http://127.0.0.1:8331/blockchain-info | xxd
./bin/lotus-cli getblockchaininfo
```

---

## Building from the pinned daemon submodules

```sh
make -C daemon setup SERIES=all
make -C daemon source-verify
make -C daemon build SERIES=v1
```

Select `v2`, `ecash`, `doged`, `bitcoin`, or `bchn` for other daemon sources.
Private submodules require authenticated Git access. See the
[daemon guide](daemon/README.md) for paths, configuration and source maintenance.

## Research

The theoretical foundation for Lotus is published at [givelotus.github.io](https://givelotus.github.io). Three preprints cover proof-of-work as monetary signal, adaptive monetary policy via feedback control, and spam prevention via burn-to-speak messaging.

## Support

Lotus is funded by its community. If you believe mathematics should govern money instead of committees, consider supporting development at [patreon.com/c/lotusnet](https://www.patreon.com/c/lotusnet).

## Licenses

Components retain their existing licenses and attribution. See the [component license map](LICENSES.md).
