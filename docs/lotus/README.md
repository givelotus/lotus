# Lotus specification

This is the specification of Lotus, the rules the Lotus node enforces. Each rule is stated once, on the page for its topic. Mainnet starts at 2026-12-21T20:50:00Z.

## What Lotus is

- A proof-of-work chain of 134-byte headers, hashed with tagged BLAKE3, with difficulty set by ASERT.
- Coins in a prefix-compressed coin tree whose root, with a monetary record and a header history tree, every header commits.
- Coins with up to 4 branches and 6 spending paths, native tokens identified by their mint scripts, and a VM whose cost is fixed before it runs.
- Issuance of a bootstrap reserve plus a tail that follows proof-of-work, with half of every block's fees burned.
- Snowstorm, which reconciles mempools between blocks, and Avalanche staking, which finalizes blocks and directs part of each coinbase.

## Pages

| Page | What it specifies |
| --- | --- |
| [Serialization formats](serialization.md) | The byte layout of every structure: transactions, coins, headers, blocks, state, addresses, hash labels and P2P messages |
| [Transactions](transactions.md) | Versions, inputs, outputs, coinbase, locks, limits and value accounting |
| [Scripts and opcodes](scripts.md) | The VM, every opcode, signature checks, branch trees and deferred checks |
| [Costs and fees](costs-and-fees.md) | Cost units, the cost schedule, the fee burn, the fee floor and the relay fee |
| [Blocks, headers and proof of work](blocks.md) | Block rules, the block size limit, headers, proof of work, difficulty, timestamps and finality |
| [Monetary rules](monetary.md) | Issuance, the coinbase claim, the amount limit, dust, coin expiry and coinbase payouts |
| [State and commitments](state.md) | The coin tree, coin proofs, the state root and the header history tree |
| [Addresses](addresses.md) | Address types, encoding and checksum |
| [Tokens](tokens.md) | Token identity, minting and conservation |
| [Snowstorm](snowstorm.md) and its [reconciliation core](snowstorm-core.md) | Mempool reconciliation before blocks |
| [Networking and sync](networking.md) | Transports, messages, relay and snapshot sync |
| [Network parameters](network-parameters.md) | Values for mainnet, testnet and regtest |
| [Not in Lotus at launch](not-in-lotus-at-launch.md) | Features described elsewhere that the node does not have |

Pages for builders: [Lotus language](lotus-language.md), [script ABI](script-abi.md), [partially signed transactions](psbt.md), [message signing](message-signing.md), [mining](mining-pool.md), [explorer API](explorer-api.md), [Browser Connect](browser-connect.md), [wallet payment links](wallet-deep-links.md), [recovery codes](recovery-codes.md) and [open handle discovery](open-handle-discovery.md). [Conformance cases](conformance.md) lists the shared test vectors.

## Validity

- Block validity is defined by deterministic parsing, contextual checks, script evaluation, accounting and the state transition.
- Caches, batch signatures, threads, databases, indexing, mempool policy and transport MUST preserve this result.
- Consensus limits do not depend on machine speed, cache warmth or local configuration.

## Rule changes

After mainnet, a change to the rules ships in a node released six months before the change takes effect. An opcode assignment may only narrow validity ([extension points](scripts.md#extension-points)).

## Terms

MUST, MUST NOT, SHOULD and MAY are used as in RFC 2119. Byte strings are written in hex in the order they are serialized.

## Design history

The [decision record](decisions.md), the dated [decision history](decisions/history.md) and the [design rationale](rationale.md) explain how these rules were chosen. They are not part of the specification.

## References

1. **[Nakamoto 2008]** Satoshi Nakamoto, *"Bitcoin: A Peer-to-Peer Electronic Cash System"*, October 2008 (`https://bitcoin.org/bitcoin.pdf`).
2. **[Chancellor 2026]** Shammah Chancellor, *"Adaptive PoW Monetary Policy Without Oracles: A Constructive Mechanism for Pseudo-Stability via Work-Coupled Tail Emission and Burn"*, Lotus Network Technical Paper, 2026.
3. **[Oak 2026]** Professor Oak, *"Snowball to Snowstorm: Rateless Set Reconciliation and Probabilistic Mempool Preconsensus for Proof-of-Work Blockchains"*, October 2026.
4. **[O'Connor, Aumasson, Neves, & Wilcox-O'Hearn 2020]** Jack O'Connor, Jean-Philippe Aumasson, Samuel Neves, and Zooko Wilcox-O'Hearn, *"BLAKE3: One Function, Fast Everywhere"*, January 2020 (`https://github.com/BLAKE3-team/BLAKE3-specs`).
5. **[Vermorel, Séchet, Chancellor, & van der Wansem 2018]** Joannes Vermorel, Amaury Séchet, Shammah Chancellor, and Tomas van der Wansem, *"Canonical Transaction Ordering for Bitcoin"*, June 12, 2018.
6. **[Vermorel, Séchet, Chancellor, & Cox 2018]** Joannes Vermorel, Amaury Séchet, Shammah Chancellor, and Jason Cox, *"Merklix Tree for Bitcoin"*, July 2018.
7. **[Wuille, Nick, & Ruffing 2020]** Pieter Wuille, Jonas Nick, and Tim Ruffing, *"BIP 340: Schnorr Signatures for secp256k1"*, Bitcoin Improvement Proposals, January 2020.
8. **[Wuille, Nick, & Towns 2020a]** Pieter Wuille, Jonas Nick, and Anthony Towns, *"BIP 341: Taproot: SegWit version 1 spending rules"*, Bitcoin Improvement Proposals, January 2020.
9. **[Dahlberg, Pulls, & Peeters 2016]** Rasmus Dahlberg, Tobias Pulls, and Roel Peeters, *"Efficient Sparse Merkle Trees: Caching Strategies and Secure (Non-)Membership Proofs"*, in *Proceedings of the 21st Nordic Conference on Secure IT Systems (NordSec 2016)*, LNCS vol. 10014, pp. 199–215, 2016 (`IACR ePrint 2016/683`).
10. **[Rocket et al. 2019]** Team Rocket, Maofan Yin, Kevin Sekniqi, Robbert van Renesse, and Emin Gün Sirer, *"Scalable and Probabilistic Leaderless BFT Consensus through Metastability"*, `arXiv:1906.08936`, 2019.
