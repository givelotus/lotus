Solo mining on Lotus is straightforward. Run a local `lotusd` node, build `lotus-miner-cli` from the repository, and point it at your node's RPC port. You can also benchmark your GPU or CPU offline first without syncing a node at all.

## Mine on mainnet

Lotus mainnet is live. The quickest way to mine it is the public pool at `https://mainnet.lotus.net`, which is the pool built into `lotusd`. The miner connects to testnet unless you tell it otherwise, so select mainnet explicitly. With a miner package from the [Downloads page](/downloads/):

```bash
./bin/lotus-miner-cli --network mainnet --mine-to-address YOUR_XPI_ADDRESS
```

If you built from source as described below, the binary is `./target/release/lotus-miner-cli` and takes the same options.

Two things to check before you start:

- **Use an ordinary receive address.** The payout address must be a regular Lotus address that starts with `xpi1p`. A payment code, which starts with `xpi1z`, is refused by the pool.
- **Testnet addresses do not work on mainnet.** A `txpi1` address belongs to the public testnet. Leave out `--network mainnet` to keep mining there with test XPI.

To mine through your own mainnet node instead of the public pool, set `pooladdress` to your own address in `lotus.conf` and point the miner at the node with `--pool-url http://127.0.0.1:10604`.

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

## Configure `~/.lotus-miner/config.toml`

Create `~/.lotus-miner/config.toml` with your payout address and node RPC credentials:

```toml
mine_to_address = "xpi1qyourpayoutaddress..."
rpc_url = "http://127.0.0.1:10604"
rpc_poll_interval = 3
rpc_user = "lotus"
rpc_password = "replace-with-your-node-rpc-password"
gpu_index = 0
kernel_size = 21

[v2]
# Optional tuning overrides for the current Lotus hashing backend
```

Key settings to check:

- `mine_to_address`: your `xpi1...` address where coinbase rewards are sent when you mine solo.
- `rpc_url`: `http://127.0.0.1:10604` for mainnet, `http://127.0.0.1:11604` for testnet, or `http://127.0.0.1:12604` for regtest.
- `rpc_user` / `rpc_password`: must match your `lotus.conf` RPC credentials.
- `gpu_index`: zero-based OpenCL device index if you have multiple GPUs.
- `kernel_size`: power-of-two batch exponent (start at `21` and tune up or down based on your GPU memory and responsiveness).

## Solo mode vs. pool mode

Solo and pool mining talk to different daemon interfaces:

- **Solo mode** polls your local `lotusd` node via `getrawunsolvedblock` for a full block template and submits winning blocks directly with `submitblock`. You keep the full miner portion of the block reward (roughly 50% of the coinbase) at higher payout variance than a pool.
- **Pool mode** connects to a `lotusd` pool via `getminingjob` / `/pool/jobs` and submits lower-difficulty shares via `submitminingshare` / `/pool/submit` using a `xpi1....rig` worker ID. Variance is much smoother, and you do not need to run your own full node.

Start solo mining once `lotusd` is synced:

```bash
./target/release/lotus-miner-cli --protocol v2
```

## GPU vs. CPU fallback

GPUs outperform CPUs by orders of magnitude on the 3-stage tagged BLAKE3 proof-of-work hash, so any serious mainnet mining setup should run on an OpenCL-capable GPU (AMD, NVIDIA, or Apple Silicon).

CPU fallback is still useful in practice:

1. **Regtest development:** spin up a local chain and mine blocks on demand while testing contracts, wallets, or pool software.
2. **Testnet validation:** check your node configuration and coinbase payouts before moving dedicated GPU rigs over.

## Testnet and regtest readiness

Before pointing a full rig at mainnet, test your setup on regtest or testnet. On regtest (`lotusd -regtest`, RPC port `12604`), difficulty stays minimal so you can verify block templates and wallet payouts in seconds. Once everything checks out on testnet (`lotusd -testnet`, RPC port `11604`), switch `rpc_url` and your payout address over to mainnet.
