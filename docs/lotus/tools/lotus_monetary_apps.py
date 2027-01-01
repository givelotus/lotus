"""How much sooner the network grows when the apps bring in users.

The published forecast (lotus_monetary_rapture.py) grows by gifting, outreach and
word of mouth only. This adds two apps to the same paths, with the same draws:

  LearnGains  finds its own learners and pays them their first XPI. Monthly learners
              follow the low, base and high cases of its business plan to month 24.
              New learners a year = growth + replacement of the 18% who leave a month.
              After month 24 that number is held flat. Learners stay on as XPI users
              at the path's own gifting rate (2 to 25%).
  Rapture     users write to people outside the network by ordinary email. Lasting
              users per user a year = share of users on Rapture x new outside people
              written to a year x share who join and stay. These are guesses; there
              is no data yet.

Games, trading, tips, top-ups and AI agents are still left out.

Every case runs from two starting points: the published prior (2,000 to 20,000 active
users at launch) and the 55 accounts counted on 31 December 2026.

Every case also runs with and without the model's price effect, where a rising price
brings in users and a falling one drives them out. In a network of 55 the price rises
hundreds of times over within three years, so that effect inflates early growth. The
headline is the 55-account start with the price effect off.

Writes research/monetary-sim/apps.json. Run: python3 docs/lotus/tools/lotus_monetary_apps.py
(under a minute). Deterministic.
"""

from __future__ import annotations

import json
from concurrent.futures import ProcessPoolExecutor

import numpy as np

import lotus_monetary_sim as sim

YEARS = 30.0
DRAWS = 96
CHURN_MONTH = 0.18
# monthly learners at months 3, 12 and 24
LEARNERS = {"low": (250, 2000, 8000), "base": (1200, 12000, 50000), "high": (4000, 45000, 180000)}
# share of users on Rapture, new outside people written to a year, share who join and stay
RAPTURE = {"low": (0.10, 5, 0.01), "base": (0.25, 10, 0.02), "high": (0.50, 20, 0.05)}
STARTS = {"published start": None, "55 accounts": 55.0}
LEVELS = {"10 thousand": 1e4, "50 thousand": 5e4, "250 thousand": 2.5e5, "1 million": 1e6}


def learners(case: str, year: float) -> float:
    m3, m12, m24 = LEARNERS[case]
    m = min(12.0 * year, 24.0)
    return m3 * m / 3.0 if m < 3 else float(np.exp(np.interp(m, (3, 12, 24), np.log((m3, m12, m24)))))


def new_learners(case: str, year: float) -> float:
    """People a year who try LearnGains for the first time."""
    y = min(year, 2.0 - 1e-3)
    growth = (learners(case, y + 1e-3) - learners(case, y)) / 1e-3
    return growth + 12.0 * CHURN_MONTH * learners(case, y)


CASES = {"no apps": (None, None), "LearnGains base": ("base", None), "Rapture base": (None, "base"),
         "both low": ("low", "low"), "both base": ("base", "base"), "both high": ("high", "high")}


def run(job: tuple[str, str, str, str]) -> tuple[tuple[str, str, str, str], dict]:
    regime, start, price, case = job
    lg, rap = CASES[case]
    p = sim.draw(DRAWS, regime, seed=11)
    if STARTS[start]:
        p["n0"] = np.full(DRAWS, STARTS[start])
    if price == "price effect off":
        p["elast"] = np.full(DRAWS, 1e-9)
        p["churn_dd"] = np.zeros(DRAWS)
    o = sim.simulate(p, sim.PROPOSED, ceiling=1e9, years=YEARS, seed=11,
                     app_seed=(lambda y: new_learners(lg, y)) if lg else None,
                     app_reach=float(np.prod(RAPTURE[rap])) if rap else 0.0)
    t, n = o["t"], o["N"]
    out = {"users": {}, "years_to": {}}
    # the median every 3 months for 3 years, drawn on lotus.net/economic-rapture
    out["quarterly_median"] = [round(float(np.median(p["n0"])))] + [
        round(float(np.median(n[int(np.argmin(np.abs(t - m / 12)))]))) for m in range(3, 37, 3)]
    for m in (12, 24, 36, 60):
        i = int(np.argmin(np.abs(t - m / 12)))
        out["users"][f"month {m}"] = [round(float(x)) for x in np.percentile(n[i], (10, 50, 90))]
    for label, level in LEVELS.items():
        hit = n >= level
        first = np.where(hit.any(0), t[hit.argmax(0)], np.inf)
        # the median is over every path; a path that never gets there counts as never
        med = float(np.percentile(first, 50, method="higher"))
        out["years_to"][label] = {"median": round(med, 1) if np.isfinite(med) else None,
                                  "within_3_years": float((first <= 3).mean()),
                                  "within_30_years": float(np.isfinite(first).mean())}
    return job, out


def main() -> None:
    jobs = [(r, s, e, c) for r in ("slow", "modest", "fast") for s in STARTS
            for e in ("price effect off", "price effect on") for c in CASES]
    with ProcessPoolExecutor(8) as ex:
        res = dict(ex.map(run, jobs))
    (sim.OUT_DIR / "apps.json").write_text(json.dumps(
        {"years": YEARS, "draws": DRAWS, "ceiling": 1e9, "learners": LEARNERS, "rapture": RAPTURE,
         "results": {"|".join(k): v for k, v in res.items()}}, indent=1, sort_keys=True) + "\n")
    print(f"{'':64} users at month 12 / 24 / 36 (median)   years to 50K / 1M    1M in 3y / 30y")
    for k, v in res.items():
        u, y = v["users"], v["years_to"]
        print(f"{' | '.join(k):64} {u['month 12'][1]:>9,} {u['month 24'][1]:>9,} {u['month 36'][1]:>9,}      "
              f"{y['50 thousand']['median']} / {y['1 million']['median']}     "
              f"{y['1 million']['within_3_years']:.0%} / {y['1 million']['within_30_years']:.0%}")


if __name__ == "__main__":
    main()
