# Issuance, clocks and Avalanche-controlled payouts

Decision packet P06. **Candidate structural formulas specified for D10** (additive continuous bootstrap $B_n$ + adaptive work-responsive tail $T_n$ from Block 1, backed by the canonical 100-byte `MonetaryState` record in [P02](commitments-and-state.md)); **$k_{\text{boot}} = 22$, $R_0 = 42{,}000{,}000{,}000{,}000$ XPI, $T_g = 2{,}400{,}000$ XPI and the two-year moving reference for work ($k_{\text{ref}} = 19$, tail formula version 2) are the starting values, and may change (owner decision 2026-12-05 after the [monetary simulation](../research/plans/lotus-monetary-simulation.md), section 4c, replacing the fixed-reference values of the same day, $B_0 = 1{,}000{,}000$ XPI and $T_g = 700$ XPI, and the 2026-11-18 values of 20, 150,000 XPI and 378 XPI; [launch plan](../../../daemon/audit/launch-plan.md)); $W_g$ keeps its recommended value awaiting sign-off ([issuance calibration](../research/plans/lotus-v2-issuance-calibration.md)); economic simulation remains open before genesis freeze**. D05's identity model is selected: a token ID equals the root of its mint scripts; the lifecycle requirements below still need acceptance. D11 selects Avalanche-controlled payouts using Bitcoin ABC machinery; treasury contracts and protocol faucet state are excluded. This packet does not amend the monetary paper; it defines the exact integer candidate mechanics and the simulation evidence needed to freeze their constants.

Monetary index convention: issuance step `n >= 0` means block height `n + 1`; genesis commits the initial state without advancing any recurrence. See P02's genesis/indexing rule.

## Token identity recommendation

Use program-derived identity as in C15/P01: `TokenID=mint_root`, nonzero, where mint_root is a branch root over the token's mint scripts. This identifies an immutable mint policy, not a unique invocation or organization. Two issuers wanting different assets with otherwise identical code must include distinct committed constants in their programs. A script constructor should make that discriminator explicit. Holder authorization and transfer-policy preservation remain separate obligations.

What the chain shows of a mint policy is only the leaves that have been used; C11 makes no claim about the others. A property of the policy, such as a cap or the absence of a backdoor leaf (including a leaf that holds an unassigned `OP_SUCCESS_N` byte), holds only for someone who has the complete tree and recomputes its root. Indexers must not infer a token's policy from the mints they observe. A TokenID does not include the ChainID: the same ID names a token on every network and on both sides of a chain split, and an anchor coin that predates a split can be consumed once on each side. Wallets, indexers and registries key tokens by `(ChainID, TokenID)`.

A supply cap requires an authenticated cumulative state or an exclusively consumed initial allocation/authority; a stateless repeated signature check does not remember past issuance. A one-time mint requires consumption of its unique anchor, and checks the asset-specific delta. New certificates do not revoke old ones. Accept this identity model only after reviewing these lifecycle requirements; the historical outpoint-derived design must then be marked superseded rather than left as another valid interpretation.

## Denomination and recommended genesis scale (`1 XPI = 10^6 atoms`)

- **Denomination (`1 XPI = 10^6 atoms`, 6 decimal places):** Consensus amounts (`value:u64`, `bootstrap_reserve:u128`, `tail_subsidy:u64`) are integer **atoms** where $\text{1 XPI} = 1{,}000{,}000\text{ atoms}$ ($10^6$). Standard wallet UIs display **2 decimal places (`1.00 XPI`, like dollars and cents)** and hide the lower 4 sub-cent decimal places (`0.00_0000`) by default. The standard payment's fee at launch is 12,284 atoms (0.012284 XPI, [P05](resources-and-parameters.md)), about one displayed unit, and consensus has $10{,}000$ integer ticks per `0.01 XPI` for fees and micro-stamps.
- **Genesis scale (approved 2026-11-18 as starting values: $k_{\text{boot}}$, $B_0$, $R_0$, $T_g$; $W_g$ still recommended):** the [issuance calibration](../research/plans/lotus-v2-issuance-calibration.md) derives these values from the owner's goals of about 100 billion XPI after 4 years and a miner breaking even at about 2 cents per XPI, using the paper's reference-equilibrium method. Its inputs (discrete-GPU hash rate, power, hardware cost, electricity, launch fleet) are labelled estimates; the only measured input is a V2 hash rate of 2.24 GH/s on an Apple M5 Max GPU.
  - **Initial bootstrap subsidy ($B_0$):** $B_0 = \lfloor R_0 / 2^{22} \rfloor = 10{,}013{,}580.322265\text{ XPI/block} = 10{,}013{,}580{,}322{,}265\text{ atoms/block}$, the first bootstrap payment (owner decision 2026-12-05; the earlier value was 1,000,000 XPI).
  - **Total bootstrap reserve ($R_0 = M_{\text{boot}}$):** $R_0 = 42 \times 10^{12}\text{ XPI} = 4.2 \times 10^{19}\text{ atoms}$ (owner decision 2026-12-05, replacing $2^{22} \cdot 10^{6}\text{ XPI} = 4{,}194{,}304{,}000{,}000\text{ XPI}$). The reserve is a `u128` field of `MonetaryState` and is not bounded by `MAX_MONEY`, which limits single amounts only (C16a): $R_0$ is 9.1 times $2^{62}$ atoms and 2.3 times the `u64` range. Total supply likewise passes $2^{63}$ atoms (about 9.2 trillion XPI) within the first years, so no supply total may be held in 64 bits.
  - **Genesis work ($W_g = W_{-1}$):** genesis target bits `0x1a280830`, giving $W_g = 1{,}800{,}000{,}641{,}450{,}944$, the expected work of an assumed launch fleet of 1,000 high-end GPUs (about 15 TH/s) in one 120-second block.
  - **Genesis tail ($T_g = T_0$):** $T_g = 2{,}400{,}000\text{ XPI/block} = 2{,}400{,}000{,}000{,}000\text{ atoms/block}$ against the $2^{19}$-block moving reference for work (owner decision 2026-12-05, replacing 700 XPI against a fixed $W_g$). The break-even figures of the earlier calibration (a 378 XPI cost-model tail, about 1.08 cents per XPI) were derived for the 700 XPI tail and do not describe these values; see the [issuance calibration](../research/plans/lotus-v2-issuance-calibration.md) for Set A.
  - **No tail bounds:** the tail has no floor and no ceiling. It follows work in both directions: a quarter of the genesis tail at $W_g / 16$, 32 times it at $1024\,W_g$.
  - Block 1 has gross entitlement $S_0 = B_0 + T_g = 12{,}413{,}580.322265\text{ XPI}$ (the earlier figure, 1,000,700 XPI, was for the 1,000,000 XPI bootstrap payment and the 700 XPI tail that the 2026-12-05 values replaced). The finite bootstrap reserve does not bound cumulative tail issuance, and no consensus rule caps supply. Over any finite time, work bounds it; see [the issuance bound](#per-amount-limit-and-the-issuance-bound-c16a) below.

## Additive block subsidy from Block 1: $S_n = B_n + T_n$

Lotus specifies a single smooth, **additive block subsidy** active from Block 1, with **no 4-year halving cliffs and no piecewise regime switch**:

$$S_n = B_n + T_n$$

where $B_n$ (`u64` atoms) is the height-decaying bootstrap issuance drawn from the unissued bootstrap reserve $R_n$ (`u128` atoms), and $T_n$ (`u64` atoms) is the work-responsive adaptive tail subsidy. Both $R_n$ and $T_n$ are carried in the canonical 100-byte `MonetaryState` record (`bootstrap_reserve:u128 || tail_subsidy:u64 || prev_work:u256 || ref_work_acc:u288 || ema_block_cost:u64` in [P02](commitments-and-state.md)) and known before choosing issuance step $n$'s timestamp or nonce.

### Telescoping bootstrap reserve recurrence ($R_n$, `u128` atoms)

Instead of evaluating a floating-point exponential or storing a separate fractional fixed-point accumulator, `MonetaryState` tracks the remaining unissued bootstrap reserve $R_n$ (`u128` atoms), initialized at genesis to $R_0 = M_{\text{boot}} = 42{,}000{,}000{,}000{,}000$ XPI exactly ($4.2 \times 10^{19}$ atoms, 66 bits, which is why the field is 128 bits wide; the first payment is $B_0 = R_0 \gg 22 = 10{,}013{,}580.322265$ XPI and every $B_n$ fits `u64`). At each issuance step $n$, with decay shift $k_{\text{boot}} = 22$ ($2^{22} = 4{,}194{,}304$ blocks $\approx 15.95$ years exponential mean lifetime $\tau$ at 2-minute blocks, about twice Bitcoin's $\tau = 21\text{M}/50 = 420{,}000$ ten-minute blocks $\approx 7.99$ years; continuous half-life $\tau \ln 2 \approx 11.06$ years against Bitcoin's 4-year halving interval; $k_{\text{boot}} = 21$ would match Bitcoin within 0.3%):

$$B_n = \begin{cases} 0 & \text{if } R_n = 0 \\ \max\!\big(1,\, R_n \gg k_{\text{boot}}\big) & \text{if } R_n > 0 \end{cases}, \qquad R_{n+1} = R_n - B_n$$

This integer recurrence satisfies four foundational properties:

1. **Zero division / zero floating-point:** Every block's bootstrap emission is a pure unsigned bit-shift `R_n >> k_boot` (clamped to at least `1` atom while $R_n > 0$) and a checked `u128` subtraction.
2. **Exact telescoping conservation:** Because $B_n = R_n - R_{n+1}$ and $B_n \ge 1$ whenever $R_n > 0$, the sequence strictly decreases to $0$ in finite steps and telescopes to the exact atom:
   $$\sum_{n=0}^{\infty} B_n = \sum_{n=0}^{\infty} (R_n - R_{n+1}) = R_0 = M_{\text{boot}}$$
   No fractional fixed-point state is required and no rounding dust is ever lost or created; once $R_n = 0$, $B_n = 0$ permanently.
3. **Homomorphic scale invariance:** While $R_n \ge 2^{k_{\text{boot}}}$, both the bootstrap recurrence $B_n = R_n \gg k_{\text{boot}}$ and the tail $T_{n+1} = \text{isqrt}(\lfloor T_g^2 W_n / A_n \rfloor)$ are **homogeneous of degree 1 in currency units** (scaling initial parameters $R_0, T_0 \mapsto \lambda R_0, \lambda T_0$ scales all block rewards by $\lambda$ up to integer floor rounding) and **homogeneous of degree 0 in work units** (rescaling every $W_n$ and $W_g$ by $c$ cancels in $W_n / A_n$).
4. **Long-run supply equilibrium:** Because $\sum_{n=0}^{\infty} B_n = R_0$ is strictly finite, long-run net issuance per block is governed by $\Delta M_n = T_n - \text{Burn}_n$ (where $\text{Burn}_n$ is the sum of mandatory native fee burns `B`, any coinbase underclaim `U`, and explicit `IS_BURN` outputs under `C16`), so total circulating supply stabilizes smoothly where per-block burns match the adaptive tail $T_n$. If burns never catch up, supply keeps growing by $T_n$ per block, which is $T_g$ at steady work; nothing in consensus stops issuance (C16a, below).

### Adaptive tail against a moving reference for work

The tail compares each block's work with a slow average of work that the state carries, in the way an exponentially weighted difficulty rule compares block times, over years instead of days. The reasons and the tests are in the [monetary simulation](../research/plans/lotus-monetary-simulation.md), section 4c, and in the paper's section "A Moving Reference for Work". The rule supersedes formula version 1, `F(work) = isqrt(T_g^2 * work // W_g)`, which compared work with the fixed genesis value. Work counts hashes, and the cost of a hash falls whenever hardware improves, so the fixed comparison paid a permanently higher tail after every hardware generation: a 100-fold gain cut the simulated year-40 price about tenfold. Bootstrap scheduling, genesis native issuance (zero), fee and burn accounting and the one-block lag keep their rules.

Immutable profile parameters are `genesis_tail` ($T_g$, the base tail, an in-range `u64` amount), `genesis_work` ($W_g$, positive `u256` per-block work from the genesis target) and `ref_shift` ($k_{\text{ref}}$, the averaging period in blocks as a power of two; 19, about 2.0 years). Define version 2:

```text
acc_(-1) = W_g << k_ref
acc_n    = acc_(n-1) + W_n - (acc_(n-1) >> k_ref)
A_n      = acc_n >> k_ref
T_0      = T_g
T_(n+1)  = isqrt((T_g * T_g * W_n) // A_n)
S_n      = B_n + T_n
```

`acc` is the carried average of per-block work scaled by $2^{k_{\text{ref}}}$ (`ref_work_acc:u288` in P02). For issuance step `n` (height `n+1`) the block pays `T_n` from its parent state. Its own validated target gives `W_n`, which first enters the average and then sets the next payment: `A_n` includes `W_n`. That order is what bounds the tail (property 1). At height 1, `T_0 = T_g` exactly.

Properties, each checked in the reference model:

1. **Hard ceiling.** `acc_n >= W_n`, so `A_n >= W_n >> k_ref` and $T \le T_g\,2^{k_{\text{ref}}/2}$: 724 times the base tail, 1,737,785,625 XPI, at any work whatever. No clip is needed, the tail always fits `u64` and `MAX_MONEY`, and the former open item "a tail above `u64`" ([constants audit](../research/plans/lotus-v2-constants-audit.md) X16) is closed for this formula.
2. **Steady work pays the base tail.** If work holds at any level, `A_n` converges to it and the tail to $T_g$. Work growing at a steady rate $g$ per block pays $T_g\sqrt{1 + g\,2^{k_{\text{ref}}}}$.
3. **A lasting change in work is paid for once.** Work that rises by any factor and stays there adds, in total, less than $2\ln 2 \cdot 2^{k_{\text{ref}}}$ blocks of base tail (1.74 trillion XPI) while work is set from outside the tail, and half that once the tail funds mining. Under version 1 the same event raised issuance permanently.
4. **Fluctuating work lowers issuance.** The average is arithmetic and the square root is concave, so over any stretch a varying work pays less in total than the same mean work held steady. Switching hash power on and off cannot raise issuance. It does move about 7% of revenue per hash towards hash power that runs only while work is above its average, which pays only for hardware whose running cost exceeds about 93% of its total cost.
5. **Never zero, never undefined.** With every $W_n \ge 1$, `acc_n >= 2^k_ref`, so `A_n >= 1`. There is no tail floor: work far below its average pays a small tail until the average follows it down.

What the rule gives up: the tail no longer holds a level against the genesis cost of a hash. It leans against changes in work over periods shorter than the averaging period and is neutral over longer ones, so stability is relative to the recent past. $T_g$ is therefore the long-run tail, and is chosen for the long-run security budget and inflation rate (2,400,000 XPI a block is about 0.6% of supply a year at year 100 before burns). The tail is also no longer a function of the parent header alone: it needs the carried `ref_work_acc`, which a node takes from the committed `MonetaryState`.

Calculate the numerator as a checked mathematical `u384` integer (at most 339 bits at $T_g = 2{,}400{,}000$ XPI and work $2^{256} - 1$), divide with floor rounding, then apply exact integer square root. `acc` needs at most $256 + k_{\text{ref}}$ bits. Require `0 < W_g < 2^128` (so that P05's subsidy-index radicands fit `u384`), positive input work, `0 < T_g`, `1 <= k_ref <= 32`, and $\max(1, R_0 \gg k_{\text{boot}}) + T_g\,2^{k_{\text{ref}}/2} \le$ `MAX_MONEY` $= 2^{62}$ (C16a), so that every block's subsidy is in `MoneyRange`. Zero work or anchors are invalid. Bind the anchors, `ref_shift` and formula version 2 into the validation profile digest and manifest identity. Changing any of them requires explicit profile migration; incompatible existing homes fail closed and are not reset automatically.

`tail_subsidy` and `prev_work` are checked redundancy: an accepted parent state must have `prev_work` equal to the authenticated parent work and `tail_subsidy == isqrt(T_g^2 * prev_work // (ref_work_acc >> k_ref))`. `ref_work_acc` is state, like the reserve and the EMA: it cannot be recomputed from the parent header, and a reorganisation restores it with the branch. A node that starts from a snapshot takes it from the `MonetaryState` the header commits to.

The development profile ([development-profile.md](../development-profile.md)) keeps formula version 1, its own anchors and the 56-byte record; it selects nothing for mainnet. Native manifests must record the formula version, both anchors and `ref_shift`. `lotusd` implements version 2 in its monetary library (`src/lotus_v2/monetary.cpp`) and selects it, with the 100-byte record, for its mainnet and testnet profiles; its arithmetic and record encoding are checked row for row against the reference model (`tools/lotus-v2-reference`, `monetary.py`) by `src/lotus_v2/monetary_test/check_reference.py`. On those profiles the node's coinbase follows the committed `MonetaryState`: block connection allows a coinbase the parent state's bootstrap payment and tail plus the unburned half of the block's fees (C16), with no further burn and no fee floor on the block's transactions (the indexed byte fee of C14b is asked by the mempool only), and the miner claims exactly that amount. The functional test `test/functional/feature_launch_issuance.py` replays a mined chain through the reference model block by block. The two gaps this paragraph used to list are closed: the node's amount range is C16a's `MAX_MONEY = 2^62` atoms, no longer the inherited 21,000,000 × 10^8, and on the launch profiles it charges every transaction `L(tx)` under the approved P05 schedule, no longer stand-in costs ([P05, how lotusd applies the schedule](resources-and-parameters.md#how-lotusd-applies-the-schedule)).

## Per-amount limit and the issuance bound (C16a)

Approved (owner decision 2026-12-05; recommended 2026-11-11). `MAX_MONEY = 2^62` atoms, about 4.61 trillion XPI and half the signed 64-bit range, replaces the `MAX_MONEY = 21000000 * COIN` inherited from Bitcoin ABC. With ABC's `COIN = 10^8` that old limit is $2.1 \times 10^{15}$ atoms (2.1 billion XPI), less than the first two days of the recommended issuance.

- **Amounts, not supply.** `MoneyRange` bounds each native output value, fee and stake amount. A spendable native output above `MAX_MONEY` is invalid on sight, before any input is resolved. `MonetaryState` keeps no supply total, and no rule caps or clips the subsidy: nothing can stop issuance.
- **Per-transaction totals, per asset.** Two amounts of `MAX_MONEY` add to $2^{63}$, one past `INT64_MAX`. So the limit applies to totals as well as to single amounts: within one transaction, the input values of an asset total at most `MAX_MONEY`, and so do its output values, for native XPI and for each token ID separately (C14). A transaction with two inputs of $2^{62}$ of one token is invalid; so is one whose outputs of one asset total $2^{62} + 1$, whether the excess is a transfer, a burn output or a minted amount; a total of exactly $2^{62}$ is valid. The reason is the conservation check, which is done asset by asset by summing: with each total at most $2^{62}$, every sum and every difference in it fits a signed 64-bit integer, so the check cannot overflow or wrap, by construction and not only by a checked addition. Each asset is counted on its own, so one transaction may carry $2^{62}$ native atoms and $2^{62}$ units of each of several tokens.
- **Block and chain totals are not limited.** The cap is per transaction. The fees of a block's transactions may total more than $2^{62}$, and more than $2^{64}$; the coinbase entitlement, the fee burn and every supply total are computed in wider integers (checked 128-bit) and are not compared with `MAX_MONEY`.
- **Time bounds the total, not work.** $\sum B_n = R_0$ exactly, and steady work of any size pays $T_g$ a block. With nothing burned, gross issuance after $Y$ years is $R_0 + 262{,}980 \cdot Y \cdot T_g$, plus less than 1.74 trillion XPI for each lasting rise in work, however large. For the starting values ($R_0 = 42$ trillion XPI, $T_g = 2{,}400{,}000$ XPI, about 631 billion XPI of tail a year):

  | Years | Gross issuance, steady work | Share of $2^{64}$ atoms |
  | --- | --- | --- |
  | 10 | 48.3 trillion XPI | 262% |
  | 40 | 67.3 trillion XPI | 365% |
  | 100 | 105.1 trillion XPI | 570% |
  | 500 | 357.6 trillion XPI | 1,938% |

  The absolute ceiling, every block at the largest possible tail, is $R_0 + 262{,}980 \cdot Y \cdot 724\,T_g$; no work sequence sustains it, because the tail returns to $T_g$ once work stops rising.
- **Totals are wider than 64 bits from genesis.** The reserve alone is 9.1 times $2^{62}$ and 2.3 times $2^{64}$ atoms. Consensus keeps no supply total; the one consensus field that holds an aggregate, `bootstrap_reserve`, is 128 bits. Every single amount (an output, one transaction's fee, a block's subsidy, at most 1.75 billion XPI) stays inside `MAX_MONEY`. Non-consensus supply totals (UTXO-set statistics, indexers, explorers, exchange ledgers) must use 128-bit integers or decimals.

The [issuance calibration](../research/plans/lotus-v2-issuance-calibration.md) gives the bound for every candidate set.

## Bootstrap clock comparison and why height-based telescoping was selected

| Choice | Deterministic implementation requirement | Incentive and conservation behavior |
| --- | --- | --- |
| **Height-based telescoping reserve (selected candidate)** | `B_n = max(1, R_n >> k_boot)` when `R_n > 0`, `R_{n+1} = R_n - B_n` (`u128` state) | Exact conservation $\sum B_n = R_0$; zero direct reward from manipulating block timestamps; pure integer bit-shift |
| Current-header timestamp decay | Exact function of time and origin, overflow/large-gap bounds | A smaller permitted timestamp can increase current reward while moving future difficulty costs to later miners; does not telescope without separate cap |
| Parent-derived timestamp decay | Exact lag and ancestor definition | Removes the current miner's direct control of its own decay input, but does not prove honest timestamps or eliminate influence on future rewards |

The height-based telescoping reserve recurrence is selected as the candidate rule because it guarantees exact conservation ($\sum_{n=0}^{\infty} B_n = R_0$), requires only a single `u128` word (`bootstrap_reserve`) in `MonetaryState`, and prevents miners from directly inflating their current block's bootstrap emission by manipulating timestamps.

## Timestamp incentive objective and limits

The stated goal is a miner preferring a fresh, accurate timestamp at discovery. Use expected discounted profit for a miner able to vary hash allocation as the principal objective; also report the fixed-share special case. Include native reward, collectible fees, costs, orphan/eligibility risk, withheld blocks, timestamp granularity, and how later difficulty/reward effects accrue to that miner. Quantify the deviation benefit against honest-clock reporting over the same feasible history and horizon.

A narrow information limitation is already clear: chain bytes alone do not reveal the physical discovery time. The same valid header history can be observed after different real-time discovery/delivery histories. Thus a deterministic function of those bytes cannot *certify* exact discovery time. This does not prove approximate truthful incentives impossible under a specified network/clock model; it explains why such a claim needs assumptions beyond the reward equation.

Do not optimize reward/work over arbitrary independent difficulties. Difficulty is a function of permitted ancestor timestamps and the exact ASERT algorithm. Compare feasible timestamp histories and complete discounted outcomes. Current reward may depend on current/parent state while future work/reward effects accrue partly to other miners. A mobile miner's incentives cannot be inferred from a permanent 100%-share miner or a fixed-hashrate Jensen bound.

The analysis deliverable is: model/assumptions, feasible controls, honest baseline, best-response computation or a proved bound, sensitivity across miner share/discount/cost/fee regimes, and a narrowly stated conclusion. Simulations must use the exact integer ASERT and bootstrap/EMA recurrences, absolute tail and per-amount limit with checked `MonetaryState` ($R_n, T_n, W_{n-1}, E_n$) specified in P04–P06, not a continuous approximation substituted at the last step.

## Avalanche-controlled payouts (D11)

Coinbase payouts are Avalanche-controlled, using Bitcoin ABC's existing soft block-parking machinery (`ConnectTip` `ParkingPolicy`), extended to a **three-way coinbase split**: by default 50% to the miner, 25% to the staking reward winner and 25% to the treasury. The split is enforced by Avalanche policy, not by consensus: a node with a quorum parks a block whose coinbase does not follow it, a node without one enforces nothing, and consensus checks only the coinbase's total against the entitlement (C16). Hard consensus treasury covenants, genesis vesting contracts, controller singleton coins and on-chain treasury state roots remain excluded; there is no protocol faucet balance or treasury field in `MonetaryState`.

The reviewed and planned integration points ([bulk pre-consensus & overlay plan](../research/plans/lotus-v2-bulk-preconsensus-and-mempool-overlays.md)) are:

- **One split, one function.** Every coinbase the node builds is divided the same way wherever it is assembled (the block assembler, `getblocktemplate` and the built-in pool; `SplitCoinbaseClaim`). The shares are of what the coinbase claims, the entitlement $R = S_n + \lfloor G_n / 2 \rfloor$ of C16: the staker and the treasury each get $\lfloor 25 R / 100 \rfloor$ and the miner gets the rest, so every rounding remainder is the miner's. Payouts are carved from $R$, never added to it.
- **Staking reward (25%).** `StakeContenderCache` selects a winner relative to the parent block (`StakeContenderId = H(prevblockhash, proofid)`, polled as `MSG_AVA_STAKE_CONTENDER`), and `StakingRewardsPolicy` (`src/policy/block/stakingrewards.cpp`) requires the coinbase to pay it its share at the native key address named by its proof. Until there is a quorum and a winner, the share goes to the miner.
- **Treasury (25%).** Each staker's proof carries its vote: a weighted list of payout addresses, or empty for the network's default slate. Each node tallies the eligible stake behind each slate itself (`TreasuryContenderCache`, `TreasuryPolicy`; `TreasuryContenderId = H(prevblockhash, CS(count) || outputs)`, polled as `MSG_AVA_TREASURY_CONTENDER`). The share goes to the voted slate, or to the default slate when there is no quorum or no vote. A slate fixes only proportions, because the vote comes before the block's fees are known: with treasury share $A$, output $i$ gets at least $\lfloor v_i A / \sum v \rfloor$, with the rounding remainder on the first output. A slate that is empty or has no positive value never becomes a contender. An operator names the slate its node proposes with `-avalanchetreasuryaddress`; there is no other switch.
- **Small shares.** A share or slate output below the block's dust limit (C14c) is not paid as an output. A slate output's amount goes to the first output kept; a share that leaves no output stays with the miner.
- **The default address.** On mainnet and testnet the default treasury slate pays one key, held by the fund: key hash `df19a6d0f98cf579c49c1c12b6861b79abddfcb3ed844a326b1b01c3a927a958`, which is the address `xpi1pmuv6d58e3n6hn3yursftdpsm0x4aml9nakzy5vntrvqu82f849vqacwkmxke` on mainnet and `txpi1pmuv6d58e3n6hn3yursftdpsm0x4aml9nakzy5vntrvqu82f849vq7nrs8jmj` on testnet. Regtest pays a published test key.
- **The built-in pool's fee.** The node's pool takes 5% of the miners' share by default (`-poolfeepercent`), paid to `-poolfeeaddress`. That address defaults to the same key as the default treasury slate but is a separate setting: a treasury vote does not move the pool's fee, and an operator may point either one elsewhere.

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
