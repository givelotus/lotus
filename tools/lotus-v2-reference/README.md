# Lotus V2 encoding reference: first output slice

This is an independent Python reference for candidate C04/P01 fixed-width integers, shortest CompactSize, bounded `Bytes`/`Vec`, and the complete `Output` grammar. It accepts an **explicit** `Profile`; the profile in `fixtures/outputs-v1.json` holds C09's output bounds, 4 branches, 6 paths and 227 bytes, and an illustrative 8192-byte `Bytes` cap. Its `invalid` rows are one past each bound. Callers may select stricter bounds, not wider ones. An output decoder consumes exactly one frame and rejects surplus bytes.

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
the block's parent committed, which is `monetary.indexed_dust_limit`: the
profile's constant at launch conditions, following the chain's index from
there.

## Read inputs

A read input (kind 5, `signing.READ`) names a coin the transaction reads
without spending it: 41 bytes, the outpoint, a final sequence and the kind
byte. Reads follow every other input, count in the header's input count and
its cap, and are kept in `Transaction.reads`, apart from the inputs, so the
coins root, accounting and the input opcodes never see them. The transaction
ID and hash commit to them through their input leaves, and signature modes 01
and 02 append `signing.reads_root` when there is at least one. Scripts read the
read coins with `TXREADCOUNT` (85) and `READCOIN` (86). A block resolves every
read against its parent's coin set before its spends
(`block.resolve_reads`), and a read changes nothing in the coin set.
`tests/test_read_inputs.py` holds the node's byte vector (`ReadInputVector`
in `src/lotus_v2/test_vm.cpp`) and the block rule.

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

There is one rule set, the one mainnet, testnet and regtest run. A network
gives it values through an explicit `Profile`: the bootstrap shift, the dust
limit at launch, the genesis tail and genesis work, the shift `k_ref` of the
moving reference for work, and the index tail. Every profile has a moving
reference and an index tail; a profile without either is refused. No profile
is supplied by the library, except the regtest one in `regtest_genesis`. The
small numbers in `tests/test_monetary.py` are **illustrative test inputs**,
not production constants.

`lotus_v2_reference.monetary` checks the 92-byte little-endian
`MonetaryState` (`bootstrap_reserve:u128 | tail_subsidy:u64 | prev_work:u256
| ref_work_acc:u288`), the genesis initialization boundary, the bootstrap
recurrence, the tail paid against a carried average of work
(`next_reference`, `moving_tail`), the fee floor, the fee and token-burn
split, the coinbase claim and underclaim, and explicit native burns
(including coinbase burn outputs). The record holds no average of block cost:
nothing reads one.

Consensus and relay policy are separate (owner decision 2026-12-06).
`advance` burns half of a block's fees after the token burn. The coinbase may
claim `coinbase_entitlement = subsidy + floor((fees - token burn) / 2)`, where
a transaction's fee is its native inputs less all of its native outputs, burn
outputs included, so burned value is not a fee. Every transaction of a
block other than the coinbase pays, beyond its C14a token burn, at least its
cost at the block's fee floor: `fee_floor(profile, parent, block_size_limit,
block_cost)` gives the integers `M` and `D`, and a transaction of cost `c`
owes `ceil(c * M / D)` (P05 section 5). `advance` takes the block size limit
and each `OrdinaryTx` its cost, and a block with a transaction below the floor
fails with "transaction fee below the floor". A coinbase is at most
`MAX_COINBASE_BYTES` (10,000). No burn follows the block's cost, and
`required_underclaim` is always 0. Block validation reads nothing but the
parent state and the block's size limit. `account_block_cost`,
`enforce_block_cost` and `tx_frame_prefix_bytes` are range-checked and enter
no rule.

The relay fee is policy, what a node asks before it accepts or relays a
transaction. A node derives two rates per chain tip, in atoms per 1,000 cost
units: `relay_floor_rate`, the fee floor at the cost of recent blocks, and
`indexed_fee_rate`, four times it. The floor's base rate
(`fee_floor_base_rate`) follows the index
`I = (S / S_ref) * (W_ref / W)` with `S` the next subsidy, `W` the tip's work,
`W_ref = ref_work_acc >> k_ref` the moving reference the tail is paid against
and `S_ref` the subsidy of block 1 (`index_reference_subsidy`), so that the
index reads 1 at launch. `indexed_amount` scales any atom amount by its square
root; `indexed_dust_limit`, `indexed_rent_per_block` and
`indexed_rent_lifetime` read the dust limit and coin rent through it. The
profile's `index_tail` prices nothing. The node asks
`relay_fee = token burn + max(ceil(C_tx * floor_rate / 1000), ceil(C_tx * rate / 1000) - dust * coins_removed)`,
with no byte-fee term. The token burn is
`token_output_burn`: twice the dust limit of the block for each token output.
`coins_removed` is the coins spent beyond the coins created; each takes the
indexed dust limit of the same tip (`indexed_dust_limit`) off the cost part,
down to the fee at the floor rate (`relay_floor_fee`).
`vectors/issuance_vectors.json` holds the subsidy, reserve and carried average along
a chain from each network's genesis block; the Explorer's supply figures are
tested against it. `vectors/fee_vectors.json` (schema 11) labels which of its rows are consensus
and which relay policy: signed transactions, `rate_vectors` (tip state and
recent block cost to the two rates), `fee_rule_vectors` (cost and rates to
fee) and `fee_floor_vectors` (the consensus floor at block size limits of
32 MB, 1 GB and 3.4 GB). The node's `FeeFloorFor`, `IndexedRelayRates`,
`IndexedRelayFee` and `AdvanceMonetary` are checked row for row against these
functions.

A caller must also verify each transaction's cost against the cost rule,
account for all block and transaction bytes, validate transaction, UTXO and
token rules, and enforce any upgrade's earlier restrictions. This slice makes
no full-block, VM, UTXO, or production economic claim. `initialize_genesis`
only checks zero native issuance and constructs the initial monetary record;
the manifest and output insertion rules are separate obligations. Nothing is
charged at genesis.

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
has already validated. The subsidy and the tail retain `u64`.

The tail requires explicit immutable `Profile.genesis_tail`,
`Profile.genesis_work` and `Profile.ref_shift`. `advance` derives entitlement
from the tail the parent state cached, rejects a mismatched cached tail,
advances the carried average with the block's own work and stores the next
tail, `isqrt(T_g² · W // (ref_work_acc >> k_ref))` from a checked `u384`
numerator. The tail has no floor and needs no clip: the average always holds
at least `W / 2^k_ref`, so the tail stays below about `T_g · 2^(k_ref / 2)`.
While the work does not change, the reference equals it and the tail is
`T_g`. A profile whose ceiling passes `u64` could reach a tail the record
cannot hold; `advance` refuses such a step.

The per-amount limit (C16a, approved 2026-12-05) is `MAX_MONEY = 2^62` atoms,
checked by `money_range` for each amount and by `asset_total` for each
per-asset total of a transaction. It limits amounts and per-transaction
totals, not total supply: nothing caps or clips issuance. Two maximal amounts
add to one past `INT64_MAX`, which is why the totals are capped: the per-asset
conservation check then stays inside a signed 64-bit integer.

## The regtest genesis block

Regtest runs the same rules as mainnet and testnet. `regtest_genesis` holds
what it keeps of its own: the genesis target `0x207fffff`, which never changes
because regtest does not retarget, so the work of every block is `W_g = 2`;
the chain id of the name "Lotus regtest"; and the genesis block these give,
whose coinbase carries "Lotus regtest" and claims nothing. A chain id is
`H("Lotus/chain", ASCII(name))` (`block.chain_id_from_name`). `regtest_genesis()`
builds the block from the rules: nonce 1, the first that meets the target, id
`40c4d549e3c74ebfafa991bdee3f79ef5dedf6d3179964821d5c5e4cf93f33a5`, state root
`38f67e90c0a01d328f812eafb632294bb03d1b0c0f7a9a9f29d7b73dc86f29e4`, 254 bytes
(`tests/test_regtest_genesis.py`). The node builds the same block; the same
construction with the testnet parameters gives the node's testnet genesis id. With a constant target the reference work
stays at `W_g`, so the tail stays at 2,400,000 XPI while each block pays
`reserve >> 22` from the bootstrap reserve of 42,000,000,000,000 XPI
(`tests/test_regtest_chain.py`).

A second rule set, the development profile that regtest ran until
2026-12-11, was deleted: its 56-byte monetary record with an average of block
cost, its tail against a fixed reference, its block burn floor, its byte fee
as a block rule, its stand-in transaction cost and its opcode charges of 1
are no longer in this package.

## D10 issuance calibration

`lotus_v2_reference.calibration` computes every table in
[the issuance calibration note](../../docs/lotus/research/plans/lotus-v2-issuance-calibration.md)
with this package's exact bootstrap recurrence, tail and compact-target
codec. The tables of the earlier candidates, which paid the tail against the
genesis work itself, use `calibration.fixed_reference_tail`; that formula is
a record of those studies and a rule of no network. Its dollar inputs are labelled estimates. Run:

```sh
PYTHONPATH=tools/lotus-v2-reference python3 -m lotus_v2_reference.calibration
```

`tests/test_calibration.py` pins the working-default genesis target, anchors
and reserve, and for the earlier fixed-reference candidates the
about-100-billion supply at year 4. For those candidates, with no tail cap,
the issuance bound depends on work: it checks that one block's tail reaches 2^62
atoms only at about 1.5 × 10^20 times the genesis work (u64 at about
2.4 × 10^21), and that the 1,000-year total, the whole bootstrap reserve plus
the tail at a sustained work level in every block with nothing burned, stays
below 2^62 up to about 2,008 times the genesis work.

## D08 resource calibration

`lotus_v2_reference.resources` computes every table in
[the resource calibration note](../../docs/lotus/research/plans/lotus-v2-resource-calibration.md):
the primitive `cu` schedule fitted to the measured timings in
`daemon/docs/evidence/resource-calibration/`, `L(tx)` and `C_envelope` for
typical transaction shapes, and, as a record of a rule that was removed on
2026-12-06, the block burn floor under load, spikes and attacks, its EMA
simulations and its integer bounds. Run:

```sh
PYTHONPATH=tools/lotus-v2-reference python3 -m lotus_v2_reference.resources
```

`tests/test_resources.py` checks that every measured case is covered by the
schedule and pins the launch cost of the standard transactions. Its tests of
the retired burn floor (`Burn`, `block_outcome`, `liveness`, the G3 threshold,
the precheck) keep the calibration note's tables reproducible; no rule in
`monetary` or `block` reads any of it.

The launch cost of a transaction is `launch_linear_cost`: `WIRE_BYTE = 2` cu per
wire byte plus the static charge of each script it reveals, read from the
transaction alone (`approved_cost.transaction_linear_cost`). The other approved
values are `SIG_ED25519 = 49,400` and `REFERENCE_HASH_UNIT`
(1 cu = one two-compression tagged BLAKE3 hash, weights ⌈1.5 × ratio⌉).
`APPROVED_BURN` (`w` 10, `E_0 = E_min = 2^34`, `S_linear = S_quad = 32`) holds
the values once approved for the retired burn floor.
`RECOMMENDED` and `SIG_ED25519_AS_BUILT` keep the calibration note's schedule
and its 1-cu-per-byte figures so its tables still reproduce; they are the
record of the measurements, not the launch rule.

## Not yet in the reference

The block assembler's choice of transactions under the fee floor (the node's
`SelectAtFeeFloor`) has no counterpart here. The reference checks a block; it
does not build one.

## Header history tree and the state root

`header_history` is the summed header history tree (P02 and
`docs/lotus/header-history-tree.md`): nodes of `(hash, w, mtp)`, the frontier
a validating node keeps, the root, and the proofs a light client checks
(inclusion with the work before the leaf, the prefix check, exact window
sums). `block.state_root` is the two-step state root:
`core = H(01 || utxo_root || len || record)`, then
`H(00 || chain_id || height || core || history_root)`, with a zero history
root for the genesis block. The monetary record has no cumulative work field
and no average of block cost: the 92-byte record is the bootstrap reserve,
the tail, the previous work and the carried average of work, and nothing a
rule does not read.

`vectors/header_history_vectors.json` is the node's file
`src/test/data/header_history_vectors.json`, copied byte for byte; the two
copies must stay identical. `tests/test_header_history.py` builds every node,
every internal preimage and every root for 0, 1, 2, 3, 4, 5 and 8 leaves and
both steps of the state root from this model and compares them with it. The
node has no vectors for proofs, so the proof tests check this model against
itself.

The whole-block functions commit this root. `block.Parent.history` is the
frontier the parent committed, the tree over blocks 0 to its height less one;
`connect_ordinary_block` and `connect_complete_block` extend it by the
parent's leaf (its block id, the work of its bits, its median time past),
commit the root in the state root and return the new frontier in
`Connected.history`. `block_seal.seal_child_header` writes the header over
the same root. A `Parent` given without a header has no block id and so no
leaf: that is the small payment model with no chain behind it, and it alone
still commits the zero root. The coin tree needs nothing: `utxo_tree` is
already the prefix-compressed tree, and the node's branch that adopts it pins
this model's values.

## Block order, two-phase spends and the coinbase pipeline

`block.check_transaction_order` is C07's order: a block's transactions other
than its coinbase are in strict ascending order of their ids, compared as
unsigned little-endian 256-bit integers. The 32 bytes of an id here are the
hash output in order, which is what the node keeps in a `uint256` (the hex
the node prints is those bytes reversed), so `block.txid_order_key` is the
node's comparison. `block_wire.decode_block_wire` refuses a block out of
order with "transaction order"; the transaction root is the same for every
order of the same transactions, so this is a check of its own.

Spends are resolved in two phases (C12). Every spendable output of the
block's ordinary transactions is registered, then every input is resolved
against the parent's coins and those outputs, so a child may come before its
parent in the block. A coin created and spent in the same block never enters
the coin tree. A spend of a coin that does not exist and a second spend of
one outpoint are both "unresolved spend" (the node names both
`bad-txns-inputs-missingorspent`).

A block's own coinbase coins are not in its coin tree (C17). The connect
result returns them in `Connected.pending_coinbase`, the caller hands them to
the next block in `Parent.pending_coinbase`, and that block inserts them with
the height of the block that created them. The genesis block creates no
coins, so block 1 inserts none. A block's coin tree root therefore does not
depend on its own coinbase. `disconnect` takes the parent's coinbase coins
back out of the tree; `Undo.prior_pending_coinbase` holds them.

`block.complete_block_state` is `connect_complete_block` without the last
check: it returns the state root the block commits and does not compare it
with the header's. With `lifespan=` both give every coin the expiry the node
gives it. `tests/test_block_rules.py` covers these rules on short chains and
on blocks a regtest node mined (`fixtures/regtest_node_blocks.json`).

## Comparison with a node

`tests/node/feature_reference_roots.py` is run against a node's functional
test framework, not by the unit suite:

```sh
LOTUS_FUNCTIONAL_PATH=<lotusd source>/test/functional \
    tools/lotus-v2-reference/.venv/bin/python \
    tools/lotus-v2-reference/tests/node/feature_reference_roots.py \
    --configfile=<lotusd build>/test/config.ini
```

It mines a regtest chain past coinbase maturity (blocks with a coinbase
alone, payments that spend matured coinbase coins, a child before its parent
in one block, a chain of three in reverse, coins created and spent in one
block), checks that every block the node built is in this model's order and
that the node refuses a reordered copy, and then connects every block here
(`tests/_replay.py`) and compares the state root in the node's header, the
monetary record and the history root with this model's. It fails at the
first height that differs and prints both sides. The node publishes no coin
tree root; a state root that differs while the record and the history root
agree is a coin tree that differs.
