Solo mining on Lotus is straightforward. Run a local `lotusd` node, build `lotus-miner-cli` from the repository, and point it at your node's HTTP pool URL. You can also benchmark your GPU or CPU offline first without syncing a node at all.

## Build `lotus-miner-cli` from source

You need a current Rust toolchain (`rustup` / `cargo`) and OpenCL headers/drivers if you plan to mine on a GPU. From the root of the Lotus repository:

```bash
cd miner
cargo build --locked --release -p lotus-miner-cli
```

The compiled binary is written to `miner/target/release/lotus-miner-cli`.

## Benchmark your hardware without a node

Before configuring `lotusd`, run a 10-second offline benchmark to verify your OpenCL device detection and measure hashing speed:

```bash
./target/release/lotus-miner-cli --protocol v2 --bench 10
```

Watch the output for your detected GPU device name and reported hashrate. If no compatible OpenCL GPU is available on the machine, the miner can fall back to CPU hashing so you can still test jobs on regtest or testnet.

## Configure `lotusd` for a local pool

The built-in pool is enabled by default (`miningpool=1`) and serves the HTTP pool API on the node's RPC port. In the node's `lotusd.conf` (`~/.lotusd/lotusd.conf` on Linux, `~/Library/Application Support/Lotusd/lotusd.conf` on macOS, `%APPDATA%\Lotusd\lotusd.conf` on Windows), set:

```ini
miningpool=1
pooladdress=xpi1qyourpooladdress...
poolfeepercent=0
```

- `pooladdress` is required for job creation and must be a native address for the active network (`xpi1...` on mainnet, `txpi1...` on testnet, `rxpi1...` on regtest). It is the fallback payout address.
- `poolfeepercent=0` disables the default 5% operator fee so a local solo miner keeps the full miner portion of the block reward.
- The HTTP pool endpoints require no RPC username or password.

## Configure `~/.lotus-miner/config.toml`

Create `~/.lotus-miner/config.toml` with your payout address and local pool URL:

```toml
mine_to_address = "xpi1qyourpayoutaddress..."
pool_url = "http://127.0.0.1:10604"
rpc_poll_interval = 3
gpu_index = 0

[v2]
# Optional overrides:
# worker_id = "rig1"
# device = "auto"
# global_size = 1048576
# iters = 16
```

Key settings to check:

- `mine_to_address`: your `xpi1...` address where the pool pays coinbase rewards. With `--worker-id` omitted, the miner uses `<mine_to_address>.miner`; a label such as `--worker-id rig1` produces `<mine_to_address>.rig1`. Address workers are paid directly to that address; the node's `pooladdress` is only a fallback for plain-label workers sent directly to the pool API.
- `pool_url`: `http://127.0.0.1:10604` for mainnet, `http://127.0.0.1:11604` for testnet, or `http://127.0.0.1:12604` for regtest. `--rpc-url` is accepted as an alias for `--pool-url`.
- `rpc_poll_interval`: seconds between job polls (default `3`).
- `gpu_index`: zero-based OpenCL device index if you have multiple GPUs.
- `[v2]`: `global_size` (default `1048576`) and `iters` (default `16`) control the OpenCL batch shape; `device` selects `auto`, `opencl`, `wgpu`, or `cpu`. `kernel_size` is only used by legacy V1 and Dogecoin mining.
- The Lotus HTTP pool API requires no RPC username or password. `rpc_user` and `rpc_password` are Dogecoin/legacy-only settings and are ignored for Lotus pool mining; the miner does not read the node's RPC cookie.

## Mining mode

`lotus-miner-cli` mines Lotus over the daemon's HTTP pool API only: it requests jobs from `GET /pool/jobs` and submits shares to `POST /pool/submit`. There is no JSON-RPC solo mode; `--v2-mode` accepts only `pool` (the default). V1 (`--protocol v1`) and Dogecoin (`--chain dogecoin`) are separate legacy paths.

To mine solo, run `lotusd` with its built-in pool configured as above and point the miner at the local pool URL. With only your own worker on that pool, the pool's coinbase pays the miner portion of the block reward to your payout address. Mining against a public pool uses the same HTTP pool API with a remote URL and smoother variance.

Start mining once `lotusd` is synced:

```bash
./target/release/lotus-miner-cli --protocol v2 --pool-url http://127.0.0.1:10604 --mine-to-address xpi1yourpayoutaddress...
```

If `pool_url` and `mine_to_address` are set in `~/.lotus-miner/config.toml`, run:

```bash
./target/release/lotus-miner-cli
```

## GPU vs. CPU fallback

GPUs outperform CPUs by orders of magnitude on the 3-stage tagged BLAKE3 proof-of-work hash, so any serious mainnet mining setup should run on an OpenCL-capable GPU (AMD, NVIDIA, or Apple Silicon).

CPU fallback is still useful in practice:

1. **Regtest development:** spin up a local chain and mine blocks on demand while testing contracts, wallets, or pool software.
2. **Testnet validation:** check your node configuration and coinbase payouts before moving dedicated GPU rigs over.

## Testnet and regtest readiness

Before pointing a full rig at mainnet, test your setup on regtest or testnet. On regtest (`lotusd -regtest`, RPC port `12604`), difficulty stays minimal so you can verify jobs and payouts in seconds; use a native `rxpi1...` `pooladdress` and payout address. Once everything checks out on testnet (`lotusd -testnet`, RPC port `11604`, native `txpi1...` address), switch `pool_url` and your payout address over to mainnet (`xpi1...`; pool URL `http://127.0.0.1:10604`).
