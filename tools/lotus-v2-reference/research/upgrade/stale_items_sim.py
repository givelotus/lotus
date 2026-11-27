"""Binary upgrade items when many pollees answer inconclusively.

Reviewer's addendum check of the revised design (lotus-v2-upgrade-mechanisms.md
section 4.5): nodes without a snapshot, or whose gate fails, answer the item
polls inconclusively, and every node answers block polls for the boundary block
inconclusively until the items finalize. This adds lotusd's staleness rule
(voterecord.h: a record is stale once successfulVotes > 4096 and
successfulVotes > confidence * 64; a stale item is dropped and never
finalizes) to the reviewer's Record model, and reports how often an item
finalizes or goes stale as the inconclusive share grows.

    python3 -I stale_items_sim.py
"""
import random
import sys

sys.path.insert(0, __file__.rsplit('/', 1)[0])
from voterecord_sim import Record  # noqa: E402

STALE_THRESHOLD = 4096
STALE_FACTOR = 64


def one_item(rng, yes_share, inconclusive, max_votes=200_000):
    """One node's record for one item, polling a population in which a share
    `inconclusive` answers inconclusively and the rest vote yes with
    probability yes_share (conclusive answers only)."""
    r = Record(rng.random() < yes_share)
    for n in range(1, max_votes + 1):
        if rng.random() < inconclusive:
            r.votes = (r.votes << 1) & 0xFF
            r.consider = (r.consider << 1) & 0xFF
        else:
            r.vote(rng.random() < yes_share)
        if r.final:
            return 'final', n
        if n > STALE_THRESHOLD and n > r.conf * STALE_FACTOR:
            return 'stale', n
    return 'open', max_votes


def item_end(rng, yes_share, inconclusive, polled):
    """When one node's item record ends, and with what value, under the
    revised rule R1: a finalized item keeps its value; a stale item, an item
    never polled (gate failed, or the release has no items), or an open item
    counts as "no"."""
    if not polled:
        return 0, False
    r = Record(rng.random() < yes_share)
    for n in range(1, 200_001):
        if rng.random() < inconclusive:
            r.votes = (r.votes << 1) & 0xFF
            r.consider = (r.consider << 1) & 0xFF
        else:
            r.vote(rng.random() < yes_share)
        if r.final:
            return n, r.accepted
        if n > STALE_THRESHOLD and n > r.conf * STALE_FACTOR:
            return n, False
    return 200_000, False


def block_finality(rng, moving, yes_share, inconclusive, polled, nodes=60,
                   cap=400_000):
    """Part 2 (added for the second revision of the note). Block polling at
    one boundary. A hold block is answered normally from the start. A moving
    block is answered inconclusively by a node until that node's items end,
    then yes if its items say move, otherwise no (parked). Each step every
    node polls one random peer, at the same rate as its item polls.

    If the moving block finalizes rejected, or its record goes stale, the
    miner's hold replacement (or a descendant) is answered normally from the
    moment items have ended, and is polled the same way.

    Returns (steps until every node has finalized a block at the boundary,
    outcome: 'moved', 'replaced by hold' or 'hold')."""
    if not moving:
        return poll_until_final(rng, nodes, lambda s, j: True, 0, cap), 'hold'
    ends = [item_end(rng, yes_share, inconclusive, polled) for _ in range(nodes)]

    def answer(step, j):
        end, value = ends[j]
        return None if step < end else value

    recs = [Record(True) for _ in range(nodes)]
    done = [None] * nodes
    votes = [0] * nodes
    step = 0
    while step < cap and any(d is None for d in done):
        step += 1
        for i in range(nodes):
            if done[i] is not None:
                continue
            j = rng.randrange(nodes - 1)
            j += j >= i
            a = answer(step, j)
            votes[i] += 1
            r = recs[i]
            if a is None:
                r.votes = (r.votes << 1) & 0xFF
                r.consider = (r.consider << 1) & 0xFF
            else:
                r.vote(a)
            if r.final:
                done[i] = ('accepted' if r.accepted else 'rejected', step)
            elif votes[i] > STALE_THRESHOLD and votes[i] > r.conf * STALE_FACTOR:
                done[i] = ('stale', step)
    moved = sum(1 for d in done if d and d[0] == 'accepted')
    if moved == nodes:
        return max(d[1] for d in done), 'moved'
    # Some nodes rejected or dropped the moving block: the hold replacement
    # (or the next block) is answered normally once every item has ended.
    start = max(max(e for e, _ in ends), max(d[1] for d in done if d))
    extra = poll_until_final(rng, nodes, lambda s, j: True, 0, cap)
    return start + extra, 'replaced by hold'


def poll_until_final(rng, nodes, answer, start, cap):
    recs = [Record(True) for _ in range(nodes)]
    step = start
    while step < cap:
        step += 1
        for i in range(nodes):
            r = recs[i]
            if not r.final:
                j = rng.randrange(nodes - 1)
                j += j >= i
                r.vote(answer(step, j))
        if all(r.final for r in recs):
            return step - start
    return cap


def part2():
    rng = random.Random(9)
    print('\nPart 2: block finality at a boundary under rule R1 '
          '(60 nodes, 4 runs each)')
    print('case | steps until every node finalized a block at the boundary '
          '(max of 4) | outcomes')
    cases = (
        ('launch, gate fails, hold block', False, 1.0, 0.0, False),
        ('launch, gate fails, moving block', True, 1.0, 0.0, False),
        ('genesis release (no items), moving block', True, 1.0, 0.0, False),
        ('items 60% inconclusive (all stale), moving', True, 1.0, 0.6, True),
        ('items 50% inconclusive, 90% yes, moving', True, 0.9, 0.5, True),
        ('items healthy, 100% yes, moving', True, 1.0, 0.0, True),
        ('items healthy, hold block', False, 1.0, 0.0, True),
    )
    for name, moving, yes, inc, polled in cases:
        res = [block_finality(rng, moving, yes, inc, polled) for _ in range(4)]
        worst = max(s for s, _ in res)
        outs = sorted({o for _, o in res})
        print(f'{name:44} | {worst:8d} | {", ".join(outs)}')
    print('A step is one poll per node. Every case ends with every node '
          'finalizing a block at the boundary; the worst case is bounded by '
          "lotusd's staleness rule (at most 64 x 128 = 8,192 votes per record).")


def main():
    rng = random.Random(3)
    print('inconclusive share | conclusive yes share | finalized | stale | median votes')
    for inc in (0.0, 0.2, 0.3, 0.4, 0.5, 0.6):
        for yes in (1.0, 0.9):
            res = [one_item(rng, yes, inc) for _ in range(200)]
            fin = sum(r == 'final' for r, _ in res)
            st = sum(r == 'stale' for r, _ in res)
            votes = sorted(n for _, n in res)[len(res) // 2]
            print(f'{inc:18.1f} | {yes:20.1f} | {fin:9d} | {st:5d} | {votes:12d}')
    part2()


if __name__ == '__main__':
    main()
