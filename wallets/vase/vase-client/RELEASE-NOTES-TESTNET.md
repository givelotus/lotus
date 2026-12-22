# Vase Mobile (Android Public Testnet Prerelease)

> **Testnet build only.** This prerelease connects to the Lotus public testnet
> (`LOTUS_NETWORK=testnet`) and uses test funds with no real value. It is signed
> with a CI-generated ephemeral testnet key, not a production release key, and
> is not published to Google Play or the Apple App Store.

## Included assets

- **Android APK (`vase-mobile-<version>-testnet-android.apk`)**: sideloadable
  Android package for testing on Android 8.0 (API 26) and newer.
- **Android App Bundle (`vase-mobile-<version>-testnet-android.aab`)**:
  unsigned-for-store / testnet-signed AAB artifact verifying the Play bundle
  build.
- **Checksums (`SHA256SUMS`)**: SHA-256 digests for every artifact.

## Notes

- Because each CI run uses an ephemeral testnet signing key, uninstall any
  previous testnet APK before sideloading a newer prerelease.
- iOS builds are not produced by CI yet because no macOS build agent or Apple
  code-signing certificate is configured.
