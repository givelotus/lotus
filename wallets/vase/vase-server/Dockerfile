FROM golang:1.27.4-bookworm@sha256:ce59b41415e2524ae99926fe1f37ce48ba8c194dcbd2a56a65436cdcefa2bd34 AS build
# The build context is the repository root: the server uses the Go SDK in sdk/go.
WORKDIR /src
COPY sdk/go/ ./sdk/go/
COPY wallets/vase/vase-server/go.mod wallets/vase/vase-server/go.sum ./wallets/vase/vase-server/
WORKDIR /src/wallets/vase/vase-server
RUN go mod download
COPY wallets/vase/vase-server/main.go ./
COPY wallets/vase/vase-server/initializers/ ./initializers/
COPY wallets/vase/vase-server/server/ ./server/
COPY wallets/vase/vase-server/storage/ ./storage/
COPY wallets/vase/vase-server/migrate/ ./migrate/
COPY wallets/vase/vase-server/notifications/ ./notifications/
RUN CGO_ENABLED=0 go build -trimpath -o /out/vase-server . \
    && CGO_ENABLED=0 go build -trimpath -o /out/vase-migrate ./migrate

FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /out/vase-server /vase-server
COPY --from=build /out/vase-migrate /vase-migrate
USER 65532:65532
ENV PORT=8080
EXPOSE 8080
ENTRYPOINT ["/vase-server"]
