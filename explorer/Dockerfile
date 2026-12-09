FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS frontend-build
WORKDIR /build
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci
COPY src/ ./src/
COPY bundle-address.mjs ./
COPY --from=address-codec xpiaddr.js /wallets/node-pwa/src/lib/xpiaddr.js
RUN npm run build
COPY index.html favicon.png icon-512.png manifest.webmanifest style.css /webui/
RUN cp -r /build/dist /webui/dist
COPY --from=profiles v1.json /webui/dist/network-profiles.json

FROM golang:1.27.4-bookworm@sha256:ce59b41415e2524ae99926fe1f37ce48ba8c194dcbd2a56a65436cdcefa2bd34 AS go-build
WORKDIR /stats
COPY stats/go.mod stats/go.sum ./
RUN go mod download
COPY stats/*.go stats/schema.sql stats/source-schema.sql stats/source-baseline.json ./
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
