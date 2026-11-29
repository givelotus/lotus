# Lotus V2 initial issuance recommendation

## 10× working variant

The requested 10× variant scales both starting rewards and the bootstrap reserve at the existing six-decimal denomination. It is the working variant for private evaluation. Shift 22, 120-second spacing and the work-responsive rule carry over. Genesis itself issues zero.

| Parameter | XPI | Atoms |
| --- | ---: | ---: |
| First bootstrap payment | 490,000 | 490,000,000,000 |
| Bootstrap reserve | 2,055,208,960,000 | 2,055,208,960,000,000,000 |
| Genesis tail per block | 75,000 | 75,000,000,000 |
| First gross subsidy | 565,000 | 565,000,000,000 |

At steady genesis work the integer reference yields 534.780B XPI by year 4, 1.15546T XPI by year 10, 2.33362T XPI by year 30, and 3.19086T XPI by year 60. The ongoing reward makes up about 25.36% of cumulative issuance at year 30 and pays 19.7235B XPI per year at steady genesis work. The split and crossover are effectively the same as in the unscaled case, up to integer rounding. The on-chain atom amounts and their relation to fixed-value thresholds change. Before freezing the mainnet monetary profile, reconcile fixed atom values for minimum fees, dust, staking and payouts, and verify large amount and aggregate calculations in the daemon, Chronik and SDKs. The reference accepted zero genesis issuance and the exact first-block subsidy. It returned 37,500, 75,000 and 150,000 XPI per block at ¼×, 1× and 4× genesis work respectively. Mainnet parameters remain pending.

### Supply and integer headroom

At 1,000,000 atoms per XPI, the maximum single unsigned 64-bit value is 18,446,744,073,709.551615 XPI. The bootstrap reserve uses 11.14% of that field. The maximum signed 64-bit value is 9,223,372,036,854.775807 XPI. The proposed P06 individual-amount limit is 4,611,686,018,427.387904 XPI (2^62 atoms). The permanent tail gives gross issuance no fixed ceiling. Net supply depends on issuance and burns.

With two-minute blocks and no burns, approximate crossing times for a chain-wide total are as follows. The work multiplier is held constant from block 2. The estimates use the geometric reserve calculation and the absolute tail.

| Sustained work | Gross issuance crosses signed 64-bit | Gross issuance crosses unsigned 64-bit |
| --- | ---: | ---: |
| 1× genesis work | 363.4 years | 831.1 years |
| 4× genesis work | 181.7 years | 415.5 years |
| 100× genesis work | 37.3 years | 83.2 years |
| 10,000× genesis work | 4.4 years | 8.9 years |

The frozen daemon's coin statistics index stores aggregate spendable and unspendable amounts in signed 64-bit `Amount` fields. Qualify checked wide aggregates and their disk and API encodings for supply, balances across many outputs, and cumulative flow. JavaScript's safe integer limit is only 9,007,199,254.740991 XPI when representing atoms, so SDK and explorer aggregate paths need exact integers or decimal strings. Treat consensus encoding of a single large reward separately. At the 75,000 XPI anchor, the unclamped per-block tail can exceed the proposed 2^62-atom output bound at roughly 3.78 × 10^15 times genesis work and its current unsigned 64-bit state field at roughly 6.05 × 10^16 times genesis work. P06 has no adopted rule for either boundary. Test the amount and entitlement boundaries before genesis freeze. [P06 amount and tail bounds](../../docs/lotus-v2/decisions/issuance-and-time.md)

## Unscaled comparison

Use the rounded slower schedule as the proposed mainnet monetary candidate for private reference and daemon parity work. It rewards mining over a longer period, gives the ongoing reward meaningful weight from block 1, and uses less gross issuance by year 60 than the higher-tail cases at constant genesis work. The proposal is open for an owner decision. The November 18 starting values and the release testnet profile retain their separate status. [P06 decision packet](../../docs/lotus-v2/decisions/issuance-and-time.md)

| Initial parameter | XPI | Consensus quantity |
| --- | ---: | ---: |
| Genesis issuance | 0 | 0 atoms |
| Bootstrap decay shift | | 22 |
| Bootstrap reserve | 205,520,896,000 | 205,520,896,000,000,000 atoms |
| First bootstrap payment | 49,000 | 49,000,000,000 atoms |
| Genesis tail anchor | 7,500 per block | 7,500,000,000 atoms per block |
| First block gross subsidy | 56,500 | 56,500,000,000 atoms |

Keep the existing work-responsive tail formula and the 120-second target spacing. Genesis work remains a distinct profile decision. At steady work equal to the approved genesis anchor, the tail pays 1,972,350,000 XPI per year. The bootstrap reserve half-life is about 11.05 years. At approximately 262,980 blocks per year, 90% is disbursed by year 36.72. The ongoing amount first meets or exceeds the per-block bootstrap around year 29.94 at genesis work, year 18.88 at 4× work, and year 40.99 at ¼× work. The alternate-work cases start after block 1.

## Gross issuance at constant genesis work

| Horizon | Gross issued | Ongoing share of gross issuance | Bootstrap reserve remaining |
| --- | ---: | ---: | ---: |
| Year 4 | 53.478B XPI | 14.75% | 159.932B XPI |
| Year 10 | 115.456B XPI | 17.08% | 109.788B XPI |
| Year 30 | 233.362B XPI | 25.36% | 31.330B XPI |
| Year 60 | 319.086B XPI | 37.09% | 4.776B XPI |
| Year 100 | 402.367B XPI | 49.02% | 0.389B XPI |

Calculated with the P06 reference's integer bootstrap recurrence and exact square root formula for the ongoing reward. Gross issuance precedes burns, underclaims, and allocation to payout recipients.

## Why this candidate

- The original higher bootstrap runs down 90% of the reserve by year 9.18 and starts with a 378 XPI tail. The longer window in this proposal better fits the goal of giving people time to join across many markets. Early users who do not mine still need practical ways to earn or acquire XPI.
- Compared with the 12,042 XPI moderate tail, the proposal issues about 46.5% less in the first four years, issues about the same gross total by year 30, and issues about 2.7% less by year 60 at constant genesis work. The cost of this choice is a smaller launch subsidy and smaller ongoing mining budget after the bootstrap tapers.
- Replaying the rounded candidate on the 24 held-out model worlds gave 46.16% median final activity and passed the provisional modeled settlement gate in 21 worlds. The moderate tail gave 46.41% and passed in 21. The 22,629 XPI larger tail gave 50.75% and passed in 20. These are sensitivity checks for planning. The outcomes depend on the supplied rollout, demand, work and fee assumptions. [Simulation report](../../../lotus-release-artifacts/v2/global-adoption-simulation-20261129/report.html)
- Prioritize merchant acceptance, cash-out, repeat payments and a small printed Lotusnotes trial in the rollout. Keep settlement inexpensive under load and make the case for expansion market by market. [Gameplan draft](../../web/lotus-net/app/pages/gameplan.vue)

## Decision and qualification

Settle the base amounts and shift as one mainnet design decision. Retain the unscaled and moderate-tail cases for comparison. Before genesis freeze, check profitability and time to first spendable payout for small miners under explicit price, work, fee and energy assumptions, and verify the approved formula end to end in block assembly, validation, state commitments, alternate-branch replay and Chronik. Genesis work, payout rules and public launch remain separately gated.
