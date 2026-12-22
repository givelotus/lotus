# Qualify a new ABC base while Vase keeps working

## First checkpoint

Use the isolated wallet baseline in `regtest-v1.json`. Its daemon is `0464de78596d78db30c769b09f7241ad15a99eb5` (the native Chronik transaction test commit). Its Vase and Dart SDK are the local `vase/v2` tip `5505d10bea0a448fae3e5d7bea1fa28ee8661d3f`. The branch's signing vectors originated at daemon `d927da8c8cfbafaab0f881b169dbfcce1d6ec3cf`. The address vector matches the baseline daemon byte for byte. This pairing is for private wallet development.

Run `sh checkpoint.sh /Users/shammah/repos/lotus` beside the JSON file. The runner uses the local Flutter/Dart package cache, exports the exact wallet tree, checks fixture hashes, runs SDK and wallet tests and starts a fresh loopback regtest. It shuts down its node and removes its own scratch directory. To qualify another build, pass absolute paths to its lotusd and lotus-cli as the second and third arguments. The default path must match the recorded binary SHA-256. An explicitly supplied candidate prints its own digest. Record its source tree alongside that digest.

Observed on November 26, 2026: 125 Dart V2 tests, 13 selected Flutter tests, one live end-to-end test passed. Vase received 101 mined outputs, spent twice, spent pending change, and saw both payments in Chronik and node RPC after mining a block. Each 1 XPI payment cost 0.287 XPI under this branch's development fee policy. The runner gates the genesis hash, transaction presence by RPC-order ID, confirmation, exact per-payment fee and byte length, and the combined debit. SDK tests gate deterministic signatures, cursor restart and broadcast rejection. Fresh keys, IDs and mined starting balances vary by run. The existing test exercises payments and confirmation. It does not validate native device recovery or a production fee quote.

The profile pins test inputs for addresses, signing, fee selection, Chronik and receipt state. The receipt cases are consumer expectations derived from the pinned daemon Chronik functional test, including preconsensus before mining. Model confirmation count and reported finality independently. A missing service response means unknown. A restart can clear reported finality. The single-node payment test has no quorum. Run the pinned quorum functional test and wire a consumer assertion for each receipt case before claiming finality support. The isolated Rust V1 run passed six mainnet, three sighash and one Chronik fixture test. One live V1 test skipped without LOTUS_CHRONIK_URL. A broader two-crate run stopped at the inherited XEC block test because BITCOINSUITE_BIN_DIR was unset. Repeat the Lotus-only checks from sdk/rust with `cargo test --locked --offline -p bitcoinsuite-core --test test_lotus_mainnet --test test_lotus_sighash` and `cargo test --locked --offline -p bitcoinsuite-chronik-client --test test_lotus_protocol`. A V2 port must import this same contract before its status advances. Keep old fixtures and profiles usable when a change requires a new version.

## Current launch-rule wallet checkpoint

Use a worktree containing the wallet, SDK and active regtest profile you are qualifying. Resolve the wallet's Flutter dependencies in that worktree with `flutter pub get --offline --enforce-lockfile` from `wallets/vase/vase-client`.

```sh
sh checkpoint.sh --launch /path/to/worktree /path/to/lotusd /path/to/lotus-cli
```

The runner copies both executables and starts a fresh loopback-only regtest node with standard transaction rules and Chronik enabled. It checks the active profile's genesis and signing chain ID before mining. Vase verifies its Chronik binding and first block, funds the wallet, and broadcasts two payments through Chronik. The test checks the quoted rates and dust limit against RPC, applies the shared fee vector to each payment, and verifies both confirmations and the final balance. The runner stops its node and prints the path to the retained scratch directory and the daemon's SHA-256.

## Evaluated base and outstanding reconciliation

ABC master advertised `c201a6b551185f38e5adbcd57f96c7c66af15004` on November 26 at evaluation. Commit time is 16:49 UTC, tree `77b2fc9cf9b0569580ec67ffa81dedf00109e742`. It updates Tor response-code constants and documentation. GitHub comparison reports 391 commits ahead, zero behind the recorded shared base `1fb7db17c176cdea8a2c60d887891589382ee4e3`. These are source observations. Candidate builds and behavioral qualification are pending. [ABC commit](https://github.com/Bitcoin-ABC/bitcoin-abc/commit/c201a6b551185f38e5adbcd57f96c7c66af15004) · [upstream delta](https://github.com/Bitcoin-ABC/bitcoin-abc/compare/1fb7db17c176cdea8a2c60d887891589382ee4e3...c201a6b551185f38e5adbcd57f96c7c66af15004)

The current parent commit `489e7ac109a2cf4dcee08173debf98e451748b81` records shared `578f015b`, Lotus V2 `666033be` and V1 `b78b0cac`. Uncommitted sources.json records `fc31828a`, `9f26f7c0` and `b78b0cac`. The three checked-out source HEADs are `49718bce`, `38cfb7d2` and `f0f5a61a`. Read-only `make -C daemon source-verify` fails on the shared/V2 gitlinks and V1 HEAD. Source-plan reports 422 shared and 175 V2 ordered inputs from the working manifests. Their reviewed_reference_tree fields also differ from the trees addressed by their reviewed_reference_tip commits. Freeze these as distinct inputs in the ledger before choosing a stack. Reconcile the active audit/rewrite work with its owner; a dirty working pin is not a promotion decision.

## Rebase and qualification

1. Use an isolated parent checkout on `integration/abc-c201a6b5` with independent submodule repositories. Keep their configured tier branch names local. Preserve source refs for all three states above and capture uncommitted diffs separately. Begin from an agreed internally consistent baseline, including matched gitlinks and manifests. Use `make -C daemon setup SERIES=all` and `make -C daemon source-plan SERIES=v2 PLAN_ARGS=--commits`. Validate baseline pins, origin URLs, exact trees and ledger completeness. Compare published tips separately where they already differ from local candidates.
2. Produce a row for every old first-parent commit in each tier and every retained divergent commit in stack-ledger.json and the active audit. Record old SHA, tier, subject, intended behavior, disposition, new SHA(s) or exact upstream equivalent, conflict rationale, delta and test evidence. Identify tree-preserving bridge parents separately. Cross-check first-parent inventory, range-diff, patch IDs, and path-level diffs for split/squashed changes. An empty replay needs an explanation.
3. In the isolated checkout run `make -C daemon rebase-upstream SERIES=v2 COMMIT=c201a6b551185f38e5adbcd57f96c7c66af15004`. daemon_sources.py rebases shared `daemon/ecashd` and cascades to `daemon/lotusd`. Keep stock ABC consensus and P2P compatibility in the shared tier. Split out Lotus wire, VM and economics in the V2 tier. At conflicts inspect both original change and upstream replacement, resolve, continue and verify the helper's resulting refs, ancestry and base file. Its sync writes candidate manifests in the isolated checkout. Build all targets per commit, run the new tests at that commit and attach results. Never rebase across the second parents of published bridges.
4. Verify fresh setup reproduces candidate gitlinks and trees. Require tree identity for mechanical changes and independent replay from the frozen base, with explicitly reviewed expected deltas against upstream. Inspect `git diff --submodule=log` and manifest/review digests. The CLI `--verify-replay` flag is compatibility-only. Run full shared and V2 C++ unit/functional and Rust/Chronik suites, interop with stock ABC for shared, Lotus-specific monetary/serialization/signature and chain replay checks, plus the wallet checkpoint and quorum finality tests. Retain full logs, skipped checks and actual build identities. A release label also requires the exact published tag and matching build assets.
5. Keep the V1 base, gitlink, release workflow, tags and assets intact. Compare their pre/post identities. Only after owner approval publish source branches by fast-forward with the helper's tree-preserving ours bridges, verify old remote tips remain ancestors and bridge first-parent trees match, then verify published tips with `make -C daemon source-verify` and publish the parent pin update. Retire the bounded integration checkout after disposition of every change. Any regression keeps the prior wallet profile active.

The November 27 disposable Vase browser run used the retained Darwin daemon
and a fresh regtest volume. Vase signed two 287-byte payments with 287-atom
fees. RPC and Chronik confirmed them at heights 103 and 104, the Explorer API
returned both by transaction ID, and Vase recovered a mined receipt after
reloading. The wallet and explorer sources match `97c4d5568f60`.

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

On November 27, the retained Darwin ARM64 daemon from `0464de78596d` stopped
at startup on SHA-256
`fa5177a32b1b3589300b8dfacc861f27d9a553885a56a3f6a59e2462291792e7`.
It warned about the placeholder genesis and exited 1 because `S_linear`,
`S_quad`, the compute-unit weights and `C_envelope` were unset. That source,
the retained Linux ARM64 build source `cfd7fad8d417`, and the November 27 source
checkout `38cfb7d27341` all use a zero genesis nonce for this profile. The
parent gitlink `666033be0e22` carries an older placeholder genesis.

`lotus-release-artifacts/v2/linux-admission.json` records `ADMISSION_TIMEOUT`
for candidate `d213ff990312`. The later `linux-arm64-restart.mTzJpW` receipt
records a successful private regtest restart from source `cfd7fad8d417` and
tree `2b0869bcf39438b201209d242c2e2091ba0833dd`. Its daemon digest was
`4327adbfa9943a95ab15ad44ac14c99fa97a7c34b7b386b2b7f18f12f6c6e054`.
The before and after receipts are byte-identical and show the same regtest
genesis, all-zero signing ChainID, mined block at height 1, and ready Chronik
index. `release-rehearsal.OcJb6Z` is a separate Darwin ARM64 packaging run.
Its two archives matched byte for byte, and the recorded negative checks
rejected a mismatched block-1 hash and a checkpoint from another volume.

For the next testnet candidate, pin the approved cost shifts, compute-unit
weights and envelope, and make the startup check resolve that explicit cost
schedule. Mine and verify the genesis under the approved testnet profile,
including its signing ChainID and `txpi` address prefix. Run the checkpoint
above on the exact Darwin and Linux binaries before testing a two-host relay.

## Pool restart checkpoint

From `wallets/node-pwa`, run against an exact candidate and a new evidence
directory. The runner starts its own peer-disabled regtest node. One worker
mines a block and a second worker submits a share that does not mine a block.
The runner stops the node through RPC, restarts the same data directory and
has the first worker mine again. It checks the second confirmed coinbase for
the previously unpaid worker's output.

```sh
node test/smoke/pool-restart-proof.mjs /path/to/lotusd /path/to/new-evidence-directory
LOTUS_REQUIRE_DURABLE_POOL=1 node test/smoke/pool-restart-proof.mjs \
  /path/to/lotusd /path/to/another-new-evidence-directory
```

On the Darwin daemon above, the block and coinbase were byte-identical after
restart. The 125-basis-point payout split yielded 62,499,996 atoms of operator
commission and 4,937,499,714 atoms for the first worker. The unpaid second
worker appeared in the pre-restart template for 2,468,749,835 atoms and received
zero atoms in the block mined after restart. The strict run exits unsuccessfully
if the unpaid weight or actual payout is missing or changes. The receipt
records lifetime counters separately because those can reset even if the
reward window is preserved. This rehearsal covers a clean restart. The Linux
release gate also needs an abrupt stop after the pool acknowledges a share
and verification on the mounted testnet data disk with Chronik and Vase.
Qualify stale share rejection separately, including after the daemon issues
new jobs that could reuse the old job ID and nonce prefix.

The prior opt-in browser proof ran at frontend commit `cd4ebab32833`. Parent
commit `97c4d5568f60` rejected the retained daemon's
`lotus-chain-bound-compact-ecdsa-v1` discovery value before opening the
browser. The restart checkpoint uses the pool RPC directly and reuses the
Node PWA's job decoder and CPU proof-of-work verifier.
