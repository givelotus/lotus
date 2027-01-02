/**
 * Lotus Reflexive Monetary Simulation — TypeScript port of docs/lotus/tools/lotus_monetary_sim.py.
 *
 * Coupled 60-year (2026 -> 2086) reflexive adoption + consensus issuance + GPU/FPGA/ASIC
 * mining-energy equilibrium model using the exact accepted P05/P06 constants:
 *   - 42 trillion XPI bootstrap reserve (k_boot = 22, ~11.1-year half-life)
 *   - Moving-reference sqrt(W / A) tail (T_g = 2,400,000 XPI, k_ref = 19 EMA ~2yr)
 *   - P05 sqrt(I_sub)-indexed fee burn floor (T_i = 7,000 XPI)
 *
 * Pure deterministic float64 math (seeded mulberry32 PRNG + Box-Muller normals +
 * Latin-hypercube sampling across PRIORS). Runs 21 full 60-year paths in ~30-60ms.
 */

export type RaptureRegime = "slow" | "modest" | "fast" | "boom-bust";
export type RaptureShock = "none" | "asic" | "energy" | "bear";

export interface RaptureCohortCurve {
  t: number[];
  tip: number | null;
  users: { low: number[]; median: number[]; high: number[] };
  price: number[]; // real 2026 USD per XPI
}

export interface RaptureEnsembleOutput {
  launch: number;
  horizonYears: number;
  curves: {
    early: RaptureCohortCurve;
    typical: RaptureCohortCurve;
    late: RaptureCohortCurve;
  };
  tippingRatePct: number;
  medianYear40PriceUsd: number;
}

const ATOMS = 1e6;
const BLOCKS_PER_DAY = 720;
const DAYS_PER_YEAR = 365.25;
const BLOCKS_PER_YEAR = 262_980;
const E_MIN = 2 ** 34;
const PAYMENT_CU = 1537;
const COINBASE_ONLY_CU = 1438;
const ASERT_TAU_DAYS = 2.0 / Math.LN2;
const GPU_TREND_YEARS = 30.0;

// Accepted PROPOSED consensus constants (docs/lotus/decisions/issuance-and-time.md)
const K_BOOT = 22;
const R0_XPI = 42_000_000_000_000;
const B0_XPI = R0_XPI / 2 ** K_BOOT;
const TG_XPI = 2_400_000;
const TI_XPI = 7_000;
const WG = 1_800_000_641_450_944;
const K_REF = 19;
const WIN_BLOCKS = 2 ** K_REF;
const BOOT_DECAY = 1.0 - 2 ** -K_BOOT;
const LAUNCH_YEAR = 2026 + 355 / 365;

type Scale = "lin" | "log";
type PriorSpec = readonly [number, number, Scale];

const PRIORS: Record<string, PriorSpec> = {
  lag_days: [30.0, 90.0, "lin"],
  elast: [1.0, 5.0, "log"],
  r_cap: [1.5, 3.0, "lin"],
  form: [0.0, 3.0, "lin"],
  loss_aversion: [1.5, 2.5, "lin"],
  hangover_yr: [1.0, 4.0, "lin"],
  churn_dd: [0.2, 1.0, "log"],
  gamma: [1.0, 1.7, "lin"],
  h0: [20.0, 500.0, "log"],
  h_cap: [1000.0, 15000.0, "log"],
  spec_kappa: [0.05, 0.3, "log"],
  cagan: [0.1, 1.0, "log"],
  sent_vol: [0.3, 0.8, "lin"],
  gifts: [2.0, 6.0, "log"],
  gift_conv: [0.02, 0.25, "log"],
  seed: [5e3, 5e4, "log"],
  wom: [0.2, 0.5, "log"],
  churn0: [0.1, 0.4, "lin"],
  tx_per_day: [0.05, 1.0, "log"],
  n0: [2e3, 2e4, "log"],
  burn_frac: [0.0, 0.005, "lin"],
  pay_stick: [0.3, 0.8, "lin"],
  gift_price: [0.2, 0.8, "lin"],
  turnover: [0.002, 0.05, "log"],
  sigma_d: [0.04, 0.1, "lin"],
  tau_p: [5.0, 30.0, "log"],
  miner_sell: [0.7, 0.98, "lin"],
  stake_sell: [0.2, 0.7, "lin"],
  usd_per_1e15: [1.6, 13.0, "log"],
  launch_w: [0.3, 5.0, "log"],
  opex_gpu: [0.3, 0.6, "lin"],
  opex_asic: [0.6, 0.85, "lin"],
  g_gpu: [0.1, 0.25, "lin"],
  fpga_usd: [3e6, 2e7, "log"],
  fpga_gain: [3.0, 10.0, "log"],
  asic_usd: [3e7, 3e8, "log"],
  asic_gain: [30.0, 300.0, "log"],
  post_gain: [30.0, 1000.0, "log"],
  asic_lag: [1.0, 2.5, "lin"],
  g_asic: [0.0, 0.05, "lin"],
  tau_up: [60.0, 180.0, "lin"],
  tau_down: [14.0, 60.0, "lin"],
  shock_year: [6.0, 15.0, "lin"],
  shock_asic: [10.0, 100.0, "log"],
};

const REGIME_OVERRIDES: Record<RaptureRegime, Record<string, readonly [number, number]>> = {
  slow: { seed: [1e3, 5e3], gifts: [1.0, 3.0], wom: [0.1, 0.25] },
  modest: {},
  fast: { seed: [5e4, 5e5], gifts: [4.0, 10.0], wom: [0.3, 0.7] },
  "boom-bust": { spec_kappa: [0.4, 1.0], elast: [3.0, 8.0], sent_vol: [0.6, 1.2] },
};

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeNormal(rand: () => number): () => number {
  let spare: number | null = null;
  return () => {
    if (spare !== null) {
      const v = spare;
      spare = null;
      return v;
    }
    let u = 0;
    while (u <= 1e-12) u = rand();
    const v = rand();
    const mag = Math.sqrt(-2.0 * Math.log(u));
    spare = mag * Math.sin(2.0 * Math.PI * v);
    return mag * Math.cos(2.0 * Math.PI * v);
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function drawLatinHypercube(
  n: number,
  regime: RaptureRegime,
  seed: number,
  minorityBoost: number,
): Record<string, Float64Array> {
  const rand = mulberry32(seed);
  const overrides = REGIME_OVERRIDES[regime];
  const out: Record<string, Float64Array> = {};
  const perm = new Int32Array(n);
  for (const [name, spec] of Object.entries(PRIORS)) {
    const [baseLo, baseHi, scale] = spec;
    const ov = overrides[name];
    let lo = ov ? ov[0] : baseLo;
    let hi = ov ? ov[1] : baseHi;
    // Committed minority / grassroots gifting shifts gifting, seeding, and word-of-mouth
    if (name === "gifts" || name === "wom" || name === "seed") {
      lo *= minorityBoost;
      hi *= minorityBoost;
    }
    for (let i = 0; i < n; i += 1) perm[i] = i;
    for (let i = n - 1; i > 0; i -= 1) {
      const j = Math.floor(rand() * (i + 1));
      const tmp = perm[i]!;
      perm[i] = perm[j]!;
      perm[j] = tmp;
    }
    const arr = new Float64Array(n);
    for (let i = 0; i < n; i += 1) {
      const u = (perm[i]! + rand()) / n;
      arr[i] = scale === "log" ? lo * (hi / lo) ** u : lo + (hi - lo) * u;
    }
    out[name] = arr;
  }
  return out;
}

function attentionScalar(r: number, elast: number, la: number, formVal: number): number {
  const x = r >= 0 ? r : la * r;
  const f = Math.floor(formVal);
  let out: number;
  if (f === 0) out = 1.0 + elast * Math.tanh(x);
  else if (f === 1) out = 1.0 + elast * x;
  else out = Math.exp(Math.log1p(elast) * clamp(x, -20, 20));
  return clamp(out, 0.05, 1.0 + elast);
}

function quantileSorted(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = clamp(q, 0, 1) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (pos - lo) * (sorted[hi]! - sorted[lo]!);
}

/** People the apps bring, by month from launch and flat after the last one (`drivers` in apps.json). */
export interface AppDrivers {
  /** people a year who get a first XPI */
  seed: number[];
  /** lasting users each user brings a year */
  reach: number[];
  /** share of baseline churn prevented */
  keep: number[];
}

export interface RaptureSimOptions {
  regime?: RaptureRegime;
  shock?: RaptureShock;
  /** Committed XPI minority % (0..15; 6% = baseline 1.0x prior center). */
  committedMinorityPct?: number;
  ceiling?: number;
  years?: number;
  paths?: number;
  seed?: number;
  /** Active users at launch on every path (default: the 2,000 to 20,000 prior). */
  startUsers?: number;
  /** false: a rising price brings nobody in and a falling one drives nobody out. */
  priceEffect?: boolean;
  apps?: AppDrivers;
}

/**
 * Runs a coupled 60-year reflexive monetary ensemble (exact TS port of lotus_monetary_sim.py)
 * and splits ALL paths into the fastest, middle and slowest third, takeoff or not, with p10..p90 bands.
 */
export function runEconomicRaptureEnsemble(options: RaptureSimOptions = {}): RaptureEnsembleOutput {
  const regime = options.regime ?? "modest";
  const shock = options.shock ?? "none";
  const minorityPct = clamp(options.committedMinorityPct ?? 6, 0, 15);
  // 6% = 1.0x baseline; 0% = 0.45x (cold start drag); 15% = 2.05x (strong grassroots wave)
  const minorityBoost = 0.45 + (minorityPct / 6) * 0.55;
  const ceiling = options.ceiling ?? 1e9;
  const years = options.years ?? 60;
  const n = options.paths ?? 21;
  const seed = options.seed ?? 20261205;

  const dt = 5.0; // 5-day integration step (exact same ODEs, 5x faster for interactive UI)
  const recDays = 90.0; // quarterly sample (240 points over 60 years)
  const steps = Math.round((years * DAYS_PER_YEAR) / dt);
  const recEvery = Math.max(1, Math.round(recDays / dt));
  const dty = dt / DAYS_PER_YEAR;
  const sqrtDty = Math.sqrt(dty);
  const nRec = Math.floor(steps / recEvery);

  const p = drawLatinHypercube(n, regime, seed, minorityBoost);
  if (options.startUsers) p.n0!.fill(options.startUsers);
  if (options.priceEffect === false) {
    p.elast!.fill(1e-9);
    p.churn_dd!.fill(0);
  }
  const apps = options.apps;
  const lastMonth = apps ? apps.seed.length - 1 : 0;
  const randn = makeNormal(mulberry32(seed ^ 0x9e3779b9));

  const N = new Float64Array(n);
  const hang = new Float64Array(n);
  const R = new Float64Array(n);
  const W = new Float64Array(n);
  const W_prev = new Float64Array(n);
  const ref_w = new Float64Array(n);
  const flt = new Float64Array(n);
  const m_tre = new Float64Array(n);
  const s_tre = new Float64Array(n);
  const z = new Float64Array(n);
  const lnP = new Float64Array(n);
  const f_fast = new Float64Array(n);
  const f_slow = new Float64Array(n);
  const s_fast = new Float64Array(n);
  const s_slow = new Float64Array(n);
  const peak = new Float64Array(n);
  const rev_yr = new Float64Array(n);
  const t_fpga = new Float64Array(n);
  const t_asic = new Float64Array(n);
  const tail_prev = new Float64Array(n);
  const cost0 = new Float64Array(n);
  const acc_dN = new Float64Array(n);

  const own = (COINBASE_ONLY_CU * 4) / ATOMS;
  const eFast14 = 1.0 - Math.exp(-dt / 14.0);
  const eFast7 = 1.0 - Math.exp(-dt / 7.0);
  const eSlow97 = 1.0 - Math.exp(-dt / 97.0);
  const eYr = 1.0 - Math.exp(-dty);

  for (let k = 0; k < n; k += 1) {
    N[k] = p.n0![k]!;
    R[k] = R0_XPI;
    W[k] = WG * p.launch_w![k]!;
    W_prev[k] = W[k]!;
    ref_w[k] = WG;
    flt[k] = B0_XPI * BLOCKS_PER_DAY;
    tail_prev[k] = TG_XPI;
    t_fpga[k] = Number.POSITIVE_INFINITY;
    t_asic[k] = Number.POSITIVE_INFINITY;
    cost0[k] = p.usd_per_1e15![k]! * 1e-15;

    const hInit = Math.min(p.h_cap![k]!, p.h0![k]! * (N[k]! / 1e4) ** (p.gamma![k]! - 1.0));
    const s0 = 0.5 * (p.miner_sell![k]! + p.stake_sell![k]!);
    const q0 = Math.min(s0 / ((1.0 + s0) * p.turnover![k]!), 25.0);
    const lp0 = Math.log((N[k]! * hInit) / (flt[k]! * (1.0 + s0))) - p.cagan![k]! * 5.0 - p.sigma_d![k]! * Math.sqrt(q0);
    lnP[k] = lp0;
    f_fast[k] = lp0;
    f_slow[k] = lp0;
    s_fast[k] = lp0;
    s_slow[k] = lp0;
    peak[k] = lp0;
  }

  const recN: Float64Array[] = new Array(nRec);
  const recP: Float64Array[] = new Array(nRec);
  const recDN: Float64Array[] = new Array(nRec);
  const recT = new Array<number>(nRec);
  let rIdx = 0;

  for (let i = 0; i < steps; i += 1) {
    const t = i * dty;
    const month = Math.min(lastMonth, t * 12);
    const m0 = Math.floor(month);
    const m1 = Math.min(lastMonth, m0 + 1);
    const at = (v: number[]) => v[m0]! + (month - m0) * (v[m1]! - v[m0]!);
    const appSeed = apps ? at(apps.seed) : 0;
    const appReach = apps ? at(apps.reach) : 0;
    const appKeep = apps ? at(apps.keep) : 0;
    for (let k = 0; k < n; k += 1) {
      // Hardware cost per hash (GPU -> FPGA -> ASIC)
      const tf = t_fpga[k]!;
      const ta = t_asic[k]!;
      const fpga = t >= tf ? 1.0 + (p.fpga_gain![k]! - 1.0) * clamp((t - tf) / 0.75, 0, 1) : 1.0;
      const since = t - ta;
      const asic = since >= 0 ? 1.0 + (p.asic_gain![k]! - 1.0) * clamp(since, 0, 1) : 1.0;
      const late = since > 0
        ? p.g_asic![k]! * since + Math.log(p.post_gain![k]!) * (1.0 - Math.exp(-Math.max(since, 0) / 6.0))
        : 0.0;
      const gpu = Math.exp(p.g_gpu![k]! * Math.min(Math.min(t, ta), GPU_TREND_YEARS));
      let eff = gpu * Math.max(fpga, asic) * Math.exp(late);
      const shOn = t >= p.shock_year![k]!;
      if (shock === "asic" && shOn) {
        eff *= 1.0 + (p.shock_asic![k]! - 1.0) * clamp((t - p.shock_year![k]!) / 0.5, 0, 1);
      }
      const isAsic = since > 0 || (shock === "asic" && shOn);
      const opex = isAsic ? p.opex_asic![k]! : p.opex_gpu![k]!;
      const energy = shock === "energy" && shOn && t < p.shock_year![k]! + 2.0 ? 2.0 : 1.0;
      const cost = (cost0[k]! / eff) * (1.0 - opex + opex * energy);
      const costOpex = (cost0[k]! / eff) * opex * energy;
      let macro = 1.0;
      if (shock === "bear" && shOn) {
        const ts = t - p.shock_year![k]!;
        macro = ts < 0.25 ? 1.0 - (0.6 * ts) / 0.25 : ts < 1.25 ? 0.4 : Math.min(1.0, 0.4 + 0.6 * (ts - 1.25));
      }

      // Consensus issuance (P05/P06 bootstrap + moving-reference EMA sqrt(W/A) tail)
      const gW = Math.log(W[k]! / W_prev[k]!) / dt;
      const rate = Math.exp(clamp(gW * ASERT_TAU_DAYS, -0.5, 0.5));
      const blocks = BLOCKS_PER_DAY * dt * rate;
      const R_new = R[k]! * BOOT_DECAY ** blocks;
      const boot = R[k]! - R_new;
      R[k] = R_new;

      const refPrev = ref_w[k]!;
      const refNew = W[k]! + (refPrev - W[k]!) * Math.exp(-blocks / WIN_BLOCKS);
      const tailNow = TG_XPI * Math.sqrt(W[k]! / refNew);
      const tailIss = tail_prev[k]! + (blocks - 1.0) * TG_XPI * Math.sqrt(W[k]! / Math.sqrt(refPrev * refNew));
      ref_w[k] = refNew;
      W_prev[k] = W[k]!;
      tail_prev[k] = tailNow;

      const bBlk = boot / blocks;
      const subsidy = bBlk + tailNow;

      // Payments, fees, and burn (P05)
      const dens = clamp(N[k]! / ceiling, 0.0, 1.0);
      const util = 0.2 + 0.8 * dens ** 0.3;
      const index = (subsidy * WG) / (TI_XPI * W[k]!);
      const sqI = Math.sqrt(index);
      const txBlk = Math.min((p.tx_per_day![k]! * util * N[k]!) / BLOCKS_PER_DAY, E_MIN / PAYMENT_CU);
      const cBlk = COINBASE_ONLY_CU + PAYMENT_CU * txBlk;
      const burnBlk = own + (PAYMENT_CU * 4 * txBlk * sqI + (cBlk * cBlk) / 2 ** 32) / ATOMS;
      const feeBurn = (burnBlk - own) * blocks;
      const underclaim = Math.min(own * blocks, boot + tailIss);
      const explicit = p.burn_frac![k]! * flt[k]! * dty;
      const minerFee = feeBurn;

      // Supply, selling, and float
      const newCoins = boot + tailIss - underclaim;
      const coinbase = newCoins + minerFee;
      const toMiner = 0.5 * coinbase;
      const toStake = 0.5 * coinbase;
      const shrink = clamp(-gW * DAYS_PER_YEAR, 0.0, 5.0);
      const relM = m_tre[k]! * (1.0 - Math.exp(-(0.5 + 2.0 * shrink) * dty));
      const relS = s_tre[k]! * (1.0 - Math.exp(-0.1 * dty));
      const sold = p.miner_sell![k]! * toMiner + p.stake_sell![k]! * toStake + relM + relS;
      m_tre[k] = m_tre[k]! + (1.0 - p.miner_sell![k]!) * toMiner - relM;
      s_tre[k] = s_tre[k]! + (1.0 - p.stake_sell![k]!) * toStake - relS;

      const denom = Math.max(2.0 * feeBurn + explicit, 1e-30);
      const scale = Math.min(1.0, (flt[k]! + sold) / denom);
      flt[k] = flt[k]! + sold - scale * (2.0 * feeBurn + explicit);
      const destroyed = scale * (feeBurn + explicit);
      const M = flt[k]! + m_tre[k]! + s_tre[k]!;
      const net = newCoins - destroyed;

      // Money demand and price
      const lagDays = p.lag_days![k]!;
      const rA = (f_fast[k]! - f_slow[k]!) / ((2.0 * lagDays) / DAYS_PER_YEAR);
      const rS = (s_fast[k]! - s_slow[k]!) / (90.0 / DAYS_PER_YEAR);
      const h = Math.min(p.h_cap![k]!, p.h0![k]! * (N[k]! / 1e4) ** (p.gamma![k]! - 1.0));
      const inflE = clamp(net / dty / Math.max(M, 1.0), -1.0, 5.0);
      z[k] = z[k]! - z[k]! * dty + p.sent_vol![k]! * sqrtDty * randn();
      const vStar =
        N[k]! *
        h *
        Math.exp(p.spec_kappa![k]! * 3.0 * Math.tanh(rS / 3.0)) *
        Math.exp(-p.cagan![k]! * inflE) *
        Math.exp(z[k]!) *
        macro;
      const q = clamp(sold / dt / Math.max(p.turnover![k]! * flt[k]!, 1e-9), 0.0, 25.0);
      const lnTarget = Math.log(vStar / Math.max(flt[k]!, 1.0)) - p.sigma_d![k]! * Math.sqrt(q);
      lnP[k] = lnP[k]! + (1.0 - Math.exp(-dt / p.tau_p![k]!)) * (lnTarget - lnP[k]!);
      const P = Math.exp(lnP[k]!);

      f_fast[k] = f_fast[k]! + eFast14 * (lnP[k]! - f_fast[k]!);
      f_slow[k] = f_slow[k]! + (1.0 - Math.exp(-dt / (14.0 + 2.0 * lagDays))) * (lnP[k]! - f_slow[k]!);
      s_fast[k] = s_fast[k]! + eFast7 * (lnP[k]! - s_fast[k]!);
      s_slow[k] = s_slow[k]! + eSlow97 * (lnP[k]! - s_slow[k]!);
      peak[k] = peak[k]! + eYr * (lnP[k]! - peak[k]!);
      const dd = Math.max(0.0, 1.0 - Math.exp(lnP[k]! - peak[k]!));

      // Adoption ODE (gifting + payment utility word-of-mouth - drawdown churn)
      const A = attentionScalar(rA, p.elast![k]!, p.loss_aversion![k]!, p.form![k]!);
      const susceptible = Math.max(ceiling - N[k]! - hang[k]!, 0.0) / ceiling;
      const aGift = 1.0 + p.gift_price![k]! * (A - 1.0);
      let inflow =
        ((p.seed![k]! + N[k]! * p.gifts![k]!) * p.gift_conv![k]! * aGift + N[k]! * p.wom![k]! * util * A) *
        susceptible;
      const fromApps = appSeed * p.gift_conv![k]!;
      inflow += (fromApps + N[k]! * appReach) * susceptible;
      inflow = Math.min(inflow, p.seed![k]! * p.gift_conv![k]! + fromApps + p.r_cap![k]! * N[k]!);
      const churn =
        (p.churn0![k]! * (1.0 - 0.8 * Math.sqrt(dens)) * (1.0 - appKeep) +
          p.churn_dd![k]! * p.loss_aversion![k]! * dd * dd * (1.0 - p.pay_stick![k]! * util)) *
        N[k]!;
      const back = hang[k]! / p.hangover_yr![k]!;
      const dN = (inflow - churn) * dty;
      N[k] = Math.max(N[k]! + dN, 1.0);
      hang[k] = Math.max(hang[k]! + (churn - back) * dty, 0.0);
      acc_dN[k] = acc_dN[k]! + dN;

      // Miners (entry/exit on revenue vs all-in & opex hardware cost)
      const revBlk = 0.5 * (subsidy + minerFee / blocks) * P;
      rev_yr[k] = rev_yr[k]! + eYr * (revBlk * BLOCKS_PER_YEAR - rev_yr[k]!);
      const wEntry = revBlk / cost;
      const wExit = revBlk / costOpex;
      if (W[k]! < wEntry) {
        W[k] = W[k]! + (wEntry - W[k]!) * (1.0 - Math.exp(-dt / p.tau_up![k]!));
      } else if (W[k]! > wExit) {
        W[k] = W[k]! + (wExit - W[k]!) * (1.0 - Math.exp(-dt / p.tau_down![k]!));
      }
      if (W[k]! < 2 ** 32) W[k] = 2 ** 32;
      if (rev_yr[k]! > p.fpga_usd![k]! && !Number.isFinite(t_fpga[k]!)) t_fpga[k] = t + 0.75;
      if (rev_yr[k]! > p.asic_usd![k]! && !Number.isFinite(t_asic[k]!)) t_asic[k] = t + p.asic_lag![k]!;
    }

    if ((i + 1) % recEvery === 0 && rIdx < nRec) {
      const span = recEvery * dty;
      const nSnap = new Float64Array(n);
      const pSnap = new Float64Array(n);
      const dnSnap = new Float64Array(n);
      for (let k = 0; k < n; k += 1) {
        nSnap[k] = N[k]!;
        pSnap[k] = Math.exp(lnP[k]!);
        dnSnap[k] = acc_dN[k]! / span;
        acc_dN[k] = 0;
      }
      recN[rIdx] = nSnap;
      recP[rIdx] = pSnap;
      recDN[rIdx] = dnSnap;
      recT[rIdx] = Number((LAUNCH_YEAR + (i + 1) * dty).toFixed(2));
      rIdx += 1;
    }
  }

  // Per-path tipping point: peak of 12-month (4-quarter) rolling mean dN/dt for paths reaching >=10% ceiling
  const tipYearPerPath: (number | null)[] = new Array(n).fill(null);
  for (let k = 0; k < n; k += 1) {
    let maxN = 0;
    for (let j = 0; j < rIdx; j += 1) {
      if (recN[j]![k]! > maxN) maxN = recN[j]![k]!;
    }
    if (maxN < 0.1 * ceiling) continue;
    let bestRate = -Infinity;
    let bestIdx = -1;
    for (let j = 0; j < rIdx; j += 1) {
      let sum = 0;
      let cnt = 0;
      for (let w = Math.max(0, j - 3); w <= j; w += 1) {
        sum += recDN[w]![k]!;
        cnt += 1;
      }
      const avg = sum / cnt;
      if (avg > bestRate) {
        bestRate = avg;
        bestIdx = j;
      }
    }
    // a peak in the last half-year is still rising: no takeoff seen yet
    if (bestIdx >= 0 && bestIdx < rIdx - 2) tipYearPerPath[k] = recT[bestIdx]!;
  }

  const tippingRatePct = Math.round((tipYearPerPath.filter(v => v !== null).length / n) * 100);
  const end = recN[rIdx - 1]!;
  const order = Array.from({ length: n }, (_, k) => k).sort((a, b) =>
    (tipYearPerPath[a] ?? Infinity) === (tipYearPerPath[b] ?? Infinity)
      ? end[b]! - end[a]!
      : (tipYearPerPath[a] ?? Infinity) - (tipYearPerPath[b] ?? Infinity));
  const third = Math.ceil(n / 3);
  const earlyIds = order.slice(0, third);
  const typicalIds = order.slice(third, third * 2);
  const lateIds = order.slice(third * 2);

  const buildCohort = (ids: number[]): RaptureCohortCurve => {
    const low: number[] = [];
    const median: number[] = [];
    const high: number[] = [];
    const price: number[] = [];
    for (let j = 0; j < rIdx; j += 1) {
      const us = ids.map(k => recN[j]![k]!).sort((a, b) => a - b);
      const ps = ids.map(k => recP[j]![k]!).sort((a, b) => a - b);
      low.push(quantileSorted(us, 0.1));
      median.push(quantileSorted(us, 0.5));
      high.push(quantileSorted(us, 0.9));
      price.push(quantileSorted(ps, 0.5));
    }
    // ids are in takeoff order, so the middle one is the median; null when that run never takes off
    const tip = tipYearPerPath[ids[Math.floor((ids.length - 1) / 2)]!]!;
    return { t: recT.slice(0, rIdx), tip, users: { low, median, high }, price };
  };

  const early = buildCohort(earlyIds);
  const typical = buildCohort(typicalIds);
  const late = buildCohort(lateIds);
  const yr40Idx = Math.min(rIdx - 1, Math.round((40 / years) * (rIdx - 1)));
  const medianYear40PriceUsd = typical.price[yr40Idx] ?? typical.price[typical.price.length - 1] ?? 0.01;

  return {
    launch: LAUNCH_YEAR,
    horizonYears: years,
    curves: { early, typical, late },
    tippingRatePct,
    medianYear40PriceUsd,
  };
}
