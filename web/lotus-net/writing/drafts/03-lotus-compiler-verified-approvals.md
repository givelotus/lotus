# No More Opaque Approvals: Inside the Lotus Smart-Contract Compiler (Edition 2026.3)

Hit Swap on almost any DeFi app and the wallet popup hands you raw hex starting with `0xa9059cbb`, expecting you to click Confirm.

You cannot read what those bytes do. Neither can your wallet. You click **Confirm** anyway and hope the frontend was not compromised five minutes ago.

Signing opaque calldata has drained billions of dollars from ordinary people, and the industry treats it like weather. Wallets bolted on transaction simulators and typed-data decoders to patch the wound. That still leaves a structural hole. On account-based chains like Ethereum, simulation runs against shared global state that can shift between the preview and the mined block. Worse, you are still relying on a third-party decoder to translate raw bytes into English.

UTXO chains avoided shared-state races, then fell into the opposite ditch. Even on chains with real smart-contract opcodes and higher-level languages like CashScript on Bitcoin Cash, building a full application is still brittle. Developers glue together client-side coin selection, transaction builders, and wallet verification by hand. A covenant language that stops at the script compiler leaves the hardest half of the job unbuilt.

We built the **Lotus Compiler** ([`@givelotus/compiler`](https://www.npmjs.com/package/@givelotus/compiler)) because neither failure mode is acceptable. Approving opaque hex is not a user-education problem. It is a compiler failure.

## Static Compute Budgets, No Fee Burn on Reverts

Every Lotus contract compiles to a deterministic stack VM with **static compute-unit (`cu`) bounds**. Loops are bounded. Nesting depth is capped at two.

Before a transaction leaves your device, the compiler and the node compute its exact worst-case execution cost in one pass over the syntax tree. That rules out unbounded loops and arbitrary cross-contract recursion. Good. Financial covenants should not be general-purpose computers.

Because Lotus is UTXO-based and statically bounded, there is no runtime "out of gas" revert that gets mined into a block and burns your fee. If a spend violates a covenant rule, or another transaction spends the same coin first, nodes reject it before inclusion. You do not burn a fee on a failed attempt.

Every contract compiles into a MAST covenant (a multi-branch tree of spending paths, schema `lotus/contract-artifact/2`). Only the branch you execute ever touches the blockchain. Unused recovery paths and emergency exits stay private and cost zero bytes on-chain.

## Design by Contract: On-Chain Rules and Wallet Rules

In **Edition `2026.3`**, we brought D-style **Design by Contract** straight into the Lotus language, splitting guarantees into consensus checks and wallet checks.

Consensus checks (`invariant`, `in`, `out`) are preconditions, postconditions, and contract-wide rules compiled into on-chain bytecode. Nodes enforce them on every spend. Wallet checks (`wallet invariant`, `wallet in`, `wallet out`) cost zero bytes of block space. The compiler emits them into a deterministic `artifact.semantics` section (`lotus/contract-semantics/1`) with compiled VM bytecode and structured intermediate representation.

This time-locked custody vault separates the two layers directly in source:

```lotus
function preserve(signature: Signature)
    out {
        require(tx.outputs[0].value == this.coin.value);
        require(tx.outputs[0].continues_branch(this.root));
    }
    wallet out {
        count = 0;
        for output in tx.outputs { count += 1; }
        require(count == 1);
    }
{
    require(checksig(signature, owner));
}
```

Nodes enforce that the first output preserves the vault's exact value and covenant root. Before you ever sign, Vase runs the `wallet out` block locally to verify that the transaction emits one output so no stray value leaks.

If a hacked frontend tries to hand Vase a bogus artifact whose `wallet` checks always pass, two independent checks catch it before your key signs anything.

First, Vase computes your balance changes straight from the raw UTXO inputs and outputs. It never relies on the website's UI or a third-party decoder. Before your key touches anything, your wallet independently shows every XPI and native token leaving your wallet, every output and token coming back to you, and the maximum network fee.

Second, `prepareContractCall()` checks the artifact's Merkle proof and MAST root against the actual on-chain coin being spent. If a site swaps the contract bytecode, the root check fails hard. Pair that with optional BIP-340 Schnorr attestations from the author or an auditor (`lotus/contract-attestation/1`), and Vase can verify who signed the `wallet` checks too. When the website lies about the spend or the contract, the wallet catches it before you sign.

## Machine-Readable Provenance

Financial contracts get upgraded. Auditors, wallets, and automated tools need to know *why* a contract changed and what assumptions it rests on.

Edition `2026.3` compiles structured `///` comments directly into the artifact alongside optional BIP-340 signatures. A contract declares its identity (`@entity`), prior version (`@supersedes`), purpose (`@intent`), and external dependencies (`@assumption`). Automated diff tools can trace a contract's lineage across releases and flag the exact moment a guarantee or assumption shifts, even when the source diff looks harmless.

## Check It in the Browser

You do not need to install a toolchain to test any of this. The browser-safe bundle (`@givelotus/compiler/browser`) runs live inside the **[Lotus Contract Playground](https://lotus.net/developers/playground/)**. Edit a contract, hit compile, and inspect the MAST branch roots, static compute budgets, and Design-by-Contract semantics in your tab.

Opaque transaction approvals are not an unavoidable tax on self-custody. They are what happens when compilers stop one layer short of the wallet.

*Install `@givelotus/compiler` (`v0.3.0`) from npm or read the [Lotus Language Specification](https://lotus.net/developers/specs/lotus-language/).*
