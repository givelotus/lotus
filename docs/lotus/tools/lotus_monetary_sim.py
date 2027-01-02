"""Lotus reflexive monetary simulation: emergent adoption coupled to consensus issuance.

No adoption curve is prescribed. Active users N(t) come from integrating
dN/dt, whose onboarding and churn terms depend on the trailing price derivative
d(ln P)/dt, on gifting and on payment utility. Price comes from money demand
against the float that issuance, miner selling and the fee burn produce. Miners
enter and leave on revenue against a hardware cost that steps GPU -> FPGA -> ASIC.

Consensus quantities follow P05/P06: B_n = max(1, R_n >> k_boot),
T_(n+1) = isqrt(T_g^2 W_n // W_g), the sqrt(I_sub)-indexed burn floor and Q.
`exact=True` evaluates them in integers block by block (one path at a time);
the vectorised ensemble uses float64 for the same formulas, and `selfcheck()`
bounds the difference. Dollar and behavioural inputs are priors, not measurements:
see PRIORS and docs/lotus/research/plans/lotus-monetary-simulation.md.

Run:  python3 docs/lotus/tools/lotus_monetary_sim.py            (regime fan charts, tables)
      python3 docs/lotus/tools/lotus_monetary_sim.py --selfcheck
Needs numpy. Deterministic: every random draw comes from a fixed PCG64 seed.
"""

from __future__ import annotations

import json
import math
import sys
from collections import deque
from dataclasses import dataclass
from math import isqrt
from pathlib import Path

import numpy as np

ATOMS = 10**6
BLOCKS_PER_DAY = 720
DAYS_PER_YEAR = 365.25
BLOCKS_PER_YEAR = 262_980
MAX_MONEY = 1 << 62
U64 = (1 << 64) - 1
E_MIN = 1 << 34  # cu, P05
PAYMENT_CU = 1537  # standard 1-in/2-out keyhash payment, P05
COINBASE_ONLY_CU = 1438
ASERT_TAU_DAYS = 2.0 / math.log(2.0)  # two-day half-life
GPU_TREND_YEARS = 30.0  # commodity hardware keeps improving at g_gpu for this long, no longer
OUT_DIR = Path(__file__).resolve().parent.parent / "research" / "monetary-sim"


@dataclass(frozen=True)
class Consensus:
    """Monetary constants in atoms. R_0 = B_0 << k_boot."""

    k_boot: int = 20
    b0: int = 150_000 * ATOMS
    tg: int = 378 * ATOMS
    wg: int = 1_800_000_641_450_944
    # Moving reference work (0 = the fixed reference W_g). With k_ref > 0 the tail is
    # isqrt(T_g^2 W // A), where A is the mean per-block work of the last 2^k_ref blocks, blocks
    # before genesis counting as W_g ("box": a function of the header chain alone, no carried
    # value), or the carried average acc += W - (acc >> k_ref), A = acc >> k_ref ("ema").
    k_ref: int = 0
    ref: str = "box"
    # Tail anchor of the P05 subsidy index (0 = T_g). Kept apart so a larger T_g under a moving
    # reference leaves the fee floors where they were.
    tg_index: int = 0
    # Bootstrap reserve in atoms when it is not B_0 << k_boot (0 = derive it from b0).
    reserve: int = 0

    @property
    def ti(self) -> int:
        return self.tg_index or self.tg

    @property
    def r0(self) -> int:
        return self.reserve or self.b0 << self.k_boot

    def scaled(self, k_boot: int, tail_mult: float) -> "Consensus":
        """Same R_0, another bootstrap shift and tail coefficient (rho multiple)."""
        return Consensus(k_boot, self.r0 >> k_boot, int(round(self.tg * tail_mult)), self.wg,
                         self.k_ref, self.ref, self.tg_index)


CURRENT = Consensus()
# The fixed-reference set first accepted on 2026-12-05 (research/plans/lotus-monetary-simulation.md).
FIXED_SET = Consensus(22, 1_000_000 * ATOMS, 700 * ATOMS, CURRENT.wg)
# Owner decision later on 2026-12-05 (section 4c): a moving reference (two-year carried average),
# a reserve of exactly 42 trillion XPI, a base tail of 2,400,000 XPI, the P05 index on 7,000 XPI at W_g.
RESERVE = 42_000_000_000_000 * ATOMS
PROPOSED = Consensus(22, RESERVE >> 22, 2_400_000 * ATOMS, CURRENT.wg, 19, "ema", 7_000 * ATOMS, RESERVE)

# ---------------------------------------------------------------------------
# Exact integer consensus (P05/P06). Used by exact mode, selfcheck and Phase 3.
# ---------------------------------------------------------------------------


def tail_exact(c: Consensus, work: int, ref: int | None = None) -> int:
    """Tail for parent work `work`; `ref` is the moving reference A (default: the fixed W_g)."""
    return isqrt(c.tg * c.tg * work // (c.wg if ref is None else ref))


def ref_exact(c: Consensus, acc: int, work: int) -> int:
    """Advance the reference accumulator (A scaled by 2^k_ref) by one block of `work`."""
    return acc + work - (acc >> c.k_ref)


def bootstrap_exact(reserve: int, k: int, blocks: int) -> tuple[int, int]:
    """Advance the reserve `blocks` steps. Returns (reserve, issued)."""
    start = reserve
    for _ in range(blocks):
        if reserve == 0:
            break
        reserve -= max(1, reserve >> k)
    return reserve, start - reserve


def burn_floor_exact(c: Consensus, n_tx: int, subsidy: int, work: int, ema: int = E_MIN) -> int:
    """P05 R = L_own + L_tx + Q for a block of n_tx standard payments."""
    price = max(ema, E_MIN)
    own = (COINBASE_ONLY_CU * price) >> 32
    x = (PAYMENT_CU * n_tx * price) >> 32
    l_tx = isqrt(x * x * subsidy * c.wg // work // c.ti)
    cost = COINBASE_ONLY_CU + PAYMENT_CU * n_tx
    excess = max(0, cost - E_MIN)
    q = max((cost * cost) >> 32, subsidy * excess * excess // (E_MIN * E_MIN))
    return own + l_tx + q


# ---------------------------------------------------------------------------
# Priors. kind: E = measured elsewhere (range from the cited literature),
# L = Lotus-specific prior with no direct measurement, H = hardware/market estimate.
# (lo, hi, scale) with scale "log" or "lin".
# ---------------------------------------------------------------------------

PRIORS: dict[str, tuple[float, float, str, str]] = {
    # price -> adoption
    "lag_days": (30.0, 90.0, "lin", "E"),        # BIS Bulletin 69: users lag price by ~2 months
    "elast": (1.0, 5.0, "log", "E"),             # largest onboarding boost: boom-year growth / base growth
    "r_cap": (1.5, 3.0, "lin", "E"),             # fastest gross adoption /yr (crypto booms ~4x/yr, M-Pesa)
    "form": (0.0, 3.0, "lin", "E"),              # functional form of f(dlnP/dt): 3 shapes
    "loss_aversion": (1.5, 2.5, "lin", "E"),     # Odean PGR/PLR ~1.5; Tversky-Kahneman 2.25
    "hangover_yr": (1.0, 4.0, "lin", "E"),       # post-bubble winters 2014-16, 2018-20, 2022-23
    "churn_dd": (0.2, 1.0, "log", "E"),          # extra churn /yr at full drawdown
    # users -> valuation
    "gamma": (1.0, 1.7, "lin", "E"),             # generalised Metcalfe exponent
    "h0": (20.0, 500.0, "log", "L"),             # USD balance per user at 1e4 users
    "h_cap": (1000.0, 15000.0, "log", "L"),      # ceiling on balance per user (world money per head 6-19k)
    "spec_kappa": (0.05, 0.3, "log", "E"),       # speculative demand per unit trailing return (yr)
    "cagan": (0.1, 1.0, "log", "E"),             # semi-elasticity of money demand to inflation (yr)
    "sent_vol": (0.3, 0.8, "lin", "E"),          # annualised sentiment noise
    # gifting-first channel (Lotus-specific)
    "gifts": (2.0, 6.0, "log", "L"),             # people gifted per active user per year
    "gift_conv": (0.02, 0.25, "log", "L"),       # gifted -> active (Chivo: ~20% kept using)
    "seed": (5e3, 5e4, "log", "L"),              # people reached per year by seeding
    "wom": (0.2, 0.5, "log", "L"),               # payment-utility contagion /yr at full density
    "churn0": (0.10, 0.40, "lin", "L"),          # baseline churn /yr at zero merchant density
    "tx_per_day": (0.05, 1.0, "log", "L"),       # payments per active user per day at full density
    "n0": (2e3, 2e4, "log", "L"),                # launch community
    "burn_frac": (0.0, 0.005, "lin", "L"),       # explicit burns, share of balances per year
    "pay_stick": (0.3, 0.8, "lin", "L"),         # share of drawdown churn that payment use removes
    "gift_price": (0.2, 0.8, "lin", "L"),        # how much of f(dlnP/dt) reaches the gifting channel
    # market microstructure
    "turnover": (0.002, 0.05, "log", "E"),       # daily volume / market cap
    "sigma_d": (0.04, 0.10, "lin", "E"),         # daily volatility
    "tau_p": (5.0, 30.0, "log", "E"),            # price adjustment, days
    "miner_sell": (0.70, 0.98, "lin", "E"),      # share of miner coins sold at once
    "stake_sell": (0.2, 0.7, "lin", "L"),        # share of staker/treasury coins sold at once
    # mining
    "usd_per_1e15": (1.6, 13.0, "log", "H"),     # launch all-in cost of 1e15 hashes (calibration note)
    "launch_w": (0.3, 5.0, "log", "H"),          # launch fleet / assumed 1,000 GPUs
    "opex_gpu": (0.3, 0.6, "lin", "H"),          # power share of all-in cost, GPU
    "opex_asic": (0.6, 0.85, "lin", "H"),        # power share of all-in cost, ASIC
    "g_gpu": (0.10, 0.25, "lin", "H"),           # GPU cost-per-hash decline /yr
    "fpga_usd": (3e6, 2e7, "log", "H"),          # miner revenue /yr that triggers FPGA
    "fpga_gain": (3.0, 10.0, "log", "H"),
    "asic_usd": (3e7, 3e8, "log", "H"),          # miner revenue /yr that triggers ASIC
    "asic_gain": (30.0, 300.0, "log", "H"),      # first-generation ASIC vs GPU cost per hash
    "post_gain": (30.0, 1000.0, "log", "H"),     # further gain as ASICs mature (SHA-256: ~500x, 2013-24)
    "asic_lag": (1.0, 2.5, "lin", "H"),          # years from trigger to first units
    "g_asic": (0.0, 0.05, "lin", "H"),           # residual cost-per-hash decline /yr once mature
    "tau_up": (60.0, 180.0, "lin", "H"),         # days to add hash
    "tau_down": (14.0, 60.0, "lin", "H"),        # days to remove hash
    "shock_year": (6.0, 15.0, "lin", "H"),       # when an exogenous shock lands
    "shock_asic": (10.0, 100.0, "log", "H"),     # exogenous efficiency jump
}

# Regimes move the centre of the adoption drivers; the ensemble spreads around it.
REGIMES: dict[str, dict[str, tuple[float, float]]] = {
    "slow": {"seed": (1e3, 5e3), "gifts": (1.0, 3.0), "wom": (0.10, 0.25)},
    "modest": {},
    "fast": {"seed": (5e4, 5e5), "gifts": (4.0, 10.0), "wom": (0.3, 0.7)},
    "boom-bust": {"spec_kappa": (0.4, 1.0), "elast": (3.0, 8.0), "sent_vol": (0.6, 1.2)},
}
SHOCKS = ("none", "asic", "energy", "bear")
CEILINGS = (1e7, 1e8, 1e9, 8e9)


def draw(n: int, regime: str = "modest", seed: int = 20261205) -> dict[str, np.ndarray]:
    """Latin-hypercube sample of every prior. The seed fixes the sample."""
    rng = np.random.Generator(np.random.PCG64(seed))
    out = {}
    for name, (lo, hi, scale, _) in PRIORS.items():
        lo, hi = REGIMES[regime].get(name, (lo, hi))
        u = (rng.permutation(n) + rng.random(n)) / n
        out[name] = lo * (hi / lo) ** u if scale == "log" else lo + (hi - lo) * u
    return out


def median_params(regime: str = "modest") -> dict[str, np.ndarray]:
    out = {}
    for name, (lo, hi, scale, _) in PRIORS.items():
        lo, hi = REGIMES[regime].get(name, (lo, hi))
        out[name] = np.array([math.sqrt(lo * hi) if scale == "log" else (lo + hi) / 2])
    return out


def attention(r: np.ndarray, p: dict) -> np.ndarray:
    """f(dlnP/dt): onboarding multiplier. Three shapes, chosen by p['form'].

    0 saturating tanh, 1 kinked linear, 2 convex (exponential). Every shape is
    capped at 1 + elast, and losses weigh loss_aversion times gains."""
    a, la = p["elast"], p["loss_aversion"]
    x = np.where(r >= 0, r, la * r)
    form = np.floor(p["form"]).astype(int)
    tanh = 1.0 + a * np.tanh(x)
    kink = 1.0 + a * x
    conv = np.exp(np.log1p(a) * np.clip(x, -20, 20))
    out = np.where(form == 0, tanh, np.where(form == 1, kink, conv))
    return np.clip(out, 0.05, 1.0 + a)


def simulate(p: dict[str, np.ndarray], cons: Consensus = CURRENT, *, ceiling=1e9,
             shock="none", years: float = 40.0, dt: float = 1.0, rec_days: float = 30.0,
             seed: int = 7, exact: bool = False, growth: float = 0.0,
             ad_usd=0.0, ad_growth: float = 0.0, ceiling_growth: float = 0.0,
             app_seed=None, app_reach=0.0, app_keep=None) -> dict[str, np.ndarray]:
    """Integrate the coupled system. Returns arrays recorded every rec_days, shape (t, n).

    `ceiling` and `shock` may be scalars or per-path arrays. `growth` is the real
    growth rate of the per-user balance ceiling (long-horizon stress only). `ad_usd` is
    attention spending burned per user per year at launch (a scalar or one value per path),
    set in dollars and so paid in fewer XPI as the price rises; `ad_growth` is its real
    growth rate. `ceiling_growth` is the growth rate of the user ceiling from launch (the
    reachable population): density, the susceptible pool and the recorded ceiling all use
    the grown value; `ceiling` in the output is its value at the end, `C` its path.
    `app_seed` maps the year to the people a year who get their first XPI from an app that
    finds its own users; they stay at the gifting rate `gift_conv`. `app_reach` is the lasting
    users each user brings a year through an app (a number, or a function of the year).
    `app_keep` maps the year to the share of baseline churn that apps prevent. None of them
    follows the price, and all are off by default, which reproduces every earlier output exactly."""
    n = len(p["h0"])
    if exact and n != 1:
        raise ValueError("exact mode runs one path")
    ceiling = np.broadcast_to(np.asarray(ceiling, float), (n,)).copy()
    ceiling0 = ceiling
    burns = bool(np.any(ad_usd))
    shock = np.broadcast_to(np.asarray(shock), (n,))
    rng = np.random.Generator(np.random.PCG64(seed))
    steps = int(round(years * DAYS_PER_YEAR / dt))
    rec_every = max(1, int(round(rec_days / dt)))
    dty = dt / DAYS_PER_YEAR
    wg, tg, r0 = float(cons.wg), cons.tg / ATOMS, cons.r0 / ATOMS
    ti = cons.ti / ATOMS
    ref_w = np.full(n, wg)  # moving reference work
    acc_int = cons.wg << cons.k_ref
    if exact and cons.k_ref and cons.ref != "ema":
        raise ValueError("exact mode covers the fixed and the carried (ema) reference")
    win = 2.0 ** cons.k_ref  # window, blocks
    box = cons.k_ref and cons.ref == "box"
    # work and blocks summed to the end of each step; entry 0 is the last step before the window
    cum_w, cum_b = deque([np.zeros(n)]), deque([np.zeros(n)])
    decay = 1.0 - 2.0 ** (-cons.k_boot)

    N = p["n0"].copy()
    hang = np.zeros(n)
    R = np.full(n, r0)
    R_int = cons.r0
    W = wg * p["launch_w"]
    flt = np.full(n, cons.b0 / ATOMS * BLOCKS_PER_DAY)  # one day of issuance exists at the start
    m_tre = np.zeros(n)
    s_tre = np.zeros(n)
    issued = np.zeros(n)
    burned = np.zeros(n)
    z = np.zeros(n)
    h = np.minimum(p["h_cap"], p["h0"] * (N / 1e4) ** (p["gamma"] - 1.0))
    # start at the first step's own price target: full dilution discount and sell pressure
    # (the first step sells a share s of a day's coinbase into the float before pricing)
    s0 = 0.5 * (p["miner_sell"] + p["stake_sell"])
    q0 = np.minimum(s0 / ((1.0 + s0) * p["turnover"]), 25.0)
    lnP = np.log(N * h / (flt * (1.0 + s0))) - p["cagan"] * 5.0 - p["sigma_d"] * np.sqrt(q0)
    f_fast, f_slow, s_fast, s_slow = lnP.copy(), lnP.copy(), lnP.copy(), lnP.copy()
    peak = lnP.copy()
    rev_yr = np.zeros(n)  # trailing miner revenue, USD/yr
    t_fpga = np.full(n, np.inf)
    t_asic = np.full(n, np.inf)
    tail_prev = np.full(n, tg)
    W_prev = W.copy()
    cost0 = p["usd_per_1e15"] * 1e-15  # USD per hash at launch
    keys = ("N", "P", "M", "float", "B", "T", "W", "infl", "sr", "burn_blk", "fee_usd",
            "rev_usd_yr", "dN", "eff", "tx_blk", "index", "minted", "A", "C")
    rec = {k: [] for k in keys}
    acc_net = np.zeros(n)
    acc_dN = np.zeros(n)

    for i in range(steps):
        t = i * dty
        if ceiling_growth:
            ceiling = ceiling0 * math.exp(ceiling_growth * t)
        # --- hardware cost per hash -------------------------------------------------
        fpga = np.where(t >= t_fpga, 1.0 + (p["fpga_gain"] - 1.0)
                        * np.clip((t - t_fpga) / 0.75, 0, 1), 1.0)
        since = t - t_asic
        asic = np.where(since >= 0, 1.0 + (p["asic_gain"] - 1.0) * np.clip(since, 0, 1), 1.0)
        # ASICs mature: a bounded further gain with a 6-year time constant, then a slow residual
        late = np.where(since > 0, p["g_asic"] * since
                        + np.log(p["post_gain"]) * (1 - np.exp(-np.maximum(since, 0) / 6.0)), 0.0)
        # the GPU trend ends when ASICs arrive, and is not extrapolated past GPU_TREND_YEARS
        gpu = np.exp(p["g_gpu"] * np.minimum(np.minimum(t, t_asic), GPU_TREND_YEARS))
        eff = gpu * np.maximum(fpga, asic) * np.exp(late)
        sh_on = t >= p["shock_year"]
        eff = eff * np.where((shock == "asic") & sh_on, 1.0 + (p["shock_asic"] - 1.0)
                             * np.clip((t - p["shock_year"]) / 0.5, 0, 1), 1.0)
        is_asic = (since > 0) | ((shock == "asic") & sh_on)
        opex = np.where(is_asic, p["opex_asic"], p["opex_gpu"])
        energy = np.where((shock == "energy") & sh_on & (t < p["shock_year"] + 2.0), 2.0, 1.0)
        cost = cost0 / eff * (1.0 - opex + opex * energy)  # USD per hash, all-in
        cost_opex = cost0 / eff * opex * energy
        macro = np.ones(n)
        ts = t - p["shock_year"]
        bear = (shock == "bear") & (ts >= 0)
        macro = np.where(bear, np.where(ts < 0.25, 1 - 0.6 * ts / 0.25,
                         np.where(ts < 1.25, 0.4, np.minimum(1.0, 0.4 + 0.6 * (ts - 1.25)))), 1.0)

        # --- consensus issuance for this step --------------------------------------
        g_w = np.log(W / W_prev) / dt
        rate = np.exp(np.clip(g_w * ASERT_TAU_DAYS, -0.5, 0.5))  # ASERT lag moves the block rate
        blocks = BLOCKS_PER_DAY * dt * rate
        if exact:
            nb = int(round(blocks[0]))
            R_int, b_iss = bootstrap_exact(R_int, cons.k_boot, nb)
            boot = np.array([b_iss / ATOMS])
            R = np.array([R_int / ATOMS])
            # the first block of the step still pays the previous tail (one-block lag)
            if cons.k_ref:
                paid, tail_new = int(round(tail_prev[0] * ATOMS)), 0
                for _ in range(nb):
                    tail_new = tail_exact(cons, int(W[0]), acc_int >> cons.k_ref)
                    acc_int = ref_exact(cons, acc_int, int(W[0]))
                    paid += tail_new
                paid -= tail_new
                ref_w = np.array([float(acc_int >> cons.k_ref)])
            else:
                tail_new = tail_exact(cons, int(W[0]))
                paid = int(round(tail_prev[0] * ATOMS)) + (nb - 1) * tail_new
            tail_iss = np.array([paid / ATOMS])
            tail_now = np.array([tail_new / ATOMS])
            blocks = np.array([float(nb)])
        else:
            R_new = R * decay ** blocks
            boot, R = R - R_new, R_new
            if box:
                # mean work of the last 2^k_ref blocks, from running sums (pre-genesis blocks = W_g)
                cb, cw = cum_b[-1] + blocks, cum_w[-1] + W * blocks
                cum_b.append(cb); cum_w.append(cw)
                while len(cum_b) > 2 and np.all(cb - cum_b[1] >= win):
                    cum_b.popleft(); cum_w.popleft()
                span = cb - cum_b[0]
                ref_new = (cw - cum_w[0] + np.maximum(win - span, 0.0) * wg) / np.maximum(span, win)
            elif cons.k_ref:
                # ref_w relaxes toward W over 2^k_ref blocks
                ref_new = W + (ref_w - W) * np.exp(-blocks / win)
            if cons.k_ref:
                # pay the tail at the step's mid reference
                tail_now = tg * np.sqrt(W / ref_new)
                tail_iss = tail_prev + (blocks - 1.0) * tg * np.sqrt(W / np.sqrt(ref_w * ref_new))
                ref_w = ref_new
            else:
                tail_now = tg * np.sqrt(W / wg)
                tail_iss = tail_prev + (blocks - 1.0) * tail_now
        W_prev = W.copy()
        tail_prev = tail_now
        b_blk = boot / blocks
        subsidy = b_blk + tail_now  # XPI per block

        # --- payments, fees and burn (P05) -----------------------------------------
        P = np.exp(lnP)
        dens = np.clip(N / ceiling, 0.0, 1.0)
        util = 0.2 + 0.8 * dens ** 0.3
        index = subsidy * wg / (ti * W)
        sq_i = np.sqrt(index)
        own = COINBASE_ONLY_CU * 4 / ATOMS  # L_own, paid by coinbase underclaim

        def floor_xpi(tx):
            if exact:
                return np.array([burn_floor_exact(cons, int(tx[0]), int(subsidy[0] * ATOMS),
                                                  int(W[0])) / ATOMS])
            c_blk = COINBASE_ONLY_CU + PAYMENT_CU * tx
            return own + (PAYMENT_CU * 4 * tx * sq_i + c_blk * c_blk / 2.0 ** 32) / ATOMS
        # demand is capped at the design load E_min: beyond it Q costs whole subsidies
        tx_blk = np.minimum(p["tx_per_day"] * util * N / BLOCKS_PER_DAY, E_MIN / PAYMENT_CU)
        burn_blk = floor_xpi(tx_blk)  # wallets pay twice their share, so the burned half meets R
        fee_usd = 2.0 * (burn_blk - own) / np.maximum(tx_blk, 1.0) * P
        fee_burn = (burn_blk - own) * blocks
        underclaim = np.minimum(own * blocks, boot + tail_iss)
        explicit = p["burn_frac"] * flt * dty
        if burns:
            explicit = explicit + ad_usd * math.exp(ad_growth * t) * N * dty / np.maximum(P, 1e-30)
        miner_fee = fee_burn  # the unburned half of the fees goes to the coinbase

        # --- supply, selling and float ---------------------------------------------
        new = boot + tail_iss - underclaim
        coinbase = new + miner_fee
        to_miner, to_stake = 0.5 * coinbase, 0.5 * coinbase
        shrink = np.clip(-g_w * DAYS_PER_YEAR, 0.0, 5.0)  # capitulating miners empty treasuries
        rel_m = m_tre * (1 - np.exp(-(0.5 + 2.0 * shrink) * dty))
        rel_s = s_tre * (1 - np.exp(-0.1 * dty))
        sold = p["miner_sell"] * to_miner + p["stake_sell"] * to_stake + rel_m + rel_s
        m_tre += (1 - p["miner_sell"]) * to_miner - rel_m
        s_tre += (1 - p["stake_sell"]) * to_stake - rel_s
        # holders pay the whole fee out of the float; half returns through the coinbase
        scale = np.minimum(1.0, (flt + sold) / np.maximum(2.0 * fee_burn + explicit, 1e-30))
        flt = flt + sold - scale * (2.0 * fee_burn + explicit)
        destroyed = scale * (fee_burn + explicit)
        issued += new
        burned += destroyed
        M = flt + m_tre + s_tre
        net = new - destroyed
        acc_net += net

        # --- money demand and price -------------------------------------------------
        r_a = (f_fast - f_slow) / ((2.0 * p["lag_days"]) / DAYS_PER_YEAR)
        r_s = (s_fast - s_slow) / (90.0 / DAYS_PER_YEAR)
        h = np.minimum(p["h_cap"] * math.exp(growth * t), p["h0"] * (N / 1e4) ** (p["gamma"] - 1.0))
        infl_e = np.clip(net / dty / np.maximum(M, 1.0), -1.0, 5.0)
        z += -z * dty + p["sent_vol"] * math.sqrt(dty) * rng.standard_normal(n)
        v_star = (N * h * np.exp(p["spec_kappa"] * 3.0 * np.tanh(r_s / 3.0))
                  * np.exp(-p["cagan"] * infl_e) * np.exp(z) * macro)
        q = np.clip(sold / dt / np.maximum(p["turnover"] * flt, 1e-9), 0.0, 25.0)
        ln_target = np.log(v_star / np.maximum(flt, 1.0)) - p["sigma_d"] * np.sqrt(q)
        lnP = lnP + (1 - np.exp(-dt / p["tau_p"])) * (ln_target - lnP)
        P = np.exp(lnP)
        f_fast += (1 - math.exp(-dt / 14.0)) * (lnP - f_fast)
        f_slow += (1 - np.exp(-dt / (14.0 + 2.0 * p["lag_days"]))) * (lnP - f_slow)
        s_fast += (1 - math.exp(-dt / 7.0)) * (lnP - s_fast)
        s_slow += (1 - math.exp(-dt / 97.0)) * (lnP - s_slow)
        peak += (1 - math.exp(-dty)) * (lnP - peak)  # the reference price adapts over about a year
        dd = np.maximum(0.0, 1.0 - np.exp(lnP - peak))

        # --- adoption ODE ------------------------------------------------------------
        A = attention(r_a, p)
        susceptible = np.maximum(ceiling - N - hang, 0.0) / ceiling
        A_gift = 1.0 + p["gift_price"] * (A - 1.0)  # gifts for payments follow price less
        inflow = ((p["seed"] + N * p["gifts"]) * p["gift_conv"] * A_gift
                  + N * p["wom"] * util * A) * susceptible
        from_app = app_seed(t) * p["gift_conv"] if app_seed else 0.0
        if app_seed or app_reach:
            reach = app_reach(t) if callable(app_reach) else app_reach
            inflow = inflow + (from_app + N * reach) * susceptible
        inflow = np.minimum(inflow, p["seed"] * p["gift_conv"] + from_app + p["r_cap"] * N)
        churn = (p["churn0"] * (1.0 - 0.8 * dens ** 0.5)
                 + p["churn_dd"] * p["loss_aversion"] * dd * dd * (1.0 - p["pay_stick"] * util)) * N
        if app_keep:
            churn = churn - app_keep(t) * p["churn0"] * (1.0 - 0.8 * dens ** 0.5) * N
        back = hang / p["hangover_yr"]
        dN = (inflow - churn) * dty
        N = np.maximum(N + dN, 1.0)
        hang = np.maximum(hang + (churn - back) * dty, 0.0)
        acc_dN += dN

        # --- miners -------------------------------------------------------------------
        rev_blk = 0.5 * (subsidy + miner_fee / blocks) * P  # USD per block to the miner
        rev_yr += (1 - math.exp(-dty)) * (rev_blk * BLOCKS_PER_YEAR - rev_yr)
        w_entry = rev_blk / cost
        w_exit = rev_blk / cost_opex
        W = np.where(W < w_entry, W + (w_entry - W) * (1 - np.exp(-dt / p["tau_up"])),
                     np.where(W > w_exit, W + (w_exit - W) * (1 - np.exp(-dt / p["tau_down"])), W))
        W = np.maximum(W, 2.0 ** 32)
        t_fpga = np.where((rev_yr > p["fpga_usd"]) & ~np.isfinite(t_fpga), t + 0.75, t_fpga)
        t_asic = np.where((rev_yr > p["asic_usd"]) & ~np.isfinite(t_asic), t + p["asic_lag"], t_asic)

        if (i + 1) % rec_every == 0:
            span = rec_every * dty
            rec["N"].append(N.copy()); rec["P"].append(P.copy()); rec["M"].append(M.copy())
            rec["float"].append(flt.copy()); rec["B"].append(b_blk.copy())
            rec["T"].append(tail_now.copy()); rec["W"].append(W / wg)
            rec["infl"].append(acc_net / span / np.maximum(M, 1.0))
            rec["sr"].append(rev_blk * BLOCKS_PER_YEAR / np.maximum(P * M, 1e-9))
            rec["burn_blk"].append(burn_blk + explicit / blocks); rec["fee_usd"].append(fee_usd.copy())
            rec["rev_usd_yr"].append(rev_blk * BLOCKS_PER_YEAR); rec["dN"].append(acc_dN / span)
            rec["eff"].append(eff.copy()); rec["tx_blk"].append(tx_blk.copy())
            rec["index"].append(index.copy()); rec["minted"].append(issued.copy())
            rec["A"].append(ref_w / wg); rec["C"].append(ceiling.copy())
            acc_net = np.zeros(n); acc_dN = np.zeros(n)

    out = {k: np.array(v) for k, v in rec.items()}
    out["t"] = (np.arange(len(out["N"])) + 1) * rec_every * dty
    out["issued"], out["burned"], out["ceiling"] = issued, burned, ceiling
    return out


# ---------------------------------------------------------------------------
# Criteria and the pre-rapture window
# ---------------------------------------------------------------------------

SR_MIN = 0.001          # miner revenue / market cap per year (Bitcoin after ~3 more halvings)
INFL_BAND = (0.002, 0.010)
INFL_SPIKE = 0.03       # worst single year of net inflation after year 15
CLIFF = 0.25            # work may not fall below this share of its level a year earlier


def yearly(x: np.ndarray, t: np.ndarray, how="mean") -> np.ndarray:
    years = int(math.floor(t[-1] + 1e-9))
    idx = np.minimum((t - 1e-9).astype(int), years - 1)
    out = np.empty((years, x.shape[1]))
    for y in range(years):
        sel = x[idx == y]
        out[y] = sel.mean(0) if how == "mean" else sel[-1]
    return out


def criteria(o: dict, cliff_years: int = 25) -> dict[str, np.ndarray]:
    """The criteria per path, plus the metrics behind them.

    ignite: users end at 25% of the ceiling or more, and at half their peak or more.
    handoff: miner revenue / market cap stays at 0.1%/yr or more from year 2 to the
    end, and work never falls below 25% of its level a year earlier once the fall in
    price over those two years is divided out (a price crash is not a handoff cliff).
    policy: mean net inflation of the last decade inside the band, no year after 15
    above the spike limit. `all` = handoff and policy; it is only meaningful on
    paths that ignite, because ignition does not depend on the constants."""
    t = o["t"]
    yN, yW = yearly(o["N"], t, "last"), yearly(o["W"], t, "last")
    yP = yearly(o["P"], t, "last")
    ysr, yinf = yearly(o["sr"], t), yearly(o["infl"], t)
    yrs = len(yN)
    late = slice(max(0, yrs - 10), yrs)
    ignite = (yN[-1] >= 0.25 * o["ceiling"]) & (yN[-1] >= 0.5 * yN.max(0))
    hi = min(yrs, cliff_years)
    price = np.minimum(1.0, np.minimum(yP[3:hi] / yP[2:hi - 1], yP[2:hi - 1] / yP[1:hi - 2]))
    cliff = ((yW[3:hi] / yW[2:hi - 1]) / price).min(0)
    sr_min = ysr[2:].min(0)
    handoff = (cliff >= CLIFF) & (sr_min >= SR_MIN)
    m_inf = yinf[late].mean(0)
    spike = yinf[min(15, yrs - 1):].max(0)
    policy = (m_inf >= INFL_BAND[0]) & (m_inf <= INFL_BAND[1]) & (spike <= INFL_SPIKE)
    return {"ignite": ignite, "handoff": handoff, "policy": policy,
            "secure": ysr[late].mean(0) >= SR_MIN, "all": handoff & policy,
            "infl_late": m_inf, "sr_late": ysr[late].mean(0), "sr_min": sr_min,
            "w_cliff": cliff, "infl_spike": spike,
            "rev_min_usd": yearly(o["rev_usd_yr"], t)[2:].min(0),
            "infl_peak": yinf[4:].max(0),  # worst year of net inflation after year 4
            # price after adoption: end price over the peak, and the spread of yearly log returns
            "price_fall": yP[-1] / yP.max(0),
            "price_vol": np.diff(np.log(yP[min(20, yrs - 2):]), axis=0).std(0),
            "minted_end": o["minted"][-1],
            "users_end": yN[-1], "price_end": o["P"][-1], "supply_end": o["M"][-1]}


def _sustained(x: np.ndarray, per: int) -> np.ndarray:
    """Index of the first row from which 12-month change x stays positive for 12 more
    months; -1 where it never does."""
    pos = x > 0
    run = np.zeros_like(x)
    for i in range(len(x) - 2, -1, -1):
        run[i] = np.where(pos[i], run[i + 1] + 1, 0)
    ok = (run >= per) & pos
    return np.where(ok.any(0), ok.argmax(0), -1)


def window(o: dict) -> dict[str, np.ndarray]:
    """Ignition timeline per path. NaN on paths that never reach 10% of the ceiling.

    t_ign: first month from which the 12-month log growth of users stays positive
    for 12 more months (the earliest it can read is 1.07 years, which means "from
    launch"). t_price: the same test on price, d(ln P)/dt. t_peak: the
    peak of dN/dt (12-month mean), the rapture. window = t_peak - t_ign. The
    leading observables are read two years before the peak."""
    t, lnp, lnn = o["t"], np.log(o["P"]), np.log(o["N"])
    per = int(round(1.0 / (t[1] - t[0])))
    n = lnp.shape[1]
    col = np.arange(n)
    r12 = lnp[per:] - lnp[:-per]
    took_off = o["N"].max(0) >= 0.1 * o["ceiling"]

    def first(x):
        idx = _sustained(x, per)
        return np.where((idx >= 0) & took_off, t[np.maximum(idx, 0) + per], np.nan), idx
    t_ign, i_n = first(lnn[per:] - lnn[:-per])
    t_price, _ = first(r12)
    k = np.ones(per) / per
    dn = np.apply_along_axis(lambda v: np.convolve(v, k, mode="same"), 0, o["dN"])
    ipk = dn.argmax(0)
    # a peak in the last half-year is still rising at the horizon: censored, not measured
    t_peak = np.where(took_off & (ipk < len(t) - per // 2), t[ipk], np.nan)
    cross = (o["T"] >= o["B"])
    t_cross = np.where(cross.any(0), t[cross.argmax(0)], np.nan)
    lead = np.maximum(ipk - 2 * per, 0)  # two years before the peak
    burn_ratio = o["burn_blk"] / (o["B"] + o["T"])

    def at(x, idx, mask):
        return np.where(mask, x[idx, col], np.nan)
    return {"t_ign": t_ign, "t_price": t_price, "t_peak": t_peak, "window": t_peak - t_ign,
            "t_cross": t_cross,
            "users_at_ign": at(o["N"], np.maximum(i_n, 0) + per, (i_n >= 0) & took_off),
            "users_lead": at(o["N"], lead, took_off),
            "burn_ratio_lead": at(burn_ratio, lead, took_off),
            "tb_lead": at(o["T"] / np.maximum(o["B"], 1e-12), lead, took_off),
            "r12_lead": at(np.vstack([np.zeros((per, n)), r12]), lead, took_off)}


# ---------------------------------------------------------------------------
# Minimal SVG charts (standard library only, deterministic output)
# ---------------------------------------------------------------------------

COLORS = {"slow": "#b42318", "modest": "#1b6ca8", "fast": "#157f3b", "boom-bust": "#8a4fbf"}


def _ticks(lo, hi, log):
    if log:
        return [10.0 ** e for e in range(math.ceil(lo - 1e-9), math.floor(hi + 1e-9) + 1)]
    raw = max(hi - lo, 1e-12) / 5.0
    mag = 10 ** math.floor(math.log10(raw))
    step = next(m * mag for m in (1, 2, 5, 10) if m * mag >= raw)
    first = math.ceil(lo / step - 1e-9)
    return [(first + i) * step for i in range(8) if (first + i) * step <= hi + 1e-12]


def _fmt(v):
    if v == 0:
        return "0"
    a = abs(v)
    for unit, d in (("T", 1e12), ("B", 1e9), ("M", 1e6), ("k", 1e3)):
        if a >= d:
            return f"{v / d:g}{unit}"
    return f"{v:.3g}"


def fan_panel(x, series, title, ylabel, log=True, w=440, h=260):
    """series: {name: (p10, p50, p90)}. Returns an SVG <g> body sized w x h."""
    L, Rm, T, B = 58, 12, 28, 34
    vals = np.concatenate([np.concatenate(s) for s in series.values()])
    vals = vals[np.isfinite(vals)]
    if log:
        vals = vals[vals > 0]
        lo, hi = math.log10(vals.min()), math.log10(vals.max())
        lo, hi = math.floor(lo), max(math.ceil(hi), math.floor(lo) + 1)
    else:
        lo, hi = float(vals.min()), float(vals.max())
        pad = 0.05 * (hi - lo or 1.0)
        lo, hi = lo - pad, hi + pad
    x0, x1 = float(x[0]), float(x[-1])

    def sx(v): return L + (v - x0) / (x1 - x0) * (w - L - Rm)

    def sy(v):
        v = math.log10(max(v, 10.0 ** (lo - 3))) if log else v
        return T + (hi - min(max(v, lo), hi)) / (hi - lo) * (h - T - B)
    g = [f'<text x="{L}" y="16" font-size="12" font-weight="bold">{title}</text>',
         f'<rect x="{L}" y="{T}" width="{w - L - Rm}" height="{h - T - B}" fill="none" stroke="#999"/>']
    for tv in _ticks(lo, hi, log):
        y = sy(tv)
        g.append(f'<line x1="{L}" x2="{w - Rm}" y1="{y:.1f}" y2="{y:.1f}" stroke="#e5e5e5"/>')
        g.append(f'<text x="{L - 4}" y="{y + 3:.1f}" font-size="9" text-anchor="end">{_fmt(tv)}</text>')
    for tv in range(int(math.ceil(x0 / 5.0) * 5), int(x1) + 1, 5):
        g.append(f'<text x="{sx(tv):.1f}" y="{h - B + 12}" font-size="9" text-anchor="middle">{tv}</text>')
    g.append(f'<text x="{(L + w - Rm) / 2}" y="{h - 6}" font-size="9" text-anchor="middle">years since genesis</text>')
    g.append(f'<text x="10" y="{(T + h - B) / 2}" font-size="9" text-anchor="middle" '
             f'transform="rotate(-90 10 {(T + h - B) / 2})">{ylabel}</text>')
    for name, (p10, p50, p90) in series.items():
        c = COLORS.get(name, "#333")
        up = " ".join(f"{sx(a):.1f},{sy(b):.1f}" for a, b in zip(x, p90))
        dn = " ".join(f"{sx(a):.1f},{sy(b):.1f}" for a, b in zip(x[::-1], p10[::-1]))
        g.append(f'<polygon points="{up} {dn}" fill="{c}" fill-opacity="0.15"/>')
        mid = " ".join(f"{sx(a):.1f},{sy(b):.1f}" for a, b in zip(x, p50))
        g.append(f'<polyline points="{mid}" fill="none" stroke="{c}" stroke-width="1.6"/>')
    return "\n".join(g)


def write_svg(path: Path, panels: list[str], cols=2, w=440, h=260, legend=None):
    rows = (len(panels) + cols - 1) // cols
    top = 22 if legend else 0
    body = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{cols * w}" height="{rows * h + top}" '
            f'font-family="Helvetica,Arial,sans-serif"><rect width="100%" height="100%" fill="white"/>']
    if legend:
        for i, (name, c) in enumerate(legend.items()):
            body.append(f'<rect x="{60 + i * 150}" y="6" width="14" height="8" fill="{c}"/>'
                        f'<text x="{80 + i * 150}" y="14" font-size="11">{name}</text>')
    for i, pan in enumerate(panels):
        body.append(f'<g transform="translate({(i % cols) * w},{(i // cols) * h + top})">{pan}</g>')
    body.append("</svg>")
    path.write_text("\n".join(body) + "\n")


# ---------------------------------------------------------------------------
# Self-check and the regime report
# ---------------------------------------------------------------------------


def selfcheck() -> None:
    c = CURRENT
    # bootstrap telescopes to R_0 and the float path tracks the integers
    r, issued = bootstrap_exact(c.r0, c.k_boot, 4 * BLOCKS_PER_YEAR)
    approx = c.r0 * (1 - (1 - 2.0 ** -c.k_boot) ** (4 * BLOCKS_PER_YEAR))
    assert abs(issued - approx) / issued < 1e-9, (issued, approx)
    assert tail_exact(c, c.wg) == c.tg
    assert tail_exact(c, 1024 * c.wg) == 32 * c.tg
    # P05 quiet-chain figure: 1,000 keyhash payments at I = 1 burn 6,148 atoms each
    fl = burn_floor_exact(c, 1000, c.tg, c.wg)
    assert abs(fl / 1000 - 6148) < 15, fl
    p = median_params("modest")
    a = simulate(p, years=6, exact=True)
    b = simulate(p, years=6, exact=False)
    for k in ("M", "T", "N", "P"):
        dev = np.max(np.abs(a[k] / b[k] - 1))
        assert dev < 2e-3, (k, dev)
        print(f"exact vs float, {k}: max relative difference {dev:.2e}")
    try:
        sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "tools" / "lotus-v2-reference"))
        # This simulation models the fixed-reference tail and the block burn
        # floor studied before 2026-12-05. Neither is a rule any more; the
        # reference keeps the tail formula as a record in its calibration
        # module, and has no burn floor to compare with.
        from lotus_v2_reference import calibration as ref
        anchors = ref.FixedReference(c.tg, c.wg)
        for work in (c.wg, 77 * c.wg, c.wg // 9):
            assert ref.fixed_reference_tail(anchors, work) == tail_exact(c, work)
        print("matches tools/lotus-v2-reference (fixed-reference tail)")
    except ImportError:
        print("reference package not importable; skipped the cross-check")
    print("selfcheck ok")


def pct(x, q):
    return np.nanpercentile(x, q, axis=1)


def regime_report(n=96, ceiling=1e9, years=40.0) -> dict:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    panels = {k: {} for k in ("N", "P", "r", "T")}
    table = {}
    x = None
    for regime in ("slow", "modest", "fast"):
        p = draw(n, regime)
        o = simulate(p, ceiling=ceiling, years=years, seed=11)
        x = o["t"]
        per = int(round(1.0 / (x[1] - x[0])))
        r12 = np.vstack([np.full((per, n), np.nan), np.log(o["P"][per:] / o["P"][:-per])])
        for key, arr in (("N", o["N"]), ("P", o["P"]), ("r", r12), ("T", o["T"])):
            panels[key][regime] = (pct(arr, 10), pct(arr, 50), pct(arr, 90))
        wdw, crit = window(o), criteria(o)
        row = {k: [float(np.nanpercentile(v, q)) if np.isfinite(v).any() else None
                   for q in (10, 50, 90)] for k, v in wdw.items()}
        row["ignited_share"] = float(np.mean(np.isfinite(wdw["t_peak"])))
        ign = crit["ignite"]
        row["pass"] = {"ignite": float(ign.mean()),
                       # share of draws where gifting alone outruns baseline churn
                       "gifting_outruns_churn": float(np.mean(p["gifts"] * p["gift_conv"] > p["churn0"])),
                       **{k: float(crit[k][ign].mean()) if ign.any() else None
                          for k in ("handoff", "policy", "secure", "all")}}
        table[regime] = row
    for key in panels:  # drop the leading NaN year of the return panel
        for regime, (a, b, c) in panels[key].items():
            a, b, c = (np.nan_to_num(v, nan=0.0) for v in (a, b, c))
            if key == "r":  # the launch transient would otherwise set the scale
                a, b, c = (np.clip(v, -3.0, 4.0) for v in (a, b, c))
            panels[key][regime] = (a, b, c)
    svg = [fan_panel(x, panels["N"], "Active users (emergent)", "users"),
           fan_panel(x, panels["P"], "Price", "USD per XPI"),
           fan_panel(x, panels["r"], "Trailing 12-month d(ln P)/dt", "per year", log=False),
           fan_panel(x, panels["T"], "Adaptive tail", "XPI per block")]
    write_svg(OUT_DIR / "fan-regimes.svg", svg,
              legend={r: COLORS[r] for r in ("slow", "modest", "fast")})
    (OUT_DIR / "pre-rapture.json").write_text(json.dumps(table, indent=1, sort_keys=True) + "\n")
    return table


if __name__ == "__main__":
    if "--selfcheck" in sys.argv:
        selfcheck()
    else:
        tab = regime_report()
        for regime, row in tab.items():
            print(regime, json.dumps({k: row[k] for k in ("t_ign", "t_price", "t_peak", "window", "ignited_share", "pass")}))
