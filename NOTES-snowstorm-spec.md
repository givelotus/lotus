# NOTES — lane S6, Snowstorm contract: the incumbency section

Branch `port/snowstorm-spec-v541`, from `docs/testnet-reset` at `efffe148fa`.
Edits only `docs/lotus/snowstorm-core.md` and this file.

## What the ticket became

Ticket S6 in `TODO-testnet-reset.md` says to diff a v5.41 text into the file. No v5.41 text exists
(audit `~/lotus-backups/branch-sweep-20261212/snowstorm-audit.md` §4). So the work is to reconstruct
the v5.41 incumbency rules (the contract's §8.5) from:

- the node's code on `staging/testnet-reset` (`d3bc9106b1`; `src/snowstorm` tree `99728d7faf`, whose
  incumbency code is unchanged from `node-impl-v527` `5176a105d7`), read only;
- the five commits that wrote it, all 2026-11-16: `35bbd805d0`, `7778699f25`, `9956baa533`,
  `e06d482a35`, `5176a105d7`;
- the test lane `origin/backup/snowstorm-clone/node-tests-v537` `a8fd475c21` (v5.37 to v5.41 tests),
  whose oracle and case comments quote fragments of the lost draft.

## Done

- Worktree and branch created; this file.

## In progress / next

- Write §8.5.1 in `docs/lotus/snowstorm-core.md`, version v5.43.
- Point superseded v5.40 sentences at it.
- Check §8.1's sample-size text beside it.
- Open questions at the end of this file.
