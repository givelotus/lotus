# Qualify a new ABC base while Vase keeps working

## First checkpoint

Use the isolated wallet baseline in `regtest-v1.json`. Its daemon is `0464de78596d78db30c769b09f7241ad15a99eb5` (the native Chronik transaction test commit). Its Vase and Dart SDK are the local `vase/v2` tip `5505d10bea0a448fae3e5d7bea1fa28ee8661d3f`. The branch's signing vectors originated at daemon `d927da8c8cfbafaab0f881b169dbfcce1d6ec3cf`. The address vector matches the baseline daemon byte for byte. This pairing is for private wallet development.

Run `sh checkpoint.sh /Users/shammah/repos/lotus` beside the JSON file. The runner uses the local Flutter/Dart package cache, exports the exact wallet tree, checks fixture hashes, runs SDK and wallet tests and starts a fresh loopback regtest. It shuts down its node and removes its own scratch directory. To qualify another build, pass absolute paths to its lotusd and lotus-cli as the second and third arguments. The default path must match the recorded binary SHA-256. An explicitly supplied candidate prints its own digest. Record its source tree alongside that digest.

Observed on November 26, 2026: 125 Dart V2 tests, 13 selected Flutter tests, one live end-to-end test passed. Vase received 101 mined outputs, spent twice, spent pending change, and saw both payments in Chronik and node RPC after mining a block. Each 1 XPI payment cost 0.287 XPI under this branch's development fee policy. The runner gates the genesis hash, transaction presence by RPC-order ID, confirmation, exact per-payment fee and byte length, and the combined debit. SDK tests gate deterministic signatures, cursor restart and broadcast rejection. Fresh keys, IDs and mined starting balances vary by run. The existing test exercises payments and confirmation. It does not validate native device recovery or a production fee quote.

The profile pins test inputs for addresses, signing, fee selection, Chronik and receipt state. The receipt cases are consumer expectations derived from the pinned daemon Chronik functional test, including preconsensus before mining. Model confirmation count and reported finality independently. A missing service response means unknown. A restart can clear reported finality. The single-node payment test has no quorum. Run the pinned quorum functional test and wire a consumer assertion for each receipt case before claiming finality support. The isolated Rust V1 run passed six mainnet, three sighash and one Chronik fixture test. One live V1 test skipped without LOTUS_CHRONIK_URL. A broader two-crate run stopped at the inherited XEC block test because BITCOINSUITE_BIN_DIR was unset. Repeat the Lotus-only checks from sdk/rust with `cargo test --locked --offline -p bitcoinsuite-core --test test_lotus_mainnet --test test_lotus_sighash` and `cargo test --locked --offline -p bitcoinsuite-chronik-client --test test_lotus_protocol`. A V2 port must import this same contract before its status advances. Keep old fixtures and profiles usable when a change requires a new version.

## Evaluated base and outstanding reconciliation

ABC master advertised `c201a6b551185f38e5adbcd57f96c7c66af15004` on November 26 at evaluation. Commit time is 16:49 UTC, tree `77b2fc9cf9b0569580ec67ffa81dedf00109e742`. It updates Tor response-code constants and documentation. GitHub comparison reports 391 commits ahead, zero behind the recorded shared base `1fb7db17c176cdea8a2c60d887891589382ee4e3`. These are source observations. Candidate builds and behavioral qualification are pending. [ABC commit](https://github.com/Bitcoin-ABC/bitcoin-abc/commit/c201a6b551185f38e5adbcd57f96c7c66af15004) · [upstream delta](https://github.com/Bitcoin-ABC/bitcoin-abc/compare/1fb7db17c176cdea8a2c60d887891589382ee4e3...c201a6b551185f38e5adbcd57f96c7c66af15004)

The current parent commit `489e7ac109a2cf4dcee08173debf98e451748b81` records shared `578f015b`, Lotus V2 `666033be` and V1 `b78b0cac`. Uncommitted sources.json records `fc31828a`, `9f26f7c0` and `b78b0cac`. The three checked-out source HEADs are `49718bce`, `38cfb7d2` and `f0f5a61a`. Read-only `make -C daemon source-verify` fails on the shared/V2 gitlinks and V1 HEAD. Source-plan reports 422 shared and 175 V2 ordered inputs from the working manifests. Their reviewed_reference_tree fields also differ from the trees addressed by their reviewed_reference_tip commits. Freeze these as distinct inputs in the ledger before choosing a stack. Reconcile the active audit/rewrite work with its owner; a dirty working pin is not a promotion decision.

## Rebase and qualification

1. Use an isolated parent checkout on `integration/abc-c201a6b5` with independent submodule repositories. Keep their configured tier branch names local. Preserve source refs for all three states above and capture uncommitted diffs separately. Begin from an agreed internally consistent baseline, including matched gitlinks and manifests. Use `make -C daemon setup SERIES=all` and `make -C daemon source-plan SERIES=v2 PLAN_ARGS=--commits`. Validate baseline pins, origin URLs, exact trees and ledger completeness. Compare published tips separately where they already differ from local candidates.
2. Produce a row for every old first-parent commit in each tier and every retained divergent commit in stack-ledger.json and the active audit. Record old SHA, tier, subject, intended behavior, disposition, new SHA(s) or exact upstream equivalent, conflict rationale, delta and test evidence. Identify tree-preserving bridge parents separately. Cross-check first-parent inventory, range-diff, patch IDs, and path-level diffs for split/squashed changes. An empty replay needs an explanation.
3. In the isolated checkout run `make -C daemon rebase-upstream SERIES=v2 COMMIT=c201a6b551185f38e5adbcd57f96c7c66af15004`. daemon_sources.py rebases shared `daemon/ecashd` and cascades to `daemon/lotusd`. Keep stock ABC consensus and P2P compatibility in the shared tier. Split out Lotus wire, VM and economics in the V2 tier. At conflicts inspect both original change and upstream replacement, resolve, continue and verify the helper's resulting refs, ancestry and base file. Its sync writes candidate manifests in the isolated checkout. Build all targets per commit, run the new tests at that commit and attach results. Never rebase across the second parents of published bridges.
4. Verify fresh setup reproduces candidate gitlinks and trees. Require tree identity for mechanical changes and independent replay from the frozen base, with explicitly reviewed expected deltas against upstream. Inspect `git diff --submodule=log` and manifest/review digests. The CLI `--verify-replay` flag is compatibility-only. Run full shared and V2 C++ unit/functional and Rust/Chronik suites, interop with stock ABC for shared, Lotus-specific monetary/serialization/signature and chain replay checks, plus the wallet checkpoint and quorum finality tests. Retain full logs, skipped checks and actual build identities. A release label also requires the exact published tag and matching build assets.
5. Keep the V1 base, gitlink, release workflow, tags and assets intact. Compare their pre/post identities. Only after owner approval publish source branches by fast-forward with the helper's tree-preserving ours bridges, verify old remote tips remain ancestors and bridge first-parent trees match, then verify published tips with `make -C daemon source-verify` and publish the parent pin update. Retire the bounded integration checkout after disposition of every change. Any regression keeps the prior wallet profile active.

## Peer-enabled testnet checkpoint

Run this with the exact candidate executables and the two encodings from the
selected network profile. Keep the regtest wallet checkpoint available while
qualifying the separate testnet binary.

```sh
python3 testnet-checkpoint.py /path/to/lotusd /path/to/lotus-cli \
  --genesis "${TESTNET_RPC_GENESIS}" --chronik-genesis "${TESTNET_CHRONIK_GENESIS}" \
  --signing-chain-id "${TESTNET_SIGNING_CHAIN_ID}" --address-prefix "${TESTNET_ADDRESS_PREFIX}"
```

The runner boots two fresh nodes with `-testnet`, independent data directories,
and loopback-only P2P, RPC and Chronik. It checks the chain selector, genesis in
both encodings, the RPC signing ChainID and native address prefix, and a P2P
version handshake in both directions. It records the exact binary SHA-256.
Once it passes, use the same binary and profile on two
separate hosts, verify the instance checkpoint and signing ChainID, and test
block relay, Vase payment, Chronik lookup and persistence after restart.

On November 27, the retained Darwin artifact at source `0464de78596d` passed
its package checksums. The checkpoint stopped at startup on SHA-256
`fa5177a32b1b3589300b8dfacc861f27d9a553885a56a3f6a59e2462291792e7`:
the daemon warned about the placeholder genesis and refused to run because
`S_linear`, `S_quad`, the compute-unit weights and `C_envelope` were unset.
The current source still leaves those testnet values unset. The Linux
qualification marked its last recorded build attempt `ADMISSION_TIMEOUT`.
A testnet-specific candidate needs the real cost schedule and a mined genesis
with its own approved identity. Keep existing regtest and V1 data separate.
