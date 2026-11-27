# Lotus V2 release path

The V2 workflow uses `lotus-v2-MAJOR.MINOR.PATCH` tags. A tag run builds
and uploads artifacts. Manual dispatch with an empty publish tag rehearses
the same build as an artifact-only run. The local rehearsal below is the
private path. A GitHub dispatch requires owner authorization.

Publishing is a separate manual dispatch from the parent repository's
`main` with the exact tag and tag-build run ID. Configure the
`lotus-v2-public-release` environment with an owner as required reviewer,
and set its `LOTUS_V2_APPROVED_TAG` variable to the exact approved tag.
The publishing job checks for that variable, verifies mainline ancestry and
the successful tag run's exact commit and workflow, then verifies the
release record and all hashes from the artifact. This path is independent
of the V1 release workflows.

## Private artifact-only rehearsal

Use the reviewed macOS source, executable and restart record. The tool
compares both executable hashes, the generated identity, the mined height,
and the reviewed byte-for-byte restart receipt before it writes a new
local artifact directory.

```sh
record=daemon/releases/v2-private/macos-review.json
evidence="$HOME/repos/lotus-release-artifacts/v2/mac-restart"
bins="$HOME/repos/lotus/daemon/.build/v2-p2c/src"
git -C daemon/lotusd show 0464de7859:COPYING > "$scratch/COPYING"
python3 daemon/releases/v2/prepare.py rehearse "$record" "$bins" "$scratch/COPYING" \
  "$evidence/before.json" "$evidence/after.json" "$scratch/artifacts"
(cd "$scratch/artifacts" && shasum -a 256 -c SHA256SUMS)
```

Here `scratch` is a new private directory created by the operator. The
rehearsal packages the verified inputs and opens no network listener.

## Inputs for a launch tag

After qualification, review and commit a `release.json` under this
directory with these fields.

| Field | Expected value |
| --- | --- |
| `schema` | `lotus-v2/release/1` |
| `tag`, `network`, `platform` | Exact V2 tag, `public-testnet` or `mainnet`, `linux/amd64` |
| `source`, `shared` | Each object has `commit` and `tree` matching the committed V2 and shared gitlinks and the source ledger |
| `toolchain` | Reviewed `ghcr.io/givelotus/lotus-v2-toolchain@sha256:…` image with build dependencies |
| `profile`, `registry_sha256`, `regtest_profile` | Active launch profile ID, exact generated registry digest, active qualification regtest ID |
| `sha256` | Exact independently qualified hashes keyed by `lotusd` and `lotus-cli` |
| `launch_receipt_sha256` | Hash of `launch-restart.json` in this directory |

The generated launch profile needs an approved active selector and the
corresponding `qualified-public-testnet` or `qualified-mainnet` status.
Pin its source commit and tree, genesis in both orders, signing domain,
RPC network, HRP and Chronik index identity. Keep Browser Connect signing
disabled. The current registry has draft and regtest profiles only.

The launch receipt has schema `lotus-v2/launch-restart/1`, the same
`platform`, `source` and executable `sha256` as the release record, true
`peer_network_disabled` and `persistent_volume` flags, and matching
`before` and `after` snapshots. Capture the identity fields reported by
the network verification tooling, including ready Chronik, tip hash,
height and signing disabled. Generate the receipt against the exact public
profile through the peer-disabled same-volume restart. Review the actual
node and test logs before approving the receipt.

The workflow verifies both pins, builds using the immutable compiler
image, checks both binary hashes and runs the standard mined-block
persistent-volume regtest smoke before packaging. It publishes the exact
launch profile, launch and regtest receipts, build record, archive and
checksums. The launch records are pending a qualified launch profile and
the exact amd64 release executables.
