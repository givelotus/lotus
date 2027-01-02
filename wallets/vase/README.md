# Vase

Vase is a Flutter wallet client with a Go HTTP server. The wallet opens directly into the QR scanner: balance at the top, settings and receive actions at the sides, and manual send at the bottom. A valid scan opens payment details; returning resumes the camera.

The scanner layout follows upstream commit `c35df3b4d712fba5cf04dbfd72f21e33584f1991`, before the `d06a7586` redesign. It uses the current wallet models, secure-storage handling, payment confirmation, and canonical Dart SDK rather than reverting those implementations.

## Releases

Every Vase release needs a section in [RELEASE-NOTES.md](RELEASE-NOTES.md), written for users in the pull request that raises the version, with the newest first under a heading like `# Vase 2.8.9`. The release jobs put that section on the GitHub release page, together with the list of files and the link to all changes.

## Client development

Validated tooling: Flutter 3.47.4 with Dart 3.13.3. Install Flutter, then run from `wallets/vase/vase-client`:

```sh
flutter pub get
flutter test
flutter analyze --no-fatal-infos --no-fatal-warnings
flutter build web --no-wasm-dry-run
```

The default preview uses the current Lotus regtest profile and a loopback Chronik instance with an explicit block-one checkpoint. Receive requests use `lotus:<address>?amount=<decimal XPI>`. Android and iOS handoffs prefill the payment. Tap **Review payment** and **Confirm & send** to authorize the displayed address and amount. The wallet verifies the configured chain identity before sending and reconciles an uncertain outcome by transaction ID.

The Dart SDK uses the native Chronik index for wallet outputs and the protobuf and WebSocket routes for broadcast and notifications. The SDK primitives and protocol fixtures came from the native current-Lotus review snapshot at `bd31620d56553496a5b555da65eb9eab4ba2d21a`. The existing wallet seed remains available through its secure storage. New imports use a separate current wallet record. Balances come from the verified current chain. Historical keys and balances stay in their original records.

### Public handset build

Build the Android or iOS app without `LOTUS_NETWORK` (`just build-android`, `just build-ios`). The app offers Lotus mainnet and Lotus testnet and picks between them at run time. A new install opens on mainnet. An install that already holds a testnet wallet opens on testnet until the user switches. The choice is stored in secure storage under `vase_network_v1`.

Each network keeps its own seed, contacts and payment history in secure storage, accepts only its own payment links and payment codes (`xpi1…` on mainnet, `txpi1…` on testnet), and backs up to its own chain identity. Switching closes the current wallet and reopens the app on the other network; neither network's data is changed. A switch is refused while a payment is being sent. Testnet payments show **Lotus testnet · Test funds**.

Both networks use the pinned Vase Chronik gateway at `https://wallet.lotus.net`: testnet at `/api/v1/chronik/`, mainnet at `/mainnet/api/v1/chronik/`. Mainnet is pinned to its genesis block only, so the wallet works while the chain tip is height 0; testnet keeps its genesis and block-one pins. Chain identity comes from the generated bindings in `sdk/dart`, built from `docs/lotus/network-profiles/v1.json`. The gateway has no WebSocket notifications, so confirmed balances are read on a timer. `LOTUS_NETWORK=testnet` is still accepted as an alias of the public build until the CI build scripts stop passing it. `LOTUS_NETWORK=regtest` is the developer build: regtest only, no switch. Use it for isolated funded tests.

The application and its primitive tests import `sdk/dart` through the `lotus_dart` path dependency. The historical `lib/lotus` source copy remains for reference, but is not the implementation used by the wallet or these tests.

Scanner widget tests inject a camera placeholder and a wallet model without storage or networking. To inspect that layout without accessing a camera, wallet storage, telemetry, or a live backend:

```sh
flutter run -d chrome --target=tool/scanner_preview.dart
```

The preview uses a flat camera placeholder and a fixed example balance. It does not initialize a real wallet.

Native Android/iOS builds require the Android SDK or full Xcode/CocoaPods installations. Passing widget tests and a web compiler build does not establish native camera behavior or validate a live payment. Existing analyzer notices in inherited code remain visible.

## Amount keypad correctness

Amounts use exact integer base units (1 XPI = 1,000,000 units). Decimal editing and payment/request values use canonical ASCII text; grouping and decimal separators are applied only for display. Ambiguous pasted separators, signs, exponents, and nonzero fractions smaller than a base unit are rejected instead of becoming zero or a different amount. Empty editing text becomes `0`.

| Input or operation | Previous behavior | Corrected behavior |
|---|---|---|
| Enter `1.000001` XPI | 1,000,000 base units | 1,000,001 base units |
| Enter `0.000249` XPI | 248 base units | 249 base units |
| Type `0.000001` on keypad | Last digit blocked by seven-character limit | One base unit can be entered |
| Display `1.005` XPI with two decimals | `1 XPI` | `1.01 XPI` |
| Edit 9,007,199,254,740,993 base units | Low digits lost through floating point | Exact `9007199254.740993` XPI |
| Clear amount or paste malformed text | Empty state could crash; invalid text could become zero | Clear produces `0`; malformed text leaves the prior value intact |

The keypad preserves all six fractional digits, trailing decimal/zero editing states, and up to 19 integer digits. Presentation rounds to the requested precision with ties away from zero; that rounded text is never used to construct a payment. The Done/Send path rejects zero amounts. Current mainnet wallet code contains no arithmetic-expression or fiat conversion engine; historical calculator operators are not reintroduced by these corrections.

Validation: the initial unchanged-code regression run failed 10 of 11 tests. The corrected wallet passes 59 Flutter tests, including 15 amount/keypad regressions; 12 amount/model tests also pass in headless Chrome to cover JavaScript precision. The production web build passes. Tests use mock wallet/haptics and do not access a real wallet, camera, storage, or broadcast a transaction.

## Money in connected sites

A site such as a token exchange locks coins in a contract and pays refunds and proceeds to the sign-in key of the user for that site (`HolderWallet`, or its keyhash). `Wallet.watchSite` remembers each site that the user signed in to, so these coins are in the balance, can be spent, and are still there after a restart. In a call of a site, only the keys of the wallet and of that site can pay.

- A call pays the fee rate that the node asks for now. There is no built-in rate: a call with a lower fee is refused, and the user cannot bid or trade.
- The payment journal keeps the signed bytes. If the index no longer knows a payment, the wallet sends the same bytes again. If the node refuses them, for example because the payment used the change of a bid and somebody else's higher bid was mined instead, the payment is lost and its other coins are free again.
- The answer of the node can be lost on a phone network. That is not a failure: a user who is told that a bid failed may lock the money twice. `broadcastUntilKnown` in `sdk/dart/lib/chronik_v2.dart` asks the node for the transaction and sends the same bytes again if it is not there. If nobody answers, the site hears that the call may still go through (`SUBMISSION_UNKNOWN`) and that the balance in Vase tells whether the money left. The site may never show it, so the message does not send the user there. A payment that never arrived is sent again by the next check or payment, so it cannot stop the wallet for ever. A payment without stored bytes (from an older version) still waits for the node to know it.

The tests are in `vase-client/test/site_money_test.dart` and `vase-client/test/wallet_v2_test.dart`.

## Server development

From `wallets/vase/vase-server`:

```sh
go test -race ./...
go vet ./...
go build -o /tmp/vase-server .
```

Use `.env.example` to configure a local `.env` before starting the server. Startup requires PostgreSQL with PostGIS. The server uses Go standard-library HTTP routing and pgx; its schema and registration API remain compatible with the previous GORM tables. Handler tests use injected persistence; isolated PostgreSQL/PostGIS tests cover fresh and existing schemas. See [server setup and compatibility checks](vase-server/README.md). Existing databases and services were not modified during validation.

## Licensing

The main body of Vase is GPLv3. The Lotus library code is MIT licensed and derives from [dartsv](https://github.com/twostack/dartsv). Its notices are preserved in the source copy and canonical SDK.

## Dependencies and existing-wallet upgrades

Dependencies were refreshed against official stable package releases on 2026-10-14, using Flutter 3.47.4/Dart 3.13.3. The complete [before/after inventory](vase-client/dependency-audit-20261014.json) records direct and transitive versions. Notable current versions include router 18.1.0, scanner 7.4.2, Sentry 10.0.0, package-info 10.2.2, location 10.0.2, protobuf 6.1.0 and PointyCastle 4.0.0. Unused direct dependencies were removed. Generated JSON and platform plugin registrations were refreshed.

| Retained version | Reason a newer version is not used |
|---|---|
| flutter_secure_storage 10.3.4 | Required transition for existing v6 Android cipher data; v11 removes those legacy algorithms before an unmigrated wallet can read them. |
| test 1.31.1 | Installed Flutter pins test_api 0.7.12; later test releases require newer test_api. |
| build_runner 2.16.1 | Later versions require analyzer 14 or build 5, incompatible with the Flutter test stack/current JSON generator. |

Other remaining transitive updates are bounded by Flutter or upstream package constraints; the inventory lists them explicitly. No overrides force incompatible versions.

Secure storage retains the original namespaces and keychain settings, enables backup migration and Windows legacy compatibility, and disables key deletion on storage errors. Failed reads leave the wallet unavailable instead of creating replacement keys. This upgrade must pass native tests with a known dummy wallet installed through the old signed application, upgraded without uninstalling, and checked for identical wallet identity after migration/restart. Android legacy cipher, Apple keychain and Windows legacy storage paths require separate checks. Mock tests cannot establish native migration correctness; downgrading the dependency does not reverse a completed storage-format migration. The [agent notes](AGENTS.md) describe the checks.

The updated native plugins require Android API 26/compile SDK 36, iOS 15 and macOS 12. Android build configuration follows the installed Flutter template and retains application identity and signing. Native builds and existing-wallet migration are not locally validated because the required native SDKs/tooling are absent. Web builds and camera-free tests do not establish native compatibility.

Validation after these dependency changes: 73 Flutter tests pass, full analyzer reports no errors with inherited notices visible, the JSON generator succeeds, and the production web build passes. The canonical SDK independently passes 42 tests plus JavaScript compilation and native OpenSSL signing interoperability checks. Go race tests, vet and builds pass, with PostgreSQL 18.6/PostGIS 3.6.3 compatibility tests using isolated fresh and original schemas. These checks do not access existing wallet storage or broadcast payments.

The remaining transitive gaps are traceable: analyzer/_fe_analyzer_shared/source_gen/test_core/test_api/package_config follow the Flutter test stack; build/build_config follow generator constraints; cli_util and coverage follow flutter_launcher_icons' cli_util 0.4 constraint; qr_flutter retains qr 3; Sentry retains jni below 1.1, which also bounds jni_flutter; Flutter pins material_color_utilities; flutter_secure_storage_darwin follows the deliberate v10 bridge. The full resolver inventory retains exact current/latest versions. CupertinoIcons 2.0.0 remains because Flutter widgets reference its font; removing it produced a missing-font compiler warning.

### Arithmetic amount entry

Send and Receive amount editors include addition, subtraction, multiplication,
division, clear, backspace and equals, with a live expression and XPI preview.
Calculations run left to right (`8 − 2 + 3 × 4 = 36`). Intermediate fractions
stay exact; Done requires a positive result exactly representable in six decimal
places. Division by zero, unfinished expressions and unrepresentable results
show an error instead of silently rounding a payment.

Closing the editor discards its draft. Done commits the amount once; reopening
starts from that amount. Receive requests can exceed your current balance and
remain separate from Send. QR codes and copied requests carry exact decimal XPI.

### Bundled optional iOS Safari Web Extension

Vase includes an optional iOS Safari Web Extension scaffold in
`wallets/vase/vase-client/ios/VaseSafariExtension/` (**Vase for Safari**) for
in-browser **Sign in with Vase** and **Buy with Vase** (`browser-connect/1`):

- `SafariWebExtensionHandler.swift` bridges native messaging with the host Vase
  app over App Group `group.net.lotus.vase` and its shared Keychain access
  group, exposing only public wallet metadata and Universal Link approval
  handoffs (`wallet_authenticate`, `wallet_fulfillIntent`) without ever exposing
  recovery phrases or private keys to web pages.
- `Info.plist` registers `com.apple.Safari.web-extension` and
  `VaseSafariExtension.entitlements` declares `group.net.lotus.vase`.
- Populate `ios/VaseSafariExtension/Resources/` from `wallets/vase-web` with
  mining strictly disabled (`VITE_VASE_ENABLE_MINING=0`, verified zero mining
  code):

```sh
wallets/vase/tool/bundle-safari-extension.sh
```

On iOS, users can enable the extension anytime in
**Settings → Safari → Extensions → Vase** (documented in-app by
`SafariExtensionCard`).

### iOS simulator development

Use a dedicated simulator for wallet previews so existing app/keychain data stays
separate. With full Xcode installed, scope its developer directory to each command
instead of changing the system `xcode-select` setting:

```sh
cd wallets/vase/vase-client
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer tool/with_xcode.sh flutter pub get
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer tool/with_xcode.sh flutter build ios --simulator --debug --no-pub
```

Run `pub get` with the same developer directory: otherwise generated plugin
metadata can incorrectly report Swift Package Manager unavailable. The wrapper
also preserves that selection for Dart native build hooks, which filter ordinary
environment variables but forward PATH. It creates a temporary `xcrun` wrapper
and removes it after the command; it does not change system tool configuration.

Current Sentry requires SwiftPM; the app enables it in its project configuration.
All current iOS plugins support SwiftPM, and the old iOS CocoaPods integration
has been removed. The first build fetches native framework dependencies and may
take several minutes. Simulator builds do not need an Apple developer account;
signing/distribution and physical-device checks are separate. Xcode 27 / iOS 27
simulator builds pass; camera, push notifications and existing-wallet keychain
migration still require separate device checks.

For a local simulator preview, point the existing Chronik override at a running
local Lotus node (the simulator shares the Mac's loopback network):

```sh
tool/with_xcode.sh flutter build ios --simulator --debug --no-pub \
  --dart-define=LOTUS_NETWORK=regtest \
  --dart-define=CHRONIK_URL=http://127.0.0.1:42458 \
  --dart-define=LOTUS_REGTEST_BLOCK_ONE="$lotus_regtest_checkpoint"
```

Take the checkpoint from `getblockhash 1` on the isolated Compose regtest node.
For the funded Dart end-to-end test, pass `LOTUS_CLI` (the isolated Compose CLI wrapper),
`CHRONIK_URL` and `LOTUS_REGTEST_BLOCK_ONE` as environment variables to
`flutter test test/e2e`. The test checks RPC and Chronik identity before funding.
The preview displays a backend balance error separately from a storage error.
The iOS simulator has no physical camera, so scanner availability must be tested
on an actual device.

For a reset regtest node on a dedicated simulator, use the `candidate.json`
written by `sdk/tools/capture_regtest_checkpoint.mjs` for that node. Pass its
contents as `LOTUS_REGTEST_PROFILE` in place of `LOTUS_REGTEST_BLOCK_ONE`:

```sh
tool/with_xcode.sh flutter build ios --simulator --debug --no-pub \
  --dart-define=LOTUS_NETWORK=regtest \
  --dart-define=CHRONIK_URL=http://127.0.0.1:42458 \
  --dart-define="LOTUS_REGTEST_PROFILE=$(cat "$lotus_regtest_candidate")"
```

Vase verifies the signing chain, genesis, Chronik index profile and block one
against the loopback node before opening wallet storage. A malformed or
mismatched capture stops startup. Use the capture from the same regtest data
directory as the node serving Chronik.

### Isolated funded wallet tests

The normal preview at port 19331 uses mainnet. Instant mining is available only
on regtest; do not switch an existing wallet to a different chain to manufacture
funds. `vase-client/tool/regtest_wallet_test.dart` exercises the actual wallet
signing/HTTP/WebSocket code with public fixture keys and no secure-storage access.
It requires a **fresh** regtest chain, checks the RPC chain and matching Chronik
genesis before mining, matures the coinbase, sends exactly 1.000001 XPI, verifies
raw bytes/merkleized TxIds and balances, confirms it, sends a reply, and runs
`verifychain`. These are test coins with no mainnet value.

From `wallets/vase/vase-client`, using your validated local Lotus binaries:

```sh
export VASE_REGTEST_DATADIR=$(mktemp -d /tmp/vase-regtest.XXXXXX)
/path/to/lotusd -datadir="$VASE_REGTEST_DATADIR" -regtest \
  -rpcport=22604 -port=22605 -listen=0 -connect=0 -dnsseed=0 \
  -avalanche=0 -chronik=1 -chronikbind=127.0.0.1:22331 -daemon
# Wait until this succeeds and reports chain=regtest:
/path/to/lotus-cli -datadir="$VASE_REGTEST_DATADIR" -regtest -rpcport=22604 getblockchaininfo
tool/with_xcode.sh flutter test --no-pub tool/regtest_wallet_test.dart
```

The test defaults to RPC 22604 and Chronik 22331; optional
`VASE_REGTEST_RPC_PORT`/`VASE_REGTEST_CHRONIK_PORT` overrides remain loopback-only.
It skips without the explicit datadir environment variable. Never point it at an
existing production datadir. Shut down only your test node using its exact
datadir, `-regtest -rpcport=22604 stop` when finished.

For manual payment-confirmation tests, build `tool/regtest_preview.dart` and
install it **only on a separate disposable simulator**, never over an existing
wallet preview. It uses the real Send screen and confirmation slider, an orange
REGTEST banner, public in-memory keys, and a fixed loopback Chronik on 22331.
It checks the Lotus regtest genesis and refuses other chains; it neither
initializes telemetry nor reads/writes wallet secure storage. It starts with a
1.000001-XPI payment to a second fixture key. Run the funded test above first.

```sh
tool/with_xcode.sh flutter build ios --simulator --debug --no-pub \
  --target=tool/regtest_preview.dart
# Install Runner.app only on the new dedicated test simulator's UDID.
```

The ordinary app remains `lib/main.dart`; build it with the mainnet Chronik URL
when updating Lotus Preview again. Do not distribute a fixture build.

### Backend lab

`tool/backend-lab.compose.yaml` runs isolated PostGIS and a registration server,
with loopback HTTP 28080 and database 25432. It never mounts an existing database.
Its password/token values are disposable test fixtures, not deployment secrets.
Set `VASE_LAB_BIN` to an absolute directory containing Linux `server` and
`migrate` binaries, then run Compose with a unique `-p` project name:

```sh
VASE_LAB_BIN=/absolute/lab/bin docker compose -p vase-my-lab \
  -f tool/backend-lab.compose.yaml up -d --wait database
VASE_LAB_BIN=/absolute/lab/bin docker compose -p vase-my-lab \
  -f tool/backend-lab.compose.yaml run --rm migrate
VASE_LAB_BIN=/absolute/lab/bin docker compose -p vase-my-lab \
  -f tool/backend-lab.compose.yaml up -d server
```

For the 2026-10-14 lab, server sources were extracted from the existing reviewed
notifications candidate `30da8ced` into a private temporary directory using
`git archive`, without changing its worktree or merging it into this branch.
Build both binaries from that extracted `wallets/vase/vase-server` directory
with `CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build` (use `.` for server and
`./migrate` for migrate). The tested Docker host is arm64; select the matching
Go architecture on another host. PostGIS uses the repository's pinned amd64
image through Docker emulation. Notifications stay disabled without provider
credentials. Flutter currently has no backend registration/push setup; a running
lab server alone does not establish native push delivery.

### Native contacts fixture check

`vase-client/tool/native_contacts_check.dart` exercises the production native
contacts adapter on a **separate disposable simulator**. Build it with
`tool/with_xcode.sh flutter build ios --simulator --debug --no-pub
--target=tool/native_contacts_check.dart` (one command), install only on that
simulator, and select Run fixture check. It requests contacts access through the
native prompt, creates one uniquely identified temporary fixture, checks address
write-back and preservation of its existing name/phone/email/website, checks
idempotence and native change events, then edits/deletes only that fixture.
It does not initialize wallet storage. Its cleanup uses only the ID returned by
its own create operation. A denied read reports an empty directory without
creating a fixture. Do not distribute this harness or install over a real wallet.

On iOS 27, the native limited-access selection, full access, and denied access
checks pass. Full/limited checks include address removal and deletion reflected
by the production directory adapter. They do not establish Android behavior,
cloud-provider synchronization, photo preservation, or an end-to-end native
picker/confirmation-dialog round trip.
