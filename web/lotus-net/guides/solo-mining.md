`lotus-miner-cli` gets its work from a mining pool over HTTP, and that pool is built into `lotusd`. There are two ways to use it: mine on the public pool, or run your own node and mine on its pool with nobody else. The second is what this guide calls solo mining. You can also benchmark your hardware first without a node or an address.

## Mine on mainnet

Lotus mainnet is live. The quickest way to mine it is the public pool at `https://mainnet.lotus.net`, which is the pool built into `lotusd`. The miner connects to testnet unless you tell it otherwise, so select mainnet explicitly. With a miner package from the [Downloads page](/downloads/):

```bash
./bin/lotus-miner-cli --network mainnet --mine-to-address YOUR_XPI_ADDRESS
```

If you built from source as described below, the binary is `./target/release/lotus-miner-cli` and takes the same options.

Two things to check before you start:

- **Use an ordinary receive address.** The payout address must be a regular Lotus address that starts with `xpi1p`. A payment code, which starts with `xpi1z`, is refused by the pool.
- **Testnet addresses do not work on mainnet.** A `txpi1` address belongs to the public testnet. Leave out `--network mainnet` to keep mining there with test XPI.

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

Add to `lotusd.conf` in the node's data directory:

```ini
server=1
pooladdress=YOUR_XPI_ADDRESS
```

`pooladdress` is required: without it the node hands out no jobs. It must be an ordinary receive address for the node's network.

By default the pool takes a 5% fee from the miners' part of each block and pays it to the network's fund address. To pay the fee to yourself, set `poolfeeaddress` to your own address; to take no fee, set `poolfeepercent=0`.

Restart the node, wait for it to finish syncing (it hands out no work during initial sync), then start the miner:

```bash
./target/release/lotus-miner-cli --pool-url http://127.0.0.1:10604 --mine-to-address YOUR_XPI_ADDRESS
```

The RPC port is `10604` on mainnet, `11604` on testnet and `12604` on regtest. `--pool-url` also accepts a DNS name or an `IP:port`, so a rig on your network can mine through a node on another machine if that node allows the rig's address with `rpcallowip`.

When you are the only miner on your node's pool, each block you find pays the miners' part of its coinbase, less any pool fee, to your address. You find blocks less often than a large pool does, so payouts are less regular.

## Keep settings in a config file

The first run writes `~/.lotus-miner/config.toml`. Command-line options override it, and `--config path/to/config.toml` selects another file.

```toml
mine_to_address = "YOUR_XPI_ADDRESS"
# "testnet" (https://testnet.lotus.net) or "mainnet" (https://mainnet.lotus.net)
network = "mainnet"
# Optional: any Lotus node's pool by URL, DNS name or IP:port. Overrides network.
# pool_url = "http://127.0.0.1:10604"
rpc_poll_interval = 3
gpu_index = 0
```

- `mine_to_address`: the address that is paid.
- `network`: which public pool to use when `pool_url` is not set. The default is `testnet`.
- `pool_url`: a specific node or pool.
- `rpc_poll_interval`: seconds between job requests when the pool does not support waiting for the next block.
- `gpu_index`: zero-based GPU index.

Label a rig with `--worker-id rig1`. The miner then identifies itself to the pool as `YOUR_XPI_ADDRESS.rig1`; without a label it uses `.miner`. A label is 1 to 32 letters, digits, `_` or `-`.

## Try it on testnet first

Testnet is the miner's default network, so leaving out `--network` mines test XPI on `https://testnet.lotus.net`. Use a testnet address, which starts with `txpi1p`:

```bash
./target/release/lotus-miner-cli --mine-to-address YOUR_TESTNET_ADDRESS
```

To test against your own node, start it with `lotusd -testnet`, set `pooladdress` to a testnet address, and use `--pool-url http://127.0.0.1:11604`. When that works, switch the address and the port to mainnet.
