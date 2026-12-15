# Mempool reconciliation

This page states the behavior Snowstorm guarantees when a node is missing a transaction from the epoch its peers are voting on. The rules that deliver it are in the [Snowstorm reconciliation core](snowstorm-core.md), §§5 and 7; core §5.7 works this example event by event.

## The required behavior

At an epoch boundary, node N1 holds `AB | D` and its peers hold `ABC | D` (`ACB` is the same set). The left side is the working epoch, under reconciliation and voting. The right side is the open set: admitted transactions not yet assigned to an epoch.

N1 recovers C for that epoch while an ordinary new transaction E arrives. The result is `ABC | DE`:

- C joins the working epoch it was recovered for.
- E enters the open set and never touches the epoch under vote.
- The changed epoch is voted on again with fresh confidence. Confidence for `AB` does not carry over to `ABC`.

Putting C into the open set instead, giving `AB | DCE`, does not meet this requirement.

## Rules that follow

- One reconciliation cycle is not assumed to finish an epoch. If peers still disagree after C joins, the node reconciles and votes again.
- A transaction that arrives ordinarily enters the open set and changes no epoch, root, sketch or vote (core §5.2).
- A recovered transaction is admitted through ordinary mempool validation. Its epoch target comes from the node's own fetch record, never from a field a peer supplies, and the transaction's serialization is unchanged (core §7.4).
- If C reached the node ordinarily before its recovery completed, it is moved from the open set into the epoch without being admitted twice (core §5.7).
- If `AB` froze before C arrived, the frozen batch is not rewritten. C goes to the open set and joins the node's next cut (core §5.7).
- No node can prove that every peer has revealed every eligible transaction before a batch freezes. Membership in a frozen batch says which set a transaction belongs to, not when it was created.
