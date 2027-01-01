# Vase Cross-Platform Interop E2E Test Suite

Zero-mock end-to-end interoperability suite verifying 100% wire compatibility across:

- **Dart Vase SDK** (`sdk/dart`: `wallet_state_bundle.dart`, `account_wallet_envelope.dart`, `codex32.dart`, plus pure-Dart RFC 9496 Ristretto255 + CPace in `sdk/dart/tool/vase_interop_cli.dart`)
- **Live Go `citizens` server** (`web/lotus-net/hosting/members/go` started in `--mode=public` serving `/api/v1/pair`)
- **Vase PWA & TypeScript SDKs** (`wallets/vase-web/src/device-pairing.js`, `wallets/vase-web/src/account-wallet-envelope.js`, `@givelotus/sync-pairing`, `@givelotus/recovery-code`)

## Suites

1. **Live Device Pairing E2E (`Dart ↔ Go /api/v1/pair ↔ Vase PWA JS`)**
   - Direction A (`Dart → Go → Vase PWA JS`): full `WalletStateBundle` framed as `"VSB\x01"`, encrypted via `CPACE-RISTR255-SHA512` + AES-256-GCM over live `/api/v1/pair/{sessionId}`.
   - Direction B (`Vase PWA JS → Go → Dart`): both `"VSB\x01"` `WalletStateBundle` and legacy JSON (`vase-device-pairing-bundle/1`) payloads.
   - Negative check: wrong 6-digit PIN fails closed in both directions with zero state leaked.

2. **Cloud Backup Envelope Interop E2E (`Vase PWA JS ↔ Dart`)**
   - Vase PWA creates a v1 envelope with `SeedCiphertext` + `StateCiphertext` (`WalletStateBundle` protobuf) wrapped under an OPAQUE export key (64-byte RFC 4648 base64url).
   - Dart unlocks the exact JSON envelope, verifies seed + full `WalletStateBundle`, adds a contact and tx note, re-encrypts via `updateWalletEnvelopeState`, and Vase PWA decrypts and verifies Dart's updated envelope.
   - Negative / compatibility checks: wrong OPAQUE export key fails closed, tampered `StateCiphertext` fails AES-GCM auth tag check, and v1-only envelopes (without `StateCiphertext`) unlock cleanly on both sides.

3. **LRC-1 Recovery Code & Split Shares Cross-Platform Parity (`TS ↔ Dart`)**
   - Single LRC-1 Recovery Code and GF(32) threshold split shares (`2-of-3`, `3-of-5`, `5-of-7`, `6-of-10`) in both `TS → Dart` and `Dart → TS` directions.
   - Negative checks: corrupted checksum character, insufficient shares (`k-1`), and duplicate shares all fail closed in both TS and Dart.

## Prerequisites

- Node.js `>= 22.15`
- Dart SDK `>= 3.11` (`dart pub get` in `sdk/dart`)
- Go `>= 1.24` (to run `web/lotus-net/hosting/members/go`)
- npm dependencies in `wallets/vase-web` (`npm ci --ignore-scripts`)

The suite builds the packages under `sdk/typescript` that Vase Web imports if they have no `dist`.
It does not rebuild an old `dist`: after a change there, run `npm run build` in that package.
When a module of Vase Web that the suite loads imports another package, add it to the list in
`run-interop.mjs`.

## Running

```bash
node tests/vase-interop/run-interop.mjs
```
