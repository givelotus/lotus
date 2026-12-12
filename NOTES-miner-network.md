# NOTES — lane S3, miner network mining path

Branch `port/miner-network`, from `docs/testnet-reset` at `efffe148fa`.

## Done
- Cherry-picked the 13 miner commits of `origin/miner/v2-network` in order (`-x`), no conflicts.
- Header hash labels without a version (`Lotus/header/body`, `Lotus/header/work`, `Lotus/blockid`) in the CPU hasher, both OpenCL kernels and every pinned vector; new test for the reset regtest genesis id.
- `getchainconfig` algorithm `lotus-blockid`; pool job `"protocol": 1`.
- Solo mode searches at `rtt.nexttarget` from `getrawunsolvedblock`.
- Pool share that is a block but `block_found` false (pool holds it): logged, not counted, refetch.
- `miner/V2-MINING.md` section "Against the testnet reset node".

## Tests run (2026-12-12)
- `cargo test --locked --workspace` (in `miner/`): 35 passed, 10 ignored.
- `cargo clippy --locked --workspace --all-targets -- -D warnings`: clean.
- GPU, Apple M5 Max: `cargo test --locked -p lotus-miner-lib v2_ -- --ignored --skip regtest`: 4 passed.
- Regtest, node binary `lotusd-worktrees/port-lost-work-build/src/lotusd` (staging-based N1 branch, `3fbc21aa1f`), own datadir, RPC port 28443:
  `v2_mine::regtest::*` with CPU: both passed (3 blocks each in pool by worker id, pool by address, solo; wrong byte orders refused). `mines_accepted_blocks_in_pool_and_solo_modes` with `LOTUS_V2_REGTEST_DEVICE=gpu`: passed.

## Surprising
- On regtest, `getrawunsolvedblock` reports a real `rtt.nexttarget` (e.g. `1d38d0b1`) once 17 ancestors have receive times, so solo mining at it is much slower than the bits need, though the node would not park on regtest without a finalized block.
- `docs/lotus/guides/mining.md` (outside `miner/`) still names branch `miner/v2-network` as the source.

## Not verified
- Behaviour with a real pool hold or a parked block (needs an Avalanche quorum).
- Against a binary of the exact staging tip `52c999accb`, or after the digest-order change (5.8), which will flip target/hash display.
