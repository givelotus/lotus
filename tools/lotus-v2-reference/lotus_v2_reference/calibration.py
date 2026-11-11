"""D10 issuance calibration: the tables in
docs/lotus-v2/research/plans/lotus-v2-issuance-calibration.md.

Run from the monorepo root (standard library only, a few seconds):

    PYTHONPATH=tools/lotus-v2-reference python3 -m lotus_v2_reference.calibration

Consensus quantities (atoms, work, targets) are exact integers and use the
reference's own bootstrap shift, absolute tail and compact-target codec. The
dollar inputs are labelled estimates, not measurements, and are floats. Nothing
here is a consensus rule or a launch freeze.

Model limits, stated once: blocks arrive exactly every 120 seconds; per-block
work changes once a day along the chosen path instead of every block; the tail
uses the parent's work, as P06 requires, so the first block of each day still
pays the previous day's tail. Burns are a constant amount per year.
"""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from math import isqrt

from .asert import compact_decode, compact_encode
from .monetary import MAX_MONEY, U64, Profile, absolute_tail, money_limited_subsidy

ATOMS_PER_XPI = 10**9
BLOCK_SECONDS = 120
BLOCKS_PER_DAY = 86_400 // BLOCK_SECONDS  # 720
BLOCKS_PER_YEAR = 31_557_600 // BLOCK_SECONDS  # 262,980 (365.25 days)
YEARS = 10
# Placeholder V2 mainnet POW_LIMIT in daemon/lotusd phase6-legacy chainparams
# (00000000ffff...ff). Used only to canonicalise the genesis compact target.
POW_LIMIT = (1 << 224) - 1


@dataclass(frozen=True)
class CostModel:
    """Launch-era GPU mining cost. Every number is an estimate, not a measurement.

    No V2 BLAKE3 hash rate has been measured: the miner's V2 OpenCL kernel has
    passed CPU/GPU parity tests only (miner/V2-MINING.md). The hash rate below
    scales published Alephium BLAKE3 GPU rates (about seven compressions per
    hash) to the four compressions of a P04 nonce (two for WorkHash, two for
    BlockID; BodyHash is computed once per batch).
    """

    gpu_hashes_per_second: float = 15e9  # RTX 4090/5090 class, estimate
    gpu_watts_at_wall: float = 450.0
    gpu_price_usd: float = 1800.0
    gpu_life_years: float = 3.0
    electricity_usd_per_kwh: float = 0.10
    miner_share: float = 0.5  # D11: ~50% miner, ~25% staker, ~25% treasury
    target_price_usd: float = 2.0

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
    reference point: P* x share x T = W x k_e. Rounded down to 0.01 XPI."""
    xpi = work * cost.usd_per_hash() / (cost.miner_share * cost.target_price_usd)
    cent = ATOMS_PER_XPI // 100
    return int(xpi * ATOMS_PER_XPI) // cent * cent


@dataclass(frozen=True)
class Candidate:
    """One parameter set. `launch_gpus` fixes the genesis target and so W_g.
    `reference_gpus` is the fleet at which the tail alone breaks even at the
    target price; T_g follows from the square-root curve through that point."""

    name: str
    boot_shift: int
    bootstrap0_xpi: int  # B_0 in whole XPI; R_0 = B_0 << boot_shift
    launch_gpus: int
    reference_gpus: int
    tail_min_divisor: int = 4  # T_min = T_g / 4: floor binds below W_g / 16
    tail_max_multiple: int = 32  # T_max = 32 T_g: cap binds above 1024 W_g

    @property
    def reserve0(self) -> int:
        return (self.bootstrap0_xpi * ATOMS_PER_XPI) << self.boot_shift

    def genesis(self) -> tuple[int, int, int]:
        """(genesis bits, W_g, T_g)."""
        bits, work = genesis_target_for(self.launch_gpus)
        _, reference_work = genesis_target_for(self.reference_gpus)
        reference_tail = breakeven_tail(reference_work)
        tail = isqrt(reference_tail * reference_tail * work // reference_work)
        cent = ATOMS_PER_XPI // 100
        return bits, work, tail // cent * cent

    def profile(self) -> Profile:
        _, work, tail = self.genesis()
        # Resource fields do not affect issuance. The reference Profile still
        # pins the pre-rescale P05 byte-fee constant, so it is passed here;
        # MIN_FEE_PER_KB below is the rescaled value used for fee arithmetic.
        return Profile(boot_shift=self.boot_shift, tx_knee_shift=17, ema_shift=10,
                       ema_min=0, linear_shift=64, quad_shift=64,
                       tail_min=tail // self.tail_min_divisor,
                       tail_max=tail * self.tail_max_multiple,
                       dust_limit=DUST_LIMIT, min_fee_per_kb=1000,
                       genesis_tail=tail, genesis_work=work)


# Rescaled atom-denominated constants (10^6 -> 10^9 atoms per XPI).
MIN_FEE_PER_KB = 1_000_000
DUST_LIMIT = 546_000

RECOMMENDED = Candidate("A (recommended)", 20, 1_500, 1_000, 1_000)
ALT_BIG_TAIL = Candidate("B (larger tail)", 20, 1_490, 1_000, 10_000)
ALT_FAST_BOOT = Candidate("C (faster bootstrap)", 19, 2_200, 1_000, 1_000)
CANDIDATES = (RECOMMENDED, ALT_BIG_TAIL, ALT_FAST_BOOT)
SHIFT_STUDY = (Candidate("k=19", 19, 2_200, 1_000, 1_000), RECOMMENDED,
               Candidate("k=21", 21, 1_200, 1_000, 1_000))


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


def tail_by_year(profile: Profile, final_multiple: float, years: int = YEARS) -> tuple[int, ...]:
    """Cumulative tail at each year end for a daily work path, exact per block.

    Every block of day d has work W(d). A block pays F(parent work), so the
    first block of a day pays the previous day's tail (one-block lag)."""
    year_ends = {y * BLOCKS_PER_YEAR: y for y in range(1, years + 1)}
    last = years * BLOCKS_PER_YEAR
    total, out, block, day = 0, [], 0, 0
    prev_work = profile.genesis_work
    while block < last:
        work = max(1, int(profile.genesis_work * work_multiple(day, final_multiple)))
        paid = (absolute_tail(profile, prev_work), absolute_tail(profile, work))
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


def millions(atoms: int) -> str:
    return f"{xpi(atoms) / 1e6:,.1f}"


def years_to_cap_at_tail_max(c: Candidate) -> float:
    """Years from the end of bootstrap until gross issuance reaches 2^62 with
    the tail pinned at T_max and nothing burned."""
    p = c.profile()
    return (MAX_MONEY - c.reserve0) / (p.tail_max * BLOCKS_PER_YEAR)


def cap_clamp_demo(c: Candidate) -> list[tuple[int, int]]:
    """Exact steps near the limit: (native supply before, subsidy paid)."""
    p = c.profile()
    supply = MAX_MONEY - 2 * p.tail_max - p.tail_max // 2
    rows = []
    for _ in range(4):
        paid = money_limited_subsidy(supply, 0, p.tail_max)
        rows.append((supply, paid))
        supply += paid
    return rows


def money_limit_checks(c: Candidate) -> dict[str, int | float | bool]:
    p = c.profile()
    worst10 = c.reserve0 + p.tail_max * YEARS * BLOCKS_PER_YEAR
    numerator_bits = (p.genesis_tail ** 2 * ((1 << 256) - 1)).bit_length()
    return {
        "R_0 / 2^62": c.reserve0 / MAX_MONEY,
        "B_0 + T_max fits u64 and 2^62": (c.reserve0 >> c.boot_shift) + p.tail_max <= min(U64, MAX_MONEY),
        "max subsidy per block (XPI)": xpi((c.reserve0 >> c.boot_shift) + p.tail_max),
        "10-year worst case at T_max, no burns / 2^62": worst10 / MAX_MONEY,
        "tail numerator bits at work 2^256-1": numerator_bits,
        "years at T_max after bootstrap to reach 2^62": years_to_cap_at_tail_max(c),
    }


def equilibrium_gpus(subsidy_atoms: int, cost: CostModel = COST) -> float:
    """GPUs whose cost equals the miner's share of `subsidy_atoms` at the target price."""
    revenue = cost.miner_share * subsidy_atoms / ATOMS_PER_XPI * cost.target_price_usd
    return revenue / (cost.gpu_hour_usd() * BLOCK_SECONDS / 3600)


def burn_rows(c: Candidate, final_multiple: float, usd_per_year: tuple[float, ...]):
    """Net supply at years 4 and 10 with a steady external burn budget at $2."""
    gross = supply_by_year(c, final_multiple)
    rows = []
    for usd in usd_per_year:
        burned_per_year = int(usd / COST.target_price_usd * ATOMS_PER_XPI)
        rows.append((usd, gross[3] - 4 * burned_per_year, gross[9] - 10 * burned_per_year))
    return rows


def everyday_fee_burn_xpi_per_year(tx_per_day: int, bytes_per_tx: int = 250) -> float:
    fee = (bytes_per_tx * MIN_FEE_PER_KB + 999) // 1000
    burned = fee - fee // 2
    return xpi(burned * tx_per_day) * 365.25


def report() -> str:
    lines = []
    out = lines.append
    out(f"Cost model (estimates): {COST.gpu_hashes_per_second / 1e9:.0f} GH/s, "
        f"{COST.gpu_watts_at_wall:.0f} W, ${COST.gpu_price_usd:,.0f} over "
        f"{COST.gpu_life_years:.0f} y, ${COST.electricity_usd_per_kwh:.2f}/kWh -> "
        f"${COST.gpu_hour_usd():.4f} per GPU-hour, ${COST.usd_per_hash() * 1e15:.3f} per 10^15 hashes; "
        f"miner share {COST.miner_share:.0%}, target ${COST.target_price_usd:.2f}/XPI")
    out("")
    out("Candidate parameters")
    for c in CANDIDATES:
        bits, work, tail = c.genesis()
        p = c.profile()
        b0 = c.reserve0 >> c.boot_shift
        out(f"  {c.name}: k_boot={c.boot_shift}, B_0={xpi(b0):,.0f} XPI ({b0} atoms), "
            f"R_0={xpi(c.reserve0):,.0f} XPI ({c.reserve0} atoms)")
        out(f"    launch fleet {c.launch_gpus:,} GPUs, tail breaks even at $2 with "
            f"{c.reference_gpus:,} GPUs, genesis bits 0x{bits:08x}, W_g={work} "
            f"({work:.4e} hashes/block)")
        out(f"    T_g={xpi(tail):.2f} XPI ({tail} atoms), T_min={xpi(p.tail_min):.4f} XPI "
            f"({p.tail_min}), T_max={xpi(p.tail_max):.2f} XPI ({p.tail_max})")
        out(f"    break-even at W_g: tail only ${COST.breakeven_price(work, tail):.3f}/XPI, "
            f"bootstrap+tail ${COST.breakeven_price(work, b0 + tail):.5f}/XPI; "
            f"tail-only equilibrium at $2 = {c.reference_gpus:,} GPUs")
        out(f"    fleet the subsidy pays for at $2: launch {equilibrium_gpus(b0 + tail):,.0f} GPUs, "
            f"after 4 y {equilibrium_gpus(bootstrap_at_year(c, 4) + tail):,.0f}, "
            f"tail alone {equilibrium_gpus(tail):,.0f}")
    out("")
    out("Gross supply before burns, million XPI, end of each year (365.25-day years)")
    for c in CANDIDATES:
        for mult, label in ((1, "flat"), (10, "10x"), (100, "100x")):
            row = supply_by_year(c, mult)
            out(f"  {c.name:22} {label:>4}: " + " ".join(f"{millions(v):>8}" for v in row))
    out("")
    out("Bootstrap shift study (flat work, recommended tail): year 1, 2, 4, 6, 10, eventual R_0 (million XPI)")
    for c in SHIFT_STUDY:
        row = supply_by_year(c, 1)
        half_life = (1 << c.boot_shift) * BLOCK_SECONDS * 0.6931471805599453 / 31_557_600
        out(f"  {c.name:16} B_0={c.bootstrap0_xpi:>5,} half-life {half_life:4.2f} y: "
            + " ".join(millions(row[i]) for i in (0, 1, 3, 5, 9)) + f"  R_0={millions(c.reserve0)}")
    out("")
    out("Burn sensitivity, recommended set, flat and 100x work: net million XPI at years 4 and 10")
    budgets = (0.0, 1e6, 1e7, 1e8)
    for mult in (1, 100):
        for usd, y4, y10 in burn_rows(RECOMMENDED, mult, budgets):
            out(f"  work {mult:>3}x, burns ${usd / 1e6:>5,.0f}M/yr ({usd / 2 / 1e6:>4,.1f}M XPI): "
                f"year 4 {millions(y4)}, year 10 {millions(y10)}")
    p = RECOMMENDED.profile()
    for mult in (1, 10, 100):
        tail = absolute_tail(p, p.genesis_work * mult)
        out(f"  burn that holds supply flat after bootstrap, work {mult:>3}x: "
            f"{xpi(tail) * BLOCKS_PER_YEAR / 1e6:,.2f}M XPI/yr = "
            f"${xpi(tail) * BLOCKS_PER_YEAR * COST.target_price_usd / 1e6:,.2f}M/yr at $2")
    for txs in (100_000, 1_000_000, 10_000_000):
        out(f"  minimum-fee burn from {txs:>10,} 250-byte tx/day: "
            f"{everyday_fee_burn_xpi_per_year(txs):,.0f} XPI/yr")
    out("")
    out("Money limit 2^62 atoms = 4,611,686,018.427387904 XPI")
    for c in CANDIDATES:
        out(f"  {c.name}:")
        for key, value in money_limit_checks(c).items():
            out(f"    {key}: {value:.4f}" if isinstance(value, float) else f"    {key}: {value}")
    out("  clamp demo (recommended, supply near the limit, tail at T_max):")
    for supply, paid in cap_clamp_demo(RECOMMENDED):
        out(f"    supply {supply}  headroom {MAX_MONEY - supply}  paid {paid}")
    return "\n".join(lines)


if __name__ == "__main__":
    print(report())
