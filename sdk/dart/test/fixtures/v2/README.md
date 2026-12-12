# Lotus fixtures

| File | Source |
|---|---|
| `blake3.json` | `tool/v2_vectors/blake3.mjs` (`@noble/hashes` 1.8.0, the compiler's pinned BLAKE3) |
| [`lotus_v2_address.json`](../../../../fixtures/vase-v2-regtest/lotus_v2_address.json) | Verbatim copy of `src/test/data/lotus_v2_address.json` from `givelotus/lotusd` `phase6-legacy` at `d927da8c8c` |
| `daemon_vectors.json` | Values copied from `givelotus/lotusd` `phase6-legacy` `d927da8c8c` unit tests: `src/lotus_v2/test_signing.cpp` (PaymentFixture), `test_commitment.cpp`, `test_transaction.cpp` (FixedPayment). This file belongs to the archived practice profile |
| [`v2_transactions.json`](../../../../fixtures/vase-v2-regtest/v2_transactions.json) | `tool/v2_vectors/transactions.mjs`: the compiler's `transaction-runtime` building and finalizing keyhash payments, signed by `@noble/curves` BIP340 with zero auxiliary randomness |

Regenerate a generated file only from its tool, and update the daemon copy only from the
daemon tree, so each fixture keeps one independent source.


The launch tests use `sdk/fixtures/lotus-commitments.json` for the node's current
commitment vectors and `tools/lotus-compiler/fixtures/reference-signed-payment-v1.json`
for the shared signing case.
