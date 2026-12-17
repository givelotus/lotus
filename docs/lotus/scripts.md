# Scripts and opcodes

Every coin is spent, and every token minted, by running scripts in the Lotus VM: a deterministic, statically bounded stack machine with its own encoding, values and opcode table. This page defines how a script runs, every opcode, the signature rules, branch trees, the transaction-wide checks that run after the scripts, and how unassigned opcodes can be given meaning later. Prices are in [Costs and fees](costs-and-fees.md); byte layouts are in [Serialization formats](serialization.md).

## Execution model

The Lotus VM is not Bitcoin Script. Its programs, values and opcode bytes are its own, and there are no inherited edge cases.

- Each invocation runs with a main stack and an alternate stack of bounded byte strings.
- Before any instruction runs, the VM performs a bounded success scan ([Extension points](#extension-points)). If the scan finds an unassigned extension opcode, the invocation succeeds at once without initializing either stack.
- Otherwise the whole script, unexecuted arms included, is decoded into structured syntax of sequences, conditionals and loops. Malformed pushes and unmatched delimiters reject before execution starts.
- Because loops are statically bounded, the node computes a static upper bound on the charge before execution ([Costs and fees](costs-and-fees.md)). There is no runtime "out of gas" revert that forfeits fees.

### Invocation kinds

| Kind | `INVOCATIONKIND` | What it authorizes | Initial main stack | `BRANCHROOT` |
| --- | --- | --- | --- | --- |
| Spend | 1 | One branch of the selected path in a spent coin (`coin.paths[path_index][witness_index]`) | the ordered witness arguments | the proven branch root |
| Mint | 3 | A mint input (`input.flags = 0x03`) for a token tree; mint inputs resolve no spent coin | the witness arguments with the node-pushed positive mint delta (`Amount`) on top | the 32-byte `token_id` |

### Invocation context

Every execution has an immutable context:

- the core transaction, and complete witnesses if introspection exposes them;
- resolved coin records in input order;
- the chain domain;
- the invocation kind (spend or mint);
- the index of the input the script is running for;
- its path and branch indices in a spend, or its token ID and delta in a mint;
- the active leaf bytes and hash;
- the arguments.

Rules:

- No block-context field is available to opcodes ([Monotone script validity](#monotone-script-validity)).
- Undefined context reads reject.
- A mint script runs for its own mint input: INPUTINDEX returns that input's index and CHECKSIG uses the mint selector, never a spending input's context.

### Starting and finishing

- The success scan runs after the outer witness and proof checks. If it returns unconditional success, no VM stack is initialized or executed.
- Otherwise arguments initialize a fresh stack in wire order, last argument at top.
- In a mint invocation the node then pushes the positive delta. It is a validator-supplied value, not witness data. The token ID is read with BRANCHROOT.
- The alternate stack starts empty. Branch invocations share no mutable VM state.
- Normal execution succeeds if and only if no error occurred and at termination `main = [N(1)]` and `alt = []`.
- Arithmetic overflow, invalid operand encoding, invalid index and stack underflow reject.

### Cache equivalence

- Reference validation executes each invocation.
- An implementation may reuse a result only when all observable context and invocation inputs are equivalent and all proof and well-formedness checks still occur.
- The cache identity includes at least the actual leaf identity, the canonical argument vector, the invocation context, the resolved coins, the rule set and all observable transaction and block data.
- Hashing concatenated arguments without lengths is not a unique vector encoding. A root alone does not identify an executed MAST leaf, and TxID omits witness arguments.
- Invocation kinds carry unambiguous tags; input index zero is not a "pure" sentinel.
- The absence of OP_INPUTINDEX is not a purity proof: CHECKSIG, relative locks, implicit spent-coin fields, the active script, the mint context and introspection may depend on the invocation.
- Results are not reused across inputs: no closed opcode dependency analysis establishes that two invocations are equivalent.
- Cache identity and invalidation are daemon details, not a consensus hash formula.
- Static charges never shrink on hits.

### Monotone script validity

No opcode exposes block height, block timestamp or ancestor block hashes. A script's outcome depends only on the transaction, its resolved input coins, its read coins and `CHAINID`, so it cannot change as blocks arrive.

- Advancing the chain does not change script evaluation.
- Minimum locks, relative locks and coinbase maturity remain satisfied on chain extensions.
- A transaction can become unspendable when a block consumes one of its inputs or a reorganization removes its creating block. A reader likewise becomes invalid when a block spends a coin it reads; its scripts do not change.
- Reaching a coin's `expiration_height` invalidates nothing. The owner's spend stays valid, and an expired spend of the coin becomes valid and stays so on every extension.
- Admission checks whether the inputs are spendable at the next block height.
- The dust limit is the one contextual rule that can turn against a waiting transaction.
- A new block does not by itself call for script re-execution. Template builders still check inputs and aggregate fees against the candidate block's context, and assigning an extension point requires a script re-check.
- Block-dependent script operations (`OP_BLOCKHEIGHT`, `OP_BLOCKTIME`, `OP_BLOCKHASH`) and historical-state proof opcodes (`OP_UTXOPROOFVERIFY`) do not exist.

A script can require that a height or time has been reached by constraining TXLOCKTIME or the input's sequence, which the node enforces as minimum locks. This enables Dutch auctions and linear vesting curves over `TXLOCKTIME`. A script cannot require that a height or time has not yet passed. A certificate or quote that must stop working is instead tied to a coin and ends when that coin is spent, which is an ordinary input conflict.

### Covenant aggregation

- A companion must not treat another coin's branch commitment as proof that its invariant ran.
- An optimization of this kind would have to establish a consuming designated master, its selected path and executed leaf, a noncircular obligation to perform the invariant, and coverage of every companion and relevant output. The introspection surface does not give that proof, and Lotus has no Master/Companion shortcut.
- Repeated independent checks are valid.
- An output's covenant is preserved only if its spending program enforces the required successor policy; conservation alone does not preserve governance.

## Values and parsing

Stacks contain bounded byte strings. Every push, duplicate, move and concatenation must satisfy the element, count and total-byte limits ([VM limits](#vm-limits)) before mutation.

### Value kinds

| Value kind | Representation | Rules |
| --- | --- | --- |
| Byte strings | `0..MAX_ELEMENT_BYTES` raw bytes | General stack items (hashes, public keys, signatures, templates, serialized records). |
| Signed integer `N(x)` | `16..1024` bytes, little-endian two's complement | 128-bit baseline (`MIN_NUMERIC_BYTES = 16`) up to 8,192-bit big-int (`MAX_NUMERIC_BYTES = 1024`). Constants, counts, indices, values, Booleans and `LOG` push canonical 16-byte `int128`. |
| Unsigned integer `U(x)` | `0..1024` bytes, little-endian unsigned | Used by `ADDCARRY`, `SUBCARRY` and `MUL128_WIDE`; shorter operands zero-pad to `W = max(16, len(a), len(b))`, and results are `W`-byte unsigned limbs. |
| Canonical Boolean | Exact 16-byte `N(0)` or `N(1)` | All Boolean consumers (`IF`, `NOTIF`, `VERIFY`, `NOT`, `BOOLAND`, `BOOLOR`, `COND_BREAK`) reject any other byte string. Comparisons and signature checks always produce canonical Booleans. |

- Every 32-byte hash pushed onto the VM stack (`TXID`, `OUTPOINTTXID`, `CHAINID`, `BRANCHROOT`, `UTXOTOKENID`, `UTXOSTATEROOT`, `SIGHASH`, and hash opcodes) and inside serialized scripts, transactions, blocks, PSBT maps, Chronik binary Protobuf, wire messages, disk storage, keys, signatures, and addresses stays in raw digest order. Standalone hashes in text forms (RPC, REST, Chronik URLs and Proto3 JSON, WebSocket strings, logs, and `decodepsbt`) are byte-reversed; `preview.7` used digest order and live testnet switches via `rpc_genesis_byte_order` when upgraded.

### Push framing

| Bytes | Name | Effect |
| --- | --- | --- |
| `0x00` | `ZERO` | pushes canonical 16-byte `N(0)` |
| `0x01`–`0x4b` | `PUSH_1`–`PUSH_75` | push the next `n` bytes directly |
| `0x4c` | `PUSHDATA` | pushes a `CompactSize`-prefixed byte string, shortest prefix; valid **only** for length `0` or length `>= 76` (no legacy `PUSHDATA1`/`2`/`4`) |
| `0x4d` | `NEGATIVE_ONE` | pushes canonical 16-byte `N(-1)` |
| `0x4e`–`0x5d` | `ONE`–`SIXTEEN` | push canonical 16-byte `N(1)`..`N(16)` |

- Bytes `4d` and `4e` mean NEGATIVE_ONE and ONE; they have no legacy PUSHDATA meaning.
- A fixed-length push of sixteen bytes is allowed even if a constant opcode could produce the same stack item. Different programs have different commitments; canonical parsing does not imply a unique program for each computation.

### Decoding

- First perform the bounded success scan ([Success scan](#success-scan)).
- If it finds no unassigned success opcode, decode the entire script to structured syntax before execution, including unreachable regions.
- Malformed pushes and unmatched structures reject even in skipped code.
- Push data bytes are never opcodes.

## Opcode tables

Every byte not assigned an instruction in these tables is `OP_SUCCESS_N`, where N is its unsigned decimal byte value. An unassigned success opcode unconditionally succeeds for the entire invocation under the [success scan](#success-scan); it does not push true and continue. Each assigned byte has the semantics below.

- The [machine-readable opcode registry](tools/opcodes.json) owns byte assignments. These tables use the same names and bytes, and the structural checker verifies their agreement.
- The allocation groups literals, control, stack, bytes, arithmetic, cryptography, transaction/input/output introspection, and invocation/locks.
- It is deliberately incompatible with Bitcoin Script. Historical Bitcoin, Mitra and BIGINT assignments are not aliases, and unassigned gaps are not aliases for old instructions.
- NOP remains permanently a NOP.
- Template spellings may prefix `OP_`; that does not alter bytes.

### Literals (`00`–`5d`)

| Hex | Instruction | Stack effect / meaning (rightmost is top) |
| --- | --- | --- |
| 00 | ZERO | push N(0) |
| 01–4b | PUSH_n | push next n bytes, 1≤n≤75 |
| 4c | PUSHDATA | push Bytes payload; only length 0 or ≥76 |
| 4d | NEGATIVE_ONE | push N(−1) |
| 4e | ONE | push N(1) |
| 4f | TWO | push N(2) |
| 50 | THREE | push N(3) |
| 51 | FOUR | push N(4) |
| 52 | FIVE | push N(5) |
| 53 | SIX | push N(6) |
| 54 | SEVEN | push N(7) |
| 55 | EIGHT | push N(8) |
| 56 | NINE | push N(9) |
| 57 | TEN | push N(10) |
| 58 | ELEVEN | push N(11) |
| 59 | TWELVE | push N(12) |
| 5a | THIRTEEN | push N(13) |
| 5b | FOURTEEN | push N(14) |
| 5c | FIFTEEN | push N(15) |
| 5d | SIXTEEN | push N(16) |

### Control (`60`–`6d`)

| Hex | Instruction | Stack effect / meaning (rightmost is top) |
| --- | --- | --- |
| 60 | NOP | no effect; permanently no effect (not an extension point) |
| 61 | IF | pop Boolean; execute selected arm |
| 62 | NOTIF | IF with inverted Boolean |
| 63 | ELSE | structural alternate arm delimiter |
| 64 | ENDIF | structural conditional end |
| 65 | VERIFY | pop Boolean; false rejects |
| 66 | RETURN | reject when executed |
| 69 | ENUMERATE | pop N in 0..256; structured loop (use `TXINPUTCOUNT ENUMERATE` or `TXOUTPUTCOUNT ENUMERATE` to iterate inputs/outputs; `67` and `68` are unassigned `OP_SUCCESS_N`) |
| 6a | ENDENUMERATE | structural loop end |
| 6b | BREAK | `N(depth) → empty`: pop `N(depth)` (`1 ≤ depth ≤ active_loop_depth`) and exit `depth` enclosing active loops |
| 6c | EMITLOG | `item_1 ... item_k N(k) → empty` in off-chain simulation mode (e.g. `PICK(x) PICK(y) PICK(z) PUSH("required_output_template") 4 EMITLOG`); **consensus `OP_INVALID` on-chain** (rejects as soon as the instruction-boundary scan reaches it, unless an unassigned success byte earlier in the script has already made the invocation succeed; the entire `emit` statement including its operand pushes/picks is omitted by the compiler in production builds) |
| 6d | COND_BREAK | `Boolean(cond) N(depth) → empty`: pop `N(depth)` (`1 ≤ depth ≤ active_loop_depth`), then `Boolean(cond)`; if `cond` is `N(1)`, exit `depth` enclosing active loops; if `N(0)`, continue. The depth is checked on both outcomes |

### Stack (`70`–`81`)

| Hex | Instruction | Stack effect / meaning (rightmost is top) |
| --- | --- | --- |
| 70 | TOALTSTACK | main top moves to alternate top |
| 71 | FROMALTSTACK | alternate top moves to main top |
| 72 | 2DROP | a b → empty |
| 73 | 2DUP | a b → a b a b |
| 74 | 3DUP | a b c → a b c a b c |
| 75 | 2OVER | a b c d → a b c d a b |
| 76 | 2ROT | a b c d e f → c d e f a b |
| 77 | 2SWAP | a b c d → c d a b |
| 78 | DEPTH | push N(main item count before push) |
| 79 | DROP | x → empty |
| 7a | DUP | x → x x |
| 7b | NIP | a b → b |
| 7c | OVER | a b → a b a |
| 7d | PICK | pop numeric n; copy nth remaining item from top, top=0 |
| 7e | ROLL | pop numeric n; move nth remaining item to top |
| 7f | ROT | a b c → b c a |
| 80 | SWAP | a b → b a |
| 81 | TUCK | a b → b a b |

### Read coins (`85`–`86`)

| Hex | Instruction | Stack effect / meaning (rightmost is top) |
| --- | --- | --- |
| 85 | TXREADCOUNT | push N(number of read inputs) |
| 86 | READCOIN | `N(j) N(field) → item`: push field `field` of the coin read by read input `j` ([Read coins](#read-coins)) |

### Bytes (`88`–`97`)

| Hex | Instruction | Stack effect / meaning (rightmost is top) |
| --- | --- | --- |
| 88 | CAT | a b → a concatenated with b |
| 89 | SPLIT | bytes N(i) → bytes[0:i] bytes[i:] |
| 8a | NUM2BIN | N(x) N(width) → signed LE encoding of x at exact width |
| 8b | BIN2NUM | 0..1024 bytes interpreted signed LE → N(x) at width max(16, minimal_signed_width(x)); empty → N(0) |
| 8c | SIZE | bytes → bytes N(byte length) |
| 8d | INVERT | bytes → bitwise complement of every byte |
| 8e | AND | a b → bytewise a AND b (shorter operand zero-padded to max(len(a), len(b))) |
| 8f | OR | a b → bytewise a OR b (shorter operand zero-padded to max(len(a), len(b))) |
| 90 | XOR | a b → bytewise a XOR b (shorter operand zero-padded to max(len(a), len(b))) |
| 91 | EQUAL | a b → Boolean byte equality |
| 92 | EQUALVERIFY | EQUAL then VERIFY |
| 93 | LESSSWAP | a b → the same two items with the smaller one deeper and the larger on top, compared as unsigned little-endian integers |
| 94 | RAWLEFTBITSHIFT | bytes N(k) → fixed-width logical shift defined below |
| 95 | SLICE | bytes N(off) N(len) → bytes[off : off+len]; rejects if off < 0, len < 0, or off + len > len(bytes) |
| 96 | SPLICE | bytes repl N(off) N(len) → bytes[0:off] \|\| repl \|\| bytes[off+len:]; rejects if off < 0, len < 0, off + len > len(bytes), or len(bytes) − len + len(repl) > MAX_ELEMENT_BYTES |
| 97 | POPCOUNT | bytes → N(number of set bits in bytes); empty bytes → N(0); the result is a 16-byte N ([Bit count](#bit-count)) |

### Arithmetic (`98`–`b4`, `83`, `f9`, `fa`)

| Hex | Instruction | Stack effect / meaning (rightmost is top) |
| --- | --- | --- |
| 98 | 1ADD | N(a) → N(a+1), checked |
| 99 | 1SUB | N(a) → N(a−1), checked |
| 9a | NEGATE | N(a) → N(−a), checked |
| 9b | ABS | N(a) → N(abs(a)), checked |
| 9c | NOT | Boolean → inverted Boolean |
| 9d | 0NOTEQUAL | N(a) → Boolean(a≠0) |
| 9e | ADD | N(a) N(b) → N(a+b), checked |
| 9f | SUB | N(a) N(b) → N(a−b), checked |
| a0 | MUL | N(a) N(b) → N(a*b), checked |
| a1 | DIV | N(a) N(b) → N(trunc_toward_zero(a/b)) |
| a2 | MOD | N(a) N(b) → N(a−trunc_toward_zero(a/b)*b) |
| a3 | MULPOW2 | N(a) N(k) → checked a*2^k or truncating division |
| a4 | BOOLAND | Boolean a b → Boolean(a AND b) |
| a5 | BOOLOR | Boolean a b → Boolean(a OR b) |
| a6 | NUMEQUAL | N(a) N(b) → Boolean(a=b) |
| a7 | NUMEQUALVERIFY | NUMEQUAL then VERIFY |
| a8 | NUMNOTEQUAL | N(a) N(b) → Boolean(a≠b) |
| a9 | LESSTHAN | N(a) N(b) → Boolean(a<b) |
| aa | GREATERTHAN | N(a) N(b) → Boolean(a>b) |
| ab | LESSTHANOREQUAL | N(a) N(b) → Boolean(a≤b) |
| ac | GREATERTHANOREQUAL | N(a) N(b) → Boolean(a≥b) |
| ad | MIN | N(a) N(b) → N(min(a,b)) |
| ae | MAX | N(a) N(b) → N(max(a,b)) |
| af | WITHIN | N(x) N(lo) N(hi) → Boolean(lo≤x<hi) |
| b0 | ADDCARRY | U(a) U(b) N(c) → U_W((a+b+c) mod 2^(8W)) N(carry), W=max(16,len(a),len(b)) |
| b1 | SUBCARRY | U(a) U(b) N(c) → U_W((a−b−c) mod 2^(8W)) N(borrow), W=max(16,len(a),len(b)) |
| b2 | MUL128_WIDE | U(a) U(b) → U_W(high_W(a*b)) U_W(low_W(a*b)), W=max(16,len(a),len(b)) |
| b3 | LOG | N(x) → N(LOG2_Q64(x)), algorithm below |
| b4 | SQRT | N(x) → N(floor(sqrt(x))); x≥0 |
| 83 | MULMOD | N(a) N(b) N(m) → N_len(m)((a·b) mod m), the residue in [0, m); m ≤ 0 rejects ([Modular arithmetic](#modular-arithmetic)) |
| f9 | MODEXP | N(base) N(m) N(e) → N_len(m)(base^e mod m); m ≤ 0 or e < 0 rejects; the exponent is on top ([Modular arithmetic](#modular-arithmetic)) |
| fa | MODINV | N(a) N(m) → N_len(m)(a⁻¹ mod m), the x in [0, m) with a·x ≡ 1; m ≤ 0 or gcd(a, m) ≠ 1 rejects ([Modular arithmetic](#modular-arithmetic)) |

### Cryptography (`84`, `b5`–`c7`, `fd`, `fe`)

| Hex | Instruction | Stack effect / meaning (rightmost is top) |
| --- | --- | --- |
| 84 | SHA3_256 | bytes → SHA3-256(bytes), 32 bytes, FIPS 202 (padding `0x06 … 0x80`, [Keccak-256 and SHA3-256](#keccak-256)) |
| b5 | WOTS_PK | `sig msg pk_seed adrs_base N(params) → pk_out`: generic Winternitz one-time signature public-key recovery (`n` ∈ `{16, 32}` B), covering BIP 363 WOTS+C, BIP 363/FIPS-205 WOTS-TW, and 32-byte plain WOTS ([below](#hash-based-signature-primitives)) |
| b6 | TWEAK_MERKLE | `leaf auth_path pk_seed adrs_base N(params) → root`: bottom-up tweaked-node-hash indexed Merkle root recovery (`n` ∈ `{16, 32}` B, `0 ≤ k ≤ 255` siblings, optional leaf preimage hash) ([below](#hash-based-signature-primitives)) |
| b7 | KECCAK256 | bytes → Keccak-256(bytes), 32 bytes, with the original Keccak padding as Ethereum uses it, not SHA3-256 ([Keccak-256](#keccak-256)) |
| b8 | SHA256 | bytes → SHA256(bytes) |
| b9 | HASH256 | bytes → SHA256(SHA256(bytes)) |
| ba | BLAKE3 | bytes → unkeyed 32-byte BLAKE3(bytes), no application tag |
| bb | CHECKSIG | signature public_key → Boolean, the transaction message ([Signature messages](#signature-messages)); 64-byte signature = mode 00, 65-byte = explicit partial mode; any signature that does not verify pushes false; rule [below](#signature-results) |
| bc | CHECKSIGVERIFY | signature public_key → empty: CHECKSIG's check, and a signature that does not verify fails the script; may be checked in a batch |
| bd | CHECKDATASIG | signature message public_key N(algorithm) → Boolean, profile below; any signature that does not verify pushes false |
| be | LEAFHASH | script_bytes → `Leaf(script_bytes)`, 32 bytes |
| bf | NODEHASH | a b → `BranchNode(a,b)`, 32 bytes; a and b must each be exactly 32 bytes |
| c0 | MERKLEROOT_SORTED | leaf_hash proof_bytes N(hash_alg) → root_hash: bottom-up sorted-pair Merkle root, hash_alg in 0..3, 0≤k≤64 siblings |
| c1 | MERKLEROOT_INDEXED | leaf_hash key_bytes proof_bytes N(hash_alg) → root_hash: bottom-up key-bit-indexed Merkle root, hash_alg in 0..3, 1≤len(key_bytes)≤32, 0≤k≤8*len(key_bytes) siblings |
| c2 | SIGHASH | N(mode) → the 32-byte signing message for this invocation in that signing mode (0, 1 or 2); mode 2 errors when INPUTINDEX ≥ TXOUTPUTCOUNT |
| c3 | STATEHASH | item_1 ... item_k N(k) → Hash32 (`0 ≤ k ≤ 64`): canonical tuple state commitment `H_contractstate(CS(k) || CS(len(item_1)) || item_1 || ... || CS(len(item_k)) || item_k)`, item_k on top; comparable with `UTXOSTATEROOT`/`OUTPUTSTATEROOT` and the `STATEVERIFY` operand. `H_contractstate` is distinct from the block StateRoot's `H_state` |
| c4 | CHECKMULTISIG | bitfield sig_1 ... sig_m key_1 ... key_n N(m) N(n) → Boolean (`1 ≤ m ≤ n ≤ 64`): m signatures checked against the m keys the bitfield selects, in key order, each as CHECKSIG checks one; rule [below](#checkmultisig) |
| c5 | CHECKMULTISIGVERIFY | bitfield sig_1 ... sig_m key_1 ... key_n N(m) N(n) → empty: CHECKMULTISIG's checks, and a signature that does not verify fails the script; may be checked in a batch |
| c6 | CHECKDATASIGVERIFY | signature message public_key N(algorithm) → empty: CHECKDATASIG's checks, and a signature that does not verify fails the script; profiles 0 and 2 may be checked in a batch, 1, 3, and 7 to 9 later in parallel, 4 to 6 inline |
| c7 | SMT_ROOT | leaf32 key32 mask32 siblings → root32: 256-level sparse Merkle tree root using tagged BLAKE3 (`Lotus/smt-node`) with canonical empty-sibling rejection; fixed 515 `cu` |
| fd | CHECKDATAMULTISIG | bitfield sig_1 ... sig_m message key_1 ... key_n N(m) N(n) N(algorithm) → Boolean (`1 ≤ m ≤ n ≤ 64`): m signatures of one 32-byte message checked against the m keys the bitfield selects, all under one `CHECKDATASIG` profile, each as CHECKDATASIG checks one; rule [below](#checkdatamultisig) |
| fe | CHECKDATAMULTISIGVERIFY | bitfield sig_1 ... sig_m message key_1 ... key_n N(m) N(n) N(algorithm) → empty: CHECKDATAMULTISIG's checks, and a signature that does not verify fails the script; deferred as CHECKDATASIGVERIFY defers its profile |

### Transaction (`c8`–`cf`)

| Hex | Instruction | Stack effect / meaning (rightmost is top) |
| --- | --- | --- |
| c8 | TXVERSION | push transaction version |
| c9 | TXINPUTCOUNT | push the number of inputs that are not reads (`OP_INPUTS`) |
| ca | TXOUTPUTCOUNT | push output count (`OP_OUTPUTS`) |
| cb | TXMINTCOUNT | push the number of mint inputs (flags `03`) |
| cc | TXLOCKTIME | push 56-bit lock_value as N |
| cd | TXLOCKKIND | push absolute lock_kind |
| ce | TXID | push ChainID-bound core TxID |
| cf | CHAINID | push the immutable 32-byte chain identifier |

### Inputs and spent coins (`d0`–`df`)

| Hex | Instruction | Stack effect / meaning (rightmost is top) |
| --- | --- | --- |
| d0 | INPUTINDEX | push the index of the input this script is running for: the spend input in a spend, the mint input in a mint |
| d1 | INPUTFLAGS | i → flags |
| d2 | OUTPOINTTXID | i → prev_txid |
| d3 | OUTPOINTINDEX | i → prev_index |
| d4 | INPUTSEQUENCENUMBER | i → sequence |
| d5 | INPUTPATHINDEX | i → selected path of spend input i |
| d6 | UTXOVALUE | i → resolved coin value |
| d7 | UTXOTOKENID | i → resolved asset ID (`0x00..00` for native XPI, or 32-byte `token_id`) |
| d8 | UTXOBRANCHCOUNT | i → resolved branch count |
| d9 | UTXOBRANCH | i k → resolved branch[k] |
| da | UTXOPATHCOUNT | i → resolved path count |
| db | UTXOPATH | i p → canonical Vec(CS(branch_index)) bytes |
| dc | UTXOOUTPUT | i → complete serialized Output bytes (use `INPUTINDEX UTXOOUTPUT` for active incoming vout) |
| dd | UTXOREQUIRESBRANCH | i root → Boolean: every path of resolved coin i includes a branch equal to root |
| de | UTXOFLAGS | i → resolved coin flags (symmetric with `OUTPUTFLAGS` `e0`) |
| df | INPUTWITNESSARG | i w a → bytes: push argument `a` of witness `w` of input `i` (enables cross-input state preimage inspection in N-to-1 stateful merges without $O(N^2)$ witness duplication) |

### Outputs, assets and state (`e0`–`ef`)

| Hex | Instruction | Stack effect / meaning (rightmost is top) |
| --- | --- | --- |
| e0 | OUTPUTFLAGS | j → output flags (`0x01` `HAS_TOKEN`, `0x02` `IS_BURN`, `0x04` `HAS_STATE`) |
| e1 | OUTPUTVALUE | j → output value |
| e2 | OUTPUTTOKENID | j → output asset ID (`0x00..00` for native XPI, or 32-byte `token_id`) |
| e3 | OUTPUTBRANCHCOUNT | j → output branch count |
| e4 | OUTPUTBRANCH | j k → output branch[k] |
| e5 | OUTPUTPATHCOUNT | j → output path count |
| e6 | OUTPUTPATH | j p → canonical Vec(CS(branch_index)) bytes |
| e7 | OUTPUTRECORD | j → complete serialized Output bytes |
| e8 | OUTPUTREQUIRESBRANCH | j root → Boolean: every path of output j includes a branch equal to root |
| e9 | OUTPUTEXCLUSIVEBRANCH | j root → Boolean: output j has a path consisting of that branch alone, and every other path of output j also includes it |
| ea | OUTPUTCONTINUESBRANCH | j new_root → Boolean: spend-only; output j has the exact same paths and branches as the spent coin (INPUTINDEX), except the active invocation's BRANCHROOT is replaced by new_root (branch roots within an output stay distinct) |
| eb | ENFORCEOUTPUT | `[N(output_index)] [Hash32(expected_state)] [root_k ... root_0] [N(expected_value)] template_bytes N(claim_amount) → empty`: find every output matching the binary `OutputTemplate` (bracketed operands are present only when the template asks for them), reject if none matches, and record the claim and, for a state-constraining template, the state authorization for the [deferred checks](#deferred-checks) |
| ec | TXTOKENBALANCE | `Bytes32(asset_id) → N(total_in) N(total_out)`: push transaction-wide sum of input values and sum of output values for `asset_id` (`0x00..00` for native XPI, or 32-byte `token_id` for tokens) in $O(1)$ from `PreparedVmTransaction` |
| ed | STATEVERIFY | `Hash32(expected_state) → empty`: spend-only; require `(coin[INPUTINDEX].flags & 0x04) != 0` (`HAS_STATE`) and immediately verify `expected_state == coin[INPUTINDEX].state_root` in $O(1)$; the static size pass pops the root at its slot's bound and pushes nothing ([transfer rules](#transfer-rules), owner decision 2026-12-14) |
| ee | UTXOSTATEROOT | `i → Hash32`: push the 32-byte `state_root` of resolved coin `i` (or `0x00..00` if `(coin[i].flags & 0x04) == 0`) |
| ef | OUTPUTSTATEROOT | `j → Hash32`: push the 32-byte `state_root` of output `j` (or `0x00..00` if `(output[j].flags & 0x04) == 0`) |

### Invocation, locks and two-byte opcodes (`f0`–`f6`, `ff`)

| Hex | Instruction | Stack effect / meaning (rightmost is top) |
| --- | --- | --- |
| f0 | ACTIVEBYTECODE | push exact active script bytes |
| f1 | INVOCATIONKIND | push 1 for spend, 3 for mint, the same numbers as input flags |
| f2 | BRANCHROOT | push the 32-byte root the active script was proven against: the branch root in a spend, the token ID in a mint |
| f3 | CHECKLOCKTIMEVERIFY | N(kind) N(bound) → empty, absolute transaction lock check |
| f4 | CHECKSEQUENCEVERIFY | N(kind) N(bound) → empty, current consuming input's relative lock check |
| f5 | ACTIVEBRANCHINDEX | push N(k), the branch slot index `0..3` in the resolved coin (`coin.paths[path_index][witness_index]`) for a spend invocation, or N(−1) in a mint invocation |
| f6 | ACTIVEWITNESSINDEX | push N(witness_index), the position of the active witness within the selected path for a spend invocation, or N(0) in a mint invocation, whose authorization is its single branch witness |
| ff | EXT2 | two-byte opcode prefix: consumes the following selector byte `ext_op` (`00`–`ff`) to form a 16-bit opcode `ff00`–`ffff`; unassigned `ff <ext_op>` pairs are `OP_SUCCESS_EXT_N` |

### BLS12-381 (`f7`–`f8`)

| Hex | Instruction | Stack effect / meaning (rightmost is top) |
| --- | --- | --- |
| f7 | BLS_G1_MSM | p_1 s_1 ... p_k s_k N(k) → G1 point (`1 ≤ k ≤ 64`): the 48-byte compressed sum s_1·p_1 + ... + s_k·p_k; each p_i a 48-byte compressed G1 point, each s_i a 32-byte unsigned little-endian scalar below r ([BLS12-381](#bls12-381)) |
| f8 | BLS_PAIRING_CHECK | a_1 b_1 ... a_k b_k N(k) → Boolean (`1 ≤ k ≤ 16`): whether e(a_1, b_1) · ... · e(a_k, b_k) is one; each a_i a 48-byte G1 point, each b_i a 96-byte G2 point |

### Unassigned bytes

246 bytes are assigned, including `EMITLOG` `0x6c` as `OP_INVALID` and `EXT2` `0xff`. The 10 single-byte success opcodes are:

```text
5e 5f 67 68 6e 6f 82 87 fb fc
```

- The suffix N is decimal: byte 5e is `OP_SUCCESS_94`.
- A new opcode avoids bytes that name a legacy opcode a working legacy script can contain. A P2SH coin spent through the legacy bridge reveals its legacy redeem script as the input's script, and the transaction's static charge prices it as a VM script; a legacy hashlock `SHA256 <h> EQUAL` would be priced as whatever `87` names. So `MODEXP` and `MODINV` are `f9` and `fa`, which name no legacy opcode, and `MULMOD` is `83`, legacy `INVERT`, which no legacy script that runs contains.
- All 256 two-byte opcodes `ff00`–`ffff` are unassigned; two-byte sequence `ff 00` is `OP_SUCCESS_EXT_0` (`0xff00`).

## Arithmetic and byte semantics

Arithmetic is checked: an operation that cannot produce its exact result at the permitted width rejects.

### Index and width checks

- PICK/ROLL require `0≤n<remaining_stack_size`; SPLIT requires `0≤i≤len(bytes)`.
- SLICE requires `off >= 0`, `len >= 0`, and `off + len <= len(bytes)`, returning `bytes[off : off+len]`.
- SPLICE requires `off >= 0`, `len >= 0`, `off + len <= len(bytes)`, and `len(bytes) - len + len(repl) <= MAX_ELEMENT_BYTES`, returning `bytes[0:off] || repl || bytes[off+len:]`.
- NUM2BIN width must be 0..MAX_ELEMENT_BYTES and x must fit its signed width; zero width accepts only zero. Larger widths sign-extend.
- BIN2NUM accepts `0..1024` bytes (`MAX_NUMERIC_BYTES = 1024`), sign-extending or compacting redundant sign bytes to width `max(16, minimal_signed_width(x))` and never silently truncating input.
- Decode an unsigned byte string as a nonnegative N by appending a zero sign byte before BIN2NUM where needed.
- Bitwise `AND`, `OR`, and `XOR` automatically zero-pad the shorter operand to `max(len(a), len(b))` (accelerated with 16-byte SIMD NEON/SSE2 chunks in the native evaluator).

### Checked arithmetic

- Signed numeric operands `N(x)` have byte width `16 <= len <= 1024` (8,192-bit big-ints over 64-bit / 128-bit limbs).
- Unary arithmetic (`1ADD`, `1SUB`, `NEGATE`, `ABS`, `SQRT`) preserves operand width `len(a)` and rejects overflow at that width.
- Binary `ADD`, `SUB`, `DIV`, `MOD`, `MIN`, `MAX` operate at `W = max(len(a), len(b))` and reject overflow at `W`.
- `MUL` widens when necessary to `max(W, minimal_signed_width(a * b))` up to `MAX_MUL_BYTES = 2048` bytes. So 16-byte products that fit `int128` remain 16 bytes, and a product overflows only beyond 2,048 bytes or when narrowed with `NUM2BIN`.
- DIV and MOD reject zero divisor and the minimum-int/−1 overflow at width `W`.
- NEGATE/ABS of minimum-int at width `len(a)` reject.
- `ADDCARRY`, `SUBCARRY`, and `MUL128_WIDE` accept `0..1024`-byte unsigned operands, automatically zero-padding shorter operands to `W = max(16, len(a), len(b))`.
- The carry input must be `N(0)` or `N(1)`, and borrow is one iff `a < b + c`.

### Shifts

- RAWLEFTBITSHIFT interprets bytes as unsigned little-endian, retains the original byte length and discards shifted-out bits.
- Positive k shifts left; negative k shifts right; abs(k)≥8*length returns all-zero bytes of the same length.
- Handle minimum-int k by comparison, not an overflowing signed absolute operation.
- MULPOW2 uses signed mathematical a at width `W = len(a)`, preserves no discarded high bits on multiplication, and truncates division toward zero.
- For nonzero a, `k >= 8*W` or signed overflow at width `W` rejects; a=0 returns zero. For `k <= -8*W` the division result is zero.
- Intermediate host shifts by their type width are never the definition.
- There is no separate right-shift opcode: RAWLEFTBITSHIFT with a negative k is the logical right shift, with the same width and zero-fill rules. The compiler's `bit_shr(value, k)` emits it with the count negated. A second byte would duplicate a rule the engine already has (decision of 2026-12-15).

### Bit count

- POPCOUNT counts the set bits of every byte of its operand, of any length up to MAX_ELEMENT_BYTES, so its result is at most 65,536 and always a 16-byte N. It reads bytes, not numbers: a 16-byte N(−1) has 128 set bits.
- It is one opcode because counting bits otherwise takes a loop of shifts, masks and additions; emulated, a count costs about 56,000 `cu` (contract-gap review of 2026-12-15). A count is the core of bitmap votes and bitfield quorums.

### Keccak-256

- KECCAK256 (`b7`) is Keccak-256 as Ethereum uses it: the Keccak-f[1600] sponge with rate 1,088 bits and capacity 512 bits, padding `0x01 … 0x80`. Keccak-256 of the empty string is `c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470`.
- SHA3_256 (`84`) is FIPS 202 SHA3-256: the same Keccak-f[1600] sponge with standard SHA-3 padding `0x06 … 0x80`, so the two differ on every input. SHA3-256 of the empty string is `a7ffc6f8bf1ed76651c14756a061d662f580ff4de43b49fa82d80a4b80f8434a`. Both opcodes have the same static charge (`3 + 16/KiB`). Nothing else from the SHA-3 family (no SHAKE, no other digest lengths) is assigned.
- It is provided for Ethereum compatibility: addresses (the last 20 bytes of Keccak-256 of the 64-byte uncompressed key), `personal_sign` and typed-data digests, and Ethereum's Merkle–Patricia proofs. Lotus's own hashes remain BLAKE3 and SHA-256.
- It is not a Merkle-root `hash_alg`: selectors 0 to 3 are closed and anything else is a script error, so a fifth selector would be a new rule, not a free slot.

### BLS12-381

BLS_G1_MSM and BLS_PAIRING_CHECK are the two operations a pairing-based proof check needs: Groth16 and PLONK verifiers, KZG polynomial-commitment openings (EIP-4844 blobs among them) and aggregate checks over keys and signatures already on the curve. The curve is BLS12-381 with the group order r = `0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001`.

- **Points** are in the compressed Zcash/IETF encoding. G1: 48 bytes, x big-endian, with three flags in the top bits of the first byte: `0x80` compressed (must be set), `0x40` the point at infinity, `0x20` the sign of y (set when y is the larger of y and p − y). G2: 96 bytes, x = x0 + x1·u written x1 then x0, the flags in the first byte of x1; the sign of y = y0 + y1·u is that of y1, or of y0 when y1 is zero.
- **Decoding is strict.** A point must have its exact length and the compressed flag, every coordinate must be below p, x must give a point on the curve (E for G1, its twist E' for G2), and the point must be in the subgroup of order r. The point at infinity has one encoding: `c0` then zeros; with the sign flag, or any other bit, it is malformed. No encoding is ever reduced or corrected. Anything else is a script error, not a false result.
- **Scalars** are exactly 32 bytes, unsigned little-endian, and below r. A scalar of r or more is a script error: the opcode never reduces it, so one value has one encoding.
- **BLS_G1_MSM** decodes every term before it adds any, so a malformed term is an error wherever it stands. A term with the point at infinity or a zero scalar contributes nothing. The result is canonical; a sum of zero is the point at infinity, `c0` then 47 zero bytes.
- **BLS_PAIRING_CHECK** decodes every pair first. A pair with the point at infinity on either side contributes one. The result is true when the product of the pairings (Miller loops, then one final exponentiation) is one, false otherwise; a well-formed input never fails the script, as with the [plain signature checks](#signature-results). There is no VERIFY form: `BLS_PAIRING_CHECK VERIFY` does it.
- **Counts.** N(k) on top must be in range (1..64 terms, 1..16 pairs), else a script error; then 2k items must be on the stack. The count also prices the opcode: when it is a constant pushed by the immediately preceding instruction the charge is for k, otherwise for the most ([cost schedule](costs-and-fees.md#cost-schedule)). 16 pairs covers Groth16 (4 pairs), a KZG opening (2) and batches of several.
- **Negation** of a point is its sign flag flipped: XOR with the single byte `0x20`. XOR zero-pads the shorter operand at its end, so `point 0x20 XOR` flips the first byte's sign bit and keeps the other bytes. A point at infinity has no sign; flipping it gives a malformed encoding. A Groth16 check, `e(-A, B) e(alpha, beta) e(L, gamma) e(C, delta) == 1`, therefore needs no curve arithmetic beyond the two opcodes, and neither does a KZG opening `e(C - y·G1 + z·pi, G2) e(-pi, [tau]G2) == 1`, where `-G1` is a constant.
- **Not included.** There is no G1 addition, G2 arithmetic, field arithmetic, hash-to-curve or BLS signature opcode. BLS signatures (as Ethereum consensus uses them) need hashing a message to G2 by the IETF hash-to-curve method, which is out of scope; a check over an already-hashed point is a pairing check. Addition is a multiplication by one-scalar terms.

Decisions (owner, 2026-12-15) and their reasons:

- Two opcodes, at bytes `f7` and `f8`: a multi-scalar multiplication and a pairing-product check are enough for every verifier above, and further opcodes would add consensus code without a use.
- Compressed points only: they are what proofs and keys are published in, they halve the bytes a script carries, and one encoding per point keeps scripts and their hashes canonical.
- Little-endian scalars, as every number in Lotus; the EIP-2537 vectors were adapted from big-endian.
- Subgroup checks on every point, including G1, because the pairing is only defined there and a point off the subgroup can make a forged proof verify.
- Malformed input is a script error and a well-formed failing check is false, the [signature rule](#signature-results).
- The node uses blst (0.3.17); the reference model and the compiler's VM implement the rules independently (py_ecc, @noble/curves) and are checked against the same vectors: the EIP-2537 vectors of go-ethereum, the Ethereum consensus BLS vectors and adversarial cases (tools/lotus-v2-reference/vectors/gen_bls12_381_vectors.py).

### Modular arithmetic

- MULMOD, MODEXP and MODINV take signed numbers `N` of 16 to 1,024 bytes, like every other arithmetic opcode, and return the **mathematical residue** in `[0, m)` (Euclidean), whatever the operands' signs: −3 · 5 mod 7 is 6, not −1. Unsigned-only operands were the alternative; signed operands with a nonnegative result keep one number encoding across the arithmetic group, let a script reduce a difference without first making it positive, and match what `pow` and `%` give in Python and what field arithmetic means. The rule is the same in the node, the reference and the compiler.
- The modulus must be positive: `m ≤ 0` is a script error. `m = 1` gives 0 for every input, including `0⁰` and the inverse of 0.
- The result is written at the modulus's width, `len(m)` bytes: a residue below `m` always fits. So the bound of the result is the bound of `m`, and two residues under the same modulus compare equal byte for byte.
- MODEXP's exponent must be nonnegative (a negative exponent is a script error; use MODINV for inverses). `0⁰ mod m` is `1 mod m`: 1, or 0 when `m = 1`. The operands are `base m e`, exponent on top, so that a constant exponent is the instruction just before the opcode and is charged at its actual bit length ([Static size pass](#static-size-pass)).
- MODINV is a script error when no inverse exists, that is when `gcd(a mod m, m) ≠ 1`; this includes `a ≡ 0` for `m > 1`.
- They are opcodes because a modular multiply is otherwise `MUL` then `MOD`, which builds and divides a double-width product and charges both, and because big-integer modular multiplication is the operation hardware can later accelerate (Montgomery or Barrett reduction, dedicated multipliers) without a rule change. RSA-2048 verification with e = 65537 drops from 5,625 to 2,050 `cu`.
- There is no ADDMOD or SUBMOD. MULMOD reduces operands of any sign and size, so field additions and subtractions can stay unreduced (plain `ADD`, `SUB`) until the next multiplication; measured on a BN254 Fp2 multiplication (Karatsuba, three products, five additions) under the approved schedule, deferring the reductions costs 517 `cu` against 640 `cu` for reducing after every addition, the most an ADDMOD could save. The same holds for BLS12-381 (612 against 792) and secp256k1 (534 against 665).

### LOG and SQRT

LOG returns the following fixed algorithm, **not a claim of exact real logarithm rounding**.

1. Require x>0.
2. Let e=floor(log2(x)) determined by bit length, and let `k = max(127, e)`; `z = x * 2^(k - e)`. Initialize f=0.
3. Repeat exactly 64 times: `t = floor(z * z / 2^k)`; `bit = 1` if `t >= 2^(k+1)`, else `0`; `z = floor(t / 2)` if `bit = 1` else `t`; `f = 2 * f + bit`.
4. Return 16-byte `N(e * 2^64 + f)`.

SQRT is the largest nonnegative integer r with `r * r <= x`, returned at the input's byte width `len(x)`. Implementations may use any equivalent bounded algorithm (such as Newton-Raphson `isqrt`). Monetary consensus need not use these script opcodes to implement its own recurrence.

## Control flow

Control flow is structured: there are conditionals and bounded loops, and no dynamic jumps, recursion, or script-generated executable code.

### Grammar

- A sequence consists of ordinary instructions, `IF sequence [ELSE sequence] ENDIF` (or NOTIF), and `ENUMERATE sequence ENDENUMERATE`.
- Constructs must nest properly; crossing a loop delimiter with an unmatched conditional rejects at decode time.
- At most two nested loop nodes are permitted on any syntax path, including skipped arms. All combinations, including inputs × outputs, are allowed.
- A separate fixed parameter (`MAX_AST_DEPTH`) bounds conditional/AST nesting.
- Code without an unassigned success opcode is decoded once, including skipped regions. Pushed data is not decoded as instructions.
- IF consumes one canonical Boolean only when executed.
- Underflow/runtime operand errors in unexecuted code do not occur; its syntax/opcodes are nevertheless checked and charged conservatively.

### Loops

- `ENUMERATE` (`0x69`) pops a canonical numeric bound `0 <= bound <= 256` once on entry.
- Iterating over all inputs or outputs uses `TXINPUTCOUNT` (`0xc9`) `ENUMERATE` `...` `ENDENUMERATE` (`0x6a`) or `TXOUTPUTCOUNT` (`0xca`) `ENUMERATE` `...` `ENDENUMERATE`. Both counts are capped at 256, so one loop always covers the whole transaction.
- Each iteration pushes `N(index)` from zero upward, evaluates its body, then advances; the body may consume or leave that index like any stack value.
- Bound zero does not evaluate the body.

### BREAK and COND_BREAK

Define evaluation results `Continue`, `ExitLoops(d)`, or `Error`.

- `BREAK` (`0x6b`) pops `N(depth)` (`1≤d≤active_loop_depth`) and produces `ExitLoops(d)`.
- `COND_BREAK` (`0x6d`) pops `N(depth)`, checks it the same way, then pops `Boolean(cond)`. It produces `ExitLoops(d)` when `cond == N(1)` and returns `Continue` when `cond == N(0)`.
- `cond N(d) COND_BREAK` behaves as `cond IF N(d) BREAK ENDIF` except that a bad depth errors on both outcomes; it saves one byte and the conditional frame.
- Sequence/conditional nodes immediately propagate `ExitLoops(d)`.
- A loop receiving `ExitLoops(1)` terminates and returns `Continue`; receiving `ExitLoops(d>1)` terminates and returns `ExitLoops(d−1)`. This specifies conditional-frame unwinding without byte-offset guesses.
- All existing stack effects persist. No `BREAK` signal may escape the top-level sequence.
- `BREAK` and `COND_BREAK` are ordinary instructions in the decode grammar. An out-of-range depth, a non-Boolean `cond`, or either opcode outside a loop errors when that instruction executes, while one in a skipped conditional arm or zero-iteration loop does not itself reject. The containing syntax must still decode and nest correctly.
- These semantics are not replaced by assumptions about C++ pointer arithmetic.

### EMITLOG

`EMITLOG` (`0x6c`) is a simulation-only structured event opcode (`item_1 ... item_k N(k) → empty`).

- In `sim_bytecode`, the compiler lowers an `emit` statement by pushing its arguments (via `PICK` for stack references, `PUSH` for constants, or arbitrary expressions) followed by the topic/event tag and `N(k)`.
- `EMITLOG` pops `N(k)` and all `k` items, giving the entire `emit` statement a net stack delta of `0` (`+(k+1) - (k+1) = 0`). Arguments can be assembled in any standardized order expected by wallet event handlers without contorting the contract's working stack.
- When compiling production on-chain `bytecode`, the compiler omits the entire `emit` statement (both its operand `PICK`/`PUSH` instructions and `EMITLOG`), preserving the exact same stack layout before and after.
- On-chain, `EMITLOG` is **permanently `OP_INVALID`** (never `OP_SUCCESS_N`). It rejects when the scan reaches it, so a later success byte, a skipped arm or an earlier RETURN cannot hide it; only an unassigned success byte before it ends the scan first (`src/lotus_v2/vm.cpp`).

## Introspection

Lotus provides covenant and state primitives directly in the VM, so scripts do not parse transaction bytes.

### Indices and results

- Indices/results are N values; hashes/outpoints/scripts remain bytes.
- Token ID reads zero only for native coins.
- Every index and integer result must be representable and checked before access.
- Returned serialized outputs/paths and active bytecode must fit the element limit; using such an opcode on a larger object errors. This does not make the underlying output invalid by itself.
- Length-aware costs charge bounded serialization/copy work.
- There is no introspection of other invocations' successful execution, mutable VM state, signature arguments or TxHash. The core witness binding in the TxID is not such an opcode.
- Proofs against the coin tree are not available in script: proving against a moving global `UtxoRoot` inside script would create TOCTOU races, letting a valid transaction become invalid as blocks arrive ([Monotone script validity](#monotone-script-validity)). Contracts authenticate their own internal sets and key-value maps with `MERKLEROOT_SORTED` (`0xc0`), `MERKLEROOT_INDEXED` (`0xc1`), and `SMT_ROOT` (`0xc7`).

### Read coins

A read input ([Transactions](transactions.md#read-inputs)) gives scripts one more coin to look at. Read coins have their own index space, `0 .. TXREADCOUNT − 1`, in wire order: read `j` is input `TXINPUTCOUNT + j` on the wire. No other opcode sees them. `TXINPUTCOUNT`, `INPUTINDEX`, `d1`–`df`, `ee`, `TXTOKENBALANCE` and the deferred checks count and index the other inputs only, so a script written without reads in mind is not changed by them.

`READCOIN` (`0x86`) pops `field`, then `j`, and pushes:

| `field` | Item | Type |
| ---: | --- | --- |
| 0 | coin flags | N |
| 1 | value | N |
| 2 | asset ID: 32 zero bytes for native XPI, else the `token_id` | 32 bytes |
| 3 | `state_root`, or 32 zero bytes when the coin has no state | 32 bytes |
| 4 | branch count | N |
| 5–8 | branch `field − 5`; an error when it is not below the branch count | 32 bytes |
| 9 | path count | N |
| 10 | the coin's complete serialized `Output` | bytes |
| 11 | the read's `prev_txid` | 32 bytes |
| 12 | the read's `prev_index` | N |

- `j` at or above `TXREADCOUNT`, or any other `field`, is a script error.
- A read coin is authenticated by what no one else can forge: its token ID, minted only under the token's mint script. Its value, branches, paths and state can be copied into a coin anyone makes, and its outpoint shows only which coin was read. A contract that trusts a read coin checks field 2 first.
- A read coin is always in the coin set of the block's parent, so a script sees no coin of its own block and no coin that has been spent. An oracle publishes a price by spending its previous price coin into a new one; a transaction that reads the old one is invalid from the block that spends it, so a stale price cannot be used ([Monotone script validity](#monotone-script-validity) holds: a read script's result depends only on the transaction and the read coins, which are fixed; whether the read coins exist is a contextual check like a spend's).
- The static size pass pushes 16 bytes for `TXREADCOUNT`. For `READCOIN` it pushes 16 bytes when the preceding instruction is a literal field 0, 1, 4, 9 or 12, 32 bytes for a literal field 2, 3, 5–8 or 11, and the element limit otherwise.
- Node: `ReadCoinField`, `src/lotus_v2/vm.cpp`.

### Mint invocations

- A mint is an input (flags `03`), so a mint script has an input position like any other and INPUTINDEX returns it.
- A mint input resolves no coin: UTXO-prefixed reads at a mint input's index error, and a script that scans inputs tests INPUTFLAGS first. A mint, coinbase or out-of-range index errors for the UTXO form.
- A mint invocation receives the rest of its context on the stack instead of through context-only opcodes: after the witness arguments are pushed, the node pushes the positive mint delta as N, so it is on top.
- The token ID is not pushed: in a mint it is the root the script was proven against, which BRANCHROOT returns in any invocation.
- Each asset's total is at most `MAX_MONEY` ($2^{62}$ atoms), so a positive token delta fits N. A mint script must consume the delta.
- This stack shape is not a security boundary between mint and spend scripts; they must be kept in separate trees ([Mint and spend scripts share one leaf function](#mint-and-spend-scripts-share-one-leaf-function)).

### Branch requirement checks

BRANCHROOT lets a script name the tree it belongs to without containing its own hash. UTXOREQUIRESBRANCH (`0xdd`) and OUTPUTREQUIRESBRANCH (`0xe8`) answer, in one operation, whether a policy makes a given tree mandatory.

- The result is true iff the root operand is exactly 32 bytes, the coin/output is spendable (`path_count >= 1`, i.e. `(flags & 0x02) == 0`), and every path contains at least one branch index whose root equals it.
- Because branch roots are distinct within an output, at most one index k has that root, and the result equals: k exists and bit k is set in the intersection of all path index sets.
- With the output bounds ([Transactions](transactions.md)), each path is a 4-bit mask and these checks are pure $O(1)$ bitmask operations.
- Together they let a covenant require that a successor output stays under its own rules for any policy shape, using a single loop over outputs. Walking paths and their entries in script would need three nested loops, which the loop rules forbid.

### Burn outputs under introspection

For a pruneable burn/commitment output (`(flags & 0x02) != 0`):

| Opcode | Result |
| --- | --- |
| `OUTPUTFLAGS` | `0x02` (native) or `0x03` (token) |
| `OUTPUTPATHCOUNT` | `0` |
| `OUTPUTBRANCHCOUNT` | `1..MAX_OUTPUT_BRANCHES` |
| `OUTPUTBRANCH(j, k)` | the $k$-th 32-byte commitment word or Merkle root |
| `OUTPUTPATH` | errors (out of range) |
| `OUTPUTREQUIRESBRANCH`, `OUTPUTEXCLUSIVEBRANCH`, `OUTPUTCONTINUESBRANCH` | `false` (`N(0)`), because the output has no spend paths |

### SIGHASH

- SIGHASH takes the signing mode as an operand and pushes the [signing message](#signature-messages) for that mode: 0 everywhere, 1 or 2 only in a spend invocation.
- Any other value, a partial mode in a mint invocation, or mode 2 when `INPUTINDEX >= TXOUTPUTCOUNT` errors.
- A script may fix the mode with a constant or take it from a witness argument so the signer chooses.
- This lets an ECDSA or Ed25519 policy checked with CHECKDATASIG bind its signature to the same intent as CHECKSIG in any of the three modes, without one opcode per mode and without reconstructing hidden witness-plan fields in Script.

### Lock checks

- CHECKLOCKTIMEVERIFY accepts kind 1 or 2 and nonnegative bound: require tx.lock_kind=kind and tx.lock_value≥bound.
- CHECKSEQUENCEVERIFY accepts kind 1 (height) or 2 (512-second units), bound 0..65535: require the current spend's enabled relative lock of that kind and encoded delay≥bound.
- Both consume their operands.
- The transaction's own lock checks ([Transactions](transactions.md)) enforce the actual candidate context.
- Mint context may use the absolute check but not the input-relative check.

## Output covenants

OUTPUTREQUIRESBRANCH proves that a root is present on every path of an output and says nothing about what else is there. That is right when the holder is meant to add branches of their own, as with a token's rules. It is not enough when a script creates a coin for someone else or continues a contract: a spender could satisfy it and still require a further branch on every path, one only they can satisfy or one nobody can, leaving the coin held hostage or burned.

### Exclusive branch

OUTPUTEXCLUSIVEBRANCH (`0xe9`) closes that for single-branch continuation. It is true exactly when both hold for output j:

1. Some path consists of the single branch whose root equals `root`. The coin can therefore always be spent by satisfying that branch alone.
2. Every other path also includes that branch. No path lets anyone spend without it.

Other paths that pass are only stricter versions of the first and add no way to spend. The root operand must be exactly 32 bytes.

### Branch continuation

When a coin carries multiple branches that must all be preserved across a state transition, `OUTPUTEXCLUSIVEBRANCH` does not apply, because the continuing path intentionally requires multiple branches (`AND` composition). Examples are a token coin carrying both the token's mandatory rules branch and a stateful limit-order, auction or vault branch, or an output combining an owner branch with a rate-limiting covenant branch. Verifying that every other branch and path is unchanged would otherwise require loops in Script.

`OUTPUTCONTINUESBRANCH` (`ea`) handles both single-branch and multi-branch state transitions in one operation:

- It is defined only in spend invocations (`INVOCATIONKIND == 1`); executing it in a mint invocation (`INVOCATIONKIND == 3`) is a script error.
- It pops `new_root` (which MUST be exactly 32 bytes, else error) and output index `j` (which MUST satisfy `0 <= j < TXOUTPUTCOUNT`, else error).
- Let `coin` be the resolved coin of the current spend input (`INPUTINDEX`), and let `k = paths[path_index][witness_index]` be the unique branch index in `coin.branches` of the active invocation's `BRANCHROOT` (also exposed directly via `ACTIVEBRANCHINDEX` `0xf5`).
- It pushes `N(1)` (`true`) iff:
  1. `output[j].paths == coin.paths` (the output has the exact same path count and the exact same branch-index vectors in every path as `coin`), and
  2. `len(output[j].branches) == len(coin.branches)`, `output[j].branches[k] == new_root`, and for every `m != k` (`0 <= m < len(coin.branches)`), `output[j].branches[m] == coin.branches[m]` (which by the distinct-branch rule is already guaranteed not to collide with `new_root` on any valid output).
- Otherwise it pushes `N(0)` (`false`).
- Passing `BRANCHROOT` as `new_root` checks that output `j` has the exact same branches and paths as the spent coin without modification.
- With the output bounds, the node evaluates `OUTPUTCONTINUESBRANCH` in $O(1)$ by comparing at most six path masks and at most four 32-byte branch roots.

### Contract state

An output with `HAS_STATE` (flag `0x04`) carries a single 32-byte `state_root` ([Output](serialization.md#output)). Wrapping an asset creates a separate Vault UTXO (holding the underlying asset under `branches[1] = VaultABI` and `state_root = STATEHASH(...)`) and mints a fresh receipt token UTXO (`branches[0] = OwnerCheckSig`), so each stateful UTXO only ever has a single `state_root`.

- `STATEHASH` (`0xc3`) computes the canonical domain-separated tuple commitment `H_contractstate(...)` over `0..64` stack items.
- `<expected_state> STATEVERIFY` (`0xed`) pops the 32-byte `expected_state` (typically computed from witness arguments via `STATEHASH`), requires `(coin[INPUTINDEX].flags & 0x04) != 0` (`HAS_STATE`), and immediately verifies `expected_state == coin[INPUTINDEX].state_root` in $O(1)$.
- `UTXOSTATEROOT` (`0xee`) and `OUTPUTSTATEROOT` (`0xef`) read the 32-byte `state_root` of any coin or output (or `0x00..00` when `HAS_STATE` is unset).
- `ENFORCEOUTPUT` (`0xeb`) with `state_mode != 0` requires every output the template matches to carry `HAS_STATE` with exactly the expected root, and the invocation records a state authorization for those outputs.
- After all inputs succeed, the transaction rejects if any `HAS_STATE` output lacks an authorization ([State-output authorization](#state-output-authorization)), so no output can carry state that no input or mint script vouched for.

### Output templates

`ENFORCEOUTPUT` (`0xeb`) matches outputs against a binary `OutputTemplate`. All integers are little-endian; CompactSize is shortest-form. A truncated template, trailing bytes or any violated rule below is a script error.

| Order | Field | Present | Meaning |
| --- | --- | --- | --- |
| 1 | `flags:u8` | always | the modes below |
| 2 | `template_value:u64` | iff `value_mode` is `01` or `10` | |
| 3 | `template_token_id:h32` | iff `token_mode` is `10` | |
| 4 | `branch_count:u8` | always | `0..4` (`MAX_OUTPUT_BRANCHES`); `0` places no requirement on the count, otherwise the output has exactly that many branches |
| 4 | `branch_mask:u16` | always | slots pinned to roots in the template |
| 4 | `branch_stack_mask:u16` | always | slots pinned to roots popped from the stack |
| 4 | `state_mode:u8` | always | `0..2`, below |
| 4 | `output_mode:u8` | always | `0..2`, below |
| 5 | `template_state_root:h32` | iff `state_mode == 1` | |
| 6 | `template_output_index:u16` | iff `output_mode == 1` | |
| 7 | roots | always | `popcount(branch_mask)` roots of 32 bytes, in ascending slot order |
| 8 | `paths: Vec(Vec(CS(branch_index)))` | iff `paths_mode == 01` | within the output caps |

Flags:

- Bits 0..1 `value_mode`: `00` any value; `01` EXACT, `value == template_value`; `10` MIN, `value >= template_value`; `11` FROM_STACK, `value == expected_value` popped from the stack (`0..2^64-1`).
- Bits 2..3 `token_mode`: `00` any asset; `01` native only; `10` EXACT, `token_id == template_token_id`, where an all-zero `template_token_id` means native only; `11` SELF, the output carries the token whose ID is the active branch root (`BRANCHROOT`; in a mint, the token being minted).
- Bits 4..5 `paths_mode`: `00` OMIT, every pinned root must be required on every path (`OUTPUTREQUIRESBRANCH`), except on a burn output, where pins are compared by slot only; `01` EXPLICIT, `paths` equal the template's paths exactly; `10` INHERIT, spend-only, `paths` and the branch count equal the spent coin's, and every unpinned slot equals the coin's root unless bit 7 is set; `11` is invalid.
- Bit 6 `burn`: the output's `IS_BURN` must equal this bit. A burn template may not use INHERIT, and under EXPLICIT its path list must be empty.
- Bit 7 `wildcard`: under INHERIT, unpinned slots may hold any root.

Branch, state and output fields:

- The two masks may not overlap, and with a nonzero `branch_count` neither may set a bit at or above it.
- A pinned slot must exist on the output and hold that root.
- `state_mode`: `0` the output must not carry `HAS_STATE`; `1` it carries `HAS_STATE` with `state_root == template_state_root`; `2` likewise with `expected_state` popped from the stack (exactly 32 bytes). An all-zero expected state is an error in either form.
- `output_mode`: `0` any output; `1` only output `template_output_index`; `2` only the output whose index is popped from the stack. An index out of range is an error.

Stack:

- ENFORCEOUTPUT pops `claim_amount` (`0..2^64-1`), then `template_bytes`.
- It then pops, in this order, only what the template asks for: `expected_value` (FROM_STACK), one 32-byte root per `branch_stack_mask` bit from the highest slot down (so a script pushes them in ascending slot order), `expected_state` (`state_mode == 2`), and the output index (`output_mode == 2`).
- It pushes nothing.

Records, not allocation:

- The opcode computes the set M of outputs in range that match every template rule. An empty M is a script error, including for a zero claim.
- Otherwise the invocation records the claim `(claim_amount, M)`, and, when `state_mode != 0`, a state authorization of every output in M.
- It does not pick an output, so its result never depends on the order in which inputs run.
- After all inputs succeed, the [deferred checks](#deferred-checks) require that every `HAS_STATE` output is authorized and that the recorded claims can be assigned to their matching outputs without any output receiving more than its value.
- Many claims may share one output up to its value, so N-to-1 consolidations work, and a read-only assertion claims `0`.
- A script that needs the index of a specific output should select it with `output_mode` and read its other fields directly.
- ENFORCEOUTPUT costs its operands plus a flat amount per transaction output, whatever the template matches. The flat amount pays for the scan and for the claim's edges in the feasibility check, at most one per output; the coefficient is in [Costs and fees](costs-and-fees.md).

### Simulation of output templates

When a wallet simulates a transaction to discover what outputs, locks and funding inputs it needs, `tx.outputs` has not been populated yet. If `ENFORCEOUTPUT` ran as a strict rejection check during that simulation, it would fail on the first output requirement before the transaction could be built.

- In `sim_bytecode`, the compiler lowers `enforce_output(role, template, claim_amount)` to implicitly emit a `"lotus.output.draft"` `EMITLOG` carrying the `role` label, `template_bytes`, any `FROM_STACK` value/branch/state_root, and `claim_amount`.
- In off-chain simulation mode (`EvaluateVmSimulated`), if no draft output matches an `ENFORCEOUTPUT` whose `output_mode` is `0`, the simulator appends a draft output built from the template (free branch slots get placeholder roots for the wallet to fill) and records the claim against it rather than failing.
- Simulation results never enter consensus. The completed transaction is checked against the strict consensus evaluator before signing.

## Branch trees

A branch commits to an owner's binary tree of scripts. A spend reveals one script and proves its membership; the tree is unordered.

The leaf and node hashes are in [branch trees](serialization.md#branch-trees).

### Membership proofs

- Start with `r=Leaf(script)`; for each supplied sibling in bottom-up order set `r=Node(r,sibling)`; require `r == expected_branch_root`.
- Zero siblings is the one-leaf case, using exactly the same leaf hash.
- Proof length is bounded (64 siblings, [Transactions](transactions.md)) and all supplied hashes are charged. No unverified tree metadata enlarges that bound.
- This is unordered membership: there is no leaf index, direction mask, method index, hidden leaf-count claim or hidden uniqueness claim.
- A branch commits to an owner's binary tree, not a numbered method table. It does not prove leaf count or uniqueness of hidden leaves.
- Wallets may use a deterministic construction convention, but validators cannot enforce hidden-tree properties from one inclusion proof.
- Adding a method generally changes the branch root and address. Domain separation does not preserve addresses across contract refactors.
- Distinct tags remove structural ambiguity in hash inputs under the hash security assumptions; they do not make hash collisions mathematically impossible.
- Transaction order and state-key direction MUST NOT use this sorted-child operation. An ordered transaction vector and an authenticated key/value map have different proof obligations from branch membership, and a branch-membership proof is not reused as either.
- Scripts and their proofs are checked against the resolved coin's roots (or the mint's token ID) before script execution. Even an `OP_SUCCESS_N` invocation requires a valid membership proof.

### Mint and spend scripts share one leaf function

Spend and mint invocations use the same leaf function, so any leaf of a tree can be proven in either kind of invocation. How a token keeps them apart is in [separate mint and spend trees](tokens.md#separate-mint-and-spend-trees).

### Wallet tree construction

Wallets build trees reproducibly as follows. This is a wallet convention, not a property enforceable from a single proof.

1. Sort the distinct leaf hashes as unsigned little-endian integers, ascending.
2. Split a list of n>1 at the greatest power of two less than n.
3. Build each half recursively; each child pair is sorted at hashing.

An owner may commit any other finite binary tree. Duplicated leaves or alternative shapes provide no independent authorization and receive no accounting discount.

### Data and Merkle roots in branches

The three ways an output carries data or Merkle roots in `branches` (burn commitment, data branch and data leaf) are in [carrying data on outputs](transactions.md#carrying-data-on-outputs). A burn output's value is never claimable by miners as fees, and `value = 0` is valid on one.

### Tree-hash opcodes

LEAFHASH and NODEHASH compute the branch-tree leaf and node hashes exactly as consensus does when it checks a membership proof. The domain tag, the leaf or node marker, the length framing of a leaf, and the ordering of a node's two children are all applied by the opcode. A script supplies only the script bytes, or the two child hashes.

- Everyone who computes these hashes, wallet, node and script alike, uses the same tagged functions; there is no untagged form.
- LEAFHASH does not parse its operand as a script; any byte string up to MAX_ELEMENT_BYTES is accepted.
- Each is charged as one hash over its operands at their size bounds.
- With them a script can build the root of a branch tree from its parts and compare it with BRANCHROOT, or require it on an output through OUTPUTREQUIRESBRANCH, OUTPUTEXCLUSIVEBRANCH, OUTPUTCONTINUESBRANCH or ENFORCEOUTPUT.
- Because `H_name(x) = BLAKE3(ASCII(tag) || 00 || x)` uses a plain ASCII prefix before unkeyed `BLAKE3` ([Tagged-hash labels](serialization.md#tagged-hash-labels)), any script can compute any tagged hash (`H_txid`, `H_inputcore`, `H_output`, `H_coinentry`, `H_merkleidx`, etc.) in three instructions (`<"Lotus/...\x00"> SWAP CAT BLAKE3`) without a separate opcode per domain tag.
- Combined with `MERKLEROOT_INDEXED` (`hash_alg = 0`), a script can prove any input or output of a parent or injected transaction (`OUTPOINTTXID(i)`) in $O(\log N)$ space.
- Leaf and node type bytes are application-level inputs, independent of BLAKE3's internal flags.

### Merkle root opcodes

For contracts that maintain large internal sets, allowlists, or key-value maps, prove inputs or outputs of parent/injected transactions (`OUTPOINTTXID(i)`), or verify cross-chain SPV proofs, three opcodes fold a multi-level Merkle path in one instruction. `MERKLEROOT_SORTED` and `MERKLEROOT_INDEXED` take an explicit `N(hash_alg)` selector (`0..3`, a constant pushed just before the opcode, as for `CHECKDATASIG`); `SMT_ROOT` fixes tagged BLAKE3 (`Lotus/smt-node`) over 256 levels with a bitmask compressing empty subtrees.

`MERKLEROOT_SORTED` (`0xc0`): stack `leaf_hash proof_bytes N(hash_alg) → root_hash`.

- Require `len(leaf_hash) == 32`, `len(proof_bytes) == 32 * k` for an integer `0 <= k <= 64`, and `hash_alg in 0..3`; any other operand length or selector value is a script error.
- Initialize `acc = leaf_hash`. For step `s = 0 .. k - 1`, let `sib = proof_bytes[32*s : 32*(s+1)]`, and let `(lo, hi) = (acc, sib)` if `acc <= sib` (unsigned little-endian 256-bit comparison, as in `BranchNode` and `LESSSWAP`) else `(sib, acc)`:
  - `hash_alg == 0` (Lotus Tagged BLAKE3): `acc = H_branch(01 || lo || hi)` (`BranchNode(acc, sib)`)
  - `hash_alg == 1` (Raw BLAKE3): `acc = BLAKE3(lo || hi)`
  - `hash_alg == 2` (SHA256): `acc = SHA256(lo || hi)`
  - `hash_alg == 3` (HASH256 / Double-SHA256): `acc = SHA256(SHA256(lo || hi))`
- Push the 32-byte `acc`. When `k == 0` (`proof_bytes` is empty), returns `leaf_hash` unchanged.
- Static cost is charged from the size bound `floor(bound(proof_bytes) / 32)` capped at 64 hashes and the hash cost of `hash_alg` (or `max(C_blake3, C_hash256)` when `hash_alg` is non-constant).

`MERKLEROOT_INDEXED` (`0xc1`): stack `leaf_hash key_bytes proof_bytes N(hash_alg) → root_hash`.

- Require `len(leaf_hash) == 32`, `1 <= len(key_bytes) <= 32`, `len(proof_bytes) == 32 * k` for an integer `0 <= k <= 8 * len(key_bytes)`, and `hash_alg in 0..3`; any other operand length or selector value is a script error.
- Initialize `acc = leaf_hash`. For step `s = 0 .. k - 1` (from the leaf bottom-up toward the root):
  - Let `bit = (key_bytes[s // 8] >> (s % 8)) & 1` (least-significant-bit first) and `sib = proof_bytes[32*s : 32*(s+1)]`.
  - Let `(l, r) = (acc, sib)` if `bit == 0` else `(sib, acc)`:
    - `hash_alg == 0` (Lotus Tagged BLAKE3): `acc = H_merkleidx(01 || u16(s) || l || r)` (`IndexedNode(s, l, r)`, [Indexed tree](serialization.md#indexed-tree))
    - `hash_alg == 1` (Raw BLAKE3): `acc = BLAKE3(l || r)`
    - `hash_alg == 2` (SHA256): `acc = SHA256(l || r)`
    - `hash_alg == 3` (HASH256 / Double-SHA256): `acc = SHA256(SHA256(l || r))`
- Push the 32-byte `acc`. When `k == 0`, returns `leaf_hash` unchanged.
- Because step `s` uses bit `s` of `key_bytes` (`(index >> s) & 1`), `hash_alg == 0` directly matches `IndexedTreeRoot` (`InputsRoot`, `OutputsRoot`, `CoinsRoot`). This enables $O(\log N)$ verification of any input or output of an injected/parent transaction (`OUTPOINTTXID(i)`), while `hash_alg == 3` directly matches Bitcoin, BCH and Lotus Legacy bottom-up `HASH256` Merkle trees.
- Because `MERKLEROOT_INDEXED` returns the computed root rather than asserting equality, a single `proof_bytes` witness argument supports both membership/non-membership checks and atomic in-place updates. The contract calls it with `(old_leaf_hash, key_bytes, proof_bytes, hash_alg)` to verify against the current map root, and with `(new_leaf_hash, key_bytes, proof_bytes, hash_alg)` to compute the updated map root for `OUTPUTCONTINUESBRANCH` (`ea`) or `ENFORCEOUTPUT` (`eb`).

`SMT_ROOT` (`0xc7`): stack `leaf32 key32 mask32 siblings → root32`.

- Require `len(leaf32) == 32`, `len(key32) == 32`, `len(mask32) == 32`, and `len(siblings) == 32 * popcount(mask32)`; any other operand length is a script error. There is no popcount cap: all 256 siblings occupy 8,192 bytes, which equals `MAX_ELEMENT_BYTES`.
- Tagged hashes use the standard Lotus tagged-hash framing `TaggedHash(tag, payload) = BLAKE3(ASCII(tag) || 0x00 || payload)` (the same framing as `Lotus/contractstate`), with domain labels:
  - `Lotus/smt-node` — internal SMT nodes computed by `SMT_ROOT`.
  - `Lotus/smt-key` — recommended domain-separation tag for contracts deriving 32-byte SMT keys.
  - `Lotus/smt-leaf` — recommended domain-separation tag for contracts hashing present leaf payloads into 32-byte leaves.
- Define the 256-entry empty-subtree table `EMPTY_SMT_NODE[0..255]`:
  - `EMPTY_SMT_NODE[0] = 0x00..00` (32 zero bytes).
  - For `s = 0 .. 254`: `EMPTY_SMT_NODE[s + 1] = TaggedHash("Lotus/smt-node", 0x01 || u8(s) || EMPTY_SMT_NODE[s] || EMPTY_SMT_NODE[s])`.
- Initialize `acc = leaf32` and sibling cursor `i = 0`. For level `s = 0 .. 255` (bottom-up from leaf `s = 0` to root `s = 255`, matching `MERKLEROOT_INDEXED`):
  - Let `key_bit(s) = (key32[s // 8] >> (s % 8)) & 1` (`0` = `acc` left, `1` = `acc` right) and `mask_bit(s) = (mask32[s // 8] >> (s % 8)) & 1`.
  - Siblings in `siblings` are ordered in ascending level order of set bits in `mask32`:
    - If `mask_bit(s) == 0`, let `sib = EMPTY_SMT_NODE[s]`.
    - If `mask_bit(s) == 1`, let `sib = siblings[32*i : 32*(i+1)]` and increment `i`. **Canonicality check:** if `sib == EMPTY_SMT_NODE[s]`, reject as a script error.
  - Let `(l, r) = (acc, sib)` if `key_bit(s) == 0` else `(sib, acc)`.
  - `acc = TaggedHash("Lotus/smt-node", 0x01 || u8(s) || l || r)`.
- Push the 32-byte `acc`.
- **Leaf convention and domain separation:** Leaves are 32 bytes, where `0x00..00` represents an absent entry. Contracts must domain-separate present leaves (for example with `TaggedHash("Lotus/smt-leaf", payload)` or `LEAFHASH`) so no present leaf can collide with the absent sentinel or internal nodes.
- **Rationale:** `MERKLEROOT_INDEXED` requires 8 KiB (~16,000 `cu` in wire bytes) for a 256-level sparse proof, whereas `SMT_ROOT` compresses empty subtrees via `mask32` to a few hundred bytes for a fixed `515 cu` (`3 + 2 * 256`). Atomic key-value updates call `SMT_ROOT` twice with the same `(key32, mask32, siblings)` — once with `old_leaf32` and once with `new_leaf32` — for ~1,030 `cu`.
- Static cost is fixed at `515 cu`; the static size pass result bound is `32`.

### Hash-based signature primitives

Two generic opcodes support post-quantum hash-based signatures in Lotus Script—including both stateful and stateless BIP 363 (SHRINCS) paths and bare Winternitz one-time keys—without freezing a draft signature scheme into genesis consensus. Both take a compact `N(params)` bitfield on top of the stack (canonical VM `Numeric`, `16..1,024` B little-endian two's complement, non-negative; emit `PUSH_16` when `params > 16` so the static size pass recognizes it via `LiteralValue(previous)`). Any reserved bit, out-of-range field, or malformed operand length is a consensus script error.

`WOTS_PK` (`0xb5`): stack `sig msg pk_seed adrs_base N(params) → pk_out`.

- `params` (bits `0..24`; bits `25..127` must be `0`):
  - `hash_alg` (bits `0..1`): `0` = SHA-256, `1` = BLAKE3, `2..3` = error.
  - `n_code` (bit `2`): `0` = `n = 16` bytes, `1` = `n = 32` bytes.
  - `w_code` (bits `3..4`): `0` = `b = 2` ($w = 4$), `1` = `b = 4` ($w = 16$), `2` = `b = 8` ($w = 256$), `3` = error (`b | 8` always holds).
  - `mode` (bits `5..6`): `0` = tweaked WOTS-TW (checksum), `1` = tweaked WOTS+C (constant-sum), `2` = plain untweaked WOTS (checksum; requires `n_code == 1` to avoid $2^{64}$ untweaked 16-byte collision breaks), `3` = error.
  - `adrs_mode` (bits `7..8`): `0` = untweaked (valid iff `mode == 2`), `1` = BIP 363 tweaked (`pk_type = hash_type + 1`, `grind_type = hash_type + 6`), `2..3` = error.
  - `target_sum` (bits `9..24`): unsigned integer in `[1, L*(w-1) - 1]` when `mode == 1`, `0` otherwise.
- Chain counts: `len1 = (8 * n) / b`; `L = len1` for `mode == 1`, or `L = len1 + ceil(bit_length(len1 * (w - 1)) / b)` for `mode ∈ {0, 2}`.
- Operand lengths:
  - `mode == 2` (untweaked): `len(pk_seed) == 0`, `len(adrs_base) == 0`, `len(msg) == 32`, `len(sig) == L * 32`.
  - `mode == 0` (tweaked WOTS-TW): `len(pk_seed) == n`, `len(adrs_base) == 22`, `adrs_base[14..21] == 0^8`, `adrs_base[9] <= 254`, `len(msg) == n`, `len(sig) == L * n`.
  - `mode == 1` (tweaked WOTS+C): `len(pk_seed) == n`, `len(adrs_base) == 22`, `adrs_base[14..21] == 0^8`, `adrs_base[9] <= 249`, `len(msg) == 32`, `len(sig) == 2 + L * n`.
- `base_2b(x, b, out_len)` extracts `out_len` unsigned `b`-bit digits MSB-first from `x` (`out_len * b == 8 * len(x)` for all valid parameters). Let `H_n(x)` be `sha256(x)[:n]` or `blake3(x)[:n]`, and `seed_pad = pk_seed || 0^(64 - n)` (cached midstate for SHA-256; pre-compressed Block 0 for BLAKE3).
  - For `mode ∈ {0, 2}`, compute `msg_idx = base_2b(msg, b, len1)`, `cs = len1*(w-1) - sum(msg_idx)`, `cs_idx[len2 - 1 - i] = (cs >> (b * i)) & (w - 1)`, `indexes = msg_idx + cs_idx`.
  - For `mode == 1`, compute `hashed = H_n(seed_pad || adrs_base[0..8] || u8(adrs_base[9] + 6) || msg || 0^8 || sig[0:2])` and `indexes = base_2b(hashed, b, L)`; if `sum(indexes) != target_sum`, fail with script error.
  - For each chain `i in 0..L-1`, iterate `j in indexes[i] .. w - 2` (`H_n(node)` if untweaked; `H_n(seed_pad || adrs || node)` with `adrs[14..17] = be32(i)`, `adrs[18..21] = be32(j)`, and `adrs[10..13]` preserved verbatim if tweaked), then compress all `L` tips (`H_n(tips)` if untweaked; `H_n(seed_pad || pk_adrs || tips)` with `pk_adrs[9] = adrs_base[9] + 1`, `pk_adrs[14..21] = 0^8`, `pk_adrs[10..13]` preserved if tweaked) and push the `n`-byte `pk_out`.

`TWEAK_MERKLE` (`0xb6`): stack `leaf auth_path pk_seed adrs_base N(params) → root`.

- `params` (bits `0..4`; bits `5..127` must be `0`): `hash_alg` (bits `0..1`: `0` = SHA-256, `1` = BLAKE3), `n_code` (bit `2`: `0` = 16 B, `1` = 32 B), `adrs_mode` (bit `3`: `0` = FXMSS prefix-update `start_height = u8(adrs_base[0])`, `start_index = be64(adrs_base[1..8])`; `1` = XMSS/FORS payload-update `start_height = be32(adrs_base[14..17])`, `start_index = be32(adrs_base[18..21])`), `hash_leaf` (bit `4`: `1` = first apply `H_n(seed_pad || adrs_base || leaf)`).
- Require `len(leaf) == n`, `len(pk_seed) == n`, `len(adrs_base) == 22`, `len(auth_path) % n == 0`, `k = len(auth_path) / n <= 255`, and no height overflow (`start_height + k <= 255` for `adrs_mode == 0`; `uint64(start_height) + k <= UINT32_MAX` for `adrs_mode == 1`).
- If `hash_leaf == 1`, set `node = H_n(seed_pad || adrs_base || leaf)`, else `node = leaf`. When `k == 0`, push `node` directly. Otherwise, for `j in 0..k-1`, let `right = ((start_index >> j) & 1) == 1`, update `adrs` height to `start_height + j + 1` and index to `start_index >> (j + 1)`, set `node = H_n(seed_pad || adrs || (right ? sibling || node : node || sibling))`, and push the `n`-byte `node`.

**Stateful hash-based wallet hazards on Lotus:** These apply to SHRINCS wallets built on `CHECKDATASIG` algorithms 7–9 as much as to scripts built from these primitives ([SHRINCS wallets](#shrincs-wallets)). Reusing a WOTS+C leaf (`w=16, L=32, S=240`) on two distinct messages reduces 2-signature `H_grind` forgery to a median of $2^{38.6}$ SHA-256 hashes (5th percentile $2^{31.7}$, seconds on a single GPU)—far faster than Lotus's 2-minute block interval—and the leak occurs on the wire regardless of which conflicting transaction wins a Snowstorm vote. Wallets MUST persist state increments before signing (store-then-sign), re-broadcast only persisted raw signed transaction bytes (never rebuild/re-sign with a changed lock height), verify UTXO inclusion proofs against PoW `utxo_root` when reading on-chain counters remotely, and default to the stateless fallback path on seed restore (or apply a skip-ahead margin $M \ge 16$). See `docs/lotus/research/pq-hash-signatures-design.md` for full wallet patterns and analysis.

### LESSSWAP

LESSSWAP is a general ordering operation on byte strings. It reads each operand as an unsigned little-endian integer, so the last byte is the most significant, which is the byte order of every integer in this specification and the order branch-tree nodes use.

- Operands may be any length up to MAX_ELEMENT_BYTES; a shorter one is treated as zero-extended, and if the two are then numerically equal the shorter is the smaller.
- It leaves the smaller deeper and the larger on top, so a following CAT yields `smaller || larger`. Identical operands are left as they are.
- NODEHASH and MERKLEROOT_SORTED order their operands themselves and do not need it; LESSSWAP is for contracts that keep sorted structures of their own.
- The numeric comparisons apply only to N values.

## Signatures

Signatures cover a fixed-size message built from the transaction's commitments; witness arguments, signatures included, are never signed. The byte layouts of the operand, selectors and preimages are in [Signing messages](serialization.md#signing-messages).

### Resolved coins and CoinsRoot

Signers authorize the resolved input policies and the exact scripts and proofs committed in `InputsRoot` (`TxID`), not just the resulting outputs. A coinbase runs no script, so none of the following is defined for it. `CoinsRoot` is the indexed tree over one `CoinEntry` per input that is not a read ([Signing messages](serialization.md#signing-messages)).

- `InputsRoot` already commits, in input and selected-path order, to each spend input's `CS(path_index)` and `Vec(CoreWitness)` and each mint input's `CoreWitness`.
- Together with `CoinsRoot`, this fixes the resolved coin's `branches` and `paths`, the required branch index `paths[path_index][j]` for each positional witness `j`, and the exact revealed script bytes and membership proof at every spend and mint position. No separate `AuthPlan` structure is needed.

`CoinEntry(i)`:

- For each spend input it commits to the complete serialized output, in wire order. Outpoints, flags, sequences and core witnesses are already in `InputCore(i)`, and `input_count` is bound in `TxHeaderCore` inside `TxID`.
- For a mint input it is the single byte `00` (zero-length `Bytes`). This keeps `CoinLeaf[0 .. input_count - 1]` aligned with input indices and cannot be confused with a serialized output.
- It excludes confirmation height, creation MTP and coinbase status. Those fields remain authenticated contextual inputs for locks and maturity; they do not affect the signing digest.
- Moving the same ordinary coin to a different block can change contextual validity without changing the signature's intent.

### Witness arguments

- Argument vectors (`Vec(Bytes(arg))`) are excluded from `InputCore(i)` (`TxID`) and from `SigMessage`.
- They are committed by `FullInputsRoot` (`TxHash`) and validated at execution.
- This avoids signature self-reference and allows independent signature production.
- A method that needs authenticated application arguments must verify them explicitly or bind their effect to committed transaction fields. Argument bytes are not, in general, signer-immutable.
- There is no TxHash introspection opcode.

### Signature messages

Lotus has three signing modes. The mode is always part of the message. A 64-byte signature selects mode `00`; a 65-byte signature is 64 signature bytes followed by one mode byte, `01` or `02`. Any other operand, a 65-byte one ending in `00` included, does not verify ([Signature results](#signature-results)).

| Mode | Name | Bitcoin analogue | Commits to |
| --- | --- | --- | --- |
| `00` | `FULL` | ALL | `TxID`, `CoinsRoot`, selector |
| `01` | `OWN_INPUT_ALL_OUTPUTS` | ALL\|ANYONECANPAY | version, lock, `OwnInputHash(i)`, `OutputsRoot`, `ReadsRoot` if there are reads, selector |
| `02` | `OWN_INPUT_ONE_OUTPUT` | SINGLE\|ANYONECANPAY | version, lock, `OwnInputHash(i)`, `OutputLeaf(i)`, `ReadsRoot` if there are reads, selector |

- Every message also commits to the ChainID and the mode byte.
- Every mode fixes the transaction's read inputs: mode `00` through the TxID, modes `01` and `02` through `ReadsRoot` ([Signing messages](serialization.md#signing-messages)). No one can add, drop or swap a read under a signature. A partial-mode signer who wants others to add inputs therefore also names the reads; a transaction with no reads signs exactly as before reads existed.
- A spend uses `SpendSelector`, binding `input_index`, `branch_index` and `Leaf(script)`; a mint uses `MintSelector`, binding the token ID, the positive delta and `Leaf(mint_script)`.
- `i` is `input_index`, the zero-based index of the input whose script is executing.
- `branch_index` is `paths[path_index][j]`, the index in the spent coin's `branches` array of the branch that witness `j` satisfies.
- Modes 01 and 02 are defined only for spend invocations. A 65-byte signature in a mint invocation does not verify; SIGHASH with mode 1 or 2 in a mint is a script error.
- In mode 02 the paired output is the one at the same index `i` as the input (`OutputLeaf(i) = H_output(Bytes(Output[i]))`). When `i >= output_count`, a mode 02 signature does not verify in `CHECKSIG`, and `SIGHASH` with mode 2 is a script error; it is never a signature over a placeholder.
- Same-index pairing is what stops one output from satisfying two different signed inputs.
- Because adding a mode later would take a hard fork, this set is meant to be complete: there is no NONE, no all-inputs-one-output mode, no CODESEPARATOR, signature deletion, or legacy fallback. More unusual commitments are built in script from introspection and CHECKDATASIG.
- Confirmation metadata, the current block hash and time, and witness argument bytes (including signatures) are excluded. Contextual locks and maturity still validate separately.

#### Fixed-size preimages

Every `SigMessage` preimage in all three modes is fixed-size, at most 4 BLAKE3 64-byte compression blocks including the domain prefix. This removes Bitcoin's $O(N^2)$ sighash hashing in both full and partial modes.

- `InputCore(i)` contains all revealed scripts and Merkle proofs for input `i`. Hashing raw `InputCore(i)` inside `H_sighash` on every partial-mode signature would re-hash potentially kilobytes of witness scripts whenever an input executes multiple branches or checks multiple signatures.
- Instead, a validator computes `OutputLeaf(j)`, `OutputsRoot`, `InputCoreLeaf(i)`, `InputsRoot`, `TxID`, `CoinsRoot` and `OwnInputHash(i)` in linear $O(\text{tx bytes} + \text{resolved coin bytes})$ time.
- Every `CHECKSIG` or `SIGHASH` execution then hashes at most 4 BLAKE3 blocks, in $O(1)$ time.

#### What a partial-mode signature covers

- It covers the transaction version and lock, the 32-byte digest `OwnInputHash(i)` of the signer's own outpoint, sequence, path choice, revealed scripts, membership proofs (`InputCore(i)`) and resolved coin (`Bytes(Output(resolved_coin_i))`), the stated outputs (`OutputsRoot` or `OutputLeaf(i)`), and `SpendSelector` (including `input_index`, `branch_index` and `Leaf(script)`).
- It covers the read inputs, when there are any, through `ReadsRoot`. Their outpoints fix the coins read, since a TxID commits to its outputs.
- It does not cover any other input, any other input's coin, or in mode 02 any other output; anyone may add those at other indices.
- It is bound to one coin through the outpoint and to input index `i` (and in mode 02 output index `i`) through `SpendSelector`. It remains usable in any transaction that satisfies it until that coin is spent.
- The absolute lock is a not-before bound, not an expiry, and no script condition can express an expiry either. A signed offer stays usable until one of its inputs is spent, so withdrawing it means spending that coin.
- Wallets and signing devices must display the mode and must not treat a partial-mode request as an ordinary payment.

#### Why the selector binds input and branch

`SpendSelector` binds `input_index:u32` and `branch_index:u32` in addition to `Leaf(script)`.

- Witness argument vectors `Vec(Bytes(arg))` are excluded from `InputCore(i)` (`TxID`) and `SigMessage`.
- Without `input_index` and `branch_index`, a signature made for one input, or one branch of a multi-branch path, could be replayed on another input or branch in the same transaction that executes the same `Leaf(script)` with a different witness argument vector. An example is a parameterized script that reads an argument index, amount or payload checked against transaction state.
- Binding `(input_index, branch_index, Leaf(script))` prevents that cross-input and cross-branch replay, while a `(message, public key, signature)` verification result can still be reused if the same invocation checks the same signature more than once.

### Signature checks

CHECKSIG verifies the stack signature against **these 32 message bytes**, using the BIP340 algorithm unmodified (including its SHA256-based challenge calculation). Do not substitute BLAKE3 inside BIP340 because Lotus uses BLAKE3 for its message construction. No current block hash/height/time, coin confirmation metadata, witness arguments (including signatures) or TxHash enters this preimage. Reorganizations still require rechecking contextual validity and caches.

CHECKSIG stack order is `[..., signature, public_key]`; it consumes both and pushes canonical int128 Boolean. Public key is exactly 32-byte BIP340 x-only encoding; an invalid key encoding is a script error. The signature operand verifies only if it is 64 or 65 bytes as defined above, of which the first 64 are the BIP340 signature, and that signature verifies. Any signature that does not verify, the empty one, one of another length or mode byte and a correctly sized failing one alike, pushes false. CHECKSIGVERIFY makes the same checks, pushes nothing, and fails the script on a signature that does not verify; its checks may be deferred to a batch ([Signature results](#signature-results), owner decision of 2026-12-15). Wallets must not reuse signing nonces across messages or signature algorithms. [BIP340](https://github.com/bitcoin/bips/blob/master/bip-0340.mediawiki) defines the signature algorithm; this page defines Lotus's message.

### Signature results

The rules below cover every signature opcode and all ten `CHECKDATASIG` profiles (including both SHRINCS paths).

| Form | Opcodes | A signature that does not verify | Checked |
| --- | --- | --- | --- |
| Plain | `CHECKSIG` `bb`, `CHECKDATASIG` `bd`, `CHECKMULTISIG` `c4`, `CHECKDATAMULTISIG` `fd` | pushes false | inline |
| VERIFY | `CHECKSIGVERIFY` `bc`, `CHECKDATASIGVERIFY` `c6`, `CHECKMULTISIGVERIFY` `c5`, `CHECKDATAMULTISIGVERIFY` `fe` | fails the script; the opcode pushes nothing | deferred: BIP340 and Ed25519 in a batch, the two ECDSA profiles and SHRINCS (profiles 7 to 9) one by one in parallel; inline: the three ML-DSA profiles |

The price of each form and profile is in the [cost schedule](costs-and-fees.md#cost-schedule).

- "Does not verify" covers every signature operand: the empty one, one of the wrong size, an unknown or misused mode byte (an explicit `00`, a partial mode in a mint, mode 02 without a paired output) and a correctly encoded one that fails the check.
- Every other operand that is malformed is a script error in both forms: the algorithm, the message width (32 bytes for profiles 0 to 6; arbitrary length up to `MAX_ELEMENT_BYTES` for profiles 7 to 9), a key that is not well formed for its profile (a selected key, for the two multisig opcodes), the counts and the bitfield.
- There is no abstain value. A contract that wants a "did not sign" outcome reads the plain form's false; the caller can supply the empty signature.
- A VERIFY form is exact under deferral because its result never reaches the script: a failing signature fails the invocation whenever it is found. The node checks the batch after the script; if the batch fails it checks each signature alone, so a batch never accepts what a single check rejects and never rejects what it accepts. Ed25519 uses the batch equation with random weights (the first weight 1, the others 128 bits) over the same strict decoding and subgroup checks as the single check.
- A plain form's result can be observed, so it is checked inline. An implementation may defer a plain `CHECKSIG` or `CHECKMULTISIG` that is the script's last instruction, since its result is the final stack and a false there fails the invocation anyway. That is an optimisation that cannot be observed: the result and the price are those of the inline check.
- No opcode's behaviour or price depends on the instruction after it.
- A VERIFY price covers a batch of one, the smallest batch a deferred check can land in. A BIP340 or ECDSA check alone costs what an inline one does, so those forms cost the same as their plain forms; deferring BIP340 checks only saves work in batches of about a thousand, which the price does not assume. Ed25519's batch equation is cheaper than its single check even for one signature, so its VERIFY form is cheaper.
- ML-DSA (profiles 4 to 6) has no batch equation, so `CHECKDATASIGVERIFY` checks it inline, when the instruction runs, and a signature that does not verify fails the script there. Its two forms cost the same.
- SHRINCS (profiles 7 to 9) has no batch equation either, but its VERIFY forms (`CHECKDATASIGVERIFY` and `CHECKDATAMULTISIGVERIFY`) are still deferred: each check adds one item to the block's signature batch, and those items are verified one by one in parallel. Plain `CHECKDATASIG` and `CHECKDATAMULTISIG` are checked inline. The price covers a batch of one, so both forms cost the same.

### CHECKMULTISIG

`CHECKMULTISIG` (`c4`) checks m signatures against m of n public keys in one instruction. It uses the bitfield design of the 2019 Bitcoin Cash Schnorr multisignature upgrade: the spender states which keys signed, and each signature is checked against exactly one key. Nothing is tried against a second key.

**Stack.** Bottom to top, with `N(n)` on top:

```text
bitfield  sig_1 ... sig_m  key_1 ... key_n  N(m)  N(n)   →   Boolean
```

`CHECKMULTISIGVERIFY` (`c5`) takes the same operands and pushes nothing.

A script normally holds the keys and the two counts, `<key_1> ... <key_n> <m> <n> CHECKMULTISIG`, and the witness supplies the arguments `bitfield, sig_1, ..., sig_m` in that order.

**Rule.** Apply these steps in order. A step that fails is a script error: the invocation fails, and nothing a later instruction does can change that.

1. Pop `N(n)`, then `N(m)`. Require `1 ≤ n ≤ 64` and `1 ≤ m ≤ n`. Zero keys and zero signatures are both errors.
2. Require `n + m + 1` further stack items. Pop the n keys (`key_n` is on top), then the m signatures (`sig_m` is on top), then the bitfield.
3. Every key must be exactly 32 bytes.
4. The bitfield must be exactly `ceil(n / 8)` bytes. Bit `i`, for `0 ≤ i < n`, is bit `i mod 8` of byte `floor(i / 8)`, counting the least significant bit of a byte as bit 0; it selects `key_(i+1)`. Every bit at position n or above must be zero. Exactly m bits must be set. The bitfield is a byte string, not a number: for three keys it is one byte, never a 16-byte `N`.
5. Pair the signatures with the selected keys in ascending key order: `sig_1` with the selected key of lowest index, `sig_m` with the highest. Check each pair, in that order, exactly as `CHECKSIG` checks its signature and key ([Signature checks](#signature-checks)): a 64-byte signature is mode 00, a 65-byte signature names partial mode 01 or 02 in its last byte, and each signature is verified against the message of its own mode for this invocation. A selected key that is not a valid x-only point is a script error, even after a signature that did not verify. Any signature that does not verify (empty, of another length or mode byte, a partial mode in a mint, mode 02 without a paired output, or a failing one) makes the result false.
6. `CHECKMULTISIG` pushes `N(1)` if all m signatures verify and `N(0)` otherwise. `CHECKMULTISIGVERIFY` pushes nothing if all m verify and fails the script otherwise.

So `CHECKMULTISIG` pushes true when the m selected keys all signed and false when any of the m signatures does not verify. There is no abstain value. `CHECKMULTISIGVERIFY` may verify its signatures later in a batch, and so may a `CHECKMULTISIG` that is the script's last instruction ([Signature results](#signature-results)).

**What follows from the rule.**

- An unselected key is not parsed as a curve point. It must be 32 bytes and nothing more, so an output with a malformed key in one position can still be spent by the other keys.
- Positions are counted, not keys. If the same key appears in two positions and both are selected, a signature is needed for each, and the same signature serves both. A script that lists a key twice gives that key two votes.
- The bitfield and the signatures are witness arguments. They are not part of the TxID and no signature covers them, so the m signers need not be chosen before the transaction is signed: any m of the n can sign, and the bitfield is filled in when the witness is assembled.
- `CHECKMULTISIGVERIFY` (`c5`) is the VERIFY form. A compiler emits it where the result is only required, followed by the script's closing `TRUE` if nothing comes after it.
- The spend reveals all n keys.

**Charge.** The static charge of the instruction is the BIP340 signature price ([cost schedule](costs-and-fees.md#cost-schedule)) for each of the m signatures, the same for both forms: `320 · m`. The keys cost nothing beyond the pushes that put them in the script. The size pass reads m and n from the script when they are constants pushed by the two instructions immediately before `CHECKMULTISIG` or `CHECKMULTISIGVERIFY`, first m and then n (a constant opcode `ONE`..`SIXTEEN`, or a 16-byte push), with `1 ≤ m ≤ n ≤ 64`. Counts that are computed, or pushed anywhere else, are still valid to execute, and the instruction is then charged for 64 signatures, 20,480 `cu`, just as `CHECKDATASIG` without a constant selector is charged its dearest profile. A compiler should always emit the two constants.

The complete script `<key_1> ... <key_n> <m> <n> CHECKMULTISIG` with counts up to 16 is `33n + 3` bytes and is charged `(33n + 3) + 2(n + 2) + 320m` `cu`: one per script byte, two for each push or constant, and the signatures. The largest call, 64-of-64, is charged 22,759 `cu`, far below any per-invocation cap in use (1,000,000 on the node), and the charge enters the transaction's cost and the block's script budget like every other static charge ([Costs and fees](costs-and-fees.md)).

| Policy | Script bytes | Witness bytes | Script charge (`cu`) | Input cost, `2·bytes + charge` (`cu`) |
| --- | --- | --- | --- | --- |
| 2-of-3 | 102 | 237 | 752 | 1,226 |
| 3-of-5 | 168 | 368 | 1,142 | 1,878 |
| 11-of-15 | 498 | 1,221 | 4,052 | 6,494 |

Witness bytes are the whole witness: script, an empty proof, the bitfield and m 64-byte signatures, each with its length prefix. The same script ending `CHECKMULTISIGVERIFY TRUE` is one byte longer and charged `(33n + 4) + 2(n + 3) + 320m`: 755, 1,145 and 4,055 `cu` for the three policies, with input costs of 1,231, 1,883 and 6,499 `cu`, 5 `cu` more than the plain form.

**Against one leaf per signer set.** The older way to write m-of-n needs no opcode: every set of m keys is its own leaf, `<k_1> CHECKSIGVERIFY ... <k_m> CHECKSIG`, and a spend reveals one leaf and its membership proof. It remains valid, and wallets that use it (the `xpimulti/1` convention) keep working. Per input, with the proof depth of the best and the worst leaf of the tree:

| Policy | Leaves | Witness bytes | Script charge (`cu`) | Input cost (`cu`) | `CHECKMULTISIG` input cost (`cu`) |
| --- | --- | --- | --- | --- | --- |
| 2-of-3 | 3 | 233 to 265 | 712 | 1,178 to 1,242 | 1,226 |
| 3-of-5 | 10 | 364 to 428 | 1,068 | 1,796 to 1,924 | 1,878 |
| 11-of-15 | 1,365 | 1,254 to 1,446 | 3,916 | 6,424 to 6,808 | 6,494 |

The leaf scripts use `CHECKSIGVERIFY` for all but the last signature, at the same price as `CHECKSIG`. At these sizes the leaf form is the cheapest to spend from its shallowest leaf and the dearest from its deepest; the plain `CHECKMULTISIG` form lies between, and the `CHECKMULTISIGVERIFY TRUE` form costs 5 `cu` more than it. The leaf form pays 32 bytes (64 `cu`) for each proof step and nothing for the keys that did not sign; `CHECKMULTISIG` pays 33 bytes and 68 `cu` for each key that did not sign and has no proof. The leaf form is cheaper when few keys are left out and the tree is shallow (2-of-3 from its shallow leaf), and reveals only the keys that signed. `CHECKMULTISIG` costs the same whichever keys sign, needs one script instead of a tree of `C(n, m)` leaves (12,870 for 8-of-16, which is why the leaf convention stops at 16 keys), and lets the signers be chosen after the transaction is built, since in the leaf form the chosen leaf is part of the TxID.

**Before this assignment** byte `c4` was `OP_SUCCESS_196`: a script containing it succeeded without running. No network had launched with that meaning in use.

Shared test vectors: `tools/lotus-v2-reference/vectors/checkmultisig_vectors.json`, checked by the reference model and by the node's unit tests.

### CHECKDATASIG profiles

Message operand is exactly 32 bytes for profiles 0..6, and arbitrary length up to `MAX_ELEMENT_BYTES` for profiles 7..9 (SHRINCS). Stack signature, message, public_key, N(algorithm) are consumed. Every algorithm outside 0..9 errors; there are no reserved success selectors. Application protocols must domain-separate their message construction.

The selectors are fixed at genesis. An unknown selector is a script error, not a success, so a selector cannot be added as a soft fork: old nodes would reject what new nodes accept. After launch a new algorithm is a new selector in a node released six months ahead ([extension points](#soft-fork-contract)).

**Result rule.** Apply these steps in order; a step that fails is a script error.

1. The algorithm is 0..9; for profiles 0..6 the message is exactly 32 bytes.
2. The public key is well formed for the profile (below): its size, its encoding and, for profiles 1 and 3, a point on the curve; for profile 0, a valid x-only key; for profile 2, a canonical point encoding; for profiles 4 to 6 and 7 to 9, its size alone (48 bytes for SHRINCS). A malformed key is a script error whatever the signature, the empty signature included.
3. The signature verifies if it matches the profile's framing (64 bytes for profiles 0 to 3, 2,420 for profile 4, 3,309 for profile 5, 4,627 for profile 6, or BIP 363 framing for profiles 7 to 9) and verifies under the profile, including its scalar, point canonicality and subgroup checks, or for ML-DSA its hint encoding and norm bound, or for SHRINCS its path restriction. `CHECKDATASIG` (`bd`) pushes true if it does and false if it does not: an empty signature, one of another size and a failing signature of the right size all push false. `CHECKDATASIGVERIFY` (`c6`) pushes nothing if it does and fails the script if it does not.

The rule for every signature opcode is in [Signature results](#signature-results). An Ed25519 key that decodes but is not in the prime-order subgroup (for example the 32 zero bytes) is well formed for step 2, and no signature verifies against it.

- **0:** BIP340, 32-byte x-only secp256k1 key, 64-byte signature, direct verification over message bytes.
- **1:** ECDSA over P-256, SEC1 compressed 33-byte key, signature r||s as two unsigned big-endian 32-byte integers; 1≤r<n and 1≤s≤floor(n/2). The message is the already-computed 256-bit digest supplied to ECDSA, not hashed again. DER and high-S encodings are not accepted. P-256 point/domain parameters and ECDSA follow [SEC1](https://www.secg.org/sec1-v2.pdf) and [FIPS 186-5](https://csrc.nist.gov/pubs/fips/186-5/final).
- **2:** Strict prime-subgroup Ed25519 profile: canonical 32-byte public-key/encoded-R points, 64-byte R||S signature, S<L; A and R must be nonidentity points in the prime-order subgroup. Verify the uncofactored equation `[S]B=R+[h]A`, using the pure-Ed25519 SHA512 challenge over R||A||message and canonical encodings. This intentionally specifies a narrower acceptance profile than some Ed25519 libraries; do not substitute their default verifier. [RFC 8032](https://www.rfc-editor.org/rfc/rfc8032) supplies curve/encoding/hash definitions. The message is 32 application bytes, not Ed25519ph mode.
- **3:** ECDSA over secp256k1, SEC1 compressed 33-byte key, signature r||s as two unsigned big-endian 32-byte integers; 1≤r<n and 1≤s≤floor(n/2). The message is the already-computed 256-bit digest supplied to ECDSA, not hashed again. DER and high-S encodings are not accepted. This is the same curve as profile 0 with the older signature scheme, included because many signing cards, secure elements and HSMs implement secp256k1 ECDSA but not BIP340. A device that hashes its input with SHA256 before signing is accommodated by applying the SHA256 opcode to the message in script. Profile 0 remains preferred where the device supports it.
- **4:** ML-DSA-44 ([FIPS 204](https://csrc.nist.gov/pubs/fips/204/final)), 1,312-byte public key, 2,420-byte signature. `ML-DSA.Verify(pk, M, σ, ctx)` of FIPS 204 Algorithm 3, the pure variant, with the empty context: the message signed is `M' = 0x00 ‖ 0x00 ‖ M`, where M is the 32-byte message operand. Not HashML-DSA. Signature decoding follows FIPS 204 exactly: `HintBitUnpack` (Algorithm 21) rejects hint counts that decrease or exceed ω, indices that do not increase within a polynomial, and nonzero padding, and the signature fails unless ‖z‖∞ < γ1 − β. A signature made with a nonempty context does not verify.
- **5:** ML-DSA-65 (FIPS 204), 1,952-byte public key, 3,309-byte signature, under the same rules as profile 4.
- **6:** ML-DSA-87 (FIPS 204, NIST security category 5), 2,592-byte public key, 4,627-byte signature, under the same rules as profile 4.
- **7:** BIP 363 SHRINCS (v0.2.0, commit `0e04c857ad30c1fd26f7875e1981f64cf35f0c91`), 48-byte public key, empty BIP 363 context (`""`), arbitrary-length message up to `MAX_ELEMENT_BYTES`, accepting either path (548 to 4,615-byte stateful FXMSS signature or 5,777-byte stateless signature; [SHRINCS profiles](#shrincs-profiles)).
- **8:** BIP 363 SHRINCS, stateful path only (refuses indicator `0xff`).
- **9:** BIP 363 SHRINCS, stateless path only (requires indicator `0xff` and 5,777 bytes).

**Choosing a post-quantum scheme.** ML-DSA's security rests on lattice problems, Module-LWE and Module-SIS, that are believed hard but not proven so, as BIP340's rests on the discrete logarithm problem. The hash-based options assume only that their hash function is secure: BIP 363 SHRINCS through `CHECKDATASIG` / `CHECKDATAMULTISIG` profiles 7 to 9 ([below](#shrincs-profiles)), and one-time Winternitz keys and Merkle trees through `WOTS_PK` and `TWEAK_MERKLE`. They are the conservative choice. A script can also require two schemes at once, for example a BIP340 signature and an ML-DSA signature over the same signing message, so that a coin stays safe unless both schemes break; the compiler gallery's `hybrid-wallet.lotus` is such a coin.

Dedicated key types and explicit algorithm selection prevent a 64-byte signature from ambiguously selecting two algorithms. An on-device WebAuthn assertion additionally requires the application's challenge/origin/authenticator policy and cannot be reduced to the existence of P-256 verification.

### Post-quantum spends

A coin can be locked to an ML-DSA key with no other cryptography: `SIGHASH` puts the input's signing message on the stack, and `CHECKDATASIGVERIFY` checks the ML-DSA signature over it.

```text
witness arguments: <ML-DSA signature>
script:            0 SIGHASH <ML-DSA public key> N(4) CHECKDATASIGVERIFY 1
```

`0 SIGHASH` is mode `FULL`; modes 1 and 2 work the same way. `N(5)` with an ML-DSA-65 key, or `N(6)` with an ML-DSA-87 key, is the same script for profile 5 or 6. The signature commits to the transaction exactly as a `CHECKSIG` signature in the same mode does, since it signs the same message. Signatures are witness arguments and are never signed.

| Profile | Script | Signature (witness argument) | Static charge of the script |
| --- | --- | --- | --- |
| 4, ML-DSA-44 | 1,321 bytes | 2,420 bytes | 2,065 `cu` |
| 5, ML-DSA-65 | 1,961 bytes | 3,309 bytes | 3,125 `cu` |
| 6, ML-DSA-87 | 2,601 bytes | 4,627 bytes | 4,616 `cu` |

The static charge is the structural charge of the script bytes, 14 `cu` for its constants, push and `SIGHASH` (15 for profile 6, whose key's push spans a third KiB), and the profile's price ([cost schedule](costs-and-fees.md#cost-schedule)). A one-input, one-output spend of a profile 4 coin is 3,853 bytes and costs 9,771 `cu`; of a profile 5 coin, 5,382 bytes and 13,889 `cu`; of a profile 6 coin, 7,340 bytes and 19,296 `cu`. The node's regtest functional test `feature_mldsa_spend.py` makes such spends with an independent Python ML-DSA, relays and mines them, and checks that a wrong signature fails `CHECKDATASIGVERIFY` and that a block holding one is rejected.

### CHECKDATAMULTISIG

`CHECKDATAMULTISIG` (`fd`) checks m signatures of one 32-byte message against m of n public keys, all under one `CHECKDATASIG` profile, in one instruction. It is `CHECKMULTISIG`'s bitfield rule with `CHECKDATASIG`'s message and profiles: the spender states which keys signed, and each signature is checked against exactly one key.

**Stack.** Bottom to top, with `N(algorithm)` on top:

```text
bitfield  sig_1 ... sig_m  message  key_1 ... key_n  N(m)  N(n)  N(algorithm)   →   Boolean
```

`CHECKDATAMULTISIGVERIFY` (`fe`) takes the same operands and pushes nothing.

The order is `CHECKMULTISIG`'s, with the message placed between the signatures and the keys, where `CHECKDATASIG` places it between its signature and its key, and with the algorithm on top, where `CHECKDATASIG` has it. A script normally holds everything from the message up, `0 SIGHASH <key_1> ... <key_n> <m> <n> N(algorithm) CHECKDATAMULTISIGVERIFY`, so the operands the script fixes are one contiguous run of its code and the witness supplies only `bitfield, sig_1, ..., sig_m`, in that order, as for `CHECKMULTISIG`. The counts and the algorithm are the three instructions before the opcode, where the size pass reads them.

**Rule.** Apply these steps in order. A step that fails is a script error.

1. Pop `N(algorithm)`, then `N(n)`, then `N(m)`. Require the algorithm in 0..9, `1 ≤ n ≤ 64` and `1 ≤ m ≤ n`.
2. Require `n + m + 2` further stack items. Pop the n keys (`key_n` is on top), then the message, then the m signatures (`sig_m` is on top), then the bitfield.
3. For profiles 0..6 the message must be exactly 32 bytes; for profiles 7..9 (SHRINCS) the message may be any length up to `MAX_ELEMENT_BYTES`. Every key must be exactly the profile's key size: 32 bytes for profiles 0 and 2, 33 for profiles 1 and 3, 1,312 for profile 4, 1,952 for profile 5, 2,592 for profile 6, and 48 for profiles 7 to 9.
4. The bitfield follows `CHECKMULTISIG`'s rule: exactly `ceil(n / 8)` bytes, bit `i` selecting `key_(i+1)`, every bit at position n or above zero, exactly m bits set.
5. Pair the signatures with the selected keys in ascending key order and check each pair, in that order, exactly as `CHECKDATASIG` checks its signature and key under the profile, against the one message ([CHECKDATASIG profiles](#checkdatasig-profiles)). A selected key that is not well formed for the profile is a script error, even after a signature that did not verify. A signature of the wrong size or one that fails makes the result false.
6. `CHECKDATAMULTISIG` pushes `N(1)` if all m signatures verify and `N(0)` otherwise. `CHECKDATAMULTISIGVERIFY` pushes nothing if all m verify and fails the script otherwise.

**What follows from the rule.**

- An unselected key is only length-checked, as in `CHECKMULTISIG`; a malformed key in one position does not stop the other keys from spending.
- One algorithm covers all n keys. A policy that mixes schemes combines single checks or several multisig instructions.
- Positions are counted, not keys: a key listed twice and selected twice needs a signature for each position.
- `CHECKDATAMULTISIG` is checked inline. `CHECKDATAMULTISIGVERIFY` defers its signatures as `CHECKDATASIGVERIFY` defers its profile: profiles 0 and 2 in a batch, 1, 3, and 7 to 9 later in parallel, 4 to 6 inline ([Signature results](#signature-results)).

**Charge.** The static charge of the instruction is the profile's `CHECKDATASIG` price for its form ([cost schedule](costs-and-fees.md#cost-schedule)) for each of the m signatures: `price · m`. For SHRINCS profiles 7 to 9, `price` is evaluated with `max_L = max_{i=1..m} bound(sig_i)` (or `MAX_ELEMENT_BYTES` when unknown) and the message bound `m_len`. The keys and the message cost nothing beyond the pushes that put them on the stack. The size pass reads the counts and the algorithm when the three instructions immediately before the opcode are constants (a constant opcode or a 16-byte push), m first and the algorithm last. If m is computed, the instruction is charged for 64 signatures of its profile; if the algorithm is computed, the counts are not read either and it is charged for 64 signatures of its form's dearest profile, Ed25519: 3,161,600 `cu` plain and 2,624,000 `cu` VERIFY, above the node's per-invocation cap of 1,000,000 `cu`, so such a script cannot be spent on the node. A compiler always emits the three constants.

| Profile | Price per signature, plain / VERIFY (`cu`) |
| --- | --- |
| 0, BIP340 | 320 / 320 |
| 1, P-256 ECDSA | 870 / 870 |
| 2, Ed25519 | 49,400 / 41,000 |
| 3, secp256k1 ECDSA | 330 / 330 |
| 4, ML-DSA-44 | 730 / 730 |
| 5, ML-DSA-65 | 1,150 / 1,150 |
| 6, ML-DSA-87 | 2,000 / 2,000 |
| 7, 8, 9, SHRINCS | `V + ⌈5 · msg / 1024⌉` (800–1,310 stateful; 8,000 stateless) / same |

The largest ML-DSA policy whose keys and signatures fit the VM's 65,536 stack bytes is 17-of-17 for ML-DSA-44, 12-of-12 for ML-DSA-65 and 9-of-9 for ML-DSA-87 (nine 4,627-byte signatures and nine 2,592-byte keys are 64,971 bytes, 65,053 with the message, the bitfield and the three constants, each pushed as a 16-byte number; a tenth pair would pass the limit). Every key and signature is within the 8,192-byte element limit, and nine ML-DSA-87 signatures cost 18,000 `cu` in either form, far below the node's per-invocation cap of 1,000,000 `cu`. The stack is the bound only when the keys arrive as arguments: a script that holds its keys, as below, fits at most seven ML-DSA-44, five ML-DSA-65 or three ML-DSA-87 keys within the node's 10,000-byte script limit.

**Before this assignment** bytes `fd` and `fe` were `OP_SUCCESS_253` and `OP_SUCCESS_254`. No network had launched with that meaning in use.

Shared test vectors: `tools/lotus-v2-reference/vectors/data_multisig_vectors.json`, checked by the reference model and by the node's differential tool `differential_data_multisig.py`.

### Signing a transaction with another scheme

`CHECKSIG`, `CHECKSIGVERIFY` and the `CHECKMULTISIG` pair are BIP340 only. A transaction signature under any other profile is a `SIGHASH` in front of the data form: `SIGHASH` pushes the input's signing message for the chosen mode ([SIGHASH](#sighash)), and the data opcode checks the signatures over it. The signature commits to the transaction exactly as a `CHECKSIG` signature in the same mode does.

```text
one key:   witness  <signature>
           script   0 SIGHASH <key> N(algorithm) CHECKDATASIGVERIFY 1

m of n:    witness  <bitfield> <sig_1> ... <sig_m>
           script   0 SIGHASH <key_1> ... <key_n> <m> <n> N(algorithm) CHECKDATAMULTISIGVERIFY 1
```

`0 SIGHASH` is mode `FULL`; modes 1 and 2 work the same way. A one-input, one-output 2-of-3 spend of each profile, as the node's regtest functional test `feature_data_multisig.py` makes, relays and mines them:

| Profile | Script bytes | Script charge (`cu`) | Transaction bytes | Transaction cost, `2·bytes + charge` (`cu`) |
| --- | --- | --- | --- | --- |
| 0, BIP340 | 106 | 767 | 345 | 1,457 |
| 1, P-256 ECDSA | 109 | 1,870 | 348 | 2,566 |
| 2, Ed25519 | 106 | 82,127 | 345 | 82,817 |
| 3, secp256k1 ECDSA | 109 | 790 | 348 | 1,486 |
| 4, ML-DSA-44 | 3,955 | 5,439 | 8,912 | 23,263 |
| 5, ML-DSA-65 | 5,875 | 8,199 | 12,610 | 33,419 |
| 6, ML-DSA-87 | 7,795 | 11,822 | 17,166 | 46,154 |

The script charge is one unit per script byte, 2 for each of the five constants, 1 for each key's push and 1 more per started KiB of key, 5 for `SIGHASH`, and two signatures at the profile's VERIFY price.

**Why the signature-check family stays BIP340 only.** The common spend is one BIP340 key: `<key> CHECKSIG` is a 34-byte script with no algorithm selector and no message operand, and the node verifies it, and batches it, without running a general data check. Carrying every scheme in that family would put a selector on every signature check, or one opcode per scheme for each of the four signature-check opcodes. The data family carries every scheme instead: it already takes an explicit message and an explicit algorithm, so a transaction signature in another scheme costs one `SIGHASH` and one constant, and a new profile, when one is added, is a new selector for two opcode families rather than a set of new opcodes.

### SHRINCS profiles

`CHECKDATASIG` (`bd`), `CHECKDATASIGVERIFY` (`c6`), `CHECKDATAMULTISIG` (`fd`), and `CHECKDATAMULTISIGVERIFY` (`fe`) verify [BIP 363](https://github.com/bitcoin/bips/blob/0e04c857ad30c1fd26f7875e1981f64cf35f0c91/bip-0363.mediawiki) SHRINCS signatures (v0.2.0, at BIP commit `0e04c857ad30c1fd26f7875e1981f64cf35f0c91`) as algorithms **7** (either path), **8** (stateful path only), and **9** (stateless path only), with the BIP 363 context string fixed to empty (`""`). A SHRINCS key is one 48-byte public key (`PK.seed ‖ SL.root ‖ SF.root`, 16 bytes each) with two ways to sign: a stateful path (an FXMSS tree of WOTS+C one-time leaves, balanced or unbalanced, 548 to 4,615 bytes; in an unbalanced tree the first signatures are the smallest) and a stateless path (SPHINCS+-style, exactly 5,777 bytes, first byte `ff`) for when the wallet's state is lost or uncertain.

- Algorithms 7, 8, and 9 accept an arbitrary-length `message` up to `MAX_ELEMENT_BYTES` (unlike profiles 0..6, which require 32 bytes).
- A public key that is not 48 bytes is a script error. An empty signature, one of a length no path has, one whose path the algorithm refuses (indicator `ff` under algorithm 8, or any non-`ff` indicator under algorithm 9), and a failing signature all do not verify.
- Bytes `fb` and `fc` are unassigned (`OP_SUCCESS_251`, `OP_SUCCESS_252`).

The verifier is BIP 363's with empty context `""`. At FXMSS levels 32 and above the ancestor index is 0, because the BIP defines `x >> n` as 0 when n is at least the width of x. The C library [libshrincs](https://github.com/SHRINCS/libshrincs) at commit `e33b4a62a686330f68b043e1c75ff70deeb8db71` is not the reference: it implements only the WOTS+C leaf, not the trees or the stateless path, and pads its grinding hash with `zeros(4)` where the BIP has `zeros(8)`, so its leaf signatures do not verify under the BIP. The BIP's `shrincs.py` is normative. Shared vectors: `tools/lotus-v2-reference/vectors/shrincs_vectors.json`, checked by the reference model, the compiler's VM and the node.

**Charge.** One price per signature for both plain and VERIFY forms, read from the operand bounds of the size pass (a missing bound counts as 8,192) and the constant algorithm (7, 8, or 9) pushed just before the opcode:

```text
V    = 8,000                               if algorithm ∈ {7, 9} and L ≥ 5,777 (stateless)
     = 800 + 2 · min(255, ⌊(L − 532)/16⌋)  otherwise (stateful; 0 levels when L < 532)
cost = V + ⌈5 · m / 1024⌉
```

L is the signature bound (for `CHECKDATAMULTISIG`, `max_{i=1..m} bound(sig_i)`) and m is the message bound. An algorithm that is not a constant pushed just before the opcode keeps `CHECKDATASIG`'s fallback price (Ed25519: 49,400 plain / 41,000 VERIFY, which exceeds every SHRINCS price). See the [cost schedule](costs-and-fees.md#cost-schedule).

### SHRINCS wallets

A SHRINCS coin is `0 SIGHASH <key> N(7) CHECKDATASIGVERIFY 1`: the input's signing message, algorithm 7 (either path, empty BIP 363 context). The compiler gallery has it as `shrincs-wallet.lotus`, and a contract client fills its signature from a wallet that lists `shrincs-signature` in `walletSignatureEncodings`.

The stateful path is cheap and small only while each leaf signs once. Reusing a WOTS+C leaf on two messages lets anyone forge a third in seconds ([hazards](#hash-based-signature-primitives)). A wallet:

- keeps one key, one chain and one state counter. With the empty context a signature is not bound to anything outside the transaction, so using the key elsewhere with a separate counter is leaf reuse;
- saves its next leaf index before it signs (store-then-sign). The window that is then left is between saving and broadcasting: a crash there loses at most a leaf, never reuses one;
- never trusts the chain for its own index after a restore from seed or on a second device. A signature at leaf k may already be in flight while the chain still shows k as next. Such a wallet skips ahead by a margin past anything that may have been signed, or signs on the stateless path (mode 0 accepts it) until the chain shows its last spend confirmed;
- re-broadcasts a stuck transaction unchanged. Lotus has no replacement and no fee bump, and a leaf is never signed again to change the fee or the outputs. Stateful R is deterministic, so sending the identical bytes again is safe;
- simulates and estimates fees with a placeholder signature that is well framed: 5,777 bytes starting `ff` for mode 0 or 2, a framed stateful signature for mode 1. The node checks the framing before it records the signing request.

`shrincs-indexed-wallet.lotus` keeps the next index in the coin's state, requires the signature's leaf index to be at least that, and carries index + 1 to the change; its stateless `recover` branch spends without the state. The on-chain index is a record, not the wallet's state. Anyone can fund a coin of this contract with any `next`: a low one invites reuse, and a high one, such as 65,535, exhausts the leaves. So a wallet follows only its own coin lineage, never the highest or lowest `next` among coins it finds. "At least" rather than "equal" only keeps such coins spendable.

## Deferred checks

A transaction is validated in two phases: each input's script runs and leaves records, then transaction-wide rules check those records once. "Deferred" means after the input invocations within one validation run, not after a transaction or block has been accepted. It does not change transaction serialization or introduce asynchronous acceptance.

### Records

1. Resolve the transaction and perform structural, contextual and conservation checks against its immutable context.
2. Execute each required spend or mint invocation with its own staged records.
3. Merge an invocation's records into its input only when that invocation succeeds.
4. If any required invocation or input fails, the transaction fails; its records cannot authorize an otherwise invalid transaction.
5. An OP_SUCCESS_N invocation executes no prefix and produces no records merely because its script bytes contain an instruction.

### Order and concurrency

- Inputs may execute in any order or concurrently.
- Each input completes exactly once. Duplicate completion or an incomplete run fails closed.
- Per-input updates are safe under concurrent execution and do not change validity with arrival order.
- Record order for deterministic sequential evaluation is input index, witness index, then staging order within that invocation.

### Transaction-wide rules

- After all required inputs have succeeded, the transaction-wide rules run once: state authorization, followed by output-claim feasibility.
- An upper bound may reject earlier during record collection.
- Parallel execution need not return the same first diagnostic when several inputs fail, but acceptance MUST be identical to canonical sequential evaluation.
- Failed, incomplete or abandoned runs MUST NOT enter the accepted mempool or committed chain state.
- Transactions without input executions still run the applicable final rules; this mechanism does not waive the separate ordinary-transaction or coinbase structural rules.

### State-output authorization

- A successful ENFORCEOUTPUT with a state-constraining template records the output indices it matches.
- Every output carrying HAS_STATE must be covered by at least one such successful authorization with the expected state root.
- Matching an output without constraining its state does not authorize that state.
- Multiple authorizations of one output are permitted.
- A failed invocation, another transaction, or a previous validation run cannot supply authorization.

An uncovered state output rejects with `state-output-unauthorized`.

### Joint output claims

- Each successful ENFORCEOUTPUT records its nonnegative claimed amount and the nonempty set of output indices matching its template.
- An invocation with no matching output fails, including a zero-amount claim.
- Matching is evaluated against the actual transaction outputs; construction-time simulation drafts are not an alternative consensus output set.

For claim c with amount a[c] and matching set M[c], acceptance requires nonnegative integer assignments x[c,j] satisfying:

- x[c,j] = 0 for j outside M[c].
- Sum over j of x[c,j] = a[c] for every claim.
- Sum over c of x[c,j] <= value[j] for every output.

One claim may split across matching outputs. Overlapping templates cannot each count the same output's entire value independently. Claims do not themselves modify outputs or waive native or per-token conservation.

A maximum-flow feasibility check is one implementation: source-to-claim capacities a[c], claim-to-matching output capacities a[c], and output-to-sink capacities value[j]. Accept exactly when maximum flow equals the total claimed. Use checked totals wide enough for the transaction; do not use floating point or a greedy allocation whose result depends on claim order.

| Constant or case | Value | Reject reason |
| --- | --- | --- |
| (claim, matching-output) pairs per transaction, across all inputs and invocations (`MAX_TX_CLAIM_PAIRS`) | **4096**; exactly 4096 is permitted, the next pair rejects; zero-amount claims still count their pairs | `claim-pairs-exceeded` |
| Infeasible claims | | `output-overclaimed` |

The pair limit is transaction-wide, in addition to per-invocation budgets.

| Claims | Outputs | Result |
| --- | --- | --- |
| two claims of 7, each matching one output | one output of value 10 | reject, even though each claim fits individually |
| one claim of 7 matching two outputs | values 3 and 4 | accept |
| 5 matching A/B, and 5 matching only A | value(A) = value(B) = 5 | accept; a greedy choice assigning the first claim to A must not cause rejection |

### Conservation is not deferred

- Native and token conservation ([Tokens](tokens.md), [Transactions](transactions.md)) use structural input/output totals, including burn outputs, and are decided before script execution.
- The node shares accumulator machinery for these checks, but they are not script-emitted records and do not wait for phase-two authorization.

### The same rules on every path

- Mempool admission, block connection, ordinary validation and RPC simulation apply the same transaction-wide rules.
- A successful per-input script-cache hit cannot stand in for missing records or final checks.
- Reuse preserves the complete relevant context and records: the node excludes record-producing runs from pass/fail script-cache shortcuts and creates a fresh deferred run for each validation.
- Speculative admission may optimize work only when it preserves the authoritative native verifier and these final checks.

### When acceptance is final

- No transaction is accepted while a required input or final rule is pending.
- A block waits for all required transaction checks before committing its state.
- The node may finalize each transaction as its last input finishes; no block-wide barrier before each transaction's phase two is required.
- An optional block-hook interface exists, but its consensus registry holds only a no-op hook: it adds no third-phase consensus rule. Adding a registered check in C++ is not authority to change network validity without a specification change.

The node implements these rules in `src/lotus_v2/deferred_checks.{h,cpp}`, `src/lotus_v2/vm.cpp`, `src/lotus_v2/vm_simulation.cpp` and `src/validation.cpp`. Its tests are `test_deferred_checks.cpp`, `test_vm.cpp` and the deferred-block functional tests.

## Static size pass

Size-dependent charges use a bound computed per operand, before execution, by one traversal of the decoded script. MAX_ELEMENT_BYTES is 8192, so that a post-quantum signature or key (for example SLH-DSA at about 7.9 KB) fits in one stack item, and a large limit must not raise the price of scripts that only handle small items. The prices the bounds select are in [Costs and fees](costs-and-fees.md).

The pass **never rejects a script and adds no validity rule**. It only chooses charges. Where it cannot follow the stack it falls back to the maximum.

### State of the pass

- The state is either `Known(main, alt)`, two lists holding one byte-size bound per stack item, or `Unknown`.
- In `Unknown` every operand is charged at MAX_ELEMENT_BYTES, plus the worst-case quadratic limb surcharge `(max_limbs^2 - 1) * 16` with `max_limbs = ceil(min(MAX_ELEMENT_BYTES, 1024) / 16)` on `MUL`, `DIV`, `MOD`, `MUL128_WIDE`, `LOG` and `SQRT` when `max_limbs > 1`, and `floor(MAX_STACK_ITEMS / 32) = 31 cu` on `ROLL` under approved pricing.
- The initial state is `Known`: the witness arguments at their actual lengths in wire order, then N-sized (16) for the mint delta in a mint invocation; `alt` is empty.
- An instruction that needs more items than a `Known` state holds moves the pass to `Unknown` (it would error if executed, but it may sit in an arm that never runs).

### Modular surcharge

With `l(x) = max(1, ceil(min(x, 1024) / 16))` limbs for a bound `x`, `la`, `lb`, `lm` the limbs of the bounds of `a` (or `base`), `b` and `m`, and `q(lx) = max(1, lx − lm + 1)` the quotient limbs of dividing an `lx`-limb operand by `m`:

| Opcode | Surcharge, in operand bytes |
| --- | --- |
| MULMOD | `(la·lb + (la + lb)·lm + 16·(q(la) + q(lb)) + 80·lm) · 16`: multiplying `|a|` by `|b|`, dividing the product by `m` (each quotient limb is a 128-bit division and its correction, about 16 limb products), the division's own work and the sign's correction (`m` minus the remainder when exactly one operand is negative). The magnitudes are multiplied before any reduction, so a narrow negative operand is not widened to `m`; a small modulus in a wide container leaves more quotient limbs, which `80·lm` covers |
| MODEXP | `(la·lm + 16·la + 80·lm + bits·(96 + 8·lm²)) · 16`: reducing the base (its quotient limbs priced at all `la`, since the price cannot see how much of its width `m`'s value fills) and MULMOD's fixed work, then a squaring and at most one multiply per exponent bit, where `bits` is the bit length of the exponent when the instruction just before MODEXP is a constant (a 16-byte push, `ZERO`, `NEGATIVE_ONE` or `ONE`..`SIXTEEN`; a negative constant counts 0), and otherwise `8 · min(bound(e), 1024)` |
| MODINV | `(la·lm + 4800·lm + 320·lm²) · 16`: extended Euclid takes at most about 1.44 × 128 steps per limb of `m`, each a division and a multiplication at `m`'s width |

In `Unknown` all three bounds are MAX_ELEMENT_BYTES and MODEXP's `bits` is 8,192. The surcharges were calibrated so that the charge is at least 1.5 times the measured time in reference hashes for every row of `test_vm_cost_work modular`: odd full-width moduli, all-ones exponents, consecutive Fibonacci numbers (Euclid's worst case) for MODINV, operands up to 1,024 bytes under 16- to 64-byte moduli, where the reduction's quotient limbs dominate, negative operands under wide moduli, small moduli in wide containers, `m = 1`, moduli whose top limb maximises the division's normalisation, and `e = 0` at small sizes ([Costs and fees](costs-and-fees.md#how-the-weights-were-measured)). A MODEXP whose charge would pass the 1,000,000 `cu` invocation cap, such as a 1,024-byte modulus with a 1,024-byte unknown exponent, cannot be spent; the cap bounds it.

### Transfer rules

| Instruction | Bound of each result |
| --- | --- |
| PUSH_n, PUSHDATA | exact data length |
| constants, comparisons, NOT, 0NOTEQUAL, BOOLAND, BOOLOR, WITHIN, LOG, OUTPUTCONTINUESBRANCH and every other Boolean result, DEPTH, SIZE, counts, indices, values | 16 |
| BIN2NUM, 1ADD, 1SUB, NEGATE, ABS, SQRT, MULPOW2 | `clamp(bound(a), 16, 1024)` (with quadratic limb surcharge `(limbs^2 - 1) * 16` operand bytes on `LOG` and `SQRT` when `limbs = ceil(min(bound(a), 1024) / 16) > 1`) |
| ADD, SUB, DIV, MOD, MIN, MAX | `max(clamp(bound(a), 16, 1024), clamp(bound(b), 16, 1024))` (with quadratic limb surcharge `(limbs_a * limbs_b - 1) * 16` operand bytes on `DIV` and `MOD` when `limbs_a * limbs_b > 1`) |
| MUL | `min(2048, clamp(bound(a), 16, 1024) + clamp(bound(b), 16, 1024))`: a product is as wide as it needs to be, up to the sum of its operands' widths, so two 16-byte operands give a bound of 32, and every later instruction is charged by that bound (with quadratic limb surcharge `(limbs_a * limbs_b - 1) * 16` operand bytes when `limbs_a * limbs_b > 1`) |
| ADDCARRY, SUBCARRY | low limb `clamp(max(bound(a), bound(b)), 16, 1024)`, carry/borrow `16` |
| MUL128_WIDE | both limbs `clamp(max(bound(a), bound(b)), 16, 1024)` (with quadratic limb surcharge `(limbs_a * limbs_b - 1) * 16` operand bytes when `limbs_a * limbs_b > 1`) |
| MULMOD, MODEXP, MODINV | `clamp(bound(m), 16, 1024)`, with the [modular surcharge](#modular-surcharge) added as an operand |
| RAWLEFTBITSHIFT | the shifted operand's bound |
| hashes, LEAFHASH, NODEHASH, MERKLEROOT_SORTED, MERKLEROOT_INDEXED, SMT_ROOT, TXID, OUTPOINTTXID, CHAINID, SIGHASH, BRANCHROOT, token IDs, branch roots | 32 |
| WOTS_PK, TWEAK_MERKLE | `16` when the immediately preceding instruction pushes a valid constant `params` with `n_code == 0`; `32` otherwise (including absent or invalid constant `params`). `SizeState` stays `Known` |
| CAT | sum of both operand bounds, capped at MAX_ELEMENT_BYTES |
| SPLIT | each piece takes the source's bound |
| SLICE | if `len` is a constant literal in 0..MAX_ELEMENT_BYTES pushed by the immediately preceding instruction, `min(len, bound(bytes))`; otherwise `bound(bytes)` |
| SPLICE | if `len` is a constant literal in 0..MAX_ELEMENT_BYTES pushed by the immediately preceding instruction, `min(MAX_ELEMENT_BYTES, max(0, bound(bytes) - len) + bound(repl))` (keeping the bound constant on fixed-width updates inside loops); otherwise `min(MAX_ELEMENT_BYTES, bound(bytes) + bound(repl))` |
| NUM2BIN | the width, if it is a constant in 0..MAX_ELEMENT_BYTES pushed by the immediately preceding instruction; otherwise MAX_ELEMENT_BYTES |
| INVERT, AND, OR, XOR | the larger operand bound |
| LESSSWAP | both results take the larger of the two operand bounds |
| DUP, OVER, SWAP, ROT, TUCK, NIP, DROP, alt-stack moves and the other fixed stack shuffles | bounds move with their items |
| PICK, ROLL | with an in-range index pushed as a constant by the immediately preceding instruction, the exact slot. Otherwise PICK yields the maximum bound on `main`, and ROLL sets every `main` slot to that maximum. Under approved pricing, `ROLL` (`0x7e`) also adds a depth surcharge `floor(depth / 32)` where `depth` is the in-range literal index, `(remaining - 1)` for a non-literal/out-of-range index in `Known` state (`0` if empty after popping the index), or `MAX_STACK_ITEMS` (`31 cu`) in `Unknown` state or on underflow; `PICK` (`0x7d`) adds no depth surcharge |
| BLS_G1_MSM, BLS_PAIRING_CHECK | with a count in range pushed as a constant by the immediately preceding instruction, the opcode pops 2k + 1 items and its result is 48 (BLS_G1_MSM) or 16 (the Boolean); otherwise the state becomes `Unknown` and the opcode is charged for 64 terms or 16 pairs |
| ACTIVEBYTECODE | length of the running script |
| CHECKLOCKTIMEVERIFY, CHECKSEQUENCEVERIFY | no result: both pop `N(kind)` and `N(bound)` and push nothing, so the state stays `Known` |
| STATEVERIFY | no result: it pops its expected root, charged like any operand at the bound of the slot it is popped from (32 bytes when the root comes from STATEHASH or a 32-byte push), and pushes nothing, so the state stays `Known` and every later instruction keeps its bounds (owner decision 2026-12-14) |
| OUTPUTPATH, OUTPUTRECORD (reads of the transaction's own outputs) | with a constant index, that field's actual length in this transaction; otherwise the maximum of that field over all outputs |
| UTXOPATH, UTXOOUTPUT (reads of a spent coin) | MAX_ELEMENT_BYTES, whatever the coin holds: the charge is fixed before the coin is looked up ([transaction cost](costs-and-fees.md#transaction-cost)) |
| NOP | no change |

Every assigned instruction has a rule in this table or in the control rules below. An instruction the pass did not follow would charge itself and everything after it at MAX_ELEMENT_BYTES, which is sound but prices ordinary scripts as if every item were the largest one. `EMITLOG` never runs on-chain and needs no rule.

### Conditionals in the pass

- Pop the condition and analyze both arms from the same state.
- If both results are `Known` with equal `main` and `alt` heights, the result is the slot-by-slot maximum; otherwise `Unknown`.
- A missing ELSE is an empty arm.

### Loops in the pass

1. Let `S0` be the state at loop entry, plus the 16-byte index the loop pushes for each iteration. Analyze the body once to get `S1`.
2. Every `BREAK` or `COND_BREAK` reached in the body pops its depth operand, and a `COND_BREAK` then pops its condition; each is charged, like any operand, at the bound of the stack slot it is popped from.
3. For each enclosing loop that the instruction may exit (only the inner loop if the depth is a constant 1 pushed by the immediately preceding instruction, otherwise every active enclosing loop): if the state at `BREAK` after popping is `Unknown` or differs in `main` or `alt` height from that loop's entry state before its index, the state after that loop is `Unknown`; otherwise merge that `BREAK` state slot-by-slot into `S1` and into the exited loop's post-loop state.
4. A `COND_BREAK` with a false condition falls through, so the analysis of its sequence also continues from the state with both operands popped.
5. If `S1` is `Known` with the same heights as `S0` before its index, set to MAX_ELEMENT_BYTES every slot whose bound grew, and analyze the body a second time from that widened state.
6. If any slot still grows, or the heights differ, or either result is `Unknown`, the body is charged in `Unknown` and the state after the loop is `Unknown`.
7. Otherwise the body's charges are those of the second analysis and the state after the loop is the slot-by-slot maximum of `S0`, the second result and any `BREAK` states that exit that loop.

Each body is analyzed at most twice, so with nesting depth two the pass visits any instruction at most four times.

### Soundness of the pass

- For every execution and every instruction reached, each operand's actual size is at most the bound the pass assigned at that instruction.
- With charges nondecreasing in the bound, `actual abstract charge <= static charge` continues to hold.
- `Unknown` reproduces the maximum-operand rule, so the pass can only lower a charge where it has a proof.
- Runtime element, count and total-byte checks are unchanged and still required; the pass is not a memory proof.
- Vectors cover unequal conditional arms, computed PICK/ROLL indices, accumulating and non-accumulating loops, BREAK and COND_BREAK at equal and unequal heights, COND_BREAK falling through, and underflow inside an unexecuted arm.

## VM limits

| Constant | Value |
| --- | --- |
| Witness script bytes, arguments | [Encoding limits](serialization.md#encoding-limits) |
| `MAX_ELEMENT_BYTES` | 8,192 (also the largest witness argument) |
| `MAX_STACK_ITEMS` | 1,000 |
| `MAX_ALTSTACK_ITEMS` | 1,000 |
| `MAX_VM_BYTES` | 65,536 |
| `MAX_AST_DEPTH` | 64 |
| `MIN_NUMERIC_BYTES` | 16 |
| `MAX_NUMERIC_BYTES` | 1,024 |
| `MAX_MUL_BYTES` | 2,048 |
| Loop nesting depth | 2 |
| Generic loop bound | 256 |
| `STATEHASH` items | 0..64 |
| `CHECKMULTISIG` keys | 1..64 |
| `CHECKDATAMULTISIG` keys | 1..64 |
| `MAX_INVOCATION_COST` | 1,000,000 `cu` |
| Steps per invocation | 1,000,000 (`step bound exceeded`) |

- Element and stack-byte caps are enforced before every push or concatenation.
- The per-transaction framing limits (inputs, outputs, branches, paths, membership-proof siblings, signature checks) are in [Transactions](transactions.md).

## Extension points

Every opcode byte not assigned an instruction is `OP_SUCCESS_N`, with N its unsigned decimal byte value, and byte **`0xff` (`EXT2`)** is the two-byte opcode prefix (`0xff <ext_op>`, forming 256 two-byte opcodes `0xff00`–`0xffff`). A later node release can give one of them meaning; after mainnet such a change ships in a node released six months ahead.

- Success is for the complete script invocation, not just a Boolean result or a no-op. This follows the unconditional-success principle in [BIP342](https://bips.dev/342/#specification). It leaves a spend path rather than permanently stranding a coin behind an undefined instruction.
- Wallets and relay policy must nevertheless refuse unassigned success instructions (both single-byte and `0xff <ext_op>`): before activation they provide no authorization protection.
- The success bypasses that invocation's VM execution, structured decoding and final-stack checks. It does not bypass witness framing and limits, membership proofs, other required branches, accounting, locks or enclosing budgets.
- `NOP` (`0x60`) is permanently a no-op, and `EMITLOG` (`0x6c`) is permanently `OP_INVALID` on-chain.
- Unknown transaction/header versions, flags, lock kinds, signing modes and signature algorithms MUST reject; CHECKDATASIG and CHECKDATAMULTISIG define only selectors 0..6.
- No other field has success-on-unknown behavior, and no vote implicitly gives one.
- Network feature negotiation does not change block validity.

### Success scan

First enforce transaction/witness framing, script and argument byte/count limits, path/witness matching, and the script's membership proof. These are outside the VM and cannot be bypassed. Then scan the script from byte zero, at instruction boundaries, before executing any instruction or checking structured control flow:

1. At an unassigned single-byte `OP_SUCCESS_N`, immediately return invocation success. At `0xff` (`EXT2`), require at least 1 following byte `ext_op` (a trailing `0xff` at end-of-script without its selector byte rejects as malformed framing, just like a truncated `PUSH_n`); if `0xff <ext_op>` is an unassigned two-byte opcode (`OP_SUCCESS_EXT_N`), immediately return invocation success. At `EMITLOG` (`6c`), reject: it is permanently invalid on-chain, so neither a skipped arm nor an earlier RETURN hides it, while a success opcode earlier in the scan still wins because its suffix is never parsed. Do not parse the suffix, execute the prefix, or require clean final stacks. An earlier RETURN, an unmatched IF or loop delimiter, or a success opcode in an unexecuted arm does not prevent this result.
2. At `PUSH_n`, skip exactly `n` data bytes; truncation rejects. At `4c`, parse shortest CompactSize, require the allowed canonical push form, check the element limit and available bytes, then skip the payload. A malformed push before a success opcode rejects because later instruction boundaries cannot be established. Push payload bytes never trigger success.
3. At any other assigned single-byte instruction, advance one byte (or two bytes for an assigned `0xff <ext_op>` instruction) without executing it. If the scan reaches the end without success, run ordinary full decoding, static charging and execution. All ordinary syntax, runtime and final-stack rules then apply.

Only this invocation succeeds automatically. Every other branch on the selected path, every other input/mint, conservation, locks, block commitments and enclosing resource budgets still require validation. A sole-branch policy whose revealed script contains an unassigned success opcode is effectively anyone-can-spend; a separate required owner branch remains enforced.

### Charges of extension points

- An automatically successful invocation pays a deterministic structural charge for its complete script bytes and the success scan, and its transaction pays for its wire bytes as any other does ([Costs and fees](costs-and-fees.md)).
- It executes no VM instructions and has no ordinary AST/size-pass charge. This charge is computable even when the ignored suffix is malformed.
- After assignment, the frozen accounting view keeps this exact baseline; the separate enforcement view must cover all additional execution work ([Opcode assignments after launch](#opcode-assignments-after-launch)).
- CHECKDATASIG and CHECKDATASIGVERIFY with a nonconstant selector are charged their form's most expensive defined profile of the seven (Ed25519 in both forms); unknown selectors error.
- CHECKMULTISIG or CHECKMULTISIGVERIFY whose counts are not constants is charged for 64 signatures ([CHECKMULTISIG](#checkmultisig)).
- CHECKDATAMULTISIG or CHECKDATAMULTISIGVERIFY whose m is not a constant is charged for 64 signatures of its profile; one whose algorithm is not a constant is charged for 64 signatures of its form's dearest profile ([CHECKDATAMULTISIG](#checkdatamultisig)).
- A new operation expressible with existing instructions remains a compiler function and needs no assignment.

### Soft-fork contract

- Assigning a single-byte success opcode or a two-byte `0xff <ext_op>` opcode may define new operations, stack effects or suffix syntax, because old nodes accepted the whole invocation without interpreting those effects.
- The new valid transaction/block set MUST be a subset of the old valid set, including outer framing, limits and aggregate charges.
- Freeze activation and enforcement costs before assignment.
- The monetary accounting schedule and accounting success-byte set stay fixed at genesis, so old and upgraded validators derive identical post-state roots for every newly valid block.
- No existing assigned opcode, push framing, CHECKDATASIG algorithm selector, version, flags, lock kind or signing mode gains implicit success behavior.
- CHECKDATASIG recognizes only algorithms 0..6, fixed at genesis; every other selector is a script error. Because an unknown selector fails rather than succeeds, a selector cannot be soft-added: after launch a new algorithm is a new selector in a node released six months ahead, a rule change old nodes reject. Cryptography that must arrive as a soft fork uses a success byte or a `0xff <ext_op>` two-byte opcode instead.
- Activation/signalling remains a separate network-upgrade decision.

### Relay of unassigned opcodes

- Relay/mining policy refuses a transaction if the scan finds an unassigned single-byte or two-byte (`0xff <ext_op>`) success opcode in any revealed script, including skipped arms. Push payload bytes do not count. The node refuses it with reason `reserved-opcode` wherever it applies standardness rules: by default on mainnet, and on testnet and regtest with `-acceptnonstdtxn=0`.
- A script whose framing is malformed before any such byte is left to consensus, which rejects it. The input of a coin with an inherited script is not scanned: it is spent through the legacy bridge, which runs its inherited script in the legacy interpreter and no VM script.
- Unknown CHECKDATASIG selectors reject in consensus rather than acting as extension points.
- Blocks containing otherwise valid transactions that reveal an unassigned `OP_SUCCESS_N` remain consensus-valid.
- Output roots do not reveal hidden scripts, so this policy is not a creation-time inspection guarantee.
- At activation, recheck affected mempool entries and caches.

### Opcode assignments after launch

A later node release may assign an unassigned success byte. Two cost views keep such an assignment from changing monetary state.

| View | Meaning |
| --- | --- |
| `C_account` | The monetary accounting cost. It always uses the launch opcode allocation, success scan and cost schedule, even after a success byte is assigned. An invocation that encounters a launch success byte keeps its launch structural charge for its complete script and outer work. This view defines `L`, `C_tx` and `C_block`, and the fee floor is charged on it. |
| `C_enforce` | The current validation charge. It equals `C_account` until an assignment activates. After that it statically charges the actual execution under the activated rules, at least the launch accounting charge for that invocation, with all outer charges summed the same way. Invocation limits are enforced on `C_enforce >= C_account`. |

- An assignment may only narrow transaction or block validity.
- No burn is required of a block for either cost, so nodes before and after an assignment accept the same coinbase claim and state root.
- New checks may reject more blocks; they must not change state transitions for blocks they accept.
- Each later activation preserves all previous restrictions and does not lower the prior enforcement charge for an accepted invocation; comparison only to the launch baseline is insufficient across several upgrades.
- The accounting scan is distinct from the activated execution scan: newly assigned instructions may execute, but remain success bytes in the accounting view.
- Prefix/suffix execution costs, proof/wire work, the fixed size-pass algorithm and block-overhead costs must be covered.
- An assignment cannot reinterpret transaction bytes, monetary recurrence inputs or output/state effects. Increased enforcement cost is a restriction, never a new monetary-state value.
- Upgrade vectors compare whole-block acceptance and exact post-state roots, not only script success.

## References

1. **[Nakamoto 2008]** Satoshi Nakamoto, *"Bitcoin: A Peer-to-Peer Electronic Cash System"*, October 2008 (`https://bitcoin.org/bitcoin.pdf`).
2. **[Lau & Wuille 2016a]** Johnson Lau and Pieter Wuille, *"BIP 114: Merkelized Abstract Syntax Tree"*, Bitcoin Improvement Proposals, April 2016.
3. **[Wuille, Nick, & Towns 2020a]** Pieter Wuille, Jonas Nick, and Anthony Towns, *"BIP 341: Taproot: SegWit version 1 spending rules"*, Bitcoin Improvement Proposals, January 2020.
4. **[Wuille, Nick, & Towns 2020b]** Pieter Wuille, Jonas Nick, and Anthony Towns, *"BIP 342: Validation of Taproot Scripts"*, Bitcoin Improvement Proposals, January 2020.
5. **[Möser, Eyal, & Sirer 2016]** Malte Möser, Ittay Eyal, and Emin Gün Sirer, *"Bitcoin Covenants"*, in *Financial Cryptography and Data Security (FC 2016)*, LNCS vol. 9604, pp. 126–141, 2016.
6. **[O'Connor & Piekarska 2017]** Russell O'Connor and Marta Piekarska, *"Enhancing Bitcoin Transactions with Covenants"*, in *Financial Cryptography and Data Security (FC 2017)*, LNCS vol. 10323, pp. 191–198, 2017.
7. **[Wuille, Nick, & Ruffing 2020]** Pieter Wuille, Jonas Nick, and Tim Ruffing, *"BIP 340: Schnorr Signatures for secp256k1"*, Bitcoin Improvement Proposals, January 2020.
8. **[O'Connor, Aumasson, Neves, & Wilcox-O'Hearn 2020]** Jack O'Connor, Jean-Philippe Aumasson, Samuel Neves, and Zooko Wilcox-O'Hearn, *"BLAKE3: One Function, Fast Everywhere"*, January 2020 (`https://github.com/BLAKE3-team/BLAKE3-specs`).
