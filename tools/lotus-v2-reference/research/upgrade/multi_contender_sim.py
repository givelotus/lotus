"""k mutually exclusive contenders polled as independent Avalanche items
(the TreasuryContenderCache / StakeContenderCache pattern). Each node starts
accepting only its own preferred outcome and answers with its current state.
Reports, per run, how many nodes end with 0, 1 or >1 finalized-accepted
contenders, and which. Also models a share of nodes with no tally, whose
answers are inconclusive (getVoteStatus == -2)."""
import random, sys
from collections import Counter
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from voterecord_sim import Record

def run(rng, shares, nodes=60, steps=200_000, no_tally=0.0):
    k = len(shares)
    pref = rng.choices(range(k), weights=shares, k=nodes)
    tallied = [rng.random() >= no_tally for _ in range(nodes)]
    rec = [[Record(pref[i] == c) for c in range(k)] for i in range(nodes)]
    for _ in range(steps):
        i = rng.randrange(nodes); j = rng.randrange(nodes)
        if i == j:
            continue
        for c in range(k):
            r = rec[i][c]
            if r.final:
                continue
            if not tallied[j]:
                # inconclusive answer: consider bit 0
                r.votes = (r.votes << 1) & 0xFF
                r.consider = (r.consider << 1) & 0xFF
                continue
            r.vote(rec[j][c].accepted)
    out = Counter()
    for i in range(nodes):
        acc = tuple(c for c in range(k) if rec[i][c].final and rec[i][c].accepted)
        out[acc] += 1
    return out

if __name__ == '__main__':
    rng = random.Random(7)
    for shares, nt in (((0.4, 0.35, 0.25), 0.0), ((0.5, 0.3, 0.2), 0.0),
                       ((0.34, 0.33, 0.33), 0.0), ((0.6, 0.4), 0.2)):
        for _ in range(4):
            print(shares, 'no_tally', nt, dict(run(rng, shares, no_tally=nt)))
