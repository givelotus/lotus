# Review: Lotus V2 work-indexed fee floor

Status: **independent adversarial review** (2026-11-18) of [lotus-v2-work-indexed-fee-floor.md](lotus-v2-work-indexed-fee-floor.md), called "the note" below. Research only. Nothing normative changes. I re-derived the formulas, re-ran the note's scripts on its data, and wrote three check scripts of my own (see [Reproduce](#reproduce)).

## Verdict

**Sound with fixes. Do not adopt it as written.**

- **The linear index holds up.** Indexing the transactions' linear burn by `I_n = S_n·W_g/(T_g·W_(n-1))`:
  - is deterministic;
  - fits comfortably in integers;
  - keeps coinbase-only blocks affordable, provided `C_own` and `K` stay unindexed.

  The counterexamples against indexing `C_own`, `K` and coinbase dust are correct.
- **The concentration term is not sound as specified.** That is `Q = S_n·C²>>68`. Three problems:
  - It moves G2's drift into G1. Under the note's own ASIC scenario, honest blocks at the design load must burn about 93 times the byte fee.
  - It removes the quadratic guard that the approved G3 bound relied on. That opens a cheap channel through the coinbase.
  - A one-line change, given in F1, fixes both and needs no new constant.
- **The evidence and the headline claims overstate what the rule does.**
  - The 16× figure from Bitcoin belongs to the wrong series.
  - Stage 1 leaves the fee that payments actually pay fixed in atoms.
  - The claim that the floor is "constant in AVU" leaves out fee-funded hash.

## Findings at a glance

| # | Severity | Finding |
| --- | --- | --- |
| F1 | **High** | `S_n·(C/E_min)²` makes every honest block at the design load burn one whole subsidy, so G1 drifts with `S`. In the note's own 200× ASIC scenario, a payment at 100k tx/s must fund 1.17 XPI of burn by year 30, 93 times the byte fee's burned half. |
| F2 | **High** | The headline data compares the wrong series. In dollars, R is V2's hashprice `P·S/W`. Bitcoin's analogue is the hashprice column (114×, falling 28% a year since 2016; 1.8 × 10^7× over the full history), not the `P/√H` column (16×). |
| F3 | **High** | Stage 1 does not change what a payment pays. The fixed C14b byte fee binds whenever `I_n ≤ 2.18`, so payment fees stay fixed in atoms in the appreciation case the owner is worried about. |
| F4 | **High** | The AVU identity leaves out miners' fee revenue. In a fee-funded chain, `I_n` reads fee-paid hash as appreciation, which is the error the note charges rule A with. At design-load fees in the tail era, the cu floor ends up 20 times below its AVU target. |
| F5 | Medium | The claim that G3 "carries over unchanged" is false. Bulk placed in the coinbase pays only `K` plus the unindexed linear term. At the `POW_LIMIT` tail, breaking G3 then costs about 1.1 `R_0` rather than about 9 `R_0`. At launch the coinbase is also a data lane 30 to 70 times cheaper than a transaction. |
| F6 | Medium | Launch is understated. "ASERT raises the difficulty within days" assumes about 400 times the genesis hash can arrive. At a 2-cent market price, the day-one floor is 400 times its AVU target: 4.6 cents per payment. |
| F7 | Medium | Gaming in the tail era. For a large sustained campaign, the cost of out-mining the honest hash to lower the index grows only as `C^(2/3)`. A design-load CPU campaign becomes 3.6 times cheaper if the attacker supplies 97% of the hash. This does not buy security. |
| F8 | Medium | The fallback for hardware efficiency (`η`) is a vote, which reintroduces politics, and the note's softening argument fails for ASIC steps. Better options exist: the backstop from F1's fixed term, or a partial exponent. |
| F9 | Low | The integer widths are over-specified. `L_tx < 2^123.3` and `R < 2^126`, so u256 with nested floors is exact and no u384 is needed. Write the 68 shift as a division by `E_min²`. |
| F10 | Low | "Reduces exactly to `√(W_g/W)`" is true only to within `1/T_n`. The bootstrap pays 1 atom per block for its last ~2^20 blocks. `I_n` is issuance per unit of work, not "work per XPI". |
| F11 | Low | Reproducibility: the coinbase-only row in `scale_grid.py` contradicts the note's text. The "19% a year" rests on an undisclosed 2026 efficiency anchor. |
| F12 | Low | Stage 2: "rent = `I_n` atoms per block" rounds to zero once XPI trades above 2 cents. |
| F13 | Low | The split of `C_own` puts per-transaction envelope framing (`2F + 7N`) in the unindexed part. The split must also be defined for both `C_account` and `C_enforce`. |

---

## 1. Formulas and integer maths

**Re-derivation.** Write `X = (C_txs·M) >> 32` with `M = max(E, E_min)`:

- `L_tx = ⌊X·S·W_g/(T_g·W)⌋`, and `X < 2^96`.
- The largest `I_n` occurs at `W = 2^32` (the `POW_LIMIT` placeholder) with `S = B_0 + T(2^32)`. There `I_max = 1.67 × 10^8 ≈ 2^27.3`. A larger `W` lowers `I`, because `S ≤ B_0 + T_g·√(W/W_g)`.
- So **`L_tx < 2^123.3` at every reachable state.** The note's "up to about 2^150" and "can exceed u128" are wrong in the safe direction.
- `Q < 2^(64+128−68) = 2^124` when `S < 2^64`.
- So `R < 2^126` fits u128.

**F9 (Low): no u384 is needed.** `⌊⌊a/b⌋/c⌋ = ⌊a/(bc)⌋` for positive integers. So compute `⌊⌊X·S·W_g / W⌋ / T_g⌋`:

- the numerator is below 2^211, and `W` is below 2^256, so the first division is u256 by u256;
- the second divides by a u32;
- the result is identical to the note's single division.

The note's comparison "in u384, as P06's tail" overstates the cost. P06 divides a u384 by a 51-bit `W_g`, whereas the note's form would need a general u384 ÷ u285 division.

`Q`'s u256 intermediate (at most 192 bits) is correct. Write it as `⌊S·C²/E_min²⌋` rather than `>> 68`. The pricing note's own lever (`S_linear` 33 with `E_min = 2^35`) would otherwise leave a stale literal 68. That literal is the one hidden constant in "no new constant".

**Rounding and determinism: correct.** Every quantity is an integer floor of chain state: `S_n` and `W_(n-1)` from `MonetaryState`, and `T_g` and `W_g` from genesis. The two-step `L_tx` loses less than `I_n` atoms against a one-step form, and because it is defined that way it is exact. The partial floors of `L_own`, `L_tx` and `Q` are deterministic.

**"Reduces exactly to `√(W_g/W)` after the bootstrap" (F10, Low).**

- `T_n = isqrt(⌊T_g²·W/W_g⌋)`, so `I_n` lies within `1/T_n ≤ 1.7 × 10^−6` of `√(W_g/W)`, but below it.
- `B_n = max(1, R_n >> 20)` pays 1 atom a block for about 2^20 blocks (4 years) before the reserve empties.
- The reserve empties about year 107, and `B_n` falls below 1 XPI around year 60.
- The difference is negligible, but "exactly" should read "to within `1/T_n`".
- The note calls `I_n` "work per XPI issued". It is the reverse: issuance per unit of work, which rises when work per XPI falls.

**"68 = 2·log2(E_min) means a k× design block burns ≥ k² subsidies": correct, with a caveat.**

- With 2 cu per byte the design block is 1.7244 × 10^10 cu, which is 1.0037 `E_min`. So "k × design" is at least "k × `E_min`", and the floored burn is at least `⌊S·k²⌋`.
- The guarantee is really "k × `E_min`".
- It has a cost the note does not quantify: at k = 1 it charges an honest full block one full subsidy (F1).

**Edge cases.**

| Case | Result |
| --- | --- |
| `W_(n−1)` at `POW_LIMIT` (2^32) | `I` = 647 in the tail era and 1.67 × 10^8 at bootstrap start. Coinbase-only blocks are fine. A payment then needs 3.7 XPI in the tail era or 960,000 XPI in the bootstrap. The chain stays live for coinbase-only blocks and is effectively closed to transactions until hash returns. That is consistent with the AVU logic, but the note does not say it. |
| `S_n` at its extremes | `S ≥ 583,895` atoms. If `S` exceeds u64 (the open item without `T_max`), `Q` still fits u256 for any `S < 2^128`. |
| Bootstrap to tail | Continuous. No discontinuity. |
| Precheck (`C ≥ 2^64` unpayable) | The note is right that it no longer follows: `Q ≥ S·2^60 ≥ 2^79` is below the crude 2^95 bound on payable burn. The F1 fix brings back `C²>>32`, which restores the precheck, so the new explicit `C_block < 2^64` rule is no longer needed. |

## 2. Liveness

**The coinbase-only proof: correct.** With `C_txs = 0`, `U_required = max(K, L_own + Q)` and `Q < S·2^−46`. At the `POW_LIMIT` tail, `583,895 / 37,700 = 15.5`. Reproduced.

**The counterexamples: correct.**

- With the whole linear term indexed, `W* = 4·C_cb·W_g/T_g = 2.739 × 10^10`.
- At `POW_LIMIT` the floor is 3,723,710 atoms against a 583,895-atom tail.
- Indexed `K` would be 24.4 million atoms (41.8 times the tail).
- Indexed coinbase dust would be 35.3 million atoms.
- I reproduced all of these, including the fact that the threshold does not depend on `S`.

**F5 (Medium): the EMA-attack half of G3 does not "carry over unchanged".**

- The pricing note's `D*` bounds `Σ C_k²` with `C_k² ≤ 2^S_quad·(P_k + 1)`, which holds because every block burns at least `C²>>32`.
- Under R the quadratic term is `S·C²>>68`. That is an effective `S_quad` of `68 − log2 S`, which is 48.8 at the `POW_LIMIT` tail. The inequality fails there.
- Two routes remain for an attacker:

| Route | Burn per cu | Cheapest G3 break at the `POW_LIMIT` tail (my search, constant C for k blocks) |
| --- | --- | --- |
| Approved rule, ordinary transactions | `M/2^32 + C/2^32` | **8.98 `R_0`** (k = 2,048; the pricing note's fuller search found 13.7) |
| R, ordinary transactions | `4·I·M/E_min`, with `I = 647` | 29.2 `R_0`, in one block. **Stronger.** Tail-era invariant: `D* ≈ 4·2^42·T_g/C_cb`. |
| **R, bulk in the coinbase** | `K` is 100 atoms per byte, and the fees that fund it burn their half. Linear is unindexed. `Q` is negligible. | **1.12 `R_0`**, one block |
| R with the F1 fix (`C²>>32` kept as a floor) | as approved | 8.98 `R_0` |

- The coinbase route is a single, physically absurd block (about 1.8 × 10^15 cu). It is consensus-valid, because V2 has no size cap. Its cost is in reach of supply from about year 5.
- The chain recovers: a transaction paying a few XPI funds the next block. So this is a broken proof claim rather than a halt.

The same channel matters economically whenever `I ≫ 1`:

- At launch, transaction bytes cost `4·398 + 25` atoms per cu.
- Coinbase bytes cost about 54. An output created in the coinbase is about 70 times cheaper than one created in a transaction.
- A miner can sell coinbase space out of band.

**Fix.**

- Keep the fixed quadratic as a floor, `max(C_block²>>32, ·)`. That alone restores every approved bound.
- Count as `C_own` only what the coinbase-only proof needs: the coinbase-only envelope plus the coinbase. Move the per-transaction framing (`2F + 7N`, F13) into `C_txs`.
- Optionally price coinbase bytes beyond the structural minimum (the D11 outputs) at the indexed rate.

**Other liveness cases checked.**

- Coinbase dust after `K`: 546,195 atoms covers the 3 D11 outputs at 54,600 each.
- No mandatory-inclusion rule exists (C22a's template builders already recheck the aggregate floor). So a rise in `I` between broadcast and mining makes transactions unprofitable to mine, not blocks invalid.
- No case found where a coinbase-only block fails at `E = E_min`.

## 3. Gaming

The note's figures are confirmed:

- halving the floor in the tail era costs `T` per block of sustained extra hash;
- in year 1 it costs about 182,000 XPI per block (all-hash case);
- withholding raises the floor by at most `1/(1−s)` (bootstrap) or `1/√(1−s)` (tail);
- forward-dated timestamps under a 2-hour future-time limit give 2.9%;
- selfish mining moves the floor by about ε;
- a lucky block and burns move it not at all.

**F7 (Medium): what the note misses.**

1. **Over-mining is sub-linear in the size of a campaign.** A spammer running `C` cu a block for a long time chooses a hash multiple `x` to minimise `4C/x + m·T_0·(x² − x) + x·T_0·(C/E_min)²`.
   - The optimum gives a cost growing as `C^(2/3)`.
   - For a design-load CPU campaign at `W_g` and 2 cents:
     - `x ≈ 5.7`, meaning the attacker supplies 32 times `W_g`, or 97% of all hash;
     - cost about 19,300 XPI a block against 69,400, so 3.6 times cheaper.
   - At 0.1 `E_min` it is 2 times cheaper.
   - The note says this "substitutes mining spend for burn, and buys real security". It does not. It hands the spammer majority hash.
   - In the bootstrap the gain is negligible (`x ≈ 1.06`), because `S` does not respond to `W`.
2. **Stale timestamps from a majority.** A majority holding timestamps at `MTP + 1` makes ASERT raise `W` without any extra hash. The cost is slower blocks, not extra work, which contradicts the note's "must then be mined". It needs a majority, and blocks four times slower also cut throughput, so the practical gain is small. The note's table should still say it.
3. **Day one.** Hash arrives because the bootstrap pays 400 times its cost, not because anyone is gaming. So the launch spike in `I` falls as fast as hardware arrives, whatever anyone intends.

The F1 fix keeps a per-block quadratic that does not fall with `I`. That caps the gain from item 1 for any single block. For sustained campaigns, F8's partial exponent halves the leverage.

## 4. Data and history

**Reproduced exactly** from the note's data (`hist.py`, every row of section 7):

- Bitcoin 2016 to 2026: fixed 341×, `P/√H` 16×, hashprice 114×, with trends of 1.57×, 1.16× and 0.72× a year;
- all event windows;
- the fitted exponents: 0.496 (BTC, all), 0.742 (BTC since 2016), 0.357, 0.878, 0.310, 0.277 and −0.193.

The Kaspa hash-rate series has no step at the May 2025 10-blocks-per-second change (I checked). The data sources (Coin Metrics `PriceUSD`, `HashRate`, `IssTotNtv`; the Kaspa API) are sound. The smoothing matches ASERT's.

**F2 (High): the wrong series carries the conclusion.**

- In dollars, R's floor is `4·P·S·W_g/(T_g·W)`: a constant times V2's subsidy hashprice. That is an identity, true in or out of equilibrium.
- Through the bootstrap, the first several decades, `S ≈ B_n` is fixed by height, exactly as Bitcoin's subsidy is. So **Bitcoin's hashprice column is the direct analogue of R**:

| Series | Fixed atoms | Hashprice (≈ R) | `P/√H` |
| --- | --- | --- | --- |
| BTC 2016–2026 | 341× | 114×, falling 28% a year | 16× |
| BTC full history | 2.5 × 10^6× | 1.8 × 10^7× | 91× |

- In the tail era the long-run equilibrium also gives a floor proportional to `k_e`, the cost per hash. Bitcoin's hashprice measures that too.
- The `P/√H` column applies only to the short-run tail era with hash taken as given.
- Its stability on Bitcoin comes from Bitcoin's own fitted exponent, which is 0.5 to 0.74 for Bitcoin's subsidy schedule and is not structural.
- Across chains the exponent is 0.28 to 0.88, and −0.19 on Zcash. Zcash and Litecoin are no better than fixed under `P/√H`.
- "Hash rate does follow value, roughly as its square root" inverts the fit: `P ∝ H^0.5` means hash grows as the square of price.
- Section 7's point 2 already identifies hashprice as `I_n` in dollars. Point 1 and the decision summary should follow from it.

**Cherry-picking.** The table shows all three columns, and the 2016 start ("mature ASIC") is defensible, so I see no hidden data. But:

- The headline and the bold type favour the column that does not correspond to R.
- From 2019 the numbers are 37×, 11.7× and 15.6×, so the size of the advantage depends on the window.
- Zcash's launch is trimmed (the √ index is 7,990× over all of Zcash and 197× from June 2017). That is a defensible exclusion, but it should be stated.

**F11 (Low).**

- `avu_btc.py` interpolates to an undisclosed anchor of 20 J/TH on 2026-11-18. The sourced endpoints (89 J/TH in July 2018, 28.2 in June 2024) give about 21% a year of efficiency gain, so the floor loses about 18% a year. Held at 28.2, "4.2× off by 2026" becomes about 3.2×.
- `scale_grid.py`'s "coinbase-only floor" row prints 2,292,476 atoms for W-lin, W-mix and R at launch, because it indexes the coinbase. The note says "at most 18,330 in any row". The conclusion is right and the script is wrong.

## 5. Economics

**The 2.29 XPI cu floor per payment at genesis work: acceptable only as a stated disequilibrium (F6, Medium).**

- `5,748 × 397.8 = 2.29 XPI`, which is 92 times the byte fee. Reproduced.
- "0.46 mAVU" assumes XPI's market price equals the launch miners' cost, 0.005 cents.
- At a 2-cent market price the same fee is 4.6 cents, 400 times the AVU target.
- That lasts until about 400 times the launch fleet arrives: about 400,000 GPU-equivalents, around 180 MW.
- ASERT then adjusts within days, but the hardware is the bottleneck. Kaspa's hash grew 753 times over 17 months.
- It is tolerable in dollars (cents), but it should be presented in market terms over a range of launch prices.
- The partial exponent (F8) cuts it to 0.115 XPI.

**1 GB costing 61 subsidies on day one: not the property the owner asked for.**

- Almost all of it (60.6 subsidies) comes from the linear index, so it is simply 4 million payments at 2.29 XPI. `Q` adds 0.11.
- It disappears as soon as hash arrives: 0.30 subsidies in year 1 and 1.7 in year 10, at 2 cents.
- So R makes large blocks expensive while XPI is cheap per hash, not "early relative to what the chain can bear".
- The only option in the note that does what the owner described is the usage-relative knee, which needs one constant. That is a fair trade-off to put to the owner. It is not met by R.

**Efficiency drift (about 19% a year) and the 200× GPU-to-ASIC drop: real, but the exposure is mostly elsewhere (F8, Medium).**

- The figures are plausible. On Alephium's BLAKE3, the AL0 against an RTX 4090 is about 223 times. Against the issuance note's 15 GH/s at 450 W, it is about 120 times.
- V2's PoW is tagged, nested BLAKE3 (P04), so Alephium ASICs are unlikely to be reusable.
- The note's softening argument fails for the step: PoW ASICs speed up the nonce search, not validators' CPUs.
- **The larger effect is the one the note's table hides (F1).** An ASIC step raises the tail-era `S` 200 times in XPI, so `Q` at the design load rises 200 times while the linear share falls 200 times.

| Scenario (note's model, 2 cents) | Year 10 | Year 30 |
| --- | --- | --- |
| Burn per payment at 100k tx/s, rule R | 38,173 atoms | **1,172,170 atoms** (93 times the byte fee's 12,550) |
| The same with the F1 fix | 5,775 | 5,770 |

The note's section 8 table reports only the linear cu share (0.0004 and 0 mAVU).

**Crash behaviour: as the note says, and acceptable.**

- In the bootstrap, `W` lags price, so the real floor falls more than a fixed floor would. Reproduced for BTC 2018: 0.045× against 0.165×.
- That is the reverse of the intuition "price falls, so more atoms". It is harmless for safety, because `L_own`, `K` and the (fixed) quadratic do not move.

**F3 (High): what users actually pay.**

- A payment pays `max(byte fee, cu share)`. The cu share binds only when `I_n > 12,550/5,748 = 2.18`, which in the note's model means XPI below about 0.9 cents.
- So under stage 1, payment fees:
  - **rise** in atoms when XPI is cheap;
  - **never fall** when XPI appreciates. They stay at 25,100 atoms, the $9 at about $360 that the note itself calls "the dangerous direction".
- The 0.46 mAVU row of section 5.3 is the cu share, not the fee paid.
- Section 10's "the vote can stay tightening-only" is therefore true only if stage 2 is adopted. Otherwise, lowering C14b is a loosening hard fork.

**F4 (High): fee-funded hash.**

- Miners are paid `m·(S + fee share)`, so `AVU/XPI = W/(m·(S + F_m)·η)`. The note's `W/(m·S·η)` omits the fee share.
- Worked case: the tail era at 2 cents with design-load byte fees (150,600 XPI a block to the entitlement). The equilibrium is `y² = y + 398`, so `W = 419 W_g` and `I = 0.049`. The cu floor is then 20 times below the AVU target.
- That is the same misreading the note charges rule A with during the bootstrap.
- Putting fees into `I` would create a feedback loop (`R` burns raise `I`, which raises `R`) and a self-dealing channel. So don't put fees into `I`; state the limit instead.
- The F1 fix's fixed quadratic and the EMA keep load priced regardless.

**Does "re-anchor by scalar vote" bring the politics back? Yes.**

- Deciding that an ASIC step has happened, and by how much, needs an off-chain `η` series. That is an oracle run by governance.
- Every re-anchoring raises user fees. That is the contested kind of change the note's own prior art records (Bitcoin relay fees, Dogecoin 2021, XRPL reserves).
- Better, in order:
  1. Rely on the F1 fixed quadratic and the EMA for safety under load. Neither falls with `η`. Then accept that the linear floor falls in AVU at low load, where it protects nothing.
  2. Use a partial exponent (section 6) to halve the log-exposure to both `η` and price.
  3. If a vote is still wanted, make it a once-only measured input (a published efficiency step) with a mechanical rule, not an open-ended multiplier.

## 6. Missed alternatives, and the note's dismissals

**Supply indexing: the dismissal holds.** It is cheapest when coins are few, grows without bound with the tail, and needs a new state field.

**Linear-only: the dismissal holds.** A linear term is additive and cannot price concentration. But the reason the note gives for "expensive early" (1 GB at 61 subsidies) is itself linear, which supports the F1 conclusion that the quadratic term should only guard concentration.

**Simpler rules with the same properties (no new constants):**

1. **The fixed quadratic as a floor, with a subsidy-relative excess above `E_min`.** This is the F1 fix:
   ```text
   Q = max( C_block² >> 32 ,  ⌊S_n · (max(0, C_block − E_min))² / E_min²⌋ )
   ```
   - Design-load burn per payment stays at 5,770 to 11,517 atoms in every scenario, including ASIC year 100.
   - G2 is scale-free above `E_min`: a k× block burns at least `(k−1)²` subsidies.
   - The approved precheck and the EMA and G3 proofs carry over verbatim.
   - It costs one `max`.
2. **A partial exponent: `L_tx = isqrt(X² · S·W_g / (T_g·W))`, which is `X·√I` exactly.** It fits u384 (`X² < 2^192`), and the exponent ½ is a shape choice like the 2.

   Sweep of the dollar floor `P·(S/H)^α` on the note's data:

   | Window | α = 0 (fixed) | α = 0.5 | α = 1 (R) |
   | --- | --- | --- | --- |
   | BTC 2016–2026 | 341× | **13.9×** (trend 1.06×/yr) | 114× |
   | BTC full history | 2.5 × 10^6× | **105×** | 1.8 × 10^7× |
   | XMR | 3,220× | **128×** | 6,800× |
   | ETC | 219× | **101×** | 1,100× |
   | KAS | 129× | **114×** | 8,660× |
   | ZEC | **91×** | 278× | |
   | LTC | **332×** | 829× | |

   - α = 0.5 beats α = 1 in every window, and beats fixed atoms in six of eight.
   - It halves the exposure: the 200× ASIC step becomes 14×, 30 years at 19% become 13.6× rather than 184×, and the launch factor becomes 20 rather than 398.
   - The evidence is empirical, not structural, so treat it as a candidate to evaluate, not a proof.
3. **Decide C14b with the index (F3).**
   - Either index C14b by the same factor, accepting the bounded validity-flip hazard the note describes: siblings differ by about 3%.
   - Or demote C14b to a small safety minimum, so that the block-level indexed floor, which already charges bytes at 2 cu, prices payments. That keeps C22a's per-transaction monotonicity.
4. **The least moving parts.** Keep the approved linear term and adopt only fix 1. That gets the scale-free G2 and every approved proof. It gives up AVU tracking only for CPU-heavy transactions at low load, since payments are bound by the byte fee anyway.

**Stage-2 details (F12, F13, Low).**

- `UTXO_RENT_n = I_n` atoms is 0 whenever `I < 1`. The lifespan must be written as a rational: `MIN + fee_per_output·T_g·W / (S·W_g)`.
- The bounty reduces `BurnedFees` (C16), so the indexed bounty must stay at or below the burned half.

## Suggested owner questions

1. Adopt the F1 form of `Q` in place of `S_n·C²>>68`: yes or no.
2. Index the linear term by `I` (α = 1), by `√I` (α = 0.5), or not at all.
3. Decide C14b together with question 2. Stage 1 alone does not change what payments pay.
4. Drop the scalar-vote fallback in favour of the F1 backstop.

## Reproduce

Scripts (review, mine) are in `/private/tmp/claude-501/-Users-shammah-repos-lotus/61cd8ffd-454d-4c5b-854d-57df1fc8f9b2/scratchpad/review/`:

- `alpha_sweep.py <data> <note-scripts>`: section 6's exponent sweep. It reuses the note's `hist.py` loaders.
- `ema_coinbase_attack.py`: F5. Exact integer EMA, constant-C campaigns with k from 1 to 4,096, rules (a) to (d).
- `design_load_drift.py`: F1 and F4's design-load burn per payment under the note's own equilibrium model, for the constant, 19%-a-year and ASIC scenarios.

The note's own scripts and data were re-run unchanged from `/private/tmp/claude-501/-Users-shammah-repos-lotus/61cd8ffd-454d-4c5b-854d-57df1fc8f9b2/scratchpad/scripts/` (`hist.py`, `avu_btc.py`, `lotus_index.py`, `scale_grid.py`) with the data in `/private/tmp/claude-501/-Users-shammah-repos-lotus/61cd8ffd-454d-4c5b-854d-57df1fc8f9b2/scratchpad/data/`. Run Python with `-I`.

Not checked: the prior-art citations in section 12 (for example, which Monero hard fork reworked the fee), and whether the 15 GH/s GPU estimate holds.

---

## Addendum: re-review of the revised rule (2026-11-18)

I re-checked the revised note against its scripts in `tools/lotus-v2-reference/research/fee_floor/`. I re-ran `scripts/ema_final.py` and `scripts/final_rule.py`, and they reproduce the note's figures. The revised rule is:

- `I = max(I_sub, min(I_rev, 1))`, with an EMA of the fees miners keep;
- `L_tx = ⌊X·√I⌋`;
- `Q = max(C²>>32, S·((C−E_min)₊)²/E_min²)`;
- the byte fee at `100·√I` atoms per byte;
- `K` and coinbase dust unindexed.

### Verdict on the revised rule

**Sound.** F1 to F13 are resolved.

- **Liveness.** The coinbase-only floor is exactly the approved one. The EMA attack is back to 8.98 `R_0` by the coinbase route and 79.9 `R_0` by ordinary transactions.
- **Precheck.** It is restored by `Q`'s fixed branch.
- **Widths.** `R < 2^126`, and the radicand is below 2^308, so u384 holds.
- **Comparison table.** The rows match.

I do not recommend it as it stands. The clamp is a clip, and the fee term it exists to tame buys little.

### 1. The clamp `min(I_rev, 1)`

**It is a clip, and it is tied to the calibration point.** The 1 is the 2-cent equilibrium of the issuance note's estimated GPU fleet, and that estimate is good to about 50%.

- **When it binds.** Only when `I_rev > 1`, that is, when fees push the index above the approved price. In a fee-funded era this makes the rule one-sided: the price can fall below the approved one but never rise above it. The note's own crash row shows this (0.10, "fixed-rule behaviour").
- **What it adds.** It introduces no new number. It does add exactly the kind of saturation the owner rejected for `T_min` and `T_max`.

**It is forced only because of the fee term.** The overshoot is structural:

- `I_rev` reacts to fees within the EMA's 1.4 days, while hash responds over months. With a byte fee that moves with `√I`, the loop gain is up to ½.
- Making the fee EMA slower does not remove the overshoot. It only shrinks it. Matching the hash lag (30 to 365 days) would need w ≈ 15 to 18, which is a new time constant. Reusing `k_boot = 20` (4 years) for this would be numerology, and it would also delay the fee-era correction by years.
- "Hash's own lag" gives no clamp-free form. Consensus sees only the target-based `W`, which already is the lagging quantity. Any revenue-over-work signal overshoots while `W` catches up.

**The clamp-free choice is to drop the fee term.**

- That means `I = I_sub` (subsidy only): no clamp, no new `MonetaryState` field and no self-dealing surface.
- **Its cost.** In a fully fee-funded era the floor sits at 0.49× the AVU target, against 1.00× with fees counted, and `Q` sets the design-load fee there (12,358 atoms).
- **Why that is acceptable.**
  - The shortfall is within the √-index's own historical noise (13.9× range for BTC 2016–2026).
  - It errs in the cheap direction.
  - The fixed branch of `Q` and the EMA still price load.
  - It is a 2× correction that only matters once fees dominate miner revenue, which in V2 is decades out.
  - Bitcoin's ranges barely change with fees counted (13.9× without, 15.2× with).

### 2. Simplicity against benefit

**What the index buys.** Against the approved rule, the final rule:

- matches it at every calibration point;
- differs only off calibration, in three ways:
  - **At launch,** fees and big blocks cost 20×.
  - **Under price swings,** exposure is compressed from about 100× to about 10×.
  - **At an ASIC step,** the AVU value drops 14× (0.14 against 1.99 mAVU).

**What it costs in consensus.**

1. **Per-transaction validity depends on the block's index.** This is the largest cost.
   - A reorg can move the byte fee by up to 1.45%.
   - Wallets need the index to state a minimum fee.
   - The `COINBASE_MATURITY` lag removes the reorg drift, but it is one more rule.
2. A u384 `isqrt` for every transaction's byte fee, not just once per block for the tail.
3. A new state field and a clamp (removed under option (c) below).
4. A coinbase data lane, up to 20× cheaper than transaction bytes while `√I > 1`.
5. A permanent 14× loss at each ASIC step.

**The epoch vote changes the trade-off.** [lotus-v2-upgrade-mechanisms.md](lotus-v2-upgrade-mechanisms.md) puts a stake-voted price shift `A` in the genesis format: factor-2 steps, one epoch's notice, with `A_0 = 9` allowing up to 512× of downward movement. Three consequences:

- **The irreversibility argument mostly lapses.** "Adding an index after launch that can lower prices is a hard fork" stops being decisive, because `A` can lower prices later without a hard fork.
- **The index's real benefit is fewer votes, not possible versus impossible.**
  - On Bitcoin's 2016–2026 path, the fixed rule's 341× range is about 8 factor-2 steps of `A` in a decade, with a 1.57× a year trend that keeps them coming.
  - Under `√I` the range is 13.9× (about 4 steps) and the trend is 1.06× a year, so nearly none.
- **`√I` creates its own vote trigger.** Each ASIC step (14×) would invite about 4 upward steps.

### 3. Remaining errors (all Low)

- **The byte-fee formula and its computation differ.**
  - `⌈v·√I⌉` (the text) is not `ceil_isqrt(⌊v²·I⌋)` (the computation). When `v·√I` lies just above an integer `k`, `⌊v²I⌋ = k²` and the computation returns `k`, not `k + 1`.
  - Both are deterministic, so specify one.
- **The fee EMA's width.**
  - The note bounds `F̄` by "the u64 coinbase entitlement". The reference model holds the entitlement in u128, and `G` can reach 2^94.
  - Without `T_max`, the issuance note's "honest sums < 2^62 for 1,400 years" argument no longer bounds it either.
  - Use u128 or a checked add for `F̄`, and restate the `N_n < 2^116` bound to match.
  - This disappears under option (c).
- **G2 "however large work grows" is true but rarely the binding branch.**
  - At `W_g`, a 2× block's subsidy branch is 378 XPI against the fixed branch's 274,878.
  - The scale-free clause binds only above about 5 × 10^5 `W_g` (the note says this in section 5.2).
  - The decision summary should not present it as the main guard.
- **No data errors found** in the rows I re-ran. The F7 figures (1.32× and 1.34×) reproduce.

### Recommendation

**(c): the clamp-free variant.**

- the linear term at `⌊X·√I_sub⌋` (subsidy-only index, no fee EMA, no clamp, no new field);
- the F1 `Q`;
- the byte fee (and, in stage two, ordinary dust and rent) at `√I_sub`, evaluated at the ancestor `COINBASE_MATURITY` blocks back, so that per-transaction validity is reorg-safe;
- `K`, coinbase dust, `L_own` and `Q`'s fixed branch unindexed;
- `A` kept as the residual channel for ASIC steps.

This equals the final rule everywhere except the fee-dominated era (0.49× against 1.00×). It has no clip and one index.

**If the owner prefers minimal consensus surface over fewer votes, choose (a)** instead: the fixed rule plus the F1 `Q`, with `A` handling price drift. Both (a) and (c) are better than (b), whose fee term needs a clip that the owner's own principle rules out, for a 2× gain decades away.
