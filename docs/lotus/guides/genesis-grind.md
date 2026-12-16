# Grinding the mainnet genesis nonce

The mainnet genesis block is named by its id. Its nonce is the one that gives the
lowest id found by the launch deadline. The id does not have to meet the block's
own target, because nothing checks a genesis block's proof of work. `lotus-miner-cli`
has an offline mode for this search. It contacts no node and needs no previous block.

**The OpenCL kernel has never run on NVIDIA or AMD.** It has been tested only on an
Apple M5 Max. On any rented card, run `--bench` and the GPU tests first (step 3),
and do not start the grind until they pass.

## 1. Freeze everything first

The header commits to the transaction root, the state root, the time, the bits and
the version, and its body hash commits to the chain id. If any of these change after
the grind starts, every nonce found so far is worthless. Start the grind only when
everything the genesis block commits to is final in the node source: the genesis
transactions, treasury and premine outputs, time, bits and chain name. Note the
lotusd commit you take the header from.

## 2. Get the header from the node

Build `test_bitcoin` from that lotusd commit and run the disabled test by name:

```sh
./src/test/test_bitcoin --run_test=lotus_v2_genesis_tests/mainnet_genesis_work
```

It prints the 134-byte header with nonce 0 (268 hex digits), the body hash (64 hex
digits) and four test vectors. Copy the header and the body hash. The nonce is header
bytes 42..49; the miner overwrites it, so the header's own nonce does not matter.

As a number, a raw 32-byte block id is **little endian**: the last raw byte is
the most significant. Standalone hash text in the node (`d77e93ddce`+, RPC, REST,
Chronik URLs/JSON, WS strings, logs, `decodepsbt`, and `mainnet_genesis_work`) is
byte-reversed so a valid block id starts with leading zeros (`00000003…554150`
for testnet), matching big-endian targets; `preview.7` printed raw digest order
(`5041555a…bc03000000`) and live testnet switches via `rpc_genesis_byte_order`
when upgraded. Binary forms (header bytes, body hash, wire, disk, binary
Protobuf) always stay raw. `lotus-miner-cli` prints the raw digest bytes (which
end in zeros, such as `…a7b600000000`) and compares ids numerically as
little-endian integers.

## 3. Prepare a rented Linux NVIDIA machine

Use an image that already has the NVIDIA driver, for example Ubuntu 22.04 or 24.04
with the provider's CUDA image. CUDA itself is not needed, but the driver's OpenCL
library is.

```sh
sudo apt-get update
sudo apt-get install -y build-essential pkg-config libssl-dev git curl \
    ocl-icd-libopencl1 ocl-icd-opencl-dev clinfo
# Check that OpenCL sees every card:
clinfo -l
```

If `clinfo -l` lists no NVIDIA platform, the ICD file may be missing. This often
happens in containers:

```sh
ls /etc/OpenCL/vendors/            # expect nvidia.icd
echo libnvidia-opencl.so.1 | sudo tee /etc/OpenCL/vendors/nvidia.icd
nvidia-smi -L                      # the cards the driver sees
```

On a bare Ubuntu machine, the driver package (`nvidia-driver-<version>`, or
`libnvidia-compute-<version>` on a headless server) provides `libnvidia-opencl.so.1`.
AMD cards need ROCm's OpenCL runtime (`rocm-opencl-runtime`).

Build the miner. `miner/rust-toolchain.toml` pins Rust 1.99.0, and rustup installs
it on first use.

```sh
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
. "$HOME/.cargo/env"
git clone https://github.com/givelotus/lotus && cd lotus/miner
cargo build --locked --release -p lotus-miner-cli
M=$PWD/target/release/lotus-miner-cli
```

Then check every card before trusting it:

```sh
# 1. Benchmark each device. It prints the device name, so you can match
#    --gpu-index to a card. The index counts every OpenCL device on every
#    platform, in the order clinfo -l shows.
$M -c ./no-config --bench 10 --gpu-index 0
$M -c ./no-config --bench 10 --gpu-index 1     # and so on

# 2. Run the GPU tests on device 0. They check the kernels against the node's
#    mainnet test vectors and grind the testnet genesis nonce (901469460) back
#    out of the testnet header.
cargo test --locked --release -p lotus-miner-lib -- --ignored genesis::tests::gpu v2_gpu::tests
```

`-c ./no-config` names a config file that does not exist. That way the miner reads
no config and writes none to `~/.lotus-miner`. To tune a card, try a few
`--v2-global-size`/`--v2-iters` values with `--bench`. The defaults are 1048576 and 16.

## 4. Run one process per GPU on disjoint ranges

Each process searches `--nonce-count` nonces from `--start-nonce`. Give each GPU in
the whole fleet its own slot `k`, starting at 0, and the range `k << 56`. That is
2^56 nonces per GPU, far more than any card can search in a week, so ranges never
overlap. Across several machines, number the slots across all of them: for example,
the second 8-GPU machine uses k = 8..15.

```sh
H=<268 hex digits of header from step 2>
B=<64 hex digits of body hash from step 2>
FIRST=0            # first slot on this machine
N=$(nvidia-smi -L | wc -l)
for i in $(seq 0 $((N - 1))); do
  k=$((FIRST + i))
  nohup $M -c ./no-config --genesis-header $H --genesis-body-hash $B \
      --gpu-index $i --start-nonce $((k << 56)) --nonce-count $((1 << 56)) \
      --results-file genesis-slot$k.txt > genesis-slot$k.out 2> genesis-slot$k.log &
done
tail -f genesis-slot*.log
```

At startup, each process checks its GPU against the CPU on this header: a small
launch, then one full batch. It stops if they disagree. Then it prints:

- on stdout, each new best as `nonce id`, as soon as it is found. Before a line is
  printed, its id is hashed again on the CPU, and the line is appended to the
  results file, flushed and synced, so killing the process loses nothing;
- on stderr every 10 s, the hash rate, the best so far, and the exact
  `--start-nonce … --nonce-count …` that resumes the search.

`--stop-target <64 hex digits>` ends a process once its best id is at or below that
target. Write the target as the node writes targets: a big-endian number, most
significant digit first, such as `0000000000000fffffff…`.

### Resume after a stop

The results file records `# next N remaining M` at every report. Rerun the same
command with `--start-nonce N --nonce-count M` and the **same** `--results-file`.
The miner re-hashes every result in the file, keeps the best as its starting point,
and refuses a file made for a different header or body hash.

### Pick the winner

The best nonce is the one with the numerically lowest id across all results files.
Do not sort the id column as text. Compare the reversed bytes:

```sh
python3 -c 'import sys
rows = [l.split() for f in sys.argv[1:] for l in open(f) if l[:1].isdigit()]
print(*min(rows, key=lambda r: bytes.fromhex(r[1])[::-1]))' genesis-slot*.txt
```

## 5. Verify the winning nonce with the node

With the same `test_bitcoin` as in step 2:

```sh
LOTUS_GENESIS_NONCE=<nonce> ./src/test/test_bitcoin \
    --run_test=lotus_v2_genesis_tests/mainnet_genesis_work
# nonce <nonce> block id <id>
```

The id it prints must equal the miner's id (byte-reversed on `d77e93ddce`+
builds, or byte-for-byte on `preview.7`). Then set `MAINNET_GENESIS_NONCE` and
`MAINNET_GENESIS_ID` in `src/kernel/chainparams.cpp`. That is node work and goes
through the lotusd release process.

## What to expect

On the Apple M5 Max, the grind runs at about 1.1 GH/s while the machine is under
other load (about 2.2 GH/s idle, per the mining guide). NVIDIA and AMD rates have
not been measured. After `h` hashes in total, the best id is about `2^256 / h`. For
example, 8 cards at 3 GH/s for 5 days is about 2^53 hashes, so the best id's top
53 bits are zero: about 13 zero hex digits at the end of the printed id.
