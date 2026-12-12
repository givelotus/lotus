#!/usr/bin/env python3
"""What the indexed amounts do when the work per block changes.

Three amounts follow one index (P05): the base rate of the fee floor (the
relay fee rate of a quiet chain is four times it), the rent an output pays per
block, and the dust limit. Each is its launch constant times

    factor = sqrt( (S / S_ref) * (R / W) )

read from the chain tip's monetary state, with R the reference work the tail
subsidy is paid against (the average of work over 2^19 blocks). This script
steps the launch issuance rules block by block from mainnet genesis with the
reference model's own integer functions and prints, for four histories of
work per block, the fee of the standard payment (830 cost units), the rent of
one output for a year, and the dust limit. For comparison it prints the same
amounts under the rule this one replaced, which measured work against the
fixed work of the genesis target (R = W_g for ever).

Each history changes the work per block once, at block 1, and holds it:
steady (no change), 100 times (hardware that does a hundred times the work for
the same energy), 10 times, and a tenth.

Run:  PYTHONPATH=tools/lotus-v2-reference python3 docs/lotus/tools/index_sim.py
"""

from math import isqrt

from lotus_v2_reference import calibration as cal
from lotus_v2_reference import monetary as m

PROFILE = cal.RECOMMENDED.profile()
W_G = PROFILE.genesis_work
E_MIN = PROFILE.ema_min
S_REF = m.index_reference_subsidy(PROFILE)
BLOCKS_PER_YEAR = 365 * 720
PAYMENT_CU = 830
SAMPLES = (("at once", 1), ("1 month", 21_900), ("6 months", 131_400),
           ("2 years", 2 * BLOCKS_PER_YEAR), ("5 years", 5 * BLOCKS_PER_YEAR))
HISTORIES = (("steady work", 1, 1), ("work x 100", 100, 1), ("work x 10", 10, 1),
             ("work / 10", 1, 10))


def fixed_anchor(state: m.MonetaryState, amount: int) -> int:
    """`indexed_amount` rounded up, with the genesis work in place of the reference work."""
    index = m.subsidy_index(state, PROFILE)
    radicand = amount * amount * index.subsidy * W_G // index.work // S_REF
    root = isqrt(radicand)
    return root + (root * root < radicand)


def amounts(state: m.MonetaryState, moving: bool) -> tuple[int, float, int]:
    """(fee of the standard payment, rent of one output for a year, dust limit), in atoms."""
    def indexed(amount):
        return (m.indexed_amount(PROFILE, state, amount, up=True) if moving
                else fixed_anchor(state, amount))
    # The relay rate of a quiet chain: four times the fee floor's base rate.
    rate = m.RELAY_FLOOR_MULTIPLE * max(1, indexed(m.FEE_FLOOR_BASE_PER_KCU))
    rent = max(1, indexed(m.RENT_ATOMS_PER_BLOCK << m.INDEXED_RENT_SHIFT))
    dust = max(1, indexed(PROFILE.dust_limit))
    return (-(-PAYMENT_CU * rate // 1000), rent * BLOCKS_PER_YEAR / (1 << m.INDEXED_RENT_SHIFT),
            dust)


def run(numerator: int, denominator: int):
    """The tip state after each sampled number of blocks at the changed work."""
    work = W_G * numerator // denominator
    reserve, acc = m.LAUNCH_BOOTSTRAP_RESERVE, W_G << PROFILE.ref_shift
    wanted, out = dict((blocks, label) for label, blocks in SAMPLES), []
    for block in range(1, SAMPLES[-1][1] + 1):
        reserve -= m.bootstrap_payment(reserve, PROFILE)
        acc = m.next_reference(PROFILE, acc, work)
        if block in wanted:
            tail = m.moving_tail(PROFILE, work, acc)
            out.append((wanted[block], m.MonetaryState(reserve, tail, work, E_MIN, acc)))
    return out


def main() -> None:
    genesis = m.initialize_genesis(PROFILE, bootstrap_reserve=m.LAUNCH_BOOTSTRAP_RESERVE,
                                   tail_subsidy=PROFILE.genesis_tail, genesis_work=W_G,
                                   ema_block_cost=E_MIN)
    fee, rent, dust = amounts(genesis, True)
    assert (fee, rent, dust) == amounts(genesis, False) == (12_284, BLOCKS_PER_YEAR, 10_000)
    print(f"At genesis: payment {fee} atoms, rent {rent:,.0f} atoms per output-year, "
          f"dust {dust} atoms (1 XPI = 1,000,000 atoms).\n")
    for name, numerator, denominator in HISTORIES:
        print(f"{name}")
        print(f"  {'':9} {'subsidy':>11} {'R / W':>7} | "
              f"{'moving reference':^29} | {'fixed anchor':^29}")
        print(f"  {'after':9} {'XPI':>11} {'':>7} | {'payment':>8} {'rent/year':>11} {'dust':>6} | "
              f"{'payment':>8} {'rent/year':>11} {'dust':>6}")
        for label, state in run(numerator, denominator):
            subsidy = m.subsidy_index(state, PROFILE).subsidy
            ratio = (state.ref_work_acc >> PROFILE.ref_shift) / state.prev_work
            a, b = amounts(state, True), amounts(state, False)
            print(f"  {label:9} {subsidy / 1e6:>11,.0f} {ratio:>7.3f} | "
                  f"{a[0]:>8,} {a[1]:>11,.0f} {a[2]:>6,} | {b[0]:>8,} {b[1]:>11,.0f} {b[2]:>6,}")
        print()


if __name__ == "__main__":
    main()
