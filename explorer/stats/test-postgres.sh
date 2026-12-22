#!/bin/sh
set -eu

cd "$(dirname "$0")"
for command in initdb pg_ctl createdb go; do
    command -v "$command" >/dev/null
done

scratch=$(mktemp -d /tmp/lotus-stats.XXXXXX)
cleanup() {
    for pidfile in "$scratch"/cluster.*/db/postmaster.pid; do
        [ -f "$pidfile" ] || continue
        pg_ctl -D "${pidfile%/*}" -m immediate -w stop >/dev/null 2>&1 || return 1
    done
    rm -rf "$scratch"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
if [ -n "${STATS_TEST_NATIVE_ARCHIVE:-}${STATS_TEST_LOTUSD:-}" ]; then
    export GOTOOLCHAIN=local GOPROXY=off GOSUMDB=off
fi
STATS_TEST_POSTGRES_DIR="$scratch" go test -race -count=1 -v "$@" ./...
