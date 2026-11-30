# Vase V2 Preview

This private Flutter app watches one public Lotus V2 receive address at a time on
an explicitly selected private profile. It shows
the address, the total of exact matching confirmed outputs, and the result
of a known version-7 transaction ID lookup. The package is `vase_client_v2` and the
native bundle ID is `net.lotus.preview.vaseClientV2` on macOS and iOS.

The client uses the repository Dart SDK for addressing, exact amount
formatting, transaction ID byte order, and Chronik protobufs. The read adapter keeps
the per-page snapshot, outpoint consistency across excluded records, and
transaction block hash available at the boundary. The SDK's higher-level
read helpers omit those fields. All reads and
results stay in memory. The app has no seed, key storage, signing, broadcast,
wallet import, or balance retention.

## Run privately

Use a fresh isolated regtest daemon on loopback with the registered source
and native Chronik. Commission block 1 through the operator's private daemon
RPC, record its RPC-display hash independently, and validate the source
with the [repository identity checker](../../../docs/lotus-v2/network-identity.md).
Use that checkpoint as a configuration value. A fresh volume requires a new
checkpoint.

On macOS with Flutter and Xcode, set `VASE_PREVIEW_CHRONIK` to the loopback
Chronik URL with its port, `VASE_PREVIEW_CHECKPOINT` to the enrolled
lowercase hash, and optionally set `VASE_PREVIEW_ADDRESS` to an initial
public receive address. You can also paste or replace the address in the
app. The watch address and results are held for the current session.

```sh
flutter pub get
flutter run -d macos \
  --dart-define=VASE_V2_NETWORK=regtest \
  --dart-define="VASE_V2_CHRONIK_URL=$VASE_PREVIEW_CHRONIK" \
  --dart-define="VASE_V2_BLOCK_ONE_RPC=$VASE_PREVIEW_CHECKPOINT" \
  --dart-define="VASE_V2_ADDRESS=$VASE_PREVIEW_ADDRESS"
```

### Provisional collaborator testnet

For the private `.2` watch-only fixture, use `--dart-define=VASE_V2_NETWORK=testnet`
and `--dart-define=VASE_V2_PROFILE=lotus-v2-testnet-placeholder-a6d79759-stake-trial`
in place of the regtest network define. Use the same loopback Chronik and
checkpoint defines. Set the trusted checkpoint to the RPC-display block-one
hash for the particular instance. The provisional profile describes the known
chain identity independently of an individual provisioned chain. Testnet receive
addresses have the `txpi` prefix. The app checks the exact row from the
[private `.2` registry](../../../docs/lotus-v2/network-profiles/collaborator-testnet/profiles-testnet-2-v1.json).
The separate payment rehearsal remains restricted to isolated regtest.

### iOS simulator

Use Flutter 3.47.4 / Dart 3.13.3 and a disposable iOS simulator. Set
`VASE_PREVIEW_CHRONIK` to the host loopback listener
(`http://127.0.0.1:PORT`) and use the same independently enrolled checkpoint.
The native app appears as **Vase V2 Preview** and installs alongside V1
(`org.cryptonumismatics.cashew`) in its own app container.

```sh
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
flutter pub get
flutter build ios --simulator --debug --no-pub --no-codesign \
  --dart-define=VASE_V2_NETWORK=regtest \
  --dart-define="VASE_V2_CHRONIK_URL=$VASE_PREVIEW_CHRONIK" \
  --dart-define="VASE_V2_BLOCK_ONE_RPC=$VASE_PREVIEW_CHECKPOINT" \
  --dart-define="VASE_V2_ADDRESS=$VASE_PREVIEW_ADDRESS"
xcrun simctl install "$VASE_PREVIEW_SIMULATOR_UDID" build/ios/iphonesimulator/Runner.app
xcrun simctl launch "$VASE_PREVIEW_SIMULATOR_UDID" net.lotus.preview.vaseClientV2 \
  --disable-vm-service-publication
```

Set `VASE_PREVIEW_SIMULATOR_UDID` to the UUID of the disposable simulator
you booted. The runner uses the app's existing loopback-only endpoint
validation. The Xcode build settings omit Flutter's debugger Bonjour
declaration and the launch flag disables its publication. The preview requires
no camera or local-network permission, shared app group, keychain entitlement,
associated domain, or transport exception.

### Android emulator

The separate Android debug app is **Vase V2 Preview**
(`net.lotus.preview.vaseclientv2`). Vase V1 uses `org.cashweb.cashew`.
Run these commands from `wallets/vase/vase-client-v2` to build and launch
the watch-only preview.
Use Flutter 3.47.4 / Dart 3.13.3, Java 17 or 21, and an Android SDK
supported by that Flutter toolchain. Select a disposable emulator's serial
as `VASE_PREVIEW_ANDROID_SERIAL`, and set `VASE_PREVIEW_CHRONIK_PORT` to
the host's native Chronik loopback port. Use the independently enrolled
checkpoint above.

```sh
flutter pub get
flutter build apk --debug --no-pub \
  --dart-define=VASE_V2_NETWORK=regtest \
  --dart-define="VASE_V2_CHRONIK_URL=http://127.0.0.1:$VASE_PREVIEW_CHRONIK_PORT" \
  --dart-define="VASE_V2_BLOCK_ONE_RPC=$VASE_PREVIEW_CHECKPOINT"
adb -s "$VASE_PREVIEW_ANDROID_SERIAL" reverse --no-rebind \
  "tcp:$VASE_PREVIEW_CHRONIK_PORT" "tcp:$VASE_PREVIEW_CHRONIK_PORT"
adb -s "$VASE_PREVIEW_ANDROID_SERIAL" install build/app/outputs/flutter-apk/app-debug.apk
adb -s "$VASE_PREVIEW_ANDROID_SERIAL" shell am start \
  -n net.lotus.preview.vaseclientv2/.MainActivity
```

For the provisional collaborator testnet watch-only fixture, replace
`--dart-define=VASE_V2_NETWORK=regtest` with both testnet defines from
the profile instructions above. Use that instance’s independently enrolled
block-one checkpoint and keep the literal loopback URL and reverse mapping.

Enter the disposable watch address and known transaction ID in the app.
The per-device reverse mapping routes only Chronik through the existing
loopback-only reader. The Android debug manifest grants internet access
and permits cleartext only to `127.0.0.1` in its network configuration.
Keep RPC off the mapping. Clean up the corresponding entry with
`adb -s "$VASE_PREVIEW_ANDROID_SERIAL" reverse --remove "tcp:$VASE_PREVIEW_CHRONIK_PORT"`.
The app needs no camera, contacts, linked account, or shared app data.
Release signing and Android distribution are separate gates.

### Browser

For a private browser check, use the same defines with
`flutter build web --no-web-resources-cdn --pwa-strategy=none`. Set the
Chronik URL to the exact
loopback origin serving the app, and route the following methods and
paths on that origin to the private Chronik endpoint. Keep RPC and all
other daemon routes off that origin. The native Chronik listener does
not supply cross-origin response headers.

| Method | Path |
| --- | --- |
| GET | `/v2/explorer/v1/status` |
| GET | `/v2/status` |
| GET | `/blockchain-info` |
| GET | `/block/<decimal-height>` |
| GET | `/tx/<lowercase-rpc-hex>` |
| POST | `/v2/branches/utxos` |

## What the preview verifies

The app trusts the operator-controlled loopback source. It compares the
registered Chronik index profile, full genesis and signing domain, indexed
and authoritative anchors, native status, the protobuf chain tip, and the
independently configured block-one checkpoint. The status panel shows the
expected registered daemon commit and tree. Chronik reports the index
identity, with exact executable provenance checked at commissioning.

The total includes only confirmed native outputs with exactly one matching
branch and path `[[0]]`. It includes confirmed immature coinbase outputs and
reports how many matching state-bearing outputs were excluded. Paste the
native transaction ID shown by Explorer. The adapter converts its byte order
for the protobuf lookup route and checks the returned ID and confirmation
block before display. An unconfirmed lookup result is labeled separately.

Each balance page and both ends of each read must match the verified
snapshot. Identical repeated outpoints count once. A conflicting record
for an outpoint invalidates the read. A changed snapshot or stale cursor
restarts the balance once
within a shared 12-second, 12-page, 48-request budget. A response is bounded
at 1 MiB. The preview rechecks after 15 seconds and on resume. It labels
previous results stale during a transient outage and disables lookup until a
successful refresh. An address replacement, wrong identity, or confirmed
tip change clears previous results. Transaction-specific failures leave the
verified output total visible.

```sh
flutter analyze --no-pub
flutter test --no-pub
```
