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
  Suite: 311 passed before, 311 passed after these repairs.
- `tests/_replay.py` and `tests/node/feature_reference_roots.py`: the
  comparison with a real node (below).

## In progress / next

1. New unit tests for the rules above (not yet written):
   `tests/test_block_rules.py` — order (little-endian against byte order,
   duplicates, every permutation of a reverse chain of three), child before
   parent, in-block double spend, missing coin, outpoint collision, the
   pipeline cases (block 1, block 2, coinbase with a burn and several
   outputs, no spendable output, two candidate blocks with different
   coinbases and the same ordinary transactions have the same coin tree root,
   maturity counted from the coinbase's own block, disconnect restoring the
   pending coins), the history root over a short chain, and a fixture of real
   node blocks with several transactions (order as the node produced it).
   Ideas: `git show ref/utxo-prefix-tree:tools/lotus-v2-reference/tests/test_coinbase_pipeline.py`
   (do not take its byte-order comparison or its `genesis_coins`).
2. README: the paragraph "The whole-block functions ... still commit a zero
   history root" (about line 294) is now false; replace it and describe the
   order, the two phases, the pipeline and the comparison test.
3. Rerun the node comparison when the node branch `feat/coinbase-pipeline`
   (worktree `/Users/shammah/repos/lotusd-worktrees/coinbase-pipeline`) has a
   binary. It must then pass on every block.
4. Final report: counts before and after, file:line of each change.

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
