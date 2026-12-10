# Snowstorm: Sub-Second Finality Without Surrendering Proof-of-Work

Stand at a coffee counter and wait ten minutes for a blockchain payment to confirm. You will not do it twice.

Crypto spent fifteen years treating this as a law of physics:

- **Proof-of-Work** gives you open, permissionless security. Anyone with hardware can mine. No staking cartel can lock out newcomers. Yet waiting minutes for a block while wondering if a customer broadcast a conflicting double-spend makes everyday retail cash miserable.
- **Proof-of-Stake** buys fast confirmations by surrendering open physical security to a committee of the largest holders forever.

That tradeoff is false. With **Snowstorm**, Lotus keeps **100% Proof-of-Work consensus** and still settles everyday payments in under a second.

## The Union Needs No Agreement. Only the Cut Does.

Most blockchains do block propagation backwards. They wait until a miner solves a block, *then* scramble across the planet with multi-round-trip compact-block requests (`cmpctblock` and `getblocktxn`) to figure out which transactions were inside it. At high throughput, that delay raises orphan rates and puts a hard ceiling on scale.

Snowstorm flips the order of operations.

Collecting valid transactions is just set union. Set union is commutative, associative, and idempotent. Nodes do not need to vote on whether a valid transaction exists. Even conflicting double-spends get quarantined symmetrically so every honest node lands on the exact same conflict-free set regardless of arrival order.

The only thing nodes need to coordinate is **closing the boundary cut** of an epoch so everyone holds the exact same transaction set *before* the block is mined.

## Rateless Fountain Sketches Across Every Peer at Once

Older set-reconciliation protocols hit one of two walls:

- **Fixed-capacity sketches** (IBLT, PinSketch, Graphene, Erlay) run pairwise between two nodes and fall off a **decoding cliff** the moment the difference between two mempools exceeds the sketch size.
- **Interactive prefix-tree walks** avoid the cliff, then burn five or more round trips across the WAN.

Snowstorm pairs a **rateless fountain outer layer** with **degree-2/3 BCH algebraic cells over GF(2^64)** inside compact **913-byte `RatelessMiniblock` frames**:

1. **Multi-peer streaming:** Every node streams seeded 32-cell partitions continuously across multiple peers at once. No per-neighbor delta state. No decoding cliff. No single peer can stall recovery.
2. **Free cohort tallies:** As cells peel and resolve missing transactions, the exact same packets give every node a live tally of which transactions the network has converged on.
3. **Constant-time fraud proofs:** Every 28-byte cell obeys strict algebraic invariants over GF(2^64). If a Byzantine peer sends a poisoned miniblock, any node proves it in `O(1)` time, drops the peer, and purges its state without touching honest traffic.

## 238-Byte `SnapBlock`s in 88.6 Microseconds

Because full nodes continuously pre-crystallize each `FrozenEpoch`—computing the transaction tree and UTXO diff ahead of time—finding a block becomes almost weightless.

When a miner finds valid Proof-of-Work, they do not broadcast megabytes of transactions. They broadcast a **~238-byte `SnapBlock`**: the 134-byte header plus the coinbase transaction.

Receiving nodes match it against their pre-validated epoch layer and commit the block in **88.6 microseconds** with zero post-block round trips. Over a wide-area network, that is nearly **3,000× faster** than post-block recovery.

For wallets and merchants, transactions move through four clear states (`mempool → frozen → finalized → confirmed`), giving sub-second double-spend protection right at the counter.

## Fast Path by Incentive, Never by Mandate

Snowstorm obeys one non-negotiable boundary: **it never overrides Proof-of-Work validity.**

- A block that satisfies Lotus's deterministic consensus rules is valid whether or not its transactions touched Snowstorm.
- A block that violates a single consensus rule is invalid even if 100% of Snowstorm peers voted for it.
- If a solo miner builds a custom block outside Snowstorm, or a node turns Snowstorm off completely, the chain never splits. Nodes simply fall back to a 1-RTT miniblock delta (Stage 1.5) or standard compact blocks (Stage 2).

Miners use Snowstorm not because consensus forces them to, but because zero-round-trip block propagation slashes their orphan risk. Sub-second cash UX. Planetary-scale propagation. Zero compromise on Proof-of-Work.

*Read the full protocol and wire specification at [lotus.net/developers/specs/snowstorm/](https://lotus.net/developers/specs/snowstorm/).*
