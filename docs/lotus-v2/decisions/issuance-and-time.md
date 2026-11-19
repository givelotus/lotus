# Issuance, clocks and Avalanche-controlled payouts

Decision packet P06. **Candidate structural formulas specified for D10** (additive continuous bootstrap $B_n$ + adaptive work-responsive tail $T_n$ from Block 1, backed by the canonical 56-byte `MonetaryState` record in [P02](commitments-and-state.md)); **$k_{\text{boot}} = 20$, $B_0 = 150{,}000$ XPI, $R_0 = 2^{20} B_0$ and $T_g = 378$ XPI are approved as starting values that may change (owner decision 2026-11-18, [launch plan](../../../daemon/audit/launch-plan.md)); $W_g$ keeps its recommended value awaiting sign-off ([issuance calibration](../research/plans/lotus-v2-issuance-calibration.md)); economic simulation remains open before genesis freeze**. D05's identity model is selected: a token ID equals the root of its mint scripts; the lifecycle requirements below still need acceptance. D11 selects Avalanche-controlled payouts using Bitcoin ABC machinery; treasury contracts and protocol faucet state are excluded. This packet does not amend the monetary paper; it defines the exact integer candidate mechanics and the simulation evidence needed to freeze their constants.

Monetary index convention: issuance step `n >= 0` means block height `n + 1`; genesis commits the initial state without advancing any recurrence. See P02's genesis/indexing rule.

## Token identity recommendation

Use program-derived identity as in C15/P01: `TokenID=mint_root`, nonzero, where mint_root is a branch root over the token's mint scripts. This identifies an immutable mint policy, not a unique invocation or organization. Two issuers wanting different assets with otherwise identical code must include distinct committed constants in their programs. A script constructor should make that discriminator explicit. Holder authorization and transfer-policy preservation remain separate obligations.

What the chain shows of a mint policy is only the leaves that have been used; C11 makes no claim about the others. A property of the policy, such as a cap or the absence of a backdoor leaf (including a leaf that holds an unassigned `OP_SUCCESS_N` byte), holds only for someone who has the complete tree and recomputes its root. Indexers must not infer a token's policy from the mints they observe. A TokenID does not include the ChainID: the same ID names a token on every network and on both sides of a chain split, and an anchor coin that predates a split can be consumed once on each side. Wallets, indexers and registries key tokens by `(ChainID, TokenID)`.

A supply cap requires an authenticated cumulative state or an exclusively consumed initial allocation/authority; a stateless repeated signature check does not remember past issuance. A one-time mint requires consumption of its unique anchor, and checks the asset-specific delta. New certificates do not revoke old ones. Accept this identity model only after reviewing these lifecycle requirements; the historical outpoint-derived design must then be marked superseded rather than left as another valid interpretation.

## Denomination and recommended genesis scale (`1 XPI = 10^6 atoms`)

- **Denomination (`1 XPI = 10^6 atoms`, 6 decimal places):** Consensus amounts (`value:u64`, `bootstrap_reserve:u64`, `tail_subsidy:u64`) are integer **atoms** where $\text{1 XPI} = 1{,}000{,}000\text{ atoms}$ ($10^6$). Standard wallet UIs display **2 decimal places (`1.00 XPI`, like dollars and cents)** and hide the lower 4 sub-cent decimal places (`0.00_0000`) by default. Ordinary transaction fees ($\sim 200\text{--}2{,}000\text{ atoms} = 0.0002\text{--}0.0020\text{ XPI}$) therefore sit entirely inside the hidden sub-cent precision as invisible rounding dust to human users, while consensus still has $10{,}000$ integer ticks per `0.01 XPI` for smooth parabolic fee-burn accounting ([P05](resources-and-parameters.md)) and micro-stamps.
- **Genesis scale (approved 2026-11-18 as starting values: $k_{\text{boot}}$, $B_0$, $R_0$, $T_g$; $W_g$ still recommended):** the [issuance calibration](../research/plans/lotus-v2-issuance-calibration.md) derives these values from the owner's goals of about 100 billion XPI after 4 years and a miner breaking even at about 2 cents per XPI, using the paper's reference-equilibrium method. Its inputs (discrete-GPU hash rate, power, hardware cost, electricity, launch fleet) are labelled estimates; the only measured input is a V2 hash rate of 2.24 GH/s on an Apple M5 Max GPU.
  - **Initial bootstrap subsidy ($B_0$):** $B_0 = 150{,}000\text{ XPI/block} = 150{,}000{,}000{,}000\text{ atoms/block}$.
  - **Total bootstrap reserve ($R_0 = M_{\text{boot}}$):** $R_0 = 2^{20} \cdot B_0 = 157{,}286{,}400{,}000\text{ XPI} = 157{,}286{,}400{,}000{,}000{,}000\text{ atoms}$. With flat work and no burns, about 100 billion XPI exist after 4 years and 145 billion after 10.
  - **Genesis work ($W_g = W_{-1}$):** genesis target bits `0x1a280830`, giving $W_g = 1{,}800{,}000{,}641{,}450{,}944$, the expected work of an assumed launch fleet of 1,000 high-end GPUs (about 15 TH/s) in one 120-second block.
  - **Genesis tail ($T_g = T_0$):** $T_g = 378\text{ XPI/block} = 378{,}000{,}000\text{ atoms/block}$. At $W_g$ the tail alone pays the miner's 50% share (D11) just enough to cover the estimated power and hardware cost of that fleet at 2 cents per XPI. The bootstrap is paid on top, so at launch a miner breaks even at about 0.005 cents per XPI.
  - **No tail bounds:** the tail has no floor and no ceiling. It follows work in both directions: a quarter of the genesis tail at $W_g / 16$, 32 times it at $1024\,W_g$.
  - Block 1 has gross entitlement $S_0 = B_0 + T_g = 150{,}378\text{ XPI}$ before resource deductions. The finite bootstrap reserve does not bound cumulative tail issuance, and no consensus rule caps supply. Over any finite time, work bounds it; see [the issuance bound](#per-amount-limit-and-the-issuance-bound-c16a) below.

## Additive block subsidy from Block 1: $S_n = B_n + T_n$

Lotus v2 specifies a single smooth, **additive block subsidy** active from Block 1, with **no 4-year halving cliffs and no piecewise regime switch**:

$$S_n = B_n + T_n$$

where $B_n$ (`u64` atoms) is the height-decaying bootstrap issuance drawn from the unissued bootstrap reserve $R_n$, and $T_n$ (`u64` atoms) is the work-responsive adaptive tail subsidy. Both $R_n$ and $T_n$ are carried in the canonical 56-byte `MonetaryState` record (`bootstrap_reserve:u64 || tail_subsidy:u64 || prev_work:u256 || ema_block_cost:u64` in [P02](commitments-and-state.md)) and known before choosing issuance step $n$'s timestamp or nonce.

### Telescoping bootstrap reserve recurrence ($R_n$, `u64` atoms)

Instead of evaluating a floating-point exponential or storing a separate fractional fixed-point accumulator, `MonetaryState` tracks the remaining unissued bootstrap reserve $R_n$ (`u64` atoms), initialized at genesis to $R_0 = M_{\text{boot}} = 2^{20} \cdot B_0$ (recommended $157{,}286{,}400{,}000{,}000{,}000\text{ atoms}$). At each issuance step $n$, with decay shift $k_{\text{boot}} = 20$ ($2^{20} = 1{,}048{,}576$ blocks $\approx 4.00$ years exponential mean lifetime $\tau$ at 2-minute blocks, about half Bitcoin's $\tau = 21\text{M}/50 = 420{,}000$ ten-minute blocks $\approx 7.99$ years; continuous half-life $\tau \ln 2 \approx 2.76$ years against Bitcoin's 4-year halving interval; $k_{\text{boot}} = 21$ would match Bitcoin within 0.3%):

$$B_n = \begin{cases} 0 & \text{if } R_n = 0 \\ \max\!\big(1,\, R_n \gg 20\big) & \text{if } R_n > 0 \end{cases}, \qquad R_{n+1} = R_n - B_n$$

This integer recurrence satisfies four foundational properties:

1. **Zero division / zero floating-point:** Every block's bootstrap emission is a pure unsigned bit-shift `R_n >> 20` (clamped to at least `1` atom while $R_n > 0$) and a checked `u64` subtraction.
2. **Exact telescoping conservation:** Because $B_n = R_n - R_{n+1}$ and $B_n \ge 1$ whenever $R_n > 0$, the sequence strictly decreases to $0$ in finite steps and telescopes to the exact atom:
   $$\sum_{n=0}^{\infty} B_n = \sum_{n=0}^{\infty} (R_n - R_{n+1}) = R_0 = M_{\text{boot}}$$
   No fractional fixed-point state is required and no rounding dust is ever lost or created; once $R_n = 0$, $B_n = 0$ permanently.
3. **Homomorphic scale invariance:** While $R_n \ge 2^{k_{\text{boot}}}$, both the bootstrap recurrence $B_n = R_n \gg k_{\text{boot}}$ and the absolute tail $T_{n+1} = \text{isqrt}(\lfloor T_g^2 W_n / W_g \rfloor)$ are **homogeneous of degree 1 in currency units** (scaling initial parameters $R_0, T_0 \mapsto \lambda R_0, \lambda T_0$ scales all block rewards by $\lambda$ up to integer floor rounding) and **homogeneous of degree 0 in work units** (rescaling $W_n \mapsto c W_n$ cancels identically in $W_n / W_g$).
4. **Long-run supply equilibrium:** Because $\sum_{n=0}^{\infty} B_n = R_0$ is strictly finite, long-run net issuance per block is governed by $\Delta M_n = T_n - \text{Burn}_n$ (where $\text{Burn}_n$ is the sum of mandatory native fee burns `B`, any coinbase underclaim `U`, and explicit `IS_BURN` outputs under `C16`), so total circulating supply stabilizes smoothly where per-block burns match the adaptive tail $T_n$. If burns never catch up, supply keeps growing by $T_n$ per block, which work sets; nothing in consensus stops issuance (C16a, below).

### Absolute adaptive tail

The genesis-anchored formula is the candidate tail rule; its derivation is in the [absolute reward review](../research/plans/lotus-v2-absolute-reward-research.md). It supersedes the recurrent tail formula; bootstrap scheduling, genesis native issuance (zero), fee/burn accounting and the one-block lag retain their defined rules. This selects a formula, not numerical mainnet constants or economic acceptance.

Immutable profile parameters are `genesis_tail` ($T_g$, an in-range `u64` amount) and `genesis_work` ($W_g$, positive `u256` per-block work from the genesis target). Define version 1:

```text
F(work) = isqrt((T_g * T_g * work) // W_g)
T_n = F(W_(n-1))
S_n = B_n + T_n
T_(n+1) = F(W_n)
```

For issuance step `n` (height `n+1`), derive `W_(n-1)` from the authenticated parent header target. The current candidate's validated target gives `W_n`; it affects the next payment. A cached parent tail is never the formula input, and the parent is never substituted for a missing genesis anchor. At height 1, `F(W_g)=T_g` exactly.

Calculate the numerator as a checked mathematical `u384` integer, divide with floor rounding, then apply exact integer square root. There is no floor and no ceiling: the result is not clamped. Require `0 < W_g < 2^128` (so that P05's subsidy-index radicands fit `u384`), positive input work, `0 < T_g`, and `max(1, R_0 >> k_boot) + T_g <= MAX_MONEY = 2^62` (C16a), so that block 1's subsidy is in `MoneyRange`. Zero work/anchors are invalid. Bind anchors and formula version 1 into the validation profile digest and manifest identity. Changing either anchor or formula requires explicit profile migration; incompatible existing homes fail closed and are not reset automatically.

The numerator `T_g * T_g * work` needs more than 256 bits at the largest work: at `T_g = 378 XPI` and work `2^256 - 1` it is 313 bits, and the quotient `T_g * T_g * work // W_g` alone can pass 256 bits. A 256-bit implementation must therefore either prove that its inputs cannot reach that range or compute exactly as above; the result must equal the exact integer formula for every valid input.

**Open: a tail above `u64`.** With no ceiling, the tail at work $W$ is about $T_g\sqrt{W / W_g}$. For the approved values it passes `MAX_MONEY` at about $1.5 \times 10^{20}$ times the genesis work and the `u64` range of `tail_subsidy` at about $2.4 \times 10^{21}$ times it (Bitcoin's work per block today is about $3.3 \times 10^8$ times this genesis work, a tail of about 6.9 million XPI). This packet does not yet say what happens there: how `tail_subsidy`, $S_n$ and the coinbase entitlement are widened, and how an entitlement above `MAX_MONEY` is paid within per-output `MoneyRange`. A checked-overflow rejection would be a supply cap by another name. The reference model rejects a tail or subsidy that does not fit `u64` as a placeholder; that rejection is not a rule of this packet. The `tail_subsidy:u64` field of P02's `MonetaryState` is part of the same item ([constants audit](../research/plans/lotus-v2-constants-audit.md) X16).

Retain the 56-byte monetary envelope for this adoption. `tail_subsidy` and `prev_work` are checked redundancy: accepted parent state must have `prev_work` equal to authenticated parent work and `tail_subsidy == F(parent_work)`. Post-state stores `F(W_n)` and `W_n`. Reserve, EMA and UTXO transitions still require exact branch restoration on reorg; tail can be recomputed from the new authenticated parent. Schema removal is a separate decision.

Rounding differs from the superseded recurrence. With anchors 100/10, works 11 then 10 yield absolute tails 104 then 100, while the recurrence yields 104 then 99. Absolute evaluation removes terminal-tail history dependence; cumulative issuance still depends on work history.

The toy development fixture explicitly uses anchors 200/9. The independently tested private manifest uses 1000000/2. These are separate profiles and neither selects a mainnet anchor. Native manifest schema 2 explicitly records formula version 1 and both anchors; schema 1 is rejected. Simulation must use these exact integer rules with P04 ASERT and P05 accounting before constants are frozen.

## Per-amount limit and the issuance bound (C16a)

Recommended, awaiting owner sign-off (owner decision 2026-11-11). `MAX_MONEY = 2^62` atoms, about 4.61 trillion XPI and half the signed 64-bit range, replaces the `MAX_MONEY = 21000000 * COIN` inherited from Bitcoin ABC. With ABC's `COIN = 10^8` that old limit is $2.1 \times 10^{15}$ atoms (2.1 billion XPI), which the recommended issuance would pass in under 20 days.

- **Amounts, not supply.** `MoneyRange` bounds each native output value, fee and stake amount. A spendable native output above `MAX_MONEY` is invalid on sight, before any input is resolved. `MonetaryState` keeps no supply total, and no rule caps or clips the subsidy: nothing can stop issuance.
- **Checked sums.** Two amounts of `MAX_MONEY` add to $2^{63}$, one past `INT64_MAX`. Every sum of native amounts uses checked arithmetic and rejects on overflow, as defence in depth.
- **Work bounds the total.** $\sum B_n = R_0$ exactly and the tail has no cap, so no parameter bounds total issuance. If no block's work exceeds $W$, gross issuance after $Y$ years with nothing burned is at most $R_0 + 262{,}980 \cdot Y \cdot F(W)$. For the approved values ($R_0 = 157{,}286{,}400{,}000$ XPI, $T_g = 378$ XPI):

  | Sustained work | Tail per block | Total after 1,000 years | Share of $2^{62}$ | Crosses $2^{62}$ |
  | --- | --- | --- | --- | --- |
  | $W_g$ | 378 XPI | 0.26 trillion XPI | 5.6% | after 44,810 years |
  | $1{,}024\,W_g$ | 12,096 XPI | 3.34 trillion XPI | 72% | after 1,400 years |
  | about $2{,}008\,W_g$ | 16,938 XPI | 4.61 trillion XPI | 100% | after 1,000 years |
  | $3.3 \times 10^8\,W_g$ (Bitcoin's work per block today) | 6.87 million XPI | 1,806 trillion XPI | 39,000% | after 2.5 years |

  One block's tail reaches `MAX_MONEY` only at about $1.5 \times 10^{20}$ times the genesis work.
- **Beyond that.** The tail pays something at any positive work, so no fixed parameters keep the sum inside 64 bits for all time, and at sustained high work it leaves 64 bits within years. Non-consensus supply totals (UTXO-set statistics, indexers) should saturate or use 128-bit integers.

The [issuance calibration](../research/plans/lotus-v2-issuance-calibration.md) gives the bound for every candidate set.

## Bootstrap clock comparison and why height-based telescoping was selected

| Choice | Deterministic implementation requirement | Incentive and conservation behavior |
| --- | --- | --- |
| **Height-based telescoping reserve (selected candidate)** | `B_n = max(1, R_n >> 20)` when `R_n > 0`, `R_{n+1} = R_n - B_n` (`u64` state) | Exact conservation $\sum B_n = R_0$; zero direct reward from manipulating block timestamps; pure integer bit-shift |
| Current-header timestamp decay | Exact function of time and origin, overflow/large-gap bounds | A smaller permitted timestamp can increase current reward while moving future difficulty costs to later miners; does not telescope without separate cap |
| Parent-derived timestamp decay | Exact lag and ancestor definition | Removes the current miner's direct control of its own decay input, but does not prove honest timestamps or eliminate influence on future rewards |

The height-based telescoping reserve recurrence is selected as the candidate rule because it guarantees exact conservation ($\sum_{n=0}^{\infty} B_n = R_0$), requires only a single `u64` word (`bootstrap_reserve`) in `MonetaryState`, and prevents miners from directly inflating their current block's bootstrap emission by manipulating timestamps.

## Timestamp incentive objective and limits

The stated goal is a miner preferring a fresh, accurate timestamp at discovery. Use expected discounted profit for a miner able to vary hash allocation as the principal objective; also report the fixed-share special case. Include native reward, collectible fees, costs, orphan/eligibility risk, withheld blocks, timestamp granularity, and how later difficulty/reward effects accrue to that miner. Quantify the deviation benefit against honest-clock reporting over the same feasible history and horizon.

A narrow information limitation is already clear: chain bytes alone do not reveal the physical discovery time. The same valid header history can be observed after different real-time discovery/delivery histories. Thus a deterministic function of those bytes cannot *certify* exact discovery time. This does not prove approximate truthful incentives impossible under a specified network/clock model; it explains why such a claim needs assumptions beyond the reward equation.

Do not optimize reward/work over arbitrary independent difficulties. Difficulty is a function of permitted ancestor timestamps and the exact ASERT algorithm. Compare feasible timestamp histories and complete discounted outcomes. Current reward may depend on current/parent state while future work/reward effects accrue partly to other miners. A mobile miner's incentives cannot be inferred from a permanent 100%-share miner or a fixed-hashrate Jensen bound.

The analysis deliverable is: model/assumptions, feasible controls, honest baseline, best-response computation or a proved bound, sensitivity across miner share/discount/cost/fee regimes, and a narrowly stated conclusion. Simulations must use the exact integer ASERT and bootstrap/EMA recurrences, absolute tail and per-amount limit with checked `MonetaryState` ($R_n, T_n, W_{n-1}, E_n$) specified in P04–P06, not a continuous approximation substituted at the last step.

## Avalanche-controlled payouts (D11)

Coinbase payouts are Avalanche-controlled, using Bitcoin ABC's existing soft block-parking machinery (`ConnectTip` `ParkingPolicy`), extended to a **three-way coinbase split** (`~50% Miner / ~25% Staker Winner / ~25% Staker-Voted Treasury Winner`, exact ratios configurable in the network profile). Hard consensus treasury covenants, genesis vesting contracts, controller singleton coins and on-chain treasury state roots remain excluded; there is no protocol faucet balance or treasury field in `MonetaryState`.

The reviewed and planned integration points ([bulk pre-consensus & overlay plan](../research/plans/lotus-v2-bulk-preconsensus-and-mempool-overlays.md)) are:

- **Staker reward winner (`MSG_AVA_STAKE_CONTENDER`, target `~25%` share):** `src/avalanche/processor.*` and `StakeContenderCache` select staking-reward winners relative to the parent block (`StakeContenderId = H(prevblockhash, proofid)`). `StakingRewardsPolicy` (`src/policy/block/stakingrewards.cpp`) verifies that `vtx[0]` pays at least `STAKER_REWARD_RATIO` (default `25%`, configurable) of the net claimable block reward to a finalized winner. A share below `DUST_LIMIT` stays with the miner.
- **Staker-voted treasury payout script (`MSG_AVA_TREASURY_CONTENDER`, target `~25%` share):** Instead of the legacy hardcoded `MinerFundPolicy` whitelist (`src/minerfund.cpp`), `TreasuryContenderCache` (`src/avalanche/treasurycontendercache.*`) and `TreasuryPolicy` (`src/policy/block/treasurypolicy.*`) poll the treasury slates that stakers vote for via `MSG_AVA_TREASURY_CONTENDER` (`TreasuryContenderId = H(prevblockhash, CS(count) || outputs)`). Each staker's proof carries its vote: a weighted list of payout scripts, or empty for the network's default slate. Each node tallies the eligible stake behind each slate itself, so there is no announcement message. Mainnet and testnet have no default slate yet, so an empty vote counts for nothing there. `TreasuryPolicy` verifies that `vtx[0]` pays at least `TREASURY_REWARD_RATIO` (default `25%`, configurable) of the net claimable block reward to the finalized slate's outputs. The slate's committed outputs fix only the proportions, because the vote comes before the block's fees and coinbase are known: a block with treasury share $A$ pays output $i$ at least $\lfloor v_i A / \sum v \rfloor$, with the rounding remainder on the first output. An output that would come out below `DUST_LIMIT` (C14c) is left out and its amount goes to the first output kept; if none is kept, the share stays with the miner. A slate that is empty or has no positive value never becomes a contender.
- **Miner share (target `~50%` share):** `BuildV2CoinbaseTx` (`src/node/miner.cpp`) allocates the remaining net claimable block reward (`100% - STAKER_REWARD_RATIO - TREASURY_REWARD_RATIO`, default `50%`) to the PoW miner's `scriptPubKeyIn` in `vtx[0]->vout[0]`. If staking or treasury winners are disabled or not yet finalized for `prevblockhash`, the corresponding policy returns `true` without parking the block and the unallocated share accrues to the miner.
- **Net claimable reward basis (`C16` / `P05`):** The amount available for the `50% / 25% / 25%` split is strictly the net claimable coinbase reward after mandatory `P05` fee-burn floor deductions (`S_n + floor(G_n / 2) - U_required`, with $G_n$ and the required underclaim $U$ as in C16 and P05; explicit burns do not reduce $U$), taken for the finished coinbase with all its payout outputs. The staker and the treasury each get `floor(25 · R / 100)` of that amount $R$. The cleaning-crew bounty (C16) is not part of $R$: it goes to the miner on top of the miner's share, so a sweep still pays for itself. Payouts are carved from that net amount, never added to `S_n`.

Winner selection, treasury script voting, and pre-consensus template enforcement (`PreConsensusPolicy`, `MSG_AVA_MEMPOOL_BATCH`) remain **Avalanche soft block-parking policies** in `Chainstate::ConnectTip` (`ParkBlock` / `UnparkBlock`), never hard consensus rules. They do not become inputs to deterministic block validation, `UtxoRoot`, `MonetaryState`, or historical IBD replay. Because all three payouts (`Miner`, `Staker`, `Treasury`) are outputs of `vtx[0]` (`CoinbaseTx`), and `vtx[0]`'s outputs are pipelined into `UtxoRoot` in Block $h+1$ ([P02](commitments-and-state.md)), adding the staker and treasury outputs to `vtx[0]` changes zero bytes of `Subtree A` or `UtxoRoot` in finalized pre-consensus mempool overlays $L_k$, and peers receiving a transaction-free `tmplblock` (`Header || CoinbaseTx`) verify both `StakingRewardsPolicy` and `TreasuryPolicy` directly from `tmplblock.coinbase_tx` before connecting the block.

Reward and voting weights remain linear in admitted stake. Use a bounded active-proof table (`AVALANCHE_MAX_ACTIVE_PROOFS`) to bound operational resources; admission/eviction must be tested separately. Linearity alone does not make a top-K admission rule pooling-neutral or prove quorum security. Reuse upstream proof validation, conflict handling and winner tests, then add V2 tests for absent winners, alternative winners, staker-voted treasury rotation, restart/replay, reorgs, fee burns and coinbase resource deductions.

## Decisions to confirm before genesis freeze

Confirm token lifecycle/identity (`D05`), the Avalanche payout integration/network profile, the recommended bootstrap shift, initial monetary parameters and per-amount limit ([issuance calibration](../research/plans/lotus-v2-issuance-calibration.md)), the rule for a tail or entitlement above `u64` (open item above), a measured discrete-GPU V2 hash rate, exact integer economic simulations, and independent genesis/first-block/undo vectors. Treasury contracts are not an open architecture alternative.

---

## References

1. **[Chancellor 2026]** Shammah Chancellor, *"Adaptive PoW Monetary Policy Without Oracles: A Constructive Mechanism for Pseudo-Stability via Work-Coupled Tail Emission and Burn"*, Lotus Network Technical Paper, 2026.
2. **[Nakamoto 2008]** Satoshi Nakamoto, *"Bitcoin: A Peer-to-Peer Electronic Cash System"*, October 2008 (`https://bitcoin.org/bitcoin.pdf`).
3. **[Lundeberg 2020]** Mark B. Lundeberg, *"ASERT (`aserti3-2d`): Absolutely Scheduled Exponentially Rising Targets"*, Bitcoin Cash Specification, July 2020.
4. **[Buterin et al. 2019]** Vitalik Buterin, Eric Conner, Rick Dudley, Matthew Slipper, Ian Norden, and Abdelhamid Bakhta, *"EIP-1559: Fee market change for ETH 1.0 chain"*, Ethereum Improvement Proposals, April 2019.
5. **[Roughgarden 2020]** Tim Roughgarden, *"Transaction Fee Mechanism Design for the Ethereum Blockchain: An Economic Analysis of EIP-1559"*, `arXiv:2012.00854`, December 2020.
