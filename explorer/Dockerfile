FROM golang:1.27.4-bookworm@sha256:ce59b41415e2524ae99926fe1f37ce48ba8c194dcbd2a56a65436cdcefa2bd34 AS stats-build
WORKDIR /stats
COPY stats/go.mod stats/go.sum ./
RUN go mod download
COPY stats/*.go stats/schema.sql stats/source-schema.sql stats/source-baseline.json ./
COPY stats/chronikpb ./chronikpb
RUN CGO_ENABLED=0 go build -trimpath -o /out/stats-service .

FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS build
WORKDIR /build
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci
COPY src/ ./src/
COPY bundle-address.mjs ./
COPY --from=address-codec xpiaddr.js /wallets/node-pwa/src/lib/xpiaddr.js
RUN npm run build

FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
WORKDIR /app
COPY --from=build /build/dist ./dist
COPY --from=stats-build /out/stats-service ./stats-service
COPY --from=stats-build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY stats/source-baseline.json ./stats/source-baseline.json
COPY --from=profiles v1.json ./dist/network-profiles.json
COPY index.html favicon.png icon-512.png manifest.webmanifest style.css server.mjs chronik-proto.mjs oracle-api.mjs oracle-source.mjs native-read-gate.mjs economic-data.mjs durable-history.mjs ./
USER node
EXPOSE 8080
CMD ["node", "server.mjs", "--deployed"]
