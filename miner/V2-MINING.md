# V2 miner integration path

`lotus-miner-cli` gets Lotus work over HTTP from the built-in pool.
Use `--network` (mainnet by default, or `testnet`) or `--pool-url` with a pool address and set
`--mine-to-address` to your payout address. See the
[mining guide](../docs/lotus/guides/mining.md).

## Payout address check

The pool pays a worker in the coinbase, so the node accepts only an address it
can turn into an output: type 0 (`...1q`) or type 1 (`...1p`) for its own
network ([addresses](../docs/lotus/addresses.md)). The CLI and the GUI check
this before they open a device or send a request, and refuse to start with a
sentence that says what was pasted:

- a wallet's payment code (`...1z`, type 2), which names a wallet and is never
  an output;
- another network's address, when the pool is `mainnet.lotus.net` or
  `testnet.lotus.net`. A pool at any other URL may be on any network, so only
  the address format is checked there;
- anything else the address decoder rejects, with the decoder's reason.

The check is `lotus-miner-lib/src/payout.rs`. It calls the SDK's decoder
(`sdk/rust/crates/lotus-core`, tested against the shared address vectors); the
miner has no address parser of its own, and none should be added. The public
pools' proxy forwards only type-1 workers, so a type-0 address passes this
check and is then refused by that proxy.

If a pool still answers a job request with HTTP 400 or 404, the miner logs
that the pool refused the worker name and asks again once a minute, not at
the polling interval.

Target strings from the daemon are big-endian integers (`getchainconfig`
`targetbyteorder: "big"`). The miner reverses them into raw little-endian bytes
and requires the network target to equal the header's decoded compact bits.
The local `V2Job` fixture format below still holds raw little-endian target bytes.

## Against the testnet reset node

Checked on 2026-12-12 against a regtest node built from the reset line
(`staging/testnet-reset`, client change list
`docs/lotus/client-changes-testnet-reset.md`):

- Header hashes use the labels without a version: `Lotus/header/body`,
  `Lotus/header/work`, `Lotus/blockid`. The shorter tags put the nonce at bytes
  28..35 of the 68-byte work preimage and WorkHash at bytes 46..77 of the
  78-byte BlockID preimage; both OpenCL kernels follow. A unit test checks the
  reset regtest genesis id `40c4d549...33a5` (chain id of `Lotus regtest`).
- `getchainconfig` names the algorithm `lotus-blockid`; a pool job carries
  `"protocol": 1`, a number. Earlier values are refused.
- In pool mode the node's pool applies the real-time target and may hold a
  block; `block_found` is then false. The miner refetches on such a share and
  does not count it as a block.
- The coinbase, its 25/75 or 25/25/50 split and the 92-byte monetary record are
  built by the node; the miner changes only the nonce.

## Protocol contract

P04's candidate header is 134 bytes in wire order: parent ID (32), compact bits
(4), unsigned timestamp (6, little endian), nonce (8, little endian), version
(4), exact block size (8), height (8), transaction root (32), state root (32).
`BodyHash = BLAKE3("Lotus/header/body" || 00 || ChainID || body[84])`,
`WorkHash = BLAKE3("Lotus/header/work" || 00 || bits || time || nonce || BodyHash)`,
and `BlockID = BLAKE3("Lotus/blockid" || 00 || parentID || WorkHash)`.
The target compares BlockID as an unsigned little-endian 256-bit value,
inclusive. ChainID must come from a selected chain manifest; no mainnet value is
implied here. The P04 profile remains a candidate pending consensus freeze.

V1 has a 160-byte header and the `lotus_og` SHA-256 OpenCL kernel. Its RPC
`getrawunsolvedblock` response supplies `blockhex` and `target`; the miner
submits serialized V1 blocks through `submitblock`. Neither this job shape nor
the kernel is suitable for V2. A name-only kernel switch would leave V1 nonce,
hash, target, and block-framing behavior active.

## Integration slices (written before the network path existed)

1. Pin a versioned P04 candidate profile and explicit development ChainID for
   integration tests. Final consensus and production ChainID freeze is a launch
   gate. Define a daemon mining-job API
   with protocol and chain identity, complete serialized block template, target,
   job/tip identity, nonce range and permitted time/template mutations. Reject
   mismatched protocol, wrong chain, stale tip, malformed length and unexpected
   RPC fields before allocating GPU work.
2. Build the canonical V2 template in the daemon, including coinbase parent ID
   and height, resource-adjusted reward, TxID/TxHash, transaction root, full
   post-state root and exact block size. Vanity/output changes require rebuilding
   all affected commitments and BodyHash; nonce-only changes reuse BodyHash.
   The GPU miner must never invent a state root.
3. Integrate the embedded tagged-BLAKE3 OpenCL kernel with versioned V2 jobs.
   BodyHash is computed once per batch from the explicit ChainID and header body;
   OpenCL computes WorkHash and BlockID for each u64 nonce. Current batches reject
   overflow and verify each target hit again on CPU. A live scheduler must
   partition nonce space without overlaps, handle cancellation and stale jobs,
   and retain V1's separate kernel and job decoding. Wire the GUI only after
   the same V2 safeguards exist.
4. Test independent header vectors, CPU/GPU parity across nonce and target
   boundaries, template mutation and stale-job behavior, V1 regressions, and
   malformed V2 job rejection. Compile and run the kernel on each supported GPU
   backend. Mine a disposable development-chain block on GPU and confirm an
   independent CPU validator and daemon both accept it. Record device, driver,
   build, test commands and measured hash rate; compilation alone is insufficient.

The bounded OpenCL parity test executed on Apple M5 Max on October 14, 2026:
independent P04 vectors, four nonce windows including byte carry, u32 carry and
the u64 end, and inclusive/lower target boundaries passed. This is GPU kernel
execution evidence, not network mining or a measured hash rate. No V2 job API
or accepted V2 block exists in this miner slice. No live network mining was
performed.

The V2-branch integration review adds a deterministic GPU corpus that changes
ChainID, parent ID, bits, time, version, size, height, transaction root and state
root independently. Batches of 1, 2, 7 and 16 nonces span u32 carry and the u64
end. Every GPU digest matches the CPU implementation, and exact/lower targets
are checked for each field variant on Apple M5 Max.

```sh
cargo test --locked -p lotus-miner-lib gpu_cpu_parity_and_target_boundaries -- --ignored --nocapture
cargo test --locked -p lotus-miner-lib gpu_diverse_header_and_batch_corpus -- --ignored --nocapture
cargo test --locked --workspace
cargo clippy --locked --workspace --all-targets -- -D warnings
```
