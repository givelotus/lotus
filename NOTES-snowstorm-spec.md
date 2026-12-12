# NOTES — lane S6, Snowstorm contract: the incumbency section

Branch `port/snowstorm-spec-v541`, from `docs/testnet-reset` at `efffe148fa`.
Edits only `docs/lotus/snowstorm-core.md` and this file.

## What the ticket became

Ticket S6 in `TODO-testnet-reset.md` says to diff a v5.41 text into the file. No v5.41 text exists
(audit `~/lotus-backups/branch-sweep-20261212/snowstorm-audit.md` §4). So the work was to reconstruct
the v5.41 incumbency rules (the contract's §8.5) from:

- the node's code on `staging/testnet-reset` (`d3bc9106b1`; `src/snowstorm` tree `99728d7faf`, whose
  incumbency code is unchanged from `node-impl-v527` `5176a105d7`), read only;
- the five commits that wrote it, all 2026-11-16: `35bbd805d0`, `7778699f25`, `9956baa533`,
  `e06d482a35`, `5176a105d7`;
- the test lane `origin/backup/snowstorm-clone/node-tests-v537` `a8fd475c21` (v5.37 to v5.41 tests),
  whose oracle and case comments quote fragments of the lost draft.

The question list the audit names (`src/snowstorm/test/v2/CONTRACT-QUESTIONS.md`, "From contract v5.41
(draft)") is stored on that branch as `git show` output of the commits that changed it, not as the
file itself; the v5.41 part was read from commits `f303a78620`, `fd2ca3f497` and `d4d661fec9`.

## Done

- §8.5.1 "Incumbency" in `docs/lotus/snowstorm-core.md`, rules I1 to I15, each with its code
  location, marked as reconstructed on 2026-12-12. Version v5.43, with a changelog paragraph in the
  head and a sentence in §0.
- The v5.40 sentences that §8.5.1 replaces now point at it instead of stating the old rule:
  §5.4 return step and selection order, §5.5 step 2, §7.1 (how a recovered body enters `W`), §8.2
  "Both.", §8.5 "Conflict." candidates, "When blocking is read", "Blocking doesn't strand a winner",
  §8.7 step 2, §10, and §13's `TxKey` paragraph.
- Sample-size text (v5.42, §8.1 and the head): read beside the new section. No conflict: §8.5.1 adds
  no threshold and reads no K; §8.2's in-set majority `y > K/2` and the plurality floor are unchanged
  by I11, and §8.1's "every threshold is derived from the node's K by §§8.2 and 8.3" still holds.

## Not done, and why

- Not built, not run: no node build, no test run (lane rule: read only).
- The marked span changed, so its SHA256 changed. The node's `src/snowstorm/CONTRACT.md` cites the
  v5.40 span; that was already stale at v5.42. Not this lane's file.
- The head's status line and §0 still say no node implements the contract and no acceptance test
  was updated for it. That predates this lane and is now only partly true; left as is.

## Open questions (code against the v5.37–v5.41 tests, or code ambiguous)

None of these is ruled in §8.5.1.

1. **The return step, (C) or (A).** `node_idle.cpp` `return_step` takes the role from every returned
   body, marked "pending the owner's choice of (C) or (A)". The test lane says the same ("The return
   step: pending for the owner ... No case pins (C) or (A)"). Neither says what (C) and (A) are.
   §8.5.1 I13 states what the code does and that it is pending.
2. **Per conflict set or per direct conflict.** Fragments of the draft quoted on 2026-11-13 say "each
   conflict set's incumbent keeping that role" (§5.5 step 2), "whether it is its conflict set's
   incumbent" (§10), and CONTRACT-QUESTIONS says "a per-set incumbent". The code, and the lane's own
   oracle from `5edd5a5022` (2026-11-14), hold it per direct conflict, and merged sets keep both
   incumbents. §8.5.1 follows the code. Whether the draft was ever made consistent is unknown.
3. **Role moving while computing `W`.** A 2026-11-13 fragment says the incumbent "changes only when the
   step keeps another member and either that member strictly outranks it ... or the incumbent is
   stored OUT", and a case quotes §8.2 "Preference follows the larger counter". The code and the
   2026-11-14 oracle move it only at events and never while computing `W`, and move a preference only
   on an overtaking increment. Whether every older case in `constraint_tests.cpp` was brought in line
   wasn't checked (not built).
4. **A retired incumbent.** CONTRACT-QUESTIONS (`fd2ca3f497`) records the core keeping a FINAL-out body
   as incumbent while a stored-IN rival is in `W`, as an open finding. On the code: a retired body is
   stored OUT for the role, so a stored-IN rival that isn't held off takes the role at that same round
   end (I9). But with no such rival it keeps the role, keeps it through a freeze into `U` (I13), and
   the rollover's cut then selects it IN first (I14): a body this node reached FINAL-out on, selected
   ahead of its rivals. Whether that is intended isn't stated anywhere.
5. **Held off by a twin.** `held_off` counts any other spender of the body's outpoints, a twin of its
   own short ID included, while `direct_rivals` excludes twins (I1). The oracle does the same. A
   FINAL-in twin shares the body's item, so the body is FINAL-in and held off by its own twin. Needs a
   short-ID collision on a shared outpoint. §8.5.1 I3 doesn't say "another ID" either way.
6. **Which arrivals get event 2.** The code applies I6 to every body that arrives active: cut
   selection, §7.1 row 2, an admission joining its ID's item (§7.4, in `admit`) and repair. The
   oracle's `made_active` is described as "by selection, a disclosure or repair"; whether the harness
   passes a §7.4 admission join as made active wasn't checked.
7. **Refused IDs in the round-end order.** The code's round-end order (`takes_before`) puts a body
   before a refused ID; the oracle's `round_end` and `evaluate` don't model refused IDs. Only
   `T39_the_last_step_takes_a_body_before_a_refused_id_and_two_refused_ids_by_lower_txkey` covers the
   `W` order; nothing in the lane covers refused IDs in the replacement.
8. **§7.1's frame rules reachable only through joins.** CONTRACT-QUESTIONS (`d4d661fec9`) leaves open
   whether §7.1 should describe its frame rules through joins under colliding IDs, since a fresh item
   can no longer empty `W`. "Replacement wording for §7.1 went to the coordinator"; that wording wasn't
   found. §7.1's frame bullets are left as they were.
9. **No owner decision.** No `DECISIONS.md` entry exists for any v5.41 rule on any ref the audit read.
   These rules are in the code with no recorded owner decision.
