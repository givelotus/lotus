# Header design from Lotus v1's useful properties

Decision packet P04. **Recommended candidate**, not frozen. Refines D12/D14. Design requirements: v2 need not preserve a deployed ASIC interface; the lucky-block pointer is not useful to the intended design; v1's recursive hashes exist to reveal useful header portions without Merkle-path overhead; and **pure tagged BLAKE3** (`H_headerbody`, `H_headerwork`, `H_blockid`) is the candidate consensus hash for both the 134-byte recursive header and Proof-of-Work (`BlockID`), keeping BLAKE3 as the single hash primitive across the entire Lotus protocol.

## Verified v1 source evidence

Historical patch `daemon/patches/v1/094-new-lotus-block-header.patch`, original commit `fb997e62174368720901d4af7a8b312f5970f68f`, introduces this layout. The local historical workspace's `src/primitives/block.h/.cpp` corroborates it; this is source evidence, not a new live-network test.

| V1 field | Bytes | Purpose |
| --- | ---: | --- |
| Previous block | 32 | Chain linkage |
| Compact target | 4 | Work target |
| Timestamp | 6 | **Unsigned 48-bit little-endian seconds**, not Bitcoin's 32-bit timestamp |
| Reserved | 2 | Required reserved value |
| Nonce | 8 | Larger search space, less frequent template/coinbase mutation |
| Header version | 1 | Versioned remainder |
| Advertised block size | 7 | Early size/context validation |
| Height | 4 | Header-committed height |
| Epoch/lucky-block pointer | 32 | Historical sparse-chain/epoch design |
| Transaction root | 32 | Transaction commitment |
| Extended metadata root | 32 | Metadata commitment |
| **Total** | **160** | Explicit wire serialization, not C++ struct size |

V1 hashes three groups using SHA256: body fields → work fields plus body hash → previous-block hash plus work hash. Its patch already contains functional cases at 2^32 and 2^48−1 seconds. Forty-eight bits spans roughly 8.9 million years of seconds. The earlier v2 draft's 32-bit timestamp was a regression, not an unsolved v1 limitation. Existing SetBlockTime masks six bytes; v2 encoders should reject out-of-range arguments rather than silently truncate them.

## Recommended field treatment

Remove the epoch/lucky-block pointer. Replace the old metadata commitment with the full state commitment described by P02. Retain explicit target, timestamp, height, size and the 64-bit nonce because each has a concrete validation/mining role. Do not retain unused reserved bytes as an implied post-genesis extension mechanism.

For the candidate, keep v1's six-byte timestamp (u48, unsigned little-endian seconds) and its 64-bit nonce, and use ordinary widths elsewhere: version u32, height/size u64. The coinbase carries its height as u32 (C06), so height cannot exceed 2^32−1, about 16,000 years at 120-second blocks. Forty-eight bits spans roughly 8.9 million years, so a wider timestamp buys nothing. A 64-bit nonce gives 2^64 attempts per template per timestamp second. No single mining device approaches that rate, so a pool can give each worker its own template by varying the optional opaque `CoinbaseData` element in the coinbase input (P01), serving the role of a pool extranonce. This changes the coinbase TxID, TxHash and block transaction root; byte and hash costs still apply. A pool sharing one template among all workers would need more than about 18 EH/s in aggregate to exhaust its nonce space in one second. A wider nonce is therefore not needed. Neither format prevents a miner choosing to mutate coinbase outputs or timestamp for other reasons.

Recommend **recursive field groups**, not a Merkle leaf per header field. This preserves short ancestry/work disclosures. Mainnet selection still requires reference vectors and mining/tooling cost measurements; no deployed-ASIC compatibility constrains that selection.

## Concrete recursive candidate (134 bytes)

```text
Header = prev_id:h32 || bits:u32 || time:u48 || nonce:u64
         || version:u32(2) || size:u64 || height:u64
         || tx_root:h32 || state_root:h32

Body = version:u32 || size:u64 || height:u64 || tx_root:h32 || state_root:h32
BodyHash = H_headerbody(ChainID || Body)
Work = bits:u32 || time:u48 || nonce:u64 || BodyHash:h32
WorkHash = H_headerwork(Work)
BlockID = H_blockid(prev_id:h32 || WorkHash:h32)
```

P02's registry includes `headerbody = Lotus/v2/header/body` and `headerwork = Lotus/v2/header/work`. `BlockID` is the PoW digest as well as chain identity, using **pure tagged BLAKE3** (`H_headerbody`, `H_headerwork`, `H_blockid`) so that BLAKE3 is the single consensus hash primitive across the entire Lotus protocol (headers, PoW, `TxID`, `TxHash`, `UtxoRoot`, `StateRoot`, and branch MASTs). Each layer uses the P02 application hash definition (`BLAKE3(ASCII(tag) || 0x00 || payload)`); do not substitute raw, double, keyed or derive-key BLAKE3.

### Why pure BLAKE3 PoW was chosen over memory-hard / GPU-specific PoW algorithms

Memory-hard and dynamic-program PoW algorithms (`ProgPoW`, `KawPoW`, `Ethash`, `RandomX`) were audited and explicitly rejected for `D12`:

1. **Verification symmetry and header-sync DoS resistance:** Memory-hard PoW algorithms destroy the fundamental asymmetry of Proof-of-Work (expensive to find, instantaneous to verify). Requiring multi-megabyte or multi-gigabyte DAGs/scratchpads, random DRAM gathers, or runtime program compilation for every header check slows initial header synchronization by $10^3\times$–$10^5\times$, opens cheap header-spam DoS vectors against full nodes, and prevents ultra-light SPV, browser, and mobile clients from verifying header chains directly.
2. **Illusory ASIC resistance and the defensive hardfork treadmill:** Empirically, complex or memory-hard PoW algorithms do not prevent specialized hardware—they merely shift advantage from commodity hardware to covert FPGAs and privately financed ASICs, forcing chains onto a perpetual emergency-hardfork treadmill while imposing permanent verification overhead on every node.
3. **Native 32-bit ARX GPU parallelism with ~50 ns CPU verification:** Pure BLAKE3 is built entirely from 32-bit addition, rotation, and XOR (`ARX`) operations with zero lookup tables and zero S-boxes. Commodity GPUs execute 32-bit ARX natively across thousands of SIMD lanes at massive throughput, while CPUs verify a 134-byte header in ~50–100 ns (two tiny single-chunk tagged BLAKE3 evaluations for `WorkHash` and `BlockID` once `BodyHash` is computed, or four BLAKE3 compressions per nonce while mining: the 71-byte Work preimage and the 81-byte BlockID preimage each take two, and the nonce sits in Work's first block, so neither can be cached).

Body is 84 bytes; explicit work fields are 18 bytes; previous ID is 32 bytes. A complete block is `Header || transaction_count:u32 || Bytes(Tx)[transaction_count]`. Every framed transaction must consume its frame exactly. Size is the exact encoded block length including header, counts and framing; height equals parent.height+1 (genesis zero); parent ID must match the selected parent; tx_root and state_root must match full validation. Validate all declared sizes against limits before allocating. A header's declared size is checked against the block size limit (C25) when the header is received, against the headers before it on its own chain, so a block over the limit is refused before it is fetched. The other limits here are the transport receive caps in [peering](../peering.md). That the block has the declared size, and its roots, remain unverified until the body and state transition are checked.

Genesis has zero previous ID, selected initial target/time and a specified initial monetary state. Header version and ChainID are fixed by the chain's manifest. No unvalidated header field is trusted merely because its PoW passes.

### Useful partial disclosures

Given a trusted or independently validated BlockID:

| Claim disclosed | Bytes, excluding enclosing framing | Reconstruction |
| --- | ---: | --- |
| Previous ID only | 64 | prev_id + WorkHash |
| Previous ID, target, time and nonce | 82 | prev_id + 18 work bytes + BodyHash |
| Body fields including transaction/state roots | 134 | Complete header fields are needed for this layout |

The first two cases preserve the reason for v1's recursion. The layout does not make an isolated state-root proof smaller than the header. A UTXO proof additionally connects its map root to the full state envelope and that header's state_root. Proving a hash relationship does not prove the referenced chain's validity or work ancestry.

## Alternatives compared on the same candidate fields

| Design | Header bytes | Per-field disclosure | Tradeoff |
| --- | ---: | --- | --- |
| Flat `H_blockid(ChainID \|\| Header)` | 134 | Supply header (134 bytes) and parse fixed offsets | Least hash-structure complexity; fixed prefixes can be precomputed when nonce is last |
| Recommended recursive groups | 134 | 64-byte linkage or 82-byte work disclosure | Preserves useful script/light-client boundary; more hash layers |
| Fully field-Merkleized template plus nonce | 134 | Three siblings for the eight template fields | General field proofs often exceed the complete header; useful only with demonstrated composability/reuse benefits |

For the Merkle alternative, a 32-byte field plus three 32-byte siblings plus the 8-byte nonce is already **136 bytes**, more than the whole 134-byte header, before its selector/framing. A compact header and a large transaction/state tree do not have the same proof economics. Do not select the Merkle alternative merely because state commitments themselves use a tree.

Nonce changes do not require recomputing body/transaction/state commitments in the recursive design. Flat hashing also permits prefix caching; recursive hashing has no assumed mining-speed advantage. Count compression work and benchmark actual implementations rather than comparing only the number of top-level hash calls. Separately measure timestamp changes, new transaction templates, pool job turnover, light-client/script verification and hardware implementation complexity.

## Target encoding and chainwork candidate

Interpret BlockID as an unsigned little-endian 256-bit integer; valid PoW requires `value <= T`. Compact target encoding uses unsigned exponent e (high byte) and 23-bit mantissa m (low bits); the sign bit must be zero. Decode T as `m >> (8*(3−e))` when e≤3 and `m << (8*(e−3))` otherwise. Reject zero, overflow beyond 256 bits and T>POW_LIMIT. Require canonical re-encoding: set e=ceil(bit_length(T)/8); set m=T<<[8*(3−e)] if e≤3, otherwise m=T>>[8*(e−3)]; if m has bit 23 set, shift m right by eight and increment e. Return (e<<24)|m. Decoding and re-encoding must reproduce bits.

Per-block chainwork is `floor(2^256/(T+1))`, with mathematical or sufficiently wide intermediates. Accumulate without wrapping. A node follows the valid chain with the greatest accumulated work and keeps its current tip at equal work, subject to the Avalanche policy below. The ASERT arithmetic below fixes the algorithm and its anchor, each network's genesis block.

## Avalanche and proof of work (policy)

Avalanche decides nothing about whether a block is valid. It is node policy over valid blocks: which of them a node follows, parks and treats as final. Polling knowledge is never an input to block validation, `UtxoRoot` or `MonetaryState`.

**Stakes and the quorum.** A stake is a native key-hash coin of the stake key ([peering](../peering.md#avalanche-stake-ownership)). On mainnet and testnet a staked coin holds at least 100,000 XPI and has 5,040 confirmations (a week of blocks). A node has a quorum once the stake of the proofs it knows totals at least 62,500,000,000 XPI (about 5,040 blocks of issuance at launch) and at least 1% of the issued supply. These are per-network chain parameters; regtest uses small values.

**Parked blocks.** The rule depends on one thing, whether the node has a quorum at the moment it looks for its best chain:

- With a quorum, a parked chain is released only by an Avalanche vote or by the operator (`unparkblock`). No amount of work releases it. A block that would rewind more than one block of the active chain is parked on arrival, for the quorum to vote on.
- Without a quorum nobody can vote, so nothing is parked for a vote: a deep reorganisation is an ordinary candidate, and a parked chain that competes with the active chain is released once it has more than twice the work the active chain has added since the two split (half of that or less for a split one to three blocks deep). The node then follows the valid chain with the most work.

A node whose quorum goes away returns to the work rule, and one that gains a quorum leaves its parked chains to the votes. There is no setting for this: the node's actual state decides.

**Finality.** A block the quorum finalizes is never reorganised away: a chain that leaves out a finalized block is not released by any amount of work. *Pending in node:* finality and the quorum are held in memory, so after a restart a node has neither until it has a quorum again, and in that interval the work rule applies. Finality is to persist across a restart.

## ASERT arithmetic candidate

Reuse the bounded integer ASERT polynomial already present in the historical Lotus `src/pow/aserti32d.cpp`, with a **new fixed genesis anchor**. The historical implementation chooses the first post-genesis block as anchor; this candidate deliberately removes that bootstrap dependency for a new chain. V1 retains its historical rule.

Let T0 be the decoded canonical genesis target, t0 its timestamp, p the validated parent, τ=120 seconds and H>0 the half-life parameter. For every non-genesis candidate:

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

This fixes the integer approximation itself, not just a real-valued exponential. Require block.bits=required_bits. Use the **decoded** target from those bits for PoW and work, since compact encoding can round the unclipped integer downward. Genesis uses its manifest's fixed target and is not passed through this non-genesis rule. Mainnet's genesis target is `0x1a280830` and its time 2026-12-21T20:50:00Z (1797886200); its nonce is still to be found, and the node refuses to start on mainnet until it is set. An on-schedule parent's drift is zero, so block one and subsequent on-schedule blocks retain T0. There is no minimum-difficulty exception on mainnet or testnet: every block after genesis takes the target this rule gives, and block 1 is not a special case. Regtest never retargets. (Pending in the node: `staging/testnet-reset` still has testnet's earlier exception, an easiest-target block more than four minutes after its parent. It is removed on `fix/launch-parameters`, not yet merged, where testnet starts from the easier genesis target `0x1d050000` instead.)

Signed time/height drift uses at least signed 128-bit arithmetic; do not subtract u64 fields in unsigned arithmetic. V needs at most 273 bits when T0<2^256. Huge exponent values must **not** allocate exponentially sized integers: for a nonnegative shift, compare to POW_LIMIT before shifting (a shift ≥256 already saturates); for a negative shift with magnitude ≥bit_length(V), raw_target is zero. Remaining shifts/intermediates have bounded size. Round the exponent toward zero, then decompose it with floor division: those two operations are intentionally different for negative drift.

Test zero drift, exact ±H drift, negative fractional exponents, powLimit saturation, minimum target, compact rounding and very large time/height differences in independent implementations. Half-life 172800 seconds (two days) is the working value, carried from Lotus v1. A simple simulation (`tools/asert_sim.py`) supports it over shorter values: the gap between actual and target block time halves once per half-life after a hashrate shock, so two days recovers slowly (about 6.3 days to come within twice the target after 90% of hashrate leaves), but half-lives of six hours or less oscillate violently against profit-switching miners who react with a lag of hours, and one day does so under stronger switching. The model omits reward-difficulty coupling and timestamp manipulation, so the value is not yet a calibration.

## Timestamp eligibility candidate and open parameters

**As built.** The inherited rule is unchanged: a block's timestamp is later than the median of the previous 11 blocks' timestamps, and a header more than 7,200 seconds ahead of the node's clock is not accepted yet (`FUTURE_SKEW_SECONDS = 7200`). The rest of this section is the reasoning and what remains to document.

Width is independent of timestamp incentive design. Recommend the median rule: `time > MTP(parent)`, with MTP as defined in P01 (median of up to the last eleven ancestor timestamps including the parent). A timestamp may therefore be earlier than its parent's. This matters when a miner dates a block ahead of real time: under a nondecreasing-parent rule every later miner would have to copy that false time until the clock caught up, while under the median rule they can report the true time at once. A rule that consults the node's present time to choose between the two is not a consensus rule, because nodes validating later see a different present. The parent-derived DAA above uses signed drift and accepts decreasing timestamps. The current miner's timestamp does not select its own required target. That helps define the economic analysis but is not a truthfulness proof.

Distinguish deterministic header/transition validity from **temporary future-time eligibility**. A proposed network rule defers a header whose timestamp exceeds the node's current UTC plus a frozen FUTURE_SKEW_SECONDS; it does not mark the header permanently invalid or discard descendants as consensus-invalid. Reconsider when time advances. The implementation must document clock rollback, restart, eligibility of ancestor chains and timestamp overflow. The clock source, its assumptions and those operational semantics remain to be documented. Do not quietly call a local wall-clock predicate a pure function of chain history.

A selected future-time rule must be shared by the economic/network model and node tests. Until then, reference transition evaluation can implement the deterministic part with eligibility as an explicit external result, but cannot claim a complete production chain-selection implementation.

## Acceptance

Before closure: recompute v1 source layout/hashes and carry forward its timestamp fixtures; generate independent v2 full/partial hash vectors; measure hashing/pool/script costs; independently check the specified target/ASERT candidate; freeze time eligibility and genesis values. The 134-byte candidate is an explicit proposal for review, not a new silently assumed constant in daemon code.

---

## References

1. **[Nakamoto 2008]** Satoshi Nakamoto, *"Bitcoin: A Peer-to-Peer Electronic Cash System"*, October 2008 (`https://bitcoin.org/bitcoin.pdf`).
2. **[O'Connor, Aumasson, Neves, & Wilcox-O'Hearn 2020]** Jack O'Connor, Jean-Philippe Aumasson, Samuel Neves, and Zooko Wilcox-O'Hearn, *"BLAKE3: One Function, Fast Everywhere"*, January 2020 (`https://github.com/BLAKE3-team/BLAKE3-specs`).
3. **[Lundeberg 2020]** Mark B. Lundeberg, *"ASERT (`aserti3-2d`): Absolutely Scheduled Exponentially Rising Targets"*, Bitcoin Cash Specification, July 2020.
4. **[Merkle 1987]** Ralph C. Merkle, *"A Digital Signature Based on a Conventional Encryption Function"*, in *Advances in Cryptology — CRYPTO '87*, Lecture Notes in Computer Science, vol. 293, pp. 369–378, Springer, 1988.
5. **[Crosby & Wallach 2009]** Scott A. Crosby and Dan S. Wallach, *"Efficient Data Structures for Tamper-Evident Logging"*, in *Proceedings of the 18th USENIX Security Symposium*, pp. 317–334, August 2009.
