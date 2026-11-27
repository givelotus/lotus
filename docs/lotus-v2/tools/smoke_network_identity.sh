#!/usr/bin/env bash
# Run the pinned regtest check twice against a fresh directory and keep the receipts.
set -euo pipefail

if [[ $# -lt 3 || $# -gt 4 ]]; then
    echo "Usage: $0 /path/to/lotusd /path/to/lotus-cli /path/to/empty-volume-directory [reviewed-build.json]" >&2
    exit 2
fi

daemon=$1
cli_binary=$2
tool_dir=$(cd "$(dirname "$0")" && pwd -P)
read -r profile caip2 commit devnet_caip2 < <(
    python3 - "$tool_dir/../network-profiles/v1.json" <<'PY'
import json
import sys
with open(sys.argv[1]) as source:
    registry = json.load(source)
active = registry["active_profiles"]
regtest = registry["profiles"][active["regtest"]]
devnet = registry["profiles"][active["devnet"]]
print(active["regtest"], regtest["caip2"], regtest["source_commit"][:12], devnet["caip2"])
PY
)
mkdir -p "$3"
volume=$(cd "$3" && pwd -P)
if [[ -n $(ls -A "$volume") ]]; then
    echo "Refusing to run the smoke test in a nonempty volume: $volume" >&2
    exit 2
fi
# A portability build has a distinct Git revision. Require both exact binary
# digests and the original profile before accepting its version suffix.
if [[ $# -eq 4 ]]; then
    commit=$(python3 - "$4" "$profile" "$daemon" "$cli_binary" <<'PYTHON'
import hashlib
import json
from pathlib import Path
import re
import sys

manifest = json.loads(Path(sys.argv[1]).read_text())
if manifest["profile"] != sys.argv[2] or manifest["schema"] != "lotus-v2/private-linux-build/1":
    sys.exit("Wrong release manifest or network profile")
revision = manifest["source"]["commit"]
if not re.fullmatch("[a-f0-9]{40}", revision):
    sys.exit("Invalid source revision")
for name, path in zip(("lotusd", "lotus-cli"), sys.argv[3:]):
    digest = hashlib.sha256()
    with open(path, "rb") as artifact:
        for chunk in iter(lambda: artifact.read(1024 * 1024), b""):
            digest.update(chunk)
    if digest.hexdigest() != manifest["sha256"][name]:
        sys.exit(f"Wrong binary hash for {name}")
print(revision[:12])
PYTHON
)
fi
for binary in "$daemon" "$cli_binary"; do
    version=$("$binary" -version)
    if [[ ${version%%$'\n'*} != *"-$commit" ]]; then
        echo "Wrong build: ${version%%$'\n'*}" >&2
        exit 2
    fi
done

umask 077
artifacts=$(mktemp -d "${TMPDIR:-/tmp}/lotus-identity.XXXXXXXX")
conf="$artifacts/empty.conf"
touch "$conf"
read -r rpc_port chronik_port < <(python3 - <<'PY'
import socket

with socket.socket() as rpc, socket.socket() as chronik:
    rpc.bind(("127.0.0.1", 0))
    chronik.bind(("127.0.0.1", 0))
    print(rpc.getsockname()[1], chronik.getsockname()[1])
PY
)
check="$tool_dir/check_network_identity.py"
pid=
cli() {
    "$cli_binary" -regtest -conf="$conf" -datadir="$volume" -rpcport="$rpc_port" "$@"
}
cleanup() {
    if [[ -n $pid ]]; then
        if kill -0 "$pid" 2>/dev/null; then
            cli stop >/dev/null 2>&1 || kill "$pid"
        fi
        wait "$pid" || true
    fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
start() {
    "$daemon" -regtest -conf="$conf" -datadir="$volume" -server=1 \
        -rpcbind=127.0.0.1 -rpcallowip=127.0.0.1 -rpcport="$rpc_port" \
        -chronik=1 -chronikbind="127.0.0.1:$chronik_port" -chronikpubliconrpcport=0 \
        -networkactive=0 -listen=0 -connect=0 -dnsseed=0 -discover=0 \
        -dbcache=64 -printtoconsole >>"$artifacts/daemon.log" 2>&1 &
    pid=$!
}
identity() {
    python3 "$check" --profile "$profile" \
        --caip2 "$caip2" \
        --rpc-port "$rpc_port" --chronik-port "$chronik_port" \
        --cookie "$volume/regtest/.cookie" "$@"
}
ready() {
    for ((attempt=0; attempt<45; attempt++)); do
        if identity "$@" >"$artifacts/latest.json" 2>"$artifacts/latest.err"; then
            return
        fi
        if ! kill -0 "$pid" 2>/dev/null; then
            break
        fi
        sleep 1
    done
    cat "$artifacts/latest.err" >&2
    tail -25 "$artifacts/daemon.log" >&2
    return 1
}
stop() {
    cli stop >/dev/null
    wait "$pid"
    pid=
}
require_height() {
    python3 -c 'import json, sys
if json.load(open(sys.argv[1]))["height"] != int(sys.argv[2]):
    raise SystemExit("unexpected chain height")' "$artifacts/latest.json" "$1"
}

echo "Receipts and log: $artifacts"
start
ready
require_height 0
cli getnetworkinfo | python3 -c 'import json, sys
if json.load(sys.stdin)["networkactive"] is not False:
    raise SystemExit("peer networking is active")'
cp "$artifacts/latest.json" "$artifacts/genesis.json"

# Public regtest-only example payout from docs/lotus-v2/guides/mining.md.
cli generatetoaddress 1 rxpi1q3kyn864ahcz30gf9pyvjmqedsar03qddua5g0utl8agd55kwzevs9fqtl4wf \
    >"$artifacts/mined.json"
ready
require_height 1
cp "$artifacts/latest.json" "$artifacts/before.json"
checkpoint=$(python3 -c 'import json, sys; print(json.load(sys.stdin)[0])' <"$artifacts/mined.json")
identity --checkpoint "$checkpoint" > /dev/null
if identity --checkpoint "$(printf '%064d' 0)" > /dev/null 2>"$artifacts/rejected.err"; then
    echo "Unexpected admission with incorrect block-1 checkpoint" >&2
    exit 1
fi
grep -qx 'identity check failed: operator block-1 checkpoint mismatch' "$artifacts/rejected.err"
echo "Rejected incorrect block-1 checkpoint" >"$artifacts/negative-checks.txt"
for rejected in bip122:xpi-regtest "$devnet_caip2"; do
    if identity --caip2 "$rejected" > /dev/null 2>"$artifacts/rejected.err"; then
        echo "Unexpected identity acceptance: $rejected" >&2
        exit 1
    fi
    if ! grep -qx 'identity check failed: noncanonical CAIP-2' "$artifacts/rejected.err"; then
        cat "$artifacts/rejected.err" >&2
        exit 1
    fi
    echo "Rejected $rejected" >>"$artifacts/negative-checks.txt"
done

stop
if identity --checkpoint "$checkpoint" > /dev/null 2>"$artifacts/rejected.err"; then
    echo "Unexpected admission while the daemon is stopped" >&2
    exit 1
fi
echo "Rejected unavailable daemon and Chronik" >>"$artifacts/negative-checks.txt"
start
ready --checkpoint "$checkpoint" --match-receipt "$artifacts/before.json"
cp "$artifacts/latest.json" "$artifacts/after.json"
cmp "$artifacts/before.json" "$artifacts/after.json"
cat "$artifacts/after.json"
stop

volume="$artifacts/reset-volume"
mkdir -m 700 "$volume"
start
ready
require_height 0
if identity --checkpoint "$checkpoint" > /dev/null 2>"$artifacts/rejected.err"; then
    echo "Unexpected admission on the reset instance" >&2
    exit 1
fi
grep -qx 'identity check failed: operator block-1 checkpoint mismatch' "$artifacts/rejected.err"
echo "Rejected old checkpoint on a separate fresh volume" >>"$artifacts/negative-checks.txt"
stop
