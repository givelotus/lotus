# Serialization formats

This page gives the byte layout of every structure Lotus puts on the wire, on disk or into a hash. Each section has a layout table, the encoding rules a decoder enforces, and a worked example taken from a fixture in this repository or the node's test data. The validity rules that use these structures are on the pages each section links to.

## Conventions

### Integers and hashes

| Notation | Encoding |
| --- | --- |
| `u8`, `u16`, `u32`, `u64`, `u128` | Unsigned, fixed width, little-endian |
| `u48` | Unsigned, six bytes, little-endian (the header timestamp) |
| `u256`, `u288` | Unsigned, 32 and 36 bytes, little-endian |
| `i128` | 16 bytes, two's complement, little-endian |
| `h32` | 32 raw digest bytes, in digest order |
| `x \|\| y` | Concatenation, no padding |

- Binary forms (wire messages, on-disk storage, Chronik binary Protobuf `bytes` fields, serialized transactions and blocks, raw hex of whole structures such as `scriptPubKey.hex`, raw transaction/block hex, and PSBT maps, plus keys, signatures, push data, and `xpi1...` addresses) carry `h32` as 32 raw digest bytes.
- Standalone hash identifiers in text forms (JSON-RPC results and arguments, REST paths and results, Chronik URL paths and Proto3 JSON, WebSocket string subscriptions, wallet/CLI tools, logs, and `decodepsbt`) are byte-reversed hex (`reverse-native`). `20.0.0-preview.7` used digest-order text (`native`); clients select the text order from the network profile's `rpc_genesis_byte_order`, and live testnet switches when upgraded.
- Where consensus orders two hashes, it reads them as unsigned little-endian 256-bit integers: the last byte is the most significant.
- Every amount is a `u64` of atoms and is at most `MAX_MONEY = 2^62`.

### CompactSize

`CS(n)` is the shortest CompactSize of `n`. A longer encoding than needed is rejected.

| Value of `n` | Bytes | Encoding |
| --- | ---: | --- |
| 0 to 252 | 1 | `n` as `u8` |
| 253 to 65,535 | 3 | `fd` then `n` as `u16` |
| 65,536 to 2^32 − 1 | 5 | `fe` then `n` as `u32` |
| 2^32 and above | 9 | `ff` then `n` as `u64` |

Example: the message-digest vectors frame a 252-byte message with `fc` and a 253-byte message with `fd fd 00` (`sdk/fixtures/message-signing/digests-v1.json`, cases "252 UTF-8 bytes" and "253 UTF-8 bytes").

### Bytes and Vec

| Notation | Encoding |
| --- | --- |
| `Bytes(x)` | `CS(len(x)) \|\| x` |
| `Vec(T)` | `CS(count) \|\| T[0] \|\| T[1] \|\| …` |

- A decoder checks every count against its limit and against the bytes left in the frame before it allocates.
- A truncated structure and a trailing byte after a structure are rejected.

## Transaction

Rules: [Transactions](transactions.md) (structure, accounting, locks) and [signatures](scripts.md#signatures). Node: `src/primitives/transaction.h` (`UnserializeTransaction`), `src/lotus_v2/transaction.cpp`.

```text
Tx = version:u32 || lock:u64 || input_count:u16 || output_count:u16
     || Input[input_count] || Output[output_count]
```

Nothing follows the last output.

### Transaction header

The first 16 bytes are the transaction header. They are also `TxHeaderCore` in the identity preimages.

| Offset | Field | Type | Bytes | Meaning |
| ---: | --- | --- | ---: | --- |
| 0 | `version` | `u32` | 4 | Always 7. Any other value is not a native transaction |
| 4 | `lock` | `u64` | 8 | The lock word, below |
| 12 | `input_count` | `u16` | 2 | 1 to 256 |
| 14 | `output_count` | `u16` | 2 | 0 to 256 for ordinary transactions at decode. Validation requires at least one output |

The `u16` fields can encode 65,535, but a transaction has at most 256 inputs (`MAX_TX_INPUTS`) and 256 outputs (`MAX_TX_OUTPUTS`).

### Lock word

| Bits | Field | Meaning |
| --- | --- | --- |
| 0–7 | `lock_kind` | `00` no lock, `01` block height, `02` parent median time past |
| 8–63 | `lock_value` | 56-bit height or Unix time |

- On the wire the first lock byte is `lock_kind` and the next seven are `lock_value`, little-endian.
- `lock_kind` 3 to 255 is rejected.
- Kind `00` requires `lock_value = 0`: the whole word is zero.
- A coinbase has lock zero.
- Node: `src/lotus_v2/lock.h`; decoder check, `src/primitives/transaction.h` ("invalid transaction lock").

### Input

Every input starts with the same 41 bytes; the flags byte selects what follows.

| Offset | Field | Type | Bytes | Meaning |
| ---: | --- | --- | ---: | --- |
| 0 | `prev_txid` | `h32` | 32 | Spent or read coin's TxID; parent BlockID for a coinbase; token ID for a mint |
| 32 | `prev_index` | `u32` | 4 | Spent or read output index; block height for a coinbase; 0 for a mint |
| 36 | `sequence` | `u32` | 4 | Relative lock, below |
| 40 | `flags` | `u8` | 1 | Input kind |
| 41 | authorization | | varies | Depends on `flags` |

| `flags` | Kind | Authorization | Notes |
| --- | --- | --- | --- |
| `01` | Spend | `CS(path_index) \|\| Vec(BranchWitness)` | `path_index` 0 to 5; 1 to 4 witnesses, one per branch of the chosen path |
| `02` | Coinbase | `CoinbaseData = Vec(Bytes(data))` | Count 0 or 1; present data 1 to 8,192 bytes; `sequence = ffffffff` |
| `03` | Mint | one `BranchWitness` | `prev_txid` is the token ID (nonzero); `prev_index = 0`; `sequence = ffffffff` |
| `04` | Expired spend | nothing | Exactly 41 bytes; `sequence = ffffffff` |
| `05` | Read | nothing | Exactly 41 bytes; `sequence = ffffffff`; after every other input |

- Flags `00` and `06` to `ff` are rejected.
- Read inputs come last: an input of any other kind after a read is rejected ("read input order").
- A spend's `sequence` is `ffffffff` (no relative lock) or has only bits 0–15 and bit 22 set; any other value is rejected when decoding.
- Two inputs with the same `(prev_txid, prev_index)` are rejected, whatever their kinds.
- A transaction with a coinbase input has exactly one input, lock zero and at least one output. Any other transaction has at least one spend or expired spend.

#### Read input vector

A transaction with one spend and two reads, under `ChainID = 000102…1f` (the bytes 0 to 31). Its spend names `(11×32, 0)` and invokes the one-branch path `[Leaf(4e)]` with no siblings and no arguments; its reads name `(22×32, 1)` and `(33×32, 2)`; its one output pays 1,000 to the same branch. The coin it spends is that output with value 2,000. Node: `ReadInputVector`, `src/lotus_v2/test_vm.cpp`.

```text
wire       07000000000000000000000003000100
           1111111111111111111111111111111111111111111111111111111111111111 00000000 ffffffff 01 00 01 014e 00 00
           2222222222222222222222222222222222222222222222222222222222222222 01000000 ffffffff 05
           3333333333333333333333333333333333333333333333333333333333333333 02000000 ffffffff 05
           00e8030000000000000146 9dd82cc01ad4caaecfdcd5e079d365862f1c2f94052b7729cc36a59f53863e 010100
TxID       73cf20d92415fc0f48c34deec623c6008a6a9602172c4ae896b890e35dca5fc7
TxHash     5ee318d87056d9e81e3ba5f821634c6356e179c39e3b98c00be31bd57e390abc
ReadsRoot  3da5ae603c55a50b917c1180905d7a76a8989a29a26c612eaade38f6e59fb37d
sighash 00 96c71d37bcd8fbe63b564fb0dfcca3e03a88d4c5190813dcbda4eb8d7a69ba18
sighash 01 6e2c9291932a9953b16ca203e757de5a8dd4306b6bd5b3a1b3db5e9a55594028
sighash 02 9bcd3ab39222ac3da1a3106f2a395beb19d982fb7b07d9ca3dd581a912a030aa
```

The same transaction without its reads (`input_count = 1`) keeps the format it had before reads existed:

```text
wire       07000000000000000000000001000100
           1111111111111111111111111111111111111111111111111111111111111111 00000000 ffffffff 01 00 01 014e 00 00
           00e8030000000000000146 9dd82cc01ad4caaecfdcd5e079d365862f1c2f94052b7729cc36a59f53863e 010100
TxID       7fec5dcfaf236d7e0a3d26f6cfdd2c5d441ff59b51a4299d6d0e112be5cfd666
sighash 00 d9b061fa60971d9ee3b7b42b275d76d01e01ad518116ae31e12e5656c3e178ee
sighash 01 ceb08021a20f4603065262153c83046888b0b2deefc8fc2f8ccfd59f7f073c94
sighash 02 3fde237981bd371a9067a5869d7c27329cf065d1295bc5463845e74143af2729
```

The spaces only separate fields; the bytes are contiguous.

### Branch witness

```text
BranchWitness = CoreWitness || Vec(Bytes(arg))
CoreWitness   = Bytes(script) || Vec(h32 sibling)
```

| Field | Type | Limit | Meaning |
| --- | --- | --- | --- |
| `script` | `Bytes` | at most 10,000 bytes | The revealed branch script |
| `siblings` | `Vec(h32)` | at most 64 | Branch-tree membership proof, bottom-up |
| `args` | `Vec(Bytes)` | at most 65,535 items, each at most 8,192 bytes | Witness arguments, bottom of the stack first |

The limits are the decoder's (`DefaultTxProfile`, `src/lotus_v2/transaction.h`; checks in `src/primitives/transaction.h`). A transaction beyond them does not decode.

### Output

Rules: [outputs](transactions.md#outputs) (flags and bounds). Node: `src/lotus_v2/output.cpp` (`EncodeOutput`, `DecodeOutput`).

```text
Output = flags:u8 || value:u64 || token_id? || state_root?
         || Vec(h32 branch_root) || Vec(Vec(CS(branch_index)))
```

| Field | Type | Bytes | Present | Meaning |
| --- | --- | ---: | --- | --- |
| `flags` | `u8` | 1 | always | Bit flags, below |
| `value` | `u64` | 8 | always | Atoms of XPI or of the token |
| `token_id` | `h32` | 32 | iff `HAS_TOKEN` | Nonzero token ID |
| `state_root` | `h32` | 32 | iff `HAS_STATE` | Nonzero contract state commitment |
| `branches` | `Vec(h32)` | 1 + 32·n | always | 1 to 4 pairwise distinct branch roots |
| `paths` | `Vec(Vec(CS))` | varies | always | 1 to 6 paths for a spendable output; none for a burn |

| Flag | Name | Meaning |
| --- | --- | --- |
| `0x01` | `HAS_TOKEN` | `token_id` follows `value` |
| `0x02` | `IS_BURN` | Unspendable burn or commitment output; never enters the coin tree |
| `0x04` | `HAS_STATE` | `state_root` follows `token_id` (or `value`) |
| `0xf8` | — | Must be zero |

- Valid flag values are `0x00` to `0x05`: `HAS_STATE` with `IS_BURN` is rejected.
- Each path is nonempty, holds strictly increasing branch indices in `0 .. branch_count − 1`, and the paths are in strictly increasing lexicographic order.
- A burn has `paths = []` (the single byte `00`).
- An encoded output is at most `MAX_OUTPUT_BYTES = 227` bytes (`MAX_OUTPUT_BRANCHES = 4`, `MAX_OUTPUT_PATHS = 6`).
- A coinbase output carries neither `HAS_TOKEN` nor `HAS_STATE`.

| Output | Bytes |
| --- | ---: |
| Native, one branch, one path | 45 |
| Token, one branch, one path | 77 |
| Native burn, one branch | 43 |
| Token burn, one branch | 75 |
| Largest without a state root | 195 |
| Largest with a state root | 227 |

Examples (`tools/lotus-v2-reference/fixtures/outputs-v1.json`):

```text
native_one_branch (45 bytes)
  00                                                                 flags
  e803000000000000                                                   value 1000
  01 a88cef369f758aec3e594eaa4e8d08c9f12ef3f11bea972ec53a416a148f0605  one branch
  01 01 00                                                           one path: [0]

native_burn (43 bytes)
  02 f401000000000000
  01 a88cef369f758aec3e594eaa4e8d08c9f12ef3f11bea972ec53a416a148f0605
  00                                                                 no paths
```

The same file holds a token output, a token burn, the largest outputs with and without a state root, and three rejected encodings (five branches, seven paths, 228 bytes).

### Worked example: a signed payment

`tools/lotus-compiler/fixtures/reference-signed-payment-v1.json`, field `wire` (206 bytes). It spends one coin to one output. The chain ID of the fixture is the test value `000102…1f`, not a network's.

| Bytes | Field |
| --- | --- |
| `07000000` | version 7 |
| `0000000000000000` | lock: none |
| `0100` | 1 input |
| `0100` | 1 output |
| `1111…11` (32 bytes) | `prev_txid` |
| `00000000` | `prev_index` 0 |
| `ffffffff` | `sequence` |
| `01` | spend |
| `00` | `path_index` 0 |
| `01` | 1 witness |
| `22` `20 f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9 bb` | script, 34 bytes: push the key, `CHECKSIG` |
| `00` | no siblings |
| `01` `40 09e6e53f…5f63ae0` | 1 argument: the 64-byte signature |
| `00` | output flags |
| `e803000000000000` | value 1000 |
| `01` `5a4ea0e3643f8db37b6c44cf8b43426a4b54cabaa6e460bd25f2dc9e454facd3` | one branch |
| `01 01 00` | one path: [0] |

The fixture also gives this transaction's `txid` (`4c97b3ec…fa47`), `txhash` (`0a0dfbd0…b8c9`), `coins_root`, `own_input_hash` and the three signing messages.

### Worked example: a coinbase

The first transaction of the regtest block at height 115 in `tools/lotus-v2-reference/fixtures/regtest_node_blocks.json` (107 bytes, mined by `lotusd`, TxID `406a0a375ea46583ea0a943270c51814b1c2a5928e31d95da20b0120cfb79a0d`):

```text
07000000 0000000000000000 0100 0100                                    version, lock, 1 input, 1 output
b6efb3f52fae5aab8c6330fcaf66a202a627b049a336cddc600163b06bbef92a        prev_txid = parent BlockID
73000000                                                               prev_index = height 115
ffffffff 02                                                            sequence, coinbase
01 03 017300                                                           CoinbaseData: one element of 3 bytes
00 8be1d2324a0b0000                                                    output flags, value
01 469dd82cc01ad4caaecfdcd5e079d365862f1c2f94052b7729cc36a59f53863e 01 01 00
```

### Worked example: a mint input

The second input of the `mint` transaction in `tools/lotus-compiler/fixtures/fungible-token-v2.json` (field `wire`). The token ID is the branch leaf of the revealed mint script, which has no siblings:

```text
1f97bf81ae375cabbc7364d9f40d5ebc5d2e91f4ec01b4837c3acbedeccf4a8c        prev_txid = token ID
00000000 ffffffff 03                                                   prev_index 0, sequence, mint
7a <122 script bytes: 4e7d20f9308a…6364796a79794e>                     script
00                                                                     no siblings
01 40 cdcc8936…2806f2                                                  1 argument: a 64-byte signature
```

### Expired spend

An expired spend is the 41-byte common prefix with `flags = 04` and `sequence = ffffffff`, and nothing after it. No fixture in this repository holds one.

### Encoding limits

Transaction counts, sizes and output bounds are in [transaction limits](transactions.md#limits). A spend witness is bounded by:

| Constant | Value | Where |
| --- | --- | --- |
| Witness script | at most 10,000 bytes | `DefaultTxProfile` |
| Siblings per witness | at most 64 | `DefaultTxProfile` |
| Arguments per witness | at most 65,535 | `DefaultTxProfile` |
| Argument | at most 8,192 bytes | `DefaultTxProfile` |

## Transaction identities

Rules: [transaction identities](state.md#transaction-identities). Node: `src/lotus_v2/commitment.cpp`, `ComputeTransactionIdentities` in `src/lotus_v2/transaction.cpp`.

### Input core and full input

| Name | Bytes |
| --- | --- |
| `Input(i)` | Input `i` exactly as on the wire |
| `InputCore(i)` | Input `i` with every `BranchWitness` cut to its `CoreWitness`: only `Vec(Bytes(arg))` is left out |

- A coinbase input keeps its whole `CoinbaseData`, so `InputCore(0) = Input(0)`.
- An expired spend has no witness, so its core is the input itself.

### Leaves and roots

```text
InputCoreLeaf(i) = H_inputcore(InputCore(i))
InputFullLeaf(i) = H_inputfull(Input(i))
OutputLeaf(j)    = H_output(Bytes(Output[j]))

InputsRoot       = IndexedTreeRoot(InputCoreLeaf[0 .. input_count − 1])
FullInputsRoot   = IndexedTreeRoot(InputFullLeaf[0 .. input_count − 1])
OutputsRoot      = IndexedTreeRoot(OutputLeaf[0 .. output_count − 1])
ReadsRoot        = IndexedTreeRoot(InputCoreLeaf(r) for each read input r, in order)
```

- The leaves run over every input in wire order, reads included, so reads are the last leaves of `InputsRoot` and `FullInputsRoot`. A read's `InputCore` and `Input` are both its 41 bytes.
- `ReadsRoot` is defined only for a transaction with at least one read.

### Indexed tree

| Case | Root |
| --- | --- |
| No leaves | `H_merkleidx(02)` |
| One leaf | The leaf itself |
| Two or more | Pair the nodes of each layer left to right; an odd layer gets 32 zero bytes as its last right child |

```text
IndexedNode(layer, left, right) = H_merkleidx(01 || layer:u16 || left || right)     67-byte preimage
```

`layer` is 0 for the nodes just above the leaves.

### TxID and TxHash

| Offset | Field | Bytes |
| ---: | --- | ---: |
| 0 | `ChainID` | 32 |
| 32 | `TxHeaderCore` (the 16-byte transaction header) | 16 |
| 48 | `InputsRoot` for TxID, `FullInputsRoot` for TxHash | 32 |
| 80 | `OutputsRoot` | 32 |

```text
TxID   = H_txid(ChainID || TxHeaderCore || InputsRoot || OutputsRoot)         112-byte preimage
TxHash = H_txhash(ChainID || TxHeaderCore || FullInputsRoot || OutputsRoot)   112-byte preimage
```

- TxID leaves out witness arguments; TxHash covers every byte of the transaction.

## Branch trees

A branch is the root of a binary tree of scripts ([branch trees](scripts.md#branch-trees)). Its hashes are:

```text
Leaf(script)    = H_branch(00 || Bytes(script))
BranchNode(a,b) = H_branch(01 || min(a,b) || max(a,b))
```

| Preimage prefix | Structure |
| --- | --- |
| `00` | Leaf: `Bytes(script)` |
| `01` | Node: the two children, smaller first |

- `min` and `max` compare the two 32-byte hashes as unsigned little-endian 256-bit integers: the last byte is the most significant. This is the same reading of a hash used to compare a BlockID with its target, and the byte order of every integer in the transaction format and the VM.

## Signing messages

Rules: [signature messages](scripts.md#signature-messages). Node: `SigningMessage`, `src/lotus_v2/signing.cpp`.

### Signature operand

| Length | Layout | Mode |
| ---: | --- | --- |
| 64 | `sig:64` | `00` |
| 65 | `sig:64 \|\| mode:u8` | `01` or `02` |

### Selectors

```text
SpendSelector = 01 || input_index:u32 || branch_index:u32 || Leaf(script)           41 bytes
MintSelector  = 03 || token_id:h32 || positive_delta:u128 || Leaf(mint_script)      81 bytes
```

### Preimages

| Mode | Preimage of `H_sighash` | Bytes |
| --- | --- | ---: |
| `00` spend | `ChainID \|\| 00 \|\| TxID \|\| CoinsRoot \|\| SpendSelector` | 138 |
| `00` mint | `ChainID \|\| 00 \|\| TxID \|\| CoinsRoot \|\| MintSelector` | 178 |
| `01` | `ChainID \|\| 01 \|\| version:u32 \|\| lock:u64 \|\| OwnInputHash(i) \|\| OutputsRoot \|\| SpendSelector` | 150 |
| `02` | `ChainID \|\| 02 \|\| version:u32 \|\| lock:u64 \|\| OwnInputHash(i) \|\| OutputLeaf(i) \|\| SpendSelector` | 150 |
| `01` with reads | `ChainID \|\| 01 \|\| version:u32 \|\| lock:u64 \|\| OwnInputHash(i) \|\| OutputsRoot \|\| ReadsRoot \|\| SpendSelector` | 182 |
| `02` with reads | `ChainID \|\| 02 \|\| version:u32 \|\| lock:u64 \|\| OwnInputHash(i) \|\| OutputLeaf(i) \|\| ReadsRoot \|\| SpendSelector` | 182 |

```text
CoinEntry(spend) = Bytes(coin output wire of the resolved coin)
CoinEntry(mint)  = 00
CoinsRoot        = IndexedTreeRoot(H_coinentry(CoinEntry(i)) for each input i that is not a read)
OwnInputHash(i)  = H_owninput(InputCore(i) || Bytes(coin output wire of input i's coin))
```

- Modes `01` and `02` are for spends only. Mode `02` needs an output at index `i`.
- A transaction with reads signs in mode `01` or `02` with the 182-byte preimage; one without reads uses the 150-byte one. Mode `00` covers the reads through the TxID, and its preimage does not change.
- A read's coin is in no `CoinEntry` and so not in `CoinsRoot`. Its outpoint is enough: the coin's TxID commits to its outputs, so an outpoint names one coin, which never changes while it exists.
- Example: `reference-signed-payment-v1.json` gives `coins_root`, `own_input_hash`, `signing_message_00`, `signing_message_01` and `signing_message_02` for its transaction.

## Coins

Rules: [coin record](state.md#coin-record). Node: `src/lotus_v2/sparse_state.cpp` (`EncodeCoin`, `DecodeCoinBytes`), `src/lotus_v2/output.cpp` (`EncodeCoinOutput`).

### Coin output wire

Wherever a coin's output is hashed or stored (`CoinEntry`, `OwnInputHash`, coin introspection, the coin record), it contributes its `Output` encoding.

### Coin record

| Field | Type | Bytes | Meaning |
| --- | --- | ---: | --- |
| `txid` | `h32` | 32 | Creating transaction |
| `output_index` | `u32` | 4 | |
| output | `Bytes` | 1 + n | Coin output wire |
| `creation_height` | `u64` | 8 | |
| `creation_parent_mtp` | `u64` | 8 | Median time past of the creating block's parent |
| `coinbase` | `u8` | 1 | 0 or 1 |
| `encoding_version` | `u8` | 1 | Always 2 |
| `fee_per_output` | `u64` | 8 | Creating transaction's native fee over its spendable outputs, rounded down; 0 for a coinbase coin |
| `expiration_height` | `u64` | 8 | Nonzero |

| Bound | Bytes | Node constant |
| --- | ---: | --- |
| Native coin with a state root: outpoint 36, output length 1, output 227, metadata 34 | 298 | `MAX_NATIVE_COIN_BYTES` |
| Native coin without a state root | 266 | `MAX_NATIVE_STATELESS_COIN_BYTES` |

- The metadata suffix after the output is 34 bytes, 17 of them the version and lifespan suffix.
- No size here guarantees cache-line alignment.

A record decodes only if it re-encodes to the same bytes. Example (116 bytes), from the node's `src/test/data/utxo_tree_reference.json` and `tools/lotus-v2-reference/tests/test_coin_record.py`. The node decodes it; its expiry is below the 262,980-block minimum lifetime, so the node would not create it:

```text
000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f        txid
05000000                                                               output_index 5
2d 00 e803000000000000 01 1111…11 01 01 00                             45-byte output
0700000000000000                                                       creation_height 7
d204000000000000                                                       creation_parent_mtp 1234
00 02                                                                  not a coinbase, version 2
90d0030000000000                                                       fee_per_output 250,000
dfd1050000000000                                                       expiration_height 381,407
UtxoLeaf = 23cd8b29d699ebecf800575cea629a7e68a050244b6c2c424b68e78a9bcda635
```

### Coin tree hashes

```text
OutpointKey(txid, index) = txid with bytes 28..31 XORed with index as u32 little-endian
bit(key, d)              = (key[d / 8] >> (d % 8)) & 1
UtxoLeaf(key, coin)      = H_utxo(00 || key || Bytes(coin record))
UtxoNode(d, P, l, r)     = H_utxo(03 || d:u16 || P || l || r)       d in 0..255, 99-byte preimage
EmptyRoot                = H_utxo(02)
```

`P` is the key's bits below depth `d`, with every bit at or above `d` zero. A node exists only where two non-empty subtrees split. Vectors: the node's `src/test/data/utxo_tree_reference.json`.

## Block

Rules: [headers](blocks.md#headers). Node: `src/lotus_v2/header.cpp`, `src/primitives/block.h`.

### Header

134 bytes.

| Offset | Field | Type | Bytes | Meaning |
| ---: | --- | --- | ---: | --- |
| 0 | `prev_id` | `h32` | 32 | Parent BlockID; zero for genesis |
| 32 | `bits` | `u32` | 4 | Compact target |
| 36 | `time` | `u48` | 6 | Unix seconds |
| 42 | `nonce` | `u64` | 8 | |
| 50 | `version` | `u32` | 4 | Always 2 |
| 54 | `size` | `u64` | 8 | Length of the whole encoded block, header included |
| 62 | `height` | `u64` | 8 | |
| 70 | `tx_root` | `h32` | 32 | Transaction root |
| 102 | `state_root` | `h32` | 32 | State root |

### Header hashes

```text
Body      = version:u32 || size:u64 || height:u64 || tx_root || state_root      84 bytes
BodyHash  = H_headerbody(ChainID || Body)                                       116-byte preimage
Work      = bits:u32 || time:u48 || nonce:u64 || BodyHash                       50 bytes
WorkHash  = H_headerwork(Work)
BlockID   = H_blockid(prev_id || WorkHash)                                      64-byte preimage
```

- BlockID is both the block's name and its proof-of-work hash. It meets the target when, read as a little-endian integer, it is at most the target.
- With the tags, the `Work` hash input is 68 bytes and the BlockID hash input 78 bytes; each is two BLAKE3 blocks.

### Block body

```text
Block = Header || tx_count:u32 || { CS(len) || transaction (len bytes) } × tx_count
```

| Field | Type | Meaning |
| --- | --- | --- |
| `tx_count` | `u32` | At most `MAX_BLOCK_TRANSACTIONS = 33,554,432` |
| frame length | `CS` | Shortest CompactSize; at most `MAX_TX_SIZE` |
| transaction | bytes | Must fill its frame exactly |

The first transaction is the coinbase; the others follow in ascending TxID order, comparing TxIDs as little-endian integers.

### Transaction root

```text
TxLeaf(TxID, TxHash) = H_txroot(00 || TxID || TxHash)          65-byte preimage
TxNode(d, l, r)      = H_txroot(01 || d:u16 || l || r)         67-byte preimage
EmptyTxRoot          = H_txroot(02)
tx_root              = H_txroot(03 || TxLeaf(coinbase) || SubtreeA)
```

`SubtreeA` is the tree of the other transactions keyed by TxID bit `d = (TxID[d / 8] >> (d % 8)) & 1`: empty is `EmptyTxRoot`, one transaction is its `TxLeaf`, more split at depth `d` into `TxNode(d, left, right)`. The proof encoding is in [transaction membership and absence proof](blocks.md#transaction-membership-and-absence-proof).

### Worked example: a regtest block

The block at height 115 in `tools/lotus-v2-reference/fixtures/regtest_node_blocks.json` (355 bytes, mined by `lotusd`):

| Bytes | Field |
| --- | --- |
| `b6efb3f52fae5aab8c6330fcaf66a202a627b049a336cddc600163b06bbef92a` | `prev_id` |
| `ffff7f20` | `bits` `0x207fffff` |
| `f5881d6b0000` | `time` 1797097717 |
| `0300000000000000` | `nonce` 3 |
| `02000000` | `version` 2 |
| `6301000000000000` | `size` 355 |
| `7300000000000000` | `height` 115 |
| `e8adae1ce5ac7cf4c4ce6215f5e68a092d99b15c9fdaa31faa3702a4dfd2f6f3` | `tx_root` |
| `017414360a953064937169df43a0d021b648de22527c8356b0aac5ca859c1955` | `state_root` |
| `02000000` | 2 transactions |
| `6b` + 107 bytes | the coinbase above |
| `6c` + 108 bytes | a spend of a coin locked to script `4e` |

The next block in the file names this block's BlockID as its `prev_id`: `ca266c17dd9e33975532be78bf77e11babae7395bc4cd1f1e6b085a539f3dc1b`. The state root was computed by a node that put a block's coinbase coins into that block's own coin tree; today the next block inserts them, so only the layout and the transaction root of this example are current.

## State root

Rules: [state root](state.md#state-root), [header history tree](state.md#header-history-tree). Node: `src/lotus_v2/sparse_state.cpp` (`EncodeMonetaryState`, `StateCore`, `StateRootFromCore`).

### Monetary record

92 bytes.

| Offset | Field | Type | Bytes | Meaning |
| ---: | --- | --- | ---: | --- |
| 0 | `bootstrap_reserve` | `u128` | 16 | Unissued bootstrap reserve, atoms |
| 16 | `tail_subsidy` | `u64` | 8 | Current tail subsidy, atoms |
| 24 | `prev_work` | `u256` | 32 | Work of the parent block; nonzero |
| 56 | `ref_work_acc` | `u288` | 36 | Carried average of work, shifted; nonzero |

### State root preimages

```text
core       = H_state(01 || UtxoRoot || 5c || record)                         126-byte preimage
state_root = H_state(00 || ChainID || height:u64 || core || history_root)    105-byte preimage
```

`5c` is the record's length, 92, as one byte. The genesis block's `history_root` is 32 zero bytes.

Example from `tools/lotus-v2-reference/vectors/header_history_vectors.json`, object `state` (the record is a byte-pattern test value):

```text
record        000102…5b (92 bytes)
core preimage 01 7777…77 5c 000102…5b
core          b4597aa0fee834a8a9912fb9da2034c2da790580f2215b0c1ae4dcb9d2dbbb43
genesis       state_root b6a7fe745688605f27db0607382d86bcb845de5339a8dfa522964e3de1dc6be9 (height 0, zero history_root)
```

### Stored form

Where a node stores or sends the monetary state with its history root (state files, fast-sync messages, the RPC field `committed` of `getblockmonetarystate`): the 92-byte record then the 32-byte `history_root`, 124 bytes. The state root does not hash these bytes.

### Header history node and inclusion proof

| Structure | Layout | Bytes |
| --- | --- | ---: |
| Node | `hash:h32 \|\| w:u256 \|\| mtp:u64` | 72 |
| Empty node | 72 zero bytes | 72 |
| Leaf preimage | `ChainID \|\| 00 \|\| height:u64 \|\| BlockID` | 73 |
| Internal preimage | `ChainID \|\| 01 \|\| k:u8 \|\| left node \|\| right node` | 178 |
| Root preimage | `ChainID \|\| 02 \|\| count:u64 \|\| top node` | 113 |
| Inclusion proof | `leaf_height:u64 \|\| total_count:u64 \|\| block_hash:h32 \|\| w:u256 \|\| mtp:u64 \|\| n:u8 \|\| n × node` | 89 + 72n |

`n` is at most 64. The 37-leaf proofs in `header_history_vectors.json` (`proofs.inclusion`) are 521 bytes each. Node: `EncodeHeaderInclusionProof`, `src/lotus_v2/header_history.cpp`.

## Addresses

Rules: [addresses](addresses.md). Node: `src/lotus_v2/address.cpp`.

```text
<hrp> "1" <type: 1 symbol> <payload: 52 symbols> <checksum: 8 symbols>
```

| Field | Symbols | Content |
| --- | ---: | --- |
| `hrp` | 3 or 4 characters | `xpi` mainnet, `txpi` testnet, `rxpi` regtest |
| separator | 1 | `1` |
| type | 1 | `q` (0): branch root; `p` (1): key hash |
| payload | 52 | The 32 bytes, most significant bit first, then 4 zero bits |
| checksum | 8 | `polymod(body) == K[hrp]` over the 61 body symbols |

| Constant | Value |
| --- | --- |
| Alphabet | `qpzry9x8gf2tvdw0s3jn54khce6mua7l` |
| Generator | `0x98f2bc8e61`, `0x79b76d99e2`, `0xf33e5fb3c4`, `0xae2eabe2a8`, `0x1e4f43e470` |
| `K["xpi"]` | `0xb70061479e` |
| `K["txpi"]` | `0xadda0f1635` |
| `K["rxpi"]` | `0x8172b45d63` |

- An address is 65 characters on mainnet and 66 on testnet and regtest.
- A type-1 payload is `BLAKE3(x-only public key)`, untagged. Its output is locked to the leaf of the 37-byte program `7a ba 20 <keyhash> 92 bb`.

Examples (`wallets/node-pwa/test/fixtures/xpiaddr_v2_vectors.json` and `xpiaddr_type1_vectors.json`):

| Type | Payload | Address |
| --- | --- | --- |
| 0 | `3bc5a5a682fb9be2d4556872a3a7370c40d5abe83823214762ee3630394f6432` | `xpi1q80z6tf5zlwd794z4dpe28fehp3qdt2lg8q3jz3mzacmrqw20vseq37xlywnx` |
| 1 | `f9f2a0b353f482f415281da3a00929d08a7d9a6498054f5ef6623b5580e607f7` | `rxpi1pl8e2pv6n7jp0g9fgrk36qzff6z98mxnynqz57hhkvga4tq8xqlmsq2859j5u` |

## Tokens

A token has no encoding of its own. Its ID is a branch-tree root over its mint scripts, carried in two places:

| Where | Encoding |
| --- | --- |
| Output | `HAS_TOKEN` set and `token_id:h32` after `value` |
| Mint input | `flags = 03`, `prev_txid = token_id`, `prev_index = 0`, `sequence = ffffffff`, one `BranchWitness` whose script and siblings fold to `token_id` |

`token_id` is the [branch tree](#branch-trees) root.

The mint input above is an example: its token ID `1f97bf81…4a8c` is `Leaf` of its 122-byte script.

## Tagged-hash labels

`H_name(x) = BLAKE3(ASCII(label) || 00 || x)`, unkeyed, 32-byte output. Node: `TagView`, `src/lotus_v2/tagged_hash.cpp`.

### Consensus labels

| Label | Hashes |
| --- | --- |
| `Lotus/chain` | A network's name, giving its ChainID |
| `Lotus/txid` | TxID preimage |
| `Lotus/txhash` | TxHash preimage |
| `Lotus/inputcore` | `InputCore(i)` |
| `Lotus/inputfull` | `Input(i)` |
| `Lotus/output` | `Bytes(Output)` |
| `Lotus/coinentry` | `CoinEntry(i)` |
| `Lotus/owninput` | `OwnInputHash` preimage |
| `Lotus/sighash` | Signing message preimage |
| `Lotus/merkleidx` | Indexed tree nodes and empty root |
| `Lotus/branch` | Branch leaves and nodes |
| `Lotus/contractstate` | `STATEHASH` tuples |
| `Lotus/txroot` | Transaction root leaves and nodes |
| `Lotus/utxo` | Coin tree leaves and nodes |
| `Lotus/state` | State root, both steps |
| `Lotus/header/body` | Header body |
| `Lotus/header/work` | Header work |
| `Lotus/blockid` | BlockID |
| `Lotus/header/history` | Header history tree |

| Network | Name | ChainID |
| --- | --- | --- |
| mainnet | `Lotus mainnet` | `36df495b8bf7cd48ed5a3edc73f94ecfc83ac88aa3132d25e2728695ba424aab` |
| testnet | `Lotus testnet` | `351f977dc036298ecd5e3fd985695a29ecf5e0f8ddf8a8b41007f4b51367f806` |
| regtest | `Lotus regtest` | `244898178ea06f0573852df89bc01ad80a65953abe6450d9bdf860ec5b2a5d7a` |

### Other labels

These do not enter any block's validity.

| Label | Construction | Use |
| --- | --- | --- |
| `lotus.preconsensus.batch` | Tagged BLAKE3 of the batch announcement | Avalanche pre-consensus batch ID (`src/avalanche/preconsensus.cpp`) |
| `Lotus/recon/sipkey` | Tagged BLAKE3 of `prev_block_id \|\| epoch:u64 \|\| parent_overlay_id` | Per-epoch SipHash key of mempool reconciliation (`src/lotus_v2/set_reconciliation.cpp`) |
| `lotus.ava.treasury_contender` | BLAKE3 keyed with the label, zero-padded to 32 bytes, over `prev_block_hash \|\| CS(n) \|\| outputs` | Treasury contender ID (`src/avalanche/treasury.cpp`) |
| `Lotus/snowstorm/context`, `Lotus/snowstorm/short-id-key` | SHA-256 of `label \|\| tip \|\| height:u64` | Snowstorm per-tip keys (`src/node/snowstorm_policy.cpp`) |
| `Lotus/vmprofile` | Tagged BLAKE3 | VM profile digest reported to compilers (`src/lotus_v2/vm.cpp`) |
| `Lotus/txid/nonstructural` | Tagged BLAKE3 | Reserved name for a transaction with no structural identity |
| `Lotus/outpointkey` | Tagged BLAKE3 | Defined in the node (`src/lotus_v2/tagged_hash.cpp`) and not used |
| `Lotus/sim/placeholder` | Tagged BLAKE3 | Placeholder branch roots in simulation RPCs only |

## P2P message header

Rules: [Networking and sync](networking.md). Node: `CMessageHeader`, `src/protocol.h`; `V1TransportSerializer`, `src/net.cpp`.

28 bytes, then the payload.

| Offset | Field | Type | Bytes | Meaning |
| ---: | --- | --- | ---: | --- |
| 0 | `magic` | bytes | 4 | Network magic |
| 4 | `command` | ASCII | 12 | Message type, zero-padded |
| 16 | `length` | `u64` | 8 | Payload length |
| 24 | `checksum` | bytes | 4 | First four bytes of SHA-256(SHA-256(payload)) |

The magic for each network is in [network parameters](network-parameters.md#networks).

- A message a node did not ask for is at most 2 MiB (`MAX_PROTOCOL_MESSAGE_LENGTH`). A larger one is accepted only as the reply to a request the node sent.

## WebSocket message framing

Rules: [Networking and sync](networking.md#transports). Node: `src/net.h:795-801`, `src/net.cpp:1070-1160` and `:1206-1223` (framing); `src/net_websocket_codec.cpp:144-156` (compression); `src/protocol.cpp:225-276` (message ids).

### Message

A `p2p-lotus` message has no network magic, no length field and no checksum: the WebSocket message frames it.

| Field | Type | Bytes | Meaning |
| --- | --- | --- | --- |
| `id` | u8 | 1 | Message id from the table below. `0` means the type is given by name. |
| `name_length` | u8 | 1, only if `id = 0` | Length of the name, 1 to 12 |
| `name` | ASCII | `name_length`, only if `id = 0` | Message type; every byte in `0x20..0x7e` |
| `payload` | bytes | rest of the message | The message payload |

- An empty message, a name length of 0 or above 12, or a message shorter than its type closes the connection.
- An unknown id or a name with a byte outside `0x20..0x7e` is an invalid message type.
- Inside the node each message is held as `length:u64 LE || id || payload`; that length never crosses the wire.

### Compression

WebSocket compression of a `p2p-lotus` message:

| Frame bit | Meaning |
| --- | --- |
| none | Uncompressed. Messages under 64 bytes (`V2_COMPRESS_MIN`) are always sent this way. |
| `RSV1` | zstd frame in the connection's compression context |
| `RSV2` | zstd frame compressed independently of the connection, so one compressed copy serves every peer |

### Message ids

Ids are append-only: a slot is never reordered or reused.

| Ids | Messages |
| --- | --- |
| 1–10 | `version`, `verack`, `addr`, `addrv2`, `sendaddrv2`, `inv`, `getdata`, `merkleblock`, `getblocks`, `getheaders` |
| 11–20 | `tx`, `headers`, `block`, `getaddr`, `mempool`, `ping`, `pong`, `notfound`, `filterload`, `filteradd` |
| 21–30 | `filterclear`, `sendheaders`, `feefilter`, `sendcmpct`, `cmpctblock`, `getblocktxn`, `blocktxn`, `getcfilters`, `cfilter`, `getcfheaders` |
| 31–41 | `cfheaders`, `getcfcheckpt`, `cfcheckpt`, `avahello`, `avapoll`, `avaresponse`, `avaproof`, `getavaaddr`, `getavaproofs`, `avaproofs`, `avaproofsreq` |
| 42–46 | `avatreasury`, `avabatch`, `minedheader`, `sealedheader`, `sealedblock` |
| 47–49 | Unassigned |
| 50–57 | `getshorttx`, `shorttx`, `getutxoroots`, `utxoroots`, `getutxoshard`, `utxoshard`, `getblockundo`, `blockundo` |
| 58–60 | `sendinvshort`, `invshort`, `netsize` |

The Snowstorm messages `snowstorm`, `ssgetbody`, `ssbody` and `ssstate` have no id and are sent by name.

### Version message

Rules: [Handshake](networking.md#handshake). Node: `PROTOCOL_VERSION` / `MIN_PEER_PROTO_VERSION` in `src/node/protocol_version.h`; `PushNodeVersion` and `ProcessMessage` (`NetMsgType::VERSION`) in `src/net_processing.cpp`.

Protocol version **70018** requires every `version` payload (message id `1`) to carry the full field sequence ending with the active chain's 32-byte genesis block hash:

| Field | Type | Bytes | Meaning |
| --- | --- | ---: | --- |
| `version` | `i32` | 4 | Protocol version (`70018`; values `< 70018` disconnect) |
| `services` | `u64` | 8 | Sender's advertised service bits |
| `timestamp` | `i64` | 8 | Unix time in seconds (negative values clamped to `0`) |
| `addr_recv` | `u64 \|\| bytes[16] \|\| u16 BE` | 26 | Receiver's service bits, IPv6/IPv4-mapped address, and big-endian port |
| `addr_from` | `u64 \|\| bytes[16] \|\| u16 BE` | 26 | Sender's service bits, address, and big-endian port (ignored on receipt) |
| `nonce` | `u64` | 8 | Random self-connection nonce |
| `user_agent` | `Bytes(UTF-8)` | varies | Subversion string, up to `MAX_SUBVERSION_LENGTH` |
| `start_height` | `i32` | 4 | Sender's reported starting block height |
| `relay` | `u8` | 1 | Transaction relay flag (`0` or `1`) |
| `extra_entropy` | `u64` | 8 | Sender's extra nonce entropy |
| `genesis_hash` | `h32` | 32 | Active chain's genesis BlockID in digest order (mandatory) |

- All fields through `genesis_hash` are mandatory; truncating before or omitting `genesis_hash` disconnects the peer immediately (`peer_version_truncated` / `peer_version_missing_genesis`).
- `genesis_hash` is carried strictly inside the encrypted TLS or Tor P2P connection; no bytes outside TLS (ClientHello/ServerHello, SNI, ALPN, HTTP upgrade headers, or transport framing) are changed.
- On a `genesis_hash` mismatch, the node disconnects cleanly before sending its own `version`, sending `verack`, or updating `addrman` (`peer_genesis_mismatch`).

## Snowstorm messages

Integers are little-endian. `CS` is a canonical CompactSize; a non-minimal one is malformed. A message with trailing bytes is malformed. [Snowstorm](snowstorm.md) states what the messages do.

### snowstorm

A `snowstorm` message is one frame of at most 2,097,152 bytes. Every frame starts with an 82-byte header.

| Offset | Size | Field | Rule |
| ---: | ---: | --- | --- |
| 0 | 1 | `version` | 3. A frame of any other version is dropped |
| 1 | 1 | `kind` | 0–6 |
| 2 | 32 | `tip_context` | The sender's tip context |
| 34 | 8 | `epoch` | At least 1 |
| 42 | 32 | `prefix_root` | Root of the batches frozen before this epoch |
| 74 | 8 | `poll_id` | At least 1. A reply carries the id of the poll it answers |

A cell is 28 bytes: `count:i32`, `s1:u64`, `s3:u64`, `s5:u64`. A count may not be −2³¹.

| Kind | Name | Body after the header |
| ---: | --- | --- |
| 0 | `POLL` | `nonce[16]`, `root[32]`, `set_size:u64`, `mode:u8` (0 prefix, 1 probe), `n:u64`, `m:CS`, `cells[m]` |
| 1 | `REPLY_MATCH` | `proof[16]`; the frame is exactly 98 bytes |
| 2 | `REPLY` | `root_vote[32]`, `set_size:u64`, `excl_count:CS`, `exclusions[excl_count]:u64`, `m:CS`, `cells[m]` |
| 3 | `REPLY_DIFF` | `root_vote[32]`, `set_size:u64`, `basis_check:u64`, `missing:CS` and IDs, `wanted:CS` and IDs, `encoding:u8` (0 raw, 1 bitmap, 2 rank), `exclusion_count:CS`, `exclusion_bytes:CS`, payload |
| 4 | `REPLY_ABSTAIN` | `reason:u8`: 0 behind epoch, 1 prefix mismatch, 2 resource limited, 3 tip mismatch; the frame is exactly 83 bytes |
| 5 | `REPAIR_REQ` | `nonce[16]`, `root[32]`, `scope:u8` (0), `range_count:CS` (1–16), then `lo:u64`, `hi:u64` per range |
| 6 | `REPAIR_REPLY` | `root_vote[32]`, `range_count:CS` (1–16), then per range `count:u64`, `xor[16]`, `hash_count:CS` (at most 4), `tx_hash[32]` × `hash_count` |

- A prefix-mode `POLL` has `n` ≥ 1 and `m = n`. A probe-mode `POLL` has `n = 0` and 1 ≤ `m` ≤ 1 + ⌊log₂(`set_size` + 1)⌋, the cells at index 0 and at each 2ʲ − 1 ≤ `set_size`.
- Every cell count of a `POLL` is between 0 and `set_size`, and cell 0 holds exactly `set_size`. `set_size` is at most 262,112.
- Short-ID lists (exclusions, `missing`, `wanted`) are ascending and nonzero; `missing` and `wanted` are disjoint, and `excl_count` is at most `set_size`.
- `REPAIR_REQ` ranges are ascending and disjoint, with `lo` ≤ `hi`. A `REPAIR_REPLY` range carries hashes only when `lo = hi`.
- A frame holds at most 74,892 cells and 262,123 short IDs.
- A proof is SipHash-2-4 keyed by the poll's nonce over `domain:u8 || id:u64`: domains 0 and 1 make the match proof, domain 2 the `basis_check`.

### ssgetbody, ssbody, ssstate

| Message | Layout | Rule |
| --- | --- | --- |
| `ssgetbody` | `tip_context[32]`, `count:CS`, then `fetch_id:u64`, `short_id:u64` per entry | At most 256 entries |
| `ssbody` | `fetch_id:u64`, `status:u8`; status 0 is followed by the transaction, status 1 by nothing | Any other status is malformed |
| `ssstate` | `flags:u8`. Bit 0 `READY`: the sender has left initial block download. Bit 1 `EXCLUSIVE`: the sender takes transactions by reconciliation and wants no ordinary transaction announcements | Exactly 1 byte |

### sealedheader

`sealedheader` (id 45) is the 134-byte [block header](#header) followed by the coinbase transaction in its ordinary serialization. A receiver drops one larger than `MAX_COINBASE_BYTES` + 256 bytes before decoding it.

## Other formats

| Format | Page |
| --- | --- |
| Partially signed transactions | [PSBT profile](psbt.md) |
| Application message digest | [Message signing](message-signing.md) |
| Header history tree, full rules and proof checks | [Header history tree](state.md#header-history-tree) |
| Coin and transaction proofs | [Coin proofs](state.md#coin-proofs), [transaction membership and absence proof](blocks.md#transaction-membership-and-absence-proof) |
