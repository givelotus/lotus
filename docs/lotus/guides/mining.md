# Mining Lotus with the GPU miner

This guide covers `lotus-miner-cli` from `miner/` on branch `docs/testnet-reset`,
mining against a Lotus `lotusd` from `phase6-legacy`. So far it has been tested
only on regtest. P04, the header and mining spec, is still a candidate, so the
header, hash and ChainID can change before launch.

## What the miner does

A V2 header is 134 bytes, and the nonce is a u64 stored little endian at byte 42.
Proof of work is tagged BLAKE3:

```text
BodyHash = BLAKE3("Lotus/header/body" 00 || ChainID || header[50..134])
WorkHash = BLAKE3("Lotus/header/work" 00 || header[32..50] || BodyHash)
BlockID  = BLAKE3("Lotus/blockid"     00 || header[0..32]  || WorkHash)
valid when BlockID, read as a little-endian 256-bit integer, <= target
```

The miner computes `BodyHash` once per job. On the GPU it then tries billions of
nonces, each costing a `WorkHash` and a `BlockID`. It re-checks every hit on the CPU
before submitting it. It never changes anything in the template except the nonce.
The coinbase, transaction root, state root and size all come from the node.

## Two ways to get work

| Mode | Daemon RPCs | Who builds the coinbase | Nonce space |
|---|---|---|---|
| `pool` (default) | `getminingjob(worker)` / `submitminingshare(job, worker, nonce)` | the node's built-in PPLNS pool | low 40 bits under a 24-bit prefix the node assigns |
| `solo` | `getrawunsolvedblock(address)` / `submitblock(block)` | the node, paying `mine_to_address` | all 64 bits, from a random start |

In pool mode, the worker id is a native address (`xpi1…`, or `rxpi1…` on regtest),
optionally followed by `.rig`. A plain label such as `rig1` pays the node's
`-pooladdress`. The pool sets a per-worker share target that adjusts itself; a share
that also meets the network target becomes a block.

Pool mode is where the reward is split by PPLNS. Solo mode pays the whole block to one
address. Both run the same searcher.

Before starting, the miner calls `getchainconfig`. It checks that `mining.pow` reports
algorithm `lotus-blockid`, a 134-byte header, the nonce at offset 42 (8 bytes,
little endian), and targets in big-endian byte order. If any of these differ, it
refuses to mine.

## Byte order

- Header, ChainID and `body_hash` hex are raw bytes in header order.
- Target strings (`target`, `share_target`, `network_target`) are big-endian integers.
  The miner reverses them into raw bytes. It then requires the network target to
  equal the target decoded from the header's compact `bits`, so a target read in the
  wrong order is refused before any work starts.
- A nonce is written little endian into the header and submitted as `0x` plus 16 hex
  digits. Don't send bare hex digits: the daemon reads `"0000000000001234"` as the
  decimal number 1234.

## Build

```sh
cd miner
cargo build --locked --release -p lotus-miner-cli
./target/release/lotus-miner-cli --protocol v2 --bench 10   # check the GPU works
```

The OpenCL kernel is embedded in the binary. With no usable OpenCL device, use
`--v2-device cpu`. That is about 35 times slower than the GPU on an M5 Max.

## Run a node

```sh
lotusd -regtest -server -listen=0 -rpcport=18943 -rpcuser=miner -rpcpassword=minerpass \
       -disablewallet -pooladdress=<native regtest address>
```

The built-in pool is on by default (`-miningpool=1`). It needs `-pooladdress`, which
pays label workers and pool commission (`-poolfeepercent`, default 0). Regtest's
ChainID is `244898178ea06f0573852df89bc01ad80a65953abe6450d9bdf860ec5b2a5d7a`; the miner reads it from the job.

## Configure the miner

The file is `~/.lotus-miner/config.toml`, or any path given with `-c`.

```toml
protocol = "v2"
mine_to_address = "rxpi1q3kyn864ahcz30gf9pyvjmqedsar03qddua5g0utl8agd55kwzevs9fqtl4wf"
rpc_url = "http://127.0.0.1:18943"
rpc_user = "miner"
rpc_password = "minerpass"
rpc_poll_interval = 3        # seconds between fresh jobs
gpu_index = 0

[v2]
mode = "pool"                # or "solo"
worker_id = ""               # pool worker; empty means mine_to_address
device = "gpu"               # or "cpu"
cpu_threads = 0              # 0 = all cores
global_size = 1048576        # OpenCL work items per batch
iters = 16                   # nonces per work item per batch
```

Each setting has a matching flag: `--protocol v2`, `--v2-mode`, `--worker-id`,
`--v2-device`, `--cpu-threads`, `--v2-global-size`, `--v2-iters`. `--max-blocks N`
stops the miner after N accepted blocks. `--bench S` measures the hasher for S seconds.
It doesn't connect to a node and needs no `mine_to_address`.

To grind a genesis block offline (no node, no previous block), see
[genesis-grind.md](genesis-grind.md).

```sh
./target/release/lotus-miner-cli -c regtest.toml                 # pool, GPU
./target/release/lotus-miner-cli -c regtest.toml --v2-mode solo --max-blocks 5
```

Each accepted block is logged as `BLOCK ACCEPTED at height H with nonce 0x…`, and the
hash rate is logged every 10 s. Without `--protocol v2`, the miner mines V1 or
Dogecoin as before. The GUI is V1-only.

## Expected hash rate

An Apple M5 Max (40-core GPU) does about **2.2 GH/s**. The CPU fallback on its 18
cores does about 61 MH/s. The method and raw logs are in
[`daemon/docs/evidence/miner-v2-hashrate.md`](../../../daemon/docs/evidence/miner-v2-hashrate.md).
Other GPUs haven't been measured. Try a few `--v2-global-size`/`--v2-iters` values
with `--bench` to tune for one.

## Testing against regtest

The library has two ignored end-to-end tests. Point them at a node started as
described above:

```sh
export LOTUS_V2_REGTEST_RPC_URL=http://127.0.0.1:18943 LOTUS_V2_REGTEST_RPC_USER=miner \
       LOTUS_V2_REGTEST_RPC_PASSWORD=minerpass LOTUS_V2_REGTEST_ADDRESS=<rxpi1…>
cargo test --release --locked -p lotus-miner-lib regtest -- --ignored --nocapture
LOTUS_V2_REGTEST_DEVICE=gpu cargo test --release --locked -p lotus-miner-lib mines_accepted -- --ignored --nocapture
```

`wrong_byte_order_is_rejected` shows three failures:

- a share found by reading the target in raw byte order gets `high-hash`;
- a solo target in raw byte order is refused by the miner;
- a nonce written big endian gets `high-hash` from `submitblock`.

`mines_accepted_blocks_in_pool_and_solo_modes` mines three blocks each through the
pool with a label worker, the pool with an address worker, and solo. It checks
`getblockcount` after each.

## Known daemon issues

In pool mode you may see `daemon rejected nonce … high-hash`. The daemon checks each
share against the worker's *current* vardiff target, which tightens after every
accepted share, rather than the target issued with the job. On such a rejection the
miner fetches a new job, with the current share target, at once. This and other items
are proposed for fixing in
[`daemon/audit/miner-rpc-mismatch.md`](../../../daemon/audit/miner-rpc-mismatch.md).
For outside pools, see the Stratum design in [mining-stratum.md](mining-stratum.md);
nothing of it is implemented yet.

The GPU kernel reports at most 64 hits per batch. Every hit that meets the network
target is submitted before any plain share. If the kernel dropped hits, the batch is
searched again at the network target, so a block-solving nonce is never lost to the
share limit or the hit buffer. Only a batch with more than 64 blocks, which happens
only at regtest's easy target, keeps just 64 of them.
