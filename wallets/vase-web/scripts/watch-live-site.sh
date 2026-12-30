#!/usr/bin/env bash
# Builds the wallet of this commit as the release build does, and starts its
# server as the deployment does. watch-live.mjs runs it in a container, with
# each commit's own copy, at the root of the repository. When the build or the
# deployment changes in chancellordev/chancellor.dev, change it here as well.
set -euo pipefail
export CI=true HOME=/tmp

for pkg in web/lotus-ui tools/lotus-compiler sdk/typescript/{nakamoto,chronik-client,wallet-core,lotus-wallet,recovery-code,sync-pairing,passkey-envelope,passwords,open-handle,browser-connect}; do
  (cd "$pkg" && npm ci --ignore-scripts --no-audit --no-fund && npm run build --if-present)
done
VITE_VASE_TESTNET_REVIEW_PROFILE="$(node -p 'require("./docs/lotus/network-profiles/v1.json").active_profiles.testnet')"
export VITE_VASE_TESTNET_REVIEW_PROFILE
export VITE_VASE_HOSTED_TESTNET=1 VITE_VASE_HOSTED_PAYMENTS=1 VITE_VASE_SHARED_ACCOUNT=1 VITE_VASE_ENABLE_MINING=1
export VITE_LOTUS_ACCOUNT_REALMS='{"https://localhost:18443":{"rpId":"localhost","serverPublicKey":"-lGxhgIK9AiD3vDSb12lFN_2HRocr906gENuW00wlGo"},"https://wallet.lotus.net":{"rpId":"lotus.net","serverPublicKey":"XPBYd72PEdnd2dWwfr7SprCpQAx6i4XGNyN6jCJe_yg"}}'
cd wallets/vase-web
npm ci --include=dev --ignore-scripts --no-audit --no-fund
npm run build:live

# The deployment's private addresses and secret change nothing in the answers
# that are compared, so made-up ones stand in for them.
made_up="$(printf '1%.0s' {1..64})"
export VASE_BIND_HOST=0.0.0.0 VITE_VASE_LIVE_PORT=8080 VASE_NETWORKS=testnet,mainnet
export VASE_CHRONIK_ORIGIN=http://127.0.0.1:9 VASE_MAINNET_CHRONIK_ORIGIN=http://127.0.0.1:9
export VASE_TESTNET_CHECKPOINT="$made_up" VASE_GENESIS_RPC="$made_up" VASE_GENESIS_CHRONIK="$made_up" VASE_INDEX_PROFILE="$made_up"
export VASE_SHARED_ACCOUNT_ENABLED=1 VASE_ACCOUNT_ENV=prod VASE_ACCOUNT_GATEWAY_IP=127.0.0.1
export VASE_ACCOUNT_AUTH_ORIGIN=https://citizens-account-private.lotus-staging.svc.cluster.local:8443
export VASE_BACKUP_ORIGIN=https://vase-backup.lotus-staging.svc.cluster.local:8080
export VASE_ACCOUNT_EDGE_SECRET=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA VASE_ACCOUNT_UPSTREAM_HOST=account.invalid
export VASE_ACCOUNT_AUTH_CA_FILE=/etc/ssl/certs/ca-certificates.crt VASE_BACKUP_CA_FILE=/etc/ssl/certs/ca-certificates.crt
node scripts/live-server.mjs > /dev/null &
