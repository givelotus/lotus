"""Model of lotusd avalanche::VoteRecord (src/avalanche/voterecord.cpp at fd10cf77a7).

A vote record keeps the last 8 votes. A response is a conclusive round when more
than 6 of the last 8 agree. An agreeing round raises confidence by one; a
disagreeing round flips the state and resets confidence. Finalization at 128.

Part 1: one node polling a population in which a share `u` votes "no" (for
example, upgraded stakers rejecting a block that breaks a locked-in rule).
Reports, for a node that starts accepting the block (non-upgraded) and one that
starts rejecting it (upgraded), how often each ends finalized "no" and the
median number of votes needed.

Part 2: two mutually exclusive contenders polled as independent items, as the
treasury/stake contender caches do. Each node starts accepting only its own
preference; answers follow its current state. Counts runs in which both, one,
or neither contender finalizes accepted at a sample node.
"""
import random
import statistics
import sys

FINAL = 128


class Record:
    def __init__(self, accepted):
        self.votes = 0
        self.consider = 0
        self.accepted = accepted
        self.conf = 0
        self.final = False

    def vote(self, yes):
        self.votes = ((self.votes << 1) | int(yes)) & 0xFF
        self.consider = ((self.consider << 1) | 1) & 0xFF
        y = bin(self.votes & self.consider).count("1") > 6
        n = bin(~self.votes & self.consider & 0xFF).count("1") > 6
        if not (y or n):
            return
        if self.accepted == y:
            self.conf += 1
            if self.conf >= FINAL:
                self.final = True
        else:
            self.accepted = y
            self.conf = 0


def part1(rng, trials=200, cap=60_000):
    print("u_no  start   P(final no)  median votes")
    for u in (0.55, 0.6, 0.67, 0.75, 0.8, 0.875, 0.95):
        for start_accepted in (True, False):
            outcomes, counts = [], []
            for _ in range(trials):
                r = Record(start_accepted)
                k = 0
                while not r.final and k < cap:
                    r.vote(rng.random() >= u)
                    k += 1
                outcomes.append(r.final and not r.accepted)
                counts.append(k)
            print(f"{u:5.3f} {'acc' if start_accepted else 'rej':5}  "
                  f"{sum(outcomes)/trials:10.3f}  {statistics.median(counts):10.0f}")


def part2(rng, nodes=60, share_a=0.5, runs=8, steps=120_000):
    both = one = neither = 0
    for _ in range(runs):
        pref = [rng.random() < share_a for _ in range(nodes)]
        # rec[i][c]: node i's record for contender c (0 = A, 1 = B)
        rec = [[Record(p), Record(not p)] for p in pref]
        for _ in range(steps):
            i = rng.randrange(nodes)
            j = rng.randrange(nodes)
            if i == j:
                continue
            for c in (0, 1):
                if not rec[i][c].final:
                    rec[i][c].vote(rec[j][c].accepted)
            if all(r.final for r in rec[i]):
                pass
        a = sum(rec[k][0].final and rec[k][0].accepted for k in range(nodes))
        b = sum(rec[k][1].final and rec[k][1].accepted for k in range(nodes))
        # classify at node level: a node with both finalized accepted
        nb = sum((rec[k][0].final and rec[k][0].accepted) and
                 (rec[k][1].final and rec[k][1].accepted) for k in range(nodes))
        nn = sum(not (rec[k][0].final and rec[k][0].accepted) and
                 not (rec[k][1].final and rec[k][1].accepted) for k in range(nodes))
        both += nb
        neither += nn
        print(f"   run: nodes finalized-accept A={a} B={b} of {nodes}")
        one += nodes - nb - nn
    total = runs * nodes
    print(f"share_a={share_a}: node-outcomes both={both/total:.3f} "
          f"one={one/total:.3f} neither={neither/total:.3f}")


if __name__ == "__main__":
    rng = random.Random(int(sys.argv[1]) if len(sys.argv) > 1 else 1)
    part1(rng)
    for s in (0.5, 0.6, 0.8):
        part2(rng, share_a=s)
