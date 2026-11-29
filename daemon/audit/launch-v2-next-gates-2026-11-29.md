# Lotus V2 next launch gates

Both public releases are no-go at this checkpoint. The provisional testnet is available for private integration on the exact pins in the [site and SDK handoff](lotus-net-v2-inputs-2026-11-28.md). The [qualification ledger](launch-v2-qualification-2026-11-28.md) records build provenance, live results and the full functional baseline of 212 passed, 99 failed and 121 skipped.

## Public testnet

1. Keep reducing the functional failure list on the frozen Linux daemon. The private crash recovery run exercises the native funding fixture and the original 40 crash iterations. Its overlay and Linux binaries passed checksum verification. The 108 runner framework checks passed, and the three nodes had reached iteration 5 with successful restarts and UTXO set comparisons in the preceding iterations. The case was still running at this checkpoint. Classify confirmed fixture corrections and daemon regressions before promoting the native-stake patch and freezing a new candidate. [Crash recovery receipt log](../../../lotus-release-artifacts/v2/overnight-20261128.wHBB9SSK/unit-fixture-candidates/dbcrash-live.EWTs2V/receipt/run.log)
2. Keep the release identity provisional pending approval. The generator passed 28 identity vectors for `lotus-v2-public-testnet-1`. It derives genesis `521d3eb412e23caa89167d624df2a69923c98ce5bbb73a3780563c36823e0000` and CAIP-2 `bip122:521d3eb412e23caa89167d624df2a699`. [Profile and replay commands](../../docs/lotus-v2/network-profiles/release-testnet-review/README.md)
3. Select the finality implementation, stake thresholds and mining payout policy. The nine-peer trial finalized height 2,350 through RPC and native Chronik using ordinary Avalanche on the placeholder testnet. Its defaults use 1,000,000 XPI total quorum stake and 10,000 XPI proof dust in the proposed six-decimal denomination, versus 10,000,000 and 100,000 XPI in the Snowstorm proposal. Both record eight peers and a one-permille supply requirement. Each node in the recorded trial had ~1,039,920 XPI across its eight remote proofs. Reusing that funding would be insufficient for the proposed 10,000,000 XPI gate. The pinned trial took 11.340 seconds from mining to observed finality for one unloaded block. [Trial summary](../../../lotus-release-artifacts/v2/native-stake-viability-20261128.65icGA2p/default-stake/quorum-2/summary.json)
4. On the promoted source and selected profile, repeat the two-node WebSocket relay, fresh DNS discovery, persistent restart, genuine quorum under load, reorg recovery, Chronik parity, SDK send/readback, signed-negative identity checks and artifact-only release/rollback rehearsal. Re-run the full suites and paired load measurements with exact binary hashes. Keep Browser Connect disabled until its own gate is satisfied. Public seed operators, DNS and publication require approval.

## Mainnet

The frozen daemon at `5e8fa08fa05f3ad3cff102d56ee1bac08319a7af` builds coinbases and checks rewards through the inherited `50 * COIN` halving function in `src/node/miner.cpp:368` and `src/validation.cpp:3988,6290`. The V2 envelope separately advances a hard-coded monetary profile in `src/primitives/block.cpp:163,585,1671`. Its tail implementation clamps to profile limits in `src/lotus_v2/monetary.cpp:84`. Those executable rules diverge from the adopted P06 starting amounts and its unclamped absolute tail. The Python reference passed 19 monetary tests, 7 ASERT tests and the two-block test. [P06 issuance decision](../../docs/lotus-v2/decisions/issuance-and-time.md)

Before a mainnet candidate, pin the mainnet genesis work and resolve amount-width, resource and payout decisions. Make block assembly, normal validation, peeled-block validation and state commitments use the same authenticated subsidy and deductions. Require reference parity for the genesis and first non-genesis block, boundary and overclaim vectors, alternate-branch rollback, restart, and agreement among mining RPC, validating peers and Chronik. Then qualify a separate mainnet artifact and operational launch. The starting values approved on November 18 are an input to this work.

## Gross issuance under the P06 starting values

Genesis issues zero coins. The 157,286,400,000 XPI reserve is drawn down by mining, with no recipients allocated coins at genesis. Block 1 has 150,000 XPI bootstrap and 378 XPI tail before deductions. At flat genesis work and 120-second blocks, the tail produces 99,406,440 XPI per year and overtakes the bootstrap component of an individual block after about 23.86 years. The cumulative amounts would reach parity around year 1,582 at that same work level. There is no fixed lifetime ratio. These estimates count gross subsidy before burn, underclaims and distribution among recipients.

| Time | Bootstrap XPI | Tail XPI at genesis work | Bootstrap share | Tail share | Tail share at 100× genesis work from block 2 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Block 1 | 150,000 | 378 | 99.749% | 0.251% | 0.251% |
| Year 1 | 34,889,265,848 | 99,406,440 | 99.716% | 0.284% | 2.770% |
| Year 4 | 99,608,229,056 | 397,625,760 | 99.602% | 0.398% | 3.839% |
| Year 10 | 144,478,086,732 | 994,064,400 | 99.317% | 0.683% | 6.437% |
| Year 100 | 157,286,399,997 | 9,940,644,000 | 94.056% | 5.944% | 38.726% |

Computed with `RECOMMENDED` and `bootstrap_by_year` in the [reference calibration](../../tools/lotus-v2-reference/lotus_v2_reference/calibration.py). Tail uses integer square root of the ratio of authenticated parent work to genesis work, scaled by the squared genesis tail before taking the square root. Displayed amounts are rounded to the nearest XPI.
