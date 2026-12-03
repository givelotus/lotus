FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
WORKDIR /app/web/lotus-net/hosting/members

COPY web/lotus-net/hosting/members/package.json web/lotus-net/hosting/members/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && install -d -m 0700 -o node -g node /var/lib/lotus-members

COPY web/lotus-net/hosting/members/account-mail.mjs \
     web/lotus-net/hosting/members/distribution-address.mjs \
     web/lotus-net/hosting/members/first-funds.mjs \
     web/lotus-net/hosting/members/meetups.mjs \
     web/lotus-net/hosting/members/member-pool.mjs \
     web/lotus-net/hosting/members/mining-profile.mjs \
     web/lotus-net/hosting/members/newsletter.mjs \
     web/lotus-net/hosting/members/server.mjs \
     web/lotus-net/hosting/members/sponsorship.mjs \
     web/lotus-net/hosting/members/trade-circles.mjs ./
COPY docs/lotus-v2/network-profiles/v1.json /app/docs/lotus-v2/network-profiles/v1.json
COPY docs/lotus-v2/network-profiles/release-testnet-review/profiles-v1.json /app/docs/lotus-v2/network-profiles/release-testnet-review/profiles-v1.json
COPY sdk/fixtures/vase-v2-regtest/1.json /app/sdk/fixtures/vase-v2-regtest/1.json
COPY wallets/node-pwa/package.json /app/wallets/node-pwa/package.json
COPY wallets/node-pwa/src/lib/ /app/wallets/node-pwa/src/lib/
COPY wallets/vase-web/package.json /app/wallets/vase-web/package.json
COPY wallets/vase-web/src/connect-check.js wallets/vase-web/src/testnet-review-profile.js /app/wallets/vase-web/src/
COPY wallets/vase-web/scripts/loopback-node-fetch.mjs /app/wallets/vase-web/scripts/loopback-node-fetch.mjs

ENV LOTUS_MEMBER_BIND_HOST=0.0.0.0 LOTUS_MEMBER_STATE=/var/lib/lotus-members PORT=8080
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
