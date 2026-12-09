#!/usr/bin/env bash
set -euo pipefail

# Build script for liblotus_opaque (RFC 9807 OPAQUE C-ABI bridge for Dart FFI).
# Usage:
#   ./build.sh host      # Build native shared library for current host (macOS .dylib / Linux .so)
#   ./build.sh macos     # Build macOS arm64 + x86_64 universal .dylib
#   ./build.sh ios       # Build iOS static archive + XCFramework (requires Xcode)
#   ./build.sh android   # Build Android .so ABIs (requires ANDROID_NDK_HOME)
#   ./build.sh all       # Build host (+ ios/android if toolchains are present)

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT_DIR="${OUT_DIR:-$SCRIPT_DIR/build}"
TARGET="${1:-host}"

mkdir -p "$OUT_DIR"

build_host() {
  local os
  os="$(uname -s)"
  case "$os" in
    Darwin)
      echo "Building macOS host liblotus_opaque.dylib..."
      (cd "$SCRIPT_DIR" && CGO_ENABLED=1 go build -buildmode=c-shared -o "$OUT_DIR/liblotus_opaque.dylib" .)
      ;;
    Linux)
      echo "Building Linux host liblotus_opaque.so..."
      (cd "$SCRIPT_DIR" && CGO_ENABLED=1 go build -buildmode=c-shared -o "$OUT_DIR/liblotus_opaque.so" .)
      ;;
    *)
      echo "Unsupported host OS: $os" >&2
      exit 1
      ;;
  esac
}

build_macos() {
  mkdir -p "$OUT_DIR/macos"
  echo "Building macOS arm64 + amd64 universal liblotus_opaque.dylib..."
  (cd "$SCRIPT_DIR" && CGO_ENABLED=1 GOOS=darwin GOARCH=arm64 go build -buildmode=c-shared -o "$OUT_DIR/macos/liblotus_opaque_arm64.dylib" .)
  (cd "$SCRIPT_DIR" && CGO_ENABLED=1 GOOS=darwin GOARCH=amd64 go build -buildmode=c-shared -o "$OUT_DIR/macos/liblotus_opaque_amd64.dylib" .)
  lipo -create \
    "$OUT_DIR/macos/liblotus_opaque_arm64.dylib" \
    "$OUT_DIR/macos/liblotus_opaque_amd64.dylib" \
    -output "$OUT_DIR/macos/liblotus_opaque.dylib"
  cp "$OUT_DIR/macos/liblotus_opaque_arm64.h" "$OUT_DIR/macos/liblotus_opaque.h"
}

build_ios() {
  mkdir -p "$OUT_DIR/ios/device" "$OUT_DIR/ios/sim"
  local ios_sdk sim_sdk
  ios_sdk="$(xcrun --sdk iphoneos --show-sdk-path)"
  sim_sdk="$(xcrun --sdk iphonesimulator --show-sdk-path)"

  echo "Building iOS device (arm64) static archive..."
  (cd "$SCRIPT_DIR" && \
    CGO_ENABLED=1 GOOS=ios GOARCH=arm64 \
    CC="$(xcrun --sdk iphoneos --find clang) -isysroot $ios_sdk -miphoneos-version-min=15.0" \
    go build -buildmode=c-archive -o "$OUT_DIR/ios/device/liblotus_opaque.a" .)

  echo "Building iOS simulator (arm64) static archive..."
  (cd "$SCRIPT_DIR" && \
    CGO_ENABLED=1 GOOS=ios GOARCH=arm64 \
    CC="$(xcrun --sdk iphonesimulator --find clang) -isysroot $sim_sdk -mios-simulator-version-min=15.0" \
    go build -buildmode=c-archive -o "$OUT_DIR/ios/sim/liblotus_opaque.a" .)

  rm -rf "$OUT_DIR/ios/LotusOpaque.xcframework"
  xcodebuild -create-xcframework \
    -library "$OUT_DIR/ios/device/liblotus_opaque.a" -headers "$OUT_DIR/ios/device" \
    -library "$OUT_DIR/ios/sim/liblotus_opaque.a" -headers "$OUT_DIR/ios/sim" \
    -output "$OUT_DIR/ios/LotusOpaque.xcframework"
}

build_android() {
  if [[ -z "${ANDROID_NDK_HOME:-}" ]]; then
    echo "ANDROID_NDK_HOME is not set; skipping Android build." >&2
    exit 1
  fi
  local host_tag="darwin-x86_64"
  [[ "$(uname -s)" == "Linux" ]] && host_tag="linux-x86_64"
  local toolchain="$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/$host_tag/bin"
  local api="${ANDROID_API_LEVEL:-24}"

  declare -A abi_arch=( ["arm64-v8a"]="arm64" ["armeabi-v7a"]="arm" ["x86_64"]="amd64" )
  declare -A abi_cc=(
    ["arm64-v8a"]="$toolchain/aarch64-linux-android${api}-clang"
    ["armeabi-v7a"]="$toolchain/armv7a-linux-androideabi${api}-clang"
    ["x86_64"]="$toolchain/x86_64-linux-android${api}-clang"
  )

  for abi in arm64-v8a armeabi-v7a x86_64; do
    mkdir -p "$OUT_DIR/android/$abi"
    echo "Building Android $abi liblotus_opaque.so..."
    (cd "$SCRIPT_DIR" && \
      CGO_ENABLED=1 GOOS=android GOARCH="${abi_arch[$abi]}" CC="${abi_cc[$abi]}" \
      go build -buildmode=c-shared -o "$OUT_DIR/android/$abi/liblotus_opaque.so" .)
  done
}

case "$TARGET" in
  host)    build_host ;;
  macos)   build_macos ;;
  ios)     build_ios ;;
  android) build_android ;;
  all)
    build_host
    if command -v xcodebuild >/dev/null 2>&1; then build_ios; fi
    if [[ -n "${ANDROID_NDK_HOME:-}" ]]; then build_android; fi
    ;;
  *)
    echo "Unknown target: $TARGET (expected host|macos|ios|android|all)" >&2
    exit 1
    ;;
esac
