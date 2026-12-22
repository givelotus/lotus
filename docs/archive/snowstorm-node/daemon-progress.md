# Snowstorm daemon integration progress ledger

Uncommitted working ledger. Branch `snowstorm/daemon`, worktree
`/Users/shammah/repos/lotus-snowstorm-wt/daemon`, build `/Users/shammah/repos/lotus-snowstorm-wt/build-daemon`.
Base: `9f26f7c0e1` (V2 stack tip). Core: `78b6974c1b` tree `91efc21ac4` under `src/snowstorm`.

## L0 core import
- `4b20b92a41` exact copy of `src/snowstorm` from `78b6974c1b` (tree hash equal), plus the 10 CMake lines.
- Base and core live in different git object stores; the tree was brought over with `git archive`, no fetch.

## L5/L3 commitment function and journal
- commitment = consensus Subtree A via an owner-only Merklix store; unit tests compare with BuildTxSubtreeA.
- journal in `node/snowstorm_journal.*`; sink pointer in CTxMemPool; `MempoolTipSection` RAII in validation.cpp.
- Not unit-tested: mint-only transactions (synthetic input key); a V2 mint needs a full native tx to serialize.

## Host, wire, net hooks, Stage C test (first pass)
- Host: `node/snowstorm_host.cpp`; wire: `net/snowstorm_net.*`; policy: `node/snowstorm_policy.*`; RPC `getsnowstorminfo`.
- Decision: bodies admitted by a dedicated serial worker through ProcessTransaction, not QueueTxForAdmission (daemon-boundaries §3). Exactly-once by construction; cost: script checks under cs_main, serial. Reversible.
- Decision: `-snowstormexclusive` default on (no ordinary tx announcements to Snowstorm peers). Reversible.
- Decision: -snowstorm refused outside regtest.
- Stage C test passes: `test/functional/p2p_snowstorm_reconciliation.py`.

## Stage D: mining, receipt, restart, reorg
- `04241b6588` miner on frozen overlay with fallback; `e42ca0ee67` sealed-header receipt, parking, pending-block set; `ee65ac5f2a` test `feature_snowstorm_block.py`, passes.
- Decision: block built on the newest usable overlay only; getblocktemplate shares this; `node/mining_pool.cpp` still uses ordinary selection (not gated).
- Decision: no peer penalty for an invalid rebuilt block.
- Decision: low-work check added only on the Snowstorm path; pre-existing finding left for the off path (§16 risk 6).

## Hostile peers
- `p2p_snowstorm_hostile.py`: test peers forward real frames and rewrite body answers. Malformed frames: disconnect. Other wire version or unknown kind: ignored by the core.
- OBSERVED: with D=3 (k=3, threshold=3) one lying path stalls honest nodes for the rest of the tip: bodies in "open" don't move until the round ends and the round can't end without that vote. 6 txs on node 0: [6,1,1] after 10s, and no change after the lies stopped for 20s, because the victim's failure marks last the tip. A new tip recovers everything in under 0.1s. Vote-rule limit; logged, not asserted.

## Scenarios
- `feature_snowstorm_scenarios.py`: off node, divergent sets, late arrival, chains, conflict, competing block while parked, journal overflow, capacity, parallel admission on and off, eviction.
- OBSERVED conflict (2-3 split): unrelated tx freezes (size 1, one root), both spends stay put, round stays open; a later tx reaches all mempools but doesn't freeze on that tip. A frozen-set block leaves the conflict, an ordinary block settles it. anomalies=0, local_rejected=1 per node.
- OBSERVED capacity: M=16 and 40 txs on node 0: 16 frozen and spread, 24 untracked at node 0 only; blocks take 16 at a time.
- Frame types were reported as "*other*" on receipt; they're now known types, and the earlier assertion that no frames crossed was vacuous until this fix.

## Measurement
- `contrib/bench/snowstorm/measure.py`. Ordinary mode is the baseline.
- SUPERSEDED: the numbers in the next line were taken with the framework's `-checkmempool=1`, and before the serve-drop fix. See "Scaling, 2026-11-02".
- 5000 txs: frozen in 17.5s on all five, one root; ordinary 12.0s. 20000: not spread or frozen in 300s, 414 frozen, ordinary 255s. Core traffic varied 13.5-132 MB between two 1000 runs. Load average 13-37 throughout. Non-waiting owner samples at 8000 txs are mostly `recompute_candidate`, under a weak profile (about 150 busy samples).

## Scaling, 2026-11-02
Status: stopped by the 02:15 crash. Not resolved. The raw JSON, profiles and traces under `/private/tmp` are gone; figures below are from notes in the session transcript. All were on a loaded machine (load 18-30), and Jetsam events began at 01:57, so `ss50k` ran entirely under memory pressure. Transactions are MiniWallet OP_TRUE spends with no signature checks, so validation cost is understated. Everything here predates `ssstate` and the other review fixes, so rerun before relying on it. The coordinator has said not to run the 20,000 burst yet.

Tool: `contrib/bench/snowstorm/measure.py` (`-checkmempool=0 -debug=0` unless `--framework-checks`, `--series-seconds`).

Causes found, measured:
- Test shape: with the framework's `-checkmempool=1`, 98% of the admission thread is `CTxMemPool::check` in both modes (ordinary 4451/4515 samples, Snowstorm 14524/14678). This explains the earlier 255-466 s. Without it, ordinary: 5000 in 1.28 s, 20000 in 3.31 s, about 11 MB.
- The serial worker is not the bottleneck here: 0.3-0.4 s busy for 20000, lock wait about 0. That is with no signature checks.
- Host, fixed: node 0 silently dropped body requests over the per-peer allowance (`serve_dropped` 18451). Requesters hit deadlines, marked not_found, and held divergent sets until the tip. That produced the deadlines, the two roots and traffic proportional to stuck time (2.6-11 GB, about 9 MB/s per node while stuck). Fixed in `f08bfdc0e0`. Queue overflow (81 refusals) fixed in `55f8083dda`. `fdd0ecd3fc` stops counting an owner stall as a donor's missed deadline, though the trigger was mainly the profiler.
- `sample` suspends the target, so the "13 s apply" was an artifact. Unprofiled maximum apply is 60-87 ms.

Results after those fixes (one tip, one origin unless stated):
| Burst | Frozen | Mempools | Core bytes |
|---|---|---|---|
| 5000, 3 runs | 0.885, 1.419, 1.719 s | same | 10.5-14.3 MB |
| 20000, 4 runs | 7.85, 10.0, 27.4, 161 s | 5.4, 7.9, 24.2, 24.0 s | 55, 66, 200, 300 MB |
| 20000, 5 origins | 12.8 s | 9.1 s | 58 MB |
| 20000 at 2000/s | 10.96 s, admit-to-freeze p50 0.93 s, 123 epochs | 10.94 s | 68 MB |
| 50000 (under memory pressure) | not in 400 s; [3937,3937,37297,3937,37297], 2 roots | 278 s | 1.26 GB |

So the `f08bfdc0e0` message's 7.9 s is the good end of a wide spread; `71378a9b31` records that.

Still open: the slow runs. Evidence from the 50000 series, which has the new fields; 161 s at 20000 has the same shape in fewer fields:
- Time goes in plateaus between epochs, not in body transfer. Receivers hold 3937 bodies for about 190 s while node 0 holds 50000, because bodies aren't advertised until a cut selects them. Then 46000 spread in seconds.
- During a plateau nodes sit one epoch apart: frozen [41,41,1744,1744,41], and each node keeps spending about 0.6-0.85 of a core with run length near 0, no records, no fetches, no deadlines, no budget abstentions.
- Each node's sent counts show abstain_behind_epoch dominating (87422 sent, 13852 received by node 1), then matches.
- Hypothesis, not traced: as in the conflict stall, at K=4 a=3 a 2-3 split over epochs leaves items at 2 yes, 2 no, which moves nothing and gives no root a=3 matches. A node ahead has too few peers answering at its prefix. It resolves only by chance. v5.1 §6.11 catch-up exists for this case (its own text says no simulation supports it).
- Traced runs to confirm it were queued when the machine crashed, and never ran. Paging may also have stretched the plateaus. Repeat on a quiet machine, with `--series-seconds=2`, before believing any of the slow figures.
- 50000 also showed `inbox_drops`=961 on node 1, with the slowest poll at 339 ms for 765 KB. Not investigated.
- Not run: ordinary 50000, and the post-fix 20000 profile.

For the node implementer (no `src/snowstorm` edits made):
- `recompute_candidate` runs every round, O(n log n) with `items_.find` in its comparator: 81% of owner busy samples (1094/1351) at about 8665 items, stuck, pre-fix.
- Peeling, pre-fix profile: `run_peeler` 724/1099 busy samples, `stage_append`/`reconstruct_raw` 548, `ScheduleIterator::next` 481, `handle_poll` 612, `handle_fallback` 274. Sampling perturbs these.
- Rounds have no pacing beyond RTT: about 2000 rounds/s per node during a conflict stall, about 3 MB/s.
- `sizing_builtin.h`: 48.8 KB polls (about 1740 cells) against a median difference of about 2100 in the stuck state.
- Plateaus as above.

## Crash, 2026-11-02 02:15
- `/Library/Logs/DiagnosticReports/panic-full-2026-11-02-060442.0002.panic`: watchdog timeout, 94 s without checkins, compressor at 100% of its segment limit, 49 swapfiles. Panicked task: `com.apple.Virtualization.Virtual`.
- Jetsam reports at 01:57, 01:58, 01:59, 02:07, 02:15, resident memory per process name: `sort` 78-104 GiB, `test-v2-run3` 72 GiB (until 01:59), `acc` 24 GiB (02:15), Virtualization 13.7 GiB, `node` 11-14 GiB. All `lotusd` together, every lane's: 2.4-5.4 GiB. All `Python`: about 1 GiB.
- This lane at 02:15 had five idle nodes and measure.py signing 50000 transactions. Largest `lotusd` then 317 MiB, largest `Python` 115 MiB.
- The 20,000 runs: peak RSS per node 314-422 MiB post-fix, 646 MiB worst with framework checks. Not a large user, and the 11 GB was traffic over time, not held memory. Limits: RSS and Jetsam `rpages` exclude compressed pages, and two stuck runs reported less RSS than a 5000 run, which suggests compression, so these are lower bounds. Host queues are capped at 128 MiB inbox plus 8 MiB outbox per peer, per node. Peaks are sampled every 0.25 s or more.

## Review fixes, 2026-11-02 (`daemon-review.md`, covers `e1efe31073`)
- B1 `11d6a34344`: the frozen layer's destructor hands links back to a loop through a thread-local, with no use-count read. 262,144 layers free on a 64 KiB stack from the head, from a reader's view, and with another holder keeping half. Against a defaulted destructor those three crash; the walker case passes either way. Freeing under `cs_main` on the miner path stays O(layers), bounded by M; not timed.
- H1 `db7ad096de`: exclusive relay only at 3 or more peers. Falling below announces unfrozen transactions on the job thread, and a body admitted below 3 is announced on. `b27c5a09e5` added what that left open, found by the test: a neighbour at 3+ still sent a leaf nothing, and a leaf can't learn from polls once prefixes differ.
- M1 `b27c5a09e5`: new `ssstate` message (past IBD; relies on reconciliation). No host counts a peer until both sides are past IBD. Decision (reversible, wire is unreleased): a new message, because core's D and K have no other way to exclude a peer and `pollable` can't change after connect.
- M3, part `09c3d75fe5`: a body failing consensus discourages its donor. Still serial under `cs_main`: moving script checks off needs the staged admission path, not a small change. Costly valid scripts remain possible.
- M4 `098570bc89`: each inbox item charged its own size plus allocation overhead. Not done: 8 peers can still fill the global cap and drop an honest peer's frames.
- M5 `e511d400a9`: compares with a snapshot before the block.
- M2 not fixed. It needs the pending-block entry to remember the first coinbase, and a different copy to clear the pending mark and fall back, or the v5.1 §1.5(10) rule. Non-default today: the park default is 0.
- Not fixed, from the Low list: everything. X1 is a base finding. The freeze-rate collapse past about 10,900 layers is unexplained, and B1's fix doesn't address it.
- Not rerun on these commits: TSan, lock order, `ENABLE_SNOWSTORM=OFF`, Linux.

## Traced stalls, 2026-11-02
Traced with `-snowstormtrace` and core counters. Observations stay in test logs, not assertions, until the core updates (`9832b25c80`, `13387cb6a9`). Trace logs are lost; the two log lines below reproduce.

D=3 lying path:
- Victim: after withhold or not_found from all 3 paths the record ends, with items=0, records=0, probation=1, and `unavailable_` holding (peer,id) for all three. Discover row 7 needs a usable donor (`node_recovery.cpp:110`, `:17`), so it never refetches, even after the lies stop.
- Honest node 0: 7350 rounds in 29 s, 2 matches and 1 diff per round; k=3, a=3 clears the root run each round, so no freeze and no cut. Five bodies stay open and unadvertised: [6,1,1,0].
- A new tip recovers: all held at 0.00 s, frozen at 0.20 s.
- v5.1 doesn't change this. §7.3 marks last until tip, and §8.1 says at K=3 one silent peer blocks success. It is specified behaviour.
- K=4 now in the test: honest nodes hold [6,6,6], froze [6,6,6], victim holds 0.

Conflict, 2-3 partition:
- Epoch 1: every node votes its own spend out, freezes the unrelated transactions, local_rejected=1.
- Epoch 2: the cut returns retired bodies with fresh state. Majority nodes see yes=2, no=2 of k=4, so no count moves and matches stay at 2 < a=3. Minority nodes see no=3, go out, W empties, an idle cut returns it, repeat: this run logged (8697,17394) and (8797,17596) cuts and root changes in 2 s against (0,0) on the others. Replies are all diffs, about 8k frames/s per node. A later transaction spreads but can't freeze.
- A block with ordinary selection settles it.
- v5.1 would change this: the holding set (§1.5.11) tracks both bodies, conflict-set voting (§8.2, §8.5) picks a side, §1.5.12 drops the loser after Frozen, §6.11's behind row flips and freezes the winner. It needs the core update and a host holding set, which doesn't exist yet. Partial denial stays a stated failure (§13), and a side frozen on both stays split until the tip.

Other decisions in this stage: `-miningpool` is refused with `-snowstorm` (soft off, error if both), and the mempool's own template is skipped while the host runs (`b7d0e5c7db`). Mint-only bodies are refused by identity, so the synthetic key is reachable only by a no-input legacy transaction (`b9e064942f`). IBD test `c762a1fc2e`, reworked for `ssstate`.

## Core v5.3 import, 2026-11-02
`3475def181`: `src/snowstorm` is an exact copy of `7cb02b243c` (tree `3ab8e0f646`). `evidence_gate` off. `git archive` keeps old mtimes, so touch the tree or ninja links stale objects. The host compiled without changes. It ignores `HeldEvictable`, never reports `held` or the new refusal reasons, and sends no `HoldSpaceAvailable`: §1.5 items 11 and 12 (holding set, bounded loser drop with `loser_step_pause`) are not built. `TX_CONFLICT` still maps to `refused/context`.

Tests on this core, one run each unless stated:
| Test | Result |
|---|---|
| `p2p_snowstorm_reconciliation.py` | pass |
| `p2p_snowstorm_hostile.py` | pass |
| `p2p_snowstorm_few_peers.py` | pass, 3 of 3 |
| `feature_snowstorm_block.py` | FAIL, Q22: first freeze, `test_block_on_overlay` |
| `feature_snowstorm_scenarios.py` | FAIL, Q22: `scenario_competing_block_while_parked`; the rest pass on a scratch copy with that one case removed |

Neither failing test was weakened. Stages of the block test after the first freeze haven't run on this core.

Q22, measured with an all-honest mesh and 6 transactions, one peer that can't vote: 4 nodes with no leaf froze all in 1 s. The same 4 with a leaf on node 0 stayed at frozen 1 for all 20 s: node 0 has K=4, the leaf's slot is terminal (behind-epoch abstain), so y is at most 3 and all items go OUT, W empties, it cuts again: 75863 cuts, 151502 root changes in 20 s on node 0, counters past 44000 on its K=3 peers. 8 nodes with a leaf (K=7-8) froze all in 1 s, so the K=7 peers there weren't stopped. Round tracing wrote 773 MB in that 20 s run, so use it only for short runs.

Stall logs compared with the old core:
- D=3 lying path: honest spread improved from [6,1,1] to [6,6,6]. Still frozen 0 and the victim holds 0, including 20 s after the lies stop. A new tip still recovers: held at 0.06 s, frozen at 0.12 s.
- One lying path at K=4: got worse, Q22. Froze [6,6,6] before, [0,0,0] now.
- Conflict: holders unchanged, [T,T,F,F,F] and [F,F,T,T,T], because the host doesn't hold. Churn now on both sides: about (7400,14800) cuts and root changes in 2 s on the minority, (4100,8200) on the majority, which was (0,0). A later transaction now gets past the open conflict: all five hold it and froze 2 within 5 s, where it spread but stayed at frozen 1 before. The conflict itself stays open until a block, as the host doesn't hold.

## `ssstate`, a host message with no contract text
New wire behaviour from `b27c5a09e5` (M1, H1). It belongs to the host, not the core, and the wire is unreleased, so it can change. For the reviewer to check against `net_processing.cpp` (`SNOWSTORM_MSG_STATE` handler) and `node/snowstorm.h`.
- **Form.** Message name `ssstate`, one byte of flags: `SNOWSTORM_STATE_READY` (1), past initial block download; `SNOWSTORM_STATE_EXCLUSIVE` (2), relies on reconciliation and wants no ordinary announcements. Other bits are ignored. A short payload is a deserialization failure, handled as any other message's.
- **Who.** Only between peers that negotiated the Snowstorm feature, as for the other Snowstorm messages. From a peer without the feature it is ignored. Sent whenever the flags change, at most once per `SendMessages` pass per peer.
- **Bounds.** One byte, no allocation, per-peer state only: two booleans. No reply and no queue. The rate at which a peer can change the flags is limited only by ordinary message handling, and each change is a store.
- **What it does.** READY is sticky: the host learns a peer only once it has said READY and this node is past IBD, and neither is undone, because the announcement can't be. EXCLUSIVE toggles: relay skips ordinary announcements to a peer only while it says so. A node says EXCLUSIVE only with 7 or more eligible peers.
- **What a lying peer gets.** Saying READY while in IBD: it is sampled and answers badly, which is what any bad voter can do, and it gets one slot. Never saying READY: it isn't a voter here and gets ordinary relay, as a node without the feature does. Saying EXCLUSIVE falsely: it receives fewer announcements, which harms only itself. Saying not-EXCLUSIVE falsely: it gets ordinary announcements, as any ordinary peer can.
- **Unverified.** No hostile test sends flapping `ssstate`. A peer's flags aren't checked against anything, and can't be.
- **History.** `bfd238a271` added a third bit, "has enough peers for rounds", and left silent peers out of the core. `8ba132375c` removed both once v5.7 said a node below the floor keeps answering. It was never published.

## Holding set and dropping the loser, 2026-11-02 (§1.5 items 11, 12, against core v5.3)
Status on `8ba132375c`, core `f9d43dac78`: built and tested, not yet reviewed under TSan or for lock order. Choices to review: a variant loser's children are dropped too; `HoldSpaceAvailable` for the script budget is timed at most once a second in the owner loop; a body conflicting with something finalized stays refused. No stress test of the 64-entry bound beyond the `loser_step_most` counter.

## Core v5.7 import, floor of 7 and reply limit, 2026-11-02
`ba323c9d89`: `src/snowstorm` is an exact copy of `f9d43dac78` (tree `979cc57551`, compared), tree touched so ninja rebuilt. Tip for review: `8ba132375c`.

**Floor.** `MIN_PEERS_TO_RECONCILE` is 7, and ordinary relay is on below it. Per §8.1 a node below the floor opens no round and keeps answering polls, so the host gives the core every eligible peer. One lost link stops rounds only on its two ends; one crash in a mesh of exactly 8 stops them on all seven others.

**Reply limit (host rule, `TakeReplyBytes`).** Inbound core replies (`reply_match`, `reply`, `reply_diff`, `reply_abstain`, `repair_reply`) per peer: 1 MiB/s, burst 4 MiB (two messages of `MAX_MESSAGE_BYTES`, 2,097,152). A fallback reply can't exceed that message limit at any M, so one always passes from a full allowance: at M=65536 one every 2 s, two in a row. Seven peers at the limit bring about 7.3 MB/s, about a quarter of the 30 MB per owner-second worst case. A dropped reply counts as late: the peer loses its slot and isn't punished. Counters `replies_over_limit`, `reply_bytes_dropped`. Polls aren't limited by this. D peers can bring D times the rate, so all-hostile K=37 could still fill the thread. The rate isn't measured against honest traffic, which the burst trace should check. Unit test only.

**Tests changed for K of at least 7.** Reconciliation 5 to 8 nodes. Hostile 5 to 9 (7 honest, victim, spare). Block 4+leaf to 8+leaf. Scenarios 5+off to 9+off, because several take one node away and expect rounds to go on. Few-peers 5 to 9, rewritten across 7 both ways, 7 to 6 on one tip, coming back, one lost link. Conflict is 8 by default, 5-3 and 3-5. `measure.py` default 8. Unit `OrderSetup` has 9 fake peers.

Results on `8ba132375c`:
| Test | Result |
|---|---|
| few_peers, reconciliation, hostile | pass, 1 run each |
| conflict, 8 nodes, K=7, default derived bound | pass, 3 of 3 |
| conflict rate, 8 nodes, derived bound (69) | 12 of 12 |
| conflict rate, 8 nodes, bound 30 | 11 of 12; test `--contestedbound=30` fails |
| conflict rate, 9 nodes, K=8, derived bound (43) | 9 of 12; test `--meshsize=9` fails at its third repeat |
| conflict rate, 9 nodes, bound 1000000 | 12 of 12 |
| block, 8+leaf | pass, 2 of 2 |
| scenarios, 9+off | pass, 2 of 2 |
| unit: Snowstorm, V2 | pass |

**Unresolved is the bound firing, not a stall of the rule.** Nodes keep their sides and show both bodies out for the tip, as §8.5 has it; what the next block does in this state wasn't run here. Regtest rounds take milliseconds, and with a large bound every try resolves.

**Q22.** Block and scenarios failed on v5.3 at K=4 and 5. Moved to the floor's meshes, they already passed on v5.3 (`r3-*`, one run each), since `t_in` was below K at K=7 and 8, and they pass on v5.7, where `t_in` is `a` (5 and 6). So nothing on the 8-node mesh still fails from Q22. A 4-node chain probe on 8 nodes (`probe-r4-8.log`, one run) ended with all at 4, unlike the v5.3 stuck split at 9 nodes; root changes still reach about 500 on the nodes that started without the chain, so the chain case isn't shown settled in general. Conflict's descendants case still compares mempools, not roots.

v5.3 results in earlier sections, and 4- and 5-node evidence, are history.

## K=37 and the 9-node bound, 2026-11-02 (tip `27ead7fd82`, core `f9d43dac78`)
**K=37, 38 nodes,** `contrib/bench/snowstorm/conflict_k37.py`. Default bound (30): 26-12 30 of 30, 19-19 29 of 30, descendants and next block 6 of 6. Bound 1000000: 10 of 10. Traced: median 3 rounds, at most 15, from clock to a node's first FINAL. The one miss (`k37-run7.log`) had no trace, so its cause isn't known. RSS about 11 GiB, needing `--light` (`-avalanche=0` saves 3.8 MB per peer), `MallocSpaceEfficient=1` and `MallocNanoZone=0`. Both spends are offered on the formed mesh inside `-snowstormmincutms=1000`, as a parted start resolves during the join at lower K and isn't K=37 evidence. `-maxconnections=64` stops all connections on this tree; unexplained, not looked into.

**9 nodes, K=7 and 8: cause confirmed.** Rounds on loopback take about 0.4 ms. In a failed try the bound (69 at K=7, 43 at K=8) fired on all 9 nodes within 105 to 176 ms of the first clock, with every slot voted, so no peer was silent. With bound 1000000 the same tries resolved at 190 to 320 rounds and about 110 to 175 ms. Ordinary tries take 6 to 17 rounds. Reproduced with a link-at-a-time join: 19 of 24, every miss a 6-3 try and the same try numbers in repeat runs. A parallel join gave 40 of 40, so `r4-rate9` must be repeated with that join. Logs: `scratch/daemon/trace-b9-*` with `.log` and `.summary.txt`.

**Next block after a miss, 5 of 5.** Its first block carried the miner's own side. All 9 nodes then held neither body, no held body and no marks' effect on later spends; the next block carried neither. So recovery is clean, and the miner picks the side.

**`contested_min_time` of 2 s, scratch** (`scratch/daemon/q-bound-floor.patch`, not committed, bound unchanged): 9 nodes 24 of 24, floor held 3245 checks, 0 fires. K=37: 30 of 30, floor never reached.

## Slow join, K=37 hunt, `-maxconnections`, burst, 2026-11-02 (tip `651ac0ebbf`, core `f9d43dac78`)

**Link-at-a-time join in a committed test:** `test/functional/feature_snowstorm_conflict_slow_join.py` (`b7ac06b0a3`), not marked as expected to fail. Fails on this core: tries 2 and 10 of 12 unresolved (`scratch/daemon/r6-slowjoin.log`). It must pass on the v5.9 core.

**`-maxconnections=64` stopping all connections: base behaviour, not fixed.** `nMaxInbound = nMaxConnections - m_max_outbound` (`net.cpp:2040`, 2020; the WS path at `:1397` copies the formula). `m_max_outbound` is 16+2+feeler+avalanche 150 = 169, so a limit up to 169 with avalanche on leaves 0 inbound. Tested: 64 gives 0 peers, 64 with `-avalanche=0` connects, 169 gives 0, 170 and 200 connect.

**K=37 hunt.** The harness logs every node's state on a miss and has `--stop-on-miss`. No floor, 19-19: 55 of 56, miss at #55 (`k37-hunt-1`): bound 30 fired on all 38 after exactly 30 rounds, 320-440 ms on most nodes, up to 2.4 s on some; all slots voted, none silent; one body 0/37 and FINAL-out within 2-3 rounds everywhere, the other split bimodally (29/8 stable on some, 4/33 on others). With the 2 s floor patch (scratch): `k37-floor-200` 120 of 120, stopped at 120 by running out of coins, not by a failure, and the floor never held; `k37-hunt-floor` missed on try #0 (refused=7, start [26,12], slower rounds), the bound firing by itself at 2006-2535 ms, floor never holding, both bodies near 0/37. The floor doesn't address that case. Rates too low to show the floor helps at K=37: no floor 2 of 86 19-19 tries, floor 1 of 151.

**Burst, 8 nodes, K=7, one run per row, machine shared.** `scratch/daemon/b{5,20}k-*.json`.

| Run | Submit s | All mempools s | All frozen s | Roots | Replies over limit, all nodes | Bytes dropped |
|---|---|---|---|---|---|---|
| 5k-1 | 0.885 | 1.35 | 1.358 | 1 | 0 | 0 |
| 5k-2 | 0.917 | 1.338 | 1.648 | 1 | 0 | 0 |
| 20k-1 | 3.199 | 6.451 | 12.768 | 1 | 0 | 0 |
| 20k-2 | 3.077 | 5.637 | 12.563 | 1 | 0 | 0 |
| 20k-3 | 2.98 | 5.83 | 11.383 | 1 | 46 | 10.87 MB |
| 20k traced | 3.388 | 5.738 | 7.279 | 1 | 1 | 130,634 |

All mined in the next block, spread under 0.25 s; no inbox, outbox or serve drops. **Honest traffic reaches the reply limit** in 2 of 4 20k runs. No loss of resolution visible, but 1 MiB/s with a 4 MiB burst (2 x 2,097,152 in the code) doesn't cover honest bursts of this size on loopback.

**Epoch split at K=7:** seen, and it costs seconds, not a stall. Nodes sit at most one epoch apart in plateaus of 2-6 s. In 20k-2 node 1 stayed one epoch behind from about 4 s to 12 s and sent 27,422 behind-epoch abstains, against 500-1,600 on a node keeping up. It caught up by itself. The 161 s plateau of the K=4 runs didn't recur in these 4 runs, but see the later section: 33 s in 10 more. Rounds in the traced run (`b20k-traced-2-rounds.txt`, sampled): a burst freezes in 3-4 large epochs, rounds reach 100-390 ms at those sizes, terminal slots are all behind-epoch abstains. Epoch sizes in that run were odd: frozen went 5617, 5618, 12269, 20000, so one epoch froze one body.

**Trace stalled the owner.** With `-snowstormtrace` a 20k burst failed at "Snowstorm owner did not answer" (`b20k-traced-1.log`): `TraceRound` copied stats on every core call. Bounded in `d58baa3f17` to 20 times the last look's cost; the same run then passed, 7.3 s. Trace lines are samples at large sizes. Runs before this commit with trace on and large sets are affected; the K=8 and K=37 runs held few bodies.

## Why K=37 misses, reply limit raised, 2026-11-02 (tip `e634c21939`, core `f9d43dac78`)

**Reply limit** now 2 MiB/s and 8 MiB (`e347ddcb52`). 10 runs of 20k: 1 went over (`r2-20k-2`: 11 replies, 2.55 MB dropped). `reply_bytes_peak_second` (`e634c21939`) on the last 5 (`r3-20k-*.json`), none over: up to 4.9 MiB in one second from one peer, against 2 MiB/s and 8 MiB. Not raised further.

**Epoch split at K=7 is slower than the first 6 runs showed.** All frozen in the 10 runs: 33.4, 11.7, 6.8, 11.6, 26.6, 19.4, 15.2, 17.5, 17.6, 10.0 s. `r2-20k-1`: 3 of 8 nodes one epoch behind from 16 s or before to 33 s, with nothing to do on the 5 ahead. Same shape as the K=4 plateau. Not traced to a cause.

**Two kinds of miss, both from FINAL-out of a body before peers have cut it.** A peer that hasn't cut a body votes NO. No >= a takes FINAL-out 2 or 3 rounds at K=37. The body comes back only at the node's next cut. FINAL-in needs yes >= 31 of 37, so 7 voters out stop it. Peers: all 38 nodes report 37, K=37, 2 bodies, epoch 1, in both kinds. Nobody disagrees on the set. All hold both bodies within 6.2 ms (kind 1).

Kind 1, `k37-miss55-table.txt`: most nodes vote 31/6 then 29/8 on one body, loser 0/37. Early rounds run about 2 ms and peers cut over about 16 ms (p10-p90). 4 nodes took it out in 3 rounds and 2 more preferred out. Then 29/8 is stable, not silence: the in-counter reached 24, no run. Bound 30 fires at 320-440 ms, before the out nodes' next cut at +992 ms. Winner's early-outs by try in `k37-hunt-1-why.txt`: 0 in nearly all of 54 hits. Try 0 had 8 and recovered, as its other nodes were waiting for the second body's cut at +1 s, at 100 ms rounds.

Forced (scratch `q-force.py`, `km-*.log`): 8-12 nodes forced out at their first scored round, 6 tries each, 1 s unless stated.

| Config | 30 rounds take | Next cut | Resolved |
|---|---|---|---|
| none | about 0.3 s | 1 s | 0/6 |
| rounds at least 20 ms | 0.6 s | 1 s | 1/6 |
| rounds at least 50 ms | 1.5 s | 1 s | 6/6 |
| rounds at least 100 ms | 3 s | 1 s | 6/6 |
| floor 2 s | 2 s | 1 s | 6/6 |
| rounds at least 50 ms, cut 3 s | 1.5 s | 3 s | 0/6 |
| cut 0 | | at once | 6/6, but first looks unclean |

Kind 1 is bound against next cut, not RTT alone. Pacing rounds is a proxy for RTT, which doesn't slow replies.

Kind 2, `k37-hunt-floor-table.txt`: no body ever gets a majority, peaks 0-11 yes. Nodes cut in groups apart, each polling peers whose cut has passed or not come, all out in 3 rounds, again at each cut, every 1 s, phases fixed. Bound fires at 2-2.6 s. The floor doesn't help: holding it to 2 s leaves the same cycle, and it fires at the floor or after. Seen: `k37-hunt-floor` #0, `kn-fresh-1` #0, `kn-floor-200` #0 and #105. p10-p90 first-active spread of misses 78, 265, 993 ms, hits median 11.6, max 35.9.

First-try: CPU at K37MEM start 594, 674, 551% missed; 161, 255, 206, 210, 209, 202, 237, 283% didn't. So startup load, 3 of 3 against 0 of 8. `refused=7`, `start 26-12` isn't it: it also passed. #105 had 136% before it, load from other work not recorded per try.

200 tries, coin fix `ed34efc78d`: floor 2 s 198/200, both misses kind 2, floor held only in those two. Rounds at least 100 ms, no floor 200/200, spread about 101 ms.

## Burst plateau traced, 2026-11-02 (tip before core import, core `f9d43dac78`, scratch `q-rounds.py`)

20k, 8 nodes, K=7, load average 11-37 recorded per run in the JSON. **Catch-up doesn't run: `catchup_rounds` and `prefix_isolated_rounds` 0 on all 8 in all 16 traced runs.** Its triggers can't fire here: peers ahead retain each overlay and answer a behind node's polls from the historical state, so it draws no `prefix_mismatch`. `behind_epoch` is what a node ahead draws, and its wait is 60 s. Those ahead idle because they have nothing left, and they do answer.

**The behind nodes hold the same root and are stuck on run length.** In the plateau of `r2-20k-1`: 3 nodes at prefix `53bdca87`, working root `d35dbbdb` as everyone, active 8,715, run 0-5. Rounds are cleared by timing: in `p-20k-3` node 0, period-2: duration 3 ms, y=0, all 7 unanswered; doubled to 6 ms, y=6; halved to 3 ms, y=0. Most replies come at 4-9 ms; some rounds in under 1 ms, and N follows those. So §6.9's halving plus low estimates drops under the reply time, and a failed round clears the run. Not form 2: no retired bodies, no out, same root, cut 0.

**Test with a scratch 30 ms floor under round duration (`SS_MIN_DUR_MS`, alternated with stock, `f0-*`, `f30-*`):**

| | All frozen, s | Failed rounds on sets over 500 |
|---|---|---|
| stock, 5 runs | 7.9, 10.9, 12.8, 36.0, 88.0 | 31-36% |
| floor 30 ms, 4 runs | 5.2, 6.7, 7.0, 7.7 | 9-20% |

One further floored run failed: `f30-20k-1`, one node's owner stopped at epoch 11, 8,566 candidates, answered no RPC for 30 s, while the other 7 reached 20,000. 1 of 5 floored, 0 of 21 stock. Whether the floor causes this isn't known. Stack wasn't sampled and the directory was removed. See N2.

## K=37 cut tests, core imports, Lows, 2026-11-02 (core `02b16de939`, then `e8775125b4`)

**Correction to "Why K=37 misses".** "29 below the gate means stuck" was incomplete. The contract author was right: root-run streaks with match >= 23 reached 10-13, and mean voted falls from round 12 (37 to about 29-35). Held at 29/8 it would freeze in 11 rounds. Why voted falls isn't proven beyond what's below.

**The author's account, as a scratch switch at `node.cpp:155`, `:180`** (`scratch/daemon/lotusd.k37`, core `02b16de939`: `min_cut_interval` applies only to a cut returning no body). 38 nodes, K=37, 19-19 unless noted, loads 20-120:

| Cell | Stock 1000 | Patched 1000 | Cut 0, stock |
|---|---|---|---|
| Exactly 8 forced off, floor 0, pace 0 | 3/7 | 7/7 | |
| Exactly 8 forced off, pace 3 s | 0/7 | 7/7 (3.2 s) | |
| Exactly 12 forced off | 1/7 | 7/7 | |
| Exactly 12 forced off, pace 3 s | 0/7 | 7/7 (3.2 s) | |
| 200 tries, unforced | 197/200 (v5.9) | 199/200 (v5.9, the miss is #0) | 200/200 (50 near-even, 47 within 1) |
| 12 fresh starts | 3/11 (earlier run) | 12/12 (v5.9) | 12/12 (3 near-even) |
| Trickle during the split, 40 tries | 36/40 | 40/40 | 40/40 (25 near-even) |

Earlier forced runs picked 7-9 nodes by pid, so they weren't comparable: the first read f3-base 5/6 on 7 forced. The prediction was base 0/6 and patched 6/6, and exact forcing gives 0/7 and 7/7. The 3 s cell doesn't fail, so the account stands on these runs.

Cut 0 mostly lands uneven: most tries read 38-0 at the first look. Sending the two spends raw, in parallel and with no change to the interval, gave 47 of 200 within 1 of even, and all 50 with each side at 15 or more settled. Median settle over the 200 was 0.01 s, max 0.20 s.

**Floor at cut 1000, stock, 200 tries:** `contested_min_time` 0: 198/200 (misses #0 refused 12, 7-31; #182 19-19). 0.5 s: 200/200. 2 s: 200/200. Settled about 1.0 s (max 1.9 s) in all three, so the floor doesn't set the settle time here. 2 misses in 200 against 0 isn't a separation on its own, and 197/200 at v5.9 sits in the same range. No attacker cell: the hostile harness has no core peer that can vote, as the review also found.

**Ordinary load, 2,000 transactions at 100/s** (traced; `kd-load-*`, loads 35-54):

| | Frozen at | Admit to freeze p50 / p90 | FINAL-outs, all nodes |
|---|---|---|---|
| 8 nodes, cut 0 | 21.8, 20.3 s | 10 ms / 20-100 ms | 5,646, 5,927 |
| 8 nodes, cut 1000 | 36.9, 29.7 s | 1.0 s / 2.2-3.6 s | 23,018, 21,285 |
| 38 nodes, K=37, cut 0 | 22.9 s | 0.27 s / 0.42 s | 67,767 |
| 38 nodes, K=37, cut 1000 | 21.7 s | 2.3 s / 6.4 s | 210,471 |

So 1000 costs about 4 times the FINAL-outs at 8 nodes, 3 times at 38, and about 100 and 8 times the median latency. Rounds with voted < K are mostly terminal votes, not deadlines, at 8 nodes (43,661 terminal against 3,887 unanswered; 147,658 against 1,718). At 38 nodes they're about equal at cut 0 (249,958 against 219,446), and unanswered lead at cut 1000 (36,807 against 102,394).

**Core imports.** v5.9 `6b90f13b1c`: all 7 functional tests pass, slow-join included; 54 unit cases. v5.10 `02b16de939`: same; `rel-stall` at 10,000 through the daemon, owner latency max 1.4 s, a block on all in 0.17 s, against 14-200+ s before. v5.11 `e8775125b4`: all 7 pass (hostile 53 s, block 14, conflict 6, slow-join 13, scenarios 105, few peers 35, reconciliation 4).

**Reviewer fixes.** N3: a body spending a coin an ancestor it holds spends, or what such an ancestor builds on, is refused (three unit cases). N4: a frozen winner trimmed on entry is held again, counted as `winners_trimmed`. M2: the pending entry keeps the first coinbase; a different one clears the mark, reports a miss and stays out until the tip. N8: a lost drop job retries every second. N9: a malformed `ssstate` is penalized; no rate limit, since a repeat costs as little as a ping. N11: the hostile assertion now waits; `feature_snowstorm_conflict.py` failed only under TSan with the bound and isn't changed. Reviewer's `race` case is `feature_snowstorm_drop_race.py`.

**Gating.** Nothing to do: `b7d0e5c7db` keeps `PopulateMiningTemplate` off under Snowstorm, GBT doesn't read that template, and init refuses `-miningpool` with `-snowstorm`. `ENABLE_SNOWSTORM=OFF` builds lotusd and test_bitcoin at `2b6c7302c2`, with no Snowstorm tests in the binary. `-snowstorm=1` on it shut straight down, though I cut the message off in the capture and removed the dir.

**Item 13.** `-snowstormstalledrelaysecs`, default 30, 0 off, under exclusive mode only. `p2p_snowstorm_stall_recovery.py` at 5 s: the unrelated transaction reached every node in both sequences (flood 1.2-4.7 s, burst 5.0 s). Frozen counts logged, not asserted: burst stayed at 166.

## N1 so far, stopped for a reboot, 2026-11-02 (`lotusd.n1`, core `02b16de939`; one run per cell, loads 15-125)

**Correction.** I took `deadlines: 0` to mean the waiting cap caused sequence B. The new counters say otherwise: at 10,000, node 1 refused 6,172 at the waiting deadline and 663 at the cap; at 7,000, 2,339 and 0. That path never increments `deadlines`. Raising the cap alone didn't help (frozen 2,430, 1,752). rv.py sets `-snowstormfetchtimeoutms=1000`, a fifth of the default, so this may overstate the default's rate. The timeout control didn't run.

Frozen at the end of the burst, and the unrelated transaction's reach (of 8) before item 13:

| Cell | 10,000 | 7,000 |
|---|---|---|
| Base | 1,831-3,153, 1 | 2,264, 1 |
| Cap raised | 2,430, 1 | 1,752, 1 |
| Per-donor raised | 5,377, 1 | 5,761 and 3,085, 6 |
| Both | 5,212-5,224, 8 | 5,042 and 3,720, 7 |
| Cap answer transient | 4,756, 1 | 4,626, 1 |
| Backoff per (donor, ID) | 2,354, 1 | 5,192, 1 |
| No backoff | 1,929, 1 | 5,019, 1 |

No cell finishes the burst. The per-donor rows are the best, but node 1 reports `hold_budgets` 0 in them, so I can't explain why, and single runs at this load don't separate the rest.

Sequence A, 500 pairs: base froze 181-193 during the flood and 6 unrelated after the block, one node at 0. Per-donor raised froze 276-500 and 8 of 8, with `hold_budgets` 0 against 1,075. One run each. The backoff cells on A didn't finish.

Still to run: `scratch/daemon/RESUME.md`.

## N1 after the reboot, 2026-11-03 (8 nodes, loads 4-14, one run per cell)

**Backoff on sequence A** (500 pairs, split 3, no partition; `lotusd.n1`, core `02b16de939`, `SS_BACKOFF` scratch switch, two runs each):

| Backoff | Frozen at t=20 | Left for after the block | Node 7 fetched / refused `hold_budget` |
|---|---|---|---|
| Per ID (stock) | 471, 458-459 | 37, 50 | 737 / 262, 787 / 336 |
| Per (donor, ID) | 502, 502 (all) | 6, 6 (the unrelated only) | 658 / 156, 714 / 199 |
| None | 502, 502 (all) | 6, 6 | 1,009 / 510, 1,314 / 775 |

No run stalled at this load. The base cells stalled earlier only at loads 15-125. Per (donor, ID) finished every pair, and so did no backoff, but no backoff fetched about 1.5 to 1.7 times as much. On the v5.11 core, stock per ID froze 361 by t=20 and left 147, with 2,054 fetched and 1,588 refused. Not a core commit: the switch stays in scratch.

**What drives sequence B** (`lotusd.n2`, tip source, core `e8775125b4`). With item 13 at its 30 s default, node 0 relays thousands of stalled bodies (1,894-6,903), and those carry most runs to the end. So the controls turn it off:

| 10,000, item 13 off | Frozen at the end | Unrelated reach | Node 1 deadline / cap refusals |
|---|---|---|---|
| Fetch timeout 1 s (rv.py) | 5,098-6,321 | 1 of 8 | 3,648 / 196 |
| 5 s (default) | 4,128-5,335 | 1 of 8 | 4,096 / 3,821 |
| 60 s | 10,004 on all | 8 of 8 | 0 / 0 |
| 5 s, waiting refusals transient | 10,004 on all | 8 of 8 | 1,015 / 244, all as budget refusals |

With item 13 on: 7,000 finished at 5 s and 60 s but not at 1 s (3,430-5,114). 10,000 finished at 60 s and with the transient answer, and nearly at 1 s and 5 s (7,926-10,004). The deadline drives B, and at 5 s the cap joins it. Either a long wait or a refusal that doesn't last until the tip clears it on these runs.

## M1, waiting share and donor charge, 2026-11-03 (tip `75d3e30ca4`, core `e8775125b4`; one or two runs per cell, loads 9-12)

**Commits.** `1d3ae22add` makes a refused wait for a parent transient by default (`-snowstormwaittransient=0` restores the tip refusal). `d8c752ce99` makes item 13 once per connection: a new relay connection is due for stalled bodies on the next pass. `01cedba0a4` adds `-snowstormwaitshare=N`: one donor may hold at most 1/N of the waiting set, and over that the child is refused as a budget refusal (`wait_refused_share`). Off by default. `19d94263ef` adds `-snowstormwaitchargedonor`: a child past its waiting deadline completes as not found for its donor, which charges the donor rather than the ID. Off by default. `d1afab3ad4` sets `conflict_k37.py --mincut-ms` to 0, the node's default since v5.12 adopted the cut rule. `75d3e30ca4` is the item 13 functional test, once per connection: the plain peer announced to at admission hears nothing more, the others get the body only after the age, a new connection hears once, and a body aged while cut off crosses when the links heal. It passes in 33 s. **Not built:** the waiting-child case of item 13 (a parent frozen at the sender, its unfrozen child relayed by age, the parent fetched through the orphan path). The test's slow sender never cuts, so it never freezes a parent, and that case needs another setup.

**The orphan flood from one connection.** Not reproduced on real nodes. The victim fetched 8 of 1,203 of the attacker's orphan bodies, even with an 8-node attacker mesh, since it fetches only what rounds disclose and a plain peer can't make it fetch. Showing it needs a peer that forges core frames. So it's shown in host unit cases on the tip: `one_donor_can_fill_the_waiting_set` (one donor fills all 4,096 slots and the next donor's child is refused at the cap), `a_donor_share_leaves_room_for_others` (with share 8, the first donor stops at 512 and the next donor's child waits) and `a_child_past_its_deadline_can_charge_its_donor`.

**Sequence B with and without** (10,000 chained, item 13 off, 5 s fetch timeout, `lotusd.n4` at `19d94263ef`; frozen on the 8 nodes before the block, left in mempools after it; node 1's counters):

| Cell | Frozen | Left after the block | Deadline / cap / share refusals | Donor marks |
|---|---|---|---|---|
| Old tip refusal | 5,739-8,436; 9,665-9,669 | 1,568; 335 | 1,535 / 0 / 0; 335 / 0 / 0 | 0 |
| Transient (default) | 10,004 on all, twice | 0, 0 | 1,407 / 0 / 0; 1,293 / 2,665 / 0 | 0 |
| Transient + share 8 | 10,004 on all, twice | 0, 0 | 1,813 / 0 / 15,559; 1,545 / 0 / 19,075 | 0 |
| Transient + charge donor | 8,289; 9,565 | 1,715; 439 | 2,299 / 166 / 0; 4,197 / 1,047 / 0 | 2,237; 4,197 |

The share leaves honest B finishing, at the price of many refetches: with one honest donor sending everything, it refuses 15,000 to 19,000 children over its 512. Charging the donor breaks honest B: an honest donor whose child waits past 5 s for a parent still on its way is charged, 2,237 to 4,197 times, and the run stalls as with the old answer. So charging the donor at a child timeout is wrong as it stands; it would need a deadline that an honest chain doesn't reach, or a charge only when the parent never arrives.

**N1 sequence A with the partition** (500 pairs, split 3, `lotusd.n1`, `SS_BACKOFF` switch, two runs each). Every cell froze all 502 or had them frozen after the block, and the 6 unrelated transactions reached all 8 nodes, except one no-backoff run where they stayed on node 7. Node 7 fetched 1,038-1,103 per ID, 2,297-2,745 per (donor, ID) and 54,250-60,525 with no backoff. With the partition, per ID fetched the least, which reverses the no-partition result above. **Not at the requested loads.** The original N1 ran at loads 15-125, with other lanes busy; these ran at 9-12, and nothing stalled except the one no-backoff run. Reaching 15-125 means more parallel lanes than the 8-node limit allows, so these cells don't answer whether the stall comes back under that load.

**K=37 under memguard 16.** The first 38-node run was killed by memguard at 16 GiB group RSS after 35 s, and the script stopped by PID. Memory use needs cutting before the K=37 cells can run.

## Share under pressure, CPU starvation, core v5.12, 2026-11-03

**Charge-donor rejected** (coordinator, provisional). `19d94263ef` stays behind `-snowstormwaitchargedonor`, off. Why: in honest sequence B, a donor whose child is still waiting at 5 s for a parent on its way is charged 2,237 to 4,197 times, and the run stalls as with the old tip refusal (1,715 and 439 left after the block). A charge that only fits an orphan whose parent never comes would need a deadline honest chains don't reach.

**Fixed share against share under pressure.** `a8342b9b73` adds `-snowstormwaitsharepressure`: the 1/N share binds only once the waiting set is half full. Unit case `a_pressure_share_lets_one_donor_use_the_empty_half` (cap 8, share 4): one donor fills the empty half, its next two children are refused over its share, and a second donor's two children still wait. Honest B, 10,000 chained, item 13 off, 5 s (node 1):

| Share 8 | Frozen | Left after the block | Share refusals |
|---|---|---|---|
| Fixed | 10,004 on all, twice | 0, 0 | 15,559; 19,075 |
| Under pressure | 10,004 on all, twice | 0, 0 | 12,381; 2,067 |

Both keep B whole and leave room for a second donor. Under pressure refused fewer in both runs, though the two runs differ by six times. `40b88e3e32` makes it the default: share 8 under pressure; `-snowstormwaitshare=0` turns it off.

**CPU starvation on sequence A** (500 pairs, split 3, partition, 18 `nice -n 10 yes` hogs on 18 cores; 6 honest transactions sent from node 7 after the block, read at 60 s):

| Binary | Cell | Flood frozen | Frozen after | Honest reach (nodes 0-6) |
|---|---|---|---|---|
| `lotusd.n1` (older host, core `02b16de939`) | hog | 1; 129 | 0; 99 | 0 of 6; 1 of 6 |
| tip `40b88e3e32` (core `e8775125b4`) | hog | 194; 3 | 65; 0 | 4 of 6, 4 of 6 |
| tip | no hog (load 28-35 from other lanes) | 465; 73 | 43; 0-142 | 6 of 6; 2 to 6 of 6 |
| `lotusd.n1`, earlier, no hog, load 9-12 | id | 502 | 6 | 6 of 6 |

The stall comes back under CPU starvation: honest transactions stop reaching some or all of the other nodes within 60 s. The tip does better than the older host but doesn't clear it, and one no-hog run on the tip, at load 28-35 from other lanes, stopped 2 nodes too. So it's a timing effect, and the tip's host changes don't remove it. One or two runs per cell.

**Core v5.12 imported**, `32d9572392` from `cf682e9419`: the cut rule (an idle cut that returns an active or retired body ignores the interval), backoff per ID, Q34, the veto fix. Unit tests and the core's impl tests pass. The earlier K=37 7/7 cells used the scratch `SS_CUT_RETURN`, which also skipped contested bodies and required an active body to be stored OUT; the core exempts any active or retired body. The forced-off cells rerun on the core's rule (`lotusd.k512`: core plus scratch pacing and forcing, no `SS_CUT_RETURN`).

## K=37 on core v5.12, 2026-11-03 (tip `32d9572392`, 38 nodes, one run at a time, memguard 24; one run per cell unless stated)

**Forced-off cells on the core's cut rule** (`lotusd.k512`: core `cf682e9419` plus scratch pacing and forcing, no `SS_CUT_RETURN`; 7 tries each, as `kd-f*`):

| Cell | Scratch rule (earlier) | Core rule |
|---|---|---|
| Exactly 8 forced off, cut 1000, pace 0 | 7/7 | 7/7 |
| Exactly 8 forced off, cut 3000, pace 50 ms | 7/7 | 7/7 |
| Exactly 12 forced off, cut 1000, pace 0 | 7/7 | 6/7 |
| Exactly 12 forced off, cut 3000, pace 50 ms | 7/7 | 7/7 |

The one miss is try #0, which started uneven: one send was refused, first look 18-20 rather than 19-19, and nothing settled in 45 s. The other six settled in about 1 s. That's the same try that missed in the earlier 200-try patched run, so it may be the harness's first try rather than the rule, but one run doesn't settle that.

**Memory.** With `MallocNanoZone=0 MallocSpaceEfficient=1 -maxsigcachesize=1 -maxscriptcachesize=1 -rpcthreads=2`, per-node RSS peaked at 380-635 MB, and 38 nodes summed to 14.4-19.4 GB, so memguard 16 can't hold B and 24 does. Free memory stayed 32-38 GB, and pressure never went critical.

**Sequence B, 10,000 chained, 5 s timeout** (frozen before the block; the block; what's left after it):

| Cell | Frozen before | Block | Left after (frozen / mempool) | Unrelated reach |
|---|---|---|---|---|
| Transient, item 13 off, share under pressure | 4,638 | 4,639 | 5,366 / 5,366, all frozen | 38 of 38 |
| same, rerun | 10,004 | 10,005 | 0 | 38 of 38 |
| Transient, item 13 off, no share | 4,102 | 4,103 | 808 frozen; mempools 808-5,902 | 38 of 38 |
| Transient, item 13 off, fixed share | 3,833 | 3,834 | 6,171 / 6,171, all frozen | 38 of 38 |
| Old refusal, item 13 off | 2,273-3,428 | 3,429 | 0-3,055 frozen; mempools 1,052-6,576 | 30 of 38 |
| Transient, item 13 on | 10,004 | 10,005 | 0 | 38 of 38 |
| Old refusal, item 13 on | failed: an owner didn't answer `getsnowstorminfo` within 30 s; then 4,805-10,004, block 10,005, 0 left | | | 33 of 38 |

With item 13 off, transient B finished before the block in 1 run of 4, whatever the share. Node 1 refused 207,000-344,000 for budget in the stalled runs, against 0 in the run that finished. The share isn't the cause: the stall happened with no share as well. After the block, the transient runs froze everything left on every node, except the no-share run, whose mempools differed (808-5,902). The old refusal stayed split after the block and reached 30 of 38. With item 13 on, both finished. **The owner not answering in 30 s** came under loads 25-32 and isn't explained: there was no crash or assert in any debug log. The run's 13 GB `timeline.jsonl` was deleted; a 200 kB tail of the framework log is in `scratch/daemon/n7-k37-b-off-relay.framework-tail.log`.

**Sequence A at K=37, no partition, split 19** (tip defaults, item 13 at 30 s):

| Pairs | Frozen at t=20 | Block | After the block, at 61 s | Honest reach |
|---|---|---|---|---|
| 500 | 143 on all | 144 | 0 frozen; 314-355 held | 4 of 6 on the 37 others |
| 2,368 | 711-1,627 | 1,628 | 0 frozen; 732-751 held | 4 of 6 on the 37 others |

After the block nothing froze for 60 s, and the honest transactions reached the other nodes only through item 13: the sender relayed 540 and 1,319 stalled bodies. The two honest transactions missing everywhere were sent within the last 30 s. So at K=37, sequence A's stop is back after the block, with no partition, and only relay by age carries the honest transactions.

## Owner not answering, and sequence A at K=37 traced, 2026-11-03 (tip `c96c6d25ec`, core `cf682e9419`; one run per cell)

**Owner not answering: reproduced, starvation, fixed in the host.** The cell was K=37, old tip refusal, item 13 on, under 12 niced `yes` processes, on `b7ff1a79e2`, which logs an owner pass over 2 s and, on a 30 s timeout, what the owner is doing. Nodes 0 and 24 stopped answering (`n10-off-relay-hog.*`).
- **The log:** passes took 2.6 to 44 s, with 781 to 31,512 items each (all but a few `EvWire`). Inbox depth when the RPC gave up was 7,455 to 17,186. The core's longest call was 73 to 225 ms, except one `WireMessage` call of 20.5 s and one `EvWire` item of 20.6 s whose core call was 155 ms.
- **Stack samples** (`sample`, 3 on node 0 and 2 on node 24): in all five, most owner-thread samples were in `SendFrame -> CConnman::ForNode -> PushMessage -> SocketSendData -> WebSocketSock::Send -> EncodeMessage`, about 2,000 to 2,800 of about 3,800. The first sample of node 0 was 18 of 19 waiting on the node list's lock inside `ForNode`.
- **So:** not a deadlock and not a long core call. The owner encodes and writes about 90 kB frames to 37 peers on its own thread, falls behind under CPU load, and its queue grows faster than it drains.
- **Fix:** `3d248fa5e2` gives `PushMessage` an `optimistic_send` argument (default unchanged), and `c96c6d25ec` makes the owner queue frames without writing them, so the socket handler encodes and writes. `-snowstormoptimisticsend` restores the old path.
- **Same cell after the fix** (12 hogs, one run): no pass over 2 s, no timeout, all 10,004 frozen on all 38, the unrelated transaction on all 38, 236 s against 2,358 s.
- `0d531b050a` fixes a thread-safety annotation (`JobThread` must not hold the frozen set's lock).
- The 20.5 s core call isn't explained.

**Sequence A at K=37, traced** (500 pairs, split 19, no partition, `-snowstormtrace` on nodes 0, 18, 19 and 37, `getsnowstorminfo` every 2 s; analyses in `scratch/daemon/n1[234]-*.an.txt`):

| Run | Load | Flood frozen | Block | After the block | Honest reach |
|---|---|---|---|---|---|
| tip, new send | 17 | 498 | 499 | each honest tx froze everywhere | 6 of 6 on all 38 |
| old send | 9 | 499 | 500 | same | 6 of 6 |
| old send, 12 hogs | 3-20 | 486 (322 on one node) | 487 | same | 6 of 6 |
| **new send, 12 hogs** | 9-20 | **156** | 157 | **0 frozen for 60 s** | 4 of 6, via item 13 only |

So the stall came back in 1 of 2 runs under CPU load, and on the new send path, so the send fix doesn't remove it.

**What the traces show in the stalled run** (nodes 0, 18, 19, 37 alike unless stated):
- **Before the block** (from 30 s before): W held 98 active and 216-241 retired bodies, and 156 frozen. Items were 96-98 FINAL-in and 216-241 FINAL-out, with 78 bodies blocked by conflict (0 on node 18). Rounds had 30-31 of 37 slots voting and 21-22 matching on average, and more than 100 rounds in each 5 s reached 23. Root runs reached a length of 17 to 20 with a score of 375 to 468 (the run that froze reached 92 to 96 and over 40,000). Every round under 23 clears the run, so it never qualified. No cut and no epoch change (epoch 10 throughout). Pending records were 0 to 1, so the `final_in_pending` wait wasn't what blocked the freeze.
- **The retired counts differ between nodes** (216, 227, 241): the nodes don't hold the same W, so their roots differ, and about 9 of the 30 voting peers report another root.
- **After the block:** epoch 1. W kept 216-230 active and 446-461 retired, about 672-686 bodies, almost all 343 remaining pairs. Items were 203-229 FINAL-in and 446-461 FINAL-out, with 373-415 blocked by conflict. **Root matches fell to 0** in every round on all four nodes for 60 s, while 28-30 slots voted. So the rounds were answered, and every answer reported a different root. No cut (`cuts_performed` flat), no epoch change, and the honest transactions stayed open (1 to 6) until item 13 relayed them. **Catch-up never triggered** (`catchup_rounds` 0 throughout). Held stayed at 328-342. `hold_budget` refusals kept rising on nodes 0 and 18 (374 to 430, 608 to 832), which are short of bodies (684 and 672), and stayed flat on 19 and 37 (686 each). No hold-limit, deadline, waiting-cap or share refusals.
- **Answer to the owner's question, as far as measured:** the rounds reach the vote count, so it isn't rounds failing to reach a=23 through lack of answers. They fail because the nodes' W differ. After the block, nodes differ both in which bodies they hold (two keep refusing for budget) and in which items they hold FINAL-in (203 to 229). The differing FINAL-in counts mean nodes reached different finality on the same pairs, which a body refusal alone doesn't explain. So it's partly the refused-body mechanism (budget refusals, transient, on the short nodes) and partly divergent finality. The refuser vote would address only the first. Which pairs differ, and why, needs per-item dumps, which the trace doesn't give above 16 items.

## Sequence A at K=37: repeats, per-pair state, catch-up, 2026-11-03 (tip `c96c6d25ec`; scratch `lotusd.dump` = tip plus a per-item dump)

**Catch-up's inputs.** `update_catchup` (`node_round.cpp:254-279`) counts only two kinds of slot result, abstentions for a prefix mismatch and for being behind the epoch. It enters catch-up after 2 rounds with prefix mismatches above k-a (14 at K=37), or after `catchup_behind_wait` with mismatches plus behind-epoch abstentions above 14. A peer whose W differs but whose frozen prefix matches doesn't abstain: it replies with a diff, which counts as voted. In the stalled run `n14-newsend-hog`, from 2 s after the block, the round traces of nodes 0, 18, 19 and 37 have 0 such abstentions in every round (8,264 rounds): 54,000-66,000 slots voted with no cause, 15,000-19,000 went unanswered, and 10 disconnected. So catch-up stayed off because no peer's prefix differed. By design it covers a node behind in the frozen prefix, not W that differs under a shared prefix. Caveat: a trace line is the round's last state seen open, so a reply that closed the round isn't in it, but the earlier slots show no abstention either.

**Six more runs under 12 hogs** (traced, with dumps; one 38-node run at a time):

| Send path | Run | Pairs frozen before the block | After the block | Honest reach (others) |
|---|---|---|---|---|
| new | 1 | 480 | 26 froze | 6 of 6 |
| new | 2 | 76-178 | **0 for 60 s** | **3 of 6** |
| new | 3 | 494 | 12 froze | 6 of 6 |
| old | 1 | 41-470 | 36 froze | 6 of 6 |
| old | 2 | 62-67 | **0 for 60 s** | **4 of 6** |
| old | 3 | 1-286 | 224 froze | 6 of 6 |

With `n14`, the new path stalled 2 of 4 and the old 1 of 4. That doesn't show a difference between the paths at this count; it looks like chance under load.

**Per pair, 58 s after the block** (`n15-*.pairs.txt`, nodes 0, 18, 19, 37):
- **Runs that recovered** (new 1 and 3, old 1): 480-494 pairs mined, and the 6-30 left differ only by a losing body that some nodes never fetched (no verdict).
- **old 3 recovered after the block:** 282 mined, 161 pairs had a body missing on some nodes, 322 of them never fetched and 8 refused for budget, and 57 were the same everywhere.
- **new 2 (stalled):**
  - 178 pairs mined.
  - 234 pairs the same on all four nodes and not frozen.
  - 37 pairs with both bodies FINAL-out, the same on all four.
  - 51 pairs that differ: 48 lack a body on some node, and every one of those 59 missing bodies was refused for `hold_budget` 2 to 4 times (with or without a later hold). In 3 pairs both bodies are present but finality differs.
- **old 2 (stalled):**
  - 67 pairs mined.
  - 161 pairs the same everywhere.
  - 53 pairs with both bodies FINAL-out everywhere.
  - 211 pairs lacking a body on some node, the missing ones refused for `hold_budget` 2 or 3 times (356 cases), 76 of them also both FINAL-out on some node.
  - 8 pairs with finality differing.
- **The difference between stalled and recovered runs:** in the stalled ones, the missing bodies were refused for budget. In the recovered ones, they were never fetched.

**One pair traced, `e50866b7109d` / `1b364cc01f16`, run new 2** (`n15-new2.trace-e50866.txt`; a is the low-fee side, b the high-fee side):
- From 31 s before the block, all four nodes hold a, and it is FINAL-out. a's item ends and starts a new lifetime several times (counts reset to 0/0, then FINAL-out again). b is absent on all four, with no verdict, so it was never fetched. The b sends to nodes 19 and 37 were refused, since a had already reached their mempools.
- From the block: nodes 0 and 18 refuse b for `hold_budget` (3 times and once), then hold it by +3 to +5 s. Nodes 19 and 37 hold b at their first try.
- At +5 s, nodes 19 and 37 have b FINAL-in (counts 9/1 and 10/2, a run of 4). Nodes 0 and 18 have it active with no finality. Its counts climb evenly, in about 1,051 and out 1,059 by the end, with run length 0: every round splits below a=23 either way, and stays that way for 60 s.
- So the pair diverged in finality within 5 s of the block. Two nodes decided b IN on a few early rounds. On the others the mesh's votes split evenly and never formed a run. The refusals delayed b at the nodes that refused it, and the split suggests that much of the mesh lacked or delayed b, but only 4 of 38 nodes are dumped, so the voters' state isn't measured.

**For the owner's question:** the stalled runs differ from the recovered ones in having bodies refused for `hold_budget`, a transient refusal, and in split votes on pairs that some nodes have already finalized. Both point at the refused-body path, through the budget refusal rather than a refusal that lasts. The refuser vote is written for a refusal by policy. Whether it would cover this isn't shown. Dumps: `scratch/daemon/n15-dumps.tgz` (43 MB); analysers `an-pairs2.py`, `an-a.py`.

## Hold scope, both-FINAL-out pairs, more hog runs, K=37 without added load, 2026-11-03

**Hold scope, prepared** (`7ba56bdc30`; the core's `hold_scope` hasn't landed, and v5.13 isn't written yet):
- The host now records whose limit each `hold_budget` refusal met. Donor: the per-donor held count, the donor's script bucket, a share of the waiting set, a child's waiting deadline. Node: the node-wide script bucket, the outpoint count, the mempool ancestor walk's bound (1,024), the full waiting set. The walk's bound was counted as the donor's at first. The contract author ruled it the node's, since it depends on the body and this node's mempool, so every donor would meet it. That ruling is applied in `e07054fddf`; the snowstorm unit tests pass.
- `SnowstormHolding::ChargeScripts` says which bucket was short, with unit case `a_short_script_budget_says_whose_bucket`. `hold_budgets_node` counts the node's share.
- Nothing reaches the core yet. `scratch/daemon/q-holdscope.py` is the one-line assignment to apply when the field lands; the field and enum names still need checking against the core.

**Both-FINAL-out pairs are the contract's rule, not a bug.** §5.1 puts retired bodies outside `A`, `W` and `U` "until rollover or an idle cut", and §5.4 cuts only when `W` is empty. In the dumps from `n15-new2`'s last snapshot, every both-out body is class retired and not effective IN (40-69 pairs per node), and W, the active effective-IN bodies, is 251-253. They don't add to the root, so they don't cause the divergence. They wait for a freeze or an idle cut, and the stuck epoch has neither. My earlier "stayed in W" was wrong: they're retired, out of W.

**CPU-starved sequence A, new send path, 4 more runs** (`n16`, dumps in `n16-dumps.tgz`). 1 of 4 stalled (new 1: block 12, then 0 frozen and honest 4 of 6). The traced nodes' `hold_budget` refusals were 527-3,731 in the stall and 0-73 in the others, all of them donor-scope (`hold_budgets_node` 0). The stall's missing bodies had been refused for budget up to 59-60 times each. That's about one refetch a second for the minute, each refused again. In the three that recovered, missing bodies were never fetched. **Over all 12 hog runs:** the new path stalled 3 of 8 and the old 1 of 4. Every stall had traced-node budget refusals of 86 to 3,731, and every run that recovered had 0 to 160.

**K=37 with no added load, on `c96c6d25ec`** (`lotusd.nosend`; 38 nodes; machine load is the 1-minute average sampled every 5 s, `n17-*.load`):

| Cell | Load (median, max) | Result |
|---|---|---|
| B 10,000, item 13 off, run 1 | 21, 26 | 10,004 frozen on all 38, unrelated 38 of 38, 0 refusals |
| B, item 13 off, run 2 | 22, 30 | same |
| B, item 13 on, run 1 | 20, 36 | same |
| B, item 13 on, run 2 | 24, 30 | same |
| A 500, run 1 | 67, 100 | 487 frozen (128 on one node), block 488; honest 6 of 6 on all |
| A 2,368, run 1 | 47, 56 | 2,052-2,143 frozen, block 2,053. After the block, 36 nodes froze the 255 left; **nodes 21 and 37 (the sender) froze nothing for 60 s**, and the honest transactions reached others only through item 13 (4 of 6). Node 37 refused 442 for budget |
| A 500, run 2 (after waiting for 30 GB free) | 21, 34 | block 477; after it, all 38 froze the rest; honest 6 of 6 on all |
| A 2,368, run 2 | 28, 42 | block 2,294; after it, all 38 froze; honest 6 of 6 on all |

Sequence B finished in all four. The earlier B stalls with item 13 off came before the send fix. Sequence A: 3 of 4 runs were clean, and A 2,368 run 1 had a partial stall of 2 of 38 nodes, the sender among them. It had no added load, but the 38 nodes themselves ran at load 47-56, against 21-28 in the clean runs.

## Core v5.13 hold scope, slow-call CPU time, K=37 sequence A again, 2026-11-04 (tip `9f53949426`, core `16c6d70147`)

**Commits.** `8e53ee9fba` imports the core at contract v5.13 (from `16c6d70147`). `14a3bc6ab3` passes each `hold_budget` refusal's scope to the core (`BodyOutcome::hold_scope`, `donor` or `node`). The field and enum names were checked against the core's `events.h`. `9f53949426` measures a core call's thread CPU time (`CLOCK_THREAD_CPUTIME_ID`) beside its wall time, and logs both, with the frame kind and size, for any call over 1 s. The snowstorm unit tests pass.

**CPU-starved sequence A, 500 pairs, 12 niced hogs, 4 traced and dumped nodes** (`lotusd.dump3` = tip plus the dump patch; same setup as `n16`). Load is the 1-minute average sampled every 5 s.

| Run | Load (median, max) | Result | Budget refusals on traced nodes (0, 18, 19, 37) | Most refusals of one body |
|---|---|---|---|---|
| n19-hog1 | 50, 71 | block 463; all froze; honest 6 of 6 | 21, 1, 0, 62 | 1 |
| n19-hog2 | 83, 122 | block 493; clean | 9, 8, 8, 23 | 2 |
| n19-hog3 | 34, 43 | block 494; clean | 37, 16, 48, 77 | 1 |
| n19-hog4 | 26, 36 | block 494; clean | 21, 0, 39, 27 | 1 |
| n21-hog4b (rerun) | 30, 37 | block 495; clean | 24, 17, 18, 73 | 1 |

- No run stalled. Every `hold_budget` refusal was donor scope (`hold_budgets_node` 0 on all traced nodes); no other refusal kind occurred.
- With the core backing off per (donor, ID), a body was refused at most twice; in the `n16` stall, missing bodies were refused 59-60 times each. After the block, the bodies still missing on some traced node (10-75 per run) had never been fetched, not refused.
- No slow owner pass, no unanswered owner, and no core call over 1 s in any run, so the 20.5 s call did not recur and the CPU-time line has nothing to report yet.
- n19-hog4 began on an idle machine (load 2.6 at start), so its load rose more slowly than the others, which began with load left from the previous run. The hogs did run (load 26-36). It was rerun as n21-hog4b, with a start load of 18 and a median of 30. That run was also clean.
- Before v5.13 (n15, n16), 3 of 8 hog runs on the new send path stalled. On v5.13, 0 of 5 have. That's consistent with the per-body refetch-and-refuse loop causing the stalls, but 5 clean runs don't prove it gone.

**Unloaded A 2,368** (`lotusd.v513`, the tip, no dumps; `n20-*`):

| Run | Load (median, max) | Result | Sender's budget refusals |
|---|---|---|---|
| n20-a2368-1 | 30, 53 | block 1,845; after it, all 38 froze the other 530; honest 6 of 6 on all | 375, all donor |
| n20-a2368-2 | 30, 48 | block 1,877; all 38 froze the other 509; honest 6 of 6 on all | 1,277, all donor |

For comparison, on `c96c6d25ec`, n17-a2368-1 (load median 47) left 2 of 38 nodes frozen at nothing after the block, and n18-a2368-2 (load 27) was clean. Both runs on the tip were clean.

Logs, tails, `.load` and owner greps: `scratch/daemon/n19-*`, `n20-*`, `n21-*`; dumps `n19-dumps.tgz` (21 MB), `n21-dumps.tgz`.

## Contract v5.16 host changes, 2026-11-04 (contract parent `c2833e458a`, daemon contract record `3fabfad0d2`; core import unchanged at `16c6d70147`)

The v5.15 and v5.16 core commits change only CONTRACT.md, the docs and a comment, on a branch without the node implementation, so they weren't imported. Each commit below builds, and the snowstorm unit tests pass at each step (76 cases at the end).

| Commit | Contract item | Change |
|---|---|---|
| `5af3431211` | 1, space events | The once-a-second timer is removed. Each `hold_budget` refusal records what gives its limit room: a donor's held body leaving holding (the journal now carries a held body's first donor), the time a short bucket has refilled to the refused charge, a waiting place freeing (share or full set), or a parent becoming tracked (deadline). At most one event a second; sending clears what is outstanding. `-snowstormholdbudgetrate` (debug) sets the script rate for tests |
| `855989392e` | 2, bucket charge | A charge is capped at its bucket's size, so it waits for a full bucket rather than never fitting |
| `8aeeedbeae` | 3, full outpoint table | Checked after validation, and refused `hold_limit` with the outpoints shared with tracked bodies, no event of its own. `-snowstormholdoutpoints` (debug) sets the table size |
| `7f5a137490` | 6, no conflict any more | One more ordinary admission, reported as it is. A second conflict gets `context`. `diag.admission_retries` counts these |

**Held, per the coordinator:** items 4 and 5 (depth, ancestor walk). The owner wants both limits replaced by a conflict map, not option (a) or (b), and the contract author will specify it. Until then a walk refusal (`node` `hold_budget`) gets no space event and waits for the tip, where the timer used to retry it each second, and depth over 3 stays `context`.

**Tests.** New host cases: `space_event_waits_for_room_at_the_refusing_limit` (the conformance case: a full donor count, 2.5 s with no event, then one within 1.5 s of the donor's held body leaving), `space_event_waits_for_a_bucket_to_refill_to_the_charge` (the event comes no earlier than the computed room time and within 1.5 s of it), `space_event_waits_for_a_deadline_refusals_parent` (an unrelated admission isn't room; the parent is), `space_event_waits_for_a_place_in_the_waiting_set`, `a_full_outpoint_table_is_a_hold_limit_after_validation` (with the forged-signature case: `invalid`, no outpoints, no `hold_limit`), `a_conflict_gone_before_holding_means_ordinary_admission` (a test hook removes the loser between ordinary admission and holding; the body is admitted). Holding cases: `a_short_bucket_says_when_it_has_room_for_the_charge`, `a_charge_over_a_bucket_is_capped_at_a_full_bucket`. `over_the_donor_limit_is_budget_and_space_follows` relied on the timer's event; it is now `..._and_another_donor_delivers`, since donor scope backs off only that donor.

**Before the change** (the new host tests built against `9f53949426`, output `scratch/daemon/v515-before.txt`): 5 failures. The donor-count, deadline and waiting-set cases each got a space event while the limit was full (`hold_space_events` 1, expected 0). The bucket case found no refusal, since the old host has no rate flag, so it doesn't by itself show the timer's fault.

**Functional tests** at `7f5a137490`: all 10 Snowstorm tests pass (block, conflict, conflict slow join, drop race, scenarios, few peers, hostile, reconciliation, stall recovery, stalled relay; logs `scratch/daemon/v516-*`). No 38-node run was made.

**Item 7, Avalanche.** Nothing stops `-avalanche` with `-snowstorm`: `InitParameterInteraction` soft-sets only `-miningpool` off, `-avalanche` defaults on, and `-avalanchepreconsensus` defaults on. **Correction:** an earlier line here said every Snowstorm run passed `-avalanche=0`. That was wrong. The K=37 lanes did (`n1`, `n1b`, `n3`, `n7`, `n9` to `n21`, `k37d`), and so does the conflict test's `--light` mode. The other functional tests and the 8-node lanes `n2`, `n5`, `n6`, `n8` and earlier ran with Avalanche on at its default, pre-consensus configured on but never active, since without stake no tip is finalized. Pre-consensus finalization starts only after an Avalanche-finalized tip, which needs staked proofs, so a plain regtest mesh never finalizes, but a mesh with stakers could. The interactions, by reading, not run: holding refuses `context` when a conflict is Avalanche-finalized (`TryHold`), which is reachable only then; the drop job removes a frozen winner's mempool conflicts with `RemoveStaged` and doesn't check finalization, so a Snowstorm freeze can evict an Avalanche-finalized loser; mempool code assumes blocks conflicting with a finalized transaction are rejected, so a block mined from such an overlay could be refused by Avalanche nodes; held bodies aren't in the mempool, so Avalanche never polls them. Not changed; the coordinator is raising it with the owner. **To keep in view:** not every run used `-avalanche=0` (see the correction above), but none had Avalanche pre-consensus active; and a Snowstorm freeze can evict an Avalanche-finalized loser.

## Avalanche pre-consensus off with Snowstorm, 2026-11-05 (`2c3c60f755`)

Owner's decision: Snowstorm replaces Avalanche's voting on mempool transactions (pre-consensus) only. Coinbase reward voting, block parking and unparking, and staking stay.

- With `-snowstorm=1`, `-avalanchepreconsensus` is soft-set off. An explicit `-avalanchepreconsensus=1` with `-snowstorm=1` is a startup error that says why. `-avalanche` is unchanged.
- `feature_snowstorm_avalanche.py`: an 8-node mesh with `-avalanche=1`. Avalanche is on, pre-consensus is off, the explicit request fails at startup, and a 5-3 double spend freezes and is mined. Without stake there's no quorum, so block finalization can't be shown on this regtest. `getinfo`'s `avalanche_preconsensus` reports activation, which needs a finalized tip and is false here either way, so the startup error is the check that tells the change apart. The other 10 Snowstorm functional tests and 76 unit cases pass.

**Can `isAvalancheFinalizedPreConsensus` be true with pre-consensus off?** By reading:
- Through voting, no. A transaction enters Avalanche's vote records only in `Processor::transactionAddedToMempool`, which requires `isPreconsensusActivated` (`m_preConsensus` and a finalized tip). Only a finalized transaction vote calls `setAvalancheFinalized` in `net_processing`.
- Mempool batch votes (`AVABATCH`, `registerMempoolBatch`) aren't gated by pre-consensus. Finalizing a batch doesn't set the mempool's finalized set. Whether batch voting also competes with Snowstorm is a question for the owner.
- Through the RPC, yes. `finalizetransaction` calls `setAvalancheFinalized` with no check of pre-consensus, or even of `-avalanche`. An operator could mark a transaction finalized on a Snowstorm node; holding would then refuse its conflicts with `context` while a freeze could still evict it. **Closed in `35bdf3853d`:** on a Snowstorm node the RPC now refuses with an error saying why, checked in `feature_snowstorm_avalanche.py`, which passes. AVABATCH is left as it is, pending the owner.
- After a block, `removeForBlock` puts back only what was already finalized.

## Conflict map, steps 1-3 (contract v5.19, built toward v5.23)

- `8b0ac75256` index every spender in the pool by outpoint. The holding set keeps one map, outpoint to every spender, held and mempool. The journal's mempool hooks maintain the mempool side under mempool.cs. Hidden `-snowstormcheckmap` rebuilds the map after each admission and drop step and counts differences in `diag.map_errors`; the host order tests require 0.
- `ec9dcfba82` admission, the hold_limit shared-outpoint list, the core's spender lookup and the drop's walk seeding read the map. No behaviour change.
- `e8659be78f` a holding candidate is validated against chain coins plus its ancestry's outputs (held ancestors and the mempool walk), not the whole mempool, with the static minimum relay fee as its floor. Test `a_held_body_pays_only_the_static_relay_floor` fails before (`scratch/daemon/cm/step3-before.txt`).
- Each step: snowstorm unit tests pass, all 11 functional tests pass (suite labels m1, m2, m3; binaries `scratch/daemon/lotusd.m2`, `lotusd.m3`). Core import unchanged at 16c6d70147. No 38-node runs.
- Steps 4-8 wait for the plan to be accepted.

## Conflict map, steps 4a-4d (contract v5.24): checkpoint for review

- `7eacad74a2` 4a, links: the pool keeps every body (mempool part and held) by TxId with its incarnation (entry id) and a link per parent. Variant rule: mempool part's, else earliest held; a body entering under an existing child (reorg) adopts it. Map check covers links.
- `b109dfc3bd` 4b, ancestry sets: persistent treap (`src/node/snowstorm_pset.h`, salted priorities) per held body; walk sets per mempool parent, shared while used; lookups of every newly added member; variant rule 1 (in ancestry through another input). Replaces spends_again and the walk's conflict test.
- `c6eecc0c1e` 4c, steps: 256-unit steps charged before running (min of what both buckets hold, unused refunded, overrun charged), locks taken per step by the admission thread, progress per (ID, hash) kept to tip/admission/lasting refusal, records step tokens (no input charge). Dry bucket: WAIT_FOR_BUDGET takes a waiting place and share, wakes at refill; at deadline hold_budget, progress kept.
- `2475ea70f0` 4d, commit: token tip check every step, frozen recheck before validation, donor share after validation.
- Tests: each commit passes snowstorm unit tests; functional suites s4a, s4b (all 11 pass), s4c and s4d running. Binaries `scratch/daemon/lotusd.s4a`..`s4d`.
- Known gaps for review: a mempool ancestor evicted by TrimToSize doesn't take its held descendants (step 6); deeper members' incarnations are not rechecked, only parents' (a member leaving takes its descendants, so a parent changes); the frozen-between-steps test goes through admission's first check after a wake, not the commit's.

## Conflict map, 4a-4d review fixes, 2026-11-05 (backup ref `backup/snowstorm-daemon-pre-4fix` = `2475ea70f0`)

Each fix is folded into the commit that introduced the code. 4a `7eacad74a2` unchanged. New hashes: 4b `425c35d83d`, 4c `18cfc0e8f5`, 4d `76e8836d54`. Before-fix outputs in `scratch/daemon/cm/`.

- Item 1 (HIGH), in 4b. Fix chosen: a mempool body leaving for any reason but a block takes its held descendants (`OnMempoolBodyLeft`, diag `held_with_mempool_ancestor`). The mempool removes a leaving body's mempool descendants, so a member that leaves within a tip takes every held body above it. The parent recheck at commit then covers every member: a member gone means a parent gone. Tests `a_mempool_ancestor_leaving_takes_its_held_descendants` (fails before: `fix1-before.txt`) and `a_deeper_mempool_ancestor_leaving_takes_its_held_descendants` (M a grandparent).
- Item 7, in 4b. `Insert` without an ancestry builds one and refuses a conflict, returning false. RunDropStep counts `winners_lost_conflict`. Test `a_body_whose_rebuilt_ancestry_conflicts_is_not_held` (fails before: `fix7-before.txt`). The leak is fixed by item 4: the build's references are released once the body holds its own. Bounding the rebuild belongs with step 7's drop rework: it is still one uncharged build under the locks.
- Item 2, in 4c. Each step first looks the key up in the whole pool. In the mempool means ADMITTED; held means HELD. Test `a_body_entering_the_mempool_between_steps_is_not_also_held` (before: held, map error).
- Item 3, in 4c. A walk that meets a kept walk set copies it a member a unit, resuming next step, holding a reference while it copies. Copied members count toward `walked` and the walk limit. Each pop from the walk stack is a unit. VARIANTS is resumable (`variant_at`, `source_at`), one unit per variant-source test. Tests `a_walk_copies_a_known_walk_set_within_its_units` (before: 25 units in a 4-unit step, walked 19 not 40, limit not reached) and `choosing_variants_keeps_within_its_units` (before: 64 units in a 2-unit step).
- Item 4, in 4c. Walk sets are keyed by (key, incarnation) and counted.
  - Users are each progress that read the set, a progress mid-copy, and each held body built from it. A set is erased only when its users reach 0.
  - `EndProgress`, a tip reset in `ProgressFor`, `Revalidate` (sources no longer kept), a variant replacing a source and `ClearForTip` release references. `RemoveNode` no longer touches sets. The `ReleaseWalks` guard and `ReleaseUnusedWalkSets` are gone.
  - `BuildAncestry` releases its references before returning. `Insert`'s own build keeps them until the body has its own.
  - `MapMatches` now also checks every set's user count against the bodies and progress.
  - Tests:
    - `a_walk_set_lives_while_a_progress_or_a_body_uses_it`, before: set gone after its step, sibling rewalks 20.
    - `a_walk_set_of_a_returned_body_is_its_own`, before: an old user's removal frees the new set.
    - host `a_walk_set_is_kept_while_its_held_body_uses_it`, before: `hold_walk_sets` 0.
    - The holding before-versions use the old API (`ReleaseUnusedWalkSets` after each step, as TryHold did). Output in `fix4c-before.txt`.
- Item 5, in 4d. The frozen check is the last thing before insertion. One hold of `m_frozen_mutex` covers the check, the evictions, the one-shot count and `Insert`. That lock is a leaf here and is taken under mempool.cs, as PlanRoom already did. The journal hears of the evictions and the body after the lock, still under mempool.cs. A refusal there changes nothing. Test `a_freeze_during_a_step_is_a_frozen_conflict_at_commit` freezes from a new COMMIT hook point (fails with the old placement: `fix5-before.txt`).
  - Trace of the second question: the owner posts a drop job only when a frozen batch has a member resident only in holding (`HandleFrozen`, `only_held`; `RetryLostLoserJob`). A held loser of an all-mempool frozen batch is therefore not dropped. It stays held until the tip, using room. Not fixed: the contract's drop is for winners outside the mempool, and HeldEvictable naming should make such losers first to go. To confirm in step 6.
- Item 6, in 4c. REFUSED_HOLD_LIMIT with from_size keeps the progress. Test `a_full_set_keeps_the_progress_of_a_body_it_refuses` (before: `hold_progress` 0: `fix6-before.txt`).
- Item 8: kept progress, and the walk sets it holds, are still unbounded until the room accounting (step 6). No adversarial or 38-node runs.
- Item 9, tests:
  - The hold hook is now `SnowstormHoldHook(SnowstormHoldPoint)`. STEP runs before each step with no lock held; COMMIT runs before the last check with the locks held.
  - Hidden `-snowstormholdstepunits` makes steps small, so several run in one admission with no bucket wait.
  - `a_freeze_between_steps...` became the COMMIT test above.
  - `a_tip_between_steps_drops_the_progress` now mines a block from the STEP hook. It fails with TryHold's tip check disabled: body held on the new tip (`fix9-tip-before.txt`).
  - `a_walk_set_is_built_once` became the stepped lifetime test.
  - `progress_in_small_steps...` compares members.
  - New: `a_parent_gone_at_commit_is_not_held`. It passes before as well; it covers the case and is not a fix.
- Also in 4d: the admission thread yields between steps. DepthOf, the depth limit and HOLD_ANCESTOR_WALK are left for step 8.
- Tests:
  - Snowstorm unit tests pass at 4b' (87), 4c' (98) and 4d' (100).
  - Functional suites s4b2, s4c2, s4d2; binaries `scratch/daemon/lotusd.s4b2`, `s4c2`, `s4d2`.
  - s4b2 and s4c2: 11 of 11 pass. s4d2: 10 of 11. `p2p_snowstorm_stall_recovery` failed once in the conflict-flood phase: the unrelated tx didn't reach every node in 65 s. That run overlapped my builds of 4c' and 4b' at -j4. Rerun alone three times on the same binary (s4d2r1-r3): 3 of 3 pass, with machine load at 77 from other work. I read it as load. If it recurs, look at the 4d commit section (frozen lock held across evictions and Insert) and the yield.

## Re-review N1-N3, 2026-11-05 (backup ref `backup/snowstorm-daemon-pre-n1` = `76e8836d54`)

New hashes: 4b `6fd459a50a`, 4c `907fd1b650`, 4d `0eba64c265` (4c and 4d replayed cleanly). New test commit `2d9781fb9f`.

- N1, folded into 4b. I chose the narrower of the two: suppress the descendant drop for the winner being moved in, rather than re-holding it before the hook runs.
  - RunDropStep sets `m_moving_in` (the winner's key, under mempool.cs) around its `ProcessTransaction`. The hook keeps that winner's held descendants instead of dropping them. Any other body trimmed in the same call drops its own as usual.
  - Re-held, the winner adopts its children again, as before the 4b change.
  - Test `winner_trimmed_on_move_in_keeps_its_held_children`: a trimmed frozen winner with a frozen held child and an honest held child. Before the fix both children were in no pool and `held_with_mempool_ancestor` was 2 (`scratch/daemon/cm/n1-before.txt`).
- N3, in 4b. If the re-hold's `Insert` fails, the node:
  - counts it (`winners_lost_conflict`);
  - logs that a frozen body is in no pool (the journal already has its SIZELIMIT removal);
  - drops the descendants it kept, journaled as SIZELIMIT and counted in `held_with_mempool_ancestor`.

  A retry belongs with step 7's drop rework. No test: I found no way to make the rebuilt ancestry conflict here without the substitution of step 7.
- Open item (a): test `a_held_loser_of_a_frozen_mempool_body_is_never_mined` builds a template with the host installed. The held rival is never in it. The miner takes held bodies only through the frozen overlay, and the mempool part never holds them. Step 6 must evict these losers first.
- Known interim gaps, to fix in step 7:
  - N2. A mempool variant loser V removed by the drop's `RemoveStaged(CONFLICT)` has its honest held children dropped, and journaled as CONFLICT, through the hook. `ParentLinksFor` links children to the mempool variant first. Item 12 says they are relinked to the winner and stay. Step 7's substitution must exempt this path.
  - The `HeldDescendantsOf` walk inside TrimToSize and expiry, under mempool.cs, is bounded only by holding's room.
- The stall_recovery flake is not attributed to 4d. If it recurs, check `admission_lock_us` first.

## Conflict map, steps 5 to 7b (contract v5.24): checkpoint for review

Branch `snowstorm/daemon`, core still `16c6d70147`, `Config.evidence_gate` off. Nothing pushed. Before-fix outputs are in `scratch/daemon/cm/`. Every commit builds and passes the snowstorm unit tests.

- `cd4e00215b` step 5: a fetched body's entry (mempool, held or refused) is decided once, from the conflict map.
- `a6df48078b` mempool: another part of the pool can share the mempool's memory budget.
- `64d690d5c7` 6a: holding gets its own room, and borrowing works both ways.
  - P is the mempool's max_size_bytes. HoldingRoom = P/8 + M_r, where M_r is the room moved by namings (recorded).
  - HoldingKept = HoldingRoom + grace. HoldingUsage = holding's Usage() + mp, where mp is the moved bytes still present.
  - The mempool's limit is max(P - HoldingKept, P - HoldingUsage) + mp. A hold's limit is max(HoldingRoom, P - (U_m - mp)).
  - A return never evicts. Returned bytes that are no longer present become grace. SettleGrace caps grace at max(0, HoldingUsage - HoldingRoom).
- `9273eaa22b` 6b: HeldEvictable naming of a mempool body moves its cone's room to holding.
  - The work runs as JobMoveRoom steps. Each step takes cs_main for the tip check, then mempool.cs, and makes at most 256 visits.
  - Each incarnation moves once (`m_moved`, keyed by TxId and entry id). Records return when the drop removes them, by outpoint when the removal phase ends, and at the tip.
  - A body that leaves only stops being present; its room stays holding's until its record returns.
- `4889640460` 6c-1: set nodes (counted by an allocator), walk sets and kept progress are charged to holding's room.
- `950802544d` 6c-2: voted-out bodies are evicted first.
  - Named held bodies and held losers of any frozen batch go first.
  - Named mempool cones go next, removed whole by SIZELIMIT. The body's own ancestry is never taken, nor any cone with a frozen held descendant.
- `b732c47a76` 6c-3a: kept progress is evicted only by work that has been charged more. The least-charged goes first, and the evicting work spends that credit.
- `be15765e29` 6c-3b: room for a step's growth.
  - Sources, in order: named mempool bodies, named held bodies, then progress by credit, the last only if it covers the need.
  - A step never evicts by fee rate: the fee isn't validated yet.
  - With no room, the body waits (WAIT_FOR_BUDGET, HoldRoom::SPACE, NODE scope) and retries every 100 ms. At its deadline the answer is hold_budget at node scope.
- `bfaf04529d` 7a: the drop walks the pool's child links one child at a time, leaves first. The walk keeps its frames (key, incarnation, last child) across steps.
  - Held children are skipped; the removal hook takes them.
  - A mempool child that arrived behind the visit is found through the mempool's own links. If it isn't in the pool, it's counted (`drop_unmapped`) and the cone goes by removeRecursive.
- `5a5da09219` 7b-1, mempool: `ReplaceVariant` swaps an entry for its variant (same TxId) in place.
  - The variant takes the loser's entry id, so ids stay topological, and the children's links are made again under one hold.
  - Fee and lock points carry over.
  - Test `a_mempool_variant_is_replaced_in_place_with_its_children` checks the id, the children and `check()`. Before: compile error, `7b1-before.txt`.
- `bd9396075c` 7b-2, holding: substitution, loser to winner.
  - Old sets still list the loser. Wherever a set is read for conflicts, the loser reads as its winner:
    - the LOOKUP member (looked up as the winner);
    - LOOKUP's spender test (`InSet`);
    - the VARIANTS source test;
    - the host's protect set in EvictNamedMempool;
    - TrimToSize's keep test.
  - Insert canonicalizes parents read before the replacement.
  - ClearForTip ends every substitution. Each one is charged to Usage.
  - Test `a_replaced_loser_stands_for_its_winner_in_old_sets`. The before-version has the API but no read-through: 2 missed conflicts (both base orders), a dangling parent link, and a map error (`7b2-before.txt`).
- `20870e7e8e` 7b-3, host: the winner replaces its mempool variant in place, and the loser's children stay.
  - Test `a_frozen_variant_keeps_the_losers_children` checks the mempool and held children, `variants_relinked` 1, `variant_held_kept` 1, no losers removed, `check()`, and the map check (fixture). Before: the 3-body cone was removed and the held child dropped (`7b3-before.txt`).

Tests at `20870e7e8e`:
- Unit: snowstorm*, mempool_tests, miner_tests, txpackage_tests and txvalidation_tests all pass.
- Functional suite s7b (`scratch/daemon/lotusd.s7b`): 11 of 11 exit 0. Earlier: s6c 11 of 11 at `be15765e29`.

Lock and step structure of the drop (RunDropStep, one job step):
- The drop takes cs_main for the whole step and checks the job's tip; a stale step ends the job.
- Removal phase:
  - Under mempool.cs, it makes at most LOSER_STEP_LIMIT removals and LOSER_STEP_VISITS visits.
  - Locks are released between steps, when the step returns false. The walk stack carries over.
  - Each frame is revalidated by incarnation (node present, not held, same entry id) before it's used. The mempool entry is re-read by TxId and hash before its removal.
  - A mempool variant of a winner is never pushed.
  - When the phase ends: ReturnRoomOfLosersTo for each winner, and winners are sorted by held entry id, parents first.
- Move-in phase: still under cs_main, with mempool.cs taken per winner.
  - The held body is re-read (`Find`) under mempool.cs.
  - If the mempool holds a variant, ReplaceVariantLocked runs under one hold of mempool.cs:
    1. ReturnRoom(loser).
    2. Set `m_relinking`.
    3. `ReplaceVariant`. The journal order is: TxRemoved(loser); then OnMempoolBodyLeft, where `m_relinking` keeps the held descendants (the N2 exemption, counted in `variant_held_kept`); then before_mempool_add, where EndHeldBeforeAdmission removes the held winner; then after_mempool_add, where AddNode relinks every child.
    4. Substitute(loser, winner).
  - Otherwise the old path runs: ProcessTransaction with mempool.cs released, then re-locked to look at the result. A winner trimmed there is re-held with a fresh ancestry build.

Decisions:
- The variant's min-fee check is skipped. Its fee is the loser's, which the mempool took. Its scripts were checked against this tip and the loser's parents when it was held. Every held body is rebuilt per tip, and the job's tip is checked.
- Deviation from the 7b plan: no cleanup swaps and no PersistentSet::erase.
  - The substitution lasts until the tip, and the read-through costs one extra map lookup per read.
  - It's bounded by the number of replacements per tip, each one a frozen winner with a mempool variant, and each is charged to holding's room.
  - Rewriting the sets in the drop's steps would add a treap delete and a pass over all kept progress, for no change in what is read.
- The txid's prioritisation is kept for the winner, since it's the same TxId.
- N3: no retry is needed, and none belongs with step 7.
  - Re-hold builds with no walk limit, so it can fail only on CONFLICT.
  - Under the one cs_main hold of the move-in phase, no admission or hold step runs (both take cs_main). The winner's ancestry changes only by removals, which can't create a conflict, or by in-place replacements, which read as before through the substitution.
  - So a retry would find the same result. The journal, counter and log stay as they are.
- Observation, not fixed (out of 7b's scope): a winner trimmed on move-in is re-held without checking that its mempool parents survived the same trim. If TrimToSize took a parent with it, the re-held winner has no parent in the pool. To look at with step 8 or the trim rework.

## 7b checkpoint review fixes F1-F5, 2026-11-05 (backup ref `backup/snowstorm-daemon-pre-7bfix` = `20870e7e8e`)

Done as fixups into the introducing commits, one interactive rebase from 4b, then autosquash passes for small follow-ups (UpdateExemptOver placement in 6c-3b, decision labels out of 6a's test comments, the scenario test below, a 6a message line). Extra refs: `refs/backup/snowstorm-7bfix-wip` (the tested working tree before splitting, tree `ac92b53479`), `backup/snowstorm-daemon-7bfix-pass1` (first rebase result, `b9c4941ed3`), `backup/snowstorm-daemon-7bfix-pass2` (`a8ce7818a5`, before the scenario change). The final tree differs from the tested working tree only by placement, the refusal wake (F4, below), a moved doc comment, and dropped decision labels in comments. Every commit was swept afterwards (results below).

Commits (old -> new):
- 4b `6fd459a50a` -> `aa0a30d53e`: re-hold of a trimmed winner requires every input in the pool or the chain; otherwise lost, counted `winners_lost_parent`. Test `a_winner_trimmed_with_its_mempool_parent_is_not_held_without_it` (before: re-held, 0 lost; `cm/7bfix-4b-before.txt`). After D4 that case can't arise; at 6a the test becomes the F2 regression test.
- 4c-5 (`cfaa6cc1bd`, `6aaa2d8294`, `6ca4e88587`, `b0abad4eb3`): replayed, union of counters/diag only.
- a6df `a6df48078b` -> `09c60ceba1`: MempoolSharedRoom::TrimKeep; LimitSize passes one keep to Expire and TrimToSize; GetMinFee() decays against SizeLimitNow(). Tests `a_shared_room_keeps_what_it_names_from_trim_and_expiry`, `the_min_fee_decays_by_the_shared_limit`.
- 6a `64d690d5c7` -> `923068626c`: D4 host side: ExemptKeys (BFS up pool parents from m_frozen_keys, exact keys), TrimKeep, keep in the TryHold reclaim trim, backstop in OnMempoolBodyLeft (`frozen_held_kept`). Tests (i) `a_frozen_held_bodys_cheapest_mempool_parent_survives_a_trim`, (ii) `..._survives_expiry`, (iii) `a_frozen_mempool_body_survives_a_trim`, backstop `a_frozen_held_body_stays_when_its_mempool_parent_leaves`, F2 `a_winner_moved_into_a_full_mempool_keeps_its_cheapest_parent`; old trim-on-move-in tests now expect the winner kept. `feature_snowstorm_scenarios.py` "Eviction from a full mempool during reconciliation" expected frozen members to be evicted; under D4 arrivals are refused "mempool full" once frozen bodies fill the pool (46 of 60 at tip), and the frozen template makes the block. Found by the sweep: commit 7 failed with JSONRPC -26 (`cm/7bfix-scenarios-before-302f13c088.log`); fixed in 6a.
- new `8d0f345465` "miner: leave out a frozen overlay with an input it can't resolve" (after 6a): each input must spend a member or a chain coin; addFrozenOverlay now requires cs_main. Test `a_frozen_body_whose_parent_is_in_no_pool_is_left_out_of_templates` asserts `template.invalid` 0 (before: 1, the template failed validation and was rebuilt; `cm/7bfix-miner-before.txt`).
- 6b `9273eaa22b` -> `6f4e694f9b`: RunMoveRoomStep resumes by child key (ChildAfter), not index; ROOM_STEP hold point; exempt overflow (v5.25 point 2): UpdateExemptOver, HoldingRoom less `m_exempt_over`, reset at tip, diag `room_exempt_over_bytes`. Tests `a_wide_cone_moves_every_childs_room_though_children_leave_between_steps` (250 outputs; before: 277556 of 278473 bytes moved), `exempt_bodies_past_the_mempools_share_take_holdings_room`.
- 6c-1 `4889640460` -> `d4010a5710`: replayed.
- 6c-2 `950802544d` -> `4fb73d1c19`: EvictNamedMempool skips exempt keys. Test `a_voted_out_mempool_body_over_a_frozen_one_stays`; `hold_evictions` == 1 asserted in `a_held_loser_of_a_frozen_batch_is_evicted_first` (passes before too: an assertion added, not a fix).
- 6c-3a `b732c47a76` -> `e23cd80dc4`: PlanProgressEvictions freed-byte estimate documented (a lower bound: set nodes aren't counted, so a plan may take a little more).
- 6c-3b `be15765e29` -> `0a47bb1c32`: F4. SPACE waits have no timer (HOLD_ROOM_RETRY_US gone); WakeSpaceWaits runs at once on each room event in the owner pass; the 1/s cap stays on the wire HoldSpaceAvailable only. A mempool removal is a room event when holding's use then fits its borrowable room (SpaceAfterRemoval), checked when a body waits here or a refusal for holding's room is outstanding (`m_room_refused`, set for hold_limit from size and hold_budget SPACE, cleared with the wire event and at the tip). Diag `hold_space_waits`, `hold_space_wakes`. Tests: SPACE asserts in `a_step_that_overfills_holding_waits_then_is_hold_budget_node`, `a_body_waiting_for_holdings_room_wakes_when_the_mempool_frees_some`, `a_body_refused_for_holdings_room_hears_when_the_mempool_frees_some` (before: no HoldSpaceAvailable; `cm/7bfix-f4-refused-before.txt`). UpdateExemptOver is refreshed before the step room check.
- 7a `bfaf04529d` -> `407c2801f9`: unmapped drop fallback documented: only that body's room record returns; a descendant named on its own keeps its record, not present, until the tip.
- 7b-1 `5a5da09219` -> `fa55d5902f`: F3 mempool part (earlier amend): ReplaceVariant takes the spent coins, signals TransactionAddedToMempool with them, keeps the loser's entry time.
- 7b-2 `bd9396075c` -> `fc90269180`: D1 point 3: Substitution {winner, loser_incarnation, winner_incarnation} recorded at registration; StillCurrent in Revalidate compares a loser's recorded incarnation against the winner's recorded one; the "other spender" exclusion compares canonical keys; host validates against FindNode(Canon(parent)). Test `a_progress_over_a_replaced_loser_commits_without_a_redo`.
- 7b-3 `20870e7e8e` -> `c5a3667ef5`: F3 host part: spent coins read through CCoinsViewMemPool under cs_main before the swap, when there are spent-coin subscribers; Substitute with both incarnations; LimitSize after the swap (with the keep). Test `a_variant_swap_keeps_the_mempool_to_its_limit`.

Before-outputs: `cm/7bfix-before.txt` (all new tests on the old source with the new tests, hook point and call signatures only: 45 failures; every new test failed except the hold_evictions assert), plus the 4b, miner and refusal-wake files above. F3 before: `cm/f3-before.txt`.

Decisions and deviations:
- The miner fail-safe is a new commit after 6a, not a fixup into `caaeb3d697` 75 commits back.
- Point 2 (exempt overflow) went into 6b, where holding's room (HoldingRoom, moved room) is computed; 6a's simpler limit is replaced there.
- Point 1: holding's own evictions (PlanRoom, PlanShrink) already skip any cone with a frozen key by exact key, so no change; EvictNamedMempool now uses ExemptKeys.
- D3 holds unchanged: the SPACE check comes before any charge, so a waiting chunk runs on wake without a second charge.
- The unmapped fallback is documented rather than changed: it can't be reached without a map inconsistency.
- The re-hold check (4b) is unreachable after D4; it stays as a fail-safe.
- Chronik isn't built here (BUILD_CHRONIK=OFF): the F3 test checks a validation-interface subscriber gets the winner with non-null coins and the loser's entry time.
- The refusal wake (`m_room_refused`) was added while splitting F4: without it a peer refused for a full room heard nothing from a mempool removal unless a local body was waiting.

Sweep, every rewritten commit (`fx/sweep.sh`, `cm/7bfix-sweep.txt`): `ninja -j4 all test_bitcoin`, unit suites snowstorm_holding/host/host_order, mempool, mempool_admission, mempool_overlay, native_batch_admission, miner, minerfund, policyestimator, txadmission_queue, txpackage, txvalidation, txvalidationcache, validationinterface, full_mempool_reconciliation, tx_merklix_mempool, then the 11 functional tests (labels `7bfix-<n>-<hash>`):
- 1 `aa0a30d53e` .. 4 `6ca4e88587`, 6 `09c60ceba1` .. 17 `c5a3667ef5`: unit pass, functional 11/11.
- 5 `b0abad4eb3` (content as before plus the 4b fix): unit pass, functional 10/11, `p2p_snowstorm_stall_recovery` timed out waiting for relay (load average near 30 from other lanes; the same test flaked at s4d2 before). Reruns at 5: 3 of 3 exit 0 (`7bfix-5r{1,2,3}-stall`).
- 7 at the first pass (`302f13c088`) failed `feature_snowstorm_scenarios` (the D4 change above); after folding the test change into 6a, 7 to 17 were swept again.


## Re-review fixes R1-R5, 2026-11-07 (backup ref `backup/snowstorm-daemon-pre-rfix` = `c5a3667ef5`)

Done in the working tree with tests, swept there (unit suites pass, functional 11/11, labels `rfix-wt-*`), stashed ("rfix R1-R5 working tree"; copies in `fx/rfix-tip/`, diff `fx/rfix-all.diff`), then split by an interactive rebase with edit stops at 4b, 6a, 6b and 7b-1, the 6c-3b part applied on its conflict stop, and a reword of 6c-3b. The final tree equals the tested working tree except the position of one test. Before-outputs were taken on the tip with the new tests (and, for R1, the new counter; for R2/R3, a temporary environment toggle restoring the old gate, wake and event sites, since removed).

Commits (old -> new):
- 4b `aa0a30d53e` -> `7a824822b9`: R5, HeldDescendantsOf is ordered parents first over the whole held cone (Kahn over in-cone parent links; a backstop appends anything left). Concatenated BFS cones put a body before a parent reached down another branch. Test `held_descendants_come_parents_first_across_branches` (R->A->X->Y->C, R->B->C; before: `at[parent] < at[key]` failed, 4 >= 1; `cm/r5-topo-before.log`). WithDescendants (older, `f11adb3565`, outside the range) is also BFS though its header says "children after parents"; its callers don't depend on order across branches here, so it is left and reported.
- 4c to 5, a6df: replayed (one test-file conflict at 4c, both sides kept).
- 6a `923068626c` -> `2b89ebd4a4`: R4, ExemptKeys skips a link parent that is a variant of a frozen key (same TxId, other hash) when the child is held. A child in the mempool part would go with a trimmed parent, so there the link still keeps it; the v5.27 rule "evicting that variant ... takes the variant alone" for a mempool child is not implemented (it needs the in-place swap when evicting, beyond this fix). R5: FrozenHeldKept (worklist up held parents from the frozen keys, order-independent) is used by the OnMempoolBodyLeft backstop and by lose() in the drop step, so a winner lost after moving in no longer drops frozen held descendants. No test reaches lose() with a frozen descendant: since 6a a frozen winner is spared by the trim after moving in, so it can't be trimmed then lost. R5 scenario: "Eviction from a full mempool" asserts refusals > 0 (46 at tip), at each refusal the overlay size is at least the mempool's count (every arrival pays more than every resident and spends confirmed coins, so a refusal means every resident is frozen), nothing is held, and mempool usage stays within maxmempool. Message updated.
- 6b `6f4e694f9b` -> `df1afdf936`: R1, UpdateExemptOver returns 0 with nothing frozen; otherwise the excess is the exempt entries' use (from ExemptKeys by GetIter, O(exempt)), scaled by the pool's usage over CTxMemPool::InnerUsage (new accessor for cachedInnerUsage) for their share of the overhead, past the share. The old walk also counted all index overhead as untrimmable, so with nothing frozen it reported 881802 bytes of excess on a half-limit pool. Diags `room_exempt_scans`, `room_exempt_over_rises`, `mempool_min_fee_per_kb`; a log line when frozen bodies first pass the share (R5 min fee). Test `a_full_mempool_with_nothing_frozen_isnt_scanned_per_admission` (before: scans 3, over 881802; `cm/r1-before.log`); `exempt_bodies_past_the_mempools_share_take_holdings_room` checks one rise. Message updated.
- 6c-1, 6c-2, 6c-3a: replayed (a diag conflict at 6c-3b's pick, both kept).
- 6c-3b `0a47bb1c32` -> `61782d7ca8`: R2/R3. BudgetLimit.need: a SPACE waiter's overrun (HoldingUsage - limit), a full-room refusal's own usage. Waiters in a multimap by need; PublishSpaceWaits. `m_room_refused` replaced by `m_refused_need` (smallest outstanding, NO_NEED when none; reset with the wire event and the tip). SpaceAfterRemoval replaced by RoomFree (limit - usage) and NoteRoom: an event when waiters wait and free >= 0, or free >= the smallest refused need; it stores the free room for the owner. NoteRoom at a mempool removal after its held descendants are dropped, at EndHeldBeforeAdmission, after lose(), and at the old progress/room-move event sites. WakeSpaceWaits(free) wakes smallest first while the needs fit, at least one. An evict event (owner flag) for a HeldEvictable naming of a held body and for a freeze while held bodies outside the batch exist wakes the smallest waiter and makes the wire due for outstanding hold_limit/SPACE refusals. The REMOVE handler's ungated wire-due is gone. Diags `hold_space_need_min`, `hold_space_need_max`, `hold_refused_need`. Tests: `a_body_waiting_for_holdings_room_wakes_when_a_held_body_leaves`, `..._when_a_held_body_is_named`, `..._when_a_freeze_makes_losers`, `room_for_one_waiter_wakes_only_the_smallest` (before: 2 woken), `room_short_of_a_refused_need_is_no_space_event` (before: 1 event); all five fail before (`cm/r23-before.log`). Message reworded.
- 7a: replayed.
- 7b-1 `fa55d5902f` -> `3e34a1f477`: R4 test `a_voted_out_variant_isnt_exempt_for_its_frozen_held_child` here, the first commit with the variant test helpers (before, with the 6a skip disabled on the tip: the loser stayed in the mempool; `cm/r4-before.log`).
- 7b-2, 7b-3: replayed.

Decisions:
- The freeze evict event can't see which held bodies became losers without the mempool lock, so any held body outside the batch counts; it costs at most one waiter's retry and one wire event per freeze.
- A waiter's need is its last overrun, used as the estimate of what its next step takes.
- R4 is limited to held children, as above.

Sweep, every rewritten commit (`fx/sweep_r.sh`, `cm/rfix-sweep.txt`, labels `rfix-<n>-<hash>`), same build, unit suites and 11 functional tests as the 7b sweep: commits 1 `7a824822b9` to 17 `521dc6fd9b` all unit pass and functional 11/11, no reruns.

## WithDescendants parents first, 2026-11-08 (backup ref `backup/snowstorm-daemon-pre-wdfix` = `521dc6fd9b`)

WithDescendants' header said "children after parents", but it walked by levels: in R->A->X->Y->C with R->B->C it put C before Y. Its callers, PlanRoom and PlanShrink, reverse the cone to remove children first, so a plan could remove Y before its child C. It now orders the cone parents first (Kahn's algorithm over the cone's own child links, with a backstop that appends anything left), and the header says so. Fixup into `f11adb3565` (the m_children version there); at `7eacad74a2`, where links replaced m_children, the link-based version. Test `a_cone_comes_parents_first_across_branches` (before, on the tip: `parent < i` failed, 5 >= 3; `cm/wd-before.log`). HeldDescendantsOf (4b) keeps its own ordering from R5.

80 commits rewritten from `f11adb3565` (-> `1f23f4cd32`). Each differs from its original only in snowstorm_holding.{cpp,h} and the 29-line test; messages unchanged (checked per commit). Range hashes (old -> new): 7a824822b9 -> d14471dc07, 25ba8a9310 -> e889da3a47, 9952204689 -> e21d505fbd, bd4af0eb56 -> b46df6e46a, 5ed48869af -> 7c7b4ab617, 2277824a00 -> bf34588b1b, 2b89ebd4a4 -> be6700d87e, 43d78c9ea9 -> 84900b3a3c, df1afdf936 -> e7f5d320c2, 6f4f0ce258 -> 8fbc3dcca6, 807a6b63ec -> 4013f967af, 247da53637 -> 95740597ed, 61782d7ca8 -> 34636b4faf, 3ee22d2545 -> 8087cbd1d6, 3e34a1f477 -> 33da9098ec, 22631baab1 -> 268665930a, 521dc6fd9b -> ae3065f015 (tip).

Sweeps: the 7 older commits touching holding code (1f23f4cd32, 6414bd5a7e, b4b9c3a47d, b3a52d186d, bc2e0e1985, 64ff06c694, 0ab6a5332a) build and pass `snowstorm*` and mempool_tests (`cm/wd-sweep-old.txt`); the other older rewritten commits differ from these only by unchanged holding code and weren't built. The 17 range commits: unit pass at all 17; functional 11/11 at 13 of them and 10/11 at commits 9, 11, 13 and 17, each time `p2p_snowstorm_stall_recovery` timing out waiting for relay (`cm/wd-sweep.txt`). Reruns: 3 of 3 pass at 17, 2 of 2 at each of 9, 11, 13 (`wd-17r*`, `wd-r{1,2}-*`). The change touches only holding's eviction order, which that test doesn't reach.

R4's mempool-child case stays as is, pending the contract's v5.28 decision.

## Core v5.33, withdrawals, step 8, 2026-11-08 (backup ref `backup/snowstorm-daemon-pre-v533` = `ae3065f015`)

- `b60153296c` imports the core at contract v5.33 (`228f26e1be`). The src/snowstorm tree is byte-identical to impl's (tree `e178af3569`). The host built unchanged. The Execute visitor has no static_assert, so before the next commit the new action was ignored. The unit suites (17) and snowstorm-impl-tests pass.
- `1d77b47cc3` handles `HeldEvictableWithdrawn`:
  - The shadow entry must match by key and incarnation, else the withdrawal is ignored.
  - A held body leaves `m_hold_evictable` if that incarnation is the one named.
  - A mempool body queues `JobReturnRoom{tip, key}` on the job thread. It runs FIFO behind the naming's move and ahead of any later naming's, and calls `ReturnRoom`, which ends the record as a drop does. The later drop's `ReturnRoom` finds no record and is a no-op. A move step after the return finds no record and stops.
  - A return queued at an older tip does nothing, since the tip already cleared every record and one there now is a later naming's.
  - New diag counters: `room_withdrawals`, `room_withdrawals_lost` (queue full; the room stays moved until a drop or the tip) and `room_withdrawals_stale`.
  - Five tests: room returns and the drop returns nothing more; another incarnation is ignored; re-naming after a withdrawal moves the room again; a withdrawn mempool body isn't evicted first; a withdrawn held body isn't evicted first. Before the fix, four fail and the ignored-incarnation guard passes (`cm/withdraw-before.txt`).
  - At this commit: 17 unit suites pass, impl tests pass, functional 11/11 (`v533-1d77b47cc3-*`), and stall_recovery passed.
- R4 against v5.33 (item 11, "A loser variant and a frozen child", v5.28 daemon's choice): the text now matches the daemon.
  - Through a held child, the variant isn't exempt (ExemptKeys skips it).
  - Through a frozen mempool child, the mempool's link keeps the variant exempt on every path until the drop relinks the child. That covers trimming and expiry (TrimKeep in txmempool), reclaim (TrimKeep in the commit's TrimToSize) and HeldEvictable-first eviction (ExemptKeys in EvictNamedMempool).
  - No change.
- Step 8, against v5.33 item 11:
  - `e602d3707a` removes the depth limit: the check, `Body::depth`, `DepthOf` and `max_depth`. `child_of_a_held_body_is_held` now holds a chain of 10 held bodies; before the change it stopped at 4.
  - `718b11b1d5` removes the walk cap: `HOLD_ANCESTOR_WALK`, `WALK_LIMIT`, the walk_limit parameters, and the hold_budget node refusal. The new test `a_held_body_over_a_long_mempool_chain_is_held` holds a body over a 1,101-deep mempool chain, which was refused before.
  - `55154029cc` charges the one-shot counts to holding's room. `SeenUsage()` counts per entry (node, one bucket and the list) and is part of `Usage()`. The tip releases the buckets (clear and rehash(0); `= {}` keeps them). It removes `max_outpoints`, `OutpointCountHasRoom`, the full-table hold_limit, `-snowstormholdoutpoints` and the test `a_full_outpoint_table_is_a_hold_limit_after_validation`. The new test `one_shot_counts_are_charged_to_holdings_room` failed before (Usage unchanged by counts).
  - The counts stay in their own container beside the map, keyed by outpoint, rather than inside the map's entries. That is a structural difference from the text with the same bound and charge.
  - Exposed by 8d: `room_for_one_waiter_wakes_only_the_smallest` failed 5 of 8 runs; at 8b it passed 6 of 6. The woken waiter's steps finished inside the test's 500 ms window. Its commit was refused for room with only 188 bytes free, short of the 837 it needed, and the end of its progress then woke the second waiter, a separate event. The test now gates the woken waiter's steps until the count is read: 8 of 8 pass.
  - Holding's room in entries (`max_bodies`, 1/8 of M) is unchanged: v5.33 keeps "1/8 of the pool's memory budget and of M". The per-donor count stays derived from it.
  - Before outputs: `cm/s8-before.txt`.
- At 55154029cc: 17 unit suites and impl tests pass; functional 11/11 (`s8-55154029cc-*`), stall_recovery included.
- The 7b observation (a winner trimmed on move-in re-held without its parents) was already fixed in the F-fix round: at 4b the re-hold requires every input in the pool or the chain, else `winners_lost_parent` (see 7bfix, line "4b `6fd459a50a` -> `aa0a30d53e`"), and since the frozen exemption the trim can't take the moving winner or its ancestors. Current regression test: `a_winner_moved_into_a_full_mempool_keeps_its_cheapest_parent` (passes; `winners_lost_parent` 0). The "Not done" note in the first report of this round was a stale copy of the 7b line. No rewrite.

## v5.33 daemon review fixes F1-F6, 2026-11-09 (backup ref `backup/snowstorm-daemon-pre-rv533` = `55154029cc`)

Six bug findings of the review of `b60153296c^..55154029cc`. Each fix has a test that failed first and is folded into the commit that introduced the fault. The rewrite runs from e7f5d320c2 (14 commits). The fixes were first validated together as one diff on the old tip (`backup/rv533-validated-tip` = `5e5b361eef`). The final tree differs from it only in member placement, comments, test order and one test helper.

| Finding | Fix | Folded into (old -> new) | Test, before output |
| --- | --- | --- | --- |
| 1 withdrawals flood the job queue | One `JobReturnRoom` per `Execute` carries all its withdrawals. Withdrawn keys go into `m_withdrawn` under `m_frozen_mutex` at once, with a token each; `EvictNamedMempool` skips them. A re-naming in the same call flushes the pending return first. | 1d77b47cc3 -> f555b1b091 | `many_withdrawals_and_a_freeze_lose_no_job`; before: 6 withdrawals and 2 drops lost (`cm/rv-before-many_withdrawals_and_a_freeze_lose_no_job.txt`) |
| 2a `HeldAncestors` at every commit | `protect` is a predicate over the charged `ancestry.set` (`InSet`) | e602d3707a -> 271beffac6 | check in `child_of_a_held_body_is_held`; before: 55 visits (`cm/rv-before-child_of_a_held_body_is_held.txt`) |
| 2b `PlanRoom` cones O(H^2) | `PlanCone`: a blocked cone marks the path above its stopping body; planned bodies aren't walked | e602d3707a -> 271beffac6 | `a_plan_walks_each_held_body_about_once` (N=60); before: 1831 visits against a bound of 180 |
| 3 held-body race | `m_naming_epoch` is bumped at each withdrawal. If the commit sees it changed, it plans again with nothing named (counter `plans_redone`). | 1d77b47cc3 -> f555b1b091 | `a_naming_withdrawn_before_the_commit_saves_its_body`; before: the named body was evicted |
| 4 count growth left out of the plan | `CountGrowthOf` is added to `usage` | 55154029cc -> f381062e5e | `a_plan_counts_what_a_body_adds_to_the_counts`; before: growth 0 against 9728 bytes |
| 5 tip ABA | `tip_generation` on `JobMoveRoom` and `JobReturnRoom` | e7f5d320c2 -> f63d3b91fc (move), f555b1b091 (return) | `a_naming_queued_across_a_change_back_to_its_tip_moves_nothing`; before: 0 stale |
| 6 uncharged walk on re-hold | The re-held winner keeps its ancestry set and is not rebuilt. Test hold point `MOVE_IN`. A move-in counts only when the winner is still in the mempool. | 718b11b1d5 -> 589d846edb | `a_winner_gone_as_it_moved_in_is_held_again_without_a_walk`; before: `rehold_walked` 1 |

Placement decisions (reversible, recorded):
- F2a and F2b fold into e602d3707a, not 1f23f4cd32. Under the depth limit of three, both walks were bounded by the inputs of the bodies they visit. Removing the limit made them proportional to holding.
- F6 folds into 718b11b1d5, not 4b. Before the walk cap was removed, a held body's mempool ancestry was capped at hold time, so the re-hold walk was bounded.
- These choices keep the rewrite inside the reviewed range, except for e7f5d320c2, where the move job's tip check began.

F5 finding: the reported ABA can't happen here. In ABC every disconnect re-adds the whole mempool with new entry ids, so the old incarnation checks already refused the stale move. The test checks for that. The generation check is defense in depth. Its before output shows only that nothing was counted stale.

Return-job ABA: also benign. Jobs run in FIFO order, so a stale return runs before any later naming's move and finds no record.

Held: the reviewer's one-shot-count room finding (counts can fill holding's room and can't be evicted). It waits for the contract author.

Open, not changed:
- `PlanShrink` still walks cones with `WithDescendants`.
- `PlanRoom`'s named pass scans `m_by_rate` and calls `EvictableFirst` per body, which is O(H) per plan.

Sweep (`fx/rv/sweep_rv.sh`, `cm/rv-sweep.txt`): all 14 rewritten commits build and pass the 17 unit suites. Functional tests ran 11/11 at the 5 targets, tip included. At the tip `f381062e5e`, `snowstorm-impl-tests` passes. The new tests pass 5 of 5 repeats.

## Contract v5.35 outpoint limit, first pass (superseded by the folded redo below), 2026-11-09 (backup ref `backup/snowstorm-daemon-pre-v535` = `f381062e5e`)

Contract v5.35 is at parent `3a1b7a6bb1`, daemon (impl) `48c5685f50`, span `6db89839...28f02`. It removes the outpoint limit's persistence through the tip.

The whole change is folded into the tip commit, `f381062e5e` -> **`306aedb3da`** "snowstorm: count the outpoint limit over the bodies in the pool". That commit already defined the counts' room charge and the tip-only release. The persistence itself dates from 1f23f4cd32. The older commits stay as they were, because each implemented the contract of its day: v5.35 classes this change as an owner decision on host policy. Decision recorded here; it can be reversed.

What changed:
- **The limit.** `OutpointsAtLimit(tx)` counts the map's other spenders, held or in the mempool part. Removed: `m_seen`, `m_seen_heap`, `SeenUsage`, `CountOutpoints`, `CountGrowthOf`, the tip-time `rehash(0)` and the mempool-spender callback.
- **The charge.** `UsageOf` charges each spending input one whole map entry: node, bucket and a 4-spender list. That is an upper bound, since spenders share an entry, and it is freed with the body.
- **The room event.** An outpoint-limit `hold_limit` records its listed outpoints in `m_outpoints_wanted`. Past 4096 entries, any departure counts. `ShadowRemove` calls `OnSpenderLeft`, which marks the space event due. The event and the tip clear the record.
- **Wording.** "one-shot" is renamed in host and holding code and tests. The core copy in `src/snowstorm` is untouched; its `events.h` comment still says one-shot and changes at the next core import.

Tests:
- `outpoint_limit_frees_a_place_and_lists_only_the_full_outpoint` replaces `one_shot_count_never_frees...`. A fourth spender fits once a held one leaves, and again once the mempool's leaves.
- `a_plan_counts_a_bodys_entries_in_the_map` replaces F4's test.
- `an_outpoints_entry_lives_while_a_body_spends_it` replaces `one_shot_counts_are_charged...`.
- `a_spender_leaving_frees_its_place_with_a_room_event` is new. Before output `cm/v535-before-room-event.txt`: no event, and the fourth stayed refused.

Results at `306aedb3da`: 17 unit suites pass, impl tests pass, functional 11/11 (`v535-306aedb3da-*`). The new order test passed 5 of 5 repeats.

Open: holding's pool nodes and map entries for mempool-part bodies are still charged to neither part. That predates this change.

## Contract v5.35 outpoint limit, folded, 2026-11-09 (backup ref `backup/snowstorm-daemon-pre-v535` = `f381062e5e`)

Contract v5.35 is at parent `3a1b7a6bb1`, daemon (impl) `48c5685f50`, span `6db89839...28f02`. It removes the outpoint limit's persistence through the tip.

Owner rule: a later change that only revises code the stack introduced folds into the commit that introduced it, whatever the contract class. A first pass folded everything into the tip (`306aedb3da`, kept as `backup/v535-tip-folded`) and was rejected for placement. The redo rewrote all 85 commits `1f23f4cd32..f381062e5e` from the backup by per-commit tree transforms (`scratch/daemon/fx/v535b/transform.py`, `rewrite.py`, `msgs.py`, `charge.py`). The history never had persistence. New tip **`21e6d856ce`** (84 commits; `backup/v535b-redo-tip`). Old-to-new map: `fx/v535b/mapping.txt`.

Where each part landed:
- **The live limit**, at `1f23` (`75b65c8015`). No `m_seen`, `CountOutpoints`, `OutpointCountHasRoom` or `max_outpoints`. Before the map, `OutpointsAtLimit(tx, mempool_spender)` counts held spenders (`m_spenders`, less the body itself) plus the mempool's spender. From `bc2e` (the map) it is `OutpointsAtLimit(tx)` over `SpendersOf`, and the host's `spender_of` lambda is gone.
- **The room event**, at `9ab9` (`9bd1c8d2d7`), where the outpoint-limit `hold_limit` began: `m_outpoints_wanted` (bound 4096, then any departure), `WantOutpoints` in `CompleteVerdict`, `OnSpenderLeft` from `ShadowRemove`, cleared with `m_hold_limit_outstanding`.
- **The node-scope hold_budget for the count** (`6414`) and **the full-table hold_limit** (`e0a0`) never exist. `e0a0` keeps only its `SharedWithTracked` extraction, reworded "find a full set's shared outpoints in a function of their own". `-snowstormholdoutpoints` never exists.
- **F4, the per-entry charge**, at `be67` (`5c9bb9971b`), where `UsageOf` began: each spending input is charged one map entry, freed with the body.
- **The mempool-part charge** (open item), also at `be67`. Holding keeps `m_mempool_usage`, each mempool-part body's node and map entries (`MempoolUsageOf` = `UsageOf` less the transaction and `Body`), added in `AddNode` and removed in `RemoveNode`. The host's `MempoolPartUsage()` is the mempool's own usage plus that. Holding's room reads it; `MempoolLimit` counts it into `usage`; `MempoolLimitNow` returns the mempool's limit less it. It can't go at `bc2e` where the map came: until `be67` the mempool part had no shared budget to charge. A trim takes the side charge as fixed at its start, so it can remove up to one body's entries' worth more than needed.
- **Wording** renamed in each commit as the code appears, including "the outpoint count" in the `HoldScope` comment (`6414`, `fec9`) and "the count" in `e21d`'s commit-lock comment. Messages rewritten: `1f23`, `9ab9`, `6414`, `a334`, `b4b9`, `e0a0`, `e21d`, `be67`.
- **The waiter-test gate** from `f381` moved into `f674`, where `room_for_one_waiter_wakes_only_the_smallest` began, since the entry charge exists from `be67`.
- `f381` became empty and is dropped.

Tests:
- `outpoint_limit_frees_a_place_and_lists_only_the_full_outpoint` (from `1f23`; pre-map form uses the callback). Before output `cm/v535b-before-outpoint-limit-frees.txt`.
- `a_spender_leaving_frees_its_place_with_a_room_event` (from `9ab9`). Before output `cm/v535-before-room-event.txt`. Its end accepts the fourth body held or in the mempool: before the map holds conflicts, it enters the mempool once the mempool's spender leaves.
- `an_outpoints_entry_lives_while_a_body_spends_it` (from `bc2e`). It characterizes the map, which already freed entries; it doesn't fail before.
- `a_plan_counts_a_bodys_entries_in_the_map` (from `be67`).
- `a_mempool_part_bodys_entries_count_in_its_usage` (holding) and `the_mempool_parts_entries_and_nodes_count_in_its_usage` (host order; from `be67`). Before output, with the accounting removed: `cm/v535b-before-mempool-part-charge.txt` (4 failures).

Checks:
- No forbidden symbol (`m_seen`, `CountOutpoints`, `OutpointCountHasRoom`, `max_outpoints`, `snowstormholdoutpoints`, `SeenUsage`, `CountGrowthOf`, one-shot, outpoint count) outside `src/snowstorm` in any new tree.
- Tip vs `306aedb3da`: the mempool-part charge and its two tests; `WantOutpoints`/`OnSpenderLeft` sit before `ShadowRemove` (consistent placement from `9ab9`) instead of before `OnHeldLeft`; `NO_SPENDER` is dropped from the map era on; the two stale count comments are fixed; the room-event test's end is looser (above).
- The only commits whose own diff changed: 1, 3, 49, 50, 54, 56, 60, 61, 63, 65, 66, 70, 72, 73, 74, 76; 85 is dropped.

Sweep (`cm/v535b-sweep.txt`): all 84 commits build and pass the 17 unit suites. Functional, at the 16 commits whose own diff changed and the tip: 11/11 at 60, 61, 63, 65, 66, 70, 72, 73, 74, 76 and the tip (84).
- Commits 49, 50, 54 and 56 were 9/10 because the 2 GB tmp guard stopped `feature_snowstorm_drop_race`. With the guard raised to 20 GB, drop_race passes at each new commit and at its original (`cm/v535b-final.txt`).
- At 1 (`1f23`, same tree as `bd02164a01`) and 3 (`9ab9`), `feature_snowstorm_block` and `feature_snowstorm_scenarios` fail, or flood the debug log past 20 GB, on the new and the original commit alike, at the same wait_until. They predate the rewrite. `p2p_snowstorm_hostile` at 3 passes on both once the guard allows it.
- Tip `21e6d856ce`: impl tests pass. All of test_bitcoin has one failure, `rpc_batch_snapshot_tests/atomic_batch_capacity_accounts_for_parent_child_links`. It fails the same way on the original `f381062e5e` and uses a plain mempool, so it isn't this work's.
- `gsuite.sh` stops a run past 20 GB of tmp or under 6 GB free, and removes a run's tmpdir only when it passed. Kept failed dirs have files over 1 GB trimmed to their last 200 MB.

The core copy in `src/snowstorm` is untouched; its `events.h` comment still says one-shot until the next core import.

## Seven-peer floor before the v5.3 core, reply limit from the first host commit, 2026-11-10 (backup refs `backup/v535c-before-floor-move` = `21e6d856ce`, `backup/v535d-before-limiter-move` = `540a5ced82`, `backup/v535e-before-receipt-fold` = `2e09b76d0c`)

`snowstorm/daemon` = `backup/v535e-candidate` = `c347d78422`, 116 commits from `1b07762d6d~1`. The tip tree equals `21e6d856ce` except the room-event test's last check, now `InMempool(over) != (held_size == 3)`.

Why: `feature_snowstorm_block` and `feature_snowstorm_scenarios` failed from the v5.3 core import (`3475def181`) until the seven-peer floor and the 8- and 9-node test meshes, six commits later. With three peers, rounds never settled, and the frame exchange filled the `-debug=net` log past 20 GB.

- **Floor first.** The floor (old `613f`) plus the fitted functional tests (old `6963` and `f5ff`) are one commit, `cf6ce27e32`, before the import. On the old core, block, scenarios, few-peers, hostile and reconciliation all pass with them (`cm/v535d-exp.txt`). The import `b41e0d18f2` keeps 3475's patch-id.
- **Reply limit.** The per-peer reply byte limit (old `9324`, raised in `c437`) is in the host's first commit, `e4e5b178de`: 2 MiB/s and a burst of four largest frames. Until the core knows its reply kinds it counts every kind but a poll. `1f2510a847`, after the import, names the five reply kinds as at the tip. The test `replies_past_a_peers_byte_limit_are_dropped` is in `df56ac84b0`, the first harness that can drive a host. It fails without the limit (`cm/v535d-before-reply-limit.txt`). Old `9324` is now `df0efabba9` "answer polls below the floor"; `c437` became empty and was dropped.
- **Held bodies in the shadow checks.** The `held_size` term in the block and scenarios shadow checks, and the tightened room-event ending, are in the hold-bodies commit. `feature_snowstorm_conflict.py` is in the `-snowstormcontestedbound` commit.
- **Receipt check.** The block test's check of the node without an overlay is folded into the block test commit `ebc839d875` (old `7e958f2b27`, now dropped). A coinbase-only block can match an empty overlay, so the unfolded check failed in 3 of 12 reruns at commits 8 to 19 (`cm/v535d-block-rerun.txt`).

Frame rate (`fx/rate/`, `cm/rate-tip-mesh4.txt`, `cm/rate-tip-mesh8.txt`), measured at the tip with frame counters:

| Mesh | Rate |
|---|---|
| 3 peers | 0 Snowstorm frames |
| 7 peers, idle | 9.9 polls a second per peer (`idle_poll_interval` 100 ms) |
| 7 peers, steady traffic | about 140 polls a second per peer, 1% owner thread |

While items are active, the core opens the next round as soon as the last one ends (contract §6.9), so the round rate follows reply latency. The host doesn't bypass this. One peer can't raise our rate above what the slowest honest sampled peer allows. A sample that is entirely hostile is bounded only by the reply byte limit, about 15k match replies a second per peer. Whether to bound the busy-epoch round rate is a contract question, left with the owner.

Sweep (`cm/v535d-sweep.txt`, after the `== receipt fold` line):
- Positions 1 to 5 were unchanged from the earlier run, which passed them.
- Positions 6 to 116 on `c347d78422`: every unit suite present, and block and scenarios once they exist, pass at every commit.
- The full Snowstorm functional set passes at 16, 32, 33, 34, 38, 40, 42 and 116.
- Builds ran under the shared lock `scratch/heavy-build.lock`.
- After the reboot on 2026-11-09 the toolchain was unchanged: Apple clang 21.0.0, SDK 26.5.

## Off, lock order
- ENABLE_SNOWSTORM=OFF: lotusd builds; `-snowstorm=1` exits 1 with a message. Scratch build dir removed.
- DEBUG_LOCKORDER: not usable on this base. Fixed the constructor's `_clear()` assert. Next is a report in ConnectBlock (`m_mempool->cs` TRY at validation.cpp:6039 under the check-queue control mutex), reproduced with `mempool_parallel_admission.py` and no Snowstorm. With a temporary report-only sync.cpp (never committed, build dir removed), a later `disconnected_transactions.cpp:145` assert stopped nodes during `generate` in every test, so no lock-order evidence for Snowstorm paths past startup and the first blocks. Thread-safety annotations compile clean.

## Final state
- SUPERSEDED, and the review shows it hid a flaky test (M5): All four functional tests pass twice in a row on the final tree; snowstorm_host_tests and net_tests pass; `ninja -j6 all` clean. See "Review fixes" and the run list there.

## Core v5.36: catch-up and the yield removed (2026-11-10)

- Backup `backup/v536-before-import` = `c347d78422`. New `snowstorm/daemon` = `backup/v536-candidate` = `6366b3f584`, still 116 commits from `1b07762d6d~1`.
- The v5.33 import `9d63dc31f7` is replaced by `7fc2d9ff0d` "import core at contract v5.36": `src/snowstorm` from core `de66690374` (`snowstorm/node-impl-v527`), with `CONTRACT.md` and `docs/DECISIONS.md` from contract commit `f5dffa093c` (citation fix only; `7b10bed21b` is already in the core). The normative span of the node repo's `docs/lotus-v2/snowstorm.md` hashes to `0e80d070...35e1ed`, as given.
- Host fit, inside the import commit because the stats field goes with it: `getsnowstorminfo` and `contrib/bench/snowstorm/measure.py` drop `catchup_rounds`. No other host code used catch-up, the yield, mode 2, REPAIR scope, the catch-up `Config` fields or `frozen_conflict_with_network`.
- The three commits above it replay unchanged: `95807c4fcd`, `a8873878ba`, `6366b3f584`. `95807c4fcd`'s message no longer says the core withdraws a naming at a yield.
- Sweep `scratch/daemon/fx/v536/sweep.sh` -> `cm/v536-sweep.txt`. All four commits: build (24 warnings, the same host and test warnings as before, none in the core), 17 unit suites, impl and math tests, all 11 functional tests. One failure, `p2p_snowstorm_stall_recovery` at `a8873878ba` (unrelated-tx arrival timeout); 3 of 3 reruns there pass. Full `test_bitcoin` at the tip: only the known `rpc_batch_snapshot_tests/atomic_batch_capacity_accounts_for_parent_child_links` failure.

## Mempool policy seam, first part (2026-11-10)

Branch `snowstorm/mempool-seam` on the lotusd pin `9f26f7c0e1` (backup `backup/seam-s0-s5a` = `7f4298645e`). Not yet under the Snowstorm stack; the host commits aren't rebuilt.
- `86aaad1442` S0: the constructor's clear under the lock (844c moved down).
- `9e6373a97e` S1: `MempoolPolicy` in `MemPoolOptions`, `OrdinaryPolicy` by default; membership calls and tip sections (the journal sink's points). Tests `mempool_policy_tests`; the tip-section test fails with the ActivateBestChain section removed.
- `1789332d34` S2: `ValidateOutsideMempool` (0ab9 + 1451, generic names, reject reason `script-charge-refused`). Tests `outside_mempool_tests`; the fee-floor test fails with the static floor removed.
- `699117a08a` S4: `SizeLimit`, `SizeLimitNow`, `TrimKeep` on the policy (fe6d). `GetMinFee()` now reads the limit as last read under the lock: in fe6d it called `SizeLimitNow()`, which asserts the mempool lock, from callers that don't hold it (net_processing feefilter, metrics, snapshots).
- `7f4298645e` S5a: `ReplaceVariant` and `InnerUsage` (b0c2, d6b8), with a mempool-level variant test.
- Not written: S3 (held indexes), S5's Promote and Demote, S6 (template policy; needs S3's held lookup). S2's `OnConflict` hook was left out: the host's hold path starts after the ordinary refusal, so nothing needs validation to call back.
- `rpc_batch_snapshot_tests/atomic_batch_capacity_accounts_for_parent_child_links` is flaky, not a regression: at S0 (a one-line lock move) 3 runs gave fail, pass, fail, and at the seam tip 4 runs gave 1 pass and 3 fails. It passed once at the pin.
- Unit suites at the seam tip (19 mempool, validation and miner suites): only that flake.

## Mempool policy seam complete (2026-11-10)

`snowstorm/mempool-seam` = `backup/seam-s0-s6-final` = `358cf8977c`, 7 commits on the pin `9f26f7c0e1`. Earlier backups: `backup/seam-s0-s5a`, `backup/seam-s0-s6` (before the min-fee test fold).
- S0 `86aaad1442`, S1 `9e6373a97e`, S2 `1789332d34`, S4 `3a7b196498` (now with `the_min_fee_never_asks_the_policy`, which fails when GetMinFee asks the policy: 3 reads != 2), S5a `c59067edc7`, S3 `3cc61dab30` (held set, storage only; test that a held descendant survives its live parent's removal and the policy is told), S6 `358cf8977c` (template policy, `TemplateLayer`).
- No Promote/Demote: winners move in by `ProcessTransaction`, and a voted-out live body only has its room moved.
- Per-commit check `fx/v536/seam-sweep.sh` -> `cm/seam-sweep.txt`: every commit builds and passes its suites (mempool_policy, outside_mempool, mempool, mempool_admission, miner, txvalidation, policyestimator, validation_block), with no warnings in the seam's files.
- Host rebuild not started. Commits touching engine files: 2, 7, 13, 38, 42, 97, 104, 106, 107, 113 (positions above the pin). Old-API users: 41, 58, 95, 99, 105, 115, 116, 117. Interplay: the seam's validation has 14516946b4's chain-plus-ancestors semantics, so its host part (passing mempool ancestors) moves to 38/41. The host binding (journal sink, shared room) becomes a `SnowstormPolicy` built in init before the mempool, bound by the host at 4.

## Seam review fixes (2026-11-10)

An independent review of the seam found problems; fixed in the commits that introduced them before the host rebuild. Backup `backup/seam-pre-review` = `358cf8977c`. New `snowstorm/mempool-seam` = `1504ac0ce9` (also `seamhost/seam-review`): S0 `86aaad1442` (unchanged), S1 `4999353696`, S2 `ed7104393f`, S4 `a056678568`, S5a `c50196d81c`, S3 `c6ee1b7228`, S6 `1504ac0ce9`. Built by `scratch/daemon/fx/seamhost/seamfix.py` (each commit's tree = its original plus the edits of it and those below; the top equals the tested tree). Messages in `fx/seamhost/msg-S*.txt`.
- S3: `Hold` dedupes parents (one link per parent). Held order follows the links (`HeldParentsFirst`, depth first without recursion, ids only between unrelated bodies), so a parent evicted and held again still comes first. `ReplaceVariant` moves the replaced entry's held children's links to the variant (`RelinkHeldChildren`). `GetCoinsCacheSizeState` counts live plus held usage. `snapshot.cpp`'s `max_mempool` stays the configured size: it is the budget live and held share (decision, not changed).
- S5a: `ReplaceVariant` runs under one `ScopedSnapshotDefer` and keeps the unbroadcast flag and the finalized entry. Decided and recorded in the message: the removal (CONFLICT) then addition signals stay, since the body changed and hash-keyed subscribers need the removal; the reused entry id stays, since parents-first order by id needs it, and a relay cursor past it not announcing again is right for TxId announcements. Finalized state has no test (needs Avalanche finalization).
- S2: an ancestor counts only if none of its outputs is a chain coin and each coin it spends is a chain coin, another counted ancestor's output or a live entry's output (fixed point, any order). Limit: an ancestor spending only flag-3 inputs can't be checked. Pay-before-scripts test now uses a well-formed bad signature (the old `OP_0` scriptSig was refused as undersized, so the existing "bad script is refused" check never reached scripts).
- S1: fast-sync pivot and snapshot activation begin their tip sections; snapshot activation guards a null tip.
- S6: an overlay template holds only the overlay (no ordinary top-up): a receiver rebuilds the block from the same overlay. Code was right; the policy comment and message said "before any ordinary selection" and now say "instead of". `mempool-policy.md` §1.1's "an overlay to place first" reads the same way and is superseded by this. The INVALID fallback's skip resets after that template.
- S4: the tautological ordinary-limit test is replaced by one where the policy's limit replaces the configured size both ways.
- Not changed: `TrimToSize` with a keep set is quadratic in the kept count (each pass rescans); fine at current sizes.
- Each new test fails with its fix reverted (`cm/seamrv/before-fix.txt`, one build with all fixes reverted and the charge moved after scripts). Passes at the top: `cm/seamrv/unit-fixed.log`. Per-commit sweep `fx/seamhost/seam-sweep.sh` -> `cm/seamrv/sweep.txt`.

## Host rebuilt onto the seam, Pass A (2026-11-10)

Seam per-commit sweep (`cm/seamrv/sweep.txt`): all seven build and pass their suites. Two new lock-analysis warnings in S4's `the_policy_limit_replaces_the_configured_size` (CoinsTip and LimitSize outside the visible cs_main) fixed in S4 and carried up (`fx/seamhost/tsafix.py`): `snowstorm/mempool-seam` = `6a11441eea` (backup `backup/seam-pre-tsa` = `1504ac0ce9`), warning-free at the top.

Pass A branch `seamhost/a` (115 commits on the seam; backup of the old stack `backup/seamhost-pre-daemon` = `6366b3f584`). Built from `seamhost/x` (`xform.py`: old trees with the seam's engine files and renames) by `fx/seamhost/pick.sh` with a hand refit per commit where needed (`refitN.py`, `msg-NNN.txt`), rerere for repeated conflicts.
- 2: the journal is a plain recorder, no longer a mempool sink.
- 4: `node::SnowstormPolicy` (in snowstorm.h) is the mempool's policy with -snowstorm: it forwards every call to a bound host through an atomic pointer and answers as OrdinaryPolicy while unbound. init builds it before the mempool when -snowstorm is set and compiled in; the host binds under the mempool lock at construction and unbinds under it in Stop. The host is a MempoolPolicy whose membership calls feed the journal. `SnowstormFrozenLayer` is a final `TemplateLayer` (`Prev()` casts the base link); the node's TemplateOutcome enum is gone. From here the host also counts NO_OVERLAY templates, since the miner reports every template to the policy.
- 7: the host's TemplateOverlay is ChooseTemplate (template lag); the miner change itself is the seam's. Message describes the seam's checks.
- 19: the order-test fixture builds the chain with a SnowstormPolicy (`g_mempool_policy_for_test`) and passes it in the dependencies.
- 30: the loop destructor is TemplateLayer's now; the commit keeps only the small-stack tests (`test: free a long frozen chain on a small stack`).
- 39: holding, given the mempool, mirrors each body into the mempool's held set with its held parents (`MirrorHold`/`MirrorEvict`), which gives the entry id. A Pass A bridge; Pass B makes the held set the storage. 98: the mirror runs before the pool node is added, so the node carries the mempool's id.
- 40: comment says the hooks are installed before the host binds to the policy.
- 41: validation sees the chain plus the held ancestors and the walked mempool ancestry (from 97, folded; 97 dropped); 97's test `a_held_body_pays_only_the_static_relay_floor` moved here. Static floor from 41.
- 42: the host's AvoidsInputsOf is SpendsFrozenInput; RestrictsOrdinarySelection serves both interfaces. SnowstormInterface keeps FindHeld/IsHeldTxId/RestrictsOrdinarySelection/SpendsFrozenInput: host tests call them.
- 58, 89, 99, 100, 101, 117, 119: no `AllocateEntryId`; the id is read back after Insert.
- 99: S2 counts an ancestor only when its own spends resolve, so parents only no longer validates a grandchild of a held body (`child_of_a_held_body_is_held` failed at 103). Validation now gets the non-held parents and every held ancestor; 118 takes the held ones from the ancestry set already paid for instead of `HeldAncestors`. Messages of 99 and 118 say so.
- 105: room is the host's policy overrides; no SetSharedRoom. 106, 113: test-only commits now, messages rewritten (113's variant test also covers subscriber coins for ReplaceVariant, which the seam's own test doesn't).
- Dropped: 13 and 38 (engine only, empty on the seam), 97 (folded into 41), 104 (the seam's mempool_policy_tests cover it).
- Pre-existing warnings left: `missing field 'parents'` for BudgetLimit initialisers (since 89, which added the field), nodiscard ProcessTransaction in two host tests (since 107).
- Top `d323c91dcd` (same tree as `24e81edaad`): unit suites pass (`cm/seamrv/a/unit-top.log`, 325 cases), all 11 Snowstorm functional tests pass (`cm/seamrv/a/f-atop.txt`). Per-commit sweep `fx/seamhost/a-sweep.sh` -> `cm/seamrv/a/sweep.txt`.
- Per-commit sweep (`cm/seamrv/a/sweep.txt`): every commit builds and passes the Snowstorm and seam suites it has, except commit 3, which didn't link in the old stack either: it adds net/snowstorm_net.cpp and node/snowstorm_policy.cpp and its tests but listed neither in src/CMakeLists.txt until commit 4. Commit 3 now lists them (`fx/seamhost/fix3.py`; only its tree changed; backup `backup/seamhost-a-pre-fix3` = `24e81edaad`), and builds and passes. Candidate ref `snowstorm/seam-host-a` = `d323c91dcd`.
- Transient warnings from the old stack, gone by the top: `held` not handled in a switch (36 to 40, until 41 handles it), RunStalledRelay's negative capability (from 61, until a later lock annotation), an unannotated GetIter in 105's trim keep lambda (until 107).

## Host on the held set, Pass B (2026-11-11)

Holding now keeps its bodies in the mempool's held set, from the holding commits up. There is no copy any more. Backups: `backup/seam-host-a-pre-passb` = `d323c91dcd` (the Pass A tip), `backup/seam-pre-passb` = `6a11441eea`, `backup/seamhost-b-seam` = `bdfecd1e53`, `backup/seamhost-b-pre-c4` = `0faeee4d93`.

Refs:
- `snowstorm/mempool-seam-b` = `bdfecd1e53`. These are the seven seam commits on the V2 pin `9f26f7c0e1`: S0 `86aaad1442`, S1 `4999353696`, S2 `ed7104393f`, S4 `a123d1aafc`, S5a `496aaf02bf`, S3 `ccbeb78075` and S6 `bdfecd1e53`.
- `snowstorm/seam-host-b` = `seamhost/b` = `dc2583cff9`. These are the 113 host commits on that seam. Nothing is pushed.

What changed from Pass A:
- **Seam.** S6 now carries the `TemplateLayer` loop-destructor tests that were in host commit 30. S5a now carries the test that subscribers get the spent coins on a replace, which was in host 113. Dropped as a result: the old 29, now empty, and the old 78, whose JobThread annotation was folded into 59.
- **The copy is gone.** Removed: MirrorHold/MirrorEvict, the conflict map (`m_map`, `m_spenders`, `m_links`, Node, MapMatches) and `m_pool`.
  - Holding finds spenders, parents, children and variants through the pool's indexes (`FindInPool`, `SpendersOf`, `ChildrenOf`, `ChildAfter`, `Variants`).
  - `-snowstormcheckmap` now checks holding against the held set (`Consistent()`).
  - `Insert(tx, fee, sig_checks, body, parents)` holds the body in the mempool, which assigns the entry id. `Remove` returns the evicted `HeldEntry`.
- **Room.** The mempool-part charge is gone. Holding's usage is the held set's usage, plus its own per-body record, set nodes, walk sets, progress and substitutions. `SizeLimitNow` is the larger of holding's share and `max_size` less that usage. Trimming the live pool is limited by its own `DynamicMemoryUsage`.
- **Journal hooks.** Holding no longer hears pool changes through `OnMempoolAdd`/`OnMempoolRemove`. The journal's `HoldHooks` gained `after_mempool_remove` (96) and `after_mempool_clear` (103). They are called from the policy calls the journal already gets.
- **Commit-by-commit fits:**
  - **87:** `BudgetLimit::parents{}` has a default, so its initialisers don't warn.
  - **103:** two unchecked `ProcessTransaction` results in tests are cast to void.
  - **101:** the trim lambda is annotated. Warnings are fixed in the commits that introduced them, and no commit has a warning from stack code.
  - **108:** the drop walks the pool's child links. A child missing from the map can no longer happen, so that case and `drop_unmapped` are gone. The message is rewritten.
  - **109:** only the trim case is left. The in-place replacement test is S5a's. The message is rewritten.
  - **110:** the substitution reads through `FindInPool`. Parents are canonicalised before the mempool links them. The tests replace the variant with the mempool's `ReplaceVariant`.
  - **111:** `ReplaceVariantLocked` takes the copied `HeldEntry`, because the copied Body has no entry. This was a crash.
  - **114:** the depth check is gone from the held-set test, and the message says "holding" rather than "the conflict map".
  - **115:** a winner that is held again keeps its ancestry set and links again through `ParentLinksFor`.
- **Commit 4.** Its message now says the host counts templates from this commit on, because the miner reports every template to the policy. A template built when the host has no overlay for the tip counts as `no_overlay`. The check is in commit 6's `p2p_snowstorm_reconciliation.py`, the first test that starts a host. After the 110 mined blocks, node0's `no_overlay` is at least 110, every other node's is 0, and every `frozen` count is 0. No stats test and no part of `measure.py` reads `no_overlay`.
- **Accepted:** a held body's link to a live parent that has left can go stale until the descendants are removed. The parent's removal hook takes them.

Sweep (`fx/passb/sweep.sh` -> `cm/seamrv/b/sweep.txt`), over all 120 commits:
- **Build and unit suites.** Every commit builds and passes the unit suites it has: up to 11 Snowstorm and seam suites, and 6 to 8 on the seam. Commits with no `src/` change were built only.
- **Warnings.** The only warnings in stack files are the pin's own two `MaybeCheckNotHeld` warnings in `validation.cpp`, which `9f26f7c0e1` also has.
- **Full `test_bitcoin` at S6 and at the tip.** The only failure is the known `rpc_batch_snapshot_tests/atomic_batch_capacity_accounts_for_parent_child_links` flake (see "Mempool policy seam, first part").
- **Non-Snowstorm functional tests (24 mempool, mining and validation tests) at S6 and at the tip.** 15 pass at both and 3 skip themselves at both (`mempool_accept`, `mempool_unbroadcast`, `mempool_updatefromblock`). The same 6 fail at both: `mempool_limit`, `mempool_packages`, `mempool_persist`, `mining_coinbase_version`, `mining_getblocktemplate_longpoll` and `mining_prioritisetransaction`. The Phase 6 audit (`daemon/audit/phase6.md`) lists these as V2 failures from wrong currency assumptions, with the same assertion messages. On a build of the pin `9f26f7c0e1`, the same six fail with the same errors (`cm/seamrv/b/pin-six.txt`, `pin-six.log`).
- **Snowstorm functional set** at host 18, 33, 34, 35, 38, 39, 40, 42 and 113. These are the positions the earlier sweeps used, mapped by subject. `p2p_snowstorm_reconciliation` was also run alone at 6. Everything passed, with two exceptions:
  - `feature_snowstorm_drop_race` at the tip was killed by the 12 GB memory guard as its nodes stopped. With the 20 GB guard it passes, as in earlier sweeps.
  - `feature_snowstorm_conflict` at 42 ("answer polls below the floor") fails on the third 5-3 try: the split stays 5-3 and nothing freezes within 40 s. The rate was 3 of 4 runs on Pass B and 1 of 3 on Pass A's `77a449f017`, with the same shape. Six more runs each: the old stack's matching commit `4d890e153c` (from `6366b3f584`) failed 2 of 6 with the same shape, and Pass B's `493ccecfe0` failed 0 of 6 (`cm/seamrv/b/flake42.txt`). That makes the totals 2 of 6 on the old stack, 1 of 3 on Pass A and 3 of 10 on Pass B. It is an existing flake at this position, not something the seam rewrite introduced. It passes at 40, and at the tip it passed 4 of 4 runs (`cm/seamrv/b/tip-conflict-reruns.txt`).
- **38-node run** at the tip (`--meshsize=38 --light --splits=19-19 --tries=1`): passes.

Checking the walltime wrapper's exit status (it reported a death by signal as exit 0 until it was fixed on 2026-11-11):
- Only the seam-era scripts used it: `fx/seamhost/{bld,bldb,seam-sweep,a-sweep,fsweep}.sh` and `fx/passb/*`. The v5.36, v5.35b/c/d sweeps and the Phase 6 lane ran the tests under memguard alone. Memguard passes a signal on as a non-zero exit, and the functional runs record their own exit inside `gsuite.sh`.
- Every unit result line in `cm/v536-sweep.txt`, `cm/v535d-sweep.txt`, `cm/seam-sweep.txt`, `cm/seamrv/sweep.txt` and `cm/seamrv/a/sweep.txt` carries "No errors detected" or a reported failure. The v5.36 impl and math logs also say "No errors detected".
- Of the unit logs still on disk, only two lack a result. One is Pass B's 111 crash, which was found and fixed. The other is `cm/v535b-unit-bd88c56418.log`, an ad hoc run from before the wrapper existed: it shows two failures and then stops, so it was never counted as a pass, and that commit was replaced.
- Every build log in those directories that says "build stopped" has a compile error, so no build was killed by a signal.
- Nothing needed a rerun.

## Host on the held set, Pass C (reviewer fixes)

- Refs: `snowstorm/seam-host-c` = `seamhost/c` = `879423ee17` (120 commits on the pin `9f26f7c0e1`), and `snowstorm/mempool-seam-c` = `720367a5aa` (S6). Nothing is pushed. Backups: `backup/seamhost-b-pre-review`=`dc2583cff9`, `backup/mempool-seam-b-pre-review`=`bdfecd1e53`, `backup/seamhost-c-renamed`=`2812a35303`, `backup/seamhost-c-midfix`=`2dca910c61`.
- **Hooks renamed** to match when they run: `after_mempool_add` (after the insert) and `before_mempool_erase` (the links are cut, and the erase comes next). The h37 message is reworded to match.
- **Holding's own memory in the coins cache.** S3 adds `MempoolPolicy::HeldRecordUsage()`, and `GetCoinsCacheSizeState` counts it along with `HeldUsage`. The h4 Snowstorm policy forwards it to the bound host, and in h99 the host returns holding's usage less the held set's. A check in `conflicting_body_is_held_beside_the_mempool` would fail without the override.
- **h101: a mempool clear** also removes each held body linked to a live parent, with its held descendants. A frozen body stays, as when a single parent leaves. Test: `a_mempool_clear_takes_held_bodies_over_live_parents`. With the removal disabled it fails (3 held bodies left instead of 1).
- **h102: room** now also counts each body's fee-rate node and its walk references, plus the per-donor counts and buckets. A comment notes that the held set's indexes are still counted roughly, per entry.
- **h108 (finding 1, must fix):** a source read, and a paused walk, now go through `Canon`. Two new tests: `a_paused_walk_reads_a_replaced_loser_as_its_winner` (CONFLICT is now found) and `a_source_read_after_a_replacement_is_not_redone`. Both failed before the fix.
- **h109:** the record of a loser's moved room stays in use across an in-place replace, because the winner takes over its entry id. Test: `a_replaced_losers_moved_room_stays_in_use_by_its_winner`; it failed before the fix with 1111 != 2804. `a_frozen_variant_keeps_the_losers_children` now asserts that the held child links to the winner, and that assertion fails with the `RelinkHeldChildren` call disabled.
- **h113:** new test `a_winner_gone_as_it_moved_in_takes_back_its_held_child`. It checks the links, `map_errors` and `mempool.check()` (HeldConsistent), and it fails with the `m_moving_in` branch disabled.
- **The 111 note.** The committed 111 never crashed. The crash happened only in an intermediate port and was caught by a test, and the commit message claims no crash fix. The "This was a crash" line in the Pass B section above overstates it.
- The failing-first checks were run in `build-daemon` with temporary one-line edits (logs `cm/passc/ff-*-build.log`). The tree was then restored and the tip rebuilt, and both tests pass there.

Sweep (`fx/passc/sweep.sh` -> `cm/passc/sweep.txt`), over all 120 commits:
- **Build and unit suites.** Every commit builds and passes the unit suites it has. The only warnings in stack files are the pin's two `MaybeCheckNotHeld` warnings in `validation.cpp`, in the commits that rebuild it.
- **Full `test_bitcoin` at S6 and the tip.** The only failure is the known `rpc_batch_snapshot_tests/atomic_batch_capacity_accounts_for_parent_child_links` flake.
- **Non-Snowstorm functional tests at S6 and the tip.** The same 15 pass, and the same six fail as on the pin: `mempool_limit`, `mempool_packages`, `mempool_persist`, `mining_coinbase_version`, `mining_getblocktemplate_longpoll` and `mining_prioritisetransaction`. Their temp dirs `tmp-c-plain-*` are kept.
- **Snowstorm functional set.** Every test present passes at host 6 (reconciliation only), 18, 33, 34, 35, 38, 39, 40 and 42, and the whole set passes at the tip. The conflict test passed at 42 this time.
- **At the tip under memguard 20:** `feature_snowstorm_drop_race` passes, and the 38-node conflict run (`--meshsize=38 --light --splits=19-19 --tries=1 --timeout-factor=1.5`) passes.

## Per-peer memory at the tip (for v5.37's 500-connection default)

The test used one regtest node from the existing `build-daemon` at `879423ee17`, with N inbound `P2PInterface` peers from the test process and `-maxconnections=700`. Each peer finished its handshake and a ping before the reading, 10 s after the last connection (`scratch/daemon/fx/peermem/peermem.py`, results in `cm/peermem.json`).

| Peers | Plain RSS (MiB) | `-avalanche=1` RSS (MiB) | `-snowstorm=1` RSS (MiB) |
|---|---|---|---|
| 0 | 92 | 92 | 96 |
| 50 | 505 | 505 | 509 |
| 100 | 919 | 920 | 923 |
| 250 | 2165 | 2165 | 2168 |
| 500 | 4271 | 4273 | 4274 |

- **Slope.** The cost is 8.36 MiB per peer in all three cases. The fit is linear, and the intercept is about 86 MiB (90 MiB with Snowstorm).
- **`getmemoryinfo`.** Its locked pool stays at 432 of 262144 bytes throughout, so it shows none of this cost.
- **Avalanche.** The `-avalanche=1` peers were not Avalanche-enabled. Simulating 500 Avalanche peers would need a proof and a delegation per peer, which wasn't attempted.
- **Cause.** The per-peer rolling Bloom filters in `net_processing.cpp` account for about 7.8 MiB of the 8.4 MiB. `m_recently_announced_invs` and `m_recently_announced_proofs` are each 3.6 MiB, at `INVENTORY_MAX_RECENT_RELAY` = 350000 and fp 1e-6. Every peer has the proof filter, Avalanche or not. The tx-known filter is 0.5 MiB, and the proof-known and addr filters are smaller.
- **Verdict.** 500 peers cost about 4.2 GB. That is not comfortable for a default.
