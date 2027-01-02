# Lotus V2 TypeScript compiler

Start with the [contract gallery](examples/gallery/README.md) for payments, helpers, hash references, token minting, mandatory transfer rules and a burn-to-upgrade method. The schema-2 compiler has a bounded fixed-point optimizer, generated TypeScript/Python bindings, and maintained call runtimes. The [transaction planner](TRANSACTION-RUNTIME.md) builds multi-input spend/mint calls with explicit coins and selected paths. The reference VM, native fixture checks and optional node test exercise different boundaries. The node test submits compiler-built transactions to an isolated regtest chain and checks mempool admission and block inclusion.

## Running tests

From this directory, run `npm ci`, `npm ci --prefix ../../web/lotus-net`, and
`npm test`. The site dependencies let the suite render the language spec and
check the generated SDK tabs. Python-backed tests need the reference dependencies
from `../lotus-v2-reference/requirements.txt` and `jsonschema` from
`test/requirements-vm.txt`. Set `LOTUS_V2_PYTHON` to that environment's Python.
Tests that require unavailable dependencies report a skip or identify the
omitted Python check. Set `LOTUS_V2_REFERENCE` to use another local reference
checkout.

Every commitment the compiler and its runtimes produce uses the node's tags,
`Lotus/<name>` (branch leaves and roots, transaction ids, signing messages,
package digests). Artifacts record this as `"commitmentProfile": "reset"`;
compile options, call contexts and artifacts may omit the field or give that
value, and any other value is rejected. `verifyArtifactSource` recompiles each bound
package instance and checks its constructor bindings, root, and linked roots.
On-device instantiation of linked package templates is not supported.

The JavaScript named policy builder verifies the named witnesses and the
resolved coin's complete branch and path layout before preparing signatures.
The Python runtime applies the same checks to named spends.

With a current Lotus daemon built with Chronik, run the isolated node suites from this directory.
They are skipped when `LOTUS_REGTEST_BIN` is unset, so CI does not run them; run them
locally when you change a std contract they cover. `hidden-payment.test.mjs` checks the
payment shapes and the royalty count on the compiler's own VM, needs no node, and runs in CI:

```sh
npm run build
npm --prefix ../../sdk/typescript/nakamoto ci && npm --prefix ../../sdk/typescript/nakamoto run build
npm --prefix ../../sdk/typescript/chronik-client ci && npm --prefix ../../sdk/typescript/chronik-client run build
LOTUS_REGTEST_BIN=/absolute/path/to/lotusd \
  LOTUS_REGTEST_SCRATCH=/absolute/path/to/existing/private/scratch \
  node --test test/lotusd-regtest.test.mjs test/std-regtest-orders-htlc.test.mjs
```

Both suites start their node through `test/lotusd-regtest-harness.mjs`, which checks
the node's genesis and signing identity against Chronik before using its RPC hash
order, prices each transaction with the node's fee quote, checks scripts with the
node's VM RPC and policy with `testmempoolaccept`, and retains the node log on failure.
New regtest suites use the same harness.

- `lotusd-regtest.test.mjs` funds a compiled payment from a matured coinbase, then
  mines the payment, a token mint and the wallet's gift template.
- `std-regtest-orders-htlc.test.mjs` proves the std `IndexedLimitOrder`,
  `RoyaltyTransferRules`, and `HTLC` with real bindings: both order directions
  (standard-rules and rule-less tokens), a partial fill and its refill, a
  two-order sweep with a fee input and change, royalty and creator-exempt NFT
  transfers, and an HTLC claim and refund after the time lock are mined, with
  Chronik UTXO shapes verified for wallet visibility. The node refuses burn-flagged
  outputs, index/remainder reuse, `HAS_STATE` stamps, hidden extra-path payouts
  (`[maker, extra]` with `[[0], [0, 1]]` or `[extra, maker]` with `[[0, 1], [1]]`),
  the same shapes in the example sale and vesting contracts, one royalty for two tokens
  or two collections, one payment for two sales, a loan repaid in a worthless token,
  a standard token sent to a covenant-only output, a fill below the price, payouts
  to `[R, maker, extra]`, 31- and 33-byte preimages, and an early refund, and the
  suite checks which script refused each one.

## Historical schema-1 payment slice

The schema-1 CLI compiles the example `Payment<owner: PublicKey>` contract with one `spend(signature: Signature)` method and `require(checksig(signature, owner));`. Identifiers, whitespace and comments may vary. Other statements, methods, types, opcodes and `OP_SUCCESS_N` are rejected. `owner` is a supplied 32-byte x-only public key, so compilation is deterministic and has no wallet, network, signing or RPC side effect.

The CLI emits a versioned JSON artifact with the P03 `PUSH_32 owner CHECKSIG` script, P02 one-leaf branch root and path, source byte spans, static stack report, and thin TypeScript and Python binding sources. The schema-1 Python binding declares an injected runtime protocol; schema 2 has its own maintained Python runtime. Both bindings keep signing separate from call preparation. This legacy TypeScript runtime implements only one native spending input, FULL-mode BIP340 signatures, one branch/path with zero siblings, and native spendable outputs. It requires explicit `chainId`, outpoint, sequence, resolved coin, outputs and profile. Amounts are `bigint`; bytes are `Uint8Array` internally. The fixture-only profile name prevents treating this as production network validation.

```sh
cd tools/lotus-compiler
npm ci
npm test
node dist/cli.js examples/payment.lotus f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9 /tmp/lotus-payment-abi
node examples/run-payment.mjs
```

`run-payment.mjs` signs with the public BIP340 test key 3 and zero auxiliary randomness. It prints actual transaction bytes and machine-readable stage results. Its signed wire, TxID, TxHash and signing digest are checked by the Python reference and the native signing fixture tests. The `stages` fields describe the checks performed by the standalone runtime.

## Offline test fixtures

`buildPaymentFixture(input)` in `@givelotus/compiler/fixtures` accepts explicit source, 32-byte x-only owner, deterministic public test secret, ChainID, outpoint, sequence, lock, resolved coin, output list, profile and signing mode `0` (FULL). Its amounts and lock use `bigint`; the JSON CLI accepts canonical decimal strings. The test secret is an input to the offline builder and is **never included in exported fixtures**. The fixture has schema `lotus/payment-fixture/1`, a signature-valid baseline with complete transaction bytes, and three named mutations: changed output value, changed ChainID and changed owner. Each mutation retains the original signature and records `expectedStage: signature` and the rejection reason. These are stage expectations, not full consensus-valid/invalid claims.

```sh
npm run build
node examples/generate-fixtures.mjs
node dist/fixture-cli.js input.json output.json
```

The CLI input uses schema `lotus/payment-fixture-input/1`. It has the same fields as `PaymentFixtureInput`, except `coin.value` and output values are `valueAtoms` decimal strings and `lock` is a decimal string. Each output has `flags: 0`, `branches: [lowercase-h32]`, and `paths: [[0]]` for this slice. `profile` must be `payment-fixture-p01-v1`, `signingMode` must be `0`, and the first output must be positive so a changed-value mutation is possible. The builder rejects a test secret whose public key differs from `owner`. Its JSON output can be consumed by daemon fixture generators or native tests without importing the TypeScript compiler into consensus code.

The checked-in key-3 one-output fixture reproduces the independent hand vector. The key-4 two-output fixture varies the script/policy, input outpoint, amounts and output count. Generated TypeScript and Python wrappers are executed in tests and produce the same signed witness bytes. This legacy Python test supplies a wire adapter through the generated runtime protocol. Schema-2 tests execute the maintained Python call and transaction runtimes.

To check those newly generated bytes against the separate native signing candidate:

```sh
cmake -S test/native-check -B /tmp/lotus-compiler-native -GNinja \
  -DLOTUS_V2_CPP=/path/to/native-candidate/src/lotus_v2 \
  -DLOTUS_SECP_LIBRARY=/path/to/libsecp256k1.a
cmake --build /tmp/lotus-compiler-native
node test/run-native-fixtures.mjs /tmp/lotus-compiler-native/compiler_fixture_native_check
```

This checker runs native framing, identities, signing message and BIP340 verification for both baseline transactions and all six changed-context/signature mutations. It does not run VM execution. The gallery uses the transaction runtime for mint, transfer, state and delayed-recovery examples.

The separate token checker runs the native P03/P05 VM. Set `LOTUS_V2_CPP` to the daemon source directory `daemon/lotusd/src/lotus_v2`:

```sh
cmake -S test/native-token-check -B /tmp/lotus-native-token-vm \
  -DLOTUS_V2_CPP=/path/to/native-source/src/lotus_v2 \
  -DLOTUS_SECP_LIBRARY=/path/to/libsecp256k1.a
cmake --build /tmp/lotus-native-token-vm
node test/run-native-token-fixtures.mjs /tmp/lotus-native-token-vm/compiler_token_native_check
```

This target requires OpenSSL Crypto. It verifies the signed Payment and all ten
mint/transfer/merge witness invocations under an illustrative cost profile.
Negative probes reach the VM for an unauthorized issuer, re-signed transfer and
merge outputs removing the mandatory rules or wallet path, and a mint input's
nonexistent coin. The regtest test covers transaction admission and mining.

The artifact schema is `lotus/payment-artifact/1`; its target is `P01-P02-P03-candidate-2026-10-14`. JSON hashes and bytecode are lowercase hex; user-facing native amounts must be decimal atom strings and parsed to checked `bigint`. The runtime accepts no implicit network and rejects an artifact whose policy root does not match its script. Generated clients must pin this schema and supply a separately reviewed signer; they must not assume that a valid signature alone makes a transaction valid.

Schema-1 source mapping retains UTF-16 offsets (JavaScript string offsets); schema 2 uses UTF-8 byte offsets.

## Promise scheduler and executable optimizer demo

Run the [compiler pipeline demo](examples/compiler-pipeline/README.md) to see a
forward-reference dependency diamond, a shared compilation job, before/after
bytecode, and independent VM execution of valid and malformed inputs.

`compileContractAsync(source, options, onEvent?)` parses once and registers the
retained declarations. Promise jobs compile method leaves and contract roots after
awaiting their dependencies. Pure helpers are expanded within method jobs. Shared
jobs are memoized per compilation; unused declarations are not compiled. The
scheduler checks cycles before starting jobs and reports their declaration spans.
It bounds jobs, dependency edges, depth, and helper dependency discovery. These are
single-threaded dependency jobs, not CPU worker threads.

`compileContractWithTrace(source, options)` returns `{ artifact, trace }`; events
include `start`, `await`, `resolve`, and `reject`. The generic CLI now uses the
scheduler and accepts a final `--trace` flag to write `scheduler-trace.json` next
to the artifact and generated clients. The synchronous `compileContract` API
remains available and produces the same artifacts for accepted inputs.

## Bounded template and method frontend (artifact schema 2)

`compileContract(source, { contract, bindings })` in `@givelotus/compiler/generic` compiles one selected `contract` or `token` tree from a source that may contain multiple trees and free pure helpers. Every constructor value for every referenced tree must be supplied explicitly. It emits `lotus/contract-artifact/2` with ordered method arguments, each method's script, leaf, bottom-up membership proof, source map and static size/stack report. A contract root is a spending branch; a token root is its token ID. The `kind` and per-method `invocation` fields identify these different uses. Token methods require a first `Amount` parameter in source; that parameter is omitted from `method.args` because the node pushes the positive mint delta above witness arguments. The policy is one P02 branch root with path `[[0]]`. The deterministic method tree sorts distinct method leaves as unsigned little-endian hashes, splits at the greatest power of two below the leaf count, and uses P02's sorted-child node hash. Method names select an ABI entry; consensus sees the revealed script and proof, with no numeric method index.

Compilation optimizes `CHECKSIG; VERIFY` into `CHECKSIGVERIFY`, `EQUAL; VERIFY` into `EQUALVERIFY`, and `ZERO; PICK` into `DUP` using a bounded fixed-point pass. It recursively reduces adjacent known literal expressions for checked int128 arithmetic, canonical Boolean operations, equality and hashing. A known true verification can disappear; false verification, overflow and malformed values retain their failing operations. Constructor bindings and cross-contract hashes are opaque to equality folding so policy roots still commit to them. The symbolic stack pass tracks argument identities and canonical Boolean facts established by `IF` and successful `VERIFY`. It recursively analyzes both branch arms, merges compatible identities, and removes redundant pure stack reads and proven checks. Loop bodies are analyzed with fresh incoming identities and no inherited facts; loop exit also discards identities, so mutable locals cannot be mistaken for invariants. The combined literal, peephole and symbolic passes repeat to a bounded fixed point. This is a conservative supported subset, without general expression common-subexpression elimination, arithmetic theorem proving, or loop unrolling. For a straight-line method with exactly one argument and one depth-zero use, it also consumes that argument directly and removes its copy and final drop; loops and all non-allowlisted operations disable that rewrite. For example, `require(checksig(sig, owner))` lowers to `PUSH_32 owner; CHECKSIGVERIFY; ONE` (35 bytes, three opcodes). `optimize: false` emits the original lowering for differential testing. `staticResources` and byte offsets describe the final script; a fused source-map entry records original instructions in `optimizedFrom`. Fewer bytes and opcodes lower cost only under a profile that prices those instructions accordingly. Because the script changes, so do its method leaf, contract root, signature digest and signed transaction fixture. Regenerate any schema 2 fixture from the compiler when switching modes; schema 1 Payment fixtures remain separate.

```text
function digest(x: Bytes32): Bytes32 { return sha256(x); }
contract Vault<owner: PublicKey, target: Bytes32> {
    function spend(sig: Signature) { require(checksig(sig, owner)); }
    function reveal(data: Bytes32) { require(digest(data) == target); }
}
```

Supported constructor and method types are `PublicKey` (validated BIP340 x-only point), `Signature`, `Bytes32`, `Bytes(N)` (up to N bytes, N in 1..8192), signed 128-bit `Int` and `Amount`, exact 32-byte `TokenId`, `Bool`, and distinct `MethodLeafHash` / `ContractRootHash` values. Constructor byte values are lowercase hex, numeric values canonical decimal strings or `bigint`, and Bool values booleans. Methods take ordered wire arguments. Expressions include `checksig`, `checkmultisig(bitfield, sig_1, .., sig_m, pk_1, .., pk_n)` (m of n keys in one `CHECKMULTISIG`, with m and n taken from the argument types), `sha256`, `hash256`, `blake3`, equality, limited checked integer arithmetic/comparison, Boolean operators and unary `!`/`-`. The full signed Int range, including `-2^127`, is accepted; values outside it reject. Statements include `require`, bounded `if`, local numeric assignments, and `for input in tx.inputs` / `for output in tx.outputs` with at most two nested loops. Introspection supports input spend flags and resolved coin fields, output token/value fields, `this.root`, and `output.requires_branch(root)`. `check_lock` and `check_sequence` check the absolute and relative locks (see below). Mint methods cannot read `this.coin`; input coin reads in a mint loop must be guarded by `input.is_spend` because mint inputs resolve no coin. A method finishes with exactly one true value after its requirements pass. Free helpers inline at calls with scoped parameters and source origin spans; the VM never sees a call. A helper body is either `return expr;` or statements: `let name: Type = expr;`, `require(expr);`, `if (expr) { ... } else { ... }`, and a final `return expr;`. `let` evaluates once. A parameter is still substituted at each use. `for` inside a helper is rejected, because inlining it could nest past the two-loop consensus cap and there is no second loop implementation. Arbitrary opcodes and external effects remain unsupported.

Boolean `&&` and `||` short-circuit through P03 conditionals. This lets `input.is_spend && input.coin.token_id == old_token` avoid reading a coin for a mint input. A top-level `require` of `&&`, including nested `&&`, is split into one `require` per conjunct so each check sits next to `VERIFY` and can fuse; both forms abort on the first false value. `||` is not split. A helper call substitutes its argument expression at each parameter use (call-by-name), so a helper that uses `x` twice evaluates `x` twice in the emitted script. This can repeat `checksig` or hash work. A `let` avoids that repeat. The compiler reports script size, opcode count and a conservative maximum signature-check count after expansion, multiplying loop bodies by their maximum transaction count. It bounds emitted helper expansions and type-inference visits. A direct method expression avoids repeated evaluation of an expensive value.

### Artifact provenance and authentication

Every schema 2 artifact records `compiler` (package name, version, edition and optimizer version) and `source`: the source text, file name and constructor values for a single-file build, or for a package build the linked program after import resolution together with the constructor values of every tree. The chain commits to the scripts only. Before planning a call, the runtimes check the artifact's structure and recompute every method's leaf, proof and the policy root from `scriptHex`; a changed script gives another root, which the coin does not have. They do not need `source` and take files from any compiler version. Names, displayed bindings, notices and wallet checks are the word of whoever supplies the file, and so is its source.

`verifyArtifactSource(artifact)` is for developers and CI. It recompiles `source` with the same options and rejects the artifact unless every top-level field matches (`artifact does not match its source: <field>`): the scripts, the argument order of every method, the constructor bindings, the static resources and the policy root. Only the compiler version may differ; if something else differs too, the error names both versions. Package artifacts are recompiled from the embedded linked program, so the check does not reread the package files or the lock. Each entry in `links` must name a root and method leaves that the embedded program computes; its `packageDigest` and the `build` graph are build metadata and are not recomputed.

### Time locks: `check_lock` and `check_sequence`

`check_lock(kind, bound)` requires the transaction's absolute lock (P01) to have
`lock_kind == kind` and `lock_value >= bound`. Kind `1` is a block height: the
transaction is valid in a block whose height is at least `bound`, so a lock of
`N` first confirms in block `N`, built on tip `N - 1`. Kind `2` is a median time
past: the parent block's MTP must be at least `bound` seconds. The transaction
must set the matching lock itself; the script only checks it.

`check_sequence(kind, bound)` requires the spending input's relative lock (its
`sequence`, P01) to be enabled with that kind and a delay of at least `bound`:
kind `1` counts blocks since the coin confirmed, kind `2` counts 512-second
units. A mint has no consuming input, so `check_sequence` is rejected in a
`token` method; `check_lock` is allowed there.

Both return `true` when the check passes and abort the method otherwise, so they
are written as `require(check_lock(1, refundHeight));`. A lock that can never be
met would strand every coin on that path, so the compiler rejects, at compile
time:

- a kind that is not a compile-time constant (a literal, a bound constructor
  value or a helper argument built from them) with `E0415`;
- any kind other than `1` or `2` with `E0416`;
- a constant bound that cannot be met with `E0417`: a negative bound, a
  `check_lock` bound above the 56-bit `lock_value`, a height above the u32 block
  height range, or a `check_sequence` bound outside `0..65535`;
- `check_sequence` in a mint with `E0418`.

A bound that is not constant, for example one computed from a witness argument,
is checked by the VM when the method runs.

```text
contract Htlc<recipient: PublicKey, sender: PublicKey, digest: Bytes32, refundHeight: Int> {
    function claim(signature: Signature, preimage: Bytes32) {
        require(sha256(preimage) == digest);
        require(checksig(signature, recipient));
    }
    function refund(signature: Signature) {
        require(check_lock(1, refundHeight));   // the refund sets lock = (refundHeight << 8) | 1
        require(checksig(signature, sender));
    }
}
```

### Comparing roots and binding payouts

Equality compares values of the same type. A plain `Bytes32`, such as a branch read
`input.coin.branch(0)` or a constructor value, also compares directly with a
`ContractRootHash`, `MethodLeafHash` or `TokenId`, so `input.coin.branch(0) == this.root`
needs no hashing. The distinct hash kinds still do not compare with each other.
`requires_branch`, `exclusive_branch` and `continues_branch` accept a `ContractRootHash`
or a `Bytes32` root.

Every input under a policy runs the method against its own coin. A covenant that checks
one payout against `this.coin.value` alone therefore also passes when two such coins are
spent together into that one payout, and the second coin's value becomes fee. Bind the
payout to the inputs: count the spend inputs whose coin `requires_branch(this.root)` and
require exactly one (the gallery `Vault` and `Counter` do this), or compare the payout
with their summed value.

`lintContract(source, options)` compiles the source and returns advisory warnings
without changing the artifact. The CLI prints them to stderr.

- `W0701` reports a method that compares an output value with `this.coin.value`
  while no input loop refers to `this.root`. A loop that counts the inputs of
  `this.coin.token_id` is accepted instead when the compared output is selected by
  `output.token_id == this.coin.token_id`.
- `W0702` reports an entry the compiler can prove succeeds for well-formed
  arguments, allowing anyone to spend under it or mint its token.
- `W0703` names each signature argument the method never reads.

`leaf_hash(Other.method)` yields a `MethodLeafHash` of a fully bound compiled method. `contract_root(Other)` yields a `ContractRootHash` of a fully bound contract. Their types are distinct from plain `Bytes32`, except that equality accepts a `Bytes32` operand (above). A self or mutual dependency through these builtins is rejected, as are recursive helpers. Source spans in schema 2 are **UTF-8 byte offsets**; schema 1 Payment artifacts retain their historical UTF-16 code-unit offsets. Schema 2 limits source to 65536 UTF-8 bytes, methods to 16, scripts to 8192 bytes, opcodes to 4096, helper expansions to 256, inference visits to 8192, and expression/control nesting to 64/16. Normal compilation emits only assigned P03 opcodes and rejects unsupported syntax, including an `OP_SUCCESS_N` spelling. Source names use a portable TypeScript/Python namespace; reserved names and case-folded method collisions reject before binding generation.

The v2 CLI reads source plus an options JSON object, then writes `artifact.json` and generated TypeScript and Python call wrappers:

```sh
node dist/generic-cli.js vault.lotus options.json /tmp/vault-artifact
```

For the example, `options.json` is `{"contract":"Vault","bindings":{"Vault":{"owner":"<32-byte lowercase hex>","target":"<32-byte lowercase hex>"}}}`. The schema is [artifact-v2.schema.json](artifact-v2.schema.json). Schema 1 artifacts are not reinterpreted as schema 2; its signed fixture remains an independent historical vector. The generated TypeScript and Python wrappers plan through the [transaction planner](TRANSACTION-RUNTIME.md#generated-bindings), so a contract input can be combined with wallet inputs and the fee policy applies; neither signs or contacts a node. Single-file compilation has no RPC, wallet, filesystem import, or signing side effect; the CLI only reads its declared source/options and writes requested artifact files. Package builds (below) read the lock, declared files and, when the graph names a module path, the local cache or `vendor/` tree.

## Local packages and explicit imports (CABI-07)

`compilePackage(dir, { contract, bindings, optimize?, limits? })` in `@givelotus/compiler/packages` builds the root package in `dir` from `lotus.toml`, `lotus.lock` and declared local files. It is build-time only, has no network, registry, clock or environment input, and touches no consensus, VM, runtime or transaction code. `compileContract(source, ...)` is unchanged: it is a wrapper over one in-memory module, rejects `import`, never emits a `build` field, and single-file artifacts and fixtures are byte-identical to the previous compiler. See [examples/packages](examples/packages/README.md) for the diamond fixture. Use `createSpendBundle` and `verifySpendBundleReproducibility` from the same `packages` entry point to capture the inputs needed to reproduce a compiled policy and check its commitments.

```sh
node dist/package-lock-cli.js DIR            # rewrite DIR/lotus.lock from local files only
node dist/package-lock-cli.js DIR --check    # fail if the lock is stale
node dist/generic-cli.js --package DIR options.json OUT_DIR [--trace]
```

**Syntax.** Imports precede declarations. `import ALIAS::path::to::module::{name, other as local};` binds selected functions or contracts under local names; `import ALIAS::path::module as m;` binds a module alias used as `m::name(...)` for helpers and as `m::Contract` / `m::Contract.method` inside `contract_root`, `leaf_hash` and `merkle_root`. `ALIAS` is a dependency alias from the importing package's manifest, or the keyword `package` for a module in the same package. Visibility is `function`/`contract`/`token` (private to its module), `package function`/`package contract`/`package token`, or `export` (other packages, but only from modules listed in `exports`). Helpers already require explicit parameter and result types. Local names, imports and module aliases share one namespace per module; duplicates and builtin names (`checksig`, `sha256`, ...) reject. Single-file builds accept the visibility modifiers without effect. Imported helpers inline exactly like same-file helpers (the test compares a package build with an equivalent flattened source). Library contracts are covered under CABI-08 below.

**Manifest.** `lotus.toml` uses a strict TOML subset parsed by [toml-subset.ts](src/toml-subset.ts) (tables `[package]`, `[dependencies]`, `[sources]`, `[replace]`; bare keys or quoted basic-string keys; plain strings and one-line string arrays; no escapes, numbers, dotted keys or inline tables; duplicates and unknown keys reject). Every accepted file is valid TOML. `[package]` has `name`, exact `version` (`MAJOR.MINOR.PATCH`), `kind` (`contract` or `library`), `source` (source root subdirectory), `modules` (all module files, `a/b` means `SOURCE/a/b.lotus`), optional `exports`, and `entry` for contract packages. A local package name is a short identifier. A git package name is its module path. `[dependencies]` maps a local alias to an exact `name@MAJOR.MINOR.PATCH` or to a module selector (`module@vX.Y.Z` or `module@` + 40 hex digits). `[sources]` in the root manifest maps a short name to a project-relative path. `[replace]` in the root manifest maps a module path to another relative path or git locator. Dependency `[sources]` and `[replace]` tables are ignored.

**Lock.** A path-only graph writes canonical JSON `lotus/package-lock/1`: the root name/version/dependencies and, per dependency, its path locator, resolved package root (project-relative realpath), dependencies, per-file digests (manifest and declared modules) and tree digest. A graph that names a module path, a replace, or a quoted import writes `lotus/package-lock/2` instead. Schema 2 adds the selected commit and git tree when the package came from git, the requesters, and whether a root replace is in effect. A build regenerates the lock text from disk and requires byte equality, so a changed source byte, manifest or dependency set is rejected (`lock-mismatch` names the file) until the lock is rewritten. Compile does not rewrite a schema-1 lock into schema 2.

**Module paths.** There is no registry and no name claim. A package is named by where it lives. For `github.com`, `gitlab.com`, `bitbucket.org` and `codeberg.org`, `host/owner/repo` is the git repository `https://host/owner/repo.git`. Any remaining path is a subdirectory of that repository. A final `/vN` with N ≥ 2 is a major-version suffix, as in Go: `github.com/acme/lotus-std/v2` is still `https://github.com/acme/lotus-std.git`. If `v2/lotus.toml` exists, that directory is the package root; otherwise the repository root is the package root when its manifest major is 2. Tags `v0` and `v1` have no suffix. A `v2+` tag on an unsuffixed path is rejected. `/v2` is a different module from v1, so minimal version selection does not merge them. Any other host is not guessed. The root manifest must name it in `[sources]` as an `https://` or absolute `file://` URL, with an optional `#dir` subdirectory. Vanity-domain HTML discovery and a proxy mirror are not implemented.

The same package can be named by an alias or by a quoted path. Both are requirements, and the compiler parses the selected module once:

```text
std = "github.com/acme/lotus-std@v1.2.0"          # root lotus.toml
import std::amounts::{checkedAdd as safeAdd};
import "github.com/acme/lotus-std@v1.2.0"::amounts::{checkedAdd as alsoAdd};
```

Selectors on compile and fetch are exact tags or full commit ids. Two tags of one module path use minimal version selection (the higher tag required by the root or by a selected version). Requirements of a version that lost that comparison are ignored. Two different commit pins are an error. A tag and a commit are accepted only when the tag resolves to that commit. Branch names and `^` / `~` ranges are rejected until `lotus-package-update`, which rewrites the root manifest to an exact tag or commit and then fetches.

```sh
node dist/package-fetch-cli.js DIR              # clone into DIR/.lotus/deps and write lotus.lock
node dist/package-fetch-cli.js DIR --vendor     # clone into DIR/vendor instead
node dist/package-update-cli.js DIR std@^1.2.0  # pin the highest matching tag, then fetch
node dist/package-update-cli.js DIR std@main    # pin the branch's commit, then fetch
```

Fetch is the only networked package command. It runs git with hooks, templates, smudge filters and prompts disabled, deletes `.git` before the tree is scanned, and does not run repository code. Compile, `lotus-package-lock` and a fetch that is not repeated read only the lock, `.lotus/deps` or `vendor`, and declared files. They verify every locked digest and do not spawn git. Exactly one of the cache and `vendor` may hold a selector. A root `[replace]` wins over the derived URL and is recorded in the lock; replacements are never read from dependencies.

**Digests.** The selected commitment profile supplies the prefix for `tagged(name, payload) = BLAKE3(prefix || name || 0x00 || payload)`. Package digests use CompactSize-prefixed fields. `package/file` hashes the file bytes. `package/tree` hashes the package name, version and sorted path and file digest pairs. `package/declaration` hashes an exported helper's name, parameter names and types, and result type. `package/contract` hashes an exported contract or token's kind and name together with its parameters and method parameters. `package/interface` hashes the package name, module path and exported declaration digests. Helper bodies can change `sourceDigest` without changing `interfaceDigest`. Helper-only modules keep the helper interface formula. `package/lock` hashes the lock bytes. `build-graph` hashes the UTF-8 JSON of the build graph with its `digest` field omitted.

**Resolution rules.** Module identity is `(name@version, normalized module path)`, written `core@1.0.0/amounts`. Absolute paths, `..`, backslashes and non-normalized segments reject; package roots must realpath inside the root project, source roots inside their package, and any symlink inside a source root must resolve to a file inside the package. Source roots are walked with exact on-disk names: undeclared files, declared modules without an exact-case file, and case/Unicode (NFKC + case-fold) collisions reject. Each module identity is parsed once and has one `module:<id>` scheduler job that links it after its imports, so diamond imports are deduplicated (`parses` and the trace prove it). Defaults: 64 packages, 256 modules, import depth 32, 4096 import bindings, 4 MiB total source, 4096 walk entries; `limits` lowers them.

**Diagnostics.** `PackageError` has a `code` (`path-escape`, `symlink-escape`, `path-collision`, `undeclared-file`, `missing-module`, `missing-symbol`, `unknown-alias`, `not-exported`, `visibility`, `duplicate-name`, `import-cycle`, `lock-missing`, `lock-mismatch`, `lock-stale`, `limit`, ...), a project-relative `file` and, for source errors, a UTF-8 byte `span`, formatted `file:start..end: message [code]`. Import cycles list every hop with file and span.

**Artifacts.** Package artifacts stay `lotus/contract-artifact/2` with an optional `build` object (`lotus/build-graph/1`): compiler name/version/profile, target, root package and entry module, lock digest, every package's tree digest and dependency aliases, and every reachable module's file, source digest, interface digest, exported signatures and imports. Source-map spans in package artifacts carry a `module` identity. Paths are project-relative, so identical inputs give byte-identical artifacts in any checkout. The contract root still commits only to bytecode: a comment-only dependency change alters the build graph but not the root; a semantic change alters both. A package build that commits to a compiled contract from another package also carries `links` (see CABI-08). The field is omitted when empty, so the diamond artifact and single-file artifacts carry no `links`.

**Diagnostics while inlining.** Type errors detected while expanding an imported helper name the canonical helper (`lib_a@1.0.0/limits::withinBudget`), point at the offending expression in that helper's file, and note each call site (`in expansion of helper NAME called here`).

## Shared contract libraries (CABI-08)

`examples/packages/linked` is two root contracts, `Payer` and `Receiver`, consuming one locked library, `policy@1.0.0`. The library exports `Escrow` plus the helper `authorized`. A private contract, a private helper and a package-scoped contract in that module are not importable from `pay`. `import policy::escrow::{Escrow, authorized}` and `import policy::escrow as escrow` both resolve. `contract_root`, `leaf_hash` and `merkle_root` are rewritten to the contract's declared name, and the existing compiler bakes that bytecode root or method leaf into the caller. `authorized` is inlined; the Payer script matches an equivalent single-file program. There is no `OP_DEFINE`, `OP_INVOKE` or other VM call. Recursive helpers still reject.

`links`, when present, sits on the schema-2 artifact ahead of `build`. Each entry is a compiled library contract other than the selected contract: name, kind (`contract` or `token`), package id, module id, package tree digest, consensus root, and method name/leaf pairs. Same-package contracts stay out of `links`. Selecting `Escrow` itself records no self-link. Declared names are flat and must be unique across the program, so the artifact `contract` field stays a portable identifier.

A one-byte comment edit in the library, once `lotus.lock` is regenerated, changes that file's source digest, the package tree digest, the lock digest and the build digest. It does not change `Escrow`'s root or the consumer's `policy.root`. Replacing `require(1 == 1)` with `require(2 == 1)` changes the library bytecode, `links[].root` and the consumer root. Updating the source without regenerating the lock fails with `lock-mismatch` and names the file. An exported library token links the same way; `contract_root` of that token is a `TokenId`.

The existing binding generators append one deterministic dump when `links` is non-empty. TypeScript exports `linkedContracts` (`name`, `packageDigest`, `root`, method names). Python assigns `LINKED_CONTRACTS` with the same fields (`package_digest`). Artifacts with no links keep the previous binding text. `lotus-contract-compile --package` writes both files beside `artifact.json`.

`test/linked-libraries.test.mjs` sends the signed `Escrow`, `Payer` and `Receiver` spends to the Python reference VM when `LOTUS_V2_PYTHON` can import `blake3`, `coincurve` and `lotus_v2_reference`. The CABI-08 run did that: a valid signature was accepted, a mutated signature was rejected, and a Payer bound to a different escrow root was rejected. `LOTUS_V2_NATIVE_VM`, pointed at the current `lotus_v2_vm_runner` argv CLI, returned `U` for that CHECKSIG script. That runner has no signing context, so signed native execution was not performed. An unset variable records the same limit and does not fail the compiler tests.

A proxy mirror, vanity-domain discovery, registries, trust policy and published-package compatibility are still unimplemented. Branch names and semver ranges resolve only through `lotus-package-update`.

## Explicit compiler targets

The existing `compileContract` and package APIs emit Lotus V2 policies. Their
output remains unchanged when `target` is omitted or set to `"lotus-v2"`.
They reject other target values. Use `compileTargetContract` from
`@givelotus/compiler/target-compiler` for explicit source target selection:

```ts
import { compileTargetContract } from '@givelotus/compiler/target-compiler';
const artifact = compileTargetContract(
  `contract Hashlock<expected: Bytes32> {
     function main(preimage: Bytes32) {
       require(sha256(preimage) == expected);
     }
   }`,
  { target: 'ecash', contract: 'Hashlock',
    bindings: { Hashlock: { expected: 'ab'.repeat(32) } } },
);
```

The eCash result is `ecash/script-artifact/1`: a direct locking script with an
ordered byte/Boolean argument ABI, source map and static resource bounds. It has
no Lotus policy, branch root, transaction or signing wrapper. Its profile is
pinned to ABC `1fb7db17c176cdea8a2c60d887891589382ee4e3`, using that pin's standard
script verification flags plus the explicit research restriction MINIMALIF.
Compilation does not establish standard relay admission, transaction validity or
current network activation. The native test gate executes the direct script.

Set `target` in the existing CLI options JSON. An eCash invocation writes only
`artifact.json` and `script.hex`; use a fresh output directory. Default Lotus
invocations still produce their existing artifact and TypeScript/Python clients.
Unknown targets reject. eCash package mode and `--trace` reject explicitly.

The initial source slice supports exact `Bytes32`, canonical `Bool`, constructor
bindings of those types, `sha256`, `hash256`, same-type `==`, `require`, and `if`
with `else`. Runtime byte widths and Boolean encodings are checked by the script.
Source `Bytes(n)` means a maximum bound in Lotus, while the initial portable IR
has exact lengths; eCash source compilation rejects `Bytes(n)` rather than narrow
its accepted domain. The lower-level semantic IR API accepts explicit exact byte
lengths and is exported separately as `/semantic-ir` with `/ecash` and `/targets`.

A single-method contract selects that method automatically. For a contract with
multiple methods, `method: 'main'` selects one explicitly; the artifact commits
only that method's script and creates no combined dispatcher. Unselected method
syntax still parses, but its capabilities are not lowered. Constructor types and
bindings for the selected contract remain checked. Lotus method selection stays
at its existing invocation layer; source compilation commits the complete policy.

Selected helper calls, package imports, assignments, other Boolean operators,
Lotus int128/Amount arithmetic, transaction signatures, reflection, enumeration
and token contracts reject in this eCash source slice. Lotus helper/package
inlining continues through the existing compiler. The eCash backend has no
optimizer: omit `optimize` or use `false`; `optimize: true` rejects instead of
applying Lotus rewrites to eCash bytes. No DEFINE/INVOKE lowering is introduced.

Run the source integration tests against the independently built pinned ABC
adapter by setting `LOTUS_ECASH_NATIVE` to its executable, then running
`node --test test/target-integration.test.mjs` after `npm run build`. Without that
variable the native execution test is explicitly skipped. Other tests cover
source/CLI selection, rejection diagnostics and spans, and unchanged Lotus output.

## Browser-safe Contract Client (`@givelotus/compiler/client`)

`@givelotus/compiler/client` (also re-exported from `@givelotus/compiler/browser`) provides
zero-Node, `MessagePort`-safe helpers for Lotus web applications integrating with Vase:

- **Schema-driven state hashing:** `encodeContractStateFields(artifact, state)` and
  `hashContractState(artifact, state, { commitmentProfile? })` derive field order and types
  directly from the artifact's declared inline state schema (and `artifact.types` for
  Edition `2026.4` `String(N)`, `enum`, `struct`, `SmallMap`, and `MerkleMap` types),
  matching `@givelotus/compiler/vm`'s `stateHash(...)` byte-for-byte for both `reset`
  (`Lotus/contractstate`, default) and `historical` profiles while failing closed on
  missing/extra fields, bad hex/widths, negative `Amount`, or non-canonical integers.
- **Typed client & pure intent builder:** `createContractClient(artifact, options?)` and
  `buildContractCallIntent(artifact, method, options?)` expose `client.branchRoot`,
  `client.fund(...)`, `client.call(method, ...)`, and `client.allowance(...)`. They validate
  method arguments (`null` permitted only for wallet-filled `Signature` slots), validate
  P01 relative-locktime `sequence` bits (`(sequence & ~0x40ffff) === 0`), auto-compute
  `coin.stateRoot` and output `stateRoot` / Bech32m `payToAddress` roots, and recursively
  strip reactive `Proxy` wrappers (`sanitizeForMessagePort`) so `MessagePort.postMessage`
  and `structuredClone` never throw `DataCloneError`.
- **Static-CU fee estimation:** `estimateContractCallMaxFee(artifact, method, options?)`
  computes CU-metered fee ceilings via `@givelotus/compiler/fees` (`staticInvocationCu` +
  `feeRequirement`) with configurable `feeRateAtomsPerKCu` and `safetyMarginBps`, used
  automatically by `client.call(...)` and `client.allowance(...)` when `maxFeeAtoms` is
  omitted.
- **Argument encodings (edition `2026.5`):** a method argument that flows straight into an
  operand of `bls_g1_msm`, `bls_pairing_check`, an ML-DSA `checkdatasig` (algorithm 4, 5 or 6)
  or `mul_mod` / `mod_exp` / `mod_inv` carries `encoding` in the artifact
  (`bls12-381-g1` 48 bytes, `bls12-381-g2` 96, `bls12-381-scalar` 32 below r,
  `ml-dsa-44-public-key` 1312, `ml-dsa-65-public-key` 1952, `ml-dsa-87-public-key` 2592,
  `ml-dsa-44-signature` 2420, `ml-dsa-65-signature` 3309, `ml-dsa-87-signature` 4627,
  `lotus-number` at most 1,024 bytes). The client refuses any
  other length, an uncompressed or non-canonical BLS point, a coordinate not below p and a
  scalar not below r (`checkArgEncoding`); whether a point is on the curve and in the
  subgroup is the VM's check, so the client needs no curve library. An ML-DSA signature
  whose message is `sighash(N)` (or `bytes32(sighash(N))`) also carries
  `signs: { sighash: N, key? }`, `key` naming the constructor parameter that holds the
  public key. `null` for such an argument is refused unless the caller lists its encoding in
  `walletSignatureEncodings`, and never accepted without `signs`. Fee estimates price an
  encoded argument at its exact length (a `lotus-number` at 1,024 bytes).
  The signature and key operands of `checksig_with`, `checkmultisig_with` and
  `checkdatamultisig` carry their scheme's encodings: `bip340-signature`,
  `p256-signature`, `ed25519-signature` and `secp256k1-ecdsa-signature` (64 bytes each),
  `bip340-public-key` and `ed25519-public-key` (32), `p256-public-key` and
  `secp256k1-public-key` (33, SEC1 compressed, refused without an `02`/`03` prefix), and the
  ML-DSA encodings above. Arguments typed `Signature` or `PublicKey` keep their own rules
  and carry no encoding. A multisig signature's `signs` names the constructor parameters
  holding the n keys (`keys`, when every key is one), the method argument holding the
  bitfield (`bitfield`) and its place among the m signatures (`index`, from 0).
- **SHRINCS (edition `2026.5`):** the signature and key of `checkdatasig` (or
  `checksig_with` / `checkmultisig_with` / `checkdatamultisig`) with algorithm 7, 8 or 9 carry
  `shrincs-signature` and `shrincs-public-key` (48 bytes). The client checks a signature's
  framing exactly as BIP 363 does before any hashing: indicator `ff` and 5,777 bytes for the
  stateless path, otherwise depth `255 - indicator`, a leaf index of
  `ceil(min(depth, 32) / 8)` bytes below `2^depth`, and `1 + 16 + that width + 2 + 512 +
  16 * depth` bytes in all (548 to 4,615). Fee estimates price the signature at 5,777 bytes,
  the longest it can be. It carries `signs` only when the message is `sighash(N)`, the
  context is the empty literal `""` and the mode is the constant 0, so the wallet may sign on
  either path; a wallet fills it with a BIP 363 signature over the 32-byte signing message
  with an empty context ([Scripts](../../docs/lotus/scripts.md#shrincs-wallets) gives the
  rules for choosing the leaf).
- **What a wallet needs to fill a non-BIP340 signature (not yet in Vase):** read
  `encoding` and `signs` on each `null` argument of the intent's artifact method; hold the
  ML-DSA key whose public key equals the constructor binding `signs.key`; compute the
  signing message of mode `signs.sighash` for the contract input (the same 32 bytes
  `SIGHASH` pushes); sign it with FIPS 204 ML-DSA (pure, empty context) at the level the
  encoding names; place the signature, of exactly the encoding's length, as that argument;
  and price the transaction with the argument at that length. Until a wallet does this, a
  dapp passes the signature itself. The other schemes sign the same 32 bytes: P-256 and
  secp256k1 ECDSA as a low-S `r || s` over the raw digest (no further hashing), Ed25519
  as RFC 8032 over the 32 bytes, BIP340 as Schnorr. For a multisig signature
  (`signs.keys`), the wallet chooses which keys sign, sets bit `i` of the `signs.bitfield`
  argument for each chosen key `keys[i]` (bit `i % 8` of byte `i / 8`) and places the
  signature of the chosen key with the `index`-th lowest bit in the argument with that
  `index`; every co-signer signs the same message.

