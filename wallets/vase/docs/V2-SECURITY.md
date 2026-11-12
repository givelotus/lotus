# Vase on Lotus V2: security

This covers the V2 wallet in `wallets/vase/vase-client` and the V2 code in
`sdk/dart` (`lib/v2.dart`, `lib/chronik_v2.dart`). It describes the code on the
`vase/v2` branch. Review it again before release.

## 1. Threat model

**What is protected:** the BIP39 seed and optional passphrase, the keys derived
from them, and the user's intent when paying (the right recipient, amount and
network).

**Trusted:**
- The device OS and its keystore (iOS/macOS Keychain, Android Keystore through
  `flutter_secure_storage`).
- The Dart SDK code in this repository and its pinned dependencies
  (`pointycastle` for secp256k1, `bip32`/`bip39` code under `sdk/dart/lib`).

**Not trusted:**
- **The Chronik server.** It can lie about coins, hide payments, delay
  notifications or refuse broadcasts. It cannot make Vase sign a payment the user
  did not ask for. What it can do:
  - Report a wrong balance, or coins that do not exist. A spend of such coins is
    rejected by the network; no funds move.
  - Report a wrong coin value. V2 signatures commit to every spent coin's value
    and output (the coins root, P01), so a lie about value gives an invalid
    signature, never an overpaid fee.
  - Withhold a broadcast. The wallet reserves nothing until Chronik accepts, so
    the user can retry. A timeout does not prove rejection; the wallet never
    retries a broadcast on its own.
- **Scanned and pasted text.** QR codes and the clipboard are parsed strictly:
  `xpi:` URIs or bare `xpi1` addresses for the build's network only. V1
  `lotus_` addresses, other networks' prefixes, `req-` parameters, repeated
  parameters and amounts finer than one atom are refused.
- **The network.** Chronik traffic should be HTTPS in production. The build
  takes the URL from `CHRONIK_URL`; there is no default, so a build without one
  shows an error and cannot send rather than talking to an unknown server.

**Out of scope:** a compromised or rooted device, malware with screen or
keyboard access, physical coercion, and privacy against the Chronik server (it
sees every branch root the wallet asks about, which links the wallet's
addresses).

## 2. Key storage

Unchanged from V1 Vase, so an upgrade keeps the user's wallet:

- The seed is stored under the secure-storage key `seed`, and the passphrase
  under `password`. The derived root xprv is stored under `rootKey`; it is only
  read as evidence that a wallet exists.
- `lib/wallet/storage/secure_storage.dart` sets the options:
  - iOS and macOS: Keychain, `unlocked` accessibility, not synchronised to
    iCloud.
  - Android: `resetOnError: false`. A decryption or migration failure never
    erases keys. Vase then shows "Unable to open stored wallet" and does not
    generate a replacement seed.
- `flutter_secure_storage` stays pinned at 10.3.4 for the upgrade path above.
- The V1 per-key WIF store (`storage/keys.dart`) was unused and is removed. The
  seed is the only persisted key material.
- Nothing V2-specific is persisted except the cached balance (`balance_v2`) and
  contacts (`vase_contacts_v2`), neither of which is secret. The V1 `balance`
  and `vase_contacts_v1` entries are left untouched.

**Derivation:** receive keys `m/86'/10605'/0'/0/i` and change keys
`m/86'/10605'/0'/1/i`, i = 0..9, derived in a worker isolate. The path is
proposed and needs owner sign-off (see `V2-PLAN.md`); changing it changes every
address, so it must be fixed before launch.

## 3. Signing path

1. The user confirms a recipient and an amount in atoms. The recipient is
   decoded with `V2Address.decode(..., network: v2Network)`; a wrong-network
   address is refused before any key is used.
2. `Wallet.sendTransaction` calls the SDK's `buildV2Payment`:
   - It selects mature coins oldest first. Coinbase coins need 100
     confirmations.
   - It computes the fee from the exact signed size
     (`v2EstimateKeyHashPaymentSize`) at the draft 1,000,000 atoms/kB, and
     folds change below the 546,000-atom dust limit into the fee. Both values
     were calibrated for the superseded 10^9-atom XPI and await rescaling.
   - It builds the version-7 transaction and the P01 signature message for each
     input. The message commits to the chain ID, the whole transaction, and all
     spent coins.
   - It signs each message with BIP340, using 32 bytes from `Random.secure()` as
     the aux randomness.
   - It verifies each signature against the x-only key, then checks the
     encoded size against the estimate. Any mismatch throws before broadcast.
3. The signed wire goes to `/broadcast-tx` once. The TxID Chronik returns must
   equal the one the wallet computed.
4. Only then are the spent coins marked pending-spent and the change recorded
   as a pending coin.

**Secrets in memory:** `V2KeyPair` holds the 32-byte secret in a private field
and offers `destroy()` to zero it. Dart cannot pin or reliably wipe memory
(`BigInt` intermediates in `pointycastle` are copied and garbage collected), so
this is best effort. The SDK states that its curve code makes no constant-time
claims; that is acceptable for a phone wallet signing its own payments, not for
a server signing on demand.

**Logging:** no code path prints a seed, key, xprv or signature.
- `KeyInfo.toString()` shows only the address.
- Wallet initialisation errors print only the error type, and only in debug
  builds.
- Secure-storage write errors are no longer printed (V1 printed them; a
  platform error can echo the stored value).
- Send failures show the SDK reason, the address error or the node's rejection
  text, never the transaction or keys.
- Sentry stays as in V1. It receives uncaught errors and two settings-page
  messages that carry URLs. The wallet catches its own errors and reports them
  through the balance state, so wallet errors do not reach Sentry.
- The regtest test generates a fresh seed per run and never prints it.

## 4. Tests

The SDK side (`sdk/dart/test/v2`) has been run failing-first: logs are in
`scratch/vase/logs/ff-*.txt`, and every suite now passes.
- BLAKE3: 35 lengths against `@noble/hashes`, plus "abc".
- Addresses: the daemon's `lotus_v2_address.json`, 13 valid and 30 invalid
  cases.
- Transactions, TxID/TxHash, coins root and signature messages (modes 0/1/2 and
  mint): daemon fixtures from `test_signing.cpp`, `test_commitment.cpp` and
  `test_transaction.cpp`. These include the daemon's signed wire byte for byte
  (secret 3, aux 0).
- Builder: compiler scenarios of 287 and 423 bytes (unsigned wire, digests, wire,
  TxID, TxHash), fee and dust edges, and a signature self-check.
- `tool/check_v2_web.dart` runs the vectors under dart2js. It found and fixed a
  u32 range check that was wrong in JavaScript.
- Chronik client: paging, a stale cursor, broadcast errors and `/tx` decoding,
  against a mock HTTP client.
- URI and units: exact decimal parsing, and refusal of sub-atom, negative and
  `req-` input.

Vase (`flutter test`, 128 tests plus 1 skipped e2e):
- `wallet_v2_test.dart` (11) runs against an in-memory Chronik:
  - the branch roots queried and subscribed;
  - a failed refresh keeps the coins;
  - outputs to other roots are ignored;
  - a mempool receive is counted once, before and after it confirms;
  - a removed mempool receive stops counting;
  - a send's outputs, change key and fee;
  - a rejected broadcast leaves the coins spendable, and a retry succeeds;
  - insufficient funds or a zero amount change nothing;
  - a wrong-network address is refused before signing;
  - coinbase maturity;
  - without a Chronik URL the wallet fails closed.
- `contacts_test.dart` rejects V1, testnet and amount-bearing addresses.
- Scanner, paste and request tests use V2 URIs.
- `test/e2e/regtest_e2e_test.dart` runs against a real regtest lotusd with
  Chronik:
  - it mines 101 blocks to a fresh Vase address;
  - sends two payments to the node wallet's native address;
  - checks the node's mempool;
  - mines a block, then checks both payments through Chronik,
    `getrawtransaction` and the node wallet's `gettransaction`.

**Not yet tested:**
- A device build of the iOS/Android keychain upgrade, from V1 Vase to this
  build.
- Behaviour against a hostile Chronik beyond the cases above.
- A review of `pointycastle` against side-channel timing on device.
