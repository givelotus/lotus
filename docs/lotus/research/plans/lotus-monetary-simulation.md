# Lotus monetary simulation: bootstrap shift, tail coefficient and scale

Status: **research result for D10, awaiting owner decision** (2026-12-05). This note reports the simulation that C27/C28 and P06 ask for before the monetary constants are frozen, and the 64-bit analysis for the open `u64` item (P06 "a tail above `u64`", constants audit X16). It changes no rule; the constants it recommends are proposals until the owner accepts them. Every number is reproduced by three scripts (see [Reproducing](#reproducing)).

## Recommendation

Revised 2026-12-05 after the owner stated the aims: a hefty early distribution that later issuance does not swamp, everyday prices in whole XPI, and no 64-bit overflow of consensus fields. The first version of this note recommended the current constants at the current scale; sections 4 to 7 still report that analysis, and [section 4a](#4a-fine-sweep-and-the-recommended-set) reports the sweep behind this revision.

| Constant | Current | Recommended | Why |
| --- | --- | --- | --- |
| `k_boot` | 20 (half-life 2.8 years) | **22** (half-life 11 years) | the bootstrap pays miners until the tail can; past 22 nothing improves |
| `B_0` | 150,000 XPI | **1,000,000 XPI** = `1,000,000,000,000` atoms | the largest round first payment whose reserve fits under 2^62 atoms |
| `R_0 = B_0 << k_boot` | 157,286,400,000 XPI | **4,194,304,000,000 XPI** = `4,194,304,000,000,000,000` atoms (90.9% of 2^62, 22.7% of 2^64) | follows from the two above |
| `T_g` | 378 XPI | **700 XPI** = `700,000,000` atoms | a tail 0.07 times the current one relative to the reserve |
| `W_g` | `1,800,000,641,450,944` | unchanged | still waits on a measured discrete-GPU hash rate |

Only two of these are economic choices: how long the bootstrap lasts (`k_boot`) and how large the tail is relative to the reserve (`T_g / R_0`). Multiplying `B_0` and `T_g` together is a redenomination and changes nothing else (checked to 8 × 10^-5).

1. **`k_boot = 22`.** The handoff pass rate rises with the bootstrap's length and levels off at 22: over 60 years it is 17–42% at 19, 33–68% at 20, 56–70% at 21, 73% at 22 and 73–76% at 23. At 22 the pass rate no longer depends on the tail, so the tail can be chosen for dilution alone.
2. **Tail at 0.07 of the current ratio.** In baseline fast-adoption paths the bootstrap is then 10.6%, 5.0% and 1.8% of all coins minted by year 40 at 100 million, 1 billion and 8 billion users, against 0.5%, 0.3% and 0.2% today. The worst year of inflation after year 4 falls from a median of 92% to 55%. Below about 0.05 the gain is paid for in small worlds: over 100 years the 10-million-user handoff rate falls from 51% at 0.1 to 41% at 0.05 and 33% at 0.01.
3. **Scale: `B_0` = 1,000,000 XPI.** A 2-dollar purchase costs about 2,500, 760 and 330 XPI at year 100 (100 million, 1 billion, 8 billion users), ten times that after a 100-fold hardware leap, and about 13, 3.5 and 1.1 XPI at the 90th-percentile price peak. It never costs a small fraction of an XPI. Supply is 255 billion XPI after year 1 and 930 billion after year 4.
4. **64-bit fields.** `R_0` fits `u64` and is under `MAX_MONEY`. The per-block tail stays under 3.5% of 2^62 atoms in every stress path with mature hardware, including a 1,000-fold leap. In the three paths that add 2%/yr of hardware gain for 500 years it reaches 8.5%, 45% and 93.6% of 2^62 (23% of 2^64 at worst). Total minted supply is not bounded at any scale: it passes 2^62 atoms in year 9–13 and 2^64 in year 11–30 of an ignited chain, so node-side supply totals must be 128-bit before launch.
5. **Unchanged by any setting.** Ignition is 55–60% across the whole grid. Inflation at year 100 is 0.55–0.66% with mature hardware and 1.05–1.22% with 2%/yr residual gain; the fourth decade stays above the 0.2–1.0% band. Only a different tail formula moves that; see [the square-root law](#the-square-root-law).

**Owner decision, 2026-12-05:** the recommended set is accepted as the new starting values. It is written into `consensus.md`, `decisions.md`, P02, P05, P06 and `rationale.md`, and into the reference model (`calibration.RECOMMENDED`, the pricing constants in `resources.py`, the regenerated `vectors/fee_vectors.json`); its 238 tests pass. Not changed: the development profile, which has its own constants, and the reviewed testnet profile `network-profiles/release-testnet-review/profiles-v1.json`, which still carries the 2026-11-18 values.

**What the P05 re-check found.** The burn floor's `cu` rules do not depend on scale, and ordinary fees stay a `cu` share of the floor. Two margins moved because they are stated against the subsidy or the reserve:

- **G2 (a large block costs more than it is worth).** The fixed quadratic term is set in atoms. A block twice the design size burns 464,370 XPI on a quiet chain: 3.1 launch subsidies before, under half of one now. The subsidy branch still makes such a block burn a whole subsidy, so the rule holds with a margin of about one subsidy, not three. Whether to re-size `S_quad` is open and is the owner's.
- **G3 (a coinbase-only block stays affordable).** The decayed burn that could break it falls from 4.5 `R_0` to 0.58 `R_0` (2.4 trillion XPI burned within about a day, with hash rate at the proof-of-work limit). Supply first exceeds that in about year 14, so the "holds at any hash rate" statement now covers about 14 years, not the whole bootstrap. The cheapest-attack figure there (1.8 `R_0`) is scaled from the old one, not re-searched.

[When the tipping point could come](#4b-when-the-tipping-point-could-come) gave the first timing forecast for a 21 December 2026 launch; [section 4e](#4e-the-main-forecast-from-the-accounts-that-exist-with-the-apps-1-january-2027) holds the current one.

**Superseded the same day (owner decision, 2026-12-05):** [a moving reference for work](#4c-a-moving-reference-for-work) replaces the fixed `W_g` in the tail, with `R_0` = 42 trillion XPI, `T_g` = 2,400,000 XPI and `k_ref` = 19. It removes the exposure to hardware leaps. That set, not the table above, is what the spec (P02, P05, P06), the reference model and the fee vectors now carry; the table above is the fixed-reference set it replaced.

Two alternatives the owner may prefer:

- **A more front-loaded giveaway: `k_boot = 21`, `B_0` = 2,000,000 XPI, same `R_0` and `T_g`.** Half the reserve is out in 5.5 years (39% by year 4, against 22%). Its handoff rate equals the current constants within error (−1.6 ± 1.3 points over 60 years) where `k_boot = 22` is 4.7 ± 1.1 points better, and it is weaker in 10-million-user worlds.
- **More headroom: `B_0` = 750,000 XPI, `T_g` = 525 XPI.** Every amount and every margin above scales by 0.75; the worst-path tail is 70% of 2^62.

## The square-root law

Miners add work until revenue equals cost, so with cost per hash `c`, miner share `s` and price `P`, the tail settles at

```text
T = T_g² · s · P / (c · W_g)        XPI per block
```

At launch-era GPU cost that is 18,900 XPI per block for each dollar of price (378 XPI at 2 cents, as calibrated). Two consequences follow, and the simulation reproduces both.

- **Tail inflation is `i = κ·V / M²`**, with `V` the market cap in dollars, `M` the supply and `κ = T_g² · s · 262,980 / (c · W_g)`, about 4.97 × 10^9 XPI²/USD/yr at launch cost. On a supply of `R_0` the tail alone passes 1%/yr once the market cap passes about 50 billion dollars. Above that, supply grows until `M² ≈ 2κ∫(V/c)dt`: supply follows the **square root of market cap over hash cost**.
- **Mature inflation tends to `1/(2t) + (g_V + g_c)/2`**, where `g_V` is the growth rate of dollar demand and `g_c` the rate at which hash cost falls. `T_g`, `B_0` and `λ` drop out. A 100-fold fall in hash cost multiplies the tail by 100 at an unchanged price, until supply has grown 10-fold and the price has fallen 10-fold.

In ignited paths the model gives a peak year of about 100% net inflation (median; 72–153% for the 10th–90th percentile) while adoption takes off and ASICs arrive, 3–6% a year in the fourth decade, 0.6% at year 100 and 0.1% at year 500 if hardware stops improving. A residual 2%/yr fall in hash cost holds inflation at 1.0–1.2% for good. The indexed fee burn does not damp this: at maturity it is under 1% of the tail.

So the tail does what the paper says, it ties XPI to the cost of work, and the price of that is that holders pay for every improvement in mining hardware. If the owner wants the 0.2–1.0% band, the lever is the tail formula (for example a smaller exponent on work), not these constants. That is a consensus change outside this note.

## 1. Empirical calibration

Ranges used by the ensemble (`PRIORS` in the script). "Measured" rows take their range from the cited work. "Lotus prior" rows have no measurement, because the gifting-first model has no precedent; they stay wide. Sources marked † were confirmed by search in this pass; the others are cited from the literature as the author recalls it and should be checked before publication.

| Parameter | Range | Kind | Source |
| --- | --- | --- | --- |
| Lag from price to new users | 30–90 days | measured | BIS Bulletin 69 (2023): users follow price by about two months †. Retail app adoption follows Bitcoin price: BIS Working Paper 1049, Auer, Cornelli, Doerr, Frost, Gambacorta (2022) †. The brief cites WP 1013; that number is a different paper |
| Largest onboarding boost in a boom | 2–6 times the base rate; gross adoption at most 1.5–3 per year | measured, loosely | Crypto user counts grew about 4× in boom years against 30–50% in quiet ones; M-Pesa reached about 40% of Kenyan adults in three years |
| Shape of `f(d ln P/dt)` | tanh, kinked linear, exponential; one drawn per path | ensemble | No study fixes the shape |
| Momentum in demand | 0.05–0.3 yr (0.4–1.0 in boom-bust) | measured | Liu & Tsyvinski, *Risks and Returns of Cryptocurrency* (RFS 2021): one s.d. of weekly return adds about 3% the next week † |
| Loss aversion | 1.5–2.5 | measured | Odean (1998), gains realised about 1.5 times as readily as losses; Tversky & Kahneman (1992), 2.25 |
| Post-bubble hangover | 1–4 years | measured | Crypto winters of 2014–16, 2018–20, 2022–23 |
| Users to value, `M ∝ N^γ` | γ 1.0–1.7 | measured | Wheatley et al. (2019), γ = 1.69 †; γ = 1 is the equation of exchange |
| Balance per user | 20–500 USD at 10,000 users, ceiling 1,000–15,000 USD | Lotus prior | Ceiling from world money per head, 6,000–19,000 USD |
| Money demand against inflation | semi-elasticity 0.1–1.0 yr | measured | Cagan (1956) |
| Gifts per user per year; gift to active user | 1–12; 2–25% | Lotus prior | Chivo: about a fifth of downloaders kept using it after the bonus (Alvarez, Argente, Van Patten 2023) |
| Seeding, word of mouth, baseline churn, payments per day | 1,000–500,000 people/yr; 0.1–1.0/yr; 10–40%/yr; 0.05–1 | Lotus prior | — |
| Miner selling | 70–98% at once | measured | Public miners sold about 100% of 2022 production, over 70% in mid-2023, over 40% in March 2025 † |
| Staker and treasury selling | 20–70% | Lotus prior | — |
| Daily turnover; daily volatility; impact | 0.2–5% of cap; 4–10%; square-root law | measured | Tóth et al. (2011) for the impact law |
| Launch hash cost | 1.6–13 USD per 10^15 hashes | estimate | [Issuance calibration](lotus-v2-issuance-calibration.md); only the M5 Max rate is measured |
| GPU → FPGA → ASIC | FPGA 3–10×; first ASIC 30–300×; a further 30–1,000× over about six years; then 0–5%/yr | estimate | SHA-256: GPU about 2.5 MH/J (2010), first ASIC about 107 MH/J (2013), about 57 GH/J (2024). BLAKE2b ASICs reached 300–1,000× GPUs |
| Power share of mining cost | 30–60% GPU, 60–85% ASIC | estimate | Sets the shutdown hysteresis |

## 2. IMPCD convergence

Four rounds, two independent revisers a round (Claude Opus and Claude Sonnet), ten perspectives each. The loop stopped on the **converged** rule: rounds 3 and 4 produced no change that both revisers made, and nothing of severity 8 or more is open. The full log and the final 26-claim ledger are in [`impcd-log.md`](../monetary-sim/impcd-log.md).

| Round | Findings (A / B) | What changed |
| --- | --- | --- |
| 1 | 6 / 7 | Both found that mature inflation ignores the constants (now the square-root law). Fee throttle removed. "Mature security" shown to repeat the inflation band's lower edge. Post-ASIC gains bounded. Crossing years recorded |
| 2 | 2 / 2 | Ignition measured on users as well as price. Ignition found not to depend on the constants and dropped from the ranking. Work cliff measured net of price crashes. Initial price made consistent |
| 3 | 2 / 0 | Peaks cut off by the horizon marked. GPU trend bounded at 30 years |
| 4 | 1 / 0 | Two lines of initial-price arithmetic; no verdict moved. Not re-reviewed |

Limits: all three models are Claude models, so their agreement may be a shared prior. No outside expert or data set took part. The pass thresholds below are proposals and need the owner's acceptance.

## 3. Model in brief

Daily steps for 40 years. Users change by gifting, seeding and word of mouth, each multiplied by `f(d ln P/dt)`, less baseline churn and drawdown churn weighted by loss aversion. Money demand is users times balance per user, times momentum, sentiment noise and a discount for expected dilution. Price relaxes toward demand over the float, less a square-root impact from the coins miners and stakers sell that day. Work rises toward revenue over all-in cost and falls only when revenue drops below power cost. Issuance, the tail, the `√I_sub` burn floor and `Q` are the P05/P06 rules: integer block by block in `exact` mode, float64 in the ensemble, within 0.01% of each other over six years, and equal to `tools/lotus-v2-reference` on the tail and the burn floor.

Left out: lost coins, the legacy-chain migration, staking yield as a reason to hold, and any second-layer payment volume.

## 4. Robust sweep

45 cells: `k_boot` 18–22 at fixed `R_0`, tail coefficient 0.001–10 times the current one. Each cell runs 4 regimes × 4 ceilings (10M, 100M, 1B, 8B users) × 4 shocks (none, a 10–100× ASIC jump, power price doubled for two years, a 12-month bear market) × 24 Latin-hypercube draws, with the same draws and noise in every cell.

Criteria (proposed thresholds): **ignition**, users end at 25% of the ceiling or more; **handoff**, miner revenue stays at 0.1% of market cap a year or more and work never falls below a quarter of its level a year earlier, price falls divided out; **policy**, net inflation of years 30–40 inside 0.2–1.0% and no year after 15 above 3%. Handoff and policy are scored on ignited paths.

![Robustness heatmap](../monetary-sim/heatmap.svg)

| Cell (`k_boot`, tail ×) | Ignition | Handoff | Policy | Mean of handoff and policy | Worst scenario | Against current (s.e.) |
| --- | --- | --- | --- | --- | --- | --- |
| 18, 1 | 51% | 29% | 0% | 15% | 0% | −28.4 (1.9) |
| 19, 1 | 51% | 56% | 1% | 29% | 0% | −14.5 (2.3) |
| **20, 1 (current)** | **50%** | **86%** | **0%** | **43%** | **19%** | — |
| 21, 1 | 50% | 86% | 0% | 43% | 19% | +0.3 (0.3) |
| 22, 1 | 49% | 86% | 0% | 43% | 14% | 0.0 (0.4) |
| 20, 0.01 | 54% | 47% | 3% | 25% | 0% | −18.3 (2.2) |
| 20, 0.1 | 52% | 67% | 3% | 35% | 15% | −8.0 (1.3) |
| 20, 0.3 | 51% | 82% | 3% | 42% | 19% | −0.9 (0.5) |
| 20, 10 | 48% | 84% | 0% | 42% | 14% | −0.5 (0.5) |
| 21, 0.1 | 52% | 87% | 3% | 45% | 20% | +1.9 (0.6) |
| 22, 0.001 | 54% | 95% | 0% | 47% | 23% | +4.2 (0.8) |

What the sweep says:

- **Ignition does not depend on the constants** (47–55% everywhere). It follows whether gifting outruns baseline churn. Bootstrap dilution delays the turn in price by one to three years but does not stop adoption, because gifts for payment follow price only partly. Ignition by regime at 1 billion: slow 15%, modest 39%, fast 79%.
- **Handoff is where `k_boot` matters.** With `k_boot` 18 or 19 the bootstrap is gone before the tail can carry security in slower worlds. From 20 upward the gain is flat.
- **The current tail sits at the knee.** Below about 0.3 times the current coefficient, security between bootstrap and tail thins out. Above it, nothing improves.
- **Policy fails everywhere** (0–16%) for the reason in [the square-root law](#the-square-root-law). The cells that score a few points do so by making the tail too small to matter within 40 years.
- **Shocks barely move the ranking.** For the current constants handoff is 85% with no shock, 83% after an ASIC jump, 88% after a power spike and 87% after a bear market.
- **`(22, 0.001)` is not a better design.** Its half-life is 11 years, so its handoff falls outside the window and its inflation is above the band for the whole run.
- **Failure mode of the current constants: stalled worlds.** Where adoption does not ignite, the tail pays almost nothing once the bootstrap is spent. In stalled modest paths year-40 miner revenue is a median of 200 dollars a year on a 20,000-user chain. Proof of work alone does not secure such a chain; Snowstorm finality has to.
- **Boom-bust worlds** pass handoff only 40–58% of the time; no cell fixes that.

## 4a. Fine sweep and the recommended set

A second grid covers `k_boot` 19–23 and tail multiples 0.01–1 (55 cells, the same 384 scenario-draws each, 84,480 paths) over 60 years, so that a long bootstrap's handoff falls inside the run; the work-cliff test covers the whole horizon. `R_0` is held at the current value, so the tail multiple is the ratio `T_g / R_0` relative to today's. Each cell shows the handoff pass rate among ignited paths and, in brackets, the paired difference from the current constants in points (standard errors 1–4 points; `sweep-fine.json` has them).

| `k_boot` (half-life) | tail ×0.01 | tail ×0.03 | tail ×0.05 | tail ×0.07 | tail ×0.1 | tail ×0.3 | tail ×1 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 19 (1.4 y) | 17% (-52) | 22% (-46) | 24% (-44) | 26% (-43) | 27% (-41) | 35% (-34) | 42% (-26) |
| 20 (2.8 y) | 33% (-35) | 37% (-31) | 43% (-25) | 48% (-21) | 49% (-20) | 63% (-5) | 68% (+0) |
| 21 (5.5 y) | 56% (-12) | 62% (-6) | 64% (-4) | 67% (-2) | 67% (-1) | 69% (+1) | 70% (+2) |
| 22 (11 y) | 73% (+5) | 73% (+4) | 73% (+5) | 73% (+5) | 73% (+4) | 71% (+3) | 71% (+2) |
| 23 (22 y) | 76% (+7) | 74% (+6) | 73% (+5) | 73% (+5) | 73% (+4) | 72% (+3) | 71% (+3) |
| Bootstrap share of all coins minted by year 60 | 5.3% | 1.8% | 1.1% | 0.8% | 0.6% | 0.2% | 0.1% |
| Worst year of inflation after year 4 | 33% | 47% | 51% | 55% | 63% | 78% | 93% |

![Fine sweep heatmaps](../monetary-sim/heatmap-fine.svg)

- **Length of the bootstrap dominates.** Each step from 19 to 22 adds security; 23 adds nothing. The pass rates are lower than in section 4 because the horizon is longer and the cliff test runs to its end.
- **The last two rows depend on the tail only**, not on `k_boot` (shown for 22; medians over all scenarios, shocks included).
- **Over 100 years** (21 cells, same ensemble) the ranking holds: `k_boot = 22` with tails 0.05–0.1 is 2.5 to 4.0 points above the current constants (standard error 1.1–1.4), `k_boot = 21` is 3.4 to 1.4 points below, and `k_boot = 20` is 16 to 20 points below. Mature security passes in 94–97% of paths at `(22, 0.05–0.1)` against 100% today; the shortfall is in 10-million-user worlds.
- **The recommended set was run directly** through the 500-year stress (`scale-k22-b1000000-t700.json`): its figures are the ones quoted in the Recommendation.
- **Not re-reviewed.** The IMPCD rounds in section 2 covered the model, not this grid or the two outputs added for it (bootstrap share and peak inflation).

## 4b. When the tipping point could come

**No longer the published forecast.** These runs start with 2,000 to 20,000 active users. lotus.net now starts from the accounts that exist, which moves the dates decades later: see [section 4e](#4e-the-main-forecast-from-the-accounts-that-exist-with-the-apps-1-january-2027).

With the accepted constants (the moving-reference set of section 4c) and a launch on 21 December 2026, 96 draws per regime over 60 years (`lotus_monetary_rapture.py`; `rapture.json`, `milestones.json`, `rapture-paths.json`). The tipping point is the peak of the 12-month mean of new users per year, the inflection of the user curve. Ranges are 10th to 90th percentile among the paths that tip.

| Regime, ceiling | Paths that tip | Tipping point (median; range) | Users then | Price then (median) |
| --- | --- | --- | --- | --- |
| Slow, 1 billion | 20% | 2051; 2038–2078 | 330 million | 2.1¢ |
| Modest, 100 million | 58% | 2039; 2032–2071 | 49 million | 0.3¢ |
| Modest, 1 billion | 50% | 2040; 2033–2060 | 490 million | 4.4¢ |
| Modest, 8 billion | 46% | 2041; 2034–2059 | 3.8 billion | 40¢ |
| Fast, 100 million | 93% | 2035; 2031–2055 | 50 million | 0.3¢ |
| Fast, 1 billion | 90% | 2037; 2032–2063 | 500 million | 4.1¢ |
| Fast, 8 billion | 82% | 2039; 2033–2061 | 4.0 billion | 33¢ |

Milestones on the way, medians over the modest and fast paths toward 1 billion people: 1 million users in 2032 at under 0.01¢ per XPI; 10 million in 2034–2035 at about 0.06¢; 100 million in 2036–2037 at about 0.7¢. The price peaks about three years after the tipping point (median 12¢; middle half 3.6¢ to 28¢). After the peak it settles and holds: a median of 2.2¢ twenty years after launch, 2.1¢ at forty and 2.2¢ at sixty. Under the fixed reference the same paths fell from 2¢ at twenty years to 0.6¢ at forty, because each hardware generation raised the tail for good. The timing of the tipping point is the same under both rules; what changes is what holders keep afterwards.

Per-XPI prices are a tenth of the earlier table's at the same market value, because the accepted set issues ten times the XPI.

Three versions of the site's adoption chart, each the median of a fifth of the tipping paths (earliest, middle, latest), and [the infographic page](../monetary-sim/economic-rapture.html) built from the same paths. The table and milestones above are the run with no attention burn and a fixed ceiling; since section 4d the charts and the page are drawn from the same paths under the assumptions stated there, and the page keeps the price with no attention spending as dashed lines:

![Early](../monetary-sim/rapture-early.svg)
![Typical](../monetary-sim/rapture-typical.svg)
![Late](../monetary-sim/rapture-late.svg)

These are scenarios from a model whose behavioural priors were set by judgement. Roughly half the modest paths and a fifth of the fast ones never tip.

## 4c. A moving reference for work

Owner decision, 2026-12-05. The rule and the set below are in the spec (P06 formula version 2, P02 record layout, P05 index anchor), the reference model and the fee vectors. `lotusd` has not been changed. The simulation figures in this section were run at a tenth of the accepted scale: multiply XPI amounts by ten and divide prices by ten.

**The exposure.** Under `T = isqrt(T_g^2 W // W_g)` every gain in hashes per dollar raises the tail for good. Once the tail pays the miners the tail is proportional to price over hash cost, and supply ends up multiplied by the square root of the gain. In the stress runs of section 6 (fast adoption, 1 billion users) a forced extra leap of 100x takes the year-40 price from 0.61 cents to 0.064 cents and the bootstrap's share of supply from 5.0% to 0.6%.

**The rule.** Keep a slow average of per-block work beside the block's own work, and pay the tail on their ratio:

```
acc_n = acc_(n-1) + W_n - (acc_(n-1) >> k_ref)      acc_(-1) = W_g << k_ref
A_n   = acc_n >> k_ref
T_(n+1) = isqrt(T_g^2 * W_n // A_n)
```

This is the difficulty algorithm's kind of average over years, updated with one addition and one shift per block. The tail still rises when work rises and falls when it falls, but against recent history: steady work pays `T_g`. The aim is price stability relative to the recent past; no level is held fixed at genesis.

**Properties** (derivations in the draft paper section):

- **Hard bound.** `A_n >= W_n >> k_ref`, so the tail never exceeds `T_g * 2^(k_ref/2)`: 724 times `T_g` at `k_ref = 19`. This closes P06's open "tail above `u64`" item without a cap.
- **A leap adds a bounded amount.** A one-off efficiency gain of any size adds at most `2 ln 2 = 1.39` averaging periods of base tail while the bootstrap pays the miners, and `ln 2 = 0.69` once the tail does.
- **Fluctuating work lowers issuance.** The average is arithmetic, so by Jensen's inequality total tail issuance falls when work varies. A 30% miner switching on and off at any period from 2 days to 8 years earns about 7% more per hash than a steady one (`lotus_monetary_manipulation.py`; not yet a repository script), which pays only if power is over about 93% of its all-in cost. Total issuance in those runs is 97–99% of steady.
- **Stability.** The linearised condition of the paper becomes `phi < 2 + 4 gamma (1 - eps) / (2 - eps)`, with `eps = 2^-k_ref`; it tends to the paper's `2 + 2 gamma`. The tail now returns to its base level, so its level no longer depends on history.

Charts: [`reference-charts.html`](../monetary-sim/reference-charts.html) (open in a browser; amounts at the proposed 10x scale).

**What the simulation shows** ([`reference.json`](../monetary-sim/reference.json), [`reference-fine.json`](../monetary-sim/reference-fine.json), [`reference-burn.json`](../monetary-sim/reference-burn.json); 100 years, every regime, ceiling and shock; amounts at the `B_0` = 1,000,000 XPI scale):

| | Fixed reference, `T_g` 700 | Moving, 2-year average, `T_g` 240,000 |
| --- | --- | --- |
| Handoff pass rate | 62% | 72% (69% under the efficiency shock) |
| Price at year 100, 1 billion users | 0.07 cents | 12 cents |
| End price over peak price | 0.012 | 0.20 |
| Bootstrap share of supply at year 100 | 0.4% | 37% |
| Supply at year 100, 1 billion users | 1,985 trillion XPI | 11.3 trillion XPI |
| Net inflation, last decade | 1.60% | 0.42% |
| Miner revenue over market value, last decade | 0.91%/yr | 0.34%/yr |

- **Leaps stop mattering.** With a 4-year window and `T_g` 40,000 the year-40 price at 1 billion users is 13.7 cents with no extra leap, 13.6 cents after 100x and 13.6 cents after 1,000x. The largest tail in any stress path is 600,000 XPI. Supply passes 2^62 atoms between year 30 and year 52 and does not reach 2^64 within 100 years.
- **Window.** Handoff improves as the average shortens: 78%, 75%, 72% and 69% at half a year, 1, 2 and 4 years (`T_g` 160,000–240,000). A carried average and the plain mean of the last `2^k_ref` blocks behave alike (58% and 54% at 4 years, `T_g` 80,000). Two years is recommended: long enough that moving the reference means withholding for years, with most of the handoff gain.
- **Base tail.** `T_g` is now the long-run tail, so it sets mature inflation and the security budget. Below about 40,000 XPI the miners are not paid once the bootstrap decays (handoff under 15%) and burns shrink the supply.
- **Burns.** With voluntary burning of 0%, 0.5%, 1% and 2% of balances a year, net inflation in the last decade is +0.58%, +0.29%, +0.04% and −0.31% at `T_g` 240,000 (+0.49% to −0.49% at 160,000; +0.64% to −0.20% at 320,000). At `T_g` 240,000 miner revenue over market value never falls below 0.19%/yr over the run (0.14% at 120,000 with no burning). Burn-to-speak with fixed fiat budgets is not modelled as its own channel; it is equivalent to a burn share of this size.

**What it costs.** The mature security budget is about a third of the fixed rule's, because that rule paid for security with standing inflation. Year-to-year price volatility is the same under both rules (0.60 in log terms): the tail is too small a share of supply to damp sentiment, and what changes is the long-run level. The fixed rule's anchor to hash cost at genesis is given up.

**What it changes elsewhere.**

- **P02.** `MonetaryState` gains the accumulator (work width plus `k_ref` bits). With the 10x scale below, `bootstrap_reserve` no longer fits `u64` and becomes 128-bit.
- **P05.** The subsidy index keeps fixed anchors, the present `T_g`-at-`W_g` pair, as its own constants, so fee floors keep their form. G2: a block twice the design size burns at least one whole subsidy at every stage, because the base tail (2,400,000 XPI) is above the fixed term (274,878 XPI). G3: a coinbase-only block is affordable at any decayed burn the chain could reach while work is within about ten orders of magnitude of its average; the unconditional statement at proof-of-work-limit work goes, because the tail has no floor against a collapse faster than the average.
- **P06.** Formula version 2; the tail is no longer a function of the parent header alone, and the accumulator becomes validated state. C16a's work-bounds-the-total table is replaced by `R_0 + 262,980 Y T_g` plus the bounded leap terms.
- **Reference model, vectors, `lotusd`.** All follow P06 and P02.

**Accepted set** (owner choices in this session: the moving reference in the form of a slow work average, a 10x scale at six decimals, a reserve of 42 trillion XPI if it fits):

| Constant | Value |
| --- | --- |
| `k_boot` | 22 |
| `R_0` | 42,000,000,000,000 XPI exactly (128-bit field); first bootstrap payment 10,013,580.32 XPI |
| `T_g` | 2,400,000 XPI (the simulated 240,000 at ten times the scale) |
| `k_ref` | 19 (524,288 blocks, 2.0 years) |
| `W_g` | unchanged |
| P05 index anchors | 7,000 XPI at `W_g` |
| Atom-denominated fee, dust and stake constants | unchanged. They were sized for an XPI near 2¢, and the accepted set puts XPI near 1¢ at a billion users, so scaling them tenfold would have made everything ten times dearer than designed |

At this scale a 2-dollar purchase at year 100 costs about 1,800, 160 and 22 XPI at 100 million, 1 billion and 8 billion users with no voluntary burning, and fewer with it.

## 4d. Attention burn and a growing reachable population (5 December 2026)

**Why.** People buy attention on Lotus by burning XPI, and they budget for it in dollars. At a high price the same dollars burn fewer coins than are issued, supply grows and the price drifts down; at a low price they burn more than is issued and the price drifts up. The price is pulled towards the level where dollars burned per year equal dollars issued per year, and from there it can rise only as fast as attention spending grows. Every run above leaves this out: its only burns are the fee burn at the minimum fee and the small `burn_frac` prior. Those runs also hold the user ceiling fixed.

**Inputs.** `simulate()` takes `ad_usd`, dollars burned for attention per user per year at launch (a scalar or one value per path; `ad_usd · N / P` XPI a year), `ad_growth`, its real growth rate, and `ceiling_growth`, the growth rate of the user ceiling from launch. All default to zero, which reproduces every earlier output exactly. With `ceiling_growth` the grown ceiling is used for density, for the susceptible pool and for the recorded ceiling.

**First sensitivity** (modest regime, 1 billion ceiling, 96 draws, one spending level for all paths; trends from year 25 to 60, burn over tail from year 40, medians over paths that end above 25% of the ceiling):

| Attention spending per user per year | Burn / tail issuance | Net supply | Price trend (median) |
| --- | --- | --- | --- |
| $0 | 0.30 | +1.09%/yr | −0.18%/yr |
| $1 | 0.42 | +1.00%/yr | −0.13%/yr |
| $5 | 0.62 | +0.89%/yr | +0.16%/yr |
| $20 | 1.06 | +0.52%/yr | +0.76%/yr |
| $5 at launch, growing 2%/yr | 1.04 | +0.65%/yr | +0.72%/yr |
| $20 at launch, growing 2%/yr | 1.62 | −0.26%/yr | +2.37%/yr |

**What was published first, and the objection.** The page first assumed spending at the baseline's break-even with the tail at year 40 ($18.65 per user per year, rounded to $19: 639 billion XPI of tail a year at 2.12¢ over 726 million users), growing 2% a year. Under it the price still fell for a decade after the tipping point (first table row below). Two things add up: the bootstrap is still paying out (11-year half-life; at the median tipping point it issues 1.3 trillion XPI a year against the tail's 1.4 trillion), and the surge unwinds under a fixed ceiling.

**The published assumptions** (`lotus_monetary_rapture.py`; recorded under `assumptions` in `rapture.json` and `rapture-paths.json`):

- **A, reachable population.** The user ceiling grows 1% a year from 1 billion at launch (`CEILING_GROWTH`; 1.82 billion at year 60).
- **B, attention spending level.** At each path's tipping point, spending per user is at break-even with the tail: the dollar value of a year of tail issuance over the users, read at that path's tipping time in the run with the same ceiling growth and no burn. The median over the 131 paths that tip there is **$120** per user per year (middle half $34 to $318; early group $274, typical $152, late $44). Paths that do not tip take the median figure and the median tipping year. This is break-even against the tail only: the bootstrap payout is not part of it.
- **Attention spending growth.** 2% a year in real terms from launch (`AD_GROWTH`), so the median path starts at $85 per user per year.

In the published run that spending is a median of $127 per user per year at the tipping point ($64 billion a year in total, 3.7% of market value a year, 0.63 of the tail and 0.33 of all issuance), $126 at year 20 ($95 billion, 6.0%, 0.93 of all issuance), $188 at year 40 ($191 billion, 9.0%, 1.37) and $281 at year 60 ($371 billion, 9.6%, 1.10). **This is a large assumption**: by year 40 about 9% of the market value of all XPI is burned for attention each year.

**Results.** Published path set (modest and fast, the 134 paths that tip in the baseline; same draws, seeds and early, typical and late groups in every row). Trends are medians of per-path log slopes, measured from each path's own tipping year over the paths observed for all 23 years (119 to 122 of them).

| Case | Price, years 3–13 after tipping | Price, years 13–23 | Net supply, 3–13 | Net supply, 13–23 | Burn / all issuance, 3–13 | Price, years 25–60 | Surge peak | Price at 20 / 40 / 60 years |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| No burn, fixed ceiling (baseline) | −4.26%/yr | −1.09%/yr | +3.19%/yr | +1.62%/yr | 0.06 | −0.30%/yr | 10.4¢ | 2.23¢ / 2.12¢ / 2.23¢ |
| Published first ($19 at year 40) | −3.59%/yr | +0.17%/yr | +2.39%/yr | +1.02%/yr | 0.25 | +1.15%/yr | 12.0¢ | 2.60¢ / 2.72¢ / 3.34¢ |
| + A | −2.20%/yr | +1.35%/yr | +2.37%/yr | +1.02%/yr | 0.24 | +2.15%/yr | 13.7¢ | 3.12¢ / 4.19¢ / 6.26¢ |
| + B (fixed ceiling; median $122) | −0.39%/yr | +3.09%/yr | −0.12%/yr | −2.48%/yr | 1.02 | +4.32%/yr | 20.2¢ | 6.19¢ / 10.8¢ / 27.4¢ |
| A, no burn (the dashed lines on the page) | −3.38%/yr | −0.89%/yr | +3.21%/yr | +1.62%/yr | 0.06 | +0.73%/yr | 12.6¢ | 2.54¢ / 3.21¢ / 4.10¢ |
| **+ A + B (published)** | **+0.94%/yr** | **+3.74%/yr** | −0.28%/yr | −2.30%/yr | 1.05 | +5.36%/yr | 23.7¢ | 7.17¢ / 17.2¢ / 51.8¢ |
| Sensitivity: A, and break-even against tail and bootstrap (median $205) | +3.12%/yr | +4.98%/yr | −1.69%/yr | −3.28%/yr | 1.16 | +5.59%/yr | 37.2¢ | 10.6¢ / 36.3¢ / 97.2¢ |

A check on the fast regime alone (78 paths, the first published burn) reproduces: −4.50%/yr then +1.06%/yr for price, +2.67%/yr then +1.15%/yr for supply.

**What remains of the decline under A + B.** The median path no longer falls after the tipping point, but the surge still overshoots and many paths still fall:

- 44% of the paths fall across years 3 to 13 (75% in the baseline); the 10th to 90th percentile of that trend is −5.5 to +9.4%/yr.
- Each group's median price, aligned at the tipping point, is below its surge peak thirteen years after tipping: early 26.3¢ to 19.3¢ (−27%), typical 19.5¢ to 11.2¢ (−43%), late 8.5¢ to 4.6¢ (−46%); all tipping paths together 11.9¢ to 10.0¢ (−16%). In the baseline the same figures are −66%, −62%, −41% and −46%.
- Tipping years of the three groups: 2032, 2037, 2063 (baseline 2032, 2038, 2063).

Changes that were run and not applied (each replaces one assumption of A + B; the last column is the all-paths figure above):

| Change | Median spend at tipping | Price, years 3–13 | Paths falling | Typical group from surge peak | All paths from surge peak |
| --- | --- | --- | --- | --- | --- |
| A + B as published | $120 | +0.94%/yr | 44% | −43% | −16% |
| Ceiling growth 2% a year | $121 | +2.05%/yr | 37% | −30% | +9% |
| Attention growth 4% a year | $120 | +1.62%/yr | 35% | −40% | −9% |
| Spending × 1.5 | $180 | +1.80%/yr | 36% | −31% | −10% |
| Spending × 2 | $240 | +3.10%/yr | 26% | −34% | −4% |
| Break-even against tail and bootstrap | $205 | +3.12%/yr | 27% | −33% | 0% |
| Bootstrap half-life 5.5 years (`k_boot = 21`) | $105 | +0.38%/yr | 44% | −49% | −28% |

No row removes the typical group's fall from its surge peak (−30% at best): that fall is the surge itself unwinding, not dilution.

**Limits.**

- Spending per user is an assumption, not a measurement. It is large (see above), differs by path by construction, and is applied from launch at the same growth rate, which also lifts prices before the tipping point (0.013¢ at the first million users against 0.0045¢ in the baseline). No figure for advertising spending per internet user is in this repository, so none is compared.
- Break-even is read from the no-burn run, at the tipping time and price of that run. In the run that burns, the price at tipping is higher, so the burn at the tipping point itself is 0.63 of the tail; it passes all issuance only later, as users keep arriving.
- The balancing is slow against the swings: it steers the trend and does not remove the surge, the fall after it, or the spread between paths.
- Fee burn in the model is only at the minimum fee: congestion and priority fees, which also burn, are not modelled.
- The burn does not feed back into adoption or usage except through price, and the reachable population grows at a fixed rate whatever happens.
- The page's calendar curves keep the nine-month mean of the existing charts; the chart of price after the tipping point is drawn from the monthly medians as simulated.

**Which run the files hold now.** Since #208 (6 December 2026) `lotus_monetary_rapture.py` writes the baseline (no attention burn, fixed ceiling), and the site's static charts showed it until section 4e replaced them. That change did not regenerate `rapture.json` and `rapture-paths.json`, which kept the A + B run until 31 December 2026. Both now match the script. The A + B code is in commit `0ca59b3756`.

## 4e. The main forecast: from the accounts that exist, with the apps (1 January 2027)

Every other section starts the network with 2,000 to 20,000 active users (the `n0` prior) and lets no app bring anyone in. lotus.net/economic-rapture no longer does. Its forecast starts from the 61 verified accounts counted on 1 January 2027 and counts the people the apps could bring. `lotus_monetary_apps.py` writes it to `apps.json`.

**The account count is the only measurement. Every app number is an assumption.** All of them are in one table at the top of `lotus_monetary_apps.py`, with a reason per row. When an app has real sign-up and retention numbers, replace its row, then run that script and `web/lotus-net/scripts/economic-rapture-data.mjs`.

How the apps enter `simulate()` (all three inputs are off by default, which reproduces earlier output exactly):

- **Apps that find new people** (`app_seed`): LearnGains, xpi.win, Harold, FairClassifieds, the web wallet and browser mining. Each has a start month, a reach at months 3, 12 and 24, and a share who get a first XPI (FairClassifieds: a curve of new people a month). Of those, the path's own gifting rate (2 to 25%) stay.
- **Rapture** (`app_reach`): its users write to people outside the network, so it grows with the network.
- **Apps that keep people** (`app_keep`): PadmaSwap and Lotus Top Up find nobody new. They lower baseline churn a little.
- **Nobody twice.** At any moment the app that brings most counts in full, and every other one loses the overlap: the share of its people who already came through another app (50% low, 30% base, 20% high). Without overlap the base case has 4% more users in month 36; with 60% it has 4% fewer.
- **The price effect is off.** From a few dozen users the modelled price rises hundreds of times over, and rising prices bring in users, so the forecast would rest on the price.

Median of 384 draws, 1 billion ceiling, modest outreach. "Never" means not within 30 years in the median run.

| | No apps | Apps, low | **Apps, base** | Apps, high |
| --- | --- | --- | --- | --- |
| Users, month 12 | 1,283 | 1,535 | **2,617** | 8,848 |
| Users, month 36 | 4,193 | 7,281 | **25,364** | 182,592 |
| Years to 50 thousand (share within 30 years) | 18.2 (60%) | 11.1 (70%) | **4.4 (94%)** | 2.0 (100%) |
| Years to 250 thousand | never (48%) | 23.1 (54%) | **10.8 (78%)** | 3.4 (100%) |
| Years to 1 million | never (42%) | never (47%) | **17.2 (64%)** | 5.4 (100%) |
| Takes off within 60 years | 43% | 47% | **58%** | 100% |

What moves the base case (users in month 36):

| Change | Users | Against the base case |
| --- | --- | --- |
| Without LearnGains | 7,498 | -70% |
| Without Rapture | 24,015 | -5% |
| Without xpi.win (it brings nobody) | 24,361 | -4% |
| xpi.win starts in month 6, 12 or 24 instead of 3 | 25,198, 24,893, 24,482 | -1%, -2%, -3% |
| xpi.win reaches its high case | 41,247 | +63% |
| Without Harold, the wallet, FairClassifieds | 24,740, 25,052, 25,062 | -1% to -2% |
| Without Lotus Top Up, PadmaSwap | 25,257, 25,284 | less than -1% |

So the base case is, for now, a forecast about LearnGains reaching its business plan. Rapture matters later: without it the median run needs 21.8 years to reach 1 million users instead of 17.2. xpi.win had not properly launched on 1 January 2027, so nothing about its use so far went into its row.

**Gifting.** The same runs with everybody on Lotus giving a fixed number of people a year their first XPI. lotus.net/gameplan shows this table.

| People a year, each | Takes off within 60 years | Median takeoff |
| --- | --- | --- |
| 0 | 0% | never |
| 4 | 64% | 2069 |
| 12 | 95% | 2041 |
| 24 | 100% | 2035 |
| 48 | 100% | 2034 |

The pace is an assumption about everybody, not one person. The size of a gift is not in the model.

**One model on the page.** The interactive part of the page used to run a separate model that took off in every run. It now runs a port of this one (`web/lotus-net/app/sim/raptureForecast.ts`); a test holds its takeoff shares within 8 points of the table above, in all three outreach settings. All charts include the runs that never take off.

## 5. Pre-rapture window

![Fan charts](../monetary-sim/fan-regimes.svg)

Ceiling 1 billion users, 96 paths a regime; 10th / 50th / 90th percentile over the paths that take off. "Ignition" is the first month from which users grow for two straight years (1.07 years is the earliest the test can read, meaning from launch). "Rapture" is the peak of `dN/dt`.

| | Slow | Modest | Fast |
| --- | --- | --- | --- |
| Paths that take off | 17% | 35% | 79% |
| Ignition, users (years) | 1.1 / 2.1 / 3.7 | 1.1 / 1.5 / 3.1 | 1.1 / 1.1 / 1.3 |
| `d ln P/dt` sustainably positive (years) | 1.1 / 3.2 / 4.5 | 1.1 / 1.9 / 3.2 | 1.1 / 1.1 / 2.1 |
| Rapture, peak `dN/dt` (years) | 12.5 / 28.5 / 39.1 | 8.0 / 14.6 / 28.7 | 5.6 / 11.2 / 29.5 |
| Pre-rapture window (years) | 11.0 / 26.4 / 37.5 | 6.7 / 12.7 / 27.4 | 4.4 / 10.1 / 28.5 |
| Users at ignition | 1,500 / 4,600 / 14,000 | 2,400 / 6,800 / 16,000 | 6,100 / 25,000 / 83,000 |
| `T_n` first exceeds `B_n` (years) | 11.4 / 28.2 / 37.6 | 6.8 / 19.4 / 35.8 | 4.0 / 7.3 / 22.8 |

Leading observables, read two years before the peak:

| Observable | What it shows near the inflection | Median two years out |
| --- | --- | --- |
| Active users | In the tens of millions and compounding | 89M fast, 127M modest |
| `T_n / B_n` | **The clearest signal.** It crosses 1 years before the peak and is in the hundreds by then, because work, and so the tail, runs ahead of users | 176 fast, 553 modest |
| Trailing 12-month `d ln P/dt` | Positive but noisy; alone it is a weak signal | +0.49 fast, +0.19 modest |
| Fee burn over issuance | Stays under 5%; it does not signal the inflection | 0.7% fast, 0.9% modest |

The window is long. Price turns up within one to three years, but the peak of adoption is a decade away in the median modest and fast path. The on-chain sign that the network has left the bootstrap era is `T_n` overtaking `B_n`.

## 6. Scale and the 64-bit limits

Scaling `(B_0, T_g)` by `λ` multiplies every XPI amount by `λ` and divides every price by `λ`. Running the simulation at `λ = 1` and `λ = 10` changes the dimensionless outputs by less than 0.01%, so the paths below serve every scale.

**Cumulative minted supply** (median, before burns, fast adoption, no explicit burns). "Baseline" takes hardware as mature after its bounded gains. "Leap" forces a further efficiency jump on top.

| Users | Hardware | 100 years, XPI | % of 2^62 | % of 2^64 | 500 years, XPI | % of 2^62 | % of 2^64 | Crosses 2^62 | Crosses 2^64 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 100M | baseline | 61T | 1,327% | 332% | 159T | 3,444% | 861% | year 23 | year 41 |
| 100M | 100× leap | 569T | 12,349% | 3,087% | 1,476T | 32,009% | 8,002% | year 14 | year 17 |
| 100M | 1,000× leap | 1,806T | 39,157% | 9,789% | 4,752T | 103,051% | 25,763% | year 13 | year 15 |
| 1B | baseline | 167T | 3,619% | 905% | 1,058T | 22,932% | 5,733% | year 16 | year 24 |
| 1B | 100× leap | 1,581T | 34,276% | 8,569% | 8,683T | 188,282% | 47,070% | year 13 | year 17 |
| 1B | 1,000× leap | 5,038T | 109,246% | 27,312% | 26,032T | 564,470% | 141,118% | year 13 | year 15 |
| 8B | baseline | 394T | 8,550% | 2,137% | 3,016T | 65,397% | 16,349% | year 16 | year 20 |
| 8B | 100× leap | 3,936T | 85,339% | 21,335% | 29,674T | 643,459% | 160,865% | year 12 | year 16 |
| 8B | 1,000× leap | 12,432T | 269,565% | 67,391% | 79,568T | 1,725,349% | 431,337% | year 11 | year 15 |

A residual 2%/yr fall in hash cost on top of the 1,000× leap multiplies the 100-year figures by about 1.7 and the 500-year figures by about 20 to 40. In paths that never ignite, supply stays near `R_0`, 3.4% of 2^62.

**Scale options.** Baseline hardware; the last column is the worst case in the table above.

| `λ` | `B_0` (XPI) | `T_g` (XPI) | `R_0` % of 2^62 | 100M: crosses 2^62 / 2^64 | 1B | 8B | 8B, 1,000× leap | Price at year 100: 100M / 1B / 8B |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0.01 | 1,500 | 3.78 | 0.03% | never / never (34% at 500 y) | year 130 / never | year 111 / year 264 | year 26 / year 33 | 0.15 / 0.40 / 1.07 USD |
| 0.1 | 15,000 | 37.8 | 0.34% | year 69 / never | year 42 / year 103 | year 27 / year 56 | year 16 / year 20 | 0.015 / 0.040 / 0.107 USD |
| **1** | **150,000** | **378** | **3.41%** | **year 23 / year 41** | **year 16 / year 24** | **year 16 / year 20** | **year 11 / year 15** | **0.0015 / 0.0040 / 0.0107 USD** |
| 10 | 1,500,000 | 3,780 | 34.1% | year 11 / year 15 | year 10 / year 14 | year 11 / year 14 | year 9 / year 10 | 0.00015 / 0.00040 / 0.0011 USD |
| 26.67 | 4,000,000 | 10,080 | 91.0% | year 9 / year 12 | year 9 / year 11 | year 10 / year 12 | year 9 / year 10 | 0.00006 / 0.00015 / 0.0004 USD |

`B_0 = 4,000,000` XPI is the largest round value whose reserve fits 2^62 (`B_0 ≤ 2^42` atoms). It leaves 9% of the range for everything the tail will ever pay.

**Unit of account.** At the current scale the mature price is 0.1 to 1 cent per XPI, already at the bottom of the 0.1-to-10-cent range that keeps everyday prices free of small decimals; `λ = 0.1` puts it at 1.5 to 11 cents. One atom is 10^-9 to 10^-8 dollars at `λ = 1` and 10^-6 dollars at `λ = 0.01` with 8 billion users, so it stays far below a cent at every scale considered. A fixed bound also applies: a 100-trillion-dollar market cap spread over 2^62 atoms makes one XPI worth at least 21.7 dollars, so cents-per-XPI at world scale and a supply inside 2^62 cannot both hold.

**Intermediate arithmetic** (`arithmetic_audit`, exact integers).

| Quantity | Width needed | Limit | Verdict |
| --- | --- | --- | --- |
| `R_0` | 3.41% of 2^62 | `u64`, `MAX_MONEY` | fits |
| `r_boot >> k_boot`, `R - B` | never above `R_0` | `u64` | fits; no overflow possible |
| Tail numerator `T_g² · W` at `W = 2^256 − 1` | 313 bits (320 at `λ = 10`) | `u384` | fits for any `T_g ≤ 2^62` |
| Tail `isqrt(T_g² W / W_g)` | reaches 2^62 at 1.49 × 10^20 `W_g`, 2^64 at 2.38 × 10^21 `W_g` | `u64` field | largest work in any stress path: 3.83 × 10^19 `W_g` |
| Largest tail in any path, 500 years | 2.35 × 10^15 atoms baseline (0.05% of 2^62); 2.33 × 10^18 atoms with 1,000× leap + 2%/yr (51% of 2^62, 13% of 2^64) | `u64`, `MAX_MONEY` | fits at `λ = 1`; **overflows `u64` at `λ ≥ 8`** in that path |
| `L_tx` radicand `X² · S · W_g / W` | 307 bits at `X = 2^96`, `S = 2^64` | `u384` | fits |
| Byte-fee radicand, 1 MB transaction | 155 bits | `u384` | fits |
| `Q` subsidy branch at `C = 2^64` | 192 bits | `u384` | fits |
| Coinbase entitlement `S + G/2 + bounty` | 95 bits | `u128` | fits |
| Supply totals in the node (`kernel/coinstats.h`, `index/coinstatsindex.h`: `total_amount`, `total_subsidy`, unspendable totals) | above 2^63 atoms in year 20–41 of an ignited chain | `Amount` is `int64` | **overflows; signed overflow is undefined behaviour in C++** |

The pinned `lotusd` tree also still has `MAX_MONEY = 21000000 * COIN` in `consensus/amount.h`.

**Proposed closing text for the open item** (for the owner to accept or change): *`MonetaryState` keeps `tail_subsidy:u64`. A block whose tail or subsidy does not fit `u64`, or whose subsidy exceeds `MAX_MONEY`, is invalid. For the approved constants that takes per-block work above 1.49 × 10^20 `W_g`; the most extreme simulated path (8 billion users, a 1,000-fold hardware leap and 2%/yr further gains for 500 years) reaches 3.83 × 10^19 `W_g`. This is a limit on one block's work, not on supply. Total supply is unbounded, is not consensus state, and passes 2^63 atoms within decades of adoption; every implementation computes supply totals in 128-bit or wider integers.* This is the placeholder the reference model already implements, stated as a rule. It is a cap at an unreachable work level, which P06 flags as "a supply cap by another name"; the alternative is to widen the field to `u128` and split an entitlement above `MAX_MONEY` over several coinbase outputs.

## 7. Trade-offs and failure modes

The table below weighs the current constants, as the first version of this note did. The revised recommendation trades them differently: it gives up the approved 100 billion XPI at year 4 and the eight-fold headroom of the tail field, and buys a longer-paid handoff, about a tenth of the later dilution and whole-XPI everyday prices.

| Choice | Buys | Costs |
| --- | --- | --- |
| `k_boot = 20` (not 21) | 100 billion XPI at year 4, as the owner asked | Nothing measurable: 21 is +0.3 (0.3) points |
| Current tail (not 0.1×) | 8 points of handoff; proof-of-work security between bootstrap and tail | Supply about 10 times larger in ignited worlds than with a tenth of the tail |
| `λ = 1` (not 10) | 2^62 crossed in year 16–23, not 10–11; the tail field keeps 8 times headroom in the worst path | XPI issued is a tenth of what `λ = 10` would issue |
| `λ = 1` (not 0.1) | Keeps the approved 100 billion XPI at year 4 | Mature price 0.1–1 cent, not 1.5–11 cents; 2^62 crossed decades sooner |

Failure modes that no cell of the sweep removes: about 100% net inflation in the peak year of the ASIC transition; 3–6% a year in the fourth decade; near-zero proof-of-work security in worlds that stall; handoff failing in half of boom-bust worlds.

Open for the owner:

1. Accept or change the pass thresholds (0.1%/yr security ratio, 25% work cliff, 3% spike, 25% of ceiling).
2. Decide whether the inflation path above is acceptable. If not, the tail formula is the lever.
3. Accept the closing text for the `u64` item, or choose the `u128` alternative.
4. Move the node's supply totals to 128-bit and replace the inherited `MAX_MONEY` in `lotusd` (daemon work, not done here).

## Reproducing

From the repository root, with numpy:

```bash
python3 docs/lotus/tools/lotus_monetary_sim.py --selfcheck   # integer rules, exact vs float, reference package
python3 docs/lotus/tools/lotus_monetary_sim.py               # fan-regimes.svg, pre-rapture.json
python3 docs/lotus/tools/lotus_monetary_apps.py              # apps.json (section 4e, about 5 CPU-minutes)
python3 docs/lotus/tools/lotus_monetary_sweep.py 24          # sweep.json, heatmap.svg (about 90 s on 8 cores)
python3 docs/lotus/tools/lotus_monetary_scale.py             # scale.json (about 90 s)
```

Outputs are in [`../monetary-sim/`](../monetary-sim/). Every random draw comes from a fixed seed. These scripts replace the prototype `lotus_reflexive_sim.py` and `lotus_consensus_sweep.py`, which used one parameter set per regime, a smooth 8%/yr hardware trend, and no selling pressure, shutdown hysteresis or ensemble.

`python3 docs/lotus/tools/lotus_monetary_rapture.py` writes the tipping-point timing and the published paths under each case of section 4d (a few minutes on 8 cores); `lotus_monetary_rapture_infographic.py` then rebuilds the infographic pages. The site's data comes from `lotus_monetary_apps.py`: run `node scripts/economic-rapture-data.mjs` in `web/lotus-net` after it.

The revision adds two runs: `python3 docs/lotus/tools/lotus_monetary_sweep.py 24 --fine` (writes `sweep-fine.json` and `heatmap-fine.svg`, about two minutes) and `python3 docs/lotus/tools/lotus_monetary_scale.py 22 1000000 700` (stress of one constant set: `k_boot`, `B_0` and `T_g` in XPI).

## References

1. Auer, Cornelli, Doerr, Frost, Gambacorta, *Crypto trading and Bitcoin prices: evidence from a new database of retail adoption*, BIS Working Paper 1049, 2022. <https://www.bis.org/publ/work1049.htm>
2. *Crypto shocks and retail losses*, BIS Bulletin 69, 2023. <https://www.bis.org/publ/bisbull69.htm>
3. Liu, Tsyvinski, *Risks and Returns of Cryptocurrency*, Review of Financial Studies 34(6), 2021. <https://www.nber.org/papers/w24877>
4. Wheatley, Sornette, Huber, Reppen, Gantner, *Are Bitcoin bubbles predictable?*, Royal Society Open Science, 2019. <https://arxiv.org/abs/1803.05663>
5. Odean, *Are Investors Reluctant to Realize Their Losses?*, Journal of Finance, 1998.
6. Tversky, Kahneman, *Advances in Prospect Theory*, Journal of Risk and Uncertainty, 1992.
7. Cagan, *The Monetary Dynamics of Hyperinflation*, 1956.
8. Alvarez, Argente, Van Patten, *Are cryptocurrencies currencies? Bitcoin as legal tender in El Salvador*, Science, 2023.
9. Tóth et al., *Anomalous price impact and the critical nature of liquidity in financial markets*, Physical Review X, 2011.
10. Public miner sales, 2022–2025: <https://cointelegraph.com/news/100-public-bitcoin-miners-sold-almost-everything-they-mined-in-2022>, <https://cointelegraph.com/news/publicly-mining-firms-sold-40-btc-march-2025>
11. **[Chancellor 2026]** Shammah Chancellor, *Adaptive PoW Monetary Policy Without Oracles*, Lotus Network Technical Paper, 2026.
