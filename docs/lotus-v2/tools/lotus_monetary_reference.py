"""Moving reference work for the Lotus tail: does it hold up, and at which constants?

The fixed rule pays T = isqrt(T_g^2 W // W_g): every gain in hashes per dollar raises
the tail for good. A moving reference pays T = isqrt(T_g^2 W // A), with A the recent
average of per-block work, so the tail answers changes in work and returns to T_g when
work is steady. Two references are compared (lotus_monetary_sim.Consensus):

  box  mean work of the last 2^k_ref blocks: a function of the header chain alone
  ema  a carried average, acc += W - (acc >> k_ref)

Both keep the P05 subsidy index on its present anchors (700 XPI at W_g).

1. `grid`    the sweep criteria over every regime, ceiling and shock, 100 years.
2. `stress`  forced efficiency leaps of 100x and 1,000x on top of the ASIC priors.

Run: python3 docs/lotus-v2/tools/lotus_monetary_reference.py [draws] [--fine | --burn]   (default 16)
Writes research/monetary-sim/reference.json; --fine (the carried average over window and base
tail) and --burn (base tail against voluntary burning) write reference-fine.json and
reference-burn.json. Deterministic; about eight minutes each.
"""

from __future__ import annotations

import json
import sys
from multiprocessing import Pool

import numpy as np

import lotus_monetary_scale as scale
import lotus_monetary_sim as sim
import lotus_monetary_sweep as sweep
from lotus_monetary_sim import ATOMS, MAX_MONEY, U64, Consensus

P = sim.FIXED_SET  # the grid runs at the 1,000,000 XPI scale
INDEX_TAIL = P.tg  # the fee floors keep the 700 XPI anchor
K_REFS = (18, 20, 22)  # windows of 1, 4 and 16 years
TAILS = (700, 10_000, 20_000, 40_000, 80_000, 160_000)  # T_g, XPI per block
YEARS = 100.0


def moving(tg_xpi: int, k_ref: int, ref: str = "box") -> Consensus:
    return Consensus(P.k_boot, P.b0, tg_xpi * ATOMS, P.wg, k_ref, ref, INDEX_TAIL)


def candidates() -> dict[str, Consensus]:
    out = {"fixed|0|700": P}
    for k in K_REFS:
        for tg in TAILS:
            out[f"box|{k}|{tg}"] = moving(tg, k)
    for tg in (20_000, 80_000):
        out[f"ema|20|{tg}"] = moving(tg, 20, "ema")
    return out


def _cell(job):
    name, cons, draws = job
    return name, sweep.run_cell((cons.k_boot, 1.0, draws, YEARS, cons))[1]


def grid(draws: int) -> dict:
    with Pool() as pool:
        res = dict(pool.map(_cell, [(n, c, draws) for n, c in candidates().items()], chunksize=1))
    out = {}
    for name, cells in res.items():
        sc = sorted(cells)
        row = {k: float(np.nanmean([cells[s][k] for s in sc])) for k in ("ignite", "handoff", "policy", "secure")}
        for k in ("boot_share", "infl_peak", "infl_late_ignited", "sr_late_ignited", "price_fall",
                  "price_vol", "price_ignited", "minted_ignited"):
            v = [cells[s][k] for s in sc]
            row[k] = float(np.nanmedian(v)); row[k + "_min"] = float(np.nanmin(v)); row[k + "_max"] = float(np.nanmax(v))
        row["by_ceiling"] = {
            c: {k: float(np.nanmedian([cells[s][k] for s in sc if s.split("|")[1] == c and s.split("|")[0] in ("modest", "fast")]))
                for k in ("price_ignited", "minted_ignited", "boot_share", "infl_late_ignited", "price_fall")}
            for c in sorted({s.split("|")[1] for s in sc})}
        out[name] = row
    return out


def stress(names=("fixed|0|700", "box|20|20000", "box|20|40000", "box|20|80000", "box|18|40000",
                  "box|22|40000", "ema|20|40000")) -> dict:
    cands = candidates() | {"ema|20|40000": moving(40_000, 20, "ema")}
    out = {}
    for name in names:
        paths = scale.supply_paths(years=YEARS, cons=cands[name])
        for v in paths.values():
            v.pop("minted_by_year")
        out[name] = paths
    return out


FINE_K = (17, 18, 19, 20)  # carried average over 0.5, 1, 2 and 4 years
FINE_T = (80_000, 120_000, 160_000, 240_000, 320_000)
BURNS = (0.0, 0.005, 0.01, 0.02)  # voluntary burning, share of balances per year


def fine(draws: int) -> dict:
    """The grid criteria for the carried average over (k_ref, T_g): `--fine`."""
    jobs = [(f"ema|{k}|{tg}", moving(tg, k, "ema"), draws) for k in FINE_K for tg in FINE_T]
    with Pool() as pool:
        return dict(pool.map(_cell, jobs, chunksize=1))


def _burn(job):
    tg, burn, draws = job
    cons, out = moving(tg, 19, "ema"), {}
    for ri, regime in enumerate(("modest", "fast")):
        p = {k: np.tile(v, 3) for k, v in sim.draw(draws, regime, seed=1000 + ri).items()}
        p["burn_frac"] = np.full(3 * draws, burn)
        ceil = np.repeat(np.array([1e8, 1e9, 8e9]), draws)
        o = sim.simulate(p, cons, ceiling=ceil, years=YEARS, dt=2.0, rec_days=365.25, seed=77 + ri)
        ign = o["N"][-1] >= 0.25 * ceil
        for ci, c in enumerate(("1e8", "1e9", "8e9")):
            m = ign & (np.arange(3 * draws) // draws == ci)
            if m.any():
                out[f"{regime}|{c}"] = {
                    "infl_late": float(np.median(o["infl"][-10:, m].mean(0))),
                    "sr_late": float(np.median(o["sr"][-10:, m].mean(0))),
                    "sr_min": float(np.median(o["sr"][2:, m].min(0))),
                    "price_end": float(np.median(o["P"][-1, m])),
                    "supply_40": float(np.median(o["M"][39, m])), "supply_end": float(np.median(o["M"][-1, m]))}
    return f"{tg}|{burn}", out


def burn(draws: int = 24) -> dict:
    """Two-year carried average: base tail against voluntary burning: `--burn`."""
    with Pool() as pool:
        return dict(pool.map(_burn, [(tg, b, draws) for tg in FINE_T[1:] for b in BURNS], chunksize=1))


if __name__ == "__main__":
    draws = int(next((a for a in sys.argv[1:] if a.isdigit()), 16))
    sim.OUT_DIR.mkdir(parents=True, exist_ok=True)
    for flag, fn in (("--fine", fine), ("--burn", burn)):
        if flag in sys.argv:
            (sim.OUT_DIR / f"reference-{flag[2:]}.json").write_text(
                json.dumps(fn(draws), indent=1, sort_keys=True) + "\n")
            sys.exit(0)
    g = grid(draws)
    st = stress()
    sim.OUT_DIR.mkdir(parents=True, exist_ok=True)
    (sim.OUT_DIR / "reference.json").write_text(json.dumps(
        {"draws": draws, "years": YEARS, "grid": g, "stress": st}, indent=1, sort_keys=True) + "\n")
    print(f"{'rule|k_ref|T_g':>16} ign  hand  pol  sec  boot%  infl-late%  sr-late%  P_end/peak  vol   P_end 1e9  minted 1e9")
    for name, r in g.items():
        b = r["by_ceiling"]["1e+09"]
        print(f"{name:>16} {r['ignite']:.2f} {r['handoff']:.2f} {r['policy']:.2f} {r['secure']:.2f} "
              f"{100 * r['boot_share']:5.1f}  {100 * r['infl_late_ignited']:6.2f}     {100 * r['sr_late_ignited']:6.3f}   "
              f"{r['price_fall']:6.3f}   {r['price_vol']:.2f}  ${b['price_ignited']:8.3g}  {b['minted_ignited'] / 1e12:8.2f}T")
    for name, paths in st.items():
        print(name)
        for key, v in paths.items():
            print(f"  {key:>26}: price y40 ${v['price_40']:.3g} y100 ${v['price_100']:.3g}; boot share y40 "
                  f"{100 * v['boot_share_40']:.1f}% y100 {100 * v['boot_share_100']:.1f}%; minted y100 "
                  f"{100 * v['minted_100'] * ATOMS / MAX_MONEY:.0f}% of 2^62 ({100 * v['minted_100'] * ATOMS / U64:.0f}% of 2^64), "
                  f"crosses y{v['cross_2^62_median']} / y{v['cross_2^64_median']}; tail max {v['tail_max']:.3g} XPI; "
                  f"infl y100 {100 * v['infl_100']:.2f}%")
