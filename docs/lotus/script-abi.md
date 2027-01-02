# Script and wallet ABI

This page specifies the interface between contracts, the VM and wallets: how an invocation receives its arguments, how values are represented, what a signing API shows, how compiler artifacts describe a contract, and what a wallet must check before it signs. Opcode bytes and semantics are in [Scripts and opcodes](scripts.md); signing bytes are in [signature messages](scripts.md#signature-messages). This is not a promise of CashScript bytecode compatibility.

## Invocation boundary

| Item | Rule |
| --- | --- |
| Script selection | Spending input selects one committed path; witnesses correspond exactly to its branch indices |
| Method selection | Revealed script plus unordered membership proof selects a leaf; no numeric method index in consensus |
| Arguments | Count followed by length-prefixed byte strings; wire order is bottom-to-top, last argument on top ([serialization formats](serialization.md)) |
| Initial machine | Fresh main stack, empty alternate stack, no shared mutable branch state. In a mint, the node pushes the mint delta above the arguments |
| Numeric operand | 16..1,024 bytes (16-byte int128 baseline up to 8,192-bit big-int; wide products up to 2,048 bytes), signed two's complement, little-endian; no implicit Bitcoin ScriptNum conversion |
| Boolean | Exactly 16-byte int128 zero or one; Boolean consumers reject other values |
| Bytes | Remain bytes until an explicit opcode interprets them; hashes, keys and signatures are not int128 values |
| Success | Ordinary execution: exactly one Boolean true on main stack, empty alternate stack. An unassigned OP_SUCCESS_N instead succeeds for the whole invocation during the VM's success scan, after outer witness/proof checks |
| Failure | Invalid encoding/type/range/index, overflow, division by zero, unmatched structure, resource excess, or false result rejects under ordinary execution; [Scripts and opcodes](scripts.md) defines the success-scan exception |

### State

State is not a separate output field apart from the optional `state_root` of a `HAS_STATE` output. Data or Merkle roots are stored in `branches` in three ways ([carrying data on outputs](transactions.md#carrying-data-on-outputs)):

1. A data leaf inside the executing branch tree (`BranchNode(DataLeaf, M)`), enforced with `OUTPUTCONTINUESBRANCH` or `OUTPUTEXCLUSIVEBRANCH`.
2. A dedicated unexecuted data branch on a spendable coin (`branches=[CodeRoot, StateMerkleRoot]`, `paths=[[0]]`), read with `UTXOBRANCH`/`OUTPUTBRANCH`.
3. A pruneable `IS_BURN` (`0x02`/`0x03`) output with `paths=[]` and 1 to 4 32-byte commitment words/roots (the output branch limit; a burn output cannot also set `HAS_STATE`).

Internal sets and maps use `MERKLEROOT_SORTED`, `MERKLEROOT_INDEXED`, and `SMT_ROOT` (`0xc7`).

### Opcode ownership

- [Scripts and opcodes](scripts.md) owns exact opcode bytes, stack effects, integer/limb conversions, shifts, LOG/SQRT algorithms, structured control flow, Merkle-root opcodes and crypto profiles.
- CHECKSIG is BIP340 over the exact transaction message of [signature messages](scripts.md#signature-messages).
- Post-quantum hash-based signatures (including stateful and stateless BIP 363 SHRINCS and bare Winternitz one-time keys) are verified in script via `WOTS_PK` (`0xb5`) and `TWEAK_MERKLE` (`0xb6`) over `SIGHASH(mode)` (default `ctx = ""`), or natively via `CHECKDATASIG` / `CHECKDATAMULTISIG` algorithms 7–9 (empty BIP 363 context), assigned at genesis.
- CHECKDATASIG has selectors 0..9, fixed at genesis; unknown selectors error.
- Every otherwise unassigned opcode byte is a generic OP_SUCCESS_N, not an algorithm-specific fallback.
- Do not infer 33-byte keys for BIP340 or silently substitute a library's Ed25519 acceptance rules.

## Introspection and context

- The VM defines field and complete-output/path reads, active invocation kind, branch continuation (`OUTPUTCONTINUESBRANCH`) and spend-only operations.
- A mint's delta arrives as a node-pushed stack item above the arguments, and its token ID is read with BRANCHROOT.
- Every coin a script reads is one the transaction spends. Out-of-range or undefined-context reads reject.
- No operation reads block height, block time, block hashes, or the global UTXO root (`OP_BLOCKHEIGHT`, `OP_BLOCKTIME`, `OP_BLOCKHASH` and `OP_UTXOPROOFVERIFY` are rejected). The [rationale](rationale.md#rejected-opcodes-and-consensus-features-and-how-to-build-those-contracts-instead) says why, and how limit orders, Dutch auctions, linear vesting, expiring offers and in-contract Merkle collections are built instead. A script's result therefore does not change as blocks arrive.
- `SIGHASH` takes a signing mode (`0`, `1` or `2`; mode `2` errors if `INPUTINDEX >= TXOUTPUTCOUNT`) and exposes that mode's invocation digest in $O(1)$ time for application signature policies.
- Other invocations' successful execution and `TxHash` are unavailable to a script; the field accessors do not provide the old Master/Companion optimization.

## Signing and addresses

### Signing API

- The signing API returns the exact digest and a decoded display of the committed intent: chain, inputs and resolved assets (`InputsRoot` and `CoinsRoot`), paths, outputs (`OutputsRoot`), native fee, positive mint deltas and invocation (`input_index`, `branch_index`, and `Leaf(script)` in a spend).
- In partial modes `01` and `02`, the preimage commits to the 32-byte per-input digest `OwnInputHash(i)` and either `OutputsRoot` or `OutputLeaf(i)`, so every signature check hashes at most 4 BLAKE3 blocks in $O(1)$ time.
- [Serialization formats](serialization.md#preimages) defines the preimage bytes.
- Hardware wallets refuse unsupported context; they do not silently sign a hash they display as an ordinary native payment.

### Addresses

An address ([addresses](addresses.md)) is:

| Part | Value |
| --- | --- |
| Network prefix | `xpi` mainnet, `txpi` testnet, `rxpi` regtest |
| Separator | `"1"`; there is no `:` separator, so one double-click selects the entire address |
| Type selector | 5 bits: `0` = `q` for an explicit 32-byte MAST branch root with `flags=0, branches=[root], paths=[[0]]`; `1` = `p` for the standard 37-byte x-only keyhash template `DUP BLAKE3 PUSH32(keyhash) EQUALVERIFY CHECKSIG` |
| Payload | 52 symbols |
| Checksum | 8-symbol BCH `PolyMod` checksum XORed against a network-specific constant `K[hrp]` |

A single-root Type-0 or Type-1 address represents a single-branch, single-path output policy (`paths=[[0]]`). Multi-branch or multi-path covenant policies are exchanged via `lotus/policy-artifact/1` or complete `Output` descriptors rather than a bare 32-byte root.

### Amounts

- Native XPI uses a 6-decimal-place base unit (**`1 XPI = 10^6 atoms`**; [denomination](monetary.md#denomination)).
- Standard wallet UIs and signing displays format native amounts to **2 decimal places (`1.00 XPI`, like dollars and cents)** and hide the lower 4 sub-cent decimal places (`0.00_0000`) by default, exposing full 6-decimal atom precision on hover/detail inspection or hardware-wallet exact-atom screens.
- The standard payment's fee at launch is 13,912 atoms (0.013912 XPI, [costs and fees](costs-and-fees.md#worked-prices)), about one displayed unit.
- Consensus has $10{,}000$ integer ticks per `0.01 XPI` for fees and micro-stamps.

### Application state

Application state is committed in a data leaf with a documented, versioned layout with explicit lengths and units. A covenant must verify successor asset identity, value constraints, state and authorization paths (`OUTPUTCONTINUESBRANCH` or `OUTPUTEXCLUSIVEBRANCH`). A balance equality check alone does not preserve a vault's restrictions.

## Compiler and artifacts

- The [compiler](../../tools/lotus-compiler/README.md) implements a bounded typed source language, schema-2 artifacts, TypeScript/Python call runtimes, local packages (CABI-07), and linked library contracts (CABI-08).
- The [executable gallery](../../tools/lotus-compiler/examples/gallery/README.md) records its actual coverage. The older [semantic examples](examples/README.md) include state and output syntax the compiler does not accept. The [EVM porting suite](examples/evm-porting/README.md) distinguishes executable slices, unimplemented source, and irreducible semantic differences.
- Every artifact pins the compiler, evaluator, target profile and optimizer mode.
- A method argument that goes straight into a signature or curve operand carries `encoding` (its exact byte format) and, for a signature over `sighash(N)`, `signs` (what a wallet signs to fill it). For BIP 363 SHRINCS (algorithms 7–9, empty BIP 363 context) the encodings are `shrincs-signature` (548 to 4,615 bytes stateful, 5,777 stateless, framing checked by the client) and `shrincs-public-key` (48 bytes); `signs` is present only for `sighash(N)` with algorithm 7 ([SHRINCS wallets](scripts.md#shrincs-wallets)). The compiler README lists every encoding.
- Each generated artifact records compiler/evaluator revisions, consensus/parameter digests, argument order, selected policy, leaf/proof bytes, core/complete transaction bytes, TxID/TxHash, signature digest, final stack, resulting state and static charges. A pretty source listing is not a conformance vector.
- The client targets are **Python and TypeScript**, generated from the same versioned interface model with matching runtime libraries and exact-byte cross-language tests. The compiler is written in TypeScript as a small Finch-spec-inspired typed stack pipeline; Python is an independent reference and generated-client target. Finch implementation code is not conformance evidence.
- The [browser connect protocol (`browser-connect/1`)](browser-connect.md) specifies how web applications and browser extensions transport `lotus/contract-artifact/2`, `lotus/policy-artifact/1`, and partial `TransactionIntent`s over W3C `MessagePort` channels for connectless intent fulfillment.

## Interface metadata and wallet execution rules

Contracts and tokens may declare compile-time interface conformance via `interface` / `implements` (see [Lotus language](lotus-language.md#68-interfaces-interface--implements)). Interface declarations have **zero consensus representation**: they never alter method scripts, MAST leaves, `policy.root` (`BranchRoot` / `TokenId`), or static/runtime `cu`. Instead, the compiler emits an optional top-level `implements` array on `lotus/contract-artifact/2`.

### `implements` schema in `lotus/contract-artifact/2`

When a `contract` or `token` declares one or more interfaces, `lotus/contract-artifact/2` includes an optional `implements` array sorted deterministically by `(id, digest)`. Artifacts with no `implements` clause omit the field for full backwards compatibility.

Each entry has the following shape:

```json
{
  "id": "lotus/interface/inline-stateful-transfer-rules/1",
  "name": "InlineStatefulTransferRules",
  "digest": "<64-lowercase-hex-blake3>",
  "methods": [
    {
      "name": "transfer",
      "params": [
        { "name": "unlock_height", "type": "Int" }
      ]
    }
  ],
  "stateBindings": {
    "transfer": [
      {
        "param": "unlock_height",
        "state": "TokenState",
        "field": "unlock_height",
        "fieldIndex": 0,
        "type": "Int"
      }
    ]
  }
}
```

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | Yes | Canonical interface identifier (e.g., `lotus/interface/lrc20-transfer-rules/1`, or empty string `""` for local unnamed interfaces). |
| `name` | Yes | Declared interface identifier in source (e.g., `InlineStatefulTransferRules`). |
| `digest` | Yes | 64-character lowercase hex deterministic BLAKE3 interface fingerprint (defined below). |
| `methods` | Yes | Array of conforming method descriptors `{ name, params: [{ name, type }] }`, sorted lexicographically by UTF-8 `name`. Parameter `type` strings use canonical nominal Lotus types (`Int`, `Amount`, `PublicKey`, `Bytes32`, `Bytes(N)`, `TokenId`, `ContractRootHash`, etc.). |
| `stateBindings` | No | Optional map from method name to an ordered array of `{ param, state, field, fieldIndex, type }` entries linking witness parameters to fields of a declared `state inline` schema verified via `<State>.verify(...)`. |

`verifyArtifactSource` deterministically recompiles `artifact.source` and verifies that every `implements` entry—including `id`, `name`, `digest`, `methods`, and `stateBindings`—matches the recompiled result byte-for-byte.

### Deterministic interface digest

The interface `digest` is computed with the tagged BLAKE3 domain-separation convention:

```text
interface_digest = BLAKE3(
    "Lotus/interface\0"
    || len_u32_le(utf8(id)) || utf8(id)
    || u8(kind)                                   // 0x00 = contract (spend), 0x01 = token (mint)
    || u32_le(methods.length)
    || concat over m in sort_utf8_asc(methods, by = m.name): (
           len_u32_le(utf8(m.name)) || utf8(m.name)
           || u32_le(m.params.length)
           || concat over p in m.params (declared order): (
                  len_u32_le(utf8(p.type)) || utf8(p.type)
              )
       )
)
```

- All length prefixes and counts are unsigned 32-bit little-endian integers (`u32_le`).
- Methods are sorted lexicographically by UTF-8 byte order of `m.name` so source declaration order does not alter `digest`.
- Parameters are hashed by their canonical nominal `type` string in declared position order—not by local parameter name—so renaming a local parameter preserves ABI compatibility while nominal type differences (`Bytes32` vs. `TokenId`, `Int` vs. `Amount`) produce distinct digests.
- `interface_digest` is strictly an off-chain ABI and dispatch fingerprint; it is never committed in consensus scripts or `policy.root`.

### Fail-closed wallet security invariant

> **Security invariant:** An `implements` declaration or interface `digest` is a **UX and witness-dispatch hint, never a security attestation**.

A contract can truthfully satisfy an interface's method signatures—passing compile-time checks and producing a valid `digest`—while still imposing arbitrary spending conditions, diverting outputs, or burning value inside its method body. Before signing any transaction dispatched via `artifact.implements`, wallets **must** enforce all of the following fail-closed checks:

1. **Verify the consensus root:** Recompute `policy.root` (`BranchRoot` / `TokenId`) from every method's `scriptHex` and compare it with the actual on-chain UTXO policy (`coin.branches` / `coin.token_id`). The chain commits to the scripts only. Names, notices, types and `walletChecks` are the word of whoever supplies the artifact: recompiling its `source` cannot confirm them, because that party wrote the source too. Take amounts and recipients from the built transaction. The artifact's `signs.sighash` is a request too: sign in mode 00 unless the script itself names mode 01 or 02 and the call passes with that mode for that argument and fails without it. Without an ML-DSA verifier, take ML-DSA signatures as valid in the runs that decide this (`mlDsaVerifier` in `evaluateScript`), and only there. A `Signature` argument is always signed in mode 00. Show the user what a mode 02 signature leaves open, even if the call has other signatures.
2. **Execute all `walletChecks` locally:** Run every compiled `wallet invariant`, `wallet in`, and `wallet out` script from `artifact.semantics` in the local wallet VM against the exact planned transaction and witness stack, and abort if any check fails.
3. **Authenticate `stateBindings` preimages:** When populating witness arguments from `stateBindings`, decode the UTXO's inline `state_data` and verify `STATEHASH(decoded_fields) == coin.state_root` locally. If `state_data` is missing, malformed, or does not hash to `coin.state_root`, fail closed—never guess or substitute default witness values.
4. **Display exact asset deltas and maximum fee:** Compute and present exact native XPI and token deltas across all inputs and outputs (including any royalty, change, or burn outputs) together with the exact maximum transaction fee for explicit user approval before signing.

### `views` in `lotus/contract-artifact/2`

A contract's view functions ([Lotus language](lotus-language.md#69-view-functions-view)) are published in an optional top-level `views` array. A view guards nothing: no spend is ever checked by it, and its script is not in the policy. Artifacts without views omit the field, so their bytes are unchanged; the schema stays `lotus/contract-artifact/2`.

```json
{
  "name": "quote",
  "params": [{ "name": "tokens", "type": "Amount" }],
  "returns": "Amount",
  "scriptHex": "7a10…",
  "sourceMap": [ … ]
}
```

| Field | Required | Meaning |
| --- | --- | --- |
| `name` | Yes | View name, unique case-insensitively among the contract's views and methods. |
| `params` | Yes | Ordered `{ name, type }` parameters, encoded like method arguments; the first is deepest on the stack. |
| `returns` | Yes | Canonical type of the result (`Int`, `Amount`, `Bool`, `Bytes32`, `StateRoot`, `Bytes(N)`, ...). |
| `scriptHex` | Yes | The view's script, with constructor values bound. It contains only push, stack, conditional, arithmetic, byte, hash and `STATEHASH` opcodes and leaves exactly its result. |
| `sourceMap` | Yes | UTF-8 source spans per instruction, as for methods. |
| `templateSlots` | No | Constructor slots, present on template artifacts; instantiation rebinds them as it does in methods. |

Rules for a reader:

- A view's result is input to a spend the script then checks. A wallet signs on the strength of the spend it built and the script's checks, never on a view's result alone.
- Outside data, such as an oracle's signed price, is a view parameter, as it is a method parameter. The artifact gives the parameter's name and type; fetching it is the application's job.
- `verifyArtifactSource` recompiles the source and compares `views` with every other field, so it finds a changed view script. The policy root does not cover views, and the call runtimes do not check them. A reader that does not know `views` can ignore it: it changes no script, leaf or root. The Dart artifact parsers read only the fields they know and accept artifacts with views.

### `types` layout table in `lotus/contract-artifact/2`

When a contract compiled under Edition `"2026.4"` declares or references user-defined `enum` or `struct` types, `SmallMap<K, V, MAX_N>`, or `MerkleMap<K, V>` ([Lotus language](lotus-language.md#33-stringn--runtime-string-literals-edition-20264)), `lotus/contract-artifact/2` includes an optional top-level `types` map (`Record<string, ArtifactTypeDescriptor>`). Artifacts that do not use these types—including all `"2026.2"` and `"2026.3"` artifacts—omit `types` completely so their serialized JSON remains byte-identical.

Entries are keyed by type name (for `enum` and `struct`) or canonical type string (`SmallMap<K, V, MAX_N>`, `MerkleMap<K, V>`):

```json
{
  "types": {
    "Role": {
      "kind": "enum",
      "variants": ["Member", "Moderator", "Admin"]
    },
    "MemberRecord": {
      "kind": "struct",
      "fixedSize": 18,
      "maxSize": 52,
      "fields": [
        { "name": "role", "type": "Role", "section": "fixed", "offset": 0, "size": 1 },
        { "name": "active", "type": "Bool", "section": "fixed", "offset": 1, "size": 1 },
        { "name": "deposit", "type": "Amount", "section": "fixed", "offset": 2, "size": 16 },
        { "name": "handle", "type": "String(32)", "section": "var", "maxSize": 32 }
      ]
    },
    "SmallMap<PublicKey, Role, 32>": {
      "kind": "small_map",
      "keyType": "PublicKey",
      "valueType": "Role",
      "maxEntries": 32,
      "maxSize": 1057
    },
    "MerkleMap<PublicKey, Amount>": {
      "kind": "merkle_map",
      "keyType": "PublicKey",
      "valueType": "Amount"
    }
  }
}
```

| `kind` | Fields | Wire & ABI Rules |
| --- | --- | --- |
| `"enum"` | `variants: string[]` | `1..256` unit variants; tag is the 0-based index (`0 .. K - 1`), encoded as 1 byte (`u8`) when packed. Unpacking rejects any tag `>= K`. |
| `"struct"` | `fixedSize: number`, `maxSize: number`, `fields[]` | `fields` lists every field in declaration order as either `{ name, type, section: "fixed", offset, size }` or `{ name, type, section: "var", maxSize }`. Packed bytes are `[fixed_fields (declaration order)] \|\| [var_fields (declaration order)]`, where fixed widths are `Bool` = `1` B (`0x00`/`0x01`, reject `>= 2`), `enum` = `1` B, `Int`/`Amount` = `16` B signed LE, `Bytes32`/`PublicKey`/tagged hashes = `32` B, and each variable field (`String(N)`/`Bytes(N)`) is `u16` LE length + raw bytes (`len <= N`), ending with `SIZE == 0` to reject trailing bytes. |
| `"small_map"` | `keyType`, `valueType`, `maxEntries`, `maxSize` | Canonical `Bytes` blob: `count: u8` (`0 .. maxEntries`, `1 <= maxEntries <= 64`) at byte `0` followed by `count` entries strictly sorted ascending by unsigned LE `LESSSWAP` order; worst-case `maxSize <= 8,192` bytes. |
| `"merkle_map"` | `keyType`, `valueType` | 32-byte SMT root (`SMT_ROOT` `0xc7`). Keys hash with `TaggedHash("Lotus/smt-key", encode(k))`, present leaves with `TaggedHash("Lotus/smt-leaf", encode(v))`, absent leaves are `0x00..00`. Methods accept explicit `(mask: Bytes32, siblings: Bytes(8192))` witness parameters that SDKs populate from this metadata. |

`verifyArtifactSource` deterministically recompiles `artifact.source` and verifies `artifact.types` byte-for-byte alongside `methods`, `policy`, `implements`, `semantics`, and `views`.

### State recovery and `MerkleMap` reconstruction

SDKs (`@givelotus/compiler/vm`, re-exported from `@givelotus/compiler`) use `artifact.types` to decode on-chain state and build witness proofs without custom per-contract parsers:

- **`recoverOutputState`:** Refuses a token output with value 0 (anyone can create one for any token id with any state), then re-executes the creating transaction's verified `STATEHASH` preimage tuple against `output.stateRoot` and decodes every declared `state` field using `artifact.types`:
  - Packed `struct`s are decoded via `decodePackedStruct` (validating fixed bounds, `u16` LE variable lengths, and zero trailing bytes).
  - `String(N)` values are encoded as valid UTF-8 on write and decoded **non-fatally** (with a lossless fallback on invalid UTF-8 byte sequences) so malformed witness bytes committed by an untrusted spender can never DoS state recovery or wallet display.
  - `SmallMap<K, V, MAX_N>` blobs are decoded via `decodeSmallMap` into ordered key-value entries.
  - `MerkleMap<K, V>` fields recover their authenticated 32-byte SMT root directly from the state commitment.
- **`reconstructMerkleMap`:** Because a `MerkleMap<K, V>` stores only a 32-byte SMT root on-chain, off-chain key enumeration and proof generation replay the contract UTXO's Chronik spend lineage from genesis/creation (`EMPTY_SMT_ROOT` or initial root) to the current unspent tip. For each transaction in the lineage, `reconstructMerkleMap` extracts the witness arguments for `insert`, `update`, and `delete` transitions, applies them to the local sparse Merkle tree using `smtKeyHash` and `smtLeafHash`, asserts that every step's computed root equals the corresponding output's committed `state_root` (failing closed on any lineage gap or root mismatch), and returns the reconstructed key-value map together with its SMT structure for `buildSmtProof`.
- **Encoding & proof helpers:** `encodePackedStruct`, `decodePackedStruct`, `encodeSmallMap`, `decodeSmallMap`, `buildSmtProof`, `smtKeyHash`, `smtLeafHash`, and `EMPTY_SMT_ROOT` mirror the exact consensus byte layouts and `SMT_ROOT` (`0xc7`) hashing rules so off-chain witnesses and on-chain verification agree byte-for-byte.

## Language version 1: entries and policies

Language version 1 (`languageVersion: 1`) adds explicit entrypoints and a companion policy artifact. Language version 0 source keeps precisely its existing meaning, and so does the explicit eCash target. No `OP_DEFINE` or `OP_INVOKE` exists: bytes `89` and `8a` mean SPLIT and NUM2BIN.

### Four different objects

| Object | Creation | Meaning |
| --- | --- | --- |
| Template | `contract Wallet<owner: PublicKey>` | Source plus typed parameters; it has no committed root until fully bound and compiled |
| Bound program | the template compiled with its parameters bound | Concrete method scripts and their tree; binding it creates no UTXO |
| Output policy | Explicit branch slots plus named paths | Complete authorization structure for a coin, including AND requirements and OR alternatives |
| Instance | A created outpoint carrying that policy and asset/value | Spendable state; authenticity comes from funding/issuance lineage, not from a source name |

A root is not a deployment address for all these objects. A method leaf is not a branch root, a branch root is not a complete policy, and a `TokenId` identifies a mint tree independently of the output's branch order. Two outputs may share a program but have different policies and owners. Two instances may share every output byte and still have distinct outpoints.

### Entrypoints and visibility

```text
export function authorized(sig: Signature, key: PublicKey): Bool {
    return checksig(sig, key);
}

export contract Wallet<owner: PublicKey, guardian: PublicKey, delay: Int> {
    entry spend(sig: Signature) {
        require(authorized(sig, owner));
    }
    entry recover(sig: Signature) {
        require(check_sequence(1, delay));
        require(authorized(sig, guardian));
    }
}

export token Issuer<issuer: PublicKey> {
    mint issue(delta: Amount, sig: Signature) {
        require(checksig(sig, issuer));
    }
}
```

- `entry` is permitted only in a spend `contract`; `mint` only in a `token`. Both return authorization success, never a value to another invocation.
- Language version 1 emits an `INVOCATIONKIND` equality guard for the declared kind in every entry, so an untyped caller cannot reuse a mint leaf as a spend authorization.
- Every declared entry is included in the method tree. Choosing an entry for a witness does not recompile a smaller tree.
- An empty tree, duplicate entry name, case-folded collision, or entry without an invocation kind rejects. Identical scripts under two names reject as duplicate leaves, rather than imply two consensus identities.
- Top-level `function` is an inline helper with an explicit result type. An unmarked `function` in a contract is not allowed: the diagnostic requests `entry` or a free helper, so a utility never silently becomes a public spend leaf.
- `private`, `package` and `export` are module/package visibility only; none makes a revealed entry secret or inaccessible on chain. Private helpers produce no leaf.
- Helpers are acyclic, with expansion depth at most 16 and existing size/work limits. They may use only the context effects admitted at their call site. No inheritance, runtime method lookup, delegatecall, dynamic evaluation, or virtual overrides exist.
- Language version 0 `function` methods and their roots are unchanged. An entry name is an SDK selector, never a consensus method number. One-method programs still require explicit `methodName` in the multi-input planner; an optional UI default cannot alter the witness plan.

### Policy artifact

A policy is given as named branches in explicit slots and named paths. For example, branches `owner` at 0, `recovery` at 1 and `rules` at 2 with paths `spend = all(owner, rules)` and `recover = all(recovery, rules)` give `branches=[owner,recovery,rules]`, `paths=[[0,2],[1,2]]`. A spender chooses one path (OR); all named branches in it execute (AND). A branch's own entries are alternative leaves, so a recovery program must itself enforce its delay.

Rules the compiler enforces when it builds a policy:

- Slots are distinct contiguous integers `0..n-1`, explicitly assigned, never inferred from declaration/import order or alphabetical/hash sorting. Names are local labels; branch and path names are unique case-insensitively.
- Branch roots must be distinct after binding; aliasing two names to the same root rejects without deduplication.
- A branch kind is `spend` or `data`. A data slot may not occur in a path.
- Inside each path the compiler sorts slot numbers; it then sorts complete paths lexicographically and records each name's resulting `pathIndex`. Duplicate paths reject, including two names for the same path.
- Redundant supersets are not removed: a caller may intentionally select one and signatures bind its choice.
- Branch and path counts stay within the output limits ([output size bounds](transactions.md#output-size-bounds)). Each path is one explicit conjunction.

What changes a policy:

- Adding a branch, reassigning a slot, or adding a path changes policy bytes and may change authorization.
- Renaming a label without changing slots, roots or path sets changes only ABI metadata.
- Reordering declarations, imports, constructor object keys, or entry source order does not change wire policy.
- Adding or changing a method generally changes its program root. Root equality is always recomputed from emitted script bytes and proofs.
- A mint program is never placed in an executable policy slot by the builder. A caller can construct arbitrary bytes outside the builder, so contracts must still enforce invocation kind and all contextual checks.
- `TokenId` is not implicitly convertible to `ContractRootHash`. Burn outputs use `paths=[]`; they are never represented by an empty spend policy.

`lotus/policy-artifact/1` is a companion artifact; `lotus/contract-artifact/2` is unchanged by it. Its fields:

| Field | Meaning |
| --- | --- |
| `languageVersion` | 1 |
| target and profile digests, compiler revision, optimizer mode | build provenance |
| `name`, constructor types and bindings | the policy and its parameters |
| `branches` | slot-ordered, each with name, index, kind (`spend`/`data`), root and linked artifact digest |
| `paths` | names, canonical indices (`pathIndex`) and slot lists |
| `policyEncoding` | exact policy encoding `Vec(h32)||Vec(Vec(CS(index)))` |
| `policyDigest` | `H_app/policy/1(policyEncoding)` with the usual `Lotus/` domain prefix; an application diagnostic, not a consensus field. Output flags, asset and value are outside that digest |
| provenance | build/lock/link provenance |

Full output bytes remain authoritative for signing. `assertPolicyArtifact` rebuilds the artifact from its branches and paths and rejects any difference.

### Binding and linking

- The CABI-07 package lock and CABI-08 link graph apply. `compilePackage` selects an explicit entry contract and fully typed binding map.
- Bindings are validated by parameter name and type, and serialized in declaration parameter order. Missing, surplus, duplicate or unresolved bindings reject.
- Reachable compile-time root dependencies form a DAG. Self/mutual root dependencies reject, including those through aliases; source order cannot break the cycle.
- Importing an exported template does not instantiate or deploy it. A lock update is an explicit build operation.
- `contract_root(boundProgram)` and `leaf_hash(boundProgram.entry)` insert constants, with no authorization, invocation or state read. A policy reference must not collapse to the first branch root.
- There is no implicit constructor execution, registry deployment transaction, globally reserved contract name or CREATE address. Outputs are created in a normal transaction, or by spending an explicit unique seed for a one-time issuance. Initialization restrictions must be checked by an existing input/mint program; simply compiling an initial state does not authenticate it.

## Contract design rules

These rules follow from the VM and transaction semantics; they hold whatever language produces the script.

### State

- A state layout fixes a version, field order, types, lengths, units and hash domain. State fields are witnesses verified against the consumed coin, never trusted SDK values.
- Numeric state uses exact 16-byte VM integers unless the layout explicitly chooses a narrower encoding with range checks.
- Merkle map libraries bind key width, key derivation, leaf/presence tags, depth, default nodes and proof size; a root alone does not specify a map or prove absence.
- **Inline state** (`BranchNode(Leaf(data_script), methodsRoot)`): reconstruct the old root from state and the supplied methods root, check BRANCHROOT, prove the active method belongs to that methods root, and derive the new root. Checking only `Node(data,M)==BRANCHROOT` without relating the active method to `M` is insufficient for arbitrary supplied trees. Continuation uses `OUTPUTCONTINUESBRANCH` (`ea`), plus asset/value checks.
- **Separate state** (immutable code slot plus unexecuted state slot): check the complete successor branch/path structure, allowing only declared data-slot substitutions. `OUTPUTCONTINUESBRANCH` replaces the active code slot only, so it cannot by itself update a separate data slot; use bounded field/path comparisons or exact serialized-output comparison, with their resource charges.
- An authenticated singleton asset or equally explicit lineage establishes uniqueness. No script runs merely because somebody creates an output with a familiar root, so a fabricated zero-value coin with plausible state cannot count as a genuine controller. Every transition checks identity and positive authority quantity as well as code/state.

### Outputs a contract requires

- `preserves` in the sense of a successor means exact untouched roots/paths, not just presence.
- Output slots are explicit transaction indices calculated with checked bounded arithmetic. The script independently enforces positions, amounts and policy; off-chain role metadata has no authority.
- Fresh payouts use exact policy equality or `OUTPUTEXCLUSIVEBRANCH` when a sole-root policy is intended. Presence alone can leave a recipient unable to spend.
- For one-to-many payouts use an explicit bounded group of slots, or an injective index rule such as `2*i,2*i+1`, and require those outputs to exist.
- For many-to-one merges the program specifies one coordinator, participant membership, distinct outpoints, exact aggregate amounts and one output; each participant independently checks the same transition. A shared singleton coordinator serializes state updates.
- Static cost includes every branch execution and every scan; transaction planners cannot waive duplicate work.

### Mint authority and supply

- A mint `delta` is consensus-derived `O_token-I_token>0`, node-pushed above witness arguments. It is not a user amount or a lifetime cap: a check `delta<=cap` allows repeated mint transactions.
- Authority rotation/revocation requires consumed state; old signed certificates remain valid unless tied to a spent coin or an explicit nonce state.
- A token output's holder policy and mint tree are separate, and transfer rules must appear on every allowed path if they are to govern burns or later transfers.
- A capped token uses an independently seeded singleton authority asset with immutable generic controller code and a separate state commitment. Compile controller code from issuer/cap/layout **without its own authority TokenId**. The authority mint then binds that code root, the exact Unassigned state and a unique seed outpoint; its initial output uses the mint invocation's BRANCHROOT as asset. Controller code reads the consumed coin's nonnative asset ID and value 1 and preserves them in its successor.
- That establishes only local transition consistency, not external authenticity: the target mint and transfer rules bind the expected authority TokenId/code root and independently verify that exact asset, amount, policy and authenticated state on their consumed controller input.
- A one-time authorized enrollment stores the future target TokenId in controller state after target compilation. Neither it nor the authority ID is a controller constructor parameter or part of the initial Unassigned state. Transfer rules read their tracked token from the consumed holding; the target mint binds their root after they compile. Minting checks the enrolled target equals BRANCHROOT. Controller transitions enforce cap/nonce/key changes and preserve the one-unit authority asset. Every public controller entry is independently safe even when a caller chooses a different entry. [Bootstrap graphs and negative counterexamples](examples/evm-porting/bootstrap.md) give the acyclic order for fungible tokens and pools; an enrollment field does not erase a dependency already embedded in code.
- Choose supply semantics explicitly: a lifetime-issued cap decrements issuance budget and never refunds burns; circulating supply is indexed from consensus accounting. An ERC20Capped-style outstanding-supply cap with reusable burned capacity must authenticate burn updates too. One conservative construction requires the controller on every token transfer/burn/mint via mandatory transfer rules, tracks transaction net supply including explicit burn outputs, and updates once per transaction; this serializes activity. It must also reject hidden supply-changing paths, zero-value counterfeit controllers, arbitrary token destruction of the singleton, and simultaneous untracked mint/burn tricks. The [ERC20 conversion](examples/evm-porting/erc20.md) spells out the accounting limits.
- Library contracts link through CABI-08; helpers inline. A library name or interface digest does not attest security. Artifacts retain source/tree digests and target capabilities. Targets reject unavailable features rather than substitute a different integer width, signature algorithm, or transaction model.

## VM features contracts use

These are specified in [Scripts and opcodes](scripts.md).

- **Loops.** Input and output iteration use `TXINPUTCOUNT ENUMERATE ... ENDENUMERATE` and `TXOUTPUTCOUNT ENUMERATE ... ENDENUMERATE`; there are no fused `ENUMERATE_INPUTS`/`ENUMERATE_OUTPUTS` opcodes.
- **`BREAK` and `COND_BREAK`.** `BREAK` (`0x6b`) takes `N(depth)` and always unwinds `depth` enclosing `ENUMERATE` loops (`1 <= depth <= active_loop_depth`). `COND_BREAK` (`0x6d`) takes `Boolean(cond) N(depth)`, checks the depth the same way, and unwinds only when `cond == N(1)`; when `cond == N(0)`, execution continues. This gives bounded loops `DO/WHILE` and `LOOP/UNTIL` ergonomics (`<until_cond> ONE COND_BREAK`) without wrapping each early exit in `IF ... ENDIF`.
- **Introspection.** `UTXOFLAGS` (`0xde`, symmetric with `OUTPUTFLAGS` `0xe0`); `INPUTWITNESSARG` (`0xdf`, reading argument `a` of witness `w` of input `i`, so N-to-1 stateful merges can inspect sibling inputs' state preimages without $O(N^2)$ witness duplication); `STATEHASH` (`0xc3`, canonical tuple state commitment `item_1 ... item_k N(k) → Hash32`, compared with `UTXOSTATEROOT`/`OUTPUTSTATEROOT`, alongside `CAT`/`SPLIT`/`NUM2BIN`/`BIN2NUM`); `TXTOKENBALANCE` (`0xec`, returning `N(total_in) N(total_out)` in $O(1)$ for any `AssetId`); `ACTIVEBRANCHINDEX` (`0xf5`, returning `0..3` in a spend or `-1` in a mint); and `ACTIVEWITNESSINDEX` (`0xf6`).
- **`ENFORCEOUTPUT` (`0xeb`).** Contracts express output requirements through one transition function that calls `enforce_output(template, claim_amount)`. `OutputTemplate` supports omitting, pinning, or popping from the stack at runtime `value` (`OMIT`, `EXACT`, `MIN`, `FROM_STACK`), `token_id` (`OMIT`, `NATIVE_XPI`, `EXACT`, `SELF_BRANCH_ROOT`), `paths` (`OMIT`, `EXPLICIT`, `INHERIT_INPUT_PATHS`), and individual `branches[0..3]` via `branch_mask` (static 32-byte roots) and `branch_stack_mask` (runtime-computed 32-byte roots popped from the stack, e.g., from `STATEHASH`), where `0` bits in `branch_mask | branch_stack_mask` represent omitted/wildcard branch slots filled by the wallet.
- **On-chain enforcement.** `ENFORCEOUTPUT` records the claim and the set of outputs matching the template, and pushes nothing. After all inputs run, the [deferred checks](scripts.md#deferred-checks) require the claims to be jointly satisfiable within each output's value, which prevents double-claiming across inputs and still lets several inputs claim shares of one consolidated output. A script that needs a particular output's fields pins it with the template's `output_mode`.
- **State outputs.** When `HAS_STATE` (`0x04`) is set on an `Output`, a single 32-byte `state_root` is stored in the `Output`, leaving all four branch slots for executable contracts. `<state_hash> STATEVERIFY` (`0xed`) checks `(coin[INPUTINDEX].flags & 0x04) != 0` and `state_hash == coin[INPUTINDEX].state_root` in $O(1)$. `ENFORCEOUTPUT` with `state_mode != 0` (`EXACT_STATE` or `FROM_STACK`) checks `output[j].state_root == expected_state` and authorizes output `j`; the validator rejects any `HAS_STATE` output that was not authorized by an executing script in the transaction, preventing forged initial state.
- **Simulation.** Because `.simulate()` runs *before* the transaction's outputs exist in order to discover them, strict `ENFORCEOUTPUT` would fail during it. During `.simulate()`, `enforce_output(role, template, claim_amount)` **implicitly emits a `"lotus.output.draft"` `EMITLOG` (`0x6c`)** with the role metadata, and the simulator appends a matching draft output to the simulated transaction and records the claim against it. When `.sign()` is called after the wallet materializes the outputs, it compiles the original contract source in production mode (eliding all `emit` / `wallet::*` statements) through the **pinned versioned optimizer (`edition`, `optimizer_version`)**—the exact pipeline that generated the Merkle roots—and runs strict `ENFORCEOUTPUT` verification before signing.
- **`EMITLOG` (`0x6c`).** Contracts may declare structured events (`emit("required_output_template", x, y, z)`). In simulation mode, the compiler lowers the `emit` statement to standard stack instructions—e.g. `PICK(x) PICK(y) PICK(z) PUSH("required_output_template") 4 EMITLOG`—where arguments can be stack element references (`PICK`), constants (`PUSH`), or expressions pushed in the canonical order expected by wallet event handlers, and `EMITLOG` pops `N(k)` (`4`) and those `k` items (`+(k+1) - (k+1) = 0` net stack effect for the statement). In production mode (used to generate the on-chain `BranchRoot` / `token_id` Merkle roots and witness scripts during `.sign()`), the compiler omits the entire `emit` statement before running the versioned optimizer, so `PICK`/`PUSH` operands for `EMITLOG` never block peephole/stack optimizations and add zero wire overhead. In the node validator `0x6c` is permanently **`OP_INVALID`** (never `OP_SUCCESS_N`), so any attempt to broadcast simulation bytecode is deterministically rejected.
- **Byte slicing and sparse Merkle trees.** `SLICE` (`0x95`) extracts `bytes[off : off+len]` in $O(1)$ without destructive `SPLIT` chains, and `SPLICE` (`0x96`) replaces a sub-range `bytes[0:off] || repl || bytes[off+len:]` with constant static size bounds on fixed-width updates inside loops. `SMT_ROOT` (`0xc7`) computes a 256-level tagged BLAKE3 (`Lotus/smt-node`) sparse Merkle tree root from `(leaf32, key32, mask32, siblings)` in a fixed `515 cu` with bitmask-compressed empty subtrees. Edition `"2026.4"` packed `struct`s, `SmallMap<K, V, MAX_N>`, and `MerkleMap<K, V>` lower directly to these three opcodes.
- **Bits, Ethereum hashes, and SHA3-256.** `POPCOUNT` (`0x97`) counts the set bits of a byte string, for bitmap votes and bitfield quorums. `KECCAK256` (`0xb7`) is Ethereum's Keccak-256 (`0x01..0x80` padding), so a contract can derive an Ethereum address from a public key or rebuild a `personal_sign` digest and check its signature with `CHECKDATASIG` algorithm 3 (secp256k1 ECDSA). `SHA3_256` (`0x84`) is FIPS 202 SHA3-256 (`0x06..0x80` padding), priced identically to `KECCAK256`. A right shift is `RAWLEFTBITSHIFT` with a negative count, which the compiler's `bit_shr` emits.
- **Compiler edition.** The compiler exposes the opcodes assigned for genesis (`popcount`, `keccak256`, `sha3_256`, `bit_shr`, `wots_pk`, `tweak_merkle`, `bls_g1_msm`, `bls_pairing_check`, and `checkdatasig` algorithms 4–9) only under `pragma edition "2026.5"`, which includes everything in `"2026.4"`. Contracts on `"2026.2"`, `"2026.3"` and `"2026.4"` keep byte-identical roots and artifacts.
- **Pairing-based proofs.** `BLS_G1_MSM` (`0xf7`) and `BLS_PAIRING_CHECK` (`0xf8`) check Groth16 proofs, KZG openings and other BLS12-381 pairing equations in one invocation: a Groth16 verifier with one public input costs about 17,000 `cu` ([BLS12-381](scripts.md#bls12-381)). Points are compressed, scalars 32 little-endian bytes; a point is negated by flipping its sign flag (`XOR` with `0x20`).
- **Modular arithmetic.** `MULMOD` (`0x83`, `a b m`), `MODEXP` (`0xf9`, `base m e`, exponent on top) and `MODINV` (`0xfa`, `a m`) take signed numbers of up to 1,024 bytes and push the residue in `[0, m)` at the modulus's width. A wallet passing wide numbers encodes them as the VM's little-endian signed numbers, with a high zero byte when the top bit is set. A constant MODEXP exponent is charged at its bit length; a witness exponent at every bit its size allows.
- **Relay of unassigned opcodes.** A transaction whose revealed script reaches an unassigned opcode in the success scan is valid in a block but refused by relay and mining policy with `reserved-opcode`, so wallets must not build one. A coin locked to such a script could otherwise be spent by anyone today and would change meaning when the opcode is assigned.
- **Two-byte opcodes.** The compiler IR, assembler, disassembler, and cost tables represent all opcodes as 16-bit unsigned integers (`uint16_t`). On chain, the escape prefix byte `EXT2` `0xff` followed by a selector forms the 256 two-byte instructions `0xff00`–`0xffff`; the single-byte table is `0x00`–`0xfe`. Unassigned two-byte opcodes follow the same `OP_SUCCESS` scan and upgrade contract as single-byte unassigned opcodes, while `EMITLOG` remains permanently `OP_INVALID` on-chain.

### Patterns built from these features

- **Off-chain signed oracles.** An oracle signs `(price, timestamp)` off-chain, and the spending contract verifies the signature in $O(1)$ via `CHECKDATASIG` (`0xbd`) and bounds staleness via `CHECKLOCKTIMEVERIFY` (`0xf3`). The oracle needs no on-chain UTXO, so there is no contention.
- **Flash loans without callbacks.** All inputs and outputs of a transaction are validated atomically against token conservation, so a vault supports a flash loan with one stateless entry that verifies its state (`STATEVERIFY`) and requires its own UTXO to be recreated in the outputs with the same branches, paths, token and state, holding at least `old_value + fee`. Inside that transaction the borrowed funds can be used by any other inputs.
- **Atomic multi-hop pipelines.** Tokens are native UTXO values, so a wallet chains several contract calls in one transaction without cross-contract `CALL` opcodes: for example a user's XPI input, an AMM pool input swapping it to a token, and a mint input that issues a receipt token and uses `ENFORCEOUTPUT` to require that the swapped tokens are locked into a new vault output.

---

## References

1. **[Lau & Wuille 2016a]** Johnson Lau and Pieter Wuille, *"BIP 114: Merkelized Abstract Syntax Tree"*, Bitcoin Improvement Proposals, April 2016.
2. **[Wuille, Nick, & Ruffing 2020]** Pieter Wuille, Jonas Nick, and Tim Ruffing, *"BIP 340: Schnorr Signatures for secp256k1"*, Bitcoin Improvement Proposals, January 2020.
3. **[Wuille, Nick, & Towns 2020a]** Pieter Wuille, Jonas Nick, and Anthony Towns, *"BIP 341: Taproot: SegWit version 1 spending rules"*, Bitcoin Improvement Proposals, January 2020.
4. **[Wuille, Nick, & Towns 2020b]** Pieter Wuille, Jonas Nick, and Anthony Towns, *"BIP 342: Validation of Taproot Scripts"*, Bitcoin Improvement Proposals, January 2020.
5. **[O'Connor & Piekarska 2017]** Russell O'Connor and Marta Piekarska, *"Enhancing Bitcoin Transactions with Covenants"*, in *Financial Cryptography and Data Security (FC 2017)*, LNCS vol. 10323, pp. 191–198, 2017.
6. **[O'Connor, Aumasson, Neves, & Wilcox-O'Hearn 2020]** Jack O'Connor, Jean-Philippe Aumasson, Samuel Neves, and Zooko Wilcox-O'Hearn, *"BLAKE3: One Function, Fast Everywhere"*, January 2020 (`https://github.com/BLAKE3-team/BLAKE3-specs`).
