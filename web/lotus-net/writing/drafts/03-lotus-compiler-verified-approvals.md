# No More Opaque Approvals: Inside the Lotus Smart-Contract Compiler (Edition 2026.3)

Anyone who has used DeFi has stared at a wallet popup showing raw hex starting with `0xa9059cbb` and little else. You cannot read what those bytes will do to your money; unfortunately, your wallet cannot read them either. You click **Confirm** anyway and hope nobody compromised the website frontend five minutes ago.

Asking regular users to sign opaque calldata has drained billions of dollars across crypto, yet most of the industry shrugs at it like bad weather. Wallets tried to patch the wound by bolting on transaction simulators and third-party typed-data decoders. However, that still leaves a structural hole in the security model. On account-based chains like Ethereum, a simulator runs against shared global state that can change between your preview and the mined block. Worse still, you are trusting an outside decoder to translate raw bytes into English for you.

UTXO chains avoided those shared-state race conditions, then stumbled into the opposite ditch. Even on chains with real smart-contract opcodes and higher-level languages like CashScript on Bitcoin Cash, building a full application is still brittle work. Developers end up gluing together client-side coin selection, transaction builders, and wallet verification by hand. When a covenant language stops at compiling script bytecode, it leaves the hardest half of the job unfinished. We built the **Lotus Compiler** ([`@givelotus/compiler`](https://www.npmjs.com/package/@givelotus/compiler)) because I do not think either failure mode is acceptable. Telling users to "be more careful" while handing them unreadable hex is a cop-out; the problem starts in the compiler, so that is where we fixed it.

## Static Compute Budgets and No Fee Burn on Reverts

Every Lotus contract compiles to a deterministic stack VM with **static compute-unit (`cu`) bounds**. Loops have fixed upper limits, and nesting depth caps out at two. Before a transaction leaves your device, both the compiler and the node compute its exact worst-case execution cost in one pass over the syntax tree. That rules out unbounded loops and arbitrary cross-contract recursion on purpose. In my view, that is the right trade-off: financial covenants ought to be predictable, inspectable agreements rather than general-purpose computers.

Because Lotus is UTXO-based and statically bounded, there is no runtime "out of gas" revert that gets mined into a block and burns your fee. If a spend violates a covenant rule, or if another transaction spends the same coin first, nodes reject it before inclusion so you never lose fees on a failed attempt. Every contract also compiles into a MAST covenant (a multi-branch tree of spending paths using schema `lotus/contract-artifact/2`). Only the branch you execute touches the blockchain, so unused recovery paths and emergency exits stay private and cost zero bytes on-chain.

## Design by Contract: On-Chain Rules and Wallet Rules

> Opaque transaction approvals are what happen when smart-contract compilers stop one layer short of the wallet.

In **Edition `2026.3`**, we brought D-style **Design by Contract** straight into the Lotus language, splitting contract guarantees into consensus checks and wallet checks. Consensus checks (`invariant`, `in`, and `out`) are preconditions, postconditions, and contract-wide rules compiled into on-chain bytecode so nodes enforce them on every spend. Wallet checks (`wallet invariant`, `wallet in`, and `wallet out`) cost zero bytes of block space. Instead, the compiler puts them into a deterministic `artifact.semantics` section (`lotus/contract-semantics/1`) with compiled VM bytecode and a structured intermediate representation. Take this time-locked custody vault, which separates both layers in source:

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

Nodes enforce that the first output preserves the vault's exact value and covenant root. Before you sign, Vase runs that `wallet out` block locally to confirm the transaction produces only one output so no stray value leaks out.

What if a hacked frontend hands Vase a bogus artifact whose `wallet` checks always pass? We do not ask you to trust the site. First, Vase calculates your balance changes straight from the raw UTXO inputs and outputs, with zero reliance on the website UI or any third-party decoder. Before your key touches anything, your wallet shows you every XPI and native token leaving your balance alongside every coin returning to you, plus the maximum network fee. Second, `prepareContractCall()` verifies the artifact's Merkle proof and MAST root against the actual on-chain coin being spent. If a malicious site swaps the contract bytecode, that root check fails hard. Pair that with optional BIP-340 Schnorr attestations from the author or an auditor (`lotus/contract-attestation/1`), and Vase can verify who signed the `wallet` checks too. Whenever a site lies about the spend or the contract, your wallet catches it before you sign.

## Machine-Readable Provenance

Production contracts get upgraded, and auditors, wallets, and automated tools need to know *why* a contract changed and what assumptions it rests on. Edition `2026.3` compiles structured `///` comments straight into the artifact alongside optional BIP-340 signatures. A contract declares its identity (`@entity`) and prior version (`@supersedes`), along with its purpose (`@intent`) and external dependencies (`@assumption`). Automated diff tools can trace a contract's lineage across releases and flag the exact moment a guarantee or assumption shifts, even when the raw source diff looks harmless.

## Try It in the Browser

You do not need a local toolchain to test this. The browser-safe bundle (`@givelotus/compiler/browser`) runs live inside the **[Lotus Contract Playground](https://lotus.net/developers/playground/)**. Open a tab, tweak a contract, and compile it to inspect the MAST branch roots, static compute budgets, and Design-by-Contract semantics directly.

No compiler can prevent every bug a human developer writes, and careful audits still matter. However, we *can* stop asking people to approve unreadable hex and hope for the best. If you build smart contracts or wallets and want approvals your users can verify on their own, install [`@givelotus/compiler`](https://www.npmjs.com/package/@givelotus/compiler) (`v0.3.0`) or read the [Lotus Language Specification](https://lotus.net/developers/specs/lotus-language/). I would love to see more wallet and contract teams pushing toward verifiable approvals with us.
