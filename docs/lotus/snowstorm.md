# Snowstorm

Snowstorm is how Lotus nodes agree on which transactions the next block holds before the block is found. This page describes what the node does and the behavior it guarantees. The exact rules are in the [Snowstorm reconciliation core](snowstorm-core.md).

## What it does

- Each node reconciles its mempool with a sample of its outbound peers.
- Peers exchange rateless set sketches (cells of a GF(2^64) syndrome code) and fetch only the transactions they are missing.
- When enough polled peers agree on the same set, the node freezes it as an epoch batch. Batches stack: each one extends the batches frozen before it on the same tip.
- A node behind its peers freezes the batch that at least `a` of its polled peers have already frozen (freeze by adoption, core §6.11).
- A miner mines the frozen batches. A receiver that holds those batches rebuilds the block from a sealed header instead of downloading its transactions.

## What it does not do

- Snowstorm adds no consensus rule. A block is valid or invalid by the [consensus rules](README.md) alone, whether or not its transactions passed through Snowstorm.
- A frozen batch, a matching root or local confidence is not finality.
- Every transaction a node learns through Snowstorm passes ordinary mempool validation before the node uses it.
- A node with Snowstorm off follows the same chain. It relays transactions and blocks the ordinary way.

## Turning it on and off

| Setting | Value |
|---|---|
| Default | on (`-snowstorm=1`) |
| Off | `-snowstorm=0` |
| Requires | `-txrelayshortids=1` |
| Excludes | Avalanche transaction pre-consensus (`-avalanchepreconsensus`, `-avalanchepreconsensusmining`) |

Snowstorm decides between mempool transactions; Avalanche transaction pre-consensus is not used with it. While Snowstorm is on, the node refuses to start with either pre-consensus option.

## Peers and sampling

- Each network's default sample size K is in [Network parameters](network-parameters.md#networks).
- The fewest peers a round may poll is K. Regtest may lower it with `-snowstormminpolled`.
- K is each node's own choice: any odd value from 7 to 63 (`-snowstormsamplesize`). No message carries it, so nodes with different K poll each other.
- A round polls `min(D, K)` of the node's `D` pollable peers and opens only when that number is at least the minimum, so on mainnet and the testnet no round polls fewer than K.
- Only outbound Snowstorm peers are polled. Polls from inbound peers are answered.
- With Snowstorm on, the connection limit is 500, the outbound target is 250, and inbound connections may exceed outbound ones by at most 64.

[Snowstorm core §8.1](snowstorm-core.md) and §8.1.1 state these rules exactly.

## Messages

| Message | Carries |
|---|---|
| `snowstorm` | Core frames: polls, replies and repair messages, wire version 3 (core §6.1) |
| `ssgetbody` | A request for transaction bodies by short ID, at most 256 per message |
| `ssbody` | A transaction body, or a statement that the peer has none |
| `sealedheader` | A new block's header and its coinbase transaction |

A short ID is the 64-bit SipHash-2-4 of a transaction's 32-byte full hash, keyed per tip; a result of zero becomes one (core §3.2).

## Blocks

- A node announces a new block to its high-bandwidth peers as a `sealedheader`: the block header followed by the coinbase transaction.
- A receiver that holds the block's transactions in its frozen batches rebuilds the block and validates it as usual.
- Otherwise the receiver requests the block, as it would after a compact block announcement.
- When a block holds exactly the first frozen batches and nothing else besides its coinbase, the batches frozen after them stay frozen on the new tip. Any other block discards every frozen batch (core §11.3).

## A missing transaction at an epoch boundary

Snowstorm guarantees this behavior when a node is missing a transaction from the epoch its peers are voting on. The rules that deliver it are in core §§5 and 7; core §5.7 works this example event by event.

### The required behavior

At an epoch boundary, node N1 holds `AB | D` and its peers hold `ABC | D` (`ACB` is the same set). The left side is the working epoch, under reconciliation and voting. The right side is the open set: admitted transactions not yet assigned to an epoch.

N1 recovers C for that epoch while an ordinary new transaction E arrives. The result is `ABC | DE`:

- C joins the working epoch it was recovered for.
- E enters the open set and never touches the epoch under vote.
- The changed epoch is voted on again with fresh confidence. Confidence for `AB` does not carry over to `ABC`.

Putting C into the open set instead, giving `AB | DCE`, does not meet this requirement.

### Rules that follow

- One reconciliation cycle is not assumed to finish an epoch. If peers still disagree after C joins, the node reconciles and votes again.
- A transaction that arrives ordinarily enters the open set and changes no epoch, root, sketch or vote (core §5.2).
- A recovered transaction is admitted through ordinary mempool validation. Its epoch target comes from the node's own fetch record, never from a field a peer supplies, and the transaction's serialization is unchanged (core §7.4).
- If C reached the node ordinarily before its recovery completed, it is moved from the open set into the epoch without being admitted twice (core §5.7).
- If `AB` froze before C arrived, the frozen batch is not rewritten. C goes to the open set and joins the node's next cut (core §5.7).
- No node can prove that every peer has revealed every eligible transaction before a batch freezes. Membership in a frozen batch says which set a transaction belongs to, not when it was created.

## Limits

The core's known limits are listed in [core §13](snowstorm-core.md). The main ones: liveness is supported against about 10% hostile peers, not 20%, and the sample is drawn from outbound connections only.
