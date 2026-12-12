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

## Coin expiry and the expired-spend input

A coin's lifespan is fixed when it is created (`coin.coin_terms`,
`coin.lifespan_blocks`): the network's minimum plus the blocks its share of
the creating transaction's fee buys at the creating block's rent rate
(`monetary.indexed_rent_per_block`, `monetary.indexed_rent_lifetime`), rounded
down, up to the network's maximum; a coinbase coin gets the maximum.
`coin.MAIN_UTXO_LIFESPAN` is mainnet's and testnet's (262,980 blocks at least,
one year of 120-second blocks; 21,024,000 at most) and
`coin.REGTEST_UTXO_LIFESPAN` regtest's. The shared coin and block vectors were
worked with a minimum of 131,400 blocks (`coin.WORKED_UTXO_LIFESPAN`, the
default of `coin.expiration_height`), as the node's own tests of them are.

Nothing happens to a coin at its expiry height: no block removes it and no
bounty is paid. From that height on anyone may spend it with an input of kind
4 (`signing.EXPIRED_SPEND`): 41 bytes, the outpoint, a final sequence and the
kind byte, with no path index and no witness. No script runs, the coin's value
and token amount enter the transaction like any input's, and the coin's owner
can still spend it with its script at any height. `signing` encodes, decodes
and commits to the kind (the transaction ID hashes every input's kind byte,
and the coins root commits to the expired coin), and
`block._complete_ordinary` applies the height rule. `tests/test_expired_spend.py`
follows the cases of the node's unit tests; the node pins behaviour there, not
bytes, so there is no shared byte vector for this input.

The dust limit is a consensus minimum: a spendable native output of a block,
the coinbase's included, holds at least `block.block_dust_limit` of the state
the block's parent committed, which on a launch profile is
`monetary.indexed_dust_limit` and on any other profile the profile's constant.

## Legacy coins and the legacy bridge

`lotus_v2_reference.legacy` is the `LegacyCoinOutput` coin wire
(`80 || value:u64 || Bytes(scriptPubKey)`), `LegacyBridgeLeaf` and the
structural rules for a v7 input spending a legacy P2PKH or P2SH coin (P01
"Spending a legacy coin"). `signing`, `coin` and `utxo_tree` accept a legacy
coin wherever a spent coin's wire is used. `tests/test_legacy_bridge.py` checks
all nine signing messages of lotusd's `src/test/data/v2_legacy_bridge.json`
(P2PKH, P2SH 2-of-2 and mixed legacy/V2 inputs) and pins the P2PKH worked
example published in P01. The P2SH redeem script's legacy-interpreter run is not
modelled.

`fixtures/outputs-v1.json` is a versioned, hand-reviewed wire corpus. Tests compare both encoder and decoder to those fixed bytes; they never regenerate fixture expectations.

Open specification point for the implementation owner: P01 says to check additions/multiplications against overflow without choosing a machine width for parser offsets. This reference uses Python's exact integers and bounds every declared count by the profile and remaining frame bytes before constructing any tuple. ABC must implement equivalent checked arithmetic in its chosen integer widths; tests should cover counts near each width boundary and truncated frames.

## Independent P05/P06 monetary arithmetic slice

`lotus_v2_reference.monetary` checks the candidate's 56-byte little-endian
`MonetaryState`, genesis initialization boundary, bootstrap and adaptive-tail
bootstrap integer recurrence and absolute genesis-anchored tail, transaction and block cost, the relay fee policy, the development profile's burn floor, fee/token-burn split,
coinbase underclaim, explicit native burns (including coinbase burn outputs),
and post-block EMA. It accepts an explicit frozen `Profile`;
the small numbers in `tests/test_monetary.py` are **illustrative test inputs**,
not production constants. The genesis output/commitment manifest remains open;
the approved P05 values are pinned in `tests/test_resources.py` instead (see
below). No profile is supplied by the library. Shift values are explicit nonnegative
integers; the reference does not impose a launch shift range.

The transition takes independently computed `C_account` and `C_enforce`.
It checks `C_enforce >= C_account` and updates the committed EMA solely from
accounting cost.

Consensus and relay policy are separate (owner decision 2026-12-06). On a
profile with an index tail (the launch profiles: mainnet, testnet and the
launch rules on regtest) `advance` burns half of a block's fees after the token
burn and requires nothing else. The coinbase may claim
`coinbase_entitlement = subsidy + floor((fees - token burn) / 2)`, where a
transaction's fee is its native inputs less all of its native outputs, burn
outputs included, so burned value is not a fee. A transaction in a
block may pay any fee from its C14a token burn up, zero included, no burn
follows the block's cost, and `required_underclaim` is 0. Block validation
therefore reads nothing but the parent state. `enforce_own_cost`, `fee_index`
and the block functions' `fee_index_state` are still accepted and are ignored
there.

The relay fee is policy, what a node asks before it accepts or relays a
transaction. A node derives one rate per chain tip, `indexed_fee_rate`, in
atoms per 1,000 cost units, from the tip's state alone: the index
`I = (S / S_ref) * (W_ref / W)` with `S` the next subsidy, `W` the tip's work,
`W_ref = ref_work_acc >> k_ref` the moving reference the tail is paid against
and `S_ref` the subsidy of block 1 (`index_reference_subsidy`), so that the
index reads 1 at launch. `indexed_amount` scales any atom amount by its square
root; `indexed_dust_limit`, `indexed_rent_per_block` and
`indexed_rent_lifetime` read the dust limit and coin rent through it. The
profile's `index_tail` prices nothing. The node asks
`relay_fee = token burn + max(ceil(C_tx * rate / 4000), ceil(C_tx * rate / 1000) - dust * coins_removed)`,
with no byte-fee term and no share of any block-level term. The token burn is
`token_output_burn`: twice the dust limit of the block for each token output.
`coins_removed` is the coins spent beyond the coins created; each takes the
indexed dust limit of the same tip (`indexed_dust_limit`) off the cost part,
down to a quarter of it (`relay_floor_fee`).
`vectors/fee_vectors.json` holds relay-policy vectors, labelled as such: signed
transactions, `rate_vectors` (tip state to rate) and `fee_rule_vectors` (cost
and rate to fee). The node's `IndexedFeeRatePerKcu`, `IndexedRelayFee` and
`AdvanceMonetary` are checked row for row against these functions.

A profile without an index tail (the development profile) is frozen with its
earlier rule: the byte-fee floor in a block, the coinbase byte charge `K` and
the block burn floor (`required_block_burn`, `concentration`), for which
`advance` needs `enforce_own_cost` and `fee_index` and the block functions the
ancestor state `fee_index_state` (omitted only when it is the parent's). A caller must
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
| `docs/lotus/decisions/resources-and-parameters.md` | `ca120833322c78ffca2a43c04532a121d308dd33776fc394ee90082dc51582d7` |
| `docs/lotus/decisions/issuance-and-time.md` | `55fbd0197ed53a1511d4b8784edde10487de007cfd6035390857484448b9a489` |
| `docs/lotus/decisions/commitments-and-state.md` | `82510831cdba20e326105490935bf38843896f9eec4599a0ca440e8ed25e2b8f` |
| `docs/lotus/consensus.md` | `b69dd1374fcd8609fc50373e35dd9998f06bbbd0ae6aa280559bc39cb27b32aa` |

Open interface boundary: genesis is a fixed manifest block with zero native
issuance and no monetary recurrence. Exact genesis resource-charge applicability
still needs a manifest rule. This reference
requires the genesis monetary fields and its zero native coinbase total but
does not choose whether any separate manifest-specific resource charge exists.

Each serialized amount is a `u64` of at most `MAX_MONEY = 2^62`, and within
one transaction the input total and the output total of each asset are at most
`MAX_MONEY` too (C14, C16a). `block.asset_totals` applies that to a complete
transaction; `monetary.asset_total` is the one checked addition behind it.
Totals over several transactions (a block's fees, token burns, the coinbase
total, explicit burns) are not capped and use checked `u128` aggregates in
`monetary.advance`, whose `OrdinaryTx` records are summaries that the caller
has already validated. The canonical subsidy and state fields retain `u64`.

Absolute-tail formula version 1 requires explicit immutable `Profile.genesis_tail` and `Profile.genesis_work`. `advance` derives entitlement from parent work, rejects mismatched cached tails, and stores the absolute next tail. The 56-byte envelope is retained. The tail has no floor and no ceiling (`T_min` and `T_max` were removed on 2026-11-18): `absolute_tail` returns `isqrt(T_g² · W // W_g)` exactly, from a checked `u384` numerator. A tail that does not fit the `u64` `tail_subsidy` field is an open item in the spec (constants audit X16), so `advance` refuses it rather than choose an encoding.

The per-amount limit (C16a, approved 2026-12-05) is `MAX_MONEY = 2^62` atoms,
checked by `money_range` for each amount and by `asset_total` for each
per-asset total of a transaction. It limits amounts and per-transaction
totals, not total supply: nothing caps or clips issuance, and `MonetaryState`
keeps its fields. Two maximal amounts add to one past `INT64_MAX`, which is
why the totals are capped: the per-asset conservation check then stays inside
a signed 64-bit integer. The byte-fee check still pins the spec's
`min_fee_per_kb = 1000`.

## D10 issuance calibration

`lotus_v2_reference.calibration` computes every table in
[the issuance calibration note](../../docs/lotus/research/plans/lotus-v2-issuance-calibration.md)
with this package's exact bootstrap recurrence, absolute tail and compact-target
codec. Its dollar inputs are labelled estimates. Run:

```sh
PYTHONPATH=tools/lotus-v2-reference python3 -m lotus_v2_reference.calibration
```

`tests/test_calibration.py` pins the working-default genesis target, anchors,
reserve and the about-100-billion supply at year 4. With no tail cap the
issuance bound depends on work: it checks that one block's tail reaches 2^62
atoms only at about 1.5 × 10^20 times the genesis work (u64 at about
2.4 × 10^21), and that the 1,000-year total, the whole bootstrap reserve plus
the tail at a sustained work level in every block with nothing burned, stays
below 2^62 up to about 2,008 times the genesis work.

## D08 resource calibration

`lotus_v2_reference.resources` computes every table in
[the resource calibration note](../../docs/lotus/research/plans/lotus-v2-resource-calibration.md):
the primitive `cu` schedule fitted to the measured timings in
`daemon/docs/evidence/resource-calibration/`, `L(tx)` and `C_envelope` for
typical transaction shapes, the burn floor under load, spikes and attacks, EMA
simulations and the integer bounds. Run:

```sh
PYTHONPATH=tools/lotus-v2-reference python3 -m lotus_v2_reference.resources
```

`tests/test_resources.py` checks that every measured case is covered by the
schedule, that ordinary payments pay only the byte fee up to 100,000 tx/s, that
a coinbase-only block stays affordable at the smallest tail while the decayed
burn is below P05's `D*` (G3, relative to the tail), and that the burn floor
fits u128 once blocks of 2^64 cu or more are rejected.

The launch cost of a transaction is `launch_linear_cost`: `WIRE_BYTE = 2` cu per
wire byte plus the static charge of each script it reveals, read from the
transaction alone (`approved_cost.transaction_linear_cost`). The other approved
values are `APPROVED_BURN` (`w` 10, `E_0 = E_min = 2^34`,
`S_linear = S_quad = 32`), `SIG_ED25519 = 49,400` and `REFERENCE_HASH_UNIT`
(1 cu = one two-compression tagged BLAKE3 hash, weights ⌈1.5 × ratio⌉).
`RECOMMENDED` and `SIG_ED25519_AS_BUILT` keep the calibration note's schedule
and its 1-cu-per-byte figures so its tables still reproduce; they are the
record of the measurements, not the launch rule.

## Not yet in the reference

Decided for the node and not built there, so not modelled here and not in the
shared vectors: a token burn of twice the indexed dust limit (the reference,
like the node, burns twice the profile's constant); the relay discount of the
dust limit times `max(0, coins spent - coins created)`, never below a quarter
of the undiscounted fee (the reference, like the node, takes the dust limit
off for every coin spent, down to zero); a dust limit of 10,000 atoms at
launch (the launch profile here and in the node holds 546); the consensus
per-transaction fee floor and the maximum coinbase size.

In the node and not here: the cumulative `chain_work` field at the end of the
monetary record. It is being removed again, so `MonetaryState` keeps the 56-
and 100-byte records; until it is removed the node's state roots above height
zero differ from `block.state_root`, and the node's
`monetary_test/check_reference.py` bridges the difference.

Decided, pending in the node (its branch `feat/summed-history-tree`), and
what it needs here once that branch publishes its preimages and vectors:

- A header history tree whose nodes are triples `(hash, w, mtp)`: a hash, a
  256-bit sum of work and a median time past. The reference has no history
  tree: `block.state_root` takes `history_root` as bytes. A new module needs
  the leaf work `floor(2^256 / (target + 1))` (the expression is already in
  `block.connect_complete_block` and `asert.compact_decode`) and the block's
  median time past, the internal node
  `H(chain_id, 0x01, level, L.hash, L.w, L.mtp, R.hash, R.w, R.mtp)` with
  `w = L.w + R.w`, `mtp = R.mtp` and the rule `L.mtp <= R.mtp`, the root
  `H(chain_id, 0x02, count, top.hash, top.w, top.mtp)`, the append-only
  frontier, inclusion proofs, and the node's worked vectors for counts 0, 1,
  2, 3, 4, 5 and 8 to check against. The specification's P02 has the rule.
- The two-step state root, `core = H(0x01, coin root, len, record)` and
  `state root = H(0x00, chain_id, height, core, history root)`, in place of
  the single hash in `block.state_root`. Every state root changes, and with
  it every header and block ID built on one: the values pinned in
  `tests/test_block.py`, `test_block_seal.py`, `test_block_wire.py`,
  `test_block_script.py`, `test_two_blocks.py`, `test_dev_chain.py`,
  `test_dev_coinbase.py` and `test_dev_genesis.py`, the development genesis
  (`dev_genesis.py`), the copy of the hash in
  `scripts/reseal_reorg_vectors.py`, and the node's reorg-recovery blocks
  those scripts re-seal.
- Nothing for the coin tree: `utxo_tree` is already the prefix-compressed
  tree, and the node's branch that adopts it pins this model's values.
