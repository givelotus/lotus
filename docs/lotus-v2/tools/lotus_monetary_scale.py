"""Absolute scale of the Lotus monetary constants against the 64-bit limits.

Scaling (B_0, T_g) by lambda rescales every XPI amount by lambda and every
price by 1/lambda and changes nothing else (checked below by running the
simulation at two scales). So the supply paths of one scale give every scale.

1. `arithmetic_audit` bounds every consensus intermediate for a constant set.
2. `supply_paths` runs the long-horizon stress: fast adoption to each user
   ceiling, then 100 and 500 years, under baseline hardware and under forced
   extra efficiency leaps of 100x and 1,000x, with no explicit burns. Hardware
   is taken as mature after its priors' bounded gains; one row adds a residual
   2%/yr decline in hash cost for the whole horizon.
3. `scale_table` reports cumulative minted atoms as a share of 2^62 and 2^64 - 1
   and the year each is crossed, for each lambda.

Run: python3 docs/lotus-v2/tools/lotus_monetary_scale.py     (about two minutes)
Writes research/monetary-sim/scale.json. Deterministic.
"""

from __future__ import annotations

import json
import math

import numpy as np

import lotus_monetary_sim as sim
from lotus_monetary_sim import ATOMS, MAX_MONEY, U64, Consensus

CEILINGS = (1e8, 1e9, 8e9)
# name: (forced extra efficiency leap, residual cost decline per year once hardware is mature)
STRESS = {"baseline": (1.0, 0.0), "100x leap": (100.0, 0.0), "1,000x leap": (1000.0, 0.0),
          "1,000x leap + 2%/yr": (1000.0, 0.02)}
LAMBDAS = (0.01, 0.1, 1.0, 10.0, 80.0 / 3.0)
BITCOIN_WORK = 3.3e8  # Bitcoin's per-block work today, in units of this W_g (P06)


def arithmetic_audit(c: Consensus, max_work_ratio: float) -> dict:
    """Bit widths of the consensus intermediates at per-block work up to
    max_work_ratio x W_g. Every bound is exact integer arithmetic."""
    work = int(max_work_ratio * c.wg)
    tail = sim.tail_exact(c, work)
    sub = max(1, c.r0 >> c.k_boot) + tail
    x_max = (1 << 96) - 1  # P05: X < 2^96 for every block below 2^64 cu
    return {
        "R_0 atoms": c.r0, "R_0 / 2^62": c.r0 / MAX_MONEY, "R_0 fits u64": c.r0 <= U64,
        "R_0 <= MAX_MONEY": c.r0 <= MAX_MONEY,
        "block-1 subsidy <= MAX_MONEY": (c.r0 >> c.k_boot) + c.tg <= MAX_MONEY,
        "tail numerator bits at 2^256 work (limit 384)": (c.tg * c.tg * ((1 << 256) - 1)).bit_length(),
        "tail at max work (atoms)": tail, "tail / 2^62": tail / MAX_MONEY,
        "work ratio at which tail = 2^62": (MAX_MONEY / c.tg) ** 2,
        "work ratio at which tail = 2^64": ((U64 + 1) / c.tg) ** 2,
        "subsidy bits at max work (limit 64)": sub.bit_length(),
        "L_tx radicand bits at X = 2^96, max subsidy (limit 384)":
            (x_max * x_max * U64 * c.wg).bit_length(),
        "byte-fee radicand bits, 1 MB tx (limit 384)":
            ((10**6) ** 2 * U64 * c.wg).bit_length(),
        "Q subsidy branch bits at C = 2^64 (limit 384)":
            (U64 * ((1 << 64) ** 2)).bit_length(),
        "entitlement bits, 2^32 txs of MAX_MONEY fees (limit 128)":
            (U64 + (1 << 32) * MAX_MONEY).bit_length(),
    }


def supply_paths(years=500.0, draws=16, cons: Consensus = sim.CURRENT) -> dict:
    """Cumulative minted XPI (gross, before burns) and net supply by year, lambda = 1."""
    out = {}
    for ceil in CEILINGS:
        for name, (leap, residual) in STRESS.items():
            p = sim.draw(draws, "fast", seed=31)
            p["burn_frac"] = np.zeros(draws)
            p["g_asic"] = np.full(draws, residual)
            if leap > 1.0:
                p["shock_asic"] = np.full(draws, leap)
            o = sim.simulate(p, cons, ceiling=ceil, shock="asic" if leap > 1.0 else "none",
                             years=years, dt=5.0, rec_days=365.25, seed=5)
            minted, t = o["minted"], o["t"]
            med = np.median(minted, axis=1)
            hi = np.percentile(minted, 90, axis=1)

            def cross(series, limit):
                over = series * ATOMS >= limit
                return float(t[over.argmax()]) if over.any() else None
            out[f"{ceil:.0e}|{name}"] = {
                "users_100": float(np.median(o["N"][99])),
                "price_peak_p90": float(np.percentile(o["P"].max(0), 90)),
                "price_40": float(np.median(o["P"][39])),
                "boot_share_100": float(np.median(np.minimum(1.0, cons.r0 / ATOMS / minted[99]))),
                "boot_share_40": float(np.median(np.minimum(1.0, cons.r0 / ATOMS / minted[39]))),
                "infl_peak": float(np.median(o["infl"][4:].max(0))),
                "price_100": float(np.median(o["P"][99])), "price_500": float(np.median(o["P"][-1])),
                "minted_100": float(med[99]), "minted_500": float(med[-1]),
                "minted_100_p90": float(hi[99]), "minted_500_p90": float(hi[-1]),
                "net_100": float(np.median(o["M"][99])), "net_500": float(np.median(o["M"][-1])),
                "tail_100": float(np.median(o["T"][99])), "tail_max": float(o["T"].max()),
                "work_max": float(o["W"].max()),
                "cross_2^62_median": cross(med, MAX_MONEY), "cross_2^64_median": cross(med, U64),
                "cross_2^62_p90": cross(hi, MAX_MONEY), "cross_2^64_p90": cross(hi, U64),
                "infl_100": float(np.median(o["infl"][99])), "infl_500": float(np.median(o["infl"][-1])),
                "minted_by_year": [float(x) for x in med],
            }
    return out


def invariance_check() -> float:
    """Largest relative change in the dimensionless outputs when lambda goes 1 -> 10."""
    p = sim.median_params("fast")
    a = sim.simulate(p, sim.CURRENT, years=25, seed=3)
    c10 = Consensus(20, sim.CURRENT.b0 * 10, sim.CURRENT.tg * 10, sim.CURRENT.wg)
    b = sim.simulate(p, c10, years=25, seed=3)
    dev = 0.0
    for key, scale in (("N", 1.0), ("W", 1.0), ("infl", 1.0), ("sr", 1.0), ("P", 0.1), ("M", 10.0)):
        dev = max(dev, float(np.max(np.abs(b[key] / (a[key] * scale) - 1.0))))
    return dev


def cross_year(minted_by_year: list[float], lam: float, limit: int) -> int | None:
    """First year in which lambda x the median minted path reaches `limit` atoms."""
    for year, xpi in enumerate(minted_by_year, start=1):
        if lam * xpi * ATOMS >= limit:
            return year
    return None


def scale_table(paths: dict) -> list[dict]:
    rows = []
    for lam in LAMBDAS:
        b0 = round(150_000 * lam)
        for key, v in paths.items():
            rows.append({
                "lambda": lam, "B_0": b0, "T_g": round(378 * lam, 2), "scenario": key,
                "R_0 % of 2^62": 100 * (b0 << 20) * ATOMS / MAX_MONEY,
                "100y % of 2^62": 100 * lam * v["minted_100"] * ATOMS / MAX_MONEY,
                "100y % of 2^64": 100 * lam * v["minted_100"] * ATOMS / U64,
                "500y % of 2^62": 100 * lam * v["minted_500"] * ATOMS / MAX_MONEY,
                "500y % of 2^64": 100 * lam * v["minted_500"] * ATOMS / U64,
                "crosses 2^62 (year)": cross_year(v["minted_by_year"], lam, MAX_MONEY),
                "crosses 2^64 (year)": cross_year(v["minted_by_year"], lam, U64),
                "price_100": v["price_100"] / lam,
                "atom_usd_100": v["price_100"] / lam / ATOMS,
            })
    return rows


def candidate(k: int, b0_xpi: int, tg_xpi: float) -> None:
    """Stress one constant set: `lotus_monetary_scale.py K B_0 T_g` (whole XPI)."""
    cons = Consensus(k, b0_xpi * ATOMS, int(round(tg_xpi * ATOMS)), sim.CURRENT.wg)
    paths = supply_paths(cons=cons)
    out = {"constants": {"k_boot": k, "B_0": cons.b0, "R_0": cons.r0, "T_g": cons.tg, "W_g": cons.wg},
           "audit": arithmetic_audit(cons, 1e12), "paths": paths}
    sim.OUT_DIR.mkdir(parents=True, exist_ok=True)
    (sim.OUT_DIR / f"scale-k{k}-b{b0_xpi}-t{tg_xpi:g}.json").write_text(
        json.dumps(out, indent=1, sort_keys=True, default=str) + "\n")
    print(f"k_boot {k}, B_0 {b0_xpi:,} XPI, T_g {tg_xpi:g} XPI, R_0 {cons.r0 / ATOMS:,.0f} XPI "
          f"({100 * cons.r0 / MAX_MONEY:.1f}% of 2^62, {100 * cons.r0 / U64:.1f}% of 2^64)")
    for key, v in paths.items():
        print(f"{key:>26}: minted 100y {100 * v['minted_100'] * ATOMS / MAX_MONEY:7.0f}% of 2^62 "
              f"({100 * v['minted_100'] * ATOMS / U64:6.0f}% of 2^64), 500y {100 * v['minted_500'] * ATOMS / MAX_MONEY:8.0f}% "
              f"({100 * v['minted_500'] * ATOMS / U64:7.0f}%), crosses y{v['cross_2^62_median']} / y{v['cross_2^64_median']}; "
              f"tail max {100 * v['tail_max'] * ATOMS / MAX_MONEY:.3g}% of 2^62; price y40 ${v['price_40']:.3g} "
              f"y100 ${v['price_100']:.3g}, p90 peak ${v['price_peak_p90']:.3g}; boot share y40 {100 * v['boot_share_40']:.1f}% "
              f"y100 {100 * v['boot_share_100']:.1f}%; peak infl {100 * v['infl_peak']:.0f}%, infl y100 {100 * v['infl_100']:.2f}%")


if __name__ == "__main__":
    import sys
    if len(sys.argv) == 4:
        candidate(int(sys.argv[1]), int(sys.argv[2]), float(sys.argv[3]))
        sys.exit(0)
    dev = invariance_check()
    print(f"lambda invariance (1 -> 10), largest relative change in dimensionless outputs: {dev:.2e}")
    audit = {"current, work up to Bitcoin's": arithmetic_audit(sim.CURRENT, BITCOIN_WORK),
             "current, work up to 1e12 W_g": arithmetic_audit(sim.CURRENT, 1e12),
             "lambda 10, work up to 1e12 W_g": arithmetic_audit(
                 Consensus(20, 1_500_000 * ATOMS, 3_780 * ATOMS, sim.CURRENT.wg), 1e12)}
    paths = supply_paths()
    rows = scale_table(paths)
    sim.OUT_DIR.mkdir(parents=True, exist_ok=True)
    (sim.OUT_DIR / "scale.json").write_text(json.dumps(
        {"invariance": dev, "audit": audit, "paths_lambda_1": paths, "table": rows},
        indent=1, sort_keys=True, default=str) + "\n")
    for key, v in paths.items():
        print(f"{key:>22}: minted 100y {v['minted_100'] / 1e12:9.2f}T XPI "
              f"({100 * v['minted_100'] * ATOMS / MAX_MONEY:8.0f}% of 2^62), 500y {v['minted_500'] / 1e12:9.2f}T, "
              f"crosses 2^62 y{v['cross_2^62_median']}, 2^64 y{v['cross_2^64_median']}, "
              f"price100 ${v['price_100']:.4g}, tail max {v['tail_max']:.3g} XPI/block, "
              f"work max {v['work_max']:.3g} W_g, infl100 {100 * v['infl_100']:.2f}%, infl500 {100 * v['infl_500']:.2f}%, "
              f"users100 {v['users_100']:.3g}")
    assert math.isfinite(dev)
