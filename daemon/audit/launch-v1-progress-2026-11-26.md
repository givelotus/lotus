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

The owner selected Maff's fork. The 12.7.2 build stays in progress as the
unchanged comparison baseline. A Give Lotus release that ports the
selected rules would need separate qualification and an approved exact
source pin. For the current baseline, mainnet 2nd Kings uses median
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

## Selected fork and exact published comparison

| Candidate | Provenance | Before December boundary | From December boundary | From June boundary |
| --- | --- | --- | --- | --- |
| Maff, LotusiaStewardship v12.1.0 | Release tag `de32c4e3c45afbc0055694a55438995b4d114fa0`, tree `97fc7efc56bc98f8732d14ca2c3f836c0d9a09d6` | `0` | `0x4c4f54` | `0x4c4f54` continues |
| Alex, LotusDevOrg v12.5.9 | Distribution tag `af06a9aef3fd9888ace3a6b807f07efb5bc90e93`. Its release notes say consensus is unchanged from 12.5.8. | `0` | `0` or `0x4c4f54` | `0`, `0x4c4f54` or `0xffdead` |
| Give Lotus 12.7.2 baseline | Private exact source above | `0` | `0` | `0xffdead`; ordinary wallet signatures in the test were rejected |

The columns show the signature domains accepted by the respective
consensus policies. December uses mainnet tip MTP `1797886200`, named
2nd Kings by Maff and Napoleon by Alex. June uses MTP `1813587000`.
Maff's published source enables the replay-protection flag at 2nd Kings,
uses the dedicated domain in the signature hash, and selects it for
ordinary wallet signing. The exact tagged `src/` search found no
AuxPoW, merge-mining, or Napoleon source matches. PR #323's port has
head `5a07a734bdfd7e9d16aa7501361724fd4b45f502` and tree
`51e09899c174fffe85cbc30a925223d4534b6d04`. The release tag is the selected
binary qualification target. [Maff release](https://github.com/LotusiaStewardship/lotusd/releases/tag/v12.1.0) · [Tagged Maff validation](https://github.com/LotusiaStewardship/lotusd/blob/v12.1.0/src/validation.cpp) · [Port PR](https://github.com/givelotus/lotusd/pull/323)

Alex's operator documentation describes activation of merge-mined parent
chains, different miner payments, and the expanded signature-domain set.
Its distribution tag contains the README and release tooling. The
presumed implementation repository returned HTTP 404 during this check.
The exact release's Linux x86_64 archive SHA-256 is
`ad0dbda2833f36a99c21a14e11983abcbfc122706319a6ae7ba08b49c66b6309`.
The OCI index `7cad05a93499bf5cfe90e20f85f10dfba7a2e1d82118fc387996a8ad73321032`
has a runnable Linux AMD64 manifest
`22e054d627bb65213e146da20e7054a0332932c7246e56564aa3c388744d1263`
and an attestation manifest. The Arm64 macOS desktop ZIP matched its
published checksum and contains the desktop app executable without a
standalone daemon or CLI. The official AMD64 daemon and CLI archives also
matched their published SHA-256 checksums, `80328b2c…` and `dc8b15e9…`.
An isolated one-node startup passed at the 11 GiB host-memory sample with
one CPU, a 768 MiB cap, and Docker networking disabled. Both executables
reported `v12.5.9-ci.17`. The regtest RPC advertised only the zero
signature domain at genesis, exposed the documented December and June
activation values, and displayed a pre-release test-build warning. The
daemon help exposed AuxPoW options. Startup receipt SHA-256 is
`f0052412df468cec8320d8d74bf1a56604b7568d6721f3f69df422e2cd332067`.
A second zero-peer regtest mined 66 fresh local blocks and queried
`accepted_fork_values` and `sign_fork_value` before, exactly at, and
after both boundaries. It confirmed the Alex column. The node's
default signing domain also switched from zero to `0x4c4f54` at
MTP `1797886200` and remained there after MTP `1813587000`. Metadata
receipt SHA-256 is
`385a9c34bb6b1ec4ba737d6df4d41562d011ac1c338b5aee569db4214180e803`.
No cross-fork raw transactions were exercised.
[Alex release](https://github.com/LotusDevOrg/lotusd-releases/releases/tag/v12.5.9) · [Napoleon rules](https://lotusia.network/docs/napoleon/) · [Alex replay policy](https://lotusia.network/docs/replay-protection/)

**Replay implication.** From the December boundary, the documented domains
overlap on `0x4c4f54`. It is also the default signing domain on both
releases. A payment using it may be valid on both chains when its inputs
exist on both and the transaction meets both chains' rules. After
activation, a payment using the zero domain remains valid under Alex's
signature policy and is refused by Maff's. Different block rules do not
separate the signature domains. Operator intentions, deployment timing
and coordination are unknown.

**Maff asset smoke.** The official AArch64 Linux archive matched
SHA-256 `8ecb4944caf14e59734a3170ff19a1b6d402978067ba6183df66a0af1c100f52`.
The extracted daemon digest is
`fe8f53fa46f4f0ce93f0aa325a3d62de59b24cb6c5bee9d14a33801915ac0813`.
Both executables reported `v12.1.0-de32c4e`. In a fresh Linux Arm64
container with no networking, ordinary 1 XPI payments were admitted and
confirmed before and after 2nd Kings and after 1st Chronicles at MTP
`1797879019`, `1797889801`, and `1813590601`. The read-only container
used a dedicated writable test datadir, a single CPU and 384 MiB RAM.
Minimal Bookworm lacked `libatomic.so.1`. The retry used a locally
available Bookworm image with that library. The evidence directory is
`~/repos/lotus-snowstorm-wt/scratch/v1-lotusia-12.1.0.zkwehnSU/`.
The passing receipt SHA-256 is
`cf4f28ddcb5e7d5e0965c8fa5da42794a130f7bbd0b91aaa779e28fc140f6f36`.
The exact tagged tree has no Chronik source or build matches, and this
published daemon's help has no Chronik options. The smoke qualifies the
node and wallet. Integrated Chronik requires a separately pinned downstream
build and its own qualification.

A future downstream maintenance release should select its exact V1 source
after reviewing parity with the chosen tag. Scratch-only `git merge-tree`
found common ancestor `90982ffc8698536b8af696d42905933e7acf04b2` for the
private 12.7.2 baseline and PR #323, and synthesized the conflict-free tree
`40ab87314a86ae821aeef9f38999eafa7ef6ddb7`. The rehearsal wrote no commit,
changed no source ref, and built no binary. Rebuild the selected candidate,
test ordinary and
offline signing around the December boundary, verify miner and node
interop on the selected chain, and prepare release notes that distinguish
block incompatibility from payment replay. Preserve 12.7.2 artifacts as
baseline evidence. Priority for its queued Guix builds can be decided at
the end of the active baseline compile.

## Inherited functional fixture repair

Private test-only branch `review/v1-lotus-functional-fixtures` at
`3ff866332d2432d119936d7b2d422eefdc64144f` is based on the exact
`f0f5a61a3c` daemon pin. The runtime used the already-built exact macOS
daemon. Neither test required daemon source changes.

- `b131d97150bfb8f7f046424fe989511cb1b967bd` fixes the replay fixture
  to spend the payout and use its actual value. Every original replay,
  activation, mempool and block assertion passed.
  `check.Sk6NqvNm/functional.log` SHA-256
  `b2d8ab31f4eb3c480e701dedd94e49feffe46a2925ae58a62c3cd2d5977a35c4`.
- `3ff866332d` fixes the full-block fixture's payout output, half-fee
  burn arithmetic and final serialized size commitment. Its synthetic
  scripts explicitly use the existing isolated nonstandard setting.
  The 1 MB probe passed, then the original test accepted every 1–16 MB
  block through height 116. Its 100 MB phase exceeded the process-group
  memory guard at 3.1 GiB. The maximum and oversized-block assertions
  remain open. See `check.u0VSWhQ7/functional.log` and
  `check.rnqGkYIC/functional.log`.
- The historical residual comparison tracks all 174 original failures.
  This work advances two fixture paths. Other later assertions remain open.

All fixtures and logs are under
`~/repos/lotus-snowstorm-wt/scratch/launch-v1-replay-fixture.n1M14aUp`.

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
  On November 27 the run emitted all 329 object files for bundled
  RocksDB, completed the release Chronik Rust build and linked the
  AMD64 daemon and CLI. A fresh zero-peer mainnet genesis preflight
  passed `verifychain 4 0`; Chronik and RPC agreed on the 160-byte
  genesis header, transaction ID and raw bytes. Receipt SHA-256
  `af18e129a651b443f8170bab81451d49d0329d7162a426b52162ba9902ef0f35`.
  Both binaries identify as `v12.7.2-f0f5a61a3ceb-dirty`. The
  read-only host bind left Git stat data stale. Content status and diff
  were empty, and refreshing a writable copy of the index changed
  `diff-index` from 5,841 paths to zero. Preserve this as baseline
  evidence. A clean version marker requires a separate incremental
  build using a refreshed writable index. The native compile completed
  all 523 steps, including the unit executable. The offline
  `check-crates` stage exited 1 because the fixed 1.93.0 toolchain image
  lacked `cargo-clippy`. This is a harness provisioning failure.
  Packaging did not start. Original build log SHA-256 is
  `8fafd9544f015e3417e5b346410e8566f5152728e36aae041f08765a94e99ae0`.
  The original queue and partial output are preserved. Guix A awaits
  memory admission.
- A separately sealed, unexecuted clean continuation is at
  `~/repos/lotus-snowstorm-wt/scratch/v1-linux-clean-continuation.1Bhm868C/`.
  Its input manifest SHA-256 is
  `40e1cd7f447f18a3882275e6825535bc23c70ea2dba16a1b6b5b4d50825b0e4f`.
  The official x86_64 GNU Rust 1.93.0 Clippy component matches the
  verified release-manifest digest
  `793108977514b15c0f45ade28ae35c58b05370cb0f22e89bd98fdfa61eabf55d`.
  The runner takes the shared lock, clones the retained output, installs
  the pinned component offline, and checks exact source SHA and clean
  binaries with a separate refreshed index before running the suites
  and release-package smoke. Shell syntax and all seal inputs verified.
  Full Linux suites, packaging, and both Guix replicas remain open.
  [Rust distribution manifest](https://static.rust-lang.org/dist/channel-rust-1.93.0.toml).
- The private checks exercised source preparation and existing binary
  packaging. Actual GitHub Actions execution and public source/tag
  promotion were outside this run. Keep V1's release decision independent
  of V2 and ask the owner before any public action.
