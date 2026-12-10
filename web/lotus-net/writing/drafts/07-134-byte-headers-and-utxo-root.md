# 134 Bytes, No Waste: Recursive Headers, `UtxoRoot`, and Kilobyte Proofs

A block header is the one data structure every full node, miner, hardware wallet, and light client has to live with forever. If you get it wrong at genesis, you spend the next twenty years bolting awkward workarounds onto it.

Bitcoin's 80-byte header was clean and sensible in 2009, however fifteen years of real hardware exposed what it left out. Its 32-bit timestamp overflows in 2106, and its 32-bit nonce burns out in milliseconds on modern machines, which forces mining pools to mutate coinbase transactions nonstop just to keep hashing. Worst of all, the header commits to neither block height nor block size nor UTXO state, so a phone wallet cannot check a balance or verify an old transaction without trusting a remote server or downloading tens of megabytes of linear headers.

In Lotus, we chose a **134-byte header**, 54 bytes larger than Bitcoin's. At two-minute blocks, those extra 54 bytes add roughly 14 MB per year to a full header chain. That is a tiny price when every extra byte pays for something a node or wallet would otherwise have to guess, trust, or download in bulk.

## Explicit Fields, Zero Reserved Junk

We laid out the Lotus header with nine explicit fields and did not leave padding or mystery reserved bytes behind. When a protocol leaves "reserved" fields sitting in a header, people eventually abuse them for soft-fork hacks, so we preferred to commit every byte to a real job from day one.

| Field | Size | Role |
| --- | ---: | --- |
| `prev_id` | 32 bytes | Parent block hash |
| `bits` | 4 bytes | Compact Proof-of-Work target |
| `time` | 6 bytes | Unsigned 48-bit timestamp in seconds (~8.9 million years) |
| `nonce` | 8 bytes | Unsigned 64-bit search space (`2^64` attempts per template per second) |
| `version` | 4 bytes | Explicit protocol version |
| `size` | 8 bytes | Exact serialized block length, checked against size caps before allocating memory |
| `height` | 8 bytes | Header-committed chain height |
| `tx_root` | 32 bytes | Canonical commitment to the coinbase and ordered transactions |
| `state_root` | 32 bytes | Commitment to the UTXO set plus monetary and historical state |

With a 64-bit nonce, a pool sharing one template across all workers would need more than 18 exahashes per second to exhaust its search space in one second. Pools can still vary optional coinbase data per worker whenever they want, without frantic coinbase mutation just to keep hashes flowing.

We chose not to hash all 134 bytes flat, and we also skipped building a Merkle tree over individual header fields. Proving one 32-byte field in a field Merkle tree requires three siblings plus the 8-byte nonce, which adds up to 136 bytes before framing (larger than just passing the whole 134-byte header). Instead, Lotus hashes the header in three recursive layers using pure tagged BLAKE3:

1. `BodyHash = H_headerbody(ChainID || version || size || height || tx_root || state_root)`
2. `WorkHash = H_headerwork(bits || time || nonce || BodyHash)`
3. `BlockID = H_blockid(prev_id || WorkHash)`

Recursive hashing does not make mining faster than flat prefix-cached hashing, and it does not shrink a `state_root` proof below 134 bytes. What it *does* give light clients and smart contracts is cheap partial disclosure. Parent linkage takes 64 bytes (`prev_id` and `WorkHash`), while Proof-of-Work verification takes 82 bytes (`prev_id`, the 18 work bytes, and `BodyHash`). Best of all, one hash primitive runs the entire protocol: headers, Proof-of-Work, transaction IDs, `UtxoRoot`, `StateRoot`, and script branch trees all use tagged BLAKE3.

## Why We Rejected Memory-Hard "ASIC-Resistant" PoW

> Mining hardware is a temporary layer. Header verification is permanent. We optimized for the permanent cost.

We audited memory-hard algorithms (`RandomX`, `Ethash`, `ProgPoW`, and `KawPoW`) and rejected all of them because that trade-off breaks what makes Proof-of-Work work in the first place. Proof-of-Work succeeds when blocks are expensive to find and instant to check, and memory-hard algorithms wreck that asymmetry. Requiring gigabyte tables or slow scratchpads just to verify a header slows initial sync by `1,000×` to `100,000×`, pushing verification from nanoseconds to milliseconds per header. That opens a cheap denial-of-service vector against full nodes and locks phones and browsers out of checking Proof-of-Work for themselves.

Unfortunately, ASIC resistance is also a myth. Complex memory-hard algorithms do not stop specialized silicon. They just push the advantage into covert FPGAs and privately funded ASICs while trapping the chain on an endless emergency hard-fork treadmill. Pure BLAKE3 will not stop ASICs either (nothing does), and I would rather be honest about that than tax every full node and phone forever chasing an illusion. BLAKE3 is pure 32-bit addition, rotation, and XOR with no lookup tables, so commodity GPUs run it across thousands of parallel lanes and any phone CPU or browser tab verifies a 134-byte header in 50 to 100 nanoseconds. Mining hardware changes every few years, whereas header verification is a *permanent* cost, so we optimized for the cost everyone pays forever.

## `UtxoRoot` and Chain History Inside `state_root`

Every block's `state_root` commits to two structures at once: the prefix-compressed `UtxoRoot` and the chain's historical header frontier. Every spendable coin in existence lives inside `UtxoRoot`, while provably unspendable burn outputs (`IS_BURN`) never enter the tree and occupy zero state forever. A block's coinbase outputs enter `UtxoRoot` on the next block (`h + 1`), a one-block pipeline that lets miners compute `UtxoRoot` for a candidate block *before* finalizing their coinbase payout.

Alongside `UtxoRoot`, `MonetaryState` carries `history_root`, built from the Header History Mountain Frontier. In linear chains, proving that a block from six months ago belongs to the chain tip requires downloading all intermediate headers, which means tens of megabytes at 900,000 blocks. Lotus maintains an append-only frontier of merged binary subtree hashes over all prior blocks from Genesis to the parent instead. The full-node cost is tiny: the frontier takes 2,056 bytes of RAM and updates in amortized `O(1)` time per block, with half of all blocks skipping internal node hashes altogether and peak folding taking roughly 20 hashes at a million blocks.

At a million blocks, the inclusion path itself is at most 640 bytes. Adding `utxo_root` and the 100-byte monetary state to open `state_root` puts a full historical header proof around 1 KB, verifiable in under a millisecond.

I want to be upfront about what is already live in code and what we are still finishing. The `history_root` consensus commitment and verifier are *already* implemented in `lotusd`, while the proof-serving RPCs and final anchor envelope are still under active development. The consensus bytes are locked into the header today so light clients never have to wait on a hard fork to use them. If you care about real mobile self-custody and want to help finish the proof-serving RPCs and light-client libraries, the full specifications are at [lotus.net/developers/specs/decisions/header-and-mining/](https://lotus.net/developers/specs/decisions/header-and-mining/) and [lotus.net/developers/specs/header-history-tree/](https://lotus.net/developers/specs/header-history-tree/). Come build with us.
