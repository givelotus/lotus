FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS runtime
WORKDIR /app/wallets/vase-web

COPY sdk/typescript /app/sdk/typescript
COPY --chmod=0644 wallets/vase-web/package.json wallets/vase-web/package-lock.json ./
RUN npm --prefix /app/sdk/typescript/chronik-client ci --omit=dev --ignore-scripts && npm ci --include=dev --ignore-scripts

COPY --chmod=0644 wallets/vase-web/scripts/live-server.mjs wallets/vase-web/scripts/lab-node.mjs wallets/vase-web/scripts/chronik-node.mjs wallets/vase-web/scripts/loopback-node-fetch.mjs wallets/vase-web/scripts/private-node-relay.mjs wallets/vase-web/scripts/shared-account-proxy.mjs wallets/vase-web/scripts/branch-query.mjs wallets/vase-web/scripts/chronik-ws-proxy.mjs ./scripts/
COPY --chmod=0644 wallets/vase-web/src/connect-check.js wallets/vase-web/src/testnet-review-profile.js wallets/vase-web/src/payment-intent.js wallets/vase-web/src/live-amount.js wallets/vase-web/src/networks.js wallets/vase-web/src/foreign-endpoints.js ./src/
COPY --chmod=0644 wallets/vase-web/vite.live.config.js ./
COPY --chmod=0644 wallets/node-pwa/src/lib/xpiaddr.js /app/wallets/node-pwa/src/lib/xpiaddr.js
COPY --chmod=0644 docs/lotus/network-profiles/v1.json /app/docs/lotus/network-profiles/v1.json
COPY --chmod=0644 docs/lotus/network-profiles/release-testnet-review/profiles-v1.json /app/docs/lotus/network-profiles/release-testnet-review/profiles-v1.json
COPY --from=vase_bundle --chown=node:node . ./dist-live/

ENV VASE_BIND_HOST=0.0.0.0 VITE_VASE_LIVE_PORT=8080
RUN chmod 0755 /app /app/wallets /app/wallets/vase-web scripts src \
    /app/docs /app/docs/lotus /app/docs/lotus/network-profiles \
    /app/docs/lotus/network-profiles/release-testnet-review \
    /app/wallets/node-pwa /app/wallets/node-pwa/src /app/wallets/node-pwa/src/lib \
    && chmod -R a+rX /app/sdk
USER node
RUN node --check scripts/live-server.mjs && node --check scripts/lab-node.mjs && node --check scripts/chronik-node.mjs \
    && node --check scripts/shared-account-proxy.mjs && node --check scripts/branch-query.mjs && node --check scripts/private-node-relay.mjs && node --check scripts/chronik-ws-proxy.mjs && node -e "import('./src/networks.js'); import('@givelotus/chronik-client')" && test -r dist-live/index.html
EXPOSE 8080
CMD ["node", "scripts/live-server.mjs"]

# Build context account_site is the exact immutable Pages tar's extracted
# staging qualification assets. This listener is disabled in production.
FROM runtime AS shared-account
COPY --from=account_site --chown=node:node . ./account-site/
RUN test -r account-site/citizens/index.html

# Keep legacy builds independent of the optional stage companion context.
FROM runtime AS default-runtime
