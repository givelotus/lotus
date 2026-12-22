# Lotus V2 large-block transfer

Status: **research for owner decisions** (2026-11-18). This note changes no normative file and no code. Nothing was built, run or checked out. Code references are to lotusd `fd10cf77a7`, read with `git show` from `.git/modules/daemon/lotusd`. The draft spec text in section 12 is a proposal for `peering.md`, not an edit to it.

It answers constants-audit item X3: the transport must stop acting as a block-size cap, before launch.

## 1. Summary

**The problem.** A design block (100k tx/s for 120 s) is about 3.0 GB, about 12 million transactions. The worst block one launch subsidy of burn can buy is about 8.3 GB of 8 KiB witness arguments (pricing note). Today every block travels as one P2P message. That message is bounded by a node-local setting (32 MB by default, up to about 1 GB with `-adaptiveblocksize`), by a u32 length field (4 GiB), and by a 2 MiB / 16 MiB ceiling in the `peering.md` draft. Storage is worse: `BlockManager::WriteBlock` asserts that a block is under 128 MiB (`blockstorage.cpp:815`), so a valid block of 129 MiB would **crash every node that accepts it**. Compact blocks also stop scaling: 12 million six-byte short IDs make a 72 MB `cmpctblock`, which no message limit admits.

**The fix in one sentence.** Never send a block as one message. Send it as pieces cut along the transaction tree the header already commits to, each piece carrying a short proof against the header's `tx_root`, so every piece verifies alone, can come from any peer, and the block's size limits nothing but the time to fetch it.

**Recommended design.**

1. **Cut along the tree, not along bytes.** The block's ordinary transactions sit in a 256-bit Merklix tree keyed by TxID (`Subtree A`). A *slot* is the subtree under a TxID prefix. A piece is "all transactions of this block whose TxID starts with prefix P", plus the sibling hashes from P up to the root. The receiver rebuilds the slot's subtree hash from the transactions, folds it up with the siblings, and compares with `header.tx_root`. No consensus change is needed. The fast-sync UTXO shards (`getutxoshard`) already work this way.
2. **Four new messages, mandatory in V2:** `getblkskel`/`blkskel` (the slot hashes under a prefix, with size hints, so a receiver can plan) and `getblkrange`/`blkrange` (one slot's transactions with its proof, or an explicit "unavailable" or "too large, split me"). The requester picks the prefix depth from its own buffer size, so pieces fit buffers whatever the block size. A hot slot (for example from TxID grinding) is split by asking for a deeper prefix. The only unit that cannot be split is a single transaction.
3. **Relay first, transfer second.** Most blocks never need transfer. Stage 1 is Snowstorm's `sealedheader` (header plus coinbase, rebuilt from a frozen overlay). Stage 1.5 is Snowstorm's one-frame miniblock delta. This note adds **`blkdelta`**: the block stated as a named base set (a frozen overlay's `Subtree A` root) minus some TxIDs plus some TxHashes, cut by prefix like everything else. It costs about 64 bytes per differing transaction instead of 6 bytes per *every* transaction. Then a **tree diff**: fetch the block's skeleton, compare slot hashes with the local candidate tree, and fetch only the slots that differ. Full piece-by-piece transfer is the last stage, and the IBD path.
4. **Buffers are bounded; the block is not.** Every message is a reply to a request that states its byte budget, except small control messages. Per-peer in-flight bytes follow measured bandwidth times round-trip time. A node-wide budget limits concurrency only. The single floor is derived: a node must be able to take one transaction of the largest size the structural rules allow, and segmenting a transaction by input (its inputs are Merkleized into `TxHash`) removes even that.
5. **Pieces go to disk as they verify.** Memory is in-flight pieces, not the block. A partial block is a spool on disk, and its size is checked against `header.size` as it grows.
6. **Framing barely changes.** The u32 length field stays, because it now bounds a message, not a block. The block-size coupling goes: no message gets a limit derived from `excessiveblocksize` or the adaptive size. WebSocket, QUIC and WebTransport carry the same messages on the existing block stream class.
7. **Validation streams.** Context-free checks, signature checks for transactions already validated in the mempool, and lookups of confirmed coins run per piece as it arrives. Spends that may refer to another piece's outputs wait for the end, because the block's outputs are applied before its inputs. A node may **serve** verified pieces before it has validated the block (cut-through, like BIP152's high-bandwidth mode), but announces the block as valid only after connecting it.
8. **DoS is bounded by proof of work.** No piece is requested before its header passes PoW, context and the existing anti-DoS work threshold. A wrong piece is the sender's provable fault. An attacker with a PoW-valid header can make a node fetch at most `header.size` bytes of committed data, and less if an invalid transaction or a size overshoot shows up early.

**Launch scope.** Needed before launch, because they are what makes a large valid block reachable: removing the 128 MiB storage assert and the u32 storage positions, decoupling message limits from block size (and X1), the four piece messages, the proof library with reference vectors, the multi-peer fetcher with its disk spool, and reassembly into the existing validation path. That is an estimated **23–29 engineer-days** including tests, or about 12–16 calendar days in two lanes before review (section 13). After launch, with no wire change needed for the first item: streaming validation (validation memory currently grows with block size), `blkdelta`, transaction segmentation, and availability bitmaps. The constants audit already marks the solstice **at risk**. This work adds to the daemon's critical path.

**Owner decisions** (section 11): order the block body by tree order instead of byte order, so that every slot is one contiguous byte range (a one-rule change before genesis, no commitment changes); keep or retire `cmpctblock`; local budget defaults; launch scope.

## 2. What the code does today

All references are to `fd10cf77a7`.

| # | Finding | Where | Effect |
|---|---|---|---|
| F1 | Non-block messages: 2 MiB | `protocol.h:27` | Fine for control traffic. A valid transaction over 2 MiB cannot be relayed with `tx` (X2 removes `MAX_TX_SIZE`, so such transactions become valid). |
| F2 | "Block-like" messages (`block`, `cmpctblock`, `blocktxn`, `sealedheader`, `utxoshard`, `blockundo` and aliases) get `GetBlockPayloadLimit`: the node's `excessiveblocksize` or adaptive maximum, plus 256 KiB | `protocol.cpp:82-91`, `:193-209` | Transport inherits the node-local block cap (X1). Two honest nodes with different settings disagree on which blocks they can receive. |
| F3 | The same limit sizes the WebSocket read limit (`read_message_max`) and QUIC receive limit, clamped to u32 | `net.cpp:1510-1519`, `net_websocket_bridge.h:133,226`, `net_quic/quic_peer_sock.cpp:22,86,112,428` | Up to about 1 GB per message per connection, unsolicited. With 500 peers this is a memory-exhaustion vector today, bounded only by the bytes an attacker sends. |
| F4 | p2p-v2 framing: u32 length, then a 1-byte id (or a name). The deserializer grows its buffer 256 KiB ahead of the data | `net.cpp:1004-1110` | Progressive allocation is good and is kept. The u32 tops out at 4 GiB, below the 8.3 GB worst block. |
| F5 | **`WriteBlock` asserts `nAddSize < 128 MiB`**; it casts the block size to `unsigned int`; `FlatFilePos::nPos` is u32; the on-disk record has a u32 length | `blockstorage.cpp:815`, `:1147`, `flatfile.h:16`, `blockstorage.h:58` | A PoW-valid block of 128 MiB or more aborts the node in `AcceptBlock` (`validation.cpp:9881`). With the adaptive limit already allowing 1 GB, this is a chain-halt bug **today**, and removing X1 makes it reachable by any block. The comment at `:812` says "TODO". |
| F6 | `block` is deserialized whole into a `CBlock` (`vRecv >> *pblock`) | `net_processing.cpp:8770` | Validation memory grows with block size: the block plus per-transaction object overhead. |
| F7 | Compact blocks: six-byte SipHash short IDs over TxHash, BIP152 choreography | `blockencodings.h:127,143` | 6 bytes × 12M transactions = 72 MB. At that mempool size, about 0.5 short-ID collisions per block are expected (12M × 12M / 2^48). Works for small blocks only. |
| F8 | Block download: 16 blocks in flight per peer, 1,024-block window | `net_processing.cpp:255,283` | Counted in blocks, not bytes. One peer per block. |
| F9 | `sealedheader` (header plus coinbase) rebuilt from frozen overlays; miss falls back to `getdata(MSG_CMPCT_BLOCK)` | `blockencodings.h:52-81`; netmsg-overlap audit §2 | The Snowstorm fast path is already O(1). Its fallback is the part that does not scale. |
| F10 | Fast sync splits the UTXO tree by key prefix: `utxoroots` lists 256 slot hashes with a cardinality tag; `utxoshard` carries one slot's coins with boundary siblings; slots split adaptively down to depth 16 | `lotus_v2/fast_sync.h:21-70` | The same pattern, already in the tree, for the other Merklix tree. |
| F11 | The transaction Merklix tree routes TxID bits low bit first (`bit d = (id[d/8] >> (d%8)) & 1`) | `lotus_v2/tx_merklix.h:20-30`, P02 | Slot membership is well defined. At depths that are not multiples of 8, a slot's transactions are **not** contiguous in the byte-ordered (CTOR) body (section 5.7). |
| F12 | The mempool's tree has `kMaxSlots = 2^26` per store | `lotus_v2/tx_merklix.h:57` | An implementation limit of about 33M to 67M entries, near the count of a count-heavy worst block. To check; not a transport issue. |
| F13 | `MAX_SIZE = 32 MiB` range check on CompactSize vectors | `serialize.h:34` | Any V2 decoder that uses the inherited vector code for transaction lists or byte frames inherits a 32 MiB / 32M-item limit. The V2 block codec (`block_wire.h`) has its own bounded parser. Check the `CBlock` path. |

Two corrections to the brief:

- `peering.md` describes QUIC (section 8) but not the WebSocket and WebTransport transports, sealed headers, fast sync or `utxoroots` shards. Those are in the code (`net_websocket*.{h,cpp}`, `net_webtransport.h`, `doc/p2p-webtransport.md`, `lotus_v2/fast_sync.h`), the netmsg-overlap audit and the launch plan ("Fix `peering.md`: WebSocket p2p-v2, with magic `ce ae de 98`"). The `v2hello` with its 1..16 MiB `receive_limit` exists in the draft only; the code has no `v2hello`.
- lotusd has **no minisketch or Erlay code**. Its reconciliation is the Merklix bucket scheme with GF(2^64) power sums `(s1, s3, s5)` (`merklixsync`, `getmerklixbuck`, `lotus_v2/set_reconciliation.cpp`) and, on the Snowstorm host branches (not in `fd10cf77a7`), Snowstorm's BCH cells. Both are PinSketch-family codes, like minisketch.

## 3. Requirements

- **No block cap.** No transport, storage or memory rule may make a block that consensus accepts unreachable. The block is limited by the fee floor only.
- **Bounded buffers.** Every buffer a peer can make a node fill has a bound the node chose, and that bound never depends on the block's size.
- **Derived, not picked.** Where a bound must exist, it comes from something measured (bandwidth, round-trip time, memory) or from a structural rule (the largest valid transaction). Local resource budgets are operator settings that limit concurrency, never which blocks can be fetched.
- **Every piece verifies alone,** against the PoW-authenticated header, before it is stored, used or served.
- **Several sources.** Pieces of one block can come from many peers at once.
- **Transport is not consensus.** Transport may refuse resources or blame a peer. It never makes a block invalid, except where the committed data itself proves it (an overshoot of `header.size`, an invalid transaction).
- **One validation interface.** Relay, transfer and import all end in the same V2 block validation.

## 4. Relay: when nearly every transaction is already known

Snowstorm's design premise (snowstorm.md §2) is that miners mine a frozen epoch overlay `L_k`, and that the unfrozen tail is under 1% of a block. Relay tiers, cheapest first:

| Stage | What travels | Bytes for a 12M-tx block | Round trips | Status |
|---|---|---|---|---|
| 1. `sealedheader` matches a local overlay | header + coinbase | about 300 B | 0 | in code |
| 1.5 Snowstorm miniblock delta | one 913 B frame, up to 44 differences | about 1 KB | 1 | Snowstorm contract |
| 2. **`blkdelta`** against a named base | removed TxIDs, added (TxID, TxHash), bodies of added transactions the receiver lacks | about 64 B per difference, plus missing bodies | 0.5 to 1 | proposed, after launch |
| 3. **Tree diff**: skeleton, then only differing slots | skeleton (about 41 B per slot), differing slots' leaf lists or bodies | depends on the number of differences D: for D = 1,000, a few MB | 2 to 4 | proposed, uses the transfer messages |
| 4. Full piece transfer | every slot | the whole block | pipelined | proposed, launch-critical |
| (`cmpctblock`) | 6 B per transaction | 72 MB | 1 to 1.5 | in code; only while it fits a message |

### 4.1 `blkdelta`

The announcer knows which base its block came from: the miner built it, and a relaying node reconstructed it. It states:

```text
blkdelta = BlockID:h32 || base_root:h32 || Prefix || PathProof
           || CS(nr) || TxID[nr]                 # removed from the base, ascending
           || CS(na) || (TxID || TxHash)[na]     # added, ascending by TxID
```

`base_root` is the `Subtree A` root of a set every Snowstorm node can name: a frozen overlay `L_k` (or its predecessor). A receiver that holds a tree with that root applies the delta restricted to `Prefix`, rebuilds the slot hash, and checks it with `PathProof` against `header.tx_root` (section 5.3). Missing added bodies come by TxHash through the existing body fetch (`getshorttx`, or `getdata(MSG_TX)`). A delta is cut by prefix like everything else, so a large delta is several messages, each verifiable alone. For a small delta the prefix is the root and the proof is just the coinbase leaf.

Why it fits: this is Graphene's and Xthin's idea with the base agreed in advance. Graphene needs a Bloom filter and an IBLT because sender and receiver do not know each other's mempools; Snowstorm already makes them agree on `L_k`, so the delta can be stated exactly. It has no decoding cliff and no false positives. A bogus delta fails the root check and is the sender's provable fault, provided the receiver really holds the named base.

It is post-launch because Stage 4 already guarantees delivery; `blkdelta` only cuts latency for blocks that miss Stages 1 and 1.5. It needs a negotiation flag once V2 is released.

### 4.2 Tree diff

When the receiver has no tree with the stated base, or no `blkdelta` arrives, it compares trees directly. The receiver's best candidate (the overlay nearest the block) is a `txmerklix` tree, which can give its slot hashes at any depth cheaply. Steps:

1. Ask the announcer for the skeleton at depth `k` (section 5.4).
2. Slots whose hash equals the local slot hash are complete: the receiver holds exactly those transactions, because the hash commits to every (TxID, TxHash) in the slot.
3. For a differing slot: if its hinted count is small, fetch it whole (`getblkrange`), taking bodies from the mempool where the TxHash matches. Otherwise ask for the skeleton under it and repeat.

With 16-way descent this is the "Merklix prefix walk" Snowstorm already falls back to (about 5 round trips and about 120 B per difference, snowstorm.md §1). It is deterministic and uses only the transfer messages, so it costs nothing extra to implement.

### 4.3 `cmpctblock`

Keep it for blocks whose compact form fits the requester's message budget; it is existing, tested code. Above that, a node answers `getdata(MSG_CMPCT_BLOCK)` with `notfound`, and the requester goes to Stage 3 or 4. Retiring it is an owner decision (section 11).

### 4.4 When a node may relay

| Action | Allowed after |
|---|---|
| Forward `sealedheader` to high-bandwidth peers | header PoW and context checks, as today |
| Forward `blkdelta` | the reconstructed slot hashes match `tx_root` (the body is authenticated, not yet validated) |
| Serve verified pieces to peers that ask | that piece has verified against `tx_root` |
| Announce with `inv` / `headers` to other peers; count the block as served history; Avalanche-poll it | the block is connected (fully validated) |

A peer that forwarded or served authenticated data of a block that later fails validation is **not** penalized; the PoW spent on the header bounds the abuse. Only a piece that fails its proof is the peer's fault. This is BIP152's rule for high-bandwidth compact blocks, applied to pieces.

## 5. Full transfer

### 5.1 Tree geometry

P02 defines, over the block's ordinary transactions:

```text
TxLeaf(id, hash) = H_txroot(00 || id || hash)
TxNode(d, l, r)  = H_txroot(01 || u16(d) || l || r)
Empty            = H_txroot(02)
tx_smt(E, d) = Empty if |E| = 0; TxLeaf if |E| = 1 (any depth); else TxNode(d, tx_smt(E0, d+1), tx_smt(E1, d+1))
TxRoot = H_txroot(03 || CoinbaseLeaf || tx_smt(all ordinary, 0))
```

A **prefix** `P` at depth `k` (0..256) fixes TxID bits `0..k-1` (low bit first within each byte). The **slot** `S(P)` is the set of the block's ordinary transactions whose TxID has that prefix. Its value is `(tag, h)` with `tag = min(|S(P)|, 2)` and `h = tx_smt(S(P), k)`.

### 5.2 The fold, and why the tag matters

To fold two children at depth `d` into their parent:

```text
fold(d, a, b):
  if a.tag = 0 and b.tag = 0:          (0, Empty)
  if {a.tag, b.tag} = {0, 1}:          (1, the non-empty side's h)     # single leaf collapses upward
  otherwise:                            (2, TxNode(d, a.h, b.h))        # an empty side contributes Empty
```

This reproduces `tx_smt` exactly. Unlike the UTXO tree's fold in fast sync (where tags 1 and 2 are unauthenticated hints, `fast_sync.h:29-33`), here **tags 1 and 2 are authenticated**: a single leaf next to an empty sibling collapses, two or more entries do not, and the leaf/node domain bytes (00/01) differ. A wrong tag gives a different root.

### 5.3 Path proof

```text
Prefix    = depth:u16 || bits[ceil(depth/8)]          # bits at and above depth are zero
Node      = tag:u8 || h:h32 if tag != 0
PathProof = CoinbaseLeaf:h32 || Node[depth]           # sibling at depth-1 first, down to depth 0
```

Verify a slot value `v` for `P`: for `d = depth-1` down to `0`, take the sibling, put `v` left if `bit(P, d) = 0` and right otherwise, `v = fold(d, left, right)`. Then require `H_txroot(03 || CoinbaseLeaf || v.h) == header.tx_root`. Size: 32 + 33·k bytes at most, about 430 B at depth 12, 0.06% of a 732 KB piece.

A prefix under a collapsed single leaf, or in an empty region, needs no special case: its slot is that one transaction or empty, the siblings below the collapse point are empty, and the fold passes the leaf upward.

### 5.4 Skeleton: `getblkskel` / `blkskel`

```text
getblkskel = BlockID:h32 || Prefix || rel:u8
blkskel    = BlockID:h32 || Prefix || rel:u8 || PathProof_or_Coinbase
             || Entry[2^rel]                         # child slots of P at depth+rel, index bit j = key bit depth+j
Entry      = tag:u8 || [h:h32 || count:CS || bytes:CS if tag != 0]
```

For `Prefix` at depth 0, `PathProof_or_Coinbase` is `Bytes(CoinbaseTx)` instead of a hash, so one request at the root gives the receiver the coinbase and the top of the tree. The receiver folds the `2^rel` entries up to `P`, then checks `P` with the proof. The hashes and tags are authenticated. `count` and `bytes` are **hints**: they are checked when that slot's data arrives, and a mismatch is the responder's fault. At the root, the byte hints plus the envelope must equal `header.size`; an honest server always passes.

Sizes: depth 12 is 4,096 entries, about 168 KB; depth 16 is about 2.7 MB. A requester wanting more slots asks for skeletons under sub-prefixes, so skeleton messages stay as small as the requester wants. The requester chooses `rel`; a server may answer `notfound` for any `rel` it will not compute and should keep the top levels of each recent block's tree (for depth 16, about 2.7 MB per block) to answer cheaply.

### 5.5 Pieces: `getblkrange` / `blkrange`

```text
getblkrange = BlockID:h32 || Prefix || max_bytes:u64
blkrange    = BlockID:h32 || Prefix || status:u8 || body
  status 0 DATA:        PathProof || CS(count) || Bytes(Tx)[count]     # every TxID has the prefix; ascending TxID
  status 1 UNAVAILABLE: (empty)                                          # not held now; try elsewhere or later
  status 2 TOO_LARGE:   count:CS || bytes:u64                            # slot exceeds max_bytes: split it, or raise the budget if count = 1
```

The receiver checks, before storing anything: every TxID has the prefix, TxIDs are strictly ascending, the frames parse with exact consumption, `tag`/`tx_smt` of the set folds through `PathProof` to `tx_root`, and the running total of verified bytes stays within `header.size` minus the envelope. Any failure except the size check is the sender's fault (misbehaviour, disconnect from block download). An overshoot of `header.size` by authenticated data proves the block invalid, since the committed set determines the size.

The response to a DATA request must not exceed `max_bytes`, except that it never splits a transaction: a slot holding one transaction larger than `max_bytes` is answered TOO_LARGE with its size, and the requester re-asks with a budget that covers it when it can allocate one (section 6.3).

There are no request ids and no cancel message. `(BlockID, Prefix)` names a request, and a peer has at most one outstanding request per name. A response to a request that the requester already completed elsewhere (endgame, section 5.8) is discarded without penalty.

### 5.6 Choosing depth

The requester picks a target piece size `T` (section 6) and the depth `k = ceil(log2(body_bytes / T))`, clamped at 0, where `body_bytes = header.size − 138`. Worked examples with `T` = 1 MiB:

| Block | k | Slots | Mean slot |
|---|---|---|---|
| 2 MB | 1 | 2 | 1 MB |
| 3.0 GB design (12M tx) | 12 | 4,096 | 732 KB, about 2,930 tx |
| 8.3 GB worst bytes (about 1M tx of 8 KiB) | 13 | 8,192 | 1.0 MB, about 124 tx |

Honest TxIDs are uniform, so slots at one depth differ by sampling noise only. A ground TxID set can overfill a slot (about 2^k hash attempts per transaction to land k bits deep); the skeleton's byte hint shows it and the requester asks for deeper prefixes under that slot, down to single transactions if need be. No depth limit is needed below 256.

A depth-0 request is the whole block in one message. For small blocks, the common case at launch, the transfer is one request, much like `getdata(MSG_BLOCK)` today.

### 5.7 Body order and storage

Consensus requires the serialized body in ascending byte order of TxID (CTOR, C07). Because the tree routes bits low bit first, a slot at a depth that is a multiple of 8 is a contiguous run of that order, but a slot at depth 12, say, is 16 strided runs. P02's sentence "Subtree A is naturally ordered by ascending TxID (matching CTOR)" holds only at byte-aligned depths.

The design does not depend on contiguity. Nothing hashes the raw body: the size check is order-free, and BlockID covers the header. A receiver stores pieces as they arrive and produces canonical bytes only when someone needs them.

**Option (owner decision D1): make the body order the tree order.** Sorting ordinary transactions by the tree's key order (each TxID byte read low bit first) instead of `memcmp` order changes one consensus rule and no commitment, and is free before genesis. Then every slot at every depth is one contiguous byte range of the body: serving a piece is one `pread`, reassembly is concatenation, and the stored block is the canonical block. The cost is regenerating vectors that fix body order and changing the block assembler's and the reference model's sort. Two-phase validation (outputs before inputs, C12) already makes in-block order irrelevant to validity. Recommended.

Storage at launch:

- Partial blocks live in a spool, `blocks/partial/<BlockID>/`: one file of verified pieces in arrival order, plus an index of `(Prefix, offset, length, count)`. The spool's growth is checked against `header.size`, and free disk for the remainder is checked before each new piece is requested. Short of disk is a capacity refusal, reported as such, never an invalid block.
- On completion the body is written to block storage as one record, either in canonical order (a sequential rewrite, a few seconds per GB) or, with D1, by concatenation. Block storage needs u64 sizes and positions, and a block above the file-size target gets its own file. This replaces the 128 MiB assert (F5).
- Each stored block keeps a slot index at byte-aligned depths 8 and 16 (with D1, any depth is one range lookup), so serving a piece reads one or a few ranges.
- On restart, the spool's index is re-verified against the header (each piece's proof is cheap to recheck) and the download resumes. A partial spool for a header that left the candidate set is deleted.

### 5.8 Fetching from many peers

The fetcher keeps per block: the slot plan (from the skeleton), the state of each slot (wanted, in flight to which peer and since when, verified), and per peer: measured throughput `r_p`, round-trip time `RTT_p`, bytes in flight.

- **Sources.** Any peer that announced the block (`sealedheader`, `headers`, `inv`, `blkdelta`) is a candidate. UNAVAILABLE costs one small round trip and moves the slot elsewhere.
- **Assignment.** Hand out slots to peers in proportion to `r_p`, keeping each peer's window full (section 6.1). Prefer peers that have served this block.
- **Deadline.** A request is late after `RTT_p + 3 · bytes_hint / r_p + slack`. A late slot is also asked of another peer; repeated lateness drops the peer from this block's sources and feeds the existing stall logic.
- **Endgame.** When the remaining wanted slots are fewer than twice the number of active sources, ask each remaining slot of two peers (BitTorrent's endgame). The wasted bytes are bounded by the endgame size.
- **IBD.** Headers-first stays. The look-ahead window becomes **bytes**, not 1,024 blocks: blocks fetched but not yet connected may use up to the spool budget. Several small blocks can be in flight to one peer, and one large block can be spread over many.

## 6. Flow control and memory bounds

### 6.1 Per peer

A peer's in-flight window is its bandwidth-delay product with a factor of two, the standard way to keep a link full:

```text
W_p = max(T, 2 · r_p · RTT_p)        # bytes requested from p and not yet received
```

`r_p` and `RTT_p` are measured (ping/pong, completed requests). A new peer starts at one piece and grows as a TCP window does. Example: 1 Gbit/s at 100 ms gives `W_p` ≈ 25 MB, about 24 pieces of 1 MiB.

### 6.2 Per node

`M_in`, the node-wide in-flight budget, is the sum over all block downloads. It is a local resource setting with a default derived from physical memory (proposal: 1/16 of RAM). When the sum of `W_p` would exceed it, windows shrink proportionally. `M_in` limits speed only: any `M_in` of at least one piece plus the largest transaction frame (6.3) still completes every block.

The disk spool needs free space for `header.size` per block in progress, which the node checks as it goes.

### 6.3 Per message

- **Unsolicited messages** (announcements, `sealedheader`, `blkdelta`'s first part, pings) keep a small fixed bound, 2 MiB as today. These are all small by design, and a too-large announcement is cut by prefix.
- **Solicited responses** may be as large as the request's stated `max_bytes`. The net layer knows what it asked for, so the deserializer checks the incoming length against the outstanding requests from that peer (F4's progressive allocation stays).
- **The floor.** One transaction cannot be split by `blkrange`. A node must therefore be able to accept one solicited response of `MaxTxFrame` bytes, the largest transaction the structural rules allow plus its frame and proof. Under the development profile's VM bounds (`MAX_ARGUMENTS` 64 × `MAX_ELEMENT_BYTES` 8,192 per input, 256 inputs, X25), that is about 136 MB. That is large but finite, and it is derived from the structural rules, not picked. It is allocated progressively and only when actually requested, so a node holds at most a few such buffers.
- **Removing the floor (post-launch).** `TxHash` commits to `FullInputsRoot`, an indexed Merkle root over each input's full bytes, and to `OutputsRoot`. A transaction can therefore travel as its 112-byte identity preimage plus one input or output at a time, each with an indexed Merkle path. The atomic unit becomes one input, about 530 KB under the same bounds. This is `gettxpart`/`txpart`, which also fixes `tx` relay for transactions above 2 MiB (F1).

Is the floor a cap? No. It is a buffer size that every valid transaction fits by construction. If X25's final values move it, it moves with them.

## 7. DoS resistance

| Attack | Bound |
|---|---|
| A header claiming a huge `size` with no real body | No piece is requested before the header passes PoW, context checks and the existing anti-DoS work threshold. Nothing is allocated in proportion to `header.size`; the spool grows only by verified pieces. A PoW-valid header costs the attacker a block reward. |
| A real but invalid block with a valid PoW header | At most `header.size` bytes are fetched, and less if an invalid transaction or an overshoot appears early; the header is then marked invalid and downloads stop. Peers that served authenticated pieces are not penalized. |
| Garbage pieces | The proof fails; the sender is at fault (misbehaviour, dropped as a source). The cost is one piece. |
| False skeleton hints | Scheduling only. The hint is checked when the slot arrives; a mismatch is the responder's fault. |
| Slow peers (slowloris) | Per-request deadlines from measured rate; reassignment; endgame. |
| Request floods (amplification) | Serving is requester-paid: one request, one bounded response. A serve budget per peer (token bucket sharing the upload capacity fairly among requesters), as Snowstorm's serve allowance does for bodies. Serve only blocks on the active chain or recent PoW-valid candidates; keep upstream's limits for old blocks. Skeletons come from the cached tree top. |
| Many competing PoW-valid headers at one height | Fetch bodies only for the most-work candidates, as upstream; delete spools of headers that leave the candidate set. |
| TxID grinding to unbalance slots | Split by deeper prefix. The grinder pays about 2^k hashes per transaction. |
| Compression bombs on WebSocket, QUIC and WebTransport | The existing decompressed-size checks, now against the solicited budget instead of the block size. |
| Unsolicited large messages (F3 today) | Eliminated: only solicited responses can be large, up to what was asked. |

## 8. Message framing

- **Keep the u32 length.** It now bounds one message, and every message is bounded by its requester's budget or the 2 MiB control bound, so 4 GiB is far away. Block-level sizes are u64 (`header.size`, `bytes` hints, `max_bytes`). Nothing anywhere encodes a block's length in 32 bits.
- **Remove the block coupling.** `IsBlockLike` and `GetBlockPayloadLimit` go. No message's limit derives from `excessiveblocksize`, the adaptive size or any block property. `block` stays only for blocks whose serialization fits the requester's budget; otherwise `notfound` and the piece path.
- **WebSocket** (`p2p-v2`, one P2P message per WebSocket message): `read_message_max` becomes the node's largest acceptable solicited response, not the block limit. Beast grows its buffer as bytes arrive. A future refinement checks the inner length against outstanding requests before reading the body.
- **QUIC and WebTransport:** the piece messages belong to the existing BLOCK stream class (tag 5). Per-stream flow-control windows follow `W_p`. Several BLOCK streams per connection would avoid head-of-line blocking between pieces; that is a measured optimization, not a requirement.
- **New p2p-v2 ids** are appended to `g_p2p_v2_message_types` (append-only). V2 is unreleased, so the four transfer messages are mandatory with no feature flag, per the no-compat rule for unreleased tiers. `blkdelta` and `txpart`, if they land after launch, need a negotiated flag in `sendinvshort`.

## 9. Interaction with validation

### 9.1 At launch: assemble, then validate

On completion the verified pieces are assembled into the block and handed to the existing V2 validation, exactly as an imported block. This is correct and needs no validation change. Its cost is memory: the block plus per-transaction object overhead, which grows with block size. Two to three times the block's bytes is a reasonable guess to measure, so about 6–9 GB for a design block and about 17–25 GB for the worst bytes block. That is a validator hardware requirement in the sense of N06a, not a protocol cap, but it should be measured and published, and it is the main reason to do 9.2 soon.

### 9.2 After launch: streaming validation

Work per piece as it arrives, in parallel across pieces:

1. Parse, compute TxID and TxHash, verify the proof (already required).
2. Context-free checks and cost `L(tx)`; keep running totals of bytes, count and cost.
3. For a transaction whose TxHash is in a validated overlay built on the same parent, reuse the validation result as C20 allows (same leaf, arguments, resolved coins and rule set). This is most transactions when Snowstorm works.
4. Resolve inputs against the parent state. Found: check signatures and scripts now. Already spent by an earlier piece: the block is invalid. Not found: **defer**. Because the block applies all outputs before all inputs (C12), the coin may be created by a piece that has not arrived yet.
5. Insert the piece's outputs into a block-local output map, sharded by outpoint key.

At completion: resolve the deferred inputs against the block-local outputs (missing now means invalid), run the deferred checks (C12a), the coinbase bound, total cost and the burn floor, the UTXO tree update (sharded, as `SmtBatchUpdateParallel` already does), `MonetaryState` and `state_root`. Commit atomically. Memory becomes the in-flight pieces plus the block-local outputs and spent set, which are proportional to the block's outputs, not its bytes; a witness-heavy worst block has few outputs per byte.

A piece may reject the block early only for failures that no later piece can change: a context-free failure, a signature failing on a resolved coin, a double spend, an overshoot of size or cost. "Coin not found" never rejects early.

### 9.3 Relay and validation

See 4.4. In short: authenticated data may be served at once; a block is announced as valid only after it connects; nobody is penalized for passing on authenticated data of a block that later fails.

## 10. Prior art

These summaries are from memory and were not rechecked for this note; figures are approximate.

- **Bitcoin compact blocks (BIP152, 2016).** Six-byte SipHash short IDs keyed per block, a prefilled coinbase, `getblocktxn` for misses. High-bandwidth mode sends the compact block after checking only the header, which is where the "relay before validation, don't penalize" rule comes from. Lotusd's `cmpctblock` is this, over TxHash. Its cost is linear in the transaction count, so it does not reach multi-GB blocks.
- **Xthin (Bitcoin Unlimited, 2016).** The receiver sends a Bloom filter of its mempool with its request, so the sender can include the bodies it lacks and save a round trip; 8-byte short hashes.
- **Graphene (Ozisik et al., SIGCOMM 2019).** A Bloom filter plus an IBLT, a fraction of compact-block size; relies on canonical transaction order so no order needs sending. Like any fixed-capacity sketch, it fails when the difference is larger than expected. `blkdelta` keeps the small size without the cliff by naming an agreed base, which Snowstorm provides.
- **Xthinner (Toomim, 2019).** About 12–16 bits per transaction by encoding sorted TxID prefixes; again depends on canonical order.
- **Gigablock Testnet (Bitcoin Unlimited, nChain and UBC, 2017–2018).** Produced blocks around 1 GB. The first bottleneck reported was mempool admission (single-threaded transaction acceptance), not block propagation, once Xthin relay was in use. The lesson for Lotus: transaction relay and admission at 100k tx/s (Snowstorm's job) matter more than block bytes. Block transfer must still exist for cold nodes.
- **Solana Turbine.** The leader splits block data into packet-sized shreds, erasure-codes them in batches and sends them down a stake-weighted tree with large fanout. "Merkle shreds" carry a Merkle path to a root the leader signs, so each shred verifies alone and is forwarded before the block completes. The same two ideas are here: per-piece verification against a commitment, and forwarding before completion. Erasure coding is not proposed; it pays when packets are lost on a fixed tree, while TCP, QUIC and multiple sources already handle loss here.
- **Ethereum.** EIP-4844 blob sidecars (128 KiB each) gossip separately from the block, each with a Merkle inclusion proof of its commitment into the block body, so each verifies alone and arrives in parallel. PeerDAS (EIP-7594) adds erasure-coded columns so nodes can sample. Also **snap sync (snap/1)**: state is fetched in key ranges with boundary Merkle proofs against the state root, and each request states a soft byte limit for its response. That is very close to `getblkrange` with `max_bytes`.
- **BitTorrent.** Pieces verified by hash, endgame mode, rarest-first. BitTorrent v2 (BEP 52) uses per-file Merkle trees and lets a peer request proof layers for a range, as `getblkskel` does.
- **Erlay and minisketch (Naumenko et al., CCS 2019).** PinSketch set reconciliation for transaction relay. Lotusd has no minisketch, but its Merklix bucket power sums and Snowstorm's BCH cells are the same family. They serve transaction relay and Stage 1.5; block transfer does not need a sketch.
- **In-tree: fast sync shards (`utxoroots`/`utxoshard`).** The same prefix cut, with boundary siblings and cardinality tags, applied to the UTXO tree. The piece code should share its prefix and fold helpers.

## 11. Owner decisions

1. **D1. Body order equals tree order** (section 5.7). Recommended: it costs one rule and some vector regeneration before genesis, and makes serving and storage simpler permanently. If declined, the design still works with an offset index.
2. **D2. `cmpctblock`.** Keep it for small blocks at launch (recommended, as it is working code), or retire it in V2 in favour of `sealedheader`, `blkdelta` and pieces. Retiring it before `blkdelta` exists would make Stage 3 (tree diff) the first fallback.
3. **D3. Local budget defaults.** `M_in` (proposal: 1/16 of RAM) and the spool's disk allowance. These limit concurrency only.
4. **D4. Launch scope.** Section 13's launch-critical set, or less. Launching without piece transfer leaves the u32 field and buffer sizes as a real block cap (4 GiB at most, the configured block limit in practice) and the 128 MiB crash in place, contrary to the no-caps principle. If time runs out, the minimum is: fix the storage assert and u32 positions, decouple message limits from the block limit, and remove X1.
5. **D5. Transaction segmentation timing.** Launch with the derived `MaxTxFrame` floor (recommended), or add `txpart` before launch.

## 12. Draft normative text for `peering.md` (proposal only)

*To replace section 6 (N05) and amend sections 3, 5 and 8. Not applied.*

> ### 6. Block transfer by transaction-tree slot (N05)
>
> No message carries a complete block except `block`, which a node sends only when the block's serialization does not exceed the requester's stated budget. A node MUST be able to obtain every block that is valid under the consensus rules, of any size, through the messages in this section.
>
> **Slots.** A prefix is `depth:u16 || bits[ceil(depth/8)]` with `depth` in 0..256 and all bits at positions `depth` and above zero; a non-canonical prefix rejects the message. The slot of a prefix is the set of the block's non-coinbase transactions whose TxID has those bits, under P02's bit order. A slot's value is `(tag, h)`, where `tag` is 0 for an empty slot, 1 for one transaction and 2 for more, and `h` is P02's `tx_smt` of the slot at that depth. Values fold as: two empty children give `(0, EmptyTxRoot)`; one empty and one single child give the single child's value; otherwise `(2, TxNode(d, l, r))`, an empty child contributing `EmptyTxRoot`.
>
> **Path proof.** `CoinbaseLeaf:h32` followed by one `tag:u8 || h:h32 if tag != 0` per depth from `depth-1` down to 0. A slot value is proved when folding it with the siblings and hashing `03 || CoinbaseLeaf || result` gives the header's `tx_root`.
>
> **Messages.** `getblkskel(BlockID, Prefix, rel:u8)` asks for the values of the `2^rel` slots under a prefix. `blkskel` answers with those values, each nonempty one followed by `count:CS || bytes:CS` hints, and with the prefix's path proof, or with `Bytes(CoinbaseTx)` when the prefix is the root. `getblkrange(BlockID, Prefix, max_bytes:u64)` asks for one slot. `blkrange` answers with status 0 and the path proof, `CS(count)` and the slot's framed transactions in ascending TxID order; with status 1 when the responder does not hold the slot now; or with status 2, `count:CS` and `bytes:u64`, when the slot's framed size exceeds `max_bytes`. A responder MUST NOT exceed `max_bytes` and MUST NOT split a transaction. Unknown status values reject.
>
> **Verification.** A receiver MUST verify a `blkskel` or `blkrange` against the header before storing, using or serving any of it. It MUST check that every transaction has the prefix, that TxIDs strictly ascend, that frames parse with exact consumption, and that the slot value folds to `tx_root`. A failure is the sender's fault and MUST NOT be recorded against the block. Hints are checked when the slot arrives; a wrong hint is the sender's fault. If authenticated slots' bytes plus the block envelope exceed the header's `size`, or differ from it once every slot is held, the block is invalid.
>
> **Requests and resources.** A node MUST NOT request slots of a block before its header has passed proof-of-work, context and anti-DoS work checks. It keeps at most one outstanding request per peer, block and prefix. It MUST NOT allocate memory or disk in proportion to a header's claimed size before receiving authenticated data. A node MUST accept a solicited response up to the `max_bytes` it stated and MUST be able to state, for a single-transaction slot, a `max_bytes` covering the largest transaction the structural rules allow. Unsolicited messages keep the fixed control-message bound. Local budgets for in-flight bytes and disk limit concurrency only; refusing for want of local resources is reported as a capacity refusal, never as invalidity.
>
> **Relay.** A node MAY serve authenticated slots of a block it has not yet validated. It MUST NOT announce a block with `inv` or `headers`, or count it as served history, before validating it. A node MUST NOT penalize a peer for serving authenticated data of a block that later fails validation.
>
> The u32 message length bounds one message. It does not bound a block, and no message limit depends on block size or on any node-local block-size setting.

Amendments:

- Section 3: delete "`receive_limit` must be in 1..16 MiB inclusive" and the 16 MiB ceiling. Replace with "Unsolicited messages are bounded by 2 MiB; solicited responses by the requester's stated budget (section 6)." (The `v2hello` text itself is pending the launch-plan item to document the code's actual p2p-v2 handshake.)
- Section 5.2: "If compact encoding itself would exceed the requester's budget, answer `notfound(MSG_CMPCT_BLOCK)`; the requester fetches the block by slot (section 6), first comparing the block's skeleton against its candidate tree and fetching only the slots that differ."
- Section 8 (QUIC): replace "larger-object streaming remains N05 follow-up" with "slot messages travel on bulk streams under the same budgets".

## 13. Implementation plan for lotusd

### 13.1 Launch-critical

| # | Work | Files (new ones marked new) | Size | Days |
|---|---|---|---|---|
| L1 | Block storage above 128 MiB: u64 sizes and positions, a dedicated file for large blocks, no assert; the same for undo records and `ReadBlock` | `node/blockstorage.{h,cpp}`, `flatfile.h` | about 300 LOC | 2–3 |
| L2 | Remove the block coupling from transport: drop `IsBlockLike`/`GetBlockPayloadLimit`; solicited-budget check in both deserializers; WebSocket and QUIC read limits from the largest solicited budget; remove the header size check against `excessiveblocksize` (X1) | `protocol.{h,cpp}`, `net.{h,cpp}`, `net_websocket_bridge.h`, `net_websocket_codec.cpp`, `net_quic/quic_peer_sock.cpp`, `validation.cpp:9102` | about 250 LOC | 2 |
| L3 | Slot library: prefix, fold, path proof, skeleton build and verify, slot verify; shared prefix helpers with fast sync | `lotus_v2/tx_slots.{h,cpp}` (new), `lotus_v2/tx_merklix.{h,cpp}` (slot values at a depth), `lotus_v2/fast_sync.cpp` | about 700 LOC + 500 test | 3–4 |
| L4 | Reference model and vectors: the same in Python, vectors shared with C++ | `tools/lotus-v2-reference/lotus_v2_reference/tx_slots.py` (new), `tests/test_tx_slots.py` (new), `src/lotus_v2/testdata/` | about 300 LOC | 1–2 |
| L5 | Wire: four messages, p2p-v2 ids, codecs, fuzz targets | `protocol.{h,cpp}`, `lotus_v2/tx_slots_wire.{h,cpp}` (new), `test/fuzz/v2_block_slots.cpp` (new) | about 400 LOC | 2 |
| L6 | Fetcher: per-block slot plan, per-peer windows, deadlines, endgame, byte-based IBD window; serving with per-peer budget | `node/block_slot_fetcher.{h,cpp}` (new), `net_processing.cpp` (handlers, `FindNextBlocksToDownload`, the `sealedheader` miss path, serving) | about 1,500 LOC | 6–8 |
| L7 | Spool: partial-block store, restart recovery, cleanup; reassembly into the V2 validation entry | `node/block_spool.{h,cpp}` (new), `validation.cpp` | about 500 LOC | 3 |
| L8 | Tests, review fixes, bench | below | | 4–5 |
| | **Total** | | about 4,000 LOC + tests | **23–29** (19–24 before L8) |

Two lanes can run in parallel: L1+L2+L7 (storage and transport) and L3+L4+L5 (slot library and wire), joining at L6. Per the project's commit rules each item is several commits that compile and work alone, every new test is shown failing first, and the work gets independent review. If D1 is accepted, its consensus change (sort order, block assembler, reference, vectors) is about 1–2 more days in the V2 restack and should go first.

### 13.2 After launch

| # | Work | Days |
|---|---|---|
| P1 | Streaming validation (section 9.2): piece-wise checks, deferred inputs, sharded block-local outputs | 8–12 |
| P2 | `blkdelta` and its negotiation flag; relaying the delta onward | 3–4 |
| P3 | `gettxpart`/`txpart`: transaction segmentation by input; also for `tx` relay above 2 MiB | 3–4 |
| P4 | Availability bitmaps (`blkhave`) for cut-through swarms; several BLOCK streams on QUIC | 2–3 |
| P5 | Decide `cmpctblock` (D2) from measurements | — |

### 13.3 Tests

Unit (C++ and Python against the same vectors):

- Fold and proof: empty, single and multi slots; prefixes under a collapsed leaf and in empty regions; depths 0, 1, 7, 8, 12, 16, 255 and 256; every tag change (0↔1, 1↔2) rejected; siblings swapped or truncated; non-canonical prefix bits; trailing bytes.
- Slot content: a transaction outside the prefix; descending or duplicate TxIDs; a missing or extra transaction; exact-consumption failures.
- Skeleton: its fold equals `tx_smt` for random sets; hint mismatch detection; root byte hints equal `header.size`.
- Grinding: 64 TxIDs sharing 40 bits split down to single slots.
- Size accounting: overshoot detected on the first piece that crosses `header.size`.
- Storage: write and read a 5 GiB block record through the new positions (sparse file); the old assert is gone.

Fuzz: `blkskel`, `blkrange`, path proofs; the fetcher state machine against random peer behaviour (silent, slow, lying hints, garbage, duplicates, late answers).

Functional (all new; regtest; dynamic loopback ports):

- `p2p_v2_block_slots.py`: two nodes; a 20 MB block fetched with a 64 KiB budget, so it goes by slots; restart halfway and resume from the spool; UNAVAILABLE and TOO_LARGE paths; a single 3 MB transaction (above the 2 MiB control bound).
- `p2p_v2_block_slots_multipeer.py`: one receiver, five servers: one silent, one slow, one sending a bad proof (disconnected), one with wrong hints. The block completes; no honest server is penalized; per-peer shares follow throughput.
- `p2p_v2_block_slots_adversarial.py`: a PoW-valid header with a false `size` (download stops at the overshoot); an invalid transaction in one slot (block invalid, servers not penalized); a ground-TxID hot slot.
- `p2p_v2_sealedheader_miss.py`: the miner includes transactions outside the frozen overlay, so the `sealedheader` misses; receivers recover by tree diff and fetch only the differing slots (assert bytes received ≪ block size).
- `feature_v2_block_over_u32.py` (extended, memory-guarded): a block above 4 GiB, about 4.5 GiB of 8 KiB witness transactions (about 590,000 transactions; cheap to sign), mined and transferred between two nodes. Needs about 15 GB of disk. Under 9.1 the receiver needs roughly 10–14 GB of RAM to validate; record peak RSS.

The 38-node harness (the Snowstorm shared mesh used for voting tests):

- `p2p_v2_large_block_mesh.py`, **512 MiB** bytes-heavy block, about 19 GB of disk across 38 nodes, within the "30 GB free, one run at a time" rule. The block's transactions are pre-relayed, then the block is mined (a) on the frozen overlay (expect Stage 1 everywhere) and (b) with 5% of its transactions outside it (expect tree diff and slot fetch), and (c) delivered to a cold node joining late (full multi-peer transfer while other nodes serve cut-through). Record, per node, time to connect, bytes received, peak RSS and spool peak.
- **A multi-GB block over 38 nodes does not fit the current machine.** A 3 GB block needs about 114 GB of disk for the bodies alone, and under 9.1 about 38 × 6–9 GB of RAM, against a 48 GB Mac. It needs P1 (streaming validation) and either a host with about 150 GB of free disk or several hosts. It is specified here (the same scenarios as above at 3 GB, plus a count-heavy variant of about 12M small transactions from a cached fixture) and should be scheduled when that capacity exists, with owner approval for any outside host.

Benchmarks (in-tree, with reproduction steps in each commit, per the benchmark rule):

- `src/bench/tx_slots.cpp`: slot verification and skeleton build per GB and per million transactions, at 12M × 250 B and 1M × 8 KiB; proof overhead in bytes.
- `src/bench/block_slot_fetch.cpp`: an in-process fetcher against simulated peers with set bandwidth and RTT; time to complete against the number of peers and the endgame waste.
- `contrib/bench/large-block-transfer/`: scripts and a README for the functional runs above, reporting time to connect, bytes, peak RSS, spool peak and CPU per GB.

## 14. Risks

- **Schedule.** 23–29 engineer-days on a critical path the constants audit already calls at risk. Mitigation: two lanes; the minimum in D4 if time runs out; P1–P4 after launch.
- **Inherited single-block assumptions.** ABC code assumes a block is one in-memory `CBlock` and one contiguous file record: storage, undo, pruning, `getblock` RPC, Chronik and ZMQ notifications, `PrefetchBlockCoinsLocked`. L1 covers storage; the rest must be audited for u32 sizes and whole-block copies. Chronik indexing a multi-GB block in one pass is an unmeasured cost.
- **Validation memory until P1.** Assembled validation grows with block size (section 9.1). A worst bytes block may need about 17–25 GB of RAM, which is above a small validator. This is not a protocol cap, but it can stall weak nodes.
- **The fallback cliff in relay.** Until `blkdelta` lands, a `sealedheader` miss on a large block goes to tree diff (several round trips) or to full transfer (tens of seconds per GB per Gbit/s). That raises miners' orphan risk for blocks off the frozen overlay, the incentive Snowstorm already relies on, but harsher. Measure miss rates on the 38-node mesh.
- **Bandwidth is the real ceiling.** A design block averages 25 MB/s (200 Mbit/s) of bodies, before relay overhead. A cold node at 1 Gbit/s needs about 24 s for a design block and 66 s for the worst bytes block, against a 120 s interval; catch-up headroom (N06a) is thin. This is the pricing note's byte ratio question, not a transport question, but transfer tests will be the first to show it.
- **Unverified hints and serving cost.** A server must cache tree tops per recent block; without D1, serving slots means an index lookup per piece and strided reads.
- **The development profile's `MaxTxFrame`** (about 136 MB) makes the floor large; if X25 settles there, P3 should come earlier.
- **Spec drift.** `peering.md` does not describe the code's p2p-v2 and WebSocket framing. Adding section 6 on top of an outdated section 3 invites confusion; the launch-plan fix to `peering.md` should land first or together.
- **Open implementation limits** found on the way: `kMaxSlots = 2^26` in the mempool tree, `MAX_SIZE = 32 MiB` in inherited vector decoding, and the u32 transaction count in the block body. None is a transport issue; each should be checked against a count-heavy worst block.

## 15. Open questions

1. Should `blkskel` hints be committed? A soft-fork-free alternative is to put per-slot counts in the tree (P02's text mentions "branch subtree counts" but its definition has none). Committed counts would make hints trustworthy and enable index-range requests. It would be a consensus change; this design does not need it.
2. Should the first `blkdelta` part ride with `sealedheader` as a push to high-bandwidth peers (0.5 round trip), as BIP152's high-bandwidth mode does?
3. Should Snowstorm's optional coinbase tag (a Merkle root of miniblock frames, snowstorm.md §2.3) also name the block's base overlay, so that `blkdelta`'s base is PoW-authenticated? Lying would only slow the miner's own block.
4. Does the u32 block transaction count (P04) ever bind under the fee floor? It needs about 4.3 billion transactions, so probably not, but the supply bound should be stated.
