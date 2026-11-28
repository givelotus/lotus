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

For the historical macOS checkpoint, use the reviewed source, executables and restart record. The tool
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

For a private rehearsal of the Linux bundle, use a reviewed
`lotus-v2/private-linux-build/2` record, the exact Linux executables,
the matched regtest receipts and `--seeder-help /path/to/seeder-help.txt`.
Keep the build record fields used by the macOS rehearsal and include all
three executable hashes. Generate the help receipt with the offline
`build-linux.sh` using the measured `lotus-seeder` SHA-256. This rehearsal
adds `lotus-seeder` to the archive and writes a standalone copy with the
same digest. It leaves the historical two-binary archive format intact.

## Inputs for a launch tag

After qualification, review and commit a `release.json` under this
directory with these fields.

| Field | Expected value |
| --- | --- |
| `schema` | `lotus-v2/release/2` |
| `tag`, `network`, `platform` | Exact V2 tag, `public-testnet` or `mainnet`, `linux/amd64` |
| `source`, `shared` | Each object has `commit` and `tree` matching the committed V2 and shared gitlinks and the source ledger |
| `toolchain` | Reviewed `ghcr.io/givelotus/lotus-v2-toolchain@sha256:…` image with build dependencies |
| `profile`, `registry_sha256`, `regtest_profile` | Active launch profile ID, exact generated registry digest, active qualification regtest ID |
| `sha256` | Exact independently qualified hashes keyed by `lotusd`, `lotus-cli`, and `lotus-seeder` |
| `launch_receipt_sha256` | Hash of `launch-restart.json` in this directory |

The generated launch profile needs an approved active selector and the
corresponding `qualified-public-testnet` or `qualified-mainnet` status.
Pin its source commit and tree, genesis in both orders, signing domain,
RPC network, HRP and Chronik index identity. Keep Browser Connect signing
disabled. The current registry has draft and regtest profiles only.

The launch receipt has schema `lotus-v2/launch-restart/2`, the same
`platform`, `source` and executable `sha256` as the release record, true
`peer_network_disabled` and `persistent_volume` flags, and matching
`before` and `after` snapshots. Capture the identity fields reported by
the network verification tooling, including ready Chronik, tip hash,
height and signing disabled. Generate the receipt against the exact public
profile through the peer-disabled same-volume restart. Review the actual
node and test logs before approving the receipt.

The workflow verifies both pins, builds with native Chronik and MDBX in
the immutable compiler image, and checks all three binary hashes. The
mined-block persistent-volume regtest smoke and `lotus-seeder --help`
both use the same image with external networking disabled. The help
check covers CLI startup. DNS responses and peer discovery need their
own qualification. The approved publication includes the launch profile,
launch and regtest receipts, build record, archive, standalone
`lotus-seeder`, CLI help receipt and checksums. The launch records are
pending a qualified launch profile and the exact amd64 release executables.
