# Lotus V2 SDK profile review

The [network registry](../../../docs/lotus/network-profiles/v1.json) defines network identity. The daemon address corpus supplies the checksum for each prefix. Capture candidate regtest pins and generate the Dart, Nakamoto, and Browser Connect bindings together using a prebuilt node that supports the coinbase pipeline. Run this command from the repository root with Python 3 installed.

```sh
node sdk/tools/capture_regtest_checkpoint.mjs --node /path/to/prebuilt/lotusd --require-digest-order
```

Use `--require-digest-order` for C04 nodes. Omit it when capturing a verified earlier regtest node that displays RPC hashes in reverse order.

The command prints the path to `candidate.json` in `.scratch/`. Review it with the adjacent `bindings/` directory. The `block_one.raw_block_hex` field contains the complete serialized block after the capture verifies its coinbase against the header’s transaction commitment. Use those bytes as `block_hex` if a future fast-sync pivot needs the block along with its UTXO roots and shards.

After updating the registry and bindings, use `python3 sdk/tools/generate_profile_bindings.py --check` to verify that the active SDK bindings match the registry.

The private Nakamoto revision and git bundle prerequisite are in the [Vase build instructions](../../../wallets/vase-web/README.md). Future SDK pins should include regenerated bindings. The profile checker exits on a byte mismatch. The standalone Rust core exposes the admitted profile and typed address encoder at `bitcoinsuite_core::lotus_v2`. Dart exposes `V2Network.regtest`. Nakamoto exposes `LOTUS_V2_REGTEST` and `LOTUS_V2_REGTEST_PROFILE`. Operator checkpoints are specific to a running instance.

The Dart V2 implementation comes from Vase commit `5505d10bea0a448fae3e5d7bea1fa28ee8661d3f`. Its legacy mainnet and testnet prefix codecs can read example addresses. Signing through `V2Network` requires an admitted domain. The native wallet uses this SDK via its path dependency. The Rust full-mode digest test independently reconstructs the signed regtest vector from its resolved coin, transaction ID, branch leaf and profile domain. Rust wallet construction, key management and broadcasting require separate qualification.

```sh
(cd sdk/dart && dart pub get && dart test test/v2)
(cd sdk/rust && cargo test --locked -p bitcoinsuite-core --test test_v2_profile --test test_lotus_mainnet --lib)
(cd wallets/vase-web && npm ci && npm test)
```
