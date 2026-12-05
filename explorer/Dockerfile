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
COPY --from=profiles v1.json ./dist/network-profiles.json
COPY index.html favicon.png icon-512.png manifest.webmanifest style.css server.mjs oracle-api.mjs oracle-source.mjs native-read-gate.mjs economic-data.mjs durable-history.mjs ./
USER node
EXPOSE 8080
CMD ["node", "server.mjs", "--deployed"]
