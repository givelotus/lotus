FROM golang:1.27.4-bookworm@sha256:ce59b41415e2524ae99926fe1f37ce48ba8c194dcbd2a56a65436cdcefa2bd34 AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY main.go ./
COPY initializers/*.go ./initializers/
COPY server/*.go ./server/
COPY storage/*.go storage/*.sql ./storage/
COPY migrate/*.go ./migrate/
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
