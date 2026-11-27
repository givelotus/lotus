"""The epoch vote's agreement layer, rebuilt as independent yes/no items.

Revised design (lotus-v2-upgrade-mechanisms.md, section 4.6): at a boundary
every node polls three binary Avalanche items keyed by the boundary's parent,
"price up?", "price down?" and "lock in deployment X?". Each node's initial
answer is its own tally. Nodes with no tally (restarted, joined late) answer
inconclusively and still poll. Any combination of finalized items maps to a
valid signal: up and not down -> +1, down and not up -> -1, otherwise hold.

This script reuses the reviewer's VoteRecord model (voterecord_sim.Record: an
8-vote window, more than 6 to agree, finalization at 128) and runs the same
three-way splits that make the old multi-contender design reject every
outcome (multi_contender_sim.py). It reports, per run, whether every node
finalized every item, whether all nodes reached the same signal, and which.

    python3 -I binary_items_sim.py            # default seed 11
    python3 -I binary_items_sim.py 5          # another seed

Qualitative model: uniform stake per node, random pollees, no network delay.
"""
import random
import sys
from collections import Counter

sys.path.insert(0, __file__.rsplit('/', 1)[0])
from voterecord_sim import Record  # noqa: E402
from multi_contender_sim import run as run_multi  # noqa: E402

ITEMS = ('up', 'down', 'lock')


def outcome(final):
    up, down, lock = final
    step = '+1' if up and not down else '-1' if down and not up else 'hold'
    return step + (' lock' if lock else '')


def run(rng, price_shares, lock_share, nodes=60, steps=300_000, no_tally=0.0):
    """price_shares = (up, hold, down) shares of local preferences."""
    pref = rng.choices(('up', 'hold', 'down'), weights=price_shares, k=nodes)
    lock = [rng.random() < lock_share for _ in range(nodes)]
    tallied = [rng.random() >= no_tally for _ in range(nodes)]
    rec = []
    for i in range(nodes):
        init = (pref[i] == 'up', pref[i] == 'down', lock[i])
        rec.append([Record(v) for v in init])
    for _ in range(steps):
        i = rng.randrange(nodes)
        j = rng.randrange(nodes)
        if i == j:
            continue
        for c in range(3):
            r = rec[i][c]
            if r.final:
                continue
            if not tallied[j]:
                r.votes = (r.votes << 1) & 0xFF
                r.consider = (r.consider << 1) & 0xFF
                continue
            r.vote(rec[j][c].accepted)
        if all(r.final for row in rec for r in row):
            break
    unfinal = sum(not r.final for row in rec for r in row)
    signals = Counter(outcome(tuple(r.accepted for r in row)) for row in rec)
    return unfinal, signals


def main():
    seed = int(sys.argv[1]) if len(sys.argv) > 1 else 11
    rng = random.Random(seed)
    cases = (
        ((0.40, 0.35, 0.25), 0.50, 0.0),
        ((0.50, 0.30, 0.20), 0.80, 0.0),
        ((0.34, 0.33, 0.33), 0.50, 0.0),
        ((0.45, 0.10, 0.45), 0.75, 0.0),
        ((0.40, 0.35, 0.25), 0.50, 0.2),
        ((0.34, 0.33, 0.33), 0.75, 0.3),
    )
    print('Binary items (revised design): 4 runs per case')
    print('price prefs (up,hold,down) | lock share | no-tally | '
          'unfinalized records | signals reached by nodes')
    agreed = total = 0
    for shares, lock_share, nt in cases:
        for _ in range(4):
            unfinal, signals = run(rng, shares, lock_share, no_tally=nt)
            total += 1
            agreed += (unfinal == 0 and len(signals) == 1)
            print(f'{shares} | {lock_share:.2f} | {nt:.1f} | {unfinal:3d} | '
                  f'{dict(signals)}')
    print(f'runs in which every node finalized every item and all nodes '
          f'reached one signal: {agreed}/{total}')

    # With the deterministic ballot snapshot, honest nodes compute the same
    # tally; only nodes that missed the snapshot or hold a stale proof set
    # differ. The item then finalizes on the majority view.
    print('\nNear agreement: share of nodes whose tally says "up" '
          '(rest say hold), 20 runs each')
    for up_share in (0.95, 0.90, 0.80, 0.70, 0.60):
        got = Counter()
        for _ in range(20):
            unfinal, signals = run(rng, (up_share, 1 - up_share, 0.0), 0.0)
            got[max(signals, key=signals.get) if unfinal == 0
                and len(signals) == 1 else 'split'] += 1
        print(f'  up {up_share:.2f}: {dict(got)}')

    print('\nOld design for comparison (one contender per outcome, '
          'multi_contender_sim.run): 3-way price split')
    for shares in ((0.40, 0.35, 0.25), (0.34, 0.33, 0.33)):
        for _ in range(2):
            out = run_multi(rng, shares)
            print(f'{shares}: nodes by finalized-accepted contenders '
                  f'{dict(out)}   (() = every contender rejected)')


if __name__ == '__main__':
    main()
