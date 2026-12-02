#!/usr/bin/env bash
# Smoke-test a verified Guix archive without rebuilding it.
set -euo pipefail

if [[ $# != 3 ]]; then
    echo "Usage: $0 VERIFIED_GUIX_OUTPUT DISTNAME CHRONIK_ON_OR_OFF" >&2
    exit 2
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUTPUT="$(cd "$1" && pwd)"
DISTNAME="$2"
LOTUS_CHRONIK="$3"
if [[ ! "$DISTNAME" =~ ^[A-Za-z0-9._+-]+-v[0-9]+[.][0-9]+[.][0-9]+$ ]] ||
   [[ "$LOTUS_CHRONIK" != ON && "$LOTUS_CHRONIK" != OFF ]]; then
    echo 'Invalid distribution name or Chronik switch.' >&2
    exit 2
fi
if [[ "$(uname -s)" != Linux || "$(uname -m)" != x86_64 ]]; then
    echo 'Guix archive smoke requires a dedicated x86_64 Linux runner.' >&2
    exit 2
fi

archive="$OUTPUT/x86_64-linux-gnu/$DISTNAME-x86_64-linux-gnu.tar.gz"
test -f "$archive"
(cd "$OUTPUT" && sha256sum --check --strict SHA256SUMS)
scratch="$(mktemp -d)"
BIN="$scratch/extracted/$DISTNAME/bin"
CLI=("$BIN/lotus-cli" "-datadir=$scratch/smoke-data" -rpcport=18432)
node_started=false
cleanup() {
    if [[ "$node_started" == true ]]; then
        "${CLI[@]}" stop >/dev/null 2>&1 || true
    fi
    rm -rf -- "$scratch"
}
trap cleanup EXIT
mkdir "$scratch/extracted" "$scratch/smoke-data"
tar -C "$scratch/extracted" -xzf "$archive"
"$BIN/lotusd" --version
"$BIN/lotus-cli" --version
ldd "$BIN/lotusd" | tee "$OUTPUT/runtime-libraries.txt"
if grep -q 'not found' "$OUTPUT/runtime-libraries.txt"; then
    echo 'Archive has unresolved runtime dependencies.' >&2
    exit 1
fi
NODE_ARGS=("-datadir=$scratch/smoke-data" -rpcport=18432 -listen=0 -connect=0 -dnsseed=0 -discover=0 -assumevalid=0 -daemonwait)
[[ "$LOTUS_CHRONIK" != ON ]] || NODE_ARGS+=(-chronik=1 -chronikbind=127.0.0.1:18431)
node_started=true
"$BIN/lotusd" "${NODE_ARGS[@]}"
timeout 60 "${CLI[@]}" -rpcwait getblockchaininfo
"${CLI[@]}" verifychain 4 0
# An empty watch-only wallet confirms packaged wallet RPC support without keys.
"${CLI[@]}" createwallet guix-smoke true true
"${CLI[@]}" getwalletinfo
"${CLI[@]}" unloadwallet guix-smoke
if [[ "$LOTUS_CHRONIK" == ON ]]; then
    python3 "$SCRIPT_DIR/check-v1-chronik.py" --cli "$BIN/lotus-cli" --datadir "$scratch/smoke-data" --rpcport 18432 --chronik-url http://127.0.0.1:18431 --heights 0
fi
