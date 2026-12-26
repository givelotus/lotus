FROM golang:1.27.4-bookworm@sha256:ce59b41415e2524ae99926fe1f37ce48ba8c194dcbd2a56a65436cdcefa2bd34 AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY *.go schema.sql source-schema.sql source-baseline.json country.mmdb.gz ./
COPY webui/ ./webui/
COPY chronikpb ./chronikpb
RUN CGO_ENABLED=0 go build -trimpath -o /out/stats .

FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /out/stats /stats
USER 65532:65532
ENTRYPOINT ["/stats"]
CMD ["serve"]
