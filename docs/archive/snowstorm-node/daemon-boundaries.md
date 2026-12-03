# Snowstorm daemon integration boundaries

Status: read-only investigation, 2026-11-01. Nothing here is adopted. No source was changed, and nothing was built or run for this document. Section 15 names unfixed remotely triggerable audit findings, so do not publish this file until they are fixed.

Lane: where a deterministic, single-owner, sans-IO `SnowstormNode` attaches to lotusd.

Companion documents in this directory:

- `inventory.md` covers the state and build status of the core.
- `protocol-alignment.md` covers the protocol and its proposed contract v2.

## How to read this

Sources and revisions:

- **Daemon evidence:** `origin/main` = `666033be0e` in `daemon/lotusd`. Paths are relative to that tree unless stated.
- **Core evidence:** `snowstorm/node` = `4cb465f6ec`, under `src/snowstorm/`.
- **Spec:** `docs/lotus-v2/snowstorm.md`, cited as S §n.

Labels:

- **[CONFIRMED]** means I traced it in source at the cited lines. It does not mean I executed it.
- **[INFERRED]** means a design proposal, or a conclusion drawn from confirmed facts. These have not been tried.

Line numbers go stale when phase 5 rewrites `main`. To find a citation again, search for the named function.

## 1. Summary

**Findings [CONFIRMED]**

1. Validation signals cannot supply the event stream.
   - On the staged admission path, a `Removed` from `LimitSize` can be delivered before the `Added` of the same batch.
   - Block removals are not signalled.
   - `_clear` emits nothing.
2. `GETSHORTTX` / `SHORTTX` cannot carry Snowstorm fetches. Existing short IDs hash the TxId, and Snowstorm's hash the tx_hash under the tip key.
3. The body admission path has at least seven exits with no final verdict. "Exactly one result per token" (S §1) therefore needs a host-side registry.
4. Transport backpressure is only `fPauseSend` plus the queued-byte count. `PushMessage` never refuses. `fullrecon::Send` is a working precedent.
5. `HandleSealedHeader` does not suit Snowstorm receipt as written.
   - It can mutate the overlay toward a peer's parent.
   - It can sort the whole mempool on the message thread.
   - It runs `ProcessNewBlock` there.
6. The `FreezeEpochBatch` stack copies a layer per freeze and drops frozen layers on reanchor. `txmerklix::Tree` and `Snapshot` have the sharing properties Snowstorm needs.
7. Unknown P2P message types use a string-typed fallback in p2p-v2 framing. Snowstorm can avoid claiming IDs in the append-only table until it stabilises.

**Design [INFERRED]**

- **Owner:** a dedicated `snowstorm` thread with an inbox. It holds no host lock while calling the core or executing an action.
- **Mempool events:** a small journal written under `mempool.cs` at the single add and erase points.
- **Locks:** Snowstorm mutexes are strict leaves. The owner never takes `cs_main` or `mempool.cs`.
- **Expensive work:** runs on workers over immutable captures, and commits by posting an event carrying generation numbers.
- **Miner and receipt:** read an atomically published immutable `FrozenView`.
- **Contract:** the frozen v1 API can be hosted, but `RootFn` needs an owner-side memo, and contract v2 would change a small, isolated adapter (§14).

## 2. Mempool boundary

### Confirmed

**Identity and order**

- `addUnchecked` assigns the exact incarnation with `entry->SetEntryId(nextEntryId++)` (`src/txmempool.cpp:178`) under `cs`.
- It also appends to `m_pending_overlay_adds` (`:255`), which is a precedent for journalling at this point.
- `removeUnchecked` (`:268`) increments the sequence for every reason (`:271`). It reaches the sole single-entry erase at `:338`.
- `_clear` (`:482`) does `mapTx.clear()` at `:497` without signals. `clear` is at `:697`.
- `CTransaction::GetId` is the TxId and `GetHash` is the witness hash (`src/primitives/transaction.h:753-754`).
- `mapTx` is keyed by TxId, so at most one body per TxId is resident. A second body is `TX_DUPLICATE` or `txn-already-in-mempool` (`src/validation.cpp:1462,1582,1762`).

**Removal reasons**

`MemPoolRemovalReason` has `EXPIRY, SIZELIMIT, REORG, BLOCK, CONFLICT, AVALANCHE, MANUAL` (`src/txmempool.h:181`).

| Site | Reason | Location |
|---|---|---|
| `Expire` | EXPIRY | `txmempool.cpp:1380` |
| `TrimToSize` | SIZELIMIT | `:1536` |
| `removeForBlock` | BLOCK, then `removeConflicts` | `kernel/disconnected_transactions.cpp:143,169,172`; also `txmempool.cpp:691` |
| `removeRecursive` | conflict and others | `txmempool.cpp:425` |
| Avalanche | | `net_processing.cpp:9484,9570,9656` |
| Reorg | ATMP and `LimitSize` | `kernel/disconnected_transactions.cpp:182,210,238` |

`importMempool` emits signals, then calls `pool.clear` (`kernel/disconnected_transactions.cpp:59-64`).

**Signals**

- `TransactionAddedToMempool` and `TransactionRemovedFromMempool` are queued to a background thread (`src/validationinterface.cpp:265-287`).
- `removeUnchecked` signals only if `reason != BLOCK` (`txmempool.cpp:286-293`).
- **Ordering hazard:** in the staged path, `Finalize` commits at `validation.cpp:2003`, pushes `Added` onto `batch_signals` at `:2034`, then runs `LimitSize` at `:2049`, which enqueues `Removed` at once. The batch flushes much later at `:3966`.
  - A consumer can therefore see `Removed(x)` before `Added(x)`.
  - Sequence numbers show the true order. However, BLOCK removals consume sequence values without a notification, so contiguity cannot prove nothing is missing.

**Tip anchoring**

- `ConnectBlockReset` is called under `cs` (`txmempool.cpp:614`) from `validation.cpp:7059,7283,4141,4150`.
- `removeForBlock` runs at `:7270`, and reorg `importMempool` and `clear` at `:7051-7053`.

**Parallel admission**

- `-parallelmempool` defaults on (`src/node/txadmission.h:28`).
- The thread calls `AcceptToMemoryPoolStaged` (`net_processing.cpp:3505`).
- Phase C commits under `LOCK(cs_main)` (`validation.cpp:3899`). Late conflicts skip at `:3919`.

### Inferred: a journal, not signals

A journal sink in `CTxMemPool` fixes the order and the coverage together:

```cpp
// Default nullptr. Cost when off: one pointer test at each hook. Written only under mempool.cs.
struct MempoolEvent {
    uint64_t seq;
    enum { ADD, REMOVE, CLEAR, TIP } kind;
    CTransactionRef tx;        // ADD, REMOVE
    uint64_t entry_id;         // ADD, REMOVE: exact admission incarnation
    MemPoolRemovalReason why;  // REMOVE, including BLOCK
    BlockHash tip;             // TIP
    int height;                // TIP
    int64_t mtp;               // TIP
};
```

Hooks:

- `addUnchecked` beside `:255`
- `removeUnchecked` at `:271`
- `_clear` at `:482`
- `ConnectBlockReset` at `:614`

This covers RPC, wallet, orphan, reorg and `LoadMempool` paths with four small edits. It gives exact `(TxId, TxHash, entry_id)` in commit order, and no consumer runs under the host's locks.

Rejected alternatives:

- **Keep signals and add tombstones:** this leaves ghost-entry risk, and still needs a separate source for BLOCK removals and `_clear`.
- **Flush `batch_signals` before `LimitSize`:** this changes a shared hot path, and still misses BLOCK removals and `_clear`.

Details:

- **Bounding:** on overflow, set `resync_required` and drop new entries. A worker then captures the mempool and journal sequence, and the core is reset from that capture (open item, §15).
- **Shadow set:** the owner keeps `TxId → {handle, entry_id}`. This builds `TipParams.surviving` with no `mempool.cs` and no rescan.
- **Tip marks:** several marks drained together are coalesced. Connect versus disconnect comes from the parent relation.
- **Capacity:** the host must keep admitted IDs at or below M = 262,112 (S §1).
  - Above M, journal entries stay in the shadow set but are not forwarded, and a metric counts them.
  - A forwarding rule ordered by arrival is not deterministic across nodes. That is acceptable for local policy, but must be measured (risk 5).

Reason mapping:

| Host reason | Core reason |
|---|---|
| EXPIRY | `expiry` |
| SIZELIMIT | `trim` |
| CONFLICT | `conflict` |
| REORG | `reorg` |
| AVALANCHE, MANUAL | `other` |
| BLOCK | none; the tip reset covers it |

The host never produces `batch_loser`, `variant` or `replaced` today.

Use `on_tx_body_removed(short_id, tx_hash, reason, now)` with the exact hash, not the bucket-wide `on_tx_removed`. Short-ID collisions must not remove an unrelated body.

## 3. Body fetch, parse, validate, admit

### Confirmed

- **Existing path:** `HandleGetShortTx` (`net/v2_protocol_handler.cpp:1582`), `HandleShortTx` (`:1716`), `ProcessShortTxResponse` (`net_processing.cpp:4364`, via handler `:1777`), `QueueTxForAdmission` (`:3533`), `ThreadTxAdmission` (`~:3461`), `ProcessTxAdmissionDone` (`:3577`), `FinishTxAdmission` (`:6108`).
- **Why it cannot be reused:** `ComputeMerklixShortId` (`v2_protocol_handler.cpp:215`) and `ComputeShortId` (`net/txrelay_index.cpp:26`) hash the TxId. Snowstorm's short ID is SipHash over tx_hash under the tip key, so the identifiers cannot be served from these indexes.
- **Native transactions:** the v7 TxId does not commit witnesses, so native rejects are not cached by TxId (`net_processing.cpp:5930` comment).

**Exits with no final verdict in the existing flow**

| Exit | Location |
|---|---|
| Disconnect during processing returns `DROPPED` | `net_processing.cpp:3491` |
| `PrepareTxAdmission` false returns true with no verdict | `:3548` |
| IBD or `RejectIncomingTxs` returns silently | `ProcessShortTxResponse`, near `:4390` |
| Rate reservation fails | `TryReserve` `:4390` |
| `held_txs` destroyed at disconnect | Peer fields `:756-772` |
| `StopTxAdmission` clears the done queue | `:3438-3459` |
| `TX_MISSING_INPUTS` goes to the orphanage | `:6108` |

`-parallelmempool=0` takes a separate serial path, as do the `REPLAY` verdicts.

**Message hold:** non-transaction messages from a peer are held while it has pending admissions (`:10584-10594`).

**Rate limits:** `MAX_SYNC` 32/s and 1000 relay transactions/s apply to short-TX traffic in `v2_protocol_handler.h`.

**Spec (S §1, §6.3)**

- Exactly one result per token, including after cancel, reset or disconnect. The host owns timeouts.
- Wrong-ID or unparseable bytes are `unbound`.
- `invalid` requires actual validation failure of a matched body.
- `local_rejected` suppresses refetch until a tip change or independent admission.
- `on_peer_disconnected` cancels in-flight fetches but preserves `awaiting_admission` records.

### Inferred: a host `FetchRegistry` on the owner thread

```text
token -> {peer, short_id, tip_key, tip_gen, deadline, state}
```

Flow:

1. `FetchBody{peer,id,token}`: the owner registers it, sends `ssgetbody`, and arms a deadline.
2. `ssbody` on msghand: decode, compute tx_hash, check the short ID under the request's key. A mismatch posts `BodyVerdict{token, unbound}` and stops.
3. A match goes to `QueueTxForAdmission`. A msghand-guarded map `(TxId,TxHash) → token` is consulted in `handle_done_item` and at each exit in the table above. Hooks only `TryPush` to the inbox.
4. The owner delivers exactly one `on_tx_bodies_result` and deletes the registry entry. A deadline, disconnect or tip change completes the token as `not_found`; the core discards stale ones first.

Verdict mapping:

| Host outcome | Status / binding |
|---|---|
| VALID | `admitted` / matched |
| Consensus or script failure of the matched body | `invalid` / matched |
| Policy, mempool-full, conflict, duplicate TxId with different hash | `local_rejected` / matched |
| Duplicate with same tx_hash | Already admitted: the journal's `on_tx_admitted` consumed the record, so this result is obsolete; complete the token as `admitted` / matched and let the core ignore it |
| Missing inputs | Keep token open, see below |
| Unparseable, wrong short ID | `not_found` or peer failure / `unbound` |

Three behaviours need explicit attention:

- **The admission callback will usually come first.**
  - The journal entry is pushed under `mempool.cs`, before the verdict returns through msghand.
  - The core will then normally see `on_tx_admitted` before `admitted`. S §6.3 treats that as independent admission, which consumes the record and makes the result obsolete.
  - So `awaiting_admission` is reached only rarely in production. Regtest must force both orderings.
- **Child before parent.**
  - Fetches run in parallel, so a child can arrive first.
  - Mapping missing inputs straight to `local_rejected` would suppress that child for the whole height.
  - Keep the token open through the orphanage until the child resolves or the deadline fires, and only then report `local_rejected`.
- **Stale reject filter.**
  - `UpdatedBlockTip` resets `m_recent_rejects` on the scheduler thread (`net_processing.cpp:3894`), after the tip mark.
  - A legacy transaction can get a false `local_rejected` in that window. Native transactions are not inserted.
  - The owner can use `tip_gen` to discard results from before the reset, but the window needs a test.

Completions after cancel, disconnect or reorg are safe by construction: the admission of a body remains valid on its own, so it reaches the core through the journal and the stale result is ignored.

## 4. Networking

### Confirmed

**Dispatch**

- `SENDINVSHORT` is sent after verack (`net_processing.cpp:7358-7362`) and handled at `:7561`, which intersects flags with `OurTxRelayFeatures` (`:1663`). Full recon and HB are set up at `:7570,7574`.
- Dispatch to full recon is at `:7410` and to the V2 handler at `:7412`.
- Flags use bits 0-3 (`net/txrelay_index.h:45-51`).

**Wire**

- `MAX_PROTOCOL_MESSAGE_LENGTH` is 2 MiB (`protocol.h:27`), which matches the core's `Send` limit.
- The ID table is "APPEND ONLY" (`protocol.cpp:266,307`).
- `net.cpp:1163-1176` sends a string-typed frame for a message with no ID, read at `:1050`.
- `allNetMessageTypes` is at `protocol.cpp:99-133`. Metrics bucket unknown types as "other" (`metrics.cpp:28-34`).
- `net_webtransport.cpp:44ff` classifies unknown types as `CONTROL`, so Snowstorm needs entries there. The Python mirror is `test_framework/ws_transport.py`.

**Peer lifecycle**

- `InitializeNode` is at `:2857` and `FinalizeNode` at `:3046`. `DeleteNode` runs from the socket thread (`net.cpp:3924`).
- `nLastNodeId{0}` with `fetch_add` (`net.h:1559`, `net.cpp:3646`) makes the first NodeId 0. The core requires nonzero, never-reused PeerIds, so use `PeerId = NodeId + 1`.
- `ThreadMessageHandler` holds `g_msgproc_mutex` for its whole loop (`net.cpp:3440`).

**Backpressure**

- `PushMessage` never refuses and sets `fPauseSend` past `DEFAULT_MAXSENDBUFFER` of 1000 kB (`net.cpp:4371,4406`, `net.h:118`). `SocketSendData` clears it (`net.cpp:1205,1259`).
- `fullrecon::Send` checks `fDisconnect || fPauseSend` and accounts queued bytes (`net/full_mempool_reconciliation.cpp:426-433`).
- `ProcessMessages` returns early on `fPauseSend`.

**RTT:** `MaybeSendPing` (`:11097`) sends the first ping immediately. `PongReceived` (`:10214`) updates `m_min_ping_time` (`net.h:861`).

**Peer identity:** a connection. Nothing binds it to a stake or an identity outside Avalanche.

**Reconciliation overlap**

- `ReconScope` has `LIVE_MEMPOOL=1, EPOCH_BATCH=2, BLOCK_RECON=3, AVA_CONFLICT_SET=4` (`net/v2_protocol_handler.h:~42`). Full recon uses `SCOPE=5` with capability `1<<3`.
- `fullrecon::Manager` has `SetPeer`, `RemovePeer`, `Tick`, `Handle`. It is ticked from `SendMessages` (`:11371`).
- `Tick` and `Handle` hold its mutex and take `LOCK(cs_main)` through `Anchor()` (`full_mempool_reconciliation.cpp:435-438,514`).
- Avalanche polls with `MSG_AVA_MEMPOOL_BATCH` (`net_processing.cpp:8941`) on the `Processor`'s own event loop, and freezes through `tryFreezeAndRegisterNextEpochBatch` (`avalanche/processor.cpp:1788`). Registration holds `mempool.cs` around the V2 handler mutex (`net_processing.cpp:9764,9832`).

### Inferred

**Messages**

| Message | Payload | Limit |
|---|---|---|
| `snowstorm` | Core bytes, opaque to the host | 2 MiB |
| `ssgetbody` | Tip context, short IDs | Host budget |
| `ssbody` | Short ID, tx bytes | 2 MiB |

- Use string-typed frames during development. Assign IDs only at stabilisation, after phase 5.
- All three bypass the admission hold at `:10584`, or a slow validation would stall reconciliation.
- They use their own host budgets, not `CheckPeerRateLimit`.

**Negotiation**

- Add `TXRELAY_SNOWSTORM = 1 << 16`, leaving a gap so a rebase cannot collide with new low flags. It appears in `OurTxRelayFeatures` only when `-snowstorm` is set.
- Send `on_peer_connected` after both the flag and the first pong, because `PeerCaps` needs a positive measured RTT.
- Exclude block-only and feeler connections.
- `on_peer_disconnected` is posted from `FinalizeNode`. Messages posted earlier for that peer are therefore delivered first, and the registry completes the peer's tokens at that point.

**Backpressure, without any bandwidth or NIC model**

- `Send` goes through `ForNode`.
  - If `fPauseSend` is clear, push.
  - If it is set, append to a per-peer bounded host outbox and retry on the next owner wake.
  - On overflow, drop and count.
- The core spec treats messages as lossy, and has no queue of its own. Any capacity estimate belongs to the core's existing RTT and loss behaviour.
- There is no simulated link, rate estimator or token bucket for bandwidth.
- Inbound overload drops at the inbox and counts a metric, rather than blocking a thread that also serves blocks.

**Overlap**

- Keep `LIVE_MEMPOOL` and full recon running for non-Snowstorm peers. They admit independently through the same mempool and thus the same journal, so they are harmless to correctness. They can however mask Snowstorm's own recovery in measurements.
- Regtest disables them (§12).
- Reuse the manager shape only. Do not reuse its GF64 code, its wire format, or `Anchor`.
- Do not integrate with Avalanche polling or `FreezeEpochBatch`.

## 5. Timers and ownership

### Confirmed

- The core is single-owner and expects nondecreasing microsecond time. A backwards time returns no actions and sets `last_api_error` (S §1).
- `ProcessNewBlock` runs on msghand in sealed-header handling (`v2_protocol_handler.cpp:723`), so msghand can block for long periods.
- The scheduler thread serves unrelated host callbacks, including the signal queue's background work and the relay tick (`net_processing.cpp:3700`).
- `SteadyClock` is not mockable. `MockableSteadyClock` exists (`util/time.h:29,43`).

### Inferred

- **Owner thread `snowstorm`:** started only when enabled. It runs one loop:
  1. Drain the inbox and journal in a defined order.
  2. Stamp `now = max(last, clock())` at dequeue.
  3. Call the core with no host locks held.
  4. Execute the actions.
  5. Wait until the earliest of the core's `ScheduleTimer`, the fetch deadlines, the parking deadlines and the outbox retry.
- **Not msghand:** it blocks on validation, holds `g_msgproc_mutex`, and core tip resets are O(N).
- **Not the scheduler:** a long reset would delay every other client.
- **Workers:** a small pool, or a shared one. A job captures immutable inputs and `{tip_gen, frozen_seq}`, and posts `JobDone` to the inbox. The owner commits only if both generations still match. Workers never touch the core.
- **Candidates for workers:** Merklix `Complete`, CTOR ordering, block reconstruction, template and state root work, and large body decode.
- **Exception:** `RootFn` must return synchronously under the frozen API, so it runs on the owner (§7).

## 6. Lock order

### Confirmed

- **The recent deadlock:** a cycle of `m_recent_rejects_mutex → cs_main` on one thread and `cs_main → m_recent_rejects_mutex` on another (audit E1, `daemon/audit/lock-removal/net-processing.md`).
- **The fix:** `f2617f4322` "net: fetch transactions without cs_main". The comments at `net_processing.cpp:1786-1797` state the rule: the rejects mutex is taken under `cs_main` by the admission thread, and nothing is acquired while holding it.
- **Related holds:**
  - `AlreadyHaveTx` (`:3986`) excludes `cs_txrequest`.
  - `FinalizeNode` takes `cs_main → m_peer_mutex` and `cs_txrequest`.
  - `UpdatedBlockTip` takes `m_peer_mutex → peer.m_block_inv_mutex`.
  - AVABATCH takes `mempool.cs → V2 handler m_mutex`.
  - Full recon takes its own mutex, then `cs_main`, then `pool.cs`.

### Inferred: proposed order

```text
g_msgproc_mutex
  -> cs_main
       -> mempool.cs
            -> V2 handler m_mutex
       -> m_peer_mutex -> per-peer locks
       -> cs_txrequest
       -> m_recent_rejects_mutex   (leaf; existing rule, unchanged)

Any of the above
  -> Snowstorm journal mutex       (strict leaf)
  -> Snowstorm inbox mutex         (strict leaf)

FrozenView: atomic shared_ptr load; no lock.
Owner thread: core calls and action execution hold zero host locks.
```

Rules:

1. Nothing is acquired while holding a Snowstorm mutex: no host lock, no allocation-heavy callback, no blocking wait. `TryPush` never waits for capacity.
2. The owner never takes `cs_main` or `mempool.cs`, or `m_recent_rejects_mutex`.
3. `ForNode` takes `m_nodes_mutex` on the owner, holding nothing of Snowstorm's. The inbox mutex is released first.
4. Workers may take `cs_main → mempool.cs`, holding nothing of Snowstorm's.
5. Snowstorm never calls into a host function from the verdict hook while holding `m_recent_rejects_mutex`. The hook only pushes.

**Check against the fix:** leaves cannot form a cycle, because no edge leaves them. The rejects rule stays as written: a Snowstorm push is not made under that mutex, so the "nothing acquired under this" comment remains true. Build with `DEBUG_LOCKORDER` and thread-safety annotations, and add negative annotations (`!cs_main`, `!mempool.cs`) on owner entry points.

## 7. Commitments and retained roots

### Confirmed

- **`src/lotus_v2/tx_merklix.h`:**
  - LSB-first trie keyed by TxId.
  - Leaf `TaggedHash(TxRoot, 0x00 || TxId || TxHash)`.
  - `Tree` copy is O(1) and `Pin` is O(1) under the writer lock.
  - `Snapshot`s are thread-safe, and can be hashed anywhere.
  - One writer lock per `Store`.
- **`FreezeEpochBatch` (`mempool_overlay.cpp:2527-2533`):** copies a layer, pushes it onto an unbounded vector, and is O(N) per freeze.
- **`ReanchorExistingTxs`:** drops frozen layers if the parent differs (`:2457`), and copies and re-adds existing transactions at O(N) (`:2483`).
- **`PinTxMerklixSnapshot` (`txmempool.cpp:575`):** returns null if the overlay differs from `mapTx`.
- **`full_mempool_reconciliation.h`:** `Snapshot` pins the mempool tree (capture `:492`), which is a usage precedent.
- **`node.h`:** `RootFn` is pure, gets the tip and the whole sorted candidate span, and is synchronous. S §1 sets the order to `(txid bytes, tx_hash bytes)`. Block order (`CtorTxIdCompare`) differs from trie order.
- **`session_responder.cpp:37`:** copies the candidate vector per session open, O(N) per open.

### Inferred

**Root function**

`RootFn` stays referentially transparent, but is implemented as a memo owned by the owner thread:

1. Merge the sorted span against the previous span: O(N) `memcmp`, no hashing.
2. Apply the k inserts and erases to an owner-only `Store` and `Tree`.
3. Hash O(k log N) nodes.
4. Return `TaggedHash(tag, tip_context || subtree_a_root || count)`.

A duplicate TxId in the span must fail safe, because the trie is keyed by TxId while the spec's sort permits repeats. A test must assert equality with a from-scratch computation, alongside the T15 determinism test.

The owner-only store avoids any `mempool.cs` edge. It costs a second copy of leaf digests.

**Retained roots**

- Keep an LRU `root → txmerklix::Snapshot`, so `Frozen{root,txids}` resolves to a pin without a rescan.
- **v1 (cumulative `Frozen`):** the host computes the delta from the previous frozen set. The vector itself costs O(N) in the frozen API (risk 5).
- **v2 (`E_k` batch, `protocol-alignment.md` §3.5):** `Overlay_k = Overlay_{k-1}` plus inserts of `E_k`, then pin. Cost is O(|E_k| log N). Batches are separately pinnable trees, and all pins share nodes through the `Store`.
- Nothing scans earlier epochs at a freeze. Older pins can be dropped by height.
- State roots are computed only for a template or a reconstruction. The `SmtNode` base is shared, but `UtxoOverlayArena` is not, so a layered UTXO overlay for frozen batches needs its own design pass before any O(1) claim is made.
- Do not use `FreezeEpochBatch` or `ReanchorExistingTxs`.

**Consensus caveat:** the block's `hashMerkleRoot` commits to the Merklix tree (`ComputeV2TxRootFromSubtreeA`). The Snowstorm root additionally binds tip context and count. A block lookup therefore needs the subtree root as a second map key.

## 8. Mining

### Confirmed

There are several template builders:

- `BlockAssembler::CreateNewBlock` (`node/miner.cpp:193`): `LOCK(cs_main)` `:213`, finalized batch `:243`, overlay selection `:253-341`, state root `:448-451`, `TestBlockValidity` `:466`.
- `PopulateMiningTemplate` (`node/snapshot.cpp:422`), with a delta path at `:474`, plus `InitLazyMiningTemplateStub` `:807` and `EnsureMiningTemplate` `:903`.
- GBT uses the snapshot path unless Avalanche preconsensus mining applies (`rpc/mining.cpp:1495-1513`), with a `BlockAssembler` fallback near `:1830`.
- `generate` uses `BlockAssembler` (`rpc/mining.cpp:282`).
- `node/mining_pool.cpp:464` is another consumer.

Overlay selection is all-or-nothing against block limits, and copies a layer at `:291`.

### Inferred

- Add one consumer interface: `FrozenView::Choose(now, lag)` returns the newest frozen pin older than `-snowstormtemplatelag` for the current tip, or nothing.
- **Hook points:** `miner.cpp` before `:305`, and `snapshot.cpp` at `:422` and `:807`. Both must be gated, or the miner will disagree with itself between `generate` and GBT.
- **Optional lag lives here.** Lag is a selection delay over published pins. It adds no core state and no timer inside the core.
- **Validity:** the frozen set must be checked before use:
  - every entry resident with the same `(TxId, TxHash)`
  - dependency closure
  - block limits
  - `TestBlockValidity`

  On failure, fall back to ordinary selection and count it. The frozen v1 set is not guaranteed dependency-closed, since `Lambda` exclusions can remove a parent and keep its child. `protocol-alignment.md` Q8 proposes a core rule for this.
- A miner that uses a truncated frozen set produces a root others cannot look up. That is safe, since the receiver falls back, but the benefit is lost.

## 9. Block receipt

### Confirmed

`HandleSealedHeader` (`net/v2_protocol_handler.cpp:652`), for both `SEALEDHEADER` and `MINEDHEADER` (`:254`):

- `ProcessNewBlockHeaders` at `:694` with `min_pow_checked=true`. It lacks the anti-DoS low-work check that `CMPCTBLOCK` has (`net_processing.cpp:8217`).
- `MatchCandidateOverlay` (`:441`) calls `SyncMerklixOverlayToTip(header.hashPrevBlock...)` under `mempool.cs` (`:472`). A header on a competing parent can therefore drop frozen layers and force an O(N) reanchor.
- It tries frozen and then speculative layers (`:~526`), candidate overlays, and the full mempool (`:585`, O(N log N) on msghand).
- `ProcessNewBlock` runs synchronously on the message thread (`:723`).
- The fallback sends `GETDATA MSG_CMPCT_BLOCK` (`:730`), with no `BlockRequested` registration.
- `SEALEDBLOCK` is listed at `net_processing.cpp:7416` but not dispatched by `TryHandleMessage`.
- Senders are `NewPoWValidBlock` `~:3815`, `ProcessGetData` `:5060`, and `SendMessages` `:11593`.

### Inferred

Hook after the already-have check, before `MatchCandidateOverlay` (`v2_protocol_handler.cpp:~715`):

```text
receipt = snowstorm->OnSealedHeader(header, peer)
HIT     -> post a reconstruction job; the worker builds the block in CTOR order and returns it;
           ProcessNewBlock runs; validation is authoritative
MISS    -> bounded parking
NONE    -> existing path, unchanged
```

**Lookup:** `FrozenView` is keyed on `hashMerkleRoot`, using the subtree root (§7). It is a lock-free load. The exact `(TxId, TxHash)` binding allows `m_checked_merkle_root` for that path only once equality has been proved on the reconstructed set.

**Parking (host-side, not in the core):**

- Only where `hashPrevBlock` is the active tip and the header has already passed the work check. Add the low-work check to this path.
- At most one entry per peer, plus a small global cap.
- A deadline of a few RTTs.
- An entry stores only the header and the peer. No thread waits.

While parked, msghand continues, so competing headers, compact blocks, full blocks and validation all proceed. The entry resolves as follows:

| Event | Result |
|---|---|
| Frozen root appears | Reconstruct |
| Deadline | Existing `GETDATA` fallback |
| Tip moves | Purge the entry; ordinary validation handles any competing block |
| Same block arrives another way | Purge the entry |

**Cancelling obsolete work:** a tip mark bumps an atomic `tip_gen`. Jobs for the old parent check it between steps and exit, and any late `JobDone` is discarded. The core reset closes sessions, and the fetch registry completes outstanding tokens.

The Snowstorm path must not call `SyncMerklixOverlayToTip` with a non-tip parent.

## 10. Tip, reorg and restart

### Confirmed

- `UpdatedBlockTip` is enqueued only if `pindexFork != pindexNewTip` (`validation.cpp:7892`), so a pure `invalidateblock` does not fire it.
- `BlockConnected` and `BlockDisconnected` are at `net_processing.cpp:3723,3776`, and their signals at `validation.cpp:7325,7073`.
- Reorg: `importMempool`, `clear`, `ConnectBlockReset`, then `updateMempoolForReorg` re-admits via ATMP (`disconnected_transactions.cpp:182,210`).
- Both core tip calls reset all height state and rekey `surviving` (S §5, `node.h`).
- `LoadMempool` and `SetLoadTried` are at `init.cpp:3889,3893`.

### Inferred

- **Tip events come from the journal, as settlement marks (D17, contract §§1.5 item 7, 11.3).** `ConnectBlockReset` is not the mark: it precedes re-admission, and one call has no tip change. One mark goes at the end of each critical section that changed the tip, at `666033be0e`:
  - `ActivateBestChain`: end of the `cs_main` and `MempoolMutex()` scope around the inner loop (`validation.cpp:7811`), which is released between segments. Use RAII so the system-error returns (`:7586`, `:7674`) are covered.
  - `UnwindBlock` (`:8039`): after the `Defer` at scope exit (`:8104`) has run, through an RAII object declared before `deferred` or inside the lambda. Also on its `disconnectpool.isEmpty()` and `ret=false` paths. `UpdatedBlockTip` does not fire here, so the mark is the only signal.
  - `ActivateVerifiedFastSyncPivot` (`:4135`): only on the branch that changes the tip. Its else branch (`:4149`) calls `ConnectBlockReset` with no tip change, so a hook there would give a false mark.
  - Snapshot activation (`:11712`): its own mark.
  - `PreciousBlock` reaches `ActivateBestChain`. `LoadChainTip` precedes mempool load.
- **Sequence on a settlement mark:**
  1. Apply all entries of the section to the shadow set, without forwarding them. This includes `importMempool` removals (`:7579`), which precede the first reset, so write a first mark at the section's first mutation or read only up to settlement.
  2. Bump `tip_gen`.
  3. Complete outstanding fetch tokens.
  4. Purge parking.
  5. Deliver one `TipChanged` with `surviving` equal to the shadow set and `seq` equal to the mark. The core has no settling state.
- **Coalesce** unread marks in the fixed slot, and deliver once for the newest. Otherwise a deep reorg costs O(N) per section.
- **Survivors during a reorg:** they are complete in `surviving`, so re-adds are never forwarded one at a time.
- **Restart:** core state is in-memory only.
  - The sink is installed before `LoadMempool`, or the shadow set is bootstrapped from a capture.
  - Peers and timers start after the first tip is known.
  - Paused during IBD.
  - Fresh `rng_seed`, new PeerIds, no persisted pins.
  - After restart the node is a fresh participant for that height, so its tests must assert convergence, not resumption.

## 11. Opt-in

### Confirmed

- At `4cb465f6ec`, `src/CMakeLists.txt:19-21` declares `option(ENABLE_SNOWSTORM ... OFF)`, and `:839-843` registers the subdirectory. These 10 lines are the only change outside `src/snowstorm/`.
- `origin/main` has no Snowstorm mention.
- `AGENTS.md`: Snowstorm stays on `snowstorm/*` until the owner says otherwise.

### Inferred

- **Build:** `node/snowstorm_host.*`, `net/snowstorm_*` and friends compile only with `ENABLE_SNOWSTORM`. Hook sites call through a small interface with a no-op default, keeping `#ifdef`s out of `net_processing.cpp`.
- **Runtime:** `-snowstorm` defaults off. Initially regtest-only.
- **Off behaviour, required and tested:**
  - no thread
  - null sink: one pointer test per mempool add or erase
  - no feature bit advertised
  - incoming Snowstorm messages ignored
  - templates and receipt unchanged
- **Test gating:** add `ENABLE_SNOWSTORM` to `config.ini`, and a `skip_if_no_snowstorm` beside the existing `is_*_compiled` helpers (`test_framework.py:1479+`).

## 12. Regtest

### Confirmed

Framework:

- `connect_nodes` `:975`, `disconnect_nodes` `:1048`, `split_network` `:1080`, `join_network` `:1088`, `generate` `:1098`, `generateblock` `:1103`, `sync_mempools` `:1161`, `restart_node` `:967`, all in `test_framework/test_framework.py`.
- Custom topology through `setup_network` (`:787-813`).
- `P2PInterface` with `MESSAGEMAP` (`p2p.py:140`).

RPCs and args:

- `submitsealedheader`, `getblocktemplate`, `generateblock`, `invalidateblock`, `setmocktime`
- `-capturemessages`, `-testdisablehighbandwidthshorttx`, `-highbandwidthtx`, `-txreconfull` (`init.cpp:615-681`)
- `-txreconinterval`, `-txrelayfanoutmin`, `-txrelayfanoutmax`, `-txrelayfanoutpct`, `-txreconwindow`, as used in `p2p_tx_reconciliation.py`

Templates to copy:

- `p2p_full_mempool_reconciliation.py` (two nodes diverge while disconnected)
- `p2p_tx_reconciliation.py` (`SilentPeer`)
- `mempool_parallel_admission.py`
- `mempool_reorg.py` (`:108,141`)
- `lotus_v2_loopback_tps_stress.py` (sealed headers)

Limit: `setmocktime` does not drive `SteadyClock`, so the owner's clock must use `MockableSteadyClock`, or the tests use short real timeouts.

### Inferred: full path scenarios

Common args: `-snowstorm=1 -txreconfull=0 -txreconinterval=0 -txrelayfanoutmin=0 -txrelayfanoutmax=0`, so only Snowstorm can move transactions. Verify the exact fanout flags while writing the test.

Add `getsnowstorminfo`, returning `stats()`, `tip_gen`, `frozen_seq`, the latest root, journal and registry counters, and parking counters.

| # | Scenario | Assert |
|---|---|---|
| 1 | 3+ nodes, disconnected, each gets different transactions; connect | Sets converge, roots equal, freeze reached |
| 2 | Frozen state, `getblocktemplate` or `generateblock` | Template equals the frozen pin; validity passes |
| 3 | Mine on A, receive on B by sealed header | HIT counter increments, no fallback `GETDATA`, bytes low in `getpeerinfo` |
| 4 | Receiver lacks a transaction | Parks, and then `GETDATA` fallback; block accepted |
| 5 | Competing block while parked | Other block is accepted; msghand not stalled; parked entry purged |
| 6 | `invalidateblock`, `reconsiderblock` | Survivors rekey; convergence on the new tip |
| 7 | `restart_node` | Rejoins as fresh; converges |
| 8 | Malicious `P2PInterface`: garbage, wrong-ID body, withholding | Node survives; `unbound` counted; others unaffected |
| 9 | Child before parent | Child not suppressed for the height |
| 10 | Parallel admission on and off, with `LimitSize` churn | No ghost entries; shadow set equals `getrawmempool` |
| 11 | `-snowstorm=0` beside a Snowstorm node | No bit, no messages, default behaviour |
| 12 | Token accounting | Every registered token completed exactly once |

Unit-level ordering tests with a fake core cover what regtest cannot force, chiefly `on_tx_admitted` before `admitted`, and the reverse.

## 13. Proposed host interface

Hosting adapter types, not core API. Events are drained by the owner in inbox order, and journal entries are merged at their batch position.

### Events into the owner

| Event | Producer thread | Locks held by producer | Core call | Generation check |
|---|---|---|---|---|
| `TxAdded{tx,entry_id}` | Any `mempool.cs` writer | `mempool.cs` | `on_tx_admitted` | Journal order |
| `TxRemoved{tx,entry_id,why}` | Any `mempool.cs` writer | `mempool.cs` | `on_tx_body_removed` | Ignored unless `entry_id` matches the shadow set |
| `PoolCleared` | `mempool.cs` writer | `mempool.cs` | Shadow set cleared; no direct core call | Journal order |
| `TipChanged{hash,height,mtp}` | `cs_main` holder | `cs_main`, `mempool.cs` | `on_new_tip` / `on_block_disconnected` | Bumps `tip_gen` |
| `PeerReady{peer,rtt}` | msghand, after flag and first pong | none or `g_msgproc_mutex` | `on_peer_connected` | Peer is not yet disconnected |
| `PeerGone{peer}` | Socket thread via `FinalizeNode` | Finalize's; leaf push only | `on_peer_disconnected`; registry completion | Terminal for that PeerId |
| `Wire{peer,bytes}` | msghand | `g_msgproc_mutex` | `on_message` | Peer known; drop otherwise |
| `BodyVerdict{token,status,binding,hash}` | msghand, admission done | `g_msgproc_mutex`, maybe `cs_main` | `on_tx_bodies_result` | Token live and `tip_gen` matches |
| `ServeBody{peer,ids}` | msghand | `g_msgproc_mutex` | None; serve index | Request key equals current key |
| `Timer` | Owner | none | `on_timer` | None |
| `FetchDeadline{token}` | Owner | none | `on_tx_bodies_result(not_found)` | Token live |
| `ParkDeadline{hash}` | Owner | none | None; request fallback | Entry live |
| `JobDone{job,tip_gen,frozen_seq,result}` | Worker | none | Commit host state | Both generations match |
| `Resync{snapshot}` | Worker | none | Reset | Journal sequence matches |

### Actions out of the core

| Action | Host effect | Thread | Check |
|---|---|---|---|
| `Send{peer,bytes}` | `ForNode`, `fPauseSend` test, bounded outbox | Owner | Peer live |
| `FetchBody{peer,id,token}` | Registry insert; `ssgetbody` via the `Send` path | Owner | Peer live, else immediate result on the next pass |
| `Frozen{root,txids}` | Resolve pin; delta to `FrozenView`; atomic publish | Owner; hashing on worker where the API allows | `tip_gen`, `frozen_seq` |
| `PeerMisbehaved{peer,reason}` | Post to msghand or `Misbehaving` | Owner posts; msghand applies | PeerId still mapped |
| `ScheduleTimer{at}` | Update the owner's wake time | Owner | None |

### Reads outside the owner

| Reader | Thread | Mechanism |
|---|---|---|
| Template chooser | RPC, mining | Atomic `FrozenView` load |
| Sealed-header lookup | msghand | Atomic `FrozenView` load |
| `getsnowstorminfo`, metrics | RPC | Owner-published stats snapshot, not a direct `stats()` call |

`FrozenView` is immutable: `{tip_hash, tip_gen, frozen_seq, root, subtree_root, snapshot pin, ordered entries (TxHandle)}`, plus recent pins by root.

### Adapter

`TxHandle` wraps `CTransactionRef`:

- `txid()` is `GetId`, and `tx_hash()` is `GetHash`.
- `short_id()` is computed by the core under the current key.
- Under contract v2, `spent_inputs()` derives from `vin` at construction. That is the sole change to the adapter.

**Tip parameters:** `context` is derived from `tip_hash`, height and whichever other inputs the spec requires. `key` uses the existing epoch-key pattern (`lotus::v2::DeriveEpochSipHashKey`, `set_reconciliation.h:29`) under a Snowstorm domain tag. Sharing a key with `ComputeShortId` would be wrong, as the domains differ.

## 14. Rebase and contract tolerance

### Phase 5

Phase 5 is moving shared commits from `main` to `ecashd`, so `HIGH_BANDWIDTH`, `SEALEDHEADER` and related code may change tier or location. Mitigations:

- All logic lives in new `snowstorm_*` files, and hooks are single-line calls. A rebase then moves a hook, not logic.
- `TryHandleMessage` and `HandleSealedHeader` integration goes last, and through the interface in §9.
- String-typed messages avoid colliding with the ID table.
- The high flag bit avoids collision with new low bits.
- Regtest asserts on behaviour, not on the HB implementation.
- Rebase the core only after phase 5 lands. Work from a post-phase-5 `main`, and from `tip^1` if the tip is bridged. Never `git rebase` a bridged tip (`AGENTS.md`).

[CONFIRMED] `merge-base(4cb465f6ec, origin/main)` = `a367964741`, which is not an ancestor of `666033be0e^1` because the linear stack was rewritten. The Snowstorm branch has 14 commits. Its only changes outside `src/snowstorm/` are the 10 CMake lines.

### Contract v2

`protocol-alignment.md` proposes adding `on_epoch_cut`, `spent_inputs`, and `Frozen{tip,epoch,overlay_root,prefix_root,batch_txids}`, and removing the tip from `RootFn`. Effects here are all in the adapter and the commitments lane:

| Change | Effect |
|---|---|
| `spent_inputs` | `TxHandle` construction only |
| `on_epoch_cut` | New owner timer; the host policy chooses cadence |
| `Frozen` with `E_k` | Simpler, as the host extends its overlay without computing a delta |
| `RootFn` change | Tagging changes; the memo stays |
| Open/active split | No host effect beyond stats |

**Recommend fixing this before L1 and L5 start.** Writing the facade against v1 is likely to be rewritten. The inventory's finding 6 shows 81 of the 104 acceptance cases marked replaced or adapted by the proposed revision.

**One request for that revision:** let `RootFn` receive an explicit delta from the previous call, or specify the memo approach. The full-span call costs O(N) per candidate change even with the memo.

### Spec tension

[CONFIRMED]

- `mempool-reconciliation.md` uses `W_e/F/U` epochs.
- The frozen core has no epochs, and emits a cumulative `Frozen` per transition.
- `node.h` frozen rules and `CONTRACT.md` block changes without an explicit contract revision.

## 15. Lanes

Ordered dependencies: L0 → L1 → everything that needs a running core. L2 to L7 can proceed in parallel against a fake core and interface headers agreed first.

| Lane | Owns exclusively (new files unless noted) | Depends on |
|---|---|---|
| **L0** Core port | `src/snowstorm/*` moved onto post-phase-5 `main`; marked CMake spans | Phase 5 |
| **L1** Facade | `src/snowstorm/src/node.cpp` and its CMake entry (needs the contract decision) | L0, contract |
| **L2** Host runtime | `src/node/snowstorm_host.{h,cpp}`: inbox, thread, clock, fetch registry, interface headers, unit tests with a fake core | Interface headers |
| **L3** Journal | `src/node/snowstorm_journal.h`, shadow set, tests | L2 headers |
| **L4** Wire and bodies | `src/net/snowstorm_net.{h,cpp}`: message encode/decode, serve index, short-ID check, outbox | L2 headers |
| **L5** Commitments | `src/lotus_v2/snowstorm_root.{h,cpp}`: RootFn memo, pins, `FrozenView` | Contract |
| **L6** Mining adapter | `src/node/snowstorm_template.{h,cpp}`: chooser, residency and closure checks | L5 |
| **L7** Receipt | `src/net/snowstorm_receipt.{h,cpp}`: lookup, reconstruction job, parking table | L5 |
| **L8** Tests | `test/functional/p2p_snowstorm_*.py`, `feature_snowstorm_*.py` | Behaviour from L2-L7 |
| **L9** Serial integration | Everything in the next table, by one agent at a time | All |

### Serial integration files

Each is touched by one integrator, in this order. Hooks stay one or two lines.

| File | Edit | Location |
|---|---|---|
| `src/txmempool.{h,cpp}` | Sink pointer; 4 hooks | `:255,:271,:482,:614` |
| `src/init.cpp` | Args; start and stop; sink before `LoadMempool` | `:786` area, `:3889`, `:3975` |
| `src/net/txrelay_index.h` | Flag | `:45-51` |
| `src/net_processing.cpp` | Negotiation `:7561`; dispatch `:7410`; hold exemption `:10584`; verdict hook `:3577-3600` and no-verdict exits; pong `:10214`; finalize `:3046` | **Largest conflict risk; rebase last** |
| `src/net/v2_protocol_handler.cpp` | Receipt hook `~:715` | May move in phase 5 |
| `src/node/miner.cpp`, `src/node/snapshot.cpp` | Chooser | `:305`, `:422`, `:807` |
| `src/net_webtransport.cpp` | Message classes | `:44` |
| `src/protocol.{h,cpp}` | Optional, at stabilisation only | |
| `src/CMakeLists.txt` | New sources under the option | |
| `test_framework/{p2p,messages,ws_transport}.py`, `test_runner.py` | Message classes; test lists | |

Compile and run a lane's own new tests only. Hold the full sweep until all lanes are in, as `AGENTS.md` requires. Commits use the stack identity, without attribution.

### Earlier attempts

`origin/snowstorm/merklix-snowball` and `origin/snowstorm/rateless-fountain` should not be merged or used as a base. [CONFIRMED]

- They share merge-base `71da48f0e3`, and sit 542 and 536 commits ahead, with a 2,302-file diff.
- They contain the commits behind audit findings (`daemon/audit/lock-removal/README.md`), including:
  - B1 `b033646c60` (`existsWithinReadSection` without an RCU lock; one unauthenticated transaction aborts the node)
  - lock cycle `e91e089f30`
  - `b8f43cdb8b` (batches of 128 or more skip `TransactionAddedToMempool`)
  - `2deccfdbf7` (INVSHORT dropped in flight)
  - M1 `ac31d9dc2d` (`mapNextTx` growth)
- Their Snowstorm commits assume superseded designs (BatchId, fraud proofs, miniblocks).

`b8f43cdb8b` shows the same failure the journal is designed to prevent. Whether each audit finding is fixed at `666033be0e` was not fully verified here. X1 in particular is cited against a function not present on main, and needs a re-check. Those audit reports are not to be published until fixed.

## 16. Risks, in priority order

1. **Mempool stream divergence (confirmed hazard, inferred mitigation).** Signal reordering and untracked removals create ghost or missing core entries, which split roots. The journal addresses this, but touches `txmempool.cpp`, and its overflow path is unproven.
2. **Lost tokens.** Many admission exits give no verdict. A missed hook leaks a core fetch record until the deadline, and the deadline only hides the bug. Test 12 must count tokens.
3. **Child-before-parent suppression.** The straightforward mapping reduces convergence on chained transactions, and `protocol-alignment.md` notes the simulator has no dependencies. No performance figure covers this yet.
4. **Frozen sets that cannot make a block.** v1 sets can be non-dependency-closed or over block limits. The check-and-fallback is safe, but may silently remove the benefit.
5. **O(M) owner work and the M cap.** M = 262,112, while session pins, `RootFn`, `Frozen` vectors and tip resets are all O(M) on one thread. At 1M-TPS goals, the cap and these costs are the likely real limits. This has not been measured.
6. **Existing receipt path.** `MatchCandidateOverlay` and `ProcessNewBlock` on msghand, plus the missing low-work check, are DoS-relevant today. The Snowstorm path must bypass them, and the pre-existing issue deserves its own review regardless.
7. **Connection-count population.** Voting population is connected compatible peers, so inbound Sybils inflate D and can bias sampling. Host limits such as outbound preference are policy, and untested. Avalanche stake is out of spec scope.
8. **Phase 5 and `net_processing.cpp` conflicts.** The base is already far behind. Sealed-header code may move tier.
9. **Frozen API.** Asynchronous roots and deltas cannot be expressed without a contract revision. The memo works around this but still costs O(N) comparisons per change.
10. **Variant bodies.** Native TxId excludes witnesses and the mempool holds one body per TxId, so nodes holding different variants see different tx_hash values. They cannot converge by admission alone until C2 or a variant policy addresses it. `variant` and `replaced` have no host producer today.
11. **Missing message coverage.** `SEALEDBLOCK` is listed but not dispatched, so a design assuming it would be wrong. Fallback uses `MSG_CMPCT_BLOCK` with no in-flight registration.

## 17. Open items

- Whether `on_new_tip` with `surviving > M`, or with the same tip for a journal resync, is defined. The facade does not exist, and the spec is not explicit. The contract needs an answer, or the resync path needs a different mechanism.
- Exact verdict classification for each `TxValidationResult` value, especially native witness failures. A bad witness on a good TxId must not become a globally rejected ID, and the mapping needs a table test.
- Whether to serve bodies from the shadow set (host-side, no locks) or the mempool. The shadow set is proposed, and should be confirmed against removal races.
- Worker pool: dedicated, or shared with `Complete`'s parallelism.
- Cost of journal pushes under `mempool.cs` at target rates. Batch staged commits if a per-transaction push is measurable.
- Whether tests can use `MockableSteadyClock` for all owner timing, without a test-only path in production code.
