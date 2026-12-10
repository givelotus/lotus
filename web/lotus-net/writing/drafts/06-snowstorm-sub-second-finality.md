# Snowstorm: Sub-Second Finality Without Surrendering Proof-of-Work

Nobody wants to stand at a coffee counter for ten minutes waiting on a block confirmation, yet for fifteen years crypto has treated that wait like a law of physics. Proof-of-Work gives us open, permissionless security where anyone with hardware can mine and no staking cartel can lock newcomers out of the system. Unfortunately, waiting several minutes for a block while wondering whether a customer just broadcast a conflicting double-spend makes everyday cash miserable to accept. Proof-of-Stake buys fast confirmations by handing security over to a committee of the largest holders forever, which is a trade I am not willing to make.

Most hybrid designs try to bolt both mechanisms together and pretend both are in charge, and that design breaks down almost immediately. When you run two consensus algorithms on the same chain, *only one* of them can be the final decider. In Lotus, we draw that boundary cleanly. **Proof-of-Work is consensus, and Snowstorm is pseudo-consensus.** Proof-of-Work remains the only arbiter of block validity and chain history, while Snowstorm runs as an optional pre-block coordination layer that settles everyday payments in under a second and lets blocks propagate across the planet in zero round trips.

## Agree on the Cut, Not the Union

> When you run two consensus algorithms, only one can be the final decider. Proof-of-Work is consensus. Snowstorm is pseudo-consensus.

Most blockchains propagate blocks backwards. They wait until a miner solves a block, then scramble across the network with multiple round trips of compact-block requests just to figure out which transactions were inside it. At high throughput, that delay drives up orphan rates and puts a hard ceiling on how much real commerce a network can carry.

Snowstorm flips that order of operations. Collecting valid transactions is just set union, where arrival order and duplicates do not matter and nodes never need to vote on whether a valid transaction exists. Even conflicting double-spends get quarantined symmetrically so every honest node arrives at the exact same conflict-free set regardless of which transaction showed up first. Put another way, the only thing nodes actually need to coordinate is **closing the boundary cut** of an epoch. Once everyone agrees on the cut, every honest node holds the exact same transaction set *before* a miner even finds the block.

## Streaming Sketches Across Every Peer in Parallel

Older set-reconciliation protocols ran into one of two walls. Fixed-capacity sketches (like IBLT, PinSketch, Graphene, and Erlay) operate pairwise between two nodes and fall off a decoding cliff the moment two mempools differ by more than the sketch can hold. Interactive prefix-tree walks avoid that cliff, however they burn five or more round trips across the wide-area network to get there.

Instead of waiting on one neighbor at a time, Snowstorm streams 913-byte miniblocks from several peers in parallel. Each frame packs 32 algebraic BCH cells, 28 bytes apiece over a 64-bit finite field, behaving like a rateless fountain so a node simply keeps pulling tiny independent frames until every missing transaction pops out. Because every node streams independent 32-cell partitions across multiple peers at once, recovery does not track delta state per neighbor or hit fixed capacity cliffs. If one peer stalls, you just keep pulling from healthy neighbors.

As those cells peel apart and reveal missing transactions, the exact same packets give every node a live tally of which transactions the rest of the network has converged on. And because every 28-byte cell obeys strict algebraic invariants, any node can prove a poisoned miniblock fraudulent in constant time and drop the malicious peer without touching honest traffic.

## 238-Byte `SnapBlock`s in 88.6 Microseconds

Because full nodes continuously pre-build each frozen epoch ahead of time, computing both the transaction tree and the UTXO changes before any miner finds a block, the moment a miner finds valid Proof-of-Work looks completely different. Rather than broadcasting megabytes of transactions, the miner broadcasts a `SnapBlock` of roughly 238 bytes: the 134-byte block header plus the coinbase transaction.

Receiving nodes match that header against their pre-validated epoch and commit the block locally in **88.6 microseconds** with zero post-block round trips. Compared to roughly 257 milliseconds of multi-round-trip wide-area recovery on a traditional compact-block path, total propagation is nearly **3,000× faster**.

For wallets and merchants, transactions move through four plain states: mempool, to frozen, to finalized, to confirmed. At the coffee counter, a finalized transaction gives you sub-second double-spend protection. Could a rogue miner still ignore Snowstorm and mine a conflicting block? Yes, because Proof-of-Work is still the final decider. However, doing so throws away zero-round-trip propagation and raises that miner's own orphan risk, which makes attacking a five-dollar coffee economically irrational. For a half-million-dollar wire, you still wait for Proof-of-Work confirmations, and knowing the difference between those two guarantees is the whole point.

## Fast Path by Incentive, Never by Mandate

Because Proof-of-Work is consensus and Snowstorm is pseudo-consensus, Snowstorm obeys one non-negotiable boundary: **it never overrides Proof-of-Work validity.** Any block that satisfies Lotus's deterministic consensus rules is valid whether or not its transactions ever touched Snowstorm, and any block that violates a consensus rule gets rejected even if every Snowstorm peer on earth voted for it. If a solo miner builds a custom block outside Snowstorm, or if a node operator turns Snowstorm off completely, the chain never splits. Nodes simply fall back to a single-round-trip miniblock delta or standard compact blocks.

Miners use Snowstorm because zero-round-trip propagation slashes their orphan risk, not because the protocol forces them to. It will never turn a zero-confirmation payment into the exact same guarantee as six Proof-of-Work blocks, and that is fine. We should be honest about security boundaries instead of hiding them behind marketing slogans. If you build wallets or run mining infrastructure, the full protocol and wire specification is at [lotus.net/developers/specs/snowstorm/](https://lotus.net/developers/specs/snowstorm/). Come read it and help us test it.
