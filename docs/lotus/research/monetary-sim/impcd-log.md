# IMPCD convergence log: Lotus monetary simulation

Method: IMPCD v3.0.0. The concept under review is the simulation model in
[`lotus_monetary_sim.py`](../../tools/lotus_monetary_sim.py), held as a ledger of 26 claims. Each round, two revisers
worked independently from the same ledger and code, on different models (Claude Opus and Claude Sonnet), each applying
the anchor, adversary and minimalist perspectives and the seven domain perspectives asked for (monetary economist,
empirical crypto researcher, microstructure trader, PoW miner and hardware engineer, behavioural economist, protocol
security analyst, numerical modeller). The operator (Claude Fable) wrote the ledger, took the consensus step and edited
the code. A change was applied when both revisers made it, or when one backed it with a counterexample produced by
running the code (evidence order).

Limits. Both revisers and the operator are Claude models, so agreement between them can reflect a shared prior. No
outside expert, market data set or live chain contributed. Convergence shows the model is stable under this critique,
not that it is right. The intent and completion criteria were taken from the owner's brief; the pass/fail thresholds
(0.1%/yr security ratio, 25% work cliff, 3% inflation spike, 25% of ceiling for ignition) are the operator's
proposals and still need the owner's acceptance.

| Round | Scope | Reviser A (Opus) | Reviser B (Sonnet) | Consensus step | Also applied on a counterexample |
| --- | --- | --- | --- | --- | --- |
| 0 | — | — | — | Operator's own fixes before review: explicit burns bounded by balances; drawdown measured from a one-year reference price instead of a two-year peak; onboarding boost capped at 1 + elast and gross adoption at 1.5–3 per year; gifting channel only partly price-driven | — |
| 1 | all 24 claims | 6 findings (severity 9, 6, 6, 5, 4, 4) | 7 findings (9, 6, 5, 4, 3, 3, 2) | 4 changes: mature inflation does not depend on `T_g`, `B_0` or scale (new C25); fee throttle deleted; `secure` demoted to a reported metric; one time step and shared random numbers with standard errors | post-ASIC hardware gain bounded (C17); crossing years of 2^62 and 2^64 recorded (C26); bubble threshold corrected (C9) |
| 2 | all, weight on early years, adoption, price, miners | 2 findings (7, 5) | 2 findings (7, 3) | empty: no finding in common | ignition defined on users, price test kept beside it (C22); ignition removed from the ranking of constants (C21); work cliff measured net of price (C21); initial float and price made consistent (C23); security ratio tested to the end of the run (operator) |
| 3 | C21–C23 (narrowed: the revisions disagreed everywhere) | 2 findings (4, 3), neither moving a verdict | none | empty | horizon-censored peaks marked (C22); initial price at its own target (C23); GPU trend bounded at 30 years (operator, from the 500-year run) |
| 4 | C17, C22, C23 (confirmation) | 1 finding (4), no verdict moved | none | empty | initial price includes the first step's sales (two lines) |

Stop rule: **converged**. The consensus step changed no claim in rounds 3 and 4, no finding of severity 8 or more is
open, and every completion criterion has an answer. The one change made after round 4 (two lines of initial-price
arithmetic) has not been reviewed by a further round.

Disputed and not applied: measuring policy inflation before explicit burns (B, round 1, argument); sweeping `k_boot`
only and dropping the tail coefficient (B, round 1). Minority report (severity 8 or more, unresolved): none. The two
severity-9 findings of round 1 were the same finding and became claim C25.

The final ledger is below.

## Intent (author-owned; do not change)
A simulation that tunes the pre-launch monetary constants (k_boot, tail-to-bootstrap ratio rho, absolute
scale lambda) of Lotus against what real people, real markets, real miners and the real chain would do.
It must not prescribe N(t): adoption has to emerge from dN/dt driven by d(ln P)/dt, gifting and payment
utility. It must use the exact integer consensus rules. Uncertain behavioural parameters must stay prior
ranges with several functional forms, never one magic number. It must not change consensus rules; it
judges constants.

## Completion criteria (author-owned)
K1 ignition probability per regime; K2 smoothness of the B->T handoff (no security cliff);
K3 mature net inflation vs a 0.2-1.0%/yr band and damping under shocks; K4 mature security budget;
K5 ignition timeline / pre-rapture window / leading on-chain observables; K6 cumulative supply vs 2^62
and 2^64 over 100 and 500 years; K7 behaves sensibly at plateaus of 10M, 100M, 1B, 8B users.

## Claims (all open)
- **C1.** Time step 1 day in every run (reports and sweeps share dt and seeds), 720 blocks/day scaled by an ASERT lag factor exp(g_W * 2.885 d), clipped to [e^-0.5, e^0.5].
- **C2.** Bootstrap: R -= max(1, R >> k) per block; float path uses R*(1-2^-k)^blocks; selfcheck bounds the gap.
- **C3.** Tail: T = isqrt(T_g^2 W // W_g) on the step's work; first block of a step pays the previous tail.
- **C4.** Burn per block = P05 floor for a block of standard 1,537-cu payments at E = E_min: L_own + 6,148*n*sqrt(I) + C^2>>32 (+ subsidy branch above E_min); wallets pay twice their share so the burned half meets the floor; the other half goes to the coinbase. At maturity this burn is well under 1% of the tail, so no damping of inflation is credited to it.
- **C5.** Payments per block = tx_per_day * util * N / 720, capped at the design load E_min/1537 (11.2M). No fee throttle.
- **C6.** Explicit burns = burn_frac (0-0.5%/yr) of the float.
- **C7.** Coinbase split 50% miner / 50% staker+treasury. Miners sell miner_sell (70-98%) at once, stakers/treasury stake_sell (20-70%); unsold coins sit in treasuries released at 50%/yr (miners, faster when work is shrinking) and 10%/yr (stakers).
- **C8.** Money demand V* = N * h(N) * spec * cagan * sentiment * macro, with h(N) = min(h_cap, h0 (N/1e4)^(gamma-1)), gamma in [1.0,1.7], h0 in [$20,$500], h_cap in [$1k,$15k].
- **C9.** spec = exp(kappa * 3 tanh(r_s/3)), r_s the 7d-vs-97d EMA log-return, annualised; kappa 0.05-0.3 (0.4-1.0 in boom-bust, above the loop's stability threshold of about tau_p + 104 days, i.e. 0.30-0.37 yr, so bubbles arise endogenously).
- **C10.** cagan = exp(-alpha * pi), pi current annualised net issuance / supply clipped to [-1,5], alpha 0.1-1.0 yr.
- **C11.** Sentiment is an OU process, 1-year mean reversion, vol 0.3-0.8 (annualised), seeded.
- **C12.** Price: ln P relaxes with time constant tau_p (5-30 d) toward ln(V*/float) - sigma_d*sqrt(q), q = coins sold per day / (turnover * float), clipped at 25 (square-root impact law).
- **C13.** Adoption inflow = [(seed + N*gifts)*gift_conv*A_gift + N*wom*util*A] * susceptible share, capped at r_cap*N (1.5-3/yr); util = 0.2 + 0.8*(N/ceiling)^0.3.
- **C14.** A = f(r_a): three shapes (tanh, kinked linear, exponential), all capped at 1+elast (elast 1-5) and floored at 0.05; losses weigh loss_aversion (1.5-2.5) x gains; r_a is a 14d-vs-(14+2*lag)d EMA return, lag 30-90 d. A_gift = 1 + gift_price*(A-1).
- **C15.** Churn = [churn0*(1-0.8*dens^0.5) + churn_dd*LA*dd^2*(1-pay_stick*util)] * N, dd = drawdown from a 1-year EMA of price; churned users wait hangover_yr (1-4) before they can return.
- **C16.** Miners: revenue/block = 0.5*(subsidy + fee share)*P. Work rises toward revenue/all-in-cost with tau_up (60-180 d) when below it, falls toward revenue/opex-cost with tau_down (14-60 d) when above it, else holds (shutdown hysteresis).
- **C17.** Cost per hash = launch cost (1.6-13 USD per 1e15) / eff. eff = GPU trend (10-25%/yr until ASICs arrive, and for at most 30 years) x step. FPGA (3-10x) triggers when trailing miner revenue passes $3-20M/yr; a first-generation ASIC (30-300x vs GPU) at $30-300M/yr after a 1-2.5 yr lag, ramping over a year; then a bounded further gain of 30-1000x with a 6-year time constant (SHA-256 history: about 500x from 2013 to 2024), plus a residual decline of 0-5%/yr.
- **C18.** Opex share 30-60% (GPU), 60-85% (ASIC).
- **C19.** Shocks: ASIC (extra 10-100x over 6 months), energy (power price x2 for 2 years), bear (demand x0.4 for 12 months, recovering over 12), landing in year 6-15.
- **C20.** Regimes shift priors: slow (seed 1-5k/yr, gifts 1-3, wom .10-.25), modest, fast (seed 50-500k, gifts 4-10, wom .3-.7), boom-bust (kappa .4-1, elast 3-8, vol .6-1.2). Ceilings 1e7,1e8,1e9,8e9.
- **C21.** Criteria over 40 years. ignite = N_end >= 25% of ceiling and >= 50% of its max. handoff = miner revenue/market cap >= 0.1%/yr in every year from 2 to the end, and work never below 25% of a year earlier (years 3-25) after dividing out the fall in price over those two years, (W_y/W_{y-1}) / min(1, P_y/P_{y-1}, P_{y-1}/P_{y-2}). policy = mean net inflation of the last decade in [0.2%,1.0%] and no year after 15 above 3%. Ignition does not depend on the constants (it follows the sign of gifts*gift_conv - churn0 on 84-92% of paths and does not move with k_boot), so it is reported per regime and never used to rank constants; cells are ranked on handoff and policy among the paths that ignite. Mature security and the smallest absolute miner revenue in USD/yr are reported.
- **C22.** Ignition (t_ign) = first month from which the 12-month log growth of users stays positive 12 more months; its floor of 1.07 years means growth from launch. t_price = the same test on price (d ln P/dt sustainably positive); rapture (t_peak) = peak of 12-month mean dN/dt, NaN when the peak falls in the last half-year of the run (still rising: censored); window = t_peak - t_ign. All are NaN on paths that never reach 10% of the ceiling. Leading observables are read 2 years before the peak.
- **C23.** Initial state: N = n0 (2k-20k), work = launch_w (0.3-5x) * W_g, float = one day of issuance, price = the first step's own target (V*/float with the dilution discount at its cap and the sell-pressure impact).
- **C24.** Sweep axes: k_boot at fixed R_0 (B_0 = R_0 >> k), and tail multiplier m with T_g = m*378 XPI at fixed W_g. Cells share draws and noise (common random numbers); a cell is compared with the current constants by the paired difference across scenarios with its standard error, and is preferred only beyond 2 SE.
- **C25.** Result the model must reproduce, and the reason policy cannot rank rho or lambda once the tail dominates supply: zero-profit miners give T proportional to P/c (c = cost per hash), so tail inflation i = kappa*V/(c*M^2) and supply follows M^2 ~ 2*kappa*Integral(V/c dt). Mature net inflation therefore tends to 1/(2t) + (g_V + g_c)/2 (g_c the rate of decline of hash cost), independent of T_g, B_0 and lambda. The constants only set the market cap at which the tail first exceeds the band (about $50B for the current set at launch-era GPU cost) and the level supply reaches.
- **C26.** Every run records cumulative minted XPI by year; the long-horizon runs report the first year minted supply reaches 2^62 and 2^64 - 1 atoms. Reported, never a pass/fail input to the constant sweep.

