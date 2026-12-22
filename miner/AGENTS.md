# Miner maintenance

- Keep miner work scoped to this subtree and its dedicated build workflow. The
  current upstream import is `givelotus/lotus-gpu-miner` commit
  `fe049e72ee8481625f72533f7b45727b7a97ba9f`; fetching upstream on 2026-10-14
  found no newer master commit.
- `rust-toolchain.toml` pins Rust 1.99.0 for this component. Do not change the
  global default toolchain or the daemon's separately validated Rust version.
- Lotus mining (the default, `--protocol v2`) is a client of the pool built into
  `lotusd`: 134-byte headers, tagged BLAKE3, `GET /pool/jobs` and
  `POST /pool/submit`. There is no separate pool service and the miner never
  calls `getrawunsolvedblock` for the current chain. `--network` defaults to
  mainnet (since mainnet went live on 2026-12-21); `testnet` selects
  `https://testnet.lotus.net`. Only the unset default moved: a `network` or
  `pool_url` already in a user's `config.toml`, and the pool URL the GUI saved,
  are kept. `README.md` describes
  this for users; keep it in step with `cli.yaml` and `settings.rs`.
- The Lotus Legacy path (`--protocol v1`) keeps the old chain's 160-byte header,
  layered SHA-256 hashing, metadata/body serialization and the
  `getrawunsolvedblock`/`submitblock` interface. Preserve it; its CPU tests
  include the Legacy mainnet genesis header obtained by read-only RPC.
- Embed the OpenCL kernel in the Rust library. Installed CLI/GUI executables
  must work without the source checkout or a particular working directory.
- `python3 scripts/package.py` builds native CLI and GUI archives; macOS includes
  an ad-hoc signed `.app`. `--cli-only` omits the GUI. Python 3.12+ runs the
  extraction smoke check, `python3 scripts/check-package.py`. It only invokes
  `--help`, which exits before configuration writes, GPU setup, UI or RPC.
- Preserve dependency author/license metadata and notices in packages. A few
  upstream crates omit license texts: documented supplements come from release
  source; otherwise include the declared standard license and full published
  crate source to preserve notices. Never silently omit unknown licenses.
- Local 2026-10-14 validation used Rust 1.99.0, Apple clang 21, macOS arm64:
  CLI+GUI release builds, workspace tests (5 CPU tests), and Clippy with warnings
  denied passed. The separate compile-only OpenCL test passed on Apple M5 Max.
  Full archive extraction, CLI/GUI `--help`, checksum, and `.app` signature
  checks passed. No live mining, block submission or GUI interaction was tested.
  The Linux x86_64 build is provided by the TeamCity job `1. Lotus CI checks`;
  do not claim it passed before CI does. No CI builds macOS, so a macOS Intel
  build is unverified until someone runs it on that hardware. Docker is installed locally but its daemon is off.
- Keep the existing GUI API for this reversible toolchain/package repair.
  Upgrading its old eframe major version is separate work. The old `block`
  dependency emits a future-compatibility notice on Rust 1.99, but compiles.

- Initial Linux CI compiled both executables and passed checks, then stopped at
  the packaging license guard for `osmesa-sys` 0.1.2. Preserve its CC0-1.0
  dedication using the standard SPDX text and its complete published source.
  The full Linux dependency metadata audit found no other unsupported license
  fallback cases. Await rerun before claiming Linux archives passed.

- Dogecoin mining is explicitly selected with `chain = "dogecoin"`/`--chain
  dogecoin`; preserve Lotus defaults and its 160-byte header. Direct Dogecoin
  jobs use Scrypt1024_1_1, 80-byte headers, nonce bytes76–79, and untouched body.
  The new embedded OpenCL kernel is independently written under this project's
  MIT license, with Rust CPU verification and Python hashlib test evidence.
- Keep `scrypt_work_size` separate from Lotus intensity: power-of-two256–4096,
  default1024, 128KiB scratch per item (32–512MiB). No Stratum pool or parent
  AuxPoW mining implementation is claimed. Bounded M5 Max GPU tests include
  digest parity, nonce0, uint32 boundary samples and actual regtest RPC mining:
  getrawunsolvedblock/submitblock accepted height22 from height21 after AuxPoW
  activation on the isolated current-ABC port. No mainnet mining was performed.

- Dogecoin jobs fail closed unless their header carries chain ID 98 and base
  version 4, matching the node's current direct-mining RPC contract. The same
  RPC names on Lotus do not imply compatible jobs. Keep benchmark kernel batch
  rates distinct from application rates including polling and scheduling.

- The offline genesis grind (`--genesis-header`/`--genesis-body-hash`, module
  `genesis.rs`, guide `docs/lotus/guides/genesis-grind.md`) keeps the lowest id
  over a nonce range. Ids are compared as little-endian numbers; the node
  prints a hash as its bytes in order, so the lowest id is not the lowest
  string. Its tests reproduce the node's mainnet vectors and grind the testnet
  genesis nonce back out of the testnet header. On 2026-12-14 it ran at about
  1.1 GH/s on a loaded Apple M5 Max; the kernel has never run on NVIDIA or AMD.

- The payout address is checked before any device or request (`payout.rs`,
  described in `V2-MINING.md`). The address rules are the SDK's: the miner
  depends on `sdk/rust/crates/lotus-core` by path and must not grow its own
  decoder. A miner build therefore needs `sdk/rust` checked out beside
  `miner/`. The Linux CI and release containers copy only what they mount, so
  they mount `sdk/rust` next to `miner/` (chancellor.dev
  `infra/ci/.teamcity/settings.kts` and `lotus-miner-release-build.sh`); the
  first miner release cut without that mount failed in cargo metadata. That crate brings `k256` and its dependencies into the miner's
  lock file although the miner only decodes addresses.
