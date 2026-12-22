`lotus-miner-cli` gets its work from a mining pool over HTTP, and that pool is built into `lotusd`. There are two ways to use it: mine on the public pool, or run your own node and mine on its pool with nobody else. The second is what this guide calls solo mining. You can also benchmark your hardware first without a node or an address.

## Mine on mainnet

Lotus mainnet is live. The quickest way to mine it is the public pool at `https://mainnet.lotus.net`, which is the pool built into `lotusd`. Mainnet is the miner's default network. With a miner package from the [Downloads page](/downloads/):

```bash
./bin/lotus-miner-cli --mine-to-address YOUR_XPI_ADDRESS
```

If you built from source as described below, the binary is `./target/release/lotus-miner-cli` and takes the same options.

Two things to check before you start:

- **Use an ordinary receive address.** The payout address must be a regular Lotus address that starts with `xpi1p`. A payment code, which starts with `xpi1z`, is refused by the pool. In Vase, copy the address that starts with `xpi1p`, not the payment code.
- **Testnet addresses do not work on mainnet.** A `txpi1` address belongs to the public testnet. Add `--network testnet` to mine there with test XPI.
- **A miner you already set up keeps its network.** Releases from before mainnet wrote `network = "testnet"` into `~/.lotus-miner/config.toml`, and the desktop app remembers its pool. Change that line to `network = "mainnet"`, pass `--network mainnet`, or click **Mainnet** in the app.

## Build `lotus-miner-cli` from source

You need Rust installed through `rustup` (the repository pins the toolchain version for the miner) and your platform's C/C++ build tools. To mine on a GPU you also need your GPU vendor's OpenCL driver. From the root of the Lotus repository:

```bash
cd miner
cargo build --locked --release -p lotus-miner-cli
```

The compiled binary is written to `miner/target/release/lotus-miner-cli`.

## Benchmark your hardware without a node

Run a 10-second benchmark to check that your GPU is detected and to measure its hash rate. It contacts no node and needs no address:

```bash
./target/release/lotus-miner-cli --bench 10
```

At start-up the `Chose backend:` line names the backend in use and the device. The miner tries three backends in order:

1. `opencl`, the fastest, which needs an OpenCL driver.
2. `wgpu`, a GPU fallback over Vulkan, DirectX 12 or Metal.
3. `cpu`, far slower than either GPU backend.

Force one with `--device opencl`, `--device wgpu` or `--device cpu`. A forced backend that cannot start is an error; only the default `auto` falls back. With several GPUs, pick one with `--gpu-index 0`, `--gpu-index 1` and so on. `--cpu-threads` sets the number of CPU threads (`0`, the default, uses all cores).

## Mine solo on your own node

Every `lotusd` node with its RPC server enabled runs the pool, on the RPC port, and the pool routes need no RPC username or password. To mine on your own node, give the pool an address and point the miner at it.

Two addresses are involved, and they do different jobs:

| Address | Where it is set | What it is for |
|---|---|---|
| Pool address | `pooladdress` in the node's `lotusd.conf` | The node needs it before it hands out any job. |
| Payout address | `--mine-to-address` on the miner | Where your mining rewards are paid. |

They can be the same address. If you would rather keep them apart, use your Vase address for the payout and make the pool address in the node's own wallet:

```bash
lotus-cli createwallet "pool"
lotus-cli -rpcwallet=pool getnewaddress "pool" native
```

Then add to `lotusd.conf`:

```ini
server=1
pooladdress=YOUR_POOL_ADDRESS
```

`lotusd.conf` is in the node's data directory: `~/.lotusd` on Linux, `~/Library/Application Support/Lotusd` on macOS and `%APPDATA%\Lotusd` on Windows.

`pooladdress` is required: without it the node hands out no jobs. It must be an ordinary receive address for the node's network.

The pool takes a 5% fee from the miners' part of each block and pays it to the network's fund address, which pays for Lotus development.

Restart the node and wait for it to finish syncing (it hands out no work during initial sync). To check that the pool is ready, run `lotus-cli getpoolinfo`, or fetch the same figures over HTTP:

```bash
curl -s http://127.0.0.1:10604/pool/stats
```

The pool is ready when the answer has `"payout_ready": true`. Then start the miner:

```bash
./target/release/lotus-miner-cli --pool-url http://127.0.0.1:10604 --mine-to-address YOUR_XPI_ADDRESS
```

The RPC port is `10604` on mainnet, `11604` on testnet and `12604` on regtest. `--pool-url` also accepts a DNS name or an `IP:port`, so a rig on your network can mine through a node on another machine if that node allows the rig's address with `rpcallowip`.

When you are the only miner on your node's pool, each block you find pays the miners' part of its coinbase, less any pool fee, to your address. You find blocks less often than a large pool does, so payouts are less regular.

## Keep settings in a config file

The first run writes `~/.lotus-miner/config.toml`. Command-line options override it, and `--config path/to/config.toml` selects another file.

```toml
mine_to_address = "YOUR_XPI_ADDRESS"
# "mainnet" (https://mainnet.lotus.net) or "testnet" (https://testnet.lotus.net)
network = "mainnet"
# Optional: any Lotus node's pool by URL, DNS name or IP:port. Overrides network.
# pool_url = "http://127.0.0.1:10604"
rpc_poll_interval = 3
gpu_index = 0
```

- `mine_to_address`: the address that is paid.
- `network`: which public pool to use when `pool_url` is not set. The default is `mainnet`.
- `pool_url`: a specific node or pool.
- `rpc_poll_interval`: seconds between job requests when the pool does not support waiting for the next block.
- `gpu_index`: zero-based GPU index.

To tune a GPU, add a `[v2]` table to the same file. `global_size` is the number of work items in each batch (default `1048576`) and `iters` is the number of nonces tried per work item (default `16`); `device` is the same choice as `--device`.

```toml
[v2]
device = "auto"
global_size = 1048576
iters = 16
```

Label a rig with `--worker-id rig1`. The miner then identifies itself to the pool as `YOUR_XPI_ADDRESS.rig1`; without a label it uses `.miner`. A label is 1 to 32 letters, digits, `_` or `-`.

## Try it on testnet first

`--network testnet` mines test XPI on `https://testnet.lotus.net`. Use a testnet address, which starts with `txpi1p`:

```bash
./target/release/lotus-miner-cli --network testnet --mine-to-address YOUR_TESTNET_ADDRESS
```

To test against your own node, start it with `lotusd -testnet`, set `pooladdress` to a testnet address, and use `--pool-url http://127.0.0.1:11604`. When that works, switch the address and the port to mainnet.
