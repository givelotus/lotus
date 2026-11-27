#!/usr/bin/env bash
# Qualify the same runtime image in two fresh containers over one new volume.
set -euo pipefail
if [[ $# != 2 ]]; then
    echo "Usage: $0 reviewed-build.json new-receipt-directory" >&2
    exit 2
fi
manifest=$1
umask 077
mkdir -m 700 "$2"
out=$(cd "$2" && pwd -P)
spec=$(cd "$(dirname "$0")/../../../docs/lotus-v2" && pwd -P)
read -r image verifier profile caip2 expected_daemon expected_cli < <(
    python3 - "$manifest" "$spec/network-profiles/v1.json" <<'PY'
import json
import re
import sys
with open(sys.argv[1]) as src:
    build = json.load(src)
with open(sys.argv[2]) as src:
    registry = json.load(src)
name = build["profile"]
if build["schema"] != "lotus-v2/private-linux-build/1" or name != registry["active_profiles"]["regtest"]:
    sys.exit("Unexpected build or profile")
for key in ("runtime_image", "toolchain_image"):
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", build[key]):
        sys.exit(f"Invalid {key} digest")
print(build["runtime_image"], build["toolchain_image"], name, registry["profiles"][name]["caip2"],
      build["sha256"]["lotusd"], build["sha256"]["lotus-cli"])
PY
)
for id in "$image" "$verifier"; do
    test "$(docker image inspect "$id" --format '{{.Os}}/{{.Architecture}}')" = linux/amd64
done
# Docker assigns the volume name. Nothing supplied by the caller can select
# existing node data. Keep this review volume and report its name for inspection.
volume=$(docker volume create --label org.givelotus.purpose=private-regtest-restart)
echo "$volume" > "$out/volume"
node=
cleanup() {
    if [[ -n $node ]]; then
        docker stop -t 45 "$node" >/dev/null || true
        docker rm "$node" >/dev/null || true
    fi
}
trap cleanup EXIT
cli() {
    docker exec "$node" lotus-cli -regtest -datadir=/data/lotus -rpcport=19443 "$@"
}
start() {
    node=$(docker run -d --pull=never --platform linux/amd64 --network none \
        --read-only --cap-drop ALL --security-opt no-new-privileges --memory=1g --cpus=2 \
        --mount "type=volume,src=$volume,dst=/data/lotus" "$image" \
        -regtest -datadir=/data/lotus -server=1 -networkactive=0 -listen=0 -connect=0 \
        -dnsseed=0 -discover=0 -dbcache=64 -rpcbind=127.0.0.1 -rpcallowip=127.0.0.1 \
        -rpcport=19443 -chronik=1 -chronikbind=127.0.0.1:19444 -chronikpubliconrpcport=0)
    echo "$node" >> "$out/containers"
    local hashes
    hashes=$(docker exec "$node" sha256sum /usr/local/bin/lotusd /usr/local/bin/lotus-cli)
    grep -Fqx "$expected_daemon  /usr/local/bin/lotusd" <<<"$hashes"
    grep -Fqx "$expected_cli  /usr/local/bin/lotus-cli" <<<"$hashes"
}
stop() {
    cli stop >/dev/null
    test "$(docker wait "$node")" = 0
    docker logs "$node" > "$out/$node.log" 2>&1
    docker rm "$node" >/dev/null
    node=
}
check() {
    docker run --rm --pull=never --platform linux/amd64 --network "container:$node" \
        --read-only --cap-drop ALL --security-opt no-new-privileges --user 65534:65534 \
        --mount "type=volume,src=$volume,dst=/data/lotus,readonly" \
        --mount "type=bind,src=$spec,dst=/spec,readonly" \
        --mount "type=bind,src=$out,dst=/receipts,readonly" "$verifier" \
        python3 -B /spec/tools/check_network_identity.py --profile "$profile" --caip2 "$caip2" \
        --rpc-port 19443 --chronik-port 19444 --cookie /data/lotus/regtest/.cookie "$@"
}
ready() {
    for ((i=0;i<45;i++)); do
        if check "$@" >"$out/latest.json" 2>"$out/latest.err"; then return; fi
        if [[ $(docker inspect --format '{{.State.Running}}' "$node") != true ]]; then break; fi
        sleep 1
    done
    cat "$out/latest.err" >&2
    docker logs --tail 20 "$node" >&2
    return 1
}
start
ready
python3 -c 'import json, sys; sys.exit(json.load(sys.stdin)["height"] != 0)' <"$out/latest.json"
cp "$out/latest.json" "$out/genesis.json"
cli getnetworkinfo | python3 -c 'import json, sys; sys.exit(json.load(sys.stdin)["networkactive"] is not False)'
# This payout address appears in the regtest mining guide.
cli generatetoaddress 1 rxpi1q3kyn864ahcz30gf9pyvjmqedsar03qddua5g0utl8agd55kwzevs9fqtl4wf > "$out/mined.json"
checkpoint=$(python3 -c 'import json, sys; print(json.load(sys.stdin)[0])' < "$out/mined.json")
ready --checkpoint "$checkpoint"
cp "$out/latest.json" "$out/before.json"
stop
start
ready --checkpoint "$checkpoint" --match-receipt /receipts/before.json
cp "$out/latest.json" "$out/after.json"
cmp "$out/before.json" "$out/after.json"
stop
echo "Two clean exits. Persistent volume $volume, checkpoint $checkpoint."
