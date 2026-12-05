"""Robust sweep of (k_boot, tail coefficient) for the Lotus monetary constants.

Every cell keeps R_0 fixed and changes the bootstrap shift (B_0 = R_0 >> k_boot)
and the tail coefficient (T_g = m x 378 XPI at the same W_g, so rho = m x rho_0).
Each cell runs the same Latin-hypercube ensemble (common random numbers) across
four adoption regimes, four user ceilings and four shocks, and is scored on the
criteria in lotus_monetary_sim.criteria. Regret of a cell in a scenario is
the best cell's pass rate there minus its own; the cell with the smallest
worst-case regret is the minimax choice.

Run: python3 docs/lotus-v2/tools/lotus_monetary_sweep.py [draws] [--fine]   (default 24; a few minutes)
Writes research/monetary-sim/sweep.json and heatmap.svg; with --fine, the finer 60-year grid
of k_boot 19-23 and tail 0.01-1 to sweep-fine.json and heatmap-fine.svg. Deterministic.
"""

from __future__ import annotations

import json
import sys
from multiprocessing import Pool

import numpy as np

import lotus_monetary_sim as sim

K_BOOTS = (18, 19, 20, 21, 22)
TAIL_MULTS = (0.001, 0.003, 0.01, 0.03, 0.1, 0.3, 1.0, 3.0, 10.0)
REGIMES = ("slow", "modest", "fast", "boom-bust")
CRITERIA = ("ignite", "handoff", "policy", "secure", "all")
REQUIRED = ("handoff", "policy")  # among ignited paths; ignition does not depend on the constants
YEARS = 40.0


# --fine: the grid behind the recommendation. 60 years, so a long bootstrap's handoff is inside
# the run, and the work-cliff test covers the whole horizon.
FINE_K = (19, 20, 21, 22, 23)
FINE_M = (0.01, 0.02, 0.03, 0.05, 0.07, 0.1, 0.15, 0.2, 0.3, 0.5, 1.0)


def run_cell(args):
    k, m, draws, years, *rest = args
    cons = rest[0] if rest else sim.CURRENT.scaled(k, m)  # an explicit constant set overrides (k, m)
    reps = len(sim.CEILINGS) * len(sim.SHOCKS)
    ceiling = np.repeat(np.array(sim.CEILINGS), len(sim.SHOCKS) * draws)
    shock = np.tile(np.repeat(np.array(sim.SHOCKS), draws), len(sim.CEILINGS))
    out = {}
    for ri, regime in enumerate(REGIMES):
        p = {name: np.tile(v, reps) for name, v in sim.draw(draws, regime, seed=1000 + ri).items()}
        o = sim.simulate(p, cons, ceiling=ceiling, shock=shock, years=years, dt=1.0, seed=77 + ri)
        c = sim.criteria(o, cliff_years=25 if years <= 40 else int(years))
        share = np.minimum(1.0, cons.r0 / sim.ATOMS / c["minted_end"])  # bootstrap / everything minted
        for ci, ceil in enumerate(sim.CEILINGS):
            for si, sh in enumerate(sim.SHOCKS):
                sl = slice((ci * len(sim.SHOCKS) + si) * draws, (ci * len(sim.SHOCKS) + si + 1) * draws)
                ign = c["ignite"][sl]
                out[f"{regime}|{ceil:.0e}|{sh}"] = {
                    "ignite": float(ign.mean()), "n_ignited": int(ign.sum()),
                    # handoff, policy and their conjunction among the paths that ignite
                    **{name: float(c[name][sl][ign].mean()) if ign.any() else float("nan")
                       for name in CRITERIA[1:]},
                    "infl_late": float(np.median(c["infl_late"][sl])),
                    "sr_late": float(np.median(c["sr_late"][sl])),
                    "sr_min": float(np.median(c["sr_min"][sl])),
                    "supply_end": float(np.median(c["supply_end"][sl])),
                    "price_end": float(np.median(c["price_end"][sl])),
                    # among ignited paths: early holders' share, worst inflation year, supply
                    "boot_share": float(np.median(share[sl][ign])) if ign.any() else float("nan"),
                    "infl_peak": float(np.median(c["infl_peak"][sl][ign])) if ign.any() else float("nan"),
                    "minted_ignited": float(np.median(c["minted_end"][sl][ign])) if ign.any() else float("nan"),
                    "price_ignited": float(np.median(c["price_end"][sl][ign])) if ign.any() else float("nan"),
                    "price_fall": float(np.median(c["price_fall"][sl][ign])) if ign.any() else float("nan"),
                    "price_vol": float(np.median(c["price_vol"][sl][ign])) if ign.any() else float("nan"),
                    "infl_late_ignited": float(np.median(c["infl_late"][sl][ign])) if ign.any() else float("nan"),
                    "sr_late_ignited": float(np.median(c["sr_late"][sl][ign])) if ign.any() else float("nan"),
                }
    return (k, m), out


def heat_panel(grid, title, mark, w=440, h=230, ks=K_BOOTS, ms=TAIL_MULTS):
    L, T, cw, ch = 70, 30, 38 * 9 / len(ms), 34
    g = [f'<text x="{L}" y="16" font-size="12" font-weight="bold">{title}</text>']
    for i, k in enumerate(ks):
        g.append(f'<text x="{L - 6}" y="{T + i * ch + ch / 2 + 3}" font-size="9" text-anchor="end">k={k}</text>')
        for j, m in enumerate(ms):
            v = grid[(k, m)]
            shade = int(255 - 200 * v)
            g.append(f'<rect x="{L + j * cw}" y="{T + i * ch}" width="{cw}" height="{ch}" '
                     f'fill="rgb({shade},{min(255, shade + 30)},255)" stroke="white"/>')
            g.append(f'<text x="{L + j * cw + cw / 2}" y="{T + i * ch + ch / 2 + 3}" font-size="9" '
                     f'text-anchor="middle" fill="{"#fff" if v > 0.6 else "#000"}">{100 * v:.0f}</text>')
            if (k, m) == mark:
                g.append(f'<rect x="{L + j * cw + 1.5}" y="{T + i * ch + 1.5}" width="{cw - 3}" '
                         f'height="{ch - 3}" fill="none" stroke="#b42318" stroke-width="2.5"/>')
    for j, m in enumerate(ms):
        g.append(f'<text x="{L + j * cw + cw / 2}" y="{T + len(ks) * ch + 12}" font-size="9" '
                 f'text-anchor="middle">{m:g}</text>')
    g.append(f'<text x="{L + len(ms) * cw / 2}" y="{T + len(ks) * ch + 26}" font-size="9" '
             f'text-anchor="middle">tail coefficient, multiple of T_g = 378 XPI (rho / rho_0)</text>')
    return "\n".join(g)


def main(draws: int = 24, fine: bool = False) -> None:
    ks, ms, years = (FINE_K, FINE_M, 60.0) if fine else (K_BOOTS, TAIL_MULTS, YEARS)
    tag = "-fine" if fine else ""
    jobs = [(k, m, draws, years) for k in ks for m in ms]
    with Pool() as pool:
        res = dict(pool.map(run_cell, jobs, chunksize=1))
    scenarios = sorted(next(iter(res.values())))
    summary = {}
    for crit in CRITERIA:
        best = {s: np.nanmax([res[c][s][crit] for c in res]) for s in scenarios}
        for c in res:
            d = summary.setdefault(f"{c[0]}|{c[1]:g}", {})
            d[crit] = float(np.nanmean([res[c][s][crit] for s in scenarios]))
            d[crit + "_regret"] = float(np.nanmax([best[s] - res[c][s][crit] for s in scenarios]))
    for c in res:
        d = summary[f"{c[0]}|{c[1]:g}"]
        per = np.array([np.mean([res[c][s][x] for x in REQUIRED]) for s in scenarios])
        ref = np.array([np.mean([res[(20, 1.0)][s][x] for x in REQUIRED]) for s in scenarios])
        ok = np.isfinite(per) & np.isfinite(ref)  # scenarios where some path ignites in both
        d["score"] = float(np.nanmean(per))
        d["score_worst"] = float(np.nanmin(per))  # worst scenario: the robust figure of merit
        # paired difference from the current constants over the same scenarios and draws
        d["vs_current"] = float((per - ref)[ok].mean())
        d["vs_current_se"] = float((per - ref)[ok].std(ddof=1) / np.sqrt(ok.sum()))
        hand = np.array([res[c][s]["handoff"] for s in scenarios])
        href = np.array([res[(20, 1.0)][s]["handoff"] for s in scenarios])
        d["handoff_vs_current"] = float((hand - href)[ok].mean())
        d["handoff_vs_current_se"] = float((hand - href)[ok].std(ddof=1) / np.sqrt(ok.sum()))
        for name in ("boot_share", "infl_peak"):
            d[name] = float(np.nanmedian([res[c][s][name] for s in scenarios]))
            d[name + "_min"] = float(np.nanmin([res[c][s][name] for s in scenarios]))
            d[name + "_max"] = float(np.nanmax([res[c][s][name] for s in scenarios]))
    sim.OUT_DIR.mkdir(parents=True, exist_ok=True)
    (sim.OUT_DIR / f"sweep{tag}.json").write_text(json.dumps(
        {"draws": draws, "years": years, "summary": summary,
         "cells": {f"{c[0]}|{c[1]:g}": v for c, v in res.items()}}, indent=1, sort_keys=True) + "\n")
    mark = (20, 1.0)
    panels = []
    for crit, title in (("all", "Handoff + policy among ignited paths, pass %"), ("score", "Mean of handoff and policy %"),
                        ("ignite", "1 Ignition %"), ("handoff", "2 Smooth handoff %"),
                        ("policy", "3 Mature policy in band %"), ("secure", "4 Mature security % (reported)"),
                        ("boot_share", "Bootstrap share of minted supply at the end %")):
        panels.append(heat_panel({c: summary[f"{c[0]}|{c[1]:g}"][crit] for c in res}, title, mark, ks=ks, ms=ms))
    sim.write_svg(sim.OUT_DIR / f"heatmap{tag}.svg", panels, cols=2, w=440, h=230,
                  legend={"current constants (k_boot 20, B_0 150,000, T_g 378)": "#b42318"})
    print(f"{'cell':>12} {'score':>6} {'worst':>6}  ign  hand  pol  sec  hand vs current (se)  boot share  peak infl")
    for name, d in sorted(summary.items(), key=lambda kv: (int(kv[0].split("|")[0]), float(kv[0].split("|")[1]))):
        print(f"{name:>12} {d['score']:6.2f} {d['score_worst']:6.2f} "
              f"{d['ignite']:5.2f} {d['handoff']:5.2f} {d['policy']:4.2f} {d['secure']:4.2f} "
              f"{d['handoff_vs_current']:+.3f} ({d['handoff_vs_current_se']:.3f})   "
              f"{100 * d['boot_share']:5.1f}% [{100 * d['boot_share_min']:.1f}-{100 * d['boot_share_max']:.0f}]  "
              f"{100 * d['infl_peak']:4.0f}%")


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if a != "--fine"]
    main(int(args[0]) if args else 24, fine="--fine" in sys.argv)
