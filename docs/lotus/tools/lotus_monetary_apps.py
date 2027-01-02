"""The main forecast: users from the accounts that exist today, with and without the apps.

Every path starts from START_ACCOUNTS, the verified Lotus accounts counted on 1 January 2027.
That number is the only measurement here. EVERY APP NUMBER BELOW IS AN ASSUMPTION,
ours, derived from the mechanism in its reason.
Replace a row of SOURCES or KEEPERS when an app has real sign-up and retention numbers.

People an app brings
  new people a month = reach growth + replacement of the share who leave each month
                       (or the row itself, where leave is None: it already counts new people)
                       (or `first`: people a month who get a first XPI, straight lines between)
  first XPI          = new people x share who open their own wallet and get a first XPI
  stay               = first XPI x the path's own gifting rate (2 to 25%), inside simulate()
  `reach` is read at months 3, 12 and 24 after the app starts, then held flat.

The same person in two apps is counted once (`combined`): at any moment the app that brings
most counts in full, and every other app loses the share OVERLAP, people already counted.

Rapture is different: its users write to people outside the network by ordinary email, so it
grows with the network. PadmaSwap and Lotus Top Up find nobody new: they give people who
already hold XPI a reason to stay, so they lower the yearly rate of leaving.

The model's price effect, where a rising price brings in users, is off: from a few dozen
users the modelled price rises hundreds of times over, and the forecast would be that price.

Run: python3 docs/lotus/tools/lotus_monetary_apps.py           writes research/monetary-sim/apps.json
     python3 docs/lotus/tools/lotus_monetary_apps.py --check    checks the model, writes nothing
Deterministic.
"""

from __future__ import annotations

import json
import math
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np

import lotus_monetary_sim as sim

START_ACCOUNTS = 61.0  # verified accounts, 1 January 2027
YEARS = 60.0
DRAWS = 384
CASES = ("low", "base", "high")

# ---------------------------------------------------------------------------------------------
# The inputs. `start` is months from launch; an app that is not launched has an assumed month.
# ---------------------------------------------------------------------------------------------
SOURCES = {
    # app: start, leave a month, reach at months 3/12/24, share who get a first XPI, reason
    "LearnGains": dict(start=0, leave=0.18, share=(0.75, 0.75, 0.75),
                       reach=((250, 2_000, 8_000), (1_200, 12_000, 50_000), (4_000, 45_000, 180_000)),
                       why="Monthly learners and the 18% who leave each month are from its business plan; 75% choose to "
                           "be paid in XPI (assumed)."),
    "FairClassifieds": dict(start=6, first=((1, 2, 4, 10), (10, 30, 100, 330), (100, 250, 750, 2_300)),
                            why="People a month who get a first XPI, in months 0, 6, 12 and 24: round numbers of "
                                "our own (assumed). XPI is optional there, so few do."),
    "Harold": dict(start=0, leave=0.05, share=(0.01, 0.03, 0.08),
                   reach=((500, 3_000, 12_500), (3_000, 25_000, 100_000), (15_000, 135_000, 525_000)),
                   why="Group members reached: 30, 250 and 1,000 groups of 100 people, 5% new members a month; "
                       "3 in 100 open a wallet for a tip (all assumed)."),
    "xpi.win": dict(start=3, leave=None, share=(0.02, 0.10, 0.35),
                    reach=((200, 800, 1_600), (1_000, 4_000, 8_000), (4_000, 16_000, 40_000)),
                    why="Not properly launched. New visitors a month: 1,000, 4,000 and 8,000. A quarter finish a "
                        "game, every second player brings a friend to play against, and 1 in 4 opens a wallet "
                        "to play for coins: 0.25 x 1.5 x 0.25, about 1 in 10 (all assumed)."),
    "Wallet and mining": dict(start=0, leave=None, share=(0.02, 0.05, 0.10),
                              reach=((200, 400, 800), (1_000, 2_000, 4_000), (4_000, 10_000, 20_000)),
                              why="New visitors a month who come to the web wallet by themselves, and 1 in 20 mines "
                                  "a first XPI in the browser (assumed). People sent there by another app are "
                                  "counted under that app."),
}
RAPTURE = dict(start=0, users=(0.10, 0.25, 0.50), writes=(5, 10, 20), stay=(0.01, 0.02, 0.05),
               why="1 in 4 users is on Rapture and writes to 10 new outside people a year; 1 in 50 of those "
                   "joins and stays (assumed).")
KEEPERS = {
    # app: start, share of users who use it, share of their leaving it prevents, reason
    "PadmaSwap": dict(start=6, use=(0.05, 0.15, 0.30), keeps=(0.05, 0.10, 0.20),
                      why="Trading needs XPI first, so it finds nobody new. 15% of users trade and leave 10% "
                          "less often (assumed)."),
    "Lotus Top Up": dict(start=6, use=(0.05, 0.10, 0.25), keeps=(0.10, 0.20, 0.30),
                         why="Gives holders something to spend on. 10% of users buy airtime or gift cards and "
                             "leave 20% less often (assumed)."),
}
# share of the people one app brings that a bigger app has already brought (assumed)
OVERLAP = {"low": 0.5, "base": 0.3, "high": 0.2}

APPS = (*SOURCES, "Rapture", *KEEPERS)
LEVELS = {"50 thousand": 5e4, "250 thousand": 2.5e5, "1 million": 1e6}


def new_people(row: dict, i: int, year: float) -> float:
    """First-time XPI holders a year from one app, `year` years after launch."""
    m = 12.0 * year - row["start"]
    if m <= 0:
        return 0.0
    m = min(m, 24.0 - 0.01)
    if "first" in row:
        return 12.0 * float(np.interp(m, (0, 6, 12, 24), row["first"][i]))
    at = lambda x: (row["reach"][i][0] * x / 3.0 if x < 3.0
                    else math.exp(np.interp(x, (3, 12, 24), np.log(row["reach"][i]))))
    a_month = at(m) if row["leave"] is None else (at(m + 0.01) - at(m)) / 0.01 + row["leave"] * at(m)
    return 12.0 * a_month * row["share"][i]


def combined(flows: list[float], overlap: float) -> float:
    """People brought by several apps, each person once: the biggest in full, the rest less the overlap."""
    return (1.0 - overlap) * sum(flows) + overlap * max(flows, default=0.0)


def settings(case: str, skip=(), only=None, start=None, level=None, overlap=None) -> dict:
    """simulate() arguments for a case. `skip` drops apps, `only` keeps one, `start` moves start months,
    `level` puts one source in another case."""
    if case == "none":
        return {}
    i = CASES.index(case)
    on = [a for a in APPS if a not in skip and (only is None or a == only)]
    at = lambda a, row: {**row, "start": (start or {}).get(a, row["start"])}
    sources = [(at(a, r), CASES.index((level or {}).get(a, case))) for a, r in SOURCES.items() if a in on]
    keepers = [at(a, r) for a, r in KEEPERS.items() if a in on]
    share = OVERLAP[case] if overlap is None else overlap
    reach = RAPTURE["users"][i] * RAPTURE["writes"][i] * RAPTURE["stay"][i] if "Rapture" in on else 0.0

    def keep(y):
        left = 1.0
        for r in keepers:
            left *= 1.0 - (r["use"][i] * r["keeps"][i] if 12.0 * y >= r["start"] else 0.0)
        return 1.0 - left
    return {"app_seed": (lambda y: combined([new_people(r, c, y) for r, c in sources], share)) if sources else None,
            "app_reach": (lambda y: reach if 12.0 * y >= RAPTURE["start"] else 0.0) if reach else 0.0,
            "app_keep": keep if keepers else None}


def drivers(case: str) -> dict:
    """The three simulate() inputs of a case at months 0 to 36, for the browser model; flat afterwards."""
    kw = settings(case)
    months = [m / 12 for m in range(37)]
    return {"seed": [round(kw["app_seed"](y), 1) for y in months],
            "reach": [round(kw["app_reach"](y), 6) for y in months],
            "keep": [round(kw["app_keep"](y), 6) for y in months]}


# name: (regime, price effect, years, settings)
RUNS = {f"{r}|{c}": (r, False, YEARS, dict(case=c)) for r in ("slow", "modest", "fast") for c in ("none", *CASES)}
RUNS |= {f"modest|{c}|price effect on": ("modest", True, 30.0, dict(case=c)) for c in ("none", "base")}
RUNS |= {f"modest|base|without {a}": ("modest", False, 30.0, dict(case="base", skip=(a,))) for a in APPS}
RUNS |= {f"modest|base|only {a}": ("modest", False, 30.0, dict(case="base", only=a)) for a in APPS}
RUNS |= {f"modest|base|xpi.win starts month {m}": ("modest", False, 30.0, dict(case="base", start={"xpi.win": m}))
         for m in (6, 12, 24)}
RUNS |= {f"modest|base|{a} {c}": ("modest", False, 30.0, dict(case="base", level={a: c}))
         for a in SOURCES for c in ("low", "high")}
RUNS |= {f"modest|base|overlap {o:g}": ("modest", False, 30.0, dict(case="base", overlap=o)) for o in (0.0, 0.6)}
# everybody on Lotus brings this many people a year a first XPI: the gifting rule on lotus.net/gameplan
GIFTS = (0, 4, 12, 24, 48)
RUNS |= {f"modest|base|{g} gifts a year": ("modest", False, YEARS, dict(case="base")) for g in GIFTS}


def thirds(o: dict) -> dict:
    """Early, typical and late: the fastest, middle and slowest third of ALL runs, takeoff or not."""
    n, price, tip = o["N"], o["P"], sim.window(o)["t_peak"]
    order = np.lexsort((-n[-1], np.nan_to_num(tip, nan=np.inf)))
    out = {}
    for name, ids in zip(("early", "typical", "late"), np.array_split(order, 3)):
        t = np.sort(np.nan_to_num(tip[ids], nan=np.inf))[(len(ids) - 1) // 2]
        out[name] = {"tip": float(t) if np.isfinite(t) else None,
                     "N": [[float(f"{x:.5g}") for x in np.percentile(n[:, ids], q, axis=1)] for q in (10, 50, 90)],
                     "P": [float(f"{x:.5g}") for x in np.median(price[:, ids], axis=1)]}
    return out


def run(key: str) -> tuple[str, dict]:
    regime, price_effect, years, kw = RUNS[key]
    p = sim.draw(DRAWS, regime, seed=11)
    p["n0"] = np.full(DRAWS, START_ACCOUNTS)
    if not price_effect:
        p["elast"] = np.full(DRAWS, 1e-9)
        p["churn_dd"] = np.zeros(DRAWS)
    gifts = key.endswith("gifts a year")
    if gifts:
        p["gifts"] = np.full(DRAWS, float(key.split("|")[2].split()[0]))
    o = sim.simulate(p, sim.PROPOSED, ceiling=1e9, years=years, seed=11, **settings(**kw))
    t, n = o["t"], o["N"]
    at = lambda m: n[int(np.argmin(np.abs(t - m / 12)))]
    out = {"quarterly_median": [round(START_ACCOUNTS)] + [round(float(np.median(at(m)))) for m in range(3, 37, 3)],
           "users": {f"month {m}": [round(float(x)) for x in np.percentile(at(m), (10, 50, 90))]
                     for m in (12, 24, 36, 60, 120)},
           "years_to": {}}
    for label, level in LEVELS.items():
        hit = n >= level
        first = np.where(hit.any(0), t[hit.argmax(0)], np.inf)
        # the median is over every run; a run that never gets there counts as never
        med = float(np.percentile(first, 50, method="higher"))
        out["years_to"][label] = {"median": round(med, 1) if med <= 30 else None,
                                  "within_30_years": round(float((first <= 30).mean()), 3)}
    if years >= YEARS:
        out["takeoff_within_60_years"] = round(float(np.isfinite(sim.window(o)["t_peak"]).mean()), 3)
        out["reaches_100_million"] = round(float((n.max(0) >= 1e8).mean()), 3)
    if gifts:  # the middle run of all, None where it never takes off, and the price in year 10 (2026 USD)
        tip = np.percentile(np.nan_to_num(sim.window(o)["t_peak"], nan=np.inf), 50, method="higher")
        out["median_takeoff"] = round(float(tip), 1) if np.isfinite(tip) else None
        out["price_year_10"] = float(f"{np.median(o['P'][int(np.argmin(np.abs(t - 10)))]) :.3g}")
    elif years >= YEARS and kw["case"] in ("none", "base"):  # the lines on lotus.net/economic-rapture, every three months
        out["t"] = [round(float(x), 3) for x in t[::3]]
        out["curves"] = {name: {"tip": c["tip"], "N": [x[::3] for x in c["N"]], "P": c["P"][::3]}
                         for name, c in thirds(o).items()}
    return key, out


LEAP_YEAR = 12


def leap(rule: str) -> tuple[str, list]:
    """Price with a 100x hardware leap in year 12, as a share of the same path without it (median of the paths)."""
    def price(factor):
        p = sim.draw(DRAWS, "modest", seed=11)
        p["n0"] = np.full(DRAWS, START_ACCOUNTS)
        p["elast"], p["churn_dd"] = np.full(DRAWS, 1e-9), np.zeros(DRAWS)
        p["shock_asic"], p["shock_year"] = np.full(DRAWS, factor), np.full(DRAWS, float(LEAP_YEAR))
        return sim.simulate(p, sim.PROPOSED if rule == "moving" else sim.FIXED_SET, ceiling=1e9, seed=11, shock="asic",
                            years=YEARS + 0.1, dt=2.0, rec_days=365.25, **settings("base"))["P"]
    return rule, [round(float(x), 2) for x in np.median(100 * price(100.0) / price(1.0), axis=1)][:int(YEARS)]


def check() -> None:
    """The model's own rules, on the inputs above."""
    assert combined([], 0.3) == 0 and combined([100.0], 0.3) == 100
    assert abs(combined([100.0, 50.0], 0.3) - 135.0) < 1e-9
    for a, row in SOURCES.items():
        assert all(new_people(row, i, row["start"] / 12) == 0 for i in range(3)), a
        for y in (1.0, 2.0, 5.0):
            low, base, high = (new_people(row, i, y) for i in range(3))
            assert low < base < high, (a, y)
    p = sim.draw(8, "modest", seed=11)
    plain = sim.simulate(p, sim.PROPOSED, years=3, seed=11)
    off = sim.simulate(p, sim.PROPOSED, years=3, seed=11, **settings("none"))
    zero = sim.simulate(p, sim.PROPOSED, years=3, seed=11, app_seed=lambda y: 0.0, app_reach=lambda y: 0.0,
                        app_keep=lambda y: 0.0)
    on = sim.simulate(p, sim.PROPOSED, years=3, seed=11, **settings("base"))
    for k in plain:
        assert np.array_equal(plain[k], off[k]) and np.array_equal(plain[k], zero[k]), k
    assert np.all(on["N"][-1] > plain["N"][-1])
    print("apps check ok")


def main() -> None:
    with ProcessPoolExecutor(6) as ex:
        leaps = ex.map(leap, ("fixed", "moving"))
        res = dict(ex.map(run, sorted(RUNS, key=lambda k: -RUNS[k][2])))
    (sim.OUT_DIR / "apps.json").write_text(json.dumps(
        {"years": YEARS, "draws": DRAWS, "ceiling": 1e9, "start_accounts": START_ACCOUNTS,
         "inputs": {"sources": SOURCES, "rapture": RAPTURE, "keepers": KEEPERS, "overlap": OVERLAP},
         # people who get a first XPI from each app in the first three years, before the overlap
         "first_xpi_3_years": {a: [round(sum(new_people(r, i, (m + 0.5) / 12) for m in range(36)) / 12) for i in range(3)]
                               for a, r in SOURCES.items()},
         "drivers": {c: drivers(c) for c in CASES}, "leap_year": LEAP_YEAR, "leap": dict(leaps),
         "results": {k: res[k] for k in RUNS}}) + "\n")
    print(f"{'':44} users at month 12 / 36 / 60 (median)      years to 50K / 250K / 1M      share within 30 years   takeoff")
    for k in RUNS:
        u, y = res[k]["users"], res[k]["years_to"]
        print(f"{k:44} {u['month 12'][1]:>8,} {u['month 36'][1]:>9,} {u['month 60'][1]:>10,}      "
              f"{' / '.join(str(y[l]['median']) for l in LEVELS):>22}      "
              f"{' / '.join(format(y[l]['within_30_years'], '.0%') for l in LEVELS):>18}   "
              f"{res[k].get('takeoff_within_60_years', '')}")


if __name__ == "__main__":
    check() if "--check" in sys.argv else main()
