# Not in Lotus at launch

These features are described in earlier design documents but are not in the node and have not been decided. Nothing on this page is a rule. After mainnet, a rule change ships in a node released six months ahead.

The earlier design text for these features is in the specification as of commit [`49c0b4a15c`](https://github.com/givelotus/lotus/tree/49c0b4a15ceda1b55855ed83a151e74fe65d8a13/docs/lotus).

## Transactions and scripts

- **Per-check charge for inherited scripts.** Legacy scripts are not priced by the checks they make. In a version-7 transaction a legacy pay-to-key-hash spend is charged one signature check (210 cu) and a legacy pay-to-script-hash redeem script is charged by its bytes ([costs and fees](costs-and-fees.md)); an inherited-format transaction, on regtest only, is charged 210 cu per input.
- **Master/Companion covenant shortcut.** Lotus has no shortcut that lets one input's checks stand in for another's.
- **Machine-readable parameter manifest.** There is no canonical manifest of the consensus parameters with a fixed byte grammar and digest; the parameters are constants of the node.

## State and proofs

- **Proven-transaction relay.** There is no relay package that carries a transaction with proofs of the coins it spends, and no proof window. The described package was `ProvenTx = Tx || anchor:h32 || UtxoRoot:h32 || Record || history_root:h32 || Vec(CoinProof)`, one `CoinProof = Bytes(Coin) || bitmap:32bytes || siblings` per spend input, accepted only while its anchor is on the best chain and at most `PROOF_WINDOW` blocks behind the tip.
- **Proof RPCs.** No RPC or P2P message serves coin membership or absence proofs, or header-history inclusion, node or prefix proofs; these exist only as library functions in the node.
- **Multiproofs and snapshot range proofs.** No encoding for proving several coins at once, or a range of the coin tree, exists.
- **Light-client sampling verifier.** The node has the checks as library functions (`VerifyHeaderInclusionProof`, `VerifyHistoryPrefix`, `VerifyHistoryWindow`, `VerifyHeaderNodeProof`); the verifier that samples with them is not written. For a sampled block $h$, given a trusted tip header and its opened history root, the header of $h$ with its inclusion proof and state-root opening, and its parent's header and proof, the described verifier checks:
  1. The header hashes to the proof's `block_hash`, and its height is the proof's `leaf_height`.
  2. The proof verifies against the tip's history root, which also gives the work before $h$ and time order against every left sibling.
  3. The leaf's `w` is the work of the header's bits, decoded canonically.
  4. The header's hash meets its target.
  5. The header's time is at most the verifier's clock plus 7,200 seconds.
  6. The parent is leaf $h-1$, the header names it, and the header's bits are what the difficulty rule gives from it.
  7. The tree that block $h$ committed is the left part of the tip's tree.
  8. For each level $i \ge 4$ with $(h \gg i) \ge 1$, the work of blocks $[b_i, h)$ is at least 99% of $LB(D, K) = 6 \cdot D \cdot \sum_{q=1}^{\lfloor K/11 \rfloor} \rho^{-11q - 10}$, with $\rho = 2^{1/1440}$, $K = h - b_i$ and $D$ the work of $h$'s bits.
  9. The leaf's `mtp` is not below any left sibling's, and the header's time is above the parent leaf's `mtp`.
  10. The sample count is computed from the work the proof shows, not from a figure the prover states.

  The sample count, the choice of samples, the 99% margin and the levels tested would be the verifier's parameters, changeable without a fork.

## Networking and sync

- **Chain identity in the handshake.** Peers exchange plain `version`/`verack`; no message carries or compares the chain id, genesis id or a profile digest.
- **Native QUIC transport.** There is no QUIC transport of its own (QUIC v1 with TLS 1.3 on the P2P port, records `command[12] || payload_length:u32 || payload`); QUIC is used only under WebTransport ([transports](networking.md#transports)).
- **Streaming decode.** A transport holds about three times a large frame's size while it receives it; frames are not decoded as they arrive.
- **Historical verification beyond snapshot sync.** There is no opt-in full replay of history after a snapshot (the only full path is syncing from genesis with `-snapsync=0`), no per-track assurance report, and no root-transition proof format.
- **Block archive.** There is no optional filesystem archive of old blocks.
- **Network-size estimate and Snowstorm sample size.** The netsize estimate does not change Snowstorm's sample size K.

## Snowstorm

- **Scoped holding-space clearing.** The core backs off per donor and ID, with a per-donor bound, but `HoldSpaceAvailable` carries no scope and clears every backoff.
- **Stalled-epoch recovery.** There is no stall cut and no recovery within an epoch; a stalled epoch waits for the next tip.
- **Recovery from a different frozen batch.** A node that froze a different batch from its peers stays apart until the next tip.
- **Adversary model.** There is no normative adversary model; whether selective reply delay is in scope is undecided, and the plurality floor of 30 does not resist it.
- **Peer selection.** Beyond polling outbound peers only and replacing silent peers, there is no peer-selection rule against Sybil peers.
- **Evidence gate.** The evidence gate is not built: the node refuses `evidence_gate = true` at construction. Whether to build it is undecided.
- **Incumbency rules.** Where the node's code and its tests disagree on incumbency, the rule is unspecified.
- **Repair vectors.** There are no golden vectors for the repair request and reply messages.
- **Abstention when off.** A node with Snowstorm off has no abstention reason of its own, and the core does not report FINAL-in to the host.

## Mining and Avalanche

- **Avalanche transaction pre-consensus.** Snowstorm decides between mempool transactions. While Snowstorm is on, which is the default, the node refuses to start with `-avalanchepreconsensus` or `-avalanchepreconsensusmining`. Avalanche finalization of mempool batches is not used.
- **Stratum.** The built-in pool has no Stratum interface.
- **Bounded active-proof table.** There is no limit on active Avalanche proofs; the node limits only immature proofs (`AVALANCHE_MAX_IMMATURE_PROOFS` = 4000).

## Addresses

- **Address types 2 to 31.** The node accepts types 0 and 1 only. Type-2 payment codes are implemented in the Dart and TypeScript SDKs but not frozen, and the checksum guarantees for their 112-symbol body are unmeasured. Types 3 to 30 and the type-31 extension escape are unassigned.

## Contract tooling

- **Language version 1 source syntax.** The compiler does not have `policy` blocks (`branch x at n`, `path`, `require every_path(…)`), `data state at`, `bind` instances, the typed builder (`bindProgram`, `bindPolicy`, `holder.spend`, `ProgramRef`, `EntryRef`, `PolicyRef`, `StateRef`, `InstanceRef`), `transition`/`terminal` effects, `successor … preserves` and `payout` output syntax, or a migration command.
- **Fluent wallet SDK.** There is no `Wallet` pipeline (`send().simulate().maxSlippageBps().sign().send()`) and no `wallet::output_draft`, `require_funding`, `require_mint_authority`, `require_companion`, `require_lock` or `quote` events.
- **Contract registry.** There is no off-chain registry of contracts keyed by token id or branch root.
- **Branch-slot convention.** There is no standard assignment of branch slots (owner in `branches[0]`, a standard vault root in `branches[1]`) and no `StakingMint` vault wrapper.

## Wallet and browser protocols

- **`lotus:` actions beyond payment.** There is no `lotus:receive` callback protocol, no `lotus:pay` or `lotus:sign` URI, and no HTTPS trampoline page.
- **Transaction and PSBT intents.** Browser Connect has no `lotus-transaction-intent` or `lotus-psbt` request; wallets reject them.
- **Other chains.** `wallet_fulfillIntent` serves the wallet's own Lotus network only; there is no fulfilment for EVM, Solana or Bitcoin-family chains.
- **Sessions and message signing in Browser Connect.** There is no `wallet_requestSession`, `wallet_signMessage`, per-origin persona account or session key; the session allowance is the implemented feature.
- **Compatibility shims.** There are no in-page shims for other wallet standards (EIP-6963, EIP-1193, wallet-standard, unisat, Cashtab, Nostr NIP-07 and NIP-98).
- **Custom checkout fields.** Browser Connect requests carry only name, email, phone and shipping address.

## Conformance

- **Independent evaluator.** No evaluator separate from the node exists; the reference model has the same author.
- **Conformance manifest and runner.** There is no conformance manifest schema or runner; the vectors are individual JSON files.
  The described manifest, schema `lotus/conformance/v1`, would carry `id`, `requirements`, `decisions`, `spec_sha256`, `parameters_sha256`, `generator_revision`, `evaluator_revision`, `kind` (`parse`, `script`, `transaction`, `block`, `undo` or `equivalence`), `fixtures`, `pre_state`, `context`, `expected` and `observed`, and the evaluator boundary `evaluate(parameter_set, prior_state, block_bytes)`.
- **Launch gates.** No launch-gate sequence (specification closure through independent review and launch reproduction) has a recorded completion.
