# Issuance, clocks and Avalanche-controlled payouts

Decision packet P06. **Candidate structural formulas specified for D10** (additive continuous bootstrap $B_n$ + adaptive work-responsive tail $T_n$ from Block 1, backed by the canonical 56-byte `MonetaryState` record in [P02](commitments-and-state.md)); **initial monetary constants ($R_0, T_g, W_g, T_{\min}, T_{\max}, k_{\text{boot}}$) have recommended values awaiting owner sign-off ([issuance calibration](../research/plans/lotus-v2-issuance-calibration.md)); economic simulation remains open before genesis freeze**. D05's identity model is selected: a token ID equals the root of its mint scripts; the lifecycle requirements below still need acceptance. D11 selects Avalanche-controlled payouts using Bitcoin ABC machinery; treasury contracts and protocol faucet state are excluded. This packet does not amend the monetary paper; it defines the exact integer candidate mechanics and the simulation evidence needed to freeze their constants.

Monetary index convention: issuance step `n >= 0` means block height `n + 1`; genesis commits the initial state without advancing any recurrence. See P02's genesis/indexing rule.

## Token identity recommendation

Use program-derived identity as in C15/P01: `TokenID=mint_root`, nonzero, where mint_root is a branch root over the token's mint scripts. This identifies an immutable mint policy, not a unique invocation or organization. Two issuers wanting different assets with otherwise identical code must include distinct committed constants in their programs. A script constructor should make that discriminator explicit. Holder authorization and transfer-policy preservation remain separate obligations.

What the chain shows of a mint policy is only the leaves that have been used; C11 makes no claim about the others. A property of the policy, such as a cap or the absence of a backdoor leaf (including a leaf that holds an unassigned `OP_SUCCESS_N` byte), holds only for someone who has the complete tree and recomputes its root. Indexers must not infer a token's policy from the mints they observe. A TokenID does not include the ChainID: the same ID names a token on every network and on both sides of a chain split, and an anchor coin that predates a split can be consumed once on each side. Wallets, indexers and registries key tokens by `(ChainID, TokenID)`.

A supply cap requires an authenticated cumulative state or an exclusively consumed initial allocation/authority; a stateless repeated signature check does not remember past issuance. A one-time mint requires consumption of its unique anchor, and checks the asset-specific delta. New certificates do not revoke old ones. Accept this identity model only after reviewing these lifecycle requirements; the historical outpoint-derived design must then be marked superseded rather than left as another valid interpretation.

## Denomination and recommended genesis scale (`1 XPI = 10^9 atoms`)

- **Denomination (`1 XPI = 10^9 atoms`, 9 decimal places; owner decision 2026-11-11):** Consensus amounts (`value:u64`, `bootstrap_reserve:u64`, `native_supply:u64`) are integer **atoms** where $\text{1 XPI} = 1{,}000{,}000{,}000\text{ atoms}$ ($10^9$). Nine decimals mean XPI never needs a smaller unit, even after a 1,000-fold price rise: at 2,000 dollars per XPI, one atom is still worth two millionths of a dollar. Standard wallet UIs display **2 decimal places (`1.00 XPI`, like dollars and cents)** and hide the lower 7 decimal places (`0.00_0000000`) by default. At the minimum fee of 1,000 atoms per byte ([P05](resources-and-parameters.md)), ordinary transactions of 200–2,000 bytes pay $200{,}000\text{--}2{,}000{,}000\text{ atoms} = 0.0002\text{--}0.002\text{ XPI}$, which stays inside the hidden precision, while consensus has $10{,}000{,}000$ integer ticks per `0.01 XPI` for parabolic fee-burn accounting and micro-stamps.
- **Recommended genesis scale (awaiting owner sign-off):** the [issuance calibration](../research/plans/lotus-v2-issuance-calibration.md) derives these values from the owner's goals of about 1 billion XPI after 4 years and a miner breaking even at about 2 dollars per XPI, using the paper's reference-equilibrium method. Its inputs (GPU hash rate, power, hardware cost, electricity, launch fleet) are labelled estimates; no V2 hash rate has been measured.
  - **Initial bootstrap subsidy ($B_0$):** $B_0 = 1{,}500\text{ XPI/block} = 1{,}500{,}000{,}000{,}000\text{ atoms/block}$.
  - **Total bootstrap reserve ($R_0 = M_{\text{boot}}$):** $R_0 = 2^{20} \cdot B_0 = 1{,}572{,}864{,}000\text{ XPI} = 1{,}572{,}864{,}000{,}000{,}000{,}000\text{ atoms}$, 34% of the proposed money limit of $2^{62}$ atoms. With flat work and no burns, about 1,000 million XPI exist after 4 years and 1,455 million after 10.
  - **Genesis work ($W_g = W_{-1}$):** genesis target bits `0x1a280830`, giving $W_g = 1{,}800{,}000{,}641{,}450{,}944$, the expected work of an assumed launch fleet of 1,000 high-end GPUs (about 15 TH/s) in one 120-second block.
  - **Genesis tail ($T_g = T_0$):** $T_g = 3.78\text{ XPI/block} = 3{,}780{,}000{,}000\text{ atoms/block}$. At $W_g$ the tail alone pays the miner's 50% share (D11) just enough to cover the estimated power and hardware cost of that fleet at 2 dollars per XPI. The bootstrap is paid on top, so at launch a miner breaks even at about half a cent per XPI.
  - **Tail bounds:** $T_{\min} = T_g / 4 = 945{,}000{,}000\text{ atoms}$ (binds below $W_g / 16$) and $T_{\max} = 32\,T_g = 120{,}960{,}000{,}000\text{ atoms}$ (binds above $1024\,W_g$).
  - Block 1 has gross entitlement $S_0 = B_0 + T_g = 1{,}503.78\text{ XPI}$ before resource deductions. The finite bootstrap reserve does not bound cumulative tail issuance; the money limit below (C16a) does.

## Additive block subsidy from Block 1: $S_n = B_n + T_n$

Lotus v2 specifies a single smooth, **additive block subsidy** active from Block 1, with **no 4-year halving cliffs and no piecewise regime switch**:

$$S_n = B_n + T_n$$

where $B_n$ (`u64` atoms) is the height-decaying bootstrap issuance drawn from the unissued bootstrap reserve $R_n$, and $T_n$ (`u64` atoms) is the work-responsive adaptive tail subsidy. The money limit (C16a, below) caps the payment at the room left below `MAX_MONEY`: in full, $S_n = \min(B_n + T_n,\ \text{MAX\_MONEY} - M_n)$. $R_n$ and the native supply $M_n$ are carried in the canonical 56-byte `MonetaryState` record (`bootstrap_reserve:u64 || native_supply:u64 || prev_work:u256 || ema_block_cost:u64` in [P02](commitments-and-state.md)); $T_n$ is computed from the parent's authenticated work. All are known before choosing issuance step $n$'s timestamp or nonce.

### Telescoping bootstrap reserve recurrence ($R_n$, `u64` atoms)

Instead of evaluating a floating-point exponential or storing a separate fractional fixed-point accumulator, `MonetaryState` tracks the remaining unissued bootstrap reserve $R_n$ (`u64` atoms), initialized at genesis to $R_0 = M_{\text{boot}} = 2^{20} \cdot B_0$ (recommended $1{,}572{,}864{,}000{,}000{,}000{,}000\text{ atoms}$). At each issuance step $n$, with decay shift $k_{\text{boot}} = 20$ ($2^{20} = 1{,}048{,}576$ blocks $\approx 4.00$ years exponential mean lifetime $\tau$ at 2-minute blocks, about half Bitcoin's $\tau = 21\text{M}/50 = 420{,}000$ ten-minute blocks $\approx 7.99$ years; continuous half-life $\tau \ln 2 \approx 2.76$ years against Bitcoin's 4-year halving interval; $k_{\text{boot}} = 21$ would match Bitcoin within 0.3%):

$$B_n = \begin{cases} 0 & \text{if } R_n = 0 \\ \max\!\big(1,\, R_n \gg 20\big) & \text{if } R_n > 0 \end{cases}, \qquad R_{n+1} = R_n - B_n$$

This integer recurrence satisfies four foundational properties:

1. **Zero division / zero floating-point:** Every block's bootstrap emission is a pure unsigned bit-shift `R_n >> 20` (clamped to at least `1` atom while $R_n > 0$) and a checked `u64` subtraction.
2. **Exact telescoping conservation:** Because $B_n = R_n - R_{n+1}$ and $B_n \ge 1$ whenever $R_n > 0$, the sequence strictly decreases to $0$ in finite steps and telescopes to the exact atom:
   $$\sum_{n=0}^{\infty} B_n = \sum_{n=0}^{\infty} (R_n - R_{n+1}) = R_0 = M_{\text{boot}}$$
   No fractional fixed-point state is required and no rounding dust is ever lost or created; once $R_n = 0$, $B_n = 0$ permanently.
3. **Homomorphic scale invariance:** In the interior regime ($R_n \ge 2^{k_{\text{boot}}}$, $T_{\min} \le T_n \le T_{\max}$), both the bootstrap recurrence $B_n = R_n \gg k_{\text{boot}}$ and the absolute tail $T_{n+1} = \text{isqrt}(\lfloor T_g^2 W_n / W_g \rfloor)$ are **homogeneous of degree 1 in currency units** (scaling initial parameters $R_0, T_0, T_{\min}, T_{\max} \mapsto \lambda R_0, \lambda T_0, \lambda T_{\min}, \lambda T_{\max}$ scales all block rewards by $\lambda$ up to integer floor rounding) and **homogeneous of degree 0 in work units** (rescaling $W_n \mapsto c W_n$ cancels identically in $W_n / W_g$).
4. **Long-run supply equilibrium:** Because $\sum_{n=0}^{\infty} B_n = R_0$ is strictly finite, long-run net issuance per block is governed by $\Delta M_n = T_n - \text{Burn}_n$ (where $\text{Burn}_n$ is the sum of mandatory native fee burns `B`, any coinbase underclaim `U`, and explicit `IS_BURN` outputs under `C16`), so total circulating supply stabilizes smoothly where per-block burns match the adaptive tail $T_n$. If burns never catch up, the money limit (C16a) stops supply at $2^{62}$ atoms, after which new issuance only replaces what is burned.

### Absolute adaptive tail

The genesis-anchored formula is the candidate tail rule; its derivation is in the [absolute reward review](../research/plans/lotus-v2-absolute-reward-research.md). It supersedes the recurrent tail formula; bootstrap scheduling, genesis native issuance (zero), fee/burn accounting and the one-block lag retain their defined rules. This selects a formula, not economic acceptance; the recommended constants are in the denomination section above.

Immutable profile parameters are `genesis_tail` ($T_g$, an in-range `u64` amount) and `genesis_work` ($W_g$, positive `u256` per-block work from the genesis target). Define version 1:

```text
F(work) = min(T_max, max(T_min, isqrt((T_g * T_g * work) // W_g)))
T_n = F(W_(n-1))
S_n = min(B_n + T_n, MAX_MONEY - M_n)    # C16a money limit
T_(n+1) = F(W_n)
```

For issuance step `n` (height `n+1`), derive `W_(n-1)` from the authenticated parent header target. The current candidate's validated target gives `W_n`; it affects the next payment. No tail is stored in state or read from it, and the parent is never substituted for a missing genesis anchor. At height 1, `F(W_g)=T_g` exactly.

Calculate the numerator as a checked mathematical `u384` integer, divide with floor rounding, then apply exact integer square root. Clamp the possibly wider-than-u64 result before narrowing to `u64`. Require `0 < W_g <= 2^256-1`, positive input work, and `T_min <= T_g <= T_max`, with `T_max + max(1, R_0 >> k_boot) <= MAX_MONEY = 2^62` (C16a), so that $B_n + T_n$ (C16) cannot overflow `u64` and no single subsidy exceeds the money limit; also require `R_0 <= MAX_MONEY`. Zero work/anchors are invalid. Bind anchors and formula version 1 into the validation profile digest and manifest identity. Changing either anchor or formula requires explicit profile migration; incompatible existing homes fail closed and are not reset automatically.

The 56-byte monetary envelope keeps its size. `prev_work` is checked redundancy: accepted parent state must have `prev_work` equal to authenticated parent work, and post-state stores `W_n`. The tail is not stored. The 8-byte slot that used to cache `tail_subsidy == F(parent_work)` holds `native_supply` instead (recommended, awaiting owner sign-off; see the money limit below). Reserve, native supply, EMA and UTXO transitions require exact branch restoration on reorg; the tail is recomputed from the new authenticated parent.

Rounding and clipping differ from the superseded recurrence. With anchors 100/10, works 11 then 10 yield absolute tails 104 then 100, while the recurrence yields 104 then 99. With upper bound 150, works 40 then 10 yield absolute 150 then 100 versus recurrent 150 then75. With anchors 100/4 and lower bound 80, works 1 then 4 yield absolute 80 then 100 versus recurrent 80 then 160. Absolute evaluation removes terminal-tail history dependence; cumulative issuance still depends on work history.

The toy development fixture explicitly uses anchors 200/9. The independently tested private manifest uses 1000000/2. These are separate profiles and neither selects a mainnet anchor. Native manifest schema 2 explicitly records formula version 1 and both anchors; schema 1 is rejected. Simulation must use these exact integer rules with P04 ASERT and P05 accounting before constants are frozen.

## Money limit (C16a, recommended, awaiting owner sign-off)

`MAX_MONEY = 2^62` atoms, which is 4,611,686,018.427387904 XPI and half the signed 64-bit range (owner decision 2026-11-11). It replaces the `MAX_MONEY = 21000000 * COIN` inherited from Bitcoin ABC. With ABC's `COIN = 10^8` that old limit is $2.1 \times 10^{15}$ atoms, which the recommended issuance would pass in about two days.

The limit covers both single amounts and the total of all native coins:

- **Single amounts.** A spendable native output whose `value` exceeds `MAX_MONEY` is invalid on sight, before any input is resolved. Token amounts are not native and keep the full `u64` range (C04).
- **Native supply.** `native_supply:u64` ($M_n$) in `MonetaryState` is the native value of every coin that exists after the parent block, including the parent's coinbase outputs, which enter `UtxoRoot` one block later (C17). Genesis sets $M_0$ to the native value of its spendable outputs: zero on mainnet, or the imported total in a V1-to-V2 migration profile. A state with $M_n > \text{MAX\_MONEY}$ is invalid.
- **Clamp.** Issuance step $n$ pays $S_n = \min(B_n + T_n,\ \text{MAX\_MONEY} - M_n)$. The bootstrap reserve still falls by $B_n$; any part the clamp withholds is never issued.
- **Update.** After the block, $M_{n+1} = M_n + S_n - B - U - \text{Burn\_explicit}$, the net change C16 defines, computed with checked arithmetic. A later rule that destroys native coins subtracts them here too. Everything after $S_n$ is subtracted, so $M_{n+1} \le \text{MAX\_MONEY}$.

Ordinary transactions only move coins that exist, so any sum of real native coins is at most $M_n \le 2^{62}$. Data not yet validated can still claim two outputs of $2^{62}$ each, whose sum overflows a signed 64-bit integer, so implementations keep checked arithmetic (C04's checked `u128` aggregates) everywhere.

The running total is needed even though no single amount comes close. The recommended reserve is 34% of the limit and a single subsidy is at most about 1,621 XPI, but the tail never stops ($T_{\min} > 0$). With nothing burned and the tail at $T_{\max}$, the recommended set would reach $2^{62}$ about 96 years after the bootstrap ends. Once the clamp binds, new issuance only replaces what blocks burn, which is the long-run equilibrium the paper aims for.

The limit counts coins that exist, not everything ever issued. A cap on gross issuance would end the tail for good once reached, while counting existing coins protects arithmetic just as well, since burned coins cannot be added to anything. Storing the supply in the slot of the redundant tail cache keeps the record at 56 and 88 bytes; appending a separate field instead would change every `MonetaryState` and `StateRoot` size. Both choices await owner sign-off; the [issuance calibration](../research/plans/lotus-v2-issuance-calibration.md) gives the numbers.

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

The analysis deliverable is: model/assumptions, feasible controls, honest baseline, best-response computation or a proved bound, sensitivity across miner share/discount/cost/fee regimes, and a narrowly stated conclusion. Simulations must use the exact integer ASERT and bootstrap/EMA recurrences, absolute tail and money limit with checked `MonetaryState` ($R_n, M_n, W_{n-1}, E_n$) specified in P04–P06, not a continuous approximation substituted at the last step.

## Avalanche-controlled payouts (D11)

Coinbase payouts are Avalanche-controlled, using Bitcoin ABC's existing soft block-parking machinery (`ConnectTip` `ParkingPolicy`), extended to a **three-way coinbase split** (`~50% Miner / ~25% Staker Winner / ~25% Staker-Voted Treasury Winner`, exact ratios configurable in the network profile). Hard consensus treasury covenants, genesis vesting contracts, controller singleton coins and on-chain treasury state roots remain excluded; there is no protocol faucet balance or treasury field in `MonetaryState`.

The reviewed and planned integration points ([bulk pre-consensus & overlay plan](../research/plans/lotus-v2-bulk-preconsensus-and-mempool-overlays.md)) are:

- **Staker reward winner (`MSG_AVA_STAKE_CONTENDER`, target `~25%` share):** `src/avalanche/processor.*` and `StakeContenderCache` select staking-reward winners relative to the parent block (`StakeContenderId = H(prevblockhash, proofid)`). `StakingRewardsPolicy` (`src/policy/block/stakingrewards.cpp`) verifies that `vtx[0]` pays at least `STAKER_REWARD_RATIO` (default `25%`, configurable) of the net claimable block reward to a finalized winner.
- **Staker-voted treasury payout script (`MSG_AVA_TREASURY_CONTENDER`, target `~25%` share):** Instead of the legacy hardcoded `MinerFundPolicy` whitelist (`src/minerfund.cpp`), `TreasuryContenderCache` (`src/avalanche/treasurycontendercache.*`) and `TreasuryPolicy` (`src/policy/block/treasurypolicy.*`) poll staker-endorsed treasury payout scripts via `MSG_AVA_TREASURY_CONTENDER` (`TreasuryContenderId = H(prevblockhash, payout_script_hash)`, resolved via `getdata(MSG_AVA_TREASURY_CONTENDER)` $\to$ `avatreasury` when unknown). `TreasuryPolicy` verifies that `vtx[0]` pays at least `TREASURY_REWARD_RATIO` (default `25%`, configurable) of the net claimable block reward to the finalized treasury script.
- **Miner share (target `~50%` share):** `BuildV2CoinbaseTx` (`src/node/miner.cpp`) allocates the remaining net claimable block reward (`100% - STAKER_REWARD_RATIO - TREASURY_REWARD_RATIO`, default `50%`) to the PoW miner's `scriptPubKeyIn` in `vtx[0]->vout[0]`. If staking or treasury winners are disabled or not yet finalized for `prevblockhash`, the corresponding policy returns `true` without parking the block and the unallocated share accrues to the miner.
- **Net claimable reward basis (`C16` / `P05`):** The amount available for the `50% / 25% / 25%` split is strictly the net claimable coinbase reward after mandatory `P05` fee-burn floor deductions (`S_n + floor(G_n / 2) - U_required`, with $G_n$ and the required underclaim $U$ as in C16 and P05; explicit burns do not reduce $U$). Payouts are carved from that net amount, never added to `S_n`.

Winner selection, treasury script voting, and pre-consensus template enforcement (`PreConsensusPolicy`, `MSG_AVA_MEMPOOL_BATCH`) remain **Avalanche soft block-parking policies** in `Chainstate::ConnectTip` (`ParkBlock` / `UnparkBlock`), never hard consensus rules. They do not become inputs to deterministic block validation, `UtxoRoot`, `MonetaryState`, or historical IBD replay. Because all three payouts (`Miner`, `Staker`, `Treasury`) are outputs of `vtx[0]` (`CoinbaseTx`), and `vtx[0]`'s outputs are pipelined into `UtxoRoot` in Block $h+1$ ([P02](commitments-and-state.md)), adding the staker and treasury outputs to `vtx[0]` changes zero bytes of `Subtree A` or `UtxoRoot` in finalized pre-consensus mempool overlays $L_k$, and peers receiving a transaction-free `tmplblock` (`Header || CoinbaseTx`) verify both `StakingRewardsPolicy` and `TreasuryPolicy` directly from `tmplblock.coinbase_tx` before connecting the block.

Reward and voting weights remain linear in admitted stake. Use a bounded active-proof table (`AVALANCHE_MAX_ACTIVE_PROOFS`) to bound operational resources; admission/eviction must be tested separately. Linearity alone does not make a top-K admission rule pooling-neutral or prove quorum security. Reuse upstream proof validation, conflict handling and winner tests, then add V2 tests for absent winners, alternative winners, staker-voted treasury rotation, restart/replay, reorgs, fee burns and coinbase resource deductions.

## Decisions to confirm before genesis freeze

Confirm token lifecycle/identity (`D05`), the Avalanche payout integration/network profile, the recommended bootstrap shift, initial monetary parameters and money limit ([issuance calibration](../research/plans/lotus-v2-issuance-calibration.md)), a measured V2 GPU hash rate, exact integer economic simulations, and independent genesis/first-block/undo vectors. Treasury contracts are not an open architecture alternative.

---

## References

1. **[Chancellor 2026]** Shammah Chancellor, *"Adaptive PoW Monetary Policy Without Oracles: A Constructive Mechanism for Pseudo-Stability via Work-Coupled Tail Emission and Burn"*, Lotus Network Technical Paper, 2026.
2. **[Nakamoto 2008]** Satoshi Nakamoto, *"Bitcoin: A Peer-to-Peer Electronic Cash System"*, October 2008 (`https://bitcoin.org/bitcoin.pdf`).
3. **[Lundeberg 2020]** Mark B. Lundeberg, *"ASERT (`aserti3-2d`): Absolutely Scheduled Exponentially Rising Targets"*, Bitcoin Cash Specification, July 2020.
4. **[Buterin et al. 2019]** Vitalik Buterin, Eric Conner, Rick Dudley, Matthew Slipper, Ian Norden, and Abdelhamid Bakhta, *"EIP-1559: Fee market change for ETH 1.0 chain"*, Ethereum Improvement Proposals, April 2019.
5. **[Roughgarden 2020]** Tim Roughgarden, *"Transaction Fee Mechanism Design for the Ethereum Blockchain: An Economic Analysis of EIP-1559"*, `arXiv:2012.00854`, December 2020.
