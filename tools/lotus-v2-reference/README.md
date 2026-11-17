# Lotus V2 encoding reference: first output slice

This is an independent Python reference for candidate C04/P01 fixed-width integers, shortest CompactSize, bounded `Bytes`/`Vec`, and the complete `Output` grammar. It accepts an **explicit** `Profile`; the profile in `fixtures/outputs-v1.json` exercises the candidate's 16-branch, 16-path and 812-byte hard caps and an illustrative 8192-byte `Bytes` cap. It is a test profile, not a production parameter selection. Callers may select stricter bounds. An output decoder consumes exactly one frame and rejects surplus bytes.

It does not decode transactions, coinbase or input authorization, calculate commitments, run scripts, verify signatures, check asset accounting, or decide whether an output is valid in block context. Burn outputs are syntactically valid; state pruning happens elsewhere. This is validation support for future ABC daemon changes and is not an ABC patch.

Run from the monorepo root. The tests need Python 3.13 (coincurve 21.0.0 has no
wheel for 3.14 yet) and the
`blake3` (1.0.11) and `coincurve` (21.0.0) packages pinned in `requirements.txt`, in a virtual
environment of their own:

```sh
python3.13 -m venv tools/lotus-v2-reference/.venv
tools/lotus-v2-reference/.venv/bin/pip install -r tools/lotus-v2-reference/requirements.txt
PYTHONPATH=tools/lotus-v2-reference tools/lotus-v2-reference/.venv/bin/python \
    -m unittest discover -s tools/lotus-v2-reference/tests -v
```

## UTXO map slice

`lotus_v2_reference.coin` is the canonical P02 `Coin` record, version byte and
lifespan provenance included, and `lotus_v2_reference.utxo_tree` is the
prefix-compressed `UtxoRoot`, its proofs and their wire frame. Tests:
`test_coin_record.py` (the shared 116-byte Coin vector), `test_utxo_tree.py`
(tree structure and fixed root vectors) and `test_utxo_proof.py` (wire frames
and every verifier rule, each checked against the root the malformed proof
folds to). The C++ unit tests in `src/lotus_v2/test_sparse_state.cpp` pin the
same vectors.

`fixtures/outputs-v1.json` is a versioned, hand-reviewed wire corpus. Tests compare both encoder and decoder to those fixed bytes; they never regenerate fixture expectations.

Open specification point for the implementation owner: P01 says to check additions/multiplications against overflow without choosing a machine width for parser offsets. This reference uses Python's exact integers and bounds every declared count by the profile and remaining frame bytes before constructing any tuple. ABC must implement equivalent checked arithmetic in its chosen integer widths; tests should cover counts near each width boundary and truncated frames.

## Independent P05/P06 monetary arithmetic slice

`lotus_v2_reference.monetary` checks the candidate's 56-byte little-endian
`MonetaryState`, genesis initialization boundary, bootstrap and adaptive-tail
bootstrap integer recurrence and absolute genesis-anchored tail, parabolic cost and burn formulas, fee/token-burn split,
coinbase underclaim, explicit native burns (including coinbase burn outputs),
and post-block EMA. It accepts an explicit frozen `Profile`;
the small numbers in `tests/test_monetary.py` are **illustrative test inputs**,
not production constants. P05's primitive cost weights, several shift constants,
`E_min`, the initial EMA/work/tail bounds, and the genesis output/commitment
manifest remain open. No profile is supplied by the library. Shift values are explicit nonnegative
integers; the reference does not impose a launch shift range.

The transition takes independently computed `C_account` and `C_enforce`.
It checks `C_enforce >= C_account`, funds the block burn floor from enforcement
cost, and updates the committed EMA solely from accounting cost. A caller must
also verify each underlying charge against the frozen schedule, account for all
block/transaction bytes, validate transaction/UTXO/token rules, and enforce any
upgrade's earlier restrictions. This slice makes no full-block, VM, UTXO, or
production economic claim. `initialize_genesis` only checks zero native issuance
and constructs the initial monetary record; the manifest and output insertion
rules are separate obligations. No recurring byte, EMA, or reward charge is
applied at genesis.

Source snapshots consulted for this slice (SHA-256 of the working-tree draft):

| Path | SHA-256 |
| --- | --- |
| `docs/lotus-v2/decisions/resources-and-parameters.md` | `ca120833322c78ffca2a43c04532a121d308dd33776fc394ee90082dc51582d7` |
| `docs/lotus-v2/decisions/issuance-and-time.md` | `55fbd0197ed53a1511d4b8784edde10487de007cfd6035390857484448b9a489` |
| `docs/lotus-v2/decisions/commitments-and-state.md` | `82510831cdba20e326105490935bf38843896f9eec4599a0ca440e8ed25e2b8f` |
| `docs/lotus-v2/consensus.md` | `b69dd1374fcd8609fc50373e35dd9998f06bbbd0ae6aa280559bc39cb27b32aa` |

Open interface boundary: genesis is a fixed manifest block with zero native
issuance and no monetary recurrence. Exact genesis resource-charge applicability
still needs a manifest rule. This reference
requires the genesis monetary fields and its zero native coinbase total but
does not choose whether any separate manifest-specific resource charge exists.

P01/C04 specify checked `u128` aggregate asset accounting even though each
serialized output amount is `u64`. Fees, token burns, coinbase total, and
explicit burns in this reference therefore use checked `u128` aggregates;
individual transaction/output framing and per-input `u64` amounts must be
verified by the caller. The canonical subsidy and state fields retain `u64`.

Absolute-tail formula version 1 requires explicit immutable `Profile.genesis_tail` and `Profile.genesis_work`. `advance` derives entitlement from parent work, rejects mismatched cached tails, and stores the absolute next tail. The 56-byte envelope is retained.

The proposed per-amount limit (C16a, awaiting owner sign-off) is `MAX_MONEY = 2^62`
atoms, checked by `money_range` for each output, fee and stake amount. It limits
amounts, not total supply: nothing caps or clips issuance, and `MonetaryState`
keeps its fields. Two maximal amounts add to one past `INT64_MAX`, so sums of
amounts need checked additions. The byte-fee check still pins the spec's
`min_fee_per_kb = 1000`.

## Coinbase pipeline, two-phase resolution and history root

`block.complete_block_state` and `connect_complete_block` follow P02's
dependency order. Block `h >= 1` first inserts block `h - 1`'s spendable
coinbase coins (`creation_height = h - 1`, `coinbase = 1`), which the caller
passes as the parent's `Connected.pending_coinbase` (C17). C12 phase 1 then
registers every spendable output of `vtx[1..]`; phase 2 resolves every spend
against the pre-block set plus those outputs, so a transaction may spend a
later transaction's output. It rejects missing outpoints, duplicate spends,
immature coinbase spends and coins whose `expiration_height` is nonzero and at
most `h`. Block `h`'s own coinbase coins are returned for `h + 1`; burn outputs
never enter `UtxoRoot`. `genesis_coins` inserts genesis's spendable outputs
directly at height 0, so a genesis parent hands over none.

`StateRoot` at `h >= 1` commits the 88-byte `MonetaryState(h)`: the 56-byte core
record and the `HeaderHistoryRoot` over blocks `0 .. h - 1`
(`header_history.py`). The caller supplies the parent's frontier, which the
parent's state root authenticates, and the authenticated header window from
which the parent's median time past is taken. That MTP, not the parent
header's time, becomes each created coin's `creation_parent_mtp`.

The reference `Coin` encodes as the canonical P02 record (`coin.py`), lifespan
provenance included: its `expiration_height` follows from its creation height,
whether it is a coinbase coin, and its share of the creating transaction's fee,
which `complete_block_state` assigns once that transaction's inputs resolve. The
payment-model `connect_ordinary_block` pipelines its coinbase and commits the
history root, but it derives each output from its spent coin, so it applies
payments in order rather than in C12's two phases.

`complete_transaction_root` and `complete_block_state` require `vtx[1..]` in
strict ascending lexicographic `TxID` order (CTOR, C07/C12); the coinbase stays
first. `write_snapshot` ends with `MonetaryState(h)` as `StateRoot` commits it:
56 bytes at genesis, 88 bytes with the history root after it. The image holds
no height, frontier or pending coinbase coins; those come from the tip.

## D10 issuance calibration

`lotus_v2_reference.calibration` computes every table in
[the issuance calibration note](../../docs/lotus-v2/research/plans/lotus-v2-issuance-calibration.md)
with this package's exact bootstrap recurrence, absolute tail and compact-target
codec. Its dollar inputs are labelled estimates. Run:

```sh
PYTHONPATH=tools/lotus-v2-reference python3 -m lotus_v2_reference.calibration
```

`tests/test_calibration.py` pins the working-default genesis target, anchors,
reserve and the about-100-billion supply at year 4. It also asserts that the
worst case, the whole bootstrap reserve plus the tail at `T_max` in every
block with nothing burned, stays below 2^62 atoms for 1,000 years.

## D08 resource calibration

`lotus_v2_reference.resources` computes every table in
[the resource calibration note](../../docs/lotus-v2/research/plans/lotus-v2-resource-calibration.md):
the primitive `cu` schedule fitted to the measured timings in
`daemon/docs/evidence/resource-calibration/`, `L(tx)` and `C_envelope` for
typical transaction shapes, the burn floor under load, spikes and attacks, EMA
simulations and the integer bounds. Run:

```sh
PYTHONPATH=tools/lotus-v2-reference python3 -m lotus_v2_reference.resources
```

`tests/test_resources.py` checks that every measured case is covered by the
schedule, that ordinary payments pay only the byte fee up to 100,000 tx/s, that
a coinbase-only block stays affordable at every EMA reachable with all the
money that can exist, and that the burn floor fits u128 once blocks of 2^64 cu
or more are rejected.
