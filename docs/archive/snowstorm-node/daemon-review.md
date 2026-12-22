# Snowstorm daemon integration review

Reviewed: `snowstorm/daemon` at `e1efe31073`, 14 commits on `9f26f7c0e1`, in
`/Users/shammah/repos/lotus-snowstorm-wt/daemon`. This review covers how the host uses the core; the core import
`4b20b92a41` was reviewed separately. Focus: lifecycle and concurrency.

Design: `daemon-boundaries.md`. The import was written against contract v4.3. Differences from contract v5.1 (daemon
commit `3b0d444998`) are listed as gaps to close, not as bugs.

The branch moved during the review (`99b0828483`, then `f08bfdc0e0`). None of that is reviewed, so a finding here may
already be fixed there.

No source, test or contract was changed. All builds and diagnostics were detached worktrees and build directories under
the scratchpad, referred to below as `$S`. Line numbers are `src/` at `e1efe31073`.

**Evidence status.** The machine ran out of memory at about 02:15 and `/private/tmp` was lost, including `$S`: builds, review
scripts, TSan and lock-order logs, and case output. Results below were recorded before that, and the logs they name can no
longer be opened. `$S/...` paths and run tags such as `rel-ibd2-014914` are provenance only. Only the B1 crash reports
survive as files. See "Runs and lost results".

## Summary

| Rank | Finding | Reproduced |
|---|---|---|
| Blocker | B1: freeing a long frozen chain overflows the stack; all four nodes crashed on the next block | Yes, on macOS |
| High | H1: with exclusive mode on by default, a node with fewer than 3 Snowstorm peers relays no transactions | Yes |
| Medium | M1: a peer in IBD votes but can't answer, and stalls every neighbour that has D=3 | Yes |
| Medium | M2: a first relayer with a wrong coinbase holds up an honest block for the full park time | Yes |
| Medium | M3: bodies from peers run script checks serially under `cs_main`, and invalid ones draw no penalty | No, code read; disclosed |
| Medium | M4: the inbox charges payload bytes, so tiny frames can cost far more memory than the cap implies | No, code read |
| Medium | M5: `feature_snowstorm_block.py:154` is flaky | Yes, 1 of 4 runs |
| Base | X1: a sealed header with an unknown parent is dropped with no `getheaders`, and the node stops following | Yes, also with Snowstorm off |

No data race, deadlock or use-after-free was found in the host. Tokens, the frozen view, journal hooks and shutdown
ordering all held up, under test and on reading (see "What held up"). The `ConnectBlock` lock-order report is false.

## Blocker

### B1: the frozen chain's recursive destructor overflows the stack

`node/snowstorm.h:52` links each `SnowstormFrozenLayer` to the one before it with a `shared_ptr`. Nothing limits the
chain's depth except the set bound M (`DEFAULT_MAX_SET` 65536, `node/snowstorm_host.cpp:75`), because
`DEFAULT_MIN_CUT_MS` is 0 (`:77`) and each freeze can hold a single transaction. The last reference to the head then
destroys the chain by recursion. `ResetTip` drops the host's references at `:1363-1364`, and any reader holding the last
reference does the same: the miner under `cs_main` and `mempool.cs`, `msghand` in `OnSealedHeader`, or `ssjob` through
`job.layer`.

Input: ordinary valid transactions, about 20 per second, for one long tip. No malformed message is needed, and any peer
can send them.

Reproduced with a release-style build, a 4-node mesh, and `-snowstormidlepollms=5`
(`$S/review_tests/review_layers.py --rate=25`):

- Each transaction became its own batch, up to about 10,900 batches.
- At batches=10930, overlay 11304, height 110, one block was mined by RPC at 09:26:40.
- All four nodes died at 09:26:41, because they all share the same frozen history.
- Crash reports: `~/Library/Logs/DiagnosticReports/lotusd-2026-11-02-012645{,.000,.0002,.0003}.ips`. Each shows
  `EXC_BAD_ACCESS`, `SIGBUS`, a protection failure at the stack guard, thread `b-snowstorm`, and repeated frames of
  `~SnowstormFrozenLayer` and `~shared_ptr`.

A standalone chain (`$S/ctl/chain.cpp`, `-O2`, `std::thread` with the 512 KB macOS secondary stack) survives 7,000 layers
and crashes at 10,000, or roughly 60 bytes per layer.

How this reaches other platforms, none of it run:

- That rate implies about 130,000 layers on an 8 MB Linux thread stack, above the default M. A default Linux build is
  therefore probably safe by a factor of about two.
- That margin isn't a design property. An unoptimized or sanitizer build, a smaller `ulimit -s`, or a larger
  `-snowstormmaxset` would remove it.
- I used a 5 ms idle poll to get one-transaction batches quickly. The default 1 s poll wasn't measured for this.

Fix: give the layer an iterative destructor that unlinks `prev` in a loop while it holds the only reference. Add a unit
test with a chain of M layers on a small-stack thread. No current test covers this.

An unexplained observation from the same run: freezes kept pace with submissions at 14-21 batches/s until about t=600 s,
then fell to about 0.1 batches/s (batches 10,927 at t=660 s against 12,140 sent). I didn't find the cause. It could be
core cost growing with layers, or load from other lanes on the machine, which was busy throughout.

## High

### H1: fewer than 3 peers plus exclusive mode means no transaction relay

`-snowstormexclusive` defaults to on (`node/snowstorm.h:35`), so negotiated peers get no ordinary announcements. The core
opens no round when D is below 3 (`snowstorm/include/snowstorm/v2/node.h:37-38`), so such a node never polls. Nothing
bridges the two.

Reproduced with three healthy nodes in a full mesh, 5 transactions at node 0, 30 s (`$S/rcase.sh rel fewpeers`,
`RC_NODES=3`). Each triple is mempool, frozen, peers:

| Mode | Result |
|---|---|
| Exclusive on (default) | `[(5,0,2), (0,0,2), (0,0,2)]` |
| `-snowstormexclusive=0` | `[(5,0,2), (5,0,2), (5,0,2)]` |

A node that falls below 3 peers after disconnects looked the same in the one case I saw. In the `tsan-ibd` run, node 0 had
dropped to 2 peers and held 5 transactions with 0 frozen, while node 1 held 1. Transactions submitted at such a node stay local. I
didn't check whether `getsnowstorminfo` flags this on the affected node.

Fix: apply exclusivity only once this node has at least 3 peers, and restore ordinary relay when it drops below. Add a
functional test for it. `feature_snowstorm_block.py:48` does give node 4 a single link, but no test asserts that relay
continues for such a node.

## Medium

### M1: a peer in IBD stalls neighbours that have D=3

The design says "Paused during IBD" (`daemon-boundaries.md:524`). The host doesn't implement that:

- A node in IBD still takes part in rounds. Its `AdmissionThread` only drops the bodies (`node/snowstorm_host.cpp:1664`).
- It answers as a peer that doesn't have the bodies, which is the vote-rule limit already logged in the ledger.

Reproduced with the IBD node kept in IBD by a clock 40 days ahead. Each run is one sample:

| Run | Stage | Result after 20 s |
|---|---|---|
| `rel-ibd2-014330`: 4 nodes; the source, node 0, has D=3 including the IBD peer | IBD, two successive tips | Mempools 5/1/1/0, frozen 0 on all |
| Same | IBD over, new tip | 5/5/5/5 mempool, all frozen |
| `rel-ibd2-014914`: 4 healthy in a mesh, 1 IBD peer, so D=4 | Baseline with no IBD peer (D=3) | All healthy 5 frozen |
| Same | IBD, first tip | All healthy 5 frozen |
| Same | IBD, next tip | Mempools 5, only 1 of 5 frozen |
| Same | IBD over | 9/9/9/9/9 frozen |

In `rel-ibd2-014330`, nodes 1, 2 and 3 reported 4, 4 and 5 peer entries because my script connected some pairs twice. Node 0
had 3 distinct peers, and the same run's post-IBD stage is its control. The harm is therefore clearest at small D, plus an
unexplained slowdown on one tip at D=4.

The earlier `tsan-ibd` run isn't evidence for this finding. It showed frozen 0 on healthy nodes too, but I later found nodes 0
and 1 at 2 peers after a disconnect, and that run moved the healthy nodes' clocks. Those two peers could mean H1 was the cause
instead. I stopped it while it was stalled.

The IBD node itself was fine: under TSan, 310 blocks took 1.29 s with 310 `TipChanged`, no reports and `api_errors=0`. In
both `ibd2` runs it took part normally once IBD ended.

Fix: don't report a peer as ready, or don't take part in rounds, while in IBD. Add an IBD test; there is none.

### M2: a first relayer with a wrong coinbase holds an honest block

`OnSealedHeader` treats a repeat hash as already covered (`node/snowstorm_host.cpp:659-661`) and returns `PARKED`, dropping
the honest copy. The parked entry from the lying peer can't match any overlay. `IsBlockPending` then suppresses the
ordinary download (`net_processing.cpp`, near `:12234`).

Interleaving: attacker sends a valid header with a forged coinbase to the victim; the honest relayer's copy arrives later
and is dropped; the victim gets the block only when the park ends.

Reproduced (`$S/case-logs/rel-forged2-011519.out`, `-snowstormparkms=8000`): the victim had the block 7.98 s and 8.07 s
after honest relay, against about 0 in the baseline. It's bounded by the park time, and the default park is 0, so it needs
a non-default setting today. Direct fetch through ordinary headers isn't gated: a reconnect delivered the block in
0.003 s. Contract v5.1 §1.5(10) says parking must not hold back the block, so this also has to close there.

### M3: peer bodies run script checks serially under `cs_main`

`node/snowstorm_host.cpp:1663-1665` admits bodies one at a time under `cs_main`, with a queue of 4096
(`MAX_ADMISSION_QUEUE`). Invalid bodies draw no penalty, because `HandleMisbehavior` covers framing only (`:1546`). The
per-connection failure marks limit one peer per tip to `Q = max(16, F/64)`, and a reconnect or a new tip resets them. So a
peer can keep `cs_main` busy with costly invalid scripts and contend with `msghand` and mining. The author disclosed the
serial design as reversible. Not reproduced, because no expensive-script attacker was built. It should close before
anything beyond regtest.

### M4: the inbox limit doesn't count its own overhead

`:560-561` charges payload bytes only, while each queued `InboxItem` costs about 200 bytes. A 1-byte frame of unknown kind
isn't penalized, so the 16 MiB per-peer charge could be about 3 GB, and the 128 MiB global charge about 25 GB, if the owner
stalls. Separately, 8 peers can fill the global cap and honest peers' frames get dropped. Code read only; a working owner
drains this much faster, and the serve flood below produced `inbox_drops=0`.

Also on memory: the journal cap counts entries rather than bytes, and retained frozen bodies have no byte limit beyond M.
They can exceed `-maxmempool`.

### M5: `feature_snowstorm_block.py:154` is flaky

`assert_equal(receipt["accepted"], 0)` failed in 1 of 4 runs on the slower lock-order build. Node 4 can gain empty-match
hits during the 110 coinbase-only blocks, so the comment "every header misses" is wrong. The ledger's "pass twice in a
row" doesn't show this. The other three runs on that build passed.

## Low

- **Parked header of a non-negotiated peer.** `Handle(EvPeerGone)` returns early at `:884` for a peer not in `m_peers`, so
  its parked header isn't purged on disconnect. Any peer can park without the feature, and fallback goes to a gone peer.
  Reproduced through counters: `parked_timeouts=2`, `purged=0`.
- **Serve work.** `Handle(EvServe)` (`:1066-1106`) encodes before checking the outbox, and the allowance ignores bytes.
  Measured with 8 peers at 4096 entries/s for a 90 kB body: `getsnowstorminfo` p50 went from 0.5 to 9.7 ms, max 27 ms,
  `served=301564`, `outbox_drops=40906`, RSS about 432 MB. Not saturated.
- **TipChanged across overflow.** `DrainJournal` (`:1410-1417`) and `BeginCapture` discard marks. A→B→A across an overflow
  yields a resync rather than `TipChanged`, unlike §1.5(6) and §11.3. Code read.
- **Owner busy loop.** The repair wake at `:754` can be in the past while `m_repair_due` and a capture are both pending, so
  the owner spins until the capture lands. Code read.
- **Stop latency.** There is no `m_stop` check between inbox items (`:783`). Measured stops stayed under 0.61 s.
- **Tuning arguments aren't validated.** A timeout of 0 could make the deadline re-arm loop at `CheckDeadlines` (`:1172`).
  Regtest-only arguments today.
- **Untracked entries.** `ForwardAdmission` errors other than capacity (`:1299-1304`) leave an entry untracked with no
  repair.
- **Dropped park on tip mismatch.** `Handle(EvPark)` (`:1560`) has no fallback, and relies on ordinary download after
  `RemovePendingBlock`.
- **Miner depth.** `MAX_OVERLAYS_TRIED` is 8 (`node/miner.cpp:208`). With one-transaction layers, a single evicted member
  deeper than that forces ordinary selection.
- **Small items.**
  - `frames_sent` counts dropped frames.
  - `FillInfo` can hold the metrics registry lock for up to 30 s (`:722`).
  - `std::atomic_load` on `shared_ptr` isn't truly lock-free on libc++, though it's safe. The interface comment says
    "lock-free".
  - `mining_pool` isn't gated (disclosed).
  - Two comments are separated from their code: in `init.cpp` ("The admission thread holds CNode references"), and in
    `validation.cpp:11437-11446`.

## Base finding, not Snowstorm

### X1: a missed sealed header stops a node following

A sealed header with an unknown parent is dropped (`prev-blk-not-found`, `validation.cpp:9091`) and `HandleSealedHeader`
returns without `getheaders`, while the sender records the peer as knowing the block. After `invalidateblock` churn, nodes
stay behind with nothing in flight:

| Run | Heights after churn |
|---|---|
| Snowstorm on, TSan (`tsan-churn-015440`) | 929/929/800/800 |
| Snowstorm on, lock-order (`lo-churn-013437`) | 935/935/802/802 |
| Snowstorm off (`rel-churn-012714`) | 934/934/802/802 |

The stall outlasted a 45 s wait, and earlier runs stayed stuck for over 5 minutes. A reconnect repairs it. Because it also
happens with Snowstorm off, it belongs to the base stack, on one control run. It deserves its own fix. The only trigger I
used was `invalidateblock` churn; whether a block missed in normal operation does the same wasn't tested.

## Lock order and the ConnectBlock report

I patched a copy of `src/sync.cpp` to log rather than abort, while keeping the lock on the stack. This is what got past
the author's blocker: `push_lock` pops the lock before `potential_deadlock_detected`, so a plain non-aborting patch leaves
the lock unrecorded. That produces the `disconnected_transactions.cpp:145` `AssertLockHeld` abort described in the ledger.
It was an artifact of that patch, not a defect.

Runs: `mempool_parallel_admission`, reconciliation, block (one failure from M5, then 3/3), hostile and scenarios, giving 413
distinct location edges that I analysed; and churn, where only the inversions were read, not the edges.

**The `ConnectBlock` cycle is false.** It is the only inversion in the five test runs and in the three logged under churn:

- Prior order: `cs_main` (`miner.cpp:279`) → `queueIn.m_control_mutex` (`checkqueue.h:225`) → `m_mempool->cs`
  (`validation.cpp:6039`, TRY).
- Now order: `m_chainstate_mutex` → `cs_main` → `MempoolMutex()` (`validation.cpp:7849`) → `m_control_mutex`.

Two independent reasons it can't deadlock:

1. The edge into `mempool.cs` is a TRY lock and never blocks.
2. `CCheckQueueControl` is constructed only in `ConnectBlock` (`validation.cpp:5990`), which holds `cs_main`, so `cs_main`
   gates both orders.

It reproduces with no Snowstorm in `mempool_parallel_admission`. Churn adds variants with `ssjob` or `httpworker` as the
thread, with the same locks.

**Snowstorm's locks are leaves, as documented.** This comes from the five test runs, not churn.

- No edge leaves `m_inbox_mutex`, `m_jobs_mutex` or the render mutex.
- The only edges involving consensus locks on worker threads are: `cs_main` at `:1663` → scheduler mutexes on `ssadmit`;
  and `cs_main`/`mempool.cs` at `:1709`/`:1713` → the journal `m_mutex` on `ssjob`.
- Edges into the leaf mutexes come from `g_msgproc`, the metrics render mutex, `g_shutdown_mutex`, `MempoolMutex`,
  `cs_main`, `m_chainstate_mutex` and `m_getdata_requests_mutex`, as designed.

**The owner holds no consensus lock: established by reading, not by measurement.** `m_chainman` and `m_mempool` are used
only in the constructor, `Stop` and the workers. `DiscouragePeer` takes `m_peer_mutex` and `m_misbehavior_mutex`, and
`ForNode` takes `m_nodes_mutex` then `cs_vSend`.

I added logging of every lock the owner takes and ran churn with it, but the summary never finished and the log is lost. The
log had reached 12 GB, because the patch logged every edge as well. All I saw were a few lines: `pnode->m_sock_mutex`
(`net.cpp:4426`), `node.m_sock_mutex` (`net.cpp:1214`) and the journal `m_mutex` (`snowstorm_journal.cpp:64`). None is a
consensus lock, but that is a sample rather than a complete list.

## TSan

Build: `$S/b-tsan`. A control confirms the setup detects races: an unsynchronized global written in `OnMessage` and `Apply`
was reported in 5 logs. A weaker control, reading `m_counters.frames_sent` off the owner in `FillInfo`, produced no report,
because the dense locking and logging around it adds happens-before edges. So zero reports is good evidence against races on
hot write paths, and weaker for rare read-only races off the owner.

| Run | Result | TSan reports |
|---|---|---|
| `test_bitcoin --run_test=snowstorm_host_tests` | pass | 0 |
| `p2p_snowstorm_reconciliation.py` | exit 0, 4 s | 0 |
| `feature_snowstorm_block.py` | exit 0, 17 s | 0 |
| `p2p_snowstorm_hostile.py` | exit 0, 41 s | 0 |
| `feature_snowstorm_scenarios.py` | exit 0, 120 s | 0 |
| Shutdown: 6 rounds with mining and transaction load | stops 0.44-0.61 s, no hang | 0 |
| Staged admission: 120 transactions, `-parallelmempool=1 -maxmempool=5` | 120 ADD + 101 REMOVE; mempool, shadow and bodies all 19; ghosts 0 | 0 |
| Churn: 40 s invalidate/reconsider, mining, GBT, submissions | exit 0; shadow equals mempool, tokens r=c, no anomalies | 0 |
| IBD: 310 blocks with transactions | exit 1 because I stopped it while stalled (see M1); no pass or fail on its final convergence check | 0 up to that point |

Neither Snowstorm nor base races appeared, so there's nothing to separate. The `ibd2` and `fewpeers` cases ran on the plain
build, not TSan.

The churn load is light on body traffic: of the four nodes, only node 1 registered tokens (197). It's strong on tip changes
(930-1058 per node) and thin on fetches racing tip changes.

The author's ledger has no reproduction commands, only paths. I ran the four functional tests directly with `--configfile`
from the source tree.

## What held up

Verified by reading, and by the runs above where noted.

- **Shutdown.**
  - `Stop()` runs before `StopTxAdmission`, connman stop and scheduler stop.
  - The host outlives `connman.reset()`, and the mempool outlives the host.
  - The scheduler still runs during `Stop`, so a `ProcessNewBlock` queue wait can't hang.
- **Exactly one outcome per token.** Fetch ids are never reused. `VALIDATING` re-arms. A stale result after `TipChanged`
  completes, and a late verdict is counted as `admission_late`. Registered equalled completed wherever I logged it.
- **Frozen view.** Immutable after publication, with no torn read or use-after-free under TSan. The exception is B1's
  destructor.
- **Mempool journal.**
  - The hooks cover the only add, erase and clear points. `validation.cpp:2003` uses `addUnchecked`, and `TryClearAll`
    goes through `RemoveStaged`.
  - The mark comes after re-admissions.
  - Sections wrap every tip changer: `ActivateBestChain`, `UnwindBlock`, the pivot, and the snapshot.
  - The staged-path run above found no missed or doubled record. The ordering guarantee wasn't asserted directly.
- **Miner.** The view's tip must equal the current tip, then residency, closure and `TestBlockValidity` apply, with one
  recursion. A stale overlay can't produce an invalid block by that path.
- **Reorg during parking.** The competing-block test proves the purge.
- **Off by default.** Every hook is gated by `GetSnowstorm()` or a null sink. I observed nothing beyond the disclosed items,
  but this rests on reading plus `scenario_feature_off`, with no differential against base. The brief's commit reference
  is off: the per-type frame counters are `8577fe5a3c`, and `d1a7c8d9d2` is the constructor's `_clear()` under `LOCK`.

## Do the tests prove the ledger's claims?

| Claim or test | What it actually proves |
|---|---|
| "Every token got exactly one outcome" (`p2p_snowstorm_reconciliation.py:147`) | No leak, because registered equals completed. It can't detect duplicates, and `stale_body_outcomes` isn't asserted. |
| `assert_shadow_is_mempool` (`feature_snowstorm_block.py:72`, `feature_snowstorm_scenarios.py:123`) | Counts only, not membership. |
| `test_template_lag_and_invalid_member` (`feature_snowstorm_block.py:176`) | Asserts neither lag nor `UNUSABLE`; both are only logged. `-snowstormtemplatelagms` is never set, and the `INVALID` recursion is untested. |
| `test_restart` (`feature_snowstorm_block.py:197`) | The loop can end without asserting freeze convergence, which the design asked for. |
| TipChanged after re-admission | No assertion. `covered_by_mark` and `stale_journal_events` aren't checked. |
| `scenario_journal_overflow` (`feature_snowstorm_scenarios.py:411`) | Asserts `overflow > 0`, not behaviour across a tip. |
| `scenario_parallel_admission_and_eviction` (`:500`) | Uses RPC and Snowstorm bodies, so the staged path isn't clearly exercised. My staged run covers it. |
| Conflict and vote-rule stall | Logged only (disclosed). I reproduced the stall under TSan as `[6,1,1]`, then `[6,1,1,0]`; recovery on a new tip took 0.01 s, freeze 0.14 s. |
| Hostile test | Sound: asserts malformed disconnects, the unbound, not-found and deadline counters, and no admission. |
| Competing block | Sound: proves the purge. |

Missing altogether:

- a host lifecycle unit test (`snowstorm_host_tests` has 8 cases, none of which drive the owner);
- an IBD test;
- shutdown under load;
- fewer than 3 peers;
- a long layer chain.

## v5.1 gaps to close

The import is against v4.3. On the host side:

- §1.5(3): request bodies by exact hash (§6.12). `BodyRequestEntry` has only a short id.
- §1.5(6): marks must never be dropped (see the Low item on overflow).
- §1.5(9): a non-resident member shouldn't disable the overlay. Mine retained handles, and have selection skip spenders.
- §1.5(10): parking must not hold back the block (see M2).
- §1.5(11): the holding set is absent: `held`, `frozen_conflict`, `hold_limit`, `hold_budget`, `HoldSpaceAvailable`,
  `HeldEvictable`. `TX_CONFLICT` currently maps to `REFUSED_CONTEXT`.
- §1.5(12): the loser-drop worker is absent.
- §11.2: the host must recapture on a stale or capacity resync. `Handle(EvCapture)` and `RepairMembership` ignore the
  `Apply` result.
- §11.6: pollable is always true.
- Config: `node.h` adds `contested_bound`, `catchup_*`, `rescue_interval`, `repair_*`.
- Design §10: "Paused during IBD" (see M1).

## Runs and lost results

**Completed, with results recorded here:**

- All TSan runs in the table above, except that the IBD run was stopped by me.
- Lock-order runs: the five tests and churn (exit 0).
- Plain build: B1 crash, `fewpeers` on and off, `ibd2` (four runs: `rel-ibd2-014330` and `rel-ibd2-014914` completed; one hung on 3
  healthy nodes, which led to H1, and I stopped it; one was a script error), `forged`, `forged2`, `serve`, and the churn off-control.

**Lost:**

- All logs, scripts, builds and worktrees under `$S`. The numbers here can't be re-checked from files, except B1.
- The owner-lock summary, which never completed (see above).
- The edge analysis of the churn lock-order log, never done.

**Survives:** this file, and the four B1 crash reports in `~/Library/Logs/DiagnosticReports/`.

My lane may have contributed to the memory exhaustion, and I can't tell how much. At the end it was running several
`grep | sort` pipelines over the 12 GB log, and its nodes were running alongside other lanes. The logging should have been
filtered to owner lines from the start.

## What I didn't get to

- `events.h` and `stats.h` differences for v5.1 weren't examined.
- Nothing ran on Linux, so B1's Linux margin is arithmetic.
- No differential of off mode against base. Existing non-Snowstorm tests such as `p2p_tx_reconciliation` weren't re-run with
  the feature off, and I didn't re-run the `ENABLE_SNOWSTORM=OFF` build.
- No expensive-script attacker for M3, and no stalled-owner memory test for M4.
- `99b0828483`, `f08bfdc0e0` and the author's later work weren't reviewed.
- The cause of the freeze-rate collapse in B1 wasn't found.
- The slowdown on one tip at D=4 in M1 wasn't explained or repeated.

## Remaining checks to schedule

None is needed to act on B1 or H1. In order of value, once there's room:

1. **Linux run of B1**: chain depth against an 8 MB stack at the default M, unless the fix lands first, in which case run its
   unit test instead.
2. **TSan and lock order on the branch tip**, after the fixes. This review covers only `e1efe31073`, and the results above
   don't carry over to later commits.
3. **Owner-lock list**: small, since reading already covers it. Log only owner lines, or it recreates the 12 GB log.
4. **Repeat M1** at D=3 and D=4 with clean topology, a few runs each, as each result above is one sample.

## Rerunning

The scripts are lost, so these describe how to rebuild the checks.

- **B1:** a 4-node mesh with `-snowstormidlepollms=5`, about 25 one-at-a-time transactions per second for 10 minutes or more,
  then one mined block. On macOS, watch for the stack-guard crash on `b-snowstorm`.
- **H1:** a 3-node full mesh, 5 transactions at node 0, wait 30 s, with and without `-snowstormexclusive=0`.
- **M1:** one node with `setmocktime` 40 days ahead, connected to healthy nodes; send 5 transactions, wait 20 s, and compare
  with the state after clearing its mock time and mining a block.
- **X1:** 40 s of `invalidateblock`/`reconsiderblock` with mining on four nodes, on and off, then compare heights without
  reconnecting.
- **Lock order:** patch `sync.cpp` to log rather than abort, and keep the lock on the stack (see above).

---

# Re-review at `8ba132375c`

Reviewed: `snowstorm/daemon` at `8ba132375ceb74e951e9c68cf3f9d6afeef243db`, tree `6bd5c85c9d`, core contract v5.7
(`f9d43dac78`). Line numbers are `src/` at that commit; core paths are under `src/snowstorm/src/v2/`.

All work ran from a recorded copy, `/Users/shammah/repos/lotus-snowstorm-wt/scratch/review-daemon/` (`$R`; see `$R/RECORD.md`),
with three builds: `b-tsan`, `b-lo`, `b-rel`. Everything ran under `memguard 12`, with `-j4` and a wall-clock limit on each run.
Other lanes loaded the machine throughout (load average about 19 on 18 cores), and some of my own runs overlapped, so timings are
rough. No repository was changed except this report, and nothing was pushed. The memory guard never fired.

Cases are in `$R/tests/review_snowstorm.py`, run with `$R/rc.sh <rel|tsan|lo> <seconds> <case> [args]`. Output is in
`$R/logs/case/<build>-<case>-<time>.out`, and run tags below name those files.

## Summary

| Rank | Finding | Reproduced |
|---|---|---|
| **High** | N1: about 500 conflict pairs, or an honest chained burst of 8,500-10,000 transactions, stops freezing and relay on some or all nodes until a block | Yes, with a control naming the limit behind the conflict case |
| **High** | N2: a cone of 3,000 or more behind one conflict stalls the owner thread for 14 s to over 200 s, growing faster than linearly | Yes, with a stack sample |
| Medium | N3: a child spending the same coin as its held parent is reported as validated and held | Yes, unit case |
| Medium | N4: a winner trimmed by the mempool after its held copy ended is in no pool | Yes, unit case with a forced limit |
| Low | N5 to N12, below | Mixed |

Of the earlier findings, **H1, M4 and M5 are fixed, B1 is fixed by reading and unit test, M1 is fixed for honest peers, and M3 is
partly fixed.** M2 and the earlier Lows remain.

The drop itself held up. Lock order is right, the 64-entry bound holds, blocks and reorgs racing a drop left mempool and shadow clean,
and I found no path where a vote admits a body without any validation. `ssstate` flapping, the 7-peer floor and the reply limit also
held up under attack. TSan found no race in any clean run, and a stronger control shows that means more than it did last time.

**A correction to my own working.** My first control suggested the reply limit caused N1, because with the limit off the flood cleared.
Repeating it showed that was one lucky run: 3 of 4 runs without the limit still stuck. The limit is not the cause. The per-donor hold
limit is, as the control below shows.

## High

### N1: a conflict flood or a chained burst stops freezing and relay until a block

**Effect.** Frozen counts stop rising and `cuts_performed` stops, on all nodes or on some. New transactions stay on the node they were
sent to, because exclusive mode leaves relay to reconciliation. The mesh keeps exchanging polls and replies, at up to 23 MB/s per node.
This is reachable by a cheap attacker (sequence A) and by honest traffic (sequence B). No transaction is lost, but recovery can take more
than one block.

**Sequence A, conflict flood.** No partition is needed.

1. 8-node mesh on default limits. Split coins to get 500.
2. For each of 500 coins, send `a` to nodes 0-2 and a conflicting `b` to nodes 3-7 by `sendrawtransaction`, which stands for an attacker
   submitting to each side. About 5% of sends are refused because the other body already arrived.
3. Mine a block after 20 s (130-258 transactions).
4. Send one unrelated transaction to node 7 every 10 s.

Trace, `rel-floodstall-121323`:

```
after t=10 frozen [0 x8] held [215,172,226,133,78,127,133,133] active [109,109,109,224,109,229,109,109] cuts [596,571,565] honest-on [0,0,0,0,0,0,0,1]
after t=40 frozen [0 x8] held unchanged                        active unchanged                         cuts [596,571,565] honest-on [0,0,0,0,0,0,0,4]
```

With a partition before the flood, `rel-floodstall-120944` ran 110 s after the block: frozen 0 on all nodes, cuts flat, 11 of 11 honest
transactions only on node 7, about 23 MB/s sent per node. In `rel-floodstall-121828`, 360 s after the block, most nodes crept forward at one
transaction per 10-50 s, while node 1 stayed at frozen 0 and held no honest transaction, at about 5 MB/s.

The outcome varies. State 60 s after the block, 500 pairs, `$R/logs/case/wedge_table.txt`, `wedge_budget.txt`, `wedge_donor.txt`, 4 runs each,
half with a partition first:

| Build | Fully stuck (frozen 0, honest only on the sender) | One node stuck | Others | `active` at 60 s |
|---|---|---|---|---|
| Clean | 1 | 1 | 2, slow | above 0 in all, up to 374 |
| Reply limit off (`lotusd.noreplylimit`) | 2 | 1 | 1, slow | above 0 in all, up to 305 |
| **Per-donor limit raised to `H`, script budget stock (`lotusd.donoronly`)** | **0** | **0** | **4, honest on all nodes** | **0 in all** |
| Per-donor limit and script budget both off (`lotusd.nodonorlimit`) | 0 | 0 | 4, honest on all nodes | 0 in all |

250 pairs (`rel-floodstall-121731`) and 100 (`rel-floodstall-121642`) didn't trigger it on the clean build.

**Why.** The per-donor limit, `max(4, H/16)` in `SnowstormHolding::LimitsFor` (`node/snowstorm_holding.cpp:26`), is 64 bodies at the default
`H`. A body over it draws `hold_budget`, which the contract gives "since another donor may deliver it". With a few hundred conflicts arriving
over 7 peers, nodes refuse many winners (`hold_budgets` about 1,500-1,900 per node), and no room appears until the tip, because held bodies stay.
That matches the contract's row "Denied a body", which freezes nothing more while roots differ. Those nodes' `active` bodies then don't reach a
decision, so `w_bodies_` doesn't reach 0, `idle_cut_ready()` (`node.cpp:147`) doesn't hold, and no cut admits anything new. The control
establishes the limit as the trigger. The chain from there to the stopped cut is my reasoning from the counters and the code, not a trace through
the core. Removing the limit isn't a fix either, since it exists to bound a donor; it does show where the fix belongs.

**Sequence B, honest chained burst, no conflict at all.** `burst --split=1 --n=10000`, default 5 s fetch timeout:

1. Send node 0 a fan of 200 chains of depth 50, with no conflicts.
2. Peers fetch from that one donor. Children arrive before parents and wait. Those that reach the fetch deadline get a last attempt, and those over
   `MAX_WAITING_FOR_PARENT` (4,096) go straight to `REFUSED_CONTEXT` (`node/snowstorm_host.cpp:1498`). Either way the body is refused until the tip.
3. Send 3 unrelated transactions to node 7 once it settles.

Trace, `rel-burst-123401`, unchanged over 60 s:

```
unrelated: frozen [5856 x8] active [1919,1919,1900,1919,1919,1919,1919,1919] retired [2226,8,0,23,8,116,5,60] cuts [260,267] on [0,0,0,0,0,0,0,3]
n1 idle=False fetches={'admitted': 7783, 'refused': 2218, ...}
```

| Burst | Run | Result |
|---|---|---|
| 5,000 chained | `rel-burst-124252` | Clean, unrelated on all nodes |
| 7,000 chained | `rel-burst-130248` | Clean, unrelated on all nodes |
| 8,500 chained | `rel-burst-130453` | Stuck on 4 nodes at 5,700 and others at 7,614; unrelated not spreading |
| 10,000 chained | `rel-burst-123147`, `-123401` | Stuck, 1,623 and 2,218 refused |
| 10,000 chained, 30 s timeout | `rel-burst-122855`, `-125933` | Refused 0 in one run and 5,977 in the other, so a longer deadline alone doesn't remove it. I didn't separate the deadline from the 4,096 cap |
| 10,000 independent | `rel-burst-122720` | Clean with a 1 s timeout |

**Recovery varies.** After one block, `rel-burst-123147` and `-130453` had every remaining transaction in every mempool and frozen. `rel-burst-123401`
was still split 40 s later (mempools 3,567-4,148, node 1 frozen at 1,924). `rel-burst-125933` too (frozen 27, mempools 2,578-6,137). So "until the next tip"
is often true but not assured. I didn't watch those two past 40 s. The conflict flood cleared within two blocks in `rel-flood-120741`.

The hold budget doesn't apply in sequence B (`hold_budgets` 0), so the two sequences share a symptom, and perhaps the stuck-`W` mechanism, but have different
triggers. The conflict-free burst isn't covered by the control above.

**How this relates to the contract.** It accepts individual stuck nodes: the rows "Denied a body" and "Retired a child peers froze" (`snowstorm.md`, about lines
525-533) say such a node freezes nothing more until the tip. The second is marked as a hand trace not run on anything; this is a run. What the contract doesn't describe is
much of the network getting there together, from 500 cheap pairs or from honest traffic, or exclusive mode then stopping relay of unrelated transactions.

**Not established.** All nodes share one loaded machine, and sequence B's deadline depends on that load. Thresholds on a real network could be lower or higher.

**Suggested direction, in order of confidence.** Keep unrelated relay going whatever the freeze state. Let a held body over a per-donor limit displace within that donor's share, or
bound a donor by bytes per round rather than a count fixed for the tip. Give `W` a bound, so active bodies making no progress can't hold off cuts until the tip. For sequence B, extend
the deadline while a parent is still expected from the same donor, and treat the 4,096 cap as back-pressure rather than a refusal until the tip.

### N2: a large cone behind one conflict stalls the owner thread

**File:** `snowstorm/src/v2/node_recovery.cpp:75`, `node_sets.cpp:332`.

`discover()` calls `refresh_conflict_sets()` for each disclosed ID that is an open body while the node is idle. The refresh is O(bodies + spent inputs) with ordered-map lookups. A poll can
disclose thousands of IDs, and `handle_poll` runs them all in one call on the owner thread, so one frame costs O(disclosed x bodies).

**Sequence.**

1. 8-node mesh. Nodes 0-2 get loser `L` and a cone of N children, nodes 3-7 get a conflicting `W`. An attacker can do this by submitting to each side at floor fees.
2. Join the two sides. Poll `getsnowstorminfo` on each node.

Trace, as (seconds after the join, stall length in seconds):

```
N=3,000  (rel-stall-124953): n0 (3, 14.2) (17, 7.4)
N=5,000  (rel-stall-120012): n0 (1, 22.8) (24, 30.0 "owner did not answer") (54, 12.1)   n1 (3, 8.6)
N=10,000 (rel-stall-120434): n1 (1, 7.8) (9, 30) (39, 30) (69, 30) (99, 30) (129, 30) (159, 30) (189, 30)   n2 (1, 28.6)   n0 (30, 7.5) (37, 8.3)
```

Each 30 is the RPC's own limit, so at 10,000 node 1's owner was silent for over 200 s. Nodes 3-7 didn't stall. Stack sample of node 0 during a stall, `$R/logs/ownerstall/r0-n0-*.sample`: of 2,236
samples on `b-snowstorm`, 2,216 are in `handle_poll > discover > refresh_conflict_sets`. A plain backlog of 5,000 with no conflict doesn't stall (`rel-stall-120207`), since the cost needs a node that
is idle with open bodies.

**Consequences measured.** Blocks still spread (0.12-0.30 s), since they don't wait for the owner. `getsnowstorminfo` fails, and all Snowstorm traffic to that node waits behind the frame. `stop_node`
took 21.7 s and 25.3 s during a stall, against 0.3-0.8 s normally (`rel-stall-120334`, `-130948`). `inbox_drops` stayed 0.

**By reading only:** polls aren't under the reply limit, so a hostile peer replaying a poll that names open bodies should repeat this cost. My poll replay (below) ran with no open backlog, so it didn't test that.

**Suggested direction.** Refresh once per frame, or only when the sets are dirty. This is core code, so it overlaps the core review. I reached it through the daemon.

## Medium

### N3: a child that double-spends with its held parent is reported as validated and held

**File:** `node/snowstorm_host.cpp:2190-2205` (`TryHold`), `validation.cpp` (`ValidateForHolding`).

A held body isn't in the mempool's view, so validation can't see what it spends, and `TryHold`'s ancestor walk skips held parents (`:2191`).

**Sequence.** The mempool has `L` spending coin `X`. `P` also spends `X`, and is held. Child `C` spends `P:0` and also `X`. `C` is invalid in every state, and the ordinary path refuses it as a conflict.

**Trace.** `review_held_child_double_spends_with_its_held_parent`, `$R/tests/review_unit_cases.inc`, output in `$R/logs/unit-review.out`: `status=4 (held=4) held_size=2`. By reading, a child of two mutually conflicting held parents gets the same result.

**Impact.** No honest node can have `C`, so only a hostile peer can deliver it. Held, it gets voted on and could freeze. The miner's `TestBlockValidity` then fails, the overlay is dropped and the node mines ordinary selection (`node/miner.cpp:566-574`), so no invalid block results. The cost would be
a poisoned overlay for that tip, free to the attacker because `C` can never be mined. I didn't run a network freeze of such a body, which needs a hostile core peer I didn't build.

**Suggested direction.** In `TryHold`, reject a body that spends an outpoint spent by any held ancestor.

### N4: a winner trimmed by the mempool ends in no pool

**File:** `node/snowstorm_host.cpp:2436-2444` (`RunDropStep`), `validation.cpp` (`Finalize`).

The comment says "If it doesn't enter, nothing changes: it stays held". One path contradicts it. `before_mempool_add` ends the held copy, `addUnchecked` runs, then `Finalize`'s `LimitSize` trims the body and returns "mempool full". The frozen body is then in no pool, the overlay is unusable until the tip, and
the attempt is counted as `winners_stay_held`.

**Trace.** `review_winner_trimmed_after_its_held_copy_ends`, with the mempool limit forced by `const_cast` and the winner the lowest fee: `stream=add rem add rem`, `loser in=0 winner in=0 held=0 moved=0 stayed=1`, `bystanders kept=20`. By reading, a floor-fee winner on a full mempool gets here naturally; I didn't run that.

**Impact.** Bounded by the tip. The node's next block falls back to ordinary selection.

## Low

- **N5: a body evicted just before it freezes.** `TryHold` can evict an unfrozen body while the core freezes it, since `is_frozen` is only true after `HandleFrozen`. Unit case `review_evicted_just_before_it_freezes`: `winner held=0 in mempool=0 loser in mempool=1 restricted=0 loser_jobs=0`. Bounded by the tip.
- **N6: a finalized loser is dropped (not reproduced).** `RunDropStep` (`:2378-2406`) has no finalized check before `RemoveStaged`, while `TryHold` (`:2172`) and `ClassifyFailure` refuse a finalized conflict directly. Sequence: `L` is finalized after `W` was held, then `W` freezes. My fixture couldn't finalize `L`
  (`setAvalancheFinalized` returns false, `review_finalized_after_hold_is_dropped` stops there), so this is from reading. It matters only if avalanche finalization runs alongside Snowstorm.
- **N7: a cone larger than `H` leaves its conflict open until the tip.** `conestall --split=3 --n=3000` (`rel-conestall-114058`): 90 s with 3,002 open on the losing side and 128-192 held elsewhere. Unrelated transactions kept freezing, 17 of 17, and the block cleared it. This is the contract's denial row. I'm recording it as a cheap
  way to keep one conflict alive.
- **N8: a lost drop job recovers only on a later freeze.** `m_loser_job_lost` is consumed at `:1921`. Reading only.
- **N9: `ssstate` has no rate limit, and a malformed one costs nothing.** 116,500 messages in 20 s (`rel-ssstate-113543`). An empty payload throws and is caught with no penalty, and extra bytes are ignored. No harm found.
- **N10: unsolicited reply floods carry no penalty.** 340 MB dropped from one peer in 10 s with no disconnect (`rel-replyflood-113618`). The limit does its job, and the peer keeps its slot.
- **N11: flaky tests.**
  - `p2p_snowstorm_hostile.py:348` failed once under TSan, then passed 3 of 3 under TSan and 2 of 2 on the plain build. The assert reads a counter a late answer can already have moved, so this looks like test timing.
  - `feature_snowstorm_conflict.py` failed once under TSan when the bound fired (415 s), then passed 5 of 5 (22 s each).
  - My own `ssstate --secs=15` timed out under TSan 2 of 2, waiting for a later transaction to reach all nodes with 4 silent peers attached. It passed with `--secs=5` and on the plain build. I didn't classify this; slow rounds with many silent peers are the likely reason (`snowstorm.md`, "Silent peers").
- **N12: the freeze rate decays as the frozen set grows, and stopped in one run.** The first review left this collapse unexplained, and it's still unexplained. `rel-layers-124247`, 25 transactions per second with `-snowstormidlepollms=5`: 3,510 batches by t=151 s, 6,104 by 511 s, 6,854 by 1,232 s, then 6,940 from about t=1,800 s to the end at 2,000 s, with the overlay flat at 43,856 while the mempool rose to 49,556. The run ended there, so I can't say whether it would have resumed. A block cleared it. This was on the loaded machine and well into a set no block had trimmed, so I rank it Low until it's measured alone.

## Attacks that didn't work

| Attack | Run | Result |
|---|---|---|
| Flapping `ssstate`, all four flag values | `rel-ssstate-113543`, `tsan-ssstate-123930` | 116,500 messages in 20 s. `getsnowstorminfo` p99 3.0 ms against 2.2 baseline. A later transaction spreads normally |
| Crossing the 7-peer floor with a 2,000 backlog | `rel-floorflap-113837`, `tsan-floorflap-125637` | 93 crossings in 20 s. p99 1.6 ms, max 9 ms. Mempools stayed whole. Neighbours were below the floor, so this tests the gate's cost rather than freezing under flapping |
| Oversized unsolicited replies, kinds `reply` and `reply_diff` | `rel-replyflood-113618` | 170 of 177 2 MB frames dropped, 340 MB. p99 4.1 ms. 30,400 small replies stay under the limit. (The script's labels say `reply_abstain` and `reply_match`; the kinds sent were 3 and 2.) |
| Replayed polls, which the limit doesn't cover | `rel-pollflood-113815` | 16,300 876-byte polls in 10 s, p99 1.4 ms. Next honest transaction unaffected. Quiet node only; see N2 |
| Held-body flood at `H=16` (`-snowstormmaxset=1024`) | `rel-flood-120513` | Bounds hold: held never above 16, `hold_evictions` 53-110, `frozen_conflicts` 0. Freezing slows as in N1, and a later honest transaction did reach all mempools here |
| Shutdown during a drop | `rel-stop-124052`, `tsan-stop-122908` | 2 and 3 stops landed inside a drop, 0.3-0.8 s each. Restart clean |
| Shutdown during an `ssstate` flood | `rel-stopflap-121946` | 3 of 3, 0.3-0.5 s |

**Displacement with the gate off** was tested only through eviction. `FetchBody.displace` is never read, and the core refuses `evidence_gate=true`, so a named displacement can't be sent. Unnamed displacement works as `PlanRoom` says: a body with a higher bid evicts a lower one, the cost `snowstorm.md` line 1159 admits. N5 is the one harm I found.

## Holding set and drop: what held up

- **64-entry bound.** Cone of 5,000 (`rel-cone-122143`): `removed=5001`, `steps=79`, `step_most=64`, done within 0.118 s of the join. A `getblockcount` probe, which takes `cs_main`, stayed at max 9.8 ms against a 15 ms baseline. The sample is small (n=90) because the drop is so short.
- **Lock order.** `RunDropStep` and `TryHold` take `cs_main`, then `mempool.cs`, then journal, then inbox. Log evidence below.
- **Block racing a drop.** `rel-race-114834`, six rounds with `-checkmempool=1`. Rounds 2 and 5: 64 removed at the strike, a block on another node, `stale=1`, mempool consistent. Rounds 0 and 3 struck before the drop began. `lo` and TSan runs passed as well.
- **Reorg.** Same run, rounds 1 and 4, `invalidateblock` then `reconsiderblock`; round 4 right after a whole drop, round 1 before one began. No ghost, no contract error, no stranded body. By reading, the tip section clears holding under the mempool lock at all four tip sites (`validation.cpp:4222`, `:7927`, `:8209`, `:11519`).
- **Variant loser's children.** `rel-variant-112416`, `-112452`, with `--p2pk`: split 5, and split 3 with a child on all nodes (`removed=2`, variant and child; `moved=1`; child fetched again). Same root, clean block.
- **Mining around dropped bodies.** Selection skips the loser and its children (`miner.cpp:685`), by reading and through the block runs. Held bodies enter through `FindHeld`.
- **Contested bound.** `rel-bound-113116`, `-snowstormcontestedbound=1`: both bodies retire, sides keep them, and a block from either side settles all within 0.06 s. This closes the ledger's "wasn't run".
- **A vote admitting without validation.** None found. A fetched body goes through `ProcessTransaction` or `ValidateForHolding`, a winner moves in by `ProcessTransaction`, and the miner's `TestBlockValidity` is a backstop. N3 is a body validated too weakly, not one that skipped validation.
- **`HoldSpaceAvailable`.** At most one per second by reading and counters (21 in about 140 s). It didn't rescue N1, because no room appeared.
- **Outcome of a contest.** Which side wins depends on the transaction IDs and timing, not fee or side size, in these runs: the same setup with other IDs went the other way (`rel-conestall-114437` against `rel-conestall-114548`). `rel-deep-113359`: a chain won from the minority side, with unrelated traffic freezing. Noted, not a finding.

## Earlier findings

| Finding | Status | Evidence |
|---|---|---|
| **B1** recursive destructor | **Fixed, by reading and unit test** | `node/snowstorm.h:67-82` iterates, and the author's deep unit tests pass. My functional reruns passed: 4,633 layers (`rel-layers-122014`) and 6,940 layers with 49,556 transactions (`rel-layers-124247`), each followed by a mined block with all 8 nodes alive. **That's below the old crash at 10,930 layers**, because the batch rate falls off (N12), so the unit tests are the evidence at depth |
| **H1** too few peers | **Fixed** | Floor is 7. `p2p_snowstorm_few_peers.py` passes in all three builds |
| **M1** IBD peer stalls neighbours | **Fixed for honest peers** | READY gate, by reading and through the tests. A peer lying about READY still gets a slot, as the ledger says. I didn't repeat the first review's D=3 run |
| **M2** wrong coinbase holds a block | **Not fixed**, as stated | `OnSealedHeader:872`, by reading |
| **M3** bodies checked under `cs_main` | **Partly** | An invalid body now penalizes its donor (`invalid_body_penalizes_its_donor` passes). Checks are still serial under `cs_main`. No bad-script attacker was run |
| **M4** inbox overhead | **Fixed** | `INBOX_ITEM_OVERHEAD`, `:240`, charged `:781`. Unit test passes. Filling the global cap from many peers remains |
| **M5** flaky block test | **Fixed** | `feature_snowstorm_block.py` passes in TSan, `lo`, control and plain |
| Lows | Not fixed | Includes `EvPeerGone`'s early return, `:1168` |

## TSan

Clean binary: host unit tests (85 s), all six functional tests, and the cases `race`, `flood`, `stop`, `floodstall`, `ssstate`, `floorflap`, `burst`. **No TSan report in any clean run.** Logs: `$R/logs/tsan/r1`, `h2`-`h4`, `c2`-`c6`, `tsan-*`. The failures in that set were assertions and timeouts, not races: see N11.

**Control, stronger than last time.** `$R/tests/tsan-control.patch` seeds three bugs. Run over reconciliation, block, conflict and the `race` case:

| Seeded bug | Detected? |
|---|---|
| C1: unsynchronized read of a hot owner counter in `OnMessage` | Yes, 25 reports in the functional tests, 8 in `race` |
| C3: `SpendsFrozenInput` without its lock | **Only in my `race` case** (`tsan-race-123658`, `__hash_table:1609`, owner against `ssadmit`). Reconciliation, block and conflict missed it |
| C2: `m_holding->Size()` without `mempool.cs` in `OnSealedHeader` | **No** |

So TSan sees hot paths and, under conflict load, the frozen maps. The repo's tests alone wouldn't catch a race on the new holding state, and a rarely run path like C2's still escapes. Read the zero as evidence over the paths these runs exercised, no further.

## Lock order

`$R/logs/lo/r1/edges.log`, with `sync.cpp` logging rather than aborting, over the unit tests and six functional tests, plus `race`, `flood` and `burst` (`logs/lo/lo-*`). All exit 0.

**Inversions:** only the known false `ConnectBlock` cycle, the control mutex against the `TRY` mempool lock (`validation.cpp:6116`, `:7926`, `miner.cpp:295`), and variants through `rpc/mining.cpp:562`, `g_msgproc`, and `ssjob`'s `ProcessNewBlock` (`host.cpp:2536`). Nothing new through the holding set or the drop.

**Owner-lock list, now complete.** What the `snowstorm` thread takes across 7 tests:

`m_admission_mutex` (`:1360`), `m_inbox_mutex` (`:980`), `m_jobs_mutex` (`:827`), journal `m_mutex` (`snowstorm_journal.cpp:72,95,100`), `m_nodes_mutex` (`net.cpp:4438`) then `cs_vSend` (`:4394`) then the socket mutexes (`:1214`, `:4426`), websocket `m_mutex` (`net_websocket_sock.cpp:265`), zstd (`net_zstd_independent.cpp:244`), `cs_totalBytesSent` (`net.cpp:4121`), `cs_args` (`args.cpp:823`), `m_peer_mutex` (`net_processing.cpp:3184`), `m_misbehavior_mutex` (`:3286`), metrics `m_rings_mutex`.

The owner takes **neither `cs_main` nor `mempool.cs`**, which is the property that matters. It does send and compress under `m_nodes_mutex`, so a slow socket is felt there. Snowstorm's leaf mutexes have no outgoing edges other than worker-held `cs_main` or `mempool.cs` into inbox, journal and scheduler.

`m_frozen_mutex` is a `StdMutex`, which `DEBUG_LOCKORDER` doesn't track. By reading, all 8 sites (`:1741,1827,1931,1980,2122,2128,2257,2261`) only touch the maps, so it stays a leaf.

## Test gaps

- No repository test covers variants, the 64-entry bound under load, or a conflict flood above the per-donor limit. `p2p_snowstorm_hostile.py` has no `ssstate` flood.
- No test sends a chained burst long enough to outlast the fetch deadline or the waiting cap (N1, sequence B), or a cone large enough to show N2.
- `feature_snowstorm_conflict.py` depends on timing when the bound fires under a slow build.

## What ran and what didn't

**Ran:** as above. Unit review cases are appended to `src-rel/src/test/snowstorm_host_order_tests.cpp` in my copy only.

**Control builds I made and restored:** `b-tsan/src/lotusd.control`, `b-rel/src/lotusd.noreplylimit`, `lotusd.nodonorlimit`, `lotusd.donoronly`. Clean binaries are back in place and match `lotusd.clean`, and each edited source file was restored from `tests/*.pristine` and compared.

**Exit codes.** Exit 247 is `tt.py`'s wall-clock limit. `rel-layers-124247` shows exit 241 because I killed its Python harness, which was holding 8 GB and spinning, after the block and after all 8 nodes had shut down cleanly in under 1 s. That memory was my harness's, not a node's. Earlier non-zero exits in `logs/case/summary` are script errors of mine, fixed and rerun, apart from the cases cited above.

**Lost:** nothing. All logs and scripts stay in `$R`, outside `/private/tmp`.

**Not reached:**

- No hostile *core* peer was built. Flood sequences submit by RPC to each side, standing for an attacker, and the only hostile polls were replays. N3's network effect and a crafted poll against N2 stayed untested.
- No bad-script attacker for M3, and no stalled-owner memory test for M4.
- N1's path from refusal to stopped cut is reasoned, not traced in the core, and no fix was tried. The control names the trigger for sequence A only.
- A stop during the 10,000-cone stall landed before the stall began (`rel-stall-124602`, 0.7 s), so only 5,000 gives a shutdown figure.
- Nothing on Linux. Off mode wasn't re-run. M1's first-review measurement wasn't repeated.
- N4 wasn't reproduced with a naturally full mempool, nor N6 at all.
