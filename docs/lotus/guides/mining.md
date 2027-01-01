# Mining Lotus with the GPU miner

The Lotus CLI miner connects to an HTTP pool. Use the public testnet pool or
point it at a node running the built-in pool.

## What the miner does

A Lotus header is 134 bytes, and the nonce is a u64 stored little endian at byte 42.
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

## How to get work

The miner requests a job from `GET /pool/jobs` and returns shares to
`POST /pool/submit`. The node assigns the high 24 bits of the nonce.
The miner searches the remaining 40 bits. A worker can add a rig label
to its payout address. The pool divides rewards among contributors.
A miner may also send a `message` for the coinbase of a block found on its
job ([Coinbase message](../mining-pool.md#coinbase-message)).

## Byte order

- Header, ChainID and `body_hash` hex are raw bytes in header order.
- Target strings (`target`, `share_target`, `network_target`) are big-endian integers.
  The miner reverses them into raw bytes. It then requires the network target to
  equal the target decoded from the header's compact `bits`, so a target read in the
  wrong order is refused before any work starts.
- The miner writes the nonce little endian in the header and submits it as a decimal string.

## Build

```sh
cd miner
cargo build --locked --release -p lotus-miner-cli
./target/release/lotus-miner-cli --bench 10
```

## Connect to a pool

Replace the example address with your address for the selected network.
The first command uses testnet. The second uses a local pool.

```sh
./target/release/lotus-miner-cli --network testnet --mine-to-address YOUR_TESTNET_ADDRESS
./target/release/lotus-miner-cli --pool-url http://127.0.0.1:11604 --mine-to-address YOUR_LOCAL_ADDRESS
```

Use `--device cpu` for CPU mining. For the offline launch search see
[Grinding the genesis block](genesis-grind.md).

## Expected hash rate

An Apple M5 Max (40-core GPU) does about **2.2 GH/s**. The CPU fallback on its 18
cores does about 61 MH/s. The method and raw logs are in
[`daemon/docs/evidence/miner-v2-hashrate.md`](../../../daemon/docs/evidence/miner-v2-hashrate.md).

## Watch a miner with a script

`GET /pool/stats?worker=<worker id>` gives one worker's counters and hash rate.
The public pool's web server limits how often an address may ask for statistics.
Past the limit it answers HTTP 429.

- On HTTP 429 or 503, wait for the seconds in `Retry-After`, or 60 seconds
  without that header, and ask again.
- Never stop or restart a miner because a statistics request was refused. The
  refusal says nothing about the miner, which asks for jobs and sends shares on
  its own.
- Once a minute is often enough: the pool measures the hash rate over ten minutes.

## Test the pool client

From the miner directory, run the local job parsing and submission tests.

```sh
cargo test --locked -p lotus-miner-lib --lib -- v2_rpc:: v2_mine::
```

## Shares in flight

The pool checks each share against the target issued with the job. It can
adjust the target for later jobs as the spacing between shares changes.
Keep the job ID with each nonce until the pool replies.

The GPU kernel reports at most 64 hits per batch. Every hit that meets the network
target is submitted before any plain share. If the kernel dropped hits, the batch is
searched again at the network target, so a block-solving nonce is never lost to the
share limit or the hit buffer. Only a batch with more than 64 blocks, which happens
only at regtest's easy target, keeps just 64 of them.
