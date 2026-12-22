# Conformance cases

This page lists the cases an implementation of the [consensus rules](README.md) must pass, the properties those cases establish, and where the shared vectors live. The [reference package](../../tools/lotus-v2-reference/README.md) is the executable model of the rules; its vectors and the node's unit tests check the same files row by row.

## Vector files

| File | Covers |
| --- | --- |
| `tools/lotus-v2-reference/vectors/fee_vectors.json` | Token burn, fee floor (`fee_floor_vectors`), relay fee and rates |
| `tools/lotus-v2-reference/vectors/block_size_vectors.json` | Block size limit |
| `tools/lotus-v2-reference/vectors/checkmultisig_vectors.json` | `CHECKMULTISIG` |
| `tools/lotus-v2-reference/vectors/header_history_vectors.json` | Header history tree |

- Expected outputs are checked independently of the implementation under test. Regenerating expectations from that implementation does not establish correctness.
- Error ordering is normative only where it is explicitly specified. Otherwise compare validity and invariant class, not incidental daemon error strings.

## Cases by rule

| Rules | Cases |
| --- | --- |
| Validity, encoding and identities | Encoding uniqueness, bounded allocation, exact flags/counts/lengths, core versus witness identity and commitments |
| Hashes and branch commitments | Uniform one-leaf hashing; typed domain registry; positional mapping; empty/out-of-range path rejection; multi-leaf membership and ordered-tree distinction |
| Resolution, accounting and issuance | Authorization independent of conservation; asset-separated sums; zero token-ID rule; token-output burn and the half-fee burn; exact mint coverage; atomic state and undo |
| Invocation and caching | Explicit signing/mint contexts; argument framing; actual leaf binding; independent invocation; cached/uncached equality |
| Loops, static bound and costs | Monotone script validity: no opcode reads advancing chain state. Both consumed and expired inputs; syntax/control-flow termination; depth checks; BREAK frame restoration; memory/primitive caps; monotonic checked bounds; transaction/block aggregation |
| Blocks, time and genesis | Coinbase uniqueness without cycles; root/state coverage; target/work/time boundaries; exact reward and reorg state; complete parameters |

## Properties

The cases establish these properties, each a conditional statement rather than a label:

- unique decoding;
- every consumed coin authorized;
- no native creation outside the coinbase;
- token growth only under the corresponding mint authority;
- bounded execution and memory;
- static upper-bound soundness;
- optimized/scalar equivalence;
- reversible accepted transitions.

They assume collision resistance and signature unforgeability, stated explicitly. They do not prove economic incentive compatibility.

## Signature-operand cases

Every signature opcode follows the [signature results](scripts.md#signature-results) rule: the plain forms (`CHECKSIG`, `CHECKDATASIG`, `CHECKMULTISIG`) push false for any signature that does not verify, and the VERIFY forms (`CHECKSIGVERIFY`, `CHECKDATASIGVERIFY`, `CHECKMULTISIGVERIFY`) fail the script for it; a malformed key, algorithm, message width, count or bitfield is a script error in both. Generators must emit, for each form, the empty signature next to the 63-, 66- and `00`-terminated 65-byte operands and a correctly sized failing one.

`CHECKDATASIG` and `CHECKDATASIGVERIFY` follow it under each of the seven profiles: a malformed key is a script error with an empty or a right-sized signature; an empty signature, one a byte short or long, and a right-sized signature that fails (high-S, out-of-range or off-subgroup forms, and for ML-DSA non-canonical hint encodings included), push false under `CHECKDATASIG` and fail the script under `CHECKDATASIGVERIFY`. Vectors must cover each of these per profile and form. The node's `differential_wide.py` and `differential_mldsa.py` and the reference model's `tests/test_vm_checkdatasig.py` and `tests/test_vm_mldsa.py` encode them. The ML-DSA verifiers of the node (pq-crystals C) and of the reference model (py-acvp-pqc Python) each pass the NIST ACVP ML-DSA-sigVer-FIPS204 cases of the three parameter sets, and make byte-identical keys and signatures from the seeds of `tools/lotus-v2-reference/vectors/mldsa/reference_sign.json`. A deferred Ed25519 or BIP340 batch must give exactly the verdict of each check alone; the node's `ed25519_batch_vectors.inc` holds the adversarial cases (small-order and mixed-order points, non-canonical encodings, S at and above L, cancelling pairs) its unit tests check both ways.

`CHECKMULTISIG` applies the same operand rules to each selected pair. Its cases are the shared file `tools/lotus-v2-reference/vectors/checkmultisig_vectors.json` (written by `gen_checkmultisig_vectors.py`, which works out every expected result from the rule and the charge formula alone), which the reference model and the node's unit tests both check row by row: every m-of-n shape up to 64-of-64, every malformed bitfield, signatures in the wrong order or for an unselected key, partial-mode signatures, signatures that do not verify under both forms, key widths, count bounds, stack underflow, counts that are not constants, and the scripts the compiler emits. A row gives the transaction, the coin, the three signing messages, the validity and the static charge.

## Generic success-opcode cases

- Every unassigned byte at an instruction boundary.
- Success in skipped arms and after RETURN.
- Ignored malformed suffixes.
- Truncated or noncanonical pushes before success.
- Success bytes inside fixed and length-prefixed push payloads.
- Ordinary full decoding when no success byte is found.
- A successful invocation does not bypass membership proofs, witness/count/byte limits, other required branches, mint/accounting/lock rules or transaction/block budgets.
- Unknown CHECKDATASIG selectors, including 7..15, must error in ordinary execution.
- A mock assigned instruction compared against the old success rule establishes valid-set inclusion, including changed stack effects and cost floors.
- Relay refusal uses the same instruction-boundary scan.

These cases do not claim that the structural scanner alone validates transactions.

## Transaction cost

Transaction cost ([transaction cost](costs-and-fees.md#transaction-cost), [cost schedule](costs-and-fees.md#cost-schedule)): `L(tx)` is 2 `cu` per wire byte plus the static charge of every revealed script, and is the same whatever coins the transaction spends and whether or not they exist.

- The standard payment: 287 bytes, `L = C_tx = 940`.
- A spend witness with an empty script: 320 `cu`.
- A script the VM cannot charge: 1 `cu` per byte.
- `UTXOPATH`, `UTXOOUTPUT`, and `READCOIN` field 10 charged at `MAX_ELEMENT_BYTES` by the static pass (which consensus enforces) and at the actual pushed byte length in metered execution, with `OUTPUTPATH` and `OUTPUTRECORD` at actual length in both.
- A transaction that reveals a script its coin does not commit to: it has a cost and is rejected when the script is checked against the coin.

## Fee floor

Consensus ([fee floor](costs-and-fees.md#consensus-fee-floor), [coinbase size](transactions.md#coinbase-size)):

- A block whose every transaction pays exactly `token burn + ceil(c * M / D)` is valid, and one with a transaction one atom short is invalid (`bad-txns-fee-below-floor`). Cover an almost empty block and a quarter and a half of capacity.
- A fee of zero is invalid.
- A block with no transactions is valid.
- The floor is the same integer in the node and the reference model for the block size limits 32 MB, 1 GB and 3.4 GB (`fee_floor_vectors`).
- What a transaction owes does not fall as the block's cost rises.
- Every block the assembler builds from a random mempool is valid, and the best-paying transaction it left out could not have been added.
- A coinbase of 10,000 bytes is valid and one of 10,001 is not (`bad-cb-size`).

## Relay fee

Policy ([relay and wallet fee policy](costs-and-fees.md#relay-and-wallet-fee-policy)): `fee = token burn + max(ceil(C_tx * floor_rate / 1000), ceil(C_tx * rate / 1000) - dust * coins removed)`.

- The mempool refuses an ordinary transaction one atom below the fee with `indexed-fee-too-low` and the text `required=<atoms> paid=<atoms> rate=<atoms per 1,000 cu>`, and accepts one at exactly the fee.
- A block containing the refused transaction is valid when it meets the block's floor.
- Cover costs where rounding the product once differs by an atom from rounding a per-transaction square root, token outputs, and a transaction of several hundred thousand `cu`, whose cost is still exactly its linear cost.

Relay fee rates (policy): two integers per chain tip, from the tip's own `MonetaryState` and the sizes of the last eight blocks.

- On a quiet chain at `I_sub = 1` the relay rate is 14,800 atoms per 1,000 `cu` and the floor rate 3,700.
- At `I_sub = 4` both double.
- Both rise with recent fullness: 20,719 and 5,180 at a quarter of a 32 MB limit.
- Neither is ever 0.
- Mainnet block 1 and the genesis state of the launch rules on regtest give exactly 14,800.
- The divisor is the relay reference subsidy, the subsidy of block 1 derived from the profile, and not `index_tail`.
- The rate changes with the tip, and the node publishes it with the tip's height (RPC `getfeerateinfo`, Chronik `GET /status`).

Broadcast cap (policy): where the caller names no maximum, a fee of exactly 100 times the required fee is accepted and one atom more is refused as `max-fee-exceeded`, on single admission, batch admission and Chronik broadcast alike. A caller's own maximum keeps its meaning.

## Coinbase and block burn

No burn owed by the block ([fee burn](costs-and-fees.md#fee-burn), [limits](transactions.md#limits)):

- A block of any cost, small or far above the retired `E_min`, is valid with a required underclaim of zero.
- The coinbase may claim exactly the subsidy plus the unburned half of the fees, and one atom more rejects.
- A transaction one atom below its token burn rejects.

Coinbase-only blocks with added burn outputs and spendable zero-valued outputs:

- Increased bytes and state work increase the block's cost and never the burn.
- The 92-byte monetary record is unchanged in size and free of any average of cost; claiming the full subsidy succeeds.
- Cover mandatory token burns, odd fees, a claim exactly at and one atom above the entitlement, voluntary underclaim, explicit burn outputs, and compact transaction-frame length boundaries.

Coinbase `CoinbaseData` framing:

- Zero elements is canonical absence.
- One nonempty element of 1 and of exactly 8192 bytes accepts, subject to the block budget.
- One empty element, 8193 bytes, more than one element, non-shortest CompactSize and truncated count/length/payload reject.
- Every payload byte is opaque, including opcode-looking bytes: no execution, `OP_SUCCESS_N` scan, membership proof or authorization result depends on it.
- Encoded bytes are charged as wire bytes, so a larger payload raises the coinbase's cost.

Coinbase identity:

- Hold the parent ID, height and outputs fixed while changing only `CoinbaseData`: both TxID and TxHash change, and the block transaction root follows.
- Spend/mint argument stripping does not strip coinbase data.
- Check the coinbase `prev_txid` against the actual parent BlockID, `prev_index` against the derived height, the genesis zero parent ID and u32 height overflow rejection.
- On competing sibling blocks, identical coinbases may both validate against their own branch state.
- On one chain, duplicate TxIDs within a block and insertion into an occupied outpoint reject, with no BIP30-style exception or global duplicate-coinbase ban.

## Amounts and issuance

Per-amount limit ([per-amount limit](monetary.md#per-amount-limit)):

- A native output of exactly `2^62` atoms is in range, and `2^62 + 1` rejects before input lookup.
- Per-transaction totals, for native XPI and for each token ID separately: two inputs of exactly `2^62` of one asset reject; outputs of one asset totalling `2^62 + 1` reject, including when the last unit is a burn output or a minted amount; totals of exactly `2^62` on both sides are valid.
- `2^62` of native XPI and `2^62` of each of two tokens in one transaction is valid.
- A block whose transactions' fees total more than `2^62`, and more than `2^64`, is valid, because block totals are not capped.
- A token output amount or mint amount of exactly `2^62` is in range and `2^62 + 1` rejects.
- Profile validation rejects anchors with `max(1, R_0 >> k_boot) + 724 T_g > 2^62`, the largest bootstrap payment plus the tail's ceiling.

Adaptive tail ([block subsidy](monetary.md#block-subsidy)): the tail is not clipped, so at `W_g / 16` it is `T_g / 4` and at `4096 * W_g` it is `64 * T_g`. It never exceeds `724 T_g`.

## Genesis, outputs and expiry

Genesis:

- Genesis commits its initial monetary record without running a recurrence or charging recurring fees; native issuance is zero.
- The genesis `UtxoRoot` is the empty-tree root, and the genesis coinbase outputs are never spendable, whatever their flags.
- Height 1 consumes step 0 entitlement, height 2 consumes step 1.
- Disconnect restores each prior record and UTXO root exactly.

Outputs:

- An ordinary transaction with zero outputs decodes but fails validation with `bad-txns-vout-empty`. One zero-valued `IS_BURN` output satisfies the output count rule. A coinbase with zero outputs fails the coinbase shape check at decode.

Coin expiry ([coin expiry](monetary.md#coin-expiry)):

- The owner's spend of a coin is valid one block before its expiry height, at it and after it.
- An expired spend (input kind `04`) of the same coin rejects one block before the expiry height (`bad-txns-input-not-expired`) and is valid at it and after it, with no witness.
- An expired spend rejects when it carries a path index, a witness or a sequence other than `0xffffffff`.
- The spender receives the coin's full native value and token amount.
- An expired coin that nobody spends stays in `UtxoRoot` block after block.
- A coin's expiry height matches its fee share and the rent of its creating block, rounded down, the one-year minimum, the cap, and a coinbase coin's maximum lifetime.
- Coins and roots are restored exactly on disconnect.

Dust limit ([dust limit](monetary.md#dust-limit)):

- An output one atom below the block's dust limit rejects in the mempool and in a block, and one at the limit is valid.
- A coinbase output is held to the same limit.
- After a tip that raises the limit, the mempool no longer holds a transaction with an output below it.

## Deferred-check cases

- Failed-invocation record rollback and failed sibling inputs.
- All input completion permutations, and duplicate or incomplete completion.
- Uncovered state outputs and wrong-state templates.
- Overlapping and split claims, the greedy counterexample in [deferred checks](scripts.md#deferred-checks), and zero claims.
- 4096 and 4097 pairs.
- Conservation overflow and mint coverage.
- Fresh runs after cache hits.
- Matching mempool, block and simulation outcomes.

## VM cost cases

- Ordinary invocations are costed from decoded syntax and the per-operand size bounds of the [static size pass](scripts.md#static-size-pass), using the maximum permitted operand where an operand has no bound. Interpreter execution is never used to estimate a bound.
- Automatically successful invocations use the structural charge.
- Costs account for pushes and copies, control frames, stack memory, proof hashing and each crypto profile.
- Test success scanning, pushed success bytes, and malformed pushes before and after success, with the reference evaluator.
- Test nested condition and loop exits, boundary arithmetic and both stack caps, with the reference evaluator.
- Assigning a success byte must satisfy the [extension rule](scripts.md#extension-points).

## Extension and registry checks

- Simulate an assigned success opcode with increased execution cost. Old and new validators agree on frozen accounting and exact state roots for every block accepted by the new rules. Higher enforcement costs may reject a block, never rewrite its monetary transition.
- Cross-check every opcode name and byte against the registry, the full success-byte complement, pushed success bytes and literal data-script RETURN encoding. Run all end-to-end examples after reassembly.

## Daemon tests

- Avalanche integration: no-winner fallback, alternative winners, resource-adjusted payout basis, restart/reorg, and deterministic historical validation independent of polling state. These are daemon tests, not claims from structural vectors.
- Snapshot authentication is independent of historical execution; a run records the trust and validation mode it used.
- Results are recorded in [daemon validation results](../../daemon/docs/lotus-validation-results.md).

---

## References

1. **[Nakamoto 2008]** Satoshi Nakamoto, *"Bitcoin: A Peer-to-Peer Electronic Cash System"*, October 2008 (`https://bitcoin.org/bitcoin.pdf`).
2. **[Chancellor 2026]** Shammah Chancellor, *"Adaptive PoW Monetary Policy Without Oracles: A Constructive Mechanism for Pseudo-Stability via Work-Coupled Tail Emission and Burn"*, Lotus Network Technical Paper, 2026.
3. **[O'Connor, Aumasson, Neves, & Wilcox-O'Hearn 2020]** Jack O'Connor, Jean-Philippe Aumasson, Samuel Neves, and Zooko Wilcox-O'Hearn, *"BLAKE3: One Function, Fast Everywhere"*, January 2020 (`https://github.com/BLAKE3-team/BLAKE3-specs`).
4. **[Wuille, Nick, & Ruffing 2020]** Pieter Wuille, Jonas Nick, and Tim Ruffing, *"BIP 340: Schnorr Signatures for secp256k1"*, Bitcoin Improvement Proposals, January 2020.
5. **[Wuille, Nick, & Towns 2020a]** Pieter Wuille, Jonas Nick, and Anthony Towns, *"BIP 341: Taproot: SegWit version 1 spending rules"*, Bitcoin Improvement Proposals, January 2020.
6. **[Dahlberg, Pulls, & Peeters 2016]** Rasmus Dahlberg, Tobias Pulls, and Roel Peeters, *"Efficient Sparse Merkle Trees: Caching Strategies and Secure (Non-)Membership Proofs"*, in *Proceedings of the 21st Nordic Conference on Secure IT Systems (NordSec 2016)*, LNCS vol. 10014, pp. 199–215, 2016 (`IACR ePrint 2016/683`).
7. **[Lundeberg 2020]** Mark B. Lundeberg, *"ASERT (`aserti3-2d`): Absolutely Scheduled Exponentially Rising Targets"*, Bitcoin Cash Specification, July 2020.
