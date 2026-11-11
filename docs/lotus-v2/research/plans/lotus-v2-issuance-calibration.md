# Lotus V2 issuance calibration

Status: **recommended, awaiting owner sign-off** (2026-11-11). This note picks numbers for D10 (P06). It is not a genesis freeze. Every number can be reproduced with one command (see the end). The spec now carries these values marked "recommended, awaiting owner sign-off".

## What the owner decided

On 2026-11-11 the owner set five goals:

1. **1 XPI = 10^9 atoms** (9 decimals instead of 6), so XPI never needs a smaller unit even if its price rises 1000×. Wallets still show 2 decimals by default.
2. About **1 billion XPI in circulation after about 4 years**, aimed at roughly **2 dollars per XPI**.
3. A **hard money limit of 2^62 atoms** (4,611,686,018.427387904 XPI), half the signed 64-bit range. It replaces the `MAX_MONEY = 21000000 * COIN` that V2 inherited from ABC. In `daemon/lotusd` branch `phase6-legacy`, `COIN` is still 10^8, so that old limit is 2.1 × 10^15 atoms. `MoneyRange` applies it to outputs, fees and stake. At the old candidate scale (500,000 XPI per block at 10^6 atoms) the chain would pass it after 4,200 blocks, about 6 days. That is a launch bug.
4. Early miners should earn more, as in Bitcoin: a large bootstrap that decays, then the work-coupled tail. The money should be practical for everyday use.
5. The tail is calibrated with the paper's own method, so that at launch-era energy costs and GPU hash rates a miner breaks even at about 2 dollars per XPI. The protocol cannot enforce a dollar price. The calibration sets a starting point, and the tail then pushes back against drift relative to the cost of energy.

## The recommended numbers

| Constant | Recommended value |
| --- | --- |
| Denomination | `1 XPI = 1,000,000,000 atoms` |
| Money limit `MAX_MONEY` | `2^62 = 4,611,686,018,427,387,904` atoms |
| Bootstrap shift `k_boot` | `20` (unchanged; half-life 2.76 years) |
| First bootstrap payment `B_0` | 1,500 XPI = `1,500,000,000,000` atoms |
| Bootstrap reserve `R_0 = B_0 × 2^20` | 1,572,864,000 XPI = `1,572,864,000,000,000,000` atoms |
| Genesis target (compact bits) | `0x1a280830` |
| Genesis work `W_g` | `1,800,000,641,450,944` (expected hashes per block) |
| Genesis tail `T_g` | 3.78 XPI = `3,780,000,000` atoms |
| Tail floor `T_min = T_g / 4` | 0.945 XPI = `945,000,000` atoms |
| Tail cap `T_max = 32 × T_g` | 120.96 XPI = `120,960,000,000` atoms |
| Block 1 gross subsidy `B_0 + T_g` | 1,503.78 XPI |
| Supply after 4 years, flat work, no burns | 1,000.1 million XPI |

The genesis target is the work 1,000 GPUs do in 120 seconds. At that work the tail alone pays a miner exactly enough, at 2 dollars per XPI, to cover power and hardware. On top of that, block 1 pays 1,500 XPI of bootstrap. At launch a miner therefore breaks even at about half a cent per XPI; at 2 dollars a launch miner is paid about 400 times their cost. That is the early-adopter reward. As the bootstrap runs out, the tail takes over.

## Inputs and where they come from

| Input | Value | Source |
| --- | --- | --- |
| Block spacing | 120 s; 262,980 blocks per 365.25-day year | P04 working value |
| Bootstrap and tail rules | `B_n = max(1, R_n >> k_boot)`; `T_n = clip(isqrt(T_g² W_(n-1) / W_g))` | P06; exact code in `tools/lotus-v2-reference` |
| Calibration method | "Reference equilibrium" and "Initializing and bounding the tail state" | Paper `main.tex`, SHA-256 `60f845adc6b3645722e97cad3b7f8e315cc557d4ab4b27f851eba0770ef4dacd` (read, not modified) |
| GPU hash rate | **15 GH/s per GPU (estimate, not measured)** | See below |
| GPU power at the wall | 450 W (estimate) | RTX 4090/5090-class card |
| GPU cost | 1,800 dollars, written off over 3 years (estimate) | Retail price |
| Electricity | 0.10 dollars per kWh (estimate) | Between typical industrial and home rates |
| All-in mining cost | 0.1134 dollars per GPU-hour, 2.10 dollars per 10^15 hashes | Derived from the four lines above |
| Miner share of the coinbase | 50% | D11 policy: about 50% miner, 25% staker, 25% treasury |
| Fees at launch | about zero | Minimum fees are tiny next to the subsidy (see burns) |
| Launch fleet | 1,000 GPUs, about 15 TH/s and 450 kW (assumption) | No V2 network exists yet |
| Proof-of-work limit | `2^224 - 1` | Placeholder V2 chain params in `phase6-legacy`; used only to encode the genesis target |

**No V2 hash rate has been measured.** The miner's V2 OpenCL kernel (`miner/kernels/lotus_v2.cl`) has passed CPU/GPU parity tests on an Apple M5 Max, but `miner/V2-MINING.md` records that as "GPU kernel execution evidence, not network mining or a measured hash rate". The estimate scales public Alephium GPU rates, which also use BLAKE3. An Alephium hash costs about seven BLAKE3 compressions; a P04 nonce costs four (two for `WorkHash`, two for `BlockID`; `BodyHash` is computed once per batch). That gives roughly 15 GH/s on a high-end card. Treat it as good to a factor of two. Measuring the kernel on real cards is the first thing to do before freezing.

The dollar figures matter only through one number, the cost of a hash. If that cost is twice the estimate, `T_g` doubles for the same 2-dollar break-even; if it is half, `T_g` halves.

## How the paper's method is applied

The paper sets the miner's revenue equal to the miner's cost at a reference point:

```text
P* × (R* + (1 − β) F*) ≈ W* × k_e*
R_tail* ≈ R* − R_boot*
```

Here `P*` is the target price (2 dollars), `W*` the reference work per block, `k_e*` the cost of one unit of work, `F*` fees and `R_boot*` the bootstrap paid at that point. V2 makes two adjustments:

- Only the miner's 50% share pays for mining, so the left side is multiplied by 0.5.
- At launch the bootstrap alone is far larger than any plausible launch fleet costs, so `R* − R_boot*` would be negative. The tail therefore cannot be calibrated at the launch block with the bootstrap included. It is calibrated at the point the tail is built for: after the bootstrap, with `R_boot* = 0` and fees near zero. Then `T* = W* × k_e* / (0.5 × P*)`.

With the absolute tail, the tail is a fixed curve of work: `T(W) = T_g × sqrt(W / W_g)`. At a price `P`, the tail alone pays for exactly the work at which revenue equals cost, which is

```text
W_eq = W* × (P / P*)²
```

So if XPI trades at 2 dollars, the tail alone sustains the reference fleet. At 4 dollars it sustains four times that work, and pays twice as much XPI per block. If hashing gets cheaper (better GPUs, ASICs, cheaper power), the tail sustains more work at the same price and so pays more XPI per block. The extra supply pushes the price back toward the cost of energy. That is the "resists drift against energy cost" the paper describes. Clipping (`T_min`, `T_max`) stops the response outside a range of work.

For the recommended set, the reference work `W*` is the genesis work: the owner asked that a miner break even at 2 dollars "at launch-era energy costs and miner hash rates". The genesis target is the launch fleet's expected work, so the genesis difficulty is realistic on day one.

**Tail bounds** follow the paper's suggestion `R_min = η R_tail*`. With `η = 1/4`, `T_min = T_g / 4`, and the floor binds only if work falls below 1/16 of the launch fleet (about 62 GPUs). `T_max = 32 × T_g` binds only above 1,024 times the launch work (about a million GPUs, or a modest ASIC fleet). The cap keeps a sudden ASIC jump from turning into runaway issuance, and keeps the money limit decades away (see below).

## Choosing B_0, R_0 and the bootstrap shift

Any shift can reach 1 billion XPI at year 4 by sizing `R_0`. What the shift changes is how fast supply keeps growing after year 4. Flat work, recommended tail, no burns, million XPI at year end:

| Shift | B_0 (XPI) | Half-life | Year 1 | Year 2 | Year 4 | Year 6 | Year 10 | Total bootstrap R_0 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 19 | 2,200 | 1.38 y | 455.9 | 732.4 | 1,002.3 | 1,102.5 | 1,155.7 | 1,153.4 |
| **20** | **1,500** | **2.76 y** | **349.9** | **622.4** | **1,000.1** | **1,229.6** | **1,454.7** | **1,572.9** |
| 21 | 1,200 | 5.53 y | 297.6 | 560.2 | 996.6 | 1,336.6 | 1,808.4 | 2,516.6 |

**Keep the shift at 20.** It already front-loads more than Bitcoin (Bitcoin issued half its coins in 4 years; shift 20 issues 63% of the bootstrap in 4 years). It still pays miners well through the first decade (supply grows about 45% between years 4 and 10, falling each year), so security does not collapse onto the small tail all at once. Shift 19 pays 40% of its bootstrap in year one (shift 20 pays 22%) and leaves miners mostly on the tail by year 6. Shift 21 keeps growing to 2.5 times its year-4 supply and puts `R_0` at 55% of the money limit.

`B_0 = 1,500 XPI` is a round number that lands on 1,000.1 million at year 4. The bootstrap pays `R_0` to the atom over its life, so its whole contribution is 1,572,864,000 XPI.

## The recommended set and two alternatives

| | A: recommended | B: larger tail | C: faster bootstrap |
| --- | --- | --- | --- |
| Shift `k_boot` | 20 | 20 | 19 |
| `B_0` | 1,500 XPI | 1,490 XPI | 2,200 XPI |
| `R_0` | 1,572,864,000 XPI | 1,562,378,240 XPI | 1,153,433,600 XPI |
| Genesis target / `W_g` | `0x1a280830` / 1.8 × 10^15 | same | same |
| Tail breaks even at 2 dollars at | 1,000 GPUs (launch) | 10,000 GPUs | 1,000 GPUs |
| `T_g` | 3.78 XPI | 11.95 XPI | 3.78 XPI |
| `T_min` / `T_max` | 0.945 / 120.96 XPI | 2.9875 / 382.40 XPI | 0.945 / 120.96 XPI |
| Launch break-even, tail only | 2.00 dollars | 0.63 dollars | 2.00 dollars |
| Launch break-even, bootstrap + tail | 0.0050 dollars | 0.0050 dollars | 0.0034 dollars |
| Fleet the subsidy pays for at 2 dollars: launch / year 4 / tail alone | 397,663 / 146,459 / 1,000 GPUs | 397,179 / 147,650 / 3,160 GPUs | 582,773 / 79,233 / 1,000 GPUs |

- **A** follows the owner's instruction literally: the tail breaks even at 2 dollars on the launch fleet.
- **B** keeps the same genesis difficulty but draws the tail curve through 2-dollar break-even at ten times the launch fleet. Its tail is `sqrt(10) ≈ 3.16` times larger at every work level. It buys more long-run security: after the bootstrap, at 2 dollars, the tail alone keeps 10,000 GPUs mining instead of 1,000. It issues about 2.1 million more XPI a year at launch work, and about 21 million more at 100× work.
- **C** keeps A's tail and uses shift 19: more XPI to the first miners, less later.

The miners' pay falls a long way as the bootstrap ends. At 2 dollars, A pays the miner 2,722 dollars a day from the tail alone, against about 1.08 million dollars a day at launch. Whether the tail-only security of 1,000 GPUs (A) or 10,000 GPUs (B) is enough for a billion-XPI money supply is the main judgement this note leaves to the owner. The formula is the same either way; only the reference fleet changes.

## Supply year by year, before burns

Million XPI at the end of each year. "Work" is per-block work as a multiple of the genesis work. In the 10× and 100× cases it rises smoothly (by the same factor each day) over the first 4 years, then stays level.

**A (recommended)**

| Work | Y1 | Y2 | Y3 | Y4 | Y5 | Y6 | Y7 | Y8 | Y9 | Y10 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| flat | 349.9 | 622.4 | 834.7 | 1,000.1 | 1,129.0 | 1,229.6 | 1,308.0 | 1,369.3 | 1,417.2 | 1,454.7 |
| 10× | 350.0 | 623.1 | 836.4 | 1,003.5 | 1,134.6 | 1,237.3 | 1,318.0 | 1,381.4 | 1,431.5 | 1,471.1 |
| 100× | 350.2 | 624.1 | 839.6 | 1,011.6 | 1,149.5 | 1,259.0 | 1,346.4 | 1,416.6 | 1,473.5 | 1,520.0 |

**B (larger tail)**

| Work | Y1 | Y2 | Y3 | Y4 | Y5 | Y6 | Y7 | Y8 | Y9 | Y10 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| flat | 349.7 | 622.5 | 835.6 | 1,002.0 | 1,132.2 | 1,234.3 | 1,314.4 | 1,377.4 | 1,427.2 | 1,466.6 |
| 10× | 350.2 | 624.8 | 841.1 | 1,013.0 | 1,150.1 | 1,258.9 | 1,345.8 | 1,415.6 | 1,472.2 | 1,518.4 |
| 100× | 350.8 | 628.1 | 851.3 | 1,038.5 | 1,197.1 | 1,327.4 | 1,435.8 | 1,527.1 | 1,605.1 | 1,672.8 |

**C (faster bootstrap)**

| Work | Y1 | Y2 | Y3 | Y4 | Y5 | Y6 | Y7 | Y8 | Y9 | Y10 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| flat | 455.9 | 732.4 | 900.3 | 1,002.3 | 1,064.5 | 1,102.5 | 1,125.9 | 1,140.5 | 1,149.7 | 1,155.7 |
| 10× | 456.1 | 733.1 | 902.0 | 1,005.8 | 1,070.1 | 1,110.3 | 1,135.9 | 1,152.6 | 1,164.0 | 1,172.1 |
| 100× | 456.3 | 734.2 | 905.3 | 1,013.9 | 1,085.0 | 1,132.0 | 1,164.3 | 1,187.9 | 1,206.0 | 1,221.0 |

In the first decade the bootstrap dominates, so more mining changes supply only a little: 100× work raises A's year-10 supply by 4.5%. The tail matters after the bootstrap. At 100× work A's tail is 37.8 XPI per block, about 9.9 million XPI a year.

If XPI really traded at 2 dollars from launch, the bootstrap would pay for about 400 times the launch fleet. The 100× row is therefore closer to what a 2-dollar price would bring than the flat row. At 400× work A's tail is 75.6 XPI per block, still below `T_max`.

Two effects are left out of these tables. Blocks are assumed to arrive exactly every 120 seconds. When mining grows fast, ASERT lags and blocks come early, and because the bootstrap is paid by height, it then runs ahead of the calendar. Second, the genesis difficulty can be wrong. Roughly: if the real launch fleet is 10 times larger than assumed, ASERT (two-day half-life) takes about 1.7 days and 4,565 blocks to come within 2× of the right difficulty, paying 0.43% of `R_0` (about 6.8 million XPI) in that time instead of over the 6.3 days those blocks should take. If the fleet is 10 times smaller, blocks start 10 times slow, and the first 1,221 blocks take about 6.3 days instead of 1.7.

## Burn sensitivity

Burns reduce circulating supply one for one. Recommended set, steady external burn budget at 2 dollars per XPI, net million XPI:

| Work | Burn budget per year | XPI burned per year | Year 4 | Year 10 |
| --- | --- | --- | --- | --- |
| flat | 0 dollars | 0 | 1,000.1 | 1,454.7 |
| flat | 1 million dollars | 0.5 million | 998.1 | 1,449.7 |
| flat | 10 million dollars | 5 million | 980.1 | 1,404.7 |
| flat | 100 million dollars | 50 million | 800.1 | 954.7 |
| 100× | 0 dollars | 0 | 1,011.6 | 1,520.0 |
| 100× | 1 million dollars | 0.5 million | 1,009.6 | 1,515.0 |
| 100× | 10 million dollars | 5 million | 991.6 | 1,470.0 |
| 100× | 100 million dollars | 50 million | 811.6 | 1,020.0 |

After the bootstrap, supply stays level when burns match the tail. At 2 dollars that takes 1.99 million dollars a year of burns at launch work, 6.29 million dollars at 10× work and 19.88 million dollars at 100× work.

Everyday fees burn very little. At the rescaled minimum fee (1,000 atoms per byte), half of which is burned, 250-byte payments burn 4,566 XPI a year at 100,000 a day, 45,656 at a million a day and 456,562 at ten million a day. Supply is set by the subsidy and by deliberate burns (`IS_BURN` outputs, burn-to-speak, the parabolic block burn floor under load), not by ordinary fees.

## The money limit

**No amount comes near 2^62.** For the recommended set:

| Quantity | Largest value | Share of 2^62 |
| --- | --- | --- |
| `R_0` (the largest stored amount) | 1,572,864,000 XPI | 34.1% |
| Largest subsidy in one block (`B_0 + T_max`) | 1,620.96 XPI | about 3.5 × 10^-7 |
| Worst case for 10 years: the whole reserve plus the tail at `T_max` throughout, no burns | 1.89 billion XPI | 41.0% |
| Supply after 10 years, 100× work, no burns | 1.52 billion XPI | 33.0% |
| Tail numerator `T_g² × W` at `W = 2^256 − 1` | 320 bits | inside P06's `u384` |

Every subsidy fits `u64` with large room to spare. For B the 10-year worst case is 55.7% and for C 31.9%.

**The tail can still reach the limit in the long run.** `T_min > 0`, so the tail pays something forever, and no fixed `T_max` bounds the sum over unlimited time. With nothing burned and the tail at `T_max`, A reaches 2^62 about 96 years after the bootstrap ends; B about 30 years; C about 109 years. A per-amount check alone cannot stop this. The limit therefore needs an authenticated running total.

**Recommended enforcement (C16a).** Put the native supply in `MonetaryState` and clamp the subsidy:

- `MonetaryState` replaces its 8-byte `tail_subsidy` field with `native_supply:u64`, called `M_n`. The record stays 56 bytes at genesis and 88 bytes after. The old field was only a checked copy of `F(parent_work)`: P06 already recomputes the tail from the authenticated parent work and rejects a mismatch. `prev_work` stays.
- `M_n` is the native value of every coin that exists after the parent block, including the parent's coinbase outputs that enter the UTXO set one block later. Genesis sets it to the native value of the genesis block's spendable outputs: zero for V2 mainnet, or the imported total in a V1-to-V2 migration profile.
- Issuance step `n` pays `S_n = min(B_n + T_n, MAX_MONEY − M_n)`. The bootstrap reserve still falls by `B_n`; any part the clamp removes is never issued.
- After the block, `M_(n+1) = M_n + S_n − B − U − Burn_explicit`, the net change C16 already defines (minus any other destruction a rule adds, such as the daemon's expired-coin sweep). It can never exceed `MAX_MONEY`, because everything after `S_n` is subtracted.
- A spendable native output above `MAX_MONEY` is invalid on sight, before any input is looked up. This replaces ABC's `MoneyRange` for V2.

Because ordinary transactions only move coins that exist, every sum of real coins is at most `M_n`, which is at most 2^62. The clamp demonstration in the reference shows the last steps exactly: with the tail at `T_max`, a block with 60,480,000,000 atoms of room pays exactly that, and the next pays zero.

When the clamp binds, the chain behaves like the paper's long-run equilibrium: new issuance only replaces what is burned. Mining is still paid by fees and by the room each block's burns open up.

**Why count net supply, not total ever issued.** A cap on total issuance would end the tail for good once reached. For A at flat work that is about 3,060 years away, but at `T_max` only 96. Counting coins that still exist protects 64-bit arithmetic just as well (burned coins cannot be added to anything) and keeps paying for security. The owner should confirm this reading of "lifetime money limit".

**Alternative enforcement.** Append `native_supply` instead of replacing the cached tail: the record becomes 64 and 96 bytes, and every size and preimage length that mentions 56, 88, 130 or 162 bytes changes. Replacing the redundant field touches fewer documents and no wire sizes.

## Constants denominated in atoms (10^6 to 10^9)

Each is multiplied by 1,000, so its value in XPI is unchanged.

| Constant | Where | Old (10^6 atoms per XPI) | New (10^9 atoms per XPI) | XPI | At 2 dollars | At 2,000 dollars |
| --- | --- | --- | --- | --- | --- | --- |
| `MIN_FEE_PER_KB` | C14b, P05 | 1,000 atoms/kB (1 atom/byte) | 1,000,000 atoms/kB (1,000 atoms/byte) | 0.000001/byte | 0.0005 dollars per 250-byte payment | 0.50 dollars per 250-byte payment |
| Fee examples, 200–2,000-byte transactions | P06, rationale, script ABI | 200–2,000 atoms | 200,000–2,000,000 atoms | 0.0002–0.002 | 0.0004–0.004 dollars | 0.40–4 dollars |
| Coinbase byte charge `K` (about 250 bytes) | P05 | about 250 atoms | about 250,000 atoms | 0.00025 | 0.0005 dollars | 0.50 dollars |
| `DUST_LIMIT` (working value; no mainnet value is in the spec) | C14c, P05 | 546 atoms | 546,000 atoms | 0.000546 | 0.0011 dollars | 1.09 dollars |
| Token output burn `2 × DUST_LIMIT` per token output | C14a | 1,092 atoms | 1,092,000 atoms | 0.001092 | 0.0022 dollars | 2.18 dollars |
| Block burn floor shifts `S_linear`, `S_quad` | C25, P05 | not chosen | not chosen; calibrate in 10^9 atoms (an existing value moves down by 10, which is ×1,024) | | | |
| Avalanche stake dust (`PROOF_DUST_THRESHOLD`) | daemon policy | 10,000,000,000 atoms | 10,000,000,000,000 atoms | 10,000 | 20,000 dollars | 20 million dollars |
| Avalanche minimum quorum stake | daemon policy | 1,000,000,000,000 atoms | 1,000,000,000,000,000 atoms | 1,000,000 | 2 million dollars | 2 billion dollars |
| Cleaning-crew bounty per swept coin (`CLEANING_CREW_BASE_REWARD_ATOMS`) | daemon only | 2,000 atoms | 2,000,000 atoms | 0.002 | 0.004 dollars | 4 dollars |
| Visible wallet decimals | P06, script ABI | 2 shown, 4 hidden | 2 shown, 7 hidden | | | |
| Atoms per displayed cent (0.01 XPI) | P06 | 10,000 | 10,000,000 | | | |

**A question for the owner.** `MIN_FEE_PER_KB` and `DUST_LIMIT` are consensus *minimums*, frozen at genesis: a later policy can raise the working value but nothing can lower it without a hard fork. Rescaled, they cost 0.50 dollars per payment and 1.09 dollars per output if XPI reaches 2,000 dollars. Keeping their old atom counts (1 atom per byte, 546 atoms) would make them 1,000 times cheaper in XPI: negligible at 2 dollars, with policy carrying the working value, and still reasonable at 2,000 dollars. That matches the reason for 9 decimals. This note rescales them as instructed and leaves the choice open.

The stake dust and quorum values are Avalanche policy, not consensus, and can change in any release. The old values were ABC's defaults read as atoms (ABC's comment gives the quorum as 10 billion XEC); the rescale keeps them at 10,000 and 1,000,000 XPI.

The development profile and the private-testnet fixtures keep their atom values; only the XPI equivalents in their text change.

## Daemon code changes (not made here)

Another lane owns `daemon/lotusd`. These changes follow from this note, against `phase6-legacy`:

1. **`src/consensus/amount.h`**: set `COIN = 1,000,000,000 * SATOSHI` for V2 and `MAX_MONEY = (int64_t{1} << 62) * SATOSHI`. Today `COIN` is 10^8 while the XPI display unit is 10^6 (`src/consensus/amount.cpp`), so every `COIN`-scaled constant is already wrong for XPI. Update `Currency XPI` to `{10^9, 1, 9, "XPI"}` and its comment.
2. **Overflow at 2^62**: `MAX_MONEY + MAX_MONEY` is 2^63, one past `INT64_MAX`. `avalanche/proof.cpp` has `static_assert(MAX_MONEY <= INT64_MAX / 2)`, which fails at exactly 2^62 (`INT64_MAX / 2 = 2^62 − 1`), so the build will stop there. Use checked addition (`Amount::CheckedAdd`) or compare against `MAX_MONEY − sum` before adding in `consensus/tx_check.cpp`, `consensus/tx_verify.cpp`, `avalanche/proof.cpp` and `avalanche/treasury.cpp`.
3. **`Proof::amountToScore`**: `100 * amount / COIN` must fit `uint32_t`; at 2^62 it is 4.6 × 10^11 and `100 * MAX_MONEY` overflows `int64_t`. Choose a new score scale (for example `amount / COIN`, which still exceeds `uint32_t` above 4.29 billion XPI, so clamp or widen) and update `avalanche/test/proof_tests.cpp`.
4. **`PROOF_DUST_THRESHOLD = 100 * COIN`** and **`AVALANCHE_DEFAULT_MIN_QUORUM_STAKE`**: set to 10,000 XPI and 1,000,000 XPI in atoms explicitly, so they no longer depend on `COIN`.
5. **`src/lotus_v2/monetary.{h,cpp}`**: replace the `tail_subsidy` cache with `native_supply`; derive the paid tail from `prev_work` only; clamp `subsidy = min(bootstrap + tail, MAX_MONEY − native_supply)`; update `native_supply` by `spendable_supply_delta`; reject a parent with `native_supply > MAX_MONEY`; change `ValidateProfile`'s `min_fee_per_kb == 1000` to the rescaled 1,000,000 (or the owner's alternative). `CLEANING_CREW_BASE_REWARD_ATOMS` in `src/lotus_v2/sparse_state.h` becomes 2,000,000.
6. **State encoding and checks**: `EncodeMonetaryState`/`DecodeMonetaryState`, the tail-cache checks in `src/lotus_v2/block.cpp` and `block_transition.cpp`, genesis initialization (`InitializeMonetaryGenesis` sets `native_supply` to the genesis spendable total), fast-sync/snapshot admission, and undo restoration.
7. **Chain params** (`src/kernel/chainparams.cpp`): give each V2 network an explicit monetary profile with the signed-off `k_boot`, `R_0`, `T_g`, `W_g`, `T_min`, `T_max`; set the mainnet genesis target to the signed-off bits (recommended `0x1a280830`); remove the placeholder genesis's `50 * COIN` output (P02 requires zero native issuance) and the legacy `GetBlockSubsidy` halving path for V2.
8. **Policy and wallet**: `DUST_RELAY_TX_FEE`, default relay/min fee rates and wallet fee defaults expressed in `COIN` or atoms; RPC amount formatting (9 decimals).
9. **Tests and fixtures**: `src/test/lotus_v2_tests.cpp`, `src/lotus_v2/test_*.cpp`, wallet fixtures, development-profile manifests and their digests, and the reference package's `MonetaryState` and vectors once the field change is signed off.

## What this does not establish

- No price. 2 dollars is a calibration point; the market sets the price.
- No measured hash rate, power or cost. All four are estimates; measure the kernel first.
- No launch fleet size. 1,000 GPUs is an assumption. It sets the genesis difficulty, and in A the long-run tail.
- No simulation of price, demand, mining response or timestamp behaviour. P06's incentive and timestamp analysis, and the paper's simulation checklist, are still required before freeze.
- No decision on the burn-floor shifts, `E_min`, coinbase maturity or the other P05 constants.

## Reproduce

From the repository root, with the standard library only (about two seconds):

```sh
PYTHONPATH=tools/lotus-v2-reference python3 -m lotus_v2_reference.calibration
PYTHONPATH=tools/lotus-v2-reference python3 -m unittest tools/lotus-v2-reference/tests/test_calibration.py
```

The module is `tools/lotus-v2-reference/lotus_v2_reference/calibration.py`. It uses the reference package's exact bootstrap recurrence, absolute tail and compact-target codec. Change `CostModel` or a `Candidate` to try other inputs.
