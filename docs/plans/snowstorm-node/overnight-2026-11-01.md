# Overnight goal, 2026-11-01

The owner is asleep. Keep going without questions, using the defaults below, and leave a
report for the morning.

## Goal, in priority order

1. Settle the vote rule. Take the finished simulation sweep to a contract revision, with
   independent review. It must fix echo stalls on ordinary traffic and let a double spend
   flip to one side.
2. Finish the node core: independent review of `snowstorm/node-impl`, then apply the
   revised rules and update the tests.
3. Stage C and D daemon integration, opt-in, on a `snowstorm/*` branch based on V2
   `9f26f7c0e1`. Vote rules are replaceable pure functions, so this doesn't wait for step 1.
4. Show the full path on isolated regtest `lotusd` nodes, with independent review of daemon
   lifecycle and concurrency.
5. Phase 6 of the reconciliation, in `daemon/ecashd` and `daemon/lotusd`, in parallel.

Report whatever isn't reached, and why. Don't claim a stage is done without evidence.

## Defaults for unanswered decisions

All are provisional, and each is listed in the morning report so the owner can reverse it.

1. An unresolved double spend may drop out after bounded time and wait for a block.
2. Reopened overnight. "A frozen winner doesn't replace the loser" fails in simulation as the
   only rule, because the minority never recovers. Contract v5 now requires a defined path for a
   losing node to take the winner, without unbounded mempool work. Flag this reversal in the report.
3. A real conflict frozen on both sides stays split until the next tip.
4. A flip may override first-seen.
5. Fold the 25 `v2-switchover` commits into one. Keep a backup ref.
6. Send `sendinvshort` only to known-capable peers, and test against stock ABC.

## New questions for the owner

- May a node vote by majority on, and freeze, a consensus-valid body that its own mempool policy
  refused? `vr` (3000 model runs, independent refusal): nothing else stops the refused-body stall,
  and this gives 1.000 at every acceptance rate. Costs: it freezes IDs with no body at refusers, and
  minority bodies leak in at acceptance .50-.55. Correlated refusal is milder but doesn't go away.
  Alternative, tested in `vr2` (2880 runs, no vote needed): one fixed network policy for Snowstorm
  admission. With no attacker, current-policy nodes freeze .997-1.000. Lagging nodes that refuse
  stop freezing (.03-.04) until they upgrade; 15% lag with 10% echo DIFF and a pair gives .566, with
  3 of 10 seeds stalled.
- A node that froze the losing side freezes nothing more until the next tip. Recovering sooner needs
  a second lineage, or a path that freezes without a root match. Is waiting for the tip acceptable?
- Filling hold space takes no sybils and a held loser pays nothing, so denial is within reach of a
  modestly funded attacker. Should v5.1's recovery path (a slot frees, then a refetch) be enough?
- v5.2 closes the fourth-body attack, but a race route still denies a target for the tip at about
  one outpoint and a connection. Closing it needs evidence-gated entry, which isn't specified yet.

- Loss lowers the attacker tolerance. In the model, a node needs about 28 matching slots of 37 per
  round. With no attacker, stalls start at 3% per-message loss with a 30% subset. 20% silent or NO
  collapses at 5% loss, and 10% at 10% loss. The 10% and 20% cells were measured with no loss, so they
  overstate tolerance on a real network. Options, none in the frozen contract: one retry per slot
  (arithmetic only: 10% loss becomes 3.6% per slot), or a trigger that counts lost slots (clears
  the honest stall, but a silent attacker then forces false catch-up). Measure real slot loss first.

- Sparse networks may break the full-mesh results. `sparse52` (864 model runs, ring lattice only, no
  attacker, no conflict): at N=200, D=64, spread 5 gives .35 frozen; at N=500, D=40, .20. Peers stop
  sharing batch boundaries, and catch-up doesn't help. Pending a random-graph comparison.

## Limits

- Push nothing, open no PRs, and send no messages to outside people. That includes phase 6
  stacks, `snowstorm/*` branches, audit reports and parent gitlinks.
- Local and regtest only: no mainnet, no public network, no production nodes or their data.
- Leave alone the paper, preserved artifacts, frozen fixtures, independent oracles,
  `lotus-snowstorm-spec` and its daemon checkout, the simulator directory and processes this
  work didn't start.
- Keep a backup ref before any history rewrite. Delete nothing that holds the only copy of work.
- An oracle may change only when an independently reviewed contract revision requires it. The
  test author makes the change from the contract text, never to match node behaviour, and the
  morning report lists each one. Frozen fixtures stay as they are.
- One worker per file. Integration builds use recorded revisions.
- Commit identity `Shammah Chancellor <shammah.chancellor@notvalid.com>`, no tool attribution.

## If stuck

Record it, take the most conservative choice that can be reversed, and move to the next item.
A denied command is not retried or worked around.

## Morning report

Stage status, decisions taken, evidence with commands, review results, open risks, and exactly
what needs the owner's approval. The report is in the terminal, with a copy in this directory.
