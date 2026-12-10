# Snowstorm: Sub-Second Finality Without Surrendering Proof-of-Work

Stand at a coffee counter and wait ten minutes for a blockchain payment to confirm. You will not do it twice.

Crypto spent fifteen years treating that wait as a law of physics. Proof-of-Work gives you open, permissionless security where anyone with hardware can mine and no staking cartel can lock out newcomers. Yet waiting minutes for a block while wondering if a customer sent a conflicting double-spend makes everyday cash miserable. Proof-of-Stake buys fast confirmations by handing security to a committee of the largest holders forever.

Most hybrid designs try to bolt both together and pretend both are in charge. That breaks immediately. **When you run two consensus algorithms, only one can be the final decider.**

Lotus draws that line in steel. **Proof-of-Work is consensus. Snowstorm is pseudo-consensus.**

Proof-of-Work remains the only arbiter of block validity and chain history. Snowstorm is the optional pre-block coordination layer that settles everyday payments in under a second and lets blocks propagate across the planet in zero round trips.

## Agree on the Cut, Not the Union

Most blockchains propagate blocks backwards. They wait until a miner solves a block, then scramble across the network with multiple round trips of compact-block requests to figure out which transactions were inside it. At high throughput, that delay raises orphan rates and puts a hard ceiling on scale.

Snowstorm flips the order of operations.

Collecting valid transactions is just set union, where order and duplicates do not matter and nodes do not have to vote on whether a valid transaction exists. Even conflicting double-spends get quarantined symmetrically so every honest node arrives at the exact same conflict-free set regardless of which transaction arrived first.

The only thing nodes need to coordinate is **closing the boundary cut** of an epoch. Once everyone agrees on the cut, every honest node holds the exact same transaction set *before* the block is mined.

## Streaming Sketches Across Every Peer in Parallel

Older set-reconciliation protocols hit one of two walls. Fixed-capacity sketches (like IBLT, PinSketch, Graphene, and Erlay) run pairwise between two nodes and fall off a decoding cliff the moment two mempools differ by more than the sketch can hold. Interactive prefix-tree walks avoid that cliff, then burn five or more round trips across the wide-area network.

Snowstorm streams compact mathematical summaries across multiple peers in parallel. Each 913-byte miniblock holds 32 algebraic BCH cells (28 bytes each, computed over a 64-bit finite field). Acting as a rateless fountain, a node keeps pulling small, independent summaries from several neighbors until every missing transaction resolves.

Because every node streams independent 32-cell partitions across multiple peers simultaneously, recovery stays resilient. Nodes avoid per-neighbor delta state and fixed capacity cliffs, and if one peer stalls, recovery keeps pulling from healthy neighbors.

As cells peel apart and reveal missing transactions, those exact same packets give every node a live tally of which transactions the rest of the network has converged on. And because every 28-byte cell obeys strict algebraic invariants, any node can prove a poisoned miniblock fraudulent in constant time and drop the malicious peer without touching honest traffic.

## 238-Byte `SnapBlock`s in 88.6 Microseconds

Full nodes continuously pre-build each frozen epoch ahead of time. They compute the transaction tree and UTXO changes before any miner finds a block.

When a miner finds valid Proof-of-Work, they do not broadcast megabytes of transactions. They broadcast a `SnapBlock` of roughly 238 bytes: the 134-byte block header plus the coinbase transaction.

Receiving nodes match that header against their pre-validated epoch and commit the block locally in **88.6 microseconds** with zero post-block round trips. Compared to roughly 257 milliseconds of multi-round-trip wide-area recovery on a traditional compact-block path, total propagation is nearly **3,000× faster**.

For wallets and merchants, transactions move through four clear states: mempool, to frozen, to finalized, to confirmed. At the coffee counter, a finalized transaction gives you sub-second double-spend protection. A rogue miner could still try to ignore Snowstorm and mine a conflicting block, because Proof-of-Work is the final decider. Doing so throws away zero-round-trip propagation and raises that miner's own orphan risk, which makes attacking a five-dollar coffee economically irrational. For a half-million-dollar wire, you still wait for Proof-of-Work confirmations. Knowing the difference between the two is the whole point.

## Fast Path by Incentive, Never by Mandate

Because Proof-of-Work is consensus and Snowstorm is pseudo-consensus, Snowstorm obeys one non-negotiable boundary: **it never overrides Proof-of-Work validity.**

Any block that satisfies Lotus's deterministic consensus rules is valid whether or not its transactions touched Snowstorm. If a block violates any consensus rule, nodes reject it even if every Snowstorm peer on earth voted for it. If a solo miner builds a custom block outside Snowstorm, or if a node turns Snowstorm off completely, the chain never splits. Nodes simply fall back to a single-round-trip miniblock delta or standard compact blocks.

Miners use Snowstorm because zero-round-trip propagation slashes their orphan risk, not because consensus forces them to. One algorithm decides what is valid. The other gets everyone there before the block is even found.

*Read the full protocol and wire specification at [lotus.net/developers/specs/snowstorm/](https://lotus.net/developers/specs/snowstorm/).*
