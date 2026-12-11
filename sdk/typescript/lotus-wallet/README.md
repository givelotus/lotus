# `@givelotus/lotus-wallet`

Unified Lotus wallet engine (`family: 'bitcoin'`, `kind: 'lotus'`),
Chronik client adapter (compatible with both `@givelotus/chronik` and protobuf
`@givelotus/chronik-client`), failure diagnostics (`./wallet-failure`), and
`ChainWalletAdapter` conformance (`@givelotus/wallet-core`).

Depends on `@noble/curves@1.9.1` and `@noble/hashes@1.8.0`, and on `@givelotus/compiler` as a peer for its fee arithmetic (only the dependency-free `@givelotus/compiler/fees` entry is loaded). Ships dual ESM (`dist/`) + CJS (`dist/cjs/`); the CJS build loads that entry with `require`, which needs Node 20.19 or 22.12 and later.

## Fees

A Lotus node asks a fee of `tokenBurn + ceil(C_tx * rate / 1000)` atoms, where `rate` is the fee
rate it publishes (atoms per 1,000 cost units; Chronik `GET /status`, `fee_rate`) and `C_tx` is
the transaction's cost. The cost depends on the outputs a transaction spends as well as on its
bytes, so a fee cannot be derived from a byte count. The arithmetic has one implementation,
`@givelotus/compiler/fees`. `@givelotus/lotus-wallet/fees` (also re-exported from the package
root) calls it and adds the shape of the standard keyhash payment:

```ts
import { feeFor, keyhashPaymentFee, transactionCost } from '@givelotus/lotus-wallet/fees';

// Inside a coin-selection loop: 2 keyhash coins in, payment and change out.
const fee = keyhashPaymentFee(2, 2, rate);

// Any transaction, from its shape: wire bytes, each input's core and full bytes, the stored
// size of the output it spends and its witness charge, each output's bytes, token outputs.
const cost = transactionCost(shape); // C_tx, in cost units
const same = feeFor(shape, rate); // tokenBurn + ceil(cost * rate / 1000)
```

`LotusWallet` reads the rate through `chronik.feeRate()` for every estimate and send and reuses
a reading for a few seconds only. When the node publishes no rate it throws
`LotusFeeRateUnavailableError` instead of guessing. When the node refuses a payment with
`indexed-fee-too-low`, the wallet releases the payment and throws `LotusFeeChangedError` with
the fee at the node's new rate, for the caller to confirm and send again.

## Coin expiry and renewal

Every coin on Lotus has an expiry height, fixed when the coin is created. From that height on
anyone may spend the coin, without its owner's key, and keep its value. The owner can still
spend it until someone else does. A coin is renewed only by spending it: the outputs of that
transaction are new coins with new lives.

A new coin lives `min_blocks + fee_share / rent_atoms_per_block` blocks, at most `max_blocks`,
where `fee_share` is the transaction's fee divided evenly among its outputs. The node publishes
the three numbers, its tip height and its target block interval on Chronik `GET /status`
(`coin_lifespan`), and each unspent coin's expiry height as `expiry_height` on the coin records.
Read them; never hard-code them. `LotusChronikClient.coinLifespan()` returns the rule and
`LotusIndexedCoin.expiryHeight` the height.

One function answers which coins need renewing, by when, and at what cost,
`planCoinRenewal` in `@givelotus/lotus-wallet/expiry` (also exported from the package root):

```ts
import { planCoinRenewal, coinExpiry, blocksToSeconds } from '@givelotus/lotus-wallet/expiry';

const lifespan = await chronik.coinLifespan(); // undefined: this node has no coin expiry
const rate = await chronik.feeRate();
const plan = planCoinRenewal({ coins, lifespan, rate: rate.atomsPerKcu });

plan.transactions; // each: inputs to spend to one output of your own, the fee to pay, the life it buys
plan.tooSmall;     // native coins not worth renewing at the fee bound, with their earliest expiry
plan.tokens;       // token coins that are due; never renewed automatically
plan.nextRenewalHeight; // when to look again if nothing is due now
```

Every wallet, bot and service that holds coins should call it whenever it has its keys and a
fresh coin list, and broadcast what it returns. The policy it applies (`COIN_RENEWAL_POLICY`):

- A coin is **due** when the blocks it has left are at most half the network's minimum
  lifespan, **urgent** at one twenty-fourth, **expired** at zero. Expired coins are still
  renewed, first: they are the owner's until someone else spends them.
- All due coins are spent together to **one output** at an address of the wallet's own, at most
  50 inputs per transaction.
- The fee is the larger of what the node asks (`keyhashPaymentFee`, at the published rate) and
  what buys the new coin a life of five years, but never more than **2% of the value renewed**.
  A smaller amount buys a proportionally shorter life, never less than the minimum.
- If even the node's fee is more than 2% of the value, nothing is sent and the coins are
  reported in `tooSmall`.

`coinExpiry(expiryHeight, lifespan)` gives one coin's state and blocks left, and
`blocksToSeconds(blocks, lifespan)` turns blocks into time with the published interval.

