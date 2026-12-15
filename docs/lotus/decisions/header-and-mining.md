# Block headers, proof of work and difficulty

This page specifies the 134-byte block header, how it is hashed, the proof-of-work target and chain work, the ASERT difficulty rule, the timestamp rules, and how Avalanche finality relates to proof of work. Every hash in it is tagged BLAKE3, the one hash Lotus uses throughout. Byte layouts of every structure are collected in [Serialization formats](../serialization.md).

## Header layout

The header is 134 bytes. Integers are unsigned little-endian. Hashes are 32 bytes in digest order.

| Offset | Field | Type | Bytes | Meaning |
| ---: | --- | --- | ---: | --- |
| 0 | `prev_id` | h32 | 32 | `BlockID` of the parent; 32 zero bytes for genesis |
| 32 | `bits` | u32 | 4 | Compact target |
| 36 | `time` | u48 | 6 | Seconds since the Unix epoch |
| 42 | `nonce` | u64 | 8 | Miner's search space |
| 50 | `version` | u32 | 4 | Header version, `2` |
| 54 | `size` | u64 | 8 | Exact encoded block length |
| 62 | `height` | u64 | 8 | Parent's height plus one; genesis is 0 |
| 70 | `tx_root` | h32 | 32 | Transaction root |
| 102 | `state_root` | h32 | 32 | State root after this block ([state](commitments-and-state.md)) |
| | **Total** | | **134** | |

- A `time` above 2^48 − 1 cannot be encoded; an encoder rejects it rather than truncating it.
- The coinbase carries the height as u32 ([consensus](../consensus.md)), so height cannot exceed 2^32 − 1, about 16,000 years at 120-second blocks.
- Header version and ChainID are fixed by the chain's parameters.

Node: `src/lotus_v2/header.h` (`HEADER_SIZE = 134`, `MAX_TIME`, `kHeaderVersion = 2`), `src/lotus_v2/header.cpp` `SerializeHeader`.

## Header hashing

The header is hashed in three recursive groups:

```text
Body      = version:u32 || size:u64 || height:u64 || tx_root:h32 || state_root:h32   (84 bytes)
BodyHash  = H_headerbody(ChainID || Body)
Work      = bits:u32 || time:u48 || nonce:u64 || BodyHash:h32                         (50 bytes; 18 bytes of work fields)
WorkHash  = H_headerwork(Work)
BlockID   = H_blockid(prev_id:h32 || WorkHash:h32)
```

| Hash | Tag | Preimage after tag and `0x00` |
| --- | --- | --- |
| `H_headerbody` | `Lotus/header/body` | ChainID and Body, 116 bytes |
| `H_headerwork` | `Lotus/header/work` | Work, 50 bytes |
| `H_blockid` | `Lotus/blockid` | `prev_id` and `WorkHash`, 64 bytes |

- Each layer is the application hash of the [hash registry](commitments-and-state.md#hash-registry): `BLAKE3(ASCII(tag) || 0x00 || payload)`. Raw, double, keyed or derive-key BLAKE3 is not used.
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

## Block layout

A complete block is:

| Field | Type | Meaning |
| --- | --- | --- |
| `header` | 134 bytes | The header above |
| `transaction_count` | u32 | At most `MAX_BLOCK_TRANSACTIONS` = 33,554,432 (2^25) |
| transactions | `transaction_count` × (CompactSize length, bytes) | Each transaction framed by its shortest CompactSize byte length, at most `MAX_TX_SIZE` = 33,554,432 bytes |

- Every framed transaction consumes its frame exactly.
- `size` is the exact encoded block length, including header, count and framing.
- `height` equals the parent's height plus one (`bad-blk-height`).
- `prev_id` matches the selected parent; `tx_root` and `state_root` match full validation.
- Declared sizes are validated against limits before allocation.

Node: `src/primitives/block.h` `BlockTransactionsFormatter`, `MAX_BLOCK_TRANSACTIONS`; `src/consensus/consensus.h:27` `MAX_TX_SIZE`.

### Declared size

- A header's declared `size` is checked against the block size limit ([consensus](../consensus.md), 4 times the median size of the previous 5,040 blocks, at least 32,000,000 bytes) when the header is received, against the headers before it on its own chain (`bad-blk-size`). A block over the limit is refused before it is fetched.
- The transport receive caps are in [peering](../peering.md).
- That the block has the declared size, and its roots, are verified when the body and state transition are checked.
- No unvalidated header field is trusted because its proof of work passes.

Node: `src/validation.cpp` `ContextualCheckBlockHeader` (`bad-blk-size`).

## Genesis

| Network | Target `bits` | Time | Nonce and `BlockID` |
| --- | --- | --- | --- |
| Mainnet | `0x1a280830` | 2026-12-21T20:50:00Z (1797886200) | Set at launch, when the genesis block is ground |
| Testnet | `0x1d050000` | 1796947200 | Fixed in the node |
| Regtest | Trivial target | Fixed in the node | Fixed in the node |

- Genesis has a zero previous ID, its network's target and time, and the initial monetary state ([state](commitments-and-state.md)).
- The genesis target is not passed through the difficulty rule.
- Until the mainnet nonce and ID are set, the node refuses to start on mainnet.

Node: `src/kernel/chainparams.cpp:268-277` (mainnet genesis, `m_unset_launch_constants`), `:390-392` (testnet).

## Target encoding and chain work

- `BlockID` is read as an unsigned little-endian 256-bit integer. Valid proof of work requires `value <= T`.
- The compact target has an unsigned exponent `e` (high byte) and a 23-bit mantissa `m` (low bits). The sign bit (`0x00800000`) must be zero.
- Decode: `T = m >> (8*(3−e))` when `e ≤ 3`, else `T = m << (8*(e−3))`.
- Reject zero, overflow beyond 256 bits and `T > POW_LIMIT`.
- Encoding must be canonical: set `e = ceil(bit_length(T)/8)`; set `m = T << 8*(3−e)` if `e ≤ 3`, else `m = T >> 8*(e−3)`; if `m` has bit 23 set, shift `m` right by eight and increment `e`; return `(e << 24) | m`. Decoding and re-encoding must reproduce `bits`.
- Per-block chain work is `floor(2^256 / (T + 1))`, computed without wrapping, and accumulated without wrapping.
- A node follows the valid chain with the greatest accumulated work and keeps its current tip at equal work, subject to Avalanche parking below.

Node: `src/lotus_v2/header.cpp` `DecodeTarget`, `MeetsTarget`; `src/lotus_v2/asert_candidate.cpp` `DecodeCompactTarget`, `EncodeCompactTarget`.

## Difficulty (ASERT)

Every block after genesis on mainnet and testnet takes the target this rule gives. The rule is anchored at each network's genesis block. Block 1 is not a special case, and there is no minimum-difficulty exception. Regtest never retargets.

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

| Rule | Value | Reject reason |
| --- | --- | --- |
| A block's time is later than the median time past of its parent (the median of up to the last 11 ancestor timestamps, including the parent) | | `time-too-old` |
| A header more than `MAX_FUTURE_BLOCK_TIME` ahead of the node's clock is not accepted yet | 7,200 seconds | `time-too-new` |

- A timestamp may be earlier than its parent's. A miner who dates a block ahead of real time does not force later miners to copy that time; they can report the true time at once.
- The difficulty rule uses signed drift and accepts decreasing timestamps. A miner's own timestamp does not select its required target.
- The future-time check is not a consensus rule: it depends on the node's clock. A header refused for it is not marked permanently invalid, and is reconsidered as time advances.

Node: `src/validation.cpp` `ContextualCheckBlockHeader` (`time-too-old`, `time-too-new`); `src/chain.h:28` `MAX_FUTURE_BLOCK_TIME = 2 * 60 * 60`.

## Avalanche and proof of work

Avalanche decides nothing about whether a block is valid. It is node policy over valid blocks: which of them a node follows, parks and treats as final. Polling knowledge is never an input to block validation, `UtxoRoot` or `MonetaryState`.

### Stakes and the quorum

A stake is a native key-hash coin of the stake key ([peering](../peering.md#avalanche-stake-ownership)).

| Parameter | Mainnet | Testnet | Regtest |
| --- | --- | --- | --- |
| Least value of a staked coin | 100,000 XPI | 100,000 XPI | 100 XPI |
| Confirmations of a staked coin | 5,040 (a week of blocks) | 5,040 | 2,016 |
| Least total stake of known proofs | 62,500,000,000 XPI (about 5,040 blocks of issuance at launch) | 62,500,000,000 XPI | 10,000 XPI |
| Least share of the issued supply staked | 1% | 1% | 0.1% |
| Least number of Avalanche nodes | 8 | 15 | 8 |

A node has a quorum when all of these hold, it is not in initial block download, and enough of the total stake is connected. Once established, the quorum stays established unless the node count falls below its minimum.

Node: `src/kernel/chainparams.cpp:222-227` (mainnet), `:346-352` (testnet); `src/avalanche/processor.cpp:1005` `isQuorumEstablished`.

### Parked blocks

The rule depends on one thing: whether the node has a quorum at the moment it looks for its best chain.

- **With a quorum.** A parked chain is released only by an Avalanche vote or by the operator (`unparkblock`). No amount of work releases it. A block that would rewind more than one block of the active chain is parked on arrival, for the quorum to vote on.
- **Without a quorum.** Nobody can vote, so nothing is parked for a vote. A deep reorganisation is an ordinary candidate. A parked chain that competes with the active chain is released once it has more than twice the work the active chain has added since the two split (half of that or less for a split one to three blocks deep). The node then follows the valid chain with the most work.
- **Batch-mismatch parks.** A block parked because it does not match a finalized [Snowstorm](../snowstorm.md) batch is released by the same work rule with or without a quorum, even when it builds on the active tip, provided every park on its path is of this kind; it needs at least one block more work than the parked block itself.
- A node whose quorum goes away returns to the work rule. One that gains a quorum leaves its parked chains to the votes. There is no setting for this: the node's actual state decides.

Node: `src/validation.cpp` `FindMostWorkChain` (from line 8909), `AcceptBlock` deep-reorg parking (line 11536).

### Finality

- A block the quorum finalizes is never reorganised away. A chain that leaves out a finalized block is not released by any amount of work, with or without a quorum.
- The finalized block is stored on disk and restored at startup.

Node: `src/validation.cpp` `FindMostWorkChain` (`conflictsFinalizedAncestry`), `RestoreAvalancheFinalizedBlock` (line 10524); `src/txdb.cpp:34` `DB_FINALIZED_BLOCK`.

## Design rationale

### Proof-of-work hash

Pure tagged BLAKE3 is the proof-of-work hash. Memory-hard and dynamic-program algorithms (`ProgPoW`, `KawPoW`, `Ethash`, `RandomX`) were considered and rejected:

1. **Verification symmetry and header-sync DoS resistance.** Multi-megabyte or multi-gigabyte DAGs or scratchpads, random DRAM gathers, or runtime program compilation for every header check slow initial header synchronization by $10^3\times$–$10^5\times$. They open cheap header-spam DoS vectors against full nodes and stop light, browser and mobile clients from verifying header chains directly.
2. **No real ASIC resistance.** Complex or memory-hard algorithms shift advantage from commodity hardware to covert FPGAs and privately financed ASICs, and push chains onto repeated emergency hard forks while every node pays the verification cost.
3. **GPU-native, fast to verify.** BLAKE3 is built from 32-bit addition, rotation and XOR (`ARX`), with no lookup tables or S-boxes. GPUs run it natively across thousands of SIMD lanes. A CPU verifies a 134-byte header in about 50–100 ns: two single-chunk tagged BLAKE3 evaluations for `WorkHash` and `BlockID` once `BodyHash` is known.

### Nonce width

The 64-bit nonce gives 2^64 attempts per template per timestamp second. A pool can give each worker its own template by varying the optional `CoinbaseData` element of the coinbase input ([transaction format](encoding-and-signatures.md)), which acts as an extranonce. That changes the coinbase TxID, TxHash and the block's transaction root; byte and hash costs still apply. A pool sharing one template among all workers would need more than about 18 EH/s to exhaust its nonce space in one second.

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

---

## References

1. **[Nakamoto 2008]** Satoshi Nakamoto, *"Bitcoin: A Peer-to-Peer Electronic Cash System"*, October 2008 (`https://bitcoin.org/bitcoin.pdf`).
2. **[O'Connor, Aumasson, Neves, & Wilcox-O'Hearn 2020]** Jack O'Connor, Jean-Philippe Aumasson, Samuel Neves, and Zooko Wilcox-O'Hearn, *"BLAKE3: One Function, Fast Everywhere"*, January 2020 (`https://github.com/BLAKE3-team/BLAKE3-specs`).
3. **[Lundeberg 2020]** Mark B. Lundeberg, *"ASERT (`aserti3-2d`): Absolutely Scheduled Exponentially Rising Targets"*, Bitcoin Cash Specification, July 2020.
4. **[Merkle 1987]** Ralph C. Merkle, *"A Digital Signature Based on a Conventional Encryption Function"*, in *Advances in Cryptology — CRYPTO '87*, Lecture Notes in Computer Science, vol. 293, pp. 369–378, Springer, 1988.
5. **[Crosby & Wallach 2009]** Scott A. Crosby and Dan S. Wallach, *"Efficient Data Structures for Tamper-Evident Logging"*, in *Proceedings of the 18th USENIX Security Symposium*, pp. 317–334, August 2009.
