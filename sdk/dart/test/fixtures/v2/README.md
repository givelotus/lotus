# Lotus V2 fixtures

| File | Source |
|---|---|
| `blake3.json` | `tool/v2_vectors/blake3.mjs` (`@noble/hashes` 1.8.0, the compiler's pinned BLAKE3) |
| [`lotus_v2_address.json`](../../../../fixtures/vase-v2-regtest/lotus_v2_address.json) | Verbatim copy of `src/test/data/lotus_v2_address.json` from `givelotus/lotusd` `phase6-legacy` at `d927da8c8c` |
| `daemon_vectors.json` | Values copied from `givelotus/lotusd` `phase6-legacy` `d927da8c8c` unit tests: `src/lotus_v2/test_signing.cpp` (PaymentFixture), `test_commitment.cpp`, `test_transaction.cpp` (FixedPayment). The payment equals `tools/lotus-v2-compiler/fixtures/reference-signed-payment-v1.json` byte for byte |
| [`v2_transactions.json`](../../../../fixtures/vase-v2-regtest/v2_transactions.json) | `tool/v2_vectors/transactions.mjs`: the compiler's `transaction-runtime` building and finalizing keyhash payments, signed by `@noble/curves` BIP340 with zero auxiliary randomness |
| `transfer_rules_upgrade.json` | One token coin moved from the standard `UpgradableRules` to new rules with the governance signature (`upgrade`), and moved without one (`transfer`). `wallets/vase-web/tests/contract-call-multi-input.test.js` builds the same bytes and compares |

Regenerate a generated file only from its tool, and update the daemon copy only from the
daemon tree, so each fixture keeps one independent source.
