# Lotus VM specification

Status: active development draft, summarizing and indexing the Lotus virtual machine defined across [P03: VM semantics](decisions/vm-semantics.md), [P05: Resources and parameters](decisions/resources-and-parameters.md), [Script and wallet ABI](script-abi.md), and [Deferred checks (C12a)](deferred-checks.md). For the high-level contract language and compiler targeting this VM, see [Lotus language and compiler](lotus-language.md).

## Execution model

The Lotus VM is a deterministic, statically bounded stack machine designed for high-throughput UTXO validation. It is a clean-slate V2 virtual machine—not Bitcoin Script with legacy quirks.

- **Two stacks:** Each invocation runs with a **main stack** and an **alternate stack** of bounded byte strings.
- **Pre-execution scan and decode:** Before running any instruction, the VM performs a bounded `OP_SUCCESS_N` scan. If an unassigned extension opcode is present, the entire invocation succeeds immediately without initializing stacks. Otherwise, the entire script (including unexecuted branches) is decoded into a structured AST of sequences, conditionals, and loops; malformed pushes or unmatched delimiters reject before execution starts.
- **Two invocation kinds:**
  - **Spend invocation** (`INVOCATIONKIND = 1`): Authorizes one branch of the selected path in a spent coin (`coin.paths[path_index][witness_index]`). Initial main stack contains the ordered witness arguments; `BRANCHROOT` returns the proven branch root.
  - **Mint invocation** (`INVOCATIONKIND = 3`): Authorizes a mint input (`input.flags = 0x03`) for a token tree. Initial main stack contains the witness arguments with the node-pushed positive mint delta (`Amount`) on top; `BRANCHROOT` returns the 32-byte `token_id`. Mint inputs resolve no spent coin.
- **Completion rule:** Normal execution succeeds if and only if no error occurred and at termination `main = [N(1)]` and `alt = []`.
- **Monotone validity (C22a):** No opcode exposes block height, block timestamp, or ancestor block hashes. A script's outcome depends strictly on the transaction, its resolved input coins, and `CHAINID`, so an accepted mempool transaction never becomes invalid as new blocks arrive. Time-based conditions use `CHECKLOCKTIMEVERIFY` and `CHECKSEQUENCEVERIFY` against transaction/input locks.

## Values and numeric arithmetic

| Value kind | Representation | Rules |
| --- | --- | --- |
| Byte strings | `0..MAX_ELEMENT_BYTES` raw bytes | General stack items (hashes, public keys, signatures, templates, serialized records). |
| Signed integer `N(x)` | `16..1024` bytes, little-endian two's complement | 128-bit baseline (`MIN_NUMERIC_BYTES = 16`) up to 8,192-bit big-int (`MAX_NUMERIC_BYTES = 1024`). Constants, counts, indices, values, and `LOG` push 16-byte `int128`. |
| Unsigned integer `U(x)` | `0..1024` bytes, little-endian unsigned | Used by `ADDCARRY`, `SUBCARRY`, and `MUL128_WIDE`; shorter operands zero-pad to `W = max(16, len(a), len(b))`. |
| Canonical Boolean | Exact 16-byte `N(0)` or `N(1)` | All Boolean consumers (`IF`, `NOTIF`, `VERIFY`, `NOT`, `BOOLAND`, `BOOLOR`, `COND_BREAK`) reject any other byte string. Comparisons and signature checks always produce canonical Booleans. |

Arithmetic is **checked**:
- Unary ops (`1ADD`, `1SUB`, `NEGATE`, `ABS`, `SQRT`) preserve `len(a)` and reject on overflow.
- Binary ops (`ADD`, `SUB`, `DIV`, `MOD`, `MIN`, `MAX`) operate at `W = max(len(a), len(b))` and reject on overflow, divide-by-zero, or `MIN_INT / -1`.
- `MUL` widens automatically to `max(W, minimal_signed_width(a * b))` up to `MAX_MUL_BYTES = 2048` bytes.
- `BITWISE` ops (`AND`, `OR`, `XOR`) zero-pad the shorter operand to `max(len(a), len(b))`.
- `LOG` returns a deterministic fixed-algorithm 64-bit fractional $\log_2$ (`N(e * 2^64 + f)`), and `SQRT` returns `floor(sqrt(x))` for `x >= 0`.

## Bytecode framing and structured control flow

- **Canonical pushes:**
  - `0x00` (`ZERO`), `0x4d` (`NEGATIVE_ONE`), `0x4e`–`0x5d` (`ONE`–`SIXTEEN`) push canonical 16-byte `N(...)` constants.
  - `0x01`–`0x4b` (`PUSH_1`–`PUSH_75`) push the next `n` bytes directly.
  - `0x4c` (`PUSHDATA`) pushes a `CompactSize`-prefixed byte string and is valid **only** for length `0` or length `>= 76` (no legacy `PUSHDATA1`/`2`/`4`).
- **Conditionals:** `IF` / `NOTIF` … `[ELSE …]` `ENDIF`.
- **Bounded loops:** `ENUMERATE` (`0x69`) pops a bound `0 <= bound <= 256` and executes its body `bound` times, pushing `N(index)` on each iteration, up to `ENDENUMERATE` (`0x6a`). At most **two nested loops** are allowed on any syntax path (including unexecuted arms). Iterating inputs or outputs uses `TXINPUTCOUNT ENUMERATE` or `TXOUTPUTCOUNT ENUMERATE`.
- **Early exit:** `BREAK` (`0x6b`) pops `N(depth)` (`1 <= depth <= active_loop_depth`) and unwinds `depth` enclosing loops cleanly across nested conditionals. `COND_BREAK` (`0x6d`) pops `N(depth)` then `Boolean(cond)` and breaks when `cond == N(1)`.
- **Off-chain simulation logging:** `EMITLOG` (`0x6c`) emits structured events in off-chain wallet simulation (`item_1 ... item_k N(k) -> empty`), but is **permanently `OP_INVALID` on-chain** (never `OP_SUCCESS_N`). Production compiler builds strip `emit` statements completely.

## Instruction set overview

The canonical byte allocation lives in [tools/opcodes.json](tools/opcodes.json) and is defined instruction-by-instruction in [P03: VM semantics](decisions/vm-semantics.md#closed-candidate-allocation).

| Hex range | Group | Representative instructions |
| --- | --- | --- |
| `00`–`5d` | Literals and pushes | `ZERO`, `PUSH_1`..`PUSH_75`, `PUSHDATA`, `NEGATIVE_ONE`, `ONE`..`SIXTEEN` |
| `60`–`6d` | Control flow | `NOP`, `IF`, `NOTIF`, `ELSE`, `ENDIF`, `VERIFY`, `RETURN`, `ENUMERATE`, `ENDENUMERATE`, `BREAK`, `EMITLOG` (sim-only), `COND_BREAK` |
| `70`–`81` | Stack | `TOALTSTACK`, `FROMALTSTACK`, `DEPTH`, `DROP`, `DUP`, `NIP`, `OVER`, `PICK`, `ROLL`, `ROT`, `SWAP`, `TUCK`, `2DROP`, `2DUP`, `3DUP`, `2OVER`, `2ROT`, `2SWAP` |
| `88`–`94` | Byte strings | `CAT`, `SPLIT`, `NUM2BIN`, `BIN2NUM`, `SIZE`, `INVERT`, `AND`, `OR`, `XOR`, `EQUAL`, `EQUALVERIFY`, `LESSSWAP`, `RAWLEFTBITSHIFT` |
| `98`–`b4` | Arithmetic | `1ADD`, `1SUB`, `NEGATE`, `ABS`, `NOT`, `0NOTEQUAL`, `ADD`, `SUB`, `MUL`, `DIV`, `MOD`, `MULPOW2`, `BOOLAND`, `BOOLOR`, `NUMEQUAL`, `NUMEQUALVERIFY`, `NUMNOTEQUAL`, `LESSTHAN`, `GREATERTHAN`, `LESSTHANOREQUAL`, `GREATERTHANOREQUAL`, `MIN`, `MAX`, `WITHIN`, `ADDCARRY`, `SUBCARRY`, `MUL128_WIDE`, `LOG`, `SQRT` |
| `b8`–`c6` | Cryptography and commitments | `SHA256`, `HASH256`, `BLAKE3`, `CHECKSIG`, `CHECKSIGVERIFY`, `CHECKDATASIG`, `LEAFHASH`, `NODEHASH`, `MERKLEROOT_SORTED`, `MERKLEROOT_INDEXED`, `SIGHASH`, `STATEHASH`, `CHECKMULTISIG`, `CHECKMULTISIGVERIFY`, `CHECKDATASIGVERIFY` |
| `c8`–`cf` | Transaction | `TXVERSION`, `TXINPUTCOUNT`, `TXOUTPUTCOUNT`, `TXMINTCOUNT`, `TXLOCKTIME`, `TXLOCKKIND`, `TXID`, `CHAINID` |
| `d0`–`df` | Inputs and resolved coins | `INPUTINDEX`, `INPUTFLAGS`, `OUTPOINTTXID`, `OUTPOINTINDEX`, `INPUTSEQUENCENUMBER`, `INPUTPATHINDEX`, `UTXOVALUE`, `UTXOTOKENID`, `UTXOBRANCHCOUNT`, `UTXOBRANCH`, `UTXOPATHCOUNT`, `UTXOPATH`, `UTXOOUTPUT`, `UTXOREQUIRESBRANCH`, `UTXOFLAGS`, `INPUTWITNESSARG` |
| `e0`–`ef` | Outputs, assets, and state | `OUTPUTFLAGS`, `OUTPUTVALUE`, `OUTPUTTOKENID`, `OUTPUTBRANCHCOUNT`, `OUTPUTBRANCH`, `OUTPUTPATHCOUNT`, `OUTPUTPATH`, `OUTPUTRECORD`, `OUTPUTREQUIRESBRANCH`, `OUTPUTEXCLUSIVEBRANCH`, `OUTPUTCONTINUESBRANCH`, `ENFORCEOUTPUT`, `TXTOKENBALANCE`, `STATEVERIFY`, `UTXOSTATEROOT`, `OUTPUTSTATEROOT` |
| `f0`–`f6`, `ff` | Invocation, locks, and extensions | `ACTIVEBYTECODE`, `INVOCATIONKIND`, `BRANCHROOT`, `CHECKLOCKTIMEVERIFY`, `CHECKSEQUENCEVERIFY`, `ACTIVEBRANCHINDEX`, `ACTIVEWITNESSINDEX`, `EXT2` |

## Introspection, covenants, and contract state

Lotus provides first-class covenant and state primitives directly in the VM without requiring scripts to manually parse transaction bytes:

- **Policy and branch continuation:**
  - `UTXOREQUIRESBRANCH` (`0xdd`) and `OUTPUTREQUIRESBRANCH` (`0xe8`) check in $O(1)$ bitmask operations whether a 32-byte root is mandatory on every spend path of a coin or output.
  - `OUTPUTEXCLUSIVEBRANCH` (`0xe9`) verifies that an output has a solo path consisting only of `root` and that every other path also requires `root`.
  - `OUTPUTCONTINUESBRANCH` (`0xea`) verifies that an output preserves every other branch and path of the active spent coin while replacing the active `BRANCHROOT` with `new_root`.
- **Native UTXO state (`HAS_STATE` flag `0x04`):**
  - `STATEHASH` (`0xc3`) computes the canonical domain-separated tuple commitment `H_contractstate(...)` over `0..64` stack items.
  - `STATEVERIFY` (`0xed`) verifies in $O(1)$ that the spent coin has `HAS_STATE` set and matches `expected_state`.
  - `UTXOSTATEROOT` (`0xee`) and `OUTPUTSTATEROOT` (`0xef`) read the 32-byte `state_root` of any coin or output (or `0x00..00` when `HAS_STATE` is unset).
- **Templated output enforcement and deferred accounting (C12a):**
  - `ENFORCEOUTPUT` (`0xeb`) matches outputs against a compact binary `OutputTemplate`, records value-budget claims, and authorizes state transitions checked transaction-wide after all invocations finish (see [Deferred checks](deferred-checks.md)).
  - `TXTOKENBALANCE` (`0xec`) pushes `(total_in, total_out)` for native XPI (`0x00..00`) or any 32-byte `token_id` in $O(1)$.
  - `INPUTWITNESSARG` (`0xdf`) lets N-to-1 stateful merges inspect another input's witness argument directly without $O(N^2)$ witness duplication.
- **Signatures and custom schemes:**
  - `CHECKSIG` / `CHECKSIGVERIFY` verify BIP340 Schnorr signatures over P01's O(1) BLAKE3 sighash in mode `00` (FULL, 64 bytes), `01` (`OWN_INPUT_ALL_OUTPUTS`, 65 bytes), or `02` (`OWN_INPUT_ONE_OUTPUT`, 65 bytes). The plain forms push false for any signature that does not verify; the VERIFY forms fail the script and are checked in a batch ([P03](decisions/vm-semantics.md#signature-results)).
  - `CHECKMULTISIG` (`0xc4`) checks m such signatures against m of n keys: a bitfield names the keys that signed and the signatures follow in key order ([P03](decisions/vm-semantics.md#checkmultisig)). It is charged one signature check for each of the m signatures.
  - `SIGHASH` (`0xc2`) exposes the same 32-byte P01 signing digest to `CHECKDATASIG` (`0xbd`) for alternative signature profiles.

## Static resource bounds and cost units (P05)

Because loops are statically bounded (`<= 256` iterations, nesting depth `<= 2`), the node computes an exact static Cost Unit (`cu`) upper bound in one pass over the decoded AST before execution. There is no runtime "out of gas" revert that forfeits fees.

- **Core limits (candidate profile):** script size `<= 8,192` bytes, `<= 256` inputs/outputs, `<= 16` branches and `<= 16` paths per output, `<= 64` Merkle proof siblings, element and stack-byte caps enforced before every push or concatenation.
- **Cost accounting:** Each transaction's linear cost $L(\text{tx})$ sums wire bytes (2 cu/byte) and each invocation's static VM charge (`static_size_cost` + 1 cu/script byte), both read from the transaction alone (`UTXOPATH` and `UTXOOUTPUT` are charged at the maximum element size, so the charge never depends on the spent coin), which is the transaction's cost $C_{\text{tx}} = L$ defined in [P05: Resources and parameters](decisions/resources-and-parameters.md).

## Extension points

- **Unassigned single-byte opcodes:** Every byte not assigned in `tools/opcodes.json` is `OP_SUCCESS_N`. Future soft forks can assign new semantics cleanly.
- **Two-byte extension prefix (`EXT2`, `0xff`):** Consumes the following selector byte `00`–`ff` to form a 16-bit opcode `ff00`–`ffff`; unassigned pairs act as `OP_SUCCESS_EXT_N`.
- **Permanent reservations:** `NOP` (`0x60`) is permanently a no-op; `EMITLOG` (`0x6c`) is permanently `OP_INVALID` on-chain.
