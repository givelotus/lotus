# Launch source and fixup ledger

This records the November 26 Pacific private review. It binds observations to exact source trees. The clean parent checkout at `e3dcaa310b` is the coordination baseline. The source pins below each represent a different qualification context.

## Parent and source identity

| Tier | Clean review gitlink and manifest pin | Canonical working manifest pin | Canonical submodule HEAD |
| --- | --- | --- | --- |
| Shared | `578f015bdf8412fd1338bff26faa9f7d1b1f5cf0`, tree `36fe0013dbcb663463d3690bc083e4611ce776c4` | `fc31828a1580ef4b0f9ef0523d624adf6a205356`, tree `cc30e86b5b8a63945b6cc444587b2d20b2988352` | `49718bcea62c1534398418a28edfbf4f1f77f61c`, tree `f448780ab5281b57dab896214c1afae9dce5c38b` |
| V2 | `666033be0e222e84e845ec129e22f1597f7d3b75`, tree `05d8896c34c604b761a82ebfbbfe7f7fcf97afe3` | `9f26f7c0e16522e5642a80b153da341c20e764ba`, tree `1d023a9d7c5b671c67ac24b31a0f004a2a5ffcda` | Folded6 `38cfb7d27341ca8b2b9e6d432023095db4b565d0`, tree `4ef5face7ed594a3b721209357c82eee2a0423f8` |
| V1 | `b78b0cac568f022b253f9b6502aef5bba7cca0e2`, tree `2f67d96795f6c3e6236fbb189838bc28e420a97e` | Same as clean review | `f0f5a61a3ceb3687848a899881990d5e4579105e`, tree `60d146d3af11fc1c545886d27f46c1c3810637e2` |

The committed canonical parent gitlinks equal the clean review's gitlinks. The read-only published source check passed all six series in the clean review. The in-progress canonical manifests and checkout refs are separate inputs. ABC base `1fb7db17c176cdea8a2c60d887891589382ee4e3` is an ancestor of the locally fetched review target `c201a6b551185f38e5adbcd57f96c7c66af15004` with 391 intervening commits and zero divergence on the base side. Preserve the three states in the audit before selecting a restack.

## Fold gates and coverage

| Run | Exact source and observed result | Receipt |
| --- | --- | --- |
| Folded6 | `38cfb7d273`, tree `4ef5face7ed5`. 630 recorded checkpoints. Zero reported build failures, 22 explicit test or pin issues, 20 availability notices. | `scratch/smt/gatelog6/summary.txt` SHA-256 `6ee17f00421d49fd53d10e0d8ac8052596dfebd94405ba5ce0d5814b3ea72c1f`. Independent snapshot under `scratch/smt/fold6-complete.TbeVsnMQ`. |
| Folded7 | `f727cd202ad620de85f734bc028def7b9fb40c26`, tree `658115442e42c2fbe18e4088277968683fa3c85f`. 630 recorded checkpoints, 457 inherited and 173 newly scheduled. The supervisor exited 0. All scheduled builds passed. The prior audit recorded 22 checkpoints with test or snapshot issues and six availability notices. | `scratch/smt/gatelog7/{summary.txt,supervisor.log,scheduled.txt,reused.txt}`. Summary SHA-256 `96b45089723db608b2a5c340ae8ee88b56ae6fbbfae964b54ab50c676e70ca2e`. |

Here `scratch/` is under `~/repos/lotus-snowstorm-wt`. Folded7 versus folded6 changes five files in the native output-type presentation path. It classifies native, token and burn outputs in transaction JSON, REST and block RPC, and adds C++ coverage. The build records end on the expected tree IDs.

The older summary parser labeled three failed functional tables as green. The detailed disposition at `scratch/smt/folded7-disposition.Sd6kFks7/{README.md,functional-ledger.tsv}` tracks 67 historical red instances, of which 47 have later original folded7 passes. Follow the remaining 20 residual or conditional instances against their named trees. The reviewed private replay was `5af9a75adc014c9d508ff43c7946eb660f6dc74d`, tree `4e99fd3cda92516a8e3d395514aceb648e4a9c02`. A later pass establishes coverage only for that exact later tree. Preserve the historical failures and distinguish the rewritten-prefix obligations from the candidate-tip suite.

## Lotus V2 portability

The source branch `scratch/smt/folded7-json-portability` at `cfd7fad8d4` adds these four fixups over folded7. I matched each exact fixup subject to a unique first-parent introduction and inspected the changed files. The existing foundation replay and the later audit replay already carry the effective fixes, verified from their first-parent subjects and file contents. Use their placement maps to avoid applying the fixes twice.

| Fixup | Folded7 owning commit | Effective change | Owner in existing foundation / audit-amount |
| --- | --- | --- | --- |
| `6bd514997dffcb45019e362482065d8df50b2f8b` | `27afdf4e623d7e42f3039a6cb852e31e14bbe66a` | Keep the two-file Chronik JSON change together. Complete the recursive member type after defining `JsonNode` and use aggregate insertion in the parser. | `449c2d5c36` / `0045b0445b` |
| `a97e3ea7ad7d8603d07d0fb2fe05a12a5912ea72` | `ccde8691ff5f39017bf0df38c467a805d67095f0` | Add the standard string-view include to `src/lotus_v2/tagged_hash.cpp`. | `bf8362e920` / `fcd836bb25` |
| `aafdc3823c797d941a498dfa04c85912eae34b96` | `bd1becb3f1a5685038514ba6811f5eeec0621828` | Add the memory-copy include at both affected translation units, `commitment.cpp` and `sparse_state.cpp`. Historical owner title names the Merklix overlay. These exact hunks are in Lotus-specific files. Recheck tier placement before carrying them to ABC. | `34025eb595` / `34025eb595` |
| `cfd7fad8d4173ea80b5260e8711e61bd30459e20` | `2e4b8b2524e0e85a23f5537a5bc6160eb95228f5` | Add the standard function declaration to `src/lotus_v2/signing.h`. | `ce20cbc637` / `b2a433a1d8` |

Historical application receipts and tree IDs are in `scratch/smt/folded7-linux-placements.c30axqGi/{targets.tsv,checked-trees.tsv}`. The existing foundation is `058cdb9e38` and its placement ledger is `scratch/smt/production-v2-replay.O6firfJl/placements.tsv`. For a restack, verify each include or JSON hunk at the new owner, compile that boundary with the Linux toolchain, and rerun the corresponding native Chronik, hash, state and signing suites.

The portable-wallet build candidate `d213ff990312acf30d9ed3a36b4845f2c23fa418`, tree `ae3078219db6d8990ff34d0dea25cb396cb8fe00`, descends from `0464de78596d`. Its commits `1eff6d35d2` and `d213ff9903` supply the same four header additions, across the three header fixup rows above. The JSON change is absent from that bundle. Keep its build and restart qualification bound to the wallet source and exact executable hashes. See [private V2 qualification](../releases/v2-private/README.md).

## Shared relay test teardown

All three fixes are test-only changes in `src/test/v2_protocol_handler_tests.cpp`. Each ensures the connection manager clears its test nodes before the peer manager leaves scope, including on exceptions. I inspected the effective hunks and checked the named owners in both shared histories. All three guards appear on the retained fixup tip, and the checked versions of the file at `578f015bdf`, `fc31828a15` and `49718bcea6` lack them. The source ref is `daemon/ecashd:scratch/ws2-pre/ecashd-teardown-fixups` (also `ecashd-teardown-fixups`). The matching V2-repo ref is a retention copy.

| Fixup | Owner at `49718bcea6` | Corresponding owner subject at clean shared pin | Test boundary |
| --- | --- | --- | --- |
| `60ef481f69f1a82bf8fef2c18d1db7fec4254c51` | `ef696d6f0c3671e961487ff16cc7f068604dda4a` | `349370e150e2feecaf6d2654f41599e82ffc6d5f` | `relay_epoch_responses_use_authoritative_requests` |
| `644f1691733d200a7bce41bff4b6c19f61214f95` | `c21a05b386827a9b4c9d1064e1d50337a491c1dd` | `ef73bfaa1463047db9c2bacd7356804d92f90325` | `short_id_announcements_outlive_the_body_in_flight` |
| `159dcfd9531ec292cf7acc7b76ebcc8dfe17f0b7` | `7fad8c37897fb8fe759112252f04fb7448966e01` | `f2617f432243e72d97e2496db3be0fbfe674aff2` | `rejected_transaction_checks_do_not_need_the_chain_lock` |

Fold into the effective owner in the unpublished shared restack or add a follow-up if that owner must remain intact. Revalidate test teardown and the corresponding P2P functional checks. Keep each fix with its own fixture so historical builds never depend on a later test helper.

### Private shared autosquash result

The historical shared test-only fold is complete in the independent clone
`~/repos/lotus-snowstorm-wt/scratch/launch-shared-teardown.5QnX5Zmf/ecashd`.
The original tip `159dcfd9531ec292cf7acc7b76ebcc8dfe17f0b7` is retained on
`retain/before-teardown-autosquash`. The repository's `rebase_stack` helper
folded the three fixups from the untouched parent
`e1d727c33e0583e30311c6306cb8207569f3c8d4`. The resulting clean ref
`review/shared-teardown-autosquash` points to
`cf5197ccd2e3279bb4f3736e28dd28ca5c0e78cb`. Both tips have the exact tree
`17ebeec9f0f6595d2ef499aba411086b4bdfe1bc`.

| Fixup | Rewritten owner with the retained guard |
| --- | --- |
| `60ef481f69` | `d68ad575871e983025cc72f42ef7d588dd9394bb` |
| `644f169173` | `2bc4cd59cea200db346bdec123217fe617d09e67` |
| `159dcfd953` | `ab0dfd1edf3120f3c3b4579c40aac6ffae80a243` |

Range-diff paired 170 unchanged patches and the three intended owner
changes, with exactly the three standalone fixups removed. The three
guards are attributed to those rewritten owners in the final file. Use the
placement mapping when applying the fixes to the new ABC stack. The
qualification receipt stays bound to this historical input tree. The
isolated ABC rebase checkout and canonical refs were preserved. No runtime
tests were run in this lane.

The adjacent evidence directory retains `verified-teardown.json`,
`teardown.range-diff.txt`, and `teardown-autosquash.bundle`. Git verified the
bundle and its two refs. It requires the exact untouched parent above.
Bundle SHA-256 is
`63299a80e3c50f1473474d2992e7d71e5da9c6e130ef3e4447836580bf8bacad`.
The independent clone also holds both refs and the prerequisite.

## Retained follow-ons

- **V2 production replay.** The existing foundation, `scratch/production-v2/audit-window` at `b694c768e4`, and `scratch/production-v2/audit-amount` at `5af9a75adc` already carry the folded portability and audit work. The fee-window source `b930acd95f` and its distinct validation receipts remain available. The replay's placement files and historical runner dispositions are inputs to the new ledger. Establish the exact new tip test results before adopting these changes.
- **Snowstorm.** Compare the shared mempool seam `720367a5aa`, host `6fefddbe16`, host seam `879423ee17`, and separately retained benchmark `4350bf7064`. The later sealed review reaches row 814, with review head `dc7f27714bba05f84becbb34274e5d6579d990a9` and tree `685c5518a7a3565b3566f093e724d3cf2f87a6fa`. Its authored/review bundle needs row 791 at `67d1319455ebbcfaeb3c1825e82f11a9edd5157c`. See `scratch/smt/history-v536-v540-restack.xJ6RGGkV`. Preserve the mapper and functional gaps at the recorded historical boundaries. The Linux arm64 qualification for fee descendant `15f6172f28f80e306e963b25068970e8695bf625`, tree `9c3321b708b9264967b36832b89a866400ad3efb`, has separate retained binaries and fee receipts under `scratch/smt/linux-15f6172f-functional.YJcQUeu8`. Recover these objects via their sealed source archives or bundles when needed. The exact fee descendant and earlier `fcfbb08e00` were unavailable in canonical `daemon/lotusd` during this inventory. Keep Snowstorm in its own development lane until the owner selects the shipping profile and review suffix. Verify ordinary and indexed admission, fork-induced fee changes, overlay template selection, and quorum finality on the selected combination before measuring it.
- **Treasury.** Retain `scratch/ws3/treasury` at `75801e5c11` and `treasury/proof-vote` at `3ae9414a2c`. The proof-vote suffix has distinct proof payload, vote weighting, polling, announcement removal, and test commits. Audit each with its exact earlier owner and compare overlapping treasury branches before selecting any behavior. Bring a shipping treasury policy decision to the owner.
- **V1 and public PRs.** The exact V1 candidate remains independent. Preserve the source pin, release baseline and observed activation evidence until the PR review resolves #321–323 against that candidate. Frank #2121 has its own application and approval lane. Keep source/policy dispositions in the release record when those reviews finish.
- **Published history.** Keep the current published tips reachable. Use the repository's private rebase and autosquash procedures on isolated candidate refs, then preserved-ancestry bridges only after the relevant approval. This inventory ran read-only source checks and inspected Git objects and retained receipts. It performed no builds or ref changes.
