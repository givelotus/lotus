# Lotus V2 SDK profile review

The [network registry](../../../docs/lotus-v2/network-profiles/v1.json) defines network identity. The daemon address corpus supplies the checksum for each prefix. Browser packages and mobile builds need package-local bindings at compile time. Regenerate them from the repository root after updating the registry.

```sh
python3 docs/lotus-v2/tools/generate_network_profiles.py --check
python3 sdk/tools/generate_profile_bindings.py --frank /path/to/frank
python3 sdk/tools/generate_profile_bindings.py --check --frank /path/to/frank
```

The private Nakamoto revision and git bundle prerequisite are in the [Vase build instructions](../../../wallets/vase-web/README.md). Future SDK pins should include regenerated bindings. The profile checker exits on a byte mismatch. The standalone Rust core exposes the admitted profile and typed address encoder at `bitcoinsuite_core::lotus_v2`. Dart exposes `V2Network.regtest`. Nakamoto exposes `LOTUS_V2_REGTEST` and `LOTUS_V2_REGTEST_PROFILE`. Operator checkpoints are specific to a running instance.

The Dart V2 implementation comes from Vase commit `5505d10bea0a448fae3e5d7bea1fa28ee8661d3f`. Its legacy mainnet and testnet prefix codecs can read example addresses. Signing through `V2Network` requires an admitted domain. The native wallet uses this SDK via its path dependency. The Rust full-mode digest test independently reconstructs the signed regtest vector from its resolved coin, transaction ID, branch leaf and profile domain. Rust wallet construction, key management and broadcasting require separate qualification.

```sh
(cd sdk/dart && dart pub get && dart test test/v2)
(cd sdk/rust && cargo test --locked -p bitcoinsuite-core --test test_v2_profile --test test_lotus_mainnet --lib)
(cd wallets/vase-web && npm ci && npm test)
```
