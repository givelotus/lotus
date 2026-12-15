# Blocks, headers and proof of work

A Lotus block is a 134-byte header followed by its transactions, the coinbase first and the rest in transaction ID order. This page gives the rules a block and its header must meet: layout and size, header hashing, proof of work and difficulty, timestamps, the transaction commitment, the order in which a block is validated, and how Avalanche finality relates to proof of work. The bytes of every structure are in [Serialization formats](serialization.md#block).

## Block layout

A block is its header, a `u32` transaction count, and each transaction framed by its shortest CompactSize byte length ([block body](serialization.md#block-body)).

| Limit | Value | Reject reason |
| --- | --- | --- |
| Transactions per block (`MAX_BLOCK_TRANSACTIONS`) | 33,554,432 (2^25) | the block cannot be decoded |
| Frame length of one transaction (`MAX_TX_SIZE`) | 33,554,432 bytes | the block cannot be decoded |
| Signature checks per block | one per 141 bytes of the [block size limit](#block-size-limit), whatever the block's own size | `too-many-sigchecks` |

- Every framed transaction consumes its frame exactly.
- The header's `size` is the exact encoded block length, including header, count and framing.
- `height` equals the parent's height plus one (`bad-blk-height`).
- `prev_id` matches the selected parent; `tx_root` and `state_root` match full validation.
- Declared sizes are validated against limits before allocation.
- Header proof of work is necessary but not sufficient for block validity.

Node: `src/primitives/block.h` `BlockTransactionsFormatter`, `MAX_BLOCK_TRANSACTIONS`; `src/consensus/consensus.h:27` `MAX_TX_SIZE`.

### Transaction order

- The first transaction is the coinbase, and it is the only one.
- Ordinary transactions in a serialized block body MUST appear in strict ascending `TxID` order, comparing `TxID`s as unsigned little-endian 256-bit integers (Canonical Transaction Ordering, CTOR).
- All `TxID`s in a block are pairwise distinct ([duplicates and replay](transactions.md#duplicates-and-replay)).
- Parent and height separate coinbase identities along one chain. Identical coinbases on competing siblings are allowed if valid against their respective states; no global duplicate-coinbase ban applies.

## Block size limit

A block may declare at most

$$\text{limit} = \max(32{,}000{,}000,\ 4 \times \text{median})$$

bytes, where `median` is the median of 5,040 values: the sizes declared by the headers of the previous 5,040 blocks on the block's own chain.

| Parameter | Mainnet and testnet |
| --- | --- |
| Floor | 32,000,000 bytes |
| Multiplier | 4 |
| Window | 5,040 blocks |

### The window

- The window of the block at height $h$ always has 5,040 slots, for heights $h - 5040$ to $h - 1$ on its own chain.
- A slot for a height below 0, before the genesis block, counts as size 0. So the limit of the genesis block is 32,000,000.
- While $h \le 2520$ more than half of the slots are before the genesis block, the median is 0 and the limit is 32,000,000 however large the blocks are.
- The limit can first rise at height 2,521, where the median is the smallest of the 2,521 blocks there are. Without this, the first miner of a chain could multiply the limit by 4 with the first block, and again at heights 3, 7, 15 and so on.

### The median

- The median of the 5,040 values sorted ascending is the one at index $\lfloor (5040 - 1) / 2 \rfloor = 2519$, counting from zero: the lower of the two middle ones.
- For a window of $n$ slots it is the value at index $\lfloor (n - 1) / 2 \rfloor$: the middle one when $n$ is odd, the lower of the two middle ones when $n$ is even.
- No average is taken, so the arithmetic is exact.
- The product saturates at $2^{64} - 1$, the largest size a header can declare. There is no other ceiling.

### Where the limit applies

- The floor, the multiplier and the window are parameters of the chain. On mainnet and testnet they are not node settings: no option of a node changes what it accepts.
- Regtest alone lets a test set the floor and the window when the node starts ([network parameters](network-parameters.md)).
- The rule reads headers only, and only those before the block. A block's limit is therefore the same on every node, whatever that node's tip is, and the same after a reorganisation or a restart.
- A block must have exactly the size its header declares.
- One function gives the limit to everything that uses it: the header check, the signature-check limit, the script budget ([costs and fees](costs-and-fees.md)), block templates and what the node reports.

### How the limit moves

- The limit moves only when more than half of the window does.
- To multiply it by 4, at least 2,521 of the last 5,040 blocks must be larger than a quarter of the new limit: 2,521 blocks (3.5 days) if every block is full, about 4,950 blocks (6.9 days) if 51% are.
- From 32 MB, blocks of 3.4 GB (12,000,000 payments) need four such steps: 14 days with every block full, 27.5 days at 51%.
- Blocks that are full less than half the time never move it.
- It falls the same way: once more than half of the window is small again, the limit is 4 times the new median.
- Every transaction in a block, a miner's own included, must meet the [fee floor](costs-and-fees.md#consensus-fee-floor), and half of each fee is burned. A miner that fills its blocks pays for it, and it takes a majority of blocks to move the limit.

## Headers

The header is 134 bytes: `prev_id`, `bits`, `time`, `nonce`, `version`, `size`, `height`, `tx_root` and `state_root` ([header](serialization.md#header)).

- A `time` above 2^48 − 1 cannot be encoded; an encoder rejects it rather than truncating it.
- The timestamp's width does not determine truthful timestamps.
- The coinbase carries the height as u32 ([transactions](transactions.md)), so height cannot exceed 2^32 − 1, about 16,000 years at 120-second blocks.
- Header version and ChainID are fixed by the chain's parameters. The header version is `2`.
- `state_root` is the state after this block ([state and commitments](state.md#state-root)).

Node: `src/lotus_v2/header.h` (`HEADER_SIZE = 134`, `MAX_TIME`, `kHeaderVersion = 2`), `src/lotus_v2/header.cpp` `SerializeHeader`.

### Header hashing

The header is hashed in three recursive groups: `BodyHash` over the ChainID and the body fields, `WorkHash` over the work fields and `BodyHash`, and `BlockID` over `prev_id` and `WorkHash` ([header hashes](serialization.md#header-hashes)).

- Each layer is the tagged application hash `BLAKE3(ASCII(tag) || 0x00 || payload)` ([tagged-hash labels](serialization.md#tagged-hash-labels)). Raw, double, keyed or derive-key BLAKE3 is not used.
- BLAKE3 is the single hash primitive across the protocol, the header history tree included.
- `BlockID` is both the chain identity of a block and its proof-of-work digest.
- Mining one nonce costs four BLAKE3 compressions: the 68-byte Work preimage and the 78-byte BlockID preimage take two each. The nonce sits in Work's first 64-byte block, so neither can be cached across nonces.
- A nonce change does not recompute the body, transaction or state commitments.

Node: `src/lotus_v2/header.cpp` `BodyHash`, `WorkHash`, `BlockId`; tags in `src/lotus_v2/tagged_hash.cpp`.

### Partial disclosures

Given a trusted or independently validated `BlockID`:

| Claim disclosed | Bytes, excluding framing | Reconstruction |
| --- | ---: | --- |
| Previous ID only | 64 | `prev_id` + `WorkHash` |
| Previous ID, target, time and nonce | 82 | `prev_id` + 18 work bytes + `BodyHash` |
| Body fields including transaction and state roots | 134 | The complete header |

- An isolated state-root proof is not smaller than the header.
- A coin proof also connects its map root to the full state envelope and the header's `state_root`.
- Proving a hash relationship does not prove the referenced chain's validity or work.

### Declared size

- A header's declared `size` is checked against the [block size limit](#block-size-limit) when the header is received, against the headers before it on its own chain (`bad-blk-size`). A block over the limit is refused before any of it is fetched.
- The transport receive caps are in [networking](networking.md).
- That the block has the declared size, and its roots, are verified when the body and state transition are checked.
- No unvalidated header field is trusted because its proof of work passes.

Node: `src/validation.cpp` `ContextualCheckBlockHeader` (`bad-blk-size`).

### Genesis header

- Genesis has a zero previous ID, its network's target and time, and the initial monetary state ([genesis state](state.md#genesis-state-and-monetary-indexing)).
- The genesis target is not passed through the difficulty rule.
- Nothing checks a genesis block's proof of work.
- Each network's genesis target, time, nonce and block ID are in [network parameters](network-parameters.md). Until the mainnet nonce and ID are set, the node refuses to start on mainnet.

Node: `src/kernel/chainparams.cpp:268-277` (mainnet genesis, `m_unset_launch_constants`), `:390-392` (testnet).

## Proof of work and chain work

### Target encoding

- `BlockID` is read as an unsigned little-endian 256-bit integer. Valid proof of work requires `value <= T`.
- The compact target has an unsigned exponent `e` (high byte) and a 23-bit mantissa `m` (low bits). The sign bit (`0x00800000`) must be zero.
- Decode: `T = m >> (8*(3−e))` when `e ≤ 3`, else `T = m << (8*(e−3))`.
- Reject zero, overflow beyond 256 bits and `T > POW_LIMIT`.
- Encoding must be canonical: set `e = ceil(bit_length(T)/8)`; set `m = T << 8*(3−e)` if `e ≤ 3`, else `m = T >> 8*(e−3)`; if `m` has bit 23 set, shift `m` right by eight and increment `e`; return `(e << 24) | m`. Decoding and re-encoding must reproduce `bits`.

Node: `src/lotus_v2/header.cpp` `DecodeTarget`, `MeetsTarget`; `src/lotus_v2/asert_candidate.cpp` `DecodeCompactTarget`, `EncodeCompactTarget`.

### Chain work and chain selection

- Per-block chain work is `floor(2^256 / (T + 1))`, computed without wrapping, and accumulated without wrapping.
- A node follows the valid chain with the greatest accumulated work and keeps its current tip at equal work, subject to [Avalanche parking](#parked-blocks).

## Difficulty

Every block after genesis on mainnet and testnet takes the target the ASERT rule gives. The rule is anchored at each network's genesis block. Block 1 is not a special case, and there is no minimum-difficulty exception. Regtest never retargets.

### ASERT rule

| Constant | Value |
| --- | --- |
| Target spacing τ | 120 seconds |
| Half-life H | 172,800 seconds (two days) |
| Anchor | Decoded genesis target T0 and genesis time t0 |

For every non-genesis block with validated parent `p`:

```text
drift = p.time - t0 - τ*p.height
E = trunc_toward_zero(65536*drift/H)
q = floor(E/65536)
f = E - 65536*q                         # 0..65535
factor = 65536 + floor((195766423245049*f
         + 971821376*f*f + 5127*f*f*f + 2^47)/2^48)
V = T0*factor
raw_target = floor(V * 2^(q-16))
clamped = min(POW_LIMIT, max(1, raw_target))
required_bits = CompactEncode(clamped)
```

- A block's `bits` must equal `required_bits` (`bad-diffbits`).
- Proof of work and chain work use the target decoded from those bits, since compact encoding can round the integer down.
- An on-schedule parent has zero drift, so block 1 and later on-schedule blocks keep T0.
- The polynomial coefficients are those of the inherited `src/pow/aserti32d.cpp`; the anchor is the genesis block, not the first block after it.

### Integer arithmetic

- Signed time and height drift uses at least signed 128-bit arithmetic. u64 fields are not subtracted unsigned.
- `V` needs at most 273 bits when `T0 < 2^256`.
- A nonnegative shift is compared to `POW_LIMIT` before shifting: a shift of 256 or more already saturates.
- A negative shift with magnitude at least `bit_length(V)` gives `raw_target = 0`.
- The exponent is rounded toward zero, then decomposed with floor division. These differ for negative drift.

Node: `src/pow/pow.cpp` `GetNextWorkRequired`; `src/lotus_v2/asert_candidate.cpp` `RequiredAsertCandidateBits`; `src/kernel/chainparams.cpp:209,213` (mainnet), `:333,337` (testnet), `:445,454` (regtest `fPowNoRetargeting`).

### Half-life

The two-day half-life is carried from the legacy Lotus chain. A simple simulation (`tools/asert_sim.py`) favours it over shorter values. After a hashrate shock, the gap between actual and target block time halves once per half-life: after 90% of hashrate leaves, two days takes about 6.3 days to come within twice the target. Half-lives of six hours or less oscillate violently against profit-switching miners who react with a lag of hours, and one day does so under stronger switching. The model omits reward-difficulty coupling and timestamp manipulation.

## Timestamps

The median time past of a block is the median of its own time and the times of up to ten blocks before it.

| Rule | Value | Reject reason |
| --- | --- | --- |
| A block's time is later than the median time past of its parent (the median of up to the last 11 ancestor timestamps, including the parent) | | `time-too-old` |
| A header more than `MAX_FUTURE_BLOCK_TIME` ahead of the node's clock is not accepted yet | 7,200 seconds | `time-too-new` |

- A timestamp may be earlier than its parent's. A miner who dates a block ahead of real time does not force later miners to copy that time; they can report the true time at once.
- The difficulty rule uses signed drift and accepts decreasing timestamps. A miner's own timestamp does not select its required target.
- The future-time check is not a consensus rule: it depends on the node's clock. A header refused for it is not marked permanently invalid, and is reconsidered as time advances.
- Absolute and relative lock clocks and boundaries are in [transactions](transactions.md).

Node: `src/validation.cpp` `ContextualCheckBlockHeader` (`time-too-old`, `time-too-new`); `src/chain.h:28` `MAX_FUTURE_BLOCK_TIME = 2 * 60 * 60`.

## Block transaction commitment

A block's transactions are committed by a key-prefix tree rather than by position, following [*Sharding Bitcoin Cash*](https://www.bitcoinabc.org/2018-09-06-sharding-bitcoin-cash/) (September 6, 2018). Block construction, mempool acceptance and the transaction commitment can then be partitioned across CPU cores and processes by key range. The leaf, node, empty and root preimages are in [transaction root](serialization.md#transaction-root).

Let transaction $i$ ($0 \le i < n$) have identity pair `(TxID_i, TxHash_i)` ([transaction identities](state.md#transaction-identities)), with `vtx[0]` the block's coinbase and `vtx[1 .. n - 1]` its other transactions. Key bit `d` of `TxID` is `bit(TxID, d) = (TxID[d//8] >> (d%8)) & 1`, the same 256-bit little-endian bit order as the [coin tree](state.md#coin-tree).

```text
                 [ header.tx_root ]
                    /          \
      [ CoinbaseLeaf ]        [ Subtree A ]   <-- 256-bit Merklix tree of vtx[1..n-1] keyed by TxID
                                /       \
                      [ Subtree B ]   [ Subtree C ]
                       (prefix 0...)   (prefix 1...)
```

### Subtree A

For a set of distinct non-coinbase `(TxID, TxHash)` entries at depth `d` (`0 <= d <= 256`), the single-leaf-collapsed subtree root `tx_smt(entries, d)` is:

| Entries | Root |
| --- | --- |
| None | `EmptyTxRoot` |
| One | `TxLeaf(TxID, TxHash)`, at any depth `d` (all single-child levels from `d` to `256` are collapsed) |
| Two or more (`0 <= d < 256`) | Partition by `bit(TxID, d)` into `left` (bit `0`) and `right` (bit `1`); `TxNode(d, tx_smt(left, d + 1), tx_smt(right, d + 1))` |

- A node carries no subtree counts.
- Each leaf commits to both identities of its transaction, `TxID` first, then `TxHash`. `TxHash` fixes the complete witness bytes as the leaf value at key `TxID`; `TxID` alone defines the path.
- `Subtree A` partitions strictly by the bits of `TxID`. Any $2^k$ mempool or validation shards, where shard $s \in [0, 2^k - 1]$ owns the $k$-bit `TxID` prefix $s$, can maintain their subtrees and precompute `(TxSubtreeRoot[s], fee_sum[s], cost_sum[s])` independently, with no cross-shard count synchronization.
- `Subtree A` is ordered by ascending `TxID`, matching the [transaction order](#transaction-order) of `vtx[1 .. n - 1]` in the block body.
- To build a template, the coordinator aggregates the $2^k$ shard roots into `Subtree A`, constructs `vtx[0]`, and combines `CoinbaseLeaf` with `Subtree A` in one top-level hash, without re-entering any shard.

`Subtree A` is not prefix-compressed: it keeps a `TxNode` at every depth from the root down to each leaf's deepest split, with `EmptyTxRoot` siblings where only one side is populated.

- Honest transaction IDs are uniformly random, so those runs are short: about $\log_2 n$ levels for $n$ transactions.
- A party can grind transaction IDs to share `k` leading bits with another, at about $2^k$ hash attempts per transaction. This lengthens only the paths of the transactions involved, and never beyond 256 levels.

### Top-level root

The header's `tx_root` is the block's `TxRoot`, also called `TransactionsRoot`.

| Block | `TxRoot(xs)` |
| --- | --- |
| Empty vector ($n == 0$, tool primitive only; a block with no coinbase is invalid) | `EmptyTxRoot` |
| $n \ge 1$ | `H_txroot(03 \|\| CoinbaseLeaf \|\| SubtreeA)`, with `CoinbaseLeaf = TxLeaf(TxID_0, TxHash_0)` and `SubtreeA = tx_smt(xs[1 .. n - 1], 0)` |

### Transaction membership and absence proof

A transaction proof against `TxRoot` begins with a 1-byte selector `is_coinbase:u8`.

**Coinbase proof (`is_coinbase = 1`):** `01 || TxID_0:h32 || TxHash_0:h32 || SubtreeA:h32` (97 bytes). The verifier computes `CoinbaseLeaf = TxLeaf(TxID_0, TxHash_0)` and checks `H_txroot(03 || CoinbaseLeaf || SubtreeA) == TxRoot`.

**Non-coinbase proof (`is_coinbase = 0`) for `query_txid:h32`:**

```text
00 || CoinbaseLeaf:h32 || presence:u8 || [TxID:h32 || TxHash:h32 if presence in (1, 2)] || bitmap:32bytes || siblings
```

| `presence` | Meaning |
| --- | --- |
| `0` | Empty-branch absence |
| `1` | Membership, with `TxID == query_txid` |
| `2` | Prefix-collision absence: a single leaf with `TxID != query_txid` that agrees on bits `0 .. k - 1` |

- `siblings` holds `popcount(bitmap)` 32-byte hashes, ordered from depth `k - 1` down to `0`, none equal to `EmptyTxRoot`.
- The terminal depth is `k = max_set_bit(bitmap) + 1`, or `k = 0` for an all-zero bitmap. Trailing or truncated bytes reject.
- `k` is recoverable from the bitmap: the deepest `TxNode` on the walk, at depth `k - 1`, has at least two entries below it while the walk's side holds at most one, so its sibling at depth `k - 1` is never `EmptyTxRoot` and bit `k - 1` is always set.
- Reconstruction starts from `acc = EmptyTxRoot` (`presence = 0`) or the proved leaf (`presence in (1, 2)`). For each depth `d = k - 1` down to `0`: `sib = EmptyTxRoot` if bit `d` of `bitmap` is `0`, otherwise the next hash from `siblings`; then `acc = TxNode(d, acc, sib)` when `bit(query_txid, d) == 0`, or `TxNode(d, sib, acc)` when it is `1`.
- The verifier then checks `H_txroot(03 || CoinbaseLeaf || SubtreeA) == TxRoot`.
- A `TxID` with its transaction-tree path and output-tree path shows only that an output was created in some block, not that it remains unspent at the current tip.

## Block validation

### Validation order

1. parsing;
2. parent and context, including the exact coinbase parent BlockID, the derived u32 height and overflow;
3. target and proof of work;
4. the declared size against the [block size limit](#block-size-limit), at the header;
5. complete transaction and root checks (`CoinbaseLeaf` and the `TxID`-keyed `SubtreeA` in ascending CTOR order);
6. first-and-only coinbase;
7. two-phase outputs-then-inputs ordinary transitions and deferred checks;
8. total block cost $C_{\text{block}}$ and the mandatory burn of half the fees ([costs and fees](costs-and-fees.md));
9. the native output minimum;
10. the post-state `MonetaryState` and `StateRoot` ([state root](state.md#state-root)).

- A block is committed only after all checks pass.
- The parent/height-derived coinbase identity and the dependency order avoid embedding the containing block hash in its own coin records.

### Atomicity

- All required branches, mints, conservation and contextual rules are validated before a transaction or block is committed.
- Block roots and total budgets are validated before a block is committed. Failure leaves no consensus state changes.
- Disconnect MUST restore coins and all monetary metadata exactly.
- State import MUST reproduce the same rules and root. A matching root is not evidence that unverified history was executed.

### Coinbase and root dependency order

A block's coinbase enters the coin set in the next block ([coinbase insertion](state.md#coinbase-coins-enter-the-next-block)). For a block at height $h \ge 1$, the steps are:

1. Insert the parent block $h - 1$'s spendable coinbase outputs into the coin tree.
2. Apply block $h$'s non-coinbase transactions `vtx[1 .. n - 1]` in two-phase outputs-then-inputs CTOR order.
3. Compute resource charges and the coinbase entitlement. The block cost the fee floor reads is the sum of the costs of `vtx[1 .. n - 1]`; the coinbase's bytes are not part of it.
4. Construct coinbase `vtx[0]` from the parent ID, height and the parent's `MonetaryState` ($S_n = B_n + T_n$).
5. Derive its `TxID` and `TxHash`.
6. Evaluate the transitions: the mandatory burn of half the fees and the post-block 92-byte `MonetaryState` record ($R_{n+1}, T_{n+1}, W_n, \text{acc}_n$), committed with $\text{HistoryRoot}_h$ (the 124-byte stored form).
7. Compute the transaction and state roots, construct the header, and compute BlockID and proof of work.

Consequences:

- `UtxoRoot` at height $h \ge 1$ does not depend on block $h$'s coinbase. This enables Snowstorm's $O(1)$ SnapBlock™ fast path, in which a receiver rebuilds a block from its `sealedheader` announcement.
- A header hash is never embedded in its own coin records.
- Genesis (`height = 0`) has no prior block to pipeline from. It uses the zero parent (`parent_id = 00^32`), an explicitly initialized 92-byte `MonetaryState` record ($R_0, T_0, W_{-1}, \text{acc}_{-1}$) committed with `history_root == 00^32`, and an empty coin set.

## Avalanche and proof of work

Avalanche decides nothing about whether a block is valid. It is node policy over valid blocks: which of them a node follows, parks and treats as final. Polling knowledge is never an input to block validation, `UtxoRoot` or `MonetaryState`.

### Quorum

A stake is a native key-hash coin of the stake key ([networking](networking.md)). A node has a quorum when all of these hold:

- its staked coins count only if each holds at least the least staked value and has at least the required confirmations;
- the total stake of known proofs is at least the least total stake;
- the staked share of the issued supply is at least the least share;
- it knows at least the least number of Avalanche nodes;
- it is not in initial block download;
- enough of the total stake is connected.

Once established, the quorum stays established unless the node count falls below its minimum. The values for each network are in [network parameters](network-parameters.md).

Node: `src/kernel/chainparams.cpp:222-227` (mainnet), `:346-352` (testnet); `src/avalanche/processor.cpp:1005` `isQuorumEstablished`.

### Parked blocks

The rule depends on one thing: whether the node has a quorum at the moment it looks for its best chain.

- **With a quorum.** A parked chain is released only by an Avalanche vote or by the operator (`unparkblock`). No amount of work releases it. A block that would rewind more than one block of the active chain is parked on arrival, for the quorum to vote on.
- **Without a quorum.** Nobody can vote, so nothing is parked for a vote. A deep reorganisation is an ordinary candidate. A parked chain that competes with the active chain is released once it has more than twice the work the active chain has added since the two split (half of that or less for a split one to three blocks deep). The node then follows the valid chain with the most work.
- **Batch-mismatch parks.** A block parked because it does not match a finalized [Snowstorm](snowstorm.md) batch is released by the same work rule with or without a quorum, even when it builds on the active tip, provided every park on its path is of this kind; it needs at least one block more work than the parked block itself.
- A node whose quorum goes away returns to the work rule. One that gains a quorum leaves its parked chains to the votes. There is no setting for this: the node's actual state decides.

Node: `src/validation.cpp` `FindMostWorkChain` (from line 8909), `AcceptBlock` deep-reorg parking (line 11536).

### Finality

- A block the quorum finalizes is never reorganised away. A chain that leaves out a finalized block is not released by any amount of work, with or without a quorum.
- The finalized block is stored on disk and restored at startup.

Node: `src/validation.cpp` `FindMostWorkChain` (`conflictsFinalizedAncestry`), `RestoreAvalancheFinalizedBlock` (line 10524); `src/txdb.cpp:34` `DB_FINALIZED_BLOCK`.

## Design notes

### Proof-of-work hash

Pure tagged BLAKE3 is the proof-of-work hash. Memory-hard and dynamic-program algorithms (`ProgPoW`, `KawPoW`, `Ethash`, `RandomX`) were considered and rejected:

1. **Verification symmetry and header-sync DoS resistance.** Multi-megabyte or multi-gigabyte DAGs or scratchpads, random DRAM gathers, or runtime program compilation for every header check slow initial header synchronization by $10^3\times$–$10^5\times$. They open cheap header-spam DoS vectors against full nodes and stop light, browser and mobile clients from verifying header chains directly.
2. **No real ASIC resistance.** Complex or memory-hard algorithms shift advantage from commodity hardware to covert FPGAs and privately financed ASICs, and push chains onto repeated emergency hard forks while every node pays the verification cost.
3. **GPU-native, fast to verify.** BLAKE3 is built from 32-bit addition, rotation and XOR (`ARX`), with no lookup tables or S-boxes. GPUs run it natively across thousands of SIMD lanes. A CPU verifies a 134-byte header in about 50–100 ns: two single-chunk tagged BLAKE3 evaluations for `WorkHash` and `BlockID` once `BodyHash` is known.

### Nonce width

The 64-bit nonce gives 2^64 attempts per template per timestamp second. A pool can give each worker its own template by varying the optional `CoinbaseData` element of the coinbase input ([transactions](transactions.md)), which acts as an extranonce. That changes the coinbase TxID, TxHash and the block's transaction root; byte and hash costs still apply. A pool sharing one template among all workers would need more than about 18 EH/s to exhaust its nonce space in one second.

### Recursive groups instead of a flat or Merkleized header

| Design | Header bytes | Per-field disclosure | Tradeoff |
| --- | ---: | --- | --- |
| Flat `H_blockid(ChainID \|\| Header)` | 134 | Supply the header and parse fixed offsets | Least hash structure; fixed prefixes can be precomputed when the nonce is last |
| Recursive groups (Lotus) | 134 | 64-byte linkage or 82-byte work disclosure | Short ancestry and work disclosures; more hash layers |
| Field-Merkleized template plus nonce | 134 | Three siblings for the eight template fields | A field proof often exceeds the header |

A 32-byte field plus three 32-byte siblings plus the 8-byte nonce is already 136 bytes, more than the whole header, before selector and framing. Flat hashing also permits prefix caching, so recursion has no mining-speed advantage.

### Relation to the legacy Lotus header

The legacy Lotus header (historical patch `daemon/patches/v1/094-new-lotus-block-header.patch`, commit `fb997e62174368720901d4af7a8b312f5970f68f`) was 160 bytes and hashed three groups with SHA256: body fields, then work fields plus the body hash, then the previous-block hash plus the work hash. Lotus keeps that recursion, the 48-bit timestamp (about 8.9 million years of seconds) and the 64-bit nonce.

| Legacy field | Bytes | In Lotus |
| --- | ---: | --- |
| Previous block | 32 | Kept |
| Compact target | 4 | Kept |
| Timestamp, unsigned 48-bit little-endian seconds | 6 | Kept |
| Reserved | 2 | Removed |
| Nonce | 8 | Kept |
| Header version | 1 | Widened to u32 |
| Advertised block size | 7 | Widened to u64 |
| Height | 4 | Widened to u64 |
| Epoch/lucky-block pointer | 32 | Removed |
| Transaction root | 32 | Kept |
| Extended metadata root | 32 | Replaced by the state root |
| **Total** | **160** | **134** |

## References

1. **[Nakamoto 2008]** Satoshi Nakamoto, *"Bitcoin: A Peer-to-Peer Electronic Cash System"*, October 2008 (`https://bitcoin.org/bitcoin.pdf`).
2. **[O'Connor, Aumasson, Neves, & Wilcox-O'Hearn 2020]** Jack O'Connor, Jean-Philippe Aumasson, Samuel Neves, and Zooko Wilcox-O'Hearn, *"BLAKE3: One Function, Fast Everywhere"*, January 2020 (`https://github.com/BLAKE3-team/BLAKE3-specs`).
3. **[Lundeberg 2020]** Mark B. Lundeberg, *"ASERT (`aserti3-2d`): Absolutely Scheduled Exponentially Rising Targets"*, Bitcoin Cash Specification, July 2020.
4. **[Vermorel, Séchet, Chancellor, & van der Wansem 2018]** Joannes Vermorel, Amaury Séchet, Shammah Chancellor, and Tomas van der Wansem, *"Canonical Transaction Ordering for Bitcoin"*, June 12, 2018.
5. **[Vermorel, Séchet, Chancellor, & Cox 2018]** Joannes Vermorel, Amaury Séchet, Shammah Chancellor, and Jason Cox, *"Merklix Tree for Bitcoin"*, July 2018.
