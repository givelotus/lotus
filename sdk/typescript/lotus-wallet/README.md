# `@givelotus/lotus-wallet`

Unified Lotus wallet engine (`family: 'bitcoin'`, `kind: 'lotus'`),
Chronik client adapter (compatible with both `@givelotus/chronik` and protobuf
`@givelotus/chronik-client`), failure diagnostics (`./wallet-failure`), and
`ChainWalletAdapter` conformance (`@givelotus/wallet-core`).

Depends on `@noble/curves@1.9.1` and `@noble/hashes@1.8.0`. Its peer packages provide fee arithmetic
through `@givelotus/compiler/fees` and native addresses and transactions through
`@givelotus/nakamoto/lotus`. It ships ESM (`dist/`) and CommonJS (`dist/cjs/`) builds.
Loading the compiler's fee entry from CommonJS requires Node 20.19 or 22.12 and later.

## Connect to Chronik

Pass a protobuf `ChronikClient` to `fromOptionBChronikClient` and use the resulting adapter
as the wallet's `chronik` option. Configure the descriptor with the network's verified signing
chain ID and genesis hash. `genesisHash` uses the byte order of Chronik's `binding.genesis`.
The wallet checks both values before reading its receive and change branches from one confirmed
snapshot. If the snapshot expires during the scan, the read rejects with `LotusSnapshotExpired`.

## Fees

Chronik `GET /status` publishes the relay rate, floor rate, and dust limit together. Both
rates are in atoms per 1,000 cost units. The transaction's cost combines its wire bytes and
the static cost of the scripts it runs. Removing coins reduces the fee down to the floor.
Each token output adds twice the dust limit to the fee, including token outputs that burn.

`@givelotus/lotus-wallet/fees` uses the arithmetic in `@givelotus/compiler/fees` and adds
the shape of the standard keyhash payment. Read `rates` from `chronik.feeRate()` before
using these functions.

```ts
import { keyhashPaymentFee, relayFee } from '@givelotus/lotus-wallet/fees';

// Inside a coin-selection loop: 2 keyhash coins in, payment and change out.
const fee = keyhashPaymentFee(2, 2, rates);

// For another transaction, supply its cost in units and its coin and token output counts.
const { minimumFeeAtoms } = relayFee(cost, tokenOutputs, coinsSpent, coinsCreated, rates);
```

`LotusWallet` reads the quote through `chronik.feeRate()` for every estimate and send.
When the node publishes no usable quote it throws
`LotusFeeRateUnavailableError` instead of guessing. When the node refuses a payment with
`indexed-fee-too-low`, the wallet releases the payment and throws `LotusFeeChangedError` with
the fee at the node's new rate, for the caller to confirm and send again.

## Coin expiry and renewal

Every coin on Lotus has an expiry height, fixed when the coin is created. From that height on
anyone may spend it without the owner's key and use its value to cover the outputs and fee.
The owner can still spend it until someone else does. Spending a coin into a new output gives
the new coin its own expiry height.

For a new coin, divide the fee by the number of outputs that become coins, rounding down.
Its lifetime is `min_blocks + floor(fee_share × 2^32 / rent_q32)`, capped at `max_blocks`.
Chronik `GET /status` publishes the lifespan bounds, rent, tip height and target block interval.
Use `LotusChronikClient.coinRenewalStatus()` for a fee quote and lifespan from one reply.
`LotusIndexedCoin.expiryHeight` gives the coin's recorded expiry height when available.

One function answers which coins need renewing, by when, and at what cost,
`planCoinRenewal` in `@givelotus/lotus-wallet/expiry` (also exported from the package root):

```ts
import { planCoinRenewal } from '@givelotus/lotus-wallet/expiry';

const renewal = await chronik.coinRenewalStatus?.();
if (renewal) {
  const plan = planCoinRenewal({ coins, ...renewal });
  plan.transactions;      // Inputs, fee, and estimated lifetime for each renewal.
  plan.tooSmall;          // Coins that exceed the fee bound.
  plan.tokens;            // Due token coins that need manual renewal.
  plan.nextRenewalHeight; // When to check again if nothing is due now.
}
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

