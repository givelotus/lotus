# Private ecosystem qualification

The release integration snapshot is `e3dcaa310b543f1d8ab0d262c7596c545fc32aae`
(tree `ac05a4c3dd539f3c563b6f1da7dc9da72d4fd0d9`). The admitted preview
profile is `lotus-v2-regtest-0464de78` at daemon commit
`0464de78596d78db30c769b09f7241ad15a99eb5` and source tree
`a304ef76fb0082c41de5e3339a88879aa14f823e`. The macOS arm64 daemon SHA-256
is `fa5177a32b1b3589300b8dfacc861f27d9a553885a56a3f6a59e2462291792e7`.
The paired CLI SHA-256 is
`54ac91edeb296b3e5ab50f8c3cba2cbb267c0e6244d3cf2b05b6fe83424e0523`.
The local executable hashes matched before runtime tests. All runtime
listeners used for this run belonged to the test and bound to loopback.

## Fresh checks

| Area | Result |
| --- | --- |
| Explorer | TypeScript build and 29 tests passed in a clean source export. A fresh, peer-disabled node mined block 1 at RPC hash `75320268a21fce0b7dad9fd9772aa3bbdb29569b7ee15885c5708a0776b140f9`. The correctly pinned Explorer returned 200 for readiness and for block height 1, and its block ID matched the reverse of the RPC hash. A second proxy pinned to the wrong checkpoint returned 503 for both routes. The correct proxy went unready while the daemon was stopped and recovered after the same data directory reopened. The wrong proxy still rejected the checkpoint. |
| Vase Web and Nakamoto | 27 tests passed in the export. They verified generated SDK profile identity, two cross-SDK signing and serialization vectors, Browser Connect diagnostic-only behavior, refusal of wrong profile/checkpoint/anchor, and fresh RPC cookie use after daemon restart. |
| Dart | 134 V2 tests passed after offline dependency resolution from SDK code exported at the release integration snapshot. |
| Native Vase | One live Flutter end-to-end test passed from an isolated export of exact candidate `bd31620d56553496a5b555da65eb9eab4ba2d21a` on the paired daemon. It mined 101 regtest blocks, sent two 1 XPI payments including a pending-change spend, and confirmed both in node RPC and Chronik. Each payment was 287 bytes with a 287,000 atom fee under this development policy. The transaction IDs are in `native-live.log`. |
| Rust | Re-executed the retained exact qualification binaries without compiling a second copy. All 88 tests passed, including five V2 generated profile and signing checks. Their digests are recorded with the replay. The retained qualification source is `19fd18dbad5e07b4133e5a7e07a821ba1ad20a34`, Rust subtree `e8232ee6ff5ed107bfef39ad5c22dc87ca6b2a22`. |
| Generated bindings | `python3 sdk/tools/generate_profile_bindings.py --check --frank ../frank-lotus-release-review` passed against the integration snapshot and Frank `d71fced75822a449a33c6c26b41b27082d6f37ef` (Nakamoto package tree `aadc9fecdfb9413c1b9951201a53bd072b322e18`). SDK and private app archives matched their retained SHA-256 manifests. |
| Website publication rehearsal | Generated the static site from the latest integration snapshot with both public-build and review switches set. The first export lacked a referenced message-signing fixture. A clean retry with the tracked fixtures passed. On a new loopback listener, the candidate served ten public routes, including Research and Legacy. Both private review asset endpoints returned 404. Rendered public HTML omitted the loopback app URLs and the private registry and extension links. Switching back to the retained preceding rehearsal restored all seven checked HTTP responses byte for byte. Two normalized packages from the same 85-file build matched at SHA-256 `ccb303089e6fc9f68a4f1d66d27a3bb71e76af417f839b309ce02393f3fba4a0`. |

Raw logs, fresh explorer receipts, static rehearsal receipt and site archives
are in [the private scratch directory](../../../lotus-snowstorm-wt/scratch/launch-ecosystem.hDOIUj).
The fresh live tests used an owned macOS volume. Linux runtime qualification
belongs to the daemon lane.

## Retained evidence and remaining qualification

- The admitted private app checkpoint `05ae7167c116e1070d9f20c9b65ec77f8a0a61c8`
  records mined Vase Web payments, read-only explorer admission and reopen of
  the pinned regtest at height 207. The install check at
  `184d7ea1fe8b3d8ff264e1fc6eaa9881c84b9963` records Chromium installation,
  offline launch and shell update with same-origin storage retained.
  The explorer and Vase Web source paths are unchanged from that check
  to the integration snapshot. This pass did not rerun those browser journeys.
  [Private app receipts](../../../lotus-release-artifacts/private-apps/qualification.json) ·
  [Installed PWA result](../../../lotus-release-artifacts/private-apps/evidence/upgrade-final.json)
- Native Vase at `bd31620d56553496a5b555da65eb9eab4ba2d21a`
  (tree `3c263c3592a2a17e76b5a3f3e8271ca52e1fe3fc`) has 14 retained
  Flutter wallet/Chronik tests and a regtest-only network selector. The
  earlier live native wallet baseline `5505d10bea0a448fae3e5d7bea1fa28ee8661d3f`
  also has two payments mined and matched at RPC and Chronik. This run
  proves the latest native wallet flow under the host Flutter tester.
  Release platform packages and physical device checks remain open. [SDK and native Vase evidence](../../../lotus-release-artifacts/sdk/REVIEW.txt)
- Frank's generated Nakamoto profile agrees with the shared registry.
  Rapture's private app/plugin runtime remains unqualified. The retained
  launcher reported exit 75 and the integration witness displayed
  `runtimeQualified: false`. Finish the pinned Rapture application and
  supported plugin suite after daemon and build admission.
  [Release review product evidence](../../web/lotus-net/review/product-evidence.md)
- Website publication requires owner approval of the exact site archive,
  current production target and rollback checkpoint. A local rehearsal
  does not change the current production deployment. V2 external exposure
  remains separate from site promotion. Browser Connect grants no signing
  authority. Keep it gated while the separate signing criteria are open.
