FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
WORKDIR /app/wallets/vase-web

COPY wallets/vase-web/package.json wallets/vase-web/package-lock.json ./
RUN npm ci --include=dev --ignore-scripts

COPY wallets/vase-web/scripts/live-server.mjs wallets/vase-web/scripts/lab-node.mjs wallets/vase-web/scripts/loopback-node-fetch.mjs ./scripts/
COPY wallets/vase-web/src/connect-check.js wallets/vase-web/src/testnet-review-profile.js ./src/
COPY wallets/vase-web/vite.live.config.js ./
COPY docs/lotus-v2/network-profiles/v1.json /app/docs/lotus-v2/network-profiles/v1.json
COPY docs/lotus-v2/network-profiles/release-testnet-review/profiles-v1.json /app/docs/lotus-v2/network-profiles/release-testnet-review/profiles-v1.json
COPY --from=vase_bundle . ./dist-live/

ENV VASE_BIND_HOST=0.0.0.0 VITE_VASE_LIVE_PORT=8080
USER node
EXPOSE 8080
CMD ["node", "scripts/live-server.mjs"]
