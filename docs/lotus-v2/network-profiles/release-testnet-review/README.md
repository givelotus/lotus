# Lotus V2 release-testnet identity review

No owner-approved testnet profile was found in the release execution record, the source ledger or the specification decisions. The [proposed release identity](profiles-v1.json) is a concrete decision request for a fresh public testnet. Its genesis and vectors pass offline checks. The linked daemon candidate still carries the separately identified placeholder.

| Profile | RPC genesis | CAIP-2 | Evidence |
| --- | --- | --- | --- |
| Ordinary wallet regtest | `1974af31d01f0a6fdc73ce1d3cd26074a3581bf5fdb137bcff96739339917afe` | `bip122:1974af31d01f0a6fdc73ce1d3cd26074` | Historical regtest with on-disk restart and wallet evidence. |
| Rebased private regtest | `5297d8c90656af6365bd4c2280f100b13b6fee2e9d909cd29eb509fa3feb7605` | `bip122:5297d8c90656af6365bd4c2280f100b1` | Linux rehearsal and wallet smoke passed at `01ee783e`. Also source-derived at `5e8fa08f`. |
| Proposed October devnet | `b585aa892e1c53863bcb5810074a187fc8dc3b0c12e81e015b4b73a7f88c8e15` | `bip122:b585aa892e1c53863bcb5810074a187f` | Separate reference-only development proposal. |
| Placeholder testnet | `00000000847b57404820e16c3f539f35b56a75b8312d7d0f0bafa3f971563873` | `bip122:00000000847b57404820e16c3f539f35` | Source-derived on current provisional retry `5e8fa08f`. Isolated topology testing can use this identity. |
| Proposed public testnet | `521d3eb412e23caa89167d624df2a69923c98ce5bbb73a3780563c36823e0000` | `bip122:521d3eb412e23caa89167d624df2a699` | Offline complete genesis and vectors. Daemon implementation and owner approval pending. |

All rows keep Browser Connect signing disabled. The online checker admits only the observer paths for the provisional rows in this review. The application's generated [active registry](../v1.json) still controls its intended profiles.

## Decision requested

Approve `lotus-v2-public-testnet-1` as the target identity for implementation and subsequent private qualification, including these exact choices.

- Set the signing ChainID to SHA-256 of ASCII `Lotus V2 public testnet 1`, `cb673694c6030b48577df30d655bff56db7ec5ad25b8df72c1c405d3a592d6d8`. Decode this hex directly in both RPC and Chronik.
- Use C04 digest byte order in RPC and Chronik for this new network. Derive CAIP-2 from the first 32 lowercase hex digits of the actual RPC `getblockhash 0` output. Compare all 32 bytes when verifying endpoints. Historical regtest and the private placeholder use whole-byte reversal between RPC and Chronik. Keep their original CAIP-2 values.
- Use header version 2, native transaction version 7, 2026-11-28 00:00:00 UTC, compact target `0x1e7fffff` and nonce `797`. The generated genesis has one zero-atom burn output, empty initial UTXO state and the initial monetary state in the profile. Its complete C06 frame is 240 bytes with SHA-256 `c75888bc67075ce308eb1d0732b6e63e0691c5bd2889e9575908c41ab9fc43e9`. The Chronik index binding would be `832771f35d9cfd7a0c73314d3194f47096fa35db13dc52eddb7f470a711eabde` using the existing binding derivation.
- Keep RPC network name `test`, `-testnet` and native address HRP `txpi`. Use the new data subdirectory `lotus-v2-public-testnet-1`, wire network magic `d7067fe3` and disk magic `ae2a8dee`. Use WebSocket `/p2p/ws` on TCP 11605, loopback RPC 11604 and loopback Chronik 18331. Commission isolated explicit peers first. DNS seed operators, hostnames, delegation and public service exposure have separate approval.
- Use testnet-specific work `131072` at genesis, 120-second spacing, a two-day ASERT half-life, 100-block coinbase maturity and no special minimum-difficulty exception. Keep the Set A starting atom amounts with the testnet work anchor. Verify resource limits, envelope and cost tables at the shipping source, including the outstanding state-key calibration.
- Keep the proposed quorum thresholds at eight proof-bearing and connected nodes, 10,000,000 XPI minimum stake, 100,000 XPI stake-dust floor and one permille staked supply. Select the exact Snowstorm lineage and commission the operator set separately. Finality and payout claims require a live quorum acceptance run with the selected values.

The nominal active-regtest source has independent limits, denomination and cost stand-ins. A private result on it or on the provisional placeholder cannot qualify the proposed release economics. The proposal uses the agreed framing and empty-state rules. Implementation must reproduce the exact generated genesis, then exercise the schedule and network settings together.

## Checks

Run the generator from the release review root. It searches from nonce zero and tests the round trip, proof of work, genesis domain separation and 28 identity vectors. The generated JSON includes the exact complete block, roots, coinbase IDs, network settings and initial monetary bytes.

```sh
PYTHONPATH=tools/lotus-v2-reference uv run --offline --no-project \
  --with-requirements tools/lotus-v2-reference/requirements.txt \
  python docs/lotus-v2/network-profiles/release-testnet-review/generate.py --check
```

Use the [provisional checker](check.py) after verifying both binary hashes against the build receipt. Bind RPC and Chronik to loopback. On a new volume record genesis, mine or sync a block, enroll its RPC hash, then capture and repeat the check against the same volume after a clean process restart.

```sh
python3 docs/lotus-v2/network-profiles/release-testnet-review/check.py \
  --profile lotus-v2-testnet-placeholder-5e8fa08f \
  --caip2 bip122:00000000847b57404820e16c3f539f35 \
  --rpc-port "$LOTUS_RPC_PORT" --chronik-port "$LOTUS_CHRONIK_PORT" \
  --cookie "$LOTUS_REVIEW_VOLUME/testnet3/.cookie" \
  --checkpoint "$LOTUS_BLOCK_1_RPC" > before.json
```

For the restarted process add `--match-receipt before.json` and write `after.json`. The checked fields include the genesis and signing domain from both APIs, network selector, address HRP, index profile, height, current tip, index readiness and anchors, and the block-1 checkpoint. A fresh volume or different profile must fail the saved checkpoint check. A public-testnet proposal row has no admitted daemon and the checker rejects it before opening a socket.

The source-derived rows first use `4d3103083789dba8a313f793faeb4af2b120f303` and tree `32a01299d1192fd6f7a31ec3e6cbe0bc344bb450`. Comparing every Git tree entry to `0181586ad43c8c903964aaa08640c81150ec41d5`, tree `afc33eb923a15be792b5d311f0d144933e223935`, showed 19 deltas in the fee-rate log and interface repair, seeder changes, build registration and related tests or documentation. Its Linux build stopped on an obsolete `lotus_v2/blocksnap.h` include. The first retry `46f92f16282bbe7010c6a46e34b90010a61299e9`, tree `faa263f756fcec835a4b02eb165ae153799114ed`, removed that include. Its Linux build exposed more compatibility errors.

The second retry `6a05ff0b02eed8d13a7c301d3f92a16e951b8796`, tree `1a0cf85eac8d4c0bc6e04b59a97c85cc38f9250c`, changed six paths for network delivery, snapshot types, clocks and native Protobuf generation. It reached linking and failed on static archive dependencies. Source `01ee783e801606c1ccc08a23e875bffa56b17096`, tree `ff20ca92cf90e7fdb3c6b25f88c8bf94f65c2c51`, added the two missing CMake link dependencies and passed private regtest checks. Its placeholder testnet failed at startup when Chronik tried to resolve missing consensus undo data for the symbolic second genesis transaction.

Current provisional source `5e8fa08fa05f3ad3cff102d56ee1bac08319a7af`, tree `732c127a15f67fc29d845ecf7dbeda92cb85e42c`, keeps the genesis coinbase and filters the symbolic spend out of both Chronik ledgers. The consensus genesis, RPC identity and Chronik binding derivation are unchanged. The approvals and release-eligibility fields stay false through a successful provisional receipt.

The [artifact-rehearsal registry](artifact-rehearsal-registry-v1.json) adapts the exact rebased regtest to the original artifact-only restart script. Use it as `network-profiles/v1.json` inside the isolated rehearsal inputs. Its regtest selector identifies the fixture for that script. Its release-eligibility and signing fields remain false.

## Hosted evidence

The last recorded GCP inventory and running executable verification identified the isolated Vase VM as ARM64 ordinary regtest at source `cfd7fad8d4173ea80b5260e8711e61bd30459e20` with daemon SHA-256 `4327adbfa9943a95ab15ad44ac14c99fa97a7c34b7b386b2b7f18f12f6c6e054`. Its launch configuration has zero peers and loopback-only RPC and Chronik. A new read-only GCP inventory attempt on November 28 failed because the local Cloud SDK credentials require interactive reauthentication. No new cloud identity or online testnet claim follows from this review. [November 27 running-binary inventory](../../../../daemon/audit/launch-execution-2026-11-26.md) · [Recorded VM flags and live responses](../../../../web/lotus-net/hosting/vase-vm/README.md)
