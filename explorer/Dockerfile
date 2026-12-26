# Lotus Explorer image: Nuxt 4 static SPA embedded in the Go explorer/stats
# binary (no Node at runtime).
#
# Build context: explorer/. Named build contexts (paths relative to the repo root):
#   --build-context address-codec=wallets/node-pwa/src/lib
#   --build-context profiles=docs/lotus/network-profiles
#   --build-context lotus-ui=web/lotus-ui
FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS frontend-build
# Mirror the repository layout so `extends: ['../web/lotus-ui']` and the
# `../../wallets/...` address-codec import resolve exactly as in a checkout.
WORKDIR /src/explorer
COPY package.json package-lock.json ./
RUN npm ci
COPY --from=lotus-ui . /src/web/lotus-ui/
COPY --from=address-codec xpiaddr.js /src/wallets/node-pwa/src/lib/xpiaddr.js
COPY tsconfig.json bundle-address.mjs nuxt.config.ts ./
COPY src/ ./src/
COPY app/ ./app/
COPY public/ ./public/
COPY scripts/ ./scripts/
RUN npm run build
COPY --from=profiles v1.json ./webui/dist/network-profiles.json
RUN cp -r /src/explorer/webui /webui

FROM golang:1.27.4-bookworm@sha256:ce59b41415e2524ae99926fe1f37ce48ba8c194dcbd2a56a65436cdcefa2bd34 AS go-build
WORKDIR /stats
COPY stats/go.mod stats/go.sum ./
RUN go mod download
COPY stats/*.go stats/schema.sql stats/source-schema.sql stats/source-baseline.json stats/country.mmdb.gz ./
COPY stats/chronikpb ./chronikpb
COPY --from=frontend-build /webui ./webui
RUN CGO_ENABLED=0 go build -trimpath -o /out/explorer .

FROM scratch
COPY --from=go-build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=go-build /out/explorer /explorer
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/explorer"]
CMD ["web", "--deployed"]
