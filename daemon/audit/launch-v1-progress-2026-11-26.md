# Lotus V1 independent qualification

The exact private release candidate is 12.7.2 at
`f0f5a61a3ceb3687848a899881990d5e4579105e`, tree
`60d146d3af11fc1c545886d27f46c1c3810637e2`. The separate parent workflow
candidate is `89ebf3263b9cf86309227e119cb25e6a2f545b88`. The clean integrated
release review still records published V1 at `b78b0cac568f022b253f9b6502aef5bba7cca0e2`.
Treat the 12.7.2 qualification as evidence about the private candidate.

## Pull request disposition

| Request | Head inspected | Disposition |
| --- | --- | --- |
| [#321](https://github.com/givelotus/lotusd/pull/321) | `90982ffc8698536b8af696d42905933e7acf04b2` | Its entire 12.7.1 head is an ancestor of the 12.7.2 candidate. The candidate inherits the staged replay-protection schedule and the 2nd Kings changes. |
| [#322](https://github.com/givelotus/lotusd/pull/322) | `91c6036ecc9756bc9a3d241f83b9402c56911986` | The implementation and test cleanup have identical stable patch IDs to `3f34873245` and `4012e337db` in 12.7.2. Keep the candidate's 12.7.2 notes, which correctly describe when the change shipped. |
| [#323](https://github.com/givelotus/lotusd/pull/323) | `5a07a734bdfd7e9d16aa7501361724fd4b45f502` | This independently changes V1 consensus. It changes the signature domain at 2nd Kings to `0x4c4f54` and leaves 1st Chronicles without that activation rule. Current 12.7.2 accepts ordinary signatures through 2nd Kings and expires at 1st Chronicles. A node following one policy can reject post-2nd-Kings spends signed for the other. No policy change was adopted. |

**Owner decision.** Keep the 12.7.2 staged schedule and plan the next
maintenance release before 1st Chronicles, or adopt #323's signing
domain at 2nd Kings in a separately qualified release. Retain 12.7.2's
existing schedule until that choice is explicit. If #323 is selected,
rebuild and test consensus and wallet compatibility around the earlier
activation. For the current candidate, mainnet 2nd Kings uses median
time past `1797886200` (December 21, 2026 at 20:50 UTC). Testnet is
November 30 at 20:50 UTC. Mainnet 1st Chronicles uses `1813587000`
(June 21, 2027 at 14:10 UTC) and testnet is May 31 at 14:10 UTC.

## Independently repeated checks

- Verified all four recorded private distribution members and the portable
  arm64 archive against SHA-256 manifests. Re-extracted the portable archive
  into new scratch and verified both executables with strict code signing.
  The portable archive SHA-256 is
  `362a339d5616b7b64d5287a27001931e7b1f6ab23036a0fd6fb421a1612b8f4d`.
  The bundled daemon SHA-256 is
  `4474ffbd3e1c166ea4f1ef953e84ff2ebf1690437922928d6ad8653e4bef857d`.
- Regenerated the source archive directly from the candidate object and
  reproduced `a4be023d92f5a93a0caa548335e31cff6256443804321753cdcd865da32d2a49`.
  The candidate workflow's `release-daemon.yml` and
  `guix-lotusv1.yml` both passed `actionlint`. In its exact workflow export,
  all 28 release preparation, network release and feature selection tests
  passed.
- The retained exact V1 unit binary passed 14 selected cases and all 128
  assertions in `activation_tests,coinbase_height_tests,minerfund_schedule_tests`.
  The other 748 cases were outside the filter.
- A fresh isolated wallet run from the extracted portable binary confirmed
  one 1 XPI payment before 2nd Kings (MTP `1797879019`) and one after
  (MTP `1797889801`). At MTP `1813590601` after 1st Chronicles the
  ordinary wallet call returned a transaction ID, mempool validation
  rejected its signature, and the recipient received zero. This reproduces
  the expected version-expiry behavior. No network peers were enabled.

Fresh logs are in the scratch directory
`~/repos/lotus-snowstorm-wt/scratch/v1-owner-qualification.7xNBQzfl`.
The independent wallet receipt SHA-256 is
`1672a4668854899db64552776a38be7f192b2d25f7b4abe97ef737f621fec8e4`.
Original artifacts and wider test results are indexed in the
[V1 private qualification record](v1-12.7.2-private-qualification.md).

## Open work

- The earlier functional sweep counted 122 passes, 174 failures and 17
  skips. Existing 12.7.1 comparison accounts for all 174 variants as
  165 same-location and same-signature failures, three matching exceptions
  without mapped locations, five changed exceptions at matching locations,
  and one separately compared genesis fixture. The earliest remaining
  errors include stale framework imports and an obsolete replay test
  fixture. Advance those tests past the first failure before classifying
  the assertions behind it as covered. The prior exact NNG rerun passed.
- The private AMD64 toolchain image
  `sha256:c3ac767a0f10296e92c9b7bb9b54d9436821b69eabc698fb2c1b7f3e93da4aed`
  is available locally and its mounted source identifies the exact candidate
  commit and tree. The prepared Linux and Guix runners require 12 GiB
  available. The machine sampled 8–11 GiB during this check, so this lane
  did not start a compiler during the first pass. When memory returned
  to 17 GiB, the locked private AMD64 build entered CMake configuration
  using that source. It uses Docker networking disabled, two CPUs, and
  a 6 GiB container limit. Outputs are under
  `v1-private-release.FFue44bp/linux-native-output/`. CMake cleared
  configuration and began compiling C++ and the offline Rust Chronik
  dependencies. The existing queue at
  `~/repos/lotus-release-artifacts/v1/queue/` records process and terminal
  status and admits both Guix replicas sequentially under the same lock.
  Linux packaging and both independent Guix replicas remain open.
- The private checks exercised source preparation and existing binary
  packaging. Actual GitHub Actions execution and public source/tag
  promotion were outside this run. Keep V1's release decision independent
  of V2 and ask the owner before any public action.
