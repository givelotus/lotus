# Lotus V2: pricing transactions that shrink the coin set

Status: **historical research** (2026-11-19, pre-genesis). The refundable deposit proposed here was declined. The selected direction is to index dust to the cost of spending a coin and discount sweeps for work they actually save. This note changes no normative file and no code. Every figure comes from [`tools/lotus-v2-reference/research/utxo_credit/utxo_credit.py`](../../../../tools/lotus-v2-reference/research/utxo_credit/utxo_credit.py), which uses the reference's approved schedule, profile and fee functions unchanged and checks every "today" fee against `tools/lotus-v2-reference/vectors/fee_vectors.json`.

It builds on [P05](../../decisions/resources-and-parameters.md), [C14a–C16, C22a, C24–C25](../../consensus.md), [P02's Coin record](../../decisions/commitments-and-state.md), the [work-indexed fee floor](lotus-v2-work-indexed-fee-floor.md) (fee rule (c)) and its [review](lotus-v2-work-indexed-fee-floor-review.md), and the [constants audit](lotus-v2-constants-audit.md) (X10–X14).

## Recommendation in brief

**Every new coin prepays the deletion of its own state-tree key. Whoever later spends the coin gets that prepayment back as a discount.**

- The deposit is the P05 state-key charge the schedule already has: 151 `cu` for any coin up to 158 bytes, 163 `cu` at the largest. No new constant, cap or state field is needed.
- The deposit and the discount change only the *price* of a transaction: the linear burn term `L_tx` and the wallet fee. The *work* measure is unchanged: `C_tx`, `C_block`, the EMA, `Q` and the knee all still count every key update in the block where it happens.
- A shrinking transaction earns a real credit, not just a zero storage charge. The credit is funded by the deposits its coins' creators burned. It is at most the key charge of the input that carries it, so no signature, lookup, witness byte or hash is ever priced below cost.
- Coinbase coins and legacy coins carry no deposit and earn no credit. That keeps `L_own`, `K` and G3 exactly as approved.
- The knee stays as it is. The deposit term sits outside it.

At I = 1 on a quiet chain (E = E_min), the wallet fee in atoms:

| Transaction | Today | With the deposit | Change |
| --- | ---: | ---: | ---: |
| 1-in/2-out payment | 11,634 | 12,842 | +10.4% |
| 2-in/2-out payment | 19,018 | 19,018 | 0 |
| 10-in/1-out consolidation | 77,706 | 66,834 | −14.0% |
| 100-in/1-out consolidation | 983,272 | 863,680 | −12.2% |

The 100-input consolidation drops to 8,636 atoms per input. That is 9% below the 2-in/2-out payment's 9,509, where today it is 3% above. Most of what still separates it from a flat price is the knee, which a wallet avoids by consolidating in chunks of about 20 (section 6).

The change is one consensus commit before genesis (section 10).

---

## 1. Coins are not permanent: lifespan is active at genesis

The brief asked for this to be settled first, because it changes what "storage saved" means.

**Expiry is part of the genesis rules:**

- P02 has one Coin encoding. Every Coin carries `fee_per_output` and `expiration_height`, set when the coin is created and never changed. A record with `expiration_height = 0` is not canonical.
- The lifespan is `UTXO_MAX_LIFESPAN_BLOCKS` (21,024,000 blocks, about 80 years) for a coinbase coin. For any other coin it is `min(21,024,000, 131,400 + fee_per_output / 1)`.
- Phase 2 of block validation (consensus.md) rejects a spend of a coin with `expiration_height <= h`.
- C16 pays the cleaning-crew bounty for expired coins a block sweeps.
- The daemon sweeps expired coins as a deterministic part of block connection, at most 1,024 a block (`MAX_EXPIRY_SWEEPS_PER_BLOCK`, `src/lotus_v2/sparse_state.h`). It burns their value and pays the 2,000-atom bounty out of the burned half of the fees (`src/lotus_v2/monetary.cpp`).

**Gaps:**

- C16 and C22a still say "in profiles where `Coin-v2` expiry is active", although every profile now has it.
- The normative spec does not state the sweep: which coins, how many and in what order. It names neither the cap nor the bounty constant (constants audit X10, X11; decisions.md flags "expiry-sweep completeness").
- I found no `cu` charge for a sweep's key erasures, either in P05 or in the daemon's block cost.

**Consequences for this note:**

- An ordinary coin lives at least 131,400 blocks (182.5 days at 2-minute blocks), plus one block for every atom of `fee_per_output`, and at most about 80 years. A payment's outputs get about 5,800 extra blocks each (8 days). A 100-input consolidation's single output gets 983,272 (3.7 years).
- So removing a coin early saves storage until its expiry, not forever. Storage *time* already has a price in the protocol: the rent of 1 atom per coin per block beyond a free first 131,400 blocks.
- What has no price is the coin's **place in the state tree**. Its creator causes two key updates: the insert, and the erase that the spender or the sweep later performs. Today the creator pays only the insert. The erase is paid by the spender, or by nobody when the coin is swept.
- Expiry also makes consolidation routine. A wallet must touch every coin within about six months, and merging them is the cheapest way to do it.

## 2. Where the cost of a coin goes today

These are marginal `L` figures for a type-1 spend of a 116-byte coin, under the approved schedule (script section 1):

| | Total | State key | Coin read + bytes | Rest |
| --- | ---: | ---: | ---: | --- |
| Per input | 909 cu | 151 (17%) | 64 + 116 | 578: signature, witness bytes, hashing |
| Per output | 250 cu | 151 (60%) | | 90 wire bytes, 9 hashing |

At I = 1 and E = E_min a `cu` costs 8 atoms of fee (4 burned, 4 to the miner), so a 2-in/2-out payment is 19,018 atoms, or 9,509 per input.

The 100-in/1-out consolidation has `L = 91,188` and a knee surcharge of 31,720 `cu` (35% of `L`). That surcharge is the whole reason it costs more per input (9,832) than the 2-in/2-out payment. Without the knee it would cost 7,295 per input. **The knee, not missing storage credit, is what makes a large consolidation look expensive.** A 10-input consolidation already costs 7,770 per input today, 18% less than a payment.

## 3. The rule

### 3.1 Definition

```text
d(c)   = state_key(len(c))       P05's existing state-key charge for coin c:
                                 151 cu up to 158 bytes, 163 at 917 (the leaf hash grows by 64-byte blocks)

D_tx   = Σ d(c) over the spendable outputs tx creates
       − Σ d(c) over the coins tx consumes, except coinbase coins and legacy coins

P_tx   = C_tx + D_tx              the priced cost of tx
P_txs  = C_txs + Σ D_tx           over the block's ordinary transactions
```

In C25, `X = (P_txs · M) >> S_linear` replaces `(C_txs · M) >> S_linear` in `L_tx`. The rest of the floor is unchanged:

```text
L_own  = (C_own · M) >> S_linear                         unchanged: no coinbase deposit
L_tx   = isqrt( floor( floor(X² · S_n · W_g / W_(n−1)) / T_g ) )
Q      = max( C_block² >> S_quad , floor( S_n · e² / E_min² ) ),  e = (C_block − E_min)₊     unchanged
R_n    = L_own + L_tx + Q
E_(n+1)= E_n − (E_n >> w) + (C_block >> w)               unchanged: C_account, not P
```

Burn outputs never enter `UtxoRoot`, so they carry no deposit. A coin both created and spent in the same block nets to zero. The eligibility test reads only the consumed Coin record: its `coinbase` byte, and whether its output starts with the legacy marker `80`. The Coin encoding does not change.

### 3.2 Why each piece is shaped this way

- **Price, not work.**
  - The work measure stays honest. A block of consolidations really does every key erase, so `C_block`, the EMA and `Q` count them.
  - Only the atoms change hands in time. The creator pays the erase in advance, and the remover pays that much less.
  - Moving the credit into `C_tx` instead would let a block of consolidations understate its validation work by up to 17% (151 of 909 per input). The capacity guard would then be weaker by exactly the credit. Ethereum's refunds had this flaw (section 9).
- **A real credit, not a zero.**
  - A transaction that only zeroes its storage charge pays today's price. That gives consolidations nothing in absolute terms.
  - A transaction that receives deposits gets them as a credit. That credit can bring its price below its own work in this block: the 100-input consolidation's `P_tx` is 107,959 against `C_tx` = 122,908.
- **The credit's source is the deposits, and its bound is structural.**
  - The credit for a consumed coin is exactly the key charge already counted in that input's `L`. An input's net price is therefore at least 758 `cu` (909 − 151).
  - No cap is needed. Every input still pays its signature, its coin lookup, its witness bytes and its hashing.
  - Over a coin's life the price is unchanged: insert + erase, as today. Only who pays the erase changes.
- **Coinbase coins are excluded.**
  - If coinbase outputs paid the deposit, it would go through `L_own`. G3's liveness threshold `D*` would fall from 4.51 `R_0` to 2.22 `R_0`, because `D*` is quadratic in the inverse of the coinbase's priced cost (script section 7).
  - `L_own` would also have to grow to cover the deposit, and `L_own` is unindexed and kept minimal for liveness.
  - The coinbase deposit would be paid unindexed and credited at the indexed price, a factor of 2√I apart (40 at launch).
  - Excluding coinbase coins avoids all three, at one cost: consolidating mined coins earns no credit.
- **Legacy coins are excluded.** They paid no deposit (they exist only under a V1-to-V2 migration profile), so a credit for them would be paid out of nothing.
- **Weighted by coin, not by bytes.** `d` grows with the coin's length only through the leaf hash, by 1 `cu` per 64 bytes. That is what the tree work costs. Byte-weighted storage over time belongs to rent, which is currently per coin. Section 8 names that as a separate open item.

### 3.3 The larger alternative: deposit the whole removal

The deposit could also include the coin read (`64 + len(c)` `cu`): 331 `cu` for a 116-byte coin. That is everything a sweep does to remove a coin. Consolidations from 5 to 100 inputs then fall 27–32%, but payments rise 23% and a 1-in/10-out fan-out 85%.

The input's net price is still positive (578 `cu`), so the safety argument holds. But the spender would no longer pay for the coin lookup its own spend needs. The brief names lookups as work that must stay with whoever causes it, so this note recommends the key-only deposit and gives the alternative's numbers beside it.

## 4. Attacks

All figures are from script section 6.

| Attack | Today | With the deposit | Verdict |
| --- | --- | --- | --- |
| **Create then consolidate** (1 → 100 → 1) | 151,423 cu | 43,464 + 107,959 = 151,423 cu | The deposits telescope. Over any cycle that ends with the coins it started with, `Σ D_tx = 0`, and at a constant price the cycle costs exactly today's fee (1,211,394 atoms both ways). Every transaction's `P_tx > 0`, so a cycle always costs more than leaving the coins alone. |
| **Cycle across a price change** | | Deposit paid at I = 1/4 and credited at I = 1: the cycle is 5.4% cheaper than today's same cycle. With a 20× price rise, 11.4%. | This shifts the erase into the cheaper block. It is never a profit: the cycle still costs more than doing nothing. |
| **Credit farming** (create extra coins to spend later for their credit; the GasToken pattern) | | Each extra coin costs 401 `cu` to create and 758 `cu` net to spend | It never pays at any pair of prices. The credit a coin earns (151) is smaller than the cost of the input that earns it (909). A coin is a token that costs more to redeem than it refunds. |
| **Dust farming** | 250 + 909 = 1,159 cu over the coin's life | 401 + 758 = 1,159 cu | Unchanged over the coin's life. Creating dust costs 60% more up front. 546 atoms stay locked in each coin until it is spent, as today. |
| **Block stuffing with consolidations** | | A 2×-design block of 100-input consolidations burns 395,672 XPI against 412,388 today (−4.1%). `Q` alone is 274,877 XPI and does not change. | The capacity guard is on `C_block` and is untouched. The lower linear burn is the deposits of the coins removed, which were burned in earlier blocks. |
| **Miner profit** | | Ordinary fees fall or rise together with their share of `R`. The miner keeps half the fee, so a consolidation earns the miner less per block slot. Coinbase coins carry no deposit, so there is no unindexed-to-indexed arbitrage. | No route to profit was found. Self-dealing cycles are covered above. |
| **Mempool crowding** | | The mempool ranks by fee per `C_tx`. A consolidation pays less per unit of capacity, so under congestion it is included after payments. | Acceptable: a consolidation can wait for a quiet chain, where M = E_min. Wallets should consolidate then. |

The bound that rules out every farming scheme is structural. The credit for a coin equals one component of the consuming input's own charge, so adding an input never lowers a transaction's price. This needs no cap like EIP-3529's one-fifth (section 9).

## 5. Interaction with the burn floor (C25) and G1–G3

All figures are from script section 7.

- **C25.** Only `L_tx` changes, by `Σ D_tx` scaled by `M` and `√I`. `Q`, the EMA, the `2^64` precheck and the integer widths use `C_block` and are unchanged. `P_txs` stays below `C_txs + 256 · 163` per transaction, well inside the existing u128 bounds.
  - Extension safety holds: `D_tx` depends only on coin lengths and coinbase/legacy status, so it is the same under `C_account` and `C_enforce`.
  - Validity drift is unchanged: the per-transaction minimum is still C14b's byte fee, and `R` is block-level.
- **G1.** The quiet-chain payment fee is 12,842 atoms, up from 11,634. At design load (a block of `E_min` already selected, P05's `base`) it is 36,106, up from 34,898. The design-to-quiet ratio falls from 3.00 to 2.81, because the deposit raises only the linear part and `Q`'s share is unchanged.
- **G2.** A 2×-design block of payments burns 430,854 XPI, up from 416,581 (+3.4%). A block of 1-in/10-out fan-outs burns 468,367 XPI, up 12.9%. A block of consolidations burns 4.1% less. Both clauses of G2 are statements about `Q` on `C_block`, which the deposit does not touch, so G2 holds as stated.
- **G3.** Unchanged, because coinbase coins carry no deposit: the floor is 5,752 atoms (102× margin at the `POW_LIMIT` tail) and `D* = 4.51 R_0`. Charging coinbase deposits would give 8,168 atoms and 2.22 `R_0` (key) or 11,048 atoms and 1.20 `R_0` (removal), which is the main reason to exclude them.

## 6. The knee

**The knee should square work only, and it does: the deposit term is added outside it and is never squared.** That alone does not make consolidations flat, because the consumed coins' work is real and the knee sees it.

The 100-input consolidation under three choices (script section 4):

| Knee | Today | Key deposit | Removal deposit |
| --- | ---: | ---: | ---: |
| On `L`, as approved | 983,272 | 863,680 | 721,120 |
| On `L` minus the credited keys (price side only) | 983,272 | 786,592 (−8.9%) | 570,328 (−20.9%) |
| No knee (reference only) | 729,512 | 609,920 | 467,360 |

The middle row would need two knees: one on the work measure for capacity, and one on the priced cost. It saves 9% at 100 inputs.

A wallet gets more of that saving by splitting the consolidation, at no protocol cost (script section 5):

| Consolidating N coins into one | One transaction | Chunks of 10 | Best (chunks of 20) |
| --- | ---: | ---: | ---: |
| N = 100, today | 983,272 | 854,766 (11 txs) | 830,148 (6 txs) |
| N = 100, key deposit | 863,680 | 735,174 | 710,556, 7,105 per coin |
| N = 256, key deposit | 3,212,636 | 1,908,292 (30 txs) | 1,816,484 (14 txs), 7,095 per coin |

**Recommendation: keep the knee as approved.**

- Its job is P05's mega-transaction deterrent, the replacement for `MAX_TX_BYTES`. A knee that skipped inputs, or the work they carry, would let a 256-input transaction run 256 heavy invocations under it.
- Chunked consolidation in 20-input steps stays within about 16% of a hypothetical flat price (710,556 against 609,920 at N = 100), and wallet guidance can say so.
- If the owner wants more, the middle row is the only variant that keeps the work measure honest.

## 7. Wallet fee formula

P05's relay and wallet fee becomes the following. Only `X` changes.

```text
M        = max(E_n, E_min)
P_tx     = C_tx + D_tx                                        section 3.1
X        = ceil(P_tx · M / 2^S_linear)                        was C_tx
N        = floor( floor(X² · S_n · W_g / W_(n−1)) / T_g )
linear   = r + (r² < N ? 1 : 0),   r = isqrt(N)
cuShare  = 2 · linear + 2 · (Q_up(base + C_tx) − Q_floor(base))    Q still on C_tx
fee      = max( IndexedByteFee_h(len(Tx)),  T_tok + cuShare )
```

A wallet needs only the lengths and the coinbase/legacy status of the coins it spends and creates, all of which it already holds. `fee_per_output`, and so each output's lifespan, follows the lower or higher fee: a 100-input consolidation's output gets 863,680 extra blocks (3.3 years) instead of 983,272.

## 8. Effect on the shared vectors

The full table is script section 2 (every row, every scenario). Selected rows, wallet fee in atoms:

| Vector | `D_tx` (cu) | Today | Key deposit | Removal deposit |
| --- | ---: | ---: | ---: | ---: |
| `payment-1in-2out` | +151 | 11,634 | 12,842 (+10.4%) | 14,282 (+22.8%) |
| `payment-2in-2out` | 0 | 19,018 | 19,018 | 19,018 |
| `consolidation-100in-1out` | −14,949 | 983,272 | 863,680 (−12.2%) | 721,120 (−26.7%) |
| `keyhash-consolidation-10in-1out` | −1,359 | 84,754 | 73,882 (−12.8%) | 60,922 (−28.1%) |
| `token-transfer` | +151 | 24,578 | 25,786 (+4.9%) | 27,482 (+11.8%) |
| `htlc-claim`, `htlc-refund`, `batch-256in-256out` | 0 | unchanged | unchanged | unchanged |
| `legacy-p2pkh-1in-2out` | +302 | 11,258 | 13,674 (+21.5%) | 16,554 (+47.0%) |
| `payment-1in-2out@I=launch,E=E_min` | +151 | 232,010 | 256,104 (+10.4%) | 284,826 (+22.8%) |
| `consolidation-100in-1out@I=1/2,E=4E_min` | −14,949 | 2,781,100 | 2,442,842 (−12.2%) | 2,039,622 (−26.7%) |
| `payment-1in-2out+base=17179869184` | +151 | 34,898 | 36,106 (+3.5%) | 37,546 (+7.6%) |

Notes on the table:

- **The legacy row rises most.** A migration spend creates two coins with deposits and consumes one that has none. If the owner prefers, legacy coins could be credited as though they had paid, a one-time subsidy of the migrated set. This note does not recommend it.
- **The key price is still a placeholder.** P05's open item is to measure the state-key charge on the prefix-compressed tree, whose worst path holds 257 hashes rather than the 27 levels the charge assumes. `d` is that charge, so the deposit follows whatever value is measured.
  - Each additional 100 `cu` of `d` adds about 800 atoms (+6.9%) to a 1-in/2-out payment and takes about 79,200 atoms (−8.1%) off the 100-input consolidation.
  - The safety bound (credit equals the input's own key charge) holds at any value.
- **Rent is per coin, not per byte.** A 917-byte coin occupies about eight times the disk of a 116-byte coin for the same rent. That is a separate item for the stage-two rent decision.

## 9. Prior art

- **Ethereum storage refunds and GasToken.**
  - `SSTORE` refunds for clearing storage made gas-denominated state a store of value. GasToken stored when gas was cheap and cleared when it was dear.
  - Because refunds reduced the gas counted against the block, blocks could also carry more execution than their limit.
  - EIP-3529 (London, 2021) cut the refunds and capped them at one fifth of the gas used.
  - The rule here avoids both failures structurally. The credit is smaller than the cost of the input that earns it, and the capacity measure never sees the credit.
- **Value-locked deposits.**
  - Cardano's minimum UTxO value and Solana's rent-exempt balance lock value in the stored object and return it when the object is removed. V2's `DUST_LIMIT` is the same mechanism.
  - Such a deposit is the owner's own money coming back. It makes no transaction cheaper, so it cannot meet this brief.
- **Bitcoin's witness discount.** Segregated Witness was argued in part as making spending (UTXO removal) cheaper relative to creation. It got there by discounting witness bytes, which are real validation input. This rule shifts no work out of the price; it shifts when the erase is paid.

## 10. Choices for the owner, and the work before genesis

| # | Choice | Recommendation | Alternative |
| --- | --- | --- | --- |
| 1 | Price coin creation and removal with a deposit funded by creators | **Yes** | No: consolidations then gain only by chunking (section 6) |
| 2 | Deposit size | **The state key, `d = state_key(len)`: 151 cu.** Payment +10%; consolidations of 5 to 100 inputs −12% to −15% | Key plus coin read, 331 cu: payment +23%, fan-out +85%, consolidations of 5 to 100 inputs −27% to −32%, and the spender no longer pays its lookup |
| 3 | Coinbase coins | **No deposit and no credit**: `L_own` and G3 unchanged | Deposit paid through `U`: `D*` falls from 4.51 to 2.22 `R_0`, and the deposit is unindexed while the credit is indexed |
| 4 | Knee | **Unchanged; the deposit term stays outside it.** Wallets consolidate in steps of about 20 | Knee on `L` minus the credited keys, price side only: a further −9% at 100 inputs, two knee formulas |

Legacy coins earning no credit is not a separate choice. It follows from crediting only what was paid.

**Commits before genesis.**

- **Consensus: one commit.** C25's `L_tx` is computed from `P_txs = C_txs + Σ D_tx`, with `d` taken from the existing state-key charge and the eligibility read from the consumed Coin record. Choosing the coinbase deposit (choice 3, alternative) would add a second commit for `L_own`. The middle-row knee (choice 4, alternative) would add another.
- **Not consensus, in separate commits:**
  1. the reference's deposit function and `required_block_burn` input, with tests;
  2. the daemon helper that computes `D_tx`;
  3. relay and wallet fee estimation using `P_tx`;
  4. the regenerated `fee_vectors.json`;
  5. the P05 and C25 text, for the owner to make.
- **Follow-up, not needed for the rule:** count sweep erasures in `C_block` and credit them their deposits. That closes the unpriced-sweep gap in section 1, makes a sweep cost the miner nothing, and gives constants-audit X10 its derivation: the cleaning bounty becomes the swept key's own deposit. It is a second consensus commit on the expiry topic, and it can be decided separately.

## What this note does not establish

- The state-key price itself, which P05 still has to measure.
- Whether the sweep's selection, cap and bounty belong in the normative spec. They are open items in the constants audit.
- Real wallet behaviour. Section 6's chunk sizes assume a wallet that minimises fee alone and pays nothing extra for chained transactions.

## Reproduce

The numbers were produced by `tools/lotus-v2-reference/research/utxo_credit/utxo_credit.py`, run from the monorepo root with the reference's own virtual environment. The script modelled the size surcharge on transaction cost, which no longer exists, and was deleted with it on 2026-12-11; check out an earlier revision to run it against the rules it modelled.

The script asserts that every "today" fee equals `recommended_fee_atoms` in `vectors/fee_vectors.json`. The sections it prints:

1. Where a payment's cu go.
2. Every shared vector.
3. Payments and consolidations by size, at I = 1, at launch, at I = 1/4 and at design load.
4. The knee variants.
5. Chunked consolidation.
6. Attacks.
7. G1–G3.
8. Lifespan.
