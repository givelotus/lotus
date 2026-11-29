#!/bin/sh
set -eu

cd "$(dirname "$0")"
for command in initdb pg_ctl createdb go; do
    command -v "$command" >/dev/null
done
scratch=$(mktemp -d /tmp/lotus-stats.XXXXXX)
cleanup() {
    pg_ctl -D "$scratch/db" -m immediate -w stop >/dev/null 2>&1 || true
    rm -rf "$scratch"
}
trap cleanup EXIT
trap 'exit 1' INT TERM

initdb -D "$scratch/db" --auth=trust --no-locale --encoding=UTF8 >/dev/null
pg_ctl -D "$scratch/db" -l "$scratch/postgres.log" -o "-h '' -k $scratch -p 55433" -w start >/dev/null
unset PGHOSTADDR PGSERVICE PGDATABASE
createdb -h "$scratch" -p 55433 -T template0 lotus_stats_test
STATS_TEST_DATABASE_URL="host=$scratch port=55433 dbname=lotus_stats_test sslmode=disable" \
    go test -race -count=1 -v ./...
