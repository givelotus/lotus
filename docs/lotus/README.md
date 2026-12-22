# Lotus specification

This is the specification of Lotus, the rules the Lotus node enforces. Each rule is stated once, on the page for its topic. Mainnet starts at 2026-12-21T20:50:00Z.

## What Lotus is

- A proof-of-work chain of 134-byte headers, hashed with tagged BLAKE3, with difficulty set by ASERT.
- Coins in a prefix-compressed coin tree whose root, with a monetary record and a header history tree, every header commits.
- Coins with up to 4 branches and 6 spending paths, native tokens identified by their mint scripts, and a VM whose cost is fixed before it runs.
- Issuance of a bootstrap reserve plus a tail that follows proof-of-work, with half of every block's fees burned.
- Snowstorm™, which reconciles mempools between blocks, and Avalanche staking, which finalizes blocks and directs part of each coinbase.

## How to read it

The Protocol pages state the rules the node enforces; the pages under Building on Lotus specify the formats and interfaces that wallets, tools and services share. Pages and their sections are numbered. [Conformance tests](conformance.md) lists the shared test vectors, and [Exploratory QA loop scenario catalog](qa-loop-scenarios.md) lists the responsive end-to-end scenarios verified across Vase, Citizens, and Explorer.

## Validity

- Block validity is defined by deterministic parsing, contextual checks, script evaluation, accounting and the state transition.
- Caches, batch signatures, threads, databases, indexing, mempool policy and transport MUST preserve this result.
- Consensus limits do not depend on machine speed, cache warmth or local configuration.

## Rule changes

After mainnet, a change to the rules ships in a node released six months before the change takes effect. An opcode assignment may only narrow validity ([extension points](scripts.md#extension-points)).

## Terms

MUST, MUST NOT, SHOULD and MAY are used as in RFC 2119. Byte strings are written in hex in the order they are serialized.
