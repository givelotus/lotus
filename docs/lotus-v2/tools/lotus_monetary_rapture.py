"""When the tipping point could come, and the adoption curve drawn for the site.

Runs the proposed constants (lotus_monetary_sim.PROPOSED) for 60 years in each
adoption regime and user ceiling. The tipping point of a path is the peak of
its 12-month mean dN/dt, the inflection of the user curve. Paths that never
reach 10% of the ceiling have none.

Writes research/monetary-sim/rapture.json (timing by regime and ceiling) and
rapture-early.svg, rapture-typical.svg, rapture-late.svg: the median user curve
of the earliest fifth, the middle fifth and the latest fifth of the paths that
tip (modest and fast regimes, 1 billion ceiling), on a calendar axis from a
21 December 2026 launch, in the style of the "People you can pay or be paid
by" chart on lotus.net/why-lotus.

Run: python3 docs/lotus-v2/tools/lotus_monetary_rapture.py   (about a minute). Deterministic.
"""

from __future__ import annotations

import json

import numpy as np

import lotus_monetary_sim as sim

YEARS = 60.0
DRAWS = 96
INK, FILL, PAPER, RULE = "#5b0f7a", "#c9a8d6", "#f3ebf7", "#dccfe6"


def timing() -> tuple[dict, dict]:
    table, paths = {}, {}
    for regime in ("slow", "modest", "fast", "boom-bust"):
        for ceil in sim.CEILINGS:
            o = sim.simulate(sim.draw(DRAWS, regime, seed=11), sim.PROPOSED, ceiling=ceil, years=YEARS, seed=11)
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
            paths[(regime, ceil)] = (o["t"], o["N"], o["P"], tp)
    return table, paths


LAUNCH = 2026 + 355 / 365  # 21 December 2026


def when(year: float) -> str:
    return f"{int(LAUNCH + year)}"


USD_PER_AVU_2026 = 0.10


def money(p: float) -> str:
    if p >= 1:
        return f"${p:.2f}"
    if p >= 0.01:
        return f"{100 * p:.0f}¢" if p >= 0.095 else f"{100 * p:.1f}¢"
    return f"{100 * p:.2g}¢"


def avu(p: float) -> str:
    a = p / USD_PER_AVU_2026
    if a >= 10:
        return f"{a:.0f} AVU"
    if a >= 1:
        return f"{a:.1f} AVU"
    if a >= 0.01:
        return f"{a:.2f} AVU"
    if a >= 0.001:
        return f"{a:.3f} AVU"
    return f"{a:.2g} AVU"


def people(n: float) -> str:
    for div, unit in ((1e9, "billion"), (1e6, "million"), (1e3, "thousand")):
        if n >= div:
            return f"{float(f'{n / div:.2g}'):g} {unit}"
    return f"{n:.0f}"


def chart(t, n, price, tip, subtitle) -> str:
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
        g.append(f'<text x="{x:.0f}" y="{h - B + 106}" font-size="14" fill="#2a2030">Around {avu(p)} ({money(p)} 2026 USD)</text>')
    g.append(f'<text x="{L}" y="{h - 18}" font-size="11.5" fill="#5a4a66">Median of simulated paths that tip, toward 1B people. 1 AVU = 1 kWh ≈ 10¢ (2026 USD); nominal USD rises with inflation.</text>')
    g.append("</svg>")
    return "\n".join(g)


def main() -> None:
    table, paths = timing()
    sim.OUT_DIR.mkdir(parents=True, exist_ok=True)
    picks, curves = {}, {}
    n, price, tp = [], [], []
    for regime in ("modest", "fast"):
        t, a, b, c = paths[(regime, 1e9)]
        n.append(a); price.append(b); tp.append(c)
    n, price, tp = np.hstack(n), np.hstack(price), np.concatenate(tp)
    ok = np.flatnonzero(np.isfinite(tp))
    order = ok[np.argsort(tp[ok])]
    for name, (lo, hi), sub in (("early", (0.0, 0.2), "If adoption catches early"),
                                ("typical", (0.4, 0.6), "A middle-of-the-road path"),
                                ("late", (0.8, 1.0), "If adoption takes its time")):
        band = order[int(lo * len(order)):int(hi * len(order))]
        tip = float(np.median(tp[band]))
        picks[name] = {"tipping_year": round(tip, 1), "calendar": when(tip), "paths": int(len(band))}
        curves[name] = {"tip": tip, "t": [float(x) for x in t],
                        **{key: [[float(x) for x in np.percentile(arr[:, band], pc, axis=1)] for pc in (25, 50, 75)]
                           for key, arr in (("N", n), ("P", price))}}
        (sim.OUT_DIR / f"rapture-{name}.svg").write_text(
            chart(t, np.median(n[:, band], axis=1), np.median(price[:, band], axis=1), tip, sub) + "\n")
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
                           "years_after_tipping": float(np.median(t[pk] - tp[ok]))}
    for yr in (20, 40, 60):
        i = min(len(t) - 1, int(np.searchsorted(t, yr)))
        miles[f"year {yr}"] = {"price": [float(x) for x in np.percentile(price[i, ok], (25, 50, 75))],
                               "users": [float(x) for x in np.percentile(n[i, ok], (25, 50, 75))]}
    (sim.OUT_DIR / "rapture-paths.json").write_text(json.dumps({"launch": LAUNCH, "curves": curves, "milestones": miles}) + "\n")
    (sim.OUT_DIR / "rapture.json").write_text(json.dumps({"years": YEARS, "draws": DRAWS, "graphics": picks, "timing": table}, indent=1, sort_keys=True) + "\n")
    print(f"{'regime|ceiling':>18} tips  rising@60y  tipping year p10/50/90   takeoff year      users at tipping (median)  price")
    for key, v in table.items():
        if v["tipping_year"]:
            print(f"{key:>18} {100 * v['tips']:3.0f}%  {100 * v['still_rising_at_60y']:3.0f}%   {v['tipping_year']}   {v['takeoff_year']}   "
                  f"{sim._fmt(v['users_at_tipping'][1])}   ${v['price_usd_at_tipping'][1]}")
        else:
            print(f"{key:>18} {100 * v['tips']:3.0f}%  {100 * v['still_rising_at_60y']:3.0f}%")
    print("graphics:", picks)


if __name__ == "__main__":
    main()
