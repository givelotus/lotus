#!/usr/bin/env bash
# Runs `npm run test:regtest` against a throwaway regtest bitcoind in Docker
# and removes the node afterwards, whatever the result.
set -euo pipefail

image="${BITCOIND_IMAGE:-lncm/bitcoind:v27.0@sha256:324fec72192e8a1c7b79e7ab91003e47678b808d46da2c1943e72ec212ab348f}"
name="browser-connect-regtest-$$"
port="${BITCOIND_RPC_PORT:-18543}"
password="$(od -An -tx1 -N16 /dev/urandom | tr -d ' \n')"

cleanup() { docker rm -f -v "$name" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker run -d --name "$name" -p "127.0.0.1:${port}:18443" "$image" \
  -regtest -server -txindex=0 -fallbackfee=0.0001 \
  -rpcbind=0.0.0.0 -rpcallowip=0.0.0.0/0 -rpcuser=test "-rpcpassword=${password}" >/dev/null

export BITCOIND_RPC_URL="http://test:${password}@127.0.0.1:${port}"
for _ in $(seq 1 60); do
  if curl -fsS --user "test:${password}" -H 'content-type: application/json' \
      --data '{"jsonrpc":"1.0","id":"ping","method":"getblockchaininfo","params":[]}' \
      "http://127.0.0.1:${port}/" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

cd "$(dirname "$0")/.."
npm run test:regtest
