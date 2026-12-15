# Issuance, token identity and coinbase payouts

This page specifies how Lotus issues XPI: the denomination, the block subsidy (a bootstrap payment plus a work-responsive tail), the per-amount limit, how token IDs are formed, and how a block's coinbase is divided between the miner, the staking reward winner and the treasury. The canonical 92-byte `MonetaryState` record that carries the issuance state is specified in [state](commitments-and-state.md).

Index convention: issuance step `n >= 0` is block height `n + 1`. Genesis commits the initial state without advancing any recurrence.

## Constants

The rules are the same on every network. Only the genesis work differs.

| Constant | Symbol | Value |
| --- | --- | --- |
| Atoms per XPI | | 1,000,000 ($10^6$) |
| Bootstrap shift | $k_{\text{boot}}$ | 22 |
| Bootstrap reserve at genesis | $R_0$ | 42,000,000,000,000 XPI ($4.2 \times 10^{19}$ atoms) |
| First bootstrap payment | $B_0 = R_0 \gg 22$ | 10,013,580.322265 XPI (10,013,580,322,265 atoms) |
| Base tail | $T_g$ | 2,400,000 XPI (2,400,000,000,000 atoms) |
| Averaging shift for work | $k_{\text{ref}}$ | 19 ($2^{19}$ blocks, about 2.0 years) |
| Tail ceiling | $T_g\,2^{k_{\text{ref}}/2}$ | 724 $T_g$, 1,737,785,625 XPI |
| Per-amount limit | `MAX_MONEY` | $2^{62}$ atoms, about 4.61 trillion XPI |
| Genesis work, mainnet | $W_g$ | 1,800,000,641,450,944 (target `0x1a280830`) |
| Genesis work, testnet | $W_g$ | 858,993,459 (target `0x1d050000`) |
| Genesis work, regtest | $W_g$ | 2 |

- $W_g$ is the per-block work of each network's genesis target. The node refuses to build a network whose genesis bits have any other work.
- The mainnet $W_g$ is the expected work of an assumed launch fleet of 1,000 high-end GPUs (about 15 TH/s) in one 120-second block.
- Block 1 has gross entitlement $S_0 = B_0 + T_g = 12{,}413{,}580.322265$ XPI.

Node: `src/lotus_v2/monetary.cpp:124-147` (`LaunchMonetaryProfile`, per-network profiles), `src/lotus_v2/monetary.h:104` (`LAUNCH_BOOTSTRAP_RESERVE_XPI`), `src/consensus/amount.h:211` (`MAX_MONEY`).

## Denomination

- Consensus amounts (`value:u64`, `bootstrap_reserve:u128`, `tail_subsidy:u64`) are integer atoms. 1 XPI = 1,000,000 atoms (6 decimal places).
- Standard wallet interfaces display 2 decimal places (`1.00 XPI`) and hide the lower 4 sub-cent places (`0.00_0000`) by default.
- Consensus has 10,000 integer ticks per 0.01 XPI for fees and micro-stamps.
- The standard payment's fee at launch is 12,284 atoms (0.012284 XPI, [costs](resources-and-parameters.md)), about one displayed unit.

The values derive from the owner's goals of about 100 billion XPI after 4 years and a miner breaking even at about 2 cents per XPI, using the paper's reference-equilibrium method ([issuance calibration](../research/plans/lotus-v2-issuance-calibration.md), [monetary simulation](../research/plans/lotus-monetary-simulation.md) section 4c). The calibration's inputs (discrete-GPU hash rate, power, hardware cost, electricity, launch fleet) are estimates; its one measured input is a hash rate of 2.24 GH/s on an Apple M5 Max GPU.

## Block subsidy

Each block's subsidy is

$$S_n = B_n + T_n$$

from block 1, with no halvings and no regime switch.

- $B_n$ (`u64` atoms) is the bootstrap payment, drawn from the unissued bootstrap reserve $R_n$ (`u128` atoms).
- $T_n$ (`u64` atoms) is the work-responsive tail.
- $R_n$ and $T_n$ are carried in `MonetaryState` (`bootstrap_reserve:u128 || tail_subsidy:u64 || prev_work:u256 || ref_work_acc:u288`, [state](commitments-and-state.md)) and are known before a miner chooses issuance step $n$'s timestamp or nonce.

### Bootstrap reserve

$$B_n = \begin{cases} 0 & \text{if } R_n = 0 \\ \max\!\big(1,\, R_n \gg k_{\text{boot}}\big) & \text{if } R_n > 0 \end{cases}, \qquad R_{n+1} = R_n - B_n$$

- $R_0$ is 66 bits wide, which is why the field is 128 bits. Every $B_n$ fits `u64`.
- Each payment is a bit shift (at least 1 atom while $R_n > 0$) and a checked `u128` subtraction. No division and no floating point.
- The sum telescopes exactly: $\sum_{n=0}^{\infty} B_n = \sum (R_n - R_{n+1}) = R_0 = M_{\text{boot}}$. No rounding dust is lost or created. Once $R_n = 0$, $B_n = 0$ permanently.
- With $k_{\text{boot}} = 22$ ($2^{22} = 4{,}194{,}304$ blocks), the exponential mean lifetime τ is about 15.95 years at 2-minute blocks, about twice Bitcoin's $\tau = 21\text{M}/50 = 420{,}000$ ten-minute blocks ≈ 7.99 years. The continuous half-life $\tau \ln 2$ is about 11.06 years against Bitcoin's 4-year halving interval; $k_{\text{boot}} = 21$ would match Bitcoin within 0.3%.

Node: `src/lotus_v2/monetary.cpp` `BootstrapPayment` (line 162), coinbase allowance (line 491).

### Tail against a moving reference for work

```text
acc_(-1) = W_g << k_ref
acc_n    = acc_(n-1) + W_n - (acc_(n-1) >> k_ref)
A_n      = acc_n >> k_ref
T_0      = T_g
T_(n+1)  = isqrt((T_g * T_g * W_n) // A_n)
S_n      = B_n + T_n
```

- `acc` is the carried average of per-block work scaled by $2^{k_{\text{ref}}}$ (`ref_work_acc:u288`).
- For issuance step `n` (height `n+1`) the block pays `T_n` from its parent state. Its own validated target gives `W_n`, which first enters the average and then sets the next payment: `A_n` includes `W_n`. That order bounds the tail.
- At height 1, `T_0 = T_g` exactly.
- The tail has no floor and no clip.
- The numerator is a checked `u384` integer (at most 339 bits at $T_g = 2{,}400{,}000$ XPI and work $2^{256} - 1$), divided with floor rounding, then an exact integer square root. `acc` needs at most $256 + k_{\text{ref}}$ bits.
- Profile constraints: `0 < W_g < 2^128` (so the [subsidy-index](resources-and-parameters.md) radicands fit `u384`), positive input work, `0 < T_g`, `1 <= k_ref <= 32` (`MAX_REF_SHIFT`), and $\max(1, R_0 \gg k_{\text{boot}}) + T_g\,2^{k_{\text{ref}}/2} \le$ `MAX_MONEY`, so every block's subsidy is in `MoneyRange`. Zero work or zero anchors are invalid.
- The anchors and `ref_shift` are constants of each network. Changing any of them is a consensus change.

Node: `src/lotus_v2/monetary.cpp` `NextReference`, `MovingTail`, `ValidateProfile`; `src/lotus_v2/monetary.h:63` `MAX_REF_SHIFT`.

### Checked redundancy in the record

- An accepted parent state has `prev_work` equal to the authenticated parent work and `tail_subsidy == isqrt(T_g^2 * prev_work // (ref_work_acc >> k_ref))`.
- `ref_work_acc` is state, like the reserve. It cannot be recomputed from the parent header; a reorganisation restores it with the branch.
- A node that starts from a snapshot takes it from the `MonetaryState` the header commits to.
- The tail therefore depends on the carried `ref_work_acc`, not on the parent header alone.

### Properties of the tail

Each is checked in the reference model.

1. **Hard ceiling.** `acc_n >= W_n`, so `A_n >= W_n >> k_ref` and $T \le T_g\,2^{k_{\text{ref}}/2}$: 724 times the base tail, 1,737,785,625 XPI, at any work. The tail always fits `u64` and `MAX_MONEY`.
2. **Steady work pays the base tail.** If work holds at any level, `A_n` converges to it and the tail to $T_g$. Work growing at a steady rate $g$ per block pays $T_g\sqrt{1 + g\,2^{k_{\text{ref}}}}$.
3. **A lasting change in work is paid for once.** Work that rises by any factor and stays there adds in total less than $2\ln 2 \cdot 2^{k_{\text{ref}}}$ blocks of base tail (1.74 trillion XPI) while work is set from outside the tail, and half that once the tail funds mining.
4. **Fluctuating work lowers issuance.** The average is arithmetic and the square root is concave, so varying work pays less in total than the same mean work held steady. Switching hash power on and off cannot raise issuance. It moves about 7% of revenue per hash towards hash power that runs only while work is above its average, which pays only for hardware whose running cost exceeds about 93% of its total cost.
5. **Never zero, never undefined.** With every $W_n \ge 1$, `acc_n >= 2^k_ref`, so `A_n >= 1`. Work far below its average pays a small tail until the average follows it down.
6. **Scale invariance.** While $R_n \ge 2^{k_{\text{boot}}}$, both recurrences are homogeneous of degree 1 in currency units (scaling $R_0, T_0$ by λ scales every reward by λ up to floor rounding) and of degree 0 in work units (rescaling every $W_n$ and $W_g$ by $c$ cancels in $W_n / A_n$).

The tail leans against changes in work over periods shorter than the averaging period and is neutral over longer ones. $T_g$ is therefore the long-run tail, chosen for the long-run security budget and inflation rate: 2,400,000 XPI a block is about 0.6% of supply a year at year 100 before burns.

Why a moving reference: work counts hashes, and the cost of a hash falls whenever hardware improves. A fixed comparison with genesis work (`F(work) = isqrt(T_g^2 * work // W_g)`) paid a permanently higher tail after every hardware generation; a 100-fold gain cut the simulated year-40 price about tenfold ([monetary simulation](../research/plans/lotus-monetary-simulation.md) section 4c; the paper's section "A Moving Reference for Work").

### Long-run supply

Because $\sum B_n = R_0$ is finite, long-run net issuance per block is $\Delta M_n = T_n - \text{Burn}_n$. $\text{Burn}_n$ is the sum of the mandatory native fee burns `B`, any coinbase underclaim `U`, and explicit `IS_BURN` outputs ([consensus](../consensus.md)). Supply stabilizes where per-block burns match the tail. If burns never catch up, supply keeps growing by $T_n$ per block, which is $T_g$ at steady work. Nothing in consensus stops issuance.

## Coinbase claim in the node

- Block connection allows a coinbase the parent state's bootstrap payment and tail plus the unburned half of the block's fees ([consensus](../consensus.md)), with no further burn. The miner claims exactly that amount.
- Every network runs this rule with the 92-byte record.
- The node's arithmetic and record encoding are checked row for row against the reference model (`tools/lotus-v2-reference`, `monetary.py`) by `src/lotus_v2/monetary_test/check_reference.py`. The functional test `test/functional/feature_launch_issuance.py` replays a mined chain through the reference model block by block.
- Every transaction is charged `L(tx)` under the [cost schedule](resources-and-parameters.md#how-lotusd-applies-the-schedule).
- Regtest runs this rule at $W_g = 2$ ([consensus](../consensus.md#what-regtest-keeps-different)).

## Per-amount limit and the issuance bound

`MAX_MONEY = 2^62` atoms, about 4.61 trillion XPI and half the signed 64-bit range. It replaces the `MAX_MONEY = 21000000 * COIN` inherited from Bitcoin ABC, which with ABC's `COIN = 10^8` is $2.1 \times 10^{15}$ atoms (2.1 billion XPI), less than the first two days of issuance.

### Amounts, not supply

- `MoneyRange` bounds each native output value, fee and stake amount.
- A spendable native output above `MAX_MONEY` is invalid on sight, before any input is resolved.
- `MonetaryState` keeps no supply total. No rule caps or clips the subsidy.

### Per-transaction totals, per asset

- Within one transaction, the input values of an asset total at most `MAX_MONEY`, and so do its output values. This holds for native XPI and for each token ID separately ([consensus](../consensus.md)).
- A transaction with two inputs of $2^{62}$ of one token is invalid. So is one whose outputs of one asset total $2^{62} + 1$, whether the excess is a transfer, a burn output or a minted amount. A total of exactly $2^{62}$ is valid.
- Reason: two amounts of `MAX_MONEY` add to $2^{63}$, one past `INT64_MAX`. With each total at most $2^{62}$, every sum and difference in the asset-by-asset conservation check fits a signed 64-bit integer, so the check cannot overflow by construction.
- Each asset is counted on its own: one transaction may carry $2^{62}$ native atoms and $2^{62}$ units of each of several tokens.

### Block and chain totals

- The fees of a block's transactions may total more than $2^{62}$, and more than $2^{64}$.
- The coinbase entitlement, the fee burn and every supply total are computed in wider integers (checked 128-bit) and are not compared with `MAX_MONEY`.
- Every single amount (an output, one transaction's fee, a block's subsidy, at most 1.75 billion XPI) stays inside `MAX_MONEY`.
- Supply totals pass $2^{63}$ atoms (about 9.2 trillion XPI) within the first years. The reserve alone is 9.1 times $2^{62}$ and 2.3 times $2^{64}$ atoms. The one consensus field that holds an aggregate, `bootstrap_reserve`, is 128 bits.
- Non-consensus supply totals (coin-set statistics, indexers, explorers, exchange ledgers) must use 128-bit integers or decimals.

### Time bounds the total

With nothing burned, gross issuance after $Y$ years is $R_0 + 262{,}980 \cdot Y \cdot T_g$, plus less than 1.74 trillion XPI for each lasting rise in work. At the launch values (about 631 billion XPI of tail a year):

| Years | Gross issuance, steady work | Share of $2^{64}$ atoms |
| --- | --- | --- |
| 10 | 48.3 trillion XPI | 262% |
| 40 | 67.3 trillion XPI | 365% |
| 100 | 105.1 trillion XPI | 570% |
| 500 | 357.6 trillion XPI | 1,938% |

The absolute ceiling, every block at the largest possible tail, is $R_0 + 262{,}980 \cdot Y \cdot 724\,T_g$. No work sequence sustains it, because the tail returns to $T_g$ once work stops rising.

## Why issuance depends on height, not time

| Choice | Implementation requirement | Incentive and conservation behavior |
| --- | --- | --- |
| **Height-based telescoping reserve (Lotus)** | `B_n = max(1, R_n >> k_boot)` when `R_n > 0`, `R_{n+1} = R_n - B_n` (`u128` state) | Exact conservation $\sum B_n = R_0$; no direct reward from manipulating timestamps; a bit shift |
| Current-header timestamp decay | Exact function of time and origin, overflow and large-gap bounds | A smaller permitted timestamp can raise current reward while moving difficulty costs to later miners; does not telescope without a separate cap |
| Parent-derived timestamp decay | Exact lag and ancestor definition | Removes the miner's direct control of its own decay input, but does not prove honest timestamps |

Chain bytes alone do not reveal physical discovery time: the same valid header history can follow different real-time histories. A deterministic function of those bytes therefore cannot certify exact discovery time.

## Token identity

- A token ID is the root of its mint scripts: `TokenID = mint_root`, nonzero, where `mint_root` is a branch root over the token's mint scripts. A mint input names it in its outpoint TXID field.
- A token ID identifies an immutable mint policy, not a unique invocation or organization. Two issuers who want different assets from otherwise identical code must commit distinct constants in their programs; a script constructor should make that discriminator explicit.
- Holder authorization and transfer-policy preservation are separate obligations of the scripts.
- The chain shows only the mint leaves that have been used. A property of the policy, such as a cap or the absence of a backdoor leaf (including a leaf holding an unassigned `OP_SUCCESS_N` byte), holds only for someone who has the complete tree and recomputes its root. Indexers must not infer a token's policy from the mints they observe.
- A token ID does not include the ChainID. The same ID names a token on every network and on both sides of a chain split, and an anchor coin that predates a split can be consumed once on each side. Wallets, indexers and registries key tokens by `(ChainID, TokenID)`.
- A supply cap requires an authenticated cumulative state or an exclusively consumed initial allocation or authority; a stateless repeated signature check does not remember past issuance.
- A one-time mint consumes its unique anchor and checks the asset-specific delta. New certificates do not revoke old ones.

Node: `src/lotus_v2/transaction.h` input flag 3 (mint); `src/validation.cpp:6430` (mint input's `prev_txid` is the token ID).

## Coinbase payouts

A coinbase is divided three ways: 50% to the miner, 25% to the staking reward winner and 25% to the treasury. Before the node has an Avalanche quorum and a staking winner, the staking share goes to the miner, so the split is 25% treasury and 75% miner.

The split is enforced by Avalanche and by block construction, not by consensus validation. A node with a quorum parks a block whose coinbase does not follow it; a node without one enforces nothing. Consensus checks only the coinbase's total against the entitlement ([consensus](../consensus.md)).

### One split, one function

- Every coinbase the node builds is divided by one function wherever it is assembled: the block assembler, `getblocktemplate` and the built-in pool (`SplitCoinbaseClaim`).
- The shares are of what the coinbase claims, the entitlement $R = S_n + \lfloor G_n / 2 \rfloor$ ([consensus](../consensus.md)). The staker and the treasury each get $\lfloor 25 R / 100 \rfloor$; the miner gets the rest, including every rounding remainder.
- Payouts are carved from $R$, never added to it.

Node: `src/node/miner.cpp:164` `SplitCoinbaseClaim`; `src/node/mining_pool.cpp:935`.

### Staking reward (25%)

- `StakeContenderCache` selects a winner relative to the parent block (`StakeContenderId = H(prevblockhash, proofid)`, polled as `MSG_AVA_STAKE_CONTENDER`).
- `StakingRewardsPolicy` (`src/policy/block/stakingrewards.cpp`) requires the coinbase to pay the winner its share at the native key address named by its proof.
- Until there is a quorum and a winner, the share goes to the miner.

### Treasury (25%)

- Each staker's proof carries its vote: a weighted list of payout addresses, or empty for the network's default slate.
- Each node tallies the eligible stake behind each slate itself (`TreasuryContenderCache`, `TreasuryPolicy`; `TreasuryContenderId = H(prevblockhash, CS(count) || outputs)`, polled as `MSG_AVA_TREASURY_CONTENDER`). The slate with the most eligible stake wins.
- The share goes to the voted slate, or to the default slate when there is no quorum or no vote.
- A slate fixes only proportions, because the vote precedes the block's fees. With treasury share $A$, output $i$ gets at least $\lfloor v_i A / \sum v \rfloor$; the rounding remainder goes to the first output.
- A slate that is empty or has no positive value never becomes a contender.
- An operator names the slate its node proposes with `-avalanchetreasuryaddress`. There is no other switch.

### Small shares

- A share or slate output below the block's dust limit ([consensus](../consensus.md)) is not paid as an output.
- A slate output's amount goes to the first output kept. A share that leaves no output stays with the miner.

### Default treasury address

| Network | Default treasury slate |
| --- | --- |
| Mainnet | `xpi1pmuv6d58e3n6hn3yursftdpsm0x4aml9nakzy5vntrvqu82f849vqacwkmxke` |
| Testnet | `txpi1pmuv6d58e3n6hn3yursftdpsm0x4aml9nakzy5vntrvqu82f849vq7nrs8jmj` |
| Regtest | A published test key |

Both public networks pay one key held by the fund, key hash `df19a6d0f98cf579c49c1c12b6861b79abddfcb3ed844a326b1b01c3a927a958`.

### Built-in pool fee

- The node's [built-in pool](../mining-pool.md) takes 5% of the miners' share by default (`-poolfeepercent`), paid to `-poolfeeaddress`.
- That address defaults to the same key as the default treasury slate but is a separate setting. A treasury vote does not move the pool's fee, and an operator may point either one elsewhere.

Node: `src/kernel/chainparams.cpp` `FUND_KEY_HASH`; `src/node/mining_pool.h:56` `DEFAULT_POOL_FEE_PERCENT`.

### Relation to block validity

- Winner selection, treasury voting and pre-consensus template enforcement (`PreConsensusPolicy`, `MSG_AVA_MEMPOOL_BATCH`) are Avalanche block-parking policies (`ParkingPolicy`, `src/policy/block/parkingpolicy.h`) in `Chainstate::ConnectTip` (`ParkBlock` / `UnparkBlock`). They never enter deterministic block validation, `UtxoRoot`, `MonetaryState` or historical replay.
- All three payouts (`Miner`, `Staker`, `Treasury`) are outputs of `vtx[0]` (`CoinbaseTx`). A block's coinbase outputs enter the coin set in the next block ([state](commitments-and-state.md)), so adding the staker and treasury outputs changes no byte of `Subtree A` or `UtxoRoot` in finalized pre-consensus mempool overlays $L_k$.
- Peers receiving a transaction-free `tmplblock` (`Header || CoinbaseTx`) check `StakingRewardsPolicy` and `TreasuryPolicy` from `tmplblock.coinbase_tx` before connecting the block.
- There is no treasury covenant, genesis vesting contract, controller singleton coin, on-chain treasury state root, protocol faucet balance or treasury field in `MonetaryState`.
- Reward and voting weights are linear in admitted stake.

---

## References

1. **[Chancellor 2026]** Shammah Chancellor, *"Adaptive PoW Monetary Policy Without Oracles: A Constructive Mechanism for Pseudo-Stability via Work-Coupled Tail Emission and Burn"*, Lotus Network Technical Paper, 2026.
2. **[Nakamoto 2008]** Satoshi Nakamoto, *"Bitcoin: A Peer-to-Peer Electronic Cash System"*, October 2008 (`https://bitcoin.org/bitcoin.pdf`).
3. **[Lundeberg 2020]** Mark B. Lundeberg, *"ASERT (`aserti3-2d`): Absolutely Scheduled Exponentially Rising Targets"*, Bitcoin Cash Specification, July 2020.
4. **[Buterin et al. 2019]** Vitalik Buterin, Eric Conner, Rick Dudley, Matthew Slipper, Ian Norden, and Abdelhamid Bakhta, *"EIP-1559: Fee market change for ETH 1.0 chain"*, Ethereum Improvement Proposals, April 2019.
5. **[Roughgarden 2020]** Tim Roughgarden, *"Transaction Fee Mechanism Design for the Ethereum Blockchain: An Economic Analysis of EIP-1559"*, `arXiv:2012.00854`, December 2020.
