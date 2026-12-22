#!/bin/sh
# Usage: sh checkpoint.sh /path/to/lotus [/path/to/lotusd /path/to/lotus-cli]
set -eu
profile_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if [ "${1:-}" = --launch ]; then
    shift
    exec node "$profile_dir/launch-checkpoint.mjs" "$@"
fi
repo=$(CDPATH= cd -- "${1:?Pass the canonical Lotus repository path}" && pwd)
daemon=${2:-"$repo/daemon/.build/v2-p2c/src/lotusd"}
cli=${3:-"$repo/daemon/.build/v2-p2c/src/lotus-cli"}
wallet_pin=$(python3 - "$profile_dir/regtest-v1.json" "$repo" "$daemon" "$#" <<'PY'
import hashlib, json, subprocess, sys
from pathlib import Path
p=json.loads(Path(sys.argv[1]).read_text())
root=Path(sys.argv[2])
tree=subprocess.check_output(['git','-C',root/'daemon/lotusd','rev-parse',p['daemon']+'^{tree}'],text=True).strip()
if tree!=p['daemon_tree']:
    sys.exit('Baseline daemon tree mismatch')
digest=hashlib.sha256(Path(sys.argv[3]).read_bytes()).hexdigest()
mode='baseline' if int(sys.argv[4])==1 else 'explicit candidate'
print(f'{mode} daemon SHA-256: {digest}',file=sys.stderr)
if int(sys.argv[4])==1 and digest!=p['observed_lotusd_sha256']:
    sys.exit('Default binary differs from the tested baseline. Supply candidate paths explicitly to evaluate a new build.')
for kind, fixture in p['fixtures'].items():
    repo=root/'daemon/lotusd' if fixture['repo']=='daemon' else root
    ref=p[fixture['repo']]
    value=subprocess.check_output(['git','-C',repo,'show',ref+':'+fixture['path']])
    if hashlib.sha256(value).hexdigest()!=fixture['sha256']:
        sys.exit(f'{kind}: fixture mismatch')
print(p['wallet'])
PY
)
tmp=$(mktemp -d)
node_pid=
cleanup() {
    if [ -n "$node_pid" ]; then kill "$node_pid" 2>/dev/null || true; wait "$node_pid" || true; fi
    rm -rf -- "$tmp"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
git -C "$repo" archive --output="$tmp/src.tar" "$wallet_pin" sdk/dart wallets/vase
tar -xf "$tmp/src.tar" -C "$tmp"
(cd "$tmp/sdk/dart" && dart pub get --offline && dart test test/v2 --reporter expanded)
cd "$tmp/wallets/vase/vase-client"
flutter pub get --offline
flutter test --no-pub test/wallet_v2_test.dart test/chronik_client_test.dart --reporter expanded
mkdir "$tmp/chain"
# The isolated RPC and Chronik listeners fail startup if their ports are occupied.
"$daemon" -regtest -datadir="$tmp/chain" -server -listen=0 -networkactive=0 -discover=0 -dnsseed=0 -listenonion=0 -rpcbind=127.0.0.1 -rpcallowip=127.0.0.1 -rpcport=42357 -chronik -chronikbind=127.0.0.1:42358 >"$tmp/node.log" 2>&1 &
node_pid=$!
cat > "$tmp/cli" <<'EOF'
#!/bin/sh
exec "$LOTUS_REAL_CLI" -rpcport=42357 "$@"
EOF
chmod +x "$tmp/cli"
export LOTUS_REAL_CLI="$cli" LOTUS_CLI="$tmp/cli" LOTUS_DATADIR="$tmp/chain" CHRONIK_URL=http://127.0.0.1:42358
attempts=0
until genesis=$("$LOTUS_CLI" -regtest -datadir="$LOTUS_DATADIR" getblockhash 0 2>/dev/null); do
    if ! kill -0 "$node_pid" 2>/dev/null || [ "$attempts" -ge 25 ]; then cat "$tmp/node.log" >&2; exit 1; fi
    attempts=$((attempts + 1))
    sleep 1
done
test "$genesis" = 1974af31d01f0a6fdc73ce1d3cd26074a3581bf5fdb137bcff96739339917afe
"$daemon" -version | head -1
if ! flutter test --no-pub --dart-define=LOTUS_NETWORK=regtest test/e2e --reporter expanded >"$tmp/receipts.log" 2>&1; then
    cat "$tmp/receipts.log" >&2
    exit 1
fi
cat "$tmp/receipts.log"
python3 - "$profile_dir/regtest-v1.json" "$tmp/receipts.log" <<'PYRECEIPT'
from pathlib import Path
import json, re, sys
receipt = json.loads(Path(sys.argv[1]).read_text())['observed_payment']
log = Path(sys.argv[2]).read_text()
m = re.search(r'e2e: mined=(\d+) fees=(\d+),(\d+) txids=[a-f0-9]{64},[a-f0-9]{64} sizes=(\d+),(\d+) final=(\d+)', log)
if not m:
    sys.exit('Live payment receipts missing')
before, fee1, fee2, size1, size2, after = map(int, m.groups())
if (fee1, fee2) != (receipt['fee_atoms'],) * 2 or (size1, size2) != (receipt['bytes'],) * 2:
    sys.exit('Live fee or wire size differs from the pinned wallet contract')
if before - after != 2 * receipt['total_debit_atoms'] or receipt['send_atoms'] + fee1 != receipt['total_debit_atoms']:
    sys.exit('Live debit differs from the pinned wallet contract')
print('Both receipts match the pinned size, fee and total debit.')
PYRECEIPT
