# Lotus Language Reference

This page specifies the language `tools/lotus-compiler` compiles, targeting the [Lotus VM](scripts.md) (bytecode) and [Script and wallet ABI](script-abi.md). Every complete `lotus` contract and token listing in this document is compile-checked in CI against `@givelotus/compiler`.

---

## 1. Overview & Architecture

The Lotus contract language is a statically typed, deterministic smart-contract language that compiles directly to [Lotus VM](scripts.md) bytecode and MAST policy trees.

### Mental model

- **UTXO multi-branch MAST:** Every coin commits to up to 4 independent spending **branches** and up to 6 **paths** (sets of branch indices). Spending a coin requires satisfying every branch in one chosen path. Each `contract` compiles to a single **branch root** (`BranchRoot` / `ContractRootHash`); each `token` compiles to a 32-byte `TokenId` governing mint authorization.
- **Monotone validity:** Contracts cannot read the current block height, mempool state, or arbitrary external UTXOs. Validity is monotone—once a transaction is valid, advancing the chain can never invalidate it—preserving parallel mempool validation and pre-consensus.
- **Deterministic static `cu`:** Every loop is statically bounded by consensus transaction counts (`<= 256`, max nesting depth `2`), recursion is forbidden, and every helper inlines at compile time. Wallets and nodes know the exact worst-case execution cost (`staticInvocationCu`) before broadcast, eliminating out-of-gas reverts.
- **Zero-cost abstractions:** Pure `function` helpers inline completely, `state` declarations lower directly to `STATEHASH` / `STATEVERIFY` / branch checks, and nominal 32-byte hash conversions (`bytes32(...)`, `TxId(...)`, etc.) emit **0 VM instructions** and consume **0 `cu`**.
- **Pure, reproducible compilation:** Compilation performs no wallet, RPC, clock, or signing side effects. Identical source, pragmas/options, and constructor bindings always produce byte-identical bytecode, method leaves, and MAST roots.

### Quick example

```lotus
pragma edition "2026.2";
pragma optimizer "v2";

function digest(x: Bytes32): Bytes32 {
    return sha256(x);
}

contract Vault<owner: PublicKey, target: Bytes32> {
    function spend(sig: Signature) {
        require(checksig(sig, owner));
    }

    function reveal(data: Bytes32) {
        require(digest(data) == target);
    }
}
```

---

## 2. Lexical Structure, Grammar & Operator Precedence

### 2.1 Lexical rules

| Element | Syntax & Rules |
| --- | --- |
| Source limit | Maximum **65,536 UTF-8 bytes** (`E0002`). All Artifact v2 source spans use **UTF-8 byte offsets**. |
| Whitespace | Spaces, tabs, carriage returns, and newlines separate tokens. |
| Comments | Line comments `// ...` to end of line; non-nested block comments `/* ... */` (`E0003` if unterminated). Contiguous `/// ...` lines immediately preceding `contract`, `token`, `function`, or `state` are parsed as structured provenance/doc annotations in Edition `"2026.3"`. |
| Identifiers | `[A-Za-z_][A-Za-z_0-9]*`. Must be valid in both TypeScript and Python namespaces; reserved keywords are rejected (`E0115`). Method names within a contract/token must be unique case-insensitively (`E0203`). |
| Integer literals | Unsigned decimal digits `[0-9]+` (with optional unary `-` for negative constants) in signed 128-bit range `[-2^127, 2^127 - 1]` (`E0413`). Hex literals and `_` digit separators are **not** part of `.lotus` source; fixed-width byte/hash constants are passed via typed constructor bindings. |
| Boolean literals | `true`, `false` (encoded as canonical 16-byte `N(1)` / `N(0)`). |
| String literals | `"..."` without escapes or newlines (`E0004`). In Editions `"2026.2"` and `"2026.3"`, used only in `pragma` directives and quoted `import` module selectors. In Edition `"2026.4"`, runtime string literals are enabled as `String(N)` expressions, lowered to UTF-8 byte pushes via `PUSH_n` / `PUSHDATA` (§3.3). |

### 2.2 Top-level module structure

A `.lotus` module is parsed top-to-bottom in strict order (`E0135` / `E0113` if out of order):

1. **Optional version pragmas** (must precede imports and declarations; duplicates rejected with `E0136`):
   - `pragma edition "2026.2";` (default, strict nominal 32-byte hash typing), `pragma edition "2026.3";` (adds Design by Contract clauses and `///` semantic provenance), `pragma edition "2026.4";` (adds `String(N)` and runtime string literals, unit `enum`, value-immutable `struct`, `SmallMap<K, V, MAX_N>`, and `MerkleMap<K, V>`), or `pragma edition "2026.5";` (adds the builtins on the opcodes assigned for genesis, bounded integer range `for` loops with `@unroll` and `continue`, `Bytes8`, infix bitwise operators, and `bit64`; see §3.8).
   - Editions are ordered: each includes everything in the editions before it, so a `"2026.4"` contract compiles under `"2026.5"` to the same scripts. A contract keeps its edition's roots and artifacts byte for byte under every later compiler.
   - `pragma optimizer "v1";` (default, frozen), `pragma optimizer "v2";`, or `pragma optimizer "none";`.
   - Because MAST roots commit to exact script bytes, pinning both pragmas guarantees identical roots across compiler upgrades. Any conflict with `CompileOptions` or `lotus.toml` fails closed (`E0133` / `E0134`).
2. **Optional `import` declarations** (package builds via `compilePackage` only; single-file `compileContract` rejects `import` with `E0121`):
   - `import ALIAS::path::to::module::{name, other as local};`
   - `import ALIAS::path::to::module as m;` (referenced via `m::name(...)`, `m::Contract`, or `m::Contract.method`)
   - `ALIAS` is a dependency alias from `lotus.toml`, the keyword `package` (same package), or a quoted module selector (`"host/owner/repo@vX.Y.Z"`).
3. **Declarations** with optional visibility modifier (`private` by default; `package` for same-package access; `export` for cross-package access; explicit `private` keyword requires `languageVersion: 1`):
   - **Unit enum (Edition `"2026.4"`):** `enum Name { A, B, C }` (`1..256` unit variants; §3.4).
   - **Value-immutable struct (Edition `"2026.4"`):** `struct Name { field1: T1, ... }` (`struct` is contextual / Edition `"2026.4"`-scoped so `"2026.2"` / `"2026.3"` identifiers named `struct` remain valid; §3.5).
   - **State schema:** `state [separate | inline] Name { field1: T1, ... }` (1..64 fields; defaults to `separate`).
   - **Interface declaration:** `interface Name { function method(p1: T1, ...); ... }` (compile-time ABI contract; zero consensus bytecode; see §6.8).
   - **Pure helper:** `function name(p1: T1, ...): ReturnType { ... }` (inlined at call sites; never emitted as a VM call).
   - **Contract tree:** `contract Name<c1: T1, ...> [implements I1, I2] { function method(...) { ... } ... }` (constructor list `<...>` and `implements` clause are optional; methods execute in `spend` invocation context; LC-1 `languageVersion: 1` uses `entry` instead of `function`).
   - **Token tree:** `token Name<c1: T1, ...> [implements I1, I2] { function mint(amount: Amount, ...) { ... } ... }` (MAST root is the 32-byte `TokenId`; the **first parameter must be `Amount`** (`E0118`), pushed by the node as the positive mint delta and omitted from witness `method.args`; LC-1 uses `mint` instead of `function`).

### 2.3 Structural & compiler limits

| Limit | Cap | Diagnostic |
| --- | --- | --- |
| Source size | 65,536 UTF-8 bytes | `E0002` |
| Methods per `contract` or `token` | 16 | `E0117` |
| State fields per `state` declaration | 1..64 | `E0107` |
| Statements per block | 256 | `E0107` |
| Expression nesting depth | 64 (1,024 Pratt steps) | `E0105` |
| Control nesting depth (`if` / `for`) | 16 | `E0106` |
| `for` loop nesting depth | 2 (includes `SmallMap` `ENUMERATE` loops; `@unroll` loops do not consume a VM loop level) | `E0108` |
| `@unroll` range bound (Edition `"2026.5"`) | `<= 16` compile-time constant iterations | `E0107` / `E0109` |
| Unit `enum` variants (Edition `"2026.4"`) | 1..256 | `E0107` |
| `SmallMap<K, V, MAX_N>` entry cap (Edition `"2026.4"`) | 1..64 entries, worst-case packed size `<= 8,192` bytes | `E0107` / `E0707` |
| Helper expansion count / call depth | 256 expansions / depth 16 | `E0703` / `E0503` / `E0706` |
| Compiled method script size | 8,192 bytes | `E0701` |
| Compiled method opcode count | 4,096 opcodes | `E0702` |

### 2.4 Pratt operator precedence & associativity

Expressions are parsed by a Pratt (`nud` / `led`) parser (`src/parser.ts`). Higher binding power (BP) binds more tightly. Parentheses `(...)` override precedence.

| BP | Category | Operators | Associativity | Operand & Result Types |
| --- | --- | --- | --- | --- |
| `80` | Postfix | `a[i]`, `a.field`, `a.method(...)` | Left | `tx.inputs[Int]` → `InputIndex`; `tx.outputs[Int]` → `OutputIndex`; member/method access |
| `70` | Unary prefix | `-x`, `!x`, `~x` | Right | `-Int → Int`; `!Bool → Bool`; `~Bytes8 → Bytes8`, `~Bytes32 → Bytes32` (Edition `"2026.5"`) |
| `60` | Multiplicative | `*`, `/`, `%` | Left | `Int`/`Amount` → `Amount` (if either is `Amount`) else `Int` |
| `50` | Additive | `+`, `-` | Left | `Int`/`Amount` → `Amount` (if either is `Amount`) else `Int` |
| `48` | Bitwise AND (`"2026.5"`) | `&` | Left | `Bytes8 & Bytes8 → Bytes8`; `Bytes32 & Bytes32 → Bytes32` (equal fixed widths only; `E0405` on mismatch) |
| `46` | Bitwise XOR (`"2026.5"`) | `^` | Left | `Bytes8 ^ Bytes8 → Bytes8`; `Bytes32 ^ Bytes32 → Bytes32` |
| `44` | Bitwise OR (`"2026.5"`) | `\|` | Left | `Bytes8 \| Bytes8 → Bytes8`; `Bytes32 \| Bytes32 → Bytes32` |
| `40` | Relational | `<`, `<=`, `>`, `>=` | Left | `Int`/`Amount` → `Bool` |
| `30` | Equality | `==`, `!=` | Left | Comparable types (see §3.2) → `Bool` |
| `20` | Logical AND | `&&` | Left | `Bool`, `Bool` → `Bool` (short-circuit `IF/ELSE/ENDIF`; split at top level of `require(...)`) |
| `10` | Logical OR | `\|\|` | Left | `Bool`, `Bool` → `Bool` (short-circuit `NOT IF/ELSE/ENDIF`) |

> **Note on bitwise operations:** In Edition `"2026.5"`, unary `~` (`BP 70`) and infix `&` (`BP 48`), `^` (`BP 46`), and `|` (`BP 44`) bind **tighter than relational and equality operators** (`40` / `30`), so `occ & bit64(sq) != zero8` parses as `(occ & bit64(sq)) != zero8` without parentheses. Bitwise shifts (`<<` / `>>`) remain explicit builtin calls (`bit_shl(x, shift)`, `bit_shr(x, shift)`) alongside `bit_not(x)`, `bit_and(a, b)`, `bit_or(a, b)`, `bit_xor(a, b)`, `bit64(sq)`, and `popcount(x)` (§5.3).

---

## 3. Type System & Zero-Cost Conversions

### 3.1 Value types

| Category | Type | Wire / VM Representation | Binding Format & Notes |
| --- | --- | --- | --- |
| Scalar | `Int` | 16-byte signed LE `int128` (`-2^127 .. 2^127 - 1`) | Canonical decimal string or `bigint` in constructor bindings. |
| Scalar | `Amount` | 16-byte signed LE `int128` (consensus `MoneyRange` `0 .. 2^62` on wire) | Coin, output, and mint quantities in atoms. Interoperates with `Int` in arithmetic and comparisons (result widens to `Amount` in `+ - * / %`). |
| Scalar | `Bool` | Canonical 16-byte `N(0)` or `N(1)` | JSON `true` / `false` in constructor bindings. |
| Bytes (`"2026.5"`) | `Bytes8` | Exact 8-byte string | 16-char lowercase hex. Fixed 64-bit bitboards and 8-byte packed values (`bit64`, `&`, `\|`, `^`, `~`). |
| Bytes | `Bytes32` | Exact 32-byte string | 64-char lowercase hex. Raw 32-byte values (`sha256`, `hash256`, `blake3`, hashlocks, salts). |
| Bytes | `Bytes(N)` | Byte string of length `0 .. N` (`1 <= N <= 8192`) | Even-length lowercase hex up to `N` bytes. |
| Text (`"2026.4"`) | `String(N)` | Nominal UTF-8-tagged `Bytes(N)` (`1 <= N <= 8192`) | UTF-8 string up to `N` bytes; on-chain enforces `len <= N` (§3.3). |
| Enum (`"2026.4"`) | `enum Name` | Stack `Int` (`0..K-1`); packed 1-byte `u8` | `1..256` unit variants (`Name.Variant`); unpack rejects `>= K` (§3.4). |
| Struct (`"2026.4"`) | `struct Name` | Unpacked multi-slot on stack; packed `[fixed] \|\| [var]` on wire | Value-immutable record with functional update (§3.5). |
| Map (`"2026.4"`) | `SmallMap<K, V, MAX_N>` | Canonical `Bytes` blob (`u8` count + sorted entries) | `1 <= MAX_N <= 64`, worst-case packed size `<= 8,192` B (§3.6). |
| Map (`"2026.4"`) | `MerkleMap<K, V>` | 32-byte SMT root (`SMT_ROOT` `0xc7`) | Witness-verified sparse Merkle map in `state` (§3.7). |
| Crypto | `PublicKey` | 32-byte x-only BIP-340 secp256k1 point | Validated on curve via `lift_x` at bind time; 64-char lowercase hex. |
| Crypto | `Signature` | 64-byte (`FULL`) or 65-byte (partial mode) BIP-340 signature, or empty (`ABSTAIN`) | Witness argument; runtime supports `FULL`, `OWN_INPUT_ALL_OUTPUTS`, `OWN_INPUT_ONE_OUTPUT`, and `ABSTAIN` (an empty slot, which `checksig` reads as `false`). |
| Handle | `InputIndex` | Stack `Int` index into `tx.inputs` | Produced by `for inp in tx.inputs` or `tx.inputs[k]`. Cannot be a parameter type. |
| Handle | `OutputIndex` | Stack `Int` index into `tx.outputs` | Produced by `for out in tx.outputs` or `tx.outputs[k]`. Cannot be a parameter type. |
| Tagged Hash | `TxId` | Exact 32-byte transaction ID | Produced by `tx.id`, `this.coin.txid`, `inp.txid`. |
| Tagged Hash | `StateRoot` | Exact 32-byte canonical state commitment | Produced by `inp.state_root`, `out.state_root`, `state_hash(...)`, `StateName.hash(...)`. |
| Tagged Hash | `ChainId` | Exact 32-byte chain identifier | Produced by `tx.chain_id`. |
| Tagged Hash | `SigHash` | Exact 32-byte transaction sighash digest | Produced by `sighash(mode)`. |
| Tagged Hash | `TokenId` | Exact 32-byte token MAST root | Produced by `this.root` (in a `token`), `contract_root(Tok)`, `*.token_id`. |
| Tagged Hash | `BranchRoot` | Exact 32-byte MAST branch root | Nominal alias of `ContractRootHash`; produced by `contract_root(C)` and `this.root` (in a `contract`); accepted by `requires_branch`, `exclusive_branch`, `continues_branch`. |
| Tagged Hash | `ContractRootHash` | Exact 32-byte MAST branch root | Interchangeable with `BranchRoot` in all editions. |
| Tagged Hash | `MethodLeafHash` | Exact 32-byte method leaf hash | Produced by `leaf_hash(Contract.method)`. |

### 3.2 Strict nominal hash typing (Edition `"2026.2"`) & zero-cost conversions

Lotus enforces strict nominal separation across all 32-byte consensus hash domains (`TxId`, `StateRoot`, `ChainId`, `SigHash`, `TokenId`, `BranchRoot`). Raw `Bytes32` and tagged hash types **cannot** be implicitly compared or passed across domain boundaries—preventing accidental substitution of a `TxId` for a `StateRoot` or a `BranchRoot` for a `TokenId`.

All conversions between tagged hash types and `Bytes32` are purely compile-time type checks that emit **0 VM instructions** and consume **0 `cu`**:

- **Downcast to raw bytes:** `bytes32(x)` converts any tagged hash (or `Bytes32`) into `Bytes32` for byte-level builtins (`cat`, `sha256`, `blake3`, `checkdatasig`, `state_hash`, `node_hash`).
- **Promote at trust boundaries:** `TxId(b)`, `StateRoot(b)`, `ChainId(b)`, `SigHash(b)`, `TokenId(b)`, and `BranchRoot(b)` wrap a `Bytes32` into the corresponding tagged hash type. Cross-casting directly (e.g., `TxId(out.state_root)`) is a compile-time error (`E0405`); to intentionally reinterpret bytes, write `TxId(bytes32(out.state_root))`.

Nominal hash types are preserved in `artifact-v2` ABI metadata and generated TypeScript/Python bindings so wallets and explorers can format `TxId`s, resolve `TokenId` symbols, recognize `std/` `BranchRoot`s, and verify `ChainId`s before signing.

> **Hash byte order:** On-chain VM stack values, constructor bindings, serialized scripts/transactions/blocks/PSBTs, Chronik binary Protobuf payloads, wire messages, disk storage, keys, signatures, and `xpi1...` addresses always hold raw 32-byte digest order. Standalone hashes in text forms (JSON-RPC, REST, Chronik URLs and Proto3 JSON, WebSocket strings, logs, and `decodepsbt`) are byte-reversed (`reverse-native`); `preview.7` used digest order and live testnet switches via `rpc_genesis_byte_order` when upgraded. Clients bridging text hashes into raw bindings convert according to the active profile's `rpc_genesis_byte_order`.

```lotus
pragma edition "2026.2";
pragma optimizer "v2";

state inline VoucherState {
    nonce: Int,
}

function voucher_digest(chain: ChainId, txid: TxId, next_state: StateRoot): Bytes32 {
    return blake3(cat(cat(bytes32(chain), bytes32(txid)), bytes32(next_state)));
}

contract OutpointVoucher<
    issuer: PublicKey,
    expected_chain: ChainId,
    expected_txid: TxId
> {
    function redeem(sig: Signature, next_nonce: Int, expected_state: StateRoot) {
        require(tx.chain_id == expected_chain);
        require(this.coin.txid == expected_txid);
        require(this.coin.state_root == expected_state);

        require(
            checkdatasig(
                sig,
                voucher_digest(tx.chain_id, this.coin.txid, VoucherState.hash(next_nonce)),
                issuer,
                0
            )
        );
        require(VoucherState.matches(tx.outputs[0], next_nonce));
    }
}
```

### 3.3 `String(N)` & runtime string literals (Edition `"2026.4"`)

Opting into `pragma edition "2026.4";` introduces `String(N)` (`1 <= N <= 8192`) as a **nominal UTF-8-tagged counterpart to `Bytes(N)`**:

- **On-chain semantics:** Consensus bytecode treats `String(N)` identically to `Bytes(N)` and enforces only the byte-length bound `len <= N`. The VM performs **no consensus UTF-8 byte validation**, avoiding costly multi-byte state machines in script.
- **Runtime string literals:** String literals `"..."` are enabled as runtime expressions in Edition `"2026.4"`. The compiler encodes the literal's UTF-8 bytes directly via `PUSH_n` / `PUSHDATA` (typed as `String(byte_len)`).
- **Nominal separation:** `String(N)` does not implicitly coerce to `Bytes(N)` or `Bytes32`, preventing accidental mixing of human-readable labels with raw hashes or opaque byte payloads.
- **Non-fatal SDK decoding:** SDKs encode valid UTF-8 strings when constructing witnesses or bindings, and decode `String(N)` **non-fatally** (falling back losslessly rather than throwing on invalid UTF-8 byte sequences). An adversarial transaction that supplies malformed UTF-8 witness bytes therefore cannot DoS `recoverOutputState` or wallet state recovery.

### 3.4 Unit `enum` declarations (Edition `"2026.4"`)

Edition `"2026.4"` supports unit enums with `1..256` variants (`enum` is a reserved keyword):

```lotus-fragment
pragma edition "2026.4";

enum Role {
    Member,
    Moderator,
    Admin,
}
```

- **Variant syntax:** Variants are referenced with dot syntax: `Role.Admin` (and `m::Role.Admin` when module-qualified via `import ... as m;`), matching `State.hash(...)`, `SmallMap.empty()`, `MerkleMap.empty()`, `Struct.unpack(...)`, and `Contract.method`.
- **Stack representation:** On the VM stack, an enum value is represented as a canonical `Int` in `0 .. K - 1` corresponding to its 0-based declaration index (`Role.Member == 0`, `Role.Moderator == 1`, `Role.Admin == 2`).
- **Packed wire representation:** Inside packed structs, `SmallMap`, `MerkleMap`, or `Bytes` storage, an enum occupies exactly **1 byte (`u8`)** (`0x00 .. 0xFF`). Unpacking validates `tag < K` and aborts the script if any byte `>= K` is encountered.

### 3.5 Value-immutable `struct` types (Edition `"2026.4"`)

Edition `"2026.4"` introduces value-immutable `struct` records. The `struct` keyword is **contextual / Edition `"2026.4"`-scoped**, so existing `"2026.2"` and `"2026.3"` contracts using `struct` as an identifier remain unaffected.

```lotus-fragment
pragma edition "2026.4";

struct MemberRecord {
    role: Role,
    active: Bool,
    deposit: Amount,
    handle: String(32),
}

function promote(r: MemberRecord): MemberRecord {
    return MemberRecord { ..r, role: Role.Admin };
}
```

- **Construction, access & functional update:** Structs are constructed by named fields (`MemberRecord { role: Role.Member, active: true, deposit: 1000, handle: "alice" }`), read via `r.field`, and updated immutably via functional update syntax (`MemberRecord { ..r, role: Role.Admin }`).
- **Unpacked representation (default in-memory & pure helpers):** In local variables, helper arguments, and helper return values, structs live as **zero-cost multi-slot stack variables** and multi-value helper returns—emitting no packing, unpacking, or byte-copying opcodes.
- **Packed representation (wire / `state` / `SmallMap` / `MerkleMap` / `Bytes` storage / `.pack()` / `Struct.unpack(bytes)`):** Whenever a struct crosses a byte-serialization boundary, the compiler deterministically partitions its fields into two contiguous sections while preserving declaration order within each section:

```text
packed_struct = [ fixed_fields (declaration order) ] || [ var_fields (declaration order) ]
```

| Field Type | Section | Packed Width | Unpack Validation |
| --- | --- | --- | --- |
| `Bool` | Fixed | `1` byte (`0x00` or `0x01`) | Rejects any byte `>= 2`. |
| Unit `enum` (`K` variants) | Fixed | `1` byte `u8` (`0 .. K - 1`) | Rejects any byte `>= K`. |
| `Int` / `Amount` | Fixed | `16` bytes signed LE | Direct `SLICE` (`0x95`) to VM `N(x)`. |
| `Bytes8` (Edition `"2026.5"`) | Fixed | `8` bytes | Direct `SLICE` (`0x95`). |
| `Bytes32` / `PublicKey` / tagged 32-byte hashes | Fixed | `32` bytes | Direct `SLICE` (`0x95`). |
| `String(N)` / `Bytes(N)` | Variable tail | `2`-byte `u16` LE length `\|\| raw bytes` | `2 SPLIT SWAP PUSH_1(0x00) CAT BIN2NUM SPLIT`; validates `len <= N` for each field and `SIZE == 0` at the end of the tail to reject trailing bytes. |

- Nested structs inline their packed representation recursively; worst-case packed byte size is statically checked against `MAX_ELEMENT_BYTES` (`8,192` bytes, `E0707`).

### 3.6 `SmallMap<K, V, MAX_N>` (Edition `"2026.4"`)

`SmallMap<K, V, MAX_N>` (`1 <= MAX_N <= 64`) is a value-immutable bounded key-value map stored as a single canonical `Bytes` blob in `state`:

- **Key types `K`:** `Bytes32`, `PublicKey`, `TokenId`, `Amount`, `String(N)`, or `Bytes(N)`.
- **Canonical wire format:**
  - Byte `0`: `count: u8` (`0 .. MAX_N`). Reading `map.len()` slices byte `0` via `SLICE` (`0x95`) in **$O(1)$ with 0 loops**.
  - Bytes `1..`: `count` packed `(key, value)` entries **strictly sorted ascending** by canonical unsigned little-endian `LESSSWAP` (`0x93`) key order. Duplicate or out-of-order keys are impossible in any map produced by `SmallMap` operations and are rejected on canonical validation.

| Operation | Signature | Semantics & Lowering |
| --- | --- | --- |
| `SmallMap.empty()` | `() -> SmallMap<K, V, MAX_N>` | Canonical empty blob (`0x00`). |
| `map.len()` | `() -> Int` | $O(1)$ via `SLICE` on byte `0` (`0` loops). |
| `map.has(k)` | `(K) -> Bool` | Bounded membership scan (`ENUMERATE(MAX_N)`). |
| `map.get(k)` | `(K) -> V` | Returns value for `k`; aborts if `k` is absent. |
| `map.try_get(k)` | `(K) -> (Bool, V)` | Multi-return `let (found, val) = map.try_get(k);`; never aborts on absence. |
| `map.set(k, v)` | `(K, V) -> SmallMap<K, V, MAX_N>` | Returns a new canonical map inserting or replacing `k` via `SLICE` / `SPLICE` (`0x95` / `0x96`), aborting if inserting would exceed `MAX_N`. |
| `map.delete(k)` | `(K) -> SmallMap<K, V, MAX_N>` | Returns a new canonical map with `k` removed via `SPLICE` (no-op if absent). |
| `for k in map.keys() { ... }` | Loop over keys | Lowers to literal-bounded `ENUMERATE(MAX_N)`. |
| `for (k, v) in map { ... }` | Loop over entries | Lowers to literal-bounded `ENUMERATE(MAX_N)` unpacking `(k, v)` each iteration. |

- **Compile-time safety checks:**
  - **Loop-depth accounting:** Every `SmallMap` `ENUMERATE(MAX_N)` loop—whether explicit (`for k in map.keys()`, `for (k, v) in map`) or lowered inside `has`/`get`/`try_get`/`set`/`delete`—counts toward the VM's depth-2 loop nesting cap (`E0108`).
  - **Worst-case byte size check:** The compiler statically verifies `1 + MAX_N * (max_encoded_key_bytes + max_encoded_value_bytes) <= 8,192` (`MAX_ELEMENT_BYTES`, `E0707`) so no map operation can exceed the VM element size limit at runtime.

```lotus-fragment
pragma edition "2026.4";

state inline AllowlistState {
    members: SmallMap<PublicKey, Role, 32>,
}

contract Guild<admin: PublicKey> {
    function grant(
        sig: Signature,
        members: SmallMap<PublicKey, Role, 32>,
        target: PublicKey,
        role: Role
    ) {
        require(checksig(sig, admin));
        require(AllowlistState.verify(members));
        let updated = members.set(target, role);
        require(updated.len() <= 32);
        require(AllowlistState.matches(tx.outputs[0], updated));
    }
}
```

### 3.7 `MerkleMap<K, V>` (Edition `"2026.4"`)

`MerkleMap<K, V>` is an unbounded, value-immutable key-value map represented on-chain as a **32-byte Sparse Merkle Tree (SMT) root** in `state`, lowered to the `SMT_ROOT` (`0xc7`) opcode ([Scripts and opcodes](scripts.md#merkle-root-opcodes)):

- **Domain-separated key and leaf hashing:** Uses the standard Lotus tagged BLAKE3 framing `TaggedHash(tag, payload) = BLAKE3(ASCII(tag) || 0x00 || payload)`:
  - **SMT key (32 bytes):** `TaggedHash("Lotus/smt-key", encode(k))`
  - **Present leaf (32 bytes):** `TaggedHash("Lotus/smt-leaf", encode(v))`
  - **Absent leaf (32 bytes):** `0x00..00` (32 zero bytes)
  - **Empty map root:** `MerkleMap.empty()` (`EMPTY_SMT_ROOT`, the precomputed 256-level empty-subtree root).
- **Honest witness-verified API:** On-chain scripts cannot traverse external storage, so every lookup or mutation takes explicit witness proof parameters `(mask: Bytes32, siblings: Bytes(8192))`. The compiler records `MerkleMap<K, V>` in `artifact.types` ([Script and wallet ABI](script-abi.md#types-layout-table-in-lotuscontract-artifact2)) so SDKs can automatically reconstruct map state from Chronik (`reconstructMerkleMap`) and supply proofs (`buildSmtProof`).

| Operation | Signature | Semantics & Lowering |
| --- | --- | --- |
| `MerkleMap.empty()` | `() -> MerkleMap<K, V>` | Pushes constant 32-byte `EMPTY_SMT_ROOT`. |
| `map.verify(k, v, mask, siblings)` | `(K, V, Bytes32, Bytes(8192)) -> Bool` | Single `SMT_ROOT`: computes root for `(smt_leaf(v), smt_key(k), mask, siblings)` and compares against `map`. |
| `map.is_absent(k, mask, siblings)` | `(K, Bytes32, Bytes(8192)) -> Bool` | Single `SMT_ROOT`: computes root for `(0x00..00, smt_key(k), mask, siblings)` and compares against `map`. |
| `map.insert(k, v, mask, siblings)` | `(K, V, Bytes32, Bytes(8192)) -> MerkleMap<K, V>` | Paired `SMT_ROOT`: verifies `k` is absent (`0x00..00` leaf matches `map`), then returns new root with `smt_leaf(v)`. |
| `map.update(k, old_v, new_v, mask, siblings)` | `(K, V, V, Bytes32, Bytes(8192)) -> MerkleMap<K, V>` | Paired `SMT_ROOT`: verifies `(k, old_v)` matches `map`, then returns new root with `smt_leaf(new_v)`. |
| `map.delete(k, old_v, mask, siblings)` | `(K, V, Bytes32, Bytes(8192)) -> MerkleMap<K, V>` | Paired `SMT_ROOT`: verifies `(k, old_v)` matches `map`, then returns new root with `0x00..00` leaf. |

```lotus-fragment
pragma edition "2026.4";

state inline RegistryState {
    balances: MerkleMap<PublicKey, Amount>,
}

contract Ledger<operator: PublicKey> {
    function credit(
        sig: Signature,
        balances: MerkleMap<PublicKey, Amount>,
        account: PublicKey,
        old_bal: Amount,
        delta: Amount,
        mask: Bytes32,
        siblings: Bytes(8192)
    ) {
        require(checksig(sig, operator));
        require(delta > 0);
        require(RegistryState.verify(balances));
        let next = balances.update(account, old_bal, old_bal + delta, mask, siblings);
        require(RegistryState.matches(tx.outputs[0], next));
    }
}
```

---


### 3.8 Edition `"2026.5"`

Edition `"2026.5"` includes all of `"2026.4"` and adds:

- **Genesis opcode builtins:** `popcount`, `keccak256`, `sha3_256` and `bit_shr` (§5), `wots_pk` and `tweak_merkle`, `bls_g1_msm` and `bls_pairing_check`, and the signature builtins that name a scheme: `checksig_with`, `checkmultisig_with` and `checkdatamultisig` (§5), plus `checkdatasig` algorithms 4–6 (ML-DSA) and 7–9 (SHRINCS). Under an older edition these names are not builtins: a call to one without a helper of that name is `E0145`, and a helper of that name keeps its meaning, so contracts written for older editions compile to the same bytes.
- **Bounded integer range `for` loops, `@unroll`, and `continue` (§4.1):**
  - Constant half-open ranges `for i in start..end { ... }` (inclusive `start`, exclusive `end`, `0 <= end - start <= 256`), template-parameterized ranges `for i in 0..N { ... }`, and runtime-bounded ranges `for i in 0..count max K { ... }` / `for i in start..end max K { ... }` (`1 <= K <= 256`).
  - Range loops lower directly to `ENUMERATE` / `ENDENUMERATE` with a literal bound immediately before `ENUMERATE`, so `staticInvocationCu` and `dynamicSignatureChecks` charge the exact bound `K` rather than `256`. Runtime-bounded loops emit a fail-closed `require(count >= 0 && count <= K)` check before `ENUMERATE` and exit early via `N(1) COND_BREAK` once `idx >= count`.
  - Opt-in `@unroll for i in start..end { ... }` unrolls compile-time-constant ranges up to `16` iterations, constant-folding `i` in each iteration without consuming a VM loop nesting level. Inside `@unroll`, `break;` uses a compiler-managed `done` flag rather than `OP_BREAK`, so breaking out of an unrolled inner loop never exits an enclosing `ENUMERATE` loop.
  - `continue;` skips the remainder of the current iteration via a guarded `IF` block while preserving exact stack height across inner `let` bindings.
- **Fixed-width `Bytes8` bitboards, infix bitwise operators, and `bit64(sq)` (§2.4, §3.1, §5.3):**
  - `Bytes8` is an exact 8-byte fixed-width type (matching `Bytes32`, including 8-byte fixed fields in packed structs and full SDK/runtime validation).
  - Unary `~` (`BP 70`) and infix `&` (`BP 48`), `^` (`BP 46`), `|` (`BP 44`) preserve equal fixed widths (`Bytes8` or `Bytes32`) and reject mismatched widths (`E0405`). Their precedence is tighter than relational and equality operators, avoiding the C `a & b != 0` precedence trap.
  - `bit64(sq: Int): Bytes8` validates `within(sq, 0, 64)` (fail-closed on out-of-range squares) and produces the single-bit 8-byte mask for square `sq` (constant-folded when `sq` is a compile-time constant).

```lotus
pragma edition "2026.5";

contract SlidingRayCheck {
  function verify_ray(occ: Bytes8, zero8: Bytes8, start_sq: Int, step: Int, dist: Int, target_sq: Int) {
    require(dist >= 0 && dist <= 7);
    let reached: Int = 0;
    for i in 0..dist max 7 {
      let sq: Int = start_sq + (i + 1) * step;
      if sq == target_sq {
        reached = 1;
        break;
      }
      require(occ & bit64(sq) == zero8);
    }
    require(reached == 1);
  }
}
```

```lotus
pragma edition "2026.5";

contract EthereumSigner {
  function spend(pk: Bytes(64)) {
    require(size(keccak256(pk)) == 32);
  }
}
```

## 4. Statements & Control Flow

### 4.1 Method statements (`contract` / `token` bodies)

| Statement | Syntax | Semantics & Lowering |
| --- | --- | --- |
| Requirement | `require(expr);` | Evaluates `expr: Bool` and aborts if false (`VERIFY`). Top-level `require(a && b)` is split into sequential requirements so `CHECKSIG`/`EQUAL`/`NUMEQUAL` fuse cleanly into `*VERIFY` opcodes. |
| Conditional | `if expr { ... } [else { ... }]` | `expr` must be `Bool` (`E0404`). Lowers to `IF ... ELSE ... ENDIF`. Parentheses around `expr` are optional. |
| Bounded loop | `for inp in tx.inputs { ... }` / `for out in tx.outputs { ... }` / `for k in map.keys() { ... }` / `for (k, v) in map { ... }` / `for i in start..end { ... }` / `for i in start..end max K { ... }` / `@unroll for i in start..end { ... }` | Input/output loops lower to `TXINPUTCOUNT ENUMERATE ... DROP ENDENUMERATE` or `TXOUTPUTCOUNT ENUMERATE ... DROP ENDENUMERATE`. In Edition `"2026.4"`, `SmallMap` loops lower to literal-bounded `ENUMERATE(MAX_N)` (§3.6). In Edition `"2026.5"`, integer range loops lower to literal-bounded `ENUMERATE(end - start)` (or `ENUMERATE(K)` with fail-closed range validation and `N(1) COND_BREAK` for `max K`), and `@unroll` statically unrolls constant ranges `<= 16` without consuming a VM loop level (§3.8). Maximum **2 nested VM loops** (`E0108`), including `SmallMap` `ENUMERATE` loops. Loop variables cannot shadow an existing binding (`E0206`). |
| Early loop exit | `break;` | Allowed only inside a `for` loop (`E0124`). Inside an `ENUMERATE` loop, drops loop-local stack items and emits `N(1) BREAK` (or `N(1) COND_BREAK` for guarded breaks). Inside an Edition `"2026.5"` `@unroll` loop, sets a compiler-managed `done` flag so it exits only the unrolled loop and never breaks an enclosing `ENUMERATE` loop. |
| Loop continuation (`"2026.5"`) | `continue;` | Allowed only inside a `for` loop (`E0124`). Drops inner block-local `let` bindings and skips the remainder of the current iteration via a guarded `IF` block, preserving exact stack height at `ENDENUMERATE` (and across `@unroll` iterations). |
| Multi-return binding | `let (a, b) = builtin(...);` | Binds the two stack outputs of `mul128_wide`, `add_carry`, `sub_carry`, `split`, `less_swap`, `tx_token_balance`, or (in Edition `"2026.4"`) `map.try_get(k)` (`E0125`). Cannot shadow an existing binding (`E0208`). |
| Numeric local init/update | `x = expr;`, `x += expr;`, `x -= expr;` | `x` must be `Int` or `Amount` (`E0408`). A new local **must be initialized at method top level** with `=` (`E0410`) so its stack slot exists across branches and loops; updates inside `if`/`for` mutate that slot via `PICK`/`ADD`/`SUB`/`ROLL`. |

### 4.2 Helper statements (`function name(...): T`)

Pure helpers inline completely at call sites (parameters use hygienic call-by-name substitution; `let` evaluates once and binds a stack slot). The VM never executes a function call.

- Allowed statements:
  - `let name: Type = expr;` — typed immutable local (cannot shadow, `E0208`).
  - `let (a, b) = multi_return(...);` — 2-tuple destructuring.
  - `require(expr);` — inline precondition check.
  - `if expr { ... } [else { ... }]` — bounded conditional (cannot contain `return`).
  - `return expr;` — **required as the final top-level statement** of the helper (`E0123`).
- Disallowed inside helpers: `for` loops (`E0122`, so inlining cannot silently exceed the depth-2 loop cap), mutable assignments (`=`, `+=`, `-=`), and direct/mutual recursion (`E0503`).

---

## 5. Builtins, Introspection & VM Opcode Reference

### 5.1 Transaction & invocation introspection

| Builtin / Member | Receiver / Args | Return Type(s) | Emitted Opcode(s) | Notes / Safety Guards |
| --- | --- | --- | --- | --- |
| `tx.id` | — | `TxId` | `TXID` (`0xce`) | Current transaction ID. |
| `tx.chain_id` | — | `ChainId` | `CHAINID` (`0xcf`) | 32-byte network/chain domain separator; bind in off-chain vouchers to block cross-network replay. |
| `tx.mint_count` | — | `Int` | `TXMINTCOUNT` (`0xcb`) | Number of mint inputs in the transaction. |
| `tx.inputs[k]` | `k: Int` | `InputIndex` | *(pushes index `k`)* | Pratt-indexed input handle; `k` checked against bounds by downstream opcodes. |
| `tx.outputs[k]` | `k: Int` | `OutputIndex` | *(pushes index `k`)* | Pratt-indexed output handle; ideal for injective O(1) payout layouts (`tx.outputs[2 * this.input_index]`). |
| `tx.read_count` | — | `Int` | `TXREADCOUNT` (`0x85`) | Edition `2026.5` and later, like every `tx.reads` member. Number of read inputs ([Transactions](transactions.md#read-inputs)). `tx.inputs` and `for inp in tx.inputs` never see reads. |
| `tx.reads[j].value` / `.token_id` / `.flags` / `.state_root` | `j: Int` | `Amount` / `TokenId` / `Int` / `StateRoot` | `j N(field) READCOIN` (`0x86`), fields 1, 2, 0, 3 | Fields of the coin read by read input `j`. **Check `token_id` before trusting any other field**: anyone can make a coin with the same value, branches and state, but not with another issuer's token. |
| `tx.reads[j].branch(k)` / `branch_count()` / `path_count()` | `j: Int`, `k` a constant 0–3 | `Bytes32` / `Int` / `Int` | `READCOIN` fields 5 + `k`, 4, 9 | A computed `k` is refused, because `READCOIN` takes the field as one number. |
| `tx.reads[j].output_bytes` / `.txid` / `.vout` | `j: Int` | `Bytes(8192)` / `TxId` / `Int` | `READCOIN` fields 10, 11, 12 | The read coin's serialized output and outpoint. |
| `tx_token_balance(asset)` | `asset: TokenId` | `(Amount, Amount)` | `TXTOKENBALANCE` (`0xec`) | Multi-return `let (total_in, total_out) = tx_token_balance(asset);`. Net minted delta is `total_out - total_in`. |
| `tx_token_in(asset)` | `asset: TokenId` | `Amount` | `TXTOKENBALANCE; DROP` | Sum of input coin values for `asset`. |
| `tx_token_out(asset)` | `asset: TokenId` | `Amount` | `TXTOKENBALANCE; NIP` | Sum of output coin values for `asset`. |
| `this.root` | — | `ContractRootHash` (contract) / `TokenId` (token) | `BRANCHROOT` (`0xf2`) | Active branch root (in `contract`) or active token ID (in `token`). |
| `this.input_index` | — | `Int` | `INPUTINDEX` (`0xd0`) | 0-based index of the currently executing input. |
| `this.active_branch_index` | — | `Int` | `ACTIVEBRANCHINDEX` (`0xf5`) | 0-based index of the active branch within the spending coin's policy. |
| `this.coin.value` | spend only | `Amount` | `INPUTINDEX; UTXOVALUE` (`0xd6`) | Rejected in `token` mint methods (`E0411`). |
| `this.coin.token_id` | spend only | `TokenId` | `INPUTINDEX; UTXOTOKENID` (`0xd7`) | All-zero 32 bytes for native XPI. Rejected in mints (`E0411`). |
| `this.coin.txid` | spend only | `TxId` | `INPUTINDEX; OUTPOINTTXID` (`0xd2`) | Outpoint transaction ID of the coin being spent. |
| `this.coin.vout` | spend only | `Int` | `INPUTINDEX; OUTPOINTINDEX` (`0xd3`) | Outpoint output index of the coin being spent. |
| `this.coin.path_index` | spend only | `Int` | `INPUTINDEX; INPUTPATHINDEX` (`0xd5`) | Chosen MAST path index for this input. |
| `this.coin.flags` | spend only | `Int` | `INPUTINDEX; UTXOFLAGS` (`0xde`) | Spent coin output flags (`0` native, `1` token, `4` native+state, `5` token+state). |
| `this.coin.state_root` | spend only | `StateRoot` | `INPUTINDEX; UTXOSTATEROOT` (`0xee`) | Inline `HAS_STATE` 32-byte commitment on the spent coin. |
| `this.coin.branch(k)` / `branch_count()` | `k: Int` / — | `Bytes32` / `Int` | `INPUTINDEX; UTXOBRANCH` (`0xd9`) / `UTXOBRANCHCOUNT` (`0xd8`) | Reads branch root `k` or total branch count of the spent coin. |
| `this.coin.path(k)` / `path_count()` | `k: Int` / — | `Bytes(8192)` / `Int` | `INPUTINDEX; UTXOPATH` (`0xdb`) / `UTXOPATHCOUNT` (`0xda`) | Reads path `k` or total path count of the spent coin. |
| `inp.is_spend` | `inp: InputIndex` | `Bool` | `INPUTFLAGS; N(1); NUMEQUAL` | **Always guard `inp.coin.*`, `inp.txid`, `inp.vout`, `inp.requires_branch(...)` with `inp.is_spend`** because mint inputs have no spent UTXO. |
| `inp.txid` / `inp.vout` / `inp.path_index` | `inp: InputIndex` | `TxId` / `Int` / `Int` | `OUTPOINTTXID` / `OUTPOINTINDEX` / `INPUTPATHINDEX` | Also accessible via `inp.coin.*`. Guard with `inp.is_spend`. |
| `inp.value` / `inp.token_id` / `inp.flags` / `inp.state_root` | `inp: InputIndex` | `Amount` / `TokenId` / `Int` / `StateRoot` | `UTXOVALUE` / `UTXOTOKENID` / `UTXOFLAGS` / `UTXOSTATEROOT` | Also accessible via `inp.coin.*`. Guard with `inp.is_spend`. |
| `inp.branch(k)` / `branch_count()` / `path(k)` / `path_count()` | `inp: InputIndex` | `Bytes32` / `Int` / `Bytes(8192)` / `Int` | `UTXOBRANCH` / `UTXOBRANCHCOUNT` / `UTXOPATH` / `UTXOPATHCOUNT` | Also accessible via `inp.coin.*`. Guard with `inp.is_spend`. |
| `inp.requires_branch(root)` | `inp: InputIndex`, `root: BranchRoot` | `Bool` | `UTXOREQUIRESBRANCH` (`0xdd`) | True iff every spending path of `inp`'s coin requires `root`. Guard with `inp.is_spend`. |
| `out.value` / `out.token_id` / `out.flags` / `out.state_root` | `out: OutputIndex` | `Amount` / `TokenId` / `Int` / `StateRoot` | `OUTPUTVALUE` (`0xe1`) / `OUTPUTTOKENID` (`0xe2`) / `OUTPUTFLAGS` (`0xe0`) / `OUTPUTSTATEROOT` (`0xef`) | Inspects transaction output `out`. |
| `out.branch(k)` / `branch_count()` / `path(k)` / `path_count()` | `out: OutputIndex` | `Bytes32` / `Int` / `Bytes(8192)` / `Int` | `OUTPUTBRANCH` (`0xe4`) / `OUTPUTBRANCHCOUNT` (`0xe3`) / `OUTPUTPATH` (`0xe6`) / `OUTPUTPATHCOUNT` (`0xe5`) | Inspects output MAST policy structure. |
| `out.requires_branch(root)` | `out: OutputIndex`, `root: BranchRoot` | `Bool` | `OUTPUTREQUIRESBRANCH` (`0xe8`) | True iff every spending path of `out` requires `root` (covenant propagation). |
| `out.exclusive_branch(root)` | `out: OutputIndex`, `root: BranchRoot` | `Bool` | `OUTPUTEXCLUSIVEBRANCH` (`0xe9`) | True iff every spending path of `out` requires `root` **and** at least one path consists of `root` alone (`[i]`). Pair with `out.branch_count() == 1 && out.path_count() == 1` to force `branches == [root], paths == [[0]]` so extra paths like `[[0], [0, 1]]` cannot hide a payout from standard wallets. |
| `out.continues_branch(root)` | `out: OutputIndex`, `root: BranchRoot` | `Bool` | `OUTPUTCONTINUESBRANCH` (`0xea`) | True iff `out` preserves the policy structure of `this.coin` with the active branch replaced by `root` (and all other paths/branches intact). |

> **Lowered transaction opcodes:** `TXINPUTCOUNT` (`0xc9`) and `TXOUTPUTCOUNT` (`0xca`) are emitted automatically by `for inp in tx.inputs` and `for out in tx.outputs`. Lock-time bounds are enforced via `check_lock` (`CHECKLOCKTIMEVERIFY`) and `check_sequence` (`CHECKSEQUENCEVERIFY`).

### 5.2 Arithmetic, comparisons & wide math

| Builtin / Operator | Signature | Return Type(s) | Emitted Opcode(s) | Notes / Safety Guards |
| --- | --- | --- | --- | --- |
| `+`, `-`, `*`, `/`, `%` | `(Num, Num)` | `Amount` or `Int` | `ADD` (`0x9e`), `SUB` (`0x9f`), `MUL` (`0xa0`), `DIV` (`0xa1`), `MOD` (`0xa2`) | Checked `int128` arithmetic (overflow/div-by-zero aborts). Guard dynamic `/` and `%` divisors to avoid `W0704`. |
| Unary `-` | `(Int)` | `Int` | `NEGATE` (`0x9a`) | Checked negation (`-INT_MIN` aborts). |
| `==`, `!=` | `(T, T)` | `Bool` | `EQUAL` (`0x91`), `EQUAL; NOT` | `EQUAL; VERIFY` fuses to `EQUALVERIFY` (`0x92`). |
| `<`, `>`, `<=`, `>=` | `(Num, Num)` | `Bool` | `LESSTHAN` (`0xa9`), `GREATERTHAN` (`0xaa`), `LESSTHANOREQUAL` (`0xab`), `GREATERTHANOREQUAL` (`0xac`) | Signed `int128` comparisons. |
| `!`, `&&`, `\|\|` | `(Bool)` / `(Bool, Bool)` | `Bool` | `NOT` (`0x9c`), short-circuit `IF/ELSE/ENDIF` | Short-circuiting prevents executing right-hand side on failure (e.g., `inp.is_spend && inp.requires_branch(...)`). |
| `abs(x)` | `(T: Int \| Amount)` | `T` | `ABS` (`0x9b`) | Checked absolute value. |
| `min(a, b)` / `max(a, b)` | `(Num, Num)` | `Amount` or `Int` | `MIN` (`0xad`) / `MAX` (`0xae`) | Signed minimum / maximum. |
| `within(x, lo, hi)` | `(Num, Num, Num)` | `Bool` | `WITHIN` (`0xaf`) | Half-open range check `lo <= x && x < hi`. |
| `sqrt(x)` | `(Num)` | `Int` | `SQRT` (`0xb4`) | Exact integer floor square root (`x >= 0`; negative aborts). |
| `log(x)` | `(Num)` | `Int` | `LOG` (`0xb3`) | Integer floor base-2 logarithm (`x > 0`; non-positive aborts). |
| `mulpow2(x, k)` | `(T: Num, k: Int)` | `T` | `MULPOW2` (`0xa3`) | Checked `x * 2^k` (arithmetic right shift for negative `k`). |
| `mul_mod(a, b, m)` | `(Num \| Bytes, Num \| Bytes, Num \| Bytes)` | `Int`, or `Bytes(8192)` when `m` is bytes | `MULMOD` (`0x83`) | `(a * b) mod m`, the residue in `[0, m)` whatever the signs; `m <= 0` aborts. Wide numbers (up to 1,024 bytes, e.g. RSA or field elements) are byte strings holding the VM's little-endian signed number; the result has `m`'s width. |
| `mod_exp(base, e, m)` | same | same | `MODEXP` (`0xf9`) | `base^e mod m`; `e < 0` or `m <= 0` aborts; `0^0 mod m` is `1 mod m`. Emitted as `base m e MODEXP`, so a constant exponent is charged at its bit length. |
| `mod_inv(a, m)` | `(Num \| Bytes, Num \| Bytes)` | same | `MODINV` (`0xfa`) | `a⁻¹ mod m` in `[0, m)`; aborts when `gcd(a, m) ≠ 1` or `m <= 0`. All three are allowed in views. |
| `mul128_wide(a, b)` | `(Num \| Bytes, Num \| Bytes)` | `(Bytes(8192), Bytes(8192))` | `MUL128_WIDE` (`0xb2`) | **2-tuple:** `let (hi, lo) = mul128_wide(a, b);`. Exact 256-bit product as two 16-byte limbs—eliminates overflow in AMM constant-product math. |
| `add_carry(a, b, cin)` | `(Num \| Bytes, Num \| Bytes, Int)` | `(Bytes(8192), Int)` | `ADDCARRY` (`0xb0`) | **2-tuple:** `let (sum, carry_out) = add_carry(a, b, cin);`. Multi-limb addition. |
| `sub_carry(a, b, bin)` | `(Num \| Bytes, Num \| Bytes, Int)` | `(Bytes(8192), Int)` | `SUBCARRY` (`0xb1`) | **2-tuple:** `let (diff, borrow_out) = sub_carry(a, b, bin);`. Multi-limb subtraction. |
| `less_swap(a, b)` | `(Bytes, Bytes)` | `(Bytes, Bytes)` | `LESSSWAP` (`0x93`) | **2-tuple:** `let (smaller, larger) = less_swap(a, b);`. Unsigned lexicographic byte ordering (used for 256-bit limb comparison & sorted Merkle pairs). |

### 5.3 Bytes, bitwise & conversions

| Builtin | Signature | Return Type(s) | Emitted Opcode(s) | Notes |
| --- | --- | --- | --- | --- |
| `cat(a, b)` | `(Bytes, Bytes)` | `Bytes(8192)` | `CAT` (`0x88`) | Concatenates two byte strings (aborts if result exceeds 8,192 bytes). |
| `split(raw, offset)` | `(Bytes, Int)` | `(Bytes(8192), Bytes(8192))` | `SPLIT` (`0x89`) | **2-tuple:** `let (left, right) = split(raw, offset);`. Splits at byte index `offset`. |
| `size(b)` | `(Bytes)` | `Int` | `SIZE; NIP` (`0x8c`, `0x7b`) | Byte length of `b`. |
| `num2bin(x, width)` | `(Num, Int)` | `Bytes(8192)` | `NUM2BIN` (`0x8a`) | Encodes signed integer `x` into `width` little-endian bytes (e.g., `16` for canonical `int128`). |
| `bin2num(b)` | `(Bytes)` | `Int` | `BIN2NUM` (`0x8b`) | Decodes little-endian signed integer bytes to `Int`. |
| `num_bytes(x)` | `(Int)` | `Bytes(16)` | `ZERO; ADD` | Validates `x` as canonical 16-byte VM integer and exposes it as `Bytes(16)`. |
| `bit_not(b)` / `~b` | `(Bytes)` (infix `~`: `Bytes8 \| Bytes32`) | Preserves `Bytes8` / `Bytes32`, else `Bytes(8192)` | `INVERT` (`0x8d`) | Bitwise NOT over every byte. Infix `~` requires Edition `"2026.5"`. |
| `bit_and(a, b)` / `bit_or(a, b)` / `bit_xor(a, b)` / `&` / `\|` / `^` | `(Bytes, Bytes)` (infix: equal `Bytes8` or `Bytes32`) | Preserves `Bytes8` / `Bytes32`, else `Bytes(8192)` | `AND` (`0x8e`) / `OR` (`0x8f`) / `XOR` (`0x90`) | Bitwise AND / OR / XOR on equal-length byte strings. Infix `&`, `^`, `\|` require Edition `"2026.5"` and reject mismatched fixed widths (`E0405`). |
| `bit_shl(b, shift)` | `(Bytes, Int)` | Preserves `Bytes8` / `Bytes32`, else `Bytes(8192)` | `RAWLEFTBITSHIFT` (`0x94`) | Logical left bit shift on raw bytes (preserves operand byte width). |
| *(lowered)* | Packed `struct` / `SmallMap` | — | `SLICE` (`0x95`), `SPLICE` (`0x96`) | Emitted by Edition `"2026.4"` packed struct field extraction and canonical `SmallMap` reads/mutations ([Scripts and opcodes](scripts.md#index-and-width-checks)). |
| `bit_shr(b, shift)` | `(Bytes, Int)` | Preserves `Bytes8` / `Bytes32`, else `Bytes(8192)` | `>= 0` guard + `NEGATE` `RAWLEFTBITSHIFT` (`0x9a 0x94`) | Logical right bit shift on raw bytes: validates `shift >= 0` (fail-closed against `INT_MIN` negation overflow) then negates the shift count. Same length, zero fill. Edition `"2026.5"`. |
| `bit64(sq)` | `(Int)` | `Bytes8` | `WITHIN(sq, 0, 64) VERIFY` + `PUSH_8(0x0100000000000000) SWAP RAWLEFTBITSHIFT` | Returns the 8-byte bitboard with bit `sq` set (`0 <= sq < 64`; fail-closed on out-of-range squares; constant-folded when `sq` is a compile-time constant). Edition `"2026.5"`. |
| `popcount(b)` | `(Bytes)` (`Bytes8`, `Bytes32`, `Bytes(N)`) | `Int` | `POPCOUNT` (`0x97`) | Number of set bits in a byte string, `0` to `65536`. Edition `"2026.5"`. |
| `bytes32(x)` | `(Bytes32 \| TaggedHash)` | `Bytes32` | *(none — 0 bytes, 0 `cu`)* | Zero-cost downcast from any 32-byte tagged hash to raw `Bytes32`. |
| `TxId(b)`, `StateRoot(b)`, `ChainId(b)`, `SigHash(b)`, `TokenId(b)`, `BranchRoot(b)` | `(Bytes32)` | Corresponding tagged hash | *(none — 0 bytes, 0 `cu`)* | Zero-cost promotion from `Bytes32` at explicit trust boundaries. |

### 5.4 Cryptography, commitments & signatures

| Builtin | Signature | Return Type | Emitted Opcode(s) | Notes |
| --- | --- | --- | --- | --- |
| `checksig(sig, pk)` | `(Signature, PublicKey)` | `Bool` | `CHECKSIG` (`0xbb`) | BIP-340 Schnorr transaction signature verification. `false` for any signature that does not verify, the empty one (`ABSTAIN`) included; a key that is not a point is a script error. A required result compiles to `CHECKSIGVERIFY` (`0xbc`, checked in a batch) under optimizers `v1` and `v2`; a result used as a value keeps `CHECKSIG` (`320 cu`). |
| `checkmultisig(bitfield, sig_1, …, sig_m, pk_1, …, pk_n)` | `(Bytes, Signature × m, PublicKey × n)`, `1 ≤ m ≤ n ≤ 64` | `Bool` | `N(m) N(n) CHECKMULTISIG` (`0xc4`) | m-of-n BIP-340 signatures in one instruction. The compiler reads m and n from the argument types. `bitfield` is `ceil(n/8)` bytes and names the keys that signed (bit `i` of byte `i/8` selects `pk_(i+1)`, exactly m bits set); the signatures follow in key order. `true` when all m verify, `false` when any does not. Under optimizer `v2` a required result compiles to `CHECKMULTISIGVERIFY` (`0xc5`, checked in a batch); the frozen `v1` keeps `CHECKMULTISIG VERIFY`; a result used as a value keeps `CHECKMULTISIG` (`320 cu` per signature). |
| `checkdatasig(sig, msg, pk, alg)` | `(Bytes, Bytes, Bytes, Int)` | `Bool` | `CHECKDATASIG` (`0xbd`) | Verifies a signature over a 32-byte message using profile `alg` (`0`..`6`, see below). Used for oracle attestations, off-chain vouchers, and non-BIP-340 transaction signers (P-256 passkeys, Ed25519, HSM ECDSA, ML-DSA) paired with `sighash(mode)`. `true` when the signature verifies, `false` for any signature that does not (empty, of another size, or failing). A malformed key, an `alg` outside `0..6` or a message that is not 32 bytes is a script error. Under optimizer `v2` a required result compiles to `CHECKDATASIGVERIFY` (`0xc6`; the frozen `v1` keeps `CHECKDATASIG VERIFY`), which is checked in a batch (profiles 0 and 2), in parallel (1 and 3) or inline (4 to 6) and priced accordingly. |
| `checksig_with(sig, key, scheme)` | `(Bytes, Bytes, Int)` | `Bool` | `CHECKSIG` (`0xbb`) for scheme `0`, else `0 SIGHASH key N(scheme) CHECKDATASIG` (`0xbd`) | A transaction signature under any CHECKDATASIG scheme (`0` BIP340, `1` P-256, `2` Ed25519, `3` secp256k1 ECDSA, `4` ML-DSA-44, `5` ML-DSA-65, `6` ML-DSA-87), over the input's full signing message `sighash(0)`. `scheme` is a compile-time constant. Its artifact names the signature's and key's encodings and `signs: { sighash: 0, key }`. Edition `"2026.5"`. |
| `checkmultisig_with(bitfield, sig_1, …, sig_m, key_1, …, key_n, m, scheme)` | `(Bytes, Bytes × m, Bytes × n, Int, Int)`, `1 ≤ m ≤ n ≤ 64` | `Bool` | `N(m) N(n) CHECKMULTISIG` (`0xc4`) for scheme `0`, else `0 SIGHASH keys N(m) N(n) N(scheme) CHECKDATAMULTISIG` (`0xfd`) | m-of-n transaction signatures under one scheme, in one instruction. `m` and `scheme` are compile-time constants; n is the number of keys left. The bitfield and the signature order are those of `checkmultisig`. Charged the scheme's CHECKDATASIG price for each of the m signatures, with no charge for the keys. A required result compiles to `CHECKDATAMULTISIGVERIFY` (`0xfe`) under optimizer `v2`. Each signature's artifact entry carries `signs: { sighash: 0, keys, bitfield, index }`. Edition `"2026.5"`. |
| `checkdatamultisig(bitfield, sig_1, …, sig_m, msg, key_1, …, key_n, m, scheme)` | `(Bytes, Bytes × m, Bytes, Bytes × n, Int, Int)`, `1 ≤ m ≤ n ≤ 64` | `Bool` | `N(m) N(n) N(scheme) CHECKDATAMULTISIG` (`0xfd`) | m-of-n signatures over an explicit 32-byte message, for example an oracle quorum. `true` when every selected signature verifies; a signature of the wrong size or one that fails is `false`. A message not 32 bytes long, a key of the wrong size for the scheme or a malformed bitfield is a script error ([CHECKDATAMULTISIG](scripts.md#checkdatamultisig)). Not available to views. Edition `"2026.5"`. |
| `sighash(mode)` | `(Int)` | `SigHash` | `SIGHASH` (`0xc2`) | Computes the active input's transaction sighash digest for `mode` (`0` = `FULL`, `1` = `OWN_INPUT_ALL_OUTPUTS`, `2` = `OWN_INPUT_ONE_OUTPUT`). |
| `sha256(b)` / `hash256(b)` / `blake3(b)` | `(Bytes)` | `Bytes32` | `SHA256` (`0xb8`) / `HASH256` (`0xb9`) / `BLAKE3` (`0xba`) | Standard cryptographic digests (`hash256` = double SHA-256). |
| `keccak256(b)` | `(Bytes)` | `Bytes32` | `KECCAK256` (`0xb7`) | Ethereum's Keccak-256 (original Keccak padding `0x01..0x80`, not SHA3-256), for Ethereum addresses, `personal_sign` and typed-data digests. Edition `"2026.5"`. |
| `sha3_256(b)` | `(Bytes)` | `Bytes32` | `SHA3_256` (`0x84`) | FIPS 202 SHA3-256 (standard SHA-3 padding `0x06..0x80`), 32 bytes. Edition `"2026.5"`. |
| `bls_g1_msm(p_1, s_1, ..., p_k, s_k)` | `(Bytes, Bytes, ...)`, 1 to 64 pairs | `Bytes(48)` | `N(k) BLS_G1_MSM` (`0xf7`) | BLS12-381 multi-scalar multiplication: the compressed G1 point s_1·p_1 + ... + s_k·p_k, each p_i a 48-byte compressed G1 point and each s_i 32 little-endian bytes below r. The count is emitted as a constant, so the charge is for exactly k terms. A malformed point or scalar is a script error ([BLS12-381](scripts.md#bls12-381)). Negate a point with `bit_xor(p, num2bin(32, 1))`. Edition `"2026.5"`. |
| `bls_pairing_check(a_1, b_1, ..., a_k, b_k)` | `(Bytes, Bytes, ...)`, 1 to 16 pairs | `Bool` | `N(k) BLS_PAIRING_CHECK` (`0xf8`) | Whether the product of the pairings e(a_i, b_i) is one, each a_i a 48-byte G1 point and each b_i a 96-byte G2 point. A malformed point is a script error. Not available to views. Edition `"2026.5"`. |
| `leaf_hash(Contract.method)` | Compile-time symbol | `MethodLeafHash` | `PUSH_32 <hash>` | Compile-time method leaf hash of `Contract.method`; schedules dependency compilation. |
| `leaf_hash_bytes(script)` | `(Bytes)` | `Bytes32` | `LEAFHASH` (`0xbe`) | Runtime tagged branch leaf hash over arbitrary script bytes. |
| `node_hash(a, b)` | `(Bytes32, Bytes32)` | `Bytes32` | `NODEHASH` (`0xbf`) | Runtime tagged sorted Merkle interior node hash. |
| `merkle_root_sorted(leaf, proof, sel)` | `(Bytes32, Bytes, Int)` | `Bytes32` | `MERKLEROOT_SORTED` (`0xc0`) | Computes sorted Merkle root from `leaf`, concatenated 32-byte sibling `proof`, and domain `sel`. |
| `merkle_root_indexed(leaf, key, proof, sel)` | `(Bytes32, Bytes, Bytes, Int)` | `Bytes32` | `MERKLEROOT_INDEXED` (`0xc1`) | Computes indexed/keyed Merkle root from `leaf`, `key`, `proof`, and domain `sel`. |
| *(lowered)* | `MerkleMap<K, V>` | `Bytes32` | `SMT_ROOT` (`0xc7`) | 256-level sparse Merkle tree root (`Lotus/smt-node`, fixed `515 cu`), emitted by Edition `"2026.4"` `MerkleMap` `verify`/`is_absent`/`insert`/`update`/`delete` (§3.7). |
| `wots_pk(sig, msg, pk_seed, adrs_base, params)` | `(Bytes, Bytes, Bytes, Bytes, Int)` | `Bytes` | `WOTS_PK` (`0xb5`) | Generic Winternitz one-time signature public-key recovery (`16` B when `n_code == 0`, `32` B when `n_code == 1`), covering BIP 363 WOTS+C, WOTS-TW, and 32-byte plain WOTS ([Scripts and opcodes](scripts.md#hash-based-signature-primitives)). Edition `"2026.5"`. |
| `tweak_merkle(leaf, auth_path, pk_seed, adrs_base, params)` | `(Bytes, Bytes, Bytes, Bytes, Int)` | `Bytes` | `TWEAK_MERKLE` (`0xb6`) | Bottom-up tweaked-node-hash indexed Merkle root recovery (`16` B or `32` B) for FXMSS, XMSS, and FORS trees ([Scripts and opcodes](scripts.md#hash-based-signature-primitives)). Edition `"2026.5"`. |
| `contract_root(Tree)` / `merkle_root(Tree)` | Compile-time symbol | `ContractRootHash` / `TokenId` | `PUSH_32 <root>` | Compile-time MAST root of `contract` or `token` `Tree`. |

#### `checkdatasig` algorithm profiles & hardware / passkey signers

Native `checksig` always uses unmodified **BIP-340 Schnorr**. To authorize spends with other schemes—such as **P-256** (WebAuthn passkeys, Apple Secure Enclave, Android Keystore), **Ed25519**, **secp256k1 ECDSA** (legacy HSMs / signing cards) or **ML-DSA** (post-quantum)—pair `checkdatasig` with `sighash(mode)`:

| `alg` | Profile | Public Key | Signature | Message | Typical Use |
| --- | --- | --- | --- | --- | --- |
| `0` | **BIP-340 Schnorr** (`secp256k1`) | 32-byte x-only | 64-byte `(R_x \|\| s)` | 32 bytes | Oracle attestations, off-chain vouchers, preferred default. |
| `1` | **ECDSA P-256** (`secp256r1`) | 33-byte SEC1 compressed | 64-byte compact low-$S$ `r \|\| s` (no DER / high-$S$) | 32-byte pre-hashed digest | WebAuthn passkeys, Apple Secure Enclave, Android Keystore. |
| `2` | **Strict Ed25519** (prime-order subgroup) | 32-byte canonical point | 64-byte `R \|\| S` (`S < L`) | 32 bytes | Ed25519 hardware signers and cross-ecosystem keys. |
| `3` | **ECDSA `secp256k1`** | 33-byte SEC1 compressed | 64-byte compact low-$S$ `r \|\| s` (no DER / high-$S$) | 32-byte pre-hashed digest | Legacy HSMs and signing cards without BIP-340 support. |
| `4` | **ML-DSA-44** (FIPS 204, pure, empty context) | 1,312 bytes | 2,420 bytes | 32 bytes | Post-quantum keys. |
| `5` | **ML-DSA-65** (FIPS 204, pure, empty context) | 1,952 bytes | 3,309 bytes | 32 bytes | Post-quantum keys, a higher security category. |
| `6` | **ML-DSA-87** (FIPS 204, pure, empty context) | 2,592 bytes | 4,627 bytes | 32 bytes | Post-quantum keys, the highest category (5). |

Every `alg` outside `0..6` is a script error. A signature that does not verify returns `false`, whatever its size; under `require(...)` optimizer `v2` emits `CHECKDATASIGVERIFY`, which fails the script instead ([signature results](scripts.md#signature-results)). Each profile's charge, in both forms, is in the [cost schedule](costs-and-fees.md#cost-schedule). For devices that SHA-256-hash the input internally (such as WebAuthn / Secure Enclave P-256), hash the payload with `sha256(...)` in script before passing the 32-byte digest to `checkdatasig`:

```lotus
pragma edition "2026.2";

contract PasskeyGuard<p256_pk: Bytes(33)> {
    // Authorizes a spend using a P-256 hardware-enclave / WebAuthn signature (alg = 1)
    // bound directly to this transaction's FULL sighash.
    function spend(sig: Bytes(64)) {
        require(checkdatasig(sig, sha256(bytes32(sighash(0))), p256_pk, 1));
    }
}
```

### 5.5 Time locks

| Builtin | Signature | Return Type | Emitted Opcode(s) | Compile-Time Validation |
| --- | --- | --- | --- | --- |
| `check_lock(kind, bound)` | `(Int, Int)` | `Bool` | `CHECKLOCKTIMEVERIFY; N(1)` (`0xf3`) | Absolute lock: `kind` **must** be compile-time constant (`E0415`) `1` (block height, `0 .. 2^32-1`) or `2` (median time past seconds, `0 .. 2^56-1`) (`E0416`/`E0417`). |
| `check_sequence(kind, bound)` | `(Int, Int)` | `Bool` | `CHECKSEQUENCEVERIFY; N(1)` (`0xf4`) | Relative lock (**spend methods only**, `E0418` in mints): `kind` must be constant `1` (blocks) or `2` (512-second units), constant `bound` in `0 .. 65535` (`E0415`–`E0417`). |

### 5.6 State & output enforcement

| Builtin / Sugar | Signature | Return Type | Emitted Opcode(s) | Notes |
| --- | --- | --- | --- | --- |
| `state_hash(b1, ..., bk)` | `0..64` `Bytes` args | `StateRoot` | `N(k); STATEHASH` (`0xc3`) | Canonical tagged BLAKE3 state commitment over `k` byte items. |
| `state_verify(root)` | `(StateRoot)` (spend only) | `Bool` | `STATEVERIFY; N(1)` (`0xed`) | Verifies `this.coin`'s inline `HAS_STATE` root equals `root` (aborts on mismatch; `E0411` in mints). |
| `enforce_output(tpl, claim)` | `(Bytes, Int)` | `Bool` | `ENFORCEOUTPUT; N(1)` (`0xeb`) | Enforces an output matching serialized template `tpl` with claim mode `claim` (aborts if unsatisfied). |
| `S.hash(v1, ..., vk)` | Typed fields of `state S` | `StateRoot` | `NUM2BIN 16` (for `Int`/`Amount`/`Bool`) + `N(k); STATEHASH` | Declarative `state` sugar: automatically encodes scalar fields as 16-byte canonical LE integers. |
| `S.verify(v1, ..., vk)` | Typed fields of `state S` (spend only) | `Bool` | `inline`: `STATEHASH; STATEVERIFY; N(1)`<br>`separate`: `INPUTINDEX; UTXOBRANCHCOUNT; N(2); NUMEQUAL; IF INPUTINDEX; N(1); UTXOBRANCH; ...; EQUAL ELSE ZERO ENDIF` | Verifies `this.coin`'s current state matches `(v1, ..., vk)`. |
| `S.matches(io, v1, ..., vk)` | `io: InputIndex \| OutputIndex` + fields | `Bool` | `inline`: `OUTPUTSTATEROOT`/`UTXOSTATEROOT` + `STATEHASH; EQUAL`<br>`separate`: short-circuit `branch_count() == 2 && branch(1) == S.hash(...)` | Verifies an input or output (including Pratt-indexed `tx.outputs[k]`) carries state `(v1, ..., vk)`. |

Declarative `state` syntax:

```lotus-fragment
state separate SupplyState {
    issued: Amount,
    locked: Bool,
}

state inline VaultState {
    nonce: Int,
    owner_tag: Bytes32,
}
```

---

## 6. Compilation Pipeline, Packages, Artifact v2, CLI & Runtime

### 6.1 Compilation pipeline & optimizer editions

1. **Parse (`src/parser.ts`, `src/ast.ts`):** Lexer + Pratt parser enforcing source/nesting limits and portable identifier rules.
2. **Dependency scheduling (`src/scheduler.ts`):** `compileContractAsync` schedules method leaves and cross-contract `contract_root` / `leaf_hash` dependencies via memoized jobs, rejecting self/mutual cycles (`E0801`) with declaration spans.
3. **Forth-like stack IR (`src/forth-ir.ts`):** AST lowering emits structured `ForthNode` instructions (`op`, `number`, `push`, `control`) tracking stack height, UTF-8 source spans, and inline helper frames.
4. **Versioned bounded symbolic optimizer (`src/optimizer.ts`):**
   - **Peephole fusion:** `CHECKSIG; VERIFY` → `CHECKSIGVERIFY`, `CHECKDATASIG; VERIFY` → `CHECKDATASIGVERIFY` (`v2`), `CHECKMULTISIG; VERIFY` → `CHECKMULTISIGVERIFY` (`v2`), `EQUAL; VERIFY` → `EQUALVERIFY`, `NUMEQUAL; VERIFY` → `NUMEQUALVERIFY` (`v2`), `ZERO; PICK` → `DUP`, and single-argument straight-line direct consumption (e.g., `require(checksig(sig, owner))` → `PUSH_32 owner; CHECKSIGVERIFY; N(1)`, 35 bytes).
   - **Constant folding:** Checked `int128` arithmetic, canonical Booleans, equality, and hashing over adjacent known literals (constructor bindings and cross-contract hashes stay opaque so MAST roots remain bound).
   - **Symbolic stack & branch facts:** Tracks argument identities and proven `IF` / `VERIFY` facts across branches while resetting mutable state at loop boundaries.
   - **Version freezing:** `"v1"` (default) is frozen for backwards-compatible MAST roots; `"v2"` adds constant folding for `DIV`, `MOD` (guarding `INT_MIN % -1` and `/ 0`), `ABS`, `SQRT`, `MIN`, `MAX`, `CAT` (emitting `0x4c` `PUSHDATA` for `> 75` or `0` bytes), `NUMEQUALVERIFY` fusion, and symbolic stack modeling over the full opcode table. `"none"` (or `optimize: false`) disables optimization for differential testing.
5. **MAST construction & serialization:** Each method script is hashed with `Leaf(script)`. Distinct method leaves (`E0207` on collision) are sorted as unsigned little-endian 32-byte hashes and combined via largest-power-of-two splitting (`sorted-leaves-largest-power-split-v1`) into a single branch root (`policy.paths = [[0]]`).

### 6.2 Packages, locks & shared libraries (CABI-07 / CABI-08)

Multi-file projects use `lotus.toml` (strict TOML subset with `[package]`, `[dependencies]`, `[sources]`, `[replace]`) and a canonical JSON lockfile `lotus.lock` (`lotus/package-lock/1` for path-only graphs, `lotus/package-lock/2` when module paths or `[replace]` are used).

- **Offline-by-default compilation:** Only `lotus-package-fetch` touches the network (cloning pinned git tags/commits into `.lotus/deps` or `vendor/` with hooks disabled and `.git` stripped). `compilePackage` and `lotus-package-lock` read only declared local files and fail with `E0908` if any byte drifts.
- **Shared library contracts (CABI-08):** Importing an exported contract or token from a library package bakes its consensus root or method leaf into the caller via `contract_root` / `leaf_hash` and records the dependency in `artifact.links`.

### 6.3 Artifact v2 schema & provenance

Compiled contracts emit JSON conforming to `lotus/contract-artifact/2` (`tools/lotus-compiler/artifact-v2.schema.json`):

| Top-level field | Purpose |
| --- | --- |
| `schema`, `target` | `"lotus/contract-artifact/2"` and target id (`"P01-P02-P03-candidate-2026-10-14"`). |
| `contract`, `kind` | Selected tree name and `"contract"` or `"token"`. |
| `constructor`, `bindings` | Ordered constructor parameter schema and bound values. |
| `methods[]` | Ordered `args`, `invocation`, optional `mintAmountParam`, `scriptHex`, `leaf`, `proof`, `root`, UTF-8 `sourceMap` (with `expandedFrom` / `optimizedFrom`), and `staticResources` (`scriptBytes`, `opcodes`, `maxStackItems`, `helperExpansions`, `dynamicSignatureChecks`). |
| `policy` | `{ branches: [root], paths: [[0]], root, treeRecipe }`. |
| `compiler` | `{ name, version, edition, optimizerVersion }`. |
| `source` | Exact source text + bindings (single-file) or linked program AST + bindings (package) so runtimes can recompile and verify every field (`verifyArtifactSource`) before planning a call. |
| `semantics` | Optional `lotus/contract-semantics/1` provenance, assumption, invariant, and method `in`/`out` IR metadata emitted in Edition `"2026.3"`. Verified deterministically by `verifyArtifactSource`. |
| `types` | Optional `Record<string, ArtifactTypeDescriptor>` layout table emitted in Edition `"2026.4"` for declared `struct`, `enum`, `SmallMap<K, V, MAX_N>`, and `MerkleMap<K, V>` types (omitted when unused so `"2026.2"` / `"2026.3"` artifacts stay byte-identical). Verified deterministically by `verifyArtifactSource`; see [Script and wallet ABI](script-abi.md#types-layout-table-in-lotuscontract-artifact2). |
| `implements` | Optional array of verified interface conformance entries (`{ id, name, digest, methods, stateBindings? }`) emitted when a `contract` or `token` declares `implements`. Zero consensus impact; see §6.8 and [Script and wallet ABI](script-abi.md#interface-metadata-and-wallet-execution-rules). |
| `links`, `build` | Optional CABI-08 linked library contracts and CABI-07 `lotus/build-graph/1` metadata. |

### 6.4 Compiler CLI & JavaScript / TypeScript API

Package: `@givelotus/compiler` (`tools/lotus-compiler/`).

| CLI Command | Purpose |
| --- | --- |
| `lotus-contract-compile <file.lotus> <options.json> <outDir> [--trace]` | Compile a single-file contract and emit `artifact.json`, TypeScript/Python bindings, and optional `scheduler-trace.json`. |
| `lotus-contract-compile --check <file.lotus> <options.json>` | Compile + run advisory lints without writing output files. |
| `lotus-contract-compile --emit-ir <file.lotus> <options.json>` | Print Forth-IR disassembly with `optimizedFrom` provenance. |
| `lotus-contract-compile --cost <file.lotus> <options.json>` | Print static script bytes, opcodes, max stack items, signature checks, and `staticInvocationCu`. |
| `lotus-contract-compile --explain <CODE>` | Print detailed explanation for a diagnostic code (e.g., `W0701`, `E0415`). |
| `lotus-contract-compile --package <dir> <options.json> <outDir> [--trace]` | Compile a locked package workspace. |
| `lotus-compiler diff <old.json> <new.json> [--json]` | Compare two `lotus/contract-artifact/2` files semantically (`entityId`, `BranchRoot`, `lineage`, `assumptions`, `invariants`, `in`/`out` IR, `consensus -> wallet` downgrades, ABI, and `cu` deltas). |
| `lotus-compiler attest ...` / `verify-attestation` | Create or offline-verify a BIP-340 Schnorr `lotus/contract-attestation/1` envelope (`lineage`, `review`, `vectors`). |
| `lotus-package-lock <dir> [--check]` | Regenerate or verify `lotus.lock` from local files only. |
| `lotus-package-fetch <dir> [--vendor]` | Fetch pinned git dependencies into `.lotus/deps` or `vendor/` and update `lotus.lock`. |
| `lotus-package-update <dir> <alias>@<selector>` | Resolve a semver range or branch to an exact tag/commit in `lotus.toml` and fetch. |

| Module Entrypoint | Key Exports |
| --- | --- |
| `@givelotus/compiler/generic` | `compileContract`, `compileContractAsync`, `compileContractWithTrace`, `verifyArtifactSource`, `lintContract`, `generateContractTypeScript`, `generateContractPython` |
| `@givelotus/compiler/std` | `STANDARD_CONTRACTS`, `UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT`, `compileStandardContract`, `identifyStandardTemplate`, `readStandardContractSource` |
| `@givelotus/compiler/packages` | `compilePackage`, `generateLock`, `updateLock`, `resolveWorkspace`, `createSpendBundle`, `verifySpendBundleReproducibility` |
| `@givelotus/compiler/transaction-runtime` | `prepareTransactionCall`, `finalizeTransactionCall`, `estimateTransactionCuAndFee`, `simulateFeeAndAdjustChange`, `contractSpendIntent`, `contractMintIntent`, `planInvokes`, `encodeAssetOutput` |
| `@givelotus/compiler/target-compiler` | `compileTargetContract` (explicit target selection beyond default `"lotus-v2"`) |
| `@givelotus/compiler/vm` | `recoverOutputState`, `reconstructMerkleMap`, `encodePackedStruct`, `decodePackedStruct`, `encodeSmallMap`, `decodeSmallMap`, `buildSmtProof`, `smtKeyHash`, `smtLeafHash`, `EMPTY_SMT_ROOT` (also re-exported from `@givelotus/compiler`) |

### 6.5 Transaction runtime, signing modes & fees

`@givelotus/compiler/transaction-runtime` (and its Python peer `python/lotus_v2_transaction_runtime.py`) plans multi-input spend and mint transactions without performing RPC, signing, or VM execution:

1. **`prepareTransactionCall(intent)`** verifies artifact provenance (recompiling `source`), validates canonical framing, proof roots, asset accounting (`MoneyRange` `0 .. 2^62`), stateful outputs (`flags` `4` native+state or `5` token+state with 32-byte `stateRoot`), and fee floors, returning a `TransactionPlan` with `signatureRequests` keyed by `inputIndex:witnessIndex:argumentName`.
2. **Signing modes:** Each `Signature` argument specifies `null`/`"FULL"` (mode `00`, 64B), `"OWN_INPUT_ALL_OUTPUTS"` (mode `01`, 65B, spend-only), `"OWN_INPUT_ONE_OUTPUT"` (mode `02`, 65B, spend-only), or `"ABSTAIN"` (an empty slot, no signature request, for $k$-of-$n$ counting; `checksig` reads it as `false`).
3. **Fee calculation & change:** Enforces the relay fee, the token-output burn (`2 * DUST_LIMIT`), and the `cu-share` (default) or `consensus` rules using `FeeParameters`. Passing `intent.change = { output, index? }` sizes change automatically and drops sub-dust change into fees.
4. **`finalizeTransactionCall(plan, signatures)`** attaches 64-byte BIP-340 signatures (appending mode bytes for `01`/`02`) and emits final serialized transaction bytes, `txid`, and `txhash`.

### 6.6 Design by Contract (DbC) & Semantic Provenance (Edition `"2026.3"`)

Opting into `pragma edition "2026.3";` adds **Design by Contract (DbC)** clauses and **structured `///` semantic provenance** with zero consensus overhead for metadata or wallet-side checks:

1. **Zero consensus cost for metadata & `wallet` clauses:** Editing `///` annotations or `wallet`-enforced clauses emits **0 consensus VM opcodes, 0 `cu`**, and leaves `policy.root` (`BranchRoot`) **byte-for-byte identical**.
2. **Explicit `consensus` vs. `wallet` boundary:**
   - `invariant`, `in`, and `out` default to **`consensus`** enforcement: they are compiled into each method's script and committed in `BranchRoot`.
   - `wallet invariant`, `wallet in`, and `wallet out` compile to standalone `scriptHex` in `artifact.semantics` (executed locally in SDK VMs before signing) and are **excluded** from `BranchRoot`.
   - There is no global `-release` stripping flag—consensus checks can never be silently elided.

#### Contextual keywords (backwards-compatible)

- `wallet`, `invariant`, and `out` are **contextual keywords**, recognized only at contract-member position (`invariant {`, `wallet invariant {`) and method-clause position (`in {`, `out {`, `wallet in {`, `wallet out {`).
- Existing parameters or local variables named `wallet`, `out`, or `invariant` remain completely legal.
- `in` is already a keyword (`for x in ...`) and is LL(1)-unambiguous immediately following `function name(params)`.
- Using DbC clauses under `"2026.2"` fails with a diagnostic pointing to `pragma edition "2026.3";`.

#### Structured `///` annotations

Plain `//` and `/* ... */` comments remain ignored. Contiguous `///` lines immediately preceding a `contract`, `token`, `function`, or `state` attach to that item:

| Tag | Scope | Validation / Notes |
| --- | --- | --- |
| `/// @entity <id>` | `contract` / `token` | Stable logical ID across edits and roots (e.g., `lotus:gallery/vault-dbc`). At most one (`E0141`). |
| `/// @supersedes <64-hex>` | `contract` / `token` | Prior `BranchRoot`; must be 64 lowercase hex characters (`E0142`). |
| `/// @intent <text>` | `contract` / `token` | Human-readable rationale for this version or upgrade. |
| `/// @assumption <key> = <value> [(note)]` | `contract` / `token` | Repeatable structured environmental assumption (max 32, `E0143`). |
| `/// @notice <text>` | `contract` / `token` / `function` | Wallet signing summary shown to users in Vase / Rapture. |
| `/// @param <name> <text>` | `function` | Must match a declared parameter name (`E0144`). |

#### Scope isolation & deterministic lowering order

- **Universal `invariant`:** Every `invariant { ... }` block applies unconditionally to **every** method of the enclosing `contract` or `token` (no per-method opt-out). It inherits the enclosing tree's invocation context (`spend` for `contract`, `mint` for `token`—so `this.coin.*` is rejected in a `token` invariant) and `this.root` type (`ContractRootHash` vs. `TokenId`).
- **Isolated `invariant` scope:** Consensus `invariant` blocks lower first in declaration order inside an **isolated lexical scope**—all locals created inside `invariant` are dropped before `in` begins, so `invariant` locals never collide with or shift stack offsets of method code.
- **Sequential method scope:** Consensus `in` blocks → method body `{ ... }` → consensus `out` blocks lower in order within a shared sequential scope (locals bound in `in` or the body are visible in `out`).

#### `wallet` clause calling convention & `E0421`

- **`wallet invariant { ... }`:** Compiled as a standalone 0-argument script (constructor bindings + `tx`/`this.coin` introspection only).
- **`wallet in { ... }` / `wallet out { ... }`:** Compiled as a standalone script taking the **exact initial witness stack `[p1, ..., pk]`** already prepared for `function f(p1: T1, ..., pk: Tk)` (plus constructor bindings + `tx`/`this.coin` introspection).
- Referencing a body-local variable inside a `wallet` clause fails closed with **`E0421`**. Every `wallet` script enforces the same compiler limits as a method script (`MAX_SCRIPT = 8192` bytes, below the VM's 10,000-byte script limit; `MAX_OPS = 4096`; Edition `"2026.2"+` nominal hash strictness).

#### `artifact.semantics` (`lotus/contract-semantics/1`) & `lotus/contract-attestation/1`

- **`artifact.semantics` (`lotus/contract-semantics/1`):** Emitted on `lotus/contract-artifact/2` whenever a contract declares `///` provenance or DbC clauses. Contains `entityId?`, `notice?`, `lineage?: { supersedes?, intent? }`, `assumptions[]`, `invariants[]`, per-method `in`/`out` `ClauseEntry[]`, `staticChecks`, canonical typed `ir`, sorted `reads[]`, and UTF-8 `span: { start, end }` slices into `artifact.source.text`. Verified deterministically by `verifyArtifactSource()`.
- **`lotus/contract-attestation/1`:** Post-compile evidence (third-party reviews, test-vector hashes, signed root transitions) lives in a standalone JSON envelope (`kind: 'lineage' | 'review' | 'vectors'`, `entityId?`, `root`, `semanticsHash`, `previousRoot?`, `intent?`, `vectors?`, `review?`, `signedBy`, `signature`) signed with BIP-340 Schnorr over `BLAKE3("lotus/contract-attestation/1" || canonical_body)`, keeping compiler artifacts 100% reproducible.
- **`lotus-compiler diff` & `attest`:** `lotus-compiler diff <old.json> <new.json> [--json]` compares `entityId`, `BranchRoot`, `lineage`, `assumptions` (even when `BranchRoot` is identical), `invariants`, per-method `in`/`out` `ir` diffs, flags **`consensus -> wallet` downgrades**, ABI changes, and `cu` deltas. `lotus-compiler attest` / `verify-attestation` sign and verify `lotus/contract-attestation/1` envelopes offline.

See [`tools/lotus-compiler/examples/gallery/vault-dbc.lotus`](../../tools/lotus-compiler/examples/gallery/vault-dbc.lotus) for a complete Edition `"2026.3"` contract combining `///` provenance, consensus `invariant` + `in` + `out`, and `wallet invariant` + `wallet out`.

### 6.7 End-to-End SDK Covenant Usage

The standard covenant lifecycle across Lotus SDKs follows five deterministic steps:

1. **Compile or load** the `lotus/contract-artifact/2` JSON and verify source provenance (`verifyArtifactSource` / `assertContractArtifact`).
2. **Prepare** the spend or mint call (`prepareContractCall` for single-input calls, or `prepareTransactionCall` with `contractSpendIntent` / `contractMintIntent` for fee-planned multi-input transactions).
3. **Run `walletChecks` locally** in the SDK VM before signing—rejecting any transaction that violates `wallet invariant`, `wallet in`, or `wallet out` clauses.
4. **Sign** each BIP-340 Schnorr `SignatureRequest.digest` with the appropriate key.
5. **Finalize** (`finalizeContractCall` / `finalizeTransactionCall`) to produce the serialized transaction wire bytes, `txid`, and `txhash`.

<!-- sdk-tabs:start -->
#### TypeScript

```ts
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1';
import { hex, unhex } from '@givelotus/compiler';
import { compileContract, verifyArtifactSource } from '@givelotus/compiler/generic';
import { prepareContractCall, finalizeContractCall } from '@givelotus/compiler/call-runtime';

// 1. Compile Edition "2026.3" covenant & verify deterministic artifact + semantics
const source = readFileSync('tools/lotus-compiler/examples/gallery/vault-dbc.lotus', 'utf8');
const artifact = compileContract(source, {
  contract: 'VaultDbC',
  edition: '2026.3',
  optimizer: 'v2',
  bindings: { owner: ownerPubHex, guardian: guardianPubHex, recovery_height: 1000n },
});
verifyArtifactSource(artifact);

// 2. Prepare single-input call (or use prepareTransactionCall for multi-input fee planning)
const plan = prepareContractCall(artifact, 'preserve', {
  profile: artifact.target,
  chainId,
  prevTxid,
  prevIndex: 0,
  sequence: 0xffffffff,
  coin: { flags: 0, value: 50_000n, branches: [artifact.policy.root], paths: [[0]] },
  outputs: [{ flags: 0, value: 50_000n, branches: [artifact.policy.root], paths: [[0]] }],
}, { signature: null });

// 3. Execute walletChecks locally in the SDK P03 VM before signing
for (const check of plan.walletChecks ?? []) {
  const result = evaluateP03Script(check.scriptHex, plan, check.kind);
  if (!result.ok) throw new Error(`Wallet check ${check.id} (${check.kind}) failed: ${result.error}`);
}

// 4. Sign BIP-340 digests
const signatures: Record<string, Uint8Array> = {};
for (const req of plan.requests) {
  signatures[req.argument] = schnorr.sign(unhex(req.digest, 32), ownerPrivBytes);
}

// 5. Finalize wire bytes
const finalized = finalizeContractCall(plan, signatures);
console.log('txid:', finalized.txid, 'wire:', hex(finalized.wire));
```

#### Python

```python
import json
from pathlib import Path
from lotus_v2_call_runtime import (
    assert_contract_artifact,
    prepare_contract_call,
    finalize_contract_call,
)

# 1. Load & verify compiled lotus/contract-artifact/2 JSON (with artifact.semantics)
artifact = json.loads(Path("out/artifact.json").read_text())
assert_contract_artifact(artifact)

# 2. Prepare contract call
plan = prepare_contract_call(
    artifact,
    "preserve",
    {
        "profile": artifact["target"],
        "chainId": chain_id,
        "prevTxid": prev_txid,
        "prevIndex": 0,
        "sequence": 0xFFFFFFFF,
        "coin": {"flags": 0, "value": 50_000, "branches": [artifact["policy"]["root"]], "paths": [[0]]},
        "outputs": [{"flags": 0, "value": 50_000, "branches": [artifact["policy"]["root"]], "paths": [[0]]}],
    },
    {"signature": None},
)

# 3. Execute walletChecks locally in the Python P03 VM before signing
for check in plan.get("walletChecks", []):
    res = evaluate_p03_script(check["scriptHex"], plan, check["kind"])
    if not res["ok"]:
        raise RuntimeError(f"Wallet check {check['id']} ({check['kind']}) failed: {res['error']}")

# 4. Sign BIP-340 digests
signatures = {
    req["argument"]: sign_bip340(bytes.fromhex(req["digest"]), owner_priv_bytes)
    for req in plan["requests"]
}

# 5. Finalize wire bytes
finalized = finalize_contract_call(plan, signatures)
print("txid:", finalized["txid"], "wire:", finalized["wire"].hex())
```

#### Dart

```dart
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:lotus_dart/contract_runtime.dart';
import 'package:lotus_dart/src/multichain/curve.dart' show signSchnorrBip340;

void runVaultPreserve({
  required String chainId,
  required String prevTxid,
  required Uint8List ownerPrivKey,
  required String feeFundingTxid,
  required AssetOutput feeCoin,
}) {
  // 1. Load & verify compiled lotus/contract-artifact/2 JSON
  final artifactJson =
      jsonDecode(File('out/artifact.json').readAsStringSync()) as Map<String, dynamic>;
  final artifact = ContractArtifact.fromJson(artifactJson);
  assertContractArtifact(artifact);

  final vaultCoin = AssetOutput(
    flags: 0,
    value: BigInt.from(50000),
    branches: [artifact.policy.root],
    paths: const [[0]],
  );

  // 2. Plan multi-input transaction (vault coin + wallet fee input)
  final plan = prepareTransactionCall(TransactionIntent(
    profile: artifact.target,
    chainId: chainId,
    fee: FeePolicy(parameters: specFeeParameters, rule: FeeRule.cuShare),
    inputs: [
      SpendInput(
        prevTxid: prevTxid,
        prevIndex: 0,
        sequence: 0xffffffff,
        coin: vaultCoin,
        pathIndex: 0,
        witnesses: [
          SelectedWitness(
            artifact: artifact,
            methodName: 'preserve',
            args: const {'signature': null},
          ),
        ],
      ),
    ],
    outputs: [vaultCoin],
  ));

  // 3. Execute walletChecks from artifact.semantics locally in the Dart P03 VM before signing
  final semantics = artifactJson['semantics'] as Map<String, dynamic>?;
  for (final check in (semantics?['invariants'] as List<dynamic>? ?? const [])) {
    if (check['enforcement'] == 'wallet') {
      verifyWalletScriptInVm(check['scriptHex'] as String, plan);
    }
  }

  // 4. Sign BIP-340 digests
  final signatures = <String, Uint8List>{
    for (final req in plan.requests)
      req.key: signSchnorrBip340(unhexLower(req.digest, 32), ownerPrivKey),
  };

  // 5. Finalize wire bytes
  final finalized = finalizeTransactionCall(plan, signatures);
  print('txid: ${finalized.txid}, bytes: ${finalized.wire.length}');
}
```
<!-- sdk-tabs:end -->

> **Rust SDK:** `sdk/rust/` provides the core, RPC, and Chronik crates (`lotus-core`, `lotus-rpc`, `lotus-chronik`).

### 6.8 Interfaces (`interface` / `implements`)

Interfaces declare named, compile-time-checked method signatures that a `contract` or `token` explicitly adopts via `implements`. They give wallets (such as Vase) and tooling a deterministic ABI dispatch hint and `state inline` witness auto-binding table while adding **zero consensus overhead**.

#### Grammar & semantics

```lotus-fragment
/// @interface lotus/interface/lrc20-transfer-rules/1
export interface LRC20TransferRules {
    function transfer();
}

contract StandardTransferRules implements LRC20TransferRules {
    function transfer() { ... }
}

token GovernedToken<issuer: PublicKey> implements IssueInterface, BurnInterface {
    function issue(amount: Amount, signature: Signature) { ... }
    ...
}
```

- **Declaration syntax:** `[private | package | export] interface <Name> { function <method>(<param1>: <T1>, ...); ... }`. Interface declarations take no constructor parameters, contain only semicolon-terminated method signatures (no bodies), and follow the same module/package visibility rules as `state` and `contract`.
- **Implementation clause:** Both `contract <Name><...> implements <I1>, <I2> { ... }` and `token <Name><...> implements <I1>, <I2> { ... }` accept a comma-separated list of one or more interfaces (local or imported via `import`).
- **No inheritance or dynamic dispatch:** Interfaces do not extend other interfaces, do not provide default method bodies, and introduce no virtual tables, runtime method lookup, or `delegatecall` semantics.

#### Zero consensus cost

- Interface conformance is purely a **compile-time check** plus metadata emission into `artifact.implements` on `lotus/contract-artifact/2`.
- Adding, removing, or reordering `interface` declarations or `implements` clauses emits **0 VM opcodes**, consumes **0 `cu`**, and leaves compiled method scripts, method leaves, and MAST `policy.root` (`BranchRoot` or `TokenId`) **byte-for-byte identical**.

#### Compile-time conformance rules

The compiler rejects non-conforming declarations before code generation:

1. **Exact method match:** Every method declared in each implemented interface must exist on the `contract` or `token` with the exact method name, exact parameter arity, and exact **nominal parameter types** in order (e.g., `Bytes32` does not satisfy `TokenId` or `ContractRootHash`, and `Int` does not satisfy `Amount`). Parameter names in the implementation need not match the interface parameter names.
2. **Token mint delta parameter:** On a `token` implementing an interface, the mandatory leading `Amount` mint-delta parameter is matched explicitly as parameter `0`.
3. **Explicit opt-in only:** Conformance is strictly opt-in via `implements`. A contract that happens to expose matching method names without listing the interface does **not** emit that interface in `artifact.implements` (no accidental duck-typing).
4. **Open method sets:** A `contract` or `token` may define additional methods beyond those required by its implemented interfaces (for example, `UpgradableRules` can implement `LRC20TransferRules` while also exposing `upgrade_contract(...)`).
5. **Uniqueness & resolution:** Unresolved interface names, references to non-interface declarations (`contract`, `token`, `state`, or helper `function`), and duplicate interfaces in the same `implements` list fail compilation.

#### `state inline` witness auto-binding (`stateBindings`)

A stateless transfer covenant (`function transfer()`) takes no witness arguments, so any wallet can invoke it during a standard Send. A stateful transfer covenant backed by `state inline`—for example, `state inline TokenState { unlock_height: Int }` with `function transfer(unlock_height: Int)`—requires the current inline state fields as witness arguments so the script can execute `TokenState.verify(unlock_height)` against `this.coin.state_root`.

When a contract declares `state inline S { f_0: T_0, ..., f_{k-1}: T_{k-1} }` and an implemented interface method passes parameters `p_0, ..., p_{k-1}` directly to `S.verify(p_0, ..., p_{k-1})` (verifying `this.coin`'s inline state commitment), the compiler deterministically records those parameter-to-field mappings in `artifact.implements[].stateBindings`:

- Each binding records `{ param, state, field, fieldIndex, type }` in declaration order.
- During a standard Send, a wallet (such as Vase) inspects `stateBindings`, decodes the UTXO's authenticated inline `state_data` (verifying `STATEHASH(decoded_fields) == this.coin.state_root`), and populates the method's witness stack automatically—without requiring a custom dApp or hand-written wallet integration.
- If a method takes additional non-state arguments (such as a signature or user-chosen split weights), only the verified `state inline` parameters are recorded in `stateBindings`; remaining parameters are supplied by the wallet's signer or intent planner as usual.
- `stateBindings` are a witness-population hint only: on-chain consensus still enforces `S.verify(...)`, and the wallet still enforces the fail-closed signing rules in [Script and wallet ABI](script-abi.md#interface-metadata-and-wallet-execution-rules).

#### Canonical wallet interfaces (`std/`)

The standard library (`std::interfaces`) defines three canonical token-rule interfaces recognized by wallets and explorers:

| Interface | Canonical ID | Required Signature(s) | Wallet Behavior |
| --- | --- | --- | --- |
| `LRC20TransferRules` | `lotus/interface/lrc20-transfer-rules/1` | `function transfer();` | Standard fungible token Send with 0-argument transfer-rules witness (e.g., `StandardTransferRules`, `UpgradableRules`). |
| `InlineStatefulTransferRules` | `lotus/interface/inline-stateful-transfer-rules/1` | `function transfer(<state_params>);` (bound to `state inline` fields via `stateBindings`), with optional `split(...)` / `merge(...)` for additive or monotonic state | Standard Send auto-populates `transfer` witness args from decoded `state_data` via `stateBindings`; wallets supporting consolidation/change can also dispatch `split` / `merge` when present. |
| `RoyaltyTransferRules` | `lotus/interface/royalty-transfer-rules/1` | `function transfer();` | Standard Send that surfaces the covenant's mandatory creator royalty output (recipient and exact amount) in the wallet confirmation screen before signing. |

#### Example: `TokenRules implements InlineStatefulTransferRules`

```lotus-fragment
pragma edition "2026.3";
pragma optimizer "v2";

import std::interfaces::{InlineStatefulTransferRules};

state inline TokenState {
    unlock_height: Int,
}

/// @notice Transfers a time-locked token while preserving its unlock height.
contract TokenRules implements InlineStatefulTransferRules {
    function transfer(unlock_height: Int) {
        require(unlock_height >= 0);
        require(TokenState.verify(unlock_height));
        require(check_lock(1, unlock_height));

        in_count = 0;
        for input in tx.inputs {
            if input.is_spend && input.coin.token_id == this.coin.token_id {
                require(input.coin.requires_branch(this.root));
                in_count += 1;
            }
        }
        require(in_count == 1);

        out_count = 0;
        for output in tx.outputs {
            if output.token_id == this.coin.token_id {
                out_count += 1;
                require(output.value == this.coin.value);
                require(output.requires_branch(this.root));
                require(!output.exclusive_branch(this.root));
                require(TokenState.matches(output, unlock_height));
            }
        }
        require(out_count == 1);
    }
}
```

Compiling `TokenRules` emits the exact same bytecode and `policy.root` as an identical contract without `implements`, while recording `InlineStatefulTransferRules` (`lotus/interface/inline-stateful-transfer-rules/1`) and `stateBindings.transfer = [{ param: "unlock_height", state: "TokenState", field: "unlock_height", fieldIndex: 0, type: "Int" }]` in `artifact.implements`.


### 6.9 View functions (`view`)

A view function runs only in the wallet and guards nothing: no spend is ever checked by it.

A contract or token may declare views beside its methods. A view computes what a wallet needs before it builds a spend: a quote, the amount claimable at a height, the successor coin's value or state, whether a path is open. Its body is a helper body (§4.2), so it has no loop, and it returns one value of an existing type.

```lotus
function cost(tokens: Amount, num: Int, den: Int): Amount {
    return (tokens * num + den - 1) / den;
}

contract Sale<seller: BranchRoot, price_num: Int, price_den: Int> {
    function buy(tokens: Amount) {
        require(tx.outputs[0].exclusive_branch(seller));
        require(tx.outputs[0].value >= cost(tokens, price_num, price_den));
    }

    view quote(tokens: Amount): Amount {
        return cost(tokens, price_num, price_den);
    }
}
```

- **One formula.** `buy` and `quote` call the same helper, so both scripts contain the same lowered opcodes and the quote has the script's rounding. Put any formula a view shares with a method in a top-level `function`.
- **Nothing calls a view.** A method, a helper or another view that calls one is rejected (`E0426`).
- **Inputs are parameters.** A view reads its parameters and the constructor values, nothing else. Pass what the wallet knows (the coin's value, its decoded state, the height or time the spend will lock to, a signed oracle message) as parameters. A view whose script would read the transaction, a coin, a signature, a lock or the clock is rejected (`E0427`); there is no network access.
- **No consensus effect.** A view has no leaf and is in no branch. Adding, changing or removing one leaves every method script, the root and the address unchanged. `view` is recognised only as `view NAME (` among a contract's members, so the change needs no new edition and other uses of the word are unaffected.
- **Interface file.** Each view is published in the artifact's `views` array with its parameters, result type and script ([Script and wallet ABI](script-abi.md#views-in-lotuscontract-artifact2)).
- **Running one.** `runView(artifact, name, args)` from `@givelotus/compiler/views` (also exported by `@givelotus/compiler/browser`) recompiles the artifact's source, rejects it unless every field matches, and runs the view's script on an evaluator of the VM's stack, arithmetic, byte and hash opcodes, with the VM's integer widths and truncating division. It returns a `bigint`, `boolean` or bytes. A failed `require` in a view is an error, not a result.

The gallery's [`vesting.lotus`](../../tools/lotus-compiler/examples/gallery/vesting.lotus) and [`fixed-price-sale.lotus`](../../tools/lotus-compiler/examples/gallery/fixed-price-sale.lotus) test each view result by running it through the compiled method in the reference VM, and check that the same spend one atom off is rejected.

---

## 7. Diagnostics & Advisory Lints Catalog

### 7.1 Diagnostic code ranges

Every compiler error (`E`) and advisory lint warning (`W`) has a stable 5-character code (`src/diagnostics.ts`). Up to 20 diagnostics are collected per compile before recovery halts.

| Range | Phase / Subsystem | Representative Codes |
| --- | --- | --- |
| `E0000`–`E0004` | CLI & Lexer | `E0001` unsupported character, `E0002` source > 64 KiB, `E0003` unterminated block comment, `E0004` unterminated string |
| `E0101`–`E0145` | Parser, Pragmas & Structural Rules | `E0101` unexpected token, `E0103` unsupported type, `E0105`–`E0108` nesting/budget limits, `E0115` invalid binding name, `E0117` > 16 methods, `E0118` token first param must be `Amount`, `E0121` import requires package build, `E0122` `for` in helper, `E0124` `break`/`continue` outside loop, `E0125` invalid tuple destructuring, `E0130`–`E0136` language version, edition, optimizer, and pragma errors, `E0141` duplicate `@entity`, `E0142` invalid `@supersedes` hex, `E0143` > 32 `@assumption` tags, `E0144` `@param` name mismatch, `E0145` feature requires newer compiler edition |
| `E0201`–`E0209` | Duplicates & Shadowing | `E0201`–`E0204` duplicate param/helper/method/contract, `E0205`–`E0208` shadowing (`constructor`, loop var, `let`), `E0207` duplicate method leaf (identical scripts), `E0209` duplicate `state` |
| `E0301`–`E0305` | Name Resolution | `E0301` unbound name, `E0302` unknown function, `E0303` unknown contract, `E0304` unknown method, `E0305` unbound/invalid record |
| `E0401`–`E0421` | Typechecking, Semantics & Time Locks | `E0401`–`E0407` operand/condition/call/return type mismatches, `E0408`–`E0410` numeric local rules, `E0411` mint has no coin, `E0412` introspection misuse, `E0413` `Int` out of 128-bit range, `E0415`–`E0418` compile-time `check_lock`/`check_sequence` kind/bound/context checks, `E0421` `wallet` clause references a body-local variable |
| `E0501`–`E0503` | Arity & Recursion | `E0501` helper arity mismatch, `E0502` builtin arity/form mismatch, `E0503` recursive helper |
| `E0601`–`E0605` | Compile Options & Bindings | `E0601` missing contract/bindings, `E0602`–`E0604` missing/unexpected/invalid constructor binding, `E0605` unknown selected contract |
| `E0701`–`E0708` | Static Resource & Optimizer Budgets | `E0701` `MAX_SCRIPT_BYTES` (> 8192), `E0702` opcode budget (> 4096), `E0703` helper expansions (> 256), `E0704`–`E0706` inference/dependency budgets, `E0707` `MAX_ELEMENT_BYTES`, `E0708` optimizer fuel exhausted |
| `E0801`–`E0802` | Dependency Scheduler | `E0801` `leaf_hash` / `contract_root` dependency cycle, `E0802` scheduler limit exceeded |
| `E0901`–`E0931` | Packages, Locks & Program Instances | `E0901` manifest error, `E0907`–`E0909` `lotus.lock` missing/mismatch/stale, `E0911`/`E0918` dependency/import cycles, `E0914`–`E0916` visibility errors, `E0922` offline cache miss, `E0930`–`E0931` instance binding/cycle errors |
| `E1200`–`E1210` | Multi-Target Compilation | `E1200` unknown target, `E1201`–`E1204` unsupported target capability/feature, `E1210` target resource limit |
| `E9001` | Internal Invariant | `E9001` internal compiler/stack invariant failed (compiler bug) |
| `W0701`–`W0704` | Advisory Lints | Security and correctness warnings (`lintContract`); never alter compiled bytecode |

### 7.2 Advisory lints (`lintContract`)

#### `W0701` — Multi-input payout merge hazard (`payoutMerge`)
Triggers when a method compares an output value (`out.value` or `tx.outputs[k].value`) against `this.coin.value` without an input loop that references `this.root` (in Edition `"2026.3"`, consensus `invariant` blocks are checked together with `in` + body + `out`, so a contract-wide `invariant` merge guard satisfies `W0701`). An input loop that references `this.coin.token_id` also satisfies it when the compared output is one the method selected with `if out.token_id == this.coin.token_id`: the inputs of this coin's token are counted, and a coin of another token is paid by a different output. Because each input under the same policy runs independently against its own `this.coin.value`, two such inputs can share a single payout output and leak the second coin's value to miner fees.

```lotus-fragment
// BAD (triggers W0701): two order UTXOs can both satisfy the same output!
function fill() {
    paid = 0;
    for out in tx.outputs {
        if out.exclusive_branch(maker) && out.value >= this.coin.value {
            paid += 1;
        }
    }
    require(paid == 1);
}

// GOOD: count inputs carrying this.root and require exactly one (or sum their values).
function fill() {
    same_in = 0;
    for inp in tx.inputs {
        if inp.is_spend && inp.requires_branch(this.root) { same_in += 1; }
    }
    require(same_in == 1);
    // ... verify payout against this.coin.value ...
}
```

#### `W0702` — Always-succeeds method (`alwaysSucceeds`)
Triggers when a method's requirements are provably tautological (e.g., `require(true);`) or optimize down to `DROP* N(1)`, allowing anyone to spend the coin or mint the token unconditionally.

```lotus-fragment
// BAD (triggers W0702): anyone can spend this coin.
function spend(sig: Signature) {
    require(true);
}

// GOOD: enforce a signature, preimage, or covenant condition.
function spend(sig: Signature) {
    require(checksig(sig, owner));
}
```

#### `W0703` — Unused `Signature` argument (`unusedSignatures`)
Triggers when a method declares a `Signature` parameter that is never read in the body—the spender must still supply 64 bytes, but nothing verifies it.

```lotus-fragment
// BAD (triggers W0703): `admin_sig` is never checked.
function cancel(owner_sig: Signature, admin_sig: Signature) {
    require(checksig(owner_sig, owner));
}

// GOOD: verify every declared signature or remove the unused parameter.
function cancel(owner_sig: Signature) {
    require(checksig(owner_sig, owner));
}
```

#### `W0704` — Unguarded dynamic divisor (`unguardedDivisors`)
Triggers when `/` or `%` divides by a dynamic identifier without a dominating branch-scoped non-zero guard (`require(d > 0);`, `require(d >= 1);`, `require(d != 0);`, or `if d > 0 { ... }`). Division or modulo by zero aborts VM execution at runtime.

```lotus-fragment
// BAD (triggers W0704): `den` could be 0 at runtime.
function payout(num: Amount, den: Int) {
    require(tx.outputs[0].value >= num / den);
}

// GOOD: dominate the division with a non-zero check.
function payout(num: Amount, den: Int) {
    require(den > 0);
    require(tx.outputs[0].value >= num / den);
}
```

---

## 8. Standard Contracts

The Lotus Standard Library (`tools/lotus-compiler/std/`, exported via `@givelotus/compiler/std`) provides audited, pragma-pinned templates for common custody, token, NFT, and DeFi patterns. Because wallets recognize their canonical `BranchRoot`s and `TokenId`s, users see human-readable signing intent and verification badges instead of opaque hex.

Every listing below is complete, annotated with the rationale behind each security invariant, and compile-verified in CI.

### 8.1 Core Custody & Escrow

#### 1. `SingleOwnerWallet`
Standard single-key BIP-340 Schnorr payment policy. Optimizer `v2` folds `require(checksig(sig, owner));` into a 35-byte script (`PUSH_32 <owner>; CHECKSIGVERIFY; N(1)`).

```lotus
pragma edition "2026.2";
pragma optimizer "v2";

// Single-Owner BIP-340 Schnorr Wallet.
contract SingleOwnerWallet<owner: PublicKey> {
    function spend(sig: Signature) {
        // Direct BIP-340 Schnorr verification against the bound x-only public key.
        require(checksig(sig, owner));
    }
}
```

#### 2. `Multisig2of3`
2-of-3 threshold custody by counting: a key holder who does not sign leaves the slot empty (`ABSTAIN`), and `checksig` returns `false` for it, as for any signature that does not verify.

```lotus
pragma edition "2026.2";
pragma optimizer "v2";

// 2-of-3 Threshold Multisig (a signer who abstains leaves the slot empty: checksig pushes false).
contract Multisig2of3<pk1: PublicKey, pk2: PublicKey, pk3: PublicKey> {
    function spend(sig1: Signature, sig2: Signature, sig3: Signature) {
        // Initialize numeric accumulator at method top level so it is visible across all branches.
        valid = 0;
        // Each slot either verifies a valid BIP-340 signature (+1) or does not (+0), an empty slot included.
        if checksig(sig1, pk1) { valid += 1; }
        if checksig(sig2, pk2) { valid += 1; }
        if checksig(sig3, pk3) { valid += 1; }
        // At least 2 distinct bound keys must sign.
        require(valid >= 2);
    }
}
```

The same policy with `checkmultisig`: one `CHECKMULTISIGVERIFY` (`0xc5`, since the result is required) checks the two signatures against the two keys the spender names. `signers` is a one-byte bitfield, `0x03` for keys 1 and 2, `0x05` for keys 1 and 3, `0x06` for keys 2 and 3, and the two signatures follow in key order. The signers supply nothing for the key that did not sign.

```lotus
pragma edition "2026.2";
pragma optimizer "v2";

// 2-of-3 Threshold Multisig in one CHECKMULTISIG: the bitfield names the two signing keys.
contract Multisig2of3Bitfield<pk1: PublicKey, pk2: PublicKey, pk3: PublicKey> {
    function spend(signers: Bytes(1), sig1: Signature, sig2: Signature) {
        // m = 2 and n = 3 come from the argument types: two Signature values, three PublicKey values.
        require(checkmultisig(signers, sig1, sig2, pk1, pk2, pk3));
    }
}
```

**Which to use.** Per input, as compiled (witness bytes; cost is `2 · bytes + script charge`):

| Form | Script | Witness | Script charge | Input cost |
| --- | --- | --- | --- | --- |
| `Multisig2of3` (three `checksig`, abstain counting) | 145 B | 279 B | 864 `cu` | 1,422 `cu` |
| `Multisig2of3Bitfield` (`checkmultisig`) | 112 B | 247 B | 442 `cu` | 936 `cu` |
| One method per signer pair (`require(checksig(a, pk1)); require(checksig(b, pk2));`, three methods) | 74 B | 239 to 271 B | 390 `cu` | 868 to 932 `cu` |

Counting with `checksig` pays for every key, signed or not: n signature checks and n signature slots. It is the dearest of the three and is worth it only when the contract needs the count itself, for example weighted votes. `checkmultisig` pays for the m signatures that are checked and reveals all n keys. One method per signer set pays for m signatures and a membership proof, reveals only the keys that signed, and needs `C(n, m)` methods; it costs about the same as `checkmultisig` for small policies and falls behind as the tree deepens (11-of-15 has 1,365 leaves). With one method per signer set the signers must be chosen before the transaction is signed, because the revealed leaf is part of the TxID; with `checkmultisig` any m of the n can sign afterwards. The exact rule and a larger comparison are in [CHECKMULTISIG](scripts.md#checkmultisig).

#### 3. `VaultWithRecovery`
Two-leaf MAST vault: the owner spends immediately with zero time-lock overhead (revealing only the `spend` leaf), while a guardian can recover funds after `recovery_height` using `check_lock(1, recovery_height)`.

```lotus
pragma edition "2026.2";
pragma optimizer "v2";

// Vault with Guardian Recovery: owner spends immediately; guardian recovers after absolute lock height.
contract VaultWithRecovery<owner: PublicKey, guardian: PublicKey, recovery_height: Int> {
    function spend(owner_sig: Signature) {
        // Fast path: owner spends at any time without revealing the guardian recovery leaf.
        require(checksig(owner_sig, owner));
    }

    function recover(guardian_sig: Signature) {
        // Lock kind 1 = absolute block height (validated at compile time: E0415-E0417).
        require(check_lock(1, recovery_height));
        require(checksig(guardian_sig, guardian));
    }
}
```

#### 4. `HTLC` (Hash Time-Locked Contract)
Canonical atomic swap primitive: `recipient` claims with the 32-byte SHA-256 preimage, or `refund_key` reclaims once the median time past reaches `refund_time` (Unix seconds). The other chain of a swap checks the same thing (`OP_SIZE 32 OP_EQUALVERIFY` and SHA-256 on Bitcoin-family chains), so a preimage that opens one side always opens the other, and one time-lock rule fits every chain. Proven on a real node by `test/std-regtest-orders-htlc.test.mjs`: a 32-byte claim and a refund after `refund_time` are mined; a 31-byte or 33-byte preimage whose hash is the bound `secret_hash`, and a refund before `refund_time`, are refused.

```lotus
pragma edition "2026.2";
pragma optimizer "v2";

// Hash Time-Locked Contract (HTLC) for non-custodial cross-chain atomic swaps.
contract HTLC<recipient: PublicKey, refund_key: PublicKey, secret_hash: Bytes32, refund_time: Int> {
    function claim(sig: Signature, preimage: Bytes32) {
        // Exactly 32 bytes, checked in script: without it a taker could lock the other chain
        // to the hash of a secret this side accepts but that side refuses, and keep both coins.
        require(size(preimage) == 32);
        require(sha256(preimage) == secret_hash);
        // Signature binds the claim to the intended recipient (prevents front-running in mempool).
        require(checksig(sig, recipient));
    }

    function refund(sig: Signature) {
        // Absolute lock by median time past (kind 2), so refund cannot race before the swap timeout.
        require(check_lock(2, refund_time));
        require(checksig(sig, refund_key));
    }
}
```

#### 5. `ArbiterEscrow`
Three-leaf MAST escrow: cooperative buyer+seller release, arbiter+either-party dispute resolution, or buyer timeout refund.

```lotus
pragma edition "2026.2";
pragma optimizer "v2";

// 2-of-3 Arbiter Escrow with timeout refund to buyer.
contract ArbiterEscrow<buyer: PublicKey, seller: PublicKey, arbiter: PublicKey, timeout_height: Int> {
    function release(buyer_sig: Signature, seller_sig: Signature) {
        // Happy path: buyer and seller agree; arbiter is never involved or revealed.
        require(checksig(buyer_sig, buyer));
        require(checksig(seller_sig, seller));
    }

    function arbitrate(arbiter_sig: Signature, party_sig: Signature) {
        // Dispute path: arbiter cannot unilaterally steal funds—must co-sign with buyer OR seller.
        require(checksig(arbiter_sig, arbiter));
        require(checksig(party_sig, buyer) || checksig(party_sig, seller));
    }

    function timeout_refund(buyer_sig: Signature) {
        // Liveness backstop: buyer recovers funds if seller and arbiter both disappear.
        require(check_lock(1, timeout_height));
        require(checksig(buyer_sig, buyer));
    }
}
```

---

### 8.2 Fungible Tokens

Lotus separates a token's **mint contract** (`token ...`, whose MAST root *is* the 32-byte `TokenId`, executed on `flags = 0x03` mint inputs) from its **transfer-rules contract** (`contract ...`, attached as a mandatory branch on every token UTXO to govern subsequent spends). Every mint contract pairs with a transfer-rules `BranchRoot` (typically `StandardTransferRules`) and enforces that each newly minted output carries that branch alongside an owner/custody branch.

#### 6. `StandardTransferRules`
Zero-parameter, zero-freeze, zero-tax canonical transfer covenant. Every token carrying this branch shares the **universal `BranchRoot`** `97b42911d2a5144b075b0951058bf238a074296cf00e9123ef1c9921883dfa32` (pinned to optimizer `"v1"`), allowing wallets and DEXs to recognize standard fungible tokens in $O(1)$.

```lotus
pragma edition "2026.2";
pragma optimizer "v1";

// Lotus Canonical Standard Transfer Rules (zero-parameter, zero-freeze, zero-tax).
// Universal BranchRoot: 97b42911d2a5144b075b0951058bf238a074296cf00e9123ef1c9921883dfa32
contract StandardTransferRules {
    function transfer() {
        for output in tx.outputs {
            if output.token_id == this.coin.token_id {
                // Every output of this token must continue to enforce this exact transfer branch.
                require(output.requires_branch(this.root));
                // Must NOT be exclusive: the output must also carry an owner/custody branch,
                // otherwise the tokens would be permanently anyone-can-spend / unowned.
                require(!output.exclusive_branch(this.root));
            }
        }
    }
}
```

#### 7. `IssuerMintToken`
Minimal issuer-signed mint contract paired directly with `StandardTransferRules` (or any custom transfer-rules `BranchRoot`). Demonstrates the canonical mint + transfer-rules pairing before the specialized supply models below.

```lotus
pragma edition "2026.2";
pragma optimizer "v2";

// Minimal Issuer-Signed Mint Contract: pairs with `StandardTransferRules` (or any transfer-rules
// BranchRoot) so the issuer can authorize new supply with a BIP-340 Schnorr signature.
token IssuerMintToken<issuer: PublicKey, transfer_rules: BranchRoot> {
    function mint(amount: Amount, issuer_sig: Signature) {
        // First parameter `amount` is the consensus mint delta pushed by the node.
        require(amount > 0);
        require(checksig(issuer_sig, issuer));

        // Every newly minted output of this token (`this.root` == TokenId) must carry
        // `transfer_rules` plus an owner/custody branch (`!exclusive_branch`).
        for out in tx.outputs {
            if out.token_id == this.root {
                require(out.requires_branch(transfer_rules));
                require(!out.exclusive_branch(transfer_rules));
            }
        }
    }
}
```

#### 8. `FixedSupplyToken`
One-shot genesis mint bound to a unique creator seed outpoint `(seed_txid, seed_vout)`. Because UTXO consensus allows an outpoint to be spent at most once, future minting is mathematically impossible with zero ongoing state or admin keys.

```lotus
pragma edition "2026.2";
pragma optimizer "v2";

// Fixed-Supply Fungible Token: one-shot genesis mint bound to a unique creator seed outpoint.
token FixedSupplyToken<
    seed_txid: TxId,
    seed_vout: Int,
    total_supply: Amount,
    transfer_rules: BranchRoot
> {
    function issue(amount: Amount) {
        // First param `amount` is the consensus mint delta pushed by the node.
        require(amount == total_supply);

        // Prove the unique genesis seed UTXO is consumed in this exact transaction.
        seed_spent = 0;
        for inp in tx.inputs {
            // Always guard `inp.txid` / `inp.vout` with `inp.is_spend` (mint inputs have no outpoint).
            if inp.is_spend && inp.txid == seed_txid && inp.vout == seed_vout {
                seed_spent += 1;
            }
        }
        require(seed_spent == 1);

        // Every newly minted token output must carry the canonical transfer rules + an owner branch.
        for out in tx.outputs {
            if out.token_id == this.root {
                require(out.requires_branch(transfer_rules));
                require(!out.exclusive_branch(transfer_rules));
            }
        }
    }
}
```

#### 9. `SupplyController` + `CappedSupplyToken`
Two-contract pattern for capped, multi-tranche issuance with an irreversible `lock_mint` kill switch. State `(issued, locked)` lives in **branch 1** via declarative `state separate SupplyState`, and `tx_token_balance(token_id)` binds the exact consensus mint delta so the issuer cannot mint more than `delta` or mint during `lock_mint`.

```lotus
pragma edition "2026.2";
pragma optimizer "v2";

// Separate-branch STATEHASH schema (branch 1) tracking cumulative issued supply and lock flag.
state separate SupplyState {
    issued: Amount,
    locked: Int,
}

// Capped-Supply Fungible Token controller with irreversible lock_mint.
contract SupplyController<issuer: PublicKey, token_id: TokenId, max_supply: Amount> {
    function mint(sig: Signature, prev_issued: Amount, delta: Amount) {
        require(checksig(sig, issuer));
        require(delta > 0);
        require(prev_issued >= 0);
        next_issued = prev_issued + delta;
        require(next_issued <= max_supply);

        // Verify current state committed in branch 1: (prev_issued, locked = 0).
        require(SupplyState.verify(prev_issued, 0));

        // Bind consensus net token mint delta (tout - tin) to the authorized `delta`.
        let (tin, tout) = tx_token_balance(token_id);
        require(tout - tin == delta);

        // Singleton input guard: prevent two controller coins from being merged or double-counted.
        seen_in = 0;
        for inp in tx.inputs {
            if inp.is_spend && inp.requires_branch(this.root) { seen_in += 1; }
        }
        require(seen_in == 1);

        // Continue the exact controller coin with updated state (next_issued, locked = 0).
        continued = 0;
        for out in tx.outputs {
            if out.flags == this.coin.flags &&
               out.value == this.coin.value &&
               out.continues_branch(this.root) &&
               SupplyState.matches(out, next_issued, 0) {
                continued += 1;
            }
        }
        require(continued == 1);
    }

    function lock_mint(sig: Signature, prev_issued: Amount) {
        require(checksig(sig, issuer));
        require(SupplyState.verify(prev_issued, 0));

        // Disallow any net new minting in the lock transaction itself.
        let (tin, tout) = tx_token_balance(token_id);
        require(tout <= tin);

        seen_in = 0;
        for inp in tx.inputs {
            if inp.is_spend && inp.requires_branch(this.root) { seen_in += 1; }
        }
        require(seen_in == 1);

        // Transition locked flag 0 -> 1; no method accepts locked == 1, so minting is permanently sealed.
        continued = 0;
        for out in tx.outputs {
            if out.flags == this.coin.flags &&
               out.value == this.coin.value &&
               out.continues_branch(this.root) &&
               SupplyState.matches(out, prev_issued, 1) {
                continued += 1;
            }
        }
        require(continued == 1);
    }
}

token CappedSupplyToken<controller: BranchRoot, transfer_rules: BranchRoot> {
    function issue(amount: Amount) {
        require(amount > 0);
        // Minting is authorized iff exactly one spend input carries the SupplyController branch.
        auth = 0;
        for inp in tx.inputs {
            if inp.is_spend && inp.requires_branch(controller) { auth += 1; }
        }
        require(auth == 1);

        // Propagate transfer rules to all minted outputs.
        for out in tx.outputs {
            if out.token_id == this.root {
                require(out.requires_branch(transfer_rules));
                require(!out.exclusive_branch(transfer_rules));
            }
        }
    }
}
```

#### 10. `VoucherMintToken`
Stateless, zero-contention voucher minting: the issuer signs `(tx.chain_id, token_id, bound_txid, bound_vout, amount)` off-chain, and users redeem vouchers in parallel without contending on a single global controller UTXO. Replay is impossible because `(bound_txid, bound_vout)` can only be spent once, and `tx.chain_id` blocks cross-network replay.

```lotus
pragma edition "2026.2";
pragma optimizer "v2";

// Outpoint-Bound Signed Voucher Mint Token:
// Issuer signs (chain_id, token_id, bound_txid, bound_vout, amount) off-chain; user mints
// directly without global state contention.
token VoucherMintToken<issuer: PublicKey, transfer_rules: BranchRoot> {
    function mint_with_voucher(
        amount: Amount,
        voucher_sig: Signature,
        bound_txid: TxId,
        bound_vout: Int
    ) {
        require(amount > 0);

        // Single-use replay protection: the user's bound UTXO must be spent in this transaction.
        found = 0;
        for inp in tx.inputs {
            if inp.is_spend && inp.txid == bound_txid && inp.vout == bound_vout {
                found += 1;
            }
        }
        require(found == 1);

        // Verify issuer's off-chain BIP-340 signature (alg = 0) over the domain-separated voucher digest.
        // Zero-cost `bytes32(...)` converts nominal tagged hashes for byte concatenation.
        require(checkdatasig(
            voucher_sig,
            blake3(cat(
                cat(bytes32(tx.chain_id), bytes32(this.root)),
                cat(bytes32(bound_txid), cat(num2bin(bound_vout, 16), num2bin(amount, 16)))
            )),
            issuer,
            0
        ));

        for out in tx.outputs {
            if out.token_id == this.root {
                require(out.requires_branch(transfer_rules));
                require(!out.exclusive_branch(transfer_rules));
            }
        }
    }
}
```

---

### 8.3 NFTs & Collections

#### 11. `UniqueNFT`
1-of-1 non-fungible token: enforces `amount == 1`, a single-use creator seed outpoint, an immutable `metadata_hash` commitment, and `out.value == 1`.

```lotus
pragma edition "2026.2";
pragma optimizer "v2";

// Unique 1-of-1 NFT: singleton value == 1 genesis mint bound to a unique creator seed outpoint
// and an immutable metadata commitment hash.
token UniqueNFT<
    seed_txid: TxId,
    seed_vout: Int,
    metadata_hash: Bytes32,
    transfer_rules: BranchRoot
> {
    function mint(amount: Amount, commitment: Bytes32) {
        // Singleton supply: exactly 1 indivisible atom can ever be minted.
        require(amount >= 1 && amount <= 1);
        require(commitment == metadata_hash);

        seed_spent = 0;
        for inp in tx.inputs {
            if inp.is_spend && inp.txid == seed_txid && inp.vout == seed_vout {
                seed_spent += 1;
            }
        }
        require(seed_spent == 1);

        for out in tx.outputs {
            if out.token_id == this.root {
                require(out.value >= 1 && out.value <= 1);
                require(out.requires_branch(transfer_rules));
                require(!out.exclusive_branch(transfer_rules));
            }
        }
    }
}
```

#### 12. `NFTCollectionAuthority` + `NFTCollectionMint`
Bounded NFT collection (e.g., 1,000 items) tracking the minted counter in separate-branch state (branch 1) via `state separate CollectionState` and enforcing 1-item-per-mint via `tx_token_balance`.

```lotus
pragma edition "2026.2";
pragma optimizer "v2";

// Separate-branch STATEHASH schema (branch 1) tracking the number of minted collection items.
state separate CollectionState {
    minted: Int,
}

// NFT Collection: bounded collection authority paired with a collection token mint enforcing value == 1.
contract NFTCollectionAuthority<creator: PublicKey, collection_token: TokenId, max_items: Int> {
    function mint_next(sig: Signature, prev_count: Int) {
        require(checksig(sig, creator));
        require(prev_count >= 0);
        next_count = prev_count + 1;
        require(next_count <= max_items);

        // Verify current minted count in branch 1.
        require(CollectionState.verify(prev_count));

        // Exactly 1 collection item may be minted in this transaction.
        let (tin, tout) = tx_token_balance(collection_token);
        require(tout - tin >= 1 && tout - tin <= 1);

        seen_in = 0;
        for inp in tx.inputs {
            if inp.is_spend && inp.requires_branch(this.root) { seen_in += 1; }
        }
        require(seen_in == 1);

        // Advance the authority coin to next_count = prev_count + 1.
        continued = 0;
        for out in tx.outputs {
            if out.flags == this.coin.flags &&
               out.value == this.coin.value &&
               out.continues_branch(this.root) &&
               CollectionState.matches(out, next_count) {
                continued += 1;
            }
        }
        require(continued == 1);
    }
}

token NFTCollectionMint<authority: BranchRoot, transfer_rules: BranchRoot> {
    function mint_item(amount: Amount) {
        require(amount >= 1 && amount <= 1);
        auth = 0;
        for inp in tx.inputs {
            if inp.is_spend && inp.requires_branch(authority) { auth += 1; }
        }
        require(auth == 1);

        for out in tx.outputs {
            if out.token_id == this.root {
                require(out.value >= 1 && out.value <= 1);
                require(out.requires_branch(transfer_rules));
                require(!out.exclusive_branch(transfer_rules));
            }
        }
    }
}
```

#### 13. `RoyaltyTransferRules`
Creator-royalty transfer covenant (distinct `BranchRoot` from `StandardTransferRules` so wallets display the royalty obligation transparently). Scales the required native XPI royalty by `same_in` (the number of royalty-bearing inputs in the transaction) to prevent multi-input batching bypasses, and requires `out.flags == 0 && out.branch_count() == 1 && out.path_count() == 1 && out.exclusive_branch(creator_wallet)` so the royalty output cannot be ransom-locked or hidden from wallets with an extra branch/path.

```lotus
pragma edition "2026.2";
pragma optimizer "v2";

// Royalty-Bearing Transfer Rules (distinct from StandardTransferRules so wallets badge it accurately).
contract RoyaltyTransferRules<
    creator: PublicKey,
    creator_wallet: BranchRoot,
    min_royalty_xpi: Amount
> {
    function transfer_with_royalty() {
        // Count every spend input carrying this token & royalty branch so batching N items
        // cannot bypass paying N * min_royalty_xpi (also satisfies lint W0701).
        same_in = 0;
        for inp in tx.inputs {
            if inp.is_spend && inp.coin.token_id == this.coin.token_id && inp.requires_branch(this.root) {
                same_in += 1;
            }
        }
        require(same_in >= 1);

        royalty_paid = 0;
        for out in tx.outputs {
            if out.token_id == this.coin.token_id {
                require(out.requires_branch(this.root));
                require(!out.exclusive_branch(this.root));
            }
            // Native XPI (flags == 0) paid solely to [creator_wallet] / [[0]] (no extra branches/paths).
            if out.flags == 0 && out.branch_count() == 1 && out.path_count() == 1 && out.exclusive_branch(creator_wallet) {
                royalty_paid += out.value;
            }
        }
        require(royalty_paid >= same_in * min_royalty_xpi);
    }

    function creator_exempt_transfer(creator_sig: Signature) {
        // Optional creator-signed exemption (e.g., primary distribution or migration).
        require(checksig(creator_sig, creator));
        for out in tx.outputs {
            if out.token_id == this.coin.token_id {
                require(out.requires_branch(this.root));
                require(!out.exclusive_branch(this.root));
            }
        }
    }
}
```

---

### 8.4 DeFi Primitives

#### 14. `IndexedLimitOrder`
0x-style partial-fill limit order using **Pratt-indexed injective payouts**: input `i = this.input_index` reads `tx.outputs[2 * i]` (maker payout) and `tx.outputs[2 * i + 1]` (order remainder). Because the mapping $i \mapsto (2i, 2i+1)$ is strictly injective, **multiple orders can be filled atomically in a single transaction** with $O(1)$ per-order script cost and zero payout-merge vulnerability. Every other input and output is free, so a taker adds fee inputs, receives the asset and takes change in the same transaction.

The maker is paid by the **token-output rule** (`std/tokens/token-output.lotus`), the one std helper for every contract that pays or holds an asset. `quote_rules` is the transfer-rules root `R` the quote asset's mint demands. A token under rules is paid to exactly the branches `[R, maker_payout]` with the single path `[0, 1]`, because its transfer rules refuse any output that `R` does not guard. Native XPI and rule-less tokens pass 32 zero bytes as `quote_rules` and require `branch_count() == 1 && path_count() == 1 && exclusive_branch(maker_payout)` so the output has exact shape `[maker_payout]` / `[[0]]` (preventing extra-path outputs like `[maker_payout, X]` / `[[0], [0, 1]]` that standard wallets ignore). Both directions refuse `HAS_STATE` (flag bit 2) and use the one contract:

- **Sell a token for XPI:** the order coin holds the token as `[R, order]` with path `[0, 1]` (so `StandardTransferRules` runs beside `fill`), `quote_token` and `quote_rules` are zero, and the maker is paid XPI.
- **Buy a token with XPI:** the order coin holds XPI under the order alone, `quote_token` is the token and `quote_rules` is `R`, and the maker is paid `[R, maker_payout]`.

Proven on a real node by `test/std-regtest-orders-htlc.test.mjs`: both directions (including rule-less tokens), a partial fill and its refill, a two-order sweep with a fee input and change, and royalty transfers are mined; burn-flagged outputs, index/remainder collisions, `HAS_STATE` stamps, extra-path payouts (`[maker, X]` with `[[0], [0, 1]]` or `[X, maker]` with `[[0, 1], [1]]`), a token sent to a covenant-only output, a fill below the price, and payouts to `[R, maker, extra]` (with a second path, or on the single path `[0, 1, 2]`) are refused. For the ruled branch, no separate path-count check is needed: consensus decodes only distinct, ordered paths, so two branches required on every path leave `[[0, 1]]` as the only layout.

The std library appends the helper to the contract's source when it compiles it (`readStandardContractSource`), so the listing below is the complete compiled source:

```lotus
pragma edition "2026.2";
pragma optimizer "v2";

// 0x-Style Partial-Fill Limit Order with Pratt-indexed injective payouts:
// For order input at index i: outputs[2*i] = maker payout (token-output rule),
// outputs[2*i+1] = order remainder (continues_branch).
contract IndexedLimitOrder<
    maker: PublicKey,
    maker_payout: BranchRoot,
    quote_token: TokenId,
    quote_rules: BranchRoot,
    price_num: Int,
    price_den: Int,
    min_fill: Amount
> {
    function fill(fill_amount: Amount, payout_idx: Int, remainder_idx: Int) {
        require(price_num > 0 && price_den > 0);
        // Anti-dust atomic remainder rule: partial fills must meet min_fill and either
        // exhaust the order completely (rem == 0) or leave at least min_fill remaining.
        require(fill_amount > 0 && fill_amount >= min_fill);
        require(fill_amount <= this.coin.value);
        rem = this.coin.value - fill_amount;
        require(rem <= 0 || rem >= min_fill);

        // Injective output slot binding eliminates multi-order payout collisions in O(1).
        require(payout_idx == 2 * this.input_index);
        require(remainder_idx == 2 * this.input_index + 1);

        // The maker receives at least fill_amount * (price_num / price_den) in quote_token,
        // in the one output shape the quote asset's transfer rules accept.
        require(token_output_pays(payout_idx, quote_token, quote_rules, maker_payout));
        require(tx.outputs[payout_idx].value * price_den >= fill_amount * price_num);

        // If partially filled, recreate the exact order covenant for the remaining asset.
        if rem > 0 {
            require(tx.outputs[remainder_idx].token_id == this.coin.token_id);
            require(tx.outputs[remainder_idx].value == rem);
            require((tx.outputs[remainder_idx].flags / 4) % 2 == 0);
            require(tx.outputs[remainder_idx].continues_branch(this.root));
        }
    }

    function cancel(maker_sig: Signature) {
        // Maker can cancel and reclaim remaining funds at any time.
        require(checksig(maker_sig, maker));
    }
}

// Token-output rule (std/tokens/token-output.lotus). `rules` is 32 zero bytes when the
// asset's mint demands no rules (native XPI, or a rule-less token).
function token_output_pays(k: Int, token: TokenId, rules: BranchRoot, payee: BranchRoot): Bool {
    require(tx.outputs[k].token_id == token);
    // Refuse HAS_STATE (flag bit 2, value 4): a counterparty must not stamp a state commitment
    // onto a payment or refund output.
    require((tx.outputs[k].flags / 4) % 2 == 0);
    // No byte literals: the empty cat widens Bytes32 to Bytes to compare with num2bin's zeros.
    if cat(bytes32(rules), num2bin(0, 0)) == num2bin(0, 32) {
        require(tx.outputs[k].branch_count() == 1 && tx.outputs[k].path_count() == 1);
        require(tx.outputs[k].exclusive_branch(payee));
    } else {
        // Exactly [R, payee], R at slot 0. Both branches on every path, and consensus allows only
        // distinct, ordered paths, so the single path [0, 1] follows.
        require(tx.outputs[k].branch_count() == 2);
        require(tx.outputs[k].branch(0) == bytes32(rules));
        require(tx.outputs[k].branch(1) == bytes32(payee));
        require(tx.outputs[k].requires_branch(rules));
        require(tx.outputs[k].requires_branch(payee));
    }
    return true;
}
```

#### 15. `AmmPoolV2`
Constant-product AMM controller (3-coin Profile B architecture: 1 controller coin + 2 reserve coins) with zero admin keys. Uses declarative `state separate PoolState` (branch 1) for `(reserve0, reserve1, total_lp)`, `sqrt` for geometric-mean LP share minting, and `mul128_wide` + `less_swap` for **exact 256-bit constant-product invariant verification**—removing any `< 2^50` reserve overflow ceiling.

```lotus
pragma edition "2026.2";
pragma optimizer "v2";

// Separate-branch STATEHASH schema (branch 1) for AMM pool reserves and total LP supply.
state separate PoolState {
    reserve0: Amount,
    reserve1: Amount,
    total_lp: Amount,
}

// Constant-Product AMM Controller using declarative separate-branch state,
// MUL128_WIDE (full 256-bit constant-product invariant), and SQRT for LP share minting.
contract AmmPoolV2<
    token0: TokenId,
    token1: TokenId,
    reserve_branch: BranchRoot,
    fee_bps: Int,
    min_liquidity: Amount
> {
    function first_deposit(x: Amount, y: Amount) {
        require(fee_bps >= 0 && fee_bps < 10000);
        require(x > 0 && y > 0);

        // Pool must start in the uninitialized (0, 0, 0) state committed in branch 1.
        require(PoolState.verify(0, 0, 0));

        // Uniswap V2 geometric-mean initial LP shares minus permanently locked min_liquidity.
        lp = sqrt(x * y) - min_liquidity;
        require(lp > 0);

        // Singleton controller input guard.
        seen_in = 0;
        for inp in tx.inputs {
            if inp.is_spend && inp.requires_branch(this.root) { seen_in += 1; }
        }
        require(seen_in == 1);

        // Recreate controller with (x, y, lp + min_liquidity) and lock both initial reserves
        // exclusively under `reserve_branch`.
        continued = 0;
        r0_out = 0;
        r1_out = 0;
        for out in tx.outputs {
            if out.flags == this.coin.flags &&
               out.value == this.coin.value &&
               out.continues_branch(this.root) &&
               PoolState.matches(out, x, y, lp + min_liquidity) {
                continued += 1;
            }
            if out.token_id == token0 && out.exclusive_branch(reserve_branch) && out.value == x {
                r0_out += 1;
            }
            if out.token_id == token1 && out.exclusive_branch(reserve_branch) && out.value == y {
                r1_out += 1;
            }
        }
        require(continued == 1 && r0_out == 1 && r1_out == 1);
    }

    function swap_0_for_1(
        old_x: Amount,
        old_y: Amount,
        total_lp: Amount,
        dx: Amount,
        dy: Amount,
        min_out: Amount
    ) {
        require(fee_bps >= 0 && fee_bps < 10000);
        require(old_x > 0 && old_y > 0 && total_lp > 0);
        require(dx > 0 && dy > 0 && dy >= min_out && dy < old_y);

        // Authenticate pre-swap reserves and LP supply against branch 1 STATEHASH.
        require(PoolState.verify(old_x, old_y, total_lp));

        next_x = old_x + dx;
        next_y = old_y - dy;

        // Exact 256-bit constant-product invariant with fee:
        //   (next_x * 10000 - dx * fee_bps) * (next_y * 10000) >= (old_x * 10000) * (old_y * 10000)
        // Computed via MUL128_WIDE (128x128 -> 256-bit) and compared limb-by-limb via LESSSWAP.
        let (lhs_hi, lhs_lo) = mul128_wide(next_x * 10000 - dx * fee_bps, next_y * 10000);
        let (rhs_hi, rhs_lo) = mul128_wide(old_x * 10000, old_y * 10000);
        let (min_hi, max_hi) = less_swap(lhs_hi, rhs_hi);
        let (min_lo, max_lo) = less_swap(lhs_lo, rhs_lo);
        require(
            (lhs_hi != rhs_hi && max_hi == lhs_hi) ||
            (lhs_hi == rhs_hi && (lhs_lo == rhs_lo || max_lo == lhs_lo))
        );
        require(size(min_hi) == 16 && size(min_lo) == 16);

        // Verify all 3 pool coins (controller + token0 reserve + token1 reserve) are consumed once.
        seen_in = 0;
        r0_in = 0;
        r1_in = 0;
        for inp in tx.inputs {
            if inp.is_spend && inp.requires_branch(this.root) { seen_in += 1; }
            if inp.is_spend && inp.coin.token_id == token0 && inp.requires_branch(reserve_branch) && inp.coin.value == old_x {
                r0_in += 1;
            }
            if inp.is_spend && inp.coin.token_id == token1 && inp.requires_branch(reserve_branch) && inp.coin.value == old_y {
                r1_in += 1;
            }
        }
        require(seen_in == 1 && r0_in == 1 && r1_in == 1);

        // Verify all 3 pool coins are recreated with updated reserves and state commitment.
        continued = 0;
        r0_out = 0;
        r1_out = 0;
        for out in tx.outputs {
            if out.flags == this.coin.flags &&
               out.value == this.coin.value &&
               out.continues_branch(this.root) &&
               PoolState.matches(out, next_x, next_y, total_lp) {
                continued += 1;
            }
            if out.token_id == token0 && out.exclusive_branch(reserve_branch) && out.value == next_x {
                r0_out += 1;
            }
            if out.token_id == token1 && out.exclusive_branch(reserve_branch) && out.value == next_y {
                r1_out += 1;
            }
        }
        require(continued == 1 && r0_out == 1 && r1_out == 1);
    }
}
```


### 8.5 Stateful Token Merges & In-Place Contract Upgrades

#### 16. `StatefulTokenRules` — Stateful Token with Split & Merge

Each token UTXO carries both a fungible token `value` and an inline state commitment `TokenState { weight, min_lock_height }`. On `split`, both `value` and `weight` are conserved across the two outputs while inheriting `min_lock_height`. On `merge`, two stateful token UTXOs of the same `token_id` combine into one output whose additive `weight` is summed (`weight_a + weight_b`) and whose monotonic `min_lock_height` takes `max(lock_a, lock_b)`—so merging an unlocked UTXO with a locked UTXO cannot bypass the stricter lock.

*(Compile-verified source: `tools/lotus-compiler/examples/gallery/stateful-token-merge.lotus`.)*

```lotus
pragma edition "2026.2";
pragma optimizer "v2";

state inline TokenState {
    weight: Int,
    min_lock_height: Int,
}

contract StatefulTokenWallet<owner: PublicKey> {
    function spend(signature: Signature) {
        require(checksig(signature, owner));
    }
}

contract StatefulTokenRules {
    function transfer(weight: Int, lock_h: Int) {
        require(weight >= 0);
        require(lock_h >= 0);
        require(TokenState.verify(weight, lock_h));

        in_count = 0;
        for input in tx.inputs {
            if input.is_spend && input.coin.token_id == this.coin.token_id {
                require(input.coin.requires_branch(this.root));
                in_count += 1;
            }
        }
        require(in_count == 1);

        out_count = 0;
        for output in tx.outputs {
            if output.token_id == this.coin.token_id {
                out_count += 1;
                require(output.value == this.coin.value);
                require(output.requires_branch(this.root));
                require(!output.exclusive_branch(this.root));
                require(TokenState.matches(output, weight, lock_h));
            }
        }
        require(out_count == 1);
    }

    function split(weight_in: Int, weight_0: Int, weight_1: Int, lock_h: Int) {
        require(weight_0 >= 0);
        require(weight_1 >= 0);
        require(weight_0 + weight_1 == weight_in);
        require(lock_h >= 0);
        require(TokenState.verify(weight_in, lock_h));

        in_count = 0;
        for input in tx.inputs {
            if input.is_spend && input.coin.token_id == this.coin.token_id {
                require(input.coin.requires_branch(this.root));
                in_count += 1;
            }
        }
        require(in_count == 1);

        out_count = 0;
        out_value = 0;
        for output in tx.outputs {
            if output.token_id == this.coin.token_id {
                require(output.requires_branch(this.root));
                require(!output.exclusive_branch(this.root));
                out_value += output.value;
                if out_count == 0 {
                    require(TokenState.matches(output, weight_0, lock_h));
                } else {
                    require(TokenState.matches(output, weight_1, lock_h));
                }
                out_count += 1;
            }
        }
        require(out_count == 2);
        require(out_value == this.coin.value);
    }

    function merge(weight_a: Int, lock_a: Int, weight_b: Int, lock_b: Int) {
        require(weight_a >= 0);
        require(weight_b >= 0);
        require(lock_a >= 0);
        require(lock_b >= 0);

        in_count = 0;
        total_value = 0;
        for input in tx.inputs {
            if input.is_spend && input.coin.token_id == this.coin.token_id {
                require(input.coin.requires_branch(this.root));
                if in_count == 0 {
                    require(input.coin.state_root == TokenState.hash(weight_a, lock_a));
                } else {
                    require(input.coin.state_root == TokenState.hash(weight_b, lock_b));
                }
                total_value += input.coin.value;
                in_count += 1;
            }
        }
        require(in_count == 2);

        merged_lock = lock_a;
        if lock_b > lock_a {
            merged_lock = lock_b;
        }

        out_count = 0;
        for output in tx.outputs {
            if output.token_id == this.coin.token_id {
                out_count += 1;
                require(output.value == total_value);
                require(output.requires_branch(this.root));
                require(!output.exclusive_branch(this.root));
                require(TokenState.matches(output, weight_a + weight_b, merged_lock));
            }
        }
        require(out_count == 1);
    }
}

token StatefulToken<issuer: PublicKey> {
    function issue(amount: Amount, init_weight: Int, init_lock: Int, signature: Signature) {
        require(checksig(signature, issuer));
        require(init_weight >= 0);
        require(init_lock >= 0);

        out_count = 0;
        for output in tx.outputs {
            if output.token_id == this.root {
                out_count += 1;
                require(output.value == amount);
                require(output.requires_branch(contract_root(StatefulTokenRules)));
                require(!output.exclusive_branch(contract_root(StatefulTokenRules)));
                require(TokenState.matches(output, init_weight, init_lock));
            }
        }
        require(out_count == 1);
    }
}
```

#### 17. `UpgradableRules` — In-Place Token Contract Upgrade (Same `token_id`)

Instead of burning an old token ID to mint a replacement asset, a token can keep its exact `token_id` and upgrade its governing rules covenant in place. Governance signs **one** reusable off-chain `checkdatasig` attestation over `blake3(token_id || new_rules || upgrade_version)`, and any holder can asynchronously migrate their UTXOs to `new_rules` alongside their wallet signature while conserving supply and wallet ownership.

*(Compile-verified source: `tools/lotus-compiler/examples/gallery/upgradable-token-rules.lotus`.)*

```lotus
pragma edition "2026.2";
pragma optimizer "v2";

contract UpgradableTokenWallet<owner: PublicKey> {
    function spend(signature: Signature) {
        require(checksig(signature, owner));
    }
}

contract UpgradableRules<governance: PublicKey> {
    function transfer() {
        for output in tx.outputs {
            if output.token_id == this.coin.token_id {
                require(output.requires_branch(this.root));
                require(!output.exclusive_branch(this.root));
            }
        }
    }

    function upgrade_contract(
        new_rules: ContractRootHash,
        upgrade_version: Int,
        gov_sig: Signature
    ) {
        require(upgrade_version > 0);
        require(new_rules != this.root);

        require(
            checkdatasig(
                gov_sig,
                blake3(
                    cat(
                        bytes32(this.coin.token_id),
                        cat(bytes32(new_rules), num2bin(upgrade_version, 8))
                    )
                ),
                governance,
                0
            )
        );

        in_total = 0;
        for input in tx.inputs {
            if input.is_spend && input.coin.token_id == this.coin.token_id {
                require(input.coin.requires_branch(this.root));
                in_total += input.coin.value;
            }
        }

        out_total = 0;
        for output in tx.outputs {
            if output.token_id == this.coin.token_id {
                require(output.requires_branch(new_rules));
                require(!output.exclusive_branch(new_rules));
                out_total += output.value;
            }
        }
        require(out_total == in_total);
    }
}

token UpgradableToken<issuer: PublicKey, initial_rules: ContractRootHash> {
    function issue(amount: Amount, signature: Signature) {
        require(checksig(signature, issuer));
        for output in tx.outputs {
            if output.token_id == this.root {
                require(output.requires_branch(initial_rules));
                require(!output.exclusive_branch(initial_rules));
            }
        }
    }
}
```


### 8.6 Built-in `std@0.2.0` Package & LRC-20 Token Metadata (`lotus-token`)

Starting with `@givelotus/compiler@0.2.0`, the compiler bundles an importable **`std@0.2.0`** library package (`lrc20`, `stateful_token`, `upgradable`, and canonical wallet `interfaces` specified in §6.8) that resolves offline with **zero `[sources]` boilerplate** while remaining pinned by exact content digests in `lotus.lock`:

**`lotus.toml`**
```toml
[package]
name = "my_token_app"
version = "0.1.0"
kind = "contract"
source = "src"
entry = "main"
edition = "2026.2"
optimizer = "v2"
modules = ["main"]

[dependencies]
std = "std@0.2.0"
```

**`src/main.lotus`**
```lotus-fragment
pragma edition "2026.2";
pragma optimizer "v2";

import std::lrc20::{StandardTransferRules};

token MyToken<issuer: PublicKey> {
    function issue(amount: Amount, signature: Signature) {
        require(checksig(signature, issuer));
        for output in tx.outputs {
            if output.token_id == this.root {
                require(output.requires_branch(contract_root(StandardTransferRules)));
                require(!output.exclusive_branch(contract_root(StandardTransferRules)));
            }
        }
    }
}
```

#### Canonical LRC-20 Metadata Commitment (`lotus/token-metadata/1`)

To bind human-readable token metadata (`name`, `symbol`, `decimals`, optional `description`, `website`, `iconUri`, `iconBlake3`) cryptographically into `token_id`, use `MetadataFungibleToken` (`std/tokens/lrc20.lotus`) via the **`lotus-token`** CLI or `@givelotus/compiler/token-metadata`:

```sh
npm install -g @givelotus/compiler

# Instantiate an LRC-20 token bundle (defaults to UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT):
lotus-token init \
  --name "Acme Dollar" \
  --symbol ACME \
  --decimals 6 \
  --issuer <64-hex-x-only-pubkey> \
  --out acme-token.json

# Trustlessly verify any published token bundle offline (BLAKE3 manifest hash + MAST root + bindings):
lotus-token verify acme-token.json
```

Wallets (Vase) and Explorer (`GET /assets/:token_id`) verify `blake3(canonicalMetadataJson) == metadataHash`, check that `mintArtifact` binds `metadata_hash` and `transfer_rules`, and confirm `mintArtifact.methods[0].root == tokenId`—requiring zero trust in any central token registry.
