"""When the tipping point could come, and the adoption curve drawn for the site.

Runs the proposed constants (lotus_monetary_sim.PROPOSED) for 60 years in each
adoption regime and user ceiling. The tipping point of a path is the peak of
its 12-month mean dN/dt, the inflection of the user curve. Paths that never
reach 10% of the ceiling have none.

The published paths (modest and fast regimes, 1 billion ceiling) are run twice
from the same seeds: without any attention burn, and with attention spending
burned per user per year, budgeted in dollars (`ad_usd` and `ad_growth` of
lotus_monetary_sim.simulate). The burn assumption is named and recorded in the
outputs: spending reaches the break-even of the no-burn run at MATURITY_YEAR
(the dollar value of a year of tail issuance over the users, medians of the
paths that tip, rounded to a whole dollar) and grows AD_GROWTH a year in real
terms. --ad-usd-at-maturity and --ad-growth replace the two figures.

The early, typical and late groups are the earliest fifth, the middle fifth and
the latest fifth of the paths that tip in the no-burn run; the burn run reports
the same paths, so the burn is the only difference between the two.

Writes research/monetary-sim/rapture.json (timing by regime and ceiling without
the burn, and the burn assumption), rapture-paths.json (both runs) and
rapture-early.svg, rapture-typical.svg, rapture-late.svg: the median user curve
of each group in the burn run, on a calendar axis from a 21 December 2026
launch, in the style of the "People you can pay or be paid by" chart on
lotus.net/why-lotus.

Run: python3 docs/lotus-v2/tools/lotus_monetary_rapture.py   (about a minute). Deterministic.
"""

from __future__ import annotations

import argparse
import json
import math

import numpy as np

import lotus_monetary_sim as sim

YEARS = 60.0
DRAWS = 96
SEED = 11
PUBLISHED = (("modest", 1e9), ("fast", 1e9))  # the regimes and ceiling the site draws
# The attention-burn assumption of the published paths.
MATURITY_YEAR = 40.0  # years after launch at which spending is at break-even
AD_GROWTH = 0.02      # real growth of attention spending per user, per year
TREND_FROM = 25.0     # long-run trends are measured from this year to the horizon
SURGE_YEARS = 10.0    # the surge peak is the highest price this long after the tipping point
INK, FILL, PAPER, RULE = "#5b0f7a", "#c9a8d6", "#f3ebf7", "#dccfe6"


def timing() -> tuple[dict, dict]:
    table, paths = {}, {}
    for regime in ("slow", "modest", "fast", "boom-bust"):
        for ceil in sim.CEILINGS:
            o = sim.simulate(sim.draw(DRAWS, regime, seed=SEED), sim.PROPOSED, ceiling=ceil, years=YEARS, seed=SEED)
            w = sim.window(o)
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
    g.append(f'<text x="{L}" y="{h - (30 if burn else 18)}" font-size="11.5" fill="#5a4a66">Median of simulated paths that tip, toward 1 billion people. A model scenario, not a promise.</text>')
    if burn:
        g.append(f'<text x="{L}" y="{h - 13}" font-size="11.5" fill="#5a4a66">{burn}</text>')
    g.append("</svg>")
    return "\n".join(g)


def pooled(runs: list[dict]) -> dict:
    """The published runs side by side: one column per path."""
    out = {k: np.hstack([o[k] for o in runs]) for k in ("N", "P", "M", "T", "burn_blk")}
    return out | {"t": runs[0]["t"], "tp": np.concatenate([o["tp"] for o in runs])}


def burn_run(ad_usd: float, ad_growth: float) -> dict:
    """The published paths again, same draws and seeds, with the attention burn."""
    runs = []
    for regime, ceil in PUBLISHED:
        o = sim.simulate(sim.draw(DRAWS, regime, seed=SEED), sim.PROPOSED, ceiling=ceil, years=YEARS, seed=SEED,
                         ad_usd=ad_usd, ad_growth=ad_growth)
        runs.append(o | {"tp": sim.window(o)["t_peak"]})
    return pooled(runs)


def break_even(o: dict, ok: np.ndarray, year: float) -> dict:
    """Attention spending per user per year whose burn equals the tail issuance at `year`:
    the dollar value of a year of tail over the users, each a median of the paths `ok`."""
    i = min(len(o["t"]) - 1, int(np.searchsorted(o["t"], year)))
    tail = float(np.median(o["T"][i, ok])) * sim.BLOCKS_PER_YEAR
    price, users = float(np.median(o["P"][i, ok])), float(np.median(o["N"][i, ok]))
    return {"year": year, "tail_xpi_per_year": tail, "price_usd": price, "users": users,
            "usd_per_user_per_year": tail * price / users}


def summarise(o: dict, ok: np.ndarray, bands: dict, ad_at=lambda year: 0.0) -> tuple[dict, dict, dict, dict]:
    """Graphics picks, band curves, milestones and long-run trends of one run over the paths `ok`."""
    t, n, price, tp = o["t"], o["N"], o["P"], o["tp"]
    picks, curves = {}, {}
    for name, band in bands.items():
        tip = float(np.nanmedian(tp[band]))
        picks[name] = {"tipping_year": round(tip, 1), "calendar": when(tip), "paths": int(len(band))}
        curves[name] = {"tip": tip, "t": [float(x) for x in t],
                        **{key: [[float(x) for x in np.percentile(arr[:, band], pc, axis=1)] for pc in (25, 50, 75)]
                           for key, arr in (("N", n), ("P", price))}}
    # milestones over the paths that tip (modest and fast, 1 billion ceiling): when, and at what price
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
    # share of market value burned for attention per year, from MATURITY_YEAR on
    share = np.array([ad_at(float(x)) for x in t[j:]])[:, None] * n[j:, ok] / (price[j:, ok] * o["M"][j:, ok])
    trend = {"from_year": TREND_FROM, "to_year": float(t[-1]), "burn_from_year": MATURITY_YEAR,
             "price_per_year": [float(x) for x in np.percentile(slope, (10, 50, 90))],
             "net_supply_per_year": float(np.median(supply)),
             "burn_over_tail": float(np.median(ratio)),
             "attention_burn_share_of_value_per_year": float(np.median(share.mean(0)))}
    return picks, curves, miles, trend


def main() -> None:
    args = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    args.add_argument("--ad-usd-at-maturity", type=float, default=None,
                      help=f"attention spending burned per user per year at year {MATURITY_YEAR:g}, in dollars "
                           "(default: the break-even of the no-burn run, rounded to a whole dollar)")
    args.add_argument("--ad-growth", type=float, default=AD_GROWTH,
                      help=f"real growth of that spending per year (default {AD_GROWTH})")
    opt = args.parse_args()
    table, paths = timing()
    sim.OUT_DIR.mkdir(parents=True, exist_ok=True)
    base = pooled([paths[key] for key in PUBLISHED])
    t, tp = base["t"], base["tp"]
    ok = np.flatnonzero(np.isfinite(tp))
    order = ok[np.argsort(tp[ok])]
    groups = (("early", (0.0, 0.2), "If adoption catches early"),
              ("typical", (0.4, 0.6), "A middle-of-the-road path"),
              ("late", (0.8, 1.0), "If adoption takes its time"))
    bands = {name: order[int(lo * len(order)):int(hi * len(order))] for name, (lo, hi), _ in groups}

    even = break_even(base, ok, MATURITY_YEAR)
    at_maturity = float(round(even["usd_per_user_per_year"])) if opt.ad_usd_at_maturity is None else opt.ad_usd_at_maturity
    at_launch = at_maturity * math.exp(-opt.ad_growth * MATURITY_YEAR)
    ad_at = lambda year: at_launch * math.exp(opt.ad_growth * year)
    assumption = {"ad_usd_at_maturity": at_maturity, "maturity_year": MATURITY_YEAR, "ad_growth": opt.ad_growth,
                  "ad_usd_at_launch": at_launch, "ad_usd_at_horizon": ad_at(YEARS),
                  "derived_from_break_even": opt.ad_usd_at_maturity is None, "break_even_no_burn": even,
                  "note": "simulate(ad_usd=ad_usd_at_launch, ad_growth=ad_growth): dollars burned for attention per "
                          "user per year, paid in XPI at the current price"}
    burn = burn_run(at_launch, opt.ad_growth)

    no_picks, no_curves, no_miles, no_trend = summarise(base, ok, bands)
    picks, curves, miles, trend = summarise(burn, ok, bands, ad_at)
    for name, _, sub in groups:
        band = bands[name]
        (sim.OUT_DIR / f"rapture-{name}.svg").write_text(
            chart(t, np.median(burn["N"][:, band], axis=1), np.median(burn["P"][:, band], axis=1),
                  float(np.nanmedian(burn["tp"][band])), sub,
                  f"Assumes ${at_maturity:g} of attention spending burned per person per year by {when(MATURITY_YEAR)}, "
                  f"growing {100 * opt.ad_growth:g}% a year in real terms.") + "\n")
    (sim.OUT_DIR / "rapture-paths.json").write_text(json.dumps({
        "launch": LAUNCH, "attention_burn": assumption, "curves": curves, "milestones": miles, "trend": trend,
        "no_burn": {"curves": no_curves, "milestones": no_miles, "trend": no_trend}}) + "\n")
    (sim.OUT_DIR / "rapture.json").write_text(json.dumps({
        "years": YEARS, "draws": DRAWS, "attention_burn": assumption, "graphics": picks,
        "graphics_no_burn": no_picks, "trend": trend, "trend_no_burn": no_trend, "timing": table},
        indent=1, sort_keys=True) + "\n")
    print(f"{'regime|ceiling':>18} tips  rising@60y  tipping year p10/50/90   takeoff year      users at tipping (median)  price")
    for key, v in table.items():
        if v["tipping_year"]:
            print(f"{key:>18} {100 * v['tips']:3.0f}%  {100 * v['still_rising_at_60y']:3.0f}%   {v['tipping_year']}   {v['takeoff_year']}   "
                  f"{sim._fmt(v['users_at_tipping'][1])}   ${v['price_usd_at_tipping'][1]}")
        else:
            print(f"{key:>18} {100 * v['tips']:3.0f}%  {100 * v['still_rising_at_60y']:3.0f}%")
    print(f"break-even at year {MATURITY_YEAR:g}, no burn: {even['tail_xpi_per_year']:.4g} XPI/yr of tail at "
          f"${even['price_usd']:.4g} over {even['users']:.4g} users = ${even['usd_per_user_per_year']:.2f} per user per year")
    print(f"attention burn: ${at_maturity:g} per user per year at year {MATURITY_YEAR:g}, growing {opt.ad_growth:.0%}/yr "
          f"(${at_launch:.2f} at launch, ${ad_at(YEARS):.2f} at year {YEARS:g})")
    for label, tr, ms in (("no burn", no_trend, no_miles), ("with burn", trend, miles)):
        lo, mid, hi = (100 * x for x in tr["price_per_year"])
        print(f"{label:>10}: burn/tail {tr['burn_over_tail']:.2f}  net supply {100 * tr['net_supply_per_year']:+.2f}%/yr  "
              f"price {mid:+.2f}%/yr (p10 {lo:+.2f}, p90 {hi:+.2f})  price y20/40/60 "
              + "/".join(f"{100 * ms[f'year {y}']['price'][1]:.2f}c" for y in (20, 40, 60))
              + f"  surge peak {100 * ms['surge peak']['price'][1]:.1f}c, {ms['surge peak']['years_after_tipping']:.1f} years after tipping")
    print("graphics:", picks)
    print("graphics, no burn:", no_picks)


if __name__ == "__main__":
    main()
