# Conformance and genesis acceptance

Status: planned validation contract. No v2 conformance run has passed yet.

The [reference package](../../tools/lotus-v2-reference/README.md) is the current executable model. It is same-author work, not the independent evaluator or complete conformance corpus described below.

## Reference implementation boundary

Build a small scalar evaluator independent of optimized daemon code. Its public boundary is `evaluate(parameter_set, prior_state, block_bytes) -> accepted(post_state, receipts, undo) | rejected(stage, reason)`. Test transaction validation with an explicit candidate block context; do not hide context in process globals. The evaluator must parse canonical bytes itself. Sharing the daemon's parser, sighash builder and state-update routines would weaken differential evidence at those boundaries.

The evaluator is a specification tool, not a network service. The first version needs ordinary payments, deterministic commitments and disconnect/reconnect. Add mint/loop behavior only against accepted rules. Use locally constructed benign conformance fixtures; no current-network exploitation workflow is required.

## Vector record contract

Use JSON manifests plus content-addressed binary fixtures. Required fields:

| Field | Meaning |
| --- | --- |
| `schema` | `lotus/conformance/v1`; unknown schema rejects in the harness |
| `id`, `requirements`, `decisions` | Stable case ID and applicable C/D identifiers |
| `spec_sha256`, `parameters_sha256` | Exact rule and parameter artifacts |
| `generator_revision`, `evaluator_revision` | Immutable source commits; uncommitted generation must record its patch digest |
| `kind` | `parse`, `script`, `transaction`, `block`, `undo`, or `equivalence` |
| `fixtures` | Relative artifact paths, byte lengths, SHA256 digests; no absolute local paths |
| `pre_state`, `context` | Complete relevant state/context fixtures, not just TxID |
| `expected` | Acceptance and post-state/undo/stack/cost, or first deterministic validation stage and reason |
| `observed` | Implementation revision, parameters, result and log digest; absent until executed |

A versioned machine-readable schema and runner are deliverables of V2-01. A prose table is not claimed to be that validator. Expected outputs must be independently checked; regenerating expectations from the implementation under test does not establish correctness. Error ordering is normative only if explicitly specified; otherwise compare validity and invariant class, not incidental daemon error strings.

## Requirement coverage

| Requirements | Required evidence |
| --- | --- |
| C01–C07 | Encoding uniqueness, bounded allocation, exact flags/counts/lengths, core versus witness identity and commitments |
| C08–C11 | Uniform one-leaf hashing; typed domain registry; positional mapping; empty/out-of-range path rejection; multi-leaf membership and ordered-tree distinction |
| C12–C17 | Authorization independent of conservation; asset-separated sums; zero token-ID rule; rejection of read-only inputs; token-output burn (C14a) and the half-fee burn; exact mint coverage; atomic state and undo |
| C18–C21 | Explicit signing/mint contexts; argument framing; actual leaf binding; independent invocation; cached/uncached equality |
| C22–C25 | Monotone script validity (C22a): no opcode reads advancing chain state. Test both consumed and expired inputs; syntax/control-flow termination; depth checks; BREAK frame restoration; memory/primitive caps; monotonic checked bounds; transaction/block aggregation |
| C26–C28 | Coinbase uniqueness without cycles; root/state coverage; target/work/time boundaries; exact reward and reorg state; complete frozen parameters |

Formal obligations are conditional statements, not labels: unique decoding; every consumed coin authorized; no native creation outside coinbase; token growth only under the corresponding mint authority; bounded execution/memory; static upper-bound soundness; optimized/scalar equivalence; reversible accepted transitions. State assumptions about collision resistance and signature unforgeability explicitly. They do not prove economic incentive compatibility.

## Signature-operand cases

Every signature opcode follows P03's [signature results](decisions/vm-semantics.md#signature-results) rule: the plain forms (`CHECKSIG`, `CHECKDATASIG`, `CHECKMULTISIG`) push false for any signature that does not verify, and the VERIFY forms (`CHECKSIGVERIFY`, `CHECKDATASIGVERIFY`, `CHECKMULTISIGVERIFY`) fail the script for it; a malformed key, algorithm, message width, count or bitfield is a script error in both. Generators must emit, for each form, the empty signature next to the 63-, 66- and `00`-terminated 65-byte operands and a correctly sized failing one.

`CHECKDATASIG` and `CHECKDATASIGVERIFY` follow it under each of the four profiles: a malformed key is a script error with an empty or a 64-byte signature; an empty, 63- or 65-byte signature, and a 64-byte signature that fails (high-S, out-of-range or off-subgroup forms included), push false under `CHECKDATASIG` and fail the script under `CHECKDATASIGVERIFY`. Vectors must cover each of these per profile and form. The node's `differential_wide.py` and the reference model's `tests/test_vm_checkdatasig.py` encode them. A deferred Ed25519 or BIP340 batch must give exactly the verdict of each check alone; the node's `ed25519_batch_vectors.inc` holds the adversarial cases (small-order and mixed-order points, non-canonical encodings, S at and above L, cancelling pairs) its unit tests check both ways.

`CHECKMULTISIG` applies the same operand rules to each selected pair. Its cases are the shared file `tools/lotus-v2-reference/vectors/checkmultisig_vectors.json` (written by `gen_checkmultisig_vectors.py`, which works out every expected result from the rule and the charge formula alone), which the reference model and the node's unit tests both check row by row: every m-of-n shape up to 64-of-64, every malformed bitfield, signatures in the wrong order or for an unselected key, partial-mode signatures, signatures that do not verify under both forms, key widths, count bounds, stack underflow, counts that are not constants, and the scripts the compiler emits. A row gives the transaction, the coin, the three signing messages, the validity and the static charge.

## Generic success-opcode cases

Require vectors for every currently unassigned byte at an instruction boundary; success in skipped arms and after RETURN; ignored malformed suffixes; truncated/noncanonical pushes before success; success bytes inside fixed and length-prefixed push payloads; and ordinary full decoding when no success byte is found. Separately verify that successful invocation does not bypass membership proofs, witness/count/byte limits, other required branches, mint/accounting/lock rules or transaction/block budgets. Unknown CHECKDATASIG selectors, including 4..15, must error in ordinary execution. Compare a mock assigned instruction against the old success rule to establish valid-set inclusion, including changed stack effects and cost floors. Relay refusal must use the same instruction-boundary scan. These are required independent conformance cases, not claims that the structural scanner alone validates transactions.

## Fee, genesis and upgrade-state regression obligations

- Transaction cost (C24, P05): `L(tx)` is 2 `cu` per wire byte plus the static charge of every revealed script, and is the same whatever coins the transaction spends and whether or not they exist. Cover the standard payment (287 bytes, `L = C_tx = 830`); a spend witness with an empty script (210 `cu`); a script the VM cannot charge (1 `cu` per byte); `UTXOPATH` and `UTXOOUTPUT` charged at `MAX_ELEMENT_BYTES` by the static pass and in execution, with `OUTPUTPATH` and `OUTPUTRECORD` at actual length; and a transaction that reveals a script its coin does not commit to, which has a cost and is rejected when the script is checked against the coin.
- Fee floor (consensus; C14b, P05 section 5): a block whose every transaction pays exactly `token burn + ceil(c * M / D)` is valid and one with a transaction one atom short is invalid (`bad-txns-fee-below-floor`), at an almost empty block and at a quarter and a half of capacity; a fee of zero is invalid; a block with no transactions is valid; the floor is the same integer in the node and the reference model for the block size limits 32 MB, 1 GB and 3.4 GB (`fee_floor_vectors`); what a transaction owes does not fall as the block's cost rises; every block the assembler builds from a random mempool is valid, and the best-paying transaction it left out could not have been added. A coinbase of 10,000 bytes is valid and one of 10,001 is not (`bad-cb-size`).
- Relay fee (policy; P05 section 4): `fee = token burn + max(ceil(C_tx * floor_rate / 1000), ceil(C_tx * rate / 1000) - dust * coins removed)`. The mempool refuses an ordinary transaction one atom below it with `indexed-fee-too-low` and the text `required=<atoms> paid=<atoms> rate=<atoms per 1,000 cu>`, and accepts one at exactly the fee; a block containing the refused transaction is valid when it meets the block's floor. Cover costs where rounding the product once differs by an atom from rounding a per-transaction square root, token outputs, and a transaction of several hundred thousand `cu`, whose cost is still exactly its linear cost.
- Relay fee rates (policy): two integers per chain tip, from the tip's own `MonetaryState` and the sizes of the last eight blocks. On a quiet chain at `I_sub = 1` the relay rate is 14,800 atoms per 1,000 `cu` and the floor rate 3,700; at `I_sub = 4` both double; both rise with recent fullness (20,719 and 5,180 at a quarter of a 32 MB limit); neither is ever 0. Mainnet block 1 and the genesis state of the launch rules on regtest give exactly 14,800. The divisor is the relay reference subsidy, the subsidy of block 1 derived from the profile, and not `index_tail`. The testnet anchor is the work of bits `0x1e7fffff`, and the testnet and mainnet profile digests are unchanged with both relay constants in place. The rate changes with the tip, and the node publishes it with the tip's height (RPC `getfeerateinfo`, Chronik `GET /status`).
- Broadcast cap (policy): where the caller names no maximum, a fee of exactly 100 times the required fee is accepted and one atom more is refused as `max-fee-exceeded`, on single admission, batch admission and Chronik broadcast alike; a caller's own maximum keeps its meaning.
- No burn owed by the block (C16, C25, P05): a block of any cost, small or far above the retired `E_min`, is valid with a required underclaim of zero; the coinbase may claim exactly the subsidy plus the unburned half of the fees and one atom more rejects; a transaction one atom below its token burn rejects.
- Coinbase-only blocks with added burn outputs and spendable zero-valued outputs: increased bytes/state work must increase the block's cost and never the burn, and must leave the 92-byte monetary record unchanged in size and free of any average of cost: claiming the full subsidy succeeds. Test mandatory token burns, odd fees, a claim exactly at and one atom above the entitlement, voluntary underclaim, explicit burn outputs, and compact transaction-frame length boundaries.
- Coinbase `CoinbaseData` framing: zero elements is canonical absence; one nonempty element of 1 and exactly 8192 bytes accepts subject to the block budget; one empty element, 8193 bytes, more than one element, non-shortest CompactSize and truncated count/length/payload reject. Treat every payload byte as opaque, including opcode-looking bytes: no execution, `OP_SUCCESS_N` scan, membership proof or authorization result may depend on it. Charge encoded bytes and hashing; a larger payload must affect the coinbase/envelope deduction and cost as specified by P05.
- Hold the parent ID, height and outputs fixed while changing only `CoinbaseData`; independently verify both TxID and TxHash change and the block transaction root follows. Verify that spend/mint argument stripping does not strip coinbase data. Check the coinbase `prev_txid` against the actual parent BlockID, `prev_index` against derived height, genesis zero parent ID and u32 height overflow rejection. On competing sibling blocks, identical coinbases may both validate against their own branch state. On one chain, duplicate TxIDs within a block and insertion into an occupied outpoint must still reject, with no BIP30-style exception or global duplicate-coinbase ban.
- Per-amount limit (C16a): a native output of exactly `2^62` atoms is in range and `2^62 + 1` rejects before input lookup; per-transaction totals, for native XPI and for each token ID separately: two inputs of exactly `2^62` of one asset reject; outputs of one asset totalling `2^62 + 1` reject, including when the last unit is a burn output or a minted amount; totals of exactly `2^62` on both sides are valid; `2^62` of native XPI and `2^62` of each of two tokens in one transaction is valid; a block whose transactions' fees total more than `2^62`, and more than `2^64`, is valid, because block totals are not capped; a token output amount or mint amount of exactly `2^62` is in range and `2^62 + 1` rejects; profile validation rejects anchors with `max(1, R_0 >> k_boot) + T_g > 2^62`. Adaptive tail (P06): the tail is not clipped, so at `W_g / 16` it is `T_g / 4` and at `4096 * W_g` it is `64 * T_g`; a tail that does not fit `u64` is the open P06 item, not a vector.
- Genesis commits its initial monetary record without running a recurrence or charging recurring fees; native issuance is zero. The genesis `UtxoRoot` is the empty-tree root and the genesis coinbase outputs are never spendable, whatever their flags (C17). A transaction with zero outputs, ordinary or coinbase, rejects at decode; the same transaction with one zero-valued `IS_BURN` output is valid (C06). Height 1 consumes step 0 entitlement, height 2 consumes step 1; disconnect restores each prior record and UTXO root exactly.
- Coin expiry (C16b): the owner's spend of a coin is valid one block before its expiry height, at it and after it. An expired spend (input kind `04`) of the same coin rejects one block before the expiry height (`bad-txns-input-not-expired`) and is valid at it and after it, with no witness, and rejects when it carries a path index, a witness or a sequence other than `0xffffffff`. The spender receives the coin's full native value and token amount. An expired coin that nobody spends stays in `UtxoRoot` block after block. Check a coin's expiry height against its fee share and the rent of its creating block, rounded down, the one-year minimum, the cap, and a coinbase coin's maximum lifetime; and exact coin and root restoration on disconnect.
- Dust limit (C14c): an output one atom below the block's dust limit rejects in the mempool and in a block, and one at the limit is valid; a coinbase output is held to the same limit; after a tip that raises the limit, the mempool no longer holds a transaction with an output below it.
- Simulate an assigned success opcode with increased execution cost. Old/new validators must agree on frozen accounting, EMA and exact state roots for every block accepted by the new rules. Higher enforcement costs may reject a block, never rewrite its monetary transition.
- Cross-check every opcode name/byte against the registry, the full success-byte complement, pushed success bytes and literal data-script RETURN encoding. Run all end-to-end examples after reassembly.
- Avalanche integration: no-winner fallback, alternative winners, resource-adjusted payout basis, restart/reorg, and deterministic historical validation independent of polling state. These are separate daemon tests, not claims from structural vectors.

## Gate sequence

1. **Specification closure:** accepted definitions and all numerical parameters; no unresolved normative references, code-default semantics, or conflicting decision statuses.
2. **Reference slice:** ordinary payment from bytes through block acceptance and undo; independently checked identities and signature preimages.
3. **Complete conformance:** every requirement mapped to vectors/proof obligations; assets, loops and monetary state included.
4. **Daemon agreement:** reference and scalar daemon agree; then each optimization agrees on the same corpus, including rejection and cost results.
5. **Operational qualification:** reorg/restart/import/indexer/persistence tests; fault-injected interrupted commits never advertise a state beyond a durable recoverable boundary.
6. **Capacity qualification:** weakest supported hardware and worst permitted operand sizes; bytes, dependency edges, proofs, signatures and VM memory measured separately. Define thresholds before measurement.
7. **Independent review and launch reproduction:** review the exact source/parameter/genesis candidate; reproduce builds and genesis; all blockers closed. A later candidate change reruns affected gates.

Record results in [daemon validation results](../../daemon/docs/lotus-validation-results.md). The v1 gate is independent: a passing v2 regtest cannot establish live-network compatibility. Snapshot authentication is also independent of historical execution; record the trust and validation mode used.

---

## References

1. **[Nakamoto 2008]** Satoshi Nakamoto, *"Bitcoin: A Peer-to-Peer Electronic Cash System"*, October 2008 (`https://bitcoin.org/bitcoin.pdf`).
2. **[Chancellor 2026]** Shammah Chancellor, *"Adaptive PoW Monetary Policy Without Oracles: A Constructive Mechanism for Pseudo-Stability via Work-Coupled Tail Emission and Burn"*, Lotus Network Technical Paper, 2026.
3. **[O'Connor, Aumasson, Neves, & Wilcox-O'Hearn 2020]** Jack O'Connor, Jean-Philippe Aumasson, Samuel Neves, and Zooko Wilcox-O'Hearn, *"BLAKE3: One Function, Fast Everywhere"*, January 2020 (`https://github.com/BLAKE3-team/BLAKE3-specs`).
4. **[Wuille, Nick, & Ruffing 2020]** Pieter Wuille, Jonas Nick, and Tim Ruffing, *"BIP 340: Schnorr Signatures for secp256k1"*, Bitcoin Improvement Proposals, January 2020.
5. **[Wuille, Nick, & Towns 2020a]** Pieter Wuille, Jonas Nick, and Anthony Towns, *"BIP 341: Taproot: SegWit version 1 spending rules"*, Bitcoin Improvement Proposals, January 2020.
6. **[Dahlberg, Pulls, & Peeters 2016]** Rasmus Dahlberg, Tobias Pulls, and Roel Peeters, *"Efficient Sparse Merkle Trees: Caching Strategies and Secure (Non-)Membership Proofs"*, in *Proceedings of the 21st Nordic Conference on Secure IT Systems (NordSec 2016)*, LNCS vol. 10014, pp. 199–215, 2016 (`IACR ePrint 2016/683`).
7. **[Lundeberg 2020]** Mark B. Lundeberg, *"ASERT (`aserti3-2d`): Absolutely Scheduled Exponentially Rising Targets"*, Bitcoin Cash Specification, July 2020.
