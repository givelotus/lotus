# Snowstorm

Snowstorm is how Lotus nodes agree on which transactions the next block holds before the block is found. This page is a short overview of what the node does. The rules are in the [Snowstorm reconciliation core](snowstorm-core.md).

## What it does

- Each node reconciles its mempool with a sample of its outbound peers.
- Peers exchange rateless set sketches (cells of a GF(2^64) syndrome code) and fetch only the transactions they are missing.
- When enough polled peers agree on the same set, the node freezes it as an epoch batch. Batches stack: each one extends the batches frozen before it on the same tip.
- A miner mines the frozen batches. A receiver that holds those batches rebuilds the block from a sealed header instead of downloading its transactions.

## What it does not do

- Snowstorm adds no consensus rule. A block is valid or invalid by [consensus](consensus.md) alone, whether or not its transactions passed through Snowstorm.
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

## Peers and sampling

| Parameter | Mainnet | Testnet | Regtest |
|---|---|---|---|
| Default sample size K | 37 | 15 | 37 |
| Fewest peers a round may poll | K | K | K, or lower with `-snowstormminpolled` |

- K is each node's own choice: any odd value from 7 to 63 (`-snowstormsamplesize`). No message carries it, so nodes with different K poll each other.
- A round polls `min(D, K)` of the node's `D` pollable peers and opens only when that number is at least the minimum. On mainnet and the testnet no round polls fewer than K.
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

## Limits

The core's known limits are listed in [core §13](snowstorm-core.md). The main ones: liveness is supported against about 10% hostile peers, not 20%; the sample is drawn from outbound connections, so there is no Sybil resistance beyond that; and a node that froze a different batch from its peers stays apart from them until the next tip.
