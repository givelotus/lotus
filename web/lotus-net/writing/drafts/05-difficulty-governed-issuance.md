# Difficulty-Governed Issuance: Why Lotus Uses Mining Work Instead of a Halving Cliff

Every currency has to decide who gets to mint new units and what rule stops them from abusing it. For a century, people have been handed two broken answers.

The first is a central bank. A small committee guesses at interest rates and prints credit into existence. Whoever stands closest to the printer buys real assets first. Everyone else works forty hours a week and watches groceries and rent pull away from their paycheck.

The second is a fixed-cap halving schedule. A hard supply cap stops arbitrary printing, which solves one half of the problem while building two structural traps right into the protocol. Every four years, issuance drops off a cliff while supply stays rigid. When adoption surges, price swings 60% in a cycle, making it miserable to price a loaf of bread or a salary in the unit. Worse, once the block subsidy decays toward zero, chain security rests on an untested bet that transaction fees alone will pay enough miners to defend the network.

Lotus refuses both traps. Issuance is not set by a committee, a governance vote, or a price feed. It is governed directly by mining difficulty.

## Proof-of-Work Cannot Be Faked

Fake accounts are cheap. Wash-trading on an exchange or bribing an oracle is cheap. Proof-of-Work is different, because nobody can fake it without burning real electricity on real silicon.

When more people want to hold and spend Lotus, XPI becomes more valuable. Miners profitably bring more hardware online, so the network raises difficulty and per-block work climbs. When demand cools, marginal miners unplug and difficulty drops.

Mining work is not a perfect mirror of demand, and it is worth saying why up front. Hardware gets faster. A new chip generation can raise total hashpower even when demand sits flat.

Lotus accounts for that directly in the issuance curve. Instead of paying out on raw difficulty, the protocol compares current per-block work against a rolling two-year average (524,288 blocks at two-minute intervals). Steady silicon improvements fold into that rolling baseline over time. What moves issuance is a surge or drop in mining work *relative* to the two-year trend.

## Smooth Bootstrap, Adaptive Tail

Lotus computes every block's subsidy with exact integer arithmetic committed inside each block header's monetary state, with no floating-point math and no external inputs. Each block's subsidy combines two additive parts.

The first part is a smooth bootstrap reserve. At launch, a fixed reserve drains continuously on every block. Each block releases one part in roughly four million of whatever remains in the reserve (a 22-bit right shift, with a one-atom minimum so the reserve drains to exact zero instead of stalling on the last dust). That removes four-year supply cliffs and sudden shocks to miners.

The second part is a work-responsive tail. Alongside the bootstrap reserve, the protocol tracks that rolling two-year average of per-block work, and scales tail issuance with the square root of current work divided by the rolling average.

Hold mining work steady at its two-year average, and tail issuance holds steady at baseline. Surge adoption until miners deploy 4× as much work, and tail issuance expands by 2×. When demand cools and miners unplug, tail issuance contracts automatically with no artificial floor.

This is a real trade-off, and Lotus makes it with eyes open. There is no hard supply cap. In exchange, the network never hits a zero-subsidy cliff where security depends on wishful thinking about future fee markets.

XPI is not pegged to the dollar, and it is not a stablecoin. The market prices XPI freely while the difficulty curve dampens supply shocks and keeps paying for physical Proof-of-Work security.

## Usage Burns Supply Back Out

Issuance is only half of the ledger. Consensus also removes supply when people actually use the chain.

Every ordinary transaction that creates token outputs pays a mandatory token burn off the top. Of the remaining native transaction fees, consensus burns half forever (with a small share available as a cleaning-crew bounty when a block sweeps expired coins out of the UTXO set). Explicit burn outputs and expired coins remove supply alongside it.

Miners never have to guess a consensus fee floor to keep a block valid. Relay fees stay local mempool policy. Consensus simply takes its burn share out of whatever fees are paid. Early in a chain's life, fee burns are small next to block subsidies; as real transaction volume grows, the burn scales directly with demand for blockspace.

Supply enters through mining work and leaves through actual chain usage. Whether that balance holds under global adoption is an empirical test. You can inspect the math yourself before trusting any of it.

*Read the formal equations in [lotus.net/developers/specs/consensus/](https://lotus.net/developers/specs/consensus/) or stress-test the parameters yourself in the interactive simulations at [lotus.net/labs/](https://lotus.net/labs/).*
