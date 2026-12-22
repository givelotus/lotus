# Networking and sync

This page specifies how Lotus nodes connect and carry P2P messages, the messages for headers, blocks, compact blocks, snapshot sync and Avalanche, the message size limits, relay timing and the network-size estimate. Byte layouts are in [Serialization formats](serialization.md); per-network ports, magic and seeds are in [Network parameters](network-parameters.md). Mempool reconciliation is in [Snowstorm](snowstorm.md).

## Transports

A Lotus node accepts P2P connections only over WebSocket and WebTransport.

| Transport | Path | What frames a message |
| --- | --- | --- |
| WebSocket over HTTP/1.1 upgrade (`ws`, `wss`) | `/p2p/ws` | One WebSocket binary message is one P2P message, in the `p2p-lotus` subprotocol. A WebSocket frame's own length is up to 64-bit. |
| WebSocket over HTTP/2 (extended CONNECT) | `/p2p/ws` | The same WebSocket framing inside one HTTP/2 stream. An HTTP/2 DATA frame holds at most 16 MiB, and a stream any number of them. |
| WebTransport over HTTP/3 (QUIC) | `/p2p/wt` | `length:u64 \|\| flags:u8 \|\| body` on a QUIC stream, the body being the 28-byte header and the payload. |

- `-p2prawlisten=1` is refused: "Lotus does not accept raw P2P". Lotus nodes do not speak the protocol over a bare TCP socket.
- With `-listen=1` (the default), `-p2pwslisten` must be on (the default); peers can only connect over WebSocket.
- A WebSocket upgrade that does not offer the `p2p-lotus` subprotocol is refused with HTTP 400 ("Sec-WebSocket-Protocol p2p-lotus required").
- TLS or Tor protects the bytes. Nothing in the P2P framing authenticates a peer.
- The `p2p-lotus` message framing, its compression bits and the message id table are in [Serialization formats](serialization.md#websocket-message-framing). The 28-byte message header used by WebTransport is in [Serialization formats](serialization.md#p2p-message-header); it carries the network magic ([Network parameters](network-parameters.md)) and a checksum.
- In that header, a `command` with nonzero bytes after its first zero byte, or with a non-printable byte, rejects the message.
- The header checksum detects corruption only. Its SHA256 is a transport checksum, outside consensus hashing.

## Handshake

- Each side sends `version`, then `verack` after accepting the peer's `version`.
- The node's protocol version and minimum accepted peer version are both **70018** (`PROTOCOL_VERSION = MIN_PEER_PROTO_VERSION = 70018`).
- In protocol 70018, every `version` payload carries all fields through `extra_entropy` followed by a mandatory trailing 32-byte `genesis_hash` (the active chain's genesis BlockID in digest order; [Serialization formats](serialization.md#version-message)).
- `genesis_hash` travels strictly inside the encrypted TLS or Tor P2P stream; zero bytes outside TLS (ClientHello/ServerHello, SNI, ALPN, HTTP upgrade headers, or transport framing) are changed.
- A peer that advertises a version below 70018, omits or truncates `genesis_hash`, or sends a `genesis_hash` that does not match the local chain's genesis block is disconnected cleanly before sending `version`, sending `verack`, or updating `addrman`. Mismatches log a structured `peer_genesis_mismatch` event.
- User agent and starting height are untrusted diagnostics.
- After the handshake the node uses `sendheaders`, `sendcmpct`, `ping`/`pong`, `getaddr`, `addr`/`addrv2`, `inv`, `getdata`, `notfound` and `getheaders`/`headers` with the payload meanings below.
- Unknown inventory types are ignored, never read as another known type. Unknown consensus versions and flags still reject; network negotiation cannot change that.

### Service bits

| Bit | Name | Meaning |
| --- | --- | --- |
| `1 << 25` | `NODE_UTXO_SHARD` | Serves SnapSync UTXO shards (below) |
| `1 << 29` | `NODE_NETWORK_SIZE` | Understands `netsize` claims (below) |

- Advertise `NODE_NETWORK` or `NODE_NETWORK_LIMITED` only when the node provides the corresponding validated history; headers alone do not qualify.
- `NODE_BLOOM` is advertised only with `-peerbloomfilters`.
- With `-defersnapsynctree` (the default), `NODE_UTXO_SHARD` is withheld until the node can serve snapshots.

## Headers and blocks

- A `block` payload is exactly one complete block: the 134-byte header, `transaction_count:u32`, then each transaction as its shortest CompactSize byte length followed by its bytes ([Serialization formats](serialization.md#block-body)).
- `transaction_count` is at most `MAX_BLOCK_TRANSACTIONS` ([Blocks, headers and proof of work](blocks.md)). A transaction frame longer than `MAX_TX_SIZE` rejects. Each transaction must fill its frame exactly; trailing bytes reject.
- A `tx` payload is exactly one complete transaction.
- No legacy metadata vector, 80/160-byte header, Bitcoin input/output encoding, witness marker or trailing extension is present.
- `headers` is `CS(count)` followed by `count` bare 134-byte headers, at most 2000 (`MAX_HEADERS_RESULTS`). No transaction count follows a header. 2000 headers take 268,003 bytes.
- `getheaders` keeps the inherited locator format (protocol version, CompactSize vector of locator hashes, stop hash); every hash is a BlockID. `getblocks` uses the same locators.
- A header's size, transaction root and state root are unverified claims until the body is validated. Header work does not make an unvalidated state root trusted.

## Inventory

`inv`, `getdata` and `notfound` are `CS(count) || (type:u32 || hash:h32)[count]`, at most 50,000 entries (`MAX_INV_SZ`). Inventory types:

| Inventory type | Value | Hash |
| --- | --- | --- |
| `MSG_TX` | `1` | TxHash, committing to complete arguments and signatures |
| `MSG_BLOCK` | `2` | BlockID |
| `MSG_CMPCT_BLOCK` | `4` | BlockID (answered with `cmpctblock`, or a full block) |
| `MSG_MINED_HEADER` | `5` | BlockID (also `MSG_SEALED_HEADER`, `MSG_SEALED_BLOCK`) |
| `MSG_AVA_PROOF` | `0x1f000001` | Avalanche `ProofId` |
| `MSG_AVA_STAKE_CONTENDER` | `0x1f000002` | `StakeContenderId = H(prevblockhash, proofid)` |
| `MSG_AVA_TREASURY_CONTENDER` | `0x20000005` | `TreasuryContenderId`, one per treasury slate |
| `MSG_AVA_MEMPOOL_BATCH` | `0x20000006` | `MempoolBatchId`, a pre-consensus batch root |

### TxID and TxHash in relay

- **TxID** is used for outpoints, dependency edges and the rule of at most one core transaction per block.
- **TxHash** is used for wire requests, recently received objects, compact matching, in-flight suppression and argument- or signature-specific rejection caching.
- Distinct valid argument vectors can share a TxID and have different TxHashes. An invalid signature for one variant must not poison another variant's acceptance.
- Only a proved core-invalid result is cached by TxID. Unavailable inputs, temporary locks, insufficient local fees and policy refusal are not permanent.
- The mempool holds one variant per `TxID` ([Transactions](transactions.md)). A bounded full-TxHash recent-object cache supports reconstruction.
- A `getdata` by TxHash is never read as a parent-TxID query. An orphan's unknown parent arrives by normal relay or chain sync.
- Every relayed transaction carries all witnesses and arguments. Stripped data is a commitment projection, not a relayable transaction. No transport session or short id substitutes for full validation.

## Compact blocks

Compact blocks follow BIP152 with Lotus headers and TxHash short ids. `sendcmpct` is `announce:u8 || version:u64`, `announce` 0 or 1. The node uses compact-block version 1 (`CMPCTBLOCKS_VERSION`). High-bandwidth compact blocks are sent only to a peer that asked for them; older history uses full blocks.

```text
cmpctblock  = Header || nonce:u64
              || CS(short_count) || short_id:u48[short_count]
              || CS(prefilled_count) || Prefilled[prefilled_count]
Prefilled   = CS(delta_index) || Bytes(Tx)
getblocktxn = BlockID:h32 || CS(count) || CS(delta_index)[count]
blocktxn    = BlockID:h32 || CS(count) || Bytes(Tx)[count]
```

### Short ids

- The compact nonce is fresh relay entropy, separate from the header's mining nonce.
- `key_material = SHA256(serialize(Header) || LE64(nonce))`; `k0 = LE64(key_material[0:8])`, `k1 = LE64(key_material[8:16])`.
- `short_id = SipHash-2-4(k0, k1, TxHash) & 0xffffffffffff`, sent as six little-endian bytes.
- The input is the full **TxHash**, never TxID or a signature digest. SHA256 and SipHash here are non-consensus; all commitments stay BLAKE3.

### Indices and reconstruction

- `delta_index[0]` is the first absolute index; each later index is `previous + delta + 1`, with checked arithmetic.
- `N = short_count + prefilled_count` must be positive, fit the u32 transaction count, and fit the byte bounds implied by `Header.size` before any N-sized allocation.
- Prefilled indices are strictly increasing and below N. The coinbase is prefilled at index 0; other transactions may be prefilled. Short ids fill the other positions in ascending order.
- `getblocktxn` needs a nonempty, bounded count of strictly increasing in-range indices. The server answers only for a known, available block, with the requested transactions in request order. One missing-index request is outstanding per peer and BlockID.
- Unsolicited, late or mismatched `blocktxn` cannot modify another reconstruction. A response too large for the receiver ends that reconstruction; the requester falls back to the full block, or the server answers `notfound(MSG_BLOCK, BlockID)`.

Reconstruction:

1. Check header structure, parent, target and PoW, and compact framing. An unavailable parent triggers header download, not a bad-block record.
2. Index validated mempool and recent transactions by TxHash and short id. Request every ambiguous or missing position; never choose by TxID or attach local signatures. Duplicate short ids may trigger an immediate full-block request.
3. After the missing transactions arrive, recompute each TxID and TxHash, reject duplicate TxIDs, recompute the transaction root and exact block size, and compare both with the header.
4. If locally matched transactions fail the root or size, discard the reconstruction and request the full block once. A short-id collision or mempool variant is not proof that the header or peer is malicious.
5. Validate the block through the same block-validation path as a full block. Only a completely retrieved and invalid body is consensus-invalid.

## Mined headers and SnapBlock™

`minedheader`, `sealedheader` and `sealedblock` (ids 44–46, inventory type 5) carry a block header and its coinbase, so a block whose transactions the receiver already holds is relayed without them. A SnapBlock™ is the `sealedheader` announcement of a new block. The coinbase is at most `MAX_COINBASE_BYTES` ([Transactions](transactions.md)). [Snowstorm](snowstorm.md) specifies how they are used.

## Message size limits

No message's limit follows the block size limit or a node setting.

- **Unsolicited messages: 2 MiB.** A message a node did not ask for may carry at most 2 MiB (`MAX_PROTOCOL_MESSAGE_LENGTH`), whatever its type. A larger one is refused once its type and length are known, before its payload is read, and the peer is disconnected.
- **Solicited replies.** Each request grants the peer one larger reply, bounded by what that reply can need: a `getdata` for a block or compact block and a `getblocktxn` by the size the block's header declares; a `getutxoshard` by the shard's structure; a `getblockundo` by the coins the block spends.
- A reply uses up its grant, `notfound` releases it, and a grant expires after the block download timeout. Other requests grant nothing: a `shorttx` reply is never above 2 MiB, and its sender leaves out what does not fit.
- **Per peer.** A grant raises the limit of the peer that was asked and of no other. WebSocket and QUIC transports bound the bytes they read and decompress by the same per-peer figure.

### 64-bit framing

The block size limit has no ceiling ([Blocks, headers and proof of work](blocks.md)), so no transport may have one: a valid block that cannot be carried would split the network. Every length that frames a message is 64-bit.

| Transport | Largest message |
| --- | --- |
| WebSocket (HTTP/1.1 or HTTP/2) | $2^{63} - 1$ bytes per WebSocket frame |
| WebTransport | $2^{62} - 1$ bytes on one QUIC stream |
| 28-byte header | $2^{64} - 1$ bytes of payload |

- A message is one whole object; nothing is split into pieces.
- A size within 28 bytes of $2^{64}$ cannot be framed. Such a block is never requested, and a peer asked for one answers `notfound`, which is not penalised.
- Unavailable, pruned or unservable objects are answered with `notfound`. Size refusal is logged separately from absence and from consensus invalidity, and never enters a permanent-invalid cache.

### Memory while receiving

- A receiver never reserves memory by a declared length: every buffer grows with the bytes that arrive.
- The WebSocket decoder holds the frame as read, the unmasked message and the decoded (decompressed) message at once, then hands the decoded message to the message buffer. The WebTransport decoder holds the frame and the decoded message likewise.
- So receiving a block of $n$ bytes can hold about $3n$ at the peak, and $2n$ for most of the transfer, before the block itself. The buffers are released when the message is handed on.

### HTTP

A request body is at most 32 MiB without credentials and has no limit with them, so `submitblock` carries any block. The body is reserved as it arrives.

### Block files

- A block record in the block files is the 4-byte block-file magic, a little-endian `u64` length, then the block. An undo record is framed the same way.
- File positions, record lengths, the transaction offsets of the transaction index, and Chronik's positions and size bounds are 64-bit, so a block of 4 GiB or more is stored and indexed like any other.
- A peer's declared block size never authorizes allocating that many bytes.

## Validation boundary

- Every path that delivers a block (full block, compact block, mined header, disk import) enters the same block validation.
- Transport may reject malformed messages or refuse local resources. It cannot skip signatures, relax an opcode rule, choose an ASERT anchor or reinterpret a state-root mismatch.
- Chain selection, parking and finality are in [Blocks, headers and proof of work](blocks.md).

## Snapshot sync and reverse peeling

A node joins from a UTXO snapshot by default (`-snapsync=1`), then checks history backwards (`-reversesync=1`). With `-snapsync=0` it syncs from genesis, validating every block forward.

### Pivot

A snapshot is taken at a pivot block. The pivot is eligible only if:

- the best header chain has the minimum chain work;
- the pivot is not above the best header;
- unless Avalanche has finalized it, the pivot is buried by at least 100 blocks (`kFastSyncMinBuriedBlocks`) confirmed across at least 3 distinct netgroups (`kFastSyncMinNetgroupConfirmations`), and lies at least 10 blocks (`kFastSyncPivotSafetyCushion`) below the best header.

### Messages

| Message | Content |
| --- | --- |
| `getutxoroots` | `pivot_block_id` |
| `utxoroots` | `pivot_block_id`, `height`, the 92-byte monetary state record, 256 shard root entries, `history_root` |
| `getutxoshard` | `pivot_block_id`, `prefix_depth` (8 to 16), `prefix_bits` |
| `utxoshard` | `pivot_block_id`, `prefix_depth`, `prefix_bits`, boundary siblings from depth `prefix_depth − 1` down to 8, and the shard's coins sorted by `OutpointKey`, at most 4,096 |
| `getblockundo` | A historical block's id |
| `blockundo` | The coins the block spent and the parent's core monetary record |

- A shard root entry is a cardinality tag (0 empty, 1 one coin, 2 two or more) and the subtree root. Only whether a subtree is empty is authenticated by the state root; a shard's coins are checked against its root.
- `utxoroots` must name the authenticated pivot header and its height, and its 256 shard roots, folded with the monetary record and history root, must give the pivot header's `state_root`. Otherwise it rejects.
- A shard over 4,096 coins is fetched as sub-shards, down to depth 16.

### Reverse peeling

- From the pivot, the node walks back one block at a time. For each block it takes the block's spent coins (`blockundo`), derives the parent's coin tree from the block, and requires the parent header's state root.
- A block's coinbase outputs enter the coin tree at the next height, so peeling height `h` removes block `h − 1`'s coinbase coins from `UTXO_h`, and none of block `h`'s own coinbase coins may be in `UTXO_h`.
- `blockundo` carries the core monetary record only; the parent's history root comes from local headers, and the header comparison authenticates it.
- Each read input of the peeled block is checked against the parent's coin tree, the one just authenticated by the parent's state root: one lookup per read. Reads need no undo data, because they change no coin. A read coin the block also spends is in that tree, put back from `blockundo` like any coin the block spends.
- Receiving a block body never certifies historical coin or script validity.
- Forward validation of every new block is unchanged by snapshot sync.

## Avalanche

- `avapoll` and `avaresponse` carry votes on `MSG_AVA_PROOF` (proofs), `MSG_BLOCK` (block finality and parking), `MSG_AVA_STAKE_CONTENDER` (staking reward), `MSG_AVA_TREASURY_CONTENDER` (treasury slate) and `MSG_AVA_MEMPOOL_BATCH` (pre-consensus batches, announced with `avabatch`).
- Treasury contenders are derived locally in the treasury contender cache by tallying the treasury votes in the stakers' proofs. The node sends no treasury announcement. It still accepts an `avatreasury` message (`prevblockhash`, `outputs`, `totalReward`) for a known parent block and valid treasury outputs, and adds that slate as a contender.
- How the coinbase is split between miner, stakers and treasury is in [Monetary rules](monetary.md).
- When parking policies apply, and the quorum conditions, are in [Blocks, headers and proof of work](blocks.md); the per-network values are in [Network parameters](network-parameters.md#avalanche-stakes-and-quorum).

### Stake ownership

Each stake in an Avalanche proof names a coin and is signed with a compressed secp256k1 public key `P`. Let `x` be `P`'s 32-byte x-only key and `h = BLAKE3(x)`.

- The coin is stakeable only if it is an unspent native output with no flags, no token and no state, whose single branch is the leaf of the keyhash program `DUP BLAKE3 PUSH32 h EQUALVERIFY CHECKSIG` and whose paths are `[[0]]`.
- This is the lock of a type-1 (keyhash) address for `x`, so a coin received at an ordinary wallet address can be staked without moving it. The proof format carries nothing more.
- The stake's amount, creation height and coinbase flag must match the coin, and the coin must have the network's stake confirmations ([Network parameters](network-parameters.md#avalanche-stakes-and-quorum)).
- No other lock (bare key, multisig, script) can be staked.
- A proof's payout script must be a native keyhash program.

## Connections and relay timing

| Constant | Value |
| --- | --- |
| `MAX_OUTBOUND_FULL_RELAY_CONNECTIONS` | 16 |
| `DEFAULT_MAX_AVALANCHE_OUTBOUND_CONNECTIONS` | 150 |
| `DEFAULT_MAX_PEER_CONNECTIONS` | 1024 |
| Transaction relay tick (`-txrelaytick`) | 10 ms default, 1 to 1000 ms |
| Proof announcement trickle, inbound (`INBOUND_INVENTORY_BROADCAST_INTERVAL`) | 5000 ms average |
| Proof announcement trickle, outbound (`OUTBOUND_INVENTORY_BROADCAST_INTERVAL`) | 2000 ms average |
| Non-preferred peer `getdata` delay (`nonpref_peer_delay`) | 200 ms |

- Transactions are announced on the relay tick: every peer announces on the same tick boundaries of the monotonic clock, with no random delay. Under load the tick batches many transactions into one announcement.
- `sendinvshort` (`version:u32`, `flags:u64`, sent after `verack`) offers short-id announcements (`TXRELAY_INVSHORT`) and high-bandwidth relay (`TXRELAY_HIGH_BANDWIDTH`: `sealedheader` announcements and unsolicited `shorttx` bodies). A peer uses a feature only if both sides set it; ordinary compact-block negotiation does not opt into it.
- `invshort` is `epoch_id:h32` and a vector of 64-bit short ids. `epoch_id` names the key the ids were computed with (the sender's chain tip). Missing transactions are fetched with `getshorttx`.
- `feefilter` keeps its inherited meaning.
- How many peers Snowstorm polls, its connection limits and when a round opens are in [Snowstorm](snowstorm.md#rounds-and-polling).

## Estimated network size (`netsize`)

### Message

A node that understands the message sets service bit `NODE_NETWORK_SIZE` (bit 29, `1 << 29`) in its `version` message.

- A node sends `netsize` only to a peer that set the bit, and only on a full-relay connection. It never sends it on a block-relay-only or feeler connection.
- In `p2p-lotus` the message id is 60. A node that does not know the message is never sent it.

A `netsize` message carries one claim of exactly 162 bytes:

| Field | Bytes | Content |
| --- | --- | --- |
| `block` | 32 | block hash, digest order |
| `pubkey` | 33 | compressed secp256k1 public key `pk` |
| `gamma` | 33 | compressed secp256k1 point `sk·H` |
| `c` | 32 | challenge, big-endian scalar |
| `s` | 32 | response, big-endian scalar |

### The claim id

`TH(tag, x)` is `SHA256(SHA256(tag) || SHA256(tag) || x)`; tags are ASCII without a terminator. `n` is the secp256k1 group order and `G` its generator. The id is a verifiable random function of the node's key and the block hash:

- `H` is the first point `0x02 || TH("LotusNetSize/H", pk || block || i)` that parses as a compressed point, for the one-byte counter `i = 0, 1, …, 255`. `H` depends on `pk`, so a key holder cannot move from one key to the next by adding a point.
- `gamma = sk·H`.
- The proof shows `log_G(pk) = log_H(gamma)`. The prover takes `k = TH("LotusNetSize/nonce", sk || H || j)` for the smallest one-byte `j` for which `k`, `c` and `s` are valid; `A = k·G`, `B = k·H`; `c = TH("LotusNetSize/challenge", pk || H || gamma || A || B)`, which must lie in `[1, n−1]` and is not reduced; `s = k + c·sk mod n`, which must be nonzero.
- The id is `TH("LotusNetSize/id", gamma)` read as a big-endian 256-bit integer. As a fraction of `2^256` it is uniform on `[0, 1)`. The receiver computes it; it is not sent.

A claim is valid when `pk` and `gamma` are valid compressed points (prefix `02` or `03`), `c` and `s` lie in `[1, n−1]`, `A' = s·G − c·pk` and `B' = s·H − c·gamma` are not the point at infinity, and `c == TH("LotusNetSize/challenge", pk || H || gamma || A' || B')` with `H` recomputed from `pk` and `block`. The same key and block always give the same id: the key holder cannot choose it.

### Handling claims

A node keeps, for each of the last 64 blocks of its active chain (the window), the smallest valid claim it has seen. The window follows the tip once initial block download has ended. A **source** is a connected peer that has delivered at least one claim whose proof the node checked and found valid.

A node hears claims only from full-relay peers that set the bit; a claim from any other peer is ignored and not checked.

- A claim for a block outside the window (unknown, older than the window, or not on the active chain) is dropped silently. Its proof is not checked.
- A claim from a source whose id is not smaller than the block's current minimum is ignored without penalty. Its proof is not checked.
- Every other claim is checked: a claim with a smaller id, and every claim from a peer that is not yet a source. Nothing changes before the check.
- A checked claim with an invalid proof is misbehaviour, and the peer is penalised.
- A checked claim with a valid proof makes its sender a source, so a replayed claim is checked at most once. If its id is smaller than the block's minimum, it becomes the block's minimum.

### Relay

- A node sends a block's minimum to a peer only when it is smaller than the smallest id that peer is known to hold for that block (sent to it, or received from it). It therefore forwards improvements only, about `ln T` messages per node per block for `T` nodes, and never returns a claim to its sender.
- When its tip changes, a node that makes claims makes its own claim for each block that enters the window. Claims for the tip itself are sent once the next block is connected, so that a peer has connected the block before its claims arrive.
- A new peer with the bit is sent the minimum of every block in the window except the tip.
- Only a node that runs Snowstorm and accepts inbound connections makes claims. Every node that set the bit relays claims. The estimate therefore counts the nodes a Snowstorm node could poll; a listening node behind a NAT is counted.
- Bounds: the window holds 64 claims; per peer a node holds at most 64 ids.

### The estimate

Each node computes, for itself, an estimate `E` of how many nodes make claims.

- A block is **seen at the tip** when it entered the window as the node's new tip, after initial block download ended, while the node knew no header better than that block, and while at least one source was connected. This is fixed as the block enters the window, before any claim for it arrives.
- No other block is seen at the tip: not the window a node starts with or holds when initial download ends, not the blocks below a tip reached by a jump or a reorganisation, not a block that returns at the bottom of the window after a disconnect, and not a block connected while a better header was known. Claims for those blocks spread before the node had them.
- A block is **settled** when it is at least 3 blocks below the tip. Let `s` be the number of settled blocks of the window seen at the tip, and `b` the number of them that have a minimum.
- A node has an estimate exactly when `b >= 16` and `2b > s`. A node that makes no claims has a minimum only where a peer sent one, which is why more than half of the blocks must have one.
- For the median `m` of those `b` minima (as fractions), `E = ln 2 / −ln(1 − m)`, the number of uniform ids whose smallest has median `m`.
- After a start a node has no estimate until 16 blocks it saw at the tip are settled, which takes 19 blocks. The same holds after initial block download ends and after a catch-up during which better headers were known.

The estimate is one value for every reader: gauges `fullnode_estimated_network_size` (absent while there is no estimate) and `fullnode_estimated_network_size_blocks`, fields `estimated_network_size` (null while there is no estimate) and `estimated_network_size_blocks` of `getnetworkinfo`, and `host.network_size_at_tip` of `getsnowstorminfo`, the estimate sampled as the tip arrived.

### What reads it

Nothing decides anything from the estimate: no consensus rule and no Snowstorm rule. Whether a Snowstorm round opens depends only on how many peers it polls and the node's minimum, which is the sample size outside regtest ([Snowstorm](snowstorm.md#rounds-and-polling)). The host samples the estimate once per tip, for `getsnowstorminfo` alone: for a tip in the window, or one block above the window's tip, it is taken from the settled blocks below that tip; for any other tip there is none.

### Attacks

- **Inflating.** A peer that fabricates small ids makes the network look larger. It must try many keys: each attempt costs a key generation, a hash-to-curve and a point multiplication, measured at 32 µs (about 31,000 attempts per second on one core of an Apple M-series machine), against 2.1 µs (about 480,000 per second) when an id is a hash of the public key. The verifiable id raises the cost by that factor, about 15, and no more. Inflating by a factor `F` on `T` nodes takes about `F·T` attempts per block: for `T = 1,000` and `F = 10`, about 0.32 CPU-seconds per block.
- **Deflating.** An attacker can withhold its own ids; the estimate then tends to the number of honest nodes. It cannot suppress honest nodes' small ids, because every honest node relays the smallest valid claim it has seen: one honest path from the holder of a block's smallest id to the victim suffices. A peer cannot make a block count by setting the bit and sending nothing, or by sending bad proofs (each is checked and penalised). Suppression needs a full eclipse.
- **Eclipse and partition.** An eclipsed node, or a partitioned group, hears only its own side's claims and estimates its own side's size. Snowstorm polls only peers the node dialled itself. Claims from inbound peers are safe to hear: an extra claim can only lower a block's minimum, that is, inflate the estimate.
- **Against Snowstorm.** Snowstorm reads no estimate, so inflating or deflating it changes neither whether a node polls nor what it freezes.
- **The median.** The estimate is the median over up to 61 settled blocks. An occasional false small id does not move it; a false small id in most blocks does.
- The estimate provides no Sybil resistance and is not a safety bound.

### Limits

The estimate counts nodes that make claims, not nodes that validate or mine. Its spread over 61 blocks is about 18% at any network size, and it lags changes in the network by tens of blocks. It is not a consensus input and is not authenticated beyond each claim's proof.

## References

1. **[Oak 2026]** Professor Oak, *"Snowball to Snowstorm: Rateless Set Reconciliation and Probabilistic Mempool Preconsensus for Proof-of-Work Blockchains"*, October 2026.
2. **[Corallo 2016]** Matt Corallo, *"BIP 152: Compact Block Relay"*, Bitcoin Improvement Proposals, May 2016.
3. **[Naumenko et al. 2019]** Gleb Naumenko, Gregory Maxwell, Pieter Wuille, Alexandra Fedorova, and Ivan Beschastnikh, *"Erlay: Efficient Transaction Relay for Bitcoin"*, in *Proceedings of the 2019 ACM SIGSAC Conference on Computer and Communications Security (CCS)*, pp. 817–831, November 2019 (`arXiv:1905.10518`).
4. **[Ozisik et al. 2019]** A. Pinar Ozisik, Gavin Andresen, Brian N. Levine, Darren Tapp, George Bissias, and Sunny Katkoori, *"Graphene: A New Protocol for Block Propagation Using Set Reconciliation"*, in *Proceedings of the ACM Special Interest Group on Data Communication (SIGCOMM)*, pp. 303–317, August 2019.
5. **[Rocket et al. 2019]** Team Rocket, Maofan Yin, Kevin Sekniqi, Robbert van Renesse, and Emin Gün Sirer, *"Scalable and Probabilistic Leaderless BFT Consensus through Metastability"*, `arXiv:1906.08936`, 2019.
6. **[Vermorel, Séchet, Chancellor, & van der Wansem 2018]** Joannes Vermorel, Amaury Séchet, Shammah Chancellor, and Tomas van der Wansem, *"Canonical Transaction Ordering for Bitcoin"*, June 12, 2018.
7. **[Vermorel, Séchet, Chancellor, & Cox 2018]** Joannes Vermorel, Amaury Séchet, Shammah Chancellor, and Jason Cox, *"Merklix Tree for Bitcoin"*, July 2018.
