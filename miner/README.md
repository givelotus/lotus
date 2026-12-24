# Lotus GPU Miner

A GPU miner for Lotus (XPI). `lotus-miner-cli` and the optional desktop app
`lotus-miner-gui` share one mining library. The miner gets its work over HTTP
from the mining pool that is built into every `lotusd` node: either a public
pool, or your own node. It builds no blocks itself and changes nothing in a job
but the nonce.

For a shorter guide to the packaged binaries, see
[RELEASE-README.md](RELEASE-README.md). For the header layout, hashes and byte
orders, see the [mining guide](../docs/lotus/guides/mining.md).

## Build

Install [Rust with rustup](https://rustup.rs/) and your platform's native C/C++
build tools. Run commands from `miner/`. `rust-toolchain.toml` selects the Rust
version for this directory only, and `Cargo.lock` pins dependency versions.

- **macOS:** install the Xcode Command Line Tools (`xcode-select --install`).
  Linking uses Apple's system OpenCL framework.
- **Linux (Debian/Ubuntu):** install `build-essential pkg-config
  ocl-icd-opencl-dev`. The GUI also needs `libx11-dev libxcb-shape0-dev
  libxcb-xfixes0-dev libxkbcommon-dev libwayland-dev libgl1-mesa-dev`.
- **Windows:** install a Rust toolchain with its C/C++ build tools and an
  OpenCL library to link against. Set `OPENCL_LIB_DIR` if the linker does not
  find it.

```sh
cargo build --locked --release -p lotus-miner-cli
cargo build --locked --release -p lotus-miner-gui   # optional desktop app
cargo test --locked --workspace
```

The binaries are `target/release/lotus-miner-cli` and
`target/release/lotus-miner-gui` (with `.exe` on Windows). The mining kernels
are embedded, so the executables work from any directory.

## GPU requirements and backends

The miner has three backends and picks the first that passes a self-check:

1. `opencl`: the fastest. It needs your GPU vendor's OpenCL driver at run time.
2. `wgpu`: a GPU fallback over Vulkan, DirectX 12 or Metal.
3. `cpu`: far slower than either GPU backend.

The `Chose backend:` line at start-up names the backend and the device. Force a
backend with `--device opencl`, `--device wgpu` or `--device cpu`; a forced
backend that cannot start is an error, and only the default `--device auto`
falls back. `--gpu-index` selects a GPU, counting from zero. `--cpu-threads`
sets the CPU thread count (`0` uses all cores).

Measure a device without a node or an address:

```sh
./target/release/lotus-miner-cli --bench 10
```

## Mine on a public pool

The miner defaults to **mainnet**. Pass `--network testnet` to mine testnet.

| `--network` | Pool |
| --- | --- |
| `mainnet` (default) | `https://mainnet.lotus.net` |
| `testnet` | `https://testnet.lotus.net` |

```sh
# Mainnet
./target/release/lotus-miner-cli --mine-to-address YOUR_XPI_ADDRESS

# Testnet
./target/release/lotus-miner-cli --network testnet --mine-to-address YOUR_TESTNET_ADDRESS
```

### Payout address

The payout address must be an ordinary receive address for the network you
mine: it starts with `xpi1p` on mainnet and `txpi1p` on testnet. The pool
refuses a payment code (`xpi1z...`) and an address for another network.

### Worker name

The miner identifies itself to the pool as `<address>.<label>`. The label
defaults to `miner`; set it with `--worker-id rig1`. A label is 1 to 32
letters, digits, `_` or `-`. `--worker-id` also accepts a full
`<address>.<label>`, in which case `--mine-to-address` is not needed.

### Block message

`--message "Let there be light."` (or `message` under `[v2]` in the config
file, or the Block Message field of the desktop miner) asks the pool to write
that text into the coinbase of a block found on your jobs, where the explorer
shows it. A message is at most 1,024 bytes of UTF-8 (an emoji is four); the
miner shortens a longer one, between characters, and says so. It also says when
the pool does not support messages. See
[Coinbase message](../docs/lotus/mining-pool.md#coinbase-message).

## Mine on your own node

Every `lotusd` node with its RPC server enabled serves the same pool on its RPC
port, and the pool routes need no RPC username or password. This is how to
mine solo. The node must have a payout address of its own in `lotusd.conf`:

```ini
server=1
pooladdress=YOUR_XPI_ADDRESS
```

The node's pool takes a 5% fee by default and pays it to the network's fund
address; `poolfeeaddress` and `poolfeepercent` change that. The node hands out
no work until it has finished syncing.

Point the miner at the node with `--pool-url`, which overrides `--network`:

```sh
./target/release/lotus-miner-cli --pool-url http://127.0.0.1:10604 --mine-to-address YOUR_XPI_ADDRESS
```

The node's RPC port is 10604 on mainnet, 11604 on testnet and 12604 on regtest.
`--pool-url` accepts a URL, a DNS name or an `IP:port`. Without a scheme, an IP
address, `localhost` or a host with a port other than 443 is reached over
`http`, and a bare DNS name over `https`. A node accepts pool requests on its
RPC port only from addresses allowed by its `rpcallowip` setting (localhost is
always allowed).

The miner fixes the chain it is mining from the first job it receives and
refuses jobs for another chain until it is restarted.

## Configuration file

Without `--config`, the miner reads `~/.lotus-miner/config.toml` and writes a
default one on first run. Command-line options override the file. A `network`
or `pool_url` line already in the file is kept as it is: a file written while
testnet was the default says `network = "testnet"`, and stays on testnet until
you change that line or pass `--network mainnet`. The desktop app likewise
keeps the pool URL it last saved. See
[config.example.toml](config.example.toml).

```toml
mine_to_address = "YOUR_XPI_ADDRESS"
network = "mainnet"
# pool_url = "http://127.0.0.1:10604"
rpc_poll_interval = 3
gpu_index = 0
```

The miner asks the pool to hold each job request until the next block. If the
pool or a proxy in front of it does not support that, it asks every
`rpc_poll_interval` seconds instead.

Run `lotus-miner-cli --help` for every option. `--max-blocks N` stops after N
accepted blocks, which is useful in tests.

## Package the CLI and desktop app

On macOS or GNU/Linux, with Python 3 and the build prerequisites above:

```sh
python3 scripts/package.py
```

This builds with `--locked --release` and writes
`dist/lotus-miner-<version>-<target>.tar.gz` (a `.zip` for Windows targets).
The archive contains `bin/lotus-miner-cli`, the desktop app
(`bin/lotus-miner-gui`, or `Lotus GPU Miner.app` on macOS),
`RELEASE-README.md` as its `README.md`, the license, dependency license texts
and `DEPENDENCIES.json`. `--cli-only` omits the desktop app and names the
archive `lotus-miner-cli-<version>-<target>`. `--target` builds another Rust
target. Packaging stops if a dependency's license text is missing. GPU vendor
runtimes are not bundled.

Check an archive without starting mining:

```sh
python3 scripts/check-package.py
```

Released archives are listed on the
[Downloads page](https://lotus.net/downloads/).

## Tests

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets --all-features -- -D warnings
cargo test --locked --workspace
```

The default tests need no GPU and contact no node: they run against an
in-process mock pool. Tests marked `#[ignore]` need an OpenCL device; run one by
name with `-- --ignored`. No test mines on a live network.

## Other modes

- **Genesis grind.** `--genesis-header` and `--genesis-body-hash` search a nonce
  range offline for the lowest block id of a genesis header. See the
  [genesis grind guide](../docs/lotus/guides/genesis-grind.md).
- **Lotus Legacy.** `--protocol v1` mines the old chain's 160-byte SHA-256
  headers through a Lotus Legacy node's `getrawunsolvedblock` and `submitblock`
  RPCs, with `--rpc-user`, `--rpc-password` and `--kernel-size`. It does not
  work against a current Lotus node's pool. The default, `--protocol v2`, is
  the current chain.
- **Dogecoin.** See below.

## Dogecoin direct Scrypt mining

Select the chain explicitly with `--chain dogecoin` or `chain = "dogecoin"`
in a separate configuration file. The default remains Lotus. Dogecoin uses
an 80-byte header, a 32-bit little-endian nonce at byte 76, and
Scrypt(N=1024,r=1,p=1). Lotus mining is unchanged by this option.
Both CLI and GUI use the selected backend; restart to change the chain.

```toml
chain = "dogecoin"
rpc_url = "http://127.0.0.1:22555"
rpc_user = "your-local-rpc-user"
rpc_password = "your-local-rpc-password"
rpc_poll_interval = 3
mine_to_address = "YOUR_DOGECOIN_ADDRESS"
gpu_index = 0
scrypt_work_size = 1024
```

This requires the rebased Doged node's `getrawunsolvedblock(address)` RPC
returning `{blockhex,target}` and `submitblock(blockhex)`. Jobs must carry
Dogecoin chain ID 98 and base version 4; other versions fail closed pending
compatibility review. Configure `rpc_url` explicitly: chain selection does not
change an existing RPC URL or its default. It is not a
Stratum pool client. It mines ordinary direct Scrypt blocks, not parent-chain
AuxPoW jobs or combined Litecoin/Dogecoin rewards. Payout validation and
coinbase construction belong to the node; the miner preserves its entire
serialized transaction body. AuxPoW-marked work is rejected rather than
mistakenly treating its parent proof as direct work. No live financial mining
is enabled by tests.

The embedded OpenCL kernel uses 128 KiB scratch per nonce. `scrypt_work_size`
is an independent power-of-two batch size from 256 to 4096 (32–512 MiB).
The default is 1024 (128 MiB); Lotus's intensity slider and `kernel_size`
never control this allocation. Device allocation failures are reported by
OpenCL. Each candidate is rehashed with an independent CPU implementation
before submission, including nonce zero and target equality. Identical
polled jobs retain nonce progress; fresh work starts a new nonce space.
After nonce exhaustion the miner waits for a different template from RPC.

Verification commands (from `miner/`):

```sh
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
cargo test -p lotus-miner-lib opencl_matches_cpu -- --ignored --nocapture
cargo test -p lotus-miner-lib opencl_batch_benchmark -- --ignored --nocapture
```

The bounded RPC integration test requires `DOGE_REGTEST_RPC_URL`,
`DOGE_REGTEST_RPC_USER`, `DOGE_REGTEST_RPC_PASSWORD`, and
`DOGE_REGTEST_PAYOUT`, pointing at an isolated regtest node with the new RPC.
It verifies the chain is regtest before requesting mining work:

```sh
cargo test -p lotus-miner-lib dogecoin_regtest_gpu_submit -- --ignored --nocapture
```

2026-10-14 validation on Apple M5 Max: all 256 GPU hashes matched the CPU
reference, which also matched Python `hashlib.scrypt`; nonzero headers and
near-maximum nonces are sampled at each supported benchmark batch size.
The real GPU/node RPC round trip mined and submitted isolated regtest height
22 after AuxPoW activation (height 21 before the test), accepted by the node.
These checks establish direct mining correctness on this device, not pool
compatibility, ASIC competitiveness, sustained profitability, or other GPUs.

Bounded warmed OpenCL measurements on that M5 Max (1,024 batches each,
including GPU buffer upload/readback, excluding compilation and CPU verification).
These measure the kernel batch rate, not the application's end-to-end mining
hashrate: RPC polling, the mining-loop sleep/scheduling, candidate verification,
and submission add overhead:


| Nonces/batch | Scratch | Hashes | Elapsed | Hashes/second |
| --- | --- | --- | --- | --- |
| 256 | 32 MiB | 262,144 | 3.64046 s | 72,008.5 |
| 1,024 | 128 MiB | 1,048,576 | 4.03905 s | 259,609.5 |
| 4,096 | 512 MiB | 4,194,304 | 4.42599 s | 947,652.6 |

These are short local measurements during concurrent development, not a
long-duration thermal test or an estimate of mining income. The kernel is a
correctness-first implementation; tuning for other devices remains unvalidated.
