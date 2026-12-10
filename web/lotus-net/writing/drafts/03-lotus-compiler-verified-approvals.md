# No More Opaque Approvals: Inside the Lotus Smart-Contract Compiler (Edition 2026.3)

You click "Swap" on a DeFi site. Your wallet pops up and asks you to sign `0xa9059cbb0000000000000000...`.

You have no idea what those bytes do. Your wallet has no idea either. You click **Confirm** anyway and hope the website wasn't compromised five minutes ago.

Signing opaque calldata has drained billions of dollars from ordinary people, and the industry treats it like weather.

Meanwhile, traditional UTXO chains like Bitcoin Cash avoided some of the EVM's worst traps, then fell into the opposite ditch. Even with real smart-contract opcodes on-chain, building an actual application is miserable. Developers end up hand-rolling raw UTXO selection, manual sighash preimages, and brittle client-side transaction builders from scratch. Powerful opcodes that nobody can safely wire into an app might as well not exist.

We built the **Lotus Compiler** ([`@givelotus/compiler`](https://www.npmjs.com/package/@givelotus/compiler)) because both failure modes are unacceptable. Smart contracts should be clean to write and verifiable by your wallet before you ever approve a spend.

## Static Compute Budgets, Zero Out-of-Gas Reverts

Every Lotus contract compiles to a deterministic stack VM with **static compute-unit (`cu`) bounds**. Loops are bounded. Nesting depth is capped at two.

Before a transaction ever leaves your device, the compiler and the node compute its exact upper-bound execution cost in a single pass over the syntax tree. There is no runtime "out of gas" revert that burns your fee and leaves you empty-handed.

Every contract compiles into a multi-branch MAST covenant (`lotus/contract-artifact/2`). Only the branch you actually execute ever touches the blockchain. Unused recovery paths and emergency branches stay private and cost zero bytes.

## Design by Contract: On-Chain Rules and Wallet Rules

In **Edition `2026.3`**, we brought D-style **Design by Contract** straight into the Lotus language. We split guarantees into two explicit layers:

- **Consensus checks (`invariant`, `in`, `out`):** Preconditions, postconditions, and contract-wide invariants compiled directly into on-chain VM bytecode. Nodes enforce them on every spend.
- **Wallet checks (`wallet invariant`, `wallet in`, `wallet out`):** Guarantees that do not waste a single byte of block space. The compiler emits them into a deterministic `artifact.semantics` section (`lotus/contract-semantics/1`) with compiled VM bytecode and structured IR.

This is not cosmetic. When a site asks Vase to interact with a contract, Vase runs `prepareContractCall()` and executes every `wallet` check locally before showing you a button.

You do not trust the website's UI. Your wallet independently proves four things before your key touches anything:

- The exact XPI and native tokens leaving your wallet.
- The exact outputs and tokens coming back to you.
- The exact maximum network fee.
- Every declared contract guarantee passing locally.

If the website lies, the wallet catches it.

## Machine-Readable Provenance

Real financial code gets upgraded. Auditors, wallets, and automated tools need to know *why* a contract changed and what assumptions it rests on.

Edition `2026.3` compiles structured `///` provenance annotations (`@entity`, `@supersedes`, `@intent`, `@assumption`) directly into the artifact alongside optional BIP-340 attestations (`lotus/contract-attestation/1`). Diff tools can trace a contract's lineage across versions and flag the exact moment a guarantee or environmental assumption shifts, even when the source diff looks harmless.

## Verify It Yourself in Ten Seconds

You do not need to install a compiler to check this. The browser-safe bundle (`@givelotus/compiler/browser`) runs live inside the **[Lotus Contract Playground](https://lotus.net/developers/playground/)**. Edit a contract, hit compile, and inspect the MAST branch roots, static compute budgets, and Design-by-Contract semantics right in your tab.

Approving opaque hex blobs is not an unavoidable law of crypto. It is a design failure. We fixed it at the compiler.

*Install `@givelotus/compiler` (`v0.3.0`) from npm or read the [Lotus Language Specification](https://lotus.net/developers/specs/lotus-language/).*
