FROM golang:1.27.4-bookworm@sha256:ce59b41415e2524ae99926fe1f37ce48ba8c194dcbd2a56a65436cdcefa2bd34 AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY *.go ./
COPY backup_schema.sql ./
COPY migrations/ ./migrations/
COPY internal/ ./internal/
COPY cmd/resend-relay/ ./cmd/resend-relay/
RUN CGO_ENABLED=0 go build -trimpath -o /out/citizens . \
    && CGO_ENABLED=0 go build -trimpath -o /out/citizens-resend-relay ./cmd/resend-relay

FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /out/citizens /citizens
COPY --from=build /out/citizens-resend-relay /citizens-resend-relay
USER 65532:65532
ENV LOTUS_CITIZENS_LISTEN=0.0.0.0:8080
EXPOSE 8080
ENTRYPOINT ["/citizens"]
