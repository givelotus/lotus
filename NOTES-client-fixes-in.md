# S5 — client-side fixes on no release line

Branch `port/client-fixes-in`, from `docs/testnet-reset` at `efffe148fa` (main merged in).
Ticket: section 11, S5, of `TODO-testnet-reset.md`. The other session's branch
`origin/work/testnet-reset-clients` was checked at `58de748f86`.

## Status: all items brought in; ready for the integrator. Nothing merged.

| Item | Source | Integration branch | Other session's branch | Here |
|---|---|---|---|---|
| Explorer: reset genesis, old `/v1/explorer` path, legacy output (M9; same diff as M8 526 + 531) | `origin/backup/explorer-legacy-output-fix` 7c04338a8d, abdffb3e4b, dda8a2b8f8 | not in | not in | brought in (cherry-pick) |
| Vase: account backups bound to the network (M8 532) | `fix/vase-backup-network-profile` cb2839972c | not in | not in | brought in (cherry-pick) |
| Vase: a list of networks per deployment (M8 533) | `feat/vase-network-list` 454641811b | not in | not in | brought in (cherry-pick) |
| Citizens: chain identity from the deployment, then from the node (M8 527) | `fix/citizens-runtime-chain-identity` 82e5e707fd, 58b12e030d | not in | not in | brought in (cherry-pick) |
| lotus.net Downloads link to releases that exist (M8 529) | `fix/downloads-published-release-2` ed41617581 | not in | not in | brought in (cherry-pick) |
| lotus.net account routes forward when configured (M8 530) | `fix/lotus-net-edge-one-control` f1e5424d66 | not in | not in | brought in (cherry-pick) |
| Dart SDK message signing (M3) | `origin/backup/local-main-20261212` 703c8dd04b: `message_signing.dart`, its test, one export line | not in | not in | brought in (files copied; test renamed `test/message_signing_test.dart`) |

"Not in" was checked three ways: `git cherry`, reverse-apply of each commit's diff on both trees, and PR state (all seven still open, none merged).
The rest of 703c8dd04b (`lotus_connect.dart` and the native Vase sign-in screens) was not taken: the browser-connect packages replaced it.

## Tests (all run in this worktree)

- `explorer`: `npm ci && npm test` 149/149; `explorer/stats`: `go test ./...` ok.
- `wallets/vase-web`: `npm test` 219/224; the same 5 fail on the integration branch without these changes (profile approval-field and regtest-fixture tests). `npm run test:account-flow` 22/22. Needs every `file:` SDK package built first.
- `web/lotus-net`: `npm run test:i18n` passes; `npm run test:citizens-edge` 31/31; `hosting/members/go`: `go test ./...` main package ok, `internal/payreq` fails before and after (fixed on the other session's branch by 8716302889, not touched here).
- `sdk/dart`: `dart test` 361 pass, 15 fail; the integration branch alone gives 358 pass, the same 15 fail, all in `contract_runtime_test.dart`. New `test/message_signing_test.dart` 3/3, failed before the library was added.

## Surprising

- The explorer backup branch is a rebase of PRs 526 and 531 onto one line; taking it covers both.
- Citizens (`wallet_link_profile.go`, `mining_payouts.go`) is also edited by the other session's branch for hash order (f2650f4edc). The two will conflict when both merge; the Citizens rewrite does not carry the hash-order check.
- The Dart signing code uses the SDK's existing type names (`V2Network`, `V2Address`, `V2Writer`) and sits in the existing `src/v2/` folder; no new name carries the old prefix.
