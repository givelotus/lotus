"""Price ordinary native keyhash consolidations and candidate savings."""

from collections import Counter
from dataclasses import dataclass, replace
from functools import cache

import gen_fee_vectors as vectors
from lotus_v2_reference import calibration, monetary, resources


PROFILE = vectors.PROFILE
SCHEDULE = resources.APPROVED
MAX_INPUTS = vectors.TX_PROFILE.max_inputs
COIN_LENGTH = resources.NATIVE.coin_length
COIN_WORK = SCHEDULE.coin_read + SCHEDULE.coin_byte * COIN_LENGTH + SCHEDULE.state_key(COIN_LENGTH)
CALIBRATION_INDEX = monetary.FeeIndex(PROFILE.genesis_tail, PROFILE.genesis_work)
LAUNCH_INDEX = monetary.FeeIndex(
    monetary.bootstrap_payment(calibration.RECOMMENDED.reserve0, PROFILE) + PROFILE.genesis_tail,
    PROFILE.genesis_work,
)
HIGH_WORK_INDEX = monetary.FeeIndex(4 * PROFILE.genesis_tail, 16 * PROFILE.genesis_work)


@dataclass(frozen=True)
class Scenario:
    name: str
    cu_index: monetary.FeeIndex
    byte_index: monetary.FeeIndex
    ema: int = PROFILE.ema_min
    base: int = 0


QUIET = Scenario("calibration", CALIBRATION_INDEX, CALIBRATION_INDEX)
LAUNCH = Scenario("block 1", LAUNCH_INDEX, LAUNCH_INDEX)
HIGH_WORK = Scenario("post-bootstrap, 16x genesis work", HIGH_WORK_INDEX, HIGH_WORK_INDEX)
CONGESTED = replace(QUIET, name="sustained high load", ema=4 * PROFILE.ema_min,
                    base=vectors.DESIGN_BASE)
SCHEMES = ("current", "shared", "batch", "no-input-knee")
SHARED_REFERENCE_BYTES = 2
# Illustrative allowance for a direct shared signature reference and key
# comparison. This is a sensitivity input, pending node-path calibration.
SHARED_REFERENCE_WORK = 32
# Published resource calibration's optimistic 8,192-entry batch measurement,
# expressed in cu with the same margin as the individual signature schedule.
BATCH_SIGNATURE_WORK = resources.ENVELOPE.weight(resources.MEASURED_NS["bip340_batch_8192"])


@dataclass(frozen=True)
class Quote:
    size: int
    linear: int
    cost: int
    fee: int


@cache
def quote(count: int, scheme: str, scenario: Scenario) -> Quote:
    if not 1 <= count <= MAX_INPUTS:
        raise ValueError(f"one transaction must have 1 to {MAX_INPUTS} inputs")
    if scheme not in SCHEMES:
        raise ValueError(f"unknown scheme: {scheme}")
    tx = resources.payment(count, 1, template="keyhash")
    if scheme == "shared":
        leader = tx.inputs[0]
        witness = leader.witnesses[0]
        reference = replace(
            witness,
            arguments=(SHARED_REFERENCE_BYTES, *witness.arguments[1:]),
            invocation=witness.invocation - resources.SIG_BIP340 + SHARED_REFERENCE_WORK,
        )
        follower = replace(leader, witnesses=(reference,))
        tx = replace(tx, inputs=(leader,) + (follower,) * (count - 1))

    linear = resources.linear_cost(tx, SCHEDULE)
    if scheme == "batch":
        linear -= count * (resources.SIG_BIP340 - BATCH_SIGNATURE_WORK)
    cost = monetary.transaction_cost(linear, PROFILE)
    if scheme == "no-input-knee":
        # Keep the first input and the output in the knee.
        solo = resources.payment(1, 1, template="keyhash")
        knee_base = resources.linear_cost(solo, SCHEDULE)
        cost = linear + ((knee_base * knee_base) >> PROFILE.tx_knee_shift)

    byte_fee = monetary.indexed_byte_fee(tx.wire, scenario.byte_index, PROFILE)
    share = vectors.wallet_cu_share(cost, scenario.ema, scenario.cu_index, scenario.base)["cu_share"]
    return Quote(tx.wire, linear, cost, max(byte_fee, share))


def dust(index: monetary.FeeIndex) -> int:
    # Use the same lagged index for both rails and the base EMA, so the
    # consensus output minimum does not respond to short-term congestion.
    return quote(1, "current", Scenario("dust", index, index)).fee


def cheapest_chunks(count: int, scheme: str, scenario: Scenario) -> tuple[int, tuple[int, ...]]:
    """Optimize independent one-output sweeps using the same fee snapshot."""
    if count < 1:
        raise ValueError("sweep needs at least one coin")
    fees = [quote(n, scheme, scenario).fee for n in range(1, min(count, MAX_INPUTS) + 1)]
    best = [0] * (count + 1)
    last = [0] * (count + 1)
    for total in range(1, count + 1):
        best[total], last[total] = min(
            (best[total - size] + fee, size)
            for size, fee in enumerate(fees[:total], 1)
        )
    parts = []
    remaining = count
    while remaining:
        parts.append(last[remaining])
        remaining -= last[remaining]
    return best[count], tuple(sorted(parts))


def summarize(parts: tuple[int, ...]) -> str:
    return " + ".join(
        f"{repetitions}×{size}" for size, repetitions in Counter(parts).items()
    )


def report() -> None:
    for scenario in (QUIET, LAUNCH, HIGH_WORK, CONGESTED):
        minimum = dust(scenario.byte_index)
        solo = quote(1, "current", scenario).fee
        print(f"\n{scenario.name}: dust {minimum:,} atoms, reference spend {solo:,} atoms")
        print("| Coins | Scheme | One tx (atoms/coin) |"
              " Fee-minimizing chunks | Chunk fees (atoms/coin) |")
        print("| ---: | --- | ---: | --- | ---: |")
        for count in (10, 100, 1_000):
            for scheme in SCHEMES:
                total, parts = cheapest_chunks(count, scheme, scenario)
                single = (f"{quote(count, scheme, scenario).fee / count:,.2f}"
                          if count <= MAX_INPUTS else "over input limit")
                print(f"| {count:,} | {scheme} | {single} |"
                      f" {summarize(parts)} | {total / count:,.2f} |")

    print("\nFinal merge after the shown calibration chunks, at ordinary signature prices:")
    for scheme in ("current", "shared"):
        for count in (10, 100, 1_000):
            subtotal, parts = cheapest_chunks(count, scheme, QUIET)
            # Spend one output from each chunk. The shown layouts have at most
            # 256 outputs, so the second stage fits in one transaction.
            merge_fee = quote(len(parts), "current", QUIET).fee if len(parts) > 1 else 0
            print(f"{scheme}, {count:,} coins: {len(parts)} first-stage output(s),"
                  f" {merge_fee:,} extra atoms, {(merge_fee + subtotal) / count:,.2f} atoms/coin")

    for scenario in (QUIET, LAUNCH, HIGH_WORK, CONGESTED):
        minimum = dust(scenario.byte_index)
        for scheme in ("current", "shared"):
            needed = next(
                (size for size in range(1, MAX_INPUTS + 1)
                 if size * minimum - quote(size, scheme, scenario).fee >= minimum),
                None,
            )
            print(f"{scenario.name}, {scheme}: first viable dust chunk = {needed}")

    print(f"\nRetained coin work per input: {COIN_WORK} cu")
    for count in (1, 2, 10, 100, 256):
        before, after = (quote(count, scheme, QUIET) for scheme in ("current", "shared"))
        print(f"{count} inputs: {before.size:,} -> {after.size:,} bytes;"
              f" L {before.linear:,} -> {after.linear:,} cu;"
              f" cost {before.cost:,} -> {after.cost:,} cu")


if __name__ == "__main__":
    report()
