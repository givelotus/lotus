# Lotus V2 work-indexed fee floor

**Superseded for launch (2026-12-11).** The launch rule for a transaction's cost and relay fee is now the one in [resources and parameters](../../decisions/resources-and-parameters.md). The cost schedule this note uses, and the payment costs and fees computed from it, are superseded.

Status: **research for an owner decision** (2026-11-18, revised after [independent review](lotus-v2-work-indexed-fee-floor-review.md) and the owner's fee-revenue addition). This note changes no normative file and no code.

It builds on three notes, referred to below by short names:

- [resource pricing research](lotus-v2-resource-pricing-research.md) ("the pricing note");
- [resource calibration](lotus-v2-resource-calibration.md) ("the calibration note");
- [issuance calibration](lotus-v2-issuance-calibration.md) ("the issuance note").

It takes these owner decisions as given:

- the approved resource prices of 2026-11-18, including 2 cu per wire byte;
- no `T_min` and no `T_max`;
- `k_boot = 20`, `B_0 = 150,000 XPI`, `R_0 = 2^20 · B_0`, `T_g = 378 XPI`, `W_g = 1,800,000,641,450,944`;
- `E_0 = E_min = 2^34`, `S_linear = S_quad = 32`, `w = 10`;
- `MIN_FEE_PER_KB = 1,000` atoms/kB and `DUST_LIMIT = 546` (owner, 2026-11-13; `daemon/audit/launch-plan.md`), with the byte fee written as `MIN_FEE_PER_KB·√I` (option (c), adopted);
- the reference module's 2026-11-18 figures: a 1-in/2-out bare-key payment (`PUSH32(key) CHECKSIG`, not an address type) has `L = 1,447` and `C_tx = 1,454` cu and is 251 wire bytes (the coin is 885/917 bytes, see the reference), and a coinbase-only block is 1,438 cu.

**Correction (1,000 atoms/kB).** The first revision assumed 100,000 atoms/kB, the figure the pricing research had recommended, and this revision recomputes every figure that depended on it. At 1,000 the byte fee is 251·√I atoms for a payment, about 1/46 of its cu share. So **the cu floor sets every payment's fee at every load and every `I`**: 11,645 atoms on a quiet chain and 23,628 at the design load (at `I = 1`). [Section 9.1](#91-at-1000-atomskb-what-breaks-and-what-does-not) gives the G1–G3 results and the verdict on breakage.

**Correction (standard payment, 2026-11-19).** Every payment figure in this note is for the bare-key script above. Wallets pay to the type-1 keyhash address ([addresses](../../addresses.md): `DUP BLAKE3 PUSH32(keyhash) EQUALVERIFY CHECKSIG`, arguments signature and x-only key), whose 1-in/2-out payment is 287 bytes, `L = 1,529` and `C_tx = 1,537` cu. By this note's method (`scripts/final_rule.py` with that payment) it pays 12,309 atoms on a quiet chain and 26,402 at the design load at `I = 1` (about `12,296·√I + 13` and `13,200·√I + 13,202`), and 245,264 at launch; a block twice the design size burns 464,370 XPI at `I = 1`, 3.1 launch subsidies. Twelve million keyhash payments are 1.84 × 10^10 cu, just above `E_min`. The ratios and verdicts below are unchanged: the design-load fee is 2.1× the quiet one. P05 now quotes the keyhash figures.

Real value is measured in the owner's **AVU** (1 AVU = 1 kWh), as Frank defines it in `docs/avu-energy-oracle-specification.md`.

**What changed in this revision.** The review's verdict was "sound with fixes". The rule recommended here replaces the first version's rule:

- The concentration term is the review's F1 form. The first version's `S·C²>>68` made every honest design-load block burn a full subsidy.
- The linear index uses `√I` instead of `I`. That halves the exposure to price, to hardware efficiency and to the launch disequilibrium.
- The byte fee is indexed together with the cu price. Without that, the index never changes what a payment pays.
- The scalar-vote fallback is dropped.
- **Owner addition (F4):** miners spend against subsidy plus the fees they keep, so the index now counts the miners' fee share. A clamp stops a surge in fees from pushing the index above the calibration point ([section 6.1](#61-fees-in-the-index)).

The review's findings F1 to F13 are answered in [section 12](#12-review-findings-and-how-they-were-resolved).

---

## Decision summary

### The rule

One index, built from miner revenue per unit of work:

```text
I_sub = S_n · W_g / (T_g · W_(n-1))                    subsidy per unit of work
I_rev = (S_n + F̄_n) · W_g / (T_g · W_(n-1))            miner revenue per unit of work
I_n   = max( I_sub , min( I_rev , 1 ) )
F̄_(n+1) = F̄_n − (F̄_n >> w) + (F_miner,n >> w)          w = 10, the existing EMA shift
F_miner,n = ⌊G_n / 2⌋ + Bounty_n                         the fee part of C16's coinbase entitlement
```

- `S_n = B_n + T_n` is the block's subsidy entitlement.
- `W_(n-1)` is the parent's per-block work, taken from its target.
- `F̄_n` is a 1,024-block EMA of the fees miners keep, exactly as C16 computes them. Burned fees, the token burn and the underclaim `U` are excluded.
- `I = 1` whenever a unit of miner revenue buys as much hashing as the genesis calibration assumed. That is the issuance note's 2-cent point, at every bootstrap stage and in a fee-funded era.
- **At 1,000 atoms/kB the byte fee is `√I` atoms per byte.** It never binds for any transaction, because every wire byte also costs 2 cu, which is at least 8·√I atoms of burn. It remains a per-transaction validity minimum.
- **The clamp.** Fees can lift the index up to the calibration point, but never beyond it; above 1, only the subsidy signal counts. That keeps a surge in fees from raising the floor before hash has caught up (section 6.1).

The burn floor:

```text
M      = max(E_n, E_min)
L_own  = (C_own · M) >> S_linear                                     not indexed
L_tx   = isqrt( floor( floor(X² · N_n / W_(n-1)) / T_g ) )          = floor(X · √I_n),  X = (C_txs · M) >> S_linear
N_n    = max( S_n · W_g , min( (S_n + F̄_n) · W_g , T_g · W_(n-1) ) )   so I_n = N_n / (T_g · W_(n-1))
Q      = max( C_block² >> S_quad ,  floor( S_n · ((C_block − E_min)₊)² / E_min² ) )
R      = L_own + L_tx + Q
```

- `C_own` is the envelope evaluated for the coinbase alone, plus the coinbase's cost.
- `C_txs = C_block − C_own`. It includes the per-transaction framing.

The per-transaction byte floor (C14b) uses the same index:

```text
ByteFee_n(b) = ⌈ ceil(b · MIN_FEE_PER_KB / 1000) · √I_n ⌉
```

This is computed as a ceiling integer square root. `K` (the coinbase byte charge) and the dust limit on coinbase outputs are not indexed.

**Constants.**

- **No new numeric constant.** The rule uses `T_g`, `W_g`, `E_min`, `S_linear`, `S_quad`, `w` and the calibration value 1.
- **One new state field:** `ema_miner_fees:u64` in `MonetaryState`, so the core record grows from 56 to 64 bytes. Consensus already computes `F_miner,n` for every block, but it keeps no history of it.
- **One shape choice, flagged:** the exponent ½ on `I`. It is not derived. It is a judgement, like the 2 in the quadratic. The alternative is exponent 0, no index at all. [Section 6](#6-the-linear-index-i-against-no-index) compares the two.

### Why this rule

- **Fees move halfway with real value, in both directions.**
  - Under free-entry mining, the real (AVU) value of the fee floor is proportional to `√(P · k_e)`. `P` is XPI's price and `k_e` the cost of a hash.
  - A fixed-atom floor is proportional to `P`: fully exposed to price, immune to hardware efficiency.
  - A 100× rise in price moves the fixed floor 100×; it moves this floor 10×.
  - A 200× efficiency step (GPU to ASIC) moves the fixed floor not at all; it moves this floor 14×.
  - On public history this partial index was the most stable choice over long windows: Bitcoin since 2016 13.9× (fixed atoms 341×, full index 114×), Monero 128× (3,220×), Ethereum Classic 101× (219×). It was not the most stable on Litecoin or Zcash ([section 7](#7-history)).
- **What payments pay moves too.** The byte fee carries the same `√I`, so the cu share and the byte fee stay in the approved ratio at every `I`.
- **Big blocks keep a guard that cannot drift down.**
  - `Q` keeps the approved `C²>>32` as a floor, so every approved bound still holds: G2, the precheck, and the G3/EMA proof.
  - Above `E_min`, `Q` adds a term counted in subsidies. A block of k times `E_min` burns at least `(k−1)²` subsidies at every stage, however large work grows. Without `T_max`, the fixed term alone erodes when measured in subsidies.
- **Fee-funded hash is read correctly.** With fees counted, the tail era at design load sits at `I = 1`, the AVU target. The subsidy-only index read `I = 0.005` there, and the floor stayed about 2× below target only because `Q` caught it.
- **Self-dealing cannot lower the floor.** Fees only ever raise `I`. Hiding fees, whether paid out of band or replaced by underclaim, at most returns the index to the subsidy-only value.
- **No future politics.** Nothing needs re-anchoring by vote, and no off-chain efficiency series enters consensus.

### Liveness (proved)

A coinbase-only block has `C_txs = 0`. Its cost `C_cb ≈ 1,438 cu` is below `E_min`, so `Q = C_cb² >> 32 = 0`. Its floor is therefore exactly the approved one:

- **at E_min:** `max(K, L_own) = max(377, 5,752) = 5,752` atoms against the smallest possible tail, 583,895 atoms at `POW_LIMIT`. That is 101 times margin (15.5 times at 100,000 atoms/kB). The cheapest-EMA threshold `D*` rises from 3.9 to 4.5 `R_0`.
- **under an EMA attack:** breaking it needs about **8.98 `R_0`** of decayed burn through the coinbase route, the same as the approved rule. Through ordinary transactions it needs 79.9 `R_0`. The first version's rule fell to 1.12 `R_0`.

Indexing `L_own` with `I` breaks liveness below 228 MH/s. At 1,000 atoms/kB, `K` and the coinbase dust are small enough that indexing them would not break liveness in the tail era, but there is nothing to gain from it ([section 4](#4-liveness)).

### Final rule against the approved fixed rule

The model is the issuance note's cost model with free-entry equilibrium.

- **Payment:** 1-in/2-out bare-key, `C_tx = 1,454` cu, 251 bytes, at `MIN_FEE_PER_KB = 1,000` (the keyhash figures are in the correction above).
- **"Payment fee"** is what each payment must pay on a quiet chain (1,000 payments per block). It is the larger of the byte fee and twice its share of R. At 1,000 atoms/kB that is always the cu share.
- **"Design-load fee"** is the same at 100,000 tx/s.
- **"1 GB" and "2× design"** give the burn R that a block of payments must make.

| Stage | Rule | Payment fee | Design-load fee | 1 GB block | 2× design block |
| --- | --- | --- | --- | --- | --- |
| **Launch day**, genesis work (I = 398) | Approved | 11,645 atoms (0.0023 mAVU) | 23,628 | 30,984 XPI (0.21 subsidies) | 423,109 XPI (2.8 subs) |
| | **Final** | **232,020** (0.046 mAVU; 0.46 cent at 2 cents per XPI) | 247,442 | 469,978 (3.1 subs) | 3.07M (20 subs) |
| **Year 1**, 2 cents (I = 1) | Approved | 11,645 (0.92 mAVU) | 23,628 | 30,984 (0.25) | 423,109 (3.4) |
| | **Final** | **11,645** (0.92) | 23,628 | 30,984 (0.25) | 423,109 (3.4) |
| **Year 10**, 2 cents | both | 11,645 (0.92) | 23,628 | 30,984 (2.1) | 423,109 (29) |
| **Year 10**, 0.2 cents (I = 10) | Approved | 11,645 (**0.092 mAVU**) | 23,628 | 30,984 (2.4) | 423,109 (33) |
| | **Final** | 36,797 (**0.29 mAVU**) | 49,172 | 81,087 (6.3) | 724,929 (56) |
| **Year 10**, 20 cents (I = 0.1) | Approved | 11,645 (**9.2 mAVU**) | 23,628 | 30,984 (1.5) | 423,109 (20) |
| | **Final** | 3,691 (**2.9 mAVU**) | 15,550 | 15,140 (0.72) | 327,665 (15.5) |
| **Year 100**, 2 cents | both | 11,645 (0.92) | 23,628 | 30,984 (82) | 423,109 (1,120) |
| **ASIC step**, 200× efficiency, tail era, 2 cents (I = 0.005) | Approved | 11,645 (0.92) | 23,628 | 30,984 (0.41) | 423,109 (5.6) |
| | **Final** | 835 (**0.066 mAVU**, 14× lower) | 12,649 | 9,452 (0.13) | 293,395 (3.9) |
| **Fee era**: tail, design load, 2 cents | Approved | | 23,628 (0.92 mAVU) | | |
| | Final, subsidy-only index | | 12,645 (0.49), set by `Q` | | |
| | **Final** | | **23,627 (0.92)** | | |
| **Fee era, crash −90%** (miners exited) | Approved | | 0.092 mAVU | | |
| | Final, subsidy-only / plain `I_rev` / **Final** | | 0.055 / 0.19 / **0.092** | | |
| **Fee era, demand step to design load**, before hash arrives | Final, plain `I_rev` (no clamp) | | peak 53,000–149,000 atoms (2.3–6.3×) | | |
| | **Final** | | **23,627, no overshoot** | | |
| **Crash**: −90% in year 1 | Approved | 0.92 → 0.092 mAVU at once; stays at 0.092 | | | |
| | **Final** | 0.92 → 0.092 at once; **0.29 once miners exit** | | | |

Coinbase-only liveness holds in every cell. `MIN_FEE_PER_KB` is indexed only in the final rule.

- **Quiet-chain rows** (launch, year 1, 10 and 100, the ASIC step, the year-1 crash) have miner fees below 4% of the subsidy. In those rows the fee term changes `I` by less than 2%, and the figures are the subsidy-only ones.
- **Fee-era rows** come from `scripts/fee_revenue.py`, which solves for the self-consistent equilibrium in which hash follows subsidy plus kept fees.

### Main risks

1. **Launch disequilibrium.** At genesis work, `√I = 20`. Payments pay 0.23 XPI, 20 times the approved fee, until hash arrives. That is 0.46 cent at a 2-cent market price and 0.05 cent at 0.2 cents. It falls to 2× at 100 times the launch fleet and to 1× at 398 times. Hardware, not ASERT, sets how fast that happens.
2. **A one-off ASIC step lowers the floor 14× in AVU, permanently, with nothing to re-anchor it.** [Section 8](#8-hardware-efficiency-asics-and-the-dropped-vote) argues this is tolerable without a vote. The concentration guard is fixed in atoms, and the subsidy term rises with an ASIC step, so validators stay protected under load. The 14× reduction falls on quiet-chain users.
3. **Crashes.** Hash lags price by months, so in the short run the index does nothing. In Bitcoin's 2018 crash the real floor fell to 0.09 of its start under this rule, against 0.17 fixed.
4. **Fee-funded hash, mostly resolved.** With fees counted, the fee-era equilibrium is exactly on target. Two effects remain:
   - **After a fee-era crash** the clamp keeps the index at 1, so the floor tracks price like the fixed rule (0.1× in AVU). Plain `I_rev` would give 0.21×.
   - **Fees paid out of band** are invisible to the index, which then falls back to the subsidy-only reading.
5. **Majority-hash gaming.** A design-load CPU campaign can become at most 1.34 times cheaper, and only by supplying 97% of all hash. The full index allows 1.6×.
6. **Fee surges without the clamp.** Plain `I_rev` reads a surge in fees as depreciation until hash catches up. The floor feeds back on its own fees with a loop gain of at most ½: stable, but amplifying. A step to design load would raise the fee 2.3–6.3× for weeks to months, and a one-year ramp up to 2.1×. These multiples are smaller than at 100,000 atoms/kB because the unindexed `Q` is now half of the design-load fee. The clamp removes this. Bitcoin shows the same effect on a small scale: the 2017 fee spike moved the `√` floor 2.99× with fees counted, against 2.59× without.
7. **Validity drift: negligible at 1,000 atoms/kB.**
   - The per-transaction validity minimum is the byte fee, `251·√I` atoms for a payment.
   - A payment that pays its cu share pays about 46 times that minimum. No reorg (≤ 1.45%) and no mempool wait (≤ 37% in a week, the worst history case) can push it below.
   - R is block-level, and the miner recomputes it for every template.
   - The `COINBASE_MATURITY` lag is no longer needed.

### What it replaces

- **Quiet-chain price.** The transactions' quiet-chain price becomes `4·√I` atoms per cu, replacing the fixed 4.
- **The index.** It gains the miners' fee share and the clamp, with one new 8-byte state field.
- **The quadratic term.** `C²>>32` becomes `max(C²>>32, S·((C−E_min)₊/E_min)²)`.
- **The byte fee (C14b).** It becomes `MIN_FEE_PER_KB·√I`: `√I` atoms per byte at 1,000.
- **G2.** It gains the scale-free clause "k × `E_min` burns at least `(k−1)²` subsidies".
- **Unchanged:** the EMA, `E_min`, the shifts, `w`, the knee, the cu schedule, `K`, the coinbase dust limit and the precheck.
- **Stage two, recommended with the byte fee:** the ordinary-output dust limit, the token burn and UTXO rent follow `√I` ([section 9](#9-byte-fee-dust-and-rent)).

### For the owner

1. Index exponent ½ (recommended) or 0 (no index; keep fixed atoms).
2. Count the miners' fee share, clamped (recommended): one new `MonetaryState` field. The alternatives are plain `I_rev`, which follows fee-era crashes but overshoots on fee surges, or subsidy only, which sits 2× low in a fee era.
3. Index the byte fee with it: yes, recommended. The two must be decided together.
4. Adopt the F1 concentration term: recommended under either exponent.
5. Optionally, take the usage-relative knee ([section 5.3](#53-optional-a-usage-relative-knee)) if 1 GB blocks should cost hundreds of subsidies until demand exists. It needs one new constant.

---

## 1. The unit and the signal

### 1.1 AVU from V2's own work

Frank's AVU_hash (section 7.2 of its specification) gives the value of a mined coin:

```text
AVU per coin = (hashes per block) / (miner reward per block · hashes per kWh)
```

The coin's price cancels. For V2:

```text
AVU per XPI = W_(n-1) / (m · (S_n + F_m) · η)
```

Here `m = 0.5` is the miner share (D11), `F_m` is miners' fee revenue per block, and `η` is the fleet's hashes per kWh.

- **Known to consensus:** `W` and `S`.
- **Known per block:** `F_m`, which is `⌊G/2⌋ + Bounty` in C16. The final rule averages it into the index, clamped (section 6.1).
- **Not known:** `η`.

So V2 knows exactly how many hashes an XPI of miner revenue buys, and knows AVU per XPI only up to `η`.

### 1.2 The anchor

`I_n = 1` when the subsidy per hash equals `T_g / W_g`. Under the issuance note's cost model, the free-entry equilibrium `m · P · S = W · k_e` makes `W/S` depend only on `P / k_e`. So `I = 1` exactly at the 2-cent point in every year: the scripts give `I = 1.000` at years 0, 1, 4, 10, 30 and 100. The approved atom values were argued at 2 cents, so they keep their meaning.

### 1.3 Exactness

This subsection concerns `I_sub`. The fee term adds only an exact rational.

`T_n = isqrt(⌊T_g² · W / W_g⌋)`. After the bootstrap, `I_n = T_n · W_g / (T_g · W)` therefore lies within a relative `1/T_n` (at most 1.7 × 10^−6) below `√(W_g/W)`, and `√I_n` within half that. `B_n` pays one atom a block for its last ~2^20 blocks: below 1 XPI from about year 60, empty about year 107. So the owner's `√(W_g/W)` is the post-bootstrap value of `I` to that precision. The "√W" rule of the first version (`T_g/T_n`) differs from `I` during the bootstrap, and it misreads bootstrap-funded hash as appreciation.

### 1.4 Which work measure

`W_(n-1)` is the parent's expected per-block work, derived from its target and already in `MonetaryState`.

- A lucky hash does not move it.
- ASERT smooths it: a 2-day half-life, so a 120-second deviation moves it by about 0.05%.
- A further window, or a chainwork difference, would add a constant and lag without removing noise that matters.

---

## 2. The rule in integer form

```text
M      = max(E_n, E_min)                              u64
C_own  = C_envelope(N = 1, F = CS(len(coinbase))) + C_tx(coinbase)
C_txs  = C_block − C_own                              includes every other transaction's framing (2F + 7 per transaction)
X      = (C_txs · M) >> 32                            < 2^96
L_own  = (C_own · M) >> 32
N_n    = max( S_n · W_g , min( (S_n + F̄_n) · W_g , T_g · W_(n−1) ) )
L_tx   = isqrt( floor( floor(X² · N_n / W_(n−1)) / T_g ) )
Q      = max( (C_block · C_block) >> 32 ,  floor( S_n · e² / E_min² ) ),  e = max(0, C_block − E_min)
R      = L_own + L_tx + Q
```

Integer notes:

- **Splitting the cost.** Apply the same split to both `C_account` and `C_enforce` (P05). Only the coinbase-only envelope stays unindexed (review F13).
- **The fee EMA.** `F̄_(n+1) = F̄_n − (F̄_n >> 10) + (F_miner,n >> 10)` is computed in u64. It is bounded by `F_miner`, which is part of the u64 coinbase entitlement in C16. `N_n` is the clamped revenue, below `2^65 · 2^51 = 2^116` (whenever the `min` picks `T_g·W`, that value is below the other operand). If `N_n = T_g·W`, then `L_tx = X` exactly.
- **Widths.** `L_tx`'s radicand is below `2^192 · 2^116 = 2^308`. It needs u384 and an integer square root: the same width and the same `isqrt` the tail formula already uses (P06). Nested floors equal a single floor of the exact quotient, so `L_tx = ⌊X · √I⌋` exactly. `Q`'s second branch is below `2^64 · 2^128 = 2^192`, which fits u256. Write it as a division by `E_min²`, not as a literal shift, so that it follows any future `E_min`.
- **Precheck: restored.** If `C_block ≥ 2^64`, then `Q ≥ C²>>32 ≥ 2^96`, which is more than `BurnedFees + U ≤ (2^64 − 1) + 2^62·(2^32 − 1) < 2^95`. So the approved precheck holds again, and no explicit `C_block < 2^64` rule is needed. This assumes `S_n` fits u64, which is the pricing note's open item. After the precheck, `L_own < 2^96`, `L_tx ≤ X·√I_max < 2^110` (`√I_max ≈ 12,900` at `POW_LIMIT` in the bootstrap) and `Q < 2^124`, so `R` fits u128.
- **Byte fee.** `ByteFee_n(b)`: let `v = ceil(b · MIN_FEE_PER_KB / 1000)`, `N = ⌊⌊v² · N_n / W_(n−1)⌋ / T_g⌋` and `r = isqrt(N)`. The fee is `r + (r² < N ? 1 : 0)`.
- **The EMA** is in cu and unchanged.

---

## 3. What is indexed

| Item | Indexed | Reason |
| --- | --- | --- |
| Transactions' linear burn, including the EMA congestion premium | by `√I` | the user price of validator work |
| C14b byte fee | by `√I` | keeps the byte and cu minimums in ratio; at 1,000 atoms/kB it never binds (section 9) |
| `L_own`, `K`, coinbase-output dust | no | liveness (section 4) |
| `E_min`, `E_n`, the knee, the shifts | no | They are cu quantities, i.e. physical capacity. Indexing `E_min` itself would move the congestion threshold, not the price. |
| `Q`'s first branch, `C²>>32` | no | the approved guard; it must not fall with `I`, η or hash rental |
| `Q`'s second branch | by subsidy `S_n`, without fees | scale-free G2 above `E_min`; counting fees here would feed load back into the load price |
| Ordinary-output dust, token burn, rent, cleaning-crew bounty | by `√I` (stage two) | section 9 |

---

## 4. Liveness

**Claim.** With the final rule, a coinbase-only block can pay its floor whenever the approved rule could.

**Proof.**

1. A coinbase-only block has `C_txs = 0`, so `X = 0` and `L_tx = 0`.
2. `C_cb ≈ 1,438 < E_min`, so `e = 0`. Also `C_cb² < 2^32`, so `Q = 0`.
3. Then `U_required = max(K, (C_cb · M) >> 32)`, which is exactly the approved coinbase-only floor.
4. The pricing note's relative G3 therefore applies verbatim. At E_min the floor is `max(K, L_own) = max(377, 5,752) = 5,752` atoms against at least 583,895 (the `POW_LIMIT` tail), 101 times margin. The reference module's `liveness()` gives a payout of 578,143 atoms at the highest EMA reachable with no decayed burn, and `D* = 4.5 R_0`.

∎

**The EMA attack (G3 under attack, review F5).** The pricing note's bound needs every block to burn at least `C²>>S_quad`, and `Q`'s first branch guarantees that. With the review's search (exact integer EMA, constant-C campaigns of 1 to 4,096 blocks) at the `POW_LIMIT` tail:

| Rule | Cheapest break |
| --- | --- |
| Approved | 8.98 `R_0` (k = 2,048, 117 `E_min` per block) |
| Final, bulk carried in the coinbase (`K` plus unindexed linear plus `Q`) | **8.98 `R_0`**, restored |
| Final, ordinary transactions (indexed linear, `√I = 25`) | 79.9 `R_0` |
| First version (`S·C²>>68`), bulk in the coinbase | 1.12 `R_0` |

Fee revenue does not weaken this. The clamp keeps `I ≤ max(I_sub, 1)`, and the coinbase route's burn is unindexed in any case. The pricing note's fuller search found 13.7 `R_0` for the approved rule. The review's search is coarser, so treat about 9 `R_0` as an upper bound on the cheapest attack.

**Counterexamples (unchanged).** If the whole linear term is indexed, by `I` or `√I`, a coinbase-only block at E_min needs the tail to pay `(C_cb · E_min >> 32) · f(I)`:

- With `I`, this needs `W ≥ 4 · C_cb · W_g / T_g = 2.74 × 10^10` hashes per block, 228 MH/s. At `POW_LIMIT` the floor is 3.72 million atoms against a 583,895-atom tail.
- With `√I`, the post-bootstrap condition is `T_n ≥ 5,752 · (T_g/T_n)^½`, so `T_n ≥ 5,752^(2/3) · T_g^(1/3) = 2.3 × 10^5 atoms`. That holds at `POW_LIMIT` (583,895). The EMA margin, however, shrinks by `√I`² = 647.
- At 100,000 atoms/kB, an indexed `K` was 942,000 atoms at `POW_LIMIT` with `√I = 25`, which exceeds the tail. At 1,000 atoms/kB it is 9,425, and indexed coinbase dust is 13,650 per output, so the tail era would still be live.
- They stay fixed anyway. At bootstrap-era `POW_LIMIT`, `√I` reaches about 12,900, and indexing them would buy nothing, because the cu term already dominates.

So `L_own`, `K` and coinbase dust stay fixed.

**Residual: the coinbase data lane.** While `√I > 1`, coinbase bytes (8 atoms of cu burn per byte through the unindexed `L_own`) are cheaper than transaction bytes (`8·√I`), by up to 20 times at launch. A miner could sell coinbase space out of band. `Q`'s fixed branch still prices the block, and the lane closes once `√I ≤ 1`. It is accepted as residual. Closing it would need a structural allowance for the coinbase, which is a new constant.

---

## 5. Over the chain's life: signals and shapes

Settings for this section:

- **Launch** is the end of day 1 at genesis work.
- **Later stages** use the 2-cent free-entry equilibrium: work of 327, 38.5 and 1 times `W_g`.
- **Blocks:** a 1 GB block is 3,984,064 payments (5.73 × 10^9 cu); a 2× design block is 24 million payments.
- **Chain state:** quiet (`E = E_min`).
- **Supply** is bootstrap plus tail, before burns.
- **Costs are R only**, the floor formula. The headline table in the decision summary also includes the burned half of byte fees.

### 5.1 Candidates and constants

| Candidate | Signal | Shape | New constants | Integer | G3 |
| --- | --- | --- | --- | --- | --- |
| Approved | none | linear + `C²>>32` | 0 | u128 + precheck | holds |
| Work, full index (`I`) | work | linear, quadratic or both × `I` | 0 | u256 | holds (own unindexed) |
| Work, partial index (`√I`) | work | linear × `√I` | 0 numeric; exponent ½ | u384 + `isqrt` | holds |
| Supply (`Sup/R_0`) | supply | linear, quadratic or both | 0 numeric; **1 new u128 state field** | u256 | holds |
| Recent block cost: `S·(C/E_min)²` (first version) | subsidy | quadratic | 0 | u256, precheck lost | the EMA proof breaks (1.12 `R_0`) |
| Usage-relative knee | recent cost | quadratic excess | **1 (the floor F)** | u256 | holds |
| **Final** | work + miner revenue (clamped) + subsidy | `√I`-linear + `max(C²>>32, S·((C−E_min)₊/E_min)²)` | 0 numeric; exponent ½; 1 new u64 state field (fee EMA) | u384 + `isqrt`, u128 result | holds, 8.98 `R_0` |

### 5.2 Cost of R in XPI (subsidies; share of supply)

| Rule | Launch: 1 GB | Launch: 2× design | Year 1: 1 GB | Year 1: 2× design | Year 10: 1 GB | Year 10: 2× design | Year 100: 1 GB | Year 100: 2× design |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Approved | 30,984 (0.21; 2.9e-4) | 423,109 (2.8; 3.9e-3) | 30,984 (0.25) | 423,109 (3.4) | 30,984 (2.1) | 423,109 (29) | 30,984 (82) | 423,109 (1,120) |
| Work-indexed linear (`I`) | 9.2M (61; 8.5e-2) | 55.5M (369) | 23,171 (0.19) | 139,584 (1.1) | 23,171 (1.6) | 139,584 (9.6) | 23,171 (61) | 139,584 (369) |
| Supply, both terms | 21 (1e-4) | 291 (0.002) | 7,250 (0.06) | 98,997 (0.80) | 30,788 (2.1) | 420,430 (29) | 35,789 (95) | 488,713 (1,290) |
| `S·(C/E_min)²` alone | 17,086 (0.11) | 620,010 (4.1) | 14,048 (0.11) | 509,793 (4.1) | 1,656 (0.11) | 60,076 (4.1) | 43 (0.11) | 1,560 (4.1) |
| Usage knee, `F = 2^28` | 70.0M (466) | 2.54B (16,900) | 57.5M (466) | 2.09B | 6.8M (466) | 246M | 176,033 (466) | 6.4M |
| **Final** | **469,820 (3.1; 4.3e-3)** | **3.07M (20; 2.8e-2)** | **30,984 (0.25)** | **423,109 (3.4)** | **30,984 (2.1)** | **423,109 (29)** | **30,984 (82)** | **423,109 (1,120)** |

What this shows:

- **Supply-indexed rules are cheapest exactly when coins are few,** and they need a new consensus field. Rejected.
- **The subsidy-only quadratic charges about 4 subsidies for a 2× design block at every stage,** but alone it is far too cheap in the tail era, and it breaks the EMA proof. The final rule keeps it only as a branch above `E_min`, where it binds only at very high work. Example: a 2× design block, where `S·1 > 4·2^36` needs `S ≥ 275,000 XPI`, i.e. a tail at about 5 × 10^5 `W_g`.
- **The final rule matches the approved rule at the calibration point** and departs from it in proportion to `√I`.
- **The usage knee is still the only option that makes 1 GB expensive at every price until demand exists.**

### 5.3 Optional: a usage-relative knee

```text
K_n = max(E_n, F)
Q'  = S_n · (max(0, C − K_n))² / K_n²     (in addition to Q)
```

- `F` is the one new constant, for example `2^28` cu, about 1,560 tx/s.
- Raising the knee k-fold at a growth rate `r` per block costs about `1024 · r · ln k` subsidies. Organic growth is nearly free. A 64-fold rise in six days costs about 4,300 subsidies.
- Coinbase-only blocks are below `F`.
- Not recommended by default: it adds a magic number, and it reverses G1 below `F`.

### 5.4 The same in AVU

The real value of the payment floor in mAVU, where AVU per XPI = `W / (0.5 · S · η)` and `η = 1.2 × 10^14` hashes per kWh:

| | Approved | Final (`√I`) | Full index (`I`) |
| --- | --- | --- | --- |
| Price 0.2 / 2 / 20 cents | 0.092 / 0.92 / 9.2 | 0.29 / 0.92 / 2.9 | 0.92 / 0.92 / 0.92 |
| 200× efficiency step | 0.92 | 0.066 | 0.0046 |
| Launch at genesis work | 0.0023 | 0.046 | 0.92 (at 400× the approved atoms) |

In AVU the floor is proportional to `P^(1−α) · k_e^α`. The exponent `α` trades exposure to price against exposure to hardware efficiency. `α = ½` splits the two evenly.

---

## 6. The linear index: √I against no index

The owner asked whether to adjust fees linearly with real value. Exponent 1 (`I`) is linear in AVU. The review showed that the full index inherits hashprice's collapse with hardware efficiency (F2). Exponent 0 is no index. Both alternatives to `√I`:

| Criterion | No index (α = 0) | **√I (α = ½)** | Full I (α = 1) |
| --- | --- | --- | --- |
| Real floor ∝ | `P` | `√(P · k_e)` | `k_e` |
| BTC 2016–2026 range, analogue `P·(S/H)^α` | 341× | **13.9×**, trend 1.06× a year | 114×, 0.72× a year |
| BTC full history | 2.5 × 10^6× | **105×** | 1.8 × 10^7× |
| XMR / ETC / KAS (full) | 3,220× / 219× / 129× | **128× / 101× / 114×** | 6,800× / 1,100× / 8,660× |
| LTC / ZEC (ZEC from June 2017) | **332× / 91×** | 829× / 278× | 9.3 × 10^5× / 3,060× |
| Launch factor at genesis work | 1 | 20 | 398 |
| 200× ASIC step (AVU drop) | 1× | 14× | 200× |
| 30 years at 18% a year efficiency gain | 1× | 13.6× | 184× |
| Fee-funded tail era (design-load fees), subsidy-only index: floor against AVU target | price-exposed | 2× below (cu index alone 14×; `Q` binds) | 2× below (cu index 200×) |
| The same, with the clamped revenue index | | **on target** | on target |
| Best gaming gain, design-load CPU campaign | none | 1.34× (97% of hash) | 1.60× (97%) |
| New constants | 0 | exponent ½ | 0 |

**Recommendation: `√I`.**

- It is the most stable choice in six of the eight historical windows.
- It halves every adverse exposure of the full index.
- Unlike the fixed rule, it lets fees fall when XPI appreciates. That is the direction the owner called dangerous, because a frozen consensus minimum can only be lowered by hard fork.

The evidence is empirical, not structural, which is why the exponent is flagged as a judgement. If the owner wants no shape choice at all, use α = 0 (the approved linear term) with the F1 `Q` and the fixed byte fee. That keeps every approved number, and leaves fees fully exposed to price.

**Fee-funded equilibrium (review F4).** See section 6.1. The first version's figure (4.5× below target, with a fixed byte fee) is superseded by a self-consistent solve: the byte fee carries `√I`, and hash follows subsidy plus kept fees. At 1,000 atoms/kB that solve gives 0.535× with the subsidy-only index and 1.00× with the clamped revenue index.

**Launch factor (review F6).** At genesis difficulty, by the multiple of the launch fleet that has arrived:

| Hash arrived | `√I` | Payment fee | At 0.005 / 0.2 / 2 cents per XPI |
| --- | --- | --- | --- |
| 1× | 19.95 | 232,020 atoms (byte fee 5,007) | $0.00001 / $0.0005 / $0.0046 |
| 10× | 6.32 | 73,579 | / $0.00015 / $0.0015 |
| 100× | 2.02 | 23,475 | / $0.00005 / $0.0005 |
| 398× | 1.02 | 11,916 | / $0.00002 / $0.0002 |

The launch factor is `√((B_0 + T_g)/T_g)`. It follows from calibrating the genesis difficulty to 1,000 GPUs while the bootstrap pays for about 400,000 at 2 cents. It falls as fast as hardware arrives: Kaspa's hash rate grew 753× in 17 months. Payments cost at most half a cent meanwhile. Fees do not change the launch factor: at launch `F̄ = 0`, and `I_sub = 398 > 1`, so the clamp selects `I_sub`.

### 6.1 Fees in the index

**The signal.** Miners spend energy against their whole revenue. In V2 that is `S_n + ⌊G_n/2⌋ + Bounty_n − U_n`, where `G` is the native fees after the token burn (C16). The index uses `F_miner = ⌊G/2⌋ + Bounty` and deliberately leaves out `U`, for two reasons:

- A miner running a CPU campaign that pays its burn by underclaim would otherwise drive measured revenue to zero, and `L_tx` with it.
- With `U` left out, `I_rev ≥ I_sub` always.

Everything is already computed by C16 for every block. The only new item is the EMA field, which uses the existing shift `w = 10`: about 1.4 days, the same as `E_n`.

**Does it fix F4?** Yes, in equilibrium. Tail era at design load, 2 cents, self-consistent (`scripts/fee_revenue.py` A1):

| Index | Equilibrium W | I | Fee per payment | Against AVU-constant |
| --- | --- | --- | --- | --- |
| Subsidy only | 202 `W_g` | 0.0050 | 12,645 (floor from `Q`) | 0.535× |
| Revenue, plain or clamped | 376 `W_g` | 1.000 | 23,627 | 1.00× |
| Year 1, subsidy only | 648 `W_g` | 0.50 | 20,207 | 0.855× |
| Year 1, revenue | 702 `W_g` | 1.000 | 23,627 | 1.00× |

**Why the clamp.** Any work-per-revenue signal (Frank's AVU_hash included) reads a revenue surge as depreciation until hash catches up. With fees counted, a surge in demand is a surge in revenue, and the floor feeds back on itself. The loop gain `d ln fee / d ln F̄ = ½ · F̄/(S + F̄)` is below ½, so the loop is stable but amplifies.

Simulation: hash relaxes toward its free-entry level with time constant `τ_h`, and payments pay exactly the floor.

| Tail era, to design load | Subsidy only, peak | Plain `I_rev`, peak | Clamped, peak |
| --- | --- | --- | --- |
| Step, `τ_h` = 30 / 90 / 365 days | 15,267 / 17,079 / 19,918 | 53,160 / 82,257 / 149,094 | 23,627 in every case |
| 1-year ramp | ≤ 13,181 | 24,217 / 31,474 / 50,594 | 23,627 |
| 4-year ramp | ≤ 12,799 | 23,795 / 24,105 / 33,557 | |
| Year 1, step | ≤ 23,605 | 28,032 / 29,184 / 29,953 | |

The plain index reaches the AVU target within months, but meanwhile it overshoots by up to 6.3× (12× at 100,000 atoms/kB). The clamp holds the fee at the approved value through the whole transition and arrives at the same equilibrium.

**What the clamp costs** (A4, long-run equilibria in the fee era; real value relative to the approved fee at calibration):

| Case | Subsidy only | Plain `I_rev` | **Clamped** |
| --- | --- | --- | --- |
| Calibration | 0.535 | 1.00 | **1.00** |
| Price × 0.1, miners exited | 0.060 | 0.21 | **0.10** (fixed-rule behaviour) |
| Price × 10 | 5.1 | 6.6 | **6.6** |
| ASIC × 200 | 0.50 | 0.535 | **0.535** (held by `Q`) |
| Quiet chain, price × 0.1 / × 10 / ASIC | 0.31 / 3.2 / 0.071 | 0.32 / 3.2 / 0.071 | **0.31 / 3.2 / 0.071** |

In a fee era, the clamp gives up the rise in fees after a crash. That is the case the fixed rule also handles badly. In exchange it removes the overshoot on demand growth, which would hit honest users during adoption.

**Self-dealing.** Fees raise `I`. They never lower it. So a miner who pays itself fees to inflate revenue *raises* the floor, the opposite of a gain. In the tail era at `W_g`:

- **A CPU campaign whose burn is routed as self-paid fees** (fee `2R`, half burned, half returned) would raise its own floor 16.8× at 0.1 `E_min` and 92× at `E_min` under plain `I_rev`, so the campaign pays its burn by underclaim instead. Under the clamp the most such fees can do is restore `I = 1`, the approved price.
- **Lowering the floor** means hiding fees: taking them out of band, or burning by underclaim. That returns the index at most to `I_sub`, the subsidy-only rule. The subsidy-only rule is therefore the worst case, and section 10's gaming bounds still apply.
- **Griefing** means raising everyone's floor. A non-miner has to hold `F̄ = x·S` by paying `2x·S` a block, half of it burned. Doubling the floor (`I × 4`) burns 1,134 XPI a block, 816,000 XPI a day. Under the clamp the griefer cannot lift it above the approved price at all.

**History with fees** (Bitcoin, where miners keep 100% of fees; exponent ½; `scripts/fee_revenue.py` B):

| Window or event | Subsidy only | Subsidy plus fees | Fee share |
| --- | --- | --- | --- |
| 2010–2026 range | 105× | 104× | |
| 2016–2026 range | 13.9× | 15.2× | |
| 2019–2026 range | 8.37× | 8.37× | |
| 2017 fee spike (Oct to Dec 22) | 2.59 | 2.99 | 6.6% → 30% |
| 2018 fee collapse | 0.57 | 0.49 | 30% → 3% |
| 2018 crash | 0.086 | 0.077 | 20% → 1.3% |
| 2023 ordinals | 1.45 | 1.63 | 1.9% → 22% |
| 2024 halving month | 0.58 | 0.61 | 3.2% → 13% |

Bitcoin's fees were a small share of revenue except during spikes. Counting them barely changes the long ranges, and they add movement exactly at fee spikes: the overshoot the clamp removes. Bitcoin has no calibration point, so the clamp itself cannot be replayed on it. Other chains' fee data was not fetched; their fee shares are smaller still. The `√I` recommendation is unchanged.

---

## 7. History

Data: Coin Metrics community API (daily `PriceUSD`, `HashRate`, `IssTotNtv`) for BTC, LTC, ZEC, XMR and ETC; Kaspa hash rate from api.kaspa.org; Kaspa issuance approximated from its emission schedule. Hash is smoothed with ASERT's 2.9-day time constant.

**Corrected comparison (review F2).** In dollars, the final rule's floor is `P · (S/W)^½` times a constant. The analogue on another chain is `P · (S/H)^α` with that chain's own subsidy. The first version's headline used `P/√H` instead, which ignores the chain's subsidy.

| Window | α = 0 | **α = ½** | α = 1 (hashprice) | `P/√H` (first version, wrong analogue) |
| --- | --- | --- | --- | --- |
| BTC 2010–2026 | 2.5e6× | **105×** | 1.8e7× | 91× |
| BTC 2016–2026 | 341×, 1.57× a year | **13.9×, 1.06× a year** | 114×, 0.72× a year | 16× |
| BTC 2019–2026 | 37× | **8.4×** | 15.6× | 11.7× |
| LTC | **332×** | 829× | 9.3e5× | 285× |
| ZEC from 2017-06 (launch excluded: price and hash both near zero) | **91×** | 278× | 3,060× | 197× |
| XMR | 3,220× | **128×** | 6,800× | 263× |
| ETC | 219× | **101×** | 1,100× | 72× |
| KAS | 129× | **114×** | 8,660× | 36× |

Median 30-day moves are 1.12–1.33× for every column, so no index changes short-term noise.

**Events** (real floor at the end relative to the start, for α = 0 / ½ / 1):

| Event | Price | Work | α = 0 | α = ½ | α = 1 |
| --- | --- | --- | --- | --- | --- |
| BTC first ASICs (2013–14) | 15.6× | 12,600× | 15.6 | 0.14 | 0.001 |
| BTC 2018 crash | 0.17× | 2.8× | 0.17 | 0.086 | 0.045 |
| BTC China ban (2021) | 0.68× | 0.52× | 0.68 | 0.68 | 0.68 |
| BTC 2022 crash | 0.24× | 1.6× | 0.24 | 0.19 | 0.15 |
| BTC 2024 halving month (a subsidy step V2 does not have) | 1.05× | 0.92× | 1.05 | 0.76 | 0.56 |
| LTC scrypt ASICs | 0.17× | 12.7× | 0.17 | 0.048 | 0.013 |
| ZEC Equihash ASIC | 0.21× | 8.3× | 0.21 | 0.072 | 0.025 |
| ETC Merge inflow | 0.84× | 3.6× | 0.84 | 0.44 | 0.23 |
| ETC 2020 51% rentals | 0.99× | 0.49× | 0.99 | 1.40 | 1.98 |
| KAS GPU to ASIC (2023–24) | 26.4× | 753× | 26.4 | 0.59 | 0.013 |
| KAS 2024–25 fall | 0.34× | 2.0× | 0.34 | 0.19 | 0.11 |

What carries over to V2:

- Any work index makes the real floor fall further in a crash, because hash lags price.
- Any work index falls at an ASIC step. `√I` takes the square root of the step: KAS 0.59 against 0.013.
- When hash leaves (the China ban, ETC rentals), the index raises the floor.

These chains have fixed schedules, not V2's √W tail, so the history tests how hash follows value. It does not simulate V2.

---

## 8. Hardware efficiency, ASICs and the dropped vote

**How closely V2's own signal tracks AVU.** Exactly, apart from `η` and the fee share. Bitcoin shows the size of the `η` gap. Using a fleet-efficiency series (sources below):

- 89 J/TH in July 2018 and 33 J/TH in May 2023 (Coin Metrics, via CoinDesk);
- 28.2 J/TH in June 2024 (Cambridge 2025);
- held flat after June 2024, since no later source was found (the first version used an undisclosed 20 J/TH for 2026, review F11);
- rough device-era values before 2018.

The results:

- With `η` known, Bitcoin's mining revenue per kWh stayed between $0.05 and $0.27 every year from 2015.
- With `η` frozen at July 2018, the estimate is 3.2× off by 2026.
- The sourced endpoints imply about 21% a year more hashes per kWh, so a hash-anchored floor loses about 18% a year in AVU. `√I` loses about 9% a year.

**No vote.** The owner wants no future politics. The review is right that the earlier "re-anchor by scalar vote" fallback could only ever raise fees, and needed an off-chain efficiency series in governance. It is dropped.

**Is `√I`'s 14× ASIC step tolerable without re-anchoring?** Yes, for four reasons:

1. **Load stays priced.** What protects validators under load is `Q` and the EMA. `Q`'s fixed branch is in atoms, and XPI's AVU value does not change at an efficiency step, so the guard holds in AVU. `Q`'s subsidy branch rises with an ASIC step, since the tail grows 200× in XPI. So a block above `E_min` costs more subsidies after the step, not fewer. In the table, the design-load fee after the step is 12,649 atoms (1.0 mAVU), set by `Q`.
2. **The quiet chain loses little.** What falls 14× is the price of low-load use, where blocks are within capacity. The real harm there is state growth, priced by dust and rent (both indexed, so they also fall 14×) and by the per-coin storage weights in cu.
3. **Payments still pay something meaningful.** After the step a payment pays 835 atoms, 0.066 mAVU, about 1/140 of a US cent at 11 cents per kWh. At the design load it pays 12,649 atoms, 1.0 mAVU, held by `Q`. That is still above the approved rule's launch-day value.
4. **No better option exists without new constants.** A partial exponent is the only way to keep some price tracking while limiting efficiency exposure. The alternative is the fixed floor, which removes efficiency exposure and keeps full price exposure.

The BLAKE3 step size is uncertain. IceRiver's AL0 (Alephium) is about 220× an RTX 4090 by power and about 120× the issuance note's GPU. V2's tagged, nested BLAKE3 may not run on existing ASICs.

---

## 9. Byte fee, dust and rent

**Should C14b carry the same `√I`? Yes, though at 1,000 atoms/kB it hardly matters.**

- **At 100,000 atoms/kB** (the earlier assumption), a fixed byte fee would have hidden the index from payments.
- **At 1,000**, payments always pay the cu share, and that already carries `√I`. Indexing the byte fee (option (c)) keeps the byte and cu minimums in a fixed ratio at every `I`, so the byte fee stays a constant fraction of what a payment pays (about 1/46 on a quiet chain).
- **No transaction is ever bound by the byte fee.** Every wire byte costs 2 cu, and the cu share burns at least 4·√I atoms per cu. So a transaction's fee share is at least 16·√I atoms per byte, against the byte fee's `√I`.

### 9.1 At 1,000 atoms/kB: what breaks and what does not

Figures come from the reference module (`tools/lotus-v2-reference`, run as is, approved schedule) and `scripts/final_rule.py`, for the 1-in/2-out bare-key payment: `C_tx = 1,454`, `L = 1,447`, 251 bytes (keyhash: 1,537, 1,529, 287 bytes; see the correction at the top).

| Goal | At 100,000 atoms/kB (earlier) | At 1,000 atoms/kB (owner) | Verdict |
| --- | --- | --- | --- |
| **G1 as approved:** "up to the design load, the floor stays below the burned half of the minimum byte fees, so users pay only the byte fee" | Held: burned half 12,550 per payment against a design-load floor share of about 11,500 | **Fails by 46× on a quiet chain and 95× at the design load.** A payment's byte fee is 251 atoms; its share of R is 5,816 (quiet) to 11,960 (design) | the wording breaks, the economics do not |
| **G1 restated in cu terms:** fees at the design load stay within about 2× of the quiet-chain fee, and a design-load payment costs under 1/10 cent at 2 cents per XPI | | Approved: 11,645 quiet, 23,628 design (reference `block_outcome`: 23,921, with `K` and the envelope). Final: `11,633·√I + 12` quiet and `11,816·√I + 11,812` design, which is 23,628 at `I = 1` (0.047 cent) | holds |
| **G2:** a 2× design block on a quiet chain | 414,886 XPI, 2.8 launch subsidies | 423,109 XPI = 2.8 launch subsidies (approved and final at `I = 1`); a k×`E_min` block burns at least `(k−1)²` subsidies (final) | holds, slightly stronger (payment cost 1,454 instead of 1,437) |
| **G3:** coinbase-only block at the `POW_LIMIT` tail | floor 37,700 (`K`), 15.5× margin, `D* = 3.9 R_0` | floor 5,752 (cu, `K = 377`), 101× margin, `D* = 4.5 R_0`; EMA attack 8.98 `R_0` (coinbase route) and 79.9 `R_0` (transactions), unchanged | holds, stronger |
| Precheck and u128 | `C ≥ 2^64` unpayable | the same; it does not depend on the fee | holds |
| Self-dealing and gaming | | unchanged: every figure is in cu or subsidies (1.34× best gaming gain; self-paid fees raise the floor) | unchanged |

**Was the approved pricing tuned on 100,000?**

- **Partly.** `E_min = 2^34` and `S_linear = S_quad = 32` were chosen so that the cu floor sat 30% below the burned half of the 100,000 atoms/kB byte fee (calibration note, section 7). That made the byte fee the binding price for payments.
- **At 1,000 the purpose is moot, but nothing is unsafe.** G2, G3, the precheck and the integer widths never used the byte fee, and K's fall from 37,700 to 377 only improves liveness. The cu floor (4 atoms per cu, about 8 per byte) becomes the price every transaction pays. That is the calibration note's case B ("the byte fee is decorative").
- **The other fix, rejected.** Keeping payments at the byte fee would need `E_min ≈ 2^28` (case C). That cuts every load-protection figure 64×, and the owner confirmed `2^34` after choosing 1,000.

**The smallest fix:** wording and policy only. No parameter changes.

1. **Restate G1 in cu terms** in P05 (above). P05's G1 already notes that at 1,000 the byte fee never binds.
2. **Price by cu in relay and wallets.**
   - The per-transaction consensus minimum stays the byte fee.
   - R is block-level, so a transaction paying only 251 atoms is valid but leaves the miner to burn its 5,800-atom share by underclaim.
   - Relay policy and wallet fee estimation should therefore require `2·⌈(C_tx · max(E, E_min)) >> 32⌉·√I` plus the transaction's concentration share. The mempool already rejects transactions below the consensus floor (launch plan, 2026-11-13); this extends that policy to the cu share.
   - It is policy, not consensus, and it adds no constant.

**Does option (c) still behave well at 1,000? Yes.**

- The rule, G1 (restated), G2 and G3 all hold.
- The comparison table moves only in scale. The payment fee at `I = 1` is 11,645 instead of 25,100 atoms, and the AVU figures fall by the same 2.16×.
- The validity-drift hazard disappears: payments clear their per-transaction minimum 46-fold, so no reorg or mempool wait can invalidate them. The `COINBASE_MATURITY` option is dropped.

**Validity drift.** The per-transaction minimum depends on the block's index. The drift figures are kept for reference; at 1,000 atoms/kB they no longer matter for payments:

| Case | Drift of `√I` | Comment |
| --- | --- | --- |
| Sibling blocks (same parent) | **0** | Same `W_(n-1)` and same height, so the same `S_n` |
| A reorg replacing d blocks | ≤ `2^(Δt/(2·172,800))`: **≤ 1.45%** in the bootstrap and 0.72% in the tail era, for Δt ≤ the future-time limit (2 hours assumed, not yet chosen); about 0.1% for honest reorgs | Branch tips' timestamps differ; ASERT shifts W by `2^(Δt/172,800)` |
| Mempool wait, 1 day, using BTC, KAS and ETC hash history since 2016 | median 0.4–1.1%; 99th percentile 3.3–4.6% (bootstrap), half that after it | a hash-rate change during the wait |
| Mempool wait, 7 days | median 1.6–2.2%; 99th percentile 10–22% (bootstrap) | |

A transaction priced by cu has a 46-fold margin over its byte-fee minimum, so none of these can invalidate it.

**Dust, the token burn and rent (stage two; review F12).**

- **Dust.** `DUST_LIMIT_n = ⌈546·√I⌉` for ordinary outputs, and the token burn `2·DUST_LIMIT_n`, keep the "546 bytes' worth of fee" ratio. Coinbase outputs keep the fixed 546.
- **Rent.** Write the lifespan as `MIN + isqrt(⌊fee_per_output² · T_g · W / (S · W_g)⌋)`, which is `fee_per_output / √I` and never rounds to zero. "Rent = `I` atoms" did round to zero whenever `I < 1`.
- **Cleaning-crew bounty.** It follows `√I`, capped as now at the burned half (C16).

---

## 10. Gaming

The index uses expected work from an ASERT target, so lowering the floor needs real blocks at a higher difficulty, with one exception noted below.

| Move | Effect | Cost | Verdict |
| --- | --- | --- | --- |
| Add hash, tail era (`√I ∝ W^−¼`) | lowers the indexed linear term only; `Q`'s fixed branch is unchanged | Optimum for a sustained design-load CPU campaign at `W_g` and 2 cents: W → 39 `W_g`, attacker supplies **97%** of all hash. The campaign then costs 102,400 XPI per block instead of 137,400, **1.34× cheaper** (full index: 1.60×). At 0.1 `E_min`: 1.32×. | A majority-hash actor gains at most 25%. It does not buy security: it hands the spammer the majority. Bounded by the fixed `Q`. |
| Add hash, bootstrap (`√I ∝ W^−½`, S fixed by height) | | about `m·B·(w − 1)` per block (75,000 XPI in year 1) | negligible gain |
| Withhold hash, share s | floor × `(1 − s)^−½` in the bootstrap, `(1 − s)^−¼` after | lost profit, about 0 | a nuisance; 50% withheld gives ×1.41 or ×1.19 |
| Forward-dated timestamps | raises the floor ≤ 1.45% (2-hour limit) | free | negligible |
| **Majority holds timestamps at `MTP + 1`** | ASERT raises the difficulty with no extra hash: W doubles every 1,440 blocks, and the floor falls `2^(−¼)` (tail) or `2^(−½)` (bootstrap) per doubling | Blocks slow down in proportion: block space per hour falls as W rises | Needs a majority. Spam capacity per hour falls faster than the fee per block, so the net gain is small. |
| Selfish mining | +ε/2 (bootstrap), +ε/4 (tail) | | negligible |
| A lucky block, or burns | none | | |
| Self-paid fees | raise `I`; never lower it | half of each fee burns | self-defeating; capped at `I = 1` by the clamp (section 6.1) |
| Hidden fees (out of band, or underclaim instead of fees) | returns the index to at most `I_sub` | none | bounded by the subsidy-only rule |

---

## 11. Signals consensus can verify; mempool policy; supply

| Signal | Verifiable | Where |
| --- | --- | --- |
| Block cost `C_block` and its EMA `E_n` | yes | P05, `MonetaryState` |
| Per-block work `W_(n-1)`, chainwork | yes | P04, P06, `MonetaryState` |
| Subsidy `S_n`, reserve `R_n` | yes | P06, `MonetaryState` |
| Bootstrap issued so far, `R_0 − R_n` | yes, but it is a function of height alone | |
| This block's fees, fee burn, underclaim, explicit and token burns | yes, per block | C16; the final rule keeps an EMA of `⌊G/2⌋ + Bounty` |
| **Circulating supply** | **not today.** C16a keeps no total. | Computable with a new `supply:u128` field: `supply_n = supply_(n−1) + S_n − T_tok − BurnedFees − U − Burn_explicit`, plus P02's treatment of expired value. Not needed by the final rule. |
| Timestamps and MTP | yes, but manipulable within the bounds of section 10 | |
| **Mempool size or pressure** | **no.** It is local to each node. | |

**What mempool pressure can do instead (the V2 policy layer).** It can raise fees above the consensus floor, never lower them below it:

- a dynamic minimum relay fee that rises when the mempool is full and decays when it empties (Bitcoin Core since 0.12);
- eviction by fee per cu;
- input to wallet fee estimation;
- the bulk pre-consensus overlays.

None of these can bind a miner who includes their own transactions. Only R can.

---

## 12. Review findings and how they were resolved

| Finding | Resolution |
| --- | --- |
| F1 (High): `S·C²>>68` drifts G1 | `Q = max(C²>>32, S·((C−E_min)₊/E_min)²)`. Design-load burn per payment is 5,906 + 5,908·√I atoms (11,814 at `I = 1`). |
| F2 (High): wrong historical series | Section 7 now shows the hashprice-family analogue `P·(S/H)^α`. The `P/√H` column is labelled as the wrong analogue. |
| F3 (High): payments never see the index | The byte fee carries `√I` (section 9). At 1,000 atoms/kB payments see the index through the cu share in any case. |
| F4 (High): fee-funded hash | Resolved by the owner's addition: `I` counts an EMA of the miners' fee share, clamped at 1 (section 6.1). The fee-era equilibrium is on target; self-dealing can only raise the index. |
| F5 (Medium): G3/EMA proof | Restored to 8.98 `R_0` by `Q`'s fixed branch. The coinbase data lane is a stated residual. |
| F6 (Medium): launch | `√I` cuts the launch factor from 398 to 20, tabulated against hash arrival and price (section 6). |
| F7 (Medium): majority gaming | Quantified at 1.34×; timestamp-stale gaming added (section 10). |
| F8 (Medium): vote | Dropped (section 8). |
| F9 (Low): widths | `Q` in u256, written as a division by `E_min²`. `L_tx` with `√I` needs u384 and `isqrt` (the radicand reaches 2^307), the same as the tail. `R` fits u128 after the restored precheck. |
| F10 (Low): wording | "Within `1/T_n`"; `I` is "issuance per unit of work" (section 1.3). |
| F11 (Low): scripts | `scale_grid.py`'s coinbase-only row fixed (5,752 atoms for every rule with own cost unindexed). The 20 J/TH anchor replaced by holding 28.2 J/TH, and disclosed. |
| F12 (Low): rent rounding | Rational lifespan (section 9). |
| F13 (Low): what counts as `C_own` | `C_own` is the coinbase-only envelope plus the coinbase; the split applies to both schedules. |

---

## 13. Prior art

No chain found indexes its consensus fee floor to its own work. The nearest are these.

- **Monero.** A fee indexed to the block reward and the median block weight, with a quadratic penalty paid from the reward ([2017 note](https://getmonero.org/2017/12/11/A-note-on-fees.html); [Zero to Monero 2.0](https://www.getmonero.org/library/Zero-to-Monero-2-0-0.pdf), chapter 7; the 2021 per-byte form is read from a [code mirror](https://gitdab.com/d0s3t3ch/wownero/commit/82dbba1)).
- **Bitcoin.** Minimum relay fees lowered by hand as the price rose: 0.1 mBTC/kB, then 0.01 mBTC/kB in [0.9.0](https://bitcoin.org/en/release/v0.9.0); a dynamic mempool minimum from 0.12; 1 to 0.1 sat/vB in 29.1, contested by Knots ([Cointelegraph](https://cointelegraph.com/news/bitcoin-core-default-minimum-relay-fees-decreases-90-as-update-rolls-out)).
- **Dogecoin 2021.** The recommended fee was cut 100× because of the price ([proposal](https://gist.github.com/patricklodder/971e1c46d25083086564d2613ff54f60); [documentation](https://www.github.com/dogecoin/dogecoin/blob/master/doc/fee-recommendation.md)).
- **XRP Ledger.** Validators vote on fees; reserves were cut in 2021 and again in December 2024 (10 to 1 XRP), with votes split and concerns about denial of service ([XRPL 2024](https://xrpl.org/blog/2024/lower-reserves-are-in-effect); [2021](https://xrpl.org/blog/2021/reserves-lowered); [The Block](https://www.theblock.co/post/329247/xrp-ledger-base-reserve)).
- **Hedera.** A USD fee schedule converted through an exchange-rate file, that is, an oracle ([fee model](https://docs.hedera.com/learn/core-concepts/fee-model); [exchange rate](https://hedera.com/blog/how-hedera-calculates-the-hbar-usd-exchange-rate-for-sdks-and-applications/)).
- **Zcash.** [ZIP-317](https://zips.z.cash/zip-0317) is static. A December 2025 Shielded Labs proposal uses the median fee over 50 blocks and mentions difficulty only as a heuristic for USD-stable fees, according to secondary sources ([Invezz](https://invezz.com/news/2025/12/09/zcash-proposes-a-dynamic-fee-model-to-protect-users-from-spikes/)).
- **[EIP-1559](https://eips.ethereum.org/EIPS/eip-1559)** prices congestion, not value.
- **Frank's AVU oracle** is the method used here, applied to V2's own chain without `η` or fees.

The record: fixed-unit fees were changed by hand, late and with controversy. The indexed fees that exist are tied to the reward or to usage, not to value.

---

## 14. What this does not establish

- No V2 market data. Every V2 figure comes from the issuance note's cost model (15 GH/s at 450 W, an estimate) under free entry.
- The exponent ½ rests on external history from chains with fixed schedules. It is not derived.
- The gaming optimum is a steady-state calculation, not a best response under the exact ASERT. P06's timestamp analysis is still owed.
- The cheapest-attack figure (8.98 `R_0`) comes from a coarse search. The pricing note's fuller search found 13.7.
- Bitcoin's efficiency series before 2018 is rough, and nothing after June 2024 is sourced. Kaspa issuance is approximated.
- The fee transitions assume inelastic demand paying exactly the floor, and a first-order hash response. Real demand would fall back, so the unclamped overshoot is an upper bound.
- The mempool-drift figures use the coins' observed hash rates with daily noise, not V2's ASERT target.

## Reproduce

Scripts and the public data they use are in `tools/lotus-v2-reference/research/fee_floor/` (not committed). Run them from that directory with `python3 -I`:

- The reference module, unchanged (`cd tools/lotus-v2-reference`): `resources.payment()`, `linear_cost`, `APPROVED_BURN.tx_cost`, `coinbase_only_block(APPROVED_BURN, 1000)`, `liveness(APPROVED_BURN, fee_per_kb=1000)` and `block_outcome(tps, APPROVED_BURN, 1000, SET_A.tail, s=APPROVED)` give section 9.1's payment, G1 and G3 figures.
- `scripts/final_rule.py` (1,000 atoms/kB, `C_tx = 1,454`): the decision-summary table, the launch factor, F4, the G2 checks, the price rows and the F7 optimum.
- `scripts/fee_revenue.py data scripts`: section 6.1, covering fee-era equilibria, transitions, self-dealing and Bitcoin with fees. It uses `data/cmf_btc.json` (Coin Metrics `FeeTotNtv`).
- `scripts/ema_final.py`: the section 4 EMA-attack search. It is the review's `ema_coinbase_attack.py` extended with the final rule.
- `scripts/fee_hist.py data scripts`: section 7's events and section 9's mempool drift.
- `review/alpha_sweep.py data scripts`: section 6's and section 7's exponent sweep (the review's script).
- `scripts/scale_grid.py`: section 5.2. Its "R superseded" row is the first version's rule.
- `scripts/avu_btc.py data`: section 8.
- Superseded first-version scripts, kept for the record: `scripts/hist.py data` (the original `P/√H` table), `scripts/lotus_index.py`, `scripts/avu_lotus.py`, `review/design_load_drift.py`.

Data sources:

- Coin Metrics: `https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?assets=<asset>&metrics=PriceUSD,HashRate` (and `IssTotNtv`) `&frequency=1d`.
- Kaspa: `https://api.kaspa.org/info/hashrate/history`.

## References

**Lotus:** the [review](lotus-v2-work-indexed-fee-floor-review.md); the [pricing note](lotus-v2-resource-pricing-research.md); the [calibration note](lotus-v2-resource-calibration.md); the [issuance note](lotus-v2-issuance-calibration.md); [P04](../../decisions/header-and-mining.md); [P05](../../decisions/resources-and-parameters.md); [P06](../../decisions/issuance-and-time.md); [C14a–C16a](../../consensus.md).

**Frank (read only):** `docs/avu-energy-oracle-specification.md`, `audit/avu-methodology-investigation.md`, `audit/avu-mining-revenue-contract.md`, `app/src/utils/avu-units.ts`.

**Efficiency:**

- [Cambridge Digital Mining Industry Report 2025](https://www.jbs.cam.ac.uk/wp-content/uploads/2025/04/2025-04-cambridge-digital-mining-industry-report.pdf)
- [CBECI methodology](https://ccaf.io/cbnsi/cbeci/methodology)
- Coin Metrics figures as reported by CoinDesk
- [Kryptex on the IceRiver AL0](https://pool.kryptex.com/articles/iceriver-al0-en) (a pool operator's figure)

**Other:** [BitcoinF (arXiv:2003.00801)](https://arxiv.org/abs/2003.00801).
