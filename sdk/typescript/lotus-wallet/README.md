# `@givelotus/lotus-wallet`

Unified Lotus wallet engine (`family: 'bitcoin'`, `kind: 'lotus'`),
Chronik client adapter (compatible with both `@givelotus/chronik` and protobuf
`@givelotus/chronik-client`), failure diagnostics (`./wallet-failure`), and
`ChainWalletAdapter` conformance (`@givelotus/wallet-core`).

Depends only on `@noble/curves@1.9.1` and `@noble/hashes@1.8.0`. Ships dual ESM (`dist/`) + CJS (`dist/cjs/`).

## Fees

A Lotus node asks a fee of `tokenBurn + ceil(C_tx * rate / 1000)` atoms, where `rate` is the fee
rate it publishes (atoms per 1,000 cost units; Chronik `GET /status`, `fee_rate`) and `C_tx` is
the transaction's cost. The cost depends on the outputs a transaction spends as well as on its
bytes, so a fee cannot be derived from a byte count. `@givelotus/lotus-wallet/fees` (also
re-exported from the package root) computes it and has no dependencies:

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
