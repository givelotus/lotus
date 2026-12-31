# Monetary rules

This page specifies how Lotus issues XPI and what limits its amounts: the denomination, the block subsidy (a bootstrap payment plus a work-responsive tail), the coinbase claim, the per-amount limit, the subsidy index with the dust limit and coin rent it drives, coin expiry, and how block construction divides a coinbase. The 92-byte `MonetaryState` record that carries the issuance state is specified in [state](state.md) and laid out in [serialization](serialization.md#monetary-record).

Index convention: issuance step `n >= 0` is block height `n + 1`. Genesis commits the initial state without advancing any recurrence ([genesis and monetary indexing](state.md#genesis-state-and-monetary-indexing)).

## Constants

The rules are the same on every network. Only the genesis work differs.

| Constant | Symbol | Value |
| --- | --- | --- |
| Atoms per XPI | | 1,000,000 ($10^6$) |
| Bootstrap shift | $k_{\text{boot}}$ | 22 |
| Bootstrap reserve at genesis | $R_0$ | 42,000,000,000,000 XPI ($4.2 \times 10^{19}$ atoms) |
| First bootstrap payment | $B_0 = R_0 \gg 22$ | 10,013,580.322265 XPI (10,013,580,322,265 atoms) |
| Base tail | $T_g$ | 2,400,000 XPI (2,400,000,000,000 atoms) |
| Averaging shift for work | $k_{\text{ref}}$ | 19 ($2^{19}$ = 524,288 blocks, about 2.0 years) |
| Tail ceiling | $T_g\,2^{k_{\text{ref}}/2}$ | 724 $T_g$, 1,737,785,625 XPI |
| Per-amount limit | `MAX_MONEY` | $2^{62}$ atoms, about 4.61 trillion XPI |
| Genesis issuance | | zero |
| Index anchor | $T_{\text{idx}}$ | 7,000 XPI |
| `DUST_LIMIT` | | 10,000 atoms at launch |
| Coin rent | | 1 atom per block per coin at launch |
| Genesis work | $W_g$ | The per-block work of each network's genesis target ([genesis](network-parameters.md#genesis)) |

- Block 1 has gross entitlement $S_0 = B_0 + T_g = 12{,}413{,}580.322265$ XPI.
- The anchors are compiled constants of each network's monetary profile (`LaunchMonetaryProfile`, fields `boot_shift`, `dust_limit`, `genesis_tail`, `genesis_work`, `ref_shift`, `index_tail`). Changing any of them is a consensus change.

Node: `src/lotus_v2/monetary.cpp:124-147` (`LaunchMonetaryProfile`, per-network profiles), `src/lotus_v2/monetary.h:104` (`LAUNCH_BOOTSTRAP_RESERVE_XPI`), `src/consensus/amount.h:211` (`MAX_MONEY`).

## Denomination

- Consensus amounts (`value:u64`, `bootstrap_reserve:u128`, `tail_subsidy:u64`) are integer atoms. 1 XPI = 1,000,000 atoms (6 decimal places).
- Standard wallet interfaces display 2 decimal places (`1.00 XPI`) and hide the lower 4 sub-cent places (`0.00_0000`) by default.
- Consensus has 10,000 integer ticks per 0.01 XPI for fees and micro-stamps.
- The standard payment's fee at launch is 13,912 atoms (0.013912 XPI, [relay fee](costs-and-fees.md#the-fee)), about one displayed unit.

The values derive from the owner's goals of about 100 billion XPI after 4 years and a miner breaking even at about 2 cents per XPI, using the paper's reference-equilibrium method. The calibration's inputs (discrete-GPU hash rate, power, hardware cost, electricity, launch fleet) are estimates; its one measured input is a hash rate of 2.24 GH/s on an Apple M5 Max GPU.

## Block subsidy

The coinbase is the only native issuance. Each block's subsidy is

$$S_n = B_n + T_n$$

from block 1, with no halvings and no regime switch.

- $B_n$ (`u64` atoms) is the bootstrap payment, drawn from the unissued bootstrap reserve $R_n$ (`u128` atoms).
- $T_n$ (`u64` atoms) is the work-responsive tail.
- $R_n$ and $T_n$ are carried in `MonetaryState` (`bootstrap_reserve:u128 || tail_subsidy:u64 || prev_work:u256 || ref_work_acc:u288`) and are known before a miner chooses issuance step $n$'s timestamp or nonce.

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
- Profile constraints: `0 < W_g < 2^128` (so the [subsidy-index](#the-subsidy-index) radicands fit `u384`), positive input work, `0 < T_g`, `1 <= k_ref <= 32` (`MAX_REF_SHIFT`), and $\max(1, R_0 \gg k_{\text{boot}}) + T_g\,2^{k_{\text{ref}}/2} \le$ `MAX_MONEY`, so every block's subsidy is in `MoneyRange`. Zero work or zero anchors are invalid.

Node: `src/lotus_v2/monetary.cpp` `NextReference`, `MovingTail`, `ValidateProfile`; `src/lotus_v2/monetary.h:63` `MAX_REF_SHIFT`.

### Checked redundancy in the record

- An accepted parent state has `prev_work` equal to the authenticated parent work and `tail_subsidy == isqrt(T_g^2 * prev_work // (ref_work_acc >> k_ref))`. A block rejects a parent state that does not.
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

The reference moves because work counts hashes, and the cost of a hash falls whenever hardware improves. A fixed comparison with genesis work would pay a permanently higher tail after every hardware generation.

### Why issuance depends on height, not time

| Choice | Implementation requirement | Incentive and conservation behavior |
| --- | --- | --- |
| **Height-based telescoping reserve (Lotus)** | `B_n = max(1, R_n >> k_boot)` when `R_n > 0`, `R_{n+1} = R_n - B_n` (`u128` state) | Exact conservation $\sum B_n = R_0$; no direct reward from manipulating timestamps; a bit shift |
| Current-header timestamp decay | Exact function of time and origin, overflow and large-gap bounds | A smaller permitted timestamp can raise current reward while moving difficulty costs to later miners; does not telescope without a separate cap |
| Parent-derived timestamp decay | Exact lag and ancestor definition | Removes the miner's direct control of its own decay input, but does not prove honest timestamps |

Chain bytes alone do not reveal physical discovery time: the same valid header history can follow different real-time histories. A deterministic function of those bytes therefore cannot certify exact discovery time.

## Coinbase claim

| Symbol | Meaning |
| --- | --- |
| $F$ | Total native fees of issuance step $n$'s ordinary transactions |
| $T_{\text{tok}}$ | Mandatory [token-output burn](costs-and-fees.md#token-output-burn) |
| $G = F - T_{\text{tok}}$ | Remaining native fees |
| $B$ | Total mandatory [fee burn](costs-and-fees.md#fee-burn) |
| $C$ | Actual coinbase output sum |
| $U = S_n + F - B - C \ge 0$ | Underclaim |

```text
C <= S + floor(G/2)                    the coinbase entitlement
U  = S + floor(G/2) - C                the underclaim, burned
```

- The coinbase entitlement is $S_n + \lfloor G/2 \rfloor$: the subsidy plus the half of the fees that does not burn, the fees counted after each transaction's token burn is taken out of them, and nothing else.
- A coinbase that claims one atom more is invalid (`bad-cb-amount`).
- The entitlement has one definition, which the block rule, a block template's claim and the coinbase split all use.
- There is no required underclaim: `U_required = 0`. A miner may claim less than the entitlement, and whatever it leaves is burned.
- The coinbase has no fee-paying inputs and pays nothing for itself. The miner is not billed for the coinbase, the header, the transaction count, the transaction-frame prefixes, the transaction tree, the state root or the header hashes (owner decision 2026-12-05).
- No burn follows the block's cost. The floor is owed by each transaction, never by the block or its coinbase, so a block with no transactions owes nothing.
- Explicit burn outputs are counted separately and are not underclaim. With `Burn_explicit` the sum of `value` across all native `IS_BURN` outputs in the block, the net spendable native supply change is $C - F - \text{Burn}_{\text{explicit}} = S_n - B - U - \text{Burn}_{\text{explicit}}$.
- Coinbase payout distribution, including Avalanche-selected payouts, divides the claim and never increases it ([coinbase payouts](#coinbase-payouts)).
- Genesis is a fixed block with zero native issuance and is exempt from the recurring fee rules ([state](state.md#genesis-state-and-monetary-indexing)).
- Coinbase output amounts use fixed-width encoding, so changing the claim does not change its serialized length.
- The entitlement is computed in 128-bit integers.

### The claim in the node

- Block connection allows a coinbase the parent state's bootstrap payment and tail plus the unburned half of the block's fees, with no further burn. The miner claims exactly that amount.
- Every network runs this rule with the 92-byte record; regtest runs it at $W_g = 2$.
- The node's arithmetic and record encoding are checked row for row against the reference model (`tools/lotus-v2-reference`, `monetary.py`) by `src/lotus_v2/monetary_test/check_reference.py`. The functional test `test/functional/feature_launch_issuance.py` replays a mined chain through the reference model block by block.

## Long-run supply

Because $\sum B_n = R_0$ is finite, long-run net issuance per block is $\Delta M_n = T_n - \text{Burn}_n$. $\text{Burn}_n$ is the sum of the mandatory native fee burns `B`, any coinbase underclaim `U`, and explicit `IS_BURN` outputs. Supply stabilizes where per-block burns match the tail. If burns never catch up, supply keeps growing by $T_n$ per block, which is $T_g$ at steady work. Nothing in consensus stops issuance, and no parameter bounds total issuance, because the tail is paid forever.

### Time bounds the total

With nothing burned, gross issuance after $Y$ years is $R_0 + 262{,}980 \cdot Y \cdot T_g$, plus less than 1.74 trillion XPI for each lasting rise in work; at most $R_0 + 262{,}980 \cdot Y \cdot T(W_{\max})$, where $T(W_{\max})$ is the tail at the largest per-block work in that time. At the launch values (about 631 billion XPI of tail a year):

| Years | Gross issuance, steady work | Share of $2^{64}$ atoms |
| --- | --- | --- |
| 10 | 48.3 trillion XPI | 262% |
| 40 | 67.2 trillion XPI | 365% |
| 100 | 105.1 trillion XPI | 570% |
| 500 | 357.6 trillion XPI | 1,938% |

- The absolute ceiling, every block at the largest possible tail, is $R_0 + 262{,}980 \cdot Y \cdot 724\,T_g$. No work sequence sustains it, because the tail returns to $T_g$ once work stops rising.
- The bootstrap reserve alone, $R_0 = 4.2 \times 10^{19}$ atoms, is about 9.1 times `MAX_MONEY`. `MAX_MONEY` bounds single amounts, not total issuance ([per-amount limit](#per-amount-limit)).

## Per-amount limit

| Constant | Value |
| --- | --- |
| `MAX_MONEY` | `2^62` atoms (4,611,686,018,427,387,904 atoms, about 4.61 trillion XPI) |

`MAX_MONEY` is half the signed 64-bit range. It replaces the `MAX_MONEY = 21000000 * COIN` inherited from Bitcoin ABC, which with ABC's `COIN = 10^8` is $2.1 \times 10^{15}$ atoms (2.1 billion XPI), less than the first two days of issuance.

### Amounts, not supply

- `MoneyRange(v)` holds when `0 <= v <= MAX_MONEY`.
- A native output (spendable or `IS_BURN`) with `value` outside `MoneyRange` is invalid before any input is resolved, because its value counts in the transaction's checked output sum.
- Every native fee and stake amount must also be in `MoneyRange`.
- Every token amount in an output or mint is limited the same way, and an amount outside `MoneyRange` is invalid. One limit covers every amount.
- Within one transaction the inputs of an asset, and its outputs, each total at most `MAX_MONEY`, for native XPI and each token ID separately ([transactions](transactions.md)).
- This limits amounts, not supply. `MonetaryState` keeps no supply total for any asset, and no rule caps or clips the subsidy.
- Every monetary profile satisfies `max(1, R_0 >> k_boot) + 724 T_g <= 2^62`: the largest bootstrap payment plus the tail's ceiling. A block subsidy therefore always fits `MAX_MONEY`.

### Block and chain totals

- Every sum of native amounts (transaction inputs and outputs, block fees, coinbase entitlement and payouts, stake totals) uses checked arithmetic and rejects on overflow. Two amounts of `MAX_MONEY` already add to one past the signed 64-bit range.
- The fees of a block's transactions may total more than $2^{62}$, and more than $2^{64}$.
- The coinbase entitlement, the fee burn and every supply total are computed in wider integers (checked 128-bit) and are not compared with `MAX_MONEY`.
- Every single amount (an output, one transaction's fee, a block's subsidy, at most 1.75 billion XPI) stays inside `MAX_MONEY`.
- Supply totals pass $2^{63}$ atoms (about 9.2 trillion XPI) within the first years. The reserve alone is 9.1 times $2^{62}$ and 2.3 times $2^{64}$ atoms. The one consensus field that holds an aggregate, `bootstrap_reserve`, is 128 bits.
- Non-consensus supply totals (coin-set statistics, indexers, explorers, exchange ledgers) must use 128-bit integers or decimals.

## The subsidy index

$$I_n = \frac{S_n}{S_{\text{ref}}} \cdot \frac{\bar W_{n-1}}{W_{n-1}}$$

is the subsidy a block pays per unit of parent work, relative to the reference subsidy $S_{\text{ref}}$ per unit of **reference work** $\bar W$. Amounts in atoms are scaled by $\sqrt{I_n}$.

- It needs no new `MonetaryState` field: $S_n$, $W_{n-1}$ and $\bar W_{n-1}$ are all in the parent record, which for the next block is the state of the chain tip.
- Fees miners keep are not counted: there is no fee average and no clamp.

### The reference work moves

$\bar W_{n-1} = \texttt{ref\_work\_acc} \gg k_{\text{ref}}$ is the carried average of per-block work over about $2^{k_{\text{ref}}}$ blocks (two years), the same number the tail is paid against (owner decision 2026-12-11). The tail is $T = T_g\sqrt{W/\bar W}$; the index contains the inverse ratio, $\sqrt{\bar W/W}$. When work jumps, the tail rises and indexed amounts fall by the same factor, and both return to their resting values as the average catches up.

### The index reads 1 at launch

$S_{\text{ref}}$ is the subsidy of a network's first block under launch conditions: the first bootstrap payment $R_0 \gg k_{\text{boot}} = 10{,}013{,}580.322265$ XPI plus the genesis tail $T_g = 2{,}400{,}000$ XPI, that is $12{,}413{,}580.322265$ XPI or 12,413,580,322,265 atoms. It is derived from those constants, not stored. At genesis $\bar W = W_g$, so in block 1 of a chain mined at $W_g$ the index is exactly 1. Each network's $W_g$ is the work of its own genesis target, and testnet follows the same difficulty rule as mainnet with no exception ([blocks](blocks.md)), so its index also reads 1 at its first block.

### One function

With `x` an amount in atoms at launch:

```text
indexed(x, round) = isqrt or ceil_isqrt( floor( floor(x² · S · W̄ / W) / S_ref ) )      exact, u384
```

Three amounts are read through it, each from one named launch constant:

| Amount | Launch value | Rounding | Function |
| --- | --- | --- | --- |
| Base rate of the [fee floor](costs-and-fees.md#consensus-fee-floor) (consensus); the relay rate of a quiet chain is 4 times it (policy) | 3,700 atoms per 1,000 `cu` (`FEE_FLOOR_BASE_PER_KCU`); relay 14,800 | up, never 0 | `fee_floor_base_rate` / `FeeFloorBaseRate` |
| [Dust limit](#dust-limit) (consensus) | 10,000 atoms (`DUST_LIMIT`) | up, never 0 | `indexed_dust_limit` / `IndexedDustLimit` |
| Coin rent per block per coin (consensus) | 1 atom (`UtxoLifespanParams::rent_atoms_per_block`) | up, never 0 | `indexed_rent_per_block` / `IndexedRentPerBlock` |

- Rent is carried as atoms times $2^{32}$ so that it does not round to zero or move in whole-atom steps when the index is below 1.
- The number of blocks an amount pays for is `floor(atoms · 2^32 / rent)`, rounded down (`indexed_rent_lifetime` / `IndexedRentLifetime`).
- All three are read from the committed `MonetaryState` of the parent of the block they apply to, so every node computes the same integers; that is what lets the fee floor, the dust limit and the rent be consensus rules.
- The fee floor adds a term for how full the block is; the dust limit and the rent do not.

### What is indexed

| Item | Indexed |
| --- | --- |
| The base rate of the fee floor, and with it the relay fee rate (policy) | by $\sqrt{I_n}$, from the parent's state; for relay, from the state of the chain tip |
| The fullness term of the fee floor | no: it is two subsidies spread over the block's capacity, so it follows the subsidy itself |
| The dust limit, for every native output, coinbase outputs included | by $\sqrt{I_n}$, from the parent's state |
| Coin rent | by $\sqrt{I_n}$, from the parent's state |
| Token burn | twice the indexed dust limit (`TokenOutputBurn`, `src/lotus_v2/monetary.h`) |
| The `cu` schedule, the block's capacity | no (they measure capacity, not price) |

### Range

The carried average includes the tip's own work, so $\bar W / W \ge 2^{-k_{\text{ref}}}$ and the tail is at most $T_g \cdot 2^{k_{\text{ref}}/2}$. With the bootstrap spent the index factor is therefore never below about 0.016 on mainnet: the base rate never falls under 61 (a relay rate of 244), the dust limit never under about 164 atoms.

### What a change in work does

Mainnet constants, quiet chain; relay fee of the standard payment / rent per coin per year / dust limit, in atoms (`docs/lotus/tools/index_sim.py` with the 10,000-atom dust limit). The simulation counts a year as 262,800 blocks (365 × 720); the node's year for coin lifetimes is 262,980 blocks:

| Work per block from block 1 | At once | 1 month | 6 months | 2 years | 5 years |
| --- | --- | --- | --- | --- | --- |
| Steady | 13,912 / 262,800 / 10,000 | 13,886 / 262,247 / 9,979 | 13,740 / 259,510 / 9,875 | 13,236 / 250,004 / 9,514 | 12,314 / 232,551 / 8,849 |
| × 100 | 2,305 / 43,504 / 1,656 | 4,035 / 76,155 / 2,898 | 7,257 / 137,062 / 5,216 | 10,844 / 204,814 / 7,794 | 11,867 / 224,144 / 8,530 |
| × 10 | 5,242 / 98,963 / 3,766 | 5,926 / 111,900 / 4,259 | 8,115 / 153,230 / 5,831 | 11,089 / 209,391 / 7,968 | 11,908 / 224,923 / 8,559 |
| ÷ 10 | 40,984 / 774,168 / 29,459 | 40,154 / 758,449 / 28,861 | 36,292 / 685,553 / 26,087 | 25,892 / 489,050 / 18,610 | 15,725 / 297,004 / 11,302 |

The slow fall under steady work is the bootstrap decaying.

### The index anchor prices nothing

The profile constant $T_{\text{idx}} = 7{,}000$ XPI (`index_tail`) must be positive and its value enters no price.

## Dust limit

| Constant | Value |
| --- | --- |
| `DUST_LIMIT` | 10,000 atoms (0.01 XPI) |

- A spendable native output (`flags` `0x00` or `0x04`) of a version 7 transaction holds at least the dust limit of the block that includes it. A transaction with a smaller one is invalid (`bad-txns-vout-dust`).
- The dust limit of a block is `max(1, indexed(DUST_LIMIT))`, rounded up, read through [the subsidy index](#the-subsidy-index) from the `MonetaryState` its parent committed. Under launch conditions it is `DUST_LIMIT` itself.
- One check is made in two places. Every transaction of a block, the coinbase included, is checked against that block's limit when the block is connected. A transaction entering the mempool is checked against the limit of the next block.
- The limit can rise from one block to the next. When it does, the mempool removes every transaction with an output below the new limit, with its descendants, so a block template is never refused for dust. That is the one re-check a new tip causes.
- A wallet that wants an output to stay valid while it waits gives it more than the published limit.
- A native burn output may carry zero, and a token output pays the [token burn](costs-and-fees.md#token-output-burn) instead.
- A coinbase share too small to make an output is not paid as one ([small shares](#small-shares)).

The launch dust limit is 10,000 atoms, 0.01 XPI: `dust_limit` in `LaunchMonetaryProfile` (`src/lotus_v2/monetary.cpp`). The relay fee is not set by it: it is anchored by the reference subsidy, so that a payment costs about 0.014 XPI at launch.

## Coin expiry

Every coin has an expiry height, fixed in its record when it is created ([serialization](serialization.md#coin-record)) and never changed. Before that height only the coin's own script can spend it. From that height on anyone may spend it and keep its value, and the owner still can too, until someone does.

| Question | Answer |
| --- | --- |
| Why do coins expire? | Every node stores every unspent coin. Without expiry, coins whose keys are lost would stay in that set forever and it would only grow. Letting anyone take an expired coin gives people a reason to clear it out. |
| When? | 262,980 blocks after the coin is created, one year at two minutes a block. More if its transaction paid for more. |
| How is a longer life bought? | With a larger fee on the transaction that creates the coin: 0.26298 XPI per coin for each extra year at the launch rate, up to about 80 years in all. |
| Who gets an expired coin? | Whoever's spend of it is first in a block. It need not be a miner. |
| What should a holder do? | Send each coin to yourself before its expiry height, or use a wallet that does it for you. |

| Network | `min_blocks` | `max_blocks` |
| --- | --- | --- |
| Mainnet and testnet | 262,980 (one year, 365.25 days of 120-second blocks) | 21,024,000 (29,200 days, about 80 years) |
| Regtest | 1,000 | 21,024,000 |

Expiry is counted in blocks, not dates. If blocks come more slowly than one every two minutes, a coin expires later by the calendar; if faster, sooner.

### Lifetime

- A transaction with fee $F$ that creates $k$ coins (its outputs that are not burns) gives each of them the fee share $\lfloor F / k \rfloor$.
- A coin created at height $h$ expires at $h + \min(\texttt{max\_blocks},\ \texttt{min\_blocks} + \lfloor \text{share} \cdot 2^{32} / \text{rent} \rfloor)$.
- `rent` is the rent of the block that creates the coin: the atoms one coin pays for one block of lifetime, times $2^{32}$, read through [the subsidy index](#the-subsidy-index) from the parent's committed state. It is 1 atom per block under launch conditions.
- The lifetime is rounded down, and later rent rates do not move it.
- The whole fee counts, including the half that is burned and any [token burn](costs-and-fees.md#token-output-burn). There is no separate rent payment.
- $F$ excludes burned value, so a burn output buys no lifetime.
- A coinbase pays no fee and its coins live `max_blocks`.
- Spending a coin ends it. The coins that transaction creates, change included, start new lives from their own block; time left on the old coin does not carry over. Receiving more coins at the same address does nothing for the coins already there.

### What a longer life costs

The second column is at the launch rent of 1 atom per block. The third is at the rent of mainnet block 98 (December 2026), 3.152 atoms per block: the rent follows the subsidy index, which rises when mining work falls.

| Life of the coin | Fee share at launch rent | Fee share at block 98 |
| --- | --- | --- |
| 1 year (262,980 blocks) | 0 XPI | 0 XPI |
| 2 years | 0.262980 XPI | 0.828991 XPI |
| 5 years | 1.051920 XPI | 3.315962 XPI |
| 10 years | 2.366820 XPI | 7.460913 XPI |
| The maximum, about 80 years | 20.761020 XPI | 65.444839 XPI |

- **An ordinary payment.** At launch the standard payment pays 13,912 atoms and creates two coins, the payment and the change. Each has a fee share of 6,956 atoms, so each lives 262,980 + 6,956 = 269,936 blocks: one year and about 9.7 days.
- **Two coins for five years each.** The fee is divided between the coins, so the transaction pays 2 × 1.05192 = 2.10384 XPI at launch rent.
- The price is per coin, whatever the coin holds. One large coin costs no more to keep than one small one.
- Rent for the next block is in RPC `getfeerateinfo` (`rent_atoms_per_block_q32`) and Chronik `GET /status`.
- A node refuses to broadcast a fee over 100 times what it requires unless the caller names a higher maximum ([the cap on a broadcast](costs-and-fees.md#the-cap-on-a-broadcast)). For one coin sent to oneself that allows about five years.

### Who may spend

- **The owner.** A spend that satisfies the coin's own paths (input kind `01`) is valid at any height for as long as the coin is unspent, before and after its expiry.
- **Anyone, after expiry.** In a block of height $h \ge$ `expiration_height` the coin may also be spent by an **expired spend**, input kind `04` ([serialization](serialization.md#expired-spend)): 41 bytes, with nothing after the flags byte, no path index, no witness, and no script runs.
- An expired spend of a coin that has not expired is invalid (`bad-txns-input-not-expired`).
- The coin's native value and token amount enter the transaction as any spent coin's do, so whoever spends it receives its full value, less the ordinary fee of the transaction.
- The `TxID` commits to every input's kind, so a signed input cannot be turned into an expired spend or back.

### When two people claim the same coin

Two claims to one expired coin, or a claim and the owner's own spend, are an ordinary conflict: at most one can be in the chain, and the one in a block wins.

- A node keeps the first of them it receives and refuses the other (`txn-mempool-conflict`).
- Where [Snowstorm](snowstorm.md) is running, nodes vote on which one the next block should hold, as they do for any conflict. That vote decides between transactions people have sent. It does not assign expired coins to anyone, and it is not a validity rule.
- A miner may put its own claim in a block it finds, and that block is valid. A miner has no other privilege: the claim is an ordinary transaction that pays the ordinary fee, not part of the coinbase.
- The node does not look for expired coins or claim them by itself.

### Which coins expire

| Coin | Life |
| --- | --- |
| Coinbase coins: the miner's, the staker's and the treasury's shares, and [pool payouts](mining-pool.md) made in the coinbase | `max_blocks`, about 80 years. Once spent, the new coins follow the ordinary rule |
| Token coins | The ordinary rule. After expiry anyone may take the tokens |
| Contract, multisig and time-locked coins | The ordinary rule. An expired spend runs no script, so no condition in the script protects the coin after its expiry |
| Staked coins | The ordinary rule. A stake proof does not extend a coin's life, and the proof ends when anyone spends the coin |
| Small coins | The ordinary rule. The [dust limit](#dust-limit) applies when a coin is created, not when it expires |
| Burn outputs | None. They never enter the coin set |

A time lock that ends after the coin's expiry height gives everyone else a chance to take the coin before its owner can spend it. Fund such a coin with a fee that buys a life longer than the lock.

### What a holder should do

- Spend each coin to an address of your own before its expiry height. The new coin starts a new life. The coin's expiry height is `expiryheight` in RPC `gettxout` and `listunspent`, and `expiry_height` in Chronik.
- Vase Web does this by itself while it is open and unlocked. It renews a coin once about six months or less remain, aims for five years, and spends at most 2% of the amount on the fee. It only warns about tokens, and about amounts too small to renew within that limit. Open it at least once every six months.
- The node's own wallet reports expiry heights but neither renews coins nor warns. The same care is needed for keys kept offline.
- A recovery code restores keys, not coins: a backup left untouched does not stop its coins from expiring.
- If a coin has expired and is still unspent, spend it at once. It is yours until someone else's claim is in a block.

### Nothing else happens at expiry

No block removes coins on its own, nothing is burned, and no payment is made for removing a coin. The coinbase does not change. An expired coin stays in `UtxoRoot` until a transaction spends it, and then leaves it as any spent coin does.

Node: `ComputeCoinTerms`, `MAIN_UTXO_LIFESPAN` (`src/lotus_v2/sparse_state.h`); `CheckExpiredSpend` (`src/consensus/tx_verify.cpp`); `test/functional/feature_expired_spend.py`.

## Coinbase payouts

A coinbase is divided three ways: 50% to the miner, 25% to the staking reward winner and 25% to the treasury. Before the node has an Avalanche quorum and a staking winner, the staking share goes to the miner, so the split is 25% treasury and 75% miner.

The split is enforced by Avalanche and by block construction, not by consensus validation. A node with a quorum parks a block whose coinbase does not follow it; a node without one enforces nothing. Consensus checks only the coinbase's total against the [entitlement](#coinbase-claim).

### One split, one function

- Every coinbase the node builds is divided by one function wherever it is assembled: the block assembler, `getblocktemplate` and the built-in pool (`SplitCoinbaseClaim`).
- The shares are of what the coinbase claims, the entitlement $R = S_n + \lfloor G_n / 2 \rfloor$. The staker and the treasury each get $\lfloor 25 R / 100 \rfloor$; the miner gets the rest, including every rounding remainder.
- Payouts are carved from $R$, never added to it.

Node: `src/node/miner.cpp:164` `SplitCoinbaseClaim`; `src/node/mining_pool.cpp:935`.

### Staking reward

- `StakeContenderCache` selects a winner relative to the parent block (`StakeContenderId = H(prevblockhash, proofid)`, polled as `MSG_AVA_STAKE_CONTENDER`).
- `StakingRewardsPolicy` (`src/policy/block/stakingrewards.cpp`) requires the coinbase to pay the winner its share at the native key address named by its proof.
- Until there is a quorum and a winner, the share goes to the miner.

### Treasury

- Each staker's proof carries its vote: a weighted list of payout addresses, or empty for the network's default slate.
- Each node tallies the eligible stake behind each slate itself (`TreasuryContenderCache`, `TreasuryPolicy`; `TreasuryContenderId = H(prevblockhash, CS(count) || outputs)`, polled as `MSG_AVA_TREASURY_CONTENDER`). The slate with the most eligible stake wins.
- The share goes to the voted slate, or to the default slate when there is no quorum or no vote.
- A slate fixes only proportions, because the vote precedes the block's fees. With treasury share $A$, output $i$ gets at least $\lfloor v_i A / \sum v \rfloor$; the rounding remainder goes to the first output.
- A slate that is empty or has no positive value never becomes a contender.
- An operator names the slate its node proposes with `-avalanchetreasuryaddress`. There is no other switch.

### Small shares

- A share or slate output below the block's [dust limit](#dust-limit) is not paid as an output.
- A slate output's amount goes to the first output kept. A share that leaves no output stays with the miner.

### Default treasury address

Each network's default slate is in [network parameters](network-parameters.md#default-treasury-slate).

### Built-in pool fee

- The node's [built-in pool](mining-pool.md) takes 5% of the miners' share by default (`-poolfeepercent`), paid to `-poolfeeaddress`.
- That address defaults to the same key as the default treasury slate but is a separate setting. A treasury vote does not move the pool's fee, and an operator may point either one elsewhere.

Node: `src/kernel/chainparams.cpp` `FUND_KEY_HASH`; `src/node/mining_pool.h:56` `DEFAULT_POOL_FEE_PERCENT`.

### Relation to block validity

- Winner selection, treasury voting and pre-consensus template enforcement (`PreConsensusPolicy`) are Avalanche block-parking policies (`ParkingPolicy`, `src/policy/block/parkingpolicy.h`) that `Chainstate::ConnectTip` applies only once the node has a quorum (`ParkBlock` / `UnparkBlock`). They never enter deterministic block validation, `UtxoRoot`, `MonetaryState` or historical replay.
- All three payouts (`Miner`, `Staker`, `Treasury`) are outputs of the coinbase. A block's coinbase outputs enter the coin set in the next block ([state](state.md)), so adding the staker and treasury outputs changes no byte of `Subtree A` or `UtxoRoot`.
- Reward and voting weights are linear in admitted stake.

## References

1. **[Chancellor 2026]** Shammah Chancellor, *"Adaptive PoW Monetary Policy Without Oracles: A Constructive Mechanism for Pseudo-Stability via Work-Coupled Tail Emission and Burn"*, Lotus Network Technical Paper, 2026.
2. **[Nakamoto 2008]** Satoshi Nakamoto, *"Bitcoin: A Peer-to-Peer Electronic Cash System"*, October 2008 (`https://bitcoin.org/bitcoin.pdf`).
