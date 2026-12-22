# Snowstorm™

Snowstorm™ is how Lotus nodes agree, before a block is found, on which mempool transactions the next block holds. Each node reconciles its mempool with a sample of its peers, votes on the set, and freezes the set as a batch once enough peers agree; a miner mines the frozen batches, and a receiver that holds them rebuilds the block from its header and coinbase.

Snowstorm adds no consensus rule. A block is valid or invalid by the consensus rules alone, whether or not its transactions passed through Snowstorm, and a frozen batch is not finality. A node with Snowstorm off follows the same chain and relays transactions and blocks the ordinary way.

## Turning it on

| Setting | Rule |
| --- | --- |
| `-snowstorm` | On by default; `-snowstorm=0` turns it off |
| `-txrelayshortids` | Must be on. The node refuses to start with Snowstorm on and `-txrelayshortids=0` |
| Avalanche transaction pre-consensus | Not used with Snowstorm. With `-avalanche` on, the node refuses to start with `-avalanchepreconsensus` or `-avalanchepreconsensusmining` set; `finalizetransaction` is refused |
| Connections | `-maxconnections` defaults to 500, the outbound target is 250, and inbound connections may exceed outbound ones by at most 64 |

Two peers use Snowstorm when both advertise the `NODE_TXRELAY_SHORTIDS` service bit and both set the Snowstorm flag (bit 16) in `sendinvshort`. A block-only connection never does. A Snowstorm message from any other peer is ignored.

## Messages

| Message | Carries |
| --- | --- |
| `snowstorm` | One frame: a poll, a reply, or a collision repair request or reply |
| `ssgetbody` | A request for transaction bodies by short ID, at most 256 |
| `ssbody` | A transaction body, or a statement that the peer has none |
| `ssstate` | The sender's state: ready (out of initial block download) and exclusive (wants no ordinary transaction announcements). Sent whenever it changes |
| `sealedheader` | A new block's header and its coinbase transaction |

The byte layouts are in [Snowstorm messages](serialization.md#snowstorm-messages). A malformed message is penalized; a `snowstorm` frame of another wire version is dropped without penalty.

## Short IDs

A transaction is named in Snowstorm by a 64-bit short ID, keyed per tip:

- `tip_context` = SHA-256(`"Lotus/snowstorm/context"` ‖ tip hash ‖ height:u64).
- `k0`, `k1` = the first 16 bytes, read as two little-endian u64, of SHA-256(`"Lotus/snowstorm/short-id-key"` ‖ tip hash ‖ height:u64).
- `short_id` = SipHash-2-4(`k0`, `k1`, the 32-byte transaction hash). A result of 0 becomes 1.

The labels are raw bytes, not tagged hashes. A frame for a different `tip_context` is answered with a tip-mismatch abstention.

## Sets and epochs

A node keeps three sets on each tip:

- **Frozen batches**: the epochs already frozen, stacked in order. Their combined root is the `prefix_root` of the next epoch.
- **Working epoch**: the transactions under vote now.
- **Open set**: admitted transactions not yet in an epoch.

Every transaction the mempool admits enters the open set. It changes no root, sketch or vote.

Read inputs ([Transactions](transactions.md#read-inputs)) take no part in conflicts: a transaction that reads a coin and one that spends it are not in conflict, and may be selected, frozen and mined together. A frozen batch that loses a member, because a block spent a coin it reads, is discarded like any batch whose transactions are no longer minable together.

A **cut** moves eligible open-set transactions into the working epoch. A transaction is eligible when it conflicts with no frozen transaction and no transaction already selected, and each of its parents on this tip is frozen or selected. A transaction that conflicts only with a selected one is voted on with preference out. A cut runs after each freeze and each new tip, and otherwise only while the working epoch is empty.

A transaction recovered from a peer for an epoch is checked by ordinary mempool validation and joins the epoch it was fetched for; its target comes from the node's own fetch record, never from a peer. A transaction that arrives ordinarily goes to the open set. A changed epoch is voted on again from zero confidence. If the epoch froze before the transaction arrived, the batch is not rewritten and the transaction joins the next cut.

## Rounds and polling

| Rule | Value |
| --- | --- |
| Sample size K | Each node's own choice, any odd value from 7 to 63 (`-snowstormsamplesize`). Defaults: mainnet 37, testnet 15, regtest 37 ([Network parameters](network-parameters.md#networks)). No message carries it |
| Peers polled per round | `min(D, K)`, where D is the number of pollable peers |
| Fewest polled | K on mainnet and testnet. Regtest may lower it with `-snowstormminpolled` (1 to K) |
| Who is polled | Outbound Snowstorm peers that sent `ssstate` ready and have a measured ping. Inbound peers are answered, never polled |
| Round length | 4 × the reply time of the a-th fastest polled peer, at most 16 s. It doubles, up to 16 s, after a round with no root success and at least a matches or unanswered polls |
| Idle polling | At most one round per second while the working epoch is empty |

A round opens only when the number polled is at least the fewest allowed, so on mainnet and testnet no round polls fewer than K. A node does not change what it polls by its estimate of the network's size.

Each polled peer answers a poll in this order:

1. A malformed poll is a fault.
2. A poll for another tip gets a tip-mismatch abstention.
3. A node not running Snowstorm on its tip, or over its limits, abstains as resource limited.
4. A poll whose `prefix_root` the node does not hold gets behind-epoch if the poll's epoch is ahead of the node's, else prefix-mismatch.
5. Otherwise the node replies: a match when its root equals the poll's, else a difference or its own cells.

## Votes and finality

Let K_r be the number polled and a the round's success threshold (5 at K_r = 7, 10 at 15, 23 at 37, 39 at 63). Below 7 polled peers, a = K_r: every polled peer must answer and agree, and a run qualifies after 3 unanimous rounds.

| Quantity | Value |
| --- | --- |
| Vote in, item not in a conflict | y ≥ `min(a + 1, K_r)` if its preference is in, y ≥ `⌊K_r/2⌋ + 1` if out; a round with fewer than a answers is ignored |
| Vote in a conflict set | In if 2y > K_r; out if 2n > K_r; otherwise, with at least `K_r − ⌊K_r/5⌋` answers, the plurality, and a tie changes nothing |
| FINAL-in run | Rounds with y ≥ `max(a, ⌈5·K_r/6⌉)` |
| FINAL-out run | Rounds with n ≥ a |
| Root success | At least a verified matches on the captured root, with the working epoch unchanged |

- A transaction that reaches FINAL-in is preferred in; one that reaches FINAL-out is retired from the epoch.
- A conflict set has one preferred member; the others count as out. A transaction that conflicts with a frozen or FINAL-in transaction is out.
- A conflict set still undecided after 30 rounds and 2 s is marked contested until the next tip.
- Any change to the working epoch clears the root run, and a change in the number polled clears every run.

## Freezing a batch

At the end of a round, the node freezes its working epoch when the root run qualifies, the epoch is not empty, and no FINAL-in transaction is still pending. The epoch becomes a frozen batch, the next epoch's prefix is the new combined root, the remaining voted transactions return to the open set, and a cut starts the next epoch. Batches stack: each extends the ones frozen before it on the same tip.

**Freeze by adoption.** A node behind its peers freezes the batch they froze:

1. A round counts for a root R when at least a replies are fully decoded, exclude nothing, and vote the same root R, different from the node's own.
2. The node keeps one candidate set S whose root over the node's frozen batches is R, with one body per short ID, no shared outpoint, no conflict with a frozen transaction, and every parent frozen or in S.
3. When consecutive counting rounds qualify, the node sends a proof poll, an ordinary poll for R, to each peer that reported R.
4. If at least a peers confirm, S becomes the working epoch and freezes. Otherwise the attempt ends at the next round end and the count restarts.

A node that already froze a different batch gets prefix-mismatch from its peers and stays apart until the next block, because a frozen batch is never rewritten.

## Blocks

- A node announces a new block as a SnapBlock™, the `sealedheader` message, to peers that negotiated sealed headers or high-bandwidth relay, when the coinbase fits.
- A receiver tries its frozen batches from the newest back, at most 64: for each, it builds the block from the batches' transactions in TxId order and the coinbase, and accepts it if the transaction root and state root match the header. Failing that, it requests the block as it would after a compact block announcement. The block is then validated as usual.
- A miner builds its template on the frozen batches.
- When a block's parent is the old tip and its transactions besides the coinbase are exactly the first frozen batches, the batches frozen after them stay frozen on the new tip, renumbered from epoch 1, as long as each is still in the mempool and minable together on the new tip. Any other block discards every frozen batch.

## Body fetch and repair

- A node fetches missing bodies with `ssgetbody`, at most 256 per message, and waits 5 s (`-snowstormfetchtimeoutms`) before trying another peer.
- A node serves only bodies under its current `tip_context`, at most 4,096 per second per peer with a burst of 4,096.
- When at least `max(2, ⌈K_r/8⌉)` peers in a round report the same short IDs under a different root, two bodies share a short ID. The node runs a collision repair: `REPAIR_REQ` names up to 16 short-ID ranges, and the reply gives each range's count and XOR, with up to 4 transaction hashes for a single ID. At most 4 repairs run at once, a peer is asked at most once per 10 s, and a node answers at most one repair per 500 ms per connection.

## Relay while Snowstorm runs

With `-snowstormexclusive` (on by default), while the node is running rounds on its tip it does not announce ordinary transactions to peers that sent `ssstate` exclusive. A transaction still unfrozen after 30 s (`-snowstormstalledrelaysecs`) is announced anyway, and when rounds stop every unfrozen transaction is announced at once.

## Limits and constants

| Constant | Value |
| --- | --- |
| Wire version | 3 |
| Largest `snowstorm` message | 2,097,152 bytes |
| Cells / short IDs per frame | 74,892 / 262,123 |
| Largest set in a poll | 262,112 |
| Default set limit (`-snowstormmaxset`) | 65,536 |
| Sample size K | odd, 7–63; default 37 (mainnet, regtest), 15 (testnet) |
| Unanimity below / run length | 7 polled / 3 rounds |
| Longest round | 16 s |
| Idle poll interval | 1 s |
| Contested bound | 30 rounds and 2 s |
| `ssgetbody` entries | 256 |
| Body fetch timeout | 5 s |
| Bodies served per peer | 4,096 per s, burst 4,096 |
| Repairs at once / ranges / hashes per range | 4 / 16 / 4 |
| Sealed-header layers tried | 64 |
| Stalled relay | 30 s |
| Connections / outbound / inbound excess | 500 / 250 / 64 |

## What the node reports

`getsnowstorminfo` returns the node's Snowstorm state. Only `enabled` is stable; every other field is diagnostic and may change.

| Field | Meaning |
| --- | --- |
| `enabled` | Snowstorm is running |
| `tip`, `height` | The tip Snowstorm works on |
| `snowstorm_on` | Rounds may run on this tip |
| `epoch` | The working epoch's number |
| `idle` | The working epoch is empty |
| `working_root`, `prefix_root` | Root of the working epoch over the frozen batches; root of the frozen batches |
| `root_run_length`, `root_run_score`, `adoption_run_length` | Progress toward a freeze and toward a freeze by adoption |
| `bodies` | Counts of transactions: total, open, active, retired, frozen |
| `batches` | Each frozen batch: `epoch`, `overlay_root`, `prefix_root`, `size` |
| `core` | Round state (`round_open`, `round_k` polled, `round_threshold` a) and counters, including `batches_adopted` and repairs |
| `host` | Peers and gating: `pollable_peers` (D), `sample_size` (K), `polled_per_round`, `min_polled`, `rounds_may_open`, `rounds_closed`, `network_size_at_tip` (reported only) |
| `fetches`, `frozen`, `template` | Body fetch counters, frozen-batch counters, and how templates used the batches |

The node's implementation contract and its tests are [in the repository](https://github.com/givelotus/lotus/blob/main/docs/lotus/snowstorm-core.md).
