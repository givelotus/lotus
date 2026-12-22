"""D10 issuance calibration: the tables in
docs/lotus/research/plans/lotus-v2-issuance-calibration.md.

Run from the monorepo root (standard library only, a few seconds):

    PYTHONPATH=tools/lotus-v2-reference python3 -m lotus_v2_reference.calibration

Consensus quantities (atoms, work, targets) are exact integers and use the
reference's own bootstrap shift, tail and compact-target codec. The
dollar inputs are labelled estimates and are floats. Nothing here is a
consensus rule or a launch freeze.

Model limits, stated once: blocks arrive exactly every 120 seconds; per-block
work changes once a day along the chosen path instead of every block; the tail
uses the parent's work, as P06 requires, so the first block of each day still
pays the previous day's tail. Burns are a constant amount per year.
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from functools import lru_cache
from math import isqrt, log

from .asert import compact_decode, compact_encode
from .monetary import INT64_MAX, MAX_MONEY, U64, Profile, moving_tail, next_reference

ATOMS_PER_XPI = 10**6
BLOCK_SECONDS = 120
BLOCKS_PER_DAY = 86_400 // BLOCK_SECONDS  # 720
BLOCKS_PER_YEAR = 31_557_600 // BLOCK_SECONDS  # 262,980 (365.25 days)
YEARS = 10
# Placeholder V2 mainnet POW_LIMIT in daemon/lotusd phase6-legacy chainparams
# (00000000ffff...ff). Used only to canonicalise the genesis compact target.
POW_LIMIT = (1 << 224) - 1


@dataclass(frozen=True)
class CostModel:
    """Launch-era mining cost. Every number except the M5 Max hash rate is an
    estimate, not a measurement.

    The discrete-GPU hash rate is not measured. It is scaled from the one
    measured V2 rate, 2.24 GH/s on an Apple M5 Max 40-core GPU
    (daemon/docs/evidence/miner-v2-hashrate.md), by integer-lane throughput: an
    RTX 4090 has 16,384 32-bit lanes at about 2.5 GHz against the M5 Max's
    5,120, and NVIDIA's three-input logic and funnel-shift rotates suit
    BLAKE3's add-xor-rotate rounds. That suggests roughly 11-20 GH/s.
    """

    name: str = "discrete GPU (estimate)"
    gpu_hashes_per_second: float = 15e9  # RTX 4090/5090 class, estimate
    gpu_watts_at_wall: float = 450.0
    gpu_price_usd: float = 1800.0
    gpu_life_years: float = 3.0
    electricity_usd_per_kwh: float = 0.10
    miner_share: float = 0.5  # D11: ~50% miner, ~25% staker, ~25% treasury
    # Break-even price of the tail at the reference fleet. The owner first set
    # 2 dollars, then scaled every issuance amount by 100, which divides the
    # break-even price by 100.
    target_price_usd: float = 0.02

    def gpu_hour_usd(self) -> float:
        power = self.gpu_watts_at_wall / 1000 * self.electricity_usd_per_kwh
        hardware = self.gpu_price_usd / (self.gpu_life_years * 365.25 * 24)
        return power + hardware

    def usd_per_hash(self) -> float:
        return self.gpu_hour_usd() / (self.gpu_hashes_per_second * 3600)

    def breakeven_price(self, work: int, subsidy_atoms: int) -> float:
        """USD/XPI at which the miner's share of `subsidy_atoms` pays for `work`."""
        return work * self.usd_per_hash() / (self.miner_share * subsidy_atoms / ATOMS_PER_XPI)


COST = CostModel()
# Measured hash rate (5 x 30 s mean); power and price are estimates: about
# 120 W at the wall for a GPU-bound Mac Studio-class machine, 2,500 dollars.
# The power draw has not been measured.
M5_MAX = CostModel(name="Apple M5 Max, measured 2.24 GH/s", gpu_hashes_per_second=2.24e9,
                   gpu_watts_at_wall=120.0, gpu_price_usd=2500.0)
SLOW_GPU = replace(COST, name="discrete GPU at 10 GH/s", gpu_hashes_per_second=10e9)
FAST_GPU = replace(COST, name="discrete GPU at 20 GH/s", gpu_hashes_per_second=20e9)


def genesis_target_for(gpus: int, cost: CostModel = COST) -> tuple[int, int]:
    """(compact bits, exact per-block work) for a launch fleet of `gpus` GPUs.

    The compact mantissa rounds the target down, so the exact work is at
    least the fleet's expected hashes per 120-second block.
    """
    hashes = int(gpus * cost.gpu_hashes_per_second * BLOCK_SECONDS)
    bits = compact_encode((1 << 256) // hashes - 1)
    target = compact_decode(bits, POW_LIMIT)
    return bits, (1 << 256) // (target + 1)


def breakeven_tail(work: int, cost: CostModel = COST) -> int:
    """Paper "Reference equilibrium" with zero fees and no bootstrap at the
    reference point: P* x share x T = W x k_e. Rounded down to 1 XPI."""
    xpi = work * cost.usd_per_hash() / (cost.miner_share * cost.target_price_usd)
    return int(xpi) * ATOMS_PER_XPI


@dataclass(frozen=True)
class FixedReference:
    """The anchors of an earlier candidate that paid the tail against the
    genesis work itself. No network has this rule: the candidates that used it
    were replaced on 2026-12-05 by the moving reference. It is kept so that
    the tables of those studies still reproduce."""

    genesis_tail: int
    genesis_work: int
    ref_shift: int = 0


def fixed_reference_tail(anchors: FixedReference, work: int) -> int:
    """The tail of the earlier candidates: isqrt(T_g^2 * work // W_g), with no
    floor and no ceiling."""
    if work <= 0:
        raise ValueError("work must be positive")
    return isqrt(anchors.genesis_tail**2 * work // anchors.genesis_work)


@dataclass(frozen=True)
class Candidate:
    """One parameter set. `launch_gpus` fixes the genesis target and so W_g.
    `reference_gpus` is the fleet at which the tail alone breaks even at the
    target price; T_g follows from the square-root curve through that point.
    `tail_scale` multiplies T_g (a lever: it divides the break-even price)."""

    name: str
    boot_shift: int
    bootstrap0_xpi: int  # B_0 in whole XPI; R_0 = B_0 << boot_shift
    launch_gpus: int
    reference_gpus: int
    tail_scale_num: int = 1
    tail_scale_den: int = 1
    # Explicit values (whole XPI) that replace the derived ones: a reserve that is
    # not B_0 << boot_shift, a chosen T_g, and the P05 index's own tail anchor.
    reserve_xpi: int | None = None
    tail_xpi: int | None = None
    index_tail_xpi: int | None = None
    ref_shift: int = 0  # k_ref; 0 marks an earlier candidate with the fixed reference W_g

    @property
    def reserve0(self) -> int:
        if self.reserve_xpi is not None:
            return self.reserve_xpi * ATOMS_PER_XPI
        return (self.bootstrap0_xpi * ATOMS_PER_XPI) << self.boot_shift

    def genesis(self) -> tuple[int, int, int]:
        """(genesis bits, W_g, T_g)."""
        bits, work = genesis_target_for(self.launch_gpus)
        if self.tail_xpi is not None:
            return bits, work, self.tail_xpi * ATOMS_PER_XPI
        _, reference_work = genesis_target_for(self.reference_gpus)
        reference_tail = breakeven_tail(reference_work)
        tail = isqrt(reference_tail * reference_tail * work // reference_work)
        tail = tail // ATOMS_PER_XPI * ATOMS_PER_XPI
        return bits, work, tail * self.tail_scale_num // self.tail_scale_den

    def profile(self) -> "Profile | FixedReference":
        """The candidate's monetary profile. An earlier candidate with the
        fixed reference has only its two anchors."""
        _, work, tail = self.genesis()
        if not self.ref_shift:
            return FixedReference(tail, work)
        if self.index_tail_xpi is None:
            raise ValueError("a candidate with a moving reference names its index tail")
        return Profile(boot_shift=self.boot_shift, dust_limit=SPEC_DUST_LIMIT,
                       genesis_tail=tail, genesis_work=work, ref_shift=self.ref_shift,
                       index_tail=self.index_tail_xpi * ATOMS_PER_XPI)


# Atom constants as the spec states them today (1 XPI = 10^6 atoms).
SPEC_MIN_FEE_PER_KB = 1_000
SPEC_DUST_LIMIT = 10_000

# Owner decision 2026-12-05, second of the day (research/plans/lotus-monetary-simulation.md,
# section 4c): formula version 2, the tail against a two-year carried average of work
# (k_ref 19); a reserve of exactly 42 trillion XPI, so the first bootstrap payment is
# 10,013,580.322265 XPI; T_g 2,400,000 XPI; the P05 index anchored on 7,000 XPI at W_g.
RECOMMENDED = Candidate("A (working default)", 22, 10_013_580, 1_000, 1_000,
                        reserve_xpi=42_000_000_000_000, tail_xpi=2_400_000,
                        index_tail_xpi=7_000, ref_shift=19)
# The fixed-reference set accepted earlier on 2026-12-05: k_boot 22, B_0 1,000,000 XPI,
# T_g 700 XPI (50/27 of the cost-model tail of 378 XPI). Kept for the fixed-formula studies.
FIXED_2026_12_05 = Candidate("fixed reference (2026-12-05)", 22, 1_000_000, 1_000, 1_000, 50, 27)
PREVIOUS = Candidate("previous (2026-11-18)", 20, 150_000, 1_000, 1_000)
ALT_BIG_TAIL = Candidate("B (larger tail)", 20, 149_000, 1_000, 10_000)
ALT_FAST_BOOT = Candidate("C (faster bootstrap)", 19, 220_000, 1_000, 1_000)
CANDIDATES = (FIXED_2026_12_05, ALT_BIG_TAIL, ALT_FAST_BOOT)
SHIFT_STUDY = (Candidate("k=19", 19, 220_000, 1_000, 1_000), FIXED_2026_12_05,
               Candidate("k=21", 21, 120_000, 1_000, 1_000))


@dataclass(frozen=True)
class AtomConstant:
    name: str
    where: str
    spec_atoms: int
    recommended_atoms: int
    unit: str = ""


# Recommended (awaiting owner sign-off): 100 times the spec's atom counts, so a
# 250-byte payment pays 25,000 atoms, 0.025 XPI, a twentieth of a cent at the
# 0.02-dollar break-even price. These are frozen minimums: policy can raise the
# working value, nothing can lower it, so the low end of "a fraction of a cent"
# leaves room for the price to rise.
FEE_SCALE = 100
RECOMMENDED_MIN_FEE_PER_KB = SPEC_MIN_FEE_PER_KB * FEE_SCALE
ATOM_CONSTANTS = (
    AtomConstant("MIN_FEE_PER_KB", "C14b, P05", SPEC_MIN_FEE_PER_KB, RECOMMENDED_MIN_FEE_PER_KB, "per kB"),
    AtomConstant("minimum fee, 250-byte payment", "C14b", 250, 250 * FEE_SCALE),
    AtomConstant("minimum fee, 2,000-byte transaction", "C14b", 2_000, 2_000 * FEE_SCALE),
    AtomConstant("coinbase byte charge K (about 250 bytes)", "P05", 250, 250 * FEE_SCALE),
    AtomConstant("DUST_LIMIT", "C14c, P05", SPEC_DUST_LIMIT, SPEC_DUST_LIMIT * FEE_SCALE),
    AtomConstant("token-output burn 2 x DUST_LIMIT", "C14a", 2 * SPEC_DUST_LIMIT, 2 * SPEC_DUST_LIMIT * FEE_SCALE),
    # Stake thresholds follow issuance (x100) so their dollar value is kept.
    AtomConstant("Avalanche stake dust (PROOF_DUST_THRESHOLD)", "daemon policy", 10**10, 10**12),
    AtomConstant("Avalanche minimum quorum stake", "daemon policy", 10**12, 10**14),
)


@lru_cache(maxsize=None)
def bootstrap_by_year(reserve0: int, shift: int, years: int = YEARS) -> tuple[int, ...]:
    """Exact cumulative B_n at each year end (P06 recurrence, every block)."""
    reserve, out = reserve0, []
    for _ in range(years):
        for _ in range(BLOCKS_PER_YEAR):
            if reserve == 0:
                break
            reserve -= max(1, reserve >> shift)
        out.append(reserve0 - reserve)
    return tuple(out)


def work_multiple(day: int, final: float, ramp_years: float = 4.0) -> float:
    """Geometric ramp from 1x to `final` x genesis work over `ramp_years`, then flat."""
    ramp_days = ramp_years * 365.25
    return final ** min(1.0, day / ramp_days)


def tail_by_year(profile: "Profile | FixedReference", final_multiple: float, years: int = YEARS) -> tuple[int, ...]:
    """Cumulative tail at each year end for a daily work path, exact per block.

    Every block of day d has work W(d). A block pays F(parent work), so the
    first block of a day pays the previous day's tail (one-block lag)."""
    year_ends = {y * BLOCKS_PER_YEAR: y for y in range(1, years + 1)}
    last = years * BLOCKS_PER_YEAR
    total, out, block, day = 0, [], 0, 0
    prev_work = profile.genesis_work
    if profile.ref_shift:
        # Version 2: block n+1 pays isqrt(T_g^2 W_n // A_n); the average moves every block.
        acc = profile.genesis_work << profile.ref_shift
        paid = profile.genesis_tail
        while block < last:
            work = max(1, int(profile.genesis_work * work_multiple(day, final_multiple)))
            for _ in range(BLOCKS_PER_DAY):
                total += paid
                acc = next_reference(profile, acc, work)
                paid = moving_tail(profile, work, acc)
                block += 1
                if block in year_ends:
                    out.append(total)
                if block == last:
                    break
            day += 1
        return tuple(out)
    while block < last:
        work = max(1, int(profile.genesis_work * work_multiple(day, final_multiple)))
        paid = (fixed_reference_tail(profile, prev_work), fixed_reference_tail(profile, work))
        for i in range(BLOCKS_PER_DAY):
            total += paid[0] if i == 0 else paid[1]
            block += 1
            if block in year_ends:
                out.append(total)
            if block == last:
                break
        prev_work, day = work, day + 1
    return tuple(out)


def bootstrap_at_year(c: Candidate, year: int) -> int:
    """B_n for the first block after `year` years."""
    remaining = c.reserve0 - bootstrap_by_year(c.reserve0, c.boot_shift)[year - 1]
    return max(1, remaining >> c.boot_shift) if remaining else 0


def supply_by_year(c: Candidate, final_multiple: float) -> tuple[int, ...]:
    """Gross supply before burns: bootstrap plus tail, atoms, years 1..10."""
    boot = bootstrap_by_year(c.reserve0, c.boot_shift)
    tail = tail_by_year(c.profile(), final_multiple)
    return tuple(b + t for b, t in zip(boot, tail))


def xpi(atoms: int) -> float:
    return atoms / ATOMS_PER_XPI


def billions(atoms: int) -> str:
    return f"{xpi(atoms) / 1e9:,.2f}"


def _work(c: Candidate, multiple: float) -> int:
    _, work, _ = c.genesis()
    return work * multiple if isinstance(multiple, int) else max(1, int(work * multiple))


def issuance_bound(c: Candidate, years: int, work_multiple: float) -> int:
    """Upper bound on gross issuance after `years`, nothing burned, if no
    block's work exceeds `work_multiple` times the genesis work: the whole
    bootstrap reserve plus the tail at that work in every block. B_n sums to
    R_0 exactly and the tail rises with work, with no cap (P06), so the bound
    is a function of work and no work-independent bound exists."""
    if c.ref_shift:
        # Version 2: the tail is at most T_g * 2^(k_ref / 2) at any work, so the bound is
        # work-independent. Steady work pays T_g: see `steady_issuance`.
        return c.reserve0 + tail_ceiling(c) * years * BLOCKS_PER_YEAR
    tail = fixed_reference_tail(c.profile(), _work(c, work_multiple))
    return c.reserve0 + tail * years * BLOCKS_PER_YEAR


def tail_ceiling(c: Candidate) -> int:
    """Version 2: the largest tail any work sequence can produce, isqrt(T_g^2 << k_ref).

    The carried average A_n is at least W_n / 2^k_ref, so W_n / A_n <= 2^k_ref."""
    if not c.ref_shift:
        raise ValueError("the fixed reference has no tail ceiling")
    _, _, tail = c.genesis()
    return isqrt((tail * tail) << c.ref_shift)


def steady_issuance(c: Candidate, years: int) -> int:
    """Version 2: gross issuance after `years` of steady work: the whole reserve plus T_g per block."""
    _, _, tail = c.genesis()
    return c.reserve0 + tail * years * BLOCKS_PER_YEAR


def leap_allowance(c: Candidate) -> int:
    """Version 2: upper bound on the extra tail from one efficiency gain of any size while
    work is set from outside the tail: 2 ln 2 averaging periods of T_g (section 4c)."""
    _, _, tail = c.genesis()
    return int(2 * log(2) * (1 << c.ref_shift) * tail) + 1


def issuance_crossing_year(c: Candidate, limit: int, work_multiple: float) -> float:
    """Years until `issuance_bound` at that sustained work passes `limit`."""
    tail = fixed_reference_tail(c.profile(), _work(c, work_multiple))
    return (limit - c.reserve0) / (tail * BLOCKS_PER_YEAR)


def largest_sustained_work_within(c: Candidate, years: int, limit: int) -> float:
    """Largest sustained work, in multiples of W_g, whose `years`-year
    issuance bound stays at or below `limit`."""
    _, _, tail = c.genesis()
    return ((limit - c.reserve0) / (years * BLOCKS_PER_YEAR) / tail) ** 2


def work_multiple_where_tail_reaches(c: Candidate, amount: int) -> float:
    """Work, in multiples of W_g, at which one block's tail reaches `amount`."""
    _, _, tail = c.genesis()
    return (amount / tail) ** 2


def range_checks(c: Candidate) -> dict[str, int | float | bool]:
    p = c.profile()
    _, _, tail = c.genesis()
    first = (c.reserve0 >> c.boot_shift) + tail
    numerator_bits = (p.genesis_tail ** 2 * ((1 << 256) - 1)).bit_length()
    if c.ref_shift:
        ceiling = tail_ceiling(c)
        return {
            "R_0 / 2^62": c.reserve0 / MAX_MONEY,
            "R_0 / 2^64": c.reserve0 / (U64 + 1),
            "R_0 fits the 128-bit reserve field": c.reserve0 < (1 << 128),
            "block 1 subsidy B_0 + T_g (XPI)": xpi(first),
            "largest tail at any work (XPI)": xpi(ceiling),
            "largest subsidy within MoneyRange and u64": first + ceiling <= min(U64, MAX_MONEY),
            "tail numerator bits at work 2^256-1": numerator_bits,
            "reference accumulator bits at work 2^256-1": 256 + c.ref_shift,
        }
    return {
        "R_0 / 2^62": c.reserve0 / MAX_MONEY,
        "block 1 subsidy B_0 + T_g (XPI)": xpi(first),
        "block 1 subsidy within MoneyRange and u64": first <= min(U64, MAX_MONEY),
        "work (x W_g) at which one tail reaches 2^62": work_multiple_where_tail_reaches(c, MAX_MONEY),
        "work (x W_g) at which one tail passes u64": work_multiple_where_tail_reaches(c, U64),
        "tail numerator bits at work 2^256-1": numerator_bits,
    }


def equilibrium_gpus(subsidy_atoms: int, cost: CostModel = COST) -> float:
    """GPUs whose cost equals the miner's share of `subsidy_atoms` at the target price."""
    revenue = cost.miner_share * subsidy_atoms / ATOMS_PER_XPI * cost.target_price_usd
    return revenue / (cost.gpu_hour_usd() * BLOCK_SECONDS / 3600)


def hash_rate_sensitivity(c: Candidate = FIXED_2026_12_05):
    """Tail-only break-even price under other cost models, A's anchors fixed.

    Rows: (cost model, break-even at W_g, launch fleet of 1,000 such machines:
    its work, the tail paid at that work, break-even price at that work)."""
    p = c.profile()
    rows = []
    for cost in (COST, SLOW_GPU, FAST_GPU, M5_MAX):
        _, fleet_work = genesis_target_for(c.launch_gpus, cost)
        tail = fixed_reference_tail(p, fleet_work)
        rows.append((cost, cost.breakeven_price(p.genesis_work, p.genesis_tail),
                     fleet_work, tail, cost.breakeven_price(fleet_work, tail)))
    return rows


def burn_rows(c: Candidate, final_multiple: float, usd_per_year: tuple[float, ...]):
    """Net supply at years 4 and 10 with a steady external burn budget at the
    break-even price."""
    gross = supply_by_year(c, final_multiple)
    rows = []
    for usd in usd_per_year:
        burned_per_year = int(usd / COST.target_price_usd * ATOMS_PER_XPI)
        rows.append((usd, gross[3] - 4 * burned_per_year, gross[9] - 10 * burned_per_year))
    return rows


def everyday_fee_burn_xpi_per_year(tx_per_day: int, fee_per_kb: int, bytes_per_tx: int = 250) -> float:
    fee = (bytes_per_tx * fee_per_kb + 999) // 1000
    burned = fee - fee // 2
    return xpi(burned * tx_per_day) * 365.25


# Ratio levers (owner discussion). Each varies one ratio of A.
TAIL_SCALE_LEVER = tuple(
    replace(FIXED_2026_12_05, name=f"T_g x {num}/{den}", tail_scale_num=num, tail_scale_den=den)
    for num, den in ((1, 10), (1, 1), (10, 1)))
# Sustained work levels (multiples of W_g) for the work-dependent bound. 3.3e8
# is about Bitcoin's work per block today against this genesis work.
SUSTAINED_WORK = (1, 16, 64, 256, 1_024, 4_096, 16_384, 3.3e8)


def moving_reference_report() -> list[str]:
    """The working default (formula version 2): its ranges and issuance under steady work."""
    c = RECOMMENDED
    _, work, tail = c.genesis()
    b0 = c.reserve0 >> c.boot_shift
    lines = [f"Working default, formula version 2: k_boot={c.boot_shift}, R_0={xpi(c.reserve0):,.0f} XPI "
             f"({c.reserve0} atoms), first bootstrap payment {xpi(b0):,.6f} XPI ({b0} atoms), "
             f"T_g={xpi(tail):,.0f} XPI, k_ref={c.ref_shift} ({(1 << c.ref_shift) * BLOCK_SECONDS / 31_557_600:.2f} y), "
             f"W_g={work}, P05 index tail {c.index_tail_xpi:,} XPI"]
    for key, value in range_checks(c).items():
        lines.append(f"    {key}: {value:.4g}" if isinstance(value, float) else f"    {key}: {value}")
    lines.append(f"    one efficiency gain of any size adds at most {xpi(leap_allowance(c)) / 1e12:.3f}T XPI of tail")
    for years in (10, 40, 100, 500):
        total = steady_issuance(c, years)
        lines.append(f"    steady work, {years:>3} y: {xpi(total) / 1e12:8.2f}T XPI gross "
                     f"({total / (U64 + 1):6.1%} of 2^64 atoms)")
    for mult, label in ((1, "flat"), (100, "100x")):
        lines.append(f"    gross supply, billion XPI, years 1-{YEARS}, work {label}: "
                     + " ".join(f"{billions(v):>9}" for v in supply_by_year(c, mult)))
    return lines


def report() -> str:
    lines = moving_reference_report()
    lines += ["", "Fixed-reference study (formula version 1), kept as the record behind the earlier values", ""]
    out = lines.append
    usd = COST.target_price_usd
    out(f"Cost model (estimates): {COST.gpu_hashes_per_second / 1e9:.0f} GH/s, "
        f"{COST.gpu_watts_at_wall:.0f} W, ${COST.gpu_price_usd:,.0f} over "
        f"{COST.gpu_life_years:.0f} y, ${COST.electricity_usd_per_kwh:.2f}/kWh -> "
        f"${COST.gpu_hour_usd():.4f} per GPU-hour, ${COST.usd_per_hash() * 1e15:.3f} per 10^15 hashes; "
        f"miner share {COST.miner_share:.0%}, break-even target ${usd:.2f}/XPI")
    out("")
    out("Candidate parameters")
    for c in CANDIDATES:
        bits, work, tail = c.genesis()
        p = c.profile()
        b0 = c.reserve0 >> c.boot_shift
        out(f"  {c.name}: k_boot={c.boot_shift}, B_0={xpi(b0):,.0f} XPI ({b0} atoms), "
            f"R_0={xpi(c.reserve0):,.0f} XPI ({c.reserve0} atoms)")
        out(f"    launch fleet {c.launch_gpus:,} GPUs, tail breaks even at ${usd:.2f} with "
            f"{c.reference_gpus:,} GPUs, genesis bits 0x{bits:08x}, W_g={work} "
            f"({work:.4e} hashes/block)")
        out(f"    T_g={xpi(tail):,.2f} XPI ({tail} atoms), no tail floor or cap")
        out(f"    break-even at W_g: tail only ${COST.breakeven_price(work, tail):.5f}/XPI, "
            f"bootstrap+tail ${COST.breakeven_price(work, b0 + tail):.7f}/XPI")
        out(f"    fleet the subsidy pays for at ${usd:.2f}: launch {equilibrium_gpus(b0 + tail):,.0f} GPUs, "
            f"after 4 y {equilibrium_gpus(bootstrap_at_year(c, 4) + tail):,.0f}, "
            f"tail alone {equilibrium_gpus(tail):,.0f}")
    out("")
    out("Hash-rate sensitivity, A's anchors fixed: tail-only break-even $/XPI")
    for cost, at_wg, fleet_work, tail, at_fleet in hash_rate_sensitivity():
        out(f"  {cost.name:34} ${cost.usd_per_hash() * 1e15:6.2f}/10^15 hashes; at W_g ${at_wg:.4f}; "
            f"1,000-machine fleet work {fleet_work:.3e}, tail {xpi(tail):,.0f} XPI, ${at_fleet:.4f}")
    out("")
    out("Gross supply before burns, billion XPI, end of each year (365.25-day years)")
    for c in CANDIDATES:
        for mult, label in ((1, "flat"), (10, "10x"), (100, "100x")):
            row = supply_by_year(c, mult)
            out(f"  {c.name:22} {label:>4}: " + " ".join(f"{billions(v):>7}" for v in row))
    out("")
    out("Bootstrap shift study (flat work, A's tail): year 1, 2, 4, 6, 10, eventual R_0 (billion XPI)")
    for c in SHIFT_STUDY:
        row = supply_by_year(c, 1)
        half_life = (1 << c.boot_shift) * BLOCK_SECONDS * 0.6931471805599453 / 31_557_600
        out(f"  {c.name:22} B_0={c.bootstrap0_xpi:>7,} half-life {half_life:4.2f} y: "
            + " ".join(billions(row[i]) for i in (0, 1, 3, 5, 9)) + f"  R_0={billions(c.reserve0)}")
    out("")
    out(f"Burn sensitivity, A, flat and 100x work: net billion XPI at years 4 and 10 (burns bought at ${usd:.2f})")
    budgets = (0.0, 1e6, 1e7, 1e8)
    for mult in (1, 100):
        for budget, y4, y10 in burn_rows(FIXED_2026_12_05, mult, budgets):
            out(f"  work {mult:>3}x, burns ${budget / 1e6:>5,.0f}M/yr ({budget / usd / 1e9:>4,.2f}B XPI): "
                f"year 4 {billions(y4)}, year 10 {billions(y10)}")
    p = FIXED_2026_12_05.profile()
    for mult in (1, 10, 100):
        tail = fixed_reference_tail(p, p.genesis_work * mult)
        out(f"  burn that holds supply flat after bootstrap, work {mult:>3}x: "
            f"{xpi(tail) * BLOCKS_PER_YEAR / 1e6:,.1f}M XPI/yr = "
            f"${xpi(tail) * BLOCKS_PER_YEAR * usd / 1e6:,.2f}M/yr")
    for txs in (100_000, 1_000_000, 10_000_000):
        out(f"  minimum-fee burn from {txs:>10,} 250-byte tx/day: spec fee "
            f"{everyday_fee_burn_xpi_per_year(txs, SPEC_MIN_FEE_PER_KB):,.0f} XPI/yr, recommended "
            f"{everyday_fee_burn_xpi_per_year(txs, RECOMMENDED_MIN_FEE_PER_KB):,.0f} XPI/yr")
    out("")
    out(f"Issuance bound by sustained work (whole R_0 + the tail at that work every block, no burns); "
        f"2^62 = {xpi(MAX_MONEY) / 1e12:.3f}T XPI, INT64_MAX = {xpi(INT64_MAX) / 1e12:.3f}T XPI")
    for c in CANDIDATES:
        out(f"  {c.name}: 1,000-year total stays below 2^62 while work stays below "
            f"{largest_sustained_work_within(c, 1_000, MAX_MONEY):,.0f} W_g; at 1,024 W_g, 100,000 y "
            f"{xpi(issuance_bound(c, 100_000, 1_024)) / 1e12:,.1f}T XPI "
            f"({issuance_bound(c, 100_000, 1_024) / INT64_MAX:.1f}x INT64_MAX)")
        for mult in SUSTAINED_WORK:
            w1k = issuance_bound(c, 1_000, mult)
            out(f"    {mult:>12,.6g} W_g: 1,000 y {xpi(w1k) / 1e12:10.3f}T XPI ({w1k / MAX_MONEY:9.1%} of 2^62); "
                f"crosses 2^62 at {issuance_crossing_year(c, MAX_MONEY, mult):,.1f} y, "
                f"INT64_MAX at {issuance_crossing_year(c, INT64_MAX, mult):,.1f} y")
        for key, value in range_checks(c).items():
            out(f"    {key}: {value:.4g}" if isinstance(value, float) else f"    {key}: {value}")
    out("")
    out("Lever: tail size (sets the bootstrap/tail split and the break-even price), A otherwise")
    for c in TAIL_SCALE_LEVER:
        _, work, tail = c.genesis()
        row = supply_by_year(c, 1)
        out(f"  {c.name:14} T_g={xpi(tail):>6,.1f} XPI  B_0/T_g={c.bootstrap0_xpi * ATOMS_PER_XPI / tail:>6,.1f}  "
            f"break-even ${COST.breakeven_price(work, tail):.4f}  year 4 {billions(row[3])}B, "
            f"year 10 {billions(row[9])}B, tail share of year-10 supply {1 - bootstrap_by_year(c.reserve0, c.boot_shift)[9] / row[9]:.1%}, "
            f"1,000-year total inside 2^62 below {largest_sustained_work_within(c, 1_000, MAX_MONEY):,.0f} W_g sustained; "
            f"at 1,024 W_g the 1,000-year total is {issuance_bound(c, 1_000, 1_024) / MAX_MONEY:.0%} of 2^62 "
            f"and crosses 2^62 at {issuance_crossing_year(c, MAX_MONEY, 1_024):,.0f} y")
    out("")
    out(f"Atom constants (1 XPI = 10^6 atoms); dollars at ${usd:.2f}/XPI")
    for k in ATOM_CONSTANTS:
        out(f"  {k.name:46} spec {k.spec_atoms:>17,} atoms {k.unit} = {xpi(k.spec_atoms):,.6g} XPI = "
            f"${xpi(k.spec_atoms) * usd:,.6g}; recommended {k.recommended_atoms:>19,} = "
            f"{xpi(k.recommended_atoms):,.6g} XPI = ${xpi(k.recommended_atoms) * usd:,.6g}")
    return "\n".join(lines)


if __name__ == "__main__":
    print(report())
