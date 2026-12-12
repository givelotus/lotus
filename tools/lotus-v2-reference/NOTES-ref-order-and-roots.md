# Working notes: branch ref/order-and-roots

Handover notes for whoever continues this branch. Delete this file when the
branch is finished. The plan it belongs to is item B2 of
`/Users/shammah/repos/lotusd-worktrees/staging/TODO-testnet-reset.md`.

## Done (committed)

- `lotus_v2_reference/block.py`
  - `check_transaction_order` / `txid_order_key`: a block's transactions other
    than the coinbase are in strict ascending order of their ids, read as
    little-endian integers of the 32 bytes the reference hashes (the node
    prints those bytes reversed, so this is the node's `uint256` comparison).
    Errors: "transaction order", "duplicate transaction id".
  - Two-phase spends in both whole-block functions (`connect_ordinary_block`,
    `connect_complete_block`): outputs of the block are registered first, a
    child may come before its parent, a coin created and spent in the block
    never enters the tree. A missing coin and a second spend of one outpoint
    are both "unresolved spend" (the node names both
    `bad-txns-inputs-missingorspent`).
  - Coinbase pipeline (C17): a block's own coinbase coins are returned as
    `Connected.pending_coinbase` and inserted by the child from
    `Parent.pending_coinbase`. Genesis hands over none. `Undo` keeps
    `prior_pending_coinbase`. A spend of the block's own coinbase is
    "unresolved spend".
  - History root: `Parent.history` is the frontier the parent committed; the
    child appends the parent's leaf and commits the root. A parent given
    without a header (the small payment model) still commits zero.
  - `complete_block_state`: everything `connect_complete_block` checks except
    the header's state root, which it returns. `connect_complete_block` is
    that plus the header check plus the commit.
  - `lifespan=` on the complete-block functions: coins carry the expiry the
    node gives them (network lifespan, rent rate of the parent's state).
- `block_wire.decode_block_wire` checks the order; `header_context` has
  `retarget=False` for regtest; `block_seal.seal_child_header` reads the
  connect result's history root.
- Existing tests repaired (`test_block.py`, `test_block_wire.py`,
  `test_regtest_chain.py`); helpers `tests/_order.py`, `tests/_history.py`.
- `tests/_replay.py` and `tests/node/feature_reference_roots.py`: the
  comparison with a real node (below).

- `tests/test_block_rules.py` (25 tests) and `fixtures/regtest_node_blocks.json`
  (five blocks a regtest node mined, with the node's list of their ids).
  Suite now: 336 passed, 620 subtests (311 passed, 608 subtests before the
  branch). Run: `PYTHONPATH=. .venv/bin/python -m pytest -q tests`.
- README: the history root paragraph replaced; sections on the order, the two
  phases, the pipeline and the comparison with a node added.

## Next

1. Rerun the node comparison when the node branch `feat/coinbase-pipeline`
   (worktree `/Users/shammah/repos/lotusd-worktrees/coinbase-pipeline`) has a
   binary. It must then pass on every block. If it does not, the first
   differing height and both sides are printed; `--dump` keeps the chain.
2. With a passing node, consider keeping its whole chain as a fixture and
   replaying it in the unit suite with `tests/_replay.py` (the present
   fixture holds five blocks and is read for order only, because the node
   that mined them put coinbase coins in the same block).
3. Move `tests/node/feature_reference_roots.py` to the node repository as
   `test/functional/feature_reference_roots.py` (its docstring says how it
   finds the reference there).
4. Delete this file.

## The comparison with a node

    cd tools/lotus-v2-reference
    LOTUS_FUNCTIONAL_PATH=<lotusd source>/test/functional \
      .venv/bin/python tests/node/feature_reference_roots.py \
      --configfile=<lotusd build>/test/config.ini \
      [--dump=<file.json>] [--tmpdir=<dir>]

`.venv` is the environment the README describes (Python 3.13, `blake3`,
`coincurve`; add `pytest` to run the suite with it). The test starts two
regtest nodes, mines about 130 blocks on the first (coinbase-only blocks,
payments spending matured coinbases, a child before its parent in one block,
a chain of three in reverse, a pair whose ids order differently as bytes and
as integers, a mixed block), checks the node's block order against the
reference's, has the second node refuse a reordered copy with `tx-ordering`,
then replays every block through the reference and compares the header's
state root, the monetary record and the history root. It stops at the first
height that differs and prints both sides.

### What it showed against the current node

Binary: `/private/tmp/claude-501/s/517504597683/scratchpad/small-fixes-build/src/lotusd`
(the release line, coinbase coins in the same block).

- Order: passes. Every block the node built is in the reference's order; the
  reordered copy is refused by the node (`tx-ordering`) and by the reference
  ("transaction order"); the block as mined is then accepted.
- Roots: fails at height 1, as expected. The monetary record and the history
  root agree; the state root differs, so the coin tree differs. The test's own
  diagnosis line confirms the cause: the node's state root is the root over
  the reference's coin tree with the block's own coinbase coins added.
- With that one rule switched in a scratch copy of the reference (own
  coinbase coins inserted in the same block), all 130 blocks of the same
  chain agree on state root, record and history root. So order, two-phase
  spends, history root and coin expiry already match the node; the coinbase
  timing is the only difference, and it is the node that departs from C17.
