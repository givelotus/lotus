"""When the tipping point could come, and the adoption curve drawn for the site.

Runs the proposed constants (lotus_monetary_sim.PROPOSED) for 60 years in each
adoption regime and user ceiling. The tipping point of a path is the peak of
its 12-month mean dN/dt, the inflection of the user curve. Paths that never
reach 10% of the ceiling have none.

The published paths (modest and fast regimes, 1 billion ceiling at launch) are
run several times from the same draws and seeds, each run one named case. The
headline case makes three assumptions, all recorded in the outputs:

  ceiling growth   the reachable population (the user ceiling) grows
                   CEILING_GROWTH a year from launch;
  attention level  attention spending burned per user per year, budgeted in
                   dollars, is at break-even with the tail at each path's
                   tipping point: the dollar value of a year of tail issuance
                   over the users, read at the path's tipping time in the run
                   with the same ceiling growth and no burn. Paths that do not
                   tip there take the median figure and the median tipping year;
  attention growth it grows AD_GROWTH a year in real terms, from launch on.

The other cases are the comparison rows: no burn and a fixed ceiling (the
baseline), the assumption published before (spending at the baseline's year-40
break-even, a whole dollar), each of the two new assumptions alone, the no-burn
run with ceiling growth (the dashed lines of the site), and break-even against
all issuance instead of the tail (a sensitivity, not published as the headline).

The early, typical and late groups are the earliest fifth, the middle fifth and
the latest fifth of the paths that tip in the baseline; every case reports the
same paths, so the assumptions are the only difference between cases.

Writes research/monetary-sim/rapture.json (timing by regime and ceiling for the
baseline, the assumptions and the case table), rapture-paths.json (the headline
case and its no-burn comparison: calendar curves, curves aligned at the tipping
point, milestones) and rapture-early.svg, rapture-typical.svg, rapture-late.svg:
the median user curve of each group in the headline case, on a calendar axis
from a 21 December 2026 launch, in the style of the "People you can pay or be
paid by" chart on lotus.net/why-lotus.

Run: python3 docs/lotus-v2/tools/lotus_monetary_rapture.py   (a few minutes on 8 cores). Deterministic.
"""

from __future__ import annotations

import argparse
import json
import math
from multiprocessing import Pool

import numpy as np

import lotus_monetary_sim as sim

YEARS = 60.0
DRAWS = 96
SEED = 11
REGIMES = ("slow", "modest", "fast", "boom-bust")
PUBLISHED = (("modest", 1e9), ("fast", 1e9))  # the regimes and launch ceiling the site draws
# The assumptions of the published paths.
CEILING_GROWTH = 0.01  # growth of the reachable population (the user ceiling) per year, from launch
AD_GROWTH = 0.02       # real growth of attention spending per user, per year
# The assumption published before: spending at the baseline's break-even at this year.
MATURITY_YEAR = 40.0
TREND_FROM = 25.0      # long-run trends are measured from this year to the horizon
SURGE_YEARS = 10.0     # the surge peak is the highest price this long after the tipping point
AFTER = (3.0, 13.0, 23.0)  # the two decades after the tipping point whose trends are reported
ALIGNED_YEARS = 23.0   # curves aligned at the tipping point run this long
KEEP = ("t", "N", "P", "M", "T", "B", "burn_blk", "C")
INK, FILL, PAPER, RULE = "#5b0f7a", "#c9a8d6", "#f3ebf7", "#dccfe6"


def _run(job: tuple) -> dict:
    """One simulation: (regime, launch ceiling, ad_usd at launch, ad_growth, ceiling_growth)."""
    regime, ceil, ad_usd, ad_growth, ceiling_growth = job
    o = sim.simulate(sim.draw(DRAWS, regime, seed=SEED), sim.PROPOSED, ceiling=ceil, years=YEARS, seed=SEED,
                     ad_usd=ad_usd, ad_growth=ad_growth, ceiling_growth=ceiling_growth)
    return {k: o[k] for k in KEEP} | {"window": sim.window(o)}


def timing(pool) -> tuple[dict, dict]:
    table, paths = {}, {}
    jobs = [(regime, ceil, 0.0, 0.0, 0.0) for regime in REGIMES for ceil in sim.CEILINGS]
    for (regime, ceil, *_), o in zip(jobs, pool.map(_run, jobs)):
        w = o["window"]
        tp = w["t_peak"]
        ok = np.isfinite(tp)
        q = (lambda v: [round(float(x), 1) for x in np.nanpercentile(v, (10, 50, 90))]) if ok.any() else (lambda v: None)
        reached = o["N"].max(0) >= 0.1 * ceil
        table[f"{regime}|{ceil:.0e}"] = {
            "tips": float(ok.mean()), "still_rising_at_60y": float((reached & ~ok).mean()),
            "tipping_year": q(tp), "takeoff_year": q(w["t_ign"]), "years_from_takeoff_to_tipping": q(w["window"]),
            "users_at_tipping": q(np.where(ok, o["N"][np.searchsorted(o["t"], np.nan_to_num(tp, nan=1.0)).clip(0, len(o["t"]) - 1), np.arange(DRAWS)], np.nan)),
            "price_usd_at_tipping": [float(f"{x:.3g}") for x in np.nanpercentile(np.where(ok, o["P"][np.searchsorted(o["t"], np.nan_to_num(tp, nan=1.0)).clip(0, len(o["t"]) - 1), np.arange(DRAWS)], np.nan), (10, 50, 90))] if ok.any() else None,
        }
        if (regime, ceil) in PUBLISHED:
            paths[(regime, ceil)] = o | {"tp": tp}
    return table, paths


LAUNCH = 2026 + 355 / 365  # 21 December 2026


def when(year: float) -> str:
    return f"{int(LAUNCH + year)}"


def money(p: float) -> str:
    if p >= 1:
        return f"${p:.2f}"
    if p >= 0.01:
        return f"{100 * p:.0f}¢" if p >= 0.095 else f"{100 * p:.1f}¢"
    return f"{100 * p:.2g}¢"


def people(n: float) -> str:
    for div, unit in ((1e9, "billion"), (1e6, "million"), (1e3, "thousand")):
        if n >= div:
            return f"{float(f'{n / div:.2g}'):g} {unit}"
    return f"{n:.0f}"


def chart(t, n, price, tip, subtitle, burn="") -> str:
    """n, price: pointwise medians of a band of paths; tip: their median tipping year."""
    w, h, L, R, T, B = 800, 560, 30, 30, 100, 170
    span = float(min(t[-1], max(20.0, 5.0 * np.ceil(2.0 * tip / 5.0))))
    keep = t <= span
    t, n, price = t[keep], n[keep], price[keep]
    top = n.max()
    xs = L + (w - L - R) * t / span
    ys = h - B - (h - T - B) * 0.94 * n / top
    line = " ".join(f"{a:.1f},{b:.1f}" for a, b in zip(xs, ys))
    xt = L + (w - L - R) * tip / span
    yt = float(np.interp(tip, t, ys))
    g = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" font-family="Inter, system-ui, sans-serif">',
         f'<rect width="{w}" height="{h}" rx="6" fill="{PAPER}"/>',
         f'<text x="{L}" y="44" font-size="24" font-weight="800" fill="{INK}">People you can pay or be paid by</text>',
         f'<text x="{L}" y="72" font-size="16" fill="#2a2030">{subtitle}</text>']
    for i in range(1, 5):
        y = h - B - (h - T - B) * i / 4
        g.append(f'<line x1="{L}" x2="{w - R}" y1="{y:.1f}" y2="{y:.1f}" stroke="{RULE}"/>')
    g.append(f'<polygon points="{L},{h - B} {line} {xs[-1]:.1f},{h - B}" fill="{FILL}" opacity="0.55"/>')
    g.append(f'<polyline points="{line}" fill="none" stroke="{INK}" stroke-width="4.5" stroke-linejoin="round" stroke-linecap="round"/>')
    g.append(f'<line x1="{L}" x2="{w - R}" y1="{h - B}" y2="{h - B}" stroke="#8d74a0"/><line x1="{L}" x2="{L}" y1="{T}" y2="{h - B}" stroke="#8d74a0"/>')
    g.append(f'<line x1="{xt:.1f}" x2="{xt:.1f}" y1="{T + 8}" y2="{h - B}" stroke="{INK}" stroke-dasharray="6 6" opacity="0.6"/>')
    g.append(f'<circle cx="{xt:.1f}" cy="{yt:.1f}" r="12" fill="{FILL}"/><circle cx="{xt:.1f}" cy="{yt:.1f}" r="6" fill="{INK}" stroke="#fff" stroke-width="2.5"/>')
    label = f"Tipping point · around {when(tip)}"
    bw = 8.6 * len(label) + 24
    bx = xt + 18 if xt + 18 + bw < w - R else xt - 18 - bw
    g.append(f'<rect x="{bx:.1f}" y="{yt - 17:.1f}" width="{bw:.0f}" height="34" rx="17" fill="#fff" stroke="{FILL}"/>')
    g.append(f'<text x="{bx + 12:.1f}" y="{yt + 5:.1f}" font-size="15" font-weight="700" fill="{INK}">{label}</text>')
    step = 5 if span <= 30 else 10
    for yr in range(0, int(span) + 1, step):
        x = L + (w - L - R) * yr / span
        g.append(f'<text x="{x:.1f}" y="{h - B + 20}" font-size="12" fill="#5a4a66" '
                 f'text-anchor="{"start" if yr == 0 else "end" if yr == int(span) else "middle"}">{"launch" if yr == 0 else when(yr)}</text>')
    at = lambda yr: (float(np.interp(yr, t, n)), float(np.interp(yr, t, price)))
    first = 0.35 * tip
    late = min(span, tip + 10.0)
    cols = (("At first", "#1c1420", first), ("The inflection", "#1c1420", tip), ("Self-sustaining", INK, late))
    for i, (head, colour, yr) in enumerate(cols):
        x = L + i * (w - L - R) / 3
        users, p = at(yr)
        g.append(f'<text x="{x:.0f}" y="{h - B + 62}" font-size="16" font-weight="800" fill="{colour}">{head} · {when(yr)}</text>')
        g.append(f'<text x="{x:.0f}" y="{h - B + 86}" font-size="14" fill="#2a2030">About {people(users)} people</text>')
        g.append(f'<text x="{x:.0f}" y="{h - B + 106}" font-size="14" fill="#2a2030">Around {money(p)} per XPI</text>')
    g.append(f'<text x="{L}" y="{h - (30 if burn else 18)}" font-size="11.5" fill="#5a4a66">Median of simulated paths that tip, from 1 billion reachable people at launch. A model scenario, not a promise.</text>')
    if burn:
        g.append(f'<text x="{L}" y="{h - 13}" font-size="11.5" fill="#5a4a66">{burn}</text>')
    g.append("</svg>")
    return "\n".join(g)


def pooled(runs: list[dict]) -> dict:
    """The published runs side by side: one column per path."""
    out = {k: np.hstack([o[k] for o in runs]) for k in KEEP if k != "t"}
    return out | {"t": runs[0]["t"], "tp": np.concatenate([o["tp"] for o in runs])}


def case_run(pool, ad_usd=0.0, ad_growth: float = 0.0, ceiling_growth: float = 0.0) -> dict:
    """The published paths again, same draws and seeds. `ad_usd` is a scalar or one value per pooled path."""
    part = (lambda i: ad_usd[i * DRAWS:(i + 1) * DRAWS]) if np.ndim(ad_usd) else (lambda i: ad_usd)
    runs = pool.map(_run, [(regime, ceil, part(i), ad_growth, ceiling_growth) for i, (regime, ceil) in enumerate(PUBLISHED)])
    return pooled([o | {"tp": o["window"]["t_peak"]} for o in runs])


def at_tipping(o: dict, x: np.ndarray) -> np.ndarray:
    """x at each path's own tipping time; NaN on paths that do not tip."""
    tp = o["tp"]
    i = np.searchsorted(o["t"], np.nan_to_num(tp, nan=1.0)).clip(0, len(o["t"]) - 1)
    return np.where(np.isfinite(tp), x[i, np.arange(x.shape[1])], np.nan)


def break_even(o: dict, ok: np.ndarray, year: float) -> dict:
    """Attention spending per user per year whose burn equals the tail issuance at `year`:
    the dollar value of a year of tail over the users, each a median of the paths `ok`."""
    i = min(len(o["t"]) - 1, int(np.searchsorted(o["t"], year)))
    tail = float(np.median(o["T"][i, ok])) * sim.BLOCKS_PER_YEAR
    price, users = float(np.median(o["P"][i, ok])), float(np.median(o["N"][i, ok]))
    return {"year": year, "tail_xpi_per_year": tail, "price_usd": price, "users": users,
            "usd_per_user_per_year": tail * price / users}


def tipping_spend(o: dict, ok: np.ndarray, bands: dict, ad_growth: float, against: str = "tail") -> tuple[np.ndarray, dict]:
    """Per-path attention spending at launch that reaches break-even at the path's tipping point in
    the no-burn run `o`, and the record of it. `against`: "tail", or "issuance" (tail and bootstrap)."""
    issued = o["T"] if against == "tail" else o["T"] + o["B"]
    even, tp = at_tipping(o, issued * sim.BLOCKS_PER_YEAR * o["P"] / o["N"]), o["tp"]
    tips = np.isfinite(even)
    level = np.where(tips, even, np.nanmedian(even[ok]))  # paths that do not tip: the median figure
    year = np.where(tips, tp, np.nanmedian(tp[ok]))       # and the median tipping year
    launch = level * np.exp(-ad_growth * year)
    q = lambda v: [float(x) for x in np.nanpercentile(v, (25, 50, 75))]
    med = lambda v: float(np.nanmedian(v))
    record = {"break_even_against": against, "paths": int(np.isfinite(even[ok]).sum()),
              "usd_at_tipping": q(even[ok]), "usd_at_launch": q(launch[ok]),
              "usd_at_tipping_by_group": {name: med(even[band]) for name, band in bands.items()},
              "usd_at_launch_by_group": {name: med(launch[band]) for name, band in bands.items()},
              "at_tipping_medians": {"tail_xpi_per_year": med(at_tipping(o, o["T"])[ok]) * sim.BLOCKS_PER_YEAR,
                                     "bootstrap_xpi_per_year": med(at_tipping(o, o["B"])[ok]) * sim.BLOCKS_PER_YEAR,
                                     "price_usd": med(at_tipping(o, o["P"])[ok]), "users": med(at_tipping(o, o["N"])[ok])}}
    return launch, record


def spend_size(o: dict, ok: np.ndarray, launch: np.ndarray, ad_growth: float) -> dict:
    """How large the attention spending is in the run `o` that burns it: per user, in total, as a
    share of market value per year, and against issuance; medians of the paths `ok`, at each
    path's own tipping point and at fixed years."""
    t = o["t"]
    spend = launch[None, :] * np.exp(ad_growth * t)[:, None]
    total = spend * o["N"]
    fields = {"usd_per_user_per_year": spend, "usd_per_year": total, "share_of_market_value_per_year": total / (o["P"] * o["M"]),
              "burn_over_tail": o["burn_blk"] / o["T"], "burn_over_all_issuance": o["burn_blk"] / (o["T"] + o["B"])}
    out = {"tipping point": {k: float(np.nanmedian(at_tipping(o, v)[ok])) for k, v in fields.items()}}
    for yr in (20, 40, 60):
        i = min(len(t) - 1, int(np.searchsorted(t, yr)))
        out[f"year {yr}"] = {k: float(np.median(v[i, ok])) for k, v in fields.items()}
    return out


def aligned(o: dict, cols: np.ndarray) -> np.ndarray:
    """Price of the paths `cols` from each path's own tipping point on, one row per recorded step;
    NaN past the horizon and on paths that do not tip."""
    t, tp = o["t"], o["tp"]
    n = int(round(ALIGNED_YEARS / (t[1] - t[0]))) + 1
    out = np.full((n, len(cols)), np.nan)
    for c, j in enumerate(cols):
        if np.isfinite(tp[j]):
            seg = o["P"][int(np.searchsorted(t, tp[j])):, j][:n]
            out[:len(seg), c] = seg
    return out


def aligned_median(o: dict, cols: np.ndarray, pcs=(50,)) -> list[list[float]]:
    """Percentiles of `aligned`, ending where fewer than half the paths are still inside the horizon."""
    a = aligned(o, cols)
    keep = np.isfinite(a).sum(1) * 2 >= len(cols)
    stop = len(keep) if keep.all() else int(np.argmin(keep))
    return [[float(x) for x in np.nanpercentile(a[:stop], pc, axis=1)] for pc in pcs]


def after_tipping(o: dict, ok: np.ndarray, bands: dict) -> dict:
    """Trends in the two decades after each path's own tipping point (AFTER), over the paths `ok`
    that tip early enough to be observed for all of it."""
    t, tp, price, supply = o["t"], o["tp"], o["P"], o["M"]
    rows = []
    for j in ok:
        if not np.isfinite(tp[j]) or tp[j] + AFTER[2] > t[-1]:
            continue
        a, b, c = (int(np.searchsorted(t, tp[j] + d)) for d in AFTER)
        issued = (o["T"][a:b, j] + o["B"][a:b, j]).mean()
        rows.append((math.log(price[b, j] / price[a, j]) / (AFTER[1] - AFTER[0]), math.log(price[c, j] / price[b, j]) / (AFTER[2] - AFTER[1]),
                     math.log(supply[b, j] / supply[a, j]) / (AFTER[1] - AFTER[0]), math.log(supply[c, j] / supply[b, j]) / (AFTER[2] - AFTER[1]),
                     o["burn_blk"][a:b, j].mean() / o["T"][a:b, j].mean(), o["burn_blk"][a:b, j].mean() / issued))
    x = np.array(rows)
    m = [float(v) for v in np.median(x, 0)]
    # how far each group's median price, aligned at the tipping point, sits below its surge peak
    # (its highest value in the first five years) at the end of the first decade
    back = {}
    for name, cols in list(bands.items()) + [("all", ok)]:
        med = np.array(aligned_median(o, cols)[0])
        step = t[1] - t[0]
        peak, later = float(med[:int(round(5.0 / step))].max()), float(med[min(len(med) - 1, int(round(AFTER[1] / step)))])
        back[name] = {"surge_peak_usd": peak, "price_usd_13_years_after": later, "change": later / peak - 1.0}
    return {"years": list(AFTER), "paths": len(rows),
            "price_per_year": [m[0], m[1]], "net_supply_per_year": [m[2], m[3]],
            "price_per_year_first_decade_p10_p90": [float(v) for v in np.percentile(x[:, 0], (10, 90))],
            "share_of_paths_falling_first_decade": float((x[:, 0] < 0).mean()),
            "burn_over_tail_first_decade": m[4], "burn_over_all_issuance_first_decade": m[5],
            "from_surge_peak": back}


def summarise(o: dict, ok: np.ndarray, bands: dict, curves_too: bool = True) -> dict:
    """Graphics picks, band curves, milestones and trends of one case over the paths `ok`."""
    t, n, price, tp = o["t"], o["N"], o["P"], o["tp"]
    picks, curves = {}, {}
    for name, band in bands.items():
        tip = float(np.nanmedian(tp[band]))
        picks[name] = {"tipping_year": round(tip, 1), "calendar": when(tip), "paths": int(len(band))}
        if curves_too:
            curves[name] = {"tip": tip, "t": [float(x) for x in t],
                            **{key: [[float(x) for x in np.percentile(arr[:, band], pc, axis=1)] for pc in (25, 50, 75)]
                               for key, arr in (("N", n), ("P", price))}}
    # milestones over the paths that tip in the baseline (modest and fast): when, and at what price
    miles = {}
    for label, level in (("1 million", 1e6), ("10 million", 1e7), ("100 million", 1e8)):
        hit = (n[:, ok] >= level)
        first = np.where(hit.any(0), hit.argmax(0), -1)
        good = first >= 0
        miles[label] = {"share": float(good.mean()),
                        "year": [float(x) for x in np.percentile(t[first[good]], (25, 50, 75))],
                        "price": [float(x) for x in np.percentile(price[first[good], ok[good]], (25, 50, 75))]}
    pk = price[:, ok].argmax(0)
    miles["price peak"] = {"year": [float(x) for x in np.percentile(t[pk], (25, 50, 75))],
                           "price": [float(x) for x in np.percentile(price[pk, ok], (25, 50, 75))],
                           "years_after_tipping": float(np.nanmedian(t[pk] - tp[ok]))}
    # the surge: the highest price in the SURGE_YEARS after each path's tipping point
    cols = ok[np.isfinite(tp[ok])]
    sp = np.where((t[:, None] >= tp[cols]) & (t[:, None] <= tp[cols] + SURGE_YEARS), price[:, cols], -np.inf).argmax(0)
    miles["surge peak"] = {"within_years": SURGE_YEARS,
                           "price": [float(x) for x in np.percentile(price[sp, cols], (25, 50, 75))],
                           "years_after_tipping": float(np.median(t[sp] - tp[cols]))}
    miles["tipping point"] = {"paths": int(len(cols)),
                              "users": [float(x) for x in np.percentile(at_tipping(o, n)[cols], (25, 50, 75))],
                              "price": [float(x) for x in np.percentile(at_tipping(o, price)[cols], (25, 50, 75))]}
    for yr in (20, 40, 60):
        i = min(len(t) - 1, int(np.searchsorted(t, yr)))
        miles[f"year {yr}"] = {"price": [float(x) for x in np.percentile(price[i, ok], (25, 50, 75))],
                               "users": [float(x) for x in np.percentile(n[i, ok], (25, 50, 75))]}
    # long-run trends, TREND_FROM to the horizon, per path: log slopes of price and net supply,
    # and coins burned over tail coins issued (fee burn at the minimum fee plus the attention burn)
    i, j = int(np.searchsorted(t, TREND_FROM)), int(np.searchsorted(t, MATURITY_YEAR))
    span = float(t[-1] - t[i])
    slope = np.log(price[-1, ok] / price[i, ok]) / span
    supply = np.log(o["M"][-1, ok] / o["M"][i, ok]) / span
    ratio = (o["burn_blk"][j:, ok] / o["T"][j:, ok]).mean(0)
    trend = {"from_year": TREND_FROM, "to_year": float(t[-1]), "burn_from_year": MATURITY_YEAR,
             "price_per_year": [float(x) for x in np.percentile(slope, (10, 50, 90))],
             "net_supply_per_year": float(np.median(supply)),
             "burn_over_tail": float(np.median(ratio))}
    return {"graphics": picks, "curves": curves, "milestones": miles, "trend": trend,
            "after_tipping": after_tipping(o, ok, bands)}


def case_row(label: str, s: dict, ceiling_growth: float, attention: str) -> dict:
    """One row of the case table: the figures of `summarise` without the curves."""
    return {"case": label, "ceiling_growth": ceiling_growth, "attention": attention,
            "tipping_calendar": {name: g["calendar"] for name, g in s["graphics"].items()},
            "after_tipping": s["after_tipping"], "trend": s["trend"],
            "surge_peak_usd": s["milestones"]["surge peak"]["price"][1],
            "price_usd": {yr: s["milestones"][f"year {yr}"]["price"][1] for yr in (20, 40, 60)},
            "users": {yr: s["milestones"][f"year {yr}"]["users"][1] for yr in (20, 40, 60)}}


def main() -> None:
    args = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    args.add_argument("--ad-growth", type=float, default=AD_GROWTH,
                      help=f"real growth of attention spending per user per year (default {AD_GROWTH})")
    args.add_argument("--ceiling-growth", type=float, default=CEILING_GROWTH,
                      help=f"growth of the reachable population per year (default {CEILING_GROWTH})")
    args.add_argument("--workers", type=int, default=8)
    opt = args.parse_args()
    grow, rise = opt.ad_growth, opt.ceiling_growth
    sim.OUT_DIR.mkdir(parents=True, exist_ok=True)
    with Pool(opt.workers) as pool:
        table, paths = timing(pool)
        base = pooled([paths[key] for key in PUBLISHED])
        t, tp = base["t"], base["tp"]
        ok = np.flatnonzero(np.isfinite(tp))
        order = ok[np.argsort(tp[ok])]
        groups = (("early", (0.0, 0.2), "If adoption catches early"),
                  ("typical", (0.4, 0.6), "A middle-of-the-road path"),
                  ("late", (0.8, 1.0), "If adoption takes its time"))
        bands = {name: order[int(lo * len(order)):int(hi * len(order))] for name, (lo, hi), _ in groups}

        # the assumption published before: the baseline's year-40 break-even, a whole dollar
        even40 = break_even(base, ok, MATURITY_YEAR)
        usd40 = float(round(even40["usd_per_user_per_year"]))
        launch40 = usd40 * math.exp(-grow * MATURITY_YEAR)
        before = case_run(pool, launch40, grow)
        before_rise = case_run(pool, launch40, grow, rise)
        # break-even at the tipping point, fixed ceiling
        launch_fixed, spend_fixed = tipping_spend(base, ok, bands, grow)
        tipping = case_run(pool, launch_fixed, grow)
        # the headline: ceiling growth, and break-even at the tipping point of the no-burn run with it
        plain = case_run(pool, 0.0, 0.0, rise)
        launch, spend = tipping_spend(plain, ok, bands, grow)
        head = case_run(pool, launch, grow, rise)
        # sensitivity: break-even against all issuance (tail and bootstrap), not the tail
        launch_all, spend_all = tipping_spend(plain, ok, bands, grow, "issuance")
        every = case_run(pool, launch_all, grow, rise)

    s_head, s_plain = summarise(head, ok, bands), summarise(plain, ok, bands)
    usd = lambda v: f"${v:.0f}"
    by_tip = lambda rec: f"break-even with the {'tail' if rec['break_even_against'] == 'tail' else 'tail and bootstrap'} at each path's tipping point (median {usd(rec['usd_at_tipping'][1])} per user per year), growing {grow:.0%} a year"
    by_40 = f"{usd(usd40)} per user per year at year {MATURITY_YEAR:g}, growing {grow:.0%} a year"
    cases = [case_row("no burn, fixed ceiling (baseline)", summarise(base, ok, bands, False), 0.0, "none"),
             case_row("published before", summarise(before, ok, bands, False), 0.0, by_40),
             case_row("published before + ceiling growth", summarise(before_rise, ok, bands, False), rise, by_40),
             case_row("break-even at tipping, fixed ceiling", summarise(tipping, ok, bands, False), 0.0, by_tip(spend_fixed)),
             case_row("ceiling growth, no burn (the dashed comparison)", s_plain, rise, "none"),
             case_row("headline: ceiling growth + break-even at tipping", s_head, rise, by_tip(spend)),
             case_row("sensitivity: break-even against all issuance", summarise(every, ok, bands, False), rise, by_tip(spend_all))]
    assumptions = {
        "ceiling_growth": {"per_year": rise, "users_at_launch": PUBLISHED[0][1], "users_at_horizon": float(np.median(head["C"][-1])),
                           "note": "simulate(ceiling_growth=...): the user ceiling, the reachable population, grows from launch"},
        "attention_burn": spend | {
            "ad_growth": grow, "size_in_headline_run": spend_size(head, ok, launch, grow),
            "note": "simulate(ad_usd=per-path dollars at launch, ad_growth=...): dollars burned for attention per user "
                    "per year, paid in XPI at the current price. Each path's level is the break-even of the no-burn run "
                    "with the same ceiling growth at that path's tipping time (a year of tail issuance in dollars over "
                    "the users), discounted to launch at ad_growth. The bootstrap is still paying out at the tipping "
                    "point and is not part of this break-even."},
        "published_before": {"ad_usd_at_maturity": usd40, "maturity_year": MATURITY_YEAR, "ad_growth": grow,
                             "ad_usd_at_launch": launch40, "break_even_no_burn": even40},
        "sensitivity_all_issuance": spend_all}

    q = lambda o, cols, pcs=(50,): aligned_median(o, cols, pcs)
    step = float(t[1] - t[0])
    after = {"step_years": step,
             "all": {"P": q(head, ok, (25, 50, 75)), "P_no_burn": q(plain, ok)[0]},
             **{name: {"P": q(head, band)[0], "P_no_burn": q(plain, band)[0]} for name, band in bands.items()}}
    for name, _, sub in groups:
        band = bands[name]
        (sim.OUT_DIR / f"rapture-{name}.svg").write_text(
            chart(t, np.median(head["N"][:, band], axis=1), np.median(head["P"][:, band], axis=1),
                  float(np.nanmedian(head["tp"][band])), sub,
                  f"Assumes attention spending at break-even with the tail at the tipping point (median {usd(spend['usd_at_tipping'][1])} per person "
                  f"per year), growing {100 * grow:g}% a year; reachable people growing {100 * rise:g}% a year.") + "\n")
    (sim.OUT_DIR / "rapture-paths.json").write_text(json.dumps({
        "launch": LAUNCH, "assumptions": assumptions, "ceiling": [float(x) for x in np.median(head["C"], axis=1)],
        "curves": s_head["curves"], "milestones": s_head["milestones"], "trend": s_head["trend"],
        "after_tipping": s_head["after_tipping"], "aligned": after,
        "no_burn": {k: s_plain[k] for k in ("curves", "milestones", "trend", "after_tipping")}}) + "\n")
    (sim.OUT_DIR / "rapture.json").write_text(json.dumps({
        "years": YEARS, "draws": DRAWS, "assumptions": assumptions, "graphics": s_head["graphics"],
        "graphics_no_burn": s_plain["graphics"], "cases": cases, "timing": table},
        indent=1, sort_keys=True) + "\n")
    print(f"{'regime|ceiling':>18} tips  rising@60y  tipping year p10/50/90   takeoff year      users at tipping (median)  price")
    for key, v in table.items():
        if v["tipping_year"]:
            print(f"{key:>18} {100 * v['tips']:3.0f}%  {100 * v['still_rising_at_60y']:3.0f}%   {v['tipping_year']}   {v['takeoff_year']}   "
                  f"{sim._fmt(v['users_at_tipping'][1])}   ${v['price_usd_at_tipping'][1]}")
        else:
            print(f"{key:>18} {100 * v['tips']:3.0f}%  {100 * v['still_rising_at_60y']:3.0f}%")
    for label, rec in (("fixed ceiling", spend_fixed), ("headline", spend), ("all issuance", spend_all)):
        m = rec["at_tipping_medians"]
        print(f"break-even at tipping ({label}): median ${rec['usd_at_tipping'][1]:.2f} per user per year "
              f"(middle half ${rec['usd_at_tipping'][0]:.2f} to ${rec['usd_at_tipping'][2]:.2f}; "
              + ", ".join(f"{k} ${v:.2f}" for k, v in rec["usd_at_tipping_by_group"].items())
              + f"); at launch ${rec['usd_at_launch'][1]:.2f}; tail {m['tail_xpi_per_year']:.4g} and bootstrap {m['bootstrap_xpi_per_year']:.4g} XPI/yr, "
              f"${m['price_usd']:.4g}, {m['users']:.4g} users")
    pc = lambda v: f"{100 * v:+.2f}%"
    for row in cases:
        a, tr = row["after_tipping"], row["trend"]
        print(f"{row['case']:>50}: n={a['paths']} price {pc(a['price_per_year'][0])} then {pc(a['price_per_year'][1])}, supply {pc(a['net_supply_per_year'][0])} then "
              f"{pc(a['net_supply_per_year'][1])}, falling {a['share_of_paths_falling_first_decade']:.0%}, burn/tail {a['burn_over_tail_first_decade']:.2f} burn/all "
              f"{a['burn_over_all_issuance_first_decade']:.2f}, 25-60 {pc(tr['price_per_year'][1])}, surge {100 * row['surge_peak_usd']:.1f}c, "
              + "/".join(f"{100 * row['price_usd'][y]:.2f}c" for y in (20, 40, 60))
              + "; from surge peak " + " ".join(f"{k} {v['change']:+.0%}" for k, v in a["from_surge_peak"].items()))
    for when_, v in assumptions["attention_burn"]["size_in_headline_run"].items():
        print(f"headline spending at {when_}: ${v['usd_per_user_per_year']:.0f} per user, ${v['usd_per_year'] / 1e9:.0f} billion a year, "
              f"{v['share_of_market_value_per_year']:.1%} of market value a year, burn/tail {v['burn_over_tail']:.2f}, burn/all issuance {v['burn_over_all_issuance']:.2f}")
    print("graphics:", s_head["graphics"])


if __name__ == "__main__":
    main()
