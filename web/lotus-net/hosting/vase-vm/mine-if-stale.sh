#!/bin/sh
set -eu

root=/opt/lotus-v2-vase-preview
cli() {
  "$root/lib/ld-linux-aarch64.so.1" --library-path "$root/lib" "$root/lotus-cli"     -regtest -datadir=/var/lib/lotus-vase -rpcport=19443 "$@"
}

test "$(cli getblockhash 0)" = 1974af31d01f0a6fdc73ce1d3cd26074a3581bf5fdb137bcff96739339917afe
test "$(cli getblockhash 1)" = "$(cat /etc/lotus-vase-preview/checkpoint)"
tip_time=$(cli getblockchaininfo | python3 -c 'import json,sys; print(int(json.load(sys.stdin)["time"]))')
now=$(date +%s)
if [ "$((now - tip_time))" -ge 45 ]; then
  cli generatetoaddress 1 rxpi1q3kyn864ahcz30gf9pyvjmqedsar03qddua5g0utl8agd55kwzevs9fqtl4wf 10000
fi
