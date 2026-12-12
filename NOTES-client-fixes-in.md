# S5 — client-side fixes on no release line

Branch `port/client-fixes-in`, from `docs/testnet-reset` at `efffe148fa` (main merged in).
Ticket: section 11, S5, of `TODO-testnet-reset.md`. The other session's branch
`origin/work/testnet-reset-clients` was checked at `58de748f86`.

## Items

| Item | Source | Integration branch | Other session's branch | Here |
|---|---|---|---|---|
| Explorer: reset genesis, old `/v1/explorer` path, legacy output (M9; same content as M8 526 + 531) | `origin/backup/explorer-legacy-output-fix` 7c04338a8d, abdffb3e4b, dda8a2b8f8 | not in | not in | in progress |
| Vase: account backups bound to the network (M8 532) | `fix/vase-backup-network-profile` cb2839972c | not in | not in | next |
| Vase: a list of networks per deployment (M8 533) | `feat/vase-network-list` 454641811b | not in | not in | next |
| Citizens: chain identity from the deployment, then from the node (M8 527) | `fix/citizens-runtime-chain-identity` 82e5e707fd, 58b12e030d | not in | not in (it edits the same `wallet_link_profile.go` for hash order) | next |
| lotus.net Downloads link to releases that exist (M8 529) | `fix/downloads-published-release-2` ed41617581 | not in | not in | next |
| lotus.net account routes forward when configured (M8 530) | `fix/lotus-net-edge-one-control` f1e5424d66 | not in | not in | next |
| Dart SDK message signing (M3) | `origin/backup/local-main-20261212` 703c8dd04b, files `message_signing.dart` and its test | not in | not in | next |

"Not in" was checked three ways: `git cherry`, reverse-apply of each commit's diff, and PR state (all seven still open, none merged).

## Surprising

- The explorer backup branch is a rebase of PRs 526 and 531 onto one line; taking it covers both.
