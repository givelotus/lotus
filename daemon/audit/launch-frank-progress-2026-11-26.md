# Frank fee and Rapture qualification

Private review on November 26 Pacific. Canonical Frank, the original generated-profile worktree, and the retained browser, relay, and daemon listeners were left intact.

## Frank #2121

The [open PR](https://github.com/schancel/frank/pull/2121) reported merge state CLEAN and 15 successful checks at head `d9033f2c2dd16049f1d59a83eff23dd56dc84da5` over base `cca381de0e3f9900f7a0afe641783b4e42ecc7b2`. The reviewed SDK input was the generated-profile commit `d71fced75822a449a33c6c26b41b27082d6f37ef`. Cherry-picking its generated profile over the fee branch applied cleanly. The private ref `review/lotus-launch-fee-profile-20261126` now names `37bf17cee133da14d270803d094e1cbcfba2f1f2`, tree `f94ba9ae00644f6fcc6789035435596f56901fed`. The worktree is `~/repos/frank-preview-scratch/lotus-launch-fee-profile.q358BKqz/src`. Diff whitespace checks passed and the worktree is clean.

The PR adds two explicitly selected rules in `packages/nakamoto/src/lotus-v2/fee.ts`. The ordinary regtest byte rule matches daemon `0464de78596d78db30c769b09f7241ad15a99eb5` at 1,000 atoms/kB and 546 atoms dust. That daemon uses the larger of the byte floor and the token-output burn. The SDK rule (c) calculator assumes caller-provided fee chain state and treats its 2 percent Frank margin on the CU share as wallet policy. An ordinary regtest acceptance test priced with rule (c) establishes that those bytes pay enough on the ordinary profile. Indexed-fee enforcement requires a different daemon profile and separate qualification. The wallet still plans sends at one atom per byte in `packages/wallet/lotus-v2/wallet.ts`. This PR adds an SDK capability; changing what Frank or Rapture charges users needs its own integration and evidence.

### Tests on private ref

| Check | Result | Receipt SHA-256 |
| --- | --- | --- |
| Nakamoto fee suite | 73 passed | `e42d4455c3687094cfa35b4cdea0a9456cca339b669c668d658e5a6851eb2981` |
| All Nakamoto Jest suites | 24 suites and 318 tests passed | `d89a52179ff00a852753798ad43957483b98697b5993ef4a5a2c0b0681c5c151` |
| Nakamoto source and Jest TypeScript checks | Both returned zero | `nakamoto-typecheck.log` is empty |
| Fee and mempool admission on exact ordinary regtest | 3 passed | `70f1f386e9fcb4d70cdc60f21c907a269de86e73fd5a759a17b3718b1e412f03` |

Logs are one directory above the worktree. Tests used workspace sources and reused installed dependency files. The isolated fee run pinned the macOS daemon executable SHA-256 `fa5177a32b1b3589300b8dfacc861f27d9a553885a56a3f6a59e2462291792e7`, blocked peering, and used its own directory and ephemeral loopback endpoints. It checked the exact byte-floor boundary, consolidation and discarded dust, and an ordinary transaction paid using the recorded rule (c) vector. The node shut down. Jest's delayed exit came from the helper's outstanding shutdown timeout and the command ultimately exited zero.

The owner can approve squash-merging the exact PR head after its state is checked again. The local combined branch gives SDK integration evidence. Rapture qualification remains independent of merging the SDK API.

## Private Rapture and plugin evidence

The documented branded candidate uses source `71bd49aefbbad9cada14b8833bb5a4da5e729256`. The brand override changes display names and retains Frank's app and installed PWA identity. The retained corrected runner is `~/repos/frank-preview-scratch/frank-71bd-rapture-project-dist.qb4Wt9xr`. Its witnessed exit is 75 below the 12 GiB admission threshold. The retained partial run has no sealed branded PWA output. The site evidence therefore supports a link to the shared Frank project rather than a Rapture install claim.

Private Frank evidence at source `71bd49ae`, candidate seal `acb879365e433ec3250c3c389357f59f08a6af93caf0b27e16457e581637041a`, proves Article and Calendar across a service-worker upgrade with retained wallets and independent recipients. Read the receipts under `~/repos/frank-preview-scratch/frank-71bd-plugin-upgrade-seventh.GtHdhwrV`. These cases used zero-stamp transport and prohibited native writes. An older private artifact seal `5233f306ea193667e2d85a424535b4f071558577fde70f582437461855ed7f64` has contact-card export, Article, Calendar, Newsletter, zero-stake Dice/RPS and Mental Poker records under the corresponding `frank-plugin-*` scratch directories. Those records cover test behavior on that exact artifact. They do not establish paid settlement or support on the branded build. The release scope for paid games, raffle, WebRTC, or other flows needs positive acceptance evidence and an explicit scope decision.

The retained Frank fee/authentication environment used the separate indexed regtest daemon `15f6172f` with its paired CashWeb routing. It cannot be treated as the ordinary generated `0464de78` profile just because both call themselves regtest. For release qualification, pin the same daemon, network/profile identity, service-worker artifact, relay and instance across Explorer, Vase and Frank, or record a distinct Frank indexed qualification with a separately approved profile. A real fee quote must be checked against the selected runtime. Retest funded recovery, fees and signing, broadcast and finality, reorg, relay and wallet restart, installed update, supported plugins and post-write rollback on the admitted artifact. Existing offline and zero-stamp receipts remain evidence for their individual cases.

The November 27 continuation records the checked profile boundary, replay
order, existing guarded drivers and plugin case matrix in the
[Rapture private qualification runbook](rapture-qualification/README.md).
