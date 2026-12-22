# Mempool policy: one pool, two implementations

Status: plan accepted 2026-11-10; not started, waiting for v5.36. It is written against `snowstorm/daemon` at `c347d78422`, with contract v5.36 assumed to have landed on top (see "Sequencing").

## The decision

The mempool is the only copy of the pool. It keeps the storage, the indexes, the coin map (`mapNextTx`) and the size limits. One interface, `MempoolPolicy`, chosen when the mempool is constructed, decides what to do about conflicts, holding and eviction.

There are two implementations:
- **`OrdinaryPolicy`** does today's mempool tracking, with no voting.
- **`SnowstormPolicy`** carries the Snowstorm rules. The core makes the decisions and the host applies them.

A held body is a state of a mempool entry, not a second pool.

Snowstorm owning the pool outright was considered and rejected. The core is sans-IO and has no coin view, script checks, ancestor limits or fee logic. Validation, the miner, RPC, the wallet, Chronik and ZMQ are written against `CTxMemPool`, and they would all have to be rebuilt.

## As built (2026-11-10)

The seam is on `snowstorm/mempool-seam` (S0-S6). Where it differs from the sections below, this section wins:
- **Held set is storage only** (coordinator's decision). Removing a live entry doesn't evict a held body linked to it, and a clear leaves the set. The link stays, and the policy decides after `OnTxRemoved`. That matches holding's behaviour today.
- **No `OnConflict`.** The host's hold path starts after the ordinary refusal, so validation never calls back. An ordinary node's refusals are untouched.
- **No `Promote` or `Demote`.** A frozen winner moves in through ordinary admission, `ProcessTransaction`, which has full validation and limits, and its held children's links are by key, so they survive. A voted-out live body is never moved: `d6b85f638c` moves only room accounting, which stays a host rule. Position 42 keeps its admission path, and 107 keeps its room records and loses only `InnerUsage`.
- **`GetMinFee()` never calls the policy.** It reads the limit as last read under the lock, since it is called without the lock. The test `the_min_fee_never_asks_the_policy` shows it. Today's stack calls the shared room from there unlocked.
- **The miner's overlay type is `TemplateLayer`** in `kernel/mempool_policy.h`, with the loop release. The host's frozen layer derives from it.
- Commit order: S0, S1, S2, S4, S5a (`ReplaceVariant`, `InnerUsage`), S3, S6.

## 1. The interface

### 1.1 What the mempool gains

These pieces are generic, with no Snowstorm types:

- **`MempoolPolicy`**, passed in `kernel::MemPoolOptions`. A null pointer means `OrdinaryPolicy`.
- **A held state, kept in indexes of its own.** Held entries can't go into `mapTx` or `mapNextTx`:
  - `mapTx` is `hashed_unique` by TxId (`txmempool.h:349-351`), and a held body may share its TxId with a live one (a variant).
  - `mapNextTx` is a lock-free radix map with one spender per outpoint (`txmempool.h:446-458`), and a held body conflicts with a live one by definition.

  So `CTxMemPool` gains:
  - `m_held`, keyed by (TxId, TxHash);
  - `m_held_next`, mapping an outpoint to its held spenders (a small vector);
  - parent and child links between held entries, and from held entries to live parents. The live part never links to a held entry as a parent.

  Every existing iteration over the pool (relay, `getrawmempool`, the miner's package selection, fee estimation, expiry, trim, validation signals) sees live entries only, with no new filter at any call site.
- **Mempool operations:**
  - `Hold(tx, fee, sigchecks, parents, tag)` adds a held entry.
  - `EvictHeld(key)` removes a held entry.
  - `Promote(key)` turns a held entry live once its live conflicts are gone, linking its held children as live children.
  - `Demote(key)` turns a live entry with no live descendants into a held one.
  - `ReplaceVariant` (exists today, from `b0c25cf770`) becomes the same-TxId case of `Promote`.
  - Read-only lookups: `HeldSpendersOf`, `HeldDescendantsOf`, `HeldUsage`.
  - `removeRecursive` and block removal take held descendants with a live entry. `DynamicMemoryUsage` reports live and held usage separately.
- **Validating a body as if its conflicts weren't there**, against a given ancestor set and with a script charge callback. This is today's `ValidateForHolding` mechanism (`validation.h`, from `0ab934c1f0` and `14516946b4`), named generically.
- **`BlockAssembler` takes a `TemplatePolicy`** instead of calling `node::GetSnowstorm()` (`miner.cpp:413-437, 630, 687`).

### 1.2 The calls

The mempool calls the policy at these points.

**Locks.** Every call runs under `mempool.cs`; where the caller changes the pool, `cs_main` is held first. A policy may touch only state that `mempool.cs` guards, or post to a leaf-mutex inbox. It never takes `cs_main` and never waits.

| Call | When |
|---|---|
| `OnAdded(entry)` / `OnRemoved(entry, reason)` / `OnCleared()` | Every membership change, live or held, in commit order. This is today's `MempoolJournalSink` (`txmempool.h:205-223`), absorbed. |
| `BeginTipSection()` / `EndTipSection(changed, tip, height)` | Around connect, disconnect and reorg, as today. |
| `ConflictVerdict OnConflict(tx, live_conflicts, donor)` | During admission, when a body conflicts with the live pool. Returns `REFUSE`, `REPLACE` (reserved, unused by either implementation) or `HOLD`. |
| `size_t LiveLimit(max_size, live_usage, held_usage)` | When trimming and checking limits. This replaces `MempoolSharedRoom::MempoolLimit/MempoolLimitNow`. |
| `KeepFn TrimKeep()` | At trim and expiry. This replaces `MempoolSharedRoom::TrimKeep`. |
| `TemplatePolicy` (on the assembler) | At block assembly: an overlay to place first, and inputs to avoid. |

### 1.3 `OrdinaryPolicy`, today's behaviour exactly

| Call | Answer | Today's equivalent |
|---|---|---|
| `OnAdded`, `OnRemoved`, `OnCleared`, tip sections | Do nothing. | No journal sink installed: one pointer test (`txmempool.cpp:256, 276, 492`). |
| `OnConflict` | `REFUSE`, with the reject reason and code admission gives today: `txn-mempool-conflict` as `TX_AVALANCHE_RECONSIDERABLE`, or `TX_CONFLICT`. | The current conflict refusal in validation. |
| `LiveLimit` | `max_size` | No shared room (`txmempool.cpp:1439-1440, 1529`). |
| `TrimKeep` | Keep nothing. | `keep` empty (`txmempool.cpp:1447`). |
| Template | No overlay, no avoided inputs. | `GetSnowstorm()` null. |

With `OrdinaryPolicy`, nothing creates held entries, so the held indexes stay empty, and every changed path must reduce to today's code. That is the equivalence these seam commits are tested for:
- the existing mempool, validation and miner unit suites, unchanged;
- `mempool_*` and `mining_*` functional tests on a non-Snowstorm node;
- a test policy, used only in tests, for the held paths.

### 1.4 `SnowstormPolicy`

It is constructed with the mempool when `-snowstorm` is set. The mempool is built at `init.cpp:3607` and the host only later, at `init.cpp:3782`, so the policy starts unbound and behaves as `OrdinaryPolicy`. The host binds to it under `mempool.cs` at start and unbinds at stop. That replaces `SetJournalSink` and `SetSharedRoom` (`snowstorm_host.cpp:1178-1207, 1240`), and the start-up scan of `mapTx` (`snowstorm_host.cpp:1201-1204`) is no longer needed.

Once bound:

- **Feed.** `OnAdded`, `OnRemoved` and the tip sections append to the Snowstorm journal as today. The owner thread still reads only its shadow (`m_shadow`, `snowstorm_host.cpp:921`). The owner never takes `mempool.cs`, so that lock-free copy is part of the design, not duplication. It shrinks: the held bit and first donor are read from the entry.
- **`OnConflict` returns `HOLD`** for a fetched body on a live token whose only refusal is a live conflict or a held parent. This is today's `TryHold` path (`snowstorm_host.cpp:3505-3776`). Before returning, it checks:
  - the frozen-conflict check;
  - the donor share and the script budget (`SnowstormHolding::ChargeScripts/ChargeSteps`);
  - the outpoint limit of three bodies per outpoint, counted from `mapNextTx` plus `HeldSpendersOf` (contract §1.5 item 11);
  - holding's room;
  - the budgeted ancestry walk, now over the mempool's links.

  Refusals keep their contract outcomes: `frozen_conflict`, `hold_budget` and `hold_limit` with their listed outpoints.
- **`LiveLimit` and `TrimKeep`.** Holding's room is 1/8 of the budget, with borrowing, the frozen exemption and the rest of today's rules. They are re-expressed from `held_usage` and `live_usage`, with no separate count (today's `snowstorm_host.cpp:3262-3458`).
- **Applying the core's decisions** happens on the job thread in bounded steps, each taking `cs_main` then `mempool.cs`, as today:
  - `HeldEvictable` orders `EvictHeld`. For a live body, it orders `Demote`, which replaces the room-move records of `d6b85f638c`.
  - `Frozen` orders the losers' removal (`removeRecursive`, at most `loser_step_limit` entries per step) and then `Promote` of a held winner.
- **Template.** The policy answers `TemplatePolicy` from the frozen overlay and the frozen inputs. Today this is `addFrozenOverlay`, `avoid_frozen_inputs` and `SpendsFrozenInput`.

`SnowstormHolding` keeps only rules:
- limits, per-donor counts, script buckets and the key priority;
- kept progress for the paid ancestry walk;
- the substitution records (`Substitute`/`Canon`).

It loses `m_pool`, `m_links`, `m_map`, `m_spenders`, `Node`, the walk sets' own copy of the graph, the mempool-part charge and `MapMatches` (`snowstorm_holding.h:426-526`).

**Contract wording.** §1.5 item 11 describes "the map" and "the pool" as the mempool part plus holding, with each map entry charged to a body's usage. That stays true, since the mempool's two coin indexes are the map. A held spender's index entry is charged to the held body, and `mapNextTx` is already in the mempool's usage. Check this wording with the contract author. Don't change the rule.

## 2. History plan

### 2.1 Where the engine changes live today

The Snowstorm stack is 119 commits on `snowstorm/daemon`, from the V2 pin `9f26f7c0e1` (`daemon/sources.json`, branch `main`, itself on the ecashd pin `fc31828a15`). Every engine change it needs is inside that stack, and none is in `ecashd` or V2 `main`.

| Commit (position) | Engine part |
|---|---|
| `ac0d105a11` (2) | `MempoolJournalSink`, its calls in `txmempool.cpp`, and the tip-section guard in `validation.cpp`, mixed with the Snowstorm commitment and journal |
| `343f09a531` (7), `9c154d506a` (42), `4ea20033d7` (106) | The miner's frozen overlay and avoided inputs |
| `844c2abe90` (13) | The mempool constructor's clear under the lock (a plain fix) |
| `0ab934c1f0` (38), `14516946b4` (97) | `ValidateForHolding` |
| `fe6dcbc673` (104) | `MempoolSharedRoom` |
| `d6b85f638c` (107) | `InnerUsage` |
| `b0c25cf770` (113) | `ReplaceVariant` |

By the tier rule in `daemon/AGENTS.md`, this mechanism belongs in `ecashd`: no V2 types, and default-off. But the same file says Snowstorm stays out of both stacks unless the owner says so. So:

- **Owner decision (2026-11-10):** S0-S6 go at the bottom of the Snowstorm branch, right on the V2 pin. They sink into `ecashd` later in one step, when Snowstorm joins the main stacks, and not before.
- Each seam commit is written to `ecashd` standards: no Snowstorm or V2 names, `OrdinaryPolicy` by default, tests with a test policy. `make -C daemon sink-to-ecash` can then move them unchanged when that time comes.

### 2.2 New seam commits (S0-S6), before position 1

Each builds, passes its own new tests, and leaves every non-Snowstorm behaviour unchanged.

- **S0** `mempool: hold the lock for the constructor's clear`. This is `844c2abe90` moved down. Position 13 becomes empty.
- **S1** `mempool: choose a policy at construction, and report membership changes to it`. It adds `MempoolPolicy` and `OrdinaryPolicy` in `MemPoolOptions`, the `OnAdded/OnRemoved/OnCleared` calls at today's sink points, and the tip-section guard taken from `ac0d105a11`. Tests: the default path makes no calls, and a recording test policy sees commit order.
- **S2** `validation: validate a body as if its pool conflicts weren't there`. This is the mechanism of `0ab934c1f0` plus `14516946b4`'s ancestry argument, under a generic name, and the `OnConflict` call with `REFUSE` by default. Tests: an ordinary node refuses exactly as before, and a test policy's `HOLD` reaches the validation entry point.
- **S3** `mempool: keep held entries in their own indexes`. It adds `m_held`, `m_held_next`, the held links, `Hold`, `EvictHeld`, `HeldSpendersOf`, `HeldDescendantsOf`, the usage split, and `removeRecursive`/block removal over held descendants. Tests: invariants with a test policy, and with no held entries `check()` and usage match today's.
- **S4** `mempool: let the policy set the live limit and what trimming keeps`. This is `fe6dcbc673`'s calls, under the policy. Position 104 becomes empty.
- **S5** `mempool: promote a held entry, demote a live one, and replace a variant in place`. This is `b0c25cf770` plus `Promote`/`Demote`, and `d6b85f638c`'s `InnerUsage`. Position 113 becomes empty.
- **S6** `miner: take an overlay and avoided inputs from a template policy`. This is the miner parts of `343f09a531`, `9c154d506a` and `4ea20033d7`, with no Snowstorm call in `miner.cpp`. Position 106 becomes empty.

### 2.3 Snowstorm commits rebuilt on the seam

The copies are never introduced, so nothing below says "remove". Each commit keeps its subject unless noted, and its tests change only where they tested a copy.

| Pos | Commit | Change |
|---|---|---|
| 2 | `ac0d105a11` commitment and journal | Keeps the commitment and `SnowstormJournal`. The journal is fed by `SnowstormPolicy` instead of implementing `MempoolJournalSink`. Its `txmempool` and `validation` parts are in S1. |
| 4 | `e4e5b178de` host | Constructs nothing in the mempool. It binds to the `SnowstormPolicy` the mempool was built with. `init` chooses the policy from `-snowstorm` before `CTxMemPool` is created. |
| 7, 42, 106 | miner overlay | Only the Snowstorm `TemplatePolicy` remains. 106 becomes empty. |
| 13 | `844c2abe90` | Empty (S0). |
| 38 | `0ab934c1f0` | Shrinks to the `hold-budget` reject reason and its Snowstorm use. Mechanism in S2; fold into 41 if it's left with no test of its own. |
| 39 | `328bbc0eab` holding rules | Only rules: limits, per-donor counts, buckets, priority. No `Body` storage of its own: `Body` keeps a key and the decision data, and the tx is in the mempool. |
| 40 | `a684deb2ee` journal records held bodies | Shrinks: held adds and removals arrive through `OnAdded/OnRemoved` with the entry's state. Likely empty. |
| 41 | `7521863a07` hold bodies | `OnConflict` returns `HOLD` and the mempool's `Hold` stores the body. No shadow bookkeeping of holding beyond the owner's view. |
| 42 | `9c154d506a` drop a winner's conflicts | `removeRecursive` per step, then `Promote`. The miner part is in S6. |
| 57, 58 | conflicts with own held ancestors; keep a trimmed winner held | Use `HeldSpendersOf` and `TrimKeep`. |
| 84, 89, 90 | budget scope, space events, bucket cap | Unchanged in substance. Holding-class fields only. |
| 95 | `44853b5308` index every spender by outpoint | **Empty:** `mapNextTx` plus `m_held_next` is that index. |
| 96 | `4256feda55` conflicts through the outpoint map | Shrinks to lookups on the mempool's indexes. |
| 97 | `14516946b4` validate a held body against chain and ancestry | Its validation part is in S2. What remains passes ancestors from the mempool's links. |
| 98 | `fa40d33e68` link each body to parents and children | **Empty:** S3's links. |
| 99 | `4f440488d7` check a held body's whole ancestry | The check stays, walking the mempool's parent links. No graph copy. |
| 100 | `50c80b02ea` paid steps with kept progress | Stays as the remote-input bound. Walk sets reference mempool entries by incarnation instead of copying sets. |
| 101, 103 | recheck at commit; decide entry from the map | Read the mempool's indexes. |
| 104 | `fe6dcbc673` | Empty (S4). |
| 105 | `2444358ee4` holding's room with borrowing | `SnowstormPolicy::LiveLimit/TrimKeep` from `held_usage`. No `MempoolSharedRoom` implementation, and no mempool-part charge. |
| 107 | `d6b85f638c` move a voted-out body's room | `Demote` in steps, which removes the room-move and room-return records. `InnerUsage` is in S5. |
| 108 | `1972b8f20c` count set nodes, walk sets, progress | Shrinks to kept progress only. |
| 109-111 | evict voted-out first; more-charged work evicts progress; room for a step's growth | Stay, over `EvictHeld` and `held_usage`. |
| 112 | `6c8d0b7f31` walk the drop's cone through child links | Shrinks: the cone is the mempool's descendants. Likely folds into 42. |
| 113 | `b0c25cf770` | Empty (S5). |
| 114, 115 | replaced loser read as winner; keep a variant's children | 114 stays (sets built before). 115 shrinks: `Promote`/`ReplaceVariant` keep the children. |
| 117-119 | withdrawn naming; no depth limit under a held parent; whole mempool ancestry | Stay, walking mempool links. |

Commits not listed (the core imports, net, the owner thread, reply limits, the floor, tests, benches) replay unchanged. Their trees differ only where a listed commit's change sits in context.

**Empty, and dropped:** 13, 95, 98, 104, 106, 113, and likely 40. Positions 38 and 112 may fold into 41 and 42.

**Expected size** at the tip, against today: roughly 1,100-1,300 fewer lines in `snowstorm_holding.*` and `snowstorm_host.cpp`, and roughly 400-600 more in `txmempool.*`, `validation.*` and `miner.*`.

### 2.4 How the rewrite is checked

- Before starting, take a backup ref of `snowstorm/daemon`.
- Rebuild positions 1-119 onto S0-S6 one commit at a time. Each new commit builds and passes the tests it adds or changes.
- **Behaviour at the tip** must match the pre-rewrite tip:
  - every Snowstorm functional test, at every commit from the holding commits on;
  - the holding and host unit suites, rewritten only where they inspected a copy;
  - `-snowstormcheckmap`, which becomes an invariant check of the held indexes against the live pool.
- **Non-Snowstorm behaviour** after S6 must match the V2 pin: the full `test_bitcoin` and the mempool, mining and validation functional tests on a node without `-snowstorm`.
- **Then** one full sweep: per commit, unit suites plus block and scenarios; the full functional set at S6, at the holding commits and at the tip. Builds run under `scratch/heavy-build.lock`.

## 3. Sequencing

1. Contract v5.36 lands first. It removes catch-up mode and the yield, as a core import commit at the top of the stack plus a host fit. The host today touches neither beyond the stats key `catchup_rounds` (`snowstorm_host.cpp:4623`, `contrib/bench/snowstorm/measure.py:266`), so the fit is small. Sweep that state and record it as the baseline.
2. Check that v5.36 leaves the host-facing holding events and outcomes as they are: `TxAdmitted` with `held`, `HeldEvictable`, `HeldEvictableWithdrawn`, `HoldSpaceAvailable`, `Frozen`, and `BodyOutcome` with `frozen_conflict`, `hold_budget` and `hold_limit`. If any change, this plan's §1.4 follows the new contract before the rewrite starts.
3. Placement is decided: S0-S6 go at the bottom of the Snowstorm branch, and sink into `ecashd` in one step when Snowstorm joins the main stacks (§2.1). The rewrite doesn't start until the coordinator says v5.36 is ready.
4. Write S0-S6, then rebuild the Snowstorm commits (§2.3). The v5.36 import and its fit replay at the top unchanged: the import touches only `src/snowstorm`, and the fit only the stats key.
5. Run the checks in §2.4, then one sweep. Record the result in `daemon-progress.md`.

## Risks

- **Lock order.** Policy calls run under `mempool.cs`, often inside `cs_main`. They must never take `cs_main` or call the owner thread synchronously. `Promote`, `Demote` and the loser drop keep their bounded steps, with both locks released between steps.
- **Divergence from upstream.** The policy seam is small. The held indexes are a real change to `CTxMemPool`: links, `removeRecursive` and usage. Keeping them out of `mapTx` and `mapNextTx` limits the rebase cost, since changing those keys or the lock-free reader would cost far more.
- **Sans-IO boundary.** The core can't be the policy. The policy answers synchronously from the host's cached core decisions (frozen set, exempt keys, limits), and the core's decisions arrive one owner pass later, as today.
- **Held entries must stay invisible** to relay, RPC, fee estimation and validation signals. Their own indexes do that by construction. A test asserts it on a node holding bodies.
