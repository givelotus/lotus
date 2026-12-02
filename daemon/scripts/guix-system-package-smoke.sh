#!/usr/bin/env bash
# Build packages from a verified candidate, then test install, use and removal.
set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 ]]; then
    echo "Usage: $0 VERIFIED_RELEASE_DIRECTORY [all|build|check]" >&2
    exit 2
fi
phase=${2:-all}
case "$phase" in
    all|build|check) ;;
    *) echo "Unknown package verification phase: $phase" >&2; exit 2 ;;
esac

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RELEASE_MANIFEST="$SCRIPT_DIR/../releases/lotusd"
RELEASE_DIR="$(cd "$1" && pwd)"

if [[ "$phase" != check ]]; then
    archive=$(find "$RELEASE_DIR" -maxdepth 1 -name 'lotusd-v*-x86_64-linux-gnu.tar.gz' -print -quit)
    test -n "$archive"
    python3 "$SCRIPT_DIR"/package-linux.py \
      --archive "$archive" --manifest "$RELEASE_MANIFEST"/manifest.json \
      --notes "$RELEASE_MANIFEST"/NOTES.md \
      --build-info "$RELEASE_DIR/build-info-x86_64-linux-gnu.json" \
      --output "$RELEASE_DIR"
fi
[[ "$phase" != build ]] || exit 0

deb=$(find "$RELEASE_DIR" -maxdepth 1 -name 'lotusd_*_amd64.deb' -print -quit)
rpm=$(find "$RELEASE_DIR" -maxdepth 1 -name 'lotusd-*.rpm' -print -quit)
test -n "$deb" && test -n "$rpm"
version=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["native_version"])' "$RELEASE_MANIFEST/manifest.json")
package_dir=$(cd "$RELEASE_DIR" && pwd)
docker run --rm -e PACKAGE_VERSION="$version" -v "$package_dir:/packages:ro" ubuntu:24.04 bash -euc '
  apt-get update
  mkdir -p "$HOME/.lotus" /var/lib/lotusd
  printf preserve > "$HOME/.lotus/sentinel"
  printf preserve > /var/lib/lotusd/sentinel
  apt-get install -y /packages/lotusd_*_amd64.deb
  lotusd --version | grep -F "$PACKAGE_VERSION"
  lotus-cli --version | grep -F "$PACKAGE_VERSION"
  apt-get purge -y lotusd
  test "$(cat "$HOME/.lotus/sentinel")" = preserve
  test "$(cat /var/lib/lotusd/sentinel)" = preserve
  test ! -e /usr/bin/lotusd
'
docker run --rm -e PACKAGE_VERSION="$version" -v "$package_dir:/packages:ro" debian:bookworm-slim bash -euc '
  apt-get update
  mkdir -p "$HOME/.lotus" /var/lib/lotusd
  printf preserve > "$HOME/.lotus/sentinel"
  printf preserve > /var/lib/lotusd/sentinel
  apt-get install -y /packages/lotusd_*_amd64.deb
  lotusd --version | grep -F "$PACKAGE_VERSION"
  lotus-cli --version | grep -F "$PACKAGE_VERSION"
  apt-get purge -y lotusd
  test "$(cat "$HOME/.lotus/sentinel")" = preserve
  test "$(cat /var/lib/lotusd/sentinel)" = preserve
  test ! -e /usr/bin/lotusd
'
docker run --rm -e PACKAGE_VERSION="$version" -v "$package_dir:/packages:ro" fedora:44 bash -euc '
  dnf install -y /packages/lotusd-*.rpm
  mkdir -p "$HOME/.lotus" /var/lib/lotusd
  printf preserve > "$HOME/.lotus/sentinel"
  printf preserve > /var/lib/lotusd/sentinel
  lotusd --version | grep -F "$PACKAGE_VERSION"
  lotus-cli --version | grep -F "$PACKAGE_VERSION"
  rpm -e lotusd
  test "$(cat "$HOME/.lotus/sentinel")" = preserve
  test "$(cat /var/lib/lotusd/sentinel)" = preserve
  test ! -e /usr/bin/lotusd
'
