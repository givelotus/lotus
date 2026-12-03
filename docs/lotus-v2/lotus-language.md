# Lotus language and compiler specification

Status: active development draft, tracking `tools/lotus-v2-compiler` and targeting the [Lotus VM](lotus-vm.md) (P03 bytecode) and [Script and wallet ABI](script-abi.md). The language surface, optimizer passes, and runtime APIs are actively evolving ahead of V2 freeze.

## Overview

The Lotus contract language is a statically typed, deterministic smart-contract language that compiles directly to [Lotus VM](lotus-vm.md) bytecode and MAST policy trees. Compilation has no wallet, RPC, clock, or signing side effects: given identical source, pragmas/options, and constructor bindings, it produces byte-identical bytecode, method leaves, and contract roots.

```text
pragma edition "2026";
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

## Module structure, pragmas, and visibility

A `.lotus` module is parsed top-to-bottom in strict order:

1. **Optional version pragmas** (must precede imports and declarations):
   - `pragma edition "<edition>";` pins the compiler language edition (`"2026.1"` default; `"2026.2"` enables strict nominal typing for consensus 32-byte hash domains).
   - `pragma optimizer "<version>";` pins the optimizer version (for example `"v1"` or `"v2"`). Because MAST roots commit to exact script bytes, pinning edition and optimizer version guarantees reproducible roots across compiler upgrades. Conflicting CLI/API options and source pragmas are rejected.
2. **Optional `import` declarations** (package builds only; single-file `compileContract` rejects `import`):
   - `import ALIAS::path::to::module::{name, other as local};`
   - `import ALIAS::path::to::module as m;` (referenced as `m::name(...)`, `m::Contract`, or `m::Contract.method`)
   - `ALIAS` is a dependency alias from `lotus.toml`, the keyword `package` (same package), or a quoted module selector (`"host/owner/repo@vX.Y.Z"`).
3. **Declarations** with optional visibility (`private` by default, `package`, or `export`):
   - **Pure helpers:** `function name(p1: T1, ...): ReturnType { ... }`
   - **Contract trees:** `contract Name<c1: T1, ...> { function method(...) { ... } ... }` — its MAST root is a spending branch root.
   - **Token trees:** `token Name<c1: T1, ...> { function mint(amount: Amount, ...) { ... } ... }` — its MAST root is the 32-byte `TokenId`. The first parameter of a token method must be `Amount`; it is pushed by the node (positive mint delta) and omitted from witness `method.args`.

Source spans in Artifact v2 use **UTF-8 byte offsets**. Identifiers must be valid in both TypeScript and Python namespaces; reserved keywords and case-folded method collisions are rejected before binding generation.

## Type system

| Type | Wire / VM representation | Notes |
| --- | --- | --- |
| `PublicKey` | 32-byte x-only BIP340 point | Validated at bind time; lowercase hex in JSON bindings. |
| `Signature` | 64-byte (`FULL`) or 65-byte (partial mode) BIP340 signature | Witness argument; runtime supports `FULL`, `OWN_INPUT_ALL_OUTPUTS`, `OWN_INPUT_ONE_OUTPUT`, and `ABSTAIN`. |
| `Bytes32` | Exact 32-byte string | General-purpose 32-byte values (`sha256`, `blake3`, hashlocks, salts). In `"2026.1"` compares directly with `ContractRootHash`, `MethodLeafHash`, and `TokenId` via `==` / `!=`; in `"2026.2"` convert explicitly via `bytes32(x)` or a tagged hash constructor. |
| `Bytes(N)` | Byte string up to `N` bytes (`1 <= N <= 8192`) | Bounded byte slice. |
| `Int` | 16-byte signed little-endian `int128` (`-2^127 .. 2^127 - 1`) | Decimal string or `bigint` in constructor bindings. |
| `Amount` | Checked 128-bit signed integer (`MoneyRange` `0..2^62` on wire) | Coin, output, and mint quantities in atoms. |
| `TokenId` | Exact 32-byte token root | Nominal tagged hash (`TokenId(b)` from `Bytes32`); distinct from plain `Bytes32` and other hash domains. |
| `Bool` | Canonical 16-byte `N(0)` or `N(1)` | JSON `true`/`false` in constructor bindings. |
| `MethodLeafHash` | 32-byte P02 method leaf hash | Produced by `leaf_hash(Contract.method)`. |
| `ContractRootHash` / `BranchRoot` | 32-byte P02 contract MAST root | `BranchRoot` is the canonical 32-byte MAST branch root (alongside `ContractRootHash`), produced by `contract_root(Contract)` and `this.root`, and accepted by `requires_branch`, `continues_branch`, and `exclusive_branch`. |
| `TxId` | 32-byte transaction identifier | Edition `"2026.2"` nominal hash produced by `tx.id`, `this.coin.txid`, and `inp.txid`. |
| `StateRoot` | 32-byte canonical state commitment | Edition `"2026.2"` nominal hash produced by `inp.state_root`, `out.state_root`, `state_hash(...)`, and `StateName.hash(...)`; required by `state_verify(...)`. |
| `ChainId` | 32-byte chain identifier | Edition `"2026.2"` nominal hash produced by `tx.chain_id`. |
| `SigHash` | 32-byte transaction sighash digest | Edition `"2026.2"` nominal hash produced by `sighash(...)`. |

## Statements, expressions, and builtins

### Statements
- `require(expr);` — evaluates `expr: Bool` and aborts if false. Top-level `require(a && b)` is split into sequential requirements so checks fuse cleanly with `VERIFY`.
- `if (expr) { ... } [else { ... }]` — bounded conditional (`IF` / `ELSE` / `ENDIF`).
- `for input in tx.inputs { ... }` and `for output in tx.outputs { ... }` — lowers to `TXINPUTCOUNT ENUMERATE` / `TXOUTPUTCOUNT ENUMERATE` with at most **two nested loops**.
- Local bindings and numeric updates: `let x: T = expr;` (in helpers), `x = expr;`, `x += expr;`, `x -= expr;`.
- Helper bodies allow `let`, `require`, `if`/`else`, and a final `return expr;` (no `for` loops inside helpers). Helpers inline at call sites (call-by-name for parameters; `let` evaluates once); the VM never sees a function call.

### Expressions and VM builtins
Expressions are parsed with a Pratt (`nud`/`led`) parser supporting precedence, grouping, unary `!`/`-`, short-circuit `&&`/`||`, and indexed member/method access such as `tx.inputs[k]` and `tx.outputs[k]`.

| Category | Builtins and properties |
| --- | --- |
| Arithmetic | `+`, `-`, `*`, `/`, `%`, `==`, `!=`, `<`, `<=`, `>`, `>=`, `abs`, `min`, `max`, `sqrt`, `log`, `mulpow2`, `within` |
| Bytes | `cat`, `size`, `num2bin`, `bin2num`, `bytes32`, tagged constructors (`TxId`, `StateRoot`, `ChainId`, `SigHash`, `TokenId`, `BranchRoot`) |
| Crypto and commitments | `checksig`, `checkdatasig`, `sighash`, `sha256`, `hash256`, `blake3`, `leaf_hash`, `node_hash`, `contract_root`, `merkle_root`, `state_hash` |
| Transaction and locks | `tx.inputs`, `tx.outputs`, `tx.inputs[k]`, `tx.outputs[k]`, `tx.id`, `tx.chain_id`, `tx.mint_count`, `tx.token_balance(asset_id)`, `check_lock(kind, bound)`, `check_sequence(kind, bound)` |
| Active invocation | `this.root`, `this.coin` (spend methods only; mint methods must guard `input.coin` reads with `input.is_spend`) |
| Input / output & state | `input.is_spend`, `input.flags`, `input.outpoint_txid`, `input.outpoint_index`, `input.coin.{value, token_id, flags, state_root, branch(k), requires_branch(root)}`, `output.{value, token_id, flags, state_root, branch(k), requires_branch(root), exclusive_branch(root), continues_branch(new_root)}`, `state_verify(expected_state)`, `enforce_output(...)` |

### Time lock compile-time checks
`check_lock(kind, bound)` (kind `1` = block height, kind `2` = MTP seconds) and `check_sequence(kind, bound)` (kind `1` = blocks, kind `2` = 512-second units; spend-only) validate constant arguments at compile time: non-constant kind (`E0415`), invalid kind (`E0416`), unsatisfiable constant bound (`E0417`), or `check_sequence` in a token mint (`E0418`).

## Compilation pipeline and optimization

1. **Parse:** Lexer + Pratt parser (`src/parser.ts`, `src/ast.ts`) enforcing source limits (64 KiB source, 16 methods per tree, expression/control nesting caps).
2. **Dependency scheduling:** `compileContractAsync` schedules method leaves and cross-contract `contract_root` / `leaf_hash` dependencies via memoized dependency jobs, rejecting self/mutual cycles with declaration spans.
3. **Forth-like stack IR:** AST lowering emits structured `ForthNode` instructions (`src/forth-ir.ts`: `op`, `number`, `push`, `control`) tracking stack height, source spans, and inline call frames.
4. **Versioned symbolic optimizer:** `ForthEmitter.finish()` runs the bounded fixed-point pass (`src/optimizer.ts`):
   - **Peephole fusion:** `CHECKSIG; VERIFY` → `CHECKSIGVERIFY`, `EQUAL; VERIFY` → `EQUALVERIFY`, `ZERO; PICK` → `DUP`, single-argument straight-line direct consumption (e.g., `require(checksig(sig, owner))` → `PUSH_32 owner; CHECKSIGVERIFY; ONE`, 35 bytes).
   - **Constant folding:** Checked `int128` arithmetic, canonical Booleans, equality, and hashing over adjacent known literals (constructor bindings and cross-contract hashes stay opaque so roots remain bound).
   - **Symbolic stack & branch facts:** Tracks argument identities and proven `IF`/`VERIFY` facts across branches while resetting mutable state at loop boundaries.
   - **Version freezing:** Optimizer `"v1"` is frozen for backward-compatible MAST roots; `"v2"` extends constant folding and symbolic stack modeling to the full P03 opcode set. Pass `optimize: false` for unoptimized differential testing.
5. **MAST construction & serialization:** Each method script is hashed with P02 `Leaf(script)`. Distinct method leaves are sorted as unsigned little-endian hashes and combined via largest-power-of-two splitting (`sorted-leaves-largest-power-split-v1`) into a single branch root (`policy.paths = [[0]]`).

## Packages, locks, and shared libraries (CABI-07 / CABI-08)

Multi-file projects use `lotus.toml` (strict TOML subset with `[package]`, `[dependencies]`, `[sources]`, `[replace]`) and a canonical JSON lockfile `lotus.lock` (`lotus-v2/package-lock/1` for path-only graphs, `lotus-v2/package-lock/2` when module paths or `[replace]` are used).

- **Offline-by-default compilation:** Only `lotus-v2-package-fetch` touches the network (cloning pinned git tags/commits into `.lotus/deps` or `vendor/` with hooks disabled and `.git` stripped). `compilePackage` and `lotus-v2-package-lock` read only declared local files and fail with `lock-mismatch` if any byte drifts.
- **Shared library contracts (CABI-08):** Importing an exported contract or token from a library package bakes its consensus root or method leaf into the caller via `contract_root` / `leaf_hash` and records the dependency in `artifact.links`.

## Artifact v2 schema and provenance

Compiled contracts emit JSON conforming to `lotus-v2/contract-artifact/2` (`tools/lotus-v2-compiler/artifact-v2.schema.json`):

| Top-level field | Purpose |
| --- | --- |
| `schema`, `target` | `"lotus-v2/contract-artifact/2"` and target id (`"P01-P02-P03-candidate-2026-10-14"`). |
| `contract`, `kind` | Selected tree name and `"contract"` or `"token"`. |
| `constructor`, `bindings` | Ordered constructor parameter schema and bound values. |
| `methods[]` | Ordered `args`, `invocation`, optional `mintAmountParam`, `scriptHex`, `leaf`, `proof`, `root`, UTF-8 `sourceMap` (with `expandedFrom` / `optimizedFrom`), and `staticResources` (`scriptBytes`, `opcodes`, `maxStackItems`, `helperExpansions`, `dynamicSignatureChecks`). |
| `policy` | `{ branches: [root], paths: [[0]], root, treeRecipe }`. |
| `compiler` | `{ name, version, edition, optimizerVersion }`. |
| `source` | Exact source text + bindings (single-file) or linked program AST + bindings (package) so runtimes can recompile and verify every field before planning a call. |
| `links`, `build` | Optional CABI-08 linked library contracts and CABI-07 `lotus-v2/build-graph/1` metadata. |

## Compiler CLI and JavaScript / TypeScript API

Package: `@lotus/v2-payment-compiler` (`tools/lotus-v2-compiler/`).

### CLI commands

| Command | Purpose |
| --- | --- |
| `lotus-v2-contract-compile <file.lotus> <options.json> <outDir> [--trace]` | Compile a single-file contract and emit `artifact.json`, TypeScript/Python bindings, and optional `scheduler-trace.json`. |
| `lotus-v2-contract-compile --package <dir> <options.json> <outDir> [--trace]` | Compile a locked package workspace. |
| `lotus-v2-package-lock <dir> [--check]` | Regenerate or verify `lotus.lock` from local files only. |
| `lotus-v2-package-fetch <dir> [--vendor]` | Fetch pinned git dependencies into `.lotus/deps` or `vendor/` and update `lotus.lock`. |
| `lotus-v2-package-update <dir> <alias>@<selector>` | Resolve a semver range or branch to an exact tag/commit in `lotus.toml` and fetch. |

### Module exports

| Entrypoint | Key exports |
| --- | --- |
| `@lotus/v2-payment-compiler/generic` | `compileContract`, `compileContractAsync`, `compileContractWithTrace`, `lintContract`, `generateContractTypeScript`, `generateContractPython` |
| `@lotus/v2-payment-compiler/packages` | `compilePackage`, `generateLock`, `updateLock`, `resolveWorkspace`, `createSpendBundle`, `verifySpendBundleReproducibility` |
| `@lotus/v2-payment-compiler/transaction-runtime` | `prepareTransactionCall`, `finalizeTransactionCall`, `estimateTransactionCuAndFee`, `simulateFeeAndAdjustChange`, `contractSpendIntent`, `contractMintIntent`, `planInvokes`, `encodeAssetOutput` |
| `@lotus/v2-payment-compiler/target-compiler` | `compileTargetContract` (explicit target selection beyond default `"lotus-v2"`) |
| `@lotus/v2-payment-compiler/call-runtime` | Single-input byte-level fixture primitive (no fee policy) |

### Advisory lints (`lintContract`)
- **`W0701`:** Output value compared against `this.coin.value` without an input loop referencing `this.root` (multi-input payout-binding hazard).
- **`W0702`:** Method provably succeeds for any well-formed arguments (unrestricted spend/mint).
- **`W0703`:** Declared `Signature` argument is never read.

## Transaction runtime, signing modes, and fees

`@lotus/v2-payment-compiler/transaction-runtime` (and its Python peer `python/lotus_v2_transaction_runtime.py`) plans multi-input spend and mint transactions without performing RPC, signing, or VM execution:

1. **`prepareTransactionCall(intent)`** verifies artifact provenance (recompiling `source` in TypeScript), validates canonical framing, proof roots, asset accounting (`MoneyRange` `0..2^62`), stateful outputs (`flags` `4` native+state or `5` token+state with 32-byte `stateRoot`), and fee floors, returning a `TransactionPlan` with `signatureRequests` keyed by `inputIndex:witnessIndex:argumentName`.
2. **Signing modes:** Each `Signature` argument specifies `null`/`"FULL"` (mode `00`, 64B), `"OWN_INPUT_ALL_OUTPUTS"` (mode `01`, 65B, spend-only), `"OWN_INPUT_ONE_OUTPUT"` (mode `02`, 65B, spend-only), or `"ABSTAIN"` (64 zero bytes, no signature request, for $k$-of-$n$ counting).
3. **Fee calculation & change:** Enforces C14b byte fees, C14a token-output burn (`2 * DUST_LIMIT`), and P05 `cu-share` (default) or `consensus` rules using `FeeParameters` (`SPEC_FEE_PARAMETERS` at calibration). Passing `intent.change = { output, index? }` sizes change automatically and drops sub-dust change into fees; `estimateTransactionCuAndFee` and `simulateFeeAndAdjustChange` expose the same model.
4. **`finalizeTransactionCall(plan, signatures)`** attaches 64-byte BIP340 signatures (appending mode bytes for `01`/`02`) and emits final serialized transaction bytes, `txid`, and `txhash`.
5. **Generated bindings:** `generateContractTypeScript` and `generateContractPython` emit typed `prepare<Method>(context, args)` and `finalize<Method>(plan, signatures)` helpers backed by `ContractSpendContext` / `ContractMintContext`.

## 6. Version Pinning, Extended P03 Builtins, CLI & Standard Library

### 6.1 Source-Level Version Pragmas
Any `.lotus` module may pin its compiler edition and optimizer version at the top of the file (before imports and declarations):

```lotus
pragma edition "2026.2"; // or "2026.1" (default)
pragma optimizer "v2";
```

When present, the pragma pins `artifact.compiler.edition` and `artifact.compiler.optimizerVersion` across single-file builds, multi-module package builds, and `SpendBundle` verification. Any conflicting `CompileOptions`, `lotus.toml` field, or eCash target (`E1203`) fails closed (`E0133`/`E0134`) so compiler upgrades never silently alter MAST `BranchRoot`s. Edition `"2026.1"` remains the default for backwards compatibility and frozen `BranchRoot`s; edition `"2026.2"` enables strict nominal typing for consensus 32-byte hash domains (see Section 6.7). Optimizer `v1` remains frozen as the default; `v2` adds constant folding for `DIV`, `MOD` (guarding `INT_MIN % -1` and `/ 0`), `ABS`, `SQRT`, `MIN`, `MAX`, `CAT` (emitting `0x4c` `PUSHDATA` for `> 75` or `0` bytes), `NUMEQUALVERIFY` fusion, and symbolic stack modeling over the extended P03 opcode table.

### 6.2 Pratt Expression Grammar & Indexed Transaction I/O
`src/parser.ts` uses a `nud`/`led` Pratt expression parser supporting postfix indexing and chained member/method access with exact UTF-8 source spans:
- `tx.inputs[k]` (`InputIndex`) and `tx.outputs[k]` (`OutputIndex`) for `k: Int`, supporting `.value`, `.token_id`, `.flags`, `.state_root`, `.txid`, `.vout`, `.path_index`, `.is_spend`, `.coin.*`, `.branch(j)`, `.branch_count()`, `.path(j)`, `.path_count()`, `.requires_branch(root)`, `.exclusive_branch(root)`, and `.continues_branch(root)`.
- Arithmetic operators `/` (`DIV`) and `%` (`MOD`), plus `abs`, `sqrt`, `log`, `min`, `max`, `mulpow2`, `within`.
- Bytes, bitwise, crypto, and Merkle builtins: `cat`, `size`, `num2bin`, `bin2num`, `bit_not`, `bit_and`, `bit_or`, `bit_xor`, `bit_shl`, `leaf_hash_bytes`, `node_hash`, `merkle_root_sorted`, `merkle_root_indexed`, `checkdatasig`, `sighash`.
- Transaction & invocation introspection: `tx.id`, `tx.chain_id`, `tx.mint_count`, `this.input_index`, `this.active_branch_index`, `this.coin.txid`, `this.coin.vout`, `this.coin.path_index`, `this.coin.flags`, `this.coin.state_root`, `state_hash(...)`, `state_verify(root)`, `enforce_output(tpl, claim)`, `tx_token_in(asset)`, `tx_token_out(asset)`, and `break;` inside `for` loops.

### 6.3 Multi-Return Tuple Destructuring
Two-value P03 opcodes bind directly via `let (a, b) = <builtin>(...);` in methods, nested blocks, and helpers:
- `let (hi, lo) = mul128_wide(a, b);` (`MUL128_WIDE` `0xb2`)
- `let (sum, carry) = add_carry(a, b, carry_in);` (`ADDCARRY` `0xb0`)
- `let (diff, borrow) = sub_carry(a, b, borrow_in);` (`SUBCARRY` `0xb1`)
- `let (left, right) = split(raw, offset);` (`SPLIT` `0x89`)
- `let (smaller, larger) = less_swap(a, b);` (`LESSSWAP` `0x93`)
- `let (total_in, total_out) = tx_token_balance(asset);` (`TXTOKENBALANCE` `0xec`)

### 6.4 Declarative `state` Sugar (`state separate` / `state inline`)
Top-level `state` declarations define typed canonical `STATEHASH` schemas (1..64 fields; defaults to `separate`):

```lotus
state separate SupplyState {
  issued: Amount,
  locked: Bool,
}
state inline VaultState {
  nonce: Int,
  owner_tag: Bytes32,
}
```

Every `state S` exposes three typechecked built-in methods (automatically encoding `Int`/`Amount`/`Bool` fields as 16-byte canonical signed integers via `NUM2BIN 16`):
- `S.hash(v1, ..., vk)` → `StateRoot` (`Bytes32` in `"2026.1"`): computes canonical `STATEHASH`.
- `S.verify(v1, ..., vk)` → `Bool`: for `inline`, emits `STATEVERIFY` against `this.coin`'s `HAS_STATE` root; for `separate`, short-circuits `this.coin.branch_count() == 2 && this.coin.branch(1) == S.hash(...)`.
- `S.matches(io, v1, ..., vk)` → `Bool`: verifies an `OutputIndex` or `InputIndex` (including Pratt-indexed `tx.outputs[k]`) against `S.hash(...)` via `OUTPUTSTATEROOT`/`UTXOSTATEROOT` (`inline`) or short-circuit `branch_count() == 2 && branch(1) == ...` (`separate`).

### 6.5 CLI Ergonomics & Lints
`lotus-v2-contract-compile` supports `--explain <CODE>`, `--check` (compile + lint without writing output files), `--emit-ir` (Forth-IR disassembly with `optimizedFrom` provenance), and `--cost` (static bytes, ops, max stack, signatures, and `staticInvocationCu`). Advisory lints include `W0701` (covering both `for` loops and indexed `tx.outputs[k].value`) and `W0704` (branch-scoped unguarded dynamic `DIV`/`MOD` divisor warning).

### 6.6 95/5 Canonical Standard Contract Library (`@lotus/v2-payment-compiler/std`)
Pre-distributed, pragma-pinned templates live under `tools/lotus-v2-compiler/std/` and are exported via `@lotus/v2-payment-compiler/std` with wallet verification badges and plain-English signing action descriptions:
- **Tokens:** `StandardTransferRules` (universal `BranchRoot` `985e7562c70c1577cd7acdd208c0dfa36683860e0ed1931ed77574866389dbdc`), `FixedSupplyToken`, `SupplyController` + `CappedSupplyToken`, `VoucherMintToken`.
- **NFTs:** `UniqueNFT`, `NFTCollectionAuthority` + `NFTCollectionMint`, `RoyaltyTransferRules`.
- **Custody & Escrow:** `SingleOwnerWallet`, `Multisig2of3`, `VaultWithRecovery`, `HTLC`, `ArbiterEscrow`.
- **DeFi:** `IndexedLimitOrder`, `AmmPoolV2` (full 256-bit `MUL128_WIDE` + `SQRT` constant-product invariant).

### 6.7 Nominal 32-Byte Tagged Hash Types (Edition `"2026.2"`)
Edition `"2026.1"` remains the default so existing contracts keep backwards compatibility and frozen `BranchRoot`s. Opting in with `pragma edition "2026.2";` enables strict nominal typing across all consensus 32-byte hash domains so distinct 32-byte commitments cannot be silently mixed at compile time:

| Type | Consensus domain and producers / consumers |
| --- | --- |
| `TxId` | Transaction identifiers from `tx.id`, `this.coin.txid`, and `inp.txid`. |
| `StateRoot` | Canonical state commitments from `inp.state_root`, `out.state_root`, `state_hash(...)`, and `StateName.hash(...)`; required by `state_verify(...)`. |
| `ChainId` | Chain identifier from `tx.chain_id`. |
| `SigHash` | Transaction sighash digest from `sighash(...)`. |
| `BranchRoot` | Canonical 32-byte MAST branch root (alongside `ContractRootHash`); produced by `contract_root(...)` and `this.root`, and accepted by `requires_branch`, `continues_branch`, and `exclusive_branch`. |
| `TokenId` | 32-byte token root (existing nominal asset identifier). |
| `MethodLeafHash` | 32-byte P02 method leaf hash from `leaf_hash(...)`. |
| `Bytes32` | General-purpose raw 32-byte values (`sha256`, `blake3`, hashlocks, salts). |

#### Zero-cost byte conversions (0 VM instructions, 0 `cu`)
All conversions between tagged hash types and `Bytes32` are purely compile-time type checks that emit **0 VM instructions** and consume **0 `cu`**:
- **Downcast to raw bytes:** `bytes32(x)` converts any 32-byte tagged hash into `Bytes32` for byte-level builtins such as `cat(...)`, `blake3(...)`, `sha256(...)`, or `checkdatasig(...)`.
- **Explicit constructors at trust boundaries:** `TxId(b)`, `StateRoot(b)`, `ChainId(b)`, `SigHash(b)`, `TokenId(b)`, and `BranchRoot(b)` promote a raw `Bytes32` into the corresponding tagged hash type. Silent cross-type mixing is rejected at compile time (for example, `TxId(out.state_root)` is a type error).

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

#### ABI and wallet benefits
Nominal hash types are preserved in `artifact-v2` ABI metadata (`constructor` and `methods[].args` schemas) and in generated TypeScript/Python bindings. Without emitting any extra runtime bytecode, wallets and explorers can format and validate `TxId` values, resolve `TokenId` symbols and metadata, recognize canonical `BranchRoot` templates from `std/`, and verify `ChainId` bindings before signing.
