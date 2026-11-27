# V2 release workflow and private qualification

Integration prior to these changes was `e3dcaa310b` on
`review/private-release-integration-20261126`. The V2 workflow and
artifact assembler are under [.github/workflows](../../.github/workflows/release-v2.yml)
and [daemon/releases/v2](../releases/v2/README.md). Tag pushes produce
artifacts. A separate manual dispatch requires the exact tag approved in
the release environment and the successful build-run ID for that tag.
Both V1 workflows passed the unchanged file check.

## macOS artifact-only rehearsal

The local rehearsal at
`~/repos/lotus-release-artifacts/v2/release-rehearsal.OcJb6Z` used
source `0464de78596d78db30c769b09f7241ad15a99eb5`,
tree `a304ef76fb0082c41de5e3339a88879aa14f823e`, the two measured
arm64 executables and the retained mined-block restart receipt in
[`macos-review.json`](../releases/v2-private/macos-review.json).
Two independent packaging invocations produced identical outputs. Archive
SHA-256 `cc27557c77b29df039f57b5c2183b612210575e394d241e57778d47dca75fec9`.
The earlier package uses a different gzip encoding and its uncompressed
tar has the same SHA-256,
`ce9629ed318e85144bc25e5ededb4289199f1425578aa17de7235126888ceb24`.
The verifier rejected a private manifest passed as a public record, an
incorrect daemon hash, and a changed restart tip. Failed inputs left no
output directories. Workflow lint, Python compilation, shell syntax and
whitespace checks passed.

## Linux ARM64 candidate restart

Held GCC 14.2.0 outputs from
`cfd7fad8d4173ea80b5260e8711e61bd30459e20`, tree
`2b0869bcf39438b201209d242c2e2091ba0833dd`, ran in local Debian 13.7
runtime image
`sha256:04e298b9e6e895b03c055183fc54ecf88c1e107f51b5efe2c92715dff4341bf6`.
The exact `lotusd` hash was
`4327adbfa9943a95ab15ad44ac14c99fa97a7c34b7b386b2b7f18f12f6c6e054` and
the CLI hash was
`959c080196538c6cfc2d114f2bc753f765f2af99a2becaeb763800bb68d5ded3`.
The daemon and CLI binaries were mounted read-only. The node used a fresh
volume, no network, zero peers and a 640 MiB container limit. Both
container lifetimes were run under the canonical lock and memory guard.

RPC and Chronik passed the ordinary `0464de78` regtest profile check
at genesis. The daemon mined block
`23ee25452ad724eadfd7ec66c9827048fb817a5780beae8d27e64d5361a20dbf`,
exited cleanly, and reopened the same volume in a second container. Its
identical before/after receipt SHA-256 is
`318ca104d8365d0921def477905f940283c8047ef6d422d3c315f89bee45993d`.
Chronik was ready, with index profile
`79cfff930f7bf113d3f301ea962e090aa4da1c2ed04c54ecb91096a33fae3d96`,
and Browser Connect signing stayed disabled. The second container exited
cleanly. Temporary containers and volumes were removed after receipt
capture. Evidence is in
`~/repos/lotus-release-artifacts/v2/linux-arm64-restart.mTzJpW`.

The first attempt retained its startup and height-1 evidence under
`linux-arm64-restart.SDJUnT`. It stopped after identifying a verifier
container path mismatch in the restart check. The [restart script](../releases/v2-private/restart-image.sh)
now mounts the receipt directory read-only and compares the receipt via
its container path. The same correction was used in the successful ARM64
rehearsal.

## Open qualification and decisions

The ARM64 result qualifies the restart and regtest identity behavior of
this named compatibility candidate. The amd64 release pair, the rebased
release source and the public network profile still need their own
qualification. Publication requires an owner-approved launch profile and
release record, protected environment configuration and approval of the
exact public tag. The GitHub workflow has only been linted locally.
